/**
 * 骨骼解算：把行为层给的姿态（脊柱 / 尾 / 足端 / 头角 / 次级动作）解成每根骨骼的当前世界矩阵。
 *
 * - 脊柱 / 尾：沿行为层给的方向走，间距用猫自己的绑定长度（按弧长重采样），所以猫不会被拉长。
 * - 四肢：三段（肱骨 / 桡尺骨 / 掌骨；股骨 / 胫骨 / 跖骨）+ 爪。上两段用解析 IK，
 *   远端一段按支撑 / 摆动相位改变倾角（落地时近乎竖直，摆动时腕 / 飞节屈曲）。
 * - 肩胛浮在胸廓上：随前肢前后摆动绕肩胛顶转动（上限约 0.45 rad），支撑中期顶最高。
 * - 蒙皮矩阵 = 当前骨骼架 × 绑定骨骼架的逆。
 */
import { BONES, BONE_INDEX, J, SPINE_PTS, TAIL_PTS, SIZE, mirror, type V3 } from "./anatomy";

export interface CatState {
  /** 根：脊柱中点在地面上的投影（cm）与朝向（弧度，0 = +x，正方向 = 从 +x 转向 +y） */
  root: { x: number; y: number; heading: number };
  /** 脊柱 7 个关节 [x,y,z]（0 = 颈根 … 6 = 臀 / 尾根），单位 cm */
  spine: number[];
  /** 四只爪的足端 [x,y,z]（腿序 前左 / 前右 / 后左 / 后右） */
  feet: [number, number, number][];
  /** 腿的相位 0..1（0 = 触地，0.5 = 离地，前半 = 支撑相） */
  legPhase: number[];
  /** 尾 9 个关节 [x,y,z]（0 = 尾根 … 8 = 尾尖） */
  tail: number[];
  head: { yaw: number; pitch: number; roll: number; jaw: number };
  /** 耳：0 竖立，1 压平 */
  ears: [number, number];
  earTwitch: [number, number];
  earTurn: [number, number];
  breath: number;
  breathAmp: number;
  blink: number;
  whisker: number;
  arch: number;
  pawWeight: [number, number, number, number];
  /** 身体绕脊柱轴的滚转（rad，正 = 腹面转向猫的左侧） */
  roll: number;
  coat: { pattern: number; seed: number; tone: number };
}

export interface Solved {
  /** 每根骨骼的当前世界矩阵（列主序 4x4，16 × 骨骼数）；蒙皮矩阵 = 它 × 绑定逆 */
  matrices: Float32Array;
  /** 嘴的位置（猫的世界坐标，cm） */
  mouth: [number, number, number];
  /** 每根骨骼的关节位置（诊断用） */
  joints: Float32Array;
  /** 腿是否被拉直（够不到足端） */
  stretched: boolean;
  /** 四只爪的爪心位置（诊断 / 验收用：与行为层给的足端比对有没有滑步） */
  paws: Float32Array;
  /** 四条腿 IK 用的 pole 方向（诊断用） */
  poles: Float32Array;
}

/* —— 小向量工具 —— */
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: V3): V3 => {
  const l = len(a);
  return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [1, 0, 0];
};
const lerp3 = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
/** 绕单位轴 axis 旋转向量 v（Rodrigues） */
function rot(v: V3, axis: V3, ang: number): V3 {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const k = cross(axis, v);
  const d = dot(axis, v) * (1 - c);
  return [v[0] * c + k[0] * s + axis[0] * d, v[1] * c + k[1] * s + axis[1] * d, v[2] * c + k[2] * s + axis[2] * d];
}

interface Frame {
  o: V3;
  x: V3;
  y: V3;
  z: V3;
}
/** 骨骼架：x 沿骨骼，z 取 up 在垂直于 x 平面内的分量，y = z × x */
function frame(o: V3, dir: V3, up: V3): Frame {
  const x = norm(dir);
  let z = sub(up, mul(x, dot(up, x)));
  if (len(z) < 1e-4) z = Math.abs(x[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  z = sub(z, mul(x, dot(z, x)));
  z = norm(z);
  return { o, x, y: cross(z, x), z };
}

const NB = BONES.length;
const BIND: Frame[] = BONES.map((b) => frame(b.head, sub(b.tail, b.head), b.up));

/** 绑定姿态下的弧长（脊柱 / 尾），用于按弧长重采样行为层的折线 */
function arcLengths(pts: V3[]): number[] {
  const out = [0];
  for (let i = 1; i < pts.length; i++) out.push(out[i - 1] + len(sub(pts[i], pts[i - 1])));
  return out;
}
const SPINE_ARC = arcLengths(SPINE_PTS);
const TAIL_ARC = arcLengths(TAIL_PTS);

/** 在折线上按弧长取点 */
function sampleArc(pts: number[], arc: number[], s: number): V3 {
  const total = arc[arc.length - 1];
  const t = Math.max(0, Math.min(1, s));
  const target = t * total;
  let i = 1;
  while (i < arc.length - 1 && arc[i] < target) i++;
  const a = arc[i - 1];
  const b = arc[i];
  const k = b > a ? (target - a) / (b - a) : 0;
  const p0: V3 = [pts[(i - 1) * 3], pts[(i - 1) * 3 + 1], pts[(i - 1) * 3 + 2]];
  const p1: V3 = [pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]];
  return lerp3(p0, p1, k);
}

/** 双骨解析 IK：根 → 关节 → 末端；pole 是关节倾向的方向。minZ：关节不许低于这个高度（地面） */
function twoBone(root: V3, end: V3, l1: number, l2: number, pole: V3, minZ: number): { mid: V3; end: V3; stretched: boolean } {
  let d = sub(end, root);
  let dist = len(d);
  if (dist < 1e-6) {
    d = [0, 0, -1];
    dist = 1e-6;
  }
  const u = mul(d, 1 / dist);
  const maxR = (l1 + l2) * 0.999;
  const minR = Math.abs(l1 - l2) * 1.001 + 1e-4;
  const r = Math.max(minR, Math.min(maxR, dist));
  const a = (l1 * l1 - l2 * l2 + r * r) / (2 * r);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  let p = sub(pole, mul(u, dot(pole, u)));
  if (len(p) < 1e-5) p = Math.abs(u[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  p = norm(p);
  let mid = add(add(root, mul(u, a)), mul(p, h));
  if (mid[2] < minZ && h > 1e-4) {
    /* 关节会钻到地面以下：在腿平面内把 pole 转到刚好让关节贴地 */
    const q = norm(cross(u, p));
    const base = root[2] + u[2] * a;
    const c = (minZ - base) / h;
    const amp = Math.hypot(p[2], q[2]);
    if (amp > 1e-5) {
      const t0 = Math.atan2(q[2], p[2]);
      const d = Math.max(-1, Math.min(1, c / amp));
      /* 取离原 pole 最近的解 */
      const t1 = t0 + Math.acos(d);
      const t2 = t0 - Math.acos(d);
      const t = Math.abs(t1) < Math.abs(t2) ? t1 : t2;
      const p2 = add(mul(p, Math.cos(t)), mul(q, Math.sin(t)));
      mid = add(add(root, mul(u, a)), mul(p2, h));
      if (mid[2] < minZ) mid = [mid[0], mid[1], minZ];
    }
  }
  return { mid, end: add(root, mul(u, r)), stretched: dist > maxR };
}

const L_HUM = len(sub(J.elbow, J.shoulder));
const L_RAD = len(sub(J.carpus, J.elbow));
const L_MC = len(sub(J.mcp, J.carpus));
const L_FEM = len(sub(J.stifle, J.hip));
const L_TIB = len(sub(J.hock, J.stifle));
const L_MT = len(sub(J.mtp, J.hock));
const SCAP_TOP: V3 = [8.4, 2.7, 24.4];
const L_SCAP = len(sub(J.shoulder, SCAP_TOP));
/** 足端（爪心）到掌趾 / 跖趾关节的偏移（绑定姿态） */
const MCP_OFF: V3 = sub(J.mcp, J.pawF);
const MTP_OFF: V3 = sub(J.mtp, J.pawH);
/** 爪的指向（绑定姿态）：从掌趾关节指向爪尖 */
const PAW_F_DIR: V3 = norm(sub([9.6, 3.5, 0.9], J.mcp));
const PAW_H_DIR: V3 = norm(sub([-17.6, 3.6, 0.9], J.mtp));
/** 掌骨 / 跖骨的指向（绑定姿态） */
const MC_DIR: V3 = norm(sub(J.mcp, J.carpus));
const MT_DIR: V3 = norm(sub(J.mtp, J.hock));

export function makeSolved(): Solved {
  return { matrices: new Float32Array(NB * 16), mouth: [0, 0, 0], joints: new Float32Array(NB * 3), stretched: false, paws: new Float32Array(12), poles: new Float32Array(12) };
}

const cur: Frame[] = BONES.map(() => ({ o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }));
const scaleOf = new Float32Array(NB);

export function solveCat(st: CatState, out: Solved): Solved {
  const B = BONE_INDEX;
  scaleOf.fill(1);
  out.stretched = false;

  /* —— 身体的朝向与「上」 —— */
  const ch = Math.cos(st.root.heading);
  const sh = Math.sin(st.root.heading);
  const fwd0: V3 = [ch, sh, 0];
  const lat0: V3 = [-sh, ch, 0];
  const up0: V3 = [0, 0, 1];

  /* —— 脊柱：行为层 7 个关节按弧长重采样到猫自己的 7 个脊柱关节 —— */
  const sp: V3[] = [];
  const srcArc = arcLengths([0, 1, 2, 3, 4, 5, 6].map((i) => [st.spine[i * 3], st.spine[i * 3 + 1], st.spine[i * 3 + 2]] as V3));
  for (let i = 0; i < 7; i++) sp.push(sampleArc(st.spine, srcArc, SPINE_ARC[i] / SPINE_ARC[6]));
  /* 脊柱朝前方向（从臀指向颈根）与每个关节处的「上」 */
  const spFwd: V3[] = [];
  const spUp: V3[] = [];
  for (let i = 0; i < 7; i++) {
    const a = sp[Math.max(0, i - 1)];
    const b = sp[Math.min(6, i + 1)];
    const t = norm(sub(a, b));
    spFwd.push(t);
    let u = norm(cross(t, lat0));
    let l = cross(u, t);
    if (st.roll !== 0) {
      /* roll 正 = 腹面转向猫的左侧（+y）= 背（up）倒向右侧（-y）：绕前轴正转 */
      u = rot(u, t, st.roll);
      l = cross(u, t);
    }
    spUp.push(u);
  }
  for (let i = 0; i < 6; i++) {
    const f = cur[B["spine" + i]];
    f.o = sp[i];
    f.x = norm(sub(sp[i + 1], sp[i]));
    f.z = norm(sub(spUp[i], mul(f.x, dot(spUp[i], f.x))));
    f.y = cross(f.z, f.x);
  }
  /* 呼吸：胸廓（spine1 / spine2）随呼吸起伏 */
  const br = Math.sin(st.breath * Math.PI * 2) * st.breathAmp;
  scaleOf[B.spine1] = 1 + 0.035 * br;
  scaleOf[B.spine2] = 1 + 0.028 * br;

  /* —— 颈与头 —— */
  const nb = sp[0];
  const nf = spFwd[0];
  const nu = spUp[0];
  const nl = cross(nu, nf);
  /* 头部朝向：先偏航（绕上）、再俯仰（绕侧）、再滚转（绕前） */
  const yaw = st.head.yaw;
  const pitch = st.head.pitch;
  const hroll = st.head.roll;
  const fY = rot(nf, nu, yaw);
  const lY = cross(nu, fY);
  /* 颈：绑定姿态下从颈根到枕骨的方向，随偏航转 55%、随俯仰抬 35% */
  const neckBind: V3 = sub(J.occiput, J.neckBase);
  const neckLen = len(neckBind);
  const neckLocal: V3 = [dot(neckBind, [1, 0, 0]), 0, dot(neckBind, [0, 0, 1])];
  const neckF = rot(nf, nu, yaw * 0.55);
  const neckDir0: V3 = add(mul(neckF, neckLocal[0]), mul(nu, neckLocal[2]));
  const neckDir = norm(rot(neckDir0, lY, pitch * 0.35));
  const nMid = add(nb, mul(neckDir, neckLen * 0.52));
  const occiput = add(nb, mul(neckDir, neckLen));
  {
    const f = cur[B.neck0];
    f.o = nb;
    f.x = norm(sub(nMid, nb));
    f.z = norm(sub(nu, mul(f.x, dot(nu, f.x))));
    f.y = cross(f.z, f.x);
    const g = cur[B.neck1];
    g.o = nMid;
    g.x = norm(sub(occiput, nMid));
    g.z = norm(sub(nu, mul(g.x, dot(nu, g.x))));
    g.y = cross(g.z, g.x);
  }
  /* 头：x 从枕骨指向鼻尖 */
  const headBind: V3 = sub(J.noseTip, J.occiput);
  /* 绕左侧轴正转 = 鼻尖向下（行为层 pitch 正 = 鼻尖向下）；绕前轴正转 = 头顶向猫的右侧倒 */
  let hf = rot(fY, lY, pitch);
  let hu = rot(nu, lY, pitch);
  let hl = cross(hu, hf);
  if (hroll !== 0) {
    hu = rot(hu, hf, -hroll);
    hl = cross(hu, hf);
  }
  {
    const f = cur[B.head];
    f.o = occiput;
    f.x = hf;
    f.z = hu;
    f.y = hl;
  }
  /* 头部绑定坐标 → 当前世界坐标 */
  const headTo = (p: V3): V3 => {
    const d = sub(p, J.occiput);
    return add(occiput, add(add(mul(hf, d[0]), mul(hl, d[1])), mul(hu, d[2])));
  };
  out.mouth = headTo(J.mouth);
  /* 下颌：绕头部侧轴向下张开 */
  {
    const f = cur[B.jaw];
    f.o = headTo(J.jaw);
    const tip = headTo(BONES[B.jaw].tail);
    const dir = rot(norm(sub(tip, f.o)), hl, st.head.jaw * 0.55);
    f.x = dir;
    f.z = norm(sub(hl, mul(f.x, dot(hl, f.x))));
    f.y = cross(f.z, f.x);
  }
  /* 耳：压平 = 绕耳根向后倒；抖动 / 转向再叠上去 */
  for (const side of [1, -1] as const) {
    /* ears[0] 是左耳（+y 侧） */
    const idx = side === 1 ? 0 : 1;
    const b = B[side === 1 ? "earL" : "earR"];
    const f = cur[b];
    const base = headTo(side === 1 ? J.earBase : mirror(J.earBase));
    const tipBind = BONES[b].tail;
    const tip = headTo(tipBind);
    let dir = norm(sub(tip, base));
    /* 压平：绕头部侧轴向后倒（负角）；抖动再叠一点 */
    const flat = st.ears[idx] * 1.15 + Math.abs(st.earTwitch[idx]) * 0.5;
    dir = rot(dir, hl, -flat);
    f.o = base;
    f.x = dir;
    /* 转向：绕耳自身轴转耳窝的朝向 */
    const upRef = st.earTurn[idx] !== 0 ? rot(hf, dir, st.earTurn[idx] * 0.6) : hf;
    f.z = norm(sub(upRef, mul(f.x, dot(upRef, f.x))));
    f.y = cross(f.z, f.x);
  }

  /* —— 尾：行为层 9 个关节按弧长重采样到猫自己的 10 个尾关节 —— */
  const tailSrc = arcLengths([0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => [st.tail[i * 3], st.tail[i * 3 + 1], st.tail[i * 3 + 2]] as V3));
  const tp: V3[] = [];
  for (let i = 0; i < 10; i++) tp.push(sampleArc(st.tail, tailSrc, TAIL_ARC[i] / TAIL_ARC[9]));
  /* 尾根跟着脊柱末端走；尾心不许低于尾半径（尾巴搁在地上，而不是钻进地面） */
  const tailShift = sub(sp[6], tp[0]);
  for (let i = 0; i < 10; i++) {
    tp[i] = add(tp[i], tailShift);
    const u = i / 9;
    const r = SIZE.tailR0 + (SIZE.tailR1 - SIZE.tailR0) * Math.pow(u, 0.8);
    if (tp[i][2] < r + 0.1) tp[i] = [tp[i][0], tp[i][1], r + 0.1];
  }
  const tailUp = spUp[6];
  for (let i = 0; i < 9; i++) {
    const f = cur[B["tail" + i]];
    f.o = tp[i];
    f.x = norm(sub(tp[i + 1], tp[i]));
    const upRef = tailUp;
    f.z = norm(sub(upRef, mul(f.x, dot(upRef, f.x))));
    f.y = cross(f.z, f.x);
  }

  /* —— 四肢 —— */
  const bodyUp = spUp[3];
  const bodyFwd = spFwd[3];
  const bodyLat = cross(bodyUp, bodyFwd);
  for (let leg = 0; leg < 4; leg++) {
    const front = leg < 2;
    /* 腿序 [前左, 前右, 后左, 后右]：左腿在猫的左侧（+y） */
    const side: 1 | -1 = leg % 2 === 0 ? 1 : -1;
    const tag = side === 1 ? "L" : "R";
    const foot = st.feet[leg];
    const phase = st.legPhase[leg];
    const swing = phase >= 0.5 ? Math.sin(((phase - 0.5) / 0.5) * Math.PI) : 0;
    const w = st.pawWeight[leg];
    /* 脊柱上的锚点：肩关节在颈根段（spine0 / spine1 之间），髋关节在臀段 */
    const anchorSpine = front ? 1 : 5;
    const anchor = sp[anchorSpine];
    const aUp = spUp[anchorSpine];
    const aFwd = spFwd[anchorSpine];
    const aLat = cross(aUp, aFwd);
    /* 关节在脊柱上的绑定位置（相对锚点） */
    const jointBind: V3 = front ? (side === 1 ? J.shoulder : mirror(J.shoulder)) : side === 1 ? J.hip : mirror(J.hip);
    const bindAnchor: V3 = front ? SPINE_PTS[1] : SPINE_PTS[5];
    const off = sub(jointBind, bindAnchor);
    /* 关节的「中立」位置：跟着脊柱走 */
    let joint = add(anchor, add(add(mul(aFwd, off[0]), mul(aLat, off[1])), mul(aUp, off[2])));
    /* 肩胛浮动：前肢的肩关节随足端前后摆动绕肩胛顶转动。
       必须先算 —— 腕的目标位置与「够不够得着」都按最终的肩关节算；
       顺序反了的话，转弯时肩胛一摆，腕的目标就差出一两厘米，爪会滑离落点 */
    if (front) {
      const topBind: V3 = [SCAP_TOP[0], SCAP_TOP[1] * side, SCAP_TOP[2]];
      const topOff = sub(topBind, bindAnchor);
      const top = add(anchor, add(add(mul(aFwd, topOff[0]), mul(aLat, topOff[1])), mul(aUp, topOff[2])));
      const reach = dot(sub(foot, joint), aFwd);
      const bindReach = dot(sub(J.pawF, J.shoulder), [1, 0, 0]);
      const ang = Math.max(-0.45, Math.min(0.45, (reach - bindReach) * 0.04));
      /* 支撑中期肩胛顶最高、摆动中期最低；落爪重量让肩微沉 */
      const lift = phase < 0.5 ? Math.sin(phase * 2 * Math.PI) * 0.45 : -Math.sin((phase - 0.5) * 2 * Math.PI) * 0.3;
      const topNow = add(top, mul(aUp, lift - 0.7 * w));
      const arm = rot(norm(sub(joint, top)), aLat, -ang);
      joint = add(topNow, mul(arm, L_SCAP));
      const f = cur[B["scap" + tag]];
      f.o = topNow;
      f.x = norm(sub(joint, topNow));
      f.z = norm(sub(aUp, mul(f.x, dot(aUp, f.x))));
      f.y = cross(f.z, f.x);
    } else {
      joint = add(joint, mul(aUp, -0.7 * w));
    }
    /* 足端（爪心）：足端落点 + 爪半径高度 */
    const pawC: V3 = [foot[0], foot[1], foot[2] + 1.1];
    const mcpOff: V3 = front ? MCP_OFF : MTP_OFF;
    const pawOff: V3 = add(add(mul(aFwd, mcpOff[0]), mul(aLat, mcpOff[1] * side)), mul(aUp, mcpOff[2]));
    /* 掌趾 / 跖趾关节 */
    const distal: V3 = add(pawC, pawOff);
    /* 远端一段（掌骨 / 跖骨）：站立时近乎竖直；关节放低（坐 / 趴 / 翻滚）时放平，
       腕 / 飞节不许高过关节太多、也不许钻到地面以下；摆动时腕屈曲（爪拖在后面） */
    const segLen = front ? L_MC : L_MT;
    const bindHockZ = front ? J.carpus[2] : J.hock[2];
    /* 关节放低（趴 / 伸懒腰 / 睡）时腕 / 飞节更早放平：肩高 19 时不影响站姿，
       肩高 12 时腕已经贴地，前臂与掌骨整段平放在地上（狮身人面式） */
    const hockZ = Math.min(bindHockZ + swing * 1.2, Math.max(0.9, joint[2] - 9.0));
    const dz = Math.max(-segLen * 0.98, Math.min(segLen * 0.98, hockZ - distal[2]));
    const horiz = Math.sqrt(Math.max(0, segLen * segLen - dz * dz)) * (1 - 0.8 * swing);
    let hockOrCarpus: V3 = [distal[0] - aFwd[0] * horiz, distal[1] - aFwd[1] * horiz, distal[2] + dz];
    /* 上两段够不到时：把远端一段转向关节（爪仍留在落点上，腕 / 飞节往关节方向收）——
       腿向后伸展时飞节本来就在爪的前上方，站立方向那套放法只在腿近乎竖直时成立 */
    const l1 = front ? L_HUM : L_FEM;
    const l2 = front ? L_RAD : L_TIB;
    if (len(sub(joint, hockOrCarpus)) > (l1 + l2) * 0.999) {
      hockOrCarpus = add(distal, mul(norm(sub(joint, distal)), segLen));
      if (hockOrCarpus[2] < 0.9) hockOrCarpus = [hockOrCarpus[0], hockOrCarpus[1], 0.9];
    }
    /* 上两段 IK：肩 → 肘 → 腕；髋 → 膝 → 飞节 */
    /* pole 取水平前方：脊柱切线在坐 / 趴时是斜的，带上分量会把膝甩到后上方 */
    const fwdFlat: V3 = norm([aFwd[0], aFwd[1], 0]);
    const pole: V3 = front ? mul(fwdFlat, -1) : fwdFlat;
    out.poles[leg * 3] = pole[0];
    out.poles[leg * 3 + 1] = pole[1];
    out.poles[leg * 3 + 2] = pole[2];
    const ik = twoBone(joint, hockOrCarpus, l1, l2, pole, 0.9);
    if (ik.stretched) out.stretched = true;
    const elbow = ik.mid;
    const wrist = ik.end;
    /* 腕 / 飞节够不到时，把远端一段一起拉过去（保持爪在落点上） */
    const distalNow = ik.stretched ? add(wrist, mul(norm(sub(distal, hockOrCarpus)), segLen)) : distal;
    const set = (name: string, o: V3, to: V3, upRef: V3) => {
      const f = cur[B[name + tag]];
      f.o = o;
      f.x = norm(sub(to, o));
      f.z = norm(sub(upRef, mul(f.x, dot(upRef, f.x))));
      f.y = cross(f.z, f.x);
    };
    if (front) {
      set("humerus", joint, elbow, aUp);
      set("radius", elbow, wrist, aUp);
      set("metacarp", wrist, distalNow, aUp);
    } else {
      set("femur", joint, elbow, aUp);
      set("tibia", elbow, wrist, aUp);
      set("metatars", wrist, distalNow, aUp);
    }
    /* 解算出来的爪心（腕 / 飞节够不到时会偏离落点 —— 验收脚本据此查滑步） */
    out.paws[leg * 3] = distalNow[0] - pawOff[0];
    out.paws[leg * 3 + 1] = distalNow[1] - pawOff[1];
    out.paws[leg * 3 + 2] = distalNow[2] - pawOff[2];
    /* 爪：支撑时平贴地面，摆动时向下屈 */
    {
      const f = cur[B[(front ? "pawF" : "pawH") + tag]];
      const bind = front ? PAW_F_DIR : PAW_H_DIR;
      let dir: V3 = add(mul(aFwd, bind[0]), mul(aUp, bind[2]));
      dir = norm(rot(dir, aLat, swing * 0.9));
      f.o = distalNow;
      f.x = dir;
      f.z = norm(sub(aLat, mul(f.x, dot(aLat, f.x))));
      f.y = cross(f.z, f.x);
    }
  }

  /* —— 写骨骼的当前世界矩阵（列主序 4x4）。
     渲染器的 Skeleton 会自己乘绑定逆（boneInverses），所以这里给的是骨骼架本身，不是蒙皮矩阵。 */
  const M = out.matrices;
  for (let i = 0; i < NB; i++) {
    const c = cur[i];
    const s = scaleOf[i];
    const o = i * 16;
    M[o] = c.x[0];
    M[o + 1] = c.x[1];
    M[o + 2] = c.x[2];
    M[o + 3] = 0;
    M[o + 4] = c.y[0] * s;
    M[o + 5] = c.y[1] * s;
    M[o + 6] = c.y[2] * s;
    M[o + 7] = 0;
    M[o + 8] = c.z[0] * s;
    M[o + 9] = c.z[1] * s;
    M[o + 10] = c.z[2] * s;
    M[o + 11] = 0;
    M[o + 12] = c.o[0];
    M[o + 13] = c.o[1];
    M[o + 14] = c.o[2];
    M[o + 15] = 1;
    out.joints[i * 3] = c.o[0];
    out.joints[i * 3 + 1] = c.o[1];
    out.joints[i * 3 + 2] = c.o[2];
  }
  return out;
}

export const BONE_COUNT = NB;

/** 绑定骨骼架的逆矩阵（列主序 4x4 × 骨骼数）：渲染器建 Skeleton 用。 */
export const BIND_INVERSE: Float32Array = (() => {
  const out = new Float32Array(NB * 16);
  BIND.forEach((b, i) => {
    const o = i * 16;
    out[o] = b.x[0];
    out[o + 1] = b.y[0];
    out[o + 2] = b.z[0];
    out[o + 3] = 0;
    out[o + 4] = b.x[1];
    out[o + 5] = b.y[1];
    out[o + 6] = b.z[1];
    out[o + 7] = 0;
    out[o + 8] = b.x[2];
    out[o + 9] = b.y[2];
    out[o + 10] = b.z[2];
    out[o + 11] = 0;
    out[o + 12] = -(b.x[0] * b.o[0] + b.x[1] * b.o[1] + b.x[2] * b.o[2]);
    out[o + 13] = -(b.y[0] * b.o[0] + b.y[1] * b.o[1] + b.y[2] * b.o[2]);
    out[o + 14] = -(b.z[0] * b.o[0] + b.z[1] * b.o[1] + b.z[2] * b.o[2]);
    out[o + 15] = 1;
  });
  return out;
})();
