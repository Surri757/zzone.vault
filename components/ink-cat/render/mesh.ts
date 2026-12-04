/**
 * 「墨」封面活猫 —— 程序化网格与蒙皮（无外部模型 / 贴图）。
 *
 * 网格 = 若干「放样管」（一圈圈椭圆截面连成的管）+ 耳（三角锥）+ 眼 / 瞳 / 鼻 / 口（贴在头上的小片）。
 * 约 760 个三角形。每帧由骨架直接算出全部顶点（CPU 蒙皮，500 余个顶点，开销可忽略）。
 *
 * 顶点 9 个 float：位置 (x, y, h)、法线 (x, y, h)、辅助 (部位编号, 线宽权重, 墨色偏置)。
 * 墨色偏置 = 这块该有多浓：背深腹浅、关节积墨（背 0.1 左右 → 腹 / 吻 / 爪 0.65 左右）。
 */
import { CAT_RIG, add, cross, dot, lerp, mul, sub, unit, type Skeleton, type V3 } from "./rig";

export const STRIDE = 9;
const TAU = Math.PI * 2;

/**
 * 部位编号：轮廓线在编号不同的部位交界处起笔。
 * 躯干、颈、头、吻同号（0）：颈根与下颌不留线，头挡住身体时靠深度线起笔。
 */
export const ID = {
  body: 0,
  head: 0,
  legFL: 2,
  legFR: 3,
  legHL: 4,
  legHR: 5,
  earL: 6,
  earR: 7,
  tail: 8,
  eyeL: 10,
  eyeR: 11,
  pupil: 12,
  mouth: 13
} as const;

interface Ring {
  start: number;
  seg: number;
}

class Builder {
  n = 0;
  aux: number[] = [];
  idx: number[] = [];
  v = (id: number, lw: number, tb: number): number => {
    this.aux.push(id, lw, tb);
    return this.n++;
  };
  ring = (seg: number, id: number, lw: number, tb: number | ((sa: number) => number)): Ring => {
    const start = this.n;
    for (let k = 0; k < seg; k++) {
      const sa = Math.sin((TAU * (k + 0.5)) / seg);
      this.v(id, lw, typeof tb === "function" ? tb(sa) : tb);
    }
    return { start, seg };
  };
  loft = (a: Ring, b: Ring): void => {
    for (let k = 0; k < a.seg; k++) {
      const k1 = (k + 1) % a.seg;
      this.idx.push(a.start + k, a.start + k1, b.start + k1, a.start + k, b.start + k1, b.start + k);
    }
  };
  fan = (c: number, r: Ring): void => {
    for (let k = 0; k < r.seg; k++) this.idx.push(c, r.start + k, r.start + (k + 1) % r.seg);
  };
  tri = (a: number, b: number, c: number): void => {
    this.idx.push(a, b, c);
  };
}

export interface CatMesh {
  vertexCount: number;
  indexCount: number;
  indices: Uint16Array;
  /** 每帧调用：把骨架姿态写进 out（STRIDE × vertexCount） */
  skin(sk: Skeleton, out: Float32Array): void;
}

/**
 * 头部沿前向轴的截面（u = -1 后脑 … 0.99 鼻梁）：左右半宽 / 上半高 / 下半高。
 * 猫头要圆而宽、吻要短：最宽处在脸颊（u ≈ 0.05），脸是一块钝的正面，眼与吻都落在正面上。
 */
const HU = [-1, -0.72, -0.36, 0.05, 0.42, 0.72, 0.95, 0.99];
const HL = [5.8, 10.3, 11.5, 11.9, 11.5, 10.1, 7.4, 5.6];
const HUP = [4.9, 8.5, 9.4, 9.6, 9.4, 8.1, 5.8, 4.5];
const HDN = [4.5, 7.6, 8.3, 8.5, 8.3, 7.6, 5.6, 4.2];

/** 上吻部 3 圈：[前向位置, 左右半宽, 上半高, 下半高]；中心在头心下方 MZ_DROP */
const MZ: number[][] = [
  [8.2, 7.6, 4.6, 4.6],
  [11.4, 6.6, 4, 4.2],
  [14.2, 5, 3, 3.2]
];
const MZ_DROP = 4.2;

function sample(tab: number[], u: number): number {
  if (u <= HU[0]) return tab[0];
  for (let i = 0; i < HU.length - 1; i++) {
    if (u <= HU[i + 1]) return lerp(tab[i], tab[i + 1], (u - HU[i]) / (HU[i + 1] - HU[i]));
  }
  return tab[tab.length - 1];
}

/** 胡须：每侧 3 根（细、短、几根即可）—— [上翘, 长度] */
const WHISKERS: number[][] = [
  [0.2, 11],
  [-0.02, 13],
  [-0.24, 10.5]
];

export interface Whisker {
  root: V3;
  tip: V3;
}

/** 胡须的根 / 尖（舞台坐标 + 离纸高度）。渲染端在合成遍里画成细墨线，不占网格 */
export function whiskerAnchors(sk: Skeleton): Whisker[] {
  const s = sk.scale;
  const hc = sk.headC;
  const out: Whisker[] = [];
  for (let side = -1; side <= 1; side += 2) {
    for (const [dy, len] of WHISKERS) {
      const root = add(
        add(hc, mul(sk.hf, 10.6 * s)),
        add(mul(sk.hs, side * 5.6 * s), mul(sk.hu, (-MZ_DROP + 0.5) * s))
      );
      const dir = unit(add(add(mul(sk.hs, side * 0.94), mul(sk.hu, dy)), mul(sk.hf, -0.2)));
      out.push({ root, tip: add(root, mul(dir, len * s)) });
    }
  }
  return out;
}

export function createCatMesh(): CatMesh {
  const b = new Builder();

  /* —— 躯干：10 圈（两端各两圈收口，臀部更圆）+ 2 个封盖中心 —— */
  const TS = 12;
  const torso: Ring[] = [];
  for (let i = 0; i < 10; i++) torso.push(b.ring(TS, ID.body, 1, (sa) => (i === 0 ? -0.06 : 0.36) - 0.42 * sa));
  const torsoCapA = b.v(ID.body, 1, -0.04);
  const torsoCapB = b.v(ID.body, 1, 0.3);
  for (let i = 0; i < 9; i++) b.loft(torso[i], torso[i + 1]);
  b.fan(torsoCapA, torso[0]);
  b.fan(torsoCapB, torso[9]);

  /* —— 颈：3 圈，与躯干同号 —— */
  const neck: Ring[] = [];
  for (let i = 0; i < 3; i++) neck.push(b.ring(8, ID.body, 0.9, (sa) => 0.38 - 0.2 * sa));
  b.loft(neck[0], neck[1]);
  b.loft(neck[1], neck[2]);

  /* —— 头：8 圈 + 2 个封盖中心 —— */
  const HS = 14;
  const head: Ring[] = [];
  for (let i = 0; i < 8; i++) head.push(b.ring(HS, ID.head, 0.9, (sa) => 0.46 - 0.3 * sa));
  const headCapA = b.v(ID.head, 0.9, 0.2);
  const headCapB = b.v(ID.head, 0.9, 0.56);
  for (let i = 0; i < 7; i++) b.loft(head[i], head[i + 1]);
  b.fan(headCapA, head[0]);
  b.fan(headCapB, head[7]);

  /* —— 上吻部 3 圈 + 封盖；下颌 2 圈 + 封盖（jaw > 0 时绕颌关节向下转） —— */
  const muzzle: Ring[] = [];
  for (let i = 0; i < 3; i++) muzzle.push(b.ring(8, ID.head, 0.45, (sa) => (sa >= 0 ? 0.64 : 0.52)));
  const muzzleCap = b.v(ID.head, 0.5, 0.62);
  b.loft(muzzle[0], muzzle[1]);
  b.loft(muzzle[1], muzzle[2]);
  b.fan(muzzleCap, muzzle[2]);
  const jaw: Ring[] = [];
  for (let i = 0; i < 2; i++) jaw.push(b.ring(8, ID.head, 0.4, 0.6));
  const jawCap = b.v(ID.head, 0.5, 0.58);
  b.loft(jaw[0], jaw[1]);
  b.fan(jawCap, jaw[1]);
  /* 口腔：上下颌之间的一片浓墨，闭口时面积为 0；鼻：吻端的一笔浓墨 */
  const mouth: number[] = [];
  for (let i = 0; i < 4; i++) mouth.push(b.v(ID.mouth, 0.3, 0));
  b.tri(mouth[0], mouth[1], mouth[3]);
  b.tri(mouth[0], mouth[3], mouth[2]);
  const nose: number[] = [];
  for (let i = 0; i < 3; i++) nose.push(b.v(ID.mouth, 0.3, 0));
  b.tri(nose[0], nose[1], nose[2]);

  /* —— 耳：4 个底点 + 1 个尖 = 2 × 4 面（三角、基部宽、矮）——
     耳朵与头同号：斜俯视下近侧耳朵落在脸的中间，若单独编号会被描出一圈粗墨线，
     读成一只黑框大眼（盲测里「脸像熊 / 独眼」的来源）。耳朵靠墨色比头顶略浓来区分。 */
  const ears: number[][] = [];
  for (let i = 0; i < 2; i++) {
    const id = ID.head;
    /* 耳窝（朝前的那一面）墨浓，耳背略淡 */
    /* 耳朵整体只比头顶略浓：斜俯视下近侧耳朵必然落在脸的轮廓之内，墨色一重就成了脸上的一块黑斑 */
    const e = [b.v(id, 0.7, 0.26), b.v(id, 0.7, 0.26), b.v(id, 0.7, 0.3), b.v(id, 0.7, 0.3), b.v(id, 0.7, 0.28)];
    b.tri(e[0], e[1], e[4]);
    b.tri(e[1], e[2], e[4]);
    b.tri(e[2], e[3], e[4]);
    b.tri(e[3], e[0], e[4]);
    ears.push(e);
  }

  /* —— 眼（青玉，去掉抢眼的金）与瞳 = 2 × (6 + 4) 面 —— */
  const eyes: { c: number; ring: Ring }[] = [];
  const pupils: { c: number; ring: Ring }[] = [];
  for (let i = 0; i < 2; i++) {
    const id = i === 0 ? ID.eyeL : ID.eyeR;
    const c = b.v(id, 0.28, 0.5);
    const ring = b.ring(8, id, 0.28, 0.5);
    b.fan(c, ring);
    eyes.push({ c, ring });
    const pc = b.v(ID.pupil, 0.3, 0);
    const pr = b.ring(6, ID.pupil, 0.3, 0);
    b.fan(pc, pr);
    pupils.push({ c: pc, ring: pr });
  }

  /* —— 四条腿：前腿 4 圈，后腿 5 圈（膝部倒角）—— */
  const LS = 8;
  const legs: { rings: Ring[]; cap: number }[] = [];
  for (let i = 0; i < 4; i++) {
    const id = [ID.legFL, ID.legFR, ID.legHL, ID.legHR][i];
    /* 关节处积墨：越靠上越浓，爪最淡 */
    const tb = i < 2 ? [0.18, 0.32, 0.5, 0.66] : [0.14, 0.24, 0.36, 0.5, 0.66];
    const lw = i < 2 ? [0.85, 0.85, 0.7, 0.4] : [0.85, 0.85, 0.85, 0.7, 0.4];
    const rings = tb.map((t, k) => b.ring(LS, id, lw[k], t));
    const cap = b.v(id, 0.4, 0.62);
    for (let k = 0; k < rings.length - 1; k++) b.loft(rings[k], rings[k + 1]);
    b.fan(cap, rings[rings.length - 1]);
    legs.push({ rings, cap });
  }

  /* —— 尾巴：7 圈 + 1 圈圆钝的尾尖 + 封盖 —— */
  const QS = 8;
  const tail: Ring[] = [];
  for (let i = 0; i < 8; i++) tail.push(b.ring(QS, ID.tail, lerp(0.95, 0.45, i / 7), i === 7 ? 0.12 : 0.26 - 0.06 * Math.sin((i / 6) * Math.PI)));
  const tailCap = b.v(ID.tail, 0.45, 0.18);
  for (let i = 0; i < 7; i++) b.loft(tail[i], tail[i + 1]);
  b.fan(tailCap, tail[7]);

  const vertexCount = b.n;
  const indexCount = b.idx.length;
  const indices = new Uint16Array(b.idx);
  const aux = new Float32Array(b.aux);
  const pos = new Float32Array(vertexCount * 3);
  const ref = new Float32Array(vertexCount * 3);
  const nrm = new Float32Array(vertexCount * 3);

  const put = (i: number, p: V3, r: V3): void => {
    const o = i * 3;
    pos[o] = p[0];
    pos[o + 1] = p[1];
    pos[o + 2] = p[2];
    ref[o] = r[0];
    ref[o + 1] = r[1];
    ref[o + 2] = r[2];
  };
  /* 一圈椭圆截面：a = 左右轴，bb = 上下轴；上半用 rbUp，下半用 rbDown */
  const putRing = (r: Ring, c: V3, a: V3, bb: V3, ra: number, rbUp: number, rbDown: number): void => {
    for (let k = 0; k < r.seg; k++) {
      const ang = (TAU * (k + 0.5)) / r.seg;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const rb = sa >= 0 ? rbUp : rbDown;
      put(r.start + k, [
        c[0] + a[0] * ra * ca + bb[0] * rb * sa,
        c[1] + a[1] * ra * ca + bb[1] * rb * sa,
        c[2] + a[2] * ra * ca + bb[2] * rb * sa
      ], c);
    }
  };

  const skin = (sk: Skeleton, out: Float32Array): void => {
    const s = sk.scale;
    const R = CAT_RIG;

    /* 躯干：节点线 = 背线，截面中心挂在节点线下方（背顶高出 backLine）；蜷睡时毛更蓬 */
    const g = sk.girth * (1 - 0.06 * sk.curl);
    const hang = (i: number): number => (R.trunkUp[i] - R.backLine) * g * s;
    /* 端坐时臀腿加宽、胸收窄：梨形轮廓是坐姿猫的标志 */
    const sitK = Math.min(1, sk.sit);
    const ruK = (i: number): number => 1 + (i < 2 ? 0.26 : i < 4 ? 0.08 : -0.08) * sitK;
    const tc = (i: number): V3 => sub(sk.nodes[i], mul(sk.up[i], hang(i)));
    const endA = sub(sk.nodes[0], mul(sk.tan[0], 3.4 * s));
    const endA2 = sub(sk.nodes[0], mul(sk.tan[0], 1.8 * s));
    const endB2 = add(sk.nodes[5], mul(sk.tan[5], 1 * s));
    const endB = add(sk.nodes[5], mul(sk.tan[5], 2 * s));
    const cA = sub(endA, mul(sk.up[0], hang(0) * 0.62));
    const cA2 = sub(endA2, mul(sk.up[0], hang(0) * 0.9));
    putRing(torso[0], cA, sk.side[0], sk.up[0], R.trunkRu[0] * 0.5 * g * s, R.trunkUp[0] * 0.5 * g * s, R.trunkDown[0] * 0.5 * g * s);
    putRing(torso[1], cA2, sk.side[0], sk.up[0], R.trunkRu[0] * 0.84 * g * s, R.trunkUp[0] * 0.84 * g * s, R.trunkDown[0] * 0.84 * g * s);
    for (let i = 0; i < 6; i++) {
      putRing(torso[i + 2], tc(i), sk.side[i], sk.up[i], R.trunkRu[i] * g * ruK(i) * s, R.trunkUp[i] * g * s, R.trunkDown[i] * g * s);
    }
    const cB2 = sub(endB2, mul(sk.up[5], hang(5) * 0.9));
    const cB = sub(endB, mul(sk.up[5], hang(5) * 0.72));
    putRing(torso[8], cB2, sk.side[5], sk.up[5], R.trunkRu[5] * 0.84 * g * s, R.trunkUp[5] * 0.84 * g * s, R.trunkDown[5] * 0.84 * g * s);
    putRing(torso[9], cB, sk.side[5], sk.up[5], R.trunkRu[5] * 0.6 * g * s, R.trunkUp[5] * 0.6 * g * s, R.trunkDown[5] * 0.6 * g * s);
    put(torsoCapA, cA, add(cA, sk.tan[0]));
    put(torsoCapB, cB, sub(cB, sk.tan[5]));

    /* 颈：同样挂在颈线下方，颈根与躯干之间不留「项圈」 */
    const npt = [
      sub(sk.nodes[5], mul(sk.tan[5], 3 * s)),
      add(sk.nodes[5], mul(sk.neckDir, R.neck * 0.55 * s)),
      sk.neckEnd
    ];
    /* 颈要明显比胸和头细：斜俯视下截面会被「侧宽 + 0.7×高」放大，颈粗接近头粗时就读不出脖子 */
    const nrad = [11, 6.2, 6.6];
    for (let k = 0; k < 3; k++) {
      const r = nrad[k] * s;
      /* 颈顶比背顶低一截：背 → 颈 → 头之间因此有一个看得见的凹陷（猫的颈是「沉」下去的） */
      putRing(neck[k], sub(npt[k], mul(sk.neckUp, (nrad[k] - R.neckTop) * s)), sk.neckSide, sk.neckUp, r, r, r);
    }

    /* 头 */
    const Lh = R.headLen * s;
    const hc = sk.headC;
    for (let i = 0; i < 8; i++) {
      putRing(head[i], add(hc, mul(sk.hf, HU[i] * Lh)), sk.hs, sk.hu, HL[i] * s, HUP[i] * s, HDN[i] * s);
    }
    put(headCapA, add(hc, mul(sk.hf, HU[0] * Lh)), add(hc, mul(sk.hf, (HU[0] + 0.1) * Lh)));
    put(headCapB, add(hc, mul(sk.hf, HU[7] * Lh)), add(hc, mul(sk.hf, (HU[7] - 0.1) * Lh)));

    /* 上吻部（短而宽的吻） */
    const mz = (f: number, drop: number): V3 => add(add(hc, mul(sk.hf, f * s)), mul(sk.hu, -drop * s));
    for (let i = 0; i < 3; i++) {
      putRing(muzzle[i], mz(MZ[i][0], MZ_DROP), sk.hs, sk.hu, MZ[i][1] * s, MZ[i][2] * s, MZ[i][3] * s);
    }
    put(muzzleCap, mz(MZ[2][0], MZ_DROP), mz(MZ[2][0] - 1, MZ_DROP));
    /* 鼻：吻端上方的一小笔 */
    const ns = mul(sk.hs, 1.5 * s);
    put(nose[0], mz(MZ[2][0] + 0.5, MZ_DROP - 2.2), hc);
    put(nose[1], sub(mz(MZ[2][0] - 1.4, MZ_DROP - 3.6), ns), hc);
    put(nose[2], add(mz(MZ[2][0] - 1.4, MZ_DROP - 3.6), ns), hc);

    /* 下颌：绕颌关节（头前下方）在 头前向-头上 平面内向下转 */
    const hinge = mz(5, 5.2);
    const jawA = sk.jaw;
    const rot = (p: V3): V3 => {
      const r = sub(p, hinge);
      const rf = dot(r, sk.hf);
      const ru = dot(r, sk.hu);
      const cf = rf * Math.cos(jawA) + ru * Math.sin(jawA);
      const cu = -rf * Math.sin(jawA) + ru * Math.cos(jawA);
      return add(add(hinge, mul(sk.hf, cf)), mul(sk.hu, cu));
    };
    const jw = (f: number, drop: number): V3 => rot(mz(f, drop));
    putRing(jaw[0], jw(8.2, 6.4), sk.hs, sk.hu, 6.2 * s, 1.5 * s, 3 * s);
    putRing(jaw[1], jw(11.6, 6.4), sk.hs, sk.hu, 4.8 * s, 1.2 * s, 2.4 * s);
    put(jawCap, jw(11.6, 6.4), jw(10.6, 6.4));
    /* 口腔：上颌底缘两点 + 下颌顶缘两点 */
    const ms = mul(sk.hs, 3.4 * s);
    put(mouth[0], sub(mz(10.8, 5.8), ms), hc);
    put(mouth[1], add(mz(10.8, 5.8), ms), hc);
    put(mouth[2], sub(jw(11.2, 5.2), ms), hc);
    put(mouth[3], add(jw(11.2, 5.2), ms), hc);

    /* 耳：正面是耳窝（墨浓），背面略淡；基部宽、矮，间距适中（不是狐狸的大尖耳） */
    for (let i = 0; i < 2; i++) {
      const sg = i === 0 ? -1 : 1;
      const e = ears[i];
      /* 耳朵基本竖直：斜俯视下耳尖若往外倒，横向偏移会把耳尖压回脸的中间，耳就成了一根竖条 */
      const tilt = 0.06 + Math.max(-0.2, Math.min(1.2, sk.ears[i])) * 1.25;
      const out = add(mul(sk.hs, sg * 0.75), mul(sk.hf, -0.65));
      const up = unit(add(mul(sk.hu, Math.cos(tilt)), mul(out, Math.sin(tilt))));
      const nf = unit(sub(sk.hf, mul(up, dot(sk.hf, up))));
      const wd = cross(up, nf);
      /* 猫耳：基部宽、间距开、尖不锐（鼬 / 狐的耳朵小而尖、挤在头顶）。
         四个基点放在头内同一高度上（不贴头面）：基点若贴着曲面，外侧基点会落到头的侧下方，
         斜俯视下耳的底边在屏幕上被拉成一条竖线，耳就读成一根竖条 / 一块黑框。 */
      const on = (l: number, f: number): V3 =>
        add(add(hc, mul(sk.hs, sg * l * s)), add(mul(sk.hf, f * s), mul(sk.hu, 5.2 * s)));
      const b0 = on(4.4, 2.6);
      const b1 = on(9.8, 2.2);
      const b2 = on(9.4, -2.6);
      const b3 = on(4.6, -2.8);
      const base = mul(add(add(b0, b1), add(b2, b3)), 0.25);
      put(e[0], b0, hc);
      put(e[1], b1, hc);
      put(e[2], b2, hc);
      put(e[3], b3, hc);
      put(e[4], add(base, mul(up, 12.5 * s)), hc);
    }

    /* 眼与瞳：按（左右, 上下）在头部正面上二分出曲面点，眼因此朝前、间距适中；端坐时眯起来 */
    const surf = (l: number, uu: number): V3 => {
      let lo = 0;
      let hi = HU[HU.length - 1];
      for (let k = 0; k < 16; k++) {
        const mid = (lo + hi) / 2;
        const hl = sample(HL, mid);
        const hu = sample(uu >= 0 ? HUP : HDN, mid);
        if ((l * l) / (hl * hl) + (uu * uu) / (hu * hu) <= 1) lo = mid;
        else hi = mid;
      }
      return add(add(hc, mul(sk.hf, lo * Lh)), add(mul(sk.hs, l), mul(sk.hu, uu)));
    };
    const squint = 1 - 0.42 * Math.min(1, sk.sit);
    for (let i = 0; i < 2; i++) {
      const sg = i === 0 ? -1 : 1;
      /* 眼放在脸的前侧（而不是正前）：斜俯视的侧视里，正前的眼盘被压成一条看不见的缝 */
      const l = sg * 8.2 * s;
      const uu = 2.6 * s;
      const p0 = surf(l, uu);
      const pa = sub(surf(l + 0.7 * s, uu), surf(l - 0.7 * s, uu));
      const pu = sub(surf(l, uu + 0.7 * s), surf(l, uu - 0.7 * s));
      let n = unit(cross(pa, pu));
      if (dot(n, sub(p0, hc)) < 0) n = mul(n, -1);
      const e1 = unit(pa);
      const e2 = unit(cross(n, e1));
      const eye = eyes[i];
      const ec = add(p0, mul(n, 0.5 * s));
      put(eye.c, ec, hc);
      for (let k = 0; k < eye.ring.seg; k++) {
        const t = (TAU * k) / eye.ring.seg;
        put(eye.ring.start + k, add(ec, add(mul(e1, 2.3 * s * Math.cos(t)), mul(e2, 1.45 * s * squint * Math.sin(t)))), hc);
      }
      const pupil = pupils[i];
      const pc = add(p0, mul(n, 0.95 * s));
      put(pupil.c, pc, hc);
      for (let k = 0; k < pupil.ring.seg; k++) {
        const t = (TAU * k) / pupil.ring.seg;
        put(pupil.ring.start + k, add(pc, add(mul(e1, 0.6 * s * Math.cos(t)), mul(e2, 1.1 * s * squint * Math.sin(t)))), hc);
      }
    }

    /* 腿：前腿 关节 / 肘 / 腕 / 爪；后腿 关节 / 膝前 / 膝后 / 飞节 / 爪（膝部两圈倒角，转折不生硬） */
    for (let i = 0; i < 4; i++) {
      const L = sk.legs[i];
      const leg = legs[i];
      const pts = L.front
        ? [L.joint, L.knee, L.ankle, L.paw]
        : [
            L.joint,
            add(L.knee, mul(unit(sub(L.joint, L.knee)), 4 * s)),
            add(L.knee, mul(unit(sub(L.ankle, L.knee)), 4 * s)),
            L.ankle,
            L.paw
          ];
      /* 上粗下细：肩 / 大腿有肉，腕 / 飞节收细，爪圆 */
      const rad = L.front
        ? [[6.4, 7.4], [5.4, 6], [4.8, 5.1], [5.8, 4.6]]
        : [[8, 10.4], [6.4, 8], [5.4, 6.2], [4.8, 5.1], [5.8, 4.6]];
      const n = pts.length;
      const lrBase = 1 - 0.25 * sk.curl; /* 蜷睡时四肢收在身下，收细一点别戳出来 */
      let last = L.side;
      for (let k = 0; k < n; k++) {
        const t = unit(k === 0 ? sub(pts[1], pts[0]) : k === n - 1 ? sub(pts[n - 1], pts[n - 2]) : sub(pts[k + 1], pts[k - 1]));
        let bb = cross(t, L.side);
        if (Math.abs(dot(bb, bb) - 1) > 1e-6) bb = cross(t, last);
        bb = unit(bb);
        /* 端坐时后腿大腿鼓成臀腿 */
        const lr = lrBase * (!L.front && k === 0 ? 1 + 0.3 * sitK : 1);
        putRing(leg.rings[k], pts[k], L.side, bb, rad[k][0] * lr * s, rad[k][1] * lr * s, rad[k][1] * lr * s);
        last = bb;
        if (k === n - 1) put(leg.cap, pts[k], add(pts[k], mul(t, s)));
      }
    }

    /* 尾巴：粗细均匀（略鼓），末端一圈收成圆钝的尖 */
    for (let i = 0; i < 8; i++) {
      const j = Math.min(6, i);
      const t = unit(j === 0 ? sub(sk.tail[1], sk.tail[0]) : j === 6 ? sub(sk.tail[6], sk.tail[5]) : sub(sk.tail[j + 1], sk.tail[j - 1]));
      let a = cross(t, [0, 0, 1]);
      if (Math.abs(dot(a, a) - 1) > 1e-6) a = [t[1], -t[0], 0];
      a = unit(a);
      const bb = unit(cross(t, a));
      const r = i === 7 ? R.tailR[1] * 0.6 * s : lerp(R.tailR[0], R.tailR[1], j / 6) * s;
      const c = i === 7 ? add(sk.tail[6], mul(t, R.tailR[1] * 0.7 * s)) : sk.tail[j];
      putRing(tail[i], c, a, bb, r, r, r);
      if (i === 7) put(tailCap, c, sub(c, mul(t, s)));
    }

    /* 法线：按面累加（面积加权），用「顶点 − 参考点」定向，保证朝外 */
    for (let f = 0; f < indexCount; f += 3) {
      const i0 = indices[f] * 3;
      const i1 = indices[f + 1] * 3;
      const i2 = indices[f + 2] * 3;
      const ux = pos[i1] - pos[i0];
      const uy = pos[i1 + 1] - pos[i0 + 1];
      const uz = pos[i1 + 2] - pos[i0 + 2];
      const vx = pos[i2] - pos[i0];
      const vy = pos[i2 + 1] - pos[i0 + 1];
      const vz = pos[i2 + 2] - pos[i0 + 2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const ox = (pos[i0] + pos[i1] + pos[i2]) / 3 - ref[i0];
      const oy = (pos[i0 + 1] + pos[i1 + 1] + pos[i2 + 1]) / 3 - ref[i0 + 1];
      const oz = (pos[i0 + 2] + pos[i1 + 2] + pos[i2 + 2]) / 3 - ref[i0 + 2];
      if (nx * ox + ny * oy + nz * oz < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      nrm[i0] += nx; nrm[i0 + 1] += ny; nrm[i0 + 2] += nz;
      nrm[i1] += nx; nrm[i1 + 1] += ny; nrm[i1 + 2] += nz;
      nrm[i2] += nx; nrm[i2 + 1] += ny; nrm[i2 + 2] += nz;
    }
    for (let i = 0; i < vertexCount; i++) {
      const o = i * STRIDE;
      const p = i * 3;
      const l = Math.sqrt(nrm[p] * nrm[p] + nrm[p + 1] * nrm[p + 1] + nrm[p + 2] * nrm[p + 2]);
      out[o] = pos[p];
      out[o + 1] = pos[p + 1];
      out[o + 2] = pos[p + 2];
      out[o + 3] = l > 1e-9 ? nrm[p] / l : 0;
      out[o + 4] = l > 1e-9 ? nrm[p + 1] / l : 0;
      out[o + 5] = l > 1e-9 ? nrm[p + 2] / l : 1;
      out[o + 6] = aux[i * 3];
      out[o + 7] = aux[i * 3 + 1];
      out[o + 8] = aux[i * 3 + 2];
    }
  };

  return { vertexCount, indexCount, indices, skin };
}
