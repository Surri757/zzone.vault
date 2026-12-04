/**
 * 行为模块共用数学：角度、缓动（只减不弹）、临界阻尼弹簧、可复现随机。
 * 纪律：所有随时间变化的量都走「指数趋近 / 临界阻尼」，任何 dt 都不发散、不过冲。
 */

export const TAU = Math.PI * 2;

export function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function lerp(a: number, b: number, k: number): number {
  return a + (b - a) * k;
}

export function fract(x: number): number {
  return x - Math.floor(x);
}

export function smooth(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/** 五次多项式：起止速度与加速度都为 0 —— 不从静止硬起，也不从运动硬停 */
export function smoother(t: number): number {
  const x = clamp01(t);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

/** ease-out（三次）：起步快、收尾慢，只减不弹 */
export function easeOut(t: number): number {
  const x = 1 - clamp01(t);
  return 1 - x * x * x;
}

/** 把角度折到 (-π, π] */
export function wrapAngle(a: number): number {
  let r = a % TAU;
  if (r > Math.PI) r -= TAU;
  else if (r <= -Math.PI) r += TAU;
  return r;
}

/** 从 from 转到 to 的最短有符号角 */
export function angleDiff(to: number, from: number): number {
  return wrapAngle(to - from);
}

/** 指数趋近（与帧率无关），不会过冲 */
export function damp(cur: number, target: number, lambda: number, dt: number): number {
  return target + (cur - target) * Math.exp(-lambda * dt);
}

export function dampAngle(cur: number, target: number, lambda: number, dt: number): number {
  return cur + angleDiff(target, cur) * (1 - Math.exp(-lambda * dt));
}

export interface Spring {
  x: number;
  v: number;
}

/** 临界阻尼弹簧（ζ = 1）的精确解：任何 dt 都不发散、不过冲 —— 「缓动不弹」的落点 */
export function springStep(s: Spring, target: number, omega: number, dt: number): number {
  const d = s.x - target;
  const e = Math.exp(-omega * dt);
  const c = s.v + omega * d;
  const x = target + (d + c * dt) * e;
  s.v = (c - omega * (d + c * dt)) * e;
  s.x = x;
  return x;
}

/** mulberry32：种子随机。同一 seed 的整条行为轨迹可复现（抓帧与回归用） */
export interface Rng {
  next(): number;
  range(a: number, b: number): number;
  int(n: number): number;
  chance(p: number): boolean;
  pick<T>(arr: readonly T[]): T;
  /** 按权重抽下标；权重全 0 时返回 -1 */
  weighted(w: readonly number[]): number;
}

export function createRng(seed: number): Rng {
  let a = (seed >>> 0) || 0x9e3779b9;
  const next = (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    range: (lo, hi) => lo + (hi - lo) * next(),
    int: (n) => Math.floor(next() * n),
    chance: (p) => next() < p,
    pick: <T>(arr: readonly T[]): T => arr[Math.floor(next() * arr.length)],
    weighted: (w) => {
      let sum = 0;
      for (const x of w) sum += x > 0 ? x : 0;
      if (sum <= 0) return -1;
      let r = next() * sum;
      for (let i = 0; i < w.length; i++) {
        const x = w[i] > 0 ? w[i] : 0;
        if (r < x) return i;
        r -= x;
      }
      return w.length - 1;
    }
  };
}

function hash1(n: number, seed: number): number {
  let h = Math.imul(n | 0, 374761393) + Math.imul(seed | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** 一维值噪声（-1..1）：给尾巴、耳尖、头部微动用 —— 不是正弦摆动 */
export function noise1(x: number, seed: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return lerp(hash1(i, seed), hash1(i + 1, seed), u) * 2 - 1;
}
