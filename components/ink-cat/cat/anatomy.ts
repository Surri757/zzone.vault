/**
 * 真猫（短毛家猫）的解剖定义：关节位置、形体基元、骨骼。
 *
 * 单位 cm。坐标：x 向前（吻端）、y 向左、z 向上；原点在地面、脊柱中点正下方。
 * 站姿 = 绑定姿态（中性站立：四肢直立、头与背线齐平、尾向后自然下垂）。
 *
 * 比例取自调研与真猫侧面照（a03，Commons CC BY-SA 3.0）实测：
 *   体长（鼻尖→尾根）46 cm、肩高 25 cm（肩高/体长 ≈ 0.55）、胸骨高 12.1 cm、
 *   头长 ≈ 10 cm、耳高 ≈ 4.2 cm（露在头骨外）、尾长 ≈ 28 cm。
 *
 * 第九轮（形体 v3）按盲测评审的意见重做，四个结构性问题：
 *   1) 头不是球：颅腔 8.4 × 9.4 × 7.8 cm 的扁椭球，吻部是一块前伸 2 cm 的独立体块（真猫头长 ≈ 10 cm，
 *      旧版是 11.6 cm 的球，吻部只凸出 1.3 cm）；颧弓在眼下方把脸撑宽，下颌收窄 —— 正面是楔形不是圆。
 *   2) 躯干不是圆筒：背线平直（鬐甲 24.8 最高，腰背 24.1，臀部降到 21.2），腹线在腰腹明显收起
 *      （胸深 12.3 → 腰深 8.0），胸宽 9.6、腰宽 7.8。
 *   3) 四肢不是等粗圆柱：前臂 / 小腿各分三段（上粗下细 + 肌腹），大腿只盖住髋到膝（不再盖住小腿，
 *      后腿的 Z 字折角才读得出来），肘 / 飞节只留骨点不加球。
 *   4) 尾根粗梢细、尾尖收圆。
 *
 * 关节位置（J）与脊柱 / 尾的绑定点保持不变：骨骼解算（rig.ts）与行为层都按它们调过，
 * 这一轮只改「肉」，不改「骨」。
 */

export type V3 = [number, number, number];

const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

/** 颅心：头部所有基元与关节都以它为基准，整体调头位只改这一处。 */
export const HEAD: V3 = [19.2, 0, 25.9];
/** 头部整体比例（评审反复说「头偏小 / 头小耳大」：真猫的头连毛约 11–12 cm，旧版只有 10.3 cm） */
const HS = 1.08;
const h = (dx: number, dy: number, dz: number): V3 => [HEAD[0] + dx * HS, HEAD[1] + dy * HS, HEAD[2] + dz * HS];
/** 头部基元的半径按同一比例放大 */
const hr = (rx: number, ry: number, rz: number): V3 => [rx * HS, ry * HS, rz * HS];

/** 关节（绑定姿态）。左右对称的只给左侧（y > 0），右侧取镜像。 */
export const J = {
  noseTip: h(6.1, 0, -1.1),
  /** 颅腔中心 */
  skull: HEAD,
  /** 枕骨（头的后端） */
  occiput: h(-4.0, 0, 0.3),
  /** 颈根（第 7 颈椎） */
  neckBase: [10.2, 0, 23.2] as V3,
  /** 鬐甲（肩胛顶） */
  withers: [7.6, 0, 24.8] as V3,
  /** 脊柱中点 */
  spineMid: [0, 0, 23.6] as V3,
  /** 尾根 */
  tailBase: [-20.5, 0, 21.6] as V3,

  /** 肩关节（肱骨头）：在胸前部、肘的上前方 —— 肱骨斜向后下，猫的前肢是「折」的，
   *  骨链比可见的腿长得多，步幅才够得着真猫的 1.1 倍体长 */
  shoulder: [12.4, 3.3, 19.0] as V3,
  /** 肘：就在胸底边缘（比胸底略高），肱骨斜向后下、桡尺骨近乎竖直 */
  elbow: [4.2, 3.7, 13.67] as V3,
  /** 腕（掌腕关节） */
  carpus: [6.0, 3.5, 6.0] as V3,
  /** 掌趾关节（前爪的趾根）：比腕关节略靠前 —— 前腿在腕部有一个折角 */
  mcp: [7.8, 3.5, 2.4] as V3,
  /** 前爪中心 */
  pawF: [9.0, 3.5, 1.1] as V3,

  /** 髋关节 */
  hip: [-14.7, 3.6, 19.4] as V3,
  /** 膝（后膝关节）：在髋的前下方 */
  stifle: [-9.9, 4.2, 13.2] as V3,
  /** 飞节（跗关节）：在膝的后下方 —— 后腿的「Z」字折角就靠这两个点读出来 */
  hock: [-19.5, 3.6, 8.8] as V3,
  /** 跖趾关节 */
  mtp: [-18.9, 3.6, 2.4] as V3,
  /** 后爪中心 */
  pawH: [-17.5, 3.6, 1.1] as V3,

  /** 耳根中心（耳廓的局部坐标系见 EAR；耳根两端顺着颅骨的弧度埋进头骨） */
  earBase: h(-0.7, 3.24, 2.52),
  /** 眼球中心：比颅面靠后约 1.2 cm —— 眼球内嵌在眼窝里，只露出杏仁形的眼裂 */
  eye: h(2.3, 2.3, -0.2),
  /** 下颌关节 */
  jaw: h(-0.6, 0, -2.2),
  /** 嘴（吻端下缘） */
  mouth: h(5.5, 0, -3.0),
} as const;

export const mirror = (p: V3): V3 => [p[0], -p[1], p[2]];

/**
 * 耳廓的局部坐标系（左侧；右侧取镜像）。三个轴**不互相垂直**：
 *   R = 耳根横向 —— 外侧下倾约 38°，让耳根顺着颅骨的弧度往下走（耳根两端都埋在头骨里）；
 *   U = 生长方向 —— 近竖直（外倾约 11°），耳廓本身保持直立；
 *   F = 耳窝朝向 —— 正前方（= R × U 的方向）。
 * 耳面：base + R·(u·半宽(v)) + U·(v·H) + F·(杯深(u,v) ± 厚/2)，u ∈ [-1,1]、v ∈ [0,1]。
 * 三轴线性无关，逆矩阵 inv 预先算好：着色器里用它把绑定坐标反解成 (u·半宽, v·H, 深度)，
 * blackness() 据此判断一个点是在耳窝里（白）还是在耳背 / 耳缘上（黑）。
 */
export const EAR = (() => {
  const R = norm([-0.06, 0.72, -0.69]);
  const U = norm([0.05, 0.19, 0.98]);
  const F = norm(cross(R, U));
  const det = dot(R, cross(U, F));
  const inv = [cross(U, F), cross(F, R), cross(R, U)].map((v) => [v[0] / det, v[1] / det, v[2] / det]) as [V3, V3, V3];
  return { base: J.earBase, R, U, F, inv, H: 4.6, W: 4.4, cup: 1.5, thickRim: 0.26, thickMid: 0.5 };
})();

/** 右侧耳廓的坐标系（把左侧的轴与逆矩阵一起镜像） */
export const earFrame = (side: 1 | -1): { base: V3; R: V3; U: V3; F: V3; inv: [V3, V3, V3]; H: number; W: number; cup: number; thickRim: number; thickMid: number } => {
  if (side === 1) return EAR;
  const R = mirror(EAR.R);
  const U = mirror(EAR.U);
  const F = mirror(EAR.F);
  const det = dot(R, cross(U, F));
  const inv = [cross(U, F), cross(F, R), cross(R, U)].map((v) => [v[0] / det, v[1] / det, v[2] / det]) as [V3, V3, V3];
  return { ...EAR, base: mirror(EAR.base), R, U, F, inv };
};

/** 体型总览（cm） */
export const SIZE = {
  /** 鼻尖 → 尾根 */
  bodyLen: 44.5,
  /** 肩高（鬐甲） */
  withersH: 25,
  /** 胸骨（胸底）离地 */
  sternumH: 12.1,
  /** 头长（鼻尖 → 枕骨） */
  headLen: 10.1,
  /** 头宽（颧弓处，不含毛） */
  headW: 9.4,
  /** 耳高（耳根中心 → 耳尖；耳根外侧顺着颅骨埋下去，正面看到的外缘比内缘长） */
  earH: 4.6,
  /** 耳根宽（沿耳根横向；正面投影约 3.1 cm ≈ 头宽的三分之一） */
  earW: 4.4,
  /** 眼球半径 */
  eyeR: 1.3,
  /** 尾长 */
  tailLen: 28,
  /** 尾根 / 尾尖半径 */
  tailR0: 2.0,
  tailR1: 0.7,
  /** 毛长（参考值；实际毛长在 fur.ts） */
  furLen: 1.8
} as const;

/** 形体基元：圆锥胶囊（两个半径）或椭球（可带旋转）；每个基元绑定一根骨骼与一个融合组。 */
export type Prim =
  | { t: "cone"; a: V3; b: V3; ra: number; rb: number; bone: string; k: number; g: number }
  | { t: "ell"; c: V3; r: V3; bone: string; k: number; g: number; ax?: [V3, V3, V3] };

/** 融合组：组内用各自的 k 平滑并集，组间用 GROUP_K。 */
export const G = { trunk: 0, neck: 1, head: 2, jaw: 3, legFL: 4, legFR: 5, legHL: 6, legHR: 7, tail: 8 } as const;
const GROUP_K: Record<number, number> = {
  [G.trunk]: 0,
  [G.neck]: 2.4,
  [G.head]: 0.9,
  [G.jaw]: 0.7,
  [G.legFL]: 1.5,
  [G.legFR]: 1.5,
  [G.legHL]: 1.6,
  [G.legHR]: 1.6,
  [G.tail]: 1.2
};

/** 骨骼表：名字 → 绑定姿态的关节位置与朝向参考。 */
export interface BoneDef {
  name: string;
  /** 关节位置（绑定姿态） */
  head: V3;
  /** 指向子关节（决定骨骼的 x 轴）；没有子关节时给方向 */
  tail: V3;
  /** 朝向参考（绑定姿态下的「上」方向） */
  up: V3;
}

const UP: V3 = [0, 0, 1];
const SIDE: V3 = [0, 1, 0];

/** 脊柱 7 个关节：颈根 → 尾根（33.2 cm），沿背线略呈弧（鬐甲最高、腰略低、臀部略降）。 */
export const SPINE_PTS: V3[] = [
  [10.2, 0, 23.2],
  [5.09, 0, 23.9],
  [-0.05, 0, 23.7],
  [-5.15, 0, 23.5],
  [-10.16, 0, 23.3],
  [-15.37, 0, 22.9],
  [-20.5, 0, 21.6]
];

/** 尾：10 个关节（9 段），绑定姿态下自然下垂、尾尖微翘（站姿的尾巴是一道弧，不是一根棍子）。 */
export const TAIL_PTS: V3[] = [
  [-20.5, 0, 21.6],
  [-25.0, 0, 21.1],
  [-29.5, 0, 19.8],
  [-33.6, 0, 17.5],
  [-36.8, 0, 15.0],
  [-39.2, 0, 13.0],
  [-41.1, 0, 12.0],
  [-42.9, 0, 12.2],
  [-44.6, 0, 13.1],
  [-46.1, 0, 14.4]
];

export const BONES: BoneDef[] = (() => {
  const out: BoneDef[] = [];
  const add = (name: string, head: V3, tail: V3, up: V3 = UP) => out.push({ name, head, tail, up });
  /* 脊柱：spine0 = 颈根段 … spine5 = 臀段 */
  for (let i = 0; i < 6; i++) add("spine" + i, SPINE_PTS[i], SPINE_PTS[i + 1]);
  /* 颈：两段，从颈根到枕骨 */
  const n0: V3 = [10.2, 0, 23.2];
  const n1: V3 = [12.7, 0, 24.7];
  add("neck0", n0, n1);
  add("neck1", n1, J.occiput);
  add("head", J.occiput, J.noseTip);
  add("jaw", J.jaw, h(5.2, 0, -3.6), SIDE);
  /* 耳的参考轴用头部的前方（耳朵本身近乎竖直，用「上」会退化） */
  /* 耳的参考轴：耳根中心 → 耳尖（耳朵本身近乎竖直，用「上」会退化） */
  const earTip: V3 = [J.earBase[0] + EAR.U[0] * EAR.H, J.earBase[1] + EAR.U[1] * EAR.H, J.earBase[2] + EAR.U[2] * EAR.H];
  add("earL", J.earBase, earTip, [1, 0, 0]);
  add("earR", mirror(J.earBase), mirror(earTip), [1, 0, 0]);
  for (let i = 0; i < 9; i++) add("tail" + i, TAIL_PTS[i], TAIL_PTS[i + 1]);
  const limb = (side: 1 | -1, tag: string) => {
    const m = (p: V3): V3 => (side === 1 ? p : mirror(p));
    add("scap" + tag, [8.4, 2.7 * side, 24.4], m(J.shoulder));
    add("humerus" + tag, m(J.shoulder), m(J.elbow));
    add("radius" + tag, m(J.elbow), m(J.carpus));
    add("metacarp" + tag, m(J.carpus), m(J.mcp));
    add("pawF" + tag, m(J.mcp), m([9.6, 3.5, 0.9]), SIDE);
    add("femur" + tag, m(J.hip), m(J.stifle));
    add("tibia" + tag, m(J.stifle), m(J.hock));
    add("metatars" + tag, m(J.hock), m(J.mtp));
    add("pawH" + tag, m(J.mtp), m([-15.1, 3.6, 0.9]), SIDE);
  };
  limb(1, "L");
  limb(-1, "R");
  return out;
})();

export const BONE_INDEX: Record<string, number> = (() => {
  const m: Record<string, number> = {};
  BONES.forEach((b, i) => (m[b.name] = i));
  return m;
})();

/** x 落在哪一段脊柱上（脊柱 6 段，从颈根到臀） */
const spineBoneAt = (x: number): string => {
  for (let i = 0; i < 6; i++) if (x <= SPINE_PTS[i][0] && x >= SPINE_PTS[i + 1][0]) return "spine" + i;
  return x > SPINE_PTS[0][0] ? "spine0" : "spine5";
};

/**
 * 躯干站位表：[x, 背线 z, 腹线 z, 半宽, x 向半径]。
 * 背线平直（鬐甲最高、腰背略低、臀部下降），腹线在胸后明显收起（腰深只有胸深的 2/3）。
 */
const TRUNK: [number, number, number, number, number][] = [
  [10.6, 22.2, 15.6, 3.1, 2.8],
  [8.0, 24.2, 12.1, 4.5, 4.6],
  [4.7, 24.3, 11.5, 4.9, 5.0],
  [1.35, 24.2, 11.9, 4.9, 5.0],
  [-2.0, 24.2, 13.2, 4.5, 5.0],
  [-5.3, 24.1, 15.4, 4.2, 5.0],
  [-8.6, 24.0, 16.3, 3.9, 5.0],
  [-12.0, 23.6, 15.7, 4.1, 5.0],
  [-15.1, 22.9, 15.5, 4.5, 4.6],
  [-18.1, 22.0, 15.8, 4.0, 3.8],
  [-20.3, 21.2, 17.0, 3.0, 2.6]
];

/** 形体基元表（绑定姿态）。 */
export const PRIMS: Prim[] = (() => {
  const out: Prim[] = [];
  const cone = (a: V3, b: V3, ra: number, rb: number, bone: string, k: number, g: number) => out.push({ t: "cone", a, b, ra, rb, bone, k, g });
  const ell = (c: V3, r: V3, bone: string, k: number, g: number) => out.push({ t: "ell", c, r, bone, k, g });
  const both = (f: (m: (p: V3) => V3, tag: string, s: number) => void) => {
    f((p) => p, "L", 0);
    f(mirror, "R", 1);
  };

  /* —— 躯干：按站位表铺一条椭球链 —— */
  for (const [x, top, bot, hw, rx] of TRUNK) {
    ell([x, 0, (top + bot) / 2], [rx, hw, (top - bot) / 2], spineBoneAt(x), 1.0, G.trunk);
  }
  /* 肩胛顶：站立时在背线上鼓出两个小隆起（猫的肩胛浮在胸廓上），鬐甲因此是全身最高点 */
  both((m) => ell(m([8.2, 2.7, 24.0]), [3.2, 1.6, 1.6], "spine0", 1.0, G.trunk));
  /* 髂骨：臀部两侧各一个很浅的鼓包 */
  both((m) => ell(m([-14.4, 3.2, 22.7]), [2.4, 1.4, 1.5], "spine5", 1.0, G.trunk));

  /* —— 颈：短而斜，根部接肩胛、上端接枕骨 —— */
  cone([8.6, 0, 21.4], [12.2, 0, 23.9], 3.7, 3.2, "neck0", 1.8, G.neck);
  cone([12.2, 0, 23.9], [15.4, 0, 25.7], 3.2, 3.0, "neck1", 1.6, G.neck);
  /* 项部（后颈）：把枕骨到肩胛的背线填成一道连续的弧 —— 原来头比颈宽一倍，
     读成「球架在躯干前端」（趴姿与行走帧里最明显） */
  ell([10.4, 0, 24.3], [3.1, 3.4, 1.8], "neck0", 1.6, G.neck);
  ell([12.9, 0, 25.6], [3.1, 3.2, 1.9], "neck1", 1.6, G.neck);
  /* 喉：下颌与颈之间的过渡，颈粗了头才「坐」在肩上而不是浮在前面 */
  ell([13.6, 0, 23.2], [3.0, 2.8, 2.4], "neck1", 1.4, G.neck);

  /* —— 头：更宽更圆的颅腔 + 缩短的吻部 + 颧弓 + 下颌 —— */
  ell(h(-0.35, 0, 0.42), hr(4.25, 5.05, 3.95), "head", 1.2, G.head);
  /* 枕部：后脑勺略收，颈与头之间有转折 */
  ell(h(-2.7, 0, -0.45), hr(2.6, 3.5, 3.0), "head", 1.0, G.head);
  /* 颧弓 / 颊：在眼的下方把脸撑宽（正面是上宽下窄的楔形） */
  both((m) => ell(m(h(0.45, 3.5, -2.2)), hr(2.75, 1.95, 2.1), "head", 0.8, G.head));
  /* 吻部：只比颅腔前缘前伸约 1.5 cm（原来 2.3 cm，评审说「前突像狗」）；更宽更扁 */
  ell(h(3.3, 0, -1.75), hr(2.0, 2.5, 1.85), "head", 0.6, G.head);
  /* 胡须垫：吻部两侧两个清楚的圆鼓。幅度控制在 0.25 cm 左右 —— 鼓得太高会读成两颗贴在吻部旁边的白球，
     而且小鼓包上的毛丝会顺着毛流伸到鼓包背后被自己挡住，鼓包看起来是秃的 */
  both((m) => ell(m(h(3.7, 1.35, -2.3)), hr(1.4, 1.28, 1.05), "head", 0.75, G.head));
  /* 鼻梁：从明显低一截的「止」部斜下来，末端就是鼻镜 */
  cone(h(1.9, 0, 0.75), h(4.5, 0, -0.62), 1.15 * HS, 0.72 * HS, "head", 0.8, G.head);
  /* 眉弓：压在眼球上方，就是上眼睑 */
  both((m) => ell(m(h(2.2, 2.15, 1.1)), hr(1.7, 1.5, 0.95), "head", 0.7, G.head));
  /* 下颌（独立骨骼：张口用） */
  ell(h(3.3, 0, -3.45), hr(1.75, 1.5, 0.95), "jaw", 0.4, G.jaw);

  /* —— 前肢 —— */
  both((m, tag, s) => {
    const g = s === 0 ? G.legFL : G.legFR;
    /* 肩胛与肩部肌群：大部分肌肉质量在肩与胸壁，腿上细 */
    ell(m([9.2, 3.0, 20.2]), [3.9, 2.1, 4.8], "scap" + tag, 1.8, g);
    /* 肱骨 + 肱三头肌（上臂后缘的肌腹） */
    cone(m([12.4, 3.3, 19.0]), m([4.2, 3.7, 13.67]), 2.05, 1.75, "humerus" + tag, 0.5, g);
    ell(m([6.8, 3.5, 16.6]), [3.2, 1.7, 2.7], "humerus" + tag, 1.1, g);
    /* 肘：鹰嘴是一根向后上方收尖的骨点，不是一颗球（上一轮加大关节鼓包被读成「球形关节 / 关节人偶」） */
    cone(m([4.0, 3.7, 13.3]), m([3.1, 3.7, 14.5]), 1.2, 0.55, "humerus" + tag, 0.4, g);
    /* 前臂：三段，上粗下细（真猫前臂上段约 3.7 cm 宽、腕部约 2.3 cm） */
    cone(m([4.2, 3.7, 13.67]), m([4.9, 3.6, 10.6]), 2.1, 1.9, "radius" + tag, 0.35, g);
    cone(m([4.9, 3.6, 10.6]), m([5.5, 3.5, 8.0]), 1.9, 1.45, "radius" + tag, 0.35, g);
    cone(m([5.5, 3.5, 8.0]), m([6.0, 3.5, 6.0]), 1.45, 1.18, "radius" + tag, 0.35, g);
    /* 掌骨：腕部不另加鼓包，前臂收细到腕，掌骨再明显前倾，折角自然读出来 */
    cone(m([6.0, 3.5, 6.0]), m([7.8, 3.5, 2.4]), 1.18, 1.3, "metacarp" + tag, 0.3, g);
    /* 腕：很浅的一颗骨点（不加球，只让前臂 → 掌骨之间读得出一个折角） */
    ell(m([6.0, 3.5, 6.0]), [1.3, 1.22, 1.0], "radius" + tag, 0.35, g);
    ell(m([8.4, 3.5, 0.95]), [1.5, 1.55, 0.9], "pawF" + tag, 0.5, g);
    /* 四个圆趾：短而圆、趾间有沟（太细长读成玩偶手套的手指，太短读成毛球） */
    for (const dy of [-1.42, -0.48, 0.48, 1.42]) ell(m([9.7, 3.5 + dy, 0.66]), [0.9, 0.5, 0.62], "pawF" + tag, 0.45, g);
  });

  /* —— 后肢 —— */
  both((m, tag, s) => {
    const g = s === 0 ? G.legHL : G.legHR;
    /* 大腿：从髋到膝的扁肌群（只盖住这一段，不再盖住小腿 —— 后腿的 Z 字折角才读得出来） */
    ell(m([-12.7, 3.4, 16.6]), [5.4, 1.75, 5.0], "femur" + tag, 2.0, g);
    cone(m([-14.7, 3.6, 19.4]), m([-9.9, 4.2, 13.2]), 1.9, 1.7, "femur" + tag, 0.6, g);
    /* 臀：坐骨结节，站立时在臀后缘鼓出一个小角 */
    ell(m([-17.1, 3.1, 18.6]), [2.4, 1.5, 2.6], "femur" + tag, 1.3, g);
    /* 小腿：上段腓肠肌鼓出，下段收细到飞节 */
    cone(m([-9.9, 4.2, 13.2]), m([-14.1, 3.9, 11.0]), 2.05, 1.85, "tibia" + tag, 0.5, g);
    cone(m([-14.1, 3.9, 11.0]), m([-19.5, 3.6, 8.8]), 1.85, 1.2, "tibia" + tag, 0.4, g);
    /* 飞节：只留跟骨向后上方伸出的一根细长骨点 */
    cone(m([-19.5, 3.6, 8.8]), m([-20.7, 3.6, 11.1]), 1.0, 0.5, "metatars" + tag, 0.3, g);
    cone(m([-19.5, 3.6, 8.8]), m([-18.9, 3.6, 2.4]), 1.18, 1.3, "metatars" + tag, 0.3, g);
    ell(m([-18.0, 3.6, 0.95]), [1.5, 1.55, 0.9], "pawH" + tag, 0.5, g);
    for (const dy of [-1.42, -0.48, 0.48, 1.42]) ell(m([-16.6, 3.6 + dy, 0.66]), [0.9, 0.5, 0.62], "pawH" + tag, 0.45, g);
  });

  /* —— 尾：根粗梢细，段间几乎不融合（否则每个接头都会鼓出一圈） —— */
  for (let i = 0; i < 9; i++) {
    const u0 = i / 9;
    const u1 = (i + 1) / 9;
    const r0 = SIZE.tailR0 + (SIZE.tailR1 - SIZE.tailR0) * Math.pow(u0, 0.55);
    const r1 = SIZE.tailR0 + (SIZE.tailR1 - SIZE.tailR0) * Math.pow(u1, 0.55);
    cone(TAIL_PTS[i], TAIL_PTS[i + 1], r0, r1, "tail" + i, 0.3, G.tail);
  }
  return out;
})();

/** 胡须根（绑定坐标，左侧；右侧取镜像）：胡须垫外前方的表面 */
export const WHISKER_ROOT: V3 = [24.05, 2.38, 23.4];

/** 眼的朝向（单位向量）：向前外侧约 30°、略向上 —— 真猫的眼裂在头的前外侧，从侧面也看得见半个眼睛 */
export const eyeForward = (side: 1 | -1): V3 => {
  const v: V3 = [0.9, 0.43 * side, 0.05];
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
};

/**
 * 减法基元（椭球，可带旋转）：眼窝 —— 在眼球周围挖一个很浅的碟形，
 * 眼睑的边缘因此是一道台阶而不是眼球直接「粘」在头上。
 * 局部坐标：ax[0] = 眼的朝向（深度），ax[1] = 水平（宽），ax[2] = 竖直（高）。
 */
export const SUBS: { c: V3; r: V3; k: number; ax?: [V3, V3, V3] }[] = ([1, -1] as const).map((side) => {
  const f = eyeForward(side);
  const up0: V3 = [0, 0, 1];
  /* right = up × f */
  const rgt: V3 = [up0[1] * f[2] - up0[2] * f[1], up0[2] * f[0] - up0[0] * f[2], up0[0] * f[1] - up0[1] * f[0]];
  const rl = Math.hypot(rgt[0], rgt[1], rgt[2]);
  const R: V3 = [rgt[0] / rl, rgt[1] / rl, rgt[2] / rl];
  const U: V3 = [f[1] * R[2] - f[2] * R[1], f[2] * R[0] - f[0] * R[2], f[0] * R[1] - f[1] * R[0]];
  const c: V3 = [J.eye[0] + f[0] * 1.03, J.eye[1] + f[1] * 1.03, J.eye[2] + f[2] * 1.03];
  /* 眼窝的开口要跟眼裂（杏仁形）一样大：原来的 1.43 × 1.0 比眼裂大一圈，
     露出来的眼球在眼裂外又黑了一圈，读成「贴在毛里的平面圆片」 */
  return { c, r: [0.6, 1.2, 0.85] as V3, k: 0.3, ax: [f, R, U] as [V3, V3, V3] };
});

/** 包围盒（cm）：绑定姿态下所有基元的范围 */
export const BOUNDS = { min: [-50.0, -9.2, -0.6] as V3, max: [27.4, 9.2, 35.6] as V3 };

export { GROUP_K };
