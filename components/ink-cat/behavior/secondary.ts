/**
 * 次级动作通道：呼吸、眨眼、耳朵（抖动 / 转向）、胡须、脊背弓起、落爪重量。
 *
 * 纯数学，不碰几何：只产出 `CatSecondary`（types.ts）里的一组数值，
 * 新猫的适配层按这些数值画，旧猫的 CatPose 契约不受影响。
 * 身体侧的连带效果（呼吸带动 root.lift 与躯干节点起伏、落爪让肩 / 髋微沉）
 * 由 index.ts 读取这里的状态写进 CatPose —— 足端世界坐标在支撑相始终冻结，所以不引入脚滑。
 *
 * 纪律：所有随时间变化的量都走「指数趋近 / 临界阻尼弹簧」，任何 dt 都不发散、不过冲；
 * 随机全部来自调用方传进来的 Rng（可复现），这里不用 Date.now() 之类的时间源。
 */
import { TAU, angleDiff, clamp, clamp01, damp, fract, noise1, smooth, springStep, type Rng, type Spring } from "./math";
import type { CatSecondary } from "./types";
import type { StateName } from "./fsm";
import type { GaitName } from "./gait";

/** 落爪冲量：肩 / 髋下沉弹簧的初速度（cm/s，按落地强度 0..1 缩放）与刚度 */
const SINK_KICK = 40;
const SINK_OMEGA = 12;
/** 落地重量的衰减率（1/s）：时间常数约 0.15 s —— 落地瞬间冲高、随后回弹到 0 */
const PAW_DECAY = 6.5;
/** 抖耳冲量：让峰值约等于给定幅度（临界阻尼冲激响应峰值 = v0 / (ω e)） */
const TWITCH_OMEGA = 22;
const TWITCH_KICK = TWITCH_OMEGA * Math.E;
/** 耳朵朝向 / 胡须的弹簧刚度 */
/** 抖耳偏移的硬上限（弧度）：单次抖动 0.35–0.7，落地叠加后也不超过它 */
const EAR_TWITCH_MAX = 0.8;
const TURN_OMEGA = 9;
const WHISKER_OMEGA = 7;
/** 弓背量归一化（cm → 0..1）：伸懒腰 + 呼吸 ≈ 4 cm 读作 0.8 左右 */
const ARCH_FULL_CM = 5;

export interface SecondaryState {
  /** 呼吸相位累加器（0..1 循环） */
  breathPh: number;
  breathRate: number;
  breathAmp: number;
  /** 距下一次眨眼的倒计时（秒） */
  blinkT: number;
  /** 正在进行的这次眨眼还剩多久（<= 0 = 没在眨） */
  blinkLeft: number;
  blinkDur: number;
  /** 还要连眨几下 */
  blinkQueue: number;
  /** 眼睑基础闭合度（睡 / 舔毛 / 啃咬时不为 0） */
  lid: number;
  /** 距下一次抖耳的倒计时（秒） */
  twitchT: number;
  twitchL: Spring;
  twitchR: Spring;
  turnL: Spring;
  turnR: Spring;
  sniff: number;
  whisker: Spring;
  paw: [number, number, number, number];
  /** 肩 / 髋的落地下沉（cm，<= 0 为下沉） */
  sinkF: Spring;
  sinkH: Spring;
  /** 输出（每帧复用） */
  out: CatSecondary;
}

export function makeSecondary(): SecondaryState {
  return {
    breathPh: 0,
    breathRate: 0.45,
    breathAmp: 0.85,
    blinkT: 2.5,
    blinkLeft: 0,
    blinkDur: 0.16,
    blinkQueue: 0,
    lid: 0,
    twitchT: 3,
    twitchL: { x: 0, v: 0 },
    twitchR: { x: 0, v: 0 },
    turnL: { x: 0, v: 0 },
    turnR: { x: 0, v: 0 },
    sniff: 0.2,
    whisker: { x: 0, v: 0 },
    paw: [0, 0, 0, 0],
    sinkF: { x: 0, v: 0 },
    sinkH: { x: 0, v: 0 },
    out: {
      breath: 0,
      breathAmp: 0.85,
      blink: 0,
      earTwitch: [0, 0],
      earTurn: [0, 0],
      whisker: 0,
      arch: 0,
      pawWeight: [0, 0, 0, 0]
    }
  };
}

/** 呼吸频率（Hz）：静止 0.45，睡 0.29，越跑越急（3.9 体长 / 秒 ≈ 1.7） */
function breathRateOf(state: StateName, speedBL: number): number {
  if (state === "sleep") return 0.29;
  return clamp(0.45 + 0.32 * Math.max(0, speedBL), 0.45, 1.7);
}

/** 呼吸强度：静止最明显，奔跑时幅度降但频率升 */
function breathAmpOf(state: StateName, speedBL: number): number {
  if (state === "sleep") return 1;
  return clamp(0.88 - 0.14 * Math.max(0, speedBL), 0.4, 0.88);
}

/** 眼睑基础闭合度：睡着全闭，舔毛 / 啃咬半闭，趴卧时略垂 */
function lidFloorOf(state: StateName): number {
  switch (state) {
    case "sleep":
      return 1;
    case "groom":
      return 0.5;
    case "chew":
      return 0.35;
    case "roll":
      return 0.5;
    case "lie":
      return 0.1;
    default:
      return 0;
  }
}

/** 胡须前倾的目标：嗅探 / 专注时前倾，睡着时收平 */
function sniffOf(state: StateName): number {
  switch (state) {
    case "chew":
      return 0.75;
    case "look":
      return 0.6;
    case "runAlong":
      return 0.45;
    case "climb":
      return 0.4;
    case "groom":
      return 0.35;
    case "decel":
      return 0.35;
    case "run":
      return 0.3;
    case "stretch":
      return 0.25;
    case "sit":
    case "stand":
      return 0.2;
    case "lie":
      return 0.15;
    case "roll":
      return 0.1;
    default:
      return 0;
  }
}

export interface SecondaryIn {
  dt: number;
  now: number;
  state: StateName;
  /** 体长 / 秒 */
  speedBL: number;
  gait: GaitName;
  /** 身体朝向 + 头部偏航（弧度） */
  face: number;
  /** 颈根的舞台坐标：耳朵朝向的目标从这一点算 */
  hx: number;
  hy: number;
  /** 兴趣点（舞台坐标）；null = 没有 */
  interest: { x: number; y: number } | null;
  /** 姿态拱背量 cm（已含呼吸与袭步屈伸） */
  archCm: number;
  /** 本帧落地的腿与强度 */
  landed: readonly { leg: number; strength: number }[];
  rng: Rng;
  seed: number;
}

/** 推进一步：写 s.out（每帧调用一次） */
export function stepSecondary(s: SecondaryState, i: SecondaryIn): void {
  const dt = i.dt;

  /* —— 呼吸：相位只增不减（连续），频率与强度平滑逼近 —— */
  s.breathRate = damp(s.breathRate, breathRateOf(i.state, i.speedBL), 1.6, dt);
  s.breathAmp = damp(s.breathAmp, breathAmpOf(i.state, i.speedBL), 2.2, dt);
  s.breathPh = fract(s.breathPh + s.breathRate * dt);
  s.out.breath = s.breathPh;
  s.out.breathAmp = clamp01(s.breathAmp);

  /* —— 眨眼：每 3–8 s 一次，约 1/4 概率连眨两下 —— */
  s.lid = damp(s.lid, lidFloorOf(i.state), 6, dt);
  if (s.blinkLeft > 0) {
    s.blinkLeft -= dt;
  } else {
    s.blinkT -= dt;
    if (s.blinkT <= 0) {
      s.blinkDur = i.rng.range(0.14, 0.2);
      s.blinkLeft = s.blinkDur;
      /* 连眨：约 1/4 概率再眨一下（间隔 0.18–0.3 s） */
      s.blinkQueue = s.blinkQueue > 0 ? 0 : i.rng.chance(0.25) ? 1 : 0;
      s.blinkT = s.blinkQueue > 0 ? i.rng.range(0.18, 0.3) : i.rng.range(3, 8);
    }
  }
  let closure = 0;
  if (s.blinkLeft > 0) {
    /* 快闭慢开：前 35% 闭上，后 65% 睁开 */
    const k = 1 - s.blinkLeft / Math.max(1e-3, s.blinkDur);
    closure = k < 0.35 ? smooth(0, 0.35, k) : 1 - smooth(0.35, 1, k);
  }
  s.out.blink = clamp01(Math.max(s.lid, closure));

  /* —— 耳朵抖动：偶尔单耳抖一下；落地重时两耳同抖 —— */
  s.twitchT -= dt;
  if (s.twitchT <= 0) {
    s.twitchT = i.rng.range(2.2, 6.5);
    const amp = i.rng.range(0.35, 0.7);
    const both = i.rng.chance(0.15);
    const left = both || i.rng.chance(0.5);
    if (left) s.twitchL.v += amp * TWITCH_KICK;
    if (both || !left) s.twitchR.v += amp * TWITCH_KICK;
  }
  for (let k = 0; k < i.landed.length; k++) {
    const L = i.landed[k];
    if (L.strength > 0.6) {
      const kick = 0.3 * L.strength * TWITCH_KICK;
      s.twitchL.v += kick;
      s.twitchR.v += kick;
    }
  }
  /* 夹在 ±EAR_TWITCH_MAX：单次抖动 0.35–0.7 rad，落地冲量会叠加，不夹会翻倍 */
  s.out.earTwitch[0] = clamp(springStep(s.twitchL, 0, TWITCH_OMEGA, dt), -EAR_TWITCH_MAX, EAR_TWITCH_MAX);
  s.out.earTwitch[1] = clamp(springStep(s.twitchR, 0, TWITCH_OMEGA, dt), -EAR_TWITCH_MAX, EAR_TWITCH_MAX);

  /* —— 耳朵转向：朝向兴趣点；近侧耳转得多，远侧耳转得少 —— */
  let a = 0;
  if (i.interest) {
    a = clamp(angleDiff(Math.atan2(i.interest.y - i.hy, i.interest.x - i.hx), i.face), -0.9, 0.9);
  } else {
    a = noise1(i.now * 0.21, i.seed + 61) * 0.08;
  }
  const near = a >= 0 ? 1 : 0;
  const tL = clamp(near === 0 ? a : a * 0.45, -0.9, 0.9);
  const tR = clamp(near === 1 ? a : a * 0.45, -0.9, 0.9);
  s.out.earTurn[0] = clamp(springStep(s.turnL, tL, TURN_OMEGA, dt), -1, 1);
  s.out.earTurn[1] = clamp(springStep(s.turnR, tR, TURN_OMEGA, dt), -1, 1);

  /* —— 胡须：呼吸带动的微摆 + 嗅探前倾 + 一点噪声 —— */
  s.sniff = damp(s.sniff, sniffOf(i.state), 3, dt);
  const micro = 0.22 * Math.sin(s.breathPh * TAU + 0.7) + 0.18 * noise1(i.now * 1.3, i.seed + 67);
  s.out.whisker = clamp(springStep(s.whisker, clamp(s.sniff + micro, -1, 1), WHISKER_OMEGA, dt), -1, 1);

  /* —— 脊背弓起量 —— */
  s.out.arch = clamp01(i.archCm / ARCH_FULL_CM);

  /* —— 落爪重量：落地瞬间冲高，随后回弹；肩 / 髋跟着微沉再回来 —— */
  for (let k = 0; k < i.landed.length; k++) {
    const L = i.landed[k];
    if (L.leg < 0 || L.leg > 3) continue;
    const peak = clamp(0.3 + 0.75 * L.strength, 0, 1);
    if (peak > s.paw[L.leg]) s.paw[L.leg] = peak;
    if (L.leg < 2) s.sinkF.v -= SINK_KICK * L.strength;
    else s.sinkH.v -= SINK_KICK * L.strength;
  }
  const k = Math.exp(-PAW_DECAY * dt);
  for (let j = 0; j < 4; j++) {
    s.paw[j] *= k;
    if (s.paw[j] < 1e-4) s.paw[j] = 0;
    s.out.pawWeight[j] = clamp01(s.paw[j]);
  }
  s.sinkF.x = clamp(springStep(s.sinkF, 0, SINK_OMEGA, dt), -2.4, 0.8);
  s.sinkH.x = clamp(springStep(s.sinkH, 0, SINK_OMEGA, dt), -2.4, 0.8);
}

/** 呼吸带来的躯干起伏（cm）：胸腔比腹部明显，沿脊柱有相位滞后 —— 由 index.ts 写进躯干节点 */
export function breathLift(s: SecondaryState, u: number): number {
  return Math.sin(s.breathPh * TAU - u * 0.9) * s.breathAmp * 0.45;
}
