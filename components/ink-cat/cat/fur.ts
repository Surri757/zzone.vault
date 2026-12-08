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
  under: 180000,
  /** 针毛根数（约 10%） */
  guard: 20000,
  /** 底绒毛长（cm）范围：短毛家猫的毛是贴伏的，长了整只猫会显得臃肿、像长毛猫或毛绒玩具 */
  len: [1.2, 1.7] as const,
  /** 针毛毛长（cm）范围 */
  guardLen: [1.9, 2.5] as const,
  /** 每根毛的段数（实例化模板：每根毛 (seg+1)*2 个顶点，全猫共用一份） */
  seg: 4,
  /** 底绒 / 针毛的粗细（cm）：真实短毛猫的毛丝约 0.035 cm，盲测尺度下 0.33 px */
  width: 0.035,
  guardWidth: 0.05,
  /** 抬起角（弧度）范围：毛离开表面的角度；越靠梢越贴伏。轮廓绒边 ≈ 毛长 × sin(抬起角) */
  lift: [0.26, 0.46] as const,
  guardLift: [0.34, 0.56] as const,
  /** 毛丝在切平面内的随机偏角（弧度）：毛流不是一根根平行线 */
  frizz: 0.14,
  /** 低频毛流扰动：按绑定坐标的 3D 噪声，频率（/cm）与幅度（弧度）—— 相邻区域的毛流差 10–25° */
  flowLowFreq: 0.25,
  flowLow: 0.17,
  /** 中频毛流扰动：频率（/cm）与幅度（弧度）—— 把单根毛的偏角放大到 ±0.35 rad 左右 */
  flowMidFreq: 1.5,
  flowMid: 0.2,
  /** 毛簇：Poisson 盘的半径（cm）—— 约 0.5–0.9 cm 一簇 */
  clump: 0.82,
  /** 毛簇的收拢强度：毛梢向簇心拉过去多少（1 = 毛梢全部并到簇心）；针毛只收一半，从簇梢里探出来 */
  clumpPull: 0.55,
  /** 毛长的随机量：毛长 × (1 ± lenJitter)，均值不变（轮廓参差，不加长） */
  lenJitter: 0.38,
  /** 毛梢保留的宽度比例（0.35 = 末端还有 35% 宽，不再收成尖刺） */
  tipWidth: 0.35,
  /** 毛梢 alpha 渐隐的起点（沿毛长 0..1）：从这儿开始一路淡到梢 */
  tipFade: 0.45,
  /** 油脂光泽（Kajiya-Kay 宽波瓣）：指数越小越宽，强度要克制 —— 宽而淡才是油亮，窄而亮就是塑料 */
  oilPow: 4.0,
  oilBlack: 0.62,
  oilWhite: 0.1,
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
  /* 第二方向：主方向与法线平行时投影会退化成零向量（毛丝只能顺着法线长，从正面看就是一块秃斑 + 放射状毛旋），
     所以再给一个与主方向不共线的备用方向，按各自的投影强度加权 */
  let sx = 0;
  let sy = 0;
  let sz = 0;
  if (part === 1 || part === 2) {
    /* 耳：朝耳尖（向上、略向外）；备用：朝下 */
    tx = 0.1;
    ty = Math.sign(bind[1]) * 0.4;
    tz = 1;
    sz = -1;
  } else if (bind[2] < 12.5 && bind[0] > -24) {
    /* 四肢：毛朝下；备用：朝后 */
    tz = -1;
    sx = -1;
  } else {
    /* 躯干 / 头 / 尾：毛朝后（尾根方向），腹部略朝下；备用：朝下 */
    tx = -1;
    tz = -0.25;
    sz = -1;
  }
  const nx = normal[0];
  const ny = normal[1];
  const nz = normal[2];
  const d1 = tx * nx + ty * ny + tz * nz;
  const ax = tx - nx * d1;
  const ay = ty - ny * d1;
  const az = tz - nz * d1;
  const l1 = Math.hypot(ax, ay, az);
  const d2 = sx * nx + sy * ny + sz * nz;
  const bx = sx - nx * d2;
  const by = sy - ny * d2;
  const bz = sz - nz * d2;
  const l2 = Math.hypot(bx, by, bz);
  const s1 = l1 / Math.hypot(tx, ty, tz);
  const s2 = l2 / Math.hypot(sx, sy, sz);
  let fx = 0;
  let fy = 0;
  let fz = 0;
  if (l1 > 1e-6) {
    fx += (ax / l1) * s1;
    fy += (ay / l1) * s1;
    fz += (az / l1) * s1;
  }
  if (l2 > 1e-6) {
    fx += (bx / l2) * s2;
    fy += (by / l2) * s2;
    fz += (bz / l2) * s2;
  }
  let l = Math.hypot(fx, fy, fz);
  if (l < 0.3) {
    /* 两个方向的投影互相抵消：直接用第二方向（它在这里的投影长度必然不小） */
    if (l2 > 1e-6) {
      fx = bx / l2;
      fy = by / l2;
      fz = bz / l2;
    } else {
      fx = ax / (l1 || 1);
      fy = ay / (l1 || 1);
      fz = az / (l1 || 1);
    }
    l = 1;
  }
  out[o] = fx / l;
  out[o + 1] = fy / l;
  out[o + 2] = fz / l;
}

/** 毛长比例（1 = 标准）。吻端、鼻镜、眼睑、爪垫几乎无毛；耳短；面部越靠吻端越短。 */
export function furScale(part: number, p: V3): number {
  if (part === 3 || part === 4) return 0;
  if (part === 1) return 0.4;
  if (part === 2) return 0.3;
  const x = p[0];
  const y = p[1];
  const z = p[2];
  let s = 1 - 0.62 * smooth(1.2, 4.8, x - HEAD[0]);
  /* 鼻镜与嘴线周围 */
  const nd = Math.hypot((x - NOSE.c[0]) / 1.5, y / 1.5, (z - NOSE.c[2]) / 1.25);
  s *= smooth(0.75, 1.7, nd);
  /* 眼睑 */
  const ed = Math.hypot((x - J.eye[0]) / 1.6, (Math.abs(y) - J.eye[1]) / 1.6, (z - J.eye[2]) / 1.5);
  s *= smooth(0.8, 1.6, ed);
  /* 爪：短毛；四肢下段（腕 / 飞节以下）也比躯干短 */
  s *= 0.45 + 0.55 * smooth(0.8, 6.0, z);
  if (z < 12.5 && x > -24) s *= 0.45 + 0.55 * smooth(6.0, 13.0, z);
  /* 腹侧与胸前：软长毛（真猫的腹部与胸口毛明显比背部长、软） */
  if (z > 9 && z < 20 && x > -16 && x < 12) s *= 1.32;
  /* 尾：越靠尾尖越长 */
  if (x < -22) s *= 1.0 + 0.3 * smooth(-22, -44, x);
  return s;
}
