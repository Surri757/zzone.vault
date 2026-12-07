/**
 * 「墨」封面活猫 · 行为模块的对外契约（纯类型，运行时零依赖）。
 * index.ts 原样再导出；渲染模块只依赖这里。
 *
 * 坐标与角度（全模块统一）：
 * - 舞台坐标 = CSS px：x 向右、y 向下；z / lift = 离纸高度（px，向上为正）。
 * - heading = atan2(dy, dx)：0 朝 +x，正方向 = 屏幕上顺时针（朝 +y 转）。
 * - 猫的「右侧」= (-sin heading, cos heading)；腿序固定 [前左, 前右, 后左, 后右]。
 * - scale = px / cm（1 cm = 1 个体型单位）：体型与步幅都按它缩放。
 */

/**
 * 次级动作通道：呼吸、眨眼、耳朵（抖动 / 转向）、胡须、脊背弓起、落爪重量。
 *
 * 新猫的适配层按这个画，**不依赖旧猫的 CatPose**（旧猫的契约保持原样不动）。
 * 与 CatPose 一样：对象每帧复用（要留存请自行深拷贝），所有字段每帧更新一次。
 *
 * 更新频率：与 `brain.update(dt, env)` 同频（调用方给多少帧就更新多少帧）；
 * `env.active === false`（影片期间）时整个通道冻结在最后一帧的值。
 */
export interface CatSecondary {
  /** 呼吸相位 0..1 的周期值（胸腔起伏用）：胸腔扩张 = sin(breath × 2π) × breathAmp */
  breath: number;
  /** 呼吸强度 0..1（静止时高、奔跑时低但更急促） */
  breathAmp: number;
  /** 眨眼闭合度 0..1（0 = 睁，1 = 完全闭）。睡 / 舔毛 / 啃咬时有基础闭合度，不为 0 */
  blink: number;
  /** [左, 右] 耳朵抖动偏移（弧度，瞬态）：偶尔单耳抖一下，落地重时两耳同抖；稳态为 0 */
  earTwitch: [number, number];
  /** [左, 右] 耳朵朝向目标（弧度，-1..1，朝向兴趣方向）：正 = 朝猫的右侧转；无兴趣时回落到 0 附近 */
  earTurn: [number, number];
  /** 胡须摆动 [-1, 1]：正 = 前倾（嗅探 / 专注），负 = 后收；含呼吸带动的微摆 */
  whisker: number;
  /** 脊背弓起量 0..1（伸懒腰 / 弓背 / 袭步收拢）：0 = 平背，1 = 弓到极限 */
  arch: number;
  /** 四只爪的落地重量 [左前, 右前, 左后, 右后]，0..1：落地瞬间冲高再回弹，稳态为 0 */
  pawWeight: [number, number, number, number];
}

/** 毛色与花纹状态（供渲染层画花纹；随时间缓慢变化） */
export interface CatCoat {
  /** 0 纯色 / 1 虎斑 / 2 奶牛 / 3 玳瑁 / 4 重点色 */
  pattern: number;
  /** 花纹随机种子（0..1 的小数，渲染层用它做噪声偏移）；连续变化（缓动逼近目标） */
  seed: number;
  /** 底色深浅 0..1（0 = 浅奶白，1 = 深墨）；连续变化（缓动逼近目标） */
  tone: number;
}

export interface CatPose {
  /** 根：身体中点（脊柱中点）的纸面投影；lift = 脊柱中点离纸高度 */
  root: { x: number; y: number; heading: number; lift: number };
  /** 脊柱关节：SPINE_JOINTS 个 [x,y,z] 平铺（0 = 颈根 … 末 = 臀 / 尾根） */
  spine: number[];
  /** 四条腿：foot = 足端 [x,y,z]；落地期间世界坐标冻结（不脚滑）。phase ∈ [0,1)：0 = 触地，0.5 = 离地，前半 = 支撑相 */
  legs: { foot: [number, number, number]; phase: number }[];
  /** 尾巴关节：TAIL_JOINTS 个 [x,y,z] 平铺（0 = 尾根 … 末 = 尾尖） */
  tail: number[];
  /** 头：yaw 相对身体朝向（与 heading 同向为正），pitch 正 = 鼻尖向下，roll 正 = 头向猫的左侧歪，jaw 0..1 张口 */
  head: { yaw: number; pitch: number; roll: number; jaw: number };
  /** 耳：[左, 右]；0 = 竖立，1 = 完全压平，负 = 前倾警觉 */
  ears: [number, number];
  /** px / cm */
  scale: number;
  /** 契约外的可选信号：身体绕脊柱轴的滚转（rad，正 = 腹面转向猫的左侧）；仅翻滚时非 0，渲染侧忽略也不影响其他行为 */
  roll?: number;
}

/** 足端落地事件（供脚印与水波）：radius = 爪半径 px，strength 0..1（冲刺最重，挪步最轻），t = env.now */
export interface FootEvent {
  x: number;
  y: number;
  radius: number;
  strength: number;
  t: number;
}

export interface CatEnv {
  /** 舞台尺寸 px */
  stage: { w: number; h: number };
  safe: { top: number; right: number; bottom: number; left: number };
  /** 每个字的包围盒 + 墨量（0..1，粗笔画字 ink 大）；ch / line 的编号由渲染侧给，行为侧只原样回传 */
  titleRects: { x: number; y: number; w: number; h: number; line: number; ch: number; ink: number }[];
  /** 控件命中区（Enter / Replay / Sound）：猫可路过，但不得驻留 */
  avoid: { x: number; y: number; w: number; h: number }[];
  /** 猫的体长（px，鼻尖 → 尾根）。给了就用它定体型（宿主按屏幕上的大小给） */
  catLen?: number;
  /** 秒 */
  now: number;
  /** false = 影片期间，猫不活动（姿态冻结、不产生事件、不消耗决策） */
  active: boolean;
}

/** 调试快照（契约外）：原型 HUD 与抓帧脚本用 */
export interface CatBrainDebug {
  state: string;
  t: number;
  stT: number;
  stDur: number;
  round: number;
  rollAt: number;
  /** 体长 / 秒 */
  speed: number;
  gait: string;
  hz: number;
  cyc: number;
  scale: number;
  bodyLen: number;
  charH: number;
  inkThick: number;
  /** 静止占比（窗口内 / 全程） */
  restRatio: number;
  restRatioAll: number;
  ignoreUntil: number;
  nextDecide: number;
  toyStreak: number;
  /** 空闲决策点 / 其中真正掷了骰的 / 掷出「理标题」的 / 等太久被放弃的 */
  decisions: number;
  rolls: number;
  toyYes: number;
  toyDropped: number;
  toy: string | null;
  frac: number[];
  until: number[];
  familiar: number[];
  lineFirst: boolean[];
  /** 肩 / 髋的纸面投影：[x,y] × 4（腿序同 legs），不变量检查用 */
  hips: number[];
  /** 四肢内收量 0..1（窄路径） */
  narrow: number;
  mouth: [number, number, number];
  feet: { x: number; y: number; z: number; planted: boolean; phase: number }[];
  log: string[];
}

export interface CatBrain {
  update(dt: number, env: CatEnv): CatPose;
  /** 本帧新落地事件（消费后由调用方清空；不清空时内部封顶 64 条） */
  footEvents: FootEvent[];
  /** 当前被啃的字及恢复时刻（ch / line 与 titleRects 一致，until = env.now 的时间轴） */
  bitten: { ch: number; line: number; until: number }[];
  /** 次级动作通道（每帧更新，对象复用）：新猫的适配层按这个画，不依赖旧猫的 CatPose */
  readonly secondary: CatSecondary;
  /** 毛色与花纹（随时间缓慢变化，对象复用）：渲染层按这个画花纹 */
  readonly coat: CatCoat;
  /** 当前行为名（调试与抓帧用） */
  state: string;
  dispose(): void;
  /** 契约外（可选）：抓帧 / 调试用。强制进入某个状态名，或 "toy:chew" / "toy:climb" / "toy:sleep" / "toy:runAlong" 强制一次玩具行为 */
  force?(name: string): boolean;
  /** 契约外（可选）：调试快照 */
  debug?(): CatBrainDebug;
}
