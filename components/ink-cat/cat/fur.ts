/**
 * 毛发：实例化的细毛丝（instanced strands）。
 *
 * 每根毛是一个实例：毛根（绑定坐标）+ 毛流方向 + 表面法线 + 毛长 / 粗细 / 抬起角 / 随机 id；
 * 顶点着色器里沿「毛流 + 抬起角」长出一条面向镜头的细带，片元里给软边与根深梢浅。
 * 毛色按**毛根**的绑定坐标算（每根毛再各自偏一点）—— 黑白交界因此是一根根毛的参差，不是一条渐变带。
 *
 * 尺度：封面约 6.65 px/cm、盲测图约 9.5 px/cm —— 单根毛 0.03 cm ≈ 0.29 px，远小于一个像素；
 * 所以要靠数量（40 万根）叠出毛被：每平方厘米约 150 根，轮廓处是密而细的绒边。
 * 短毛家猫的毛被是「贴身、平顺、极细密」：躯干毛长 0.7–1.0 cm、抬起角 0.07–0.17 rad，
 * 脸与头更短（0.35–0.65 cm），只在轮廓边缘有一层细绒 —— 毛长、抬起角一大就成毛绒玩具。
 */
import { HEAD, J, TAIL_PTS, type V3 } from "./anatomy";

export const FUR = {
  /** 底绒根数 */
  under: 415000,
  /** 针毛根数（约 7%）：只比底绒略长、略粗、略抬，轮廓上的绒尖靠它，但不该戳出一根根长毛 */
  guard: 30000,
  /** 底绒毛长（cm）范围：短毛家猫的毛是贴伏的，长了整只猫会显得臃肿、像长毛猫或毛绒玩具 */
  len: [0.72, 1.0] as const,
  /** 针毛毛长（cm）范围 */
  guardLen: [0.98, 1.3] as const,
  /** 每根毛的段数（实例化模板：每根毛 (seg+1)*2 个顶点，全猫共用一份） */
  seg: 4,
  /** 底绒 / 针毛的粗细（cm）：真实短毛猫的毛丝约 0.03–0.06 cm；屏幕上由 minPx 撑到约 1 px，
      这里的数值决定每根毛的墨量（太细就会从毛丝之间漏出皮肤层） */
  width: 0.038,
  guardWidth: 0.045,
  /** 抬起角（弧度）范围：毛离开表面的角度；越靠梢越贴伏。轮廓绒边 ≈ 毛长 × sin(抬起角) */
  lift: [0.09, 0.2] as const,
  guardLift: [0.16, 0.3] as const,
  /** 毛丝在切平面内的随机偏角（弧度）：毛流不是一根根平行线 */
  frizz: 0.1,
  /** 低频毛流扰动：按绑定坐标的 3D 噪声，频率（/cm）与幅度（弧度）—— 相邻区域的毛流差几度 */
  flowLowFreq: 0.25,
  flowLow: 0.11,
  /** 中频毛流扰动：频率（/cm）与幅度（弧度） */
  flowMidFreq: 1.5,
  flowMid: 0.1,
  /** 毛簇：Poisson 盘的半径（cm）—— 约 0.4–0.6 cm 一簇 */
  clump: 0.55,
  /** 毛簇的收拢强度：毛梢向簇心拉过去多少（1 = 毛梢全部并到簇心）；针毛只收一半，从簇梢里探出来。
      毛长缩到 0.7–1.0 cm 之后，0.5 的收拢会把一簇簇毛读成鱼鳞 / 鸡毛掸子，压到 0.28 只留一点成束的走向 */
  clumpPull: 0.28,
  /** 毛长的随机量：毛长 × (1 ± lenJitter)，均值不变（轮廓参差，不加长） */
  lenJitter: 0.3,
  /** 毛梢保留的宽度比例（0.55 = 末端还有 55% 宽，不再收成尖刺；收得太细会漏出皮肤层） */
  tipWidth: 0.55,
  /** 毛梢 alpha 渐隐的起点（沿毛长 0..1）：从这儿开始一路淡到梢（太早淡掉会漏出皮肤层） */
  tipFade: 0.72,
  /** 油脂光泽（Kajiya-Kay 宽波瓣）：指数越小越宽，强度要克制 —— 宽而淡才是油亮，窄而亮就是塑料 */
  oilPow: 4.0,
  /* 黑毛的油脂光泽：原来 0.62 的宽波瓣把整片黑毛抬成灰绿（评审：「深灰黑 / 整体发灰」）——
     压到 0.2，只留沿毛流的一道窄亮带 */
  oilBlack: 0.2,
  oilWhite: 0.1,
  /** 屏幕空间最小宽度（px）：毛丝展开到至少这么宽，alpha 按「真实宽度 / 展开宽度」等比缩小 */
  minPx: 1.05,
  /** 花色采样的每根毛偏移半径（cm）：黑白交界因此是 0.8–1.3 cm 宽的毛丝级参差，不是一条硬边 */
  coatJitter: 0.5,
  /** 毛缕（lock）：沿毛流拉长的噪声 —— 频率（/cm）分别给「沿毛流」与「垂直毛流」两个方向。
      同一缕里的毛同亮同暗、长短一致，相邻的缕明暗交替：毛被因此读成「一缕一缕」，而不是一整片短绒。
      沿毛流 0.35/cm（≈3 cm 一缕）、垂直毛流 2.6/cm（≈0.4 cm ≈ 盲测尺度下 3–4 px 宽） */
  lockAlong: 0.35,
  lockAcross: 2.6,
  /** 皮肤层的毛囊场（沿毛流拉长的噪声）：皮肤只露在毛丝之间，当底色用 */
  density: 4.0,
  long: 0.14
} as const;

/** 鼻镜（绑定坐标）：吻端前上方的一小块。着色器里的鼻镜 / 鼻孔与毛长都用这一处 */
export const NOSE = { c: [24.15, 0, 25.05] as V3, r: [0.72, 1.12, 0.78] as V3 };

const smooth = (a: number, b: number, v: number): number => {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * 尾轴（绑定姿态）：离 p 最近的折线段的方向（指向尾尖）与到轴的距离。
 * 方向按各段距离加权混合，段与段之间没有折角 —— 尾巴上的毛流因此是连续的一条线。
 */
export function tailAxis(p: V3, dir: V3, o = 0): number {
  let best = Infinity;
  let dx = -1;
  let dy = 0;
  let dz = 0;
  let wx = 0;
  let wy = 0;
  let wz = 0;
  for (let i = 0; i < TAIL_PTS.length - 1; i++) {
    const a = TAIL_PTS[i];
    const b = TAIL_PTS[i + 1];
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const ez = b[2] - a[2];
    const l2 = ex * ex + ey * ey + ez * ez;
    let t = ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey + (p[2] - a[2]) * ez) / l2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const qx = a[0] + ex * t - p[0];
    const qy = a[1] + ey * t - p[1];
    const qz = a[2] + ez * t - p[2];
    const d2 = qx * qx + qy * qy + qz * qz;
    if (d2 < best) {
      best = d2;
      const l = Math.sqrt(l2);
      dx = ex / l;
      dy = ey / l;
      dz = ez / l;
    }
    const w = 1 / ((d2 + 0.36) * (d2 + 0.36));
    const l = Math.sqrt(l2);
    wx += (ex / l) * w;
    wy += (ey / l) * w;
    wz += (ez / l) * w;
  }
  const wl = Math.hypot(wx, wy, wz);
  if (wl > 1e-9) {
    dir[o] = wx / wl;
    dir[o + 1] = wy / wl;
    dir[o + 2] = wz / wl;
  } else {
    dir[o] = dx;
    dir[o + 1] = dy;
    dir[o + 2] = dz;
  }
  return Math.sqrt(best);
}

/** 这根毛在不在尾巴上（0..1）：到尾轴的距离 + 尾根之后的 x */
export function tailWeight(p: V3, dist: number): number {
  return smooth(2.9, 1.9, dist) * smooth(-19.0, -21.5, p[0]);
}

/** 四肢的权重（0..1）：与毛流里的分界一致，毛长与毛流因此在同一处过渡 */
function limbWeight(p: V3): number {
  return smooth(13.5, 9.5, p[2]) * smooth(-25.5, -22.0, p[0]);
}

const TAIL_DIR: V3 = [0, 0, 0];

/**
 * 毛流方向：按部位给一个「目标方向」，再投到切平面上。
 * 躯干 / 四肢 / 尾三个目标方向按权重混合（权重是连续的），所以分界处毛流是连续过渡的，
 * 不会像以前那样在 z = 12.5、x = -24 这两条线上突然折 90° —— 黑白交界正好压在那两条线上，
 * 毛流一折，交界处就读成「毛向两侧乱炸」。
 */
export function furFlow(part: number, bind: [number, number, number], normal: [number, number, number], out: Float32Array, o: number): void {
  const nx = normal[0];
  const ny = normal[1];
  const nz = normal[2];
  let fx = 0;
  let fy = 0;
  let fz = 0;
  /* 目标方向投到切平面：投影长度越短（方向越接近法线）权重越小 —— 毛丝不能顺着法线长 */
  const add = (tx: number, ty: number, tz: number, w: number): number => {
    if (w <= 1e-5) return 0;
    const d = tx * nx + ty * ny + tz * nz;
    const ax = tx - nx * d;
    const ay = ty - ny * d;
    const az = tz - nz * d;
    const l = Math.hypot(ax, ay, az);
    const s = l / Math.hypot(tx, ty, tz);
    if (l > 1e-6) {
      const k = (w * s) / l;
      fx += ax * k;
      fy += ay * k;
      fz += az * k;
    }
    return s;
  };
  if (part === 1 || part === 2) {
    /* 耳：朝耳尖（向上、略向外）；备用：朝下 */
    add(0.1, Math.sign(bind[1]) * 0.4, 1, 1);
    add(0, 0, -1, 1);
  } else {
    const wTail = tailWeight(bind, tailAxis(bind, TAIL_DIR));
    const wLimb = (1 - wTail) * limbWeight(bind);
    const wBody = 1 - wTail - wLimb;
    /* 躯干 / 头：毛朝后（尾根方向），略朝下 —— 真猫体侧的毛是「贴背向后、略向下」，
       原来把「朝下」也按满权重加进来，体侧的毛流被压到 52° 的陡角（像被水冲过） */
    const sBody = add(-1, 0, -0.42, wBody);
    /* 备用方向（朝下）只在主方向投不上切平面时接手：法线落在 x-z 平面里（腹中线、脊背、头顶）时，
       两个方向的切平面投影正好反平行，无条件相加会互相抵消（|和| → 0），毛流在那一带突然翻 180° ——
       评审看到的「腹部横向接缝、缝两侧毛流突变」就是这么来的 */
    add(0, 0, -1, wBody * (1 - smooth(0.12, 0.5, sBody)));
    /* 四肢：毛朝下；备用：朝后（同样只在「朝下」投不上切平面时接手，飞节后侧不再翻面） */
    const sLimb = add(0, 0, -1, wLimb);
    add(-1, 0, 0, wLimb * (1 - smooth(0.12, 0.5, sLimb)));
    /* 尾：严格沿尾轴流向尾尖；只有尾轴的投影退化（尾尖的极点）时才让「朝下」接手 */
    const sTail = add(TAIL_DIR[0], TAIL_DIR[1], TAIL_DIR[2], wTail);
    add(0, 0, -1, wTail * 0.6 * (1 - sTail));
  }
  let l = Math.hypot(fx, fy, fz);
  if (l < 0.3) {
    /* 两个方向的投影互相抵消：直接用「朝下」的投影（它在这里必然不小） */
    const d = -nz;
    fx = -nx * d;
    fy = -ny * d;
    fz = -1 - nz * d;
    l = Math.hypot(fx, fy, fz);
    if (l < 1e-6) {
      fx = 1;
      fy = 0;
      fz = 0;
      l = 1;
    }
  }
  out[o] = fx / l;
  out[o + 1] = fy / l;
  out[o + 2] = fz / l;
}

/**
 * 尾尖的额外抬起角（弧度）：尾巴是一根锥体，越靠近尾尖的极点，尾轴与表面法线的夹角越大，
 * 毛流在切平面上的投影就越短 —— 这时毛应该顺着尾轴立起来（= 沿法线），毛被因此一路收拢到尾尖，
 * 尾尖是一撮收拢的毛，不是一颗炸开的圆球。尾干上（尾轴 ⟂ 法线）返回 0。
 */
export function furLiftBias(part: number, p: V3, n: V3): number {
  if (part === 1 || part === 2 || p[0] > -19) return 0;
  const w = tailWeight(p, tailAxis(p, TAIL_DIR));
  if (w <= 0) return 0;
  const d = TAIL_DIR[0] * n[0] + TAIL_DIR[1] * n[1] + TAIL_DIR[2] * n[2];
  return w * Math.acos(Math.sqrt(Math.max(0, Math.min(1, 1 - d * d)))) * 0.9;
}

/** 毛长比例（1 = 标准）。吻端、鼻镜、眼睑、爪垫几乎无毛；耳短；头与面部短；四肢下段短；腹部略长；尾尖收短。 */
export function furScale(part: number, p: V3): number {
  if (part === 3 || part === 4) return 0;
  if (part === 1) return 0.4;
  /* 耳窝：低于 0.05 的秃毛阈值，让粉灰内耳皮肤露出来（原来 0.3 时整片被浅色短毛盖住，读成白耳） */
  if (part === 2) return 0.04;
  const x = p[0];
  const y = p[1];
  const z = p[2];
  let s = 1;
  /* 头：整颗头比躯干短一截（0.5），越靠吻端越短（0.28）—— 脸部是 0.35–0.5 cm 的极短绒毛 */
  const hx = x - HEAD[0];
  s *= 1 - 0.5 * smooth(-4.5, 0.5, hx);
  s *= 1 - 0.45 * smooth(1.2, 4.8, hx);
  /* 鼻镜与嘴线周围 */
  const nd = Math.hypot((x - NOSE.c[0]) / 1.5, y / 1.5, (z - NOSE.c[2]) / 1.25);
  s *= smooth(0.75, 1.7, nd);
  /* 眼睑 */
  const ed = Math.hypot((x - J.eye[0]) / 1.6, (Math.abs(y) - J.eye[1]) / 1.6, (z - J.eye[2]) / 1.5);
  s *= smooth(0.8, 1.6, ed);
  /* 爪：短毛；四肢下段（腕 / 飞节以下）也比躯干短 */
  s *= 0.26 + 0.74 * smooth(0.8, 6.0, z);
  s *= 1 - (1 - (0.24 + 0.5 * smooth(5.0, 13.0, z))) * limbWeight(p);
  /* 腹侧与胸前：软长毛（真猫的腹部与胸口毛明显比背部长、软） */
  s *= 1 + 0.15 * smooth(8, 12, z) * smooth(21, 17, z) * smooth(-17, -12, x) * smooth(13, 8, x);
  /* 尾：中等长度，越靠尾尖越短 —— 尾尖的毛收短，尾巴才收成一根锥形，不是一颗圆球 */
  if (x < -19) s *= 1 + 0.16 * smooth(-21, -34, x) - 0.42 * smooth(-41.5, -46.5, x);
  return s;
}
