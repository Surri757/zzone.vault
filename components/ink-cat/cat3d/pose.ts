/**
 * 新猫 —— 姿态数据与行为层适配。
 *
 * 行为层（components/ink-cat/behavior）保留，它产出的是「关节位置」：
 *   scale = px/cm；spine = 7 个关节的舞台坐标（0 = 颈根 … 6 = 臀）；
 *   tail = 9 个关节的舞台坐标；legs[4].foot = 四只爪的舞台坐标 + 离纸高度。
 *
 * 新猫的骨架**直接跟随这些关节位置**（只用自己的体块粗细与腿长），因此
 * 脚严格落在行为层给的落点上 —— 脚印与水波的落点（water 模块用同一份 footEvents）不会错位。
 * 旧猫的 CAT_RIG / solveSkeleton 在新猫里没有任何地位。
 *
 * 单位：猫局部坐标厘米（x 前、y 左、z 上；原点在肩胛正下方的地面上）。
 */
import type { CatPose, CatCoat, CatSecondary } from "../behavior/types";
import { JOINTS, TAIL, type V3 } from "./sdf";

export interface Cat3DState {
  /** 舞台上的根：肩胛（脊柱关节 1）的舞台位置与朝向 */
  root: { x: number; y: number; heading: number };
  /** 脊柱 4 个节点（猫局部 cm）：0 肩胛 1 胸 2 腰 3 髋 */
  spine: [number, number, number][];
  /** 颈根（猫局部 cm） */
  neck: [number, number, number];
  /** 四只爪（猫局部 cm）：0 左前 1 右前 2 左后 3 右后 */
  feet: [number, number, number][];
  /** 尾巴 9 个节点（猫局部 cm）：尾根 → 尾尖 */
  tail: [number, number, number][];
  head: { yaw: number; pitch: number; roll: number; jaw: number };
  /** [左, 右] 耳外翻（弧度，0 = 竖起） */
  ears: [number, number];
  earTwitch: [number, number];
  earTurn: [number, number];
  /** 呼吸相位 0..1 与强度 0..1（胸腔起伏） */
  breath: number;
  breathAmp: number;
  /** 眨眼闭合度 0..1 */
  blink: number;
  /** 胡须摆动 -1..1 */
  whisker: number;
  /** 脊背弓起量 0..1 */
  arch: number;
  /** 四只爪的落地重量 0..1（落地瞬间冲高再回弹：腕 / 飞节微屈、身体微沉） */
  pawWeight: [number, number, number, number];
  /** 毛色与花纹（奶牛猫） */
  coat: CatCoat;
  /** px / cm（行为层给的体型） */
  k: number;
  /** 新猫躯干长 / 行为层躯干长：足端与脚印、水波落点都按它缩放，腿才不会被拉直成高跷 */
  ratio: number;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const num = (v: unknown, d: number): number => (typeof v === "number" && isFinite(v) ? v : d);

const EMPTY_SECONDARY: CatSecondary = {
  breath: 0,
  breathAmp: 0,
  blink: 0,
  earTwitch: [0, 0],
  earTurn: [0, 0],
  whisker: 0,
  arch: 0,
  pawWeight: [0, 0, 0, 0]
};
const EMPTY_COAT: CatCoat = { pattern: 2, seed: 0.5, tone: 0.6 };

/** 行为层姿态 → 新猫骨骼输入 */
export function toCat3DState(pose: CatPose, secondary?: CatSecondary, coat?: CatCoat): Cat3DState {
  const sec = secondary || EMPTY_SECONDARY;
  const k = Math.max(0.05, num(pose.scale, 3));
  const heading = num(pose.root.heading, 0);
  const cs = Math.cos(heading);
  const sn = Math.sin(heading);
  const sp = pose.spine || [];
  const tl = pose.tail || [];

  /* 肩胛 = 行为层脊柱关节 1；猫局部原点就在它正下方的地面上 */
  const ox = num(sp[3], num(pose.root.x, 0));
  const oy = num(sp[4], num(pose.root.y, 0));
  const toLocal = (X: number, Y: number, H: number): [number, number, number] => {
    const dx = X - ox;
    const dy = Y - oy;
    const along = dx * cs + dy * sn;
    const across = -dx * sn + dy * cs;
    /* 舞台 y 向下：across 为正 = 屏幕下方 = 猫的左侧（猫朝右时） */
    return [along / k, across / k, Math.max(0, H) / k];
  };
  const node = (arr: readonly number[], i: number): [number, number, number] =>
    toLocal(num(arr[i * 3], ox), num(arr[i * 3 + 1], oy), num(arr[i * 3 + 2], 0));

  /* 行为层 7 个关节（0 颈根 … 6 臀）。新猫的体型用**自己的解剖比例**（sdf.ts 的 JOINTS），
     行为层只提供方向与高度 —— 直接照搬行为层的关节间距会把躯干拉长近五成（实测 38.2 cm vs 真实 26 cm），
     读成一根腊肠。脚仍然严格落在行为层给的落点上。 */
  const dirOf = (a: [number, number, number], b: [number, number, number]): [number, number, number] => {
    const d: [number, number, number] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const l = Math.hypot(d[0], d[1], d[2]);
    return l > 1e-6 ? [d[0] / l, d[1] / l, d[2] / l] : [-1, 0, 0];
  };
  const segLen = (a: V3, b: V3): number => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const step = (from: [number, number, number], dir: [number, number, number], len: number): [number, number, number] => [
    from[0] + dir[0] * len,
    from[1] + dir[1] * len,
    from[2] + dir[2] * len
  ];

  const j1 = node(sp, 1);
  const j3 = node(sp, 3);
  const j5 = node(sp, 5);
  const j6 = node(sp, 6);
  /* 相邻两段脊柱的方向变化限制在 ±0.5 rad：行为层趴下时脊柱关节的扭转直接照搬会把腰腹扭成一条细带 */
  const limitDir = (d: [number, number, number], prev: [number, number, number], lim: number): [number, number, number] => {
    const dotp = Math.max(-1, Math.min(1, d[0] * prev[0] + d[1] * prev[1] + d[2] * prev[2]));
    const ang = Math.acos(dotp);
    if (ang <= lim) return d;
    const k = lim / ang;
    const o: [number, number, number] = [prev[0] + (d[0] - prev[0]) * k, prev[1] + (d[1] - prev[1]) * k, prev[2] + (d[2] - prev[2]) * k];
    const l = Math.hypot(o[0], o[1], o[2]) || 1;
    return [o[0] / l, o[1] / l, o[2] / l];
  };
  const d0 = dirOf(j1, j3);
  const d1 = limitDir(dirOf(j3, j5), d0, 0.3);
  const d2 = limitDir(dirOf(j5, j6), d1, 0.3);
  const spine: [number, number, number][] = [j1];
  spine.push(step(spine[0], d0, segLen(JOINTS.withers, JOINTS.thorax)));
  spine.push(step(spine[1], d1, segLen(JOINTS.thorax, JOINTS.lumbar)));
  spine.push(step(spine[2], d2, segLen(JOINTS.lumbar, JOINTS.hip)));
  /* 脊柱节点不贴地：猫趴下时腹部贴地，但背线仍在地面上方（躯干半深 6.4 cm）。
     贴地的话躯干体块会陷进地面、腹面翻到上面被白腹规则判成白 → 趴姿读成「白猫」。 */
  for (const s of spine) s[2] = Math.max(s[2], 8.2);
  /* 颈根：朝行为层颈根（关节 0）的方向伸出去；颈不许朝下（否则整只猫会上下颠倒） */
  const nd = dirOf(j1, node(sp, 0));
  if (nd[2] < 0.2) {
    nd[2] = 0.2;
    const l = Math.hypot(nd[0], nd[1], nd[2]) || 1;
    nd[0] /= l;
    nd[1] /= l;
    nd[2] /= l;
  }
  const neck = step(spine[0], nd, segLen(JOINTS.withers, JOINTS.neckRoot));

  /* 行为层的躯干（肩胛 → 臀）比新猫长（实测 38 cm vs 真实 26 cm）：足端与尾根按比例收回来，
     否则后足落在新猫髋部后方十几厘米，腿被拉直成高跷、躯干视觉上被拉成腊肠。
     离纸高度不缩放。脚印与水波落点由 integrate 用同一个 ratio 同步缩放，脚仍然踩在自己的脚印上。 */
  const spanCm = Math.hypot(j6[0] - j1[0], j6[1] - j1[1], j6[2] - j1[2]);
  const ratio = Math.min(1.2, Math.max(0.5, 26 / Math.max(1e-3, spanCm)));

  const feet: [number, number, number][] = [];
  for (let i = 0; i < 4; i++) {
    const f = pose.legs && pose.legs[i] ? pose.legs[i].foot : undefined;
    if (!f) {
      feet.push([0, 0, 0]);
      continue;
    }
    const loc = toLocal(num(f[0], ox), num(f[1], oy), num(f[2], 0));
    feet.push([loc[0] * ratio, loc[1] * ratio, loc[2]]);
  }

  /* 尾巴：尾根相对**髋**的偏移按 ratio 收回（不是相对肩胛 —— 相对肩胛缩放会把尾根拉到髋的前方），
     各段方向跟随行为层，长度用新猫自己的（尾长约 27 cm）。尾巴不穿地：每节的离纸高度有下限。 */
  const tail: [number, number, number][] = [];
  const tn = Math.floor(tl.length / 3);
  const t0raw: [number, number, number] = tn > 0 ? node(tl, 0) : [j6[0] - 3, 0, j6[2]];
  const t0: [number, number, number] = [
    spine[3][0] + (t0raw[0] - j6[0]) * ratio * 0.6,
    spine[3][1] + (t0raw[1] - j6[1]) * ratio * 0.6,
    Math.max(t0raw[2], spine[3][2] - 1.5)
  ];
  let tp: [number, number, number] = t0;
  tail.push(tp);
  let prevDir: [number, number, number] = dirOf(tp, tn > 1 ? node(tl, 1) : step(tp, [-1, 0, -0.3], 3));
  for (let i = 1; i < 9; i++) {
    const a = tn > 0 ? node(tl, Math.min(tn - 1, Math.round(((i - 1) / 8) * (tn - 1)))) : tp;
    const b = tn > 0 ? node(tl, Math.min(tn - 1, Math.round((i / 8) * (tn - 1)))) : step(tp, [-1, 0, -0.3], 3);
    let d = dirOf(a, b);
    /* 相邻两段的方向变化限制在 ±0.45 rad：行为层的尾巴卷曲度直接照搬会卷成螺旋 / 闭合圆环 */
    const dotp = Math.max(-1, Math.min(1, d[0] * prevDir[0] + d[1] * prevDir[1] + d[2] * prevDir[2]));
    const ang = Math.acos(dotp);
    const lim = 0.3;
    if (ang > lim) {
      const k = lim / ang;
      d = [prevDir[0] + (d[0] - prevDir[0]) * k, prevDir[1] + (d[1] - prevDir[1]) * k, prevDir[2] + (d[2] - prevDir[2]) * k];
      const l = Math.hypot(d[0], d[1], d[2]) || 1;
      d = [d[0] / l, d[1] / l, d[2] / l];
    }
    prevDir = d;
    tp = step(tp, d, segLen(TAIL[i - 1], TAIL[i]));
    /* 尾巴不穿地：尾尖贴地时停在纸面上方（尾半径 1.75 cm） */
    tp[2] = Math.max(tp[2], 2.2);
    tail.push(tp);
  }

  const head = pose.head || { yaw: 0, pitch: 0, roll: 0, jaw: 0 };
  const ears = pose.ears || [0, 0];

  return {
    root: { x: ox, y: oy, heading },
    spine,
    neck,
    feet,
    tail,
    head: {
      yaw: clamp(num(head.yaw, 0), -1.3, 1.3),
      pitch: clamp(num(head.pitch, 0), -1.1, 1.1),
      roll: clamp(num(head.roll, 0), -1.1, 1.1),
      jaw: clamp(num(head.jaw, 0), 0, 0.9)
    },
    ears: [clamp(num(ears[0], 0), 0, 1.4), clamp(num(ears[1], 0), 0, 1.4)],
    earTwitch: [clamp(num(sec.earTwitch[0], 0), -0.6, 0.6), clamp(num(sec.earTwitch[1], 0), -0.6, 0.6)],
    earTurn: [clamp(num(sec.earTurn[0], 0), -1, 1), clamp(num(sec.earTurn[1], 0), -1, 1)],
    breath: clamp(num(sec.breath, 0), 0, 1),
    breathAmp: clamp(num(sec.breathAmp, 0), 0, 1),
    blink: clamp(num(sec.blink, 0), 0, 1),
    whisker: clamp(num(sec.whisker, 0), -1, 1),
    arch: clamp(num(sec.arch, 0), 0, 1),
    pawWeight: [
      clamp(num(sec.pawWeight[0], 0), 0, 1),
      clamp(num(sec.pawWeight[1], 0), 0, 1),
      clamp(num(sec.pawWeight[2], 0), 0, 1),
      clamp(num(sec.pawWeight[3], 0), 0, 1)
    ],
    coat: coat || EMPTY_COAT,
    k,
    ratio
  };
}
