/**
 * 「墨」封面活猫 —— 渲染模块入口（WebGL1，手写零依赖，不引入 three / 外部模型 / 贴图）。
 *
 * 用法：在封面墨层（components/ink-cover）画完 COMP 之后调用 draw(pose, frame)，
 * 猫画进同一张画布（当前绑定为 null 的帧缓冲），深度上在墨层之上。
 * 画面不改动现有纸面坐标系：先用与 COMP 相同的相机反变换把舞台坐标映射到屏幕，再画猫。
 *
 * 造型语言：夜宣水墨。猫是一团「墨」—— 受光面是宣纸色，背光面墨变浓；
 * 轮廓是粗细抖动的墨线；脚下是解析接触阴影（墨色，不用纯黑）。
 */
import { CAT_RIG, VIEW, legAnchors, solveSkeleton } from "./rig";
import { createCatMesh, STRIDE, whiskerAnchors } from "./mesh";
import { C_U, FS_C, FS_G, G_U, LIGHT, OCC_MAX, PALETTE, SHADOW_DIR, TAPS, VS_C, VS_G } from "./shaders";

export interface CatPose {
  root: { x: number; y: number; heading: number; lift: number; pitch?: number }; // 舞台坐标 px、朝向弧度、离纸高度 px；pitch（可选）= 躯干俯仰（弧度，正 = 胸高臀低），不给则按后足前移量推断
  spine: number[];              // 脊柱 5 节弯曲（弧度）
  legs: { foot: [number, number, number]; phase: number }[]; // 4 条腿：足端 [x,y,高度]（舞台坐标）与相位
  tail: number[];               // 尾巴 6 节偏航弯曲
  /** 契约外（可选）：尾巴 6 节俯仰增量（弧度，逐节累加，正 = 向上）。不给时尾巴自然下垂、末端微弯 */
  tailPitch?: number[];
  head: { yaw: number; pitch: number; roll: number; jaw: number };
  ears: [number, number];
  scale: number;                // 体型（按视口缩放）
  /** 契约外（可选）：躯干 6 个节点（骨盆 → 胸）的 [x,y,高度] 平铺；给了就不再用 spine 偏航重建躯干 */
  nodes?: number[];
  /** 契约外（可选）：颈端 [x,y,高度] */
  neckEnd?: [number, number, number];
  /** 契约外（可选）：尾巴 7 个节点（尾根 → 尾尖）的 [x,y,高度] 平铺 */
  tailPts?: number[];
}

export interface CatFrame {
  cam: number; origin: [number, number];  // 与现有着色器一致的相机反变换
  lightX: number; lightW: number; lightK: number; tilt: number; // 现有侧光参数
  res: [number, number];                  // 舞台尺寸（px）
  time: number;
  /** 侧光带斜率的基准 y（现有着色器里的 uC.y）；不填按 res[1] / 2 */
  lightPivotY?: number;
}

export interface CatRenderer {
  draw(pose: CatPose, frame: CatFrame): void;   // 画进当前绑定为 null 的帧缓冲（与墨层同一张画布）
  dispose(): void;
}

export { CAT_RIG, legAnchors, solveSkeleton };
export { createCatMesh } from "./mesh";
export type { Skeleton, V3 } from "./rig";

const ATTR = { pos: 1, nrm: 2, aux: 3 } as const;

interface SavedAttr {
  on: boolean;
  buf: WebGLBuffer | null;
  size: number;
  type: number;
  norm: boolean;
  stride: number;
  off: number;
}

function compile(gl: WebGLRenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type);
  if (!s) throw new Error("cat: createShader");
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s) || "compile";
    gl.deleteShader(s);
    throw new Error("cat: " + log);
  }
  return s;
}

function program(gl: WebGLRenderingContext, vs: string, fs: string, attrs: [string, number][]): WebGLProgram {
  const p = gl.createProgram();
  if (!p) throw new Error("cat: createProgram");
  const a = compile(gl, gl.VERTEX_SHADER, vs);
  const b = compile(gl, gl.FRAGMENT_SHADER, fs);
  for (const [name, loc] of attrs) gl.bindAttribLocation(p, loc, name);
  gl.attachShader(p, a);
  gl.attachShader(p, b);
  gl.linkProgram(p);
  gl.deleteShader(a);
  gl.deleteShader(b);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(p) || "link";
    gl.deleteProgram(p);
    throw new Error("cat: " + log);
  }
  return p;
}

export function createCatRenderer(gl: WebGLRenderingContext, opts: { maxDpr?: number } = {}): CatRenderer {
  const maxDpr = typeof opts.maxDpr === "number" && opts.maxDpr > 0 ? opts.maxDpr : 2;
  const mesh = createCatMesh();
  const verts = new Float32Array(mesh.vertexCount * STRIDE);
  const occ = new Float32Array(OCC_MAX * 4);
  const occK = new Float32Array(OCC_MAX);
  for (let i = 0; i < OCC_MAX; i++) occ[i * 4 + 3] = 1;
  const wh = new Float32Array(24);
  const whD = new Float32Array(18);
  const UG: Record<string, WebGLUniformLocation | null> = {};
  const UC: Record<string, WebGLUniformLocation | null> = {};

  let progG: WebGLProgram | null = null;
  let progC: WebGLProgram | null = null;
  let vbo: WebGLBuffer | null = null;
  let ibo: WebGLBuffer | null = null;
  let quad: WebGLBuffer | null = null;
  let gTex: WebGLTexture | null = null;
  let gDepth: WebGLRenderbuffer | null = null;
  let gFbo: WebGLFramebuffer | null = null;
  let gw = 0;
  let gh = 0;
  let ok = false;
  let dead = false;
  let fails = 0;

  function init(): void {
    progG = program(gl, VS_G, FS_G, [["aPos", ATTR.pos], ["aNrm", ATTR.nrm], ["aAux", ATTR.aux]]);
    progC = program(gl, VS_C, FS_C, [["aPos", ATTR.pos]]);
    for (const n of G_U) UG[n] = gl.getUniformLocation(progG, n);
    for (const n of C_U) UC[n] = gl.getUniformLocation(progC, n);
    vbo = gl.createBuffer();
    ibo = gl.createBuffer();
    quad = gl.createBuffer();
    if (!vbo || !ibo || !quad) throw new Error("cat: buffer");
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts.byteLength, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    ok = true;
  }

  /** G 缓冲：颜色纹理 + 16 位深度，按画布实际像素（受 maxDpr 限制）分配 */
  function ensureTarget(w: number, h: number): void {
    if (gTex && gw === w && gh === h) return;
    if (gTex) gl.deleteTexture(gTex);
    if (gDepth) gl.deleteRenderbuffer(gDepth);
    if (gFbo) gl.deleteFramebuffer(gFbo);
    gw = w;
    gh = h;
    gTex = gl.createTexture();
    gDepth = gl.createRenderbuffer();
    gFbo = gl.createFramebuffer();
    if (!gTex || !gDepth || !gFbo) throw new Error("cat: target");
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, gDepth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, gFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, gDepth);
    const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error("cat: framebuffer incomplete");
  }

  function draw(pose: CatPose, frame: CatFrame): void {
    if (dead || !ok || !progG || !progC || !vbo || !ibo || !quad || gl.isContextLost()) return;
    const rw = frame.res[0];
    const rh = frame.res[1];
    if (!(rw > 0 && rh > 0)) return;
    const bw = gl.drawingBufferWidth;
    const bh = gl.drawingBufferHeight;
    if (bw < 2 || bh < 2) return;

    const sk = solveSkeleton(pose);
    mesh.skin(sk, verts);

    /* 屏幕舞台坐标下的包围盒 + 深度范围 */
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let dMin = Infinity;
    let dMax = -Infinity;
    for (let i = 0; i < mesh.vertexCount; i++) {
      const o = i * STRIDE;
      const x = verts[o];
      const y = verts[o + 1];
      const h = verts[o + 2];
      const sx = x + h * VIEW.skewX;
      const sy = y - h * VIEW.heightK;
      if (sx < x0) x0 = sx;
      if (sx > x1) x1 = sx;
      if (sy < y0) y0 = sy;
      if (sy > y1) y1 = sy;
      const dk = y * VIEW.depthY + h * VIEW.depthH;
      if (dk < dMin) dMin = dk;
      if (dk > dMax) dMax = dk;
    }
    if (!(x1 > x0 && y1 > y0)) return;

    /* 胡须：6 根细墨线的屏幕坐标（根 → 梢）、根点深度与线宽 */
    const camK = frame.cam > 0 ? frame.cam : 1;
    const wpx = 0.7 + 0.45 * sk.scale;
    const whs = whiskerAnchors(sk);
    for (let i = 0; i < 6; i++) {
      const w = whs[i];
      if (!w) {
        whD[i * 3 + 2] = 0;
        continue;
      }
      const sx = (w.root[0] + w.root[2] * VIEW.skewX - frame.origin[0]) * camK + frame.origin[0];
      const sy = (w.root[1] - w.root[2] * VIEW.heightK - frame.origin[1]) * camK + frame.origin[1];
      const tx = (w.tip[0] + w.tip[2] * VIEW.skewX - frame.origin[0]) * camK + frame.origin[0];
      const ty = (w.tip[1] - w.tip[2] * VIEW.heightK - frame.origin[1]) * camK + frame.origin[1];
      wh[i * 4] = sx;
      wh[i * 4 + 1] = sy;
      wh[i * 4 + 2] = tx;
      wh[i * 4 + 3] = ty;
      whD[i * 3] = Math.min(1, Math.max(0, (w.root[1] * VIEW.depthY + w.root[2] * VIEW.depthH - dMin) / Math.max(1e-3, dMax - dMin)));
      whD[i * 3 + 1] = wpx;
      whD[i * 3 + 2] = 0.9;
    }

    /* 接触阴影的遮挡体：4 爪、6 个躯干节点、头、6 个尾节点 */
    let n = 0;
    const push = (x: number, y: number, h: number, r: number, k: number): void => {
      if (n >= OCC_MAX) return;
      occ[n * 4] = x;
      occ[n * 4 + 1] = y;
      occ[n * 4 + 2] = Math.max(0, h);
      occ[n * 4 + 3] = Math.max(0.5, r);
      occK[n++] = k;
    };
    for (const L of sk.legs) push(L.paw[0], L.paw[1], L.paw[2], 6.5 * sk.scale, 0.78);
    for (let i = 0; i < 6; i++) push(sk.nodes[i][0], sk.nodes[i][1], sk.nodes[i][2], CAT_RIG.trunkRu[i] * 0.95 * sk.scale, 0.3);
    push(sk.headC[0], sk.headC[1], sk.headC[2], 12 * sk.scale, 0.3);
    for (let i = 1; i <= 6; i++) push(sk.tail[i][0], sk.tail[i][1], sk.tail[i][2], 4.6 * sk.scale, 0.2 - i * 0.015);
    for (; n < OCC_MAX; n++) occK[n] = 0;

    /* 影子范围并入包围盒（影子在纸面坐标里，再过相机变换到屏幕） */
    const cam = frame.cam > 0 ? frame.cam : 1;
    const ox = frame.origin[0];
    const oy = frame.origin[1];
    for (let i = 0; i < OCC_MAX; i++) {
      if (occK[i] <= 0) continue;
      const h = occ[i * 4 + 2];
      const r = occ[i * 4 + 3];
      const cx = occ[i * 4] - SHADOW_DIR[0] * h;
      const cy = occ[i * 4 + 1] - SHADOW_DIR[1] * h;
      const R = r * (1 + (0.3 * h) / r) * 1.25 + 3;
      const sx = (cx - ox) * cam + ox;
      const sy = (cy - oy) * cam + oy;
      x0 = Math.min(x0, sx - R * cam);
      x1 = Math.max(x1, sx + R * cam);
      y0 = Math.min(y0, sy - R * 0.8 * cam);
      y1 = Math.max(y1, sy + R * 0.8 * cam);
    }
    const pad = 8 * sk.scale + 6;
    x0 = Math.max(-rw * 0.25, x0 - pad);
    y0 = Math.max(-rh * 0.25, y0 - pad);
    x1 = Math.min(rw * 1.25, x1 + pad);
    y1 = Math.min(rh * 1.25, y1 + pad);
    if (!(x1 > x0 && y1 > y0)) return;

    const k = Math.min(1, maxDpr / Math.max(1e-3, bw / rw));
    const tw = Math.max(2, Math.min(2560, Math.round(bw * k)));
    const th = Math.max(2, Math.min(2560, Math.round(bh * k)));

    /* —— 保存宿主状态 —— */
    const savedProg = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram | null;
    const savedFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const savedAb = gl.getParameter(gl.ARRAY_BUFFER_BINDING) as WebGLBuffer | null;
    const savedEab = gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING) as WebGLBuffer | null;
    const vp = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const sc = gl.getParameter(gl.SCISSOR_BOX) as Int32Array;
    const scOn = gl.getParameter(gl.SCISSOR_TEST) as boolean;
    const blOn = gl.getParameter(gl.BLEND) as boolean;
    const bs = gl.getParameter(gl.BLEND_SRC_RGB) as number;
    const bd = gl.getParameter(gl.BLEND_DST_RGB) as number;
    const bsa = gl.getParameter(gl.BLEND_SRC_ALPHA) as number;
    const bda = gl.getParameter(gl.BLEND_DST_ALPHA) as number;
    const dtOn = gl.getParameter(gl.DEPTH_TEST) as boolean;
    const df = gl.getParameter(gl.DEPTH_FUNC) as number;
    const cfOn = gl.getParameter(gl.CULL_FACE) as boolean;
    const cc = gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array;
    const dc = gl.getParameter(gl.DEPTH_CLEAR_VALUE) as number;
    const at = gl.getParameter(gl.ACTIVE_TEXTURE) as number;
    gl.activeTexture(gl.TEXTURE0);
    const t0 = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
    gl.activeTexture(at);
    const attrs: SavedAttr[] = [];
    for (let loc = 0; loc < 4; loc++) {
      const on = gl.getVertexAttrib(loc, gl.VERTEX_ATTRIB_ARRAY_ENABLED) as boolean;
      attrs.push({
        on,
        buf: on ? (gl.getVertexAttrib(loc, gl.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING) as WebGLBuffer | null) : null,
        size: on ? (gl.getVertexAttrib(loc, gl.VERTEX_ATTRIB_ARRAY_SIZE) as number) : 4,
        type: on ? (gl.getVertexAttrib(loc, gl.VERTEX_ATTRIB_ARRAY_TYPE) as number) : gl.FLOAT,
        norm: on ? (gl.getVertexAttrib(loc, gl.VERTEX_ATTRIB_ARRAY_NORMALIZED) as boolean) : false,
        stride: on ? (gl.getVertexAttrib(loc, gl.VERTEX_ATTRIB_ARRAY_STRIDE) as number) : 0,
        off: on ? gl.getVertexAttribOffset(loc, gl.VERTEX_ATTRIB_ARRAY_POINTER) : 0
      });
    }

    try {
      ensureTarget(tw, th);

      /* —— 第一遍：猫体 → G 缓冲（只清、只画包围盒那一块） —— */
      const gx0 = Math.max(0, Math.floor((x0 / rw) * gw) - 2);
      const gy0 = Math.max(0, Math.floor((1 - y1 / rh) * gh) - 2);
      const gx1 = Math.min(gw, Math.ceil((x1 / rw) * gw) + 2);
      const gy1 = Math.min(gh, Math.ceil((1 - y0 / rh) * gh) + 2);
      gl.bindFramebuffer(gl.FRAMEBUFFER, gFbo);
      gl.viewport(0, 0, gw, gh);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(gx0, gy0, Math.max(1, gx1 - gx0), Math.max(1, gy1 - gy0));
      gl.colorMask(true, true, true, true);
      gl.clearColor(0, 0, 0, 0);
      gl.clearDepth(1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.disable(gl.BLEND);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.useProgram(progG);
      gl.uniform2f(UG.uRes, rw, rh);
      gl.uniform2f(UG.uOrigin, ox, oy);
      gl.uniform1f(UG.uCam, cam);
      gl.uniform2f(UG.uView, VIEW.skewX, VIEW.heightK);
      gl.uniform2f(UG.uViewD, VIEW.depthY, VIEW.depthH);
      gl.uniform2f(UG.uDepth, dMin, 1 / Math.max(1e-3, dMax - dMin));
      gl.uniform3f(UG.uL, LIGHT[0], LIGHT[1], LIGHT[2]);
      gl.uniform3f(UG.uV, 0, VIEW.depthY, VIEW.depthH);
      const pivotY = typeof frame.lightPivotY === "number" && isFinite(frame.lightPivotY) ? frame.lightPivotY : rh / 2;
      gl.uniform1f(UG.uLightX, frame.lightX);
      gl.uniform1f(UG.uLightW, Math.max(1, frame.lightW));
      gl.uniform1f(UG.uLightK, Math.max(0, frame.lightK));
      gl.uniform1f(UG.uTilt, frame.tilt);
      gl.uniform1f(UG.uPivotY, pivotY);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, verts);
      gl.enableVertexAttribArray(ATTR.pos);
      gl.enableVertexAttribArray(ATTR.nrm);
      gl.enableVertexAttribArray(ATTR.aux);
      gl.vertexAttribPointer(ATTR.pos, 3, gl.FLOAT, false, STRIDE * 4, 0);
      gl.vertexAttribPointer(ATTR.nrm, 3, gl.FLOAT, false, STRIDE * 4, 12);
      gl.vertexAttribPointer(ATTR.aux, 3, gl.FLOAT, false, STRIDE * 4, 24);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_SHORT, 0);

      /* —— 第二遍：合成到宿主的帧缓冲（预乘 alpha 的「叠在墨层之上」） —— */
      gl.bindFramebuffer(gl.FRAMEBUFFER, savedFbo);
      gl.viewport(vp[0], vp[1], vp[2], vp[3]);
      gl.disable(gl.SCISSOR_TEST);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(progC);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, gTex);
      gl.uniform1i(UC.uG, 0);
      gl.uniform4f(UC.uBox, x0, y0, x1, y1);
      gl.uniform2f(UC.uRes, rw, rh);
      gl.uniform2f(UC.uOrigin, ox, oy);
      gl.uniform2f(UC.uAnchor, sk.nodes[2][0], sk.nodes[2][1] - sk.nodes[2][2] * VIEW.heightK);
      gl.uniform2f(UC.uShadowDir, SHADOW_DIR[0], SHADOW_DIR[1]);
      const hd = Math.hypot(sk.nodes[3][0] - sk.nodes[2][0], sk.nodes[3][1] - sk.nodes[2][1]) || 1;
      gl.uniform2f(UC.uRot, (sk.nodes[3][0] - sk.nodes[2][0]) / hd, (sk.nodes[3][1] - sk.nodes[2][1]) / hd);
      gl.uniform1f(UC.uCam, cam);
      gl.uniform1f(UC.uLine, 1.7 + 0.75 * sk.scale);
      gl.uniform1f(UC.uTime, frame.time);
      gl.uniform1f(UC.uPx, gw / rw);
      gl.uniform1f(UC.uShadowK, 1);
      gl.uniform3fv(UC.uT0, PALETTE.t0);
      gl.uniform3fv(UC.uT1, PALETTE.t1);
      gl.uniform3fv(UC.uT2, PALETTE.t2);
      gl.uniform3fv(UC.uT3, PALETTE.t3);
      gl.uniform3fv(UC.uT4, PALETTE.t4);
      gl.uniform3fv(UC.uInk, PALETTE.ink);
      gl.uniform3fv(UC.uJade, PALETTE.jade);
      gl.uniform3fv(UC.uGold, PALETTE.gold);
      gl.uniform3fv(UC.uShadowCol, PALETTE.shadow);
      gl.uniform4fv(UC.uOcc, occ);
      gl.uniform1fv(UC.uOccK, occK);
      gl.uniform1f(UC.uLightX, frame.lightX);
      gl.uniform1f(UC.uLightW, Math.max(1, frame.lightW));
      gl.uniform1f(UC.uLightK, Math.max(0, frame.lightK));
      gl.uniform1f(UC.uTilt, frame.tilt);
      gl.uniform1f(UC.uPivotY, pivotY);
      gl.uniform2fv(UC.uTap, TAPS);
      gl.uniform4fv(UC.uWh, wh);
      gl.uniform3fv(UC.uWhD, whD);
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.enableVertexAttribArray(ATTR.pos);
      gl.vertexAttribPointer(ATTR.pos, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      fails = 0;
    } catch {
      /* 缓冲 / 帧缓冲出错：这一帧不画猫，绝不影响墨层；连续 3 次失败就停画，不再每帧重试 */
      if (++fails >= 3) ok = false;
    }

    /* —— 恢复宿主状态 —— */
    gl.bindFramebuffer(gl.FRAMEBUFFER, savedFbo);
    gl.viewport(vp[0], vp[1], vp[2], vp[3]);
    gl.scissor(sc[0], sc[1], sc[2], sc[3]);
    if (scOn) gl.enable(gl.SCISSOR_TEST);
    else gl.disable(gl.SCISSOR_TEST);
    if (blOn) gl.enable(gl.BLEND);
    else gl.disable(gl.BLEND);
    gl.blendFuncSeparate(bs, bd, bsa, bda);
    if (dtOn) gl.enable(gl.DEPTH_TEST);
    else gl.disable(gl.DEPTH_TEST);
    gl.depthFunc(df);
    if (cfOn) gl.enable(gl.CULL_FACE);
    else gl.disable(gl.CULL_FACE);
    gl.clearColor(cc[0], cc[1], cc[2], cc[3]);
    gl.clearDepth(dc);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t0);
    gl.activeTexture(at);
    gl.bindBuffer(gl.ARRAY_BUFFER, savedAb);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, savedEab);
    for (let loc = 0; loc < 4; loc++) {
      const a = attrs[loc];
      if (a.buf) {
        gl.bindBuffer(gl.ARRAY_BUFFER, a.buf);
        gl.vertexAttribPointer(loc, a.size, a.type, a.norm, a.stride, a.off);
      }
      if (a.on) gl.enableVertexAttribArray(loc);
      else gl.disableVertexAttribArray(loc);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, savedAb);
    gl.useProgram(savedProg);
  }

  function dispose(): void {
    if (dead) return;
    dead = true;
    if (gl.isContextLost()) return;
    if (progG) gl.deleteProgram(progG);
    if (progC) gl.deleteProgram(progC);
    if (vbo) gl.deleteBuffer(vbo);
    if (ibo) gl.deleteBuffer(ibo);
    if (quad) gl.deleteBuffer(quad);
    if (gTex) gl.deleteTexture(gTex);
    if (gDepth) gl.deleteRenderbuffer(gDepth);
    if (gFbo) gl.deleteFramebuffer(gFbo);
    progG = progC = null;
    vbo = ibo = quad = null;
    gTex = null;
    gDepth = null;
    gFbo = null;
  }

  try {
    init();
  } catch {
    ok = false;
    dispose();
    dead = false;
  }

  return { draw, dispose };
}
