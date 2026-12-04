/**
 * 「墨」入场时间轴：分镜、缓动与状态函数（纯函数，无 DOM / WebGL 依赖）。
 *
 * 纪律：全片只有一次落墨、一次显影、一次侧光；动作串行，窗口之间是静默；
 * 缓动只用 ease-out 家族（只减不弹）；入场 0–3.40 s，落款在入场之后（3.40–4.00 s）。
 */

export type Mode = "full" | "short" | "fallback";
export type Window = [number, number];

export interface Schedule {
  mode: Mode;
  drop?: Window;
  bloom?: Window;
  conv: Window;
  light?: Window;
  recede: Window;
  /** 入场结束时刻（静默占比按 0–end 计）：4.80 s，其中静默 2.48 s = 51.7% */
  end?: number;
  sign?: Window;
  total: number;
}

export interface Blob {
  x: number;
  y: number;
  r: number;
  s: number;
  d: number;
}

export interface Layout {
  w: number;
  h: number;
  tx: number;
  ty: number;
  tw: number;
  th: number;
  fpx: number;
  cx: number;
  cy: number;
  a: number;
  b: number;
  gRect: [number, number, number, number];
  dropR: number;
  lightX0: number;
  lightX1: number;
  lightW: number;
  blobs: Blob[];
}

/** 变体：0=线上现状；1=只加全片连续镜头；2=再加长尾衔接；3=完整版（空缺段丰富）；4=完整版+各动作起势 100 ms 缓入 */
let VARIANT = 0;
export function setVariant(v: number) {
  VARIANT = v < 0 ? 0 : v > 4 ? 4 : v | 0;
}
export function getVariant(): number {
  return VARIANT;
}
/** 五次多项式：起止速度与加速度都为 0 —— 不从静止硬起，也不从运动硬停 */
function smoother(x: number): number {
  const t = clamp(x, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

export const CFG = {
  full: {
    mode: "full",
    drop: [0.16, 0.38],
    bloom: [0.38, 1.1],
    conv: [1.96, 2.52],
    light: [3.2, 3.66],
    recede: [4.28, 4.64],
    end: 4.8,
    sign: [4.8, 5.6],
    total: 5.6
  },
  short: { mode: "short", conv: [0, 0.36], recede: [0, 0.36], total: 0.38 },
  fallback: { mode: "fallback", conv: [0.1, 0.7], recede: [0.45, 0.95], total: 0.95 },
  /** 镜头：只有一种「极慢推近」，与动作同拍，五次合计 2.0%（在着色器里做，DOM 不做整屏 transform） */
  cam: { drop: 0.002, bloom: 0.006, conv: 0.006, light: 0.003, recede: 0.003 },
  /** 呼吸：极轻的镜头起伏（幅度 0.12%、周期 2.4 s），与动作同拍 —— 静默期冻结，画面逐像素不变 */
  breath: { amp: 0.0012, period: 2.4 },
  /** 变体 1+：全片只做一次缓慢连续的推近（5.6 s 内 2.5%，在着色器里），不分段停 */
  camTotal: 0.025,
  bloomR0: 0.035,
  bloomA: 0.3,
  bloomB: 0.8,
  /** 落点：标题盒高度 42% 处（画面偏上） */
  impactY: 0.42,
  /** 显影期标题失焦量（px），侧光窗口内收到 0（rack focus） */
  blur: 3.4,
  /** 颗粒步进频率；只在动作窗口内步进，静默期冻结 */
  grainHz: 12,
  dprMax: 2,
  /** 毛细渗透的各向异性强度：前沿顺着纤维方向跑得更快 */
  aniso: 0.34,
  key: "zzone.cover.ink.v2"
} as const;

/* ================= 缓动：只用 ease-out 家族 ================= */
export function bez(x1: number, y1: number, x2: number, y2: number) {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const fx = (t: number) => ((ax * t + bx) * t + cx) * t;
  const fy = (t: number) => ((ay * t + by) * t + cy) * t;
  const dx = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const d = fx(t) - x;
      if (Math.abs(d) < 1e-6) break;
      const s = dx(t);
      if (Math.abs(s) < 1e-6) break;
      t -= d / s;
    }
    return fy(t);
  };
}

/** 首选缓出 */
export const E_OUT = bez(0.16, 1, 0.3, 1);
/** 洇开 / 侧光：缓出更平，过程看得见 */
export const E_SOFT = bez(0.22, 0.61, 0.36, 1);

export function seg(t: number, w?: Window): number {
  if (!w || t <= w[0]) return 0;
  if (t >= w[1]) return 1;
  const p = (t - w[0]) / (w[1] - w[0]);
  /* 变体 4：每个动作的起势加 100 ms 缓入 —— 起步速度从 0 连续升起，不从静止直接起速（只减不弹不变） */
  if (VARIANT < 4) return p;
  return p * smooth(0, 1, p / Math.max(0.02, 0.1 / (w[1] - w[0])));
}

export function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

export function smooth(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** 动作窗口内累计的「活」时间：颗粒只在动作窗口内步进，静默期冻结 */
export function aliveTime(t: number, S: Schedule): number {
  const ws = [S.drop, S.bloom, S.conv, S.light, S.recede, S.sign];
  let sum = 0;
  for (const w of ws) if (w) sum += clamp(t - w[0], 0, w[1] - w[0]);
  return sum;
}

export function grainOffset(i: number): [number, number] {
  const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  const y = Math.sin(i * 269.5 + 183.3) * 43758.5453;
  return [Math.floor((x - Math.floor(x)) * 257) - 128, Math.floor((y - Math.floor(y)) * 257) - 128];
}

/** 侧光带在标题渐变里的位置（%）：与着色器里的光带同一条斜线 */
export function lightToPct(x: number, L: Layout): number {
  const th = (109 * Math.PI) / 180;
  const sn = Math.sin(th);
  const cs = Math.cos(th);
  const lg = L.tw * Math.abs(sn) + L.th * Math.abs(cs);
  const xe = x - 0.35 * (L.th / 2 - (L.cy - L.ty)) - L.tx;
  return clamp((100 * ((xe - L.tw / 2) * sn + lg / 2)) / lg, -60, 160);
}

/** 标题揭示遮罩：三团径向软斑，从落点向外扩 */
export function maskCss(k: number, blobs: Blob[]): string {
  if (k >= 0.999) return "none";
  const parts: string[] = [];
  for (const b of blobs) {
    const kk = E_SOFT(clamp((k - b.d) / (1 - b.d), 0, 1));
    const r = b.r * kk;
    const r0 = r * (1 - b.s);
    parts.push(
      "radial-gradient(circle at " + b.x.toFixed(1) + "px " + b.y.toFixed(1) + "px, #000 0px, #000 " + r0.toFixed(1) + "px, transparent " + r.toFixed(1) + "px)"
    );
  }
  return parts.join(", ");
}

export interface DomState {
  cam: number;
  mask: number;
  blur: number;
  inkA: number;
  content: number;
  grain: number;
  sign: number;
  rule: number;
  frontK: number;
  wet: number;
  defocus: number;
  lx: number;
  sheen: number;
  grainStep: number;
  washA: number;
}

export interface InkState {
  /** 变体 2+：洇开的尾巴 —— 湿边继续极慢外爬、外圈清墨慢慢晕开 */
  creep: number;
  /** 变体 3：空缺一 —— 水渍边继续加深 */
  stain: number;
  /** 变体 3：空缺一 —— 湿光泽从中心开始收干 */
  dryCenter: number;
  /** 变体 2+：空缺二 —— 笔画上的湿高光慢慢褪去 */
  glyphWet: number;
  /** 变体 3：空缺三 —— 焦平面轻微呼吸（并入 uDefocus） */
  breath: number;
  /** 变体 3：退墨从边缘开始变薄 */
  edgeRecede: number;
  bloom: number;
  impact: number;
  dropA: number;
  dropY: number;
  dropS: number;
  glyphK: number;
  sharp: number;
  conv: number;
  recede: number;
  focus: number;
  lightX: number;
  lightK: number;
  fade: number;
  wet: number;
  defocus: number;
}

export function domState(t: number, S: Schedule, L: Layout): DomState {
  const pDrop = seg(t, S.drop);
  const pBloom = seg(t, S.bloom);
  const pConv = seg(t, S.conv);
  const pLight = seg(t, S.light);
  const pRec = seg(t, S.recede);
  const pSign = seg(t, S.sign);
  const full = S.mode === "full";
  const d: DomState = {
    cam: 1,
    mask: E_SOFT(seg(t, S.conv[0] + 0.04 > 0 ? [S.conv[0] + 0.04, S.conv[1]] : S.conv)),
    blur: full ? CFG.blur * (1 - E_OUT(pLight)) : 0,
    inkA: full ? 0.5 + 0.5 * E_SOFT(pConv) : 1,
    content: E_OUT(pRec),
    grain: 0.07 - 0.035 * E_OUT(pRec),
    sign: full ? E_OUT(pSign) : 1,
    /* 落款线：随落墨洇开一起画出（入场期间常驻），猫在落款时刻才出现 */
    rule: full ? E_SOFT(pBloom) : 1,
    /* 猫笔画的湿锋高光：落款推进时亮，签完即退 */
    frontK: full ? 1 - smooth(0.72, 1, pSign) : 0,
    /* 干涸进度：洇开时外圈先干，显影时再干一档，侧光扫过时彻底干透 */
    wet: full ? 0.55 * E_SOFT(pBloom) + 0.25 * E_OUT(pConv) + 0.2 * E_OUT(pLight) : 1,
    /* 景深：墨层先在焦内，侧光那一拍退到焦外（标题同时收焦） */
    defocus: full ? E_OUT(pLight) : 1,
    lx: -40,
    sheen: 0,
    grainStep: Math.floor(aliveTime(t, S) * CFG.grainHz),
    washA: S.mode === "fallback" ? E_SOFT(pConv) : 1
  };
  if (full && VARIANT >= 1) {
    /* 一次连续推近：起止速度与加速度都为 0，没有任何一帧从运动硬停或从静止硬起 */
    d.cam = 1 + CFG.camTotal * smoother(t / S.total);
  } else if (full) {
    d.cam =
      1 +
      CFG.cam.drop * E_OUT(pDrop) +
      CFG.cam.bloom * E_SOFT(pBloom) +
      CFG.cam.conv * E_OUT(pConv) +
      CFG.cam.light * E_SOFT(pLight) +
      CFG.cam.recede * E_OUT(pRec) +
      CFG.breath.amp * Math.sin((2 * Math.PI * aliveTime(t, S)) / CFG.breath.period);
    d.lx = lightToPct(L.lightX0 + (L.lightX1 - L.lightX0) * E_SOFT(pLight), L);
    d.sheen = smooth(0, 0.16, pLight) * (1 - smooth(0.5, 1, pLight));
  }
  return d;
}

export function inkState(t: number, S: Schedule, L: Layout): InkState {
  if (S.mode === "full") {
    const pDrop = seg(t, S.drop);
    const tImp = S.drop![1];
    const pLight = seg(t, S.light);
    const x = clamp((t - tImp) / 0.16, 0, 1);
    /* —— 长尾衔接（变体 2+）：每个动作的衰减尾巴伸进下一段空缺 —— */
    const tailBloom = VARIANT >= 2 ? E_SOFT(seg(t, [S.bloom![1], S.bloom![1] + 1.0])) : 0;
    const tailConv = VARIANT >= 2 ? E_SOFT(seg(t, [S.conv[1], S.light![0]])) : 0;
    const tailLight = VARIANT >= 2 ? E_SOFT(seg(t, [S.light![1], S.recede[0]])) : 0;
    /* —— 空缺段丰富（变体 3）—— */
    const stain = VARIANT >= 3 ? E_SOFT(seg(t, [S.bloom![1], S.conv[0]])) : 0;
    const dryCenter = VARIANT >= 3 ? E_SOFT(seg(t, [S.bloom![1], S.conv[0] + 0.3])) : 0;
    const breath =
      VARIANT >= 3 && t > S.light![1] && t < S.recede[0]
        ? 0.1 * Math.sin(((t - S.light![1]) / (S.recede[0] - S.light![1])) * Math.PI)
        : 0;
    const edgeRecede = VARIANT >= 3 ? E_OUT(seg(t, [S.light![1], S.recede[1]])) : 0;
    /* 光角：空缺二里从更远处极慢移向起点（3.20 s 的侧光是「早已开始的移动的到达」），
       空缺三里继续滑移并留余光 */
    let lightX = L.lightX0 + (L.lightX1 - L.lightX0) * E_SOFT(pLight);
    let lightK = smooth(0, 0.16, pLight) * (1 - smooth(0.5, 1, pLight));
    if (VARIANT >= 2) {
      if (t < S.light![0]) {
        const pre = E_SOFT(seg(t, [S.conv[1], S.light![0]]));
        lightX = L.lightX0 - 0.3 * L.tw * (1 - pre);
        lightK = 0.05 * pre;
      } else if (t > S.light![1]) {
        lightX = L.lightX1 + 0.22 * L.tw * tailLight;
        lightK = 0.22 * (1 - tailLight);
      }
    }
    return {
      creep: tailBloom,
      stain,
      dryCenter,
      glyphWet: VARIANT >= 2 ? 1 - 0.85 * tailConv : 1,
      breath,
      edgeRecede,
      bloom: t < tImp ? 0 : CFG.bloomR0 + (1 - CFG.bloomR0) * E_SOFT(seg(t, S.bloom)),
      impact: t < tImp ? 0 : (1 - x) * (1 - x),
      dropA: t >= S.drop![0] && t < tImp ? 1 : 0,
      dropY: -L.dropR * 3 + (L.cy + L.dropR * 3) * E_SOFT(pDrop),
      dropS: 1.5 + 6.5 * (1 - E_SOFT(pDrop)),
      glyphK: E_SOFT(seg(t, [S.conv[0], S.conv[0] + 0.32])),
      sharp: E_OUT(pLight),
      conv: E_OUT(seg(t, S.conv)),
      recede: E_OUT(seg(t, S.recede)),
      focus: E_OUT(pLight),
      lightX,
      lightK,
      fade: 1,
      wet: 0.55 * E_SOFT(seg(t, S.bloom)) + 0.25 * E_OUT(seg(t, S.conv)) + 0.2 * E_OUT(pLight),
      defocus: E_OUT(pLight)
    };
  }
  if (S.mode === "short") {
    return {
      creep: 0,
      stain: 0,
      dryCenter: 0,
      glyphWet: 1,
      breath: 0,
      edgeRecede: 0,
      bloom: 1,
      impact: 0,
      dropA: 0,
      dropY: 0,
      dropS: 1,
      glyphK: 0,
      sharp: 1,
      conv: 1,
      recede: 1,
      focus: 1,
      lightX: -9999,
      lightK: 0,
      fade: E_OUT(seg(t, [0, S.total])),
      wet: 1,
      defocus: 1
    };
  }
  return {
    creep: 0,
    stain: 0,
    dryCenter: 0,
    glyphWet: 1,
    breath: 0,
    edgeRecede: 0,
    bloom: 1,
    impact: 0,
    dropA: 0,
    dropY: 0,
    dropS: 1,
    glyphK: 0,
    sharp: 1,
    conv: 1,
    recede: 1,
    focus: 1,
    lightX: -9999,
    lightK: 0,
    fade: 1,
    wet: 1,
    defocus: 1
  };
}
