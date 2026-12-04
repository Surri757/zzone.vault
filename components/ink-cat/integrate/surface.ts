/**
 * 纸面层合成遍（画进猫画布，预乘 alpha）：
 *   - 啃痕：纸色（舞台底色）回填 —— 字墨按阈值回退 / 重新洇出；
 *   - 脚印：沉积通道（.r 墨量、.g 水）画成湿爪印；
 *   - 水波：只做位移（移动本层自己的采样位置）与高光，不改墨色。
 *
 * 坐标全部在舞台 / 纸面坐标（y 向下，px）。高度纹理是 16 位打包的 NEAREST 纹理，
 * 采样走 water/sample.ts 的 WATER_GLSL（先解包再插值）。
 */
import { WATER_GLSL } from "../water/sample";

export const SURFACE_VS = [
  "attribute vec2 aPos;",
  "uniform vec2 uStage;",
  "varying vec2 vP;",
  "void main(){",
  "  vP = vec2((aPos.x * 0.5 + 0.5) * uStage.x, (1.0 - (aPos.y * 0.5 + 0.5)) * uStage.y);",
  "  gl_Position = vec4(aPos, 0.0, 1.0);",
  "}"
].join("\n");

export const SURFACE_U = [
  "uStage",
  "uInkField",
  "uBite",
  "uDeposit",
  "uHeight",
  "uGrid",
  "uFieldSize",
  "uBg",
  "uPrint",
  "uHi",
  "uBiteK",
  "uGrainK",
  "uSoft",
  "uGate",
  "uRefract",
  "uPrintK",
  "uHiK",
  "uLightDir",
  "uHiAmb",
  "uWetK",
  "uPrintSoft",
  "uStainK",
  "uDispMax"
] as const;

export function surfaceFS(precision: string): string {
  return [
    precision,
    "uniform sampler2D uInkField;",
    "uniform sampler2D uBite;",
    "uniform sampler2D uDeposit;",
    "uniform sampler2D uHeight;",
    "uniform vec2 uStage;",
    "uniform vec2 uFieldSize;",
    "uniform float uGrid;",
    "uniform vec3 uBg;",
    "uniform vec3 uPrint;",
    "uniform vec3 uHi;",
    "uniform float uBiteK;",
    "uniform float uGrainK;",
    "uniform float uSoft;",
    "uniform vec2 uGate;",
    "uniform float uRefract;",
    "uniform float uPrintK;",
    "uniform float uHiK;",
    "uniform vec2 uLightDir;",
    "uniform float uHiAmb;",
    "uniform float uWetK;",
    "uniform float uPrintSoft;",
    "uniform float uStainK;",
    "uniform float uDispMax;",
    "varying vec2 vP;",
    WATER_GLSL,
    "float hash21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }",
    "float vnoise(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);",
    "  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y); }",
    "/* 纸纹：爪印与啃痕的边缘都吃它，硬边才不廉价。",
    "   频率刻意压低（特征 2.5–8 px）：逐像素的噪声会把爪形打成噪点，放大看就是一片斑驳 */",
    "float paperGrain(vec2 p){ return vnoise(p * 0.13) * 0.6 + vnoise(p * 0.41 + 17.0) * 0.4; }",
    "void main(){",
    "  vec2 uv = vP / uStage;",
    "  /* 斜率用 16 抽头的 waterSlope（模块文档：高光对斜率敏感时用它，斜率 C0 连续）；",
    "     waterAt 的解析导数在每个纹素内是常数、跨纹素不连续，高光会呈块状竖纹 */",
    "  vec2 slope = waterSlope(uHeight, uv, uGrid) * uGrid / uStage;",
    "  /* 位移：只移动本层自己的采样位置（脚印 / 啃痕边缘），不改墨色；软饱和到 uDispMax px，",
    "     落脚瞬间的大斜率不会把爪印撕碎，荡开的远环又能推动纸面 */",
    "  vec2 d = slope * uRefract;",
    "  float dl = length(d);",
    "  if (dl > 1e-6) d *= uDispMax * (1.0 - exp(-dl / uDispMax)) / dl;",
    "  vec2 p2 = vP - d;",
    "  vec2 uv2 = p2 / uStage;",
    "  float inkF = texture2D(uInkField, uv2).r;",
    "  float bite = texture2D(uBite, p2 / uFieldSize).r;",
    "  /* 脚印只吃 35% 的位移：落地瞬间的位移达 2.5 px，会把趾垫间隙抹平；",
    "     留一点晃动感就够，形状必须保住（字墨 / 啃痕仍吃全量位移） */",
    "  vec4 dep = texture2D(uDeposit, (vP - d * 0.35) / uStage);",
    "  float grain = paperGrain(vP);",
    "  float thr = bite * (uBiteK + uGrainK * grain);",
    "  float erase = (1.0 - smoothstep(thr - uSoft, thr + uSoft, inkF)) * smoothstep(uGate.x, uGate.y, inkF);",
    "  /* 脚印三层：浓墨（墨量低于阈值的边缘先干 → 从边缘往里收，阈值被纸纹扰动所以收得不规则）",
    "     + 水渍（墨干后留下原轮廓的淡影）+ 水痕（湿印洇开的一圈） */",
    "  /* 过渡带按实测墨量收窄：爪印中心的墨量只有 0.15–0.5，带宽 0.30 时整枚印都落在带底、几乎看不见 */",
    "  float body = smoothstep(uPrintSoft, uPrintSoft + 0.14, dep.r + (grain - 0.5) * 0.07);",
    "  float pr = max(body * uPrintK, max(dep.r * uStainK, dep.g * uWetK));",
    "  vec3 c = mix(uBg, uPrint, pr);",
    "  float a = max(erase, pr);",
    "  /* 高光：只加亮（加性，不改墨色）。侧光给迎光面，环境项让整圈都读得出；",
    "     指数软压缩：落脚中心不炸、荡开的远环不灭；幅度被纸纹调制 */",
    "  float x = max(dot(slope, uLightDir), 0.0) * uHiK + length(slope) * uHiAmb;",
    "  /* 软底：快干的尾巴（x < 0.02）收干净，环带才利落，不留一层雾 */",
    "  float spec = (1.0 - exp(-x)) * smoothstep(0.02, 0.14, x) * (0.62 + 0.50 * grain);",
    "  gl_FragColor = vec4(min(c * a + uHi * spec, vec3(1.0)), min(a + spec, 1.0));",
    "}"
  ].join("\n");
}
