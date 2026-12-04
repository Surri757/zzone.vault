/**
 * 给合成遍（COMP）用的采样片段。高度纹理是双字节打包的 NEAREST 纹理，
 * 不能直接 texture2D + LINEAR —— 必须先解包再自己插值。
 *
 * 用法（COMP 着色器里）：
 *   ${WATER_GLSL}
 *   vec3 w = waterAt(uHeight, uv, uGrid);   // (h, dh/dx, dh/dy)，单位：每纹素的高度差
 *   vec2 slope = w.yz * uGrid / uStage;      // 换算成「每舞台像素的高度差」
 *
 * uv 约定：uv = 舞台坐标 / 舞台尺寸（舞台坐标 y 向下，与封面 INK/COMP 遍的 p 一致）。
 * 沉积层是普通 8 位 LINEAR 纹理，直接 texture2D(uDeposit, uv) 即可：.r = 墨量，.g = 水。
 */
export const WATER_GLSL = [
  "vec2 waterUnpack(vec4 t){",
  "  float h = floor(t.r * 255.0 + 0.5) * 256.0 + floor(t.g * 255.0 + 0.5) - 32768.0;",
  "  float v = floor(t.b * 255.0 + 0.5) * 256.0 + floor(t.a * 255.0 + 0.5) - 32768.0;",
  "  return vec2(h, v) / 32767.5;",
  "}",
  "/* 4 抽头解析双线性：一次拿到高度与它的梯度（双线性片的解析导数） */",
  "vec3 waterAt(sampler2D tex, vec2 uv, float grid){",
  "  vec2 t = clamp(uv, 0.0, 1.0) * grid - 0.5;",
  "  vec2 i = floor(t);",
  "  vec2 f = t - i;",
  "  vec2 u0 = (i + 0.5) / grid;",
  "  vec2 u1 = (i + 1.5) / grid;",
  "  float h00 = waterUnpack(texture2D(tex, u0)).x;",
  "  float h10 = waterUnpack(texture2D(tex, vec2(u1.x, u0.y))).x;",
  "  float h01 = waterUnpack(texture2D(tex, vec2(u0.x, u1.y))).x;",
  "  float h11 = waterUnpack(texture2D(tex, u1)).x;",
  "  float h = mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);",
  "  float gx = mix(h10 - h00, h11 - h01, f.y);",
  "  float gy = mix(h01 - h00, h11 - h10, f.x);",
  "  return vec3(h, gx, gy);",
  "}",
  "/* 宽核斜率（16 抽头）：高光对斜率敏感、纹素又偏大时用它，斜率是 C0 连续的 */",
  "vec2 waterSlope(sampler2D tex, vec2 uv, float grid){",
  "  float e = 1.0 / grid;",
  "  float hx = waterAt(tex, uv + vec2(e, 0.0), grid).x - waterAt(tex, uv - vec2(e, 0.0), grid).x;",
  "  float hy = waterAt(tex, uv + vec2(0.0, e), grid).x - waterAt(tex, uv - vec2(0.0, e), grid).x;",
  "  return vec2(hx, hy) * 0.5;",
  "}"
].join("\n");
