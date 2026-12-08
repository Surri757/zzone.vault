/**
 * 弹簧尾：带延迟的弹簧链（不是正弦摆动）。
 *
 * 每一节跟随前一节的「实际」方向，各有各的临界阻尼弹簧（越靠尾尖越软），
 * 于是基部一动、尾尖滞后甩出：传播延迟来自链本身，缓动不弹来自 ζ = 1。
 * 微动（游移、尾尖抽动）用值噪声驱动，不用正弦。
 */
import { clamp, lerp, noise1, springStep, type Spring } from "./math";
import { TAIL_JOINTS } from "./metrics";

export interface TailDrive {
  /** 尾根相对身体后方的偏航（rad，正 = 朝猫的右侧） */
  yaw: number;
  /** 尾根仰角（rad，正 = 离纸向上） */
  pitch: number;
  /** 逐节附加偏航（卷曲 / 缠绕） */
  curlYaw: number;
  /** 逐节附加仰角（上翘 / 下垂） */
  curlPitch: number;
  /** 失衡补偿（rad）：尾巴甩向失衡的反方向 */
  balance: number;
  /** 甩尾驱动（rad）：专注时的尾尖抽动 */
  lash: number;
  /** 松弛度：0 僵 → 1 松 */
  slack: number;
}

export class TailChain {
  readonly yaw: Spring[] = [];
  readonly pitch: Spring[] = [];
  /** 关节位置：[x,y,z] × TAIL_JOINTS */
  readonly pos: number[] = [];
  private t = 0;

  constructor(private readonly seed: number) {
    for (let i = 0; i < TAIL_JOINTS - 1; i++) {
      this.yaw.push({ x: 0, v: 0 });
      this.pitch.push({ x: 0, v: 0 });
    }
    for (let i = 0; i < TAIL_JOINTS * 3; i++) this.pos.push(0);
  }

  update(dt: number, bx: number, by: number, bz: number, heading: number, segLen: number, d: TailDrive): void {
    this.t += dt;
    const n = TAIL_JOINTS - 1;
    let ay = 0;
    let ap = 0;
    let x = bx;
    let y = by;
    let z = bz;
    this.pos[0] = x;
    this.pos[1] = y;
    this.pos[2] = z;
    for (let i = 0; i < n; i++) {
      const k = i / (n - 1);
      const w = lerp(15, 5.5, k) * (1.25 - 0.5 * d.slack);
      const sway = noise1(this.t * 0.33 + i * 0.19, this.seed + 11) * 0.07 * (0.25 + k) * (0.4 + d.slack);
      const twitch = Math.max(0, noise1(this.t * 2.1, this.seed + 23) - 0.35) * 0.3 * k * k * d.slack;
      const ty = i === 0 ? d.yaw + d.balance + sway : this.yaw[i - 1].x + d.curlYaw + sway + twitch + d.lash * k;
      const tp = i === 0 ? d.pitch : this.pitch[i - 1].x + d.curlPitch;
      springStep(this.yaw[i], ty, w, dt);
      springStep(this.pitch[i], tp, w, dt);
      ay += this.yaw[i].x;
      ap += this.pitch[i].x;
      /* 上限放到 2.2 rad：尾巴竖起后尾尖可以越过竖直向前勾（真猫尾巴竖起时尾尖是往前弯的） */
      const el = clamp(ap, -1.2, 2.2);
      /* 正偏航 = 朝猫的右侧，所以方位角要减 */
      const az = heading + Math.PI - ay;
      const c = Math.cos(el);
      x += segLen * c * Math.cos(az);
      y += segLen * c * Math.sin(az);
      z += segLen * Math.sin(el);
      if (z < 0.3) z = 0.3; /* 不穿纸 */
      this.pos[(i + 1) * 3] = x;
      this.pos[(i + 1) * 3 + 1] = y;
      this.pos[(i + 1) * 3 + 2] = z;
    }
  }
}
