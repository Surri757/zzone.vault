/**
 * 足端 IK 与墨面高度。
 * - inkSurface：落爪高度 = 字形覆盖率 × 墨厚（字是纸面上凸起的墨）。
 * - solveTwoBone：双骨解析 IK，渲染侧可直接用（不在契约里，属可选辅助）。
 */
import type { CatEnv } from "./types";
import { clamp } from "./math";

/** 墨厚（px）：按字高给一个很薄的厚度（纸面上凸起的墨） */
export function inkThickness(charH: number): number {
  return clamp(charH * 0.035, 0.8, 4);
}

/**
 * 字形覆盖率（0..1）的近似：字的包围盒内按墨量取值，盒外 m 像素内线性衰减到 0。
 * 契约只给包围盒 + 墨量；渲染侧若有逐像素覆盖率，可在调用方替换这个函数。
 */
export function inkCoverage(env: CatEnv, x: number, y: number): number {
  let c = 0;
  const rs = env.titleRects;
  for (let i = 0; i < rs.length; i++) {
    const r = rs[i];
    const m = Math.max(2, r.h * 0.12);
    const dx = x < r.x ? r.x - x : x > r.x + r.w ? x - r.x - r.w : 0;
    if (dx >= m) continue;
    const dy = y < r.y ? r.y - y : y > r.y + r.h ? y - r.y - r.h : 0;
    if (dy >= m) continue;
    const d = Math.sqrt(dx * dx + dy * dy);
    const v = r.ink * (1 - d / m);
    if (v > c) c = v;
  }
  return c > 1 ? 1 : c;
}

/** 足端在 (x, y) 处踩到的墨面高度（px） */
export function inkSurface(env: CatEnv, x: number, y: number, thick: number): number {
  return inkCoverage(env, x, y) * thick;
}

export interface TwoBone {
  knee: [number, number, number];
  /** 髋到足的有效距离（超出腿长时已夹到可达范围） */
  reach: number;
  stretched: boolean;
}

/**
 * 双骨解析 IK：髋 → 膝 → 足。
 * pole = 膝关节倾向的方向：前腿取「身体后方」（肘朝后），后腿取「身体前方」（膝朝前）。
 */
export function solveTwoBone(
  hip: readonly [number, number, number],
  foot: readonly [number, number, number],
  l1: number,
  l2: number,
  pole: readonly [number, number, number]
): TwoBone {
  let dx = foot[0] - hip[0];
  let dy = foot[1] - hip[1];
  let dz = foot[2] - hip[2];
  let d = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (d < 1e-6) {
    dx = 0;
    dy = 0;
    dz = -1;
    d = 1e-6;
  }
  const ux = dx / d;
  const uy = dy / d;
  const uz = dz / d;
  const maxR = (l1 + l2) * 0.999;
  const minR = Math.abs(l1 - l2) * 1.001 + 1e-4;
  const r = clamp(d, minR, maxR);
  const a = (l1 * l1 - l2 * l2 + r * r) / (2 * r);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  const dot = pole[0] * ux + pole[1] * uy + pole[2] * uz;
  let px = pole[0] - ux * dot;
  let py = pole[1] - uy * dot;
  let pz = pole[2] - uz * dot;
  let pl = Math.sqrt(px * px + py * py + pz * pz);
  if (pl < 1e-5) {
    /* pole 与腿平行：退到水平面内取一条垂线 */
    px = -uy;
    py = ux;
    pz = 0;
    pl = Math.sqrt(px * px + py * py) || 1;
  }
  px /= pl;
  py /= pl;
  pz /= pl;
  return {
    knee: [hip[0] + ux * a + px * h, hip[1] + uy * a + py * h, hip[2] + uz * a + pz * h],
    reach: r,
    stretched: d > maxR
  };
}
