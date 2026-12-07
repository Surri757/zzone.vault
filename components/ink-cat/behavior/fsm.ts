/**
 * 状态机：状态名、节奏表、转移概率与「静止占比」闸门。
 *
 * 节奏（已核的猫行为节奏）：
 *   跑 1.5–2.4 s → 减速 0.6 s（步频降、尾上扬配重）→ 到站：坐 / 站 / 直接趴 / 立刻再跑
 *   坐 3–8 s → 舔毛 / 环顾 / 趴；舔毛 / 环顾 2–5 s → 趴 4–10 s → （伸懒腰）→ 再跑
 *   每 3–5 轮出现一次打滚；走比跑多
 * 硬约束：跑 + 减速 ≤ 3 s；静止占比由 RestBudget 兜住（目标 ≥ 70%）。
 *
 * 「千变万化」：转移概率不再写死 —— 每次进入封面由时间种子派生一套性格（variety.ts），
 * 落在下面 ODDS 周围的硬边界内；停留时长再乘一个节奏系数（只作用于静止状态）。
 */
import type { Rng } from "./math";
import type { ArriveOdds, SitOdds, StandOdds } from "./variety";
import { RULES } from "./rules";

export type StateName =
  | "run"
  | "decel"
  | "sit"
  | "stand"
  | "groom"
  | "look"
  | "lie"
  | "sleep"
  | "roll"
  | "stretch"
  | "chew"
  | "climb"
  | "runAlong";

/** 会让猫在纸面上位移的状态（计入「动」的时间） */
export const MOVING: Record<StateName, boolean> = {
  run: true,
  decel: true,
  climb: true,
  runAlong: true,
  sit: false,
  stand: false,
  groom: false,
  look: false,
  lie: false,
  sleep: false,
  roll: false,
  stretch: false,
  chew: false
};

/** 空闲状态：只有在这里才做「理不理标题」的决策（伸懒腰 / 打滚时猫不理会标题） */
export const IDLE: Record<StateName, boolean> = {
  run: false,
  decel: false,
  climb: false,
  runAlong: false,
  sit: true,
  stand: true,
  groom: true,
  look: true,
  lie: true,
  sleep: false,
  roll: false,
  stretch: false,
  chew: false
};

export const TIMING = {
  runMin: 1.5,
  runMax: 2.4,
  decel: 0.6,
  sitMin: 3,
  sitMax: 8,
  standMin: 3,
  standMax: 8,
  groomMin: 2,
  groomMax: 5,
  lookMin: 2,
  lookMax: 5,
  lieMin: 4,
  lieMax: 10,
  rollMin: 2.6,
  rollMax: 4.2,
  stretchMin: 2.4,
  stretchMax: 3.8,
  sleepMin: 8,
  sleepMax: 20,
  chewMin: 4,
  chewMax: 7,
  runAlongMin: 1.8,
  runAlongMax: 2.4
} as const;

/** 基准转移概率（性格参数在它周围的硬边界内抖动，见 variety.ts） */
export const ODDS = {
  arrive: { sit: 0.45, stand: 0.25, lie: 0.2, run: 0.1 },
  afterSit: { groom: 0.4, look: 0.35, lie: 0.25 },
  afterStand: { look: 0.45, groom: 0.25, lie: 0.3 },
  afterGroomLie: 0.7,
  afterLookLie: 0.75
} as const;

export function arriveNext(rng: Rng, o: ArriveOdds, canRun: boolean): StateName {
  const r = rng.next();
  if (r < o.sit) return "sit";
  if (r < o.sit + o.stand) return "stand";
  if (r < o.sit + o.stand + o.lie) return "lie";
  return canRun ? "run" : "stand";
}

export function afterSitNext(rng: Rng, o: SitOdds): StateName {
  const r = rng.next();
  if (r < o.groom) return "groom";
  if (r < o.groom + o.look) return "look";
  return "lie";
}

export function afterStandNext(rng: Rng, o: StandOdds): StateName {
  const r = rng.next();
  if (r < o.look) return "look";
  if (r < o.look + o.groom) return "groom";
  return "lie";
}

/** 舔毛 / 环顾之后：接趴卧（偶尔再换一次） */
export function afterGroomNext(rng: Rng, pLie: number): StateName {
  return rng.chance(pLie) ? "lie" : "look";
}

export function afterLookNext(rng: Rng, pLie: number): StateName {
  return rng.chance(pLie) ? "lie" : "groom";
}

/**
 * 静止占比闸门：窗口内（指数衰减）统计动 / 静时间。
 * canMove 假设「这一段动完之后至少还有 minRest 秒静止」，否则刚跑完就永远不许再动。
 */
export class RestBudget {
  move = 0;
  rest = 0;
  moveAll = 0;
  restAll = 0;

  add(dt: number, moving: boolean): void {
    const k = Math.exp(-dt / RULES.restWindow);
    this.move *= k;
    this.rest *= k;
    if (moving) {
      this.move += dt;
      this.moveAll += dt;
    } else {
      this.rest += dt;
      this.restAll += dt;
    }
  }

  ratio(): number {
    const t = this.move + this.rest;
    return t > 1e-6 ? this.rest / t : 1;
  }

  ratioAll(): number {
    const t = this.moveAll + this.restAll;
    return t > 1e-6 ? this.restAll / t : 1;
  }

  canMove(d: number, minRest = 9): boolean {
    /* 当前占比已经低于下限：先趴够再说 */
    if (this.ratio() < RULES.restFloor) return false;
    return (this.rest + minRest) / (this.rest + this.move + d + minRest) >= RULES.restFloor;
  }
}
