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
  /** 四拍侧序走：左后 0.00 → 左前 0.12 → 右后 0.50 → 右前 0.62（腿序 [前左, 前右, 后左, 后右]）。
   *  同侧后腿只领先前腿 0.12 周期（同侧近乎一起动），后爪直接踩进同侧前爪的印 → 脚印近乎单线。
   *  占空比 0.64（猫行走 0.6–0.65）；步幅 = 支撑行程 / duty = 0.656 体长，对齐肩髋间距，踩印才落得准 */
  walk: { name: "walk", offsets: [0.12, 0.62, 0.0, 0.5], duty: 0.62, reach: 0.5, lift: 0.07, air: [], register: 0.35 },
  /** 纯侧对步（两拍）：窄路径（字上）慢走时用，同侧前后腿一起迈 */
  pace: { name: "pace", offsets: [0.0, 0.5, 0.06, 0.56], duty: 0.62, reach: 0.34, lift: 0.06, air: [], register: 0.2 },
  /** 小跑：对角步 */
  trot: { name: "trot", offsets: [0.0, 0.5, 0.5, 0.0], duty: 0.44, reach: 0.44, lift: 0.11, air: [], register: 0 },
  /** 冲刺：袭步 —— 后肢一对先落地（后左 0.00 / 后右 0.06），前肢一对后落地（前左 0.50 / 前右 0.56），
   *  每对内只差 0.06 周期（近乎同时落地），两对之间留两个腾空期：[0.38, 0.50) 与 [0.88, 1.00)，各占 12%。
   *  占空比 0.32（猫奔跑 0.3–0.4）；支撑行程 0.36 体长 → 步幅 1.125 体长。 */
  gallop: { name: "gallop", offsets: [0.5, 0.56, 0.0, 0.06], duty: 0.32, reach: 0.4, lift: 0.16, air: [[0.38, 0.5], [0.88, 1.0]], register: 0 }
};

/** 按速度（体长 / 秒）选步态：走（四拍侧序）→ 小跑（对角步）→ 冲刺（袭步） */
export function pickGait(speedBL: number, narrow: boolean): GaitName {
  if (speedBL < 1.5) return narrow ? "pace" : "walk";
  /* 小跑上限 2.7：小跑档的巡航速度最高 2.6，不会越界；冲刺档 3.0–3.9，
     阈值放在 2.7 才保证冲刺真的跑得进袭步（实测 2.9 时最高只到 2.898，差 0.002） */
  if (speedBL < 2.7) return "trot";
  return "gallop";
}

/** 步频（Hz）：由不脚滑条件反推 —— 支撑相内身体走过的距离 = 支撑行程 */
export function strideHz(speedBL: number, gait: Gait, narrow: boolean): number {
  /* pace 的 reach 本身已经是窄路径的值（0.3），不能再乘一次 0.62 —— 乘两次步频会翻到 4.2 Hz（实测上限） */
  const reach = gait.name === "pace" ? gait.reach : gait.reach * (narrow ? 0.62 : 1);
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
  /** 补步（落点被拖出可达范围时提前抬爪）：摆动时长与进度（秒）；0 = 没在补步 */
  forceDur: number;
  forceT: number;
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
      phase: 0.25,
      forceDur: 0,
      forceT: 0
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
  /** 肩 / 髋关节位置 [x,y,z] × 4（z 已含关节下沉）：可达范围按三维距离算 */
  joints: readonly number[];
  /** 双骨腿的可达长度（px，已乘 0.97 的余量）：足端到关节的三维距离不许超过它 */
  legReach: number;
  inkAt: (x: number, y: number) => number;
  onLand: (leg: number, x: number, y: number, z: number, strength: number) => void;
}

/** 把落点（toX / toY）与当前位置（x / y）夹回以 (hx, hy) 为心、maxOff 为半径的圆内 */
function clampOff(f: FootState, hx: number, hy: number, maxOff: number): void {
  let ox = f.toX - hx;
  let oy = f.toY - hy;
  let ol = Math.hypot(ox, oy);
  if (ol > maxOff) {
    f.toX = hx + (ox * maxOff) / ol;
    f.toY = hy + (oy * maxOff) / ol;
  }
  ox = f.x - hx;
  oy = f.y - hy;
  ol = Math.hypot(ox, oy);
  if (ol > maxOff) {
    f.x = hx + (ox * maxOff) / ol;
    f.y = hy + (oy * maxOff) / ol;
  }
}

function land(f: FootState, i: number, p: FootPlan, strength: number): void {
  f.planted = true;
  f.forceDur = 0;
  f.forceT = 0;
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
    const jz = p.joints[i * 3 + 2];
    /* 水平可达半径：足端到关节的三维距离不超过 legReach。
       按「足端在纸面上」（z = 0）算最保守的预算 —— 关节越高（站立 / 跳跃）半径越小，
       趴卧时半径变大；摆动中的爪虽然抬离纸面，也按这个更严的半径夹，不会超限。 */
    const maxH = Math.sqrt(Math.max(0, p.legReach * p.legReach - jz * jz));

    if (p.mode === "air") {
      /* 腾空：四爪跟着身体走，不落地 */
      f.planted = false;
      f.x = damp(f.x, p.homes[i * 3], 22, dt);
      f.y = damp(f.y, p.homes[i * 3 + 1], 22, dt);
      f.z = damp(f.z, p.homes[i * 3 + 2], 22, dt);
      /* 腾空时爪跟着身体走，同样不许被甩出腿的可达范围 */
      clampOff(f, hx, hy, maxH * 0.94);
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
      } else if (f.planted) {
        /* 补步：急转弯 / 起步加速时支撑相被拖长，足端会被甩出腿的可达范围。
           提前抬爪补一步 —— 足端只在离地期间移动，所以不引入脚滑。 */
        f.wait += dt;
        const off = Math.hypot(f.x - hx, f.y - hy);
        /* 落地的爪高度跟着墨面走：从翻滚 / 睡觉过渡过来时爪还悬在 7–8 cm，
           身体已经站起来了 —— 高度按指数趋近落回纸面（x / y 不动，所以不算脚滑） */
        f.z = damp(f.z, p.inkAt(f.x, f.y), 14, dt);
        /* 阈值取 0.88 × maxH：留 12% 余量，等足端真的超出可达范围之前就抬爪 */
        if (off > maxH * 0.86 && f.wait > 0.01) {
          f.planted = false;
          f.fromX = f.x;
          f.fromY = f.y;
          f.forceT = 0;
          f.forceDur = clamp(0.14 + (off - maxH) / (p.bodyLen * 1.6), 0.14, 0.26);
          air++;
        }
      }
      if (!f.planted) {
        /* 正常摆动：进度由步态相位驱动；补步：进度按秒走，不受相位拖累 */
        const forced = f.forceDur > 0;
        let s: number;
        let tRem: number;
        if (forced) {
          f.forceT += dt;
          s = clamp01(f.forceT / f.forceDur);
          tRem = Math.max(0, f.forceDur - f.forceT);
        } else {
          const span = Math.max(1e-3, 1 - f.liftPh);
          s = clamp01((legCyc - f.liftCyc) / span);
          /* 落点预测：触地瞬间的肩 / 髋位置 + 前向半个支撑行程。
             只在摆动相里更新；落地那一帧相位已回卷，tRem 会变成「下一个周期」，
             再算一次就会把落点推出去整整一个步幅 —— 所以落地帧沿用上一帧收敛后的目标。 */
          tRem = inSwing ? (1 - ph) / Math.max(0.3, p.hz) : 0;
        }
        const live = forced || inSwing;
        const ahead = p.speed * tRem + p.stanceLen * 0.5;
        let tx = live ? hx + fx * ahead + rx * p.stanceHalf * sgn : f.toX;
        let ty = live ? hy + fy * ahead + ry * p.stanceHalf * sgn : f.toY;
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
        if (live) {
          const bx = hx + fx * p.speed * tRem;
          const by = hy + fy * p.speed * tRem;
          const ox = tx - bx;
          const oy = ty - by;
          const ol = Math.hypot(ox, oy);
          const maxOff = p.bodyLen * 0.34;
          if (ol > maxOff) {
            tx = bx + (ox * maxOff) / ol;
            ty = by + (oy * maxOff) / ol;
          }
        }
        f.toX = tx;
        f.toY = ty;
        /* 落点与摆动中的爪都夹在当前肩 / 髋够得到的水平范围内：
           换步态（相位表跳变）、急转弯、起步加速时预测会失准，不夹的话腿会被拉出 IK 范围。
           只动离地的爪，所以不引入脚滑；落地后仍然冻结。 */
        /* 夹到 0.94 × maxH：落地那一刻离关节还有余量，身体再往前走几帧也不会超限 */
        clampOff(f, hx, hy, maxH * 0.94);
        const e = smooth(0, 1, s);
        f.x = lerp(f.fromX, f.toX, e);
        f.y = lerp(f.fromY, f.toY, e);
        clampOff(f, hx, hy, maxH * 0.94);
        f.z = p.inkAt(f.x, f.y) + p.gait.lift * p.bodyLen * Math.sin(Math.PI * s);
        if (f.z > jz) f.z = jz; /* 爪不许高过关节（腿翻上去 = 反向弯折） */
        f.phase = 0.5 + 0.5 * s;
        if (!live || s >= 1) {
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
      /* 原地转身（朝向玩具）时爪会被甩远：离肩 / 髋太远就抬爪补一步 */
      /* 阈值同样取 0.88 × maxH：留 12% 余量 */
      const tooFar = Math.hypot(f.x - hx, f.y - hy) > maxH * 0.86;
      /* 落地的爪高度跟着「墨面 + 姿态目标高度」走（翻滚时抬爪、趴下时落回纸面） */
      f.z = damp(f.z, p.inkAt(f.x, f.y) + p.homes[i * 3 + 2], 14, dt);
      if (f.z > jz) f.z = jz; /* 爪不许高过关节（腿翻上去 = 反向弯折） */
      f.wait += dt;
      const diagAir = !feet[3 - i].planted;
      if (
        (err > p.stepThreshold || tooFar) &&
        (tooFar ? f.wait > 0.01 : f.wait > 0.05 + 0.02 * i) &&
        (air === 0 || (air === 1 && diagAir) || (tooFar && air <= 3))
      ) {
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
      clampOff(f, hx, hy, maxH * 0.94);
      const e = smooth(0, 1, s);
      f.x = lerp(f.fromX, f.toX, e);
      f.y = lerp(f.fromY, f.toY, e);
      clampOff(f, hx, hy, maxH * 0.94);
      f.z = p.inkAt(f.x, f.y) + p.homes[i * 3 + 2] + f.apex * Math.sin(Math.PI * s);
      if (f.z > jz) f.z = jz; /* 爪不许高过关节（腿翻上去 = 反向弯折） */
      f.phase = 0.5 + 0.5 * s;
      if (s >= 1) land(f, i, p, 0.16);
    }
  }
}
