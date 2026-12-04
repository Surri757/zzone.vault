/**
 * 随机决策、冷却、习惯化与可读性约束。
 *
 * 「猫自己决定要不要理标题」：
 * - 空闲决策点每 6–12 s 一次，每个点以 35–45% 选标题互动（玩具行为里啃咬 ≤ 1/3）；
 * - 连续两次玩具行为后强制 15–30 s「不理」期；
 * - 同一字被啃后 20–40 s 冷却（也是墨迹恢复时长）；
 * - 习惯化：玩过的字熟悉度上升、权重下降，退去后才可能「换目标」回来。
 *
 * 可读性硬约束（都在这里）：任一时刻被啃墨量 ≤ 总墨量 12%、单字最多缺 40% 笔画、
 * 每行首字不啃、站位不出安全区、不驻留控件命中区。
 */
import { clamp, type Rng } from "./math";
import type { CatEnv } from "./types";

export const RULES = {
  decideMin: 6,
  decideMax: 12,
  toyChanceMin: 0.35,
  toyChanceMax: 0.45,
  /** 玩具行为里啃咬的占比（≤ 1/3） */
  chewShare: 0.3,
  ignoreMin: 15,
  ignoreMax: 30,
  chewCoolMin: 20,
  chewCoolMax: 40,
  maxTotalBitten: 0.12,
  maxCharBitten: 0.4,
  /** 静止占比下限（目标 ≥ 70%） */
  restFloor: 0.72,
  /** 静止占比的统计窗口（秒，指数衰减时间常数） */
  restWindow: 90
} as const;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 安全区（去掉刘海 / 地址栏）再内缩 margin */
export function safeBox(env: CatEnv, margin: number): Box {
  return {
    x: env.safe.left + margin,
    y: env.safe.top + margin,
    w: Math.max(1, env.stage.w - env.safe.left - env.safe.right - margin * 2),
    h: Math.max(1, env.stage.h - env.safe.top - env.safe.bottom - margin * 2)
  };
}

export function inBox(b: Box, x: number, y: number): boolean {
  return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
}

export function hitAvoid(env: CatEnv, x: number, y: number, margin: number): boolean {
  for (const a of env.avoid) {
    if (x > a.x - margin && x < a.x + a.w + margin && y > a.y - margin && y < a.y + a.h + margin) return true;
  }
  return false;
}

/** 线段是否穿过（外扩 margin 的）控件命中区；起点已经在里面的那一块不算（那是往外走） */
export function segHitsAvoid(env: CatEnv, x0: number, y0: number, x1: number, y1: number, margin: number): boolean {
  const dx = x1 - x0;
  const dy = y1 - y0;
  for (const a of env.avoid) {
    const l = a.x - margin;
    const r = a.x + a.w + margin;
    const t = a.y - margin;
    const b = a.y + a.h + margin;
    if (x0 > l && x0 < r && y0 > t && y0 < b) continue;
    let t0 = 0;
    let t1 = 1;
    let ok = true;
    for (let i = 0; i < 4 && ok; i++) {
      const pp = i === 0 ? -dx : i === 1 ? dx : i === 2 ? -dy : dy;
      const qq = i === 0 ? x0 - l : i === 1 ? r - x0 : i === 2 ? y0 - t : b - y0;
      if (pp === 0) {
        if (qq < 0) ok = false;
      } else {
        const k = qq / pp;
        if (pp < 0) {
          if (k > t1) ok = false;
          else if (k > t0) t0 = k;
        } else {
          if (k < t0) ok = false;
          else if (k < t1) t1 = k;
        }
      }
    }
    if (ok && t0 <= t1) return true;
  }
  return false;
}

/** 站位可用：在安全区内，且不落在控件命中区 */
export function spotOk(env: CatEnv, x: number, y: number, margin: number): boolean {
  return inBox(safeBox(env, margin), x, y) && !hitAvoid(env, x, y, margin * 0.8);
}

/** 标题签名：字数、编号、尺寸或墨量变了就重建预算表 */
function signature(env: CatEnv): string {
  let s = String(env.titleRects.length);
  for (const r of env.titleRects) s += "|" + r.line + ":" + r.ch + ":" + Math.round(r.w) + ":" + Math.round(r.ink * 100);
  return s;
}

export class ToyBudget {
  n = 0;
  sig = "";
  /** 每字墨量（0..1） */
  ink: number[] = [];
  /** 每行首字（不啃） */
  lineFirst: boolean[] = [];
  /** 每字已缺笔画比例（0..1） */
  frac: number[] = [];
  /** 每字的恢复 / 冷却时刻（env.now 时间轴） */
  until: number[] = [];
  /** 习惯化（0..1）：越高越不想理 */
  familiar: number[] = [];
  totalInk = 0;
  private keys: string[] = [];

  sync(env: CatEnv): void {
    const sig = signature(env);
    if (sig === this.sig) return;
    const rects = env.titleRects;
    const old = new Map<string, { frac: number; until: number; familiar: number }>();
    for (let i = 0; i < this.n; i++) old.set(this.keys[i], { frac: this.frac[i], until: this.until[i], familiar: this.familiar[i] });
    this.sig = sig;
    this.n = rects.length;
    this.ink = [];
    this.lineFirst = [];
    this.frac = [];
    this.until = [];
    this.familiar = [];
    this.keys = [];
    const firstX = new Map<number, number>();
    const firstI = new Map<number, number>();
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      const cur = firstX.get(r.line);
      if (cur === undefined || r.x < cur) {
        firstX.set(r.line, r.x);
        firstI.set(r.line, i);
      }
    }
    let total = 0;
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      const key = r.line + ":" + r.ch;
      const o = old.get(key);
      const ink = clamp(r.ink, 0, 1);
      this.keys.push(key);
      this.ink.push(ink);
      this.lineFirst.push(firstI.get(r.line) === i);
      this.frac.push(o ? o.frac : 0);
      this.until.push(o ? o.until : 0);
      this.familiar.push(o ? o.familiar : 0);
      total += ink;
    }
    this.totalInk = total;
  }

  /** 当前被啃掉的墨量（按字墨量加权） */
  bittenInk(): number {
    let s = 0;
    for (let i = 0; i < this.n; i++) s += this.ink[i] * this.frac[i];
    return s;
  }

  /** 下标 i 的字还能再啃掉多少比例（单字 40% 与总量 12% 两个上限一起夹） */
  room(i: number, amount: number): number {
    if (i < 0 || i >= this.n || this.lineFirst[i]) return 0;
    const perChar = RULES.maxCharBitten - this.frac[i];
    const total = this.totalInk > 0 ? (RULES.maxTotalBitten * this.totalInk - this.bittenInk()) / Math.max(1e-6, this.ink[i]) : 0;
    return Math.max(0, Math.min(amount, perChar, total));
  }

  bite(i: number, amount: number, until: number): void {
    if (i < 0 || i >= this.n) return;
    this.frac[i] = clamp(this.frac[i] + amount, 0, RULES.maxCharBitten);
    if (until > this.until[i]) this.until[i] = until;
  }

  /** 到点的字把缺口收回来（墨迹恢复）；习惯化随时间慢慢退去 */
  heal(now: number, dt: number): void {
    for (let i = 0; i < this.n; i++) {
      if (this.frac[i] > 0 && now >= this.until[i]) this.frac[i] = Math.max(0, this.frac[i] - dt * 0.9);
      if (this.familiar[i] > 0) this.familiar[i] = Math.max(0, this.familiar[i] - dt / 240);
    }
  }

  touch(i: number, k: number): void {
    if (i >= 0 && i < this.n) this.familiar[i] = clamp(this.familiar[i] + k, 0, 1);
  }
}

/** 已经站在控件命中区里时的脱身点：沿 16 个方向找最近的可用站位 */
export function escapeAvoid(env: CatEnv, x: number, y: number, bodyLen: number, rng: Rng): { x: number; y: number } | null {
  const box = safeBox(env, bodyLen * 0.72);
  let best: { x: number; y: number } | null = null;
  let bestR = 1e9;
  const a0 = rng.range(0, Math.PI * 2);
  const radii = [0.6, 1.1, 1.7, 2.4];
  for (let k = 0; k < 16; k++) {
    const a = a0 + (k * Math.PI * 2) / 16;
    for (const r of radii) {
      const qx = x + Math.cos(a) * r * bodyLen;
      const qy = y + Math.sin(a) * r * bodyLen;
      if (!inBox(box, qx, qy) || hitAvoid(env, qx, qy, bodyLen * 0.45)) continue;
      if (segHitsAvoid(env, x, y, qx, qy, bodyLen * 0.3)) continue;
      if (r < bestR) {
        bestR = r;
        best = { x: qx, y: qy };
      }
    }
  }
  return best;
}

/** 随机闲逛目标：按视口与安全区生成，不出屏、不驻留控件、每次停顿位置不同 */
export function pickRoamTarget(
  env: CatEnv,
  fx: number,
  fy: number,
  bodyLen: number,
  reach: number,
  rng: Rng
): { x: number; y: number } | null {
  const box = safeBox(env, bodyLen * 0.82);
  let best: { x: number; y: number } | null = null;
  let bestScore = -1e9;
  for (let k = 0; k < 28; k++) {
    const a = rng.range(0, Math.PI * 2);
    const d = reach * rng.range(0.55, 0.98);
    const x = fx + Math.cos(a) * d;
    const y = fy + Math.sin(a) * d;
    if (!inBox(box, x, y)) continue;
    if (hitAvoid(env, x, y, bodyLen * 0.55)) continue;
    if (segHitsAvoid(env, fx, fy, x, y, bodyLen * 0.45)) continue; /* 路上不穿过控件区 */
    let score = rng.next() * 0.4;
    score += Math.min(1, d / (bodyLen * 1.2)) * 0.5;
    score += clamp((y - box.y) / Math.max(1, box.h), 0, 1) * 0.15;
    if (score > bestScore) {
      bestScore = score;
      best = { x, y };
    }
  }
  return best;
}
