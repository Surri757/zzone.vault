/**
 * 真猫（短毛家猫）的解剖定义：关节位置、形体基元、骨骼。
 *
 * 单位 cm。坐标：x 向前（吻端）、y 向左、z 向上；原点在地面、脊柱中点正下方。
 * 站姿 = 绑定姿态（中性站立：四肢直立、头与背线齐平、尾向后自然下垂）。
 *
 * 比例取自调研与真猫侧面照（a03，Commons CC BY-SA 3.0）实测：
 *   体长（鼻尖→尾根）46 cm、肩高 25 cm（肩高/体长 ≈ 0.55）、胸骨高 12.1 cm、
 *   头长 ≈ 9.6 cm（颅长 8.94 cm + 毛）、耳高 ≈ 4.6 cm、尾长 ≈ 28 cm。
 * 四肢粗细按真猫照片里「腿长 : 腿宽 ≈ 2.2 : 1」定（含毛），不是骨架粗细。
 */

export type V3 = [number, number, number];

/** 颅心：头部所有基元与关节都以它为基准，整体调头位只改这一处。 */
export const HEAD: V3 = [18.8, 0, 25.3];
const h = (dx: number, dy: number, dz: number): V3 => [HEAD[0] + dx, HEAD[1] + dy, HEAD[2] + dz];

/** 关节（绑定姿态）。左右对称的只给左侧（y > 0），右侧取镜像。 */
export const J = {
  noseTip: h(5.0, 0, -1.2),
  /** 颅腔中心 */
  skull: HEAD,
  /** 枕骨（头的后端） */
  occiput: h(-4.5, 0, 0.1),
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
  /** 肘：藏在胸廓轮廓里（比胸底高），肱骨斜向后下、桡尺骨近乎竖直 */
  elbow: [5.0, 3.7, 15.0] as V3,
  /** 腕（掌腕关节） */
  carpus: [5.6, 3.5, 6.0] as V3,
  /** 掌趾关节（前爪的趾根） */
  mcp: [7.0, 3.5, 2.4] as V3,
  /** 前爪中心 */
  pawF: [8.2, 3.5, 1.1] as V3,

  /** 髋关节 */
  hip: [-17.2, 3.6, 19.4] as V3,
  /** 膝（后膝关节） */
  stifle: [-12.8, 4.2, 13.0] as V3,
  /** 飞节（跗关节） */
  hock: [-21.6, 3.6, 8.6] as V3,
  /** 跖趾关节 */
  mtp: [-20.2, 3.6, 2.4] as V3,
  /** 后爪中心 */
  pawH: [-19.0, 3.6, 1.1] as V3,

  /** 耳根中心（埋在头骨里一点：耳根两侧落在头骨表面上，露出来的耳廓才够宽） */
  earBase: h(-1.5, 2.5, 3.2),
  /** 眼球中心 */
  eye: h(3.1, 1.95, 0.1),
  /** 下颌关节 */
  jaw: h(-0.8, 0, -2.2),
  /** 嘴（吻端下缘） */
  mouth: h(4.5, 0, -2.8),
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
  headLen: 9.6,
  /** 头宽（含颊毛） */
  headW: 9.0,
  /** 耳高（含埋在头骨里的耳根） */
  earH: 5.3,
  /** 耳根宽 */
  earW: 5.2,
  /** 眼球半径 */
  eyeR: 0.95,
  /** 尾长 */
  tailLen: 28,
  /** 尾根 / 尾尖半径 */
  tailR0: 1.95,
  tailR1: 0.8,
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

/** 尾：10 个关节（9 段），绑定姿态下向后自然下垂。 */
export const TAIL_PTS: V3[] = (() => {
  const out: V3[] = [];
  for (let i = 0; i <= 9; i++) {
    const u = i / 9;
    /* 静止时尾巴从尾根向后下垂，尾尖微微上翘（不是一根直棍） */
    out.push([-23.0 - u * 27.4, 0, 21.6 - 8.0 * u + 4.0 * u * u * u]);
  }
  return out;
})();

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
  add("jaw", J.jaw, h(4.2, 0, -3.5), SIDE);
  /* 耳的参考轴用头部的前方（耳朵本身近乎竖直，用「上」会退化） */
  add("earL", J.earBase, h(-1.2, 4.0, 8.1), [1, 0, 0]);
  add("earR", mirror(J.earBase), h(-1.2, -4.0, 8.1), [1, 0, 0]);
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

  /* —— 躯干：胸廓深而窄、腹略收、臀部圆 —— */
  ell([5.4, 0, 18.6], [8.0, 5.3, 7.2], "spine1", 2.4, G.trunk);
  ell([0.2, 0, 19.1], [7.4, 5.1, 6.6], "spine2", 2.4, G.trunk);
  ell([-6.4, 0, 21.0], [7.4, 4.4, 4.7], "spine3", 2.4, G.trunk);
  ell([-12.6, 0, 20.5], [7.0, 4.6, 5.1], "spine4", 2.4, G.trunk);
  ell([-17.8, 0, 19.6], [6.0, 4.9, 5.6], "spine5", 2.2, G.trunk);
  /* 肩胛顶：站立时在背线上鼓出两个小隆起（猫的肩胛浮在胸廓上） */
  both((m) => ell(m([8.4, 2.5, 24.3]), [2.6, 1.5, 1.5], "spine0", 1.2, G.trunk));
  /* 胸前（胸骨柄）：只比前肢略靠前 */
  ell([10.0, 0, 18.4], [3.4, 3.6, 4.8], "spine0", 2.0, G.trunk);

  /* —— 颈：粗短，从肩部斜向上接到头 —— */
  cone([9.0, 0, 22.4], [12.3, 0, 24.3], 3.9, 3.3, "neck0", 1.6, G.neck);
  cone([12.3, 0, 24.3], [14.5, 0, 25.1], 3.3, 3.0, "neck1", 1.4, G.neck);

  /* —— 头 —— */
  ell(HEAD, [4.6, 4.5, 3.7], "head", 1.4, G.head);
  /* 颊：两侧的毛让脸显得宽 */
  both((m) => ell(m(h(0.2, 2.8, -1.9)), [3.0, 2.1, 2.3], "head", 1.2, G.head));
  /* 吻部 */
  ell(h(2.9, 0, -1.9), [2.0, 2.5, 1.9], "head", 1.0, G.head);
  /* 胡须垫 */
  both((m) => ell(m(h(3.4, 1.5, -2.4)), [1.2, 1.2, 1.05], "head", 0.7, G.head));
  /* 鼻梁 */
  cone(h(1.3, 0, 1.0), h(3.8, 0, -0.8), 1.2, 0.95, "head", 0.9, G.head);
  /* 眉弓 */
  both((m) => ell(m(h(2.0, 2.0, 1.3)), [1.5, 1.25, 0.85], "head", 0.8, G.head));
  /* 下颌（独立骨骼：张口用） */
  ell(h(2.6, 0, -3.5), [2.4, 1.6, 1.0], "jaw", 0.7, G.jaw);

  /* —— 前肢 —— */
  both((m, tag, s) => {
    const g = s === 0 ? G.legFL : G.legFR;
    /* 肩胛与肩部肌群：大部分肌肉质量在肩与胸壁，腿上细 */
    ell(m([9.4, 3.3, 20.6]), [4.4, 2.4, 5.6], "scap" + tag, 1.6, g);
    cone(m([12.4, 3.3, 19.0]), m([5.0, 3.7, 15.0]), 3.2, 2.7, "humerus" + tag, 0.5, g);
    cone(m([5.0, 3.7, 15.0]), m([5.6, 3.5, 6.0]), 2.6, 1.6, "radius" + tag, 0.35, g);
    /* 腕关节：一颗小鼓包 */
    ell(m([5.6, 3.5, 6.0]), [1.75, 1.7, 1.6], "metacarp" + tag, 0.3, g);
    cone(m([5.6, 3.5, 6.0]), m([7.0, 3.5, 2.4]), 1.6, 1.75, "metacarp" + tag, 0.3, g);
    ell(m([8.0, 3.5, 1.3]), [2.2, 2.0, 1.3], "pawF" + tag, 0.5, g);
    /* 四个趾 */
    for (const dy of [-1.15, -0.38, 0.38, 1.15]) ell(m([9.2, 3.5 + dy, 0.85]), [0.8, 0.5, 0.62], "pawF" + tag, 0.35, g);
  });

  /* —— 后肢 —— */
  both((m, tag, s) => {
    const g = s === 0 ? G.legHL : G.legHR;
    /* 大腿：宽而扁的肌群，从骨盆连到小腿 */
    ell(m([-15.0, 3.8, 16.2]), [6.2, 2.8, 7.0], "femur" + tag, 1.8, g);
    cone(m([-17.2, 3.6, 19.4]), m([-12.8, 4.2, 13.0]), 3.8, 2.9, "femur" + tag, 0.6, g);
    cone(m([-12.8, 4.2, 13.0]), m([-21.6, 3.6, 8.6]), 2.7, 1.45, "tibia" + tag, 0.4, g);
    /* 飞节：跗关节的鼓包 —— 猫后腿的「Z」字折角就靠它读出来 */
    ell(m([-21.6, 3.6, 8.6]), [1.9, 1.6, 1.7], "metatars" + tag, 0.3, g);
    cone(m([-21.6, 3.6, 8.6]), m([-20.2, 3.6, 2.4]), 1.45, 1.6, "metatars" + tag, 0.3, g);
    ell(m([-19.1, 3.6, 1.3]), [2.2, 1.95, 1.3], "pawH" + tag, 0.5, g);
    for (const dy of [-1.1, -0.37, 0.37, 1.1]) ell(m([-17.8, 3.6 + dy, 0.85]), [0.8, 0.5, 0.62], "pawH" + tag, 0.35, g);
  });

  /* —— 尾：根粗梢细；段间几乎不融合（否则每个接头都会鼓出一圈） —— */
  for (let i = 0; i < 9; i++) {
    const u0 = i / 9;
    const u1 = (i + 1) / 9;
    const r0 = SIZE.tailR0 + (SIZE.tailR1 - SIZE.tailR0) * Math.pow(u0, 0.8);
    const r1 = SIZE.tailR0 + (SIZE.tailR1 - SIZE.tailR0) * Math.pow(u1, 0.8);
    cone(TAIL_PTS[i], TAIL_PTS[i + 1], r0, r1, "tail" + i, 0.04, G.tail);
  }
  return out;
})();

/** 减法基元（椭球）：眼窝 —— 让眼球嵌在眼睑里，而不是浮在头骨外面。 */
export const SUBS: { c: V3; r: V3; k: number }[] = [
  { c: h(3.65, 1.95, 0.1), r: [0.95, 1.02, 0.85], k: 0.25 },
  { c: h(3.65, -1.95, 0.1), r: [0.95, 1.02, 0.85], k: 0.25 }
];

/** 包围盒（cm）：绑定姿态下所有基元的范围 */
export const BOUNDS = { min: [-52.5, -8.6, -0.6] as V3, max: [26.2, 8.6, 34.6] as V3 };

export { GROUP_K };
