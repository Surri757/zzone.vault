/**
 * 千变万化：每次进入封面用不同的时间种子；再由种子派生一整套「性格」参数
 * —— 停留节奏、转移概率、速度档、玩具兴趣 —— 全部夹在安全范围内。
 *
 * 「可控」的含义：这里给出的每一个区间都是硬边界。派生值永远落在区间内，
 * 而区间本身取自已经验证过的行为节奏（走 60% / 小跑 30% / 冲刺 10% 附近、
 * 到站坐 45% / 站 25% / 趴 20% / 再跑 10% 附近），所以不同种子之间「不同」，
 * 但都不会偏出「认得出是猫」的范围。
 *
 * 时间种子：`Date.now()` 是本模块唯一允许的时间源（约束里明确允许），且只在
 * 调用方**没给** seed 时使用 —— 给了 seed 的回归 / 抓帧仍然完全可复现。
 */
import type { Rng } from "./math";

let counter = 0;

/**
 * 解析种子：给了就用给的（可复现）；没给就用时间种子（每次进入封面都不同）。
 * 同一毫秒内建两个 brain 也会不同（叠了一个自增计数）。
 */
export function resolveSeed(seed?: number): number {
  if (typeof seed === "number" && isFinite(seed)) return (seed >>> 0) || 1;
  counter = (counter + 1) | 0;
  const t = Date.now();
  const h = Math.imul((t & 0xffffffff) ^ Math.imul(counter, 0x9e3779b1), 0x85ebca6b);
  return ((h ^ (h >>> 15)) >>> 0) || 1;
}

export interface ArriveOdds {
  sit: number;
  stand: number;
  lie: number;
  run: number;
}

export interface SitOdds {
  groom: number;
  look: number;
  lie: number;
}

export interface StandOdds {
  look: number;
  groom: number;
  lie: number;
}

export interface Personality {
  /** 停留时长系数：< 1 更活泼（停得短），> 1 更懒（停得久）。只作用于静止状态 */
  tempo: number;
  arrive: ArriveOdds;
  afterSit: SitOdds;
  afterStand: StandOdds;
  /** 舔毛 / 环顾之后接趴卧的概率 */
  afterGroomLie: number;
  afterLookLie: number;
  /** 速度档权重 [走, 小跑, 冲刺]（和为 1） */
  speedShare: [number, number, number];
  /** 三档速度区间（体长 / 秒）：走 < 1.5、小跑 1.5–2.9、冲刺 ≥ 2.9，与 pickGait 的阈值对齐 */
  walkV: [number, number];
  trotV: [number, number];
  gallopV: [number, number];
  /** 空闲决策点间隔（秒） */
  decide: [number, number];
  /** 每个决策点选标题互动的概率区间 */
  toyChance: [number, number];
  /** 每隔几轮打一次滚 */
  rollEvery: [number, number];
  /** 起身前伸懒腰的概率 */
  stretch: number;
}

function norm3(a: number, b: number, c: number): [number, number, number] {
  const s = a + b + c;
  return [a / s, b / s, c / s];
}

function norm4(a: number, b: number, c: number, d: number): [number, number, number, number] {
  const s = a + b + c + d;
  return [a / s, b / s, c / s, d / s];
}

/** 由种子派生性格。所有区间都是硬边界（见文件头）。 */
export function makePersonality(rng: Rng): Personality {
  const arrive = norm4(rng.range(0.3, 0.55), rng.range(0.18, 0.34), rng.range(0.14, 0.3), rng.range(0.05, 0.18));
  const afterSit = norm3(rng.range(0.28, 0.52), rng.range(0.25, 0.45), rng.range(0.15, 0.35));
  const afterStand = norm3(rng.range(0.35, 0.55), rng.range(0.15, 0.35), rng.range(0.2, 0.4));
  const speedShare = norm3(rng.range(0.5, 0.72), rng.range(0.2, 0.38), rng.range(0.06, 0.2));
  return {
    tempo: rng.range(0.82, 1.22),
    arrive: { sit: arrive[0], stand: arrive[1], lie: arrive[2], run: arrive[3] },
    afterSit: { groom: afterSit[0], look: afterSit[1], lie: afterSit[2] },
    afterStand: { look: afterStand[0], groom: afterStand[1], lie: afterStand[2] },
    afterGroomLie: rng.range(0.55, 0.85),
    afterLookLie: rng.range(0.6, 0.88),
    speedShare,
    walkV: [rng.range(1.0, 1.1), rng.range(1.3, 1.45)],
    trotV: [rng.range(1.7, 1.95), rng.range(2.3, 2.6)],
    gallopV: [rng.range(3.0, 3.3), rng.range(3.6, 3.9)],
    decide: [rng.range(6, 8), rng.range(9, 12)],
    toyChance: [rng.range(0.35, 0.38), rng.range(0.42, 0.45)],
    rollEvery: [3, 3 + rng.int(3)],
    stretch: rng.range(0.12, 0.3)
  };
}
