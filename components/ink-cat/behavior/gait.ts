/**
 * 步态相位表与足端落点规划（不脚滑的唯一来源）。
 *
 * 腿序固定 [前左, 前右, 后左, 后右]（与 CatPose.legs 下标一致）。
 * 导出给渲染侧的 phase ∈ [0,1)：0 = 触地，0.5 = 离地 —— 支撑相恒占前半，
 * 渲染侧只需判断 phase < 0.5 即「爪在纸上」，与步态无关。
 *
 * 不脚滑的保证：足端一旦落地，世界坐标冻结，只有「抬起」才会离开那个点；
 * 步态相位只决定何时抬、何时落，抬起的爪按「触地瞬间的髋位置 + 半个支撑行程」预测落点，
 * 并在摆动全程持续修正，所以落点精确、脚印与水波都由触地事件生成。
 */
import { clamp, clamp01, damp, fract, lerp, smooth } from "./math";

export const LEG_COUNT = 4;
export const LEG_FL = 0;
export const LEG_FR = 1;
export const LEG_HL = 2;
export const LEG_HR = 3;

export type GaitName = "walk" | "pace" | "trot" | "gallop";

export interface Gait {
  name: GaitName;
  /** 四条腿的触地相位（周期内，0 = 周期起点） */
  offsets: readonly [number, number, number, number];
  /** 支撑相占比（越大越贴地） */
  duty: number;
  /** 支撑行程（体长倍数）：步幅 = 支撑行程 / duty；走与侧对步取肩髋间距，后爪才能踩进前爪的印 */
  reach: number;
  /** 抬爪高度（体长倍数） */
  lift: number;
  /** 腾空期（周期内的窗口）：只有袭步有 —— 四拍 + 两个腾空期 */
  air: readonly (readonly [number, number])[];
  /** 直接踩印的混合权重：后爪往同侧前爪的旧印上靠多少（0 = 完全按髋预测） */
  register: number;
}

export const GAITS: Record<GaitName, Gait> = {
  /** 侧序走：同侧后腿只领先前腿 0.12 周期（同侧近乎一起动），后爪直接踩进同侧前爪的印 → 脚印近乎单线。
   *  步幅（= 支撑行程 / duty = 0.67 体长）对齐肩髋间距，踩印才落得准 */
  walk: { name: "walk", offsets: [0.12, 0.62, 0.0, 0.5], duty: 0.64, reach: 0.43, lift: 0.07, air: [], register: 0.92 },
  /** 纯侧对步（两拍）：窄路径（字上）慢走时用，同侧前后腿一起迈 */
  pace: { name: "pace", offsets: [0.0, 0.5, 0.06, 0.56], duty: 0.62, reach: 0.3, lift: 0.06, air: [], register: 0.45 },
  /** 小跑：对角步 */
  trot: { name: "trot", offsets: [0.0, 0.5, 0.5, 0.0], duty: 0.44, reach: 0.4, lift: 0.11, air: [], register: 0 },
  /** 冲刺：旋转式袭步（后左 → 后右 → 前左 → 前右），四拍 + 两个腾空期 */
  gallop: { name: "gallop", offsets: [0.5, 0.62, 0.0, 0.12], duty: 0.24, reach: 0.42, lift: 0.16, air: [[0.36, 0.5], [0.86, 1.0]], register: 0 }
};

/** 按速度（体长 / 秒）选步态：走 → 小跑（对角步）→ 冲刺（旋转式袭步） */
export function pickGait(speedBL: number, narrow: boolean): GaitName {
  if (speedBL < 1.5) return narrow ? "pace" : "walk";
  if (speedBL < 2.9) return "trot";
  return "gallop";
}

/** 步频（Hz）：由不脚滑条件反推 —— 支撑相内身体走过的距离 = 支撑行程 */
export function strideHz(speedBL: number, gait: Gait, narrow: boolean): number {
  const reach = gait.reach * (narrow ? 0.62 : 1);
  return clamp((speedBL * gait.duty) / Math.max(0.12, reach), 0.9, 4.2);
}

export type FootMode = "gait" | "posture" | "air";

export interface FootState {
  x: number;
  y: number;
  z: number;
  planted: boolean;
  /** 最近两次落点（供直接踩印）：[x0,y0,x1,y1] */
  plants: [number, number, number, number];
  /** 两次落点对应的周期计数 */
  plantCyc: [number, number];
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  /** 步态摆动：抬起时的相位与周期计数 */
  liftPh: number;
  liftCyc: number;
  /** 姿态步：摆动进度与时长（秒） */
  airT: number;
  airDur: number;
  apex: number;
  wait: number;
  phase: number;
}

export interface FootCtx {
  mode: FootMode;
}

export function makeFeet(): FootState[] {
  const out: FootState[] = [];
  for (let i = 0; i < LEG_COUNT; i++) {
    out.push({
      x: 0,
      y: 0,
      z: 0,
      planted: true,
      plants: [0, 0, 0, 0],
      plantCyc: [-9, -9],
      fromX: 0,
      fromY: 0,
      toX: 0,
      toY: 0,
      liftPh: 0.9,
      liftCyc: 0,
      airT: 0,
      airDur: 0.16,
      apex: 0,
      wait: 1,
      phase: 0.25
    });
  }
  return out;
}

export interface FootPlan {
  dt: number;
  mode: FootMode;
  /** 步态周期计数（单调递增） */
  cyc: number;
  gait: Gait;
  hz: number;
  speed: number;
  heading: number;
  /** 支撑行程 px（= speed × duty / hz） */
  stanceLen: number;
  /** 四肢左右半宽 px */
  stanceHalf: number;
  bodyLen: number;
  /** 肩 / 髋的纸面投影：[x,y] × 4 */
  hips: readonly number[];
  /** 姿态步的家位：[x,y,z] × 4（z = 离墨面的目标高度） */
  homes: readonly number[];
  stepThreshold: number;
  inkAt: (x: number, y: number) => number;
  onLand: (leg: number, x: number, y: number, z: number, strength: number) => void;
}

function land(f: FootState, i: number, p: FootPlan, strength: number): void {
  f.planted = true;
  f.x = f.toX;
  f.y = f.toY;
  f.z = p.inkAt(f.x, f.y) + (p.mode === "posture" ? p.homes[i * 3 + 2] : 0);
  f.plants[2] = f.plants[0];
  f.plants[3] = f.plants[1];
  f.plants[0] = f.x;
  f.plants[1] = f.y;
  f.plantCyc[1] = f.plantCyc[0];
  f.plantCyc[0] = p.cyc;
  f.wait = 0;
  p.onLand(i, f.x, f.y, f.z, strength);
}

export function stepFeet(feet: FootState[], p: FootPlan, ctx: FootCtx): void {
  const dt = p.dt;
  if (ctx.mode !== p.mode) {
    /* 换模式时还在空中的爪：接着走完这一步，不瞬移 */
    for (let i = 0; i < LEG_COUNT; i++) {
      const f = feet[i];
      if (f.planted) continue;
      f.fromX = f.x;
      f.fromY = f.y;
      if (p.mode === "gait") {
        const legCyc = p.cyc + p.gait.offsets[i];
        f.liftCyc = legCyc;
        f.liftPh = clamp(fract(legCyc), 0, 0.98);
      } else {
        f.airT = 0;
        f.airDur = 0.12;
      }
    }
    ctx.mode = p.mode;
  }

  const fx = Math.cos(p.heading);
  const fy = Math.sin(p.heading);
  const rx = -fy;
  const ry = fx;
  let air = 0;
  for (let i = 0; i < LEG_COUNT; i++) if (!feet[i].planted) air++;

  for (let i = 0; i < LEG_COUNT; i++) {
    const f = feet[i];
    const sgn = i % 2 === 0 ? -1 : 1;
    const hx = p.hips[i * 2];
    const hy = p.hips[i * 2 + 1];

    if (p.mode === "air") {
      /* 腾空：四爪跟着身体走，不落地 */
      f.planted = false;
      f.x = damp(f.x, p.homes[i * 3], 22, dt);
      f.y = damp(f.y, p.homes[i * 3 + 1], 22, dt);
      f.z = damp(f.z, p.homes[i * 3 + 2], 22, dt);
      f.phase = 0.75;
      continue;
    }

    if (p.mode === "gait") {
      const legCyc = p.cyc + p.gait.offsets[i];
      const ph = fract(legCyc);
      const inSwing = ph >= p.gait.duty;
      if (f.planted && inSwing) {
        f.planted = false;
        f.fromX = f.x;
        f.fromY = f.y;
        f.liftPh = ph;
        f.liftCyc = legCyc;
        air++;
      }
      if (!f.planted) {
        const span = Math.max(1e-3, 1 - f.liftPh);
        const s = clamp01((legCyc - f.liftCyc) / span);
        /* 落点预测：触地瞬间的肩 / 髋位置 + 前向半个支撑行程。
           只在摆动相里更新；落地那一帧相位已回卷，tRem 会变成「下一个周期」，
           再算一次就会把落点推出去整整一个步幅 —— 所以落地帧沿用上一帧收敛后的目标。 */
        const tRem = inSwing ? (1 - ph) / Math.max(0.3, p.hz) : 0;
        const ahead = p.speed * tRem + p.stanceLen * 0.5;
        let tx = inSwing ? hx + fx * ahead + rx * p.stanceHalf * sgn : f.toX;
        let ty = inSwing ? hy + fy * ahead + ry * p.stanceHalf * sgn : f.toY;
        /* 直接踩印：后爪落在同侧前爪「约一个周期前」的脚印上 */
        if (i >= 2 && p.gait.register > 0) {
          const fr = feet[i - 2];
          const a0 = p.cyc - fr.plantCyc[0];
          const a1 = p.cyc - fr.plantCyc[1];
          let px = 0;
          let py = 0;
          let ok = false;
          if (a0 >= 0.45 && Math.abs(a0 - 1) < 0.35) {
            px = fr.plants[0];
            py = fr.plants[1];
            ok = true;
          } else if (a1 >= 0.45 && Math.abs(a1 - 1) < 0.35) {
            px = fr.plants[2];
            py = fr.plants[3];
            ok = true;
          }
          if (ok && Math.hypot(px - tx, py - ty) < p.bodyLen * 0.3) {
            tx = lerp(tx, px, p.gait.register);
            ty = lerp(ty, py, p.gait.register);
          }
        }
        /* 落点不许超出腿够得到的范围（相对触地瞬间的肩 / 髋） */
        if (inSwing) {
          const bx = hx + fx * p.speed * tRem;
          const by = hy + fy * p.speed * tRem;
          const ox = tx - bx;
          const oy = ty - by;
          const ol = Math.hypot(ox, oy);
          const maxOff = p.bodyLen * 0.26;
          if (ol > maxOff) {
            tx = bx + (ox * maxOff) / ol;
            ty = by + (oy * maxOff) / ol;
          }
        }
        f.toX = tx;
        f.toY = ty;
        const e = smooth(0, 1, s);
        f.x = lerp(f.fromX, f.toX, e);
        f.y = lerp(f.fromY, f.toY, e);
        f.z = p.inkAt(f.x, f.y) + p.gait.lift * p.bodyLen * Math.sin(Math.PI * s);
        f.phase = 0.5 + 0.5 * s;
        if (!inSwing || s >= 1) {
          const strength = clamp(0.22 + 0.13 * (p.speed / p.bodyLen) + (p.gait.name === "gallop" ? 0.15 : 0), 0.2, 0.95);
          land(f, i, p, strength);
        }
      } else {
        f.phase = 0.5 * (ph / p.gait.duty);
      }
      continue;
    }

    /* —— 姿态步：与家位的偏差超过阈值才迈步，一次最多两爪离地，且只与对角爪同时离地 —— */
    if (f.planted) {
      const err = Math.hypot(p.homes[i * 3] - f.x, p.homes[i * 3 + 1] - f.y);
      f.wait += dt;
      const diagAir = !feet[3 - i].planted;
      if (err > p.stepThreshold && f.wait > 0.05 + 0.02 * i && (air === 0 || (air === 1 && diagAir))) {
        f.planted = false;
        f.fromX = f.x;
        f.fromY = f.y;
        f.airT = 0;
        f.airDur = clamp(0.13 + err / (p.bodyLen * 1.6), 0.13, 0.24);
        f.apex = p.bodyLen * 0.045;
        air++;
      }
      f.phase = 0.25;
    } else {
      f.airT += dt;
      const s = clamp01(f.airT / f.airDur);
      f.toX = p.homes[i * 3];
      f.toY = p.homes[i * 3 + 1];
      const e = smooth(0, 1, s);
      f.x = lerp(f.fromX, f.toX, e);
      f.y = lerp(f.fromY, f.toY, e);
      f.z = p.inkAt(f.x, f.y) + p.homes[i * 3 + 2] + f.apex * Math.sin(Math.PI * s);
      f.phase = 0.5 + 0.5 * s;
      if (s >= 1) land(f, i, p, 0.16);
    }
  }
}
