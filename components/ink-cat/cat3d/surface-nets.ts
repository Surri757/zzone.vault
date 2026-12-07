/**
 * 新猫 —— 从有符号距离场提取网格：Surface Nets（Naive Surface Nets）。
 *
 * 比 marching cubes 简单（不需要 256 项查找表），网格也更平滑、顶点分布更均匀。
 * 每个跨越表面的体素出一个顶点（位置 = 体素内各条边交点的平均），每条跨越表面的边
 * 把相邻四个体素的顶点连成一个四边形。法线取 SDF 梯度（中心差分），因此天然平滑。
 */

export type V3 = [number, number, number];

export interface Mesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  vertexCount: number;
  indexCount: number;
}

/* 体素 8 个角点的偏移（x 最快） */
const CORNER: V3[] = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [1, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [0, 1, 1],
  [1, 1, 1]
];

/* 12 条边（角点对） */
const EDGE: [number, number][] = [
  [0, 1],
  [2, 3],
  [4, 5],
  [6, 7],
  [0, 2],
  [1, 3],
  [4, 6],
  [5, 7],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7]
];

export function surfaceNets(sdf: (x: number, y: number, z: number) => number, min: V3, max: V3, cell: number): Mesh {
  const nx = Math.max(2, Math.ceil((max[0] - min[0]) / cell) + 1);
  const ny = Math.max(2, Math.ceil((max[1] - min[1]) / cell) + 1);
  const nz = Math.max(2, Math.ceil((max[2] - min[2]) / cell) + 1);

  /* —— 采样：先粗采样定位表面带，细采样只落在带里（省掉绝大部分空体素） —— */
  const grid = new Float32Array(nx * ny * nz);
  grid.fill(1e3);
  const stride = 3;
  const cnx = Math.ceil((nx - 1) / stride) + 1;
  const cny = Math.ceil((ny - 1) / stride) + 1;
  const cnz = Math.ceil((nz - 1) / stride) + 1;
  const coarse = new Float32Array(cnx * cny * cnz);
  for (let k = 0; k < cnz; k++) {
    for (let j = 0; j < cny; j++) {
      for (let i = 0; i < cnx; i++) {
        const gi = Math.min(nx - 1, i * stride);
        const gj = Math.min(ny - 1, j * stride);
        const gk = Math.min(nz - 1, k * stride);
        coarse[i + cnx * (j + cny * k)] = sdf(min[0] + gi * cell, min[1] + gj * cell, min[2] + gk * cell);
      }
    }
  }
  /* 粗格子里只要有一个角点在表面附近，就把整格（stride³ 个体素）细采样一遍 */
  const band = cell * stride * 0.9 + cell;
  for (let k = 0; k < cnz - 1; k++) {
    for (let j = 0; j < cny - 1; j++) {
      for (let i = 0; i < cnx - 1; i++) {
        let near = false;
        for (let c = 0; c < 8; c++) {
          const ci = i + CORNER[c][0];
          const cj = j + CORNER[c][1];
          const ck = k + CORNER[c][2];
          if (ci >= cnx || cj >= cny || ck >= cnz) continue;
          if (Math.abs(coarse[ci + cnx * (cj + cny * ck)]) < band) {
            near = true;
            break;
          }
        }
        if (!near) continue;
        const i0 = i * stride;
        const j0 = j * stride;
        const k0 = k * stride;
        for (let gk = k0; gk <= Math.min(nz - 1, k0 + stride); gk++) {
          for (let gj = j0; gj <= Math.min(ny - 1, j0 + stride); gj++) {
            for (let gi = i0; gi <= Math.min(nx - 1, i0 + stride); gi++) {
              grid[gi + nx * (gj + ny * gk)] = sdf(min[0] + gi * cell, min[1] + gj * cell, min[2] + gk * cell);
            }
          }
        }
      }
    }
  }

  /* —— 每个跨越表面的体素出一个顶点 —— */
  const cx = nx - 1;
  const cy = ny - 1;
  const cz = nz - 1;
  const vidx = new Int32Array(cx * cy * cz).fill(-1);
  const pos: number[] = [];
  const vals = new Float32Array(8);
  for (let k = 0; k < cz; k++) {
    for (let j = 0; j < cy; j++) {
      for (let i = 0; i < cx; i++) {
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const v = grid[i + CORNER[c][0] + nx * (j + CORNER[c][1] + ny * (k + CORNER[c][2]))];
          vals[c] = v;
          if (v < 0) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;
        let sx = 0;
        let sy = 0;
        let sz = 0;
        let n = 0;
        for (let e = 0; e < 12; e++) {
          const a = EDGE[e][0];
          const b = EDGE[e][1];
          const va = vals[a];
          const vb = vals[b];
          if (va < 0 === vb < 0) continue;
          const t = va / (va - vb);
          sx += CORNER[a][0] + (CORNER[b][0] - CORNER[a][0]) * t;
          sy += CORNER[a][1] + (CORNER[b][1] - CORNER[a][1]) * t;
          sz += CORNER[a][2] + (CORNER[b][2] - CORNER[a][2]) * t;
          n++;
        }
        if (!n) continue;
        vidx[i + cx * (j + cy * k)] = pos.length / 3;
        pos.push(min[0] + (i + sx / n) * cell, min[1] + (j + sy / n) * cell, min[2] + (k + sz / n) * cell);
      }
    }
  }

  /* —— 每条跨越表面的边把相邻四个体素的顶点连成四边形 —— */
  const idx: number[] = [];
  const at = (i: number, j: number, k: number): number => (i < 0 || j < 0 || k < 0 || i >= cx || j >= cy || k >= cz ? -1 : vidx[i + cx * (j + cy * k)]);
  const quad = (a: number, b: number, c: number, d: number, flip: boolean): void => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) idx.push(a, c, b, a, d, c);
    else idx.push(a, b, c, a, c, d);
  };
  for (let k = 0; k < cz; k++) {
    for (let j = 0; j < cy; j++) {
      for (let i = 0; i < cx; i++) {
        const g0 = grid[i + nx * (j + ny * k)];
        /* 沿 x 的边（需要 j>0 且 k>0） */
        if (j > 0 && k > 0) {
          const g1 = grid[i + 1 + nx * (j + ny * k)];
          if (g0 < 0 !== g1 < 0) quad(at(i, j, k), at(i, j - 1, k), at(i, j - 1, k - 1), at(i, j, k - 1), g0 >= 0);
        }
        /* 沿 y 的边 */
        if (i > 0 && k > 0) {
          const g1 = grid[i + nx * (j + 1 + ny * k)];
          if (g0 < 0 !== g1 < 0) quad(at(i, j, k), at(i, j, k - 1), at(i - 1, j, k - 1), at(i - 1, j, k), g0 >= 0);
        }
        /* 沿 z 的边 */
        if (i > 0 && j > 0) {
          const g1 = grid[i + nx * (j + ny * (k + 1))];
          if (g0 < 0 !== g1 < 0) quad(at(i, j, k), at(i - 1, j, k), at(i - 1, j - 1, k), at(i, j - 1, k), g0 >= 0);
        }
      }
    }
  }

  const vertexCount = pos.length / 3;
  const positions = new Float32Array(pos);
  const normals = new Float32Array(vertexCount * 3);
  const e = cell * 0.35;
  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    let gx = sdf(x + e, y, z) - sdf(x - e, y, z);
    let gy = sdf(x, y + e, z) - sdf(x, y - e, z);
    let gz = sdf(x, y, z + e) - sdf(x, y, z - e);
    const l = Math.sqrt(gx * gx + gy * gy + gz * gz);
    if (l > 1e-9) {
      gx /= l;
      gy /= l;
      gz /= l;
    } else {
      gx = 0;
      gy = 0;
      gz = 1;
    }
    normals[i * 3] = gx;
    normals[i * 3 + 1] = gy;
    normals[i * 3 + 2] = gz;
  }

  return { positions, normals, indices: new Uint32Array(idx), vertexCount, indexCount: idx.length };
}
