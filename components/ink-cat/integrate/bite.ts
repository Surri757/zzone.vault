/**
 * 啃痕场：阈值回退 + 重新洇出（不是擦除像素）。
 *
 * 场里存的是「阈值抬升量」bite(p) ∈ [0,1]。合成遍（surface.ts）按字墨场 inkF 与阈值比较决定字墨是否显形：
 *
 *   thr   = bite · (K + GRAIN_K · 纸纹)
 *   erase = (1 − smoothstep(thr − soft, thr + soft, inkF)) · smoothstep(gate0, gate1, inkF)
 *
 * bite 升高 → 阈值抬升 → 细笔画与笔画边缘先退（阈值回退）；bite 衰减 → 阈值回落 → 墨从边缘重新洇出。
 * 场在 CPU 上（Float32），每帧上传成一张 LUMINANCE / LINEAR 纹理；
 * 硬约束闸门与数值度量都在 CPU 上做，口径与着色器一致（纸纹项取 0；带纸纹的实测值由抓帧脚本读回像素）。
 */
export const BITE = {
  /** 场的一格 = 4 舞台 px（舞台很大时按 maxCells 自动放大） */
  cell: 4,
  maxCells: 200000,
  /** 指数衰减时间常数（秒）：与行为模块 20–40 s 的恢复 / 冷却同量级 */
  tau: 10,
  /** 线性收尾（1/s）：让场真正归零，而不是卡在 1 个量化级上 */
  eps: 0.012,
  /** 啃咬中心每秒抬升的阈值量（0.4 s 左右就能把笔画心部啃穿） */
  rate: 2.4,
  /** 嘴的啃咬半径（cm）：嘴 + 头侧摆扫过的范围。
   *  取 4.5（不是 3.0）：3.0 时单字缺口峰值只有约 10–20%，在 1440 宽的舞台上只是字母上的一个小豁口；
   *  4.5 时约 20–30%，缺口一眼可见，仍在单字 40% 的硬上限内（越界由闸门整体回滚这一戳）。 */
  radiusCm: 4.5,
  /** thr = bite · (K + GRAIN_K · 纸纹) */
  K: 1.15,
  grainK: 0.45,
  /** 阈值过渡带（越小越利落，越大越像洇） */
  soft: 0.09,
  /** inkF 低于 gate0 的地方没有墨可啃（不画纸色回填，避免盖住别的文字） */
  gate0: 0.01,
  gate1: 0.06,
  /** 硬约束：总量 ≤ 12%、单字 ≤ 40% */
  maxTotal: 0.12,
  maxChar: 0.4,
  /** 同一字两次啃咬的最小间隔（秒） */
  coolMin: 20,
  /** 闸门留 3% 余量（度量口径与视觉口径之间有半个过渡带的差） */
  margin: 0.97,
  /** 计数口径：墨量 ≥ inkSolid 的格子算「有墨」 */
  inkSolid: 0.5
} as const;

export interface BiteGlyph {
  ch: number;
  line: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 归一化墨量（1 = 笔画最粗） */
  ink: number;
  /** 每行首字：永不啃 */
  lineFirst: boolean;
}

export interface BiteGlyphMeasure {
  ch: number;
  line: number;
  lineFirst: boolean;
  ink: number;
  erased: number;
  frac: number;
  touched: number;
  touchedFrac: number;
}

export interface BiteMeasure {
  inkCells: number;
  erasedCells: number;
  /** 被啃面积占比（erase ≥ 50% 的有墨格子 / 全部有墨格子） */
  totalFrac: number;
  /** 视觉上被动过的占比（erase > 0，闸门用的更严口径） */
  touchedFrac: number;
  maxCharFrac: number;
  maxCharTouchedFrac: number;
  maxChar: number;
  /** 首字被啃的格数（硬约束：必须为 0） */
  lineFirstErased: number;
  /** 行首字被尝试啃咬的次数（应 > 0 才说明闸门真的在拦） */
  lineFirstBlocked: number;
  cooldownBlocked: number;
  capBlocked: number;
  sessions: number;
  /** 同一字两次啃咬的最小间隔（秒）；只啃过一次的字不计入 */
  minCooldown: number;
  peakTotalFrac: number;
  peakCharFrac: number;
  fieldMax: number;
  perGlyph: BiteGlyphMeasure[];
}

export class BiteField {
  readonly w: number;
  readonly h: number;
  readonly cell: number;
  readonly glyphs: BiteGlyph[];
  readonly f: Float32Array;
  /** 每格墨量（0..1，格内平均） */
  readonly ink: Float32Array;
  readonly inkCells: number;
  private readonly cellsOf: number[][];
  /** 每格属于哪个字（-1 = 不在任何字的包围盒里） */
  private readonly owner: Int16Array;
  private readonly inkOf: number[];
  private readonly erased: number[];
  private readonly touched: number[];
  private readonly nextOk: number[];
  private readonly lastStamp: number[];
  private totalErased = 0;
  private totalTouched = 0;
  private active = false;
  private dirty = true;
  private peakTotal = 0;
  private peakChar = 0;
  private sessions = 0;
  private minCooldown = Infinity;
  private curGlyph = -1;
  lineFirstBlocked = 0;
  cooldownBlocked = 0;
  capBlocked = 0;

  constructor(stage: { w: number; h: number }, glyphs: BiteGlyph[], inkField: { w: number; h: number; data: Uint8Array }) {
    this.glyphs = glyphs;
    const cell = Math.max(BITE.cell, Math.ceil(Math.sqrt((stage.w * stage.h) / BITE.maxCells)));
    this.cell = cell;
    this.w = Math.max(1, Math.ceil(stage.w / cell));
    this.h = Math.max(1, Math.ceil(stage.h / cell));
    const n = this.w * this.h;
    this.f = new Float32Array(n);
    this.ink = new Float32Array(n);
    this.cellsOf = glyphs.map(() => []);
    this.inkOf = glyphs.map(() => 0);
    this.erased = glyphs.map(() => 0);
    this.touched = glyphs.map(() => 0);
    this.nextOk = glyphs.map(() => -Infinity);
    this.lastStamp = glyphs.map(() => -Infinity);
    const owner = new Int16Array(n).fill(-1);
    for (let j = 0; j < this.h; j++) {
      for (let i = 0; i < this.w; i++) {
        const c = j * this.w + i;
        let sum = 0;
        let cnt = 0;
        for (let y = j * cell; y < (j + 1) * cell; y++) {
          for (let x = i * cell; x < (i + 1) * cell; x++) {
            if (x < inkField.w && y < inkField.h) sum += inkField.data[y * inkField.w + x];
            cnt++;
          }
        }
        this.ink[c] = cnt ? sum / (cnt * 255) : 0;
        const px = (i + 0.5) * cell;
        const py = (j + 0.5) * cell;
        for (let g = 0; g < glyphs.length; g++) {
          const r = glyphs[g];
          if (px >= r.x - cell * 0.5 && px <= r.x + r.w + cell * 0.5 && py >= r.y - cell * 0.5 && py <= r.y + r.h + cell * 0.5) {
            owner[c] = g;
            this.cellsOf[g].push(c);
            break;
          }
        }
      }
    }
    /* 每格只属于一个字：有墨的格子按 owner 计入该字 */
    this.owner = owner;
    let inkCells = 0;
    for (let g = 0; g < glyphs.length; g++) {
      let k = 0;
      for (const c of this.cellsOf[g]) if (this.ink[c] >= BITE.inkSolid) k++;
      this.inkOf[g] = k;
      inkCells += k;
    }
    this.inkCells = inkCells;
  }

  /** 嘴下的字（没有就 -1） */
  glyphAt(x: number, y: number): number {
    for (let g = 0; g < this.glyphs.length; g++) {
      const r = this.glyphs[g];
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return g;
    }
    return -1;
  }

  private recount(g: number): void {
    let e = 0;
    let t = 0;
    const cells = this.cellsOf[g];
    for (let k = 0; k < cells.length; k++) {
      const c = cells[k];
      const ink = this.ink[c];
      if (ink < BITE.inkSolid) continue;
      const thr = this.f[c] * BITE.K;
      if (ink < thr) e++;
      if (ink < thr + BITE.soft) t++;
    }
    this.totalErased += e - this.erased[g];
    this.totalTouched += t - this.touched[g];
    this.erased[g] = e;
    this.touched[g] = t;
  }

  /**
   * 在 (x, y) 以半径 r 抬升阈值。硬约束闸门都在这里：
   * 每行首字不啃、同一字冷却、单字 ≤ 40%、总量 ≤ 12%（超出就整体回滚这一戳）。
   */
  stamp(x: number, y: number, r: number, amount: number, now: number): boolean {
    const g = this.glyphAt(x, y);
    if (g < 0) return false;
    if (this.glyphs[g].lineFirst) {
      this.lineFirstBlocked++;
      return false;
    }
    if (now < this.nextOk[g]) {
      this.cooldownBlocked++;
      return false;
    }
    const cells = this.cellsOf[g];
    const cx = x / this.cell;
    const cy = y / this.cell;
    const rr = Math.max(0.6, r / this.cell);
    const i0 = Math.max(0, Math.floor(cx - rr));
    const i1 = Math.min(this.w - 1, Math.ceil(cx + rr));
    const j0 = Math.max(0, Math.floor(cy - rr));
    const j1 = Math.min(this.h - 1, Math.ceil(cy + rr));
    const hit: number[] = [];
    const old: number[] = [];
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const c = j * this.w + i;
        if (this.owner[c] !== g) continue;
        const d = Math.hypot(i + 0.5 - cx, j + 0.5 - cy) / rr;
        if (d >= 1) continue;
        const k = (1 - d * d) * (1 - d * d);
        hit.push(c);
        old.push(this.f[c]);
        this.f[c] = Math.min(1, this.f[c] + amount * k);
      }
    }
    if (!hit.length) return false;
    const e0 = this.erased[g];
    const t0 = this.touched[g];
    const te0 = this.totalErased;
    const tt0 = this.totalTouched;
    this.recount(g);
    const charOk = this.inkOf[g] > 0 && this.touched[g] / this.inkOf[g] <= BITE.maxChar * BITE.margin;
    const totalOk = this.inkCells > 0 && this.totalTouched / this.inkCells <= BITE.maxTotal * BITE.margin;
    if (!charOk || !totalOk) {
      for (let k = 0; k < hit.length; k++) this.f[hit[k]] = old[k];
      this.erased[g] = e0;
      this.touched[g] = t0;
      this.totalErased = te0;
      this.totalTouched = tt0;
      this.capBlocked++;
      return false;
    }
    if (this.curGlyph !== g) {
      if (this.curGlyph >= 0) this.endSession(now);
      const gap = now - this.lastStamp[g];
      if (this.lastStamp[g] > -Infinity && gap < this.minCooldown) this.minCooldown = gap;
      this.curGlyph = g;
      this.sessions++;
    }
    this.lastStamp[g] = now;
    this.active = true;
    this.dirty = true;
    const tf = this.totalErased / Math.max(1, this.inkCells);
    if (tf > this.peakTotal) this.peakTotal = tf;
    const cf = this.inkOf[g] > 0 ? this.erased[g] / this.inkOf[g] : 0;
    if (cf > this.peakChar) this.peakChar = cf;
    return true;
  }

  /** 一次啃咬结束：给这个字上冷却 */
  endSession(now: number): void {
    if (this.curGlyph < 0) return;
    this.nextOk[this.curGlyph] = now + BITE.coolMin;
    this.curGlyph = -1;
  }

  /** 与帧率无关的衰减：指数项管形状，线性项管收尾（真正归零） */
  decay(dt: number): void {
    if (!this.active || !(dt > 0)) return;
    const k = Math.exp(-dt / BITE.tau);
    const cut = BITE.eps * dt;
    let any = false;
    const f = this.f;
    for (let i = 0; i < f.length; i++) {
      const v = f[i];
      if (v <= 0) continue;
      const nv = v * k - cut;
      if (nv > 0) {
        f[i] = nv;
        any = true;
      } else f[i] = 0;
    }
    this.active = any;
    this.dirty = true;
    for (let g = 0; g < this.glyphs.length; g++) if (this.erased[g] > 0 || this.touched[g] > 0 || this.inkOf[g] > 0) this.recount(g);
    const tf = this.totalErased / Math.max(1, this.inkCells);
    if (tf > this.peakTotal) this.peakTotal = tf;
  }

  /** 场里还有非零值（决定要不要每帧上传纹理） */
  get isActive(): boolean {
    return this.active;
  }

  get isDirty(): boolean {
    return this.dirty;
  }

  /** 上传用：把场写成 8 位亮度字节 */
  toBytes(out: Uint8Array): Uint8Array {
    const f = this.f;
    for (let i = 0; i < f.length; i++) out[i] = Math.round(f[i] * 255);
    this.dirty = false;
    return out;
  }

  measure(): BiteMeasure {
    let maxChar = -1;
    let maxCharFrac = 0;
    let maxCharTouchedFrac = 0;
    let lineFirstErased = 0;
    let fieldMax = 0;
    const perGlyph: BiteGlyphMeasure[] = [];
    for (let g = 0; g < this.glyphs.length; g++) {
      const frac = this.inkOf[g] > 0 ? this.erased[g] / this.inkOf[g] : 0;
      const tfrac = this.inkOf[g] > 0 ? this.touched[g] / this.inkOf[g] : 0;
      if (frac > maxCharFrac) {
        maxCharFrac = frac;
        maxChar = g;
      }
      if (tfrac > maxCharTouchedFrac) maxCharTouchedFrac = tfrac;
      if (this.glyphs[g].lineFirst) lineFirstErased += this.erased[g] + this.touched[g];
      perGlyph.push({
        ch: this.glyphs[g].ch,
        line: this.glyphs[g].line,
        lineFirst: this.glyphs[g].lineFirst,
        ink: this.inkOf[g],
        erased: this.erased[g],
        frac,
        touched: this.touched[g],
        touchedFrac: tfrac
      });
    }
    for (let i = 0; i < this.f.length; i++) if (this.f[i] > fieldMax) fieldMax = this.f[i];
    return {
      inkCells: this.inkCells,
      erasedCells: this.totalErased,
      totalFrac: this.inkCells ? this.totalErased / this.inkCells : 0,
      touchedFrac: this.inkCells ? this.totalTouched / this.inkCells : 0,
      maxCharFrac,
      maxCharTouchedFrac,
      maxChar,
      lineFirstErased,
      lineFirstBlocked: this.lineFirstBlocked,
      cooldownBlocked: this.cooldownBlocked,
      capBlocked: this.capBlocked,
      sessions: this.sessions,
      minCooldown: this.minCooldown,
      peakTotalFrac: this.peakTotal,
      peakCharFrac: this.peakChar,
      fieldMax,
      perGlyph
    };
  }
}
