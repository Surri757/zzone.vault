/**
 * 毛发：实例化的细毛丝（instanced strands）。
 *
 * 每根毛是一个实例：毛根（绑定坐标）+ 毛流方向 + 表面法线 + 毛长 / 粗细 / 抬起角 / 随机 id；
 * 顶点着色器里沿「毛流 + 抬起角」长出一条面向镜头的细带，片元里给软边与根深梢浅。
 * 毛色按**毛根**的绑定坐标算 —— 黑白交界因此是一根根毛的混合，不是一条渐变带。
 *
 * 尺度：封面约 6.65 px/cm、盲测图约 9.5 px/cm —— 单根毛 0.035 cm ≈ 0.33 px，远小于一个像素；
 * 所以要靠数量（15 万根）叠出毛被：每平方厘米约 60 根，轮廓处是密而细的绒边。
 * 10% 是针毛：更长、更粗、抬得更高，轮廓处探出来的长毛就是它。
 */
import { HEAD, J, type V3 } from "./anatomy";

export const FUR = {
  /** 底绒根数 */
  under: 135000,
  /** 针毛根数（约 10%） */
  guard: 15000,
  /** 底绒毛长（cm）范围 */
  len: [1.6, 2.2] as const,
  /** 针毛毛长（cm）范围 */
  guardLen: [2.6, 3.2] as const,
  /** 每根毛的段数（实例化模板：每根毛 (seg+1)*2 个顶点，全猫共用一份） */
  seg: 4,
  /** 底绒 / 针毛的粗细（cm）：真实短毛猫的毛丝约 0.035 cm，盲测尺度下 0.33 px */
  width: 0.035,
  guardWidth: 0.05,
  /** 抬起角（弧度）范围：毛离开表面的角度；越靠梢越贴伏。轮廓绒边 ≈ 毛长 × sin(抬起角) */
  lift: [0.32, 0.58] as const,
  guardLift: [0.42, 0.68] as const,
  /** 毛丝在切平面内的随机偏角（弧度）：毛流不是一根根平行线 */
  frizz: 0.16,
  /** 屏幕空间最小宽度（px）：毛丝展开到至少这么宽，alpha 按「真实宽度 / 展开宽度」等比缩小 */
  minPx: 1.15,
  /** 皮肤层的毛囊场（沿毛流拉长的噪声）：皮肤只露在毛丝之间，当底色用 */
  density: 4.0,
  long: 0.14
} as const;

/** 鼻镜（绑定坐标）：吻端前上方的一小块。着色器里的鼻镜 / 鼻孔与毛长都用这一处 */
export const NOSE = { c: [25.4, 0, 24.95] as V3, r: [0.6, 0.85, 0.55] as V3 };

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
  s *= 0.42 + 0.58 * smooth(0.8, 6.0, z);
  if (z < 12.5 && x > -24) s *= 0.45 + 0.55 * smooth(6.0, 13.0, z);
  /* 腹侧与胸前：略长 */
  if (z > 10 && z < 20 && x > -16 && x < 12) s *= 1.15;
  return s;
}
