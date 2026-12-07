/**
 * 真猫（短毛家猫）的解剖定义：关节位置、形体基元、骨骼。
 *
 * 单位 cm。坐标：x 向前（吻端）、y 向左、z 向上；原点在地面、脊柱中点正下方。
 * 站姿 = 绑定姿态（中性站立：四肢直立、头与背线齐平、尾向后自然下垂）。
 *
 * 比例取自调研与真猫侧面照（a03，Commons CC BY-SA 3.0）实测：
 *   体长（鼻尖→尾根）46 cm、肩高 25 cm（肩高/体长 ≈ 0.55）、胸骨高 12.1 cm、
 *   头长 ≈ 9.6 cm（颅长 8.94 cm + 毛）、耳高 ≈ 4.6 cm、尾长 ≈ 28 cm。
 *
 * 第四轮盲测后按账号所有者与评审意见重调：
 *   躯干不再是等粗管子（胸深 12.9 cm、腹线收到 16.6 cm、肩胛顶与髋骨在背线上鼓出）；
 *   四肢有明确的肘 / 腕 / 飞节与肌肉体块（前臂上粗下细、小腿收细、飞节鼓包）；
 *   头更大更圆、吻部清楚、耳根宽耳尖圆、颈收细。
 */

export type V3 = [number, number, number];

/** 颅心：头部所有基元与关节都以它为基准，整体调头位只改这一处。 */
export const HEAD: V3 = [18.4, 0, 25.3];
const h = (dx: number, dy: number, dz: number): V3 => [HEAD[0] + dx, HEAD[1] + dy, HEAD[2] + dz];

/** 关节（绑定姿态）。左右对称的只给左侧（y > 0），右侧取镜像。 */
export const J = {
  noseTip: h(6.4, 0, -1.3),
  /** 颅腔中心 */
  skull: HEAD,
  /** 枕骨（头的后端） */
  occiput: h(-5.0, 0, 0.1),
  /** 颈根（第 7 颈椎） */
  neckBase: [10.2, 0, 23.2] as V3,
  /** 鬐甲（肩胛顶） */
  withers: [7.6, 0, 24.8] as V3,
  /** 脊柱中点 */
  spineMid: [0, 0, 23.6] as V3,
  /** 尾根 */
  tailBase: [-23.0, 0, 21.6] as V3,

  /** 肩关节（肱骨头）：在胸前部、肘的上前方 —— 肱骨斜向后下，猫的前肢是「折」的，
   *  骨链比可见的腿长得多，步幅才够得着真猫的 1.1 倍体长 */
  shoulder: [12.4, 3.3, 19.0] as V3,
  /** 肘：就在胸底边缘（比胸底略高），肱骨斜向后下、桡尺骨近乎竖直 ——
   *  肘是前腿与胸廓交界处的那个折角，埋在胸廓里就只剩一根直柱 */
  elbow: [3.35, 3.7, 13.67] as V3,
  /** 腕（掌腕关节） */
  carpus: [5.6, 3.5, 6.0] as V3,
  /** 掌趾关节（前爪的趾根） */
  mcp: [7.0, 3.5, 2.4] as V3,
  /** 前爪中心 */
  pawF: [8.2, 3.5, 1.1] as V3,

  /** 髋关节 */
  hip: [-17.2, 3.6, 19.4] as V3,
  /** 膝（后膝关节）：明显在髋的前下方 */
  stifle: [-11.8, 4.2, 13.2] as V3,
  /** 飞节（跗关节）：明显在膝的后下方 —— 后腿的「Z」字折角就靠这两个点读出来 */
  hock: [-23.0, 3.6, 8.8] as V3,
  /** 跖趾关节 */
  mtp: [-21.4, 3.6, 2.4] as V3,
  /** 后爪中心 */
  pawH: [-20.0, 3.6, 1.1] as V3,

  /** 耳根中心（埋在头骨里：耳根两端都落在头骨表面上，露出来的耳廓才够宽、不会悬空） */
  earBase: h(-1.3, 2.2, 2.6),
  /** 眼球中心 */
  eye: h(3.6, 2.7, 0.3),
  /** 下颌关节 */
  jaw: h(-0.8, 0, -2.3),
  /** 嘴（吻端下缘） */
  mouth: h(5.7, 0, -2.9),
} as const;

export const mirror = (p: V3): V3 => [p[0], -p[1], p[2]];

/** 体型总览（cm） */
export const SIZE = {
  /** 鼻尖 → 尾根 */
  bodyLen: 46,
  /** 肩高（鬐甲） */
  withersH: 25,
  /** 胸骨（胸底）离地 */
  sternumH: 12.1,
  /** 头长（鼻尖 → 枕骨） */
  headLen: 11.4,
  /** 头宽（含颊毛） */
  headW: 10.6,
  /** 耳高（含埋在头骨里的耳根；露在头骨外约 4.4 cm） */
  earH: 6.8,
  /** 耳根宽 */
  earW: 5.8,
  /** 眼球半径 */
  eyeR: 1.0,
  /** 尾长 */
  tailLen: 28,
  /** 尾根 / 尾尖半径 */
  tailR0: 2.1,
  tailR1: 0.8,
  /** 毛长（shell 毛发） */
  furLen: 1.1,
} as const;

/** 形体基元：圆锥胶囊（两个半径）或椭球；每个基元绑定一根骨骼与一个融合组。 */
export type Prim =
  | { t: "cone"; a: V3; b: V3; ra: number; rb: number; bone: string; k: number; g: number }
  | { t: "ell"; c: V3; r: V3; bone: string; k: number; g: number };

/** 融合组：组内用各自的 k 平滑并集，组间用 GROUP_K。 */
export const G = { trunk: 0, neck: 1, head: 2, jaw: 3, legFL: 4, legFR: 5, legHL: 6, legHR: 7, tail: 8 } as const;
const GROUP_K: Record<number, number> = {
  [G.trunk]: 0,
  [G.neck]: 2.2,
  [G.head]: 1.5,
  [G.jaw]: 0.8,
  [G.legFL]: 1.7,
  [G.legFR]: 1.7,
  [G.legHL]: 1.9,
  [G.legHR]: 1.9,
  [G.tail]: 1.3,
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
  [4.67, 0, 23.9],
  [-0.87, 0, 23.7],
  [-6.4, 0, 23.5],
  [-11.93, 0, 23.3],
  [-17.47, 0, 22.9],
  [-23.0, 0, 21.6]
];

/** 尾：10 个关节（9 段），绑定姿态下自然下垂、尾尖微翘（站姿的尾巴是一道弧，不是一根棍子）。 */
export const TAIL_PTS: V3[] = [
  [-23.0, 0, 21.6],
  [-27.5, 0, 21.1],
  [-32.0, 0, 19.8],
  [-36.1, 0, 17.5],
  [-39.3, 0, 15.0],
  [-41.7, 0, 13.0],
  [-43.6, 0, 12.0],
  [-45.4, 0, 12.2],
  [-47.1, 0, 13.1],
  [-48.6, 0, 14.4]
];

export const BONES: BoneDef[] = (() => {
  const out: BoneDef[] = [];
  const add = (name: string, head: V3, tail: V3, up: V3 = UP) => out.push({ name, head, tail, up });
  /* 脊柱：spine0 = 颈根段 … spine5 = 臀段 */
  for (let i = 0; i < 6; i++) add("spine" + i, SPINE_PTS[i], SPINE_PTS[i + 1]);
  /* 颈：两段，从颈根到枕骨 */
  const n0: V3 = [10.2, 0, 23.2];
  const n1: V3 = [12.3, 0, 24.3];
  add("neck0", n0, n1);
  add("neck1", n1, J.occiput);
  add("head", J.occiput, J.noseTip);
  add("jaw", J.jaw, h(5.1, 0, -3.7), SIDE);
  /* 耳的参考轴用头部的前方（耳朵本身近乎竖直，用「上」会退化） */
  add("earL", J.earBase, h(-1.0, 4.3, 8.7), [1, 0, 0]);
  add("earR", mirror(J.earBase), h(-1.0, -4.3, 8.7), [1, 0, 0]);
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
    add("pawH" + tag, m(J.mtp), m([-17.6, 3.6, 0.9]), SIDE);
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

/** 形体基元表（绑定姿态）。 */
export const PRIMS: Prim[] = (() => {
  const out: Prim[] = [];
  const cone = (a: V3, b: V3, ra: number, rb: number, bone: string, k: number, g: number) => out.push({ t: "cone", a, b, ra, rb, bone, k, g });
  const ell = (c: V3, r: V3, bone: string, k: number, g: number) => out.push({ t: "ell", c, r, bone, k, g });
  const both = (f: (m: (p: V3) => V3, tag: string, s: number) => void) => {
    f((p) => p, "L", 0);
    f(mirror, "R", 1);
  };

  /* —— 躯干：胸廓深而窄、腹线明显收起、臀部圆 —— */
  ell([4.6, 0, 18.4], [7.6, 5.0, 6.2], "spine1", 2.4, G.trunk);
  ell([0.0, 0, 19.2], [7.2, 4.8, 5.8], "spine2", 2.4, G.trunk);
  ell([-7.0, 0, 21.0], [7.4, 4.3, 4.4], "spine3", 2.4, G.trunk);
  ell([-13.0, 0, 20.8], [6.4, 4.0, 4.6], "spine4", 2.4, G.trunk);
  ell([-17.6, 0, 19.8], [6.0, 4.9, 5.6], "spine5", 2.2, G.trunk);
  /* 胸前（胸骨柄）：只比前肢略靠前 */
  ell([9.2, 0, 18.2], [3.0, 3.4, 4.7], "spine0", 2.0, G.trunk);
  /* 肩胛顶：站立时在背线上鼓出两个小隆起（猫的肩胛浮在胸廓上） */
  both((m) => ell(m([8.2, 2.7, 24.2]), [2.4, 1.2, 1.2], "spine0", 1.2, G.trunk));
  /* 髋骨：臀部两侧各一个鼓包 */
  both((m) => ell(m([-16.4, 3.3, 24.1]), [1.8, 1.1, 1.2], "spine5", 1.2, G.trunk));

  /* —— 颈：细一些，让头与肩之间看得出颈 —— */
  cone([9.0, 0, 21.6], [12.3, 0, 23.6], 2.9, 2.4, "neck0", 2.0, G.neck);
  cone([12.3, 0, 23.6], [14.3, 0, 24.9], 2.4, 2.25, "neck1", 1.8, G.neck);

  /* —— 头：更大更圆，吻部清楚 —— */
  ell(HEAD, [5.5, 5.3, 4.6], "head", 1.4, G.head);
  /* 颊：两侧的毛让脸显得宽 */
  both((m) => ell(m(h(0.2, 3.3, -1.9)), [3.2, 2.2, 2.6], "head", 1.2, G.head));
  /* 吻部：比颅腔前缘突出约 0.9 cm —— 真猫的吻部是脸上一块清楚的凸起 */
  ell(h(4.1, 0, -1.9), [2.2, 2.7, 1.65], "head", 1.0, G.head);
  /* 胡须垫 */
  both((m) => ell(m(h(4.8, 1.5, -2.4)), [1.4, 1.3, 1.0], "head", 0.7, G.head));
  /* 鼻梁 */
  cone(h(1.5, 0, 1.3), h(5.3, 0, -0.6), 1.3, 1.0, "head", 0.9, G.head);
  /* 眉弓 */
  both((m) => ell(m(h(2.4, 2.7, 1.7)), [1.6, 1.3, 0.9], "head", 0.8, G.head));
  /* 下颌（独立骨骼：张口用） */
  ell(h(3.7, 0, -3.7), [2.0, 1.5, 1.0], "jaw", 0.7, G.jaw);

  /* —— 前肢 —— */
  both((m, tag, s) => {
    const g = s === 0 ? G.legFL : G.legFR;
    /* 肩胛与肩部肌群：大部分肌肉质量在肩与胸壁，腿上细 */
    ell(m([9.4, 3.4, 19.6]), [3.6, 2.2, 4.6], "scap" + tag, 1.6, g);
    cone(m([12.4, 3.3, 19.0]), m([3.35, 3.7, 13.67]), 2.7, 2.2, "humerus" + tag, 0.5, g);
    /* 肘：胸底边缘的一颗鼓包（肘关节在胸底上方约 1.5 cm，鼓包的下缘露在胸底下面） */
    ell(m([3.35, 3.7, 12.6]), [1.8, 1.6, 1.9], "humerus" + tag, 0.5, g);
    /* 前臂：上粗下细（真猫前臂上段约 4 cm 宽、腕部约 2.5 cm） */
    cone(m([3.35, 3.7, 13.67]), m([5.6, 3.5, 6.0]), 2.3, 1.0, "radius" + tag, 0.35, g);
    /* 腕关节：只是一点骨性的收窄，不做成球 */
    ell(m([5.6, 3.5, 6.0]), [1.2, 1.15, 1.25], "metacarp" + tag, 0.3, g);
    cone(m([5.6, 3.5, 6.0]), m([7.0, 3.5, 2.4]), 1.0, 1.25, "metacarp" + tag, 0.3, g);
    ell(m([8.0, 3.5, 1.1]), [2.2, 1.85, 1.0], "pawF" + tag, 0.5, g);
    /* 四个趾：扁长的趾头，爪是「手套」而不是球 */
    for (const dy of [-1.25, -0.42, 0.42, 1.25]) ell(m([9.3, 3.5 + dy, 0.72]), [1.0, 0.5, 0.55], "pawF" + tag, 0.35, g);
  });

  /* —— 后肢 —— */
  both((m, tag, s) => {
    const g = s === 0 ? G.legHL : G.legHR;
    /* 大腿：宽而扁的肌群，从骨盆连到小腿 */
    ell(m([-15.0, 3.9, 15.8]), [6.0, 1.9, 6.2], "femur" + tag, 2.6, g);
    cone(m([-17.2, 3.6, 19.4]), m([-11.8, 4.2, 13.2]), 3.0, 2.3, "femur" + tag, 0.6, g);
    /* 膝 */
    ell(m([-11.6, 4.2, 13.0]), [1.7, 1.6, 1.7], "femur" + tag, 0.5, g);
    /* 小腿：上粗下细 */
    cone(m([-11.8, 4.2, 13.2]), m([-23.0, 3.6, 8.8]), 2.4, 1.0, "tibia" + tag, 0.4, g);
    /* 飞节：跟骨向后上方伸出的一根细长骨点 + 一点关节，不是一个球 */
    cone(m([-23.0, 3.6, 8.8]), m([-24.1, 3.6, 10.9]), 1.0, 0.55, "metatars" + tag, 0.3, g);
    ell(m([-23.0, 3.6, 8.8]), [1.25, 1.15, 1.4], "metatars" + tag, 0.3, g);
    cone(m([-23.0, 3.6, 8.8]), m([-21.4, 3.6, 2.4]), 1.0, 1.25, "metatars" + tag, 0.3, g);
    ell(m([-20.1, 3.6, 1.1]), [2.2, 1.85, 1.0], "pawH" + tag, 0.5, g);
    for (const dy of [-1.2, -0.4, 0.4, 1.2]) ell(m([-18.7, 3.6 + dy, 0.72]), [1.0, 0.5, 0.55], "pawH" + tag, 0.35, g);
  });

  /* —— 尾：根粗梢细，段间几乎不融合（否则每个接头都会鼓出一圈） —— */
  for (let i = 0; i < 9; i++) {
    const u0 = i / 9;
    const u1 = (i + 1) / 9;
    const r0 = SIZE.tailR0 + (SIZE.tailR1 - SIZE.tailR0) * Math.pow(u0, 0.6);
    const r1 = SIZE.tailR0 + (SIZE.tailR1 - SIZE.tailR0) * Math.pow(u1, 0.6);
    cone(TAIL_PTS[i], TAIL_PTS[i + 1], r0, r1, "tail" + i, 0.3, G.tail);
  }
  return out;
})();

/**
 * 减法基元（椭球）：眼窝 —— 让眼球嵌在眼睑里，而不是浮在头骨外面。
 * 眼窝比眼球小一圈（横 1.84 × 竖 1.16 cm 的开口）：真猫的眼裂是杏仁形，虹膜上下被眼睑盖住，
 * 只有竖瞳从下眼睑一直顶到上眼睑。
 */
export const SUBS: { c: V3; r: V3; k: number }[] = [
  { c: h(3.9, 2.75, 0.3), r: [1.0, 0.92, 0.50], k: 0.25 },
  { c: h(3.9, -2.75, 0.3), r: [1.0, 0.92, 0.50], k: 0.25 }
];

/** 包围盒（cm）：绑定姿态下所有基元的范围 */
export const BOUNDS = { min: [-52.5, -9.2, -0.6] as V3, max: [26.6, 9.2, 35.2] as V3 };

export { GROUP_K };
