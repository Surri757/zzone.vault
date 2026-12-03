/**
 * 落墨声：全部用 WebAudio 现场合成，不引入任何外部音频服务或素材。
 *
 * 纪律：
 * - 默认静音；AudioContext 只在用户手势（点声音开关）之后创建/恢复。
 * - reduced-motion 下不响（开关本身也不出现）。
 * - 落墨声对齐「墨滴触纸」那一刻（0.29 s）；若那时声音还没打开，本轮不补播，
 *   下一次重播才会听到。
 */

let ctx: AudioContext | null = null;
let master: GainNode | null = null;

type AudioCtor = typeof AudioContext;

function ctor(): AudioCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };
  return w.AudioContext || w.webkitAudioContext || null;
}

/** 只在用户手势里调用：创建或恢复 AudioContext */
export function unlockAudio(): boolean {
  const AC = ctor();
  if (!AC) return false;
  try {
    if (!ctx) {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.5;
      master.connect(ctx.destination);
    }
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});
    return true;
  } catch {
    return false;
  }
}

export function audioReady(): boolean {
  return !!ctx && !!master && ctx.state === "running";
}

/** 一滴墨落纸：低频「噗」+ 水滴上扬的「嗒」+ 纸面接触的短噪声 + 吸墨的尾巴 */
export function playInkDrop(): boolean {
  if (!ctx || !master || ctx.state !== "running") return false;
  const c = ctx;
  const t = c.currentTime + 0.004;

  const body = c.createOscillator();
  const bodyGain = c.createGain();
  body.type = "sine";
  body.frequency.setValueAtTime(240, t);
  body.frequency.exponentialRampToValueAtTime(72, t + 0.085);
  bodyGain.gain.setValueAtTime(0.0001, t);
  bodyGain.gain.exponentialRampToValueAtTime(0.42, t + 0.006);
  bodyGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
  body.connect(bodyGain);
  bodyGain.connect(master);
  body.start(t);
  body.stop(t + 0.24);

  const plip = c.createOscillator();
  const plipGain = c.createGain();
  plip.type = "sine";
  plip.frequency.setValueAtTime(620, t + 0.004);
  plip.frequency.exponentialRampToValueAtTime(1180, t + 0.045);
  plipGain.gain.setValueAtTime(0.0001, t + 0.004);
  plipGain.gain.exponentialRampToValueAtTime(0.16, t + 0.012);
  plipGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
  plip.connect(plipGain);
  plipGain.connect(master);
  plip.start(t + 0.004);
  plip.stop(t + 0.11);

  const len = Math.floor(c.sampleRate * 0.5);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    const k = i / c.sampleRate;
    data[i] = (Math.random() * 2 - 1) * (0.7 * Math.exp(-k / 0.018) + 0.3 * Math.exp(-k / 0.12));
  }
  const noise = c.createBufferSource();
  noise.buffer = buf;
  const bp = c.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = 2600;
  bp.Q.value = 0.7;
  const noiseGain = c.createGain();
  noiseGain.gain.value = 0.2;
  noise.connect(bp);
  bp.connect(noiseGain);
  noiseGain.connect(master);
  noise.start(t);

  const soak = c.createBufferSource();
  soak.buffer = buf;
  const lp = c.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 900;
  const soakGain = c.createGain();
  soakGain.gain.value = 0.06;
  soak.connect(lp);
  lp.connect(soakGain);
  soakGain.connect(master);
  soak.start(t + 0.02);

  return true;
}
