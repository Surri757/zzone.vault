/**
 * 「墨」封面活猫 —— 实时水波与脚印沉积。
 *
 * 水波是真实模拟（波动方程），永不降级：状态用 16 位定点打包进 RGBA8，
 * 任何 WebGL1 设备都能跑，不需要半浮点渲染目标，也就没有「失败就关水波」的分支。
 *
 * 坐标：全部在舞台/纸面坐标里（y 向下，单位 px）。相机推近在着色器里做，
 * 屏幕空间的水波会随镜头脱离纸面；合成遍按同一反变换得到舞台坐标 p，再 uv = p / 舞台尺寸 采样。
 *
 * 纹理：
 *   heightTex()  —— grid × grid 的 RGBA8，NEAREST，R+G = 高度，B+A = 速度（都是 16 位定点，范围 [-1, 1]）
 *   depositTex() —— RGBA8，LINEAR，.r = 墨量，.g = 水（都是 0..1 的普通 8 位量，可直接采样）
 * 采样高度场请用 sample.ts 的 WATER_GLSL（先解包再插值；双字节打包经不起硬件线性过滤）。
 */
import { DEPOSIT_BODY, DEPOSIT_MAX, DEPOSIT_SCALE, INK_EPS, INK_TAU, MAX_PRINTS, WET_EPS, WET_TAU } from "./deposit";
import type { ProgramJob } from "../glprogram";
import { freeTarget, hasHighp, makeTarget, quad, restoreState, saveState, submitWater, type Target } from "./glutil";
import { QUEUE_MAX, makeHeading, makePrintBuf, makeSplatBuf, takePrints, takeSplats } from "./inject";
import { CALM_BYTES, PACK_GLSL } from "./pack";
import { DT, FIBER_ABSORB, FIBER_LO, MAX_STEPS, SPONGE_K, V_MAX, WAVE_BODY, waveConst } from "./wave";

/* 采样高度场用的 GLSL 片段（见 sample.ts） */
export { WATER_GLSL } from "./sample";
export { INK_TAU, WET_TAU } from "./deposit";
export { DT, MAX_STEPS } from "./wave";

/**
 * 一次落脚。舞台坐标 px。
 * @property t  时间戳（秒）。模块自己不看它 —— 何时注入由调用方的 step() 决定。
 * @property a  可选：爪尖朝向（弧度，0 = 指向 +x，y 向下）。不给就用上一枚印的位移方向推断。
 */
export interface FootEvent {
  x: number;
  y: number;
  radius: number;
  strength: number;
  t: number;
  a?: number;
}

export interface Water {
  /** 推进模拟。dt 是这一帧的真实间隔（秒）——内部按固定步长补步，掉帧不会越过 CFL。 */
  step(dt: number, splats: FootEvent[]): void;
  /** 往沉积通道盖爪印（墨加法、水取 MAX）。 */
  deposit(prints: FootEvent[]): void;
  /** 高度场（16 位打包：R+G = 高度，B+A = 速度） */
  heightTex(): WebGLTexture;
  /** 沉积层（.r = 墨量，.g = 水，0..1） */
  depositTex(): WebGLTexture;
  /** 当前网格边长 */
  grid: number;
  /** 着色器编译 / 链接是否完成（不阻塞主线程；未完成时 step / deposit 不推进模拟） */
  ready(): boolean;
  /** 着色器编译失败的原因（成功或尚未完成时为 null） */
  error(): string | null;
  dispose(): void;
}

/** 片元着色器没有 highp 时的网格：继续跑，只是格子粗一点 */
const GRID_NO_HIGHP = 96;
const GRID_MIN = 32;
const GRID_MAX = 512;

export function createWater(
  gl: WebGLRenderingContext,
  opts: { w: number; h: number; grid: number }
): Water {
  const w = Math.max(2, opts.w);
  const h = Math.max(2, opts.h);
  const highp = hasHighp(gl);
  const asked = Math.max(GRID_MIN, Math.min(GRID_MAX, Math.round(opts.grid) || 128));
  /* 探测不到 highp：不关水波，把网格降到 96 继续（16 位打包在 mediump 下会粗一些，但自洽） */
  const grid = highp ? asked : Math.min(asked, GRID_NO_HIGHP);
  if (!highp && typeof console !== "undefined") {
    console.info("[water] 片元着色器不支持 highp：网格降到 " + grid + "，水波照常运行（未降级）");
  }

  const K = waveConst(w, h, grid);
  const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  const depScale = Math.min(DEPOSIT_SCALE, DEPOSIT_MAX / Math.max(w, h));
  const dw = Math.max(2, Math.min(maxTex, Math.round(w * depScale)));
  const dh = Math.max(2, Math.min(maxTex, Math.round(h * depScale)));

  const splatBuf = makeSplatBuf();
  const printBuf = makePrintBuf();
  const queue: FootEvent[] = [];
  const heading = makeHeading(w, h);
  let acc = 0;
  let seed = 0;
  let disposed = false;
  let warned = false;
  let curSim = 0;
  let curDep = 0;

  /* 建资源与设常量都放在保存/恢复之间：封面在同一个上下文里画 INK / COMP，不能留下别人的绑定 */
  const precision = highp ? "precision highp float;" : "precision mediump float;";
  const st0 = saveState(gl);
  let jobWave: ProgramJob;
  let jobDep: ProgramJob;
  let vbo: WebGLBuffer;
  let sim: Target[];
  let dep: Target[];
  /* 下面这几项要等着色器就绪才填：getUniformLocation 会阻塞到 link 完成，不能在提交阶段做 */
  let pWave: WebGLProgram | null = null;
  let pDep: WebGLProgram | null = null;
  let uw: Record<string, WebGLUniformLocation | null> = {};
  let ud: Record<string, WebGLUniformLocation | null> = {};
  let progReady = false;
  let progError: string | null = null;
  try {
    /* 提交编译（不阻塞主线程）：编译在驱动线程并行进行，宿主每帧只查一次完成状态 */
    jobWave = submitWater(gl, [precision, PACK_GLSL, WAVE_BODY].join("\n"));
    jobDep = submitWater(gl, [precision, DEPOSIT_BODY].join("\n"));
    vbo = quad(gl);
    sim = [
      makeTarget(gl, grid, grid, false, CALM_BYTES),
      makeTarget(gl, grid, grid, false, CALM_BYTES)
    ];
    dep = [makeTarget(gl, dw, dh, true, [0, 0, 0, 255]), makeTarget(gl, dw, dh, true, [0, 0, 0, 255])];
  } catch (e) {
    restoreState(gl, st0);
    throw e;
  }
  /* 提交与建资源都做完了：先把宿主状态还回去，着色器在后台继续编译 */
  restoreState(gl, st0);

  const U = (prog: WebGLProgram, names: string[]) => {
    const bag: Record<string, WebGLUniformLocation | null> = {};
    for (const n of names) bag[n] = gl.getUniformLocation(prog, n);
    return bag;
  };

  /**
   * 着色器就绪后取 uniform 并设静止常量。
   * 未就绪时立即返回 false（不阻塞主线程）；就绪后的 finish() 只是校验，几乎不花时间。
   */
  function ensurePrograms(): boolean {
    if (progReady) return true;
    if (progError) return false;
    if (!jobWave.done() || !jobDep.done()) return false;
    const st = saveState(gl);
    let pw: WebGLProgram;
    let pd: WebGLProgram;
    let bagW: Record<string, WebGLUniformLocation | null>;
    let bagD: Record<string, WebGLUniformLocation | null>;
    try {
      pw = jobWave.finish();
      pd = jobDep.finish();
      bagW = U(pw, ["uPrev", "uStage", "uGrid", "uTexel", "uA", "uKappa", "uDamp", "uSponge", "uEps", "uVScale", "uFiber", "uSplat", "uSplatAmp"]);
      bagD = U(pd, ["uPrev", "uStage", "uFade", "uSeed", "uInk", "uWet", "uPrint", "uPrintS"]);
      /* 静止常量只设一次 */
      gl.useProgram(pw);
      gl.uniform1i(bagW.uPrev, 0);
      gl.uniform2f(bagW.uStage, w, h);
      gl.uniform1f(bagW.uGrid, grid);
      gl.uniform2f(bagW.uTexel, 1 / grid, 1 / grid);
      gl.uniform2f(bagW.uA, K.ax, K.ay);
      gl.uniform1f(bagW.uKappa, K.kappa);
      gl.uniform1f(bagW.uDamp, K.damp);
      gl.uniform2f(bagW.uSponge, K.spongeW, SPONGE_K);
      gl.uniform2f(bagW.uEps, K.epsH, K.epsV);
      gl.uniform2f(bagW.uVScale, V_MAX * DT, 1 / (V_MAX * DT));
      /* 纸纹场：局部刚度下限 / 局部阻尼调制上限（静态场，见 wave.ts） */
      gl.uniform2f(bagW.uFiber, FIBER_LO, FIBER_ABSORB);
      gl.uniform4fv(bagW.uSplat, splatBuf.xy);
      gl.uniform1fv(bagW.uSplatAmp, splatBuf.amp);
      gl.useProgram(pd);
      gl.uniform1i(bagD.uPrev, 0);
      gl.uniform2f(bagD.uStage, w, h);
      gl.uniform4f(bagD.uInk, INK_TAU, INK_EPS, 0, 0);
      gl.uniform4f(bagD.uWet, WET_TAU, WET_EPS, 0, 0);
      gl.uniform1f(bagD.uFade, 0);
      gl.uniform1f(bagD.uSeed, 0);
      gl.uniform4fv(bagD.uPrint, printBuf.xy);
      gl.uniform1fv(bagD.uPrintS, printBuf.s);
    } catch (e) {
      progError = e instanceof Error ? e.message : String(e);
      if (typeof console !== "undefined") console.warn("[water] 着色器编译失败：" + progError);
      restoreState(gl, st);
      return false;
    }
    restoreState(gl, st);
    pWave = pw;
    pDep = pd;
    uw = bagW;
    ud = bagD;
    progReady = true;
    return true;
  }

  function draw() {
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.CULL_FACE);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function wavePass() {
    const src = sim[curSim];
    const dst = sim[1 - curSim];
    gl.useProgram(pWave);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, dst.w, dst.h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform4fv(uw.uSplat, splatBuf.xy);
    gl.uniform1fv(uw.uSplatAmp, splatBuf.amp);
    draw();
    curSim = 1 - curSim;
  }

  function depositPass(fade: number) {
    const src = dep[curDep];
    const dst = dep[1 - curDep];
    gl.useProgram(pDep);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, dst.w, dst.h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform1f(ud.uFade, fade);
    /* 随机舍入的种子逐遍推进：抖动必须逐帧变化，否则会退化成一张固定的偏置图 */
    seed = (seed + 1) % 4096;
    gl.uniform1f(ud.uSeed, seed);
    gl.uniform4fv(ud.uPrint, printBuf.xy);
    gl.uniform1fv(ud.uPrintS, printBuf.s);
    draw();
    curDep = 1 - curDep;
  }

  return {
    grid,

    step(dt: number, splats: FootEvent[]) {
      /* 着色器还没编译完：这一帧整个丢掉（不累加 acc），就绪后不会突然补步 */
      if (disposed || !ensurePrograms()) return;
      let frame = dt > 0 ? dt : 0;
      if (frame > 0.5 && !warned) {
        warned = true;
        console.warn("[water] step(dt) 收到 dt=" + frame.toFixed(2) + "：dt 必须是秒（不是毫秒），已按 0.1 s 截断");
      }
      frame = Math.min(frame, 0.1);
      if (splats && splats.length) {
        for (const e of splats) {
          if (queue.length >= QUEUE_MAX) queue.shift();
          queue.push(e);
        }
      }
      acc += frame;
      let n = Math.floor(acc / DT + 1e-6);
      if (n > MAX_STEPS) {
        n = MAX_STEPS;
        acc = 0;
      } else {
        acc -= n * DT;
      }
      if (n > 0 || frame > 0) {
        const st = saveState(gl);
        if (n > 0) {
          takeSplats(queue, splatBuf, K.minRadius);
          for (let i = 0; i < n; i++) {
            wavePass();
            /* 冲量只注入一次：补步数随帧率变（60 fps 2 步、30 fps 4 步），
               每步都注入的话注入能量就跟着帧率变。之后各步把冲量清零。 */
            if (i === 0) splatBuf.amp.fill(0);
          }
        }
        if (frame > 0) {
          /* 沉积淡去用真实帧间隔（与帧率无关）；这一步不盖印 */
          for (let i = 0; i < 8; i++) printBuf.s[i] = 0;
          depositPass(frame);
        }
        restoreState(gl, st);
      }
    },

    deposit(prints: FootEvent[]) {
      if (disposed || !ensurePrograms() || !prints || !prints.length) return;
      const st = saveState(gl);
      for (let i = 0; i < prints.length; i += MAX_PRINTS) {
        takePrints(prints, i, printBuf, heading);
        /* 盖印不淡去：uFade = 0 → exp(0) = 1、线性项为 0 */
        depositPass(0);
      }
      restoreState(gl, st);
    },

    heightTex() {
      return sim[curSim].tex;
    },

    depositTex() {
      return dep[curDep].tex;
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      queue.length = 0;
      for (const t of sim) freeTarget(gl, t);
      for (const t of dep) freeTarget(gl, t);
      gl.deleteBuffer(vbo);
      if (progReady) {
        gl.deleteProgram(pWave);
        gl.deleteProgram(pDep);
      } else {
        /* 还没 finish 的 job 自己持有 program 与 shader，由它自己清 */
        jobWave.dispose();
        jobDep.dispose();
      }
    },

    ready() {
      return ensurePrograms();
    },

    error() {
      return progError;
    }
  };
}
