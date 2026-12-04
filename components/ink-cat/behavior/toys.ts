/**
 * 玩具行为：标题文字是玩具 —— 啃（chew）、爬（climb）、睡（sleep on text）、沿字跑（run along text）。
 * 这里只负责「选目标 + 给动作参数」；位移与姿态由 index.ts 的状态机执行。
 */
import { clamp, smooth, type Rng } from "./math";
import { hitAvoid, inBox, safeBox, spotOk, type ToyBudget } from "./rules";
import type { CatEnv } from "./types";

export type ToyKind = "chew" | "climb" | "sleep" | "runAlong";

export const TOY_KINDS: readonly ToyKind[] = ["chew", "climb", "sleep", "runAlong"];
/** 啃咬占 0.30（≤ 1/3：玩具行为里啃咬不能喧宾夺主） */
export const TOY_WEIGHTS: readonly number[] = [0.3, 0.22, 0.24, 0.24];

export interface ToySite {
  kind: ToyKind;
  /** 站位（舞台 px）与到位后的朝向 */
  x: number;
  y: number;
  heading: number;
  /** 沿字跑的终点 */
  x1: number;
  y1: number;
  /** 相关字（titleRects 下标） */
  rects: number[];
  /** 玩具行为自身时长（秒） */
  dur: number;
  /** 啃咬侧向（+1 = 猫的右侧，-1 = 左侧）：一次只在一侧 */
  side: number;
  /** 咀嚼频率（Hz，2–3） */
  hz: number;
  /** 这一口要啃掉的笔画比例 */
  bite: number;
  /** 墨迹恢复时刻（env.now 时间轴） */
  until: number;
}

/** 爬：起跳前蹲伏压缩 → 跳上字 → 在字上挪步 → 跳下 → 落地缓冲 */
export const CLIMB = { crouch: 0.45, hop: 0.5, on: 1.6, down: 0.5, settle: 0.45 } as const;
export const CLIMB_TOTAL = CLIMB.crouch + CLIMB.hop + CLIMB.on + CLIMB.down + CLIMB.settle;

export interface ClimbPhase {
  stage: 0 | 1 | 2 | 3 | 4;
  k: number;
}

export function climbPhase(t: number, out: ClimbPhase): void {
  if (t < CLIMB.crouch) {
    out.stage = 0;
    out.k = t / CLIMB.crouch;
  } else if (t < CLIMB.crouch + CLIMB.hop) {
    out.stage = 1;
    out.k = (t - CLIMB.crouch) / CLIMB.hop;
  } else if (t < CLIMB.crouch + CLIMB.hop + CLIMB.on) {
    out.stage = 2;
    out.k = (t - CLIMB.crouch - CLIMB.hop) / CLIMB.on;
  } else if (t < CLIMB.crouch + CLIMB.hop + CLIMB.on + CLIMB.down) {
    out.stage = 3;
    out.k = (t - CLIMB.crouch - CLIMB.hop - CLIMB.on) / CLIMB.down;
  } else {
    out.stage = 4;
    out.k = clamp((t - CLIMB.crouch - CLIMB.hop - CLIMB.on - CLIMB.down) / CLIMB.settle, 0, 1);
  }
}

export interface ChewPose {
  yaw: number;
  roll: number;
  pitch: number;
  jaw: number;
  cycle: number;
  biting: boolean;
}

/**
 * 咀嚼是侧向的：一次只在一侧，2–3 Hz 节奏，头部侧摆而非上下开合。
 * 凑近 → 咀嚼 → 松口三段用 smooth 包络，只减不弹。
 */
export function chewPose(t: number, dur: number, side: number, hz: number, out: ChewPose): void {
  const k = smooth(0, 0.45, t) * (1 - smooth(dur - 0.4, dur, t));
  const ph = t * hz * Math.PI * 2;
  out.yaw = side * (0.26 + 0.15 * Math.sin(ph)) * k;
  out.roll = side * (0.2 + 0.08 * Math.sin(ph + 0.6)) * k;
  out.pitch = 0.72 * k;
  out.jaw = (0.16 + 0.24 * (0.5 + 0.5 * Math.sin(ph + 1.3))) * k;
  out.cycle = Math.floor(t * hz);
  out.biting = k > 0.6;
}

type Planner = (rng: Rng, env: CatEnv, budget: ToyBudget, fx: number, fy: number, bodyLen: number, now: number) => ToySite | null;

/** 按权重抽一个首选，其余随机排队；首选没目标就顺延（猫会换目标） */
export function planToy(rng: Rng, env: CatEnv, budget: ToyBudget, fx: number, fy: number, bodyLen: number, now: number): ToySite | null {
  if (!env.titleRects.length) return null;
  const first = Math.max(0, rng.weighted(TOY_WEIGHTS));
  const rest: number[] = [];
  for (let i = 0; i < TOY_KINDS.length; i++) if (i !== first) rest.push(i);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    const t = rest[i];
    rest[i] = rest[j];
    rest[j] = t;
  }
  const order = [TOY_KINDS[first]];
  for (const i of rest) order.push(TOY_KINDS[i]);
  for (const kind of order) {
    const site = PLANNERS[kind](rng, env, budget, fx, fy, bodyLen, now);
    if (site) return site;
  }
  return null;
}

/** 指定一种玩具行为做规划（调试 / 抓帧强制用；正常决策走 planToy） */
export function planToyKind(kind: ToyKind, rng: Rng, env: CatEnv, budget: ToyBudget, fx: number, fy: number, bodyLen: number, now: number): ToySite | null {
  return PLANNERS[kind](rng, env, budget, fx, fy, bodyLen, now);
}

const planChew: Planner = (rng, env, budget, fx, fy, bodyLen, now) => {
  const rs = env.titleRects;
  const idx: number[] = [];
  const w: number[] = [];
  for (let i = 0; i < rs.length; i++) {
    if (budget.lineFirst[i]) continue; /* 每行首字不啃 */
    if (now < budget.until[i]) continue; /* 冷却中 */
    if (budget.familiar[i] > 0.75) continue; /* 玩腻了 */
    if (budget.room(i, 0.16) < 0.05) continue; /* 单字 40% / 总量 12% 上限 */
    w.push((0.35 + budget.ink[i]) * (1 - budget.familiar[i]) * (0.6 + 0.4 * rng.next()));
    idx.push(i);
  }
  if (!idx.length) return null;
  const i = idx[Math.max(0, rng.weighted(w))];
  const r = rs[i];
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  /* 嘴要落在字上：身体中心离字边约 0.52 体长（颈根前伸 + 低头） */
  const head = bodyLen * 0.52;
  const cands: [number, number, number][] = [
    [cx - r.w / 2 - head, cy, 0],
    [cx + r.w / 2 + head, cy, Math.PI],
    [cx, cy - r.h / 2 - head, Math.PI / 2],
    [cx, cy + r.h / 2 + head, -Math.PI / 2]
  ];
  let best: [number, number, number] | null = null;
  let bestD = 1e9;
  for (const c of cands) {
    if (!spotOk(env, c[0], c[1], bodyLen * 0.5)) continue;
    const d = Math.hypot(c[0] - fx, c[1] - fy);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  if (!best) return null;
  return {
    kind: "chew",
    x: best[0],
    y: best[1],
    heading: best[2],
    x1: best[0],
    y1: best[1],
    rects: [i],
    dur: rng.range(4, 7),
    side: rng.chance(0.5) ? 1 : -1,
    hz: rng.range(2, 3),
    bite: budget.room(i, rng.range(0.12, 0.2)),
    until: now + rng.range(20, 40)
  };
};

const planClimb: Planner = (rng, env, budget, fx, fy, bodyLen) => {
  const rs = env.titleRects;
  const inner = safeBox(env, bodyLen * 0.3);
  let best = -1;
  let bestScore = -1e9;
  for (let i = 0; i < rs.length; i++) {
    const r = rs[i];
    const x = r.x + r.w / 2;
    const y = r.y + r.h + bodyLen * 0.62;
    if (!spotOk(env, x, y, bodyLen * 0.5)) continue;
    if (!inBox(inner, x, r.y + r.h * 0.5)) continue;
    const score = (0.3 + budget.ink[i]) * (1 - budget.familiar[i]) + rng.next() * 0.3 - Math.hypot(x - fx, y - fy) / (bodyLen * 8);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  if (best < 0) return null;
  const r = rs[best];
  const x = r.x + r.w / 2;
  const y = r.y + r.h + bodyLen * 0.62;
  return { kind: "climb", x, y, heading: -Math.PI / 2, x1: x, y1: y, rects: [best], dur: CLIMB_TOTAL, side: 1, hz: 0, bite: 0, until: 0 };
};

const planSleep: Planner = (rng, env, budget, fx, fy, bodyLen) => {
  const rs = env.titleRects;
  const order: number[] = [];
  for (let i = 0; i < rs.length; i++) order.push(i);
  order.sort((a, b) => budget.ink[b] - budget.ink[a]); /* 优先笔画最粗的字 */
  for (const i of order) {
    if (budget.familiar[i] > 0.8) continue;
    const r = rs[i];
    const x = r.x + r.w / 2;
    const y = r.y + r.h * 0.62;
    if (!spotOk(env, x, y, bodyLen * 0.45)) continue;
    return { kind: "sleep", x, y, heading: rng.chance(0.5) ? 0 : Math.PI, x1: x, y1: y, rects: [i], dur: rng.range(8, 20), side: 1, hz: 0, bite: 0, until: 0 };
  }
  return null;
};

const planRunAlong: Planner = (rng, env, budget, fx, fy, bodyLen) => {
  const rs = env.titleRects;
  const lines = new Map<number, number[]>();
  for (let i = 0; i < rs.length; i++) {
    const l = rs[i].line;
    const a = lines.get(l);
    if (a) a.push(i);
    else lines.set(l, [i]);
  }
  const groups: number[][] = [];
  lines.forEach((g) => {
    if (g.length >= 2) groups.push(g);
  });
  if (!groups.length) return null;
  const g = rng.pick(groups);
  let xa = 1e9;
  let xb = -1e9;
  let yc = 0;
  for (const i of g) {
    const r = rs[i];
    xa = Math.min(xa, r.x);
    xb = Math.max(xb, r.x + r.w);
    yc += r.y + r.h * 0.55;
  }
  yc /= g.length;
  const b = safeBox(env, bodyLen * 0.5);
  xa = Math.max(xa, b.x);
  xb = Math.min(xb, b.x + b.w);
  if (xb - xa < bodyLen * 1.2) return null;
  if (!inBox(b, xa, yc) || !inBox(b, xb, yc)) return null;
  if (hitAvoid(env, xa, yc, bodyLen * 0.4) || hitAvoid(env, xb, yc, bodyLen * 0.4)) return null;
  const fromLeft = Math.abs(fx - xa) <= Math.abs(fx - xb);
  const v = rng.range(0.85, 1.5) * bodyLen;
  return {
    kind: "runAlong",
    x: fromLeft ? xa : xb,
    y: yc,
    heading: fromLeft ? 0 : Math.PI,
    x1: fromLeft ? xb : xa,
    y1: yc,
    rects: g,
    dur: clamp((xb - xa) / v, 1.8, 2.4), /* 沿字跑 + 减速 ≤ 3 s */
    side: 1,
    hz: 0,
    bite: 0,
    until: 0
  };
};

const PLANNERS: Record<ToyKind, Planner> = {
  chew: planChew,
  climb: planClimb,
  sleep: planSleep,
  runAlong: planRunAlong
};

/** 趴卧位：笔画最粗的字下方（依次往下找，够不到就放弃） */
export function pickLieSpot(env: CatEnv, budget: ToyBudget, fx: number, fy: number, bodyLen: number, reach: number): { x: number; y: number } | null {
  const rs = env.titleRects;
  if (!rs.length) return null;
  const order: number[] = [];
  for (let i = 0; i < rs.length; i++) order.push(i);
  order.sort((a, b) => budget.ink[b] - budget.ink[a]);
  for (const i of order) {
    const r = rs[i];
    const x = r.x + r.w / 2;
    const y = r.y + r.h + bodyLen * 0.46;
    if (!spotOk(env, x, y, bodyLen * 0.5)) continue;
    const d = Math.hypot(x - fx, y - fy);
    if (d > reach || d < bodyLen * 0.7) continue;
    return { x, y };
  }
  return null;
}
