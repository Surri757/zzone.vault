/**
 * 新猫 —— 骨骼定义与蒙皮权重。
 *
 * 骨骼按真实猫的解剖分节：脊柱（肩胛 → 胸 → 腰 → 髋）、尾（9 节）、颈（2 节）、头、下颌、双耳、
 * 前肢（肱骨 → 桡尺骨 → 掌 → 爪）、后肢（股骨 → 胫腓骨 → 跗跖 → 爪）。
 * 绑定姿态 = sdf.ts 里的站姿；每根骨骼支配「自己 → 第一个子关节」这一段。
 */
import { JOINTS, TAIL, type V3 } from "./sdf";

export interface BoneDef {
  name: string;
  /** 父骨骼下标（-1 = 根） */
  parent: number;
  /** 绑定姿态下的位置（厘米，猫局部坐标） */
  pos: V3;
}

const mirror = (p: V3): V3 => [p[0], -p[1], p[2]];

export const BONES: BoneDef[] = (() => {
  const b: BoneDef[] = [];
  const add = (name: string, parent: number, pos: V3): number => {
    b.push({ name, parent, pos });
    return b.length - 1;
  };
  const root = add("root", -1, [0, 0, 0]);
  /* 脊柱：肩胛是躯干的根（挂在 root 上），其余逐节往后 */
  const sp0 = add("spine0", root, JOINTS.withers);
  const sp1 = add("spine1", sp0, JOINTS.thorax);
  const sp2 = add("spine2", sp1, JOINTS.lumbar);
  const sp3 = add("spine3", sp2, JOINTS.hip);
  /* 尾巴 */
  let tp = sp3;
  for (let i = 0; i < TAIL.length; i++) {
    tp = add("tail" + i, tp, TAIL[i]);
  }
  /* 颈与头 */
  const nk0 = add("neck0", sp0, JOINTS.neckRoot);
  const nk1 = add("neck1", nk0, JOINTS.neckMid);
  const head = add("head", nk1, JOINTS.atlas);
  add("jaw", head, JOINTS.jawHinge);
  add("earL", head, JOINTS.earL);
  add("earR", head, JOINTS.earR);
  /* 前肢（左 / 右）：肩胛浮在胸廓上（无功能性锁骨），所以肱骨挂在肩胛骨骼下 */
  for (const side of [1, -1]) {
    const tag = side > 0 ? "L" : "R";
    const m = side > 0 ? (p: V3) => p : mirror;
    const sc = add("scap" + tag, sp0, m(JOINTS.scapL));
    const a = add("front" + tag + "0", sc, m(JOINTS.shoulder));
    const c = add("front" + tag + "1", a, m(JOINTS.elbow));
    const d = add("front" + tag + "2", c, m(JOINTS.wrist));
    add("front" + tag + "3", d, m(JOINTS.frontToe));
  }
  /* 后肢（左 / 右） */
  for (const side of [1, -1]) {
    const tag = side > 0 ? "L" : "R";
    const m = side > 0 ? (p: V3) => p : mirror;
    const a = add("hind" + tag + "0", sp3, m(JOINTS.hipJoint));
    const c = add("hind" + tag + "1", a, m(JOINTS.knee));
    const d = add("hind" + tag + "2", c, m(JOINTS.hock));
    add("hind" + tag + "3", d, m(JOINTS.hindToe));
  }
  return b;
})();

export const BONE_INDEX: Record<string, number> = (() => {
  const m: Record<string, number> = {};
  BONES.forEach((b, i) => (m[b.name] = i));
  return m;
})();

/** 骨骼下标（热路径里用，避免字符串查找） */
export const B: Record<string, number> = {
  root: BONE_INDEX.root,
  spine0: BONE_INDEX.spine0,
  spine1: BONE_INDEX.spine1,
  spine2: BONE_INDEX.spine2,
  spine3: BONE_INDEX.spine3,
  tail0: BONE_INDEX.tail0,
  neck0: BONE_INDEX.neck0,
  neck1: BONE_INDEX.neck1,
  head: BONE_INDEX.head,
  jaw: BONE_INDEX.jaw,
  earL: BONE_INDEX.earL,
  earR: BONE_INDEX.earR,
  scapL: BONE_INDEX.scapL,
  scapR: BONE_INDEX.scapR,
  frontL0: BONE_INDEX.frontL0,
  frontL1: BONE_INDEX.frontL1,
  frontL2: BONE_INDEX.frontL2,
  frontL3: BONE_INDEX.frontL3,
  frontR0: BONE_INDEX.frontR0,
  frontR1: BONE_INDEX.frontR1,
  frontR2: BONE_INDEX.frontR2,
  frontR3: BONE_INDEX.frontR3,
  hindL0: BONE_INDEX.hindL0,
  hindL1: BONE_INDEX.hindL1,
  hindL2: BONE_INDEX.hindL2,
  hindL3: BONE_INDEX.hindL3,
  hindR0: BONE_INDEX.hindR0,
  hindR1: BONE_INDEX.hindR1,
  hindR2: BONE_INDEX.hindR2,
  hindR3: BONE_INDEX.hindR3
} as const;

/** 每根骨骼支配的线段（自己 → 第一个子骨骼）；末端骨骼指向自己的延伸点 */
export const SEGMENTS: { bone: number; a: V3; b: V3 }[] = (() => {
  const out: { bone: number; a: V3; b: V3 }[] = [];
  const childOf = (i: number): number => BONES.findIndex((b) => b.parent === i);
  for (let i = 0; i < BONES.length; i++) {
    const bn = BONES[i];
    if (bn.name === "root") continue;
    const c = childOf(i);
    if (c >= 0) {
      out.push({ bone: i, a: bn.pos, b: BONES[c].pos });
      continue;
    }
    /* 末端：沿「父 → 自己」的方向再伸一截 */
    const p = BONES[bn.parent].pos;
    const dx = bn.pos[0] - p[0];
    const dy = bn.pos[1] - p[1];
    const dz = bn.pos[2] - p[2];
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    const ext = bn.name.startsWith("ear") ? 4.6 : bn.name === "jaw" ? 3.2 : 1.6;
    out.push({ bone: i, a: bn.pos, b: [bn.pos[0] + (dx / l) * ext, bn.pos[1] + (dy / l) * ext, bn.pos[2] + (dz / l) * ext] });
  }
  return out;
})();

function distSeg(px: number, py: number, pz: number, a: V3, b: V3): number {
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
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * 蒙皮权重：每个顶点取最近的 4 根骨骼线段，权重按距离衰减。
 *
 * 关键：脊柱骨骼的线段原本沿着**背线**（z ≈ 24），而躯干体块挂在背线下方（z 10–24）。
 * 只用背线时，躯干底部的顶点离**腿**的线段（3.2 cm）比离脊柱（14 cm）更近，会被判给腿；
 * 趴下 / 蜷睡时前后腿又靠得很近，同一条边上的两个顶点会分别被分给前腿与后腿，
 * 被拉向相反方向，躯干上出现十几厘米长的大三角形（实测 16.8 cm）。
 * 所以给脊柱节额外加一条沿**躯干中心线**（z ≈ 17）的线段：躯干顶点到它 0–7 cm、与腿 3–8 cm 同量级，
 * 权重平滑混合，相邻顶点的权重连续，不会撕裂。
 */
const SKIN_SEGS: { bone: number; a: V3; b: V3 }[] = (() => {
  const out = SEGMENTS.slice();
  const I = BONE_INDEX;
  out.push({ bone: I.spine0, a: [1, 0, 17.4], b: [-8, 0, 17.4] });
  out.push({ bone: I.spine1, a: [-8, 0, 17.4], b: [-17, 0, 17.8] });
  out.push({ bone: I.spine2, a: [-17, 0, 17.8], b: [-26, 0, 18.4] });
  out.push({ bone: I.spine3, a: [-26, 0, 18.4], b: [-31, 0, 19] });
  /* 颈与头的体块中心线（颈短而粗、头是球） */
  out.push({ bone: I.neck0, a: [2.2, 0, 22.6], b: [6.2, 0, 25.8] });
  out.push({ bone: I.neck1, a: [6.2, 0, 25.8], b: [9.8, 0, 28.6] });
  out.push({ bone: I.head, a: [9.8, 0, 28.6], b: [15.5, 0, 30.2] });
  /* 尾尖：末端骨骼的线段太短，尾尖顶点全压在它上面会被拉成尖刺 / 小圆环 */
  const tN = TAIL.length - 1;
  const tLast = TAIL[tN];
  const tPrev = TAIL[tN - 1];
  const ext = 3.2;
  const tl = Math.hypot(tLast[0] - tPrev[0], tLast[1] - tPrev[1], tLast[2] - tPrev[2]) || 1;
  out.push({
    bone: I["tail" + tN],
    a: tPrev as V3,
    b: [tLast[0] + ((tLast[0] - tPrev[0]) / tl) * ext, tLast[1] + ((tLast[1] - tPrev[1]) / tl) * ext, tLast[2] + ((tLast[2] - tPrev[2]) / tl) * ext] as V3
  });
  /* 尾根：额外算上髋骨骼，尾根与臀部之间才不会出锯齿状碎片 */
  out.push({ bone: I.spine3, a: [-26, 0, 20.5], b: [-31.5, 0, 20.5] });
  return out;
})();

export function computeSkin(positions: Float32Array): { skinIndex: Uint16Array; skinWeight: Float32Array } {
  const n = positions.length / 3;
  const skinIndex = new Uint16Array(n * 4);
  const skinWeight = new Float32Array(n * 4);
  const best = new Float32Array(4);
  const bi = new Int32Array(4);
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    best.fill(1e9);
    bi.fill(0);
    for (let s = 0; s < SKIN_SEGS.length; s++) {
      const seg = SKIN_SEGS[s];
      const d = distSeg(x, y, z, seg.a, seg.b);
      /* 同一根骨骼只保留它最近的那条线段 */
      let dup = -1;
      for (let k = 0; k < 4; k++) if (bi[k] === seg.bone && best[k] < 1e8) dup = k;
      if (dup >= 0) {
        if (d < best[dup]) best[dup] = d;
        continue;
      }
      for (let k = 0; k < 4; k++) {
        if (d < best[k]) {
          for (let m = 3; m > k; m--) {
            best[m] = best[m - 1];
            bi[m] = bi[m - 1];
          }
          best[k] = d;
          bi[k] = seg.bone;
          break;
        }
      }
    }
    let sum = 0;
    const w = [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) {
      w[k] = best[k] < 1e8 ? 1 / Math.pow(best[k] + 0.5, 2.5) : 0;
      sum += w[k];
    }
    for (let k = 0; k < 4; k++) {
      skinIndex[i * 4 + k] = bi[k];
      skinWeight[i * 4 + k] = sum > 0 ? w[k] / sum : k === 0 ? 1 : 0;
    }
  }
  return { skinIndex, skinWeight };
}
