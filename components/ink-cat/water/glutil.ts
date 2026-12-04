/**
 * WebGL1 小工具（零依赖）。水波与封面共用同一个上下文，所以每次进出都要保存/恢复状态。
 */

export const VS = "attribute vec2 aPos;varying vec2 vUv;void main(){vUv=aPos*0.5+0.5;gl_Position=vec4(aPos,0.0,1.0);}";

export function compile(gl: WebGLRenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type);
  if (!s) throw new Error("water: createShader");
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s) || "unknown";
    gl.deleteShader(s);
    throw new Error("water: compile " + log);
  }
  return s;
}

export function link(gl: WebGLRenderingContext, fs: string): WebGLProgram {
  const p = gl.createProgram();
  if (!p) throw new Error("water: createProgram");
  const v = compile(gl, gl.VERTEX_SHADER, VS);
  const f = compile(gl, gl.FRAGMENT_SHADER, fs);
  gl.attachShader(p, v);
  gl.attachShader(p, f);
  /* 固定在 0 号属性：只需要保存/恢复这一个属性数组的状态 */
  gl.bindAttribLocation(p, 0, "aPos");
  gl.linkProgram(p);
  gl.deleteShader(v);
  gl.deleteShader(f);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(p) || "unknown";
    gl.deleteProgram(p);
    throw new Error("water: link " + log);
  }
  return p;
}

/** 全屏四边形（三角形带） */
export function quad(gl: WebGLRenderingContext): WebGLBuffer {
  const b = gl.createBuffer();
  if (!b) throw new Error("water: createBuffer");
  gl.bindBuffer(gl.ARRAY_BUFFER, b);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  return b;
}

export interface Target {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
  w: number;
  h: number;
}

export function makeTarget(
  gl: WebGLRenderingContext,
  w: number,
  h: number,
  linear: boolean,
  pixel: number[]
): Target {
  const tex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  if (!tex || !fbo) throw new Error("water: createTarget");
  const fill = new Uint8Array(w * h * 4);
  for (let i = 0; i < fill.length; i += 4) {
    fill[i] = pixel[0];
    fill[i + 1] = pixel[1];
    fill[i + 2] = pixel[2];
    fill[i + 3] = pixel[3];
  }
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, linear ? gl.LINEAR : gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, linear ? gl.LINEAR : gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, fill);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error("water: framebuffer " + st);
  return { tex, fbo, w, h };
}

export function freeTarget(gl: WebGLRenderingContext, t: Target): void {
  gl.deleteFramebuffer(t.fbo);
  gl.deleteTexture(t.tex);
}

interface AttribState {
  on: boolean;
  buf: WebGLBuffer | null;
  size: number;
  type: number;
  norm: boolean;
  stride: number;
  off: number;
}

export interface GlState {
  fb: WebGLFramebuffer | null;
  vp: Int32Array;
  prog: WebGLProgram | null;
  unit: number;
  tex0: WebGLTexture | null;
  tex1: WebGLTexture | null;
  ab: WebGLBuffer | null;
  a0: AttribState;
  caps: { cap: number; on: boolean }[];
}

const CAPS = ["BLEND", "SCISSOR_TEST", "DEPTH_TEST", "STENCIL_TEST", "CULL_FACE", "POLYGON_OFFSET_FILL"] as const;

export function saveState(gl: WebGLRenderingContext): GlState {
  const unit = gl.getParameter(gl.ACTIVE_TEXTURE) as number;
  gl.activeTexture(gl.TEXTURE0);
  const tex0 = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
  gl.activeTexture(gl.TEXTURE1);
  const tex1 = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
  gl.activeTexture(unit);
  const a0: AttribState = {
    on: gl.getVertexAttrib(0, gl.VERTEX_ATTRIB_ARRAY_ENABLED) as boolean,
    buf: gl.getVertexAttrib(0, gl.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING) as WebGLBuffer | null,
    size: gl.getVertexAttrib(0, gl.VERTEX_ATTRIB_ARRAY_SIZE) as number,
    type: gl.getVertexAttrib(0, gl.VERTEX_ATTRIB_ARRAY_TYPE) as number,
    norm: gl.getVertexAttrib(0, gl.VERTEX_ATTRIB_ARRAY_NORMALIZED) as boolean,
    stride: gl.getVertexAttrib(0, gl.VERTEX_ATTRIB_ARRAY_STRIDE) as number,
    off: gl.getVertexAttribOffset(0, gl.VERTEX_ATTRIB_ARRAY_POINTER)
  };
  return {
    fb: gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null,
    vp: gl.getParameter(gl.VIEWPORT) as Int32Array,
    prog: gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram | null,
    unit,
    tex0,
    tex1,
    ab: gl.getParameter(gl.ARRAY_BUFFER_BINDING) as WebGLBuffer | null,
    a0,
    caps: CAPS.map((n) => ({ cap: gl[n], on: gl.isEnabled(gl[n]) }))
  };
}

export function restoreState(gl: WebGLRenderingContext, s: GlState): void {
  for (const c of s.caps) {
    if (c.on) gl.enable(c.cap);
    else gl.disable(c.cap);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, s.fb);
  gl.viewport(s.vp[0], s.vp[1], s.vp[2], s.vp[3]);
  gl.useProgram(s.prog);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, s.tex0);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, s.tex1);
  gl.activeTexture(s.unit);
  gl.bindBuffer(gl.ARRAY_BUFFER, s.ab);
  if (s.a0.on) {
    gl.bindBuffer(gl.ARRAY_BUFFER, s.a0.buf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, s.a0.size, s.a0.type, s.a0.norm, s.a0.stride, s.a0.off);
  } else {
    gl.disableVertexAttribArray(0);
  }
}

/** 片元着色器是否支持 highp（ES 2.0 里是可选的）。探测不到也不关水波，只是降网格。 */
export function hasHighp(gl: WebGLRenderingContext): boolean {
  try {
    const f = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
    return !!f && f.precision > 0;
  } catch {
    return false;
  }
}
