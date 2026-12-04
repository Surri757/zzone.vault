/**
 * 「墨」封面活猫 —— 骨架与姿态解算（纯数学，无 WebGL / DOM）。
 *
 * 坐标：舞台坐标 px（x 右、y 下），第三维是离纸高度 h（向上为正）。
 * 假透视（斜俯视，视线与纸面法线夹角 35°）：纸面坐标原样上屏，只有高度被投到屏幕上方（压缩 tan35°）；
 * 深度键 = y·cos35° + h·sin35°（越大越靠近相机）。
 *
 * 体型约定（原生路径与整合层的覆盖路径同一套）：
 *   躯干 6 个节点（骨盆 → 胸）连成的那条线是**背线**（背脊），躯干挂在节点线下方
 *   （背顶高出节点线 backLine，腹底在节点线下 trunkUp + trunkDown − backLine）。
 *   行为模块的脊柱关节线也在肩高 / 臀高这条线上，两条路径因此比例一致。
 *
 * 姿态语义（行为模块按此填写；缺项 / NaN 一律按 0 或默认值处理）：
 *   legs       顺序 0 左前、1 右前、2 左后、3 右后；foot = [舞台 x, 舞台 y, 离纸高度]。
 *   spine      5 个关节的偏航弯曲（弧度）：0..3 在躯干内部（骨盆 → 肩），4 在颈根。
 *              root.heading 是躯干正中那一节（第 3 节）的朝向。
 *   tail       6 个关节的偏航弯曲（弧度，逐节累加），从尾根（朝后）起算。
 *   tailPitch  （可选）6 个关节的俯仰增量（弧度，逐节累加，正 = 向上）。
 *              不给时尾巴自然下垂、末端微弯（猫尾）；给了就以上扬 / 下压为准（减速上扬、睡时贴地）。
 *   ears       [左, 右] 外翻程度（弧度，0 = 竖起，越大越贴向两侧后方）。
 *   root.lift  背线中点离纸高度（站立 ≈ CAT_RIG.standLift × scale）。
 *   坐起       不在姿态里：渲染端按后足前伸量自动判断（后足比髋部前移 ≥ 27 × scale 即完全坐起）。
 */
import type { CatPose } from "./index";

export type V3 = [number, number, number];

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];
export const len = (a: V3): number => Math.sqrt(dot(a, a));
export const unit = (a: V3): V3 => {
  const l = len(a);
  return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
};
export const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;
const num = (v: unknown, d: number): number => (typeof v === "number" && isFinite(v) ? v : d);
const at = (a: readonly number[] | null | undefined, i: number): number => num(a ? a[i] : 0, 0);
const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

const DEG = Math.PI / 180;

/**
 * 假透视参数：斜俯视，视线与纸面法线夹角 35°（在 25–35° 区间内）。
 * 纸面坐标不做任何压缩（脚必须落在行为模块给的舞台坐标上）；只有高度被投到屏幕上方，
 * 压缩系数 = tan35° ≈ 0.70 —— 观感就是「从斜上方看桌上的猫」。
 * 深度键 = y·cos35° + h·sin35°（越大越靠近相机）。
 */
export const VIEW = {
  tiltDeg: 35,
  heightK: Math.tan(35 * DEG),
  skewX: 0,
  depthY: Math.cos(35 * DEG),
  depthH: Math.sin(35 * DEG)
} as const;

/**
 * 体型比例（scale = 1 时的舞台 px）。行为模块用它算髋 / 肩位置与腿长。
 * 躯干 5 节 × 17 = 85，腿 46（关节到踝）—— 躯干 / 腿 ≈ 1.85，贴近真实猫的身长 46 cm / 肩高 24.5 cm（1.88）；
 * 整合层给的真实脊柱（46 cm × 2.1 单位/cm = 96.6 单位，含颈）走覆盖路径，比例与这里一致。
 */
export const CAT_RIG = {
  /** 躯干 5 节，每节长度 */
  seg: 17,
  /** 6 个躯干节点（骨盆 → 胸）的截面：左右半宽 / 背高（节点线以上）/ 腹深（节点线以下）。
   *  前深后浅：胸（第 4 节）最深、腰腹（第 2 节）收起、髋（第 1 节）带大腿的肉感；
   *  长深比 ≈ 2.5（盲测判 3:1 的均匀长筒是鼬科读法的主要来源）。 */
  trunkRu: [11.5, 13, 11.4, 12.4, 12.6, 10.6],
  trunkUp: [10, 11.5, 11, 12, 12.5, 11.5],
  trunkDown: [12.5, 16.5, 13, 17.5, 19.5, 17],
  /** 背线（节点线）高出躯干顶面的距离：把背顶抬离节点线，肚子下面才露得出腿 */
  backLine: 6,
  /** 颈顶高出颈线（节点线）的距离：比背顶低，颈与肩之间才有凹陷 */
  neckTop: 4.2,
  /** 站立 / 趴下时背线中点的离纸高度 */
  standLift: 51,
  lieLift: 28,
  /** 端坐时的 root.pitch */
  sitPitch: 0.42,
  /** 髋关节：沿躯干前移量、左右半宽、相对背线下沉量 */
  hip: { along: 6, side: 8.8, down: 4.5 },
  /** 肩关节：along 为负 = 从胸端往回退 */
  shoulder: { along: -7, side: 7.8, down: 2.5 },
  /** 前腿：上臂 / 前臂 / 爪高 */
  front: { upper: 22, lower: 22, paw: 7 },
  /** 后腿：大腿 / 小腿 / 爪高 */
  hind: { upper: 22, lower: 24, paw: 7 },
  neck: 10,
  headLen: 11,
  /** 头心相对颈端的前移 / 上移 */
  headFwd: 8.5,
  headUp: 2.5,
  tailSeg: 10.5,
  /** 覆盖路径下尾根相对行为尾根的下沉量（单位），让尾巴从臀中线而不是背顶出来 */
  tailRootDrop: 4,
  /** 尾根 / 尾尖半径（猫尾细而均匀、末端圆钝；尾根直径 ≈ 躯干深度的 0.3） */
  tailR: [4.2, 4]
} as const;

export interface Leg {
  front: boolean;
  /** 髋 / 肩关节 */
  joint: V3;
  /** 膝 / 肘 */
  knee: V3;
  /** 飞节 / 腕 */
  ankle: V3;
  /** 爪心 */
  paw: V3;
  /** 行为模块给的足端（落地点） */
  foot: V3;
  side: V3;
  fwd: V3;
}

export interface Skeleton {
  scale: number;
  pitch: number;
  /** 坐起程度 0..1.15（渲染端按后足前移量推断；走覆盖路径时恒为 0） */
  sit: number;
  /** 蜷曲程度 0..1：脊柱弯曲总量大且身体贴近纸面（蜷睡） */
  curl: number;
  /** 躯干粗细系数：覆盖路径下脊柱被压缩（蜷睡）时略收，免得缩成一个球 */
  girth: number;
  /** 躯干 6 个节点（骨盆 P0 → 胸 P5）及其局部坐标轴 */
  nodes: V3[];
  tan: V3[];
  side: V3[];
  up: V3[];
  neckEnd: V3;
  neckDir: V3;
  neckSide: V3;
  neckUp: V3;
  /** 头中心与头的前 / 右 / 上 */
  headC: V3;
  hf: V3;
  hs: V3;
  hu: V3;
  /** 张口角度（弧度，0 = 闭口） */
  jaw: number;
  /** [左, 右] 耳外翻程度 */
  ears: [number, number];
  /** 0 左前、1 右前、2 左后、3 右后 */
  legs: Leg[];
  /** 尾巴 7 个节点（尾根 → 尾尖） */
  tail: V3[];
}

/** 两段骨 IK：返回膝 / 肘位置与（可能被拉回的）末端 */
function ik2(j: V3, t: V3, l1: number, l2: number, hint: V3, floor: number): { k: V3; end: V3 } {
  const d = sub(t, j);
  const dist = len(d);
  const axis: V3 = dist > 1e-6 ? mul(d, 1 / dist) : [0, 0, -1];
  const dd = Math.min(Math.max(dist, Math.abs(l1 - l2) + 1e-3), (l1 + l2) * 0.995);
  const a = (l1 * l1 - l2 * l2 + dd * dd) / (2 * dd);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  let perp = sub(hint, mul(axis, dot(hint, axis)));
  if (len(perp) < 1e-4) perp = sub([0, 0, 1], mul(axis, axis[2]));
  perp = unit(perp);
  let k = add(add(j, mul(axis, a)), mul(perp, h));
  if (k[2] < floor) k = [k[0], k[1], floor];
  return { k, end: add(j, mul(axis, dd)) };
}

/** 坐起程度：看后足相对髋部往前伸了多少（端坐时后足收到腹下，站立 / 行走时在髋的下方或后方） */
function resolvePitch(pose: CatPose, s: number, th: number[]): number {
  const d = (t: number): V3 => [Math.cos(t), Math.sin(t), 0];
  /* 先按不俯仰的躯干摆出骨盆，量后足相对髋部的前移量。
     蜷睡时躯干是弯的，髋不在「直线躯干」上——按直线估会把蜷睡误判成端坐。 */
  const seg = CAT_RIG.seg * s;
  const n2 = sub([num(pose.root.x, 0), num(pose.root.y, 0), 0], mul(d(th[2]), seg * 0.5));
  const n1 = sub(n2, mul(d(th[1]), seg));
  const n0 = sub(n1, mul(d(th[0]), seg));
  const f = d(th[0]);
  const sd: V3 = [-f[1], f[0], 0];
  const hipC = add(n0, mul(f, CAT_RIG.hip.along * s));
  const legs = pose.legs || [];
  let sum = 0;
  let n = 0;
  for (let i = 2; i < 4; i++) {
    const ft = legs[i] ? legs[i].foot : undefined;
    if (!ft) continue;
    const sg = i === 2 ? -1 : 1;
    const hx = hipC[0] + sd[0] * sg * CAT_RIG.hip.side * s;
    const hy = hipC[1] + sd[1] * sg * CAT_RIG.hip.side * s;
    sum += ((num(ft[0], hx) - hx) * f[0] + (num(ft[1], hy) - hy) * f[1]) / s;
    n++;
  }
  if (!n) return 0;
  /* 前足也要在肩下（前后足同时大幅前伸 / 后撤是袭步的收拢相，不是坐） */
  const d4 = d(th[4]);
  const shC = sub(add(n2, mul(d(th[3]), seg)), mul(d4, -CAT_RIG.shoulder.along * s));
  let fsum = 0;
  let fn = 0;
  for (let i = 0; i < 2; i++) {
    const ft = legs[i] ? legs[i].foot : undefined;
    if (!ft) continue;
    fsum += Math.abs((num(ft[0], shC[0]) - shC[0]) * d4[0] + (num(ft[1], shC[1]) - shC[1]) * d4[1]) / s;
    fn++;
  }
  const gate = fn ? 1 - smooth(6, 12, fsum / fn) : 1;
  return CAT_RIG.sitPitch * smooth(12, 20, sum / n) * gate;
}

export function solveSkeleton(pose: CatPose): Skeleton {
  const s = Math.max(0.05, num(pose.scale, 1));
  const heading = num(pose.root.heading, 0);
  const lift = num(pose.root.lift, CAT_RIG.standLift * s);
  const sp = pose.spine;
  /* 契约外（可选）：直接给出躯干 6 个节点（骨盆 → 胸，舞台坐标 + 离纸高度）。
     行为模块给的是关节位置、体型比例与本骨架不同，整合时由 bridge 换算后走这条路径；
     不给这个字段就完全按下面的偏航弯曲重建。 */
  const ovNodes = Array.isArray(pose.nodes) && pose.nodes.length >= 18 ? pose.nodes : null;
  const kPitch = [3.2, 2.6, 1.8, 0.9, 0.2];
  let th: number[];
  let pitch: number;
  let sit: number;
  let dir: V3[];
  let nodes: V3[];
  let lenK: number;
  let curl = 0;
  if (ovNodes) {
    nodes = [];
    for (let i = 0; i < 6; i++) nodes.push([at(ovNodes, i * 3), at(ovNodes, i * 3 + 1), at(ovNodes, i * 3 + 2)]);
    th = [0, 1, 2, 3, 4].map((i) => Math.atan2(nodes[i + 1][1] - nodes[i][1], nodes[i + 1][0] - nodes[i][0]));
    dir = [0, 1, 2, 3, 4].map((i) => unit(sub(nodes[i + 1], nodes[i])));
    const span = Math.hypot(nodes[5][0] - nodes[0][0], nodes[5][1] - nodes[0][1]) || 1;
    pitch = Math.atan2(nodes[5][2] - nodes[0][2], span);
    sit = Math.min(1.15, Math.max(0, pitch / CAT_RIG.sitPitch));
    /* 行为模块的脊柱会被压缩（端坐 0.78、蜷睡 0.6）：躯干粗细跟着收一点 */
    let L = 0;
    for (let i = 0; i < 5; i++) L += len(sub(nodes[i + 1], nodes[i]));
    lenK = Math.min(1.2, Math.max(0.5, L / (5 * CAT_RIG.seg * s)));
  } else {
    /* 5 节躯干的朝向：第 3 节（index 2）= root.heading，向两端按关节弯曲累加 */
    th = [
      heading - at(sp, 1) - at(sp, 0),
      heading - at(sp, 1),
      heading,
      heading + at(sp, 2),
      heading + at(sp, 2) + at(sp, 3)
    ];
    /* 契约外（可选）：显式给出躯干俯仰（正 = 坐起，负 = 低头啃：胸低臀高） */
    const pitchIn = pose.root && typeof pose.root.pitch === "number" && isFinite(pose.root.pitch) ? pose.root.pitch : null;
    pitch = pitchIn !== null ? pitchIn : resolvePitch(pose, s, th);
    /* 坐起时猫背弓起：髋到肩的距离缩到站立时的六成左右，骨盆段最陡，越往胸越平 */
    sit = Math.min(1.15, Math.max(0, pitch / CAT_RIG.sitPitch));
    /* 蜷曲程度：脊柱弯曲总量大 + 身体贴近纸面（蜷睡）。躯干随之收短，弧半径小于躯干半宽 → 团成一团没有洞 */
    const bendIn = Math.abs(at(sp, 0)) + Math.abs(at(sp, 1)) + Math.abs(at(sp, 2)) + Math.abs(at(sp, 3));
    curl = smooth(1.3, 2.8, bendIn) * smooth(46, 30, lift / s);
    lenK = 1 - 0.42 * sit - 0.25 * curl;
    /* 俯仰沿躯干的分布：坐起时骨盆段最陡；低头时反过来，胸段最陡 */
    const kp = pitch >= 0 ? kPitch : [0.2, 0.9, 1.8, 2.6, 3.2];
    dir = th.map((t, i): V3 => {
      const p = pitch * kp[i];
      return [Math.cos(t) * Math.cos(p), Math.sin(t) * Math.cos(p), Math.sin(p)];
    });
    const seg = CAT_RIG.seg * s * lenK;
    const root: V3 = [num(pose.root.x, 0), num(pose.root.y, 0), lift];
    nodes = [];
    nodes[2] = sub(root, mul(dir[2], seg * 0.5));
    nodes[3] = add(root, mul(dir[2], seg * 0.5));
    nodes[1] = sub(nodes[2], mul(dir[1], seg));
    nodes[0] = sub(nodes[1], mul(dir[0], seg));
    nodes[4] = add(nodes[3], mul(dir[3], seg));
    nodes[5] = add(nodes[4], mul(dir[4], seg));
  }
  const girth = Math.min(1.08, Math.max(0.76, 1 - 0.9 * Math.max(0, 0.78 - lenK)));
  const nodeYaw = [
    th[0],
    (th[0] + th[1]) / 2,
    (th[1] + th[2]) / 2,
    (th[2] + th[3]) / 2,
    (th[3] + th[4]) / 2,
    th[4]
  ];
  const tan = nodes.map((_, i) => unit(i === 0 ? dir[0] : i === 5 ? dir[4] : add(dir[i - 1], dir[i])));
  /* side 指向猫的右侧（左 = -side），与舞台坐标（y 向下）一致 */
  const side = nodeYaw.map((t): V3 => [-Math.sin(t), Math.cos(t), 0]);
  const up = tan.map((t, i) => unit(cross(t, side[i])));

  /* 躯干不许沉进纸里：任何一节的腹底低于纸面时整体上抬（lift 只作为期望高度） */
  let fix = 0;
  for (let i = 0; i < 6; i++) {
    const hang = (CAT_RIG.trunkUp[i] - CAT_RIG.backLine) * girth;
    const low = nodes[i][2] - up[i][2] * hang * s - Math.abs(up[i][2]) * Math.max(CAT_RIG.trunkUp[i], CAT_RIG.trunkDown[i]) * girth * s;
    fix = Math.max(fix, -low);
  }
  if (fix > 0) for (let i = 0; i < 6; i++) nodes[i] = [nodes[i][0], nodes[i][1], nodes[i][2] + fix];

  /* 覆盖路径下的蜷曲程度：看实际弯了多少 + 身体贴不贴纸 */
  if (ovNodes) {
    let bend = 0;
    for (let i = 0; i < 4; i++) bend += Math.abs(Math.atan2(Math.sin(th[i + 1] - th[i]), Math.cos(th[i + 1] - th[i])));
    curl = smooth(1.3, 2.8, bend) * smooth(46, 30, nodes[2][2] / s);
  }

  /* —— 四条腿 —— */
  const hipC = add(nodes[0], mul(dir[0], CAT_RIG.hip.along * s));
  const shC = add(nodes[5], mul(dir[4], CAT_RIG.shoulder.along * s));
  const legs: Leg[] = [];
  const poseLegs = pose.legs || [];
  for (let i = 0; i < 4; i++) {
    const front = i < 2;
    const sg = i % 2 === 0 ? -1 : 1; /* 偶数 = 左 */
    const sd = front ? side[5] : side[0];
    const yaw = front ? th[4] : th[0];
    const fw: V3 = [Math.cos(yaw), Math.sin(yaw), 0];
    const base = front ? shC : hipC;
    const rig = front ? CAT_RIG.shoulder : CAT_RIG.hip;
    const j = sub(add(base, mul(sd, sg * rig.side * s)), mul(up[front ? 5 : 0], rig.down * s));
    const def: V3 = [j[0] + fw[0] * 2 * s, j[1] + fw[1] * 2 * s, 0];
    const ft = poseLegs[i] ? poseLegs[i].foot : undefined;
    const foot: V3 = ft
      ? [num(ft[0], def[0]), num(ft[1], def[1]), Math.max(0, num(ft[2], 0))]
      : def;
    const R = front ? CAT_RIG.front : CAT_RIG.hind;
    const pawH = R.paw * s;
    let ankle: V3;
    let hint: V3;
    if (front) {
      /* 腕在爪正上方；肘往后（略朝下），趴下时肘因此落在纸上 */
      ankle = [foot[0], foot[1], foot[2] + pawH];
      hint = [fw[0] * -1, fw[1] * -1, -0.55];
    } else {
      /* 飞节在爪的后上方；髋越低飞节越贴地（端坐 / 趴下时跖骨平放） */
      const hockUp = Math.min(11, Math.max(4, (j[2] / s) * 0.34)) * s;
      ankle = [foot[0] - fw[0] * 5 * s, foot[1] - fw[1] * 5 * s, foot[2] + hockUp];
      hint = [fw[0], fw[1], 0.15];
    }
    const sol = ik2(j, ankle, R.upper * s, R.lower * s, hint, foot[2] + 2 * s);
    const paw: V3 = [foot[0] + fw[0] * 1.6 * s, foot[1] + fw[1] * 1.6 * s, foot[2] + pawH * 0.5];
    legs.push({ front, joint: j, knee: sol.k, ankle: sol.end, paw, foot, side: sd, fwd: fw });
  }

  /* —— 颈与头 —— */
  const lie = smooth(34, 24, lift / s);
  const ovNeck = Array.isArray(pose.neckEnd) && pose.neckEnd.length >= 3 ? pose.neckEnd : null;
  let neckYaw: number;
  let neckDir: V3;
  let neckEnd: V3;
  if (ovNeck) {
    /* 契约外（可选）：颈端直接给出（行为模块的颈根关节） */
    neckEnd = [num(ovNeck[0], nodes[5][0]), num(ovNeck[1], nodes[5][1]), num(ovNeck[2], nodes[5][2])];
    /* 行为端的颈是脊柱的延长线（站立时水平）：头与背齐平是鼬 / 貂的读法。
       猫的颈往上抬、头高出背线 —— 这里把颈端沿「上」抬一点，颈端仍由行为端给。 */
    const nLift = 0.32 * (1 - 0.6 * smooth(40, 26, nodes[5][2] / s));
    neckDir = unit(add(sub(neckEnd, nodes[5]), [0, 0, len(sub(neckEnd, nodes[5])) * Math.tan(nLift)]));
    neckEnd = add(nodes[5], mul(neckDir, len(sub(neckEnd, nodes[5]))));
    neckYaw = Math.atan2(neckDir[1], neckDir[0]);
  } else {
    neckYaw = th[4] + at(sp, 4);
    /* 端坐时颈近乎竖直，头在胸的正上方 */
    const neckElev = 0.42 + 1.5 * pitch - 0.25 * lie - 0.6 * curl;
    neckDir = [
      Math.cos(neckYaw) * Math.cos(neckElev),
      Math.sin(neckYaw) * Math.cos(neckElev),
      Math.sin(neckElev)
    ];
    /* 蜷睡时颈拉长一点：头从胸前的团里探出来，落在前肢上 */
    neckEnd = add(nodes[5], mul(neckDir, CAT_RIG.neck * (1 + 0.6 * curl) * s));
  }
  const neckSide: V3 = [-Math.sin(neckYaw), Math.cos(neckYaw), 0];
  const neckUp = cross(neckDir, neckSide);
  const hd = pose.head;
  const hy = neckYaw + num(hd && hd.yaw, 0);
  /* 朝观众（舞台 +y 方向）时把头抬起来一点：斜俯视下否则只看得见后脑勺，脸被背挡住 */
  const toCam = Math.max(0, Math.sin(hy));
  const hp = num(hd && hd.pitch, 0) + 0.28 * toCam;
  const hr = num(hd && hd.roll, 0);
  const hf: V3 = [Math.cos(hy) * Math.cos(hp), Math.sin(hy) * Math.cos(hp), Math.sin(hp)];
  const hs0: V3 = [-Math.sin(hy), Math.cos(hy), 0];
  const hu0 = cross(hf, hs0);
  const hu = add(mul(hu0, Math.cos(hr)), mul(hs0, Math.sin(hr)));
  const hs = sub(mul(hs0, Math.cos(hr)), mul(hu0, Math.sin(hr)));
  /* 端坐时头在胸的正上方而不是胸前：斜俯视下才不会读成「低头」。
     头心相对颈端的前移量跟着实际颈长走：覆盖路径的颈由行为端给（≈16 单位，比原生路径长），
     不跟着收的话头会顶到胸前、看不见脖子。 */
  const neckLen = len(sub(neckEnd, nodes[5])) / s;
  const headFwd = Math.min(CAT_RIG.headFwd, Math.max(4.5, 21.5 - neckLen)) * (1 - 0.45 * Math.min(1, sit)) * s;
  let headC = add(add(neckEnd, mul(hf, headFwd)), mul(hu, (CAT_RIG.headUp + 2 * toCam) * s));
  /* 蜷睡：头贴在前肢上、落在纸面上 */
  if (curl > 0) headC = [headC[0], headC[1], lerp(headC[2], 16 * s, curl)];
  if (headC[2] < 10.5 * s) headC = [headC[0], headC[1], 10.5 * s];

  /* —— 尾巴：尾根朝后；默认自然下垂、末端微弯，tailPitch 给出时按给的俯仰走 —— */
  /* 尾巴扬起程度看骨盆高低：站立时下垂，趴 / 蜷时贴着纸面 */
  const ovTail = Array.isArray(pose.tailPts) && pose.tailPts.length >= 21 ? pose.tailPts : null;
  const pitchIn = Array.isArray(pose.tailPitch) && pose.tailPitch.length > 0 ? pose.tailPitch : null;
  let tail: V3[];
  if (ovTail) {
    /* 契约外（可选）：尾巴 7 个节点直接给出（行为模块的弹簧尾，含离纸高度） */
    tail = [];
    for (let i = 0; i < 7; i++) {
      const r = lerp(CAT_RIG.tailR[0], CAT_RIG.tailR[1], i / 6) * s;
      /* 行为端的尾根就是臀关节（背线高度）：直接用的话尾巴从背顶长出来，读成松鼠 / 鼬。
         把尾根压到臀的中线高度，往后几节渐回行为给的高度。 */
      const drop = CAT_RIG.tailRootDrop * Math.max(0, 1 - i / 2.5) * s;
      tail.push([at(ovTail, i * 3), at(ovTail, i * 3 + 1), Math.max(r, at(ovTail, i * 3 + 2) - drop)]);
    }
  } else {
    const tailUp = Math.min(1, Math.max(0.2, (nodes[0][2] / s - 8) / 38));
    let ty = th[0] + Math.PI;
    let te = 0;
    let q = add(add(nodes[0], mul(dir[0], -2 * s)), mul(up[0], -4 * s));
    /* 趴 / 蜷时尾根从臀的后下方出来（贴着纸），不是从背顶出来 */
    const lowK = smooth(46, 30, nodes[0][2] / s);
    q = [q[0], q[1], q[2] - (CAT_RIG.trunkUp[0] + CAT_RIG.trunkDown[0] - CAT_RIG.backLine) * 0.75 * lowK * s];
    tail = [q];
    for (let i = 0; i < 6; i++) {
      ty += at(pose.tail, i);
      const e = pitchIn ? te + at(pitchIn, i) : (-0.72 + 0.17 * i) * tailUp;
      te = pitchIn ? e : 0;
      q = add(q, mul([Math.cos(ty) * Math.cos(e), Math.sin(ty) * Math.cos(e), Math.sin(e)], CAT_RIG.tailSeg * s));
      const r = lerp(CAT_RIG.tailR[0], CAT_RIG.tailR[1], (i + 1) / 6) * s;
      if (q[2] < r) q = [q[0], q[1], r];
      tail.push(q);
    }
  }

  const earsIn = pose.ears || [0, 0];
  const jaw = Math.max(0, Math.min(1.1, num(hd && hd.jaw, 0)));
  return {
    scale: s,
    pitch,
    sit,
    curl,
    girth,
    nodes,
    tan,
    side,
    up,
    neckEnd,
    neckDir,
    neckSide,
    neckUp,
    headC,
    hf,
    hs,
    hu,
    jaw,
    ears: [num(earsIn[0], 0), num(earsIn[1], 0)],
    legs,
    tail
  };
}

/** 四条腿的髋 / 肩关节位置（舞台坐标 + 高度），顺序同 legs。行为模块用它解足端 IK */
export function legAnchors(pose: CatPose): V3[] {
  return solveSkeleton(pose).legs.map((l) => l.joint);
}
