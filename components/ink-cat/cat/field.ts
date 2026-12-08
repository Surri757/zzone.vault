/**
 * 形体场：把解剖基元求值成有符号距离（分组平滑并集），并从基元归属推出蒙皮权重。
 *
 * 蒙皮权重不靠「到骨骼线段的距离」（左右腿会互相串权重），而是靠基元归属：
 * 顶点离哪个基元近，就跟哪个基元绑的骨骼走；基元交界处自然过渡。
 */
import { BOUNDS, BONE_INDEX, GROUP_K, PRIMS, SUBS, type Prim, type V3 } from "./anatomy";

function smin(a: number, b: number, k: number): number {
  if (k <= 0) return a < b ? a : b;
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return (a < b ? a : b) - h * h * k * 0.25;
}

function coneDist(px: number, py: number, pz: number, a: V3, b: V3, r1: number, r2: number): number {
  const bax = b[0] - a[0];
  const bay = b[1] - a[1];
  const baz = b[2] - a[2];
  const l2 = bax * bax + bay * bay + baz * baz;
  const rr = r1 - r2;
  const a2 = l2 - rr * rr;
  const il2 = 1 / l2;
  const pax = px - a[0];
  const pay = py - a[1];
  const paz = pz - a[2];
  const y = pax * bax + pay * bay + paz * baz;
  const z = y - l2;
  const qx = pax * l2 - bax * y;
  const qy = pay * l2 - bay * y;
  const qz = paz * l2 - baz * y;
  const x2 = qx * qx + qy * qy + qz * qz;
  const y2 = y * y * l2;
  const z2 = z * z * l2;
  const k = Math.sign(rr) * rr * rr * x2;
  if (Math.sign(z) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r2;
  if (Math.sign(y) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r1;
  return (Math.sqrt(x2 * a2 * il2) + y * rr) * il2 - r1;
}

function ellDist(px: number, py: number, pz: number, c: V3, r: V3, basis?: [V3, V3, V3]): number {
  let x = px - c[0];
  let y = py - c[1];
  let z = pz - c[2];
  /* 带旋转的椭球：先把偏移投到局部坐标轴上（basis 的三根轴是局部 x / y / z） */
  if (basis) {
    const lx = x * basis[0][0] + y * basis[0][1] + z * basis[0][2];
    const ly = x * basis[1][0] + y * basis[1][1] + z * basis[1][2];
    const lz = x * basis[2][0] + y * basis[2][1] + z * basis[2][2];
    x = lx;
    y = ly;
    z = lz;
  }
  const ax = x / r[0];
  const ay = y / r[1];
  const az = z / r[2];
  const k0 = Math.sqrt(ax * ax + ay * ay + az * az);
  const bx = ax / r[0];
  const by = ay / r[1];
  const bz = az / r[2];
  const k1 = Math.sqrt(bx * bx + by * by + bz * bz);
  if (k1 < 1e-6) return -Math.min(r[0], r[1], r[2]);
  return (k0 * (k0 - 1)) / k1;
}

function primDist(p: Prim, x: number, y: number, z: number): number {
  return p.t === "cone" ? coneDist(x, y, z, p.a, p.b, p.ra, p.rb) : ellDist(x, y, z, p.c, p.r, p.ax);
}

/* —— 加速网格：每个格子只放「可能影响到这里」的基元 —— */
const CELL = 4;
const INFLATE = 3.2;
interface Slot { cx: number; cy: number; cz: number; rad: number }
const SLOTS: Slot[] = PRIMS.map((p) => {
  if (p.t === "cone") {
    const half = Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1], p.b[2] - p.a[2]) / 2;
    return { cx: (p.a[0] + p.b[0]) / 2, cy: (p.a[1] + p.b[1]) / 2, cz: (p.a[2] + p.b[2]) / 2, rad: half + Math.max(p.ra, p.rb) + INFLATE };
  }
  return { cx: p.c[0], cy: p.c[1], cz: p.c[2], rad: Math.max(p.r[0], p.r[1], p.r[2]) + INFLATE };
});

const GX = Math.ceil((BOUNDS.max[0] - BOUNDS.min[0]) / CELL);
const GY = Math.ceil((BOUNDS.max[1] - BOUNDS.min[1]) / CELL);
const GZ = Math.ceil((BOUNDS.max[2] - BOUNDS.min[2]) / CELL);
const GRID: Int16Array[] = (() => {
  const cells: number[][] = [];
  for (let i = 0; i < GX * GY * GZ; i++) cells.push([]);
  SLOTS.forEach((s, idx) => {
    const i0 = Math.max(0, Math.floor((s.cx - s.rad - BOUNDS.min[0]) / CELL));
    const i1 = Math.min(GX - 1, Math.floor((s.cx + s.rad - BOUNDS.min[0]) / CELL));
    const j0 = Math.max(0, Math.floor((s.cy - s.rad - BOUNDS.min[1]) / CELL));
    const j1 = Math.min(GY - 1, Math.floor((s.cy + s.rad - BOUNDS.min[1]) / CELL));
    const k0 = Math.max(0, Math.floor((s.cz - s.rad - BOUNDS.min[2]) / CELL));
    const k1 = Math.min(GZ - 1, Math.floor((s.cz + s.rad - BOUNDS.min[2]) / CELL));
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) cells[i + GX * (j + GY * k)].push(idx);
  });
  return cells.map((c) => Int16Array.from(c));
})();

const GROUP_OF = PRIMS.map((p) => p.g);
const GROUPS = Array.from(new Set(GROUP_OF)).sort((a, b) => a - b);
const groupAcc = new Float64Array(GROUPS.length);

/** 形体场：返回到表面的有符号距离（cm，外正内负）。离所有基元都远时封顶在 FAR。 */
export const FAR = 3;
export function catField(x: number, y: number, z: number): number {
  const i = Math.min(GX - 1, Math.max(0, Math.floor((x - BOUNDS.min[0]) / CELL)));
  const j = Math.min(GY - 1, Math.max(0, Math.floor((y - BOUNDS.min[1]) / CELL)));
  const k = Math.min(GZ - 1, Math.max(0, Math.floor((z - BOUNDS.min[2]) / CELL)));
  const cand = GRID[i + GX * (j + GY * k)];
  if (!cand.length) return FAR;
  groupAcc.fill(1e9);
  for (let n = 0; n < cand.length; n++) {
    const idx = cand[n];
    const s = SLOTS[idx];
    const dx = x - s.cx;
    const dy = y - s.cy;
    const dz = z - s.cz;
    const lim = s.rad - INFLATE + PRIMS[idx].k + GROUP_K[GROUP_OF[idx]];
    if (dx * dx + dy * dy + dz * dz > lim * lim + 1e-6) continue;
    const d = primDist(PRIMS[idx], x, y, z);
    const g = GROUP_OF[idx];
    const slot = GROUPS.indexOf(g);
    groupAcc[slot] = smin(groupAcc[slot], d, PRIMS[idx].k);
  }
  let total = 1e9;
  for (let n = 0; n < GROUPS.length; n++) {
    const d = groupAcc[n];
    if (d > 1e8) continue;
    total = total > 1e8 ? d : smin(total, d, GROUP_K[GROUPS[n]]);
  }
  if (total > 1e8) return FAR;
  /* 减法基元（眼窝）：平滑地挖掉 */
  for (let n = 0; n < SUBS.length; n++) {
    const s = SUBS[n];
    const d = -ellDist(x, y, z, s.c, s.r, s.ax);
    const h = Math.max(s.k - Math.abs(total - d), 0) / s.k;
    total = Math.max(total, d) + h * h * s.k * 0.25;
  }
  return Math.max(-FAR, Math.min(FAR, total));
}

/** 蒙皮权重：按基元归属取前 4 根骨骼。 */
export function computeSkin(positions: Float32Array, count: number): { skinIndex: Uint16Array; skinWeight: Float32Array } {
  const skinIndex = new Uint16Array(count * 4);
  const skinWeight = new Float32Array(count * 4);
  const acc = new Float64Array(Object.keys(BONE_INDEX).length);
  for (let v = 0; v < count; v++) {
    const x = positions[v * 3];
    const y = positions[v * 3 + 1];
    const z = positions[v * 3 + 2];
    acc.fill(0);
    for (let n = 0; n < PRIMS.length; n++) {
      const p = PRIMS[n];
      const s = SLOTS[n];
      const dx = x - s.cx;
      const dy = y - s.cy;
      const dz = z - s.cz;
      if (dx * dx + dy * dy + dz * dz > s.rad * s.rad) continue;
      const d = primDist(p, x, y, z);
      /* 表面上的顶点：所属基元 d≈0，邻居按距离指数衰减 */
      const w = Math.exp(-Math.max(0, d) / 0.85);
      if (w < 1e-4) continue;
      acc[BONE_INDEX[p.bone]] += w;
    }
    /* 取前 4 */
    let sum = 0;
    for (let s = 0; s < 4; s++) {
      let best = -1;
      let bw = 0;
      for (let b = 0; b < acc.length; b++) if (acc[b] > bw) { bw = acc[b]; best = b; }
      if (best < 0 || bw <= 0) break;
      skinIndex[v * 4 + s] = best;
      skinWeight[v * 4 + s] = bw;
      sum += bw;
      acc[best] = 0;
    }
    if (sum > 0) for (let s = 0; s < 4; s++) skinWeight[v * 4 + s] /= sum;
    else {
      skinIndex[v * 4] = BONE_INDEX.spine2;
      skinWeight[v * 4] = 1;
    }
  }
  return { skinIndex, skinWeight };
}
