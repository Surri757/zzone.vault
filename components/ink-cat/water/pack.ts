/**
 * 16 位定点打包：高度与速度各占 2 个字节，写进一张 RGBA8 离屏纹理。
 *
 * 为什么不用半浮点：WebGL1 下渲染到半浮点是可选能力，而水波不许降级。
 * RGBA8 + 双字节打包在任何 WebGL1 设备上都能跑，不需要任何扩展。
 *
 * 编码（v ∈ [-1, 1]）：
 *   q  = round(v * 32767.5) + 32768        → 0..65535，v = 0 恰好落在 q = 32768
 *   hi = floor(q / 256)，lo = q - hi * 256  → 两个字节
 * 解码：v = (hi * 256 + lo - 32768) / 32767.5
 *
 * 两个细节：
 *  - 写字节时加 1/4 LSB 偏置（(x + 0.25) / 255）：float→unorm 的实现无论四舍五入还是截断，
 *    还原出来的都是同一个字节；读回时用 floor(t * 255 + 0.5) 吸收浮点误差。
 *  - 上限留 0.2% 余量（0.998）：q 最大 65502，半浮点 mediump（上限 65504）下也不会溢出成 Inf。
 *
 * 精度：量化级 1 / 32767.5 ≈ 3.05e-5（满量程的 0.003%）。
 * 纹理必须是 NEAREST 过滤 —— 双字节打包经不起硬件线性插值，采样方要自己解包后插值（见 sample.ts）。
 */

/** 量化级：1 / 32767.5 */
export const QUANT = 1 / 32767.5;

export const PACK_GLSL = [
  "vec2 unpack2(vec4 t){",
  "  float h = floor(t.r * 255.0 + 0.5) * 256.0 + floor(t.g * 255.0 + 0.5) - 32768.0;",
  "  float v = floor(t.b * 255.0 + 0.5) * 256.0 + floor(t.a * 255.0 + 0.5) - 32768.0;",
  "  return vec2(h, v) / 32767.5;",
  "}",
  "float unpackH(vec4 t){",
  "  return (floor(t.r * 255.0 + 0.5) * 256.0 + floor(t.g * 255.0 + 0.5) - 32768.0) / 32767.5;",
  "}",
  "vec4 pack2(vec2 v){",
  "  v = clamp(v, -1.0, 0.998);",
  "  float hq = floor(v.x * 32767.5 + 0.5) + 32768.0;",
  "  float hh = floor(hq / 256.0);",
  "  float vq = floor(v.y * 32767.5 + 0.5) + 32768.0;",
  "  float vh = floor(vq / 256.0);",
  "  return vec4((hh + 0.25) / 255.0, (hq - hh * 256.0 + 0.25) / 255.0, (vh + 0.25) / 255.0, (vq - vh * 256.0 + 0.25) / 255.0);",
  "}"
].join("\n");

/** 静止态的字节：h = 0、v = 0（q = 32768 → hi = 128，lo = 0） */
export const CALM_BYTES = [128, 0, 128, 0];

/** CPU 侧编码（读回诊断、测试用）：v ∈ [-1, 1] → [hi, lo] */
export function packValue(v: number): [number, number] {
  const c = Math.max(-1, Math.min(0.998, v));
  const q = Math.floor(c * 32767.5 + 0.5) + 32768;
  const hi = Math.floor(q / 256);
  return [hi, q - hi * 256];
}

/** CPU 侧解码：两个字节 → v */
export function unpackValue(hi: number, lo: number): number {
  return (hi * 256 + lo - 32768) / 32767.5;
}
