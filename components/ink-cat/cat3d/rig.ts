/**
 * 新猫 —— 骨骼解算：关节位置由行为层给定，这里把它们变成每根骨骼的位置与朝向。
 *
 * 脊柱 / 尾巴：直接用行为层给的关节位置（猫局部厘米），朝向由相邻节点的方向决定。
 * 颈与头：从颈根出发按绑定长度延伸，朝向由颈根相对肩胛的方向 + 头部的 yaw / pitch / roll 决定。
 * 四肢：肩 / 髋关节挂在脊柱骨骼上，两段 IK 解到行为层给的爪位置（脚严格落在落点上）。
 *
 * 输出是每根骨骼在「猫局部坐标系」里的位置与旋转。渲染器直接写进 bone.matrixWorld，
 * 蒙皮矩阵 = 当前世界矩阵 × 绑定姿态的逆（纯平移）。
 */
import { Quaternion, Vector3, Matrix4 } from "three";
import { JOINTS, TAIL, type V3 } from "./sdf";
import { B, BONES } from "./skeleton";
import type { Cat3DState } from "./pose";

const N = BONES.length;

export interface Solved {
  pos: Float32Array; /* N × 3 */
  rot: Float32Array; /* N × 4（x y z w） */
  /** 嘴的位置（猫局部 cm）：啃痕落点用 */
  mouth: Vector3;
  /** 四只爪的位置（猫局部 cm）：接触阴影用 */
  paws: Vector3[];
}

const v = (p: V3 | readonly number[]): Vector3 => new Vector3(p[0], p[1], p[2]);
const SIDE = new Vector3(0, 1, 0);

/** 由「骨骼方向 + 参考侧向」构造朝向：x 沿骨骼，y 尽量贴近参考方向，z = x × y */
function basisQuat(dir: Vector3, out: Quaternion): Quaternion {
  const x = dir.clone();
  if (x.lengthSq() < 1e-10) x.set(1, 0, 0);
  x.normalize();
  const y = SIDE.clone().addScaledVector(x, -SIDE.dot(x));
  if (y.lengthSq() < 1e-8) y.set(0, 0, 1).addScaledVector(x, -x.z);
  y.normalize();
  const z = new Vector3().crossVectors(x, y);
  return out.setFromRotationMatrix(new Matrix4().makeBasis(x, y, z));
}

const BIND_Q: Quaternion[] = (() => {
  const out: Quaternion[] = new Array(N);
  const childOf = (i: number): number => BONES.findIndex((b) => b.parent === i);
  for (let i = 0; i < N; i++) {
    const bn = BONES[i];
    const c = childOf(i);
    const to = c >= 0 ? BONES[c].pos : bn.pos;
    const from = c >= 0 ? bn.pos : BONES[bn.parent].pos;
    out[i] = basisQuat(v(to).sub(v(from)), new Quaternion());
  }
  return out;
})();

const BIND_Q_INV: Quaternion[] = BIND_Q.map((q) => q.clone().invert());

/** 当前朝向：把绑定朝向转到当前方向 */
const curQuat = (dir: Vector3, bone: number): Quaternion => basisQuat(dir, new Quaternion()).multiply(BIND_Q_INV[bone]);

/** 两段 IK：给定根 a、目标 t、两段长度，返回中间关节位置（极向量 hint 决定弯向哪边） */
function ik2(a: Vector3, t: Vector3, l1: number, l2: number, hint: Vector3, out: Vector3): Vector3 {
  const d = t.clone().sub(a);
  const dist = d.length();
  /* 下限 45%：完全折叠时腿的体块会塌成腹底的一片扁片（盲测：趴姿「腿消失」） */
  const dd = Math.min(Math.max(dist, (l1 + l2) * 0.45), (l1 + l2) * 0.995);
  const axis = dist > 1e-6 ? d.multiplyScalar(1 / dist) : new Vector3(0, 0, -1);
  const k = (l1 * l1 - l2 * l2 + dd * dd) / (2 * dd);
  const h = Math.sqrt(Math.max(0, l1 * l1 - k * k));
  const perp = hint.clone().addScaledVector(axis, -hint.dot(axis));
  if (perp.lengthSq() < 1e-6) perp.set(0, 0, 1).addScaledVector(axis, -axis.z);
  perp.normalize();
  return out.copy(a).addScaledVector(axis, k).addScaledVector(perp, h);
}

const LEN = {
  hum: v(JOINTS.elbow).distanceTo(v(JOINTS.shoulder)),
  rad: v(JOINTS.wrist).distanceTo(v(JOINTS.elbow)),
  mc: v(JOINTS.frontToe).distanceTo(v(JOINTS.wrist)),
  fem: v(JOINTS.knee).distanceTo(v(JOINTS.hipJoint)),
  tib: v(JOINTS.hock).distanceTo(v(JOINTS.knee)),
  mt: v(JOINTS.hindToe).distanceTo(v(JOINTS.hock))
};

const mirror = (p: V3): V3 => [p[0], -p[1], p[2]];

export function solveCat3D(st: Cat3DState): Solved {
  const pos = new Float32Array(N * 3);
  const rot = new Float32Array(N * 4);
  const P = (i: number): Vector3 => new Vector3(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
  const setP = (i: number, p: Vector3): void => {
    pos[i * 3] = p.x;
    pos[i * 3 + 1] = p.y;
    pos[i * 3 + 2] = p.z;
  };
  const setQ = (i: number, q: Quaternion): void => {
    rot[i * 4] = q.x;
    rot[i * 4 + 1] = q.y;
    rot[i * 4 + 2] = q.z;
    rot[i * 4 + 3] = q.w;
  };

  /* —— root —— */
  setP(B.root, new Vector3(0, 0, 0));
  setQ(B.root, new Quaternion());

  /* —— 脊柱：位置直接用行为层给的关节，朝向 = 相邻节点的方向 —— */
  const spIdx = [B.spine0, B.spine1, B.spine2, B.spine3];
  const spQ: Quaternion[] = [];
  for (let i = 0; i < 4; i++) {
    const p = v(st.spine[i]);
    setP(spIdx[i], p);
    /* 髋（最后一节）跟随腰的朝向：单独按「腰 → 髋」算会让臀部体块相对腰腹扭转，
       出现方块后躯 + 竖直接缝（盲测：24 张全部） */
    const a = v(st.spine[Math.max(0, i - 1)]);
    const b = v(st.spine[Math.min(3, i + 1)]);
    const q = i === 3 ? spQ[2].clone() : curQuat(b.sub(a), spIdx[i]);
    setQ(spIdx[i], q);
    spQ.push(q);
  }
  /* 呼吸：胸腔节点轻微起伏 */
  const breath = Math.sin(st.breath * Math.PI * 2) * st.breathAmp;
  pos[B.spine1 * 3 + 2] += breath * 0.22;
  const qS0 = spQ[0];
  const pS0 = v(st.spine[0]);
  const qHip = spQ[3];
  const pHip = v(st.spine[3]);

  /* —— 尾巴：9 个节点直接用行为层给的 —— */
  for (let i = 0; i < 9; i++) {
    const bi = B.tail0 + i;
    const p = v(st.tail[i]);
    setP(bi, p);
    const a = v(st.tail[Math.max(0, i - 1)]);
    const b = v(st.tail[Math.min(8, i + 1)]);
    setQ(bi, curQuat(b.sub(a), bi));
  }

  /* —— 颈与头：从颈根出发，按绑定长度延伸 —— */
  const neckDir = v(st.neck).sub(pS0);
  if (neckDir.lengthSq() < 1e-6) neckDir.set(1, 0, 0.5);
  const hy = st.head.yaw / 3;
  const hp = st.head.pitch / 3;
  const hr = st.head.roll / 3;
  const qNeck0 = curQuat(neckDir, B.neck0).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), hy * 0.4));
  const pNeck0 = v(st.neck);
  setP(B.neck0, pNeck0);
  setQ(B.neck0, qNeck0);
  const qNeck1 = qNeck0.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), hy));
  const pNeck1 = pNeck0.clone().add(v(JOINTS.neckMid).sub(v(JOINTS.neckRoot)).applyQuaternion(qNeck0));
  setP(B.neck1, pNeck1);
  setQ(B.neck1, qNeck1);
  const qHead = qNeck1.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), hy * 1.6)).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), hp * 2));
  const pHead = pNeck1.clone().add(v(JOINTS.atlas).sub(v(JOINTS.neckMid)).applyQuaternion(qNeck1));
  setP(B.head, pHead);
  setQ(B.head, qHead);

  /* 下颌与耳 */
  setP(B.jaw, pHead.clone().add(v(JOINTS.jawHinge).sub(v(JOINTS.atlas)).applyQuaternion(qHead)));
  setQ(B.jaw, qHead.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), st.head.jaw * 0.6)));
  for (const [bi, base, side, twitch, turn, out] of [
    [B.earL, JOINTS.earL, 1, st.earTwitch[0], st.earTurn[0], st.ears[0]],
    [B.earR, JOINTS.earR, -1, st.earTwitch[1], st.earTurn[1], st.ears[1]]
  ] as [number, V3, number, number, number, number][]) {
    setP(bi, pHead.clone().add(v(base).sub(v(JOINTS.atlas)).applyQuaternion(qHead)));
    setQ(
      bi,
      qHead
        .clone()
        .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -side * (out * 0.9 + Math.abs(twitch) * 0.5)))
        .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), side * (turn * 0.5 + twitch * 0.4)))
    );
  }

  /* —— 四肢：IK 到行为层给的爪位置 —— */
  const paws: Vector3[] = [];
  const tmpE = new Vector3();
  const dir = new Vector3();

  for (const side of [1, -1]) {
    const tag = side > 0 ? "L" : "R";
    const i = side > 0 ? 0 : 1;
    const scapBase = side > 0 ? JOINTS.scapL : JOINTS.scapR;
    const shBase = side > 0 ? JOINTS.shoulder : mirror(JOINTS.shoulder);
    const foot = v(st.feet[i]);
    const w = st.pawWeight[i];
    /* 肩胛随前肢前后摆（上限约 45°） */
    const reach = Math.max(-1, Math.min(1, (foot.x - shBase[0]) / 9));
    const qScap = qS0.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -reach * 0.5));
    const pScap = pS0.clone().add(v(scapBase).sub(v(JOINTS.withers)).applyQuaternion(qS0));
    setP(B["scap" + tag], pScap);
    setQ(B["scap" + tag], qScap);
    const S = pScap.clone().add(v(shBase).sub(v(scapBase)).applyQuaternion(qScap));

    /* 掌骨：站姿斜向前下；落爪重量让它更屈（趾更靠前、身体更沉） */
    const mcTilt = 0.2 + 0.35 * w;
    const mcDir = new Vector3(Math.sin(mcTilt), 0, -Math.cos(mcTilt));
    const W = foot.clone().addScaledVector(mcDir, -LEN.mc);
    ik2(S, W, LEN.hum, LEN.rad, new Vector3(-1, 0, 0.15), tmpE);

    setP(B["front" + tag + "0"], S);
    setQ(B["front" + tag + "0"], curQuat(dir.copy(tmpE).sub(S), B["front" + tag + "0"]));
    setP(B["front" + tag + "1"], tmpE);
    setQ(B["front" + tag + "1"], curQuat(dir.copy(W).sub(tmpE), B["front" + tag + "1"]));
    setP(B["front" + tag + "2"], W);
    setQ(B["front" + tag + "2"], curQuat(dir.copy(foot).sub(W), B["front" + tag + "2"]));
    setP(B["front" + tag + "3"], foot);
    setQ(B["front" + tag + "3"], new Quaternion());
    paws.push(foot.clone());
  }

  for (const side of [1, -1]) {
    const tag = side > 0 ? "L" : "R";
    const i = side > 0 ? 2 : 3;
    const hipBase = side > 0 ? JOINTS.hipJoint : mirror(JOINTS.hipJoint);
    const foot = v(st.feet[i]);
    const w = st.pawWeight[i];
    const H = pHip.clone().add(v(hipBase).sub(v(JOINTS.hip)).applyQuaternion(qHip));
    /* 跗跖：站姿斜向前下（趾行，脚跟离地高）；落爪重量让它更屈 */
    const mtTilt = 0.28 + 0.35 * w;
    const mtDir = new Vector3(Math.sin(mtTilt), 0, -Math.cos(mtTilt));
    const A = foot.clone().addScaledVector(mtDir, -LEN.mt);
    ik2(H, A, LEN.fem, LEN.tib, new Vector3(1, 0, 0.1), tmpE);

    setP(B["hind" + tag + "0"], H);
    setQ(B["hind" + tag + "0"], curQuat(dir.copy(tmpE).sub(H), B["hind" + tag + "0"]));
    setP(B["hind" + tag + "1"], tmpE);
    setQ(B["hind" + tag + "1"], curQuat(dir.copy(A).sub(tmpE), B["hind" + tag + "1"]));
    setP(B["hind" + tag + "2"], A);
    setQ(B["hind" + tag + "2"], curQuat(dir.copy(foot).sub(A), B["hind" + tag + "2"]));
    setP(B["hind" + tag + "3"], foot);
    setQ(B["hind" + tag + "3"], new Quaternion());
    paws.push(foot.clone());
  }

  /* 嘴（啃痕落点用）：吻端略偏下 */
  const mouth = pHead.clone().add(v(JOINTS.muzzleTip).sub(v(JOINTS.atlas)).applyQuaternion(qHead));
  mouth.z -= 1.2;

  return { pos, rot, mouth, paws };
}
