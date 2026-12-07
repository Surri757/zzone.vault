/**
 * 新猫（奶牛猫模板，从零建模）—— 形体定义：真实短毛家猫的解剖比例，写成有符号距离场（SDF）。
 *
 * 比例与关节依据 .ink-verify/cat3d-research.md 的调研（出处见该文件）：
 *   肩高 20–25 cm（取 24.5）、体长鼻→尾根 46–51 cm（取 48）、尾长 25–38 cm（取 27）。
 *   脊柱 7 颈椎 / 13 胸椎 / 7 腰椎 / 3 骶椎 / 尾椎 20–26；肩胛浮在胸廓上（无功能性锁骨）；
 *   趾行（脚跟离地高）；前肢肌肉大部分在肩与胸壁，后肢腘绳肌从骨盆连到小腿。
 *
 * 坐标：厘米。x 向前（吻端方向）、y 向左、z 向上；原点在肩胛正下方的地面上。站姿（绑定姿态）。
 */

export type V3 = [number, number, number];

/** 关节绑定位置（厘米，站姿） */
export const JOINTS = {
  /* 脊柱：肩胛 → 胸 → 腰 → 髋 → 尾根 */
  withers: [0, 0, 24.5] as V3,
  thorax: [-8, 0, 24.9] as V3,
  lumbar: [-17, 0, 24.4] as V3,
  hip: [-26, 0, 23.2] as V3,
  tailRoot: [-29.5, 0, 21.8] as V3,
  /* 颈与头（头长约 9 cm，短脸、大眼眶、大脑颅） */
  neckRoot: [2.2, 0, 24.8] as V3,
  neckMid: [6.2, 0, 27.6] as V3,
  atlas: [9.8, 0, 30.0] as V3,
  headC: [12.9, 0, 30.9] as V3,
  muzzleTip: [16.3, 0, 29.3] as V3,
  jawHinge: [11.9, 0, 28.7] as V3,
  earL: [11.2, 2.3, 34.9] as V3,
  earR: [11.2, -2.3, 34.9] as V3,
  /* 肩胛：浮在胸廓上，随前肢摆动（上限约 45°） */
  scapL: [0.4, 3.0, 21.8] as V3,
  scapR: [0.4, -3.0, 21.8] as V3,
  /* 前肢（左；右侧 y 取反） */
  shoulder: [1.4, 3.1, 18.8] as V3,
  elbow: [-1.4, 3.5, 13.2] as V3,
  wrist: [0.6, 3.3, 6.0] as V3,
  frontToe: [1.9, 3.3, 0] as V3,
  /* 后肢（左；右侧 y 取反） */
  hipJoint: [-25.2, 3.3, 19.8] as V3,
  knee: [-21.6, 3.7, 12.8] as V3,
  hock: [-27.2, 3.5, 6.6] as V3,
  hindToe: [-25.6, 3.4, 0] as V3
} as const;

/** 尾巴 9 个节点（尾根 → 尾尖），尾长约 27 cm，站姿自然下垂、末端微弯 */
export const TAIL: V3[] = (() => {
  const out: V3[] = [];
  const n = 8;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    /* 站姿自然下垂：尾根高、尾尖离地几厘米，中段带一点弧 */
    out.push([-29.5 - t * 25.5, 0, 21.8 - 13 * Math.pow(t, 1.6) + 1.6 * Math.sin(t * Math.PI) * 0.3]);
  }
  return out;
})();

const smin = (a: number, b: number, k: number): number => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
};

const sdEllipsoid = (px: number, py: number, pz: number, c: V3, r: V3): number => {
  const x = (px - c[0]) / r[0];
  const y = (py - c[1]) / r[1];
  const z = (pz - c[2]) / r[2];
  const k0 = Math.sqrt(x * x + y * y + z * z);
  const x2 = (px - c[0]) / (r[0] * r[0]);
  const y2 = (py - c[1]) / (r[1] * r[1]);
  const z2 = (pz - c[2]) / (r[2] * r[2]);
  const k1 = Math.sqrt(x2 * x2 + y2 * y2 + z2 * z2);
  return k1 > 1e-9 ? (k0 * (k0 - 1)) / k1 : -Math.min(r[0], r[1], r[2]);
};

/** 沿轴线性变半径的胶囊（圆台胶囊的实用近似） */
const sdCapsule = (px: number, py: number, pz: number, a: V3, b: V3, ra: number, rb: number): number => {
  const bax = b[0] - a[0];
  const bay = b[1] - a[1];
  const baz = b[2] - a[2];
  const pax = px - a[0];
  const pay = py - a[1];
  const paz = pz - a[2];
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay + paz * baz) / Math.max(1e-9, bax * bax + bay * bay + baz * baz)));
  const dx = pax - bax * h;
  const dy = pay - bay * h;
  const dz = paz - baz * h;
  return Math.sqrt(dx * dx + dy * dy + dz * dz) - (ra + (rb - ra) * h);
};

/**
 * 耳朵：正面看是三角形（基部宽约 3.5 cm、高约 5.4 cm、尖端略圆），
 * 耳根在头顶两侧偏上，耳尖朝上略外倾；耳窝朝前（正面凹进去）。
 */
const sdEar = (px: number, py: number, pz: number, base: V3, side: number): number => {
  const u = (py - base[1]) * side; /* 朝外为正 */
  const v = pz - base[2];
  const w = px - base[0];
  const hgt = 5.4;
  const t = Math.max(0, Math.min(1, v / hgt));
  /* 三角形：宽度随高度线性收窄到尖 */
  const half = 1.55 * (1 - t) + 0.04;
  const du = Math.abs(u - 0.5 * t) - half;
  /* 厚度：基部厚、尖端薄；耳片略向前倾 */
  const dw = Math.abs(w - 0.3 * t) - 0.5 * (1 - 0.7 * t);
  const dv = Math.max(-v, v - hgt);
  return Math.max(du, dw, dv);
};

/**
 * 猫的形体（厘米）。负值在体内。站姿、头朝 +x、尾朝 -x。
 */
export function catSdf(px: number, py: number, pz: number): number {
  const J = JOINTS;
  const ay = Math.abs(py);

  /* —— 躯干：结实匀称（短毛家猫），胸腔深、腰腹略收、臀部圆 —— */
  let d = sdEllipsoid(px, py, pz, [-3.5, 0, 17.4], [10.2, 5.3, 7.6]);
  /* 腰腹：比胸腔浅；与胸腔重叠要多，平滑量给大，背线才不出现凹坑 */
  d = smin(d, sdEllipsoid(px, py, pz, [-15.5, 0, 17.8], [9.5, 4.9, 6.4]), 3.0);
  /* 臀部：圆而宽 */
  d = smin(d, sdEllipsoid(px, py, pz, [-24.0, 0, 18.4], [7.0, 5.3, 6.8]), 3.0);
  /* 肩胛隆起：背线最高点，两侧各一；前肢的肌肉质量大部分在肩与胸壁，所以这块要厚 */
  d = smin(d, sdEllipsoid(px, ay, pz, [-0.2, 2.8, 22.6], [5.0, 2.5, 3.4]), 2.2);
  /* 腹部原始袋：后腹下方 */
  d = smin(d, sdEllipsoid(px, py, pz, [-15.0, 0, 13.6], [7.4, 3.8, 3.6]), 2.4);

  /* —— 颈：短而粗，从肩前上方斜向前上 —— */
  d = smin(d, sdCapsule(px, py, pz, J.neckRoot, J.neckMid, 3.8, 3.3), 2.4);
  d = smin(d, sdCapsule(px, py, pz, J.neckMid, J.atlas, 3.3, 3.1), 2.0);

  /* —— 头：圆而宽（宽 > 高），吻短（短脸） —— */
  d = smin(d, sdEllipsoid(px, py, pz, J.headC, [4.7, 4.85, 4.55]), 1.5);
  /* 脸颊 */
  d = smin(d, sdEllipsoid(px, ay, pz, [13.5, 2.9, 29.6], [2.5, 2.4, 2.2]), 1.2);
  /* 吻：短而宽（短脸） */
  d = smin(d, sdEllipsoid(px, py, pz, [14.3, 0, 29.4], [2.0, 2.2, 1.7]), 1.0);
  /* 下颌 */
  d = smin(d, sdEllipsoid(px, py, pz, [13.5, 0, 28.0], [1.9, 1.8, 1.1]), 0.8);
  /* 耳 */
  d = smin(d, sdEar(px, py, pz, J.earL, 1), 0.95);
  d = smin(d, sdEar(px, py, pz, J.earR, -1), 0.95);

  /* —— 前肢：肩厚、腿细、爪圆（趾行） —— */
  d = smin(d, sdCapsule(px, ay, pz, J.shoulder, J.elbow, 3.3, 2.3), 1.8);
  d = smin(d, sdCapsule(px, ay, pz, J.elbow, J.wrist, 2.0, 1.4), 0.8);
  d = smin(d, sdCapsule(px, ay, pz, J.wrist, [1.8, 3.3, 1.4], 1.4, 1.5), 0.5);
  d = smin(d, sdEllipsoid(px, ay, pz, [2.2, 3.3, 1.1], [2.1, 1.8, 1.25]), 0.5);

  /* —— 后肢：大腿粗壮（腘绳肌从骨盆连到小腿）、小腿细、飞节明显；
     平滑量给小一点，膝与飞节的 Z 形转折才不被填平 —— */
  d = smin(d, sdCapsule(px, ay, pz, J.hipJoint, J.knee, 4.8, 3.0), 1.6);
  d = smin(d, sdCapsule(px, ay, pz, J.knee, J.hock, 2.5, 1.4), 0.6);
  d = smin(d, sdCapsule(px, ay, pz, J.hock, [-25.8, 3.4, 1.4], 1.4, 1.5), 0.4);
  d = smin(d, sdEllipsoid(px, ay, pz, [-25.1, 3.4, 1.1], [2.1, 1.8, 1.25]), 0.4);

  /* —— 尾巴：粗细均匀、末端圆钝 —— */
  for (let i = 0; i < TAIL.length - 1; i++) {
    const r0 = 1.75 - 0.35 * (i / (TAIL.length - 1));
    const r1 = 1.75 - 0.35 * ((i + 1) / (TAIL.length - 1));
    d = smin(d, sdCapsule(px, py, pz, TAIL[i], TAIL[i + 1], r0, r1), 0.6);
  }

  return d;
}

/** 形体包围盒（厘米）：给 surface-nets 划网格用 */
export const BOUNDS = {
  min: [-60, -8.5, -1.5] as V3,
  max: [20, 8.5, 37.5] as V3
} as const;
