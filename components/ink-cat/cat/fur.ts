/**
 * 毛发（shell fur）：同一张网格画 N 层壳，每层沿「法线 + 毛流方向」向外推，
 * 片元里按绑定坐标的毛囊格决定这一层在这根毛上留不留（毛尖变细、每根长短不一）。
 *
 * 毛流方向写在顶点属性 flow 里：躯干 / 头 / 尾朝后，四肢朝下，耳朝耳尖。
 * 毛长按部位写在顶点属性 furScale 里：吻端、鼻镜、眼睑、爪垫几乎无毛，耳短，躯干与尾是标准长度。
 *
 * 尺度：封面上一只猫约 6.65 px/cm。毛囊格必须 ≥ 2~3 px 才分辨得出「一绺一绺的毛」，
 * 再细就低于采样极限、只会读成噪点 —— 所以密度取 2.6 格/cm（一格约 0.38 cm ≈ 2.5 px），
 * 并沿毛流方向拉长到约 1 cm，毛才是一绺一绺顺着毛流躺着的。
 */
import { HEAD, J, type V3 } from "./anatomy";

/** 壳层数（不含皮肤层） */
export const SHELLS = 12;

export const FUR = {
  /** 毛长（cm）：短毛猫的毛贴伏，轮廓处露出来的绒边约 0.8 cm */
  len: 1.0,
  /** 毛囊场频率（每厘米）：封面尺度（6.65 px/cm）下一撮毛约 1.7 px 宽，再细就低于采样极限 */
  density: 4.0,
  /** 毛流倾斜（0 = 垂直于表面，1 = 完全顺着毛流） */
  lean: 0.75,
  /** 毛囊场沿毛流方向的拉伸（1 = 不拉）：0.14 = 毛撮长度约是宽度的 7 倍（短毛猫的毛是长条，不是颗粒） */
  long: 0.14
} as const;

/** 鼻镜（绑定坐标）：吻端前上方的一小块。着色器里的鼻镜 / 鼻孔与毛长都用这一处 */
export const NOSE = { c: [24.4, 0, 24.1] as V3, r: [0.7, 0.9, 0.6] as V3 };

const smooth = (a: number, b: number, v: number): number => {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** 毛流方向：按部位给一个「目标方向」，再投到切平面上。 */
export function furFlow(part: number, bind: [number, number, number], normal: [number, number, number], out: Float32Array, o: number): void {
  let tx = 0;
  let ty = 0;
  let tz = 0;
  if (part === 1 || part === 2) {
    /* 耳：朝耳尖（向上、略向外） */
    tx = 0.1;
    ty = Math.sign(bind[1]) * 0.4;
    tz = 1;
  } else if (bind[2] < 12.5 && bind[0] > -24) {
    /* 四肢：毛朝下 */
    tz = -1;
  } else {
    /* 躯干 / 头 / 尾：毛朝后（尾根方向），腹部略朝下 */
    tx = -1;
    tz = -0.25;
  }
  const d = tx * normal[0] + ty * normal[1] + tz * normal[2];
  let fx = tx - normal[0] * d;
  let fy = ty - normal[1] * d;
  let fz = tz - normal[2] * d;
  const l = Math.hypot(fx, fy, fz) || 1;
  fx /= l;
  fy /= l;
  fz /= l;
  out[o] = fx;
  out[o + 1] = fy;
  out[o + 2] = fz;
}

/** 毛长比例（1 = 标准）。吻端、鼻镜、眼睑、爪垫几乎无毛；耳短；面部越靠吻端越短。 */
export function furScale(part: number, p: V3): number {
  if (part === 3 || part === 4) return 0;
  if (part === 1) return 0.3;
  if (part === 2) return 0.14;
  const x = p[0];
  const y = p[1];
  const z = p[2];
  let s = 1 - 0.5 * smooth(1.5, 5.2, x - HEAD[0]);
  /* 鼻镜与嘴线周围 */
  const nd = Math.hypot((x - NOSE.c[0]) / 1.5, y / 1.5, (z - NOSE.c[2]) / 1.25);
  s *= smooth(0.75, 1.7, nd);
  /* 眼睑 */
  const ed = Math.hypot((x - J.eye[0]) / 1.6, (Math.abs(y) - J.eye[1]) / 1.6, (z - J.eye[2]) / 1.5);
  s *= smooth(0.8, 1.6, ed);
  /* 爪：短毛；四肢下段（腕 / 飞节以下）也比躯干短 */
  s *= 0.25 + 0.75 * smooth(1.0, 5.0, z);
  if (z < 12.5 && x > -24) s *= 0.30 + 0.70 * smooth(7.0, 13.0, z);
  return s;
}
