/**
 * 「墨」封面活猫 —— 着色器与色板（WebGL1 / GLSL ES 1.00）。
 *
 * 两遍：
 *   1. G  —— 猫体写进自己的离屏纹理：R = 墨的浓淡（1 = 受光的宣纸色，0 = 背光的浓墨）、
 *            G = 部位编号（轮廓线据此在耳 / 腿 / 尾的交界处起笔）、B = 深度、A = 线的粗细权重。
 *   2. C  —— 合成到封面画布：解析接触阴影（墨色，随离纸高度变淡变大）、五色墨阶、
 *            粗细抖动的墨线（屏幕空间取样，线宽由噪声与侧光带调制）。
 *
 * 纪律：不做高光、不做环境反射、不做菲涅尔边光；明暗只走「墨变浓」——
 * 从宣纸色插值到墨色，全部落在 5 个令牌（碳黑 / 宣纸 / 青玉 / 金 / 朱）的混合之内。
 */

type RGB = [number, number, number];

/** 5 个令牌色（与 app/globals.css 一致） */
export const TOKENS = {
  carbon: "#070906",
  paper: "#e5ddca",
  jade: "#7fb7a3",
  gold: "#bc9858",
  cinnabar: "#d45a42"
} as const;

const hex = (h: string): RGB => {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};
const mix = (a: RGB, b: RGB, k: number): RGB => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];

const carbon = hex(TOKENS.carbon);
const paper = hex(TOKENS.paper);
const jade = hex(TOKENS.jade);
const gold = hex(TOKENS.gold);

/**
 * 墨分五色（由淡到浓的墨色 = 由亮到暗）：
 *   t0 焦 = 宣纸（受光面）→ t1 浓 → t2 重 → t3 淡（偏青玉）→ t4 清（背光面，偏青的暗墨）
 * 墨线用更浓的一档；接触阴影用碳黑（墨色，不用纯黑）。
 */
export const PALETTE = {
  t0: paper,
  t1: mix(paper, carbon, 0.1),
  t2: mix(paper, carbon, 0.35),
  t3: mix(mix(paper, carbon, 0.35), mix(jade, carbon, 0.6), 0.4),
  t4: mix(carbon, jade, 0.24),
  ink: mix(carbon, jade, 0.06),
  jade,
  gold,
  shadow: carbon
} as const;

/** 接触阴影最多 18 个遮挡体：4 爪 + 6 个躯干节点 + 头 + 6 个尾节点 */
export const OCC_MAX = 18;

/** 12 个取样方向（单位圆上，带一点不规则，线缘才不呆板） */
export const TAPS = (() => {
  const out: number[] = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 + 0.21 * Math.sin(i * 2.7);
    out.push(Math.cos(a), Math.sin(a));
  }
  return out;
})();

/** 主光方向（舞台坐标：x 右、y 下、h 上），与封面纸面的侧光同一个向量 */
export const LIGHT: RGB = (() => {
  const v: RGB = [0.92, -0.32, 0.62];
  const l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
})();

/** 影子顺着光往左下偏：每 1 px 高度偏移（x, y）；只取三成，影子要紧贴脚下才不显得飘 */
export const SHADOW_DIR: [number, number] = [(LIGHT[0] / LIGHT[2]) * 0.3, (LIGHT[1] / LIGHT[2]) * 0.3];

const NOISE = [
  "float hash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }",
  "float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);",
  "  return mix(mix(hash(i), hash(i+vec2(1.0,0.0)), u.x), mix(hash(i+vec2(0.0,1.0)), hash(i+vec2(1.0,1.0)), u.x), u.y); }",
  "float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++){ s += a * vnoise(p); p = p * 2.02 + vec2(19.7, 7.3); a *= 0.5; } return s / 0.9375; }"
].join("\n");

/* ============================ 第一遍：猫体 → G 缓冲 ============================ */

export const VS_G = [
  "attribute vec3 aPos;",
  "attribute vec3 aNrm;",
  "attribute vec3 aAux;",
  "uniform vec2 uRes, uOrigin;",
  "uniform float uCam;",
  "uniform vec2 uView, uViewD, uDepth;",
  "varying vec3 vNrm, vAux, vW;",
  "varying float vDepth;",
  "void main(){",
  "  vec2 s = vec2(aPos.x + aPos.z * uView.x, aPos.y - aPos.z * uView.y);",
  "  vec2 q = (s - uOrigin) * uCam + uOrigin;",
  "  float dn = clamp((aPos.y * uViewD.x + aPos.z * uViewD.y - uDepth.x) * uDepth.y, 0.0, 1.0);",
  "  vDepth = dn; vNrm = aNrm; vAux = aAux; vW = aPos;",
  "  gl_Position = vec4(q.x / uRes.x * 2.0 - 1.0, 1.0 - q.y / uRes.y * 2.0, 1.0 - 2.0 * dn, 1.0);",
  "}"
].join("\n");

export const FS_G = [
  "precision highp float;",
  "varying vec3 vNrm, vAux, vW;",
  "varying float vDepth;",
  "uniform vec3 uL, uV;",
  "uniform float uLightX, uLightW, uLightK, uTilt, uPivotY;",
  "void main(){",
  "  vec3 N = normalize(vNrm);",
  "  float ndl = dot(N, uL);",
  /* 基础光：右前上方的柔和侧光（猫始终有受光面与背光面）+ 朝上的天光 + 纸面补光（脸与朝相机的面落在中间调） */
  "  float amb = 0.30 + 0.34 * (0.5 + 0.5 * N.z) + 0.16 * max(0.0, dot(N, uV));",
  "  float d = 0.35 * amb + 0.65 * (0.5 + 0.5 * dot(N, vec3(0.62, 0.18, 0.76)));",
  /* 上限留出余量：受光面也不顶到纯宣纸色，笔痕与颗粒才显不出来 */
  "  d = smoothstep(0.10, 1.12, d);",
  /* 侧光带：沿光线反推纸面上的落点，条带因此会「爬」到猫身上，而不是贴在屏幕上 */
  "  vec2 paper = vW.xy + vW.z * uL.xy / uL.z;",
  "  float e = (paper.x + (paper.y - uPivotY) * uTilt - uLightX) / uLightW;",
  "  float band = exp(-e * e) * uLightK;",
  /* 侧光带扫到：受光面推到宣纸色，背光面墨更浓 */
  "  float lit = max(0.0, ndl);",
  "  d += band * (lit * 0.9 * (1.0 - d) - 0.12 * (1.0 - lit) * d);",
  /* 部位墨色偏置：背深腹浅、关节积墨（vAux.z 越小墨越浓） */
  "  d *= 0.62 + 0.62 * vAux.z;",
  "  gl_FragColor = vec4(clamp(d, 0.0, 1.0), vAux.x / 32.0, vDepth, vAux.y);",
  "}"
].join("\n");

/* ============================ 第二遍：合成到封面画布 ============================ */

export const VS_C = [
  "attribute vec2 aPos;",
  "uniform vec4 uBox;",
  "uniform vec2 uRes;",
  "varying vec2 vS;",
  "void main(){",
  "  vec2 s = mix(uBox.xy, uBox.zw, aPos * 0.5 + 0.5);",
  "  vS = s;",
  "  gl_Position = vec4(s.x / uRes.x * 2.0 - 1.0, 1.0 - s.y / uRes.y * 2.0, 0.0, 1.0);",
  "}"
].join("\n");

export const FS_C = [
  "precision highp float;",
  "varying vec2 vS;",
  "uniform sampler2D uG;",
  "uniform vec2 uRes, uOrigin, uAnchor, uShadowDir, uRot;",
  "uniform float uCam, uLine, uTime, uPx, uShadowK;",
  "uniform vec3 uT0, uT1, uT2, uT3, uT4, uInk, uJade, uGold, uShadowCol;",
  "uniform vec4 uOcc[18];",
  "uniform float uOccK[18];",
  "uniform float uLightX, uLightW, uLightK, uTilt, uPivotY;",
  "uniform vec2 uTap[12];",
  "uniform vec4 uWh[6];",
  "uniform vec3 uWhD[6];",
  NOISE,
  "vec3 toneColor(float t){",
  "  vec3 c = mix(uT4, uT3, smoothstep(0.0, 0.22, t));",
  "  c = mix(c, uT2, smoothstep(0.22, 0.46, t));",
  "  c = mix(c, uT1, smoothstep(0.46, 0.72, t));",
  "  c = mix(c, uT0, smoothstep(0.72, 1.0, t));",
  "  return c;",
  "}",
  /* 解析接触阴影：每个遮挡体是一团墨影，离纸越高越淡、越大，并顺着光往左下偏 */
  "float shadow(vec2 p){",
  "  float keep = 1.0;",
  "  float wob = 1.0 + 0.18 * (vnoise(p * 0.07 + 2.0) - 0.5);",
  "  for (int i = 0; i < 18; i++) {",
  "    vec4 o = uOcc[i];",
  "    float h = max(o.z, 0.0);",
  "    vec2 c = o.xy - uShadowDir * h;",
  "    float r = o.w * (1.0 + 0.3 * h / o.w) * wob;",
  "    vec2 q = (p - c) / vec2(r, r * 0.8);",
  "    float a = uOccK[i] * (1.0 - smoothstep(0.3, 1.0, length(q))) / (1.0 + h / (o.w * 2.2));",
  "    keep *= 1.0 - clamp(a, 0.0, 1.0);",
  "  }",
  "  return 1.0 - keep;",
  "}",
  /* 胡须：6 根细墨线（根粗梢细）。根点被更近的部位挡住时整根不画 */
  "float whisk(vec2 p){",
  "  float m = 0.0;",
  "  for (int i = 0; i < 6; i++) {",
  "    vec4 sg = uWh[i];",
  "    vec3 wd = uWhD[i];",
  "    vec4 rc = texture2D(uG, vec2(sg.x / uRes.x, 1.0 - sg.y / uRes.y));",
  "    float vis = max(1.0 - step(0.004, rc.a), step(wd.x - 0.05, rc.b)) * wd.z;",
  "    vec2 pa = p - sg.xy;",
  "    vec2 ba = sg.zw - sg.xy;",
  "    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-4), 0.0, 1.0);",
  "    float w = wd.y * (1.0 - 0.6 * h);",
  "    m = max(m, vis * (1.0 - smoothstep(w * 0.5 - 0.3, w * 0.5 + 0.8, length(pa - ba * h))));",
  "  }",
  "  return m;",
  "}",
  "void main(){",
  "  vec2 guv = vec2(vS.x / uRes.x, 1.0 - vS.y / uRes.y);",
  "  vec2 p = (vS - uOrigin) / uCam + uOrigin;",
  "  vec2 q = p - uAnchor;",
  "  vec4 c = texture2D(uG, guv);",
  "  float cov = step(0.004, c.a);",
  "  float d = c.r;",
  "  float id = c.g * 32.0;",
  "  float e = (p.x + (p.y - uPivotY) * uTilt - uLightX) / uLightW;",
  "  float band = exp(-e * e) * uLightK;",
  "  float n1 = vnoise(q * 0.05 + vec2(uTime * 0.11, 3.7));",
  "  float n2 = vnoise(q * 0.37 + vec2(9.1, uTime * 0.07));",
  "  float n3 = vnoise(q * 0.19 + vec2(5.3, 1.7));",
  /* 线宽：噪声 = 笔锋压力（一顿一挫）；背光侧更粗；光带扫到的地方更粗（轮廓线随光带抖动） */
  "  float w = uLine * (0.3 + 1.2 * n1 + 0.4 * n3) * (1.0 + 0.85 * band);",
  "  if (cov > 0.5) w *= c.a * (0.85 + 0.6 * (1.0 - d));",
  "  w = max(w, 0.7 * uPx);",
  "  float fIn = 0.0, fOut = 0.0, fId = 0.0, fDp = 0.0, lwN = 0.0;",
  "  for (int i = 0; i < 12; i++) {",
  "    float rr = w * (0.7 + 0.6 * vnoise(q * 0.55 + uTap[i] * 2.3));",
  "    vec4 t = texture2D(uG, guv + uTap[i] * rr / uRes);",
  "    float tc = step(0.004, t.a);",
  "    fIn += tc; fOut += 1.0 - tc;",
  "    lwN = max(lwN, t.a * tc);",
  "    fId += step(0.02, abs(t.g - c.g)) * tc * cov;",
  "    fDp += step(0.1, abs(t.b - c.b)) * tc * cov;",
  "  }",
  "  fIn /= 12.0; fOut /= 12.0; fId /= 12.0; fDp /= 12.0;",
  "  float sil = cov > 0.5 ? smoothstep(0.03, 0.38, fOut) : smoothstep(0.03, 0.38, fIn) * mix(0.5, 1.0, lwN);",
  "  float crease = cov * max(smoothstep(0.06, 0.4, fId) * 0.8, smoothstep(0.1, 0.45, fDp) * 0.5);",
  "  float la = max(sil, crease) * (0.8 + 0.2 * n2);",
  "  la *= 1.0 - 0.3 * smoothstep(0.62, 0.9, vnoise(q * 1.1 + 17.0)) * (1.0 - cov);",
  /* 笔痕：顺着躯干方向拉长的浓淡不匀 + 纸面颗粒 */
  "  vec2 bq = vec2(q.x * uRot.x + q.y * uRot.y, q.y * uRot.x - q.x * uRot.y);",
  "  float dm = d + (fbm(bq * vec2(0.018, 0.085) + 4.0) - 0.5) * 0.42 + (vnoise(q * 0.8) - 0.5) * 0.1;",
  "  dm -= 0.2 * smoothstep(0.1, 0.5, fOut) * cov;",
  "  vec3 body = toneColor(clamp(dm, 0.0, 1.0));",
  /* 两眼都是哑光青玉（去掉抢眼的金）；瞳、鼻、口是浓墨 */
  "  if (id > 9.5 && id < 11.5) body = mix(uJade, uT4, 0.62 + (1.0 - d) * 0.3);",
  "  else if (id > 11.5) body = uInk;",
  "  float ba = smoothstep(0.0, 0.3, c.a);",
  "  vec3 col = mix(body, uInk, la);",
  "  float a = max(ba, la);",
  "  float wa = whisk(vS);",
  "  col = mix(col, uInk, wa);",
  "  a = max(a, wa);",
  "  float sa = shadow(p) * uShadowK * (1.0 - a);",
  "  gl_FragColor = vec4(col * a + uShadowCol * sa, a + sa);",
  "}"
].join("\n");

export const G_U = [
  "uRes", "uOrigin", "uCam", "uView", "uViewD", "uDepth", "uL", "uV",
  "uLightX", "uLightW", "uLightK", "uTilt", "uPivotY"
];

export const C_U = [
  "uG", "uBox", "uRes", "uOrigin", "uAnchor", "uShadowDir", "uRot", "uCam", "uLine", "uTime", "uPx", "uShadowK",
  "uT0", "uT1", "uT2", "uT3", "uT4", "uInk", "uJade", "uGold", "uShadowCol",
  "uOcc", "uOccK", "uLightX", "uLightW", "uLightK", "uTilt", "uPivotY", "uTap",
  "uWh", "uWhD"
];
