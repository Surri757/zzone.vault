/**
 * 形体 → 网格：Naive Surface Nets（不需要 marching cubes 的查找表）。
 *
 * 与旧猫无关的独立实现：顶点落在格内各条棱与表面的交点的平均处，
 * 法线取距离场的梯度（中心差分）。网格质量足够表现肌肉体块与关节。
 *
 * 性能：先在「块」的角点上求值，块内没有表面（全在同侧且离表面足够远）就整块跳过，
 * 只对表面附近的块求细网格的值 —— 猫的包围盒里绝大部分是空气。
 */

export type V3 = [number, number, number];

export interface Mesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  vertexCount: number;
}

/** 块边长（格数）：4 格一块，粗求值的点数是细求值的 1/64 */
const BLOCK = 4;
/** 距离场不是严格的 1-Lipschitz（平滑并集、椭球都会放大梯度），跳过前留的余量 */
const SKIP_MARGIN = 1.7;

export function surfaceNets(
  field: (x: number, y: number, z: number) => number,
  min: V3,
  max: V3,
  cell: number
): Mesh {
  const nx = Math.max(1, Math.ceil((max[0] - min[0]) / cell));
  const ny = Math.max(1, Math.ceil((max[1] - min[1]) / cell));
  const nz = Math.max(1, Math.ceil((max[2] - min[2]) / cell));
  const sx = nx + 1;
  const sy = ny + 1;
  const sz = nz + 1;
  const vals = new Float32Array(sx * sy * sz).fill(NaN);
  const at = (i: number, j: number, k: number) => i + sx * (j + sy * k);
  const X = (i: number) => min[0] + i * cell;
  const Y = (j: number) => min[1] + j * cell;
  const Z = (k: number) => min[2] + k * cell;

  const bx = Math.ceil(nx / BLOCK);
  const by = Math.ceil(ny / BLOCK);
  const bz = Math.ceil(nz / BLOCK);
  /* 块内任意点到块角的距离上限 */
  const reach = BLOCK * cell * 0.8660254 * SKIP_MARGIN + cell;

  const pos: number[] = [];
  const cellVert = new Int32Array(nx * ny * nz).fill(-1);
  const cellAt = (i: number, j: number, k: number) => i + nx * (j + ny * k);

  for (let bk = 0; bk < bz; bk++) {
    for (let bj = 0; bj < by; bj++) {
      for (let bi = 0; bi < bx; bi++) {
        const i0 = bi * BLOCK;
        const j0 = bj * BLOCK;
        const k0 = bk * BLOCK;
        const i1 = Math.min(i0 + BLOCK, nx);
        const j1 = Math.min(j0 + BLOCK, ny);
        const k1 = Math.min(k0 + BLOCK, nz);
        /* 粗求值：块的 8 个角（这些角同时也是细网格的格点，只算一次） */
        let near = false;
        for (let c = 0; c < 8 && !near; c++) {
          const i = c & 1 ? i1 : i0;
          const j = c & 2 ? j1 : j0;
          const k = c & 4 ? k1 : k0;
          const v = field(X(i), Y(j), Z(k));
          vals[at(i, j, k)] = v;
          if (Math.abs(v) < reach) near = true;
        }
        if (!near) continue;
        /* 细求值：块内其余格点 */
        for (let k = k0; k <= k1; k++) {
          for (let j = j0; j <= j1; j++) {
            for (let i = i0; i <= i1; i++) {
              const o = at(i, j, k);
              if (vals[o] === vals[o]) continue;
              vals[o] = field(X(i), Y(j), Z(k));
            }
          }
        }
        /* 表面网格：块内每个格子的 8 个角符号不一致就出一个顶点 */
        for (let k = k0; k < k1; k++) {
          for (let j = j0; j < j1; j++) {
            for (let i = i0; i < i1; i++) {
              const c0 = vals[at(i, j, k)];
              const c1 = vals[at(i + 1, j, k)];
              const c2 = vals[at(i, j + 1, k)];
              const c3 = vals[at(i + 1, j + 1, k)];
              const c4 = vals[at(i, j, k + 1)];
              const c5 = vals[at(i + 1, j, k + 1)];
              const c6 = vals[at(i, j + 1, k + 1)];
              const c7 = vals[at(i + 1, j + 1, k + 1)];
              let mask = 0;
              if (c0 > 0) mask |= 1;
              if (c1 > 0) mask |= 2;
              if (c2 > 0) mask |= 4;
              if (c3 > 0) mask |= 8;
              if (c4 > 0) mask |= 16;
              if (c5 > 0) mask |= 32;
              if (c6 > 0) mask |= 64;
              if (c7 > 0) mask |= 128;
              if (mask === 0 || mask === 255) continue;
              /* 12 条棱：每条棱两端异号时取交点 */
              let px = 0;
              let py = 0;
              let pz = 0;
              let n = 0;
              const edge = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, va: number, vb: number) => {
                if (va > 0 === vb > 0) return;
                const t = va / (va - vb);
                px += ax + (bx - ax) * t;
                py += ay + (by - ay) * t;
                pz += az + (bz - az) * t;
                n++;
              };
              edge(0, 0, 0, 1, 0, 0, c0, c1);
              edge(0, 1, 0, 1, 1, 0, c2, c3);
              edge(0, 0, 1, 1, 0, 1, c4, c5);
              edge(0, 1, 1, 1, 1, 1, c6, c7);
              edge(0, 0, 0, 0, 1, 0, c0, c2);
              edge(1, 0, 0, 1, 1, 0, c1, c3);
              edge(0, 0, 1, 0, 1, 1, c4, c6);
              edge(1, 0, 1, 1, 1, 1, c5, c7);
              edge(0, 0, 0, 0, 0, 1, c0, c4);
              edge(1, 0, 0, 1, 0, 1, c1, c5);
              edge(0, 1, 0, 0, 1, 1, c2, c6);
              edge(1, 1, 0, 1, 1, 1, c3, c7);
              if (n === 0) continue;
              cellVert[cellAt(i, j, k)] = pos.length / 3;
              pos.push(X(i) + (px / n) * cell, Y(j) + (py / n) * cell, Z(k) + (pz / n) * cell);
            }
          }
        }
      }
    }
  }

  /* 邻接：每条穿过表面的棱（x / y / z 三个方向）连出四边形 */
  const idx: number[] = [];
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) idx.push(a, c, b, a, d, c);
    else idx.push(a, b, c, a, c, d);
  };
  for (let k = 1; k < nz; k++) {
    for (let j = 1; j < ny; j++) {
      for (let i = 1; i < nx; i++) {
        const v0 = vals[at(i, j, k)];
        const inside = v0 <= 0;
        if (inside !== vals[at(i + 1, j, k)] <= 0) {
          quad(cellVert[cellAt(i, j - 1, k - 1)], cellVert[cellAt(i, j, k - 1)], cellVert[cellAt(i, j, k)], cellVert[cellAt(i, j - 1, k)], !inside);
        }
        if (inside !== vals[at(i, j + 1, k)] <= 0) {
          quad(cellVert[cellAt(i - 1, j, k - 1)], cellVert[cellAt(i, j, k - 1)], cellVert[cellAt(i, j, k)], cellVert[cellAt(i - 1, j, k)], inside);
        }
        if (inside !== vals[at(i, j, k + 1)] <= 0) {
          quad(cellVert[cellAt(i - 1, j - 1, k)], cellVert[cellAt(i, j - 1, k)], cellVert[cellAt(i, j, k)], cellVert[cellAt(i - 1, j, k)], !inside);
        }
      }
    }
  }

  const vertexCount = pos.length / 3;
  const positions = new Float32Array(pos);
  const normals = new Float32Array(vertexCount * 3);
  const h = cell * 0.5;
  for (let v = 0; v < vertexCount; v++) {
    const x = positions[v * 3];
    const y = positions[v * 3 + 1];
    const z = positions[v * 3 + 2];
    let gx = field(x + h, y, z) - field(x - h, y, z);
    let gy = field(x, y + h, z) - field(x, y - h, z);
    let gz = field(x, y, z + h) - field(x, y, z - h);
    const l = Math.hypot(gx, gy, gz) || 1;
    gx /= l;
    gy /= l;
    gz /= l;
    normals[v * 3] = gx;
    normals[v * 3 + 1] = gy;
    normals[v * 3 + 2] = gz;
  }
  return { positions, normals, indices: new Uint32Array(idx), vertexCount };
}
