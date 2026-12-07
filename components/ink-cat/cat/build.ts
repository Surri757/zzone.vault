/**
 * 一次性构建猫的网格：身体（距离场 → Surface Nets）+ 耳（薄壳）+ 眼（球）+ 胡须（细条）。
 * 全部由代码生成，不读任何外部模型、贴图或预制动画。
 */
import { BONE_INDEX, BOUNDS, J, SIZE, mirror, type V3 } from "./anatomy";
import { catField, computeSkin } from "./field";
import { furFlow, furScale } from "./fur";
import { surfaceNets } from "./mesher";

export interface CatMesh {
  positions: Float32Array;
  normals: Float32Array;
  skinIndex: Uint16Array;
  skinWeight: Float32Array;
  /** 0 身体 / 1 耳背 / 2 耳内 / 3 眼球 / 4 胡须 */
  part: Float32Array;
  /** 部位自用的二维坐标：眼 = 相对视轴的（水平, 垂直）；胡须 =（沿长度的 0..1, 横向 -1..1） */
  uv: Float32Array;
  /** 环境遮蔽（1 = 无遮挡）：沿法线向外取几个点看距离场，离表面越近越暗 */
  ao: Float32Array;
  /** 毛流方向（单位向量，切平面内）：shell 毛发按它倾斜 */
  flow: Float32Array;
  /** 毛长比例（1 = 标准；鼻镜 / 眼睑 / 爪垫接近 0） */
  furScale: Float32Array;
  indices: Uint32Array;
  vertexCount: number;
  /** 身体网格的顶点数（诊断用） */
  bodyVertices: number;
  buildMs: number;
}

const norm = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

class Builder {
  pos: number[] = [];
  nor: number[] = [];
  skin: number[] = [];
  wgt: number[] = [];
  part: number[] = [];
  uv: number[] = [];
  idx: number[] = [];
  get count() {
    return this.pos.length / 3;
  }
  /** 加一个顶点；骨骼权重给 1 根（可给 2 根按 w 混合） */
  vert(p: V3, n: V3, part: number, u: number, v: number, b0: number, b1 = b0, w = 0): number {
    const i = this.count;
    this.pos.push(p[0], p[1], p[2]);
    this.nor.push(n[0], n[1], n[2]);
    this.skin.push(b0, b1, 0, 0);
    this.wgt.push(1 - w, w, 0, 0);
    this.part.push(part);
    this.uv.push(u, v);
    return i;
  }
  tri(a: number, b: number, c: number) {
    this.idx.push(a, b, c);
  }
  quad(a: number, b: number, c: number, d: number) {
    this.idx.push(a, b, c, a, c, d);
  }
}

/** 耳朵：一片朝前外方凹进去的三角薄壳（耳背 + 耳内 + 边）。 */
function addEar(b: Builder, side: 1 | -1): void {
  const base: V3 = side === 1 ? J.earBase : mirror(J.earBase);
  const U = norm([0.1, 0.4 * side, 0.91]);
  const F0 = norm([0.86, 0.48 * side, 0.18]);
  const R = norm(cross(U, F0));
  const F = norm(cross(R, U));
  const H = SIZE.earH;
  const W = SIZE.earW;
  const NU = 24;
  const NV = 18;
  const bone = BONE_INDEX[side === 1 ? "earL" : "earR"];
  const head = BONE_INDEX.head;
  /* 耳形：根部宽、耳尖圆（真猫的耳尖是圆的，不是尖刺） */
  const halfW = (v: number) => (W / 2) * Math.pow(Math.max(0, 1 - Math.pow(v, 2.4)), 0.62);
  const thick = (v: number) => 0.42 * (1 - v) + 0.1;
  const at = (u: number, v: number, inner: boolean): V3 => {
    const hw = halfW(v);
    /* 耳窝：耳根深、耳尖浅的漏斗形（真猫的耳廓是锥形的，从侧面看得到耳背的宽度） */
    const cup = -3.0 * Math.pow(Math.max(0, 1 - u * u), 0.62) * (1 - 0.6 * v) - 0.3 * v * v;
    const t = thick(v);
    const y = cup + (inner ? t / 2 : -t / 2);
    return add(add(add(base, R, u * hw), U, v * H), F, y);
  };
  const nOut = (u: number, v: number): V3 => {
    /* 数值法线：外表面朝背侧 */
    const e = 0.02;
    const p0 = at(u, v, false);
    const pu = at(Math.min(1, u + e), v, false);
    const pv = at(u, Math.min(1, v + e), false);
    const n = norm(cross([pu[0] - p0[0], pu[1] - p0[1], pu[2] - p0[2]], [pv[0] - p0[0], pv[1] - p0[1], pv[2] - p0[2]]));
    /* 外表面法线与 F 反向 */
    return n[0] * F[0] + n[1] * F[1] + n[2] * F[2] > 0 ? [-n[0], -n[1], -n[2]] : n;
  };
  const outer: number[][] = [];
  const inner: number[][] = [];
  for (let j = 0; j <= NV; j++) {
    const v = j / NV;
    const ro: number[] = [];
    const ri: number[] = [];
    for (let i = 0; i <= NU; i++) {
      const u = (i / NU) * 2 - 1;
      const no = nOut(u, v);
      ro.push(b.vert(at(u, v, false), no, 1, u, v, head, bone, 0.35 + 0.65 * v));
      ri.push(b.vert(at(u, v, true), [-no[0], -no[1], -no[2]], 2, u, v, head, bone, 0.35 + 0.65 * v));
    }
    outer.push(ro);
    inner.push(ri);
  }
  for (let j = 0; j < NV; j++) {
    for (let i = 0; i < NU; i++) {
      b.quad(outer[j][i], outer[j + 1][i], outer[j + 1][i + 1], outer[j][i + 1]);
      b.quad(inner[j][i], inner[j][i + 1], inner[j + 1][i + 1], inner[j + 1][i]);
    }
  }
  /* 两侧的边（耳缘） */
  for (let j = 0; j < NV; j++) {
    b.quad(outer[j][0], inner[j][0], inner[j + 1][0], outer[j + 1][0]);
    b.quad(outer[j][NU], outer[j + 1][NU], inner[j + 1][NU], inner[j][NU]);
  }
}

/** 眼球：一个小球；uv = 相对视轴的（水平, 垂直），着色器据此画虹膜与竖瞳。 */
function addEye(b: Builder, side: 1 | -1): void {
  const c: V3 = side === 1 ? J.eye : mirror(J.eye);
  /* 视轴向外偏约 35°：真猫的眼裂在头的前外侧，从侧面也看得见半个眼睛 */
  const fwd = norm([0.82, 0.57 * side, 0.05]);
  const upv = norm([-0.06, 0, 1]);
  const right = norm(cross(upv, fwd));
  const up2 = norm(cross(fwd, right));
  const R = SIZE.eyeR;
  const NU = 20;
  const NV = 14;
  const head = BONE_INDEX.head;
  const rows: number[][] = [];
  for (let j = 0; j <= NV; j++) {
    const th = (j / NV) * Math.PI;
    const row: number[] = [];
    for (let i = 0; i <= NU; i++) {
      const ph = (i / NU) * Math.PI * 2;
      const d: V3 = [Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), Math.cos(th)];
      const p = add(c, d, R);
      const u = d[0] * right[0] + d[1] * right[1] + d[2] * right[2];
      const v = d[0] * up2[0] + d[1] * up2[1] + d[2] * up2[2];
      row.push(b.vert(p, d, 3, u, v, head));
    }
    rows.push(row);
  }
  for (let j = 0; j < NV; j++) for (let i = 0; i < NU; i++) b.quad(rows[j][i], rows[j][i + 1], rows[j + 1][i + 1], rows[j + 1][i]);
}

/** 胡须：每侧 4 根，从胡须垫向外前方散开；uv =（沿长度 0..1, 横向 -1..1）。 */
function addWhiskers(b: Builder, side: 1 | -1): void {
  const head = BONE_INDEX.head;
  const root: V3 = [22.9, 1.55 * side, 24.3];
  const specs: [number, number, number][] = [
    /* [方位角（相对正前，弧度）, 仰角, 长度]：每侧 6 根，长短与角度各不相同 */
    [0.5, 0.16, 6.8],
    [0.78, 0.06, 7.4],
    [1.02, -0.04, 7.0],
    [1.25, -0.12, 6.0],
    [0.28, 0.26, 5.2],
    [0.64, -0.16, 5.6]
  ];
  for (const [az, el, len] of specs) {
    const dir = norm([Math.cos(az) * Math.cos(el), Math.sin(az) * side * Math.cos(el), Math.sin(el)]);
    /* 细条：沿长度 6 段，宽度从 0.09 收到 0.02 */
    const SEG = 6;
    const upv = norm([-dir[1] * side, dir[0] * side, 0.35]);
    const side2 = norm(cross(dir, upv));
    const prev: number[] = [];
    for (let s = 0; s <= SEG; s++) {
      const t = s / SEG;
      /* 微微下垂的弧（越靠梢越弯） */
      const p = add(add(root, dir, t * len), [0, 0, -1], 0.9 * t * t);
      const hw = 0.075 * (1 - t) + 0.012;
      prev.push(b.vert(add(p, side2, -hw), upv, 4, t, -1, head));
      prev.push(b.vert(add(p, side2, hw), upv, 4, t, 1, head));
    }
    for (let s = 0; s < SEG; s++) {
      const a = prev[s * 2];
      b.quad(a, a + 1, a + 3, a + 2);
    }
  }
}

export function buildCatMesh(cell = 0.25): CatMesh {
  const t0 = typeof performance !== "undefined" ? performance.now() : 0;
  const body = surfaceNets(catField, BOUNDS.min, BOUNDS.max, cell);
  const skin = computeSkin(body.positions, body.vertexCount);
  const b = new Builder();
  for (let v = 0; v < body.vertexCount; v++) {
    b.pos.push(body.positions[v * 3], body.positions[v * 3 + 1], body.positions[v * 3 + 2]);
    b.nor.push(body.normals[v * 3], body.normals[v * 3 + 1], body.normals[v * 3 + 2]);
    b.skin.push(skin.skinIndex[v * 4], skin.skinIndex[v * 4 + 1], skin.skinIndex[v * 4 + 2], skin.skinIndex[v * 4 + 3]);
    b.wgt.push(skin.skinWeight[v * 4], skin.skinWeight[v * 4 + 1], skin.skinWeight[v * 4 + 2], skin.skinWeight[v * 4 + 3]);
    b.part.push(0);
    b.uv.push(0, 0);
  }
  for (let i = 0; i < body.indices.length; i++) b.idx.push(body.indices[i]);
  addEar(b, 1);
  addEar(b, -1);
  addEye(b, 1);
  addEye(b, -1);
  addWhiskers(b, 1);
  addWhiskers(b, -1);
  /* 环境遮蔽：沿法线向外取 3 个点（近 / 中 / 远），被别的体块挡住的地方更暗（腿根、腋下、颈下、腹下） */
  const ao = new Float32Array(b.count);
  const HS = [0.5, 1.4, 3.0];
  for (let v = 0; v < b.count; v++) {
    if (b.part[v] !== 0) {
      ao[v] = 1;
      continue;
    }
    const x = b.pos[v * 3];
    const y = b.pos[v * 3 + 1];
    const z = b.pos[v * 3 + 2];
    const nx = b.nor[v * 3];
    const ny = b.nor[v * 3 + 1];
    const nz = b.nor[v * 3 + 2];
    let occ = 0;
    for (let s = 0; s < HS.length; s++) {
      const h = HS[s];
      const d = catField(x + nx * h, y + ny * h, z + nz * h);
      occ += Math.max(0, (h - d) / h);
    }
    ao[v] = 1 - Math.min(1, (occ / HS.length) * 1.1);
  }
  /* 毛流方向 */
  const flow = new Float32Array(b.count * 3);
  for (let v = 0; v < b.count; v++) {
    furFlow(b.part[v], [b.pos[v * 3], b.pos[v * 3 + 1], b.pos[v * 3 + 2]], [b.nor[v * 3], b.nor[v * 3 + 1], b.nor[v * 3 + 2]], flow, v * 3);
  }
  /* 毛长比例 */
  const fur = new Float32Array(b.count);
  for (let v = 0; v < b.count; v++) {
    fur[v] = furScale(b.part[v], [b.pos[v * 3], b.pos[v * 3 + 1], b.pos[v * 3 + 2]]);
  }
  const t1 = typeof performance !== "undefined" ? performance.now() : 0;
  return {
    positions: new Float32Array(b.pos),
    normals: new Float32Array(b.nor),
    skinIndex: new Uint16Array(b.skin),
    skinWeight: new Float32Array(b.wgt),
    part: new Float32Array(b.part),
    uv: new Float32Array(b.uv),
    ao,
    flow,
    furScale: fur,
    indices: new Uint32Array(b.idx),
    vertexCount: b.count,
    bodyVertices: body.vertexCount,
    buildMs: t1 - t0
  };
}
