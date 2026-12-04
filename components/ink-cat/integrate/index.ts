/**
 * 「墨」封面活猫 —— 整合层：行为 + 渲染 + 水波 / 脚印 + 啃痕，跑在同一张画布坐标系里。
 *
 * 用法：
 *   const cat = createInkCat({ gl, stage, grid, titleRects, inkField });
 *   每帧：cat.step(dt, env);  cat.draw(frame);
 *   暂停：cat.setPaused(true);   // 默认播放；prefers-reduced-motion: reduce 下默认停
 *
 * 画进当前绑定的帧缓冲（预乘 alpha，叠在 DOM 标题之上）：先纸面层（脚印 / 水波 / 啃痕），再猫。
 * 猫画布必须在标题 DOM 之上，否则猫会被字压住；DOM 文本本身保持可见（LCP 与无障碍由它承载）。
 */
import { createCatBrain } from "../behavior";
import type { CatBrain, CatEnv, CatPose as BehaviorPose } from "../behavior/types";
import { CAT_RIG, createCatRenderer, solveSkeleton, type CatFrame, type CatPose as RenderPose } from "../render";
import { createWater, type Water } from "../water";
import { hasHighp, quad, restoreState, saveState } from "../water/glutil";
import { BITE, BiteField, type BiteGlyph, type BiteMeasure } from "./bite";
import { bridgePose, createBridgePose, RIG_UNITS_PER_CM } from "./bridge";
import { SURFACE_U, SURFACE_VS, surfaceFS } from "./surface";

export { BITE, RIG_UNITS_PER_CM };
export type { BiteGlyph, BiteMeasure };

export interface InkCatOptions {
  gl: WebGLRenderingContext;
  /** 舞台尺寸（CSS px） */
  stage: { w: number; h: number };
  /** 水波网格分档：桌面 256 / iPad 192 / 手机 128（永不关闭） */
  grid: number;
  seed?: number;
  /** 入场点（舞台坐标）：宿主指定（例如落款线附近）；行为模块会夹进漫游安全区、不压控件 */
  start?: { x: number; y: number; heading?: number };
  /** 每个字的包围盒与墨量（与行为模块 env.titleRects 同源） */
  titleRects: { x: number; y: number; w: number; h: number; line: number; ch: number; ink: number }[];
  /** 字墨场：舞台分辨率的模糊覆盖率（0..255，每像素 1 字节），宿主用 2D 画布栅格化标题得到 */
  inkField: { w: number; h: number; data: Uint8Array };
  /** 颜色：舞台底色 / 脚印色 / 水波高光色（0..1 的 RGB） */
  colors?: { bg?: [number, number, number]; print?: [number, number, number]; hi?: [number, number, number] };
  /** 初始暂停；不给则按 prefers-reduced-motion 决定（reduce → 默认停） */
  paused?: boolean;
  /** 侧光方向（纸面单位向量），水波高光用 */
  lightDir?: [number, number];
  /** 水波位移强度（px / 单位斜率）与高光强度 */
  refract?: number;
  hiK?: number;
  printK?: number;
  /** 纸面层调参覆盖（调试 / 抓帧用；不给就用 SURFACE_TUNE） */
  tune?: Record<string, number>;
  /** false = 不画纸面层（只画猫；调造型与抓帧用） */
  surface?: boolean;
}

export interface InkCat {
  /** W3C 2.2.2：常驻动画必须可暂停。默认播放；prefers-reduced-motion: reduce 下默认停。 */
  setPaused(paused: boolean): void;
  isPaused(): boolean;
  /** 推进一帧（暂停时不推进模拟） */
  step(dt: number, env: CatEnv): void;
  /** 调试 / 抓帧：运行时改纸面层调参（不必重建） */
  setTune(patch: Record<string, number>): void;
  /** 画进当前帧缓冲：纸面层 + 猫 */
  draw(frame: CatFrame): void;
  /** 只画纸面层（数值验证读回像素时用，避免猫挡住字） */
  drawSurfaceOnly(frame: CatFrame): void;
  /** 啃痕硬约束的数值度量 */
  measure(): BiteMeasure;
  readonly brain: CatBrain;
  readonly water: Water;
  readonly bite: BiteField;
  readonly pausedByDefault: boolean;
  dispose(): void;
}

const DEFAULT_COLORS = {
  bg: [7 / 255, 9 / 255, 6 / 255] as [number, number, number],
  print: [0.62, 0.6, 0.54] as [number, number, number],
  hi: [1, 0.98, 0.94] as [number, number, number]
};

/**
 * 纸面层的手感常量（只影响水波高光 / 脚印的显示，不改墨色、不改模拟）。
 * 名字与 uniform 一一对应：u + 首字母大写。数值按实测斜率分布定（见 water/README.md）。
 */
export const SURFACE_TUNE = {
  /** 环境高光：整圈都读得出（只给侧光的话只有迎光那半圈亮）。给大了会把整个水场支撑区点亮成一片弥散光晕，
      环就读不出来了 —— 保持在只够托住背光那半圈的水平 */
  hiAmb: 26,
  /** 水痕：湿印洇开的一圈 */
  wetK: 0.2,
  /** 浓墨收干阈值：墨量低于它的地方先干（边缘先干、中心最后干）。
   *  取 0.05：爪印中心的墨量实测只有 0.15–0.5，阈值 0.30 时整枚印都落在过渡带底、几乎看不见 */
  printSoft: 0.05,
  /** 水渍：墨干之后留下的淡轮廓 */
  stainK: 0.34,
  /** 位移软饱和上限（px） */
  dispMax: 2.5
} as const;

function prefersReducedMotion(): boolean {
  try {
    return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** 每行首字 = 该行 x 最小的字（永不啃） */
function markLineFirst(rects: InkCatOptions["titleRects"]): BiteGlyph[] {
  const first = new Map<number, number>();
  for (let i = 0; i < rects.length; i++) {
    const cur = first.get(rects[i].line);
    if (cur === undefined || rects[i].x < rects[cur].x) first.set(rects[i].line, i);
  }
  return rects.map((r, i) => ({ ch: r.ch, line: r.line, x: r.x, y: r.y, w: r.w, h: r.h, ink: r.ink, lineFirst: first.get(r.line) === i }));
}

export function createInkCat(opts: InkCatOptions): InkCat {
  const gl = opts.gl;
  const stage = opts.stage;
  const colors = { ...DEFAULT_COLORS, ...(opts.colors || {}) };
  const reduced = prefersReducedMotion();
  let paused = typeof opts.paused === "boolean" ? opts.paused : reduced;

  const brain = createCatBrain({ seed: opts.seed, start: opts.start });
  const renderer = createCatRenderer(gl, { maxDpr: 2 });
  /* 水波：16 位打包进 RGBA8，永不降级 —— createWater 失败会抛错，不做「静默关水波」 */
  const water = createWater(gl, { w: stage.w, h: stage.h, grid: opts.grid });
  const glyphs = markLineFirst(opts.titleRects);
  const bite = new BiteField(stage, glyphs, opts.inkField);
  const pose: RenderPose = createBridgePose();

  /* —— 纸面层程序与纹理 —— */
  const precision = hasHighp(gl) ? "precision highp float;" : "precision mediump float;";
  const st0 = saveState(gl);
  const prog = gl.createProgram();
  if (!prog) throw new Error("ink-cat: createProgram");
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  if (!vs || !fs) throw new Error("ink-cat: createShader");
  gl.shaderSource(vs, SURFACE_VS);
  gl.compileShader(vs);
  gl.shaderSource(fs, surfaceFS(precision));
  gl.compileShader(fs);
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) throw new Error("ink-cat: vs " + (gl.getShaderInfoLog(vs) || ""));
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) throw new Error("ink-cat: fs " + (gl.getShaderInfoLog(fs) || ""));
  gl.bindAttribLocation(prog, 0, "aPos");
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error("ink-cat: link " + (gl.getProgramInfoLog(prog) || ""));
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  const U: Record<string, WebGLUniformLocation | null> = {};
  for (const n of SURFACE_U) U[n] = gl.getUniformLocation(prog, n);
  const vbo = quad(gl);

  const mkTex = (linear: boolean): WebGLTexture => {
    const t = gl.createTexture();
    if (!t) throw new Error("ink-cat: createTexture");
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, linear ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, linear ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };
  const align = gl.getParameter(gl.UNPACK_ALIGNMENT) as number;
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  const inkTex = mkTex(true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, opts.inkField.w, opts.inkField.h, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, opts.inkField.data);
  const biteTex = mkTex(true);
  const biteBytes = new Uint8Array(bite.w * bite.h);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, bite.w, bite.h, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, biteBytes);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, align);
  restoreState(gl, st0);

  const tune: Record<string, number> = { ...SURFACE_TUNE, ...(opts.tune || {}) };
  const drawSurfaceOn = opts.surface !== false;
  const lightDir = opts.lightDir || [0.6, -0.8];
  let refract = typeof opts.refract === "number" ? opts.refract : 1200;
  let hiK = typeof opts.hiK === "number" ? opts.hiK : 340;
  let printK = typeof opts.printK === "number" ? opts.printK : 0.9;
  let disposed = false;
  let lastEnv: CatEnv | null = null;

  function step(dt: number, env: CatEnv): void {
    if (disposed) return;
    lastEnv = env;
    if (paused) return; /* 暂停：模拟整体不推进（猫、水波、脚印淡去、啃痕衰减都停） */
    const bp = brain.update(dt, env) as BehaviorPose;
    bridgePose(bp, pose);
    const ev = brain.footEvents;
    if (ev.length) {
      water.deposit(ev);
      water.step(dt, ev);
      ev.length = 0;
    } else {
      water.step(dt, []);
    }
    /* 啃痕：只在「啃」的状态里、嘴压在字上时抬升阈值。
       落点用「渲染出来的嘴」而不是行为端自估的嘴 —— 两者差约 0.2 个头长，实测会把戳落到隔壁字、
       甚至行首字上被闸门全拒（106 次全拒、峰值只有 1.5%）。再夹进行为端正在啃的那个字的包围盒，
       行首字与邻字因此永远不会被误啃。 */
    if (brain.state === "chew" && env.active) {
      let mx = 0;
      let my = 0;
      let ok = false;
      const sk = solveSkeleton(pose) as unknown as { headC?: number[]; hf?: number[]; hu?: number[] };
      const mh = CAT_RIG.headLen * pose.scale;
      if (sk.headC && sk.hf && sk.hu) {
        mx = sk.headC[0] + sk.hf[0] * mh - sk.hu[0] * 0.4 * mh;
        my = sk.headC[1] + sk.hf[1] * mh - sk.hu[1] * 0.4 * mh;
        ok = true;
      } else {
        const dbg = brain.debug ? brain.debug() : null;
        if (dbg) {
          mx = dbg.mouth[0];
          my = dbg.mouth[1];
          ok = true;
        }
      }
      const tgt = brain.bitten.length ? brain.bitten[0] : null;
      const gl = tgt ? glyphs.find((q) => q.ch === tgt.ch && q.line === tgt.line) : undefined;
      if (ok && gl && !gl.lineFirst) {
        const padX = gl.w * 0.18;
        const padY = gl.h * 0.18;
        mx = Math.min(Math.max(mx, gl.x + padX), gl.x + gl.w - padX);
        my = Math.min(Math.max(my, gl.y + padY), gl.y + gl.h - padY);
      }
      if (ok) bite.stamp(mx, my, BITE.radiusCm * bp.scale, BITE.rate * dt, env.now);
    } else {
      bite.endSession(env.now);
    }
    bite.decay(dt);
  }

  function drawSurface(frame: CatFrame): void {
    if (disposed) return;
    const st = saveState(gl);
    const bs = gl.getParameter(gl.BLEND_SRC_RGB) as number;
    const bd = gl.getParameter(gl.BLEND_DST_RGB) as number;
    const bsa = gl.getParameter(gl.BLEND_SRC_ALPHA) as number;
    const bda = gl.getParameter(gl.BLEND_DST_ALPHA) as number;
    const align0 = gl.getParameter(gl.UNPACK_ALIGNMENT) as number;
    if (bite.isDirty) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, biteTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, bite.w, bite.h, gl.LUMINANCE, gl.UNSIGNED_BYTE, bite.toBytes(biteBytes));
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, align0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, st.fb);
    gl.viewport(st.vp[0], st.vp[1], st.vp[2], st.vp[3]);
    gl.disable(gl.SCISSOR_TEST);
    /* 画布是 preserveDrawingBuffer（暂停时保留最后一帧），所以每帧必须自己清：
       不清就会逐帧累积，实测走 20 s 后整片舞台被刷成白雾、爪印反而比累积的底更暗。
       saveState 不捕获这三个状态，这里自己设、自己还原。 */
    const cm = gl.getParameter(gl.COLOR_WRITEMASK) as boolean[];
    const dm = gl.getParameter(gl.DEPTH_WRITEMASK) as boolean;
    const cc = gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array;
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.colorMask(cm[0], cm[1], cm[2], cm[3]);
    gl.depthMask(dm);
    gl.clearColor(cc[0], cc[1], cc[2], cc[3]);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, inkTex);
    gl.uniform1i(U.uInkField, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, biteTex);
    gl.uniform1i(U.uBite, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, water.depositTex());
    gl.uniform1i(U.uDeposit, 2);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, water.heightTex());
    gl.uniform1i(U.uHeight, 3);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform2f(U.uStage, frame.res[0], frame.res[1]);
    gl.uniform2f(U.uFieldSize, bite.w * bite.cell, bite.h * bite.cell);
    gl.uniform1f(U.uGrid, water.grid);
    gl.uniform3fv(U.uBg, colors.bg);
    gl.uniform3fv(U.uPrint, colors.print);
    gl.uniform3fv(U.uHi, colors.hi);
    gl.uniform1f(U.uBiteK, BITE.K);
    gl.uniform1f(U.uGrainK, BITE.grainK);
    gl.uniform1f(U.uSoft, BITE.soft);
    gl.uniform2f(U.uGate, BITE.gate0, BITE.gate1);
    gl.uniform1f(U.uRefract, refract);
    gl.uniform1f(U.uPrintK, printK);
    gl.uniform1f(U.uHiK, hiK);
    gl.uniform2f(U.uLightDir, lightDir[0], lightDir[1]);
    gl.uniform1f(U.uHiAmb, tune.hiAmb);
    gl.uniform1f(U.uWetK, tune.wetK);
    gl.uniform1f(U.uPrintSoft, tune.printSoft);
    gl.uniform1f(U.uStainK, tune.stainK);
    gl.uniform1f(U.uDispMax, tune.dispMax);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.blendFuncSeparate(bs, bd, bsa, bda);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, null);
    restoreState(gl, st);
  }

  return {
    brain,
    water,
    bite,
    pausedByDefault: reduced,
    setPaused(p: boolean) {
      paused = !!p;
    },
    isPaused() {
      return paused;
    },
    step,
    setTune(patch: Record<string, number>) {
      for (const k of Object.keys(patch)) {
        const v = patch[k];
        if (typeof v !== "number" || !isFinite(v)) continue;
        if (k === "refract") refract = v;
        else if (k === "hiK") hiK = v;
        else if (k === "printK") printK = v;
        else tune[k] = v;
      }
    },
    draw(frame: CatFrame) {
      if (disposed) return;
      if (drawSurfaceOn) drawSurface(frame);
      renderer.draw(pose, frame);
    },
    drawSurfaceOnly: drawSurface,
    measure() {
      return bite.measure();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      brain.dispose();
      renderer.dispose();
      water.dispose();
      gl.deleteProgram(prog);
      gl.deleteBuffer(vbo);
      gl.deleteTexture(inkTex);
      gl.deleteTexture(biteTex);
      void lastEnv;
    }
  };
}
