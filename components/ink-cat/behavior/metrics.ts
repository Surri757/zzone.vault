/**
 * 猫的体型（单位 cm，1 单位 = 1 cm）与按视口缩放的规则。
 * 舞台上的每个长度 = 体型常量 × CatPose.scale。
 */
import type { CatEnv } from "./types";
import { clamp } from "./math";

export const BODY = {
  /** 鼻尖到臀（不含尾） */
  len: 46,
  /** 站立时的肩高 / 臀高 */
  shoulderH: 24.5,
  hipH: 24.5,
  /** 肩、髋相对身体中心的前向偏移 */
  shoulderX: 17,
  hipX: -17,
  /** 四肢左右半宽 */
  halfW: 5.2,
  /** 双骨腿的两段长度（前腿肘 / 后腿膝） */
  legUpper: 13,
  legLower: 13.2,
  /** 爪半径（cm）：猫爪约 4 cm 宽 → 半径 2.0；它同时决定爪印大小与水波注入半径，
      太小（1.35）时爪印只有 9 px、趾垫 2 px，涟漪也弱到读不出来 */
  pawR: 2.0,
  /** 尾长与节数 */
  tailLen: 30,
  tailSeg: 8,
  /** 颈根到鼻尖 */
  headLen: 9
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
  const side = Math.min(env.stage.w, env.stage.h);
  const len = clamp(charHeight(env) * 2.1, side * 0.16, side * 0.34);
  return len / BODY.len;
}
