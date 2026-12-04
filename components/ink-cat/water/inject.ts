/**
 * 注入打包：把 FootEvent 变成 uniform 数组。
 *
 * 注入总量必须 clamp：
 *  - 单个强度夹到 [-1.5, 1.5]（负值 = 抬脚时的上提）；
 *  - 一次注入的 Σ|strength| 超过 BUDGET 就整体等比缩小 —— 十几只脚同时落地也不会把水面打爆；
 *  - 半径抬到 minRadius：亚纹素的高斯会在网格上混叠成一团噪声；
 *  - 着色器里 h 与 v 打包前再夹一次，16 位定点不会回绕。
 */
import type { FootEvent } from "./index";

/** strength = 1 时的每步速度冲量（高度/步）。太大水面会削顶，太小看不见。
 *  实测（1280×800、网格 256、60 fps）：单脚落地 max|h| ≈ 0.21，四脚同时落地的扑击 ≈ 0.45。 */
export const IMPULSE = 0.24;
/** 一次注入的 Σ|strength| 上限 */
export const BUDGET = 1;
/** 强度绝对值上限 */
export const STRENGTH_CLAMP = 1.5;
/**
 * 水波源半径 = 爪半径 × 这个系数（再抬到 minRadius）。
 * 湿爪压出的凹坑比爪垫宽：源越宽，荡开的波长越长、环带越厚。
 * 取 1.5（不是 2.8）：源半径 37 px 时环的波长约 73 px，与四只爪的间距同量级，环会互相糊成一片；
 * 收到约 20 px 后每只脚的环才分得开。
 */
export const SPLAT_BLEED = 1.5;
/** 爪印半径 = 爪半径 × 这个系数，且不小于 PRINT_MIN —— 湿墨会洇开，比爪垫大一圈才读得出形状。
 *  取 1.0：爪垫本身约 13 px，洇开一圈后约 19 px（整枚印约 38 px 宽，5.7 cm）；2.8 会大到 74 px，读成墨团。 */
export const PRINT_BLEED = 1.0;
export const PRINT_MIN = 12;
/** 最轻的一脚也留下这么多墨（0..1）：行为模块的 strength 落在 0.2–0.95，直接乘上去浅得看不见 */
export const PRINT_FLOOR = 0.55;
/** 源的抖动幅度：位置（占半径）、半径、幅度、朝向（弧度） */
export const JITTER_POS = 0.3;
export const JITTER_RADIUS = 0.24;
export const JITTER_AMP = 0.3;
export const JITTER_ANGLE = 0.35;

/**
 * 事件坐标的确定性哈希（0..1）。同一个事件永远得到同一个抖动 —— 抖动的源仍然是同一个源，
 * 多源线性叠加（h(A+B) = h(A) + h(B)）才依然成立；不同落脚之间则各不相同。
 */
function jitter(x: number, y: number, k: number): number {
  const s = Math.sin(x * 12.9898 + y * 78.233 + k * 37.719) * 43758.5453;
  return s - Math.floor(s);
}
/** 待注入队列上限：超出丢最旧的（调用方一次塞太多也不至于越攒越多） */
export const QUEUE_MAX = 16;

export interface SplatBuf {
  xy: Float32Array;
  amp: Float32Array;
}

export function makeSplatBuf(): SplatBuf {
  return { xy: new Float32Array(32), amp: new Float32Array(8) };
}

/**
 * 从队列里取最多 8 个事件写进 uniform 缓冲，返回取走的个数。
 * 队列里剩下的留给下一次 step（一次 step 只注入一次）。
 */
export function takeSplats(queue: FootEvent[], buf: SplatBuf, minRadius: number): number {
  let n = 0;
  let total = 0;
  while (queue.length && n < 8) {
    const e = queue.shift() as FootEvent;
    if (!isFinite(e.x) || !isFinite(e.y) || !isFinite(e.strength) || !isFinite(e.radius)) continue;
    const s = Math.max(-STRENGTH_CLAMP, Math.min(STRENGTH_CLAMP, e.strength));
    if (Math.abs(s) < 1e-3) continue;
    /* 每只脚的源略有不同：位置、半径、幅度、波形（uSplat.w）—— 破掉「标准圆环」与「规整干涉」 */
    const r = Math.max(e.radius * SPLAT_BLEED * (1 - JITTER_RADIUS / 2 + JITTER_RADIUS * jitter(e.x, e.y, 1)), minRadius);
    const sa = s * (1 - JITTER_AMP / 2 + JITTER_AMP * jitter(e.x, e.y, 5));
    buf.xy[n * 4] = e.x + (jitter(e.x, e.y, 2) - 0.5) * JITTER_POS * r;
    buf.xy[n * 4 + 1] = e.y + (jitter(e.x, e.y, 3) - 0.5) * JITTER_POS * r;
    buf.xy[n * 4 + 2] = r;
    buf.xy[n * 4 + 3] = jitter(e.x, e.y, 4);
    buf.amp[n] = sa;
    total += Math.abs(sa);
    n++;
  }
  const k = total > BUDGET ? (IMPULSE * BUDGET) / total : IMPULSE;
  for (let i = 0; i < n; i++) buf.amp[i] *= k;
  for (let i = n; i < 8; i++) {
    buf.xy[i * 4] = 0;
    buf.xy[i * 4 + 1] = 0;
    buf.xy[i * 4 + 2] = 1;
    buf.xy[i * 4 + 3] = 0;
    buf.amp[i] = 0;
  }
  return n;
}

export interface PrintBuf {
  xy: Float32Array;
  s: Float32Array;
}

export function makePrintBuf(): PrintBuf {
  return { xy: new Float32Array(32), s: new Float32Array(8) };
}

/**
 * 爪印朝向：FootEvent.a（弧度，0 = 指向 +x）优先；没有就按位移推断。
 *
 * 四只脚交替落地时，「上一枚印 → 这一枚」的方向在前进方向两侧来回摆（后脚落在前脚后面），
 * 直接用它会把一半的爪印推断成朝后。所以记最近 4 枚印的位置（一个步态周期），
 * 用「4 枚之前 → 这一枚」的位移当行进方向；位移太短再退回「上一枚 → 这一枚」。
 */
export interface Heading {
  x: number;
  y: number;
  a: number;
  /** 最近 4 枚印的位置（环形缓冲） */
  px: number[];
  py: number[];
  /** 已写入的印数 */
  n: number;
}

export function makeHeading(w: number, h: number): Heading {
  return { x: w * 0.5, y: h * 0.5, a: -Math.PI / 2, px: [0, 0, 0, 0], py: [0, 0, 0, 0], n: 0 };
}

export function takePrints(
  events: FootEvent[],
  from: number,
  buf: PrintBuf,
  last: Heading
): number {
  let n = 0;
  for (let i = from; i < events.length && n < 8; i++) {
    const e = events[i];
    if (!isFinite(e.x) || !isFinite(e.y) || !isFinite(e.radius) || !isFinite(e.strength)) continue;
    const s = Math.max(0, Math.min(1, e.strength));
    if (s < 1e-3) continue;
    let a = e.a;
    if (a === undefined || !isFinite(a)) {
      const r = e.radius;
      a = last.a;
      if (last.n >= 4) {
        const i = last.n % 4;
        const dx = e.x - last.px[i];
        const dy = e.y - last.py[i];
        if (dx * dx + dy * dy > 4 * r * r) a = Math.atan2(dy, dx);
      }
      if (a === last.a) {
        const dx = e.x - last.x;
        const dy = e.y - last.y;
        if (dx * dx + dy * dy > 0.25 * r * r) a = Math.atan2(dy, dx);
      }
    }
    last.px[last.n % 4] = e.x;
    last.py[last.n % 4] = e.y;
    last.n++;
    /* 朝向带一点抖动：推断出来的朝向本来就粗，湿爪印也不会只朝一个角度 */
    a += (jitter(e.x, e.y, 6) - 0.5) * JITTER_ANGLE;
    last.x = e.x;
    last.y = e.y;
    last.a = a;
    buf.xy[n * 4] = e.x;
    buf.xy[n * 4 + 1] = e.y;
    buf.xy[n * 4 + 2] = Math.max(e.radius * PRINT_BLEED, PRINT_MIN);
    buf.xy[n * 4 + 3] = a;
    buf.s[n] = PRINT_FLOOR + (1 - PRINT_FLOOR) * s;
    n++;
  }
  for (let i = n; i < 8; i++) {
    buf.xy[i * 4] = 0;
    buf.xy[i * 4 + 1] = 0;
    buf.xy[i * 4 + 2] = 1;
    buf.xy[i * 4 + 3] = 0;
    buf.s[i] = 0;
  }
  return n;
}
