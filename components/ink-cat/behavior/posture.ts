/**
 * 姿态表：每个状态一组目标值（单位 cm / rad），由临界阻尼弹簧平滑逼近。
 * 足端家位、脊柱高度、头与尾的基调都在这里；行为细节（咀嚼节奏、哈欠等）在 index.ts 叠加。
 *
 * 数值按新猫的解剖定（脊柱 33.2 cm、颈根高 23.2 cm、尾根高 21.6 cm、肩关节在颈根后方、
 * 髋关节在臀前）：脊柱高度是「颈根 → 尾根」两端的高度，frontFwd / hindFwd 是爪相对
 * 肩 / 髋关节的前后偏移。
 */
import { springStep, type Spring } from "./math";
import type { StateName } from "./fsm";

export interface PostureT {
  shoulderH: number;
  hipH: number;
  /** 脊柱水平投影长度系数（坐 / 蜷时变短） */
  lenK: number;
  /** 背拱（cm，正 = 向上拱） */
  arch: number;
  /** 侧向蜷曲（0..1） */
  curl: number;
  /** 身体绕脊柱轴的滚转（rad） */
  roll: number;
  /** 前爪 / 后爪相对肩 / 髋关节的前向偏移与左右半宽 */
  frontFwd: number;
  frontSide: number;
  hindFwd: number;
  hindSide: number;
  /** 前爪 / 后爪离墨面的目标高度（翻滚、抬爪时 > 0） */
  frontZ: number;
  hindZ: number;
  /** 四肢内收（0..1，窄路径） */
  stanceIn: number;
  /** 舔毛时把一只前爪抬到嘴边（0..1） */
  paw: number;
  headPitch: number;
  headRoll: number;
  /** 耳：0 竖立，1 压平，负 = 前倾警觉 */
  ear: number;
  tailPitch: number;
  tailCurlYaw: number;
  tailCurlPitch: number;
  tailSlack: number;
}

const STAND: PostureT = {
  shoulderH: 23.2,
  hipH: 21.6,
  lenK: 1,
  arch: 0.4,
  curl: 0,
  roll: 0,
  frontFwd: -3.4,
  frontSide: 3.6,
  hindFwd: -1.5,
  hindSide: 3.6,
  frontZ: 0,
  hindZ: 0,
  stanceIn: 0,
  paw: 0,
  headPitch: 0.06,
  headRoll: 0,
  ear: 0,
  tailPitch: 0.32,
  tailCurlYaw: 0.08,
  tailCurlPitch: 0.19,
  tailSlack: 0.45
};

const mk = (o: Partial<PostureT>): PostureT => ({ ...STAND, ...o });

export const POSTURES: Record<StateName, PostureT> = {
  run: mk({ arch: 0.8, headPitch: 0.02, ear: -0.2, tailPitch: 0.42, tailCurlPitch: 0.21, tailSlack: 0.35 }),
  /** 减速：步频降、尾上扬配重 */
  decel: mk({ shoulderH: 22.4, hipH: 20.6, arch: 1.2, headPitch: -0.06, ear: -0.1, tailPitch: 0.95, tailCurlPitch: 0.05, tailSlack: 0.5 }),
  /** 坐：前肢直立在肩下，后肢折在体侧，脊柱前高后低 */
  sit: mk({ shoulderH: 22.5, hipH: 5.5, lenK: 0.5, arch: 8, frontFwd: -4.2, frontSide: 3.0, hindFwd: 4.3, hindSide: 3.6, headPitch: -0.06, ear: 0.05, tailPitch: -0.16, tailCurlYaw: 0.3, tailCurlPitch: 0, tailSlack: 0.85 }),
  stand: mk({ ear: -0.1, tailPitch: 0.3 }),
  groom: mk({ shoulderH: 22.4, hipH: 11.5, lenK: 0.72, arch: 4.5, headPitch: 0.7, headRoll: 0.1, ear: 0.25, tailPitch: -0.12, tailCurlYaw: 0.16, tailSlack: 0.9 }),
  look: mk({ ear: -0.28, tailPitch: 0.2, tailSlack: 0.6 }),
  /** 趴（狮身人面式）：前胸离地、前肢直立在肩下，后肢折在体侧。
   *  骨盆坐在大腿上：尾根高 10.5 cm（不是贴地），后爪收在腹侧（半宽 4.4）而不是向外摊开 */
  lie: mk({ shoulderH: 16.0, hipH: 10.5, lenK: 0.95, arch: 1.0, frontFwd: 6.5, frontSide: 3.0, hindFwd: 4.2, hindSide: 5.4, headPitch: 0.1, ear: 0.2, tailPitch: -0.45, tailCurlYaw: 0.14, tailSlack: 0.95 }),
  sleep: mk({ shoulderH: 6.5, hipH: 6.5, lenK: 0.75, arch: 1, curl: 1, frontFwd: -8.5, frontSide: 2.2, hindFwd: 1.3, hindSide: 2.6, headPitch: 0.55, headRoll: 0.3, ear: 0.45, tailPitch: -0.1, tailCurlYaw: 0.42, tailSlack: 1 }),
  roll: mk({ shoulderH: 7.5, hipH: 7.5, lenK: 0.92, arch: 0.8, roll: 1.3, frontFwd: -0.5, frontSide: 3.6, hindFwd: -2.2, hindSide: 4.0, frontZ: 7, hindZ: 8, headPitch: 0.2, headRoll: 0.9, ear: 0.6, tailPitch: -0.1, tailCurlYaw: 0.25, tailSlack: 1 }),
  /** 伸懒腰：前肢前伸、肩低臀高、背拱起（猫的「下犬式」），尾巴翘起 */
  stretch: mk({ shoulderH: 17.0, hipH: 25.0, lenK: 1.04, arch: 3.2, frontFwd: 12.0, frontSide: 3.4, hindFwd: -4.0, hindSide: 3.8, headPitch: -0.32, ear: -0.15, tailPitch: 0.75, tailCurlPitch: 0.05, tailSlack: 0.55 }),
  chew: mk({ shoulderH: 22.6, hipH: 21.0, arch: 1.2, frontFwd: -1.0, frontSide: 3.4, headPitch: 0.72, ear: 0.3, tailPitch: 0.1, tailCurlYaw: 0.05, tailSlack: 0.6 }),
  climb: mk({ shoulderH: 22.2, hipH: 21.0, arch: 1.4, headPitch: -0.1, ear: -0.25, tailPitch: 0.55, tailSlack: 0.4 }),
  /** 沿字跑：四肢内收（stanceIn），背略拱 */
  runAlong: mk({ shoulderH: 21.8, hipH: 20.8, arch: 1.6, frontSide: 3.2, hindSide: 3.2, stanceIn: 1, headPitch: 0.22, ear: -0.2, tailPitch: 0.5, tailCurlPitch: 0.02, tailSlack: 0.3 })
};

export type PostureSprings = Record<keyof PostureT, Spring>;

const KEYS = Object.keys(STAND) as (keyof PostureT)[];

export function makeSprings(p: PostureT): PostureSprings {
  const s = {} as PostureSprings;
  for (const k of KEYS) s[k] = { x: p[k], v: 0 };
  return s;
}

export function driveSprings(s: PostureSprings, t: PostureT, omega: number, dt: number): void {
  for (const k of KEYS) springStep(s[k], t[k], omega, dt);
}

export function readSprings(s: PostureSprings, out: PostureT): void {
  for (const k of KEYS) out[k] = s[k].x;
}
