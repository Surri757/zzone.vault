/**
 * 「墨」入场着色器（WebGL1，手写零依赖）。
 *
 * 两遍：
 *   1. INK  —— 墨的模拟：毛细渗透（各向异性前沿 + 纸纤维）、水渍边、三道水痕、
 *              收束成字；输出 密度 / 湿度 / 浓度 / 实墨 四通道到离屏纹理。
 *   2. COMP —— 镜头与材质：景深（圆盘核模糊）、云母闪点的焦外圆盘、
 *              湿墨镜面高光（随干涸退去）、纸面各向异性高光、墨分五色与冷暖；
 *              纸纹也在这里画（与墨同在画布内，相机推近时纤维与墨严格同步）。
 *
 * 相机：推近在着色器里做（p = (s - origin) / cam + origin），DOM 侧不再有整屏 transform，
 * 因此纸纹遮罩不会被每帧重栅格 —— 这是「丝滑」的关键。
 */

export const VS = "attribute vec2 aPos;varying vec2 vUv;void main(){vUv=aPos*0.5+0.5;gl_Position=vec4(aPos,0.0,1.0);}";

const NOISE = [
  "float hash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }",
  "float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);",
  "  return mix(mix(hash(i), hash(i+vec2(1.0,0.0)), u.x), mix(hash(i+vec2(0.0,1.0)), hash(i+vec2(1.0,1.0)), u.x), u.y); }",
  "float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++){ s += a * vnoise(p); p = p * 2.02 + vec2(19.7, 7.3); a *= 0.5; } return s / 0.9375; }",
  "float gs(float x){ return exp(-x*x); }"
].join("\n");

/* 相机反变换：屏幕坐标 → 舞台坐标 */
const CAMERA = [
  "  vec2 s = vec2(vUv.x, 1.0 - vUv.y) * uRes;",
  "  vec2 p = (s - uOrigin) / uCam + uOrigin;"
].join("\n");

export const FS_INK = [
  "precision highp float;",
  "varying vec2 vUv;",
  "uniform vec2 uRes, uC, uAB, uOrigin;",
  "uniform float uCam, uBloom, uImpact, uGlyphK, uSharp, uConv, uRecede, uFocus, uAniso, uWet;",
  "uniform float uCreep, uStain, uDryCenter, uGlyphWet;",
  "uniform float uDropY, uDropA, uDropR, uDropS;",
  "uniform vec4 uGRect;",
  "uniform sampler2D uGlyph, uPaper;",
  "uniform float uPaperScale, uPaperMean, uPaperStd;",
  NOISE,
  "vec2 fiberDir(vec2 p){ float a = 0.16 * sin(p.x * 0.0042 + 0.7) + 0.11 * sin(p.y * 0.0061 + 1.9); return vec2(cos(a), sin(a)); }",
  "void main(){",
  CAMERA,
  "  vec2 q = (p - uC) / uAB;",
  "  float rad = length(q);",
  "  vec2 dir = q / max(rad, 1e-4);",
  "  vec2 guv = (p - uGRect.xy) / uGRect.zw;",
  "  bool inG = guv.x > 0.0 && guv.x < 1.0 && guv.y > 0.0 && guv.y < 1.0;",
  "  float ph = texture2D(uPaper, p / uPaperScale).a;",
  "  float hn = (ph - uPaperMean) / uPaperStd;",
  "  float dropA = 0.0;",
  "  if (uDropA > 0.001) {",
  "    vec2 dq = p - vec2(uC.x, uDropY);",
  "    float up = clamp(-dq.y / (uDropR * uDropS), 0.0, 1.0);",
  "    float wd = uDropR * (1.0 - 0.78 * up * up);",
  "    float hh = dq.y < 0.0 ? uDropR * uDropS : uDropR;",
  "    float dd2 = length(vec2(dq.x / max(wd, 0.01), dq.y / hh));",
  "    dropA = (1.0 - smoothstep(0.7, 1.0, dd2)) * uDropA;",
  "  }",
  "  if (rad > 2.2 && !inG && dropA < 0.001) { gl_FragColor = vec4(0.0); return; }",
  "  vec2 wq = q + 0.12 * (vec2(fbm(q * 1.5 + 2.3), fbm(q * 1.5 + 8.1)) - 0.5);",
  "  float dd0 = length(wq);",
  "  float along = dot(dir, fiberDir(p));",
  "  float aniso = 1.0 + uAniso * (along * along * 2.0 - 0.62);",
  "  float dd = dd0 / max(aniso, 0.25);",
  "  float lobes = fbm(q * 2.3 + 5.0);",
  "  float med = fbm(q * 7.0 + 13.0);",
  "  float str = smoothstep(0.35, 1.25, hn);",
  "  float fine = vnoise(p * 0.85) * 2.0 - 1.0;",
  "  float det = mix(1.0, 0.55, uFocus);",
  "  float r = uBloom * (1.0 + 0.07 * uCreep);",   /* 长尾：湿边继续极慢外爬 */
  "  float edge = r - dd - 0.26 * (lobes - 0.5) - 0.06 * (med - 0.5) - 0.030 * hn + 0.05 * str;",
  "  float body = smoothstep(0.0, 0.045, edge + 0.018 * hn + 0.012 * fine);",
  "  float fringe = smoothstep(-0.20, 0.03, edge + det * (0.05 * hn + 0.16 * str + 0.03 * fine)) * 0.36 * (1.0 + 0.6 * uCreep) * smoothstep(0.0, 0.25, r);",   /* 外圈清墨慢慢晕开 */
  "  float cov = body * 0.72 + fringe * (1.0 - body * 0.72);",
  "  float inner = 0.60 + 0.26 * (lobes - 0.5) + 0.16 * (med - 0.5) + det * (0.05 * hn + 0.14 * str + 0.05 * fine);",
  "  float wetCore = gs(dd / (0.28 * r + 0.04)) * 0.32 + gs(dd / (0.62 * r + 0.05)) * 0.16;",
  "  float stain = smoothstep(0.0, 0.010, edge) * (1.0 - smoothstep(0.010, 0.042, edge));",
  "  float rim = stain * (0.34 + 0.24 * uStain) + gs((edge - 0.035) / 0.028) * 0.16;",   /* 水渍边继续加深 */
  "  float depleted = 1.0 - 0.18 * smoothstep(0.035, 0.10, edge) * (1.0 - smoothstep(0.10, 0.26, edge));",
  "  float t1 = dd + 0.07 * (lobes - 0.5);",
  "  float t2 = dd + 0.09 * (med - 0.5);",
  "  float t3 = dd + 0.05 * (lobes - 0.5) + 0.06 * (med - 0.5);",
  "  float tide = gs((t1 - 0.40 * r) / (0.016 + 0.03 * (1.0 - r))) * 0.10",
  "             + gs((t2 - 0.68 * r) / (0.014 + 0.03 * (1.0 - r))) * 0.08",
  "             + gs((t3 - 0.90 * r) / (0.012 + 0.02 * (1.0 - r))) * 0.06;",
  "  float dens = cov * max((inner + wetCore + tide) * depleted + rim, 0.0) * smoothstep(0.0, 0.03, r);",
  "  vec4 g = texture2D(uGlyph, guv);",
  "  float halo = mix(g.g, g.b, 0.6);",
  "  float haloDens = halo * (1.05 + 0.18 * hn + 0.45 * str + 0.40 * (med - 0.5)) * mix(1.0, 0.55, smoothstep(0.3, 1.3, dd));",
  "  float outer = 1.0 - 0.92 * smoothstep(0.30, 1.05, dd) * uConv;",
  "  float wash = mix(dens * outer, haloDens * 1.05, uConv);",
  "  float field = mix(g.g, g.r, uSharp);",
  "  float wob = vnoise(p * 0.21) * 2.0 - 1.0;",
  "  float gn = 0.09 * hn + 0.12 * str + (med - 0.5) * 0.20 + wob * 0.13;",
  "  float near = smoothstep(0.15, 1.05, dd);",
  "  float thr = mix(0.66, 0.44, uGlyphK) + 0.34 * near * (1.0 - uGlyphK);",
  "  float glyphInk = smoothstep(thr - 0.06, thr + 0.06, field + gn * (1.0 - 0.65 * uSharp)) * uGlyphK;",
  "  float imp = uImpact * gs(length(p - uC) / (uDropR * 2.4)) * 0.55;",
  "  float solid = max(glyphInk, max(imp, dropA));",
  "  float tone = clamp(max(wash / 0.62, solid), 0.0, 1.0);",
  "  float wet = clamp(tone * (1.0 - uWet * (1.0 - 0.62 * tone)), 0.0, 1.0);",
  "  wet *= 1.0 - uDryCenter * (1.0 - smoothstep(0.15, 0.85, dd));",   /* 湿光泽从中心开始收干 */
  "  wet = mix(wet, wet * uGlyphWet, solid);",                          /* 笔画上的湿高光慢慢褪去 */
  "  gl_FragColor = vec4(clamp(wash, 0.0, 1.0), wet, tone, clamp(solid, 0.0, 1.0));",
  "}"
].join("\n");

export const FS_COMP = [
  "precision highp float;",
  "varying vec2 vUv;",
  "uniform vec2 uRes, uC, uAB, uOrigin;",
  "uniform float uCam, uDefocus, uLightX, uLightW, uLightK, uRecede, uSharp, uFade, uPaperK, uEdgeRecede, uTilt;",
  "uniform sampler2D uInk, uPaper, uFleck;",
  "uniform vec2 uOff[12];",
  "uniform float uPaperScale, uPaperMean, uPaperStd, uFleckCell, uFleckN;",
  "uniform vec3 uTone0, uTone1, uTone2, uTone3, uTone4, uWarm, uCool, uPaperCol;",
  "uniform vec4 uHalo;",   /* 墨晕圆：xy=圆心(舞台坐标) z=半径 w=强度 */
  NOISE,
  "vec3 toneColor(float t){",
  "  vec3 c = mix(uTone0, uTone1, smoothstep(0.04, 0.26, t));",
  "  c = mix(c, uTone2, smoothstep(0.26, 0.50, t));",
  "  c = mix(c, uTone3, smoothstep(0.50, 0.74, t));",
  "  c = mix(c, uTone4, smoothstep(0.74, 0.97, t));",
  "  return c;",
  "}",
  "void main(){",
  CAMERA,
  "  vec4 ink;",
  "  if (uDefocus < 0.004) {",
  "    ink = texture2D(uInk, vUv);",
  "  } else {",
  "    float rad = uDefocus * 2.6;",
  "    vec4 acc = vec4(0.0);",
  "    for (int i = 0; i < 12; i++) { acc += texture2D(uInk, vUv + uOff[i] * rad / uRes); }",
  "    ink = acc / 12.0;",
  "  }",
  "  float rad = length((p - uC) / uAB);",
  "  float washA = mix(0.50, 0.15, max(uRecede, uEdgeRecede * smoothstep(0.25, 1.15, rad)));",   /* 退墨从边缘开始变薄 */
  "  float glyphA = mix(0.92, 0.86, uSharp) * (1.0 - uRecede);",
  "  float a = max(ink.r * washA, ink.a * glyphA);",
  /* 墨晕圆：毛边由噪声决定（硬边圆是廉价的）；圆内是同一张墨的更淡一层，不引入新图 */
  "  float hn2 = vnoise(p * 0.045) * 14.0 + (vnoise(p * 0.21) - 0.5) * 6.0;",
  "  float hd = length(p - uHalo.xy) - uHalo.z + hn2;",
  "  float hm = (1.0 - smoothstep(-7.0, 7.0, hd)) * uHalo.w;",
  "  float hring = exp(-pow(hd / 3.5, 2.0)) * uHalo.w;",
  "  a = a * mix(1.0, 0.5, hm) + hring * 0.16;",
  "  vec3 col = mix(toneColor(ink.b), uTone0, hm * 0.55);",   /* 圆内往清墨偏 */
  "  float wc = vnoise(p * 0.0045 + 7.7);",
  "  col = mix(col, col * mix(uCool, uWarm, wc), 0.55);",
  "  vec2 puv = p / uPaperScale;",
  "  float ph = texture2D(uPaper, puv).a;",
  "  float hx = texture2D(uPaper, puv + vec2(1.0 / uPaperScale, 0.0)).a - ph;",
  "  float hy = texture2D(uPaper, puv + vec2(0.0, 1.0 / uPaperScale)).a - ph;",
  "  float micro = (ph - uPaperMean) / uPaperStd;",
  "  float microC = clamp(0.5 + 0.38 * micro, 0.0, 1.0);",
  "  float bx = p.x + (p.y - uC.y) * uTilt;",   /* 光角：指针驱动时随 y 微变 */
  "  float band = exp(-pow((bx - uLightX) / uLightW, 2.0)) * uLightK;",
  "  vec3 N = normalize(vec3(-hx * 6.0, -hy * 6.0, 1.0));",
  "  vec3 Ld = normalize(vec3(0.92, -0.32, 0.62));",
  "  vec3 H = normalize(Ld + vec3(0.0, 0.0, 1.0));",
  "  float aniso = pow(max(0.0, dot(N, H)), 26.0);",
  "  float paperSpec = band * (aniso * 1.3 * (0.35 + 0.65 * microC) + 0.16 * microC);",
  "  float wet = ink.g;",
  "  float wetSpec = band * pow(wet, 1.35) * (0.55 + 0.45 * microC) * 2.2;",
  "  float ambient = 0.05 * wet * microC;",
  "  float fleck = 0.0;",
  "  if (uLightK > 0.002) {",
  "    vec2 cell = floor(p / uFleckCell);",
  "    for (int j = -1; j <= 1; j++) {",
  "      for (int i = -1; i <= 1; i++) {",
  "        vec2 c2 = cell + vec2(float(i), float(j));",
  "        vec4 f = texture2D(uFleck, (mod(c2, uFleckN) + 0.5) / uFleckN);",
  "        if (f.a > 0.02) {",
  "          vec2 fc = (c2 + f.rg) * uFleckCell;",
  "          float d = length(p - fc);",
  "          float R = mix(0.75, 4.4, uDefocus) * (0.55 + 0.9 * f.b);",
  "          float disc = 1.0 - smoothstep(R - 0.7, R + 0.15, d);",
  "          float ring = mix(1.0, 0.72 + 0.5 * smoothstep(R * 0.5, R, d), uDefocus);",
  "          fleck += f.a * disc * ring;",
  "        }",
  "      }",
  "    }",
  "  }",
  "  float fleckLight = fleck * (band * 3.0 + 0.08 * uLightK);",
  "  float specA = paperSpec + wetSpec + ambient + fleckLight;",
  "  float aI = clamp(a + specA * (1.0 - a), 0.0, 1.0);",
  "  vec3 cI = (col * a + vec3(1.0, 0.98, 0.94) * specA) / max(aI, 1e-4);",
  "  float aP = uPaperK * ph;",
  "  float aAll = aI + aP * (1.0 - aI);",
  "  vec3 outCol = (cI * aI + uPaperCol * aP) / max(aAll, 1e-4);",
  "  float totalA = clamp(aAll, 0.0, 1.0) * uFade;",
  "  float dith = (hash(p) - 0.5) / 255.0;",
  "  gl_FragColor = vec4((outCol + dith) * totalA, totalA);",
  "}"
].join("\n");

export const INK_U = [
  "uRes", "uC", "uAB", "uOrigin", "uCam", "uBloom", "uImpact", "uGlyphK", "uSharp", "uConv", "uRecede", "uFocus", "uAniso", "uWet",
  "uDropY", "uDropA", "uDropR", "uDropS", "uGRect", "uGlyph", "uPaper", "uPaperScale", "uPaperMean", "uPaperStd",
  "uCreep", "uStain", "uDryCenter", "uGlyphWet"
];

export const COMP_U = [
  "uRes", "uC", "uAB", "uOrigin", "uCam", "uInk", "uPaper", "uFleck", "uOff", "uDefocus", "uLightX", "uLightW", "uLightK", "uRecede", "uSharp", "uFade", "uPaperK", "uEdgeRecede", "uTilt", "uHalo",
  "uPaperScale", "uPaperMean", "uPaperStd", "uFleckCell", "uFleckN",
  "uTone0", "uTone1", "uTone2", "uTone3", "uTone4", "uWarm", "uCool", "uPaperCol"
];

/** 12 点黄金角圆盘核（单位圆内），景深模糊用 */
export const DISC12 = (() => {
  const out: number[] = [];
  for (let i = 0; i < 12; i++) {
    const a = i * 2.39996323;
    const r = Math.sqrt((i + 0.5) / 12);
    out.push(Math.cos(a) * r, Math.sin(a) * r);
  }
  return out;
})();
