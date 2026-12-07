/**
 * 行为层 → 新猫骨架输入的适配。
 *
 * 行为层产出的是关节位置（脊柱 7、尾 9、四只爪），单位是它自己的舞台单位（px，1 cm = scale px）。
 * 新猫的骨架用自己的解剖比例（cm），所以这里只做单位换算与通道搬运，
 * 方向与高度都照行为层给 —— 行为层的体型常量已经改成真猫比例（见 behavior/metrics.ts），不再需要折算。
 */
import type { CatCoat, CatPose, CatSecondary } from "../behavior/types";
import type { CatState } from "./rig";

export function makeCatState(): CatState {
  return {
    root: { x: 0, y: 0, heading: 0 },
    spine: new Array(21).fill(0),
    feet: [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0]
    ],
    legPhase: [0, 0, 0, 0],
    tail: new Array(27).fill(0),
    head: { yaw: 0, pitch: 0, roll: 0, jaw: 0 },
    ears: [0, 0],
    earTwitch: [0, 0],
    earTurn: [0, 0],
    breath: 0,
    breathAmp: 0,
    blink: 0,
    whisker: 0,
    arch: 0,
    pawWeight: [0, 0, 0, 0],
    roll: 0,
    coat: { pattern: 2, seed: 0.37, tone: 0.6 }
  };
}

/**
 * 行为层的舞台坐标：x 向右、y 向下（朝观众）、z 向上。
 * 猫的世界坐标：x 向右、y 远离观众（屏幕上方）、z 向上 —— 右手系，猫的左侧是 +y。
 * 所以 y 取反、朝向取反；x 与高度不变。
 */
export function toCatState(pose: CatPose, sec: CatSecondary | undefined, coat: CatCoat | undefined, out: CatState): CatState {
  const s = pose.scale > 0 ? pose.scale : 1;
  const inv = 1 / s;
  out.root.x = pose.root.x * inv;
  out.root.y = -pose.root.y * inv;
  out.root.heading = -pose.root.heading;
  for (let i = 0; i < 21; i++) out.spine[i] = pose.spine[i] * inv * (i % 3 === 1 ? -1 : 1);
  for (let i = 0; i < 27; i++) out.tail[i] = pose.tail[i] * inv * (i % 3 === 1 ? -1 : 1);
  for (let i = 0; i < 4; i++) {
    const f = pose.legs[i].foot;
    out.feet[i][0] = f[0] * inv;
    out.feet[i][1] = -f[1] * inv;
    out.feet[i][2] = f[2] * inv;
    out.legPhase[i] = pose.legs[i].phase;
  }
  out.head.yaw = pose.head.yaw;
  out.head.pitch = pose.head.pitch;
  out.head.roll = pose.head.roll;
  out.head.jaw = pose.head.jaw;
  out.ears[0] = pose.ears[0];
  out.ears[1] = pose.ears[1];
  out.roll = pose.roll || 0;
  if (sec) {
    out.earTwitch[0] = sec.earTwitch[0];
    out.earTwitch[1] = sec.earTwitch[1];
    out.earTurn[0] = sec.earTurn[0];
    out.earTurn[1] = sec.earTurn[1];
    out.breath = sec.breath;
    out.breathAmp = sec.breathAmp;
    out.blink = sec.blink;
    out.whisker = sec.whisker;
    out.arch = sec.arch;
    out.pawWeight[0] = sec.pawWeight[0];
    out.pawWeight[1] = sec.pawWeight[1];
    out.pawWeight[2] = sec.pawWeight[2];
    out.pawWeight[3] = sec.pawWeight[3];
  }
  if (coat) {
    out.coat.pattern = coat.pattern;
    out.coat.seed = coat.seed;
    out.coat.tone = coat.tone;
  }
  return out;
}
