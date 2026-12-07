/**
 * 新猫 —— 网格构建入口：SDF → Surface Nets → 蒙皮权重。
 * 只在绑定姿态下算一次（一次性开销），之后每帧只动骨骼。
 */
import { catSdf, BOUNDS } from "./sdf";
import { surfaceNets, type Mesh } from "./surface-nets";
import { computeSkin } from "./skeleton";

export interface CatMeshData extends Mesh {
  skinIndex: Uint16Array;
  skinWeight: Float32Array;
}

export function buildCatMesh(cell = 0.55): CatMeshData {
  const m = surfaceNets(catSdf, BOUNDS.min, BOUNDS.max, cell);
  const { skinIndex, skinWeight } = computeSkin(m.positions);
  return { ...m, skinIndex, skinWeight };
}
