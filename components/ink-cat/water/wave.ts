/**
 * 波动方程（线性，多源自然叠加干涉）。
 *
 *   ∂h/∂t = v
 *   ∂v/∂t = c²∇²h − κh − v/τ
 *
 * 离散（辛欧拉 = 蛙跳，每步固定 dt）：
 *   lap = ax·(hL + hR − 2h) + ay·(hD + hU − 2h)      ax = (c·dt/dx)²，ay = (c·dt/dy)²
 *   v'  = (v + lap − κ·dt²·h) · damp                  damp = exp(−dt/τ)，按步不按帧
 *   h'  = h + v'
 *
 * 稳定条件：ax + ay ≤ 1（这里留到 0.72）。dx = 舞台宽 / 网格，dy = 舞台高 / 网格 ——
 * 网格是正方形纹理，但格子在舞台空间里各向异性，所以两个轴的系数分开算，波速在纸面上才是各向同性的。
 *
 * 边界：四周海绵层（宽度随网格分档），逐层衰减 h 与 v —— 宣纸没有池壁，波不许从画布边弹回来。
 * 注入：零均值的墨西哥帽速度冲量（中心下压、周围上抬），积分不为零的注入会留下永久净位移。
 * 死区：只在接近静止（16 个量化级以内）时每步减去 1 个量化级，让 16 位定点里的尾巴真正归零，
 *       而不是卡在 1 个量化级上。超过这个范围不碰 —— 死区带符号，在大振幅区持续作用会破坏线性叠加
 *       （实测 h(A+B) 与 h(A)+h(B) 的偏差会从 1e-4 涨到 3.6e-3）。16 个量化级 = 满量程的 0.05%。
 */

/** 固定模拟步长（秒）。不拿真实帧间隔当 dt：掉帧时补步，而不是把 dt 放大去越过 CFL。 */
export const DT = 1 / 120;
/** 单次 step() 最多补几步；再多就丢掉积压（宁可水波变慢，也不越过 CFL）。 */
export const MAX_STEPS = 5;
/** CFL 余量：(c·dt)²·(1/dx² + 1/dy²) ≤ 0.85² = 0.72 < 1 */
export const CFL_SAFETY = 0.85;
/** 波速目标：每秒走舞台短边的 42%（CFL 不够时按 CFL 取，慢一点但绝不发散） */
export const C_TARGET = 0.42;
/** 波速上限 px/s */
export const C_MAX = 1400;
/** 速度 e 折时间（秒）。每步阻尼 = exp(−DT/τ)，所以 1 步/帧与 4 步/帧的视觉时长一致。
 *  取 0.45：四只脚每 0.1–0.25 s 落一只，τ=0.9 时十几只脚的环同时活着、叠成一片干涉包络，
 *  读不出「由脚丫中心向外扩散」；τ=0.45 时只有最近三四只脚的环还在，最新那一圈才读得出来。 */
export const DAMP_TAU = 0.45;
/** 纸面回复力（1/s²）：给长波一个截止频率，并让净位移（DC）振荡着衰减掉 */
export const KAPPA = 5;
/** 速度通道量程（高度/秒）。读回速度时乘它。 */
export const V_MAX = 16;
/** 海绵层宽度：网格的 6%，不少于 8 纹素 */
export const SPONGE_FRAC = 0.06;
export const SPONGE_MIN = 8;
/** 海绵层强度（三次方斜坡：入口平滑、边缘够狠） */
export const SPONGE_K = 0.35;
/**
 * 纸纤维各向异性：ay 乘这个系数 —— 顺着纤维（横向）波速快、垂直纤维慢。
 * 只减不增：ax + ay 只会变小，CFL 余量更宽，绝不发散。
 */
export const ANISO_Y = 0.78;
/** 纸纹对局部刚度的调制下限（1 = 均匀纸）：纤维密的地方水走得快 */
export const FIBER_LO = 0.72;
/** 纸纹对局部阻尼的调制上限：局部速度 e 折时间变成 τ / (1 + 它 · 纸纹)，稀处干得快 */
export const FIBER_ABSORB = 0.8;
/** 每步死区：高度 1 个量化级；速度 1 个量化级（换算成每步位移） */
export const EPS_H = 1 / 32767.5;
export const EPS_V = (V_MAX * DT) / 32767.5;
/** 一次注入最多几个高斯（WebGL1 循环界必须是常量） */
export const MAX_SPLATS = 8;

export interface WaveConst {
  /** 实际波速 px/s */
  c: number;
  dx: number;
  dy: number;
  ax: number;
  ay: number;
  damp: number;
  kappa: number;
  spongeW: number;
  epsH: number;
  epsV: number;
  /** 小于这个半径的扰动会在网格上混叠，注入前抬到它 */
  minRadius: number;
}

export function waveConst(w: number, h: number, grid: number): WaveConst {
  const dx = w / grid;
  const dy = h / grid;
  const inv = Math.sqrt(1 / (dx * dx) + 1 / (dy * dy));
  const c = Math.min(CFL_SAFETY / (DT * inv), C_TARGET * Math.min(w, h), C_MAX);
  const ax = (c * DT) / dx;
  const ay = (c * DT) / dy;
  return {
    c,
    dx,
    dy,
    ax: ax * ax,
    /* 各向异性只削 y 轴：波前是椭圆而不是标准圆环（ax + ay 只减不增，CFL 更安全） */
    ay: ay * ay * ANISO_Y,
    damp: Math.exp(-DT / DAMP_TAU),
    kappa: KAPPA * DT * DT,
    spongeW: Math.max(SPONGE_MIN, Math.round(grid * SPONGE_FRAC)),
    epsH: EPS_H,
    epsV: EPS_V,
    minRadius: 1.5 * Math.max(dx, dy)
  };
}

/** 片元着色器主体（精度行与常量由 index.ts 按档位拼在前面） */
export const WAVE_BODY = [
  "uniform sampler2D uPrev;",
  "uniform vec2 uStage;",
  "uniform float uGrid;",
  "uniform vec2 uTexel;",
  "uniform vec2 uA;",
  "uniform float uKappa;",
  "uniform float uDamp;",
  "uniform vec2 uSponge;",
  "uniform vec2 uEps;",
  "uniform vec2 uVScale;",
  "uniform vec2 uFiber;",
  "uniform vec4 uSplat[8];",
  "uniform float uSplatAmp[8];",
  "varying vec2 vUv;",
  "float wHash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }",
  "float wNoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);",
  "  return mix(mix(wHash(i), wHash(i+vec2(1.0,0.0)), u.x), mix(wHash(i+vec2(0.0,1.0)), wHash(i+vec2(1.0,1.0)), u.x), u.y); }",
  "void main(){",
  "  vec2 p = vUv * uStage;",
  "  vec2 c0 = unpack2(texture2D(uPrev, vUv));",
  "  float hC = c0.x;",
  "  float hL = unpackH(texture2D(uPrev, vUv - vec2(uTexel.x, 0.0)));",
  "  float hR = unpackH(texture2D(uPrev, vUv + vec2(uTexel.x, 0.0)));",
  "  float hD = unpackH(texture2D(uPrev, vUv - vec2(0.0, uTexel.y)));",
  "  float hU = unpackH(texture2D(uPrev, vUv + vec2(0.0, uTexel.y)));",
  "  float vS = c0.y * uVScale.x;",
  "  /* 纸纹是静态场（只依赖 p，每步相同）：密处刚度大（水走得快）、干得慢；稀处反过来。",
  "     系数固定 → 方程仍然线性，多源叠加与干涉不变；系数 ≤ 1 → CFL 只会更宽。 */",
  "  float fib = wNoise(p * 0.011 + 5.3) * 0.65 + wNoise(p * 0.043 + 1.7) * 0.35;",
  "  float dry = wNoise(p * 0.019 + 41.3);",
  "  float lap = mix(uFiber.x, 1.0, fib) * (uA.x * (hL + hR - 2.0 * hC) + uA.y * (hD + hU - 2.0 * hC));",
  "  float vN = (vS + lap - uKappa * hC) * pow(uDamp, 1.0 + uFiber.y * dry);",
  "  for (int i = 0; i < 8; i++) {",
  "    vec2 q = (p - uSplat[i].xy) / max(uSplat[i].z, 1.0);",
  "    float d2 = dot(q, q);",
  "    if (d2 < 16.0) {",
  "      /* 两个零均值核按 uSplat[i].w 混合：各只脚的波形略有差别，干涉图样才不规整 */",
  "      float k0 = exp(-d2) - 0.3846 * exp(-d2 * 0.3846);",
  "      float k1 = (1.0 - 2.0 * d2 + 0.5 * d2 * d2) * exp(-d2);",
  "      vN += uSplatAmp[i] * mix(k0, k1, uSplat[i].w);",
  "    }",
  "  }",
  "  vec2 tc = vUv / uTexel;",
  "  float d = min(min(tc.x, tc.y), min(uGrid - 1.0 - tc.x, uGrid - 1.0 - tc.y));",
  "  float s = clamp(1.0 - d / uSponge.x, 0.0, 1.0);",
  "  float sp = 1.0 - uSponge.y * s * s * s;",
  "  vN *= sp;",
  "  float hN = (hC + vN) * sp;",
  "  if (abs(hN) < 16.0 * uEps.x) hN -= sign(hN) * min(abs(hN), uEps.x);",
  "  if (abs(vN) < 16.0 * uEps.y) vN -= sign(vN) * min(abs(vN), uEps.y);",
  "  gl_FragColor = pack2(vec2(hN, vN * uVScale.y));",
  "}"
].join("\n");
