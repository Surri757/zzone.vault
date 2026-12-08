/**
 * 猫的体型（单位 cm，1 单位 = 1 cm）与按视口缩放的规则。
 * 舞台上的每个长度 = 体型常量 × CatPose.scale。
 */
import type { CatEnv } from "./types";
import { clamp } from "./math";

/**
 * 体型常量（cm）。与新猫的解剖（components/ink-cat/cat/anatomy.ts）一一对应：
 * 脊柱 33.2 cm（颈根 → 尾根）、肩关节在颈根后方、髋关节在臀前、四肢骨链三段。
 */
export const BODY = {
  /** 鼻尖到臀（不含尾） */
  len: 44.5,
  /** 脊柱长度（颈根 → 尾根）：行为层的 7 个脊柱关节沿它分布 */
  spineLen: 30.7,
  /** 站立时脊柱在颈根 / 尾根的高度 */
  shoulderH: 23.2,
  hipH: 21.6,
  /** 肩关节、髋关节相对脊柱中点的前向偏移（文档与原型用） */
  shoulderX: 18.8,
  hipX: -10.8,
  /** 四肢左右半宽（站立）；行走时收窄到一半（真猫步宽约 3 cm） */
  halfW: 3.6,
  /** 腿的可达长度（肩 → 爪 / 髋 → 爪，三段骨链全长）：可达半径按三维距离算 */
  legUpper: 11.3,
  legLower: 11.3,
  /** 脊柱到肩关节 / 髋关节的落差 */
  dropFront: 3.92,
  dropHind: 3.5,
  /** 爪半径（cm）：猫爪约 4 cm 宽 → 半径 1.9；它同时决定爪印大小与水波注入半径 */
  pawR: 1.9,
  /** 尾长与节数 */
  tailLen: 28,
  tailSeg: 8,
  /** 颈根到鼻尖 */
  headLen: 14
} as const;

export const SPINE_JOINTS = 7;
export const TAIL_JOINTS = 9;
export const LEG_COUNT = 4;

/** 标题字高（px，均值）；没有标题时按视口短边给一个参考值 */
export function charHeight(env: CatEnv): number {
  const rs = env.titleRects;
  if (!rs.length) return Math.min(env.stage.w, env.stage.h) * 0.1;
  let sum = 0;
  for (const r of rs) sum += r.h;
  return sum / rs.length;
}

/**
 * 体型缩放（px / cm）：猫身长 ≈ 2.1 个字高，并夹在视口短边的 16%–34% 之间。
 * 小屏上标题字更小 → 猫也更小；大屏上不会长到抢标题。
 */
export function bodyScale(env: CatEnv): number {
  /* 宿主直接给体长（px）时用它：猫在封面上的大小由宿主定，不受地面坐标系换算影响 */
  if (typeof env.catLen === "number" && env.catLen > 0) return env.catLen / BODY.len;
  const side = Math.min(env.stage.w, env.stage.h);
  const len = clamp(charHeight(env) * 2.1, side * 0.16, side * 0.34);
  return len / BODY.len;
}
