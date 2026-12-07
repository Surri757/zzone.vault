/**
 * 纸面层合成遍（画进猫画布，预乘 alpha）：
 *   - 啃痕：纸色（舞台底色）回填 —— 字墨按阈值回退 / 重新洇出；
 *   - 脚印：沉积通道（.r 墨量、.g 水）画成湿爪印；
 *   - 水波：只做位移（移动本层自己的采样位置）与高光，不改墨色。
 *
 * 两套坐标：
 *   - 屏幕 / 舞台坐标（y 向下，px）：字墨场与啃痕场用它（它们对应 DOM 标题）；
 *   - 地面坐标（y 向下，px，纵向已除以 sin 仰角）：水波与脚印用它 —— 猫踩在地面上，
 *     地面在屏幕上被压扁 sin(仰角) 倍，所以涟漪在屏幕上是椭圆，与猫的透视一致。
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
  "uGround",
  "uGroundY",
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
    "uniform vec2 uGround;",
    "uniform float uGroundY;",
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
    "vec2 toGround(vec2 p){ return vec2(p.x, p.y / uGroundY); }",
    "void main(){",
    "  /* 水波在地面坐标里：屏幕像素 → 地面 → 采样高度场 */",
    "  vec2 uv = toGround(vP) / uGround;",
    "  vec2 slope = waterSlope(uHeight, uv, uGrid) * uGrid / uGround;",
    "  slope.y *= uGroundY; /* 地面斜率换算回屏幕 */",
    "  vec2 d = slope * uRefract;",
    "  float dl = length(d);",
    "  if (dl > 1e-6) d *= uDispMax * (1.0 - exp(-dl / uDispMax)) / dl;",
    "  vec2 p2 = vP - d;",
    "  float inkF = texture2D(uInkField, p2 / uStage).r;",
    "  float bite = texture2D(uBite, p2 / uFieldSize).r;",
    "  /* 脚印只吃 35% 的位移：落地瞬间的位移达 2.5 px，会把趾垫间隙抹平；",
    "     留一点晃动感就够，形状必须保住（字墨 / 啃痕仍吃全量位移） */",
    "  vec4 dep = texture2D(uDeposit, toGround(vP - d * 0.35) / uGround);",
    "  float grain = paperGrain(vP);",
    "  float thr = bite * (uBiteK + uGrainK * grain);",
    "  float erase = (1.0 - smoothstep(thr - uSoft, thr + uSoft, inkF)) * smoothstep(uGate.x, uGate.y, inkF);",
    "  /* 脚印三层：浓墨（墨量低于阈值的边缘先干 → 从边缘往里收，阈值被纸纹扰动所以收得不规则）",
    "     + 水渍（墨干后留下原轮廓的淡影）+ 水痕（湿印洇开的一圈） */",
    "  float body = smoothstep(uPrintSoft, uPrintSoft + 0.14, dep.r + (grain - 0.5) * 0.07);",
    "  float pr = max(body * uPrintK, max(dep.r * uStainK, dep.g * uWetK));",
    "  vec3 c = mix(uBg, uPrint, pr);",
    "  float a = max(erase, pr);",
    "  /* 高光：只加亮（加性，不改墨色）。侧光给迎光面，环境项让整圈都读得出 */",
    "  float x = max(dot(slope, uLightDir), 0.0) * uHiK + length(slope) * uHiAmb;",
    "  float spec = (1.0 - exp(-x)) * smoothstep(0.02, 0.14, x) * (0.62 + 0.50 * grain);",
    "  gl_FragColor = vec4(min(c * a + uHi * spec, vec3(1.0)), min(a + spec, 1.0));",
    "}"
  ].join("\n");
}
