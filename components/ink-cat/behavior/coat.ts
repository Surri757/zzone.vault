/**
 * 毛色与花纹状态：每 20–40 秒换一次（三个一起换，或只换其中一个）。
 *
 * seed / tone 是**连续变化**的数值（指数趋近目标，时间常数约 1.25 s，95% 在 3.75 s 内到位），
 * 渲染层直接读也不会突变；pattern 是离散的花纹编号，只能阶跃 —— 渲染层自己做过渡。
 * 首次进入时由时间种子决定初值。
 */
import { clamp01, damp, type Rng } from "./math";
import type { CatCoat } from "./types";

/** 花纹种数：0 纯色 / 1 虎斑 / 2 奶牛 / 3 玳瑁 / 4 重点色 */
export const COAT_PATTERNS = 5;

/** 换毛色的间隔（秒） */
export const COAT_SWAP_MIN = 20;
export const COAT_SWAP_MAX = 40;

/** seed / tone 的趋近速率（1/s） */
const COAT_EASE = 0.8;

/** 每次到点时「换什么」的概率：全换 40%，只换花纹 / 种子 / 底色各 20% */
const SHARE_ALL = 0.4;
const SHARE_PATTERN = 0.2;
const SHARE_SEED = 0.2;

export class CoatState {
  /** 对外只读视图（对象每帧复用） */
  readonly out: CatCoat;
  /** 换毛色的时刻（秒，模块自己的时钟） */
  nextAt: number;
  /** 已换过几次（验证脚本用） */
  swaps = 0;
  private toneT: number;
  private seedT: number;

  constructor(rng: Rng, now: number) {
    this.out = { pattern: rng.int(COAT_PATTERNS), seed: rng.next(), tone: rng.next() };
    this.toneT = this.out.tone;
    this.seedT = this.out.seed;
    this.nextAt = now + rng.range(COAT_SWAP_MIN, COAT_SWAP_MAX);
  }

  step(dt: number, now: number, rng: Rng): void {
    if (now >= this.nextAt) {
      this.nextAt = now + rng.range(COAT_SWAP_MIN, COAT_SWAP_MAX);
      this.swaps += 1;
      const r = rng.next();
      if (r < SHARE_ALL) {
        this.out.pattern = (this.out.pattern + 1 + rng.int(COAT_PATTERNS - 1)) % COAT_PATTERNS;
        this.seedT = rng.next();
        this.toneT = rng.next();
      } else if (r < SHARE_ALL + SHARE_PATTERN) {
        this.out.pattern = (this.out.pattern + 1 + rng.int(COAT_PATTERNS - 1)) % COAT_PATTERNS;
      } else if (r < SHARE_ALL + SHARE_PATTERN + SHARE_SEED) {
        this.seedT = rng.next();
      } else {
        this.toneT = rng.next();
      }
    }
    this.out.tone = clamp01(damp(this.out.tone, this.toneT, COAT_EASE, dt));
    this.out.seed = clamp01(damp(this.out.seed, this.seedT, COAT_EASE, dt));
  }
}
