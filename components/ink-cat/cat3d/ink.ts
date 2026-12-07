/**
 * 新猫 —— 水墨着色器（GLSL，自写）。
 *
 * 墨分五色：受光面宣纸色 → 背光面浓墨，全部落在 5 个令牌（碳黑 / 宣纸 / 青玉 / 金 / 朱）的混合之内。
 * 奶牛猫：黑部用浓墨但保留受光层次（封面底色是碳黑，全黑会看不见）；
 *        白部不能融进宣纸底 —— 白毛处有淡墨的体积、暗部与边缘线。
 * 光照方向跟随封面的侧光带（uLightX / uLightW / uLightK / uTilt / uPivotY）。
 * 投影、脚印、水波沿用同一套着色语言（water / integrate 模块，不改）。
 */

export const TOKENS = {
  carbon: "#070906",
  paper: "#e5ddca",
  jade: "#7fb7a3",
  gold: "#bc9858",
  cinnabar: "#d45a42"
} as const;

const hex = (h: string): [number, number, number] => {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};
const mix = (a: [number, number, number], b: [number, number, number], k: number): [number, number, number] => [
  a[0] + (b[0] - a[0]) * k,
  a[1] + (b[1] - a[1]) * k,
  a[2] + (b[2] - a[2]) * k
];

const carbon = hex(TOKENS.carbon);
const paper = hex(TOKENS.paper);
const jade = hex(TOKENS.jade);
const gold = hex(TOKENS.gold);
const cinnabar = hex(TOKENS.cinnabar);

/** 墨分五色（由淡到浓 = 由亮到暗） */
export const PALETTE = {
  t0: paper,
  t1: mix(paper, carbon, 0.1),
  t2: mix(paper, carbon, 0.35),
  t3: mix(carbon, jade, 0.35),
  t4: mix(carbon, jade, 0.05),
  ink: mix(carbon, jade, 0.06),
  jade,
  gold,
  cinnabar,
  shadow: carbon
} as const;

const NOISE = [
  "float hash3(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }",
  "float noise3(vec3 x){",
  "  vec3 i = floor(x), f = fract(x);",
  "  f = f * f * (3.0 - 2.0 * f);",
  "  return mix(mix(mix(hash3(i), hash3(i + vec3(1,0,0)), f.x), mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),",
  "             mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x), mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y), f.z);",
  "}",
  "float hash2(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }",
  "float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);",
  "  return mix(mix(hash2(i), hash2(i+vec2(1.0,0.0)), u.x), mix(hash2(i+vec2(0.0,1.0)), hash2(i+vec2(1.0,1.0)), u.x), u.y); }"
].join("\n");

/**
 * 奶牛猫的黑白分布（猫局部坐标，厘米：x 前、y 左、z 上；吻端 +16.6、尾尖 -56、肩高 24.5）。
 * 返回 1 = 白，0 = 黑。分布规律来自 .ink-verify/cat3d-research.md：
 *   黑背黑头；白胸白腹、白喉；四肢白袜；吻部与下颌白；面部白 blaze；尾巴黑、尾尖可白。
 * 个体差异由 uMask 四个量控制（blaze 半宽 / 前肢袜高 / 后肢袜高 / 尾尖白），边界用毛流噪声扰动成圆润色块。
 */
const COAT = [
  /* 注意：GLSL 的 smoothstep 在 edge0 >= edge1 时是未定义行为，所有「反向」的过渡都写成 1 - smoothstep(小, 大, x) */
  "float coatMask(vec3 p, vec3 nrm, vec4 m, float seed){",
  "  float n = (noise3(p * 0.36 + seed * 37.0) - 0.5) * 0.85 + (noise3(p * 0.95 + seed * 11.0) - 0.5) * 0.28;",
  "  float w = 0.0;",
  /* 白腹：覆盖侧面下半部与朝下的面。从斜上方看，朝下的面背向相机看不到，
     只有侧面偏下那一带是可见的 —— 只判「朝下」的话站姿时腹部根本露不出来 */
  "  float down = 1.0 - smoothstep(-0.5, 0.12, nrm.z + n * 0.12);",
  "  w = max(w, down * smoothstep(-17.0, -11.0, p.x));",
  /* 白胸：胸前、朝前的面（朝下的面从斜上方看不到） */
  "  w = max(w, smoothstep(1.6, 5.2, p.x + n * 0.45) * (1.0 - smoothstep(-0.1, 0.35, nrm.x + n * 0.1)));",
  /* 白喉：颈下、朝前下 */
  "  w = max(w, smoothstep(7.6, 10.2, p.x + n * 0.25) * (1.0 - smoothstep(0.0, 0.45, nrm.x + nrm.z * 0.6 + n * 0.1)) * (1.0 - smoothstep(26.5, 28.5, p.z)));",
  /* 吻与下颌白 */
  "  w = max(w, smoothstep(11.8, 13.0, p.x + n * 0.2) * (1.0 - smoothstep(30.4, 31.4, p.z + n * 0.2)));",
  /* 面部 blaze：两眼之间向上的一道白 */
  "  w = max(w, (1.0 - smoothstep(m.x - 0.3, m.x + 0.55, abs(p.y) + n * 0.22)) * smoothstep(10.4, 11.8, p.x) * smoothstep(26.8, 28.4, p.z));",
  /* 白袜：前肢与后肢袜高不同 */
  "  float sock = p.x > -10.0 ? m.y : m.z;",
  "  w = max(w, 1.0 - smoothstep(sock - 0.6, sock + 0.9, p.z + n * 0.4));",
  /* 尾尖白 */
  "  w = max(w, (1.0 - smoothstep(-52.5, -49.5, p.x + n * 0.7)) * m.w);",
  "  return clamp(w, 0.0, 1.0);",
  "}"
].join("\n");

const TONE = [
  "vec3 toneColor(float t){",
  "  vec3 c = mix(uT4, uT3, smoothstep(0.0, 0.22, t));",
  "  c = mix(c, uT2, smoothstep(0.22, 0.46, t));",
  "  c = mix(c, uT1, smoothstep(0.46, 0.72, t));",
  "  c = mix(c, uT0, smoothstep(0.72, 1.0, t));",
  "  return c;",
  "}"
].join("\n");

/** 顶点着色器：three.js 蒙皮 + 封面镜头推近（与墨层同一个变换） */
export const VS_BODY = [
  "#include <common>",
  "#include <skinning_pars_vertex>",
  "uniform vec2 uRes, uOrigin;",
  "uniform float uCam;",
  "uniform float uOutline;",
  "varying vec3 vLocal;",
  "varying vec3 vNrm;",
  "varying vec3 vViewN;",
  "void main(){",
  "  #include <beginnormal_vertex>",
  "  #include <skinbase_vertex>",
  "  #include <skinnormal_vertex>",
  "  #include <begin_vertex>",
  "  #include <skinning_vertex>",
  "  /* 花纹按绑定姿态的坐标算：蒙皮后的坐标随姿态变化，黑白会在帧与帧之间跳色 */",
  "  vLocal = position;",
  "  vNrm = objectNormal;",
  "  vViewN = normalize(normalMatrix * objectNormal);",
  "  vec4 clip = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);",
  "  /* 描边（inverted hull）：沿屏幕空间的法线外扩，线宽在屏幕上是固定的 */",
  "  if (uOutline > 0.0) {",
  /* 法线退化（蒙皮后长度为 0）时不能 normalize：会把顶点固定推向 +x，拉出直边大三角形 */
  "    vec2 dir = vViewN.xy;",
  "    float dl = length(dir);",
  "    dir = dl > 1e-4 ? dir / dl : vec2(0.0);",
  /* 只给轮廓附近的面外扩：背向相机的面（趴下时腹部朝下）外扩后会从身体下方露出来，
     变成一片浅色多边形（盲测：7 张「腹部下方挂一块浅青灰色扁平多边形」） */
  "    dir *= 1.0 - smoothstep(0.22, 0.62, abs(vViewN.z));",
  "    clip.xy += dir * uOutline / uRes * 2.0 * clip.w;",
  "  }",
  "  vec2 s = vec2((clip.x * 0.5 + 0.5) * uRes.x, (1.0 - (clip.y * 0.5 + 0.5)) * uRes.y);",
  "  vec2 q = (s - uOrigin) * uCam + uOrigin;",
  "  clip.xy = vec2(q.x / uRes.x * 2.0 - 1.0, 1.0 - q.y / uRes.y * 2.0);",
  "  gl_Position = clip;",
  "}"
].join("\n");

/** 片元着色器：身体（uOutline = 0）与描边（uOutline > 0）共用一套墨色与花纹 */
export const FS_BODY = [
  "precision highp float;",
  "uniform vec3 uL, uV;",
  "uniform float uLightX, uLightW, uLightK, uTilt, uPivotY, uTime, uOutline;",
  "uniform vec3 uT0, uT1, uT2, uT3, uT4, uInk, uJade;",
  "uniform vec3 uCoat;",
  "uniform vec4 uMask;",
  "varying vec3 vLocal;",
  "varying vec3 vNrm;",
  "varying vec3 vViewN;",
  NOISE,
  COAT,
  TONE,
  "void main(){",
  "  vec3 N = normalize(vNrm);",
  "  float white = coatMask(vLocal, N, uMask, uCoat.y);",
  "  /* —— 明暗：基础光（右前上方的柔和侧光）+ 朝上的天光 + 朝相机的补光 —— */",
  "  float amb = 0.30 + 0.34 * (0.5 + 0.5 * N.z) + 0.16 * max(0.0, dot(N, uV));",
  "  float d = 0.35 * amb + 0.65 * (0.5 + 0.5 * dot(N, vec3(0.62, 0.18, 0.76)));",
  "  d = smoothstep(0.10, 1.12, d);",
  /* 侧光带：沿光线反推纸面落点，条带会「爬」到猫身上 */
  "  vec2 paper = vLocal.xy + vLocal.z * uL.xy / uL.z;",
  "  float e = (paper.x + (paper.y - uPivotY) * uTilt - uLightX) / uLightW;",
  "  float band = exp(-e * e) * uLightK;",
  "  float lit = max(0.0, dot(N, uL));",
  "  d += band * (lit * 0.9 * (1.0 - d) - 0.12 * (1.0 - lit) * d);",
  /* —— 墨色：黑部浓墨（仍保留受光层次，否则在碳黑底上看不见）；白部宣纸色带淡墨体积 —— */
  "  float dv = mix(0.005 + 0.08 * d, 0.46 + 0.4 * d, white);",
  /* 笔痕：顺着身体方向的浓淡不匀 + 纸面颗粒 */
  "  float grain = ((vnoise(vLocal.xy * 1.9 + vLocal.z * 1.3) - 0.5) * 0.09 + (vnoise(vLocal.xy * 0.42) - 0.5) * 0.14) * mix(0.28, 1.0, white);",
  "  dv = clamp(dv + grain, 0.0, 1.0);",
  "  vec3 col = toneColor(dv);",
  "  if (uOutline > 0.0) {",
  /* 描边：白部用浓墨线；黑部用淡墨（宣纸色）勾边，轮廓才从碳黑底里分离出来 */
  "    vec3 line = mix(uT1, uInk, white);",
  "    float a = mix(0.55, 0.92, white);",
  "    gl_FragColor = vec4(line * a, a);",
  "    return;",
  "  }",
  "  gl_FragColor = vec4(col, 1.0);",
  "}"
].join("\n");

/** 眼睛：青玉色 + 竖缝瞳孔；眨眼时眼睑合上 */
export const FS_EYE = [
  "precision highp float;",
  "uniform vec3 uJade, uInk, uT0;",
  "uniform float uBlink;",
  "varying vec2 vUv;",
  "void main(){",
  "  vec2 q = vUv * 2.0 - 1.0;",
  "  /* 竖缝瞳孔：宽度随环境亮度变化，这里固定成一条窄缝 */",
  "  float pupil = 1.0 - smoothstep(0.30, 0.44, abs(q.x));",
  "  float open = 1.0 - uBlink;",
  "  if (abs(q.y) > open) { gl_FragColor = vec4(uInk, 1.0); return; }",
  "  /* 眼白用压暗的青玉（纯青玉在墨底上太亮，不像猫眼） */",
  "  vec3 c = mix(mix(uJade, uInk, 0.42), uInk, pupil * 0.95);",
  "  /* 高光：瞳孔旁的一点宣纸色 */",
  "  c = mix(c, uT0, smoothstep(0.22, 0.05, length(q - vec2(0.26, 0.3))) * 0.7);",
  "  gl_FragColor = vec4(c, 1.0);",
  "}"
].join("\n");

export const VS_EYE = [
  "varying vec2 vUv;",
  "void main(){",
  "  vUv = uv;",
  "  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);",
  "}"
].join("\n");

/** 接触阴影：解析遮挡体（爪 / 躯干 / 头 / 尾），离纸越高越淡越大，顺着光往左下偏 */
export const FS_SHADOW = [
  "precision highp float;",
  "uniform vec4 uOcc[14];",
  "uniform float uOccK[14];",
  "uniform vec2 uShadowDir, uRes;",
  "uniform vec3 uShadowCol;",
  "uniform float uCam;",
  "varying vec2 vS;",
  NOISE,
  "void main(){",
  "  float keep = 1.0;",
  "  float wob = 1.0 + 0.18 * (vnoise(vS * 0.07 + 2.0) - 0.5);",
  "  for (int i = 0; i < 14; i++) {",
  "    vec4 o = uOcc[i];",
  "    float h = max(o.z, 0.0);",
  "    vec2 c = o.xy - uShadowDir * h;",
  "    float r = o.w * (1.0 + 0.3 * h / o.w) * wob;",
  "    vec2 q = (vS - c) / vec2(r, r * 0.8);",
  "    float a = uOccK[i] * (1.0 - smoothstep(0.3, 1.0, length(q))) / (1.0 + h / (o.w * 2.2));",
  "    keep *= 1.0 - clamp(a, 0.0, 1.0);",
  "  }",
  "  float sa = (1.0 - keep) * 0.85;",
  "  gl_FragColor = vec4(uShadowCol * sa, sa);",
  "}"
].join("\n");

export const VS_SHADOW = [
  "uniform vec4 uBox;",
  "uniform vec2 uRes;",
  "varying vec2 vS;",
  "void main(){",
  "  vec2 s = mix(uBox.xy, uBox.zw, position.xy * 0.5 + 0.5);",
  "  vS = s;",
  "  gl_Position = vec4(s.x / uRes.x * 2.0 - 1.0, 1.0 - s.y / uRes.y * 2.0, 0.0, 1.0);",
  "}"
].join("\n");
