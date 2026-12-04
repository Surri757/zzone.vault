/**
 * 行为姿态 → 渲染姿态（整合层）。
 *
 * 两块模块各有自己的体型比例：行为模块按厘米（`scale` = px/cm，躯干 46 cm），
 * 渲染模块按自己的骨架单位（`scale` = px/单位，躯干 110 单位）。直接对接会让肩 / 髋错位、
 * 腿被拉直或缩成一团。整合的办法：把行为给的关节位置**原样**交给渲染骨架
 * （躯干 6 节点 / 颈端 / 尾巴 7 节点，见 render/rig.ts 的可选覆盖），
 * 只用一个比例把渲染的腿长、躯干粗细换算成 px —— 脚严格落在行为给的舞台坐标上，不脚滑。
 */
import type { CatPose as BehaviorPose } from "../behavior/types";
import type { CatPose as RenderPose } from "../render";

/**
 * 渲染骨架单位 / 厘米。取 2.1：渲染的腿长 46 单位 ≈ 21.9 cm，行为的肩高 24.5 cm、
 * 关节再下沉 7 单位（3.3 cm）→ 腿既不拉直也不缩成一团；髋 / 肩半宽 8.5–9.5 单位 ≈ 4–4.5 cm，
 * 与行为的 5.2 cm 站姿半宽同量级。
 */
export const RIG_UNITS_PER_CM = 2.1;

/** 渲染尾巴的节点数（尾根 → 尾尖） */
const TAIL_OUT = 7;

export function createBridgePose(): RenderPose {
  return {
    root: { x: 0, y: 0, heading: 0, lift: 0 },
    spine: [0, 0, 0, 0, 0],
    legs: [0, 1, 2, 3].map(() => ({ foot: [0, 0, 0] as [number, number, number], phase: 0.25 })),
    tail: [0, 0, 0, 0, 0, 0],
    head: { yaw: 0, pitch: 0, roll: 0, jaw: 0 },
    ears: [0, 0],
    scale: 1,
    nodes: new Array(18).fill(0),
    neckEnd: [0, 0, 0],
    tailPts: new Array(21).fill(0)
  };
}

/** 把行为姿态写进渲染姿态（对象复用，渲染侧即取即用） */
export function bridgePose(src: BehaviorPose, out: RenderPose): RenderPose {
  /* 渲染的 scale 是「px / 骨架单位」：行为给的是 px/cm，除以「单位 / cm」 */
  out.scale = Math.max(0.05, src.scale) / RIG_UNITS_PER_CM;
  out.root.x = src.root.x;
  out.root.y = src.root.y;
  out.root.heading = src.root.heading;
  out.root.lift = src.root.lift;

  /* 躯干：行为脊柱 7 个关节（0 = 颈根 … 6 = 臀）→ 渲染 6 个节点（骨盆 → 胸） */
  const sp = src.spine;
  const nodes = out.nodes as number[];
  for (let i = 0; i < 6; i++) {
    const k = (6 - i) * 3;
    nodes[i * 3] = sp[k];
    nodes[i * 3 + 1] = sp[k + 1];
    nodes[i * 3 + 2] = sp[k + 2];
  }
  const neck = out.neckEnd as [number, number, number];
  neck[0] = sp[0];
  neck[1] = sp[1];
  neck[2] = sp[2];

  /* 尾巴：行为 9 个关节 → 渲染 7 个节点（沿链线性重采样，保留离纸高度） */
  const tl = src.tail;
  const nIn = Math.max(2, Math.floor(tl.length / 3));
  const tp = out.tailPts as number[];
  for (let i = 0; i < TAIL_OUT; i++) {
    const u = (i / (TAIL_OUT - 1)) * (nIn - 1);
    const i0 = Math.min(nIn - 2, Math.floor(u));
    const f = u - i0;
    for (let c = 0; c < 3; c++) tp[i * 3 + c] = tl[i0 * 3 + c] * (1 - f) + tl[(i0 + 1) * 3 + c] * f;
  }

  for (let i = 0; i < 4; i++) {
    const a = src.legs[i];
    const b = out.legs[i];
    if (!a || !b) continue;
    b.foot[0] = a.foot[0];
    b.foot[1] = a.foot[1];
    b.foot[2] = a.foot[2];
    b.phase = a.phase;
  }
  out.head.yaw = src.head.yaw;
  out.head.pitch = src.head.pitch;
  out.head.roll = src.head.roll;
  out.head.jaw = src.head.jaw;
  out.ears[0] = src.ears[0];
  out.ears[1] = src.ears[1];
  return out;
}
