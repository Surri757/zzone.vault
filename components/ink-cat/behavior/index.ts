/**
 * 「墨」封面活猫 · 行为模块入口：把状态机、运动、姿态、足端规划与弹簧尾装配成
 * 「给定环境 → 姿态 + 足端事件 + 被啃字表」。
 *
 * 用法：
 *   const brain = createCatBrain({ seed });
 *   每帧：const pose = brain.update(dt, env);
 *         消费 brain.footEvents 后清空；读 brain.bitten 画被啃的字；brain.state 供调试。
 *
 * 纪律：姿态对象每帧复用（渲染侧即取即用，要留存请自行深拷贝）；
 * 影片期间（env.active === false）姿态冻结、不产生事件、不消耗决策。
 */
import { GAITS, LEG_FL, LEG_FR, makeFeet, pickGait, stepFeet, strideHz, type FootCtx, type FootState, type GaitName } from "./gait";
import { BODY, SPINE_JOINTS, TAIL_JOINTS, bodyScale, charHeight } from "./metrics";
import { inkSurface, inkThickness } from "./ik";
import { TailChain, type TailDrive } from "./tail";
import { POSTURES, driveSprings, makeSprings, readSprings, type PostureT } from "./posture";
import { RULES, ToyBudget, escapeAvoid, hitAvoid, inBox, pickRoamTarget, safeBox, spotOk } from "./rules";
import { IDLE, MOVING, RestBudget, TIMING, afterGroomNext, afterLookNext, afterSitNext, afterStandNext, arriveNext, type StateName } from "./fsm";
import { chewPose, climbPhase, pickLieSpot, planToy, planToyKind, type ChewPose, type ClimbPhase, type ToyKind, type ToySite } from "./toys";
import { TAU, angleDiff, clamp, clamp01, createRng, damp, dampAngle, easeOut, lerp, noise1, smooth, smoother, springStep, type Spring } from "./math";
import { CoatState } from "./coat";
import { breathLift, makeSecondary, stepSecondary } from "./secondary";
import { makePersonality, resolveSeed } from "./variety";
import type { CatBrain, CatBrainDebug, CatEnv, CatPose, FootEvent } from "./types";

export type { CatEnv, CatPose, FootEvent, CatBrain, CatBrainDebug, CatSecondary, CatCoat } from "./types";
export { COAT_PATTERNS, COAT_SWAP_MAX, COAT_SWAP_MIN } from "./coat";
export { makePersonality, resolveSeed } from "./variety";
export { BODY, LEG_COUNT, SPINE_JOINTS, TAIL_JOINTS, bodyScale, charHeight } from "./metrics";
export { GAITS, LEG_FL, LEG_FR, LEG_HL, LEG_HR, pickGait, strideHz } from "./gait";
export { solveTwoBone, inkCoverage, inkSurface, inkThickness } from "./ik";
export { RULES } from "./rules";
export { createRng } from "./math";
export { TIMING, ODDS } from "./fsm";

interface Goal {
  x: number;
  y: number;
  /** 到位半径 px */
  r: number;
  /** 是否走向玩具 */
  toy: boolean;
}

const TOY_FORCE: Record<string, ToyKind> = {
  "toy:chew": "chew",
  "toy:climb": "climb",
  "toy:sleep": "sleep",
  "toy:runAlong": "runAlong"
};

const DEFAULT_DUR: Record<StateName, number> = {
  run: TIMING.runMax,
  decel: TIMING.decel,
  sit: 5,
  stand: 5,
  groom: 3,
  look: 3,
  lie: 6,
  sleep: 12,
  roll: 3,
  stretch: 3,
  chew: 5,
  climb: 3.5,
  runAlong: 3
};

export function createCatBrain(opts: { seed?: number; start?: { x: number; y: number; heading?: number } } = {}): CatBrain {
  /* 没给种子 = 时间种子：每次进入封面都不同；给了种子 = 完全可复现（抓帧 / 回归用） */
  const seed = resolveSeed(opts.seed);
  /* 宿主指定的入场点（舞台坐标）：夹进漫游安全区、不压控件才采用，否则回落到 findStart */
  const startHint = opts.start ? { x: opts.start.x, y: opts.start.y, heading: opts.start.heading } : null;
  const rng = createRng(seed);
  /* 性格：转移概率 / 停留节奏 / 速度档 / 玩具兴趣，每次进入封面都不同（都在安全边界内） */
  const persona = makePersonality(rng);
  const secondary = makeSecondary();
  const coat = new CoatState(rng, 0);
  const landed: { leg: number; strength: number }[] = [];
  let archCmNow = 0;
  let attnT = 0;
  let attn: { x: number; y: number } | null = null;
  const budget = new ToyBudget();
  const rest = new RestBudget();
  const tail = new TailChain(seed);
  const feet = makeFeet();
  const footCtx: FootCtx = { mode: "posture" };
  const springs = makeSprings(POSTURES.sit);
  const P: PostureT = { ...POSTURES.sit };
  const tgt: PostureT = { ...POSTURES.sit };
  const headYaw: Spring = { x: 0, v: 0 };
  const headPitch: Spring = { x: 0, v: 0 };
  const headRoll: Spring = { x: 0, v: 0 };
  const jaw: Spring = { x: 0, v: 0 };
  const earL: Spring = { x: 0, v: 0 };
  const earR: Spring = { x: 0, v: 0 };
  const drive: TailDrive = { yaw: 0, pitch: 0, curlYaw: 0, curlPitch: 0, balance: 0, lash: 0, slack: 0.5 };
  const chew: ChewPose = { yaw: 0, roll: 0, pitch: 0, jaw: 0, cycle: 0, biting: false };
  const climbPh: ClimbPhase = { stage: 0, k: 0 };
  const hips: number[] = [0, 0, 0, 0, 0, 0, 0, 0];
  /** 肩 / 髋关节位置 [x,y,z] × 4（z = 脊柱节点高度 − 关节下沉）：足端可达范围按它算 */
  const jointPos: number[] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  /** 关节相对脊柱节点的下沉（cm）：渲染腿长 46 单位、关节再下沉 7 单位，7 / 2.1 = 3.33 cm */
  /** 肩关节相对颈根（脊柱第 0 关节）的位置：真猫的肩关节在胸前部，比颈根还靠前 2.2 cm */
  const SHOULDER_U = -0.4;
  const homes: number[] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const footEvents: FootEvent[] = [];
  const bitten: { ch: number; line: number; until: number }[] = [];
  const log: string[] = [];
  const pose: CatPose = {
    root: { x: 0, y: 0, heading: 0, lift: 0 },
    spine: new Array(SPINE_JOINTS * 3).fill(0),
    legs: [0, 1, 2, 3].map(() => ({ foot: [0, 0, 0] as [number, number, number], phase: 0.25 })),
    tail: new Array(TAIL_JOINTS * 3).fill(0),
    head: { yaw: 0, pitch: 0, roll: 0, jaw: 0 },
    ears: [0, 0],
    scale: 1,
    roll: 0
  };

  let disposed = false;
  let inited = false;
  let firstFrame = true;
  let envRef: CatEnv | null = null;
  let now = 0;
  let lastEnvNow = -1;
  let cur: StateName = "sit";
  let stT = 0;
  let stDur = DEFAULT_DUR.sit;
  let round = 0;
  let rollAt = 3;
  let lieExt = 0;
  let px = 0;
  let py = 0;
  let heading = 0;
  let speed = 0;
  let cruise = 0;
  let decelV0 = 0;
  let turnRate = 0;
  let cyc = 0;
  let hz = 1.4;
  let gait: GaitName = "walk";
  let scale = 1;
  let bodyLen = BODY.len;
  let charH = 40;
  let inkThick = 1.5;
  let ground = 0;
  let hop = 0;
  let narrow = 0;
  let stageSig = "";
  let goal: Goal | null = null;
  let faceTo: number | null = null;
  let toy: ToySite | null = null;
  let pendingToy: ToySite | null = null;
  let pendingTries = 0;
  let toyStreak = 0;
  let ignoreUntil = 0;
  let nextDecide = 0;
  let lookYaw = 0;
  let lookT = 0;
  let pawUp = -1;
  let rollDir = 1;
  let biteCycle = -1;
  let air = false;
  let climbStage = 0;
  let climbPrev = 0;
  let cFromX = 0;
  let cFromY = 0;
  let cOnX = 0;
  let cOnY = 0;
  let cWalkX = 0;
  let cDownX = 0;
  let cDownY = 0;
  let walkHeading = 0;
  let avoidT = 0;
  let pendingRun = false;
  let deferrals = 0;
  let nDecide = 0;
  let nRoll = 0;
  let nYes = 0;
  let nDrop = 0;

  function note(msg: string): void {
    log.push(now.toFixed(1) + " " + msg);
    if (log.length > 48) log.shift();
  }

  function defaultDur(name: StateName): number {
    /* 节奏系数只作用于静止状态：跑 / 减速 / 沿字跑 / 爬的时长是硬约束（单次奔跑 ≤ 3 s），不缩放 */
    const k = persona.tempo;
    switch (name) {
      case "sit":
        return rng.range(TIMING.sitMin * k, TIMING.sitMax * k);
      case "stand":
        return rng.range(TIMING.standMin * k, TIMING.standMax * k);
      case "groom":
        return rng.range(TIMING.groomMin * k, TIMING.groomMax * k);
      case "look":
        return rng.range(TIMING.lookMin * k, TIMING.lookMax * k);
      case "lie":
        return rng.range(TIMING.lieMin * k, TIMING.lieMax * k);
      case "roll":
        return rng.range(TIMING.rollMin * k, TIMING.rollMax * k);
      case "stretch":
        return rng.range(TIMING.stretchMin, TIMING.stretchMax);
      default:
        return DEFAULT_DUR[name];
    }
  }

  function enter(name: StateName, dur?: number): void {
    cur = name;
    stT = 0;
    stDur = dur ?? defaultDur(name);
    brain.state = name;
    note(name);
    if (name !== "groom") pawUp = -1;
    if (name !== "stand") pendingRun = false;
    if (name !== "climb") {
      air = false;
      climbStage = 0;
      climbPrev = 0;
    }
    if (name === "look") {
      lookT = 0;
      lookYaw = rng.range(-1, 1);
    } else if (name === "groom") {
      pawUp = rng.chance(0.7) ? (rng.chance(0.5) ? LEG_FL : LEG_FR) : -1;
    } else if (name === "roll") {
      rollDir = rng.chance(0.5) ? 1 : -1;
    } else if (name === "decel") {
      decelV0 = speed;
    } else if (name === "chew") {
      biteCycle = -1;
    } else if (name === "climb") {
      prepClimb();
    }
  }

  function findStart(env: CatEnv): { x: number; y: number } {
    const b = safeBox(env, bodyLen * 0.82);
    let bottom = -1;
    for (const r of env.titleRects) bottom = Math.max(bottom, r.y + r.h);
    const cands: [number, number][] = [];
    if (bottom > 0) {
      cands.push([b.x + b.w * 0.3, bottom + bodyLen * 0.9]);
      cands.push([b.x + b.w * 0.7, bottom + bodyLen * 0.9]);
    }
    cands.push([b.x + b.w * 0.35, b.y + b.h * 0.62]);
    cands.push([b.x + b.w * 0.5, b.y + b.h * 0.5]);
    for (const c of cands) if (spotOk(env, c[0], c[1], bodyLen * 0.5)) return { x: c[0], y: c[1] };
    return { x: b.x + b.w * 0.5, y: b.y + b.h * 0.6 };
  }

  /** 把四只爪直接放到当前姿态的家位上（初始化 / 视口变化时用，不产生事件） */
  function settleFeet(env: CatEnv): void {
    layoutFeet();
    for (let i = 0; i < 4; i++) {
      const f = feet[i];
      f.x = homes[i * 3];
      f.y = homes[i * 3 + 1];
      f.z = inkSurface(env, f.x, f.y, inkThick) + homes[i * 3 + 2];
      f.planted = true;
      f.phase = 0.25;
      f.wait = 1;
      f.fromX = f.x;
      f.fromY = f.y;
      f.toX = f.x;
      f.toY = f.y;
      f.plants[0] = f.x;
      f.plants[1] = f.y;
      f.plants[2] = f.x;
      f.plants[3] = f.y;
    }
    footCtx.mode = "posture";
  }

  function syncEnv(env: CatEnv): void {
    budget.sync(env);
    const sig = env.stage.w + "x" + env.stage.h + "|" + env.safe.top + "," + env.safe.right + "," + env.safe.bottom + "," + env.safe.left;
    if (sig !== stageSig) {
      stageSig = sig;
      scale = bodyScale(env);
      bodyLen = BODY.len * scale;
      charH = charHeight(env);
      inkThick = inkThickness(charH);
      pose.scale = scale;
      const b = safeBox(env, bodyLen * 0.72);
      if (!inited) {
        let s = findStart(env);
        let h0 = 0;
        if (startHint) {
          const b2 = safeBox(env, bodyLen * 0.82);
          const hx = clamp(startHint.x, b2.x, b2.x + b2.w);
          const hy = clamp(startHint.y, b2.y, b2.y + b2.h);
          if (!hitAvoid(env, hx, hy, bodyLen * 0.45)) {
            s = { x: hx, y: hy };
            if (typeof startHint.heading === "number" && isFinite(startHint.heading)) h0 = startHint.heading;
          }
        }
        px = s.x;
        py = s.y;
        heading = h0;
      } else {
        /* 视口变了：收回安全区、丢掉旧目标、足端重新落位 */
        px = clamp(px, b.x, b.x + b.w);
        py = clamp(py, b.y, b.y + b.h);
        if (hitAvoid(env, px, py, bodyLen * 0.4)) {
          const s = findStart(env);
          px = s.x;
          py = s.y;
        }
        goal = null;
        toy = null;
        pendingToy = null;
      }
      readSprings(springs, P);
      buildSpine();
      settleFeet(env);
      inited = true;
    }
  }

  function startRun(env: CatEnv): void {
    /* 速度档：走 / 小跑 / 冲刺（走比跑多）。权重与速度区间每次进入封面都不同，但都夹在安全范围内 */
    const r = rng.next();
    const sh = persona.speedShare;
    const cls = r < sh[0] ? 0 : r < sh[0] + sh[1] ? 1 : 2;
    const vBL =
      cls === 0
        ? rng.range(persona.walkV[0], persona.walkV[1])
        : cls === 1
          ? rng.range(persona.trotV[0], persona.trotV[1])
          : rng.range(persona.gallopV[0], persona.gallopV[1]);
    /* 冲刺要 1.5–2.0 s：起步 0.5 s 才提速，太短跑不到袭步阈值（实测 1.2–1.8 s 时最高只到 2.89）；
       上限压在 2.0 s：小屏上冲刺再长就会在控件区里穿过太久（实测 2.2 s 时 4.38 s > 2.5 s 的上限） */
    const dur = cls === 2 ? rng.range(1.5, 2.0) : rng.range(TIMING.runMin, TIMING.runMax);
    let reach = vBL * bodyLen * Math.max(0.4, dur - 0.55);
    let t: { x: number; y: number } | null = null;
    for (let k = 0; k < 3 && !t; k++) {
      /* 趴卧偏好：笔画最粗的字下方（冲刺不找趴卧位：太近，跑不到袭步速度） */
      t = cls !== 2 && rng.chance(0.45) ? pickLieSpot(env, budget, px, py, bodyLen, reach) : null;
      if (!t) t = pickRoamTarget(env, px, py, bodyLen, reach, rng);
      if (!t) reach *= 0.5;
    }
    /* 冲刺只挑「够远且在前方」的目标：
       - 太近：起步 0.5 s 才提速，还没跑起来就要减速；
       - 在身后：整段都在原地转身（转身时速度被压到 0）。
       两者都会让冲刺永远到不了 2.9 体长 / 秒的袭步阈值（实测最高只到 2.89）。 */
    if (t && cls === 2) {
      for (let k = 0; k < 5; k++) {
        const d = Math.hypot(t.x - px, t.y - py);
        const a = Math.abs(angleDiff(Math.atan2(t.y - py, t.x - px), heading));
        if (d >= bodyLen * 2.8 && a <= 0.9) break;
        const far = pickRoamTarget(env, px, py, bodyLen, reach * 1.7, rng);
        if (!far) break;
        t = far;
      }
    }
    toy = null;
    toyStreak = 0; /* 一次普通闲逛打断「连续玩具行为」 */
    round += 1;
    if (!t) {
      enter("stand");
      return;
    }
    goal = { x: t.x, y: t.y, r: bodyLen * 0.22, toy: false };
    cruise = vBL * bodyLen;
    enter("run", dur);
  }

  /** 一次玩具行为预计要动多久（秒）：走过去 + 爬 / 沿字跑本身 */
  function toyMove(site: ToySite): number {
    const d = Math.hypot(site.x - px, site.y - py);
    const approach = clamp(d / (1.4 * bodyLen), 0.3, TIMING.runMax);
    const act = site.kind === "climb" ? site.dur : site.kind === "runAlong" ? site.dur : 0;
    return approach + act;
  }

  function startToy(env: CatEnv, site: ToySite): void {
    toy = site;
    pendingToy = null;
    pendingTries = 0;
    deferrals = 0;
    const d = Math.hypot(site.x - px, site.y - py);
    goal = { x: site.x, y: site.y, r: bodyLen * 0.08, toy: true };
    if (d < bodyLen * 0.3) {
      enterToyAction();
      return;
    }
    cruise = clamp(d / 2.2, 0.85 * bodyLen, 1.9 * bodyLen); /* 走向玩具：小跑以下，不冲刺 */
    round += 1;
    enter("run", clamp(d / cruise + 0.5, TIMING.runMin, TIMING.runMax));
  }

  function enterToyAction(): void {
    if (!toy) return;
    const k = toy.kind;
    goal = null;
    faceTo = toy.heading;
    toyStreak += 1;
    if (toyStreak >= 2) {
      /* 连续两次玩具行为：强制「不理」期 */
      toyStreak = 0;
      ignoreUntil = now + rng.range(RULES.ignoreMin, RULES.ignoreMax);
    }
    for (const i of toy.rects) budget.touch(i, 0.34);
    if (k === "runAlong") {
      goal = { x: toy.x1, y: toy.y1, r: bodyLen * 0.25, toy: true };
      cruise = rng.range(0.85, 1.5) * bodyLen;
      enter("runAlong", toy.dur);
    } else {
      enter(k, toy.dur);
    }
  }

  function prepClimb(): void {
    const env = envRef;
    if (!env || !toy || toy.kind !== "climb" || !toy.rects.length) {
      stDur = 0.01;
      return;
    }
    const r = env.titleRects[toy.rects[0]];
    cFromX = px;
    cFromY = py;
    cOnX = r.x + r.w / 2;
    cOnY = r.y + r.h * 0.55;
    const b = safeBox(env, bodyLen * 0.72);
    const dir = cOnX + bodyLen * 0.7 <= b.x + b.w ? 1 : -1;
    cWalkX = clamp(cOnX + dir * bodyLen * 0.7, b.x, b.x + b.w);
    cDownX = cWalkX;
    cDownY = clamp(r.y + r.h + bodyLen * 0.62, b.y, b.y + b.h);
    walkHeading = dir > 0 ? 0 : Math.PI;
  }

  function stepClimb(dt: number): void {
    climbPhase(stT, climbPh);
    const k = climbPh.k;
    climbStage = climbPh.stage;
    if (climbPh.stage === 0) {
      /* 起跳前蹲伏压缩 */
      air = false;
      hop = damp(hop, 0, 12, dt);
    } else if (climbPh.stage === 1) {
      const e = smoother(k);
      px = lerp(cFromX, cOnX, e);
      py = lerp(cFromY, cOnY, e);
      hop = Math.sin(Math.PI * k) * 6.5 * scale;
      air = k > 0.12 && k < 0.88;
      heading = dampAngle(heading, walkHeading, 7, dt);
    } else if (climbPh.stage === 2) {
      /* 在字上：窄路径小步挪动（交给 locomotion） */
      air = false;
      hop = damp(hop, 0, 12, dt);
    } else if (climbPh.stage === 3) {
      if (climbPrev !== 3) {
        cFromX = px;
        cFromY = py;
      }
      const e = smoother(k);
      px = lerp(cFromX, cDownX, e);
      py = lerp(cFromY, cDownY, e);
      hop = Math.sin(Math.PI * k) * 5.5 * scale;
      air = k > 0.12 && k < 0.88;
      heading = dampAngle(heading, Math.PI / 2, 7, dt);
    } else {
      air = false;
      hop = damp(hop, 0, 12, dt);
    }
    climbPrev = climbPh.stage;
  }

  /** 控件命中区不驻留：停下来还在里面超过 0.4 s 就挪开（短走一步，不消耗轮次）。路过不算驻留 */
  function stepGuard(dt: number, env: CatEnv): void {
    if (MOVING[cur]) {
      avoidT = 0;
      return;
    }
    const inside = hitAvoid(env, px, py, bodyLen * 0.3);
    avoidT = inside ? avoidT + dt : 0;
    if (avoidT <= 0.4) return;
    avoidT = 0;
    const t = pickRoamTarget(env, px, py, bodyLen, bodyLen * 1.8, rng) ?? escapeAvoid(env, px, py, bodyLen, rng);
    if (!t) return;
    toy = null;
    pendingToy = null;
    goal = { x: t.x, y: t.y, r: bodyLen * 0.22, toy: false };
    cruise = rng.range(0.85, 1.2) * bodyLen;
    enter("run", clamp(Math.hypot(t.x - px, t.y - py) / cruise + 0.4, 0.8, 1.6));
  }

  function stepFsm(dt: number, env: CatEnv): void {
    stT += dt;
    rest.add(dt, MOVING[cur]);

    /* —— 空闲决策点：猫自己决定理不理标题 —— */
    if (IDLE[cur] && now >= nextDecide) {
      nextDecide = now + rng.range(persona.decide[0], persona.decide[1]);
      nDecide++;
      if (now >= ignoreUntil) {
        let site: ToySite | null = null;
        if (pendingToy) {
          /* 上次想理但闸门没放行：这次直接再试，不重新掷骰 */
          if (pendingTries < 2 && deferrals < 6) site = pendingToy;
          else {
            pendingToy = null;
            deferrals = 0;
            nDrop++;
          }
        }
        if (!site) {
          nRoll++;
          if (rng.chance(rng.range(persona.toyChance[0], persona.toyChance[1]))) {
            nYes++;
            site = planToy(rng, env, budget, px, py, bodyLen, now);
          }
        }
        if (site) {
          if (rest.canMove(toyMove(site))) {
            startToy(env, site);
            return;
          }
          /* 想理但闸门不放行：记下这个目标，下个决策点再试 */
          pendingToy = site;
          deferrals += 1;
        }
      }
    }

    switch (cur) {
      case "run": {
        const near = goal !== null && Math.hypot(goal.x - px, goal.y - py) < goal.r && stT > 0.25;
        if (near && goal && goal.toy && toy) {
          enterToyAction();
          return;
        }
        if (stT >= stDur) {
          /* 没跑到：玩具计划留待下一轮（猫会回来），普通闲逛就算了 */
          if (goal && goal.toy && toy) {
            pendingToy = toy;
            pendingTries += 1;
          }
          enter("decel", TIMING.decel);
          return;
        }
        break;
      }
      case "decel": {
        if (stT >= stDur) {
          goal = null;
          const next = arriveNext(rng, persona.arrive, rest.canMove(2.2));
          if (next === "run") {
            /* 「立刻再跑」：中间只站 0.5–1.2 s 换气，避免连续位移连成一段超过 3 s */
            pendingRun = true;
            enter("stand", rng.range(0.5, 1.2));
            return;
          }
          enter(next);
          return;
        }
        break;
      }
      case "sit":
        if (stT >= stDur) {
          enter(afterSitNext(rng, persona.afterSit));
          return;
        }
        break;
      case "stand":
        if (stT >= stDur) {
          if (pendingRun) {
            pendingRun = false;
            startRun(env);
            return;
          }
          /* 起身前伸个懒腰 */
          if (rng.chance(persona.stretch)) {
            enter("stretch");
            return;
          }
          enter(afterStandNext(rng, persona.afterStand));
          return;
        }
        break;
      case "groom":
        if (stT >= stDur) {
          enter(afterGroomNext(rng, persona.afterGroomLie));
          return;
        }
        break;
      case "look":
        if (stT >= stDur) {
          enter(afterLookNext(rng, persona.afterLookLie));
          return;
        }
        break;
      case "lie":
        if (stT >= stDur) {
          if (round >= rollAt) {
            enter("roll");
            return;
          }
          if (rest.canMove(2.4) || lieExt >= 5) {
            lieExt = 0;
            /* 趴够了先伸个懒腰再起身 */
            if (rng.chance(persona.stretch)) {
              enter("stretch");
              return;
            }
            startRun(env);
            return;
          }
          /* 静止占比不够：再趴一会儿（猫本来就该多趴） */
          lieExt += 1;
          stDur = stT + rng.range(2, 4.5);
        }
        break;
      case "roll":
        if (stT >= stDur) {
          rollAt = round + persona.rollEvery[0] + rng.int(persona.rollEvery[1] - persona.rollEvery[0] + 1); /* 每 3–5 轮打一次滚 */
          if (rest.canMove(2.4)) {
            if (rng.chance(persona.stretch)) {
              enter("stretch");
              return;
            }
            startRun(env);
            return;
          }
          enter("lie");
          return;
        }
        break;
      case "stretch":
        if (stT >= stDur) {
          if (rest.canMove(2.4)) {
            startRun(env);
            return;
          }
          enter("stand", rng.range(1.5, 3));
          return;
        }
        break;
      case "sleep":
        if (stT >= stDur) {
          toy = null;
          nextDecide = Math.max(nextDecide, now + 3);
          enter("stand", rng.range(2.5, 4));
          return;
        }
        break;
      case "chew":
        if (stT >= stDur) {
          toy = null;
          nextDecide = Math.max(nextDecide, now + 3);
          enter("sit", rng.range(3, 5));
          return;
        }
        break;
      case "climb":
        if (stT >= stDur) {
          toy = null;
          nextDecide = Math.max(nextDecide, now + 3);
          enter("stand", rng.range(2.5, 4));
          return;
        }
        break;
      case "runAlong": {
        const near = goal !== null && Math.hypot(goal.x - px, goal.y - py) < goal.r;
        if (near || stT >= stDur) {
          toy = null;
          nextDecide = Math.max(nextDecide, now + 3);
          enter("decel", TIMING.decel);
          return;
        }
        break;
      }
    }
  }

  function stepMotion(dt: number, env: CatEnv): void {
    const prevH = heading;
    const loco = goal !== null && (cur === "run" || cur === "runAlong" || (cur === "climb" && climbStage === 2));
    if (loco && goal) {
      const dx = goal.x - px;
      const dy = goal.y - py;
      const dist = Math.hypot(dx, dy);
      const err = angleDiff(Math.atan2(dy, dx), heading);
      const rate = clamp(2.9 - 0.4 * (speed / bodyLen), 1.0, 2.7);
      heading += clamp(err, -rate * dt, rate * dt);
      const pivot = Math.abs(err) > 1.9; /* 目标在身后：先原地转身 */
      const slow = goal.toy ? clamp(dist / (bodyLen * 0.6), 0.2, 1) : 1;
      const vT = pivot ? 0 : cruise * clamp(Math.cos(err), 0.3, 1) * slow * easeOut(stT / 0.5);
      speed = damp(speed, vT, 7, dt);
      /* 快到了：进入减速段（减速段走过的距离 = 0.2 × v0） */
      if (cur !== "climb" && stT > 0.3 && dist <= 0.2 * speed + goal.r * 0.6) {
        if (cur === "run" && goal.toy && toy) enterToyAction();
        else enter("decel", TIMING.decel);
      }
    } else if (cur === "decel") {
      const s = clamp01(stT / stDur);
      speed = decelV0 * (1 - s) * (1 - s);
      if (goal) {
        const err = angleDiff(Math.atan2(goal.y - py, goal.x - px), heading);
        heading += clamp(err, -2.2 * dt, 2.2 * dt);
      }
    } else if (cur === "climb") {
      speed = damp(speed, 0, 10, dt);
      stepClimb(dt);
    } else {
      speed = damp(speed, 0, 12, dt);
      if (faceTo !== null) {
        /* 到位后转身面向玩具（姿态步负责挪爪） */
        const err = angleDiff(faceTo, heading);
        heading += clamp(err, -2.4 * dt, 2.4 * dt);
        if (Math.abs(err) < 0.03) faceTo = null;
      }
    }
    px += Math.cos(heading) * speed * dt;
    py += Math.sin(heading) * speed * dt;
    /* 安全网：任何情况下都不出安全区 */
    const b = safeBox(env, bodyLen * 0.72);
    px = clamp(px, b.x, b.x + b.w);
    py = clamp(py, b.y, b.y + b.h);
    turnRate = damp(turnRate, dt > 0 ? angleDiff(heading, prevH) / dt : 0, 10, dt);
    if (speed > 0.12 * bodyLen) {
      gait = pickGait(speed / bodyLen, narrow > 0.5);
      hz = strideHz(speed / bodyLen, GAITS[gait], narrow > 0.5);
      cyc += hz * dt;
    }
    narrow = damp(narrow, cur === "runAlong" || (cur === "climb" && climbStage === 2) ? 1 : 0, 6, dt);
  }

  function stepPosture(dt: number): void {
    Object.assign(tgt, POSTURES[cur]);
    tgt.paw = cur === "groom" && pawUp >= 0 ? 1 : 0;
    if (cur === "climb") {
      if (climbStage === 0) {
        /* 起跳前蹲伏压缩 */
        tgt.shoulderH = 13;
        tgt.hipH = 12;
        tgt.arch = 2.4;
        tgt.headPitch = -0.35;
      } else if (climbStage === 4) {
        tgt.shoulderH = 17;
        tgt.hipH = 16;
        tgt.arch = 1.6;
      }
    } else if (cur === "groom" && pawUp < 0) {
      /* 不抬爪时舔身侧 */
      tgt.headPitch = 0.55;
      tgt.headRoll = 0.35;
    }
    driveSprings(springs, tgt, cur === "roll" || cur === "climb" ? 9 : 6.5, dt);
    readSprings(springs, P);
  }

  function stepHead(dt: number): void {
    let yawT = 0;
    let pitchT = P.headPitch;
    let rollT = P.headRoll;
    let jawT = 0;
    let earT = P.ear;
    const drift = noise1(now * 0.23, seed + 31) * 0.22;
    if (cur === "run" || cur === "runAlong" || (cur === "climb" && climbStage === 2)) {
      yawT = goal ? clamp(angleDiff(Math.atan2(goal.y - py, goal.x - px), heading) * 0.6, -0.8, 0.8) : 0;
    } else if (cur === "look") {
      lookT -= dt;
      if (lookT <= 0) {
        lookT = rng.range(0.7, 1.5);
        lookYaw = rng.range(-1.1, 1.1);
      }
      yawT = lookYaw;
      earT = -0.3;
    } else if (cur === "groom") {
      /* 舔毛：低头舔胸口或抬起的爪，3 Hz 的小节奏 */
      const lick = 0.5 + 0.5 * Math.sin(now * TAU * 3);
      pitchT = 0.62 + 0.1 * lick;
      yawT = pawUp >= 0 ? (pawUp === LEG_FL ? -0.28 : 0.28) : 0.15;
      rollT = pawUp === LEG_FL ? -0.15 : 0.15;
      jawT = 0.06 + 0.14 * lick;
    } else if (cur === "chew") {
      chewPose(stT, stDur, toy ? toy.side : 1, toy ? toy.hz : 2.4, chew);
      yawT = chew.yaw;
      rollT = chew.roll;
      pitchT = P.headPitch * 0.3 + chew.pitch;
      jawT = chew.jaw;
      /* 每完成一个咀嚼周期啃掉一点笔画（上限由 ToyBudget 夹住） */
      if (toy && chew.biting && chew.cycle !== biteCycle) {
        biteCycle = chew.cycle;
        const i = toy.rects[0];
        const cycles = Math.max(1, Math.round(toy.dur * toy.hz * 0.7));
        const amount = budget.room(i, toy.bite / cycles);
        if (amount > 0) budget.bite(i, amount, toy.until);
      }
    } else if (cur === "sleep") {
      /* 睡前打一个哈欠 */
      const y = smooth(1.4, 2.0, stT) * (1 - smooth(2.4, 3.0, stT));
      jawT = 0.85 * y;
      pitchT = P.headPitch - 0.3 * y;
      yawT = 0.45;
    } else if (cur === "roll") {
      const s = Math.sin((stT / stDur) * Math.PI);
      rollT = rollDir * 0.9 * s;
      jawT = 0.1 * s;
    } else if (cur === "climb") {
      pitchT = climbStage === 0 ? -0.4 : climbStage === 2 ? 0.25 : 0.1;
    } else if (cur === "stretch") {
      /* 伸懒腰：前伸时低头、微张嘴，耳朵前倾 */
      const k = smooth(0, 0.9, stT) * (1 - smooth(stDur - 0.9, stDur, stT));
      pitchT = P.headPitch - 0.12 * k;
      jawT = 0.12 * k;
      earT = -0.2;
    } else {
      /* 停顿：头慢慢游移，偶尔转一下（尾巴与耳朵继续动） */
      lookT -= dt;
      if (lookT <= 0) {
        lookT = rng.range(1.6, 4.2);
        lookYaw = rng.range(-0.85, 0.85);
      }
      yawT = lookYaw * 0.7 + drift;
    }
    springStep(headYaw, yawT, cur === "look" ? 14 : 8, dt);
    springStep(headPitch, pitchT, 8, dt);
    springStep(headRoll, rollT, 9, dt);
    springStep(jaw, jawT, 16, dt);
    const fL = Math.max(0, noise1(now * 1.7, seed + 41) - 0.62) * 2.4;
    const fR = Math.max(0, noise1(now * 1.9, seed + 43) - 0.62) * 2.4;
    springStep(earL, clamp(earT + fL, -0.4, 1), 12, dt);
    springStep(earR, clamp(earT + fR, -0.4, 1), 12, dt);
  }

  /** 肩 / 髋的纸面投影与四只爪的家位 */
  function layoutFeet(): void {
    const fx = Math.cos(heading);
    const fy = Math.sin(heading);
    const rx = -fy;
    const ry = fx;
    const inK = 1 - 0.55 * Math.max(narrow, P.stanceIn);
    /* 肩关节在颈根后方一点（脊柱第 0 与第 1 关节之间），髋关节在第 5 关节（臀前）：
       与新猫的解剖一致；转弯时脊柱是弯的，足端要跟着弯 */
    const shx = pose.spine[0] + (pose.spine[3] - pose.spine[0]) * SHOULDER_U;
    const shy = pose.spine[1] + (pose.spine[4] - pose.spine[1]) * SHOULDER_U;
    const shz0 = pose.spine[2] + (pose.spine[5] - pose.spine[2]) * SHOULDER_U;
    const hpx = pose.spine[15];
    const hpy = pose.spine[16];
    const hw = BODY.halfW * scale * inK;
    hips[0] = shx - rx * hw;
    hips[1] = shy - ry * hw;
    hips[2] = shx + rx * hw;
    hips[3] = shy + ry * hw;
    hips[4] = hpx - rx * hw;
    hips[5] = hpy - ry * hw;
    hips[6] = hpx + rx * hw;
    hips[7] = hpy + ry * hw;
    const shz = shz0 - BODY.dropFront * scale;
    const hpz = pose.spine[17] - BODY.dropHind * scale;
    for (let i = 0; i < 4; i++) {
      jointPos[i * 3] = hips[i * 2];
      jointPos[i * 3 + 1] = hips[i * 2 + 1];
      jointPos[i * 3 + 2] = i < 2 ? shz : hpz;
    }
    const mx = shx + fx * 4 * scale;
    const my = shy + fy * 4 * scale;
    const mz = 11 * scale;
    for (let i = 0; i < 4; i++) {
      const front = i < 2;
      const sgn = i % 2 === 0 ? -1 : 1;
      const bx = front ? shx : hpx;
      const by = front ? shy : hpy;
      const f = (front ? P.frontFwd : P.hindFwd) * scale;
      const s = (front ? P.frontSide : P.hindSide) * scale * sgn * inK;
      let hx = bx + fx * f + rx * s;
      let hy = by + fy * f + ry * s;
      let hz = (front ? P.frontZ : P.hindZ) * scale + hop;
      /* 爪不许高过自己的关节（腿翻上去 = 反向弯折）：从翻滚 / 睡觉过渡过来时姿态还没跟上 */
      const jz = front ? shz : hpz;
      if (hz > jz) hz = jz;
      if (i === pawUp) {
        hx = lerp(hx, mx, P.paw);
        hy = lerp(hy, my, P.paw);
        hz = lerp(hz, mz, P.paw);
      }
      homes[i * 3] = hx;
      homes[i * 3 + 1] = hy;
      homes[i * 3 + 2] = hz;
    }
  }

  function stepFeetNow(dt: number, env: CatEnv): void {
    landed.length = 0;
    layoutFeet();
    const g = GAITS[gait];
    const moving = speed > 0.12 * bodyLen;
    stepFeet(
      feet,
      {
        dt,
        mode: air ? "air" : moving ? "gait" : "posture",
        cyc,
        gait: g,
        hz,
        speed,
        heading,
        stanceLen: (speed * g.duty) / Math.max(0.3, hz),
        /* 行走时四肢收拢：真猫的步宽只有 3 cm 左右（左右脚印几乎在一条线上） */
        stanceHalf: BODY.halfW * scale * (1 - 0.55 * Math.max(narrow, P.stanceIn)) * (1 - 0.5 * clamp(speed / (0.5 * bodyLen), 0, 1)),
        bodyLen,
        hips,
        homes,
        stepThreshold: bodyLen * 0.09,
        /* 肩 / 髋关节位置（含 3.3 cm 下沉，与 integrate/bridge.ts 的骨架一致）与腿的可达长度：
           足端到关节的三维距离不许超过腿长的 97%，超了就提前抬爪补一步 */
        joints: jointPos,
        legReach: (BODY.legUpper + BODY.legLower) * scale * 0.97,
        inkAt: (x, y) => inkSurface(env, x, y, inkThick),
        onLand: (leg, x, y, z, strength) => {
          landed.push({ leg, strength }); /* 次级动作：落爪重量（即使离纸也算一次落地冲量） */
          if (z > 0.4 * scale) return; /* 离纸的爪不算落地（翻滚 / 舔毛抬爪） */
          /* 落在舞台外不产生事件：贴边转向时偶发（实测 seed 2 / 1280×720 / 1800 s 出现 1 次，x = −43 px）。
             舞台外没有纸，爪印与水波都无意义。 */
          if (x < 0 || y < 0 || x > env.stage.w || y > env.stage.h) return;
          if (footEvents.length >= 64) footEvents.shift();
          footEvents.push({ x, y, radius: BODY.pawR * scale * (0.85 + 0.3 * strength), strength, t: now });
        }
      },
      footCtx
    );
    ground = damp(ground, inkSurface(env, px, py, inkThick), 8, dt);
  }

  function toyCenter(env: CatEnv): { x: number; y: number } | null {
    if (!toy || !toy.rects.length) return null;
    const r = env.titleRects[toy.rects[0]];
    return r ? { x: r.x + r.w / 2, y: r.y + r.h / 2 } : null;
  }

  function mouthOf(): [number, number, number] {
    const yaw = heading + headYaw.x;
    const pitch = headPitch.x;
    const hl = BODY.headLen * 0.85 * scale;
    const c = Math.cos(pitch);
    return [pose.spine[0] + Math.cos(yaw) * c * hl, pose.spine[1] + Math.sin(yaw) * c * hl, pose.spine[2] - Math.sin(pitch) * hl];
  }

  /** 袭步的脊柱屈伸（+1 = 收拢拱背，-1 = 伸展拉长）：后肢一对落地（周期 0–0.38）时收拢，前肢一对落地（0.5–0.88）时伸展 */
  function gaitFlex(): number {
    return gait === "gallop" && speed > 0.12 * bodyLen ? Math.cos((cyc - 0.2) * TAU) : 0;
  }

  function buildSpine(): void {
    const fx = Math.cos(heading);
    const fy = Math.sin(heading);
    const rx = -fy;
    const ry = fx;
    const flex = gaitFlex();
    /* 走 / 小跑：脊背随步伐的轻微起伏（幅度远小于袭步） */
    const wave = gait !== "gallop" && speed > 0.12 * bodyLen ? Math.sin(cyc * TAU * 2) * clamp(speed / bodyLen, 0, 1) * 0.35 : 0;
    const bend = clamp(turnRate * 0.16, -0.5, 0.5);
    /* 拱背 = 收拢 = 身体变短；伸展 = 变长（原来符号写反了：拱背时反而拉长 5%） */
    const L = BODY.spineLen * P.lenK * (1 - 0.05 * flex);
    const arch = P.arch + 2.2 * flex + wave;
    archCmNow = arch + breathLift(secondary, 0.5);
    const sinkF = secondary.sinkF.x;
    const sinkH = secondary.sinkH.x;
    for (let k = 0; k < SPINE_JOINTS; k++) {
      const u = k / (SPINE_JOINTS - 1);
      const q = (u - 0.5) * 2;
      /* 沿身体轴的分量必须乘 scale：高度、侧向蜷曲与足端偏移都乘了，只有这里漏了。
         漏掉时脊柱水平长度停在 BODY.len×lenK px（桌面实测 35.9 px，应为 238.6 px），
         肩 / 髋锚点、足端家位、嘴与尾根全挤在根附近，四只爪缩成一团。 */
      const along = -q * 0.5 * L * scale;
      /* 转弯与蜷曲：两端都偏向同一侧（转弯时偏向内侧） */
      const lat = (bend * 8 + P.curl * 9) * q * q * scale;
      /* 呼吸：胸腔起伏比腹部明显，沿脊柱有相位滞后；落爪重量：前肢落地肩微沉、后肢落地髋微沉（足端冻结，不引入脚滑） */
      const h = lerp(P.shoulderH, P.hipH, u) + arch * (1 - q * q) + breathLift(secondary, u) + lerp(sinkF, sinkH, u);
      pose.spine[k * 3] = px + fx * along + rx * lat;
      pose.spine[k * 3 + 1] = py + fy * along + ry * lat;
      pose.spine[k * 3 + 2] = h * scale + ground + hop;
    }
    pose.root.x = px;
    pose.root.y = py;
    pose.root.heading = heading;
    pose.root.lift = pose.spine[(SPINE_JOINTS >> 1) * 3 + 2];
  }

  /** 头、耳、尾与腿的导出（足端算完之后再填） */
  function finishPose(dt: number): void {
    const flex = gaitFlex();
    pose.head.yaw = headYaw.x;
    pose.head.pitch = headPitch.x;
    pose.head.roll = headRoll.x;
    pose.head.jaw = clamp01(jaw.x);
    pose.ears[0] = earL.x;
    pose.ears[1] = earR.x;
    pose.roll = P.roll * rollDir * (cur === "roll" ? 1 - 0.25 * Math.sin(stT * 2.4) : 1);

    /* 尾：姿态基调 + 速度 / 减速上扬 + 失衡反甩（只在失衡超过阈值时）+ 专注时的抽动 */
    drive.pitch = P.tailPitch + (speed / bodyLen) * 0.08;
    drive.curlYaw = P.tailCurlYaw;
    drive.curlPitch = P.tailCurlPitch;
    drive.slack = P.tailSlack;
    drive.yaw = -turnRate * 0.06;
    const wob = narrow > 0.4 ? noise1(now * 0.7, seed + 5) * 0.6 : 0;
    const imb = clamp(turnRate * 0.16 + wob + flex * 0.2, -1, 1);
    drive.balance = -Math.sign(imb) * smooth(0.22, 0.7, Math.abs(imb)) * 0.6;
    drive.lash = cur === "chew" || cur === "look" ? Math.max(0, noise1(now * 2.3, seed + 9)) * 0.22 : 0;
    const rump = (SPINE_JOINTS - 1) * 3;
    tail.update(dt, pose.spine[rump], pose.spine[rump + 1], pose.spine[rump + 2], heading, (BODY.tailLen / BODY.tailSeg) * scale, drive);
    for (let i = 0; i < pose.tail.length; i++) pose.tail[i] = tail.pos[i];

    for (let i = 0; i < 4; i++) {
      const f = feet[i];
      const leg = pose.legs[i];
      leg.foot[0] = f.x;
      leg.foot[1] = f.y;
      leg.foot[2] = f.z;
      leg.phase = f.phase;
    }
  }

  function refreshBitten(env: CatEnv): void {
    bitten.length = 0;
    for (let i = 0; i < budget.n; i++) {
      if (budget.frac[i] > 0.001 && now < budget.until[i]) bitten.push({ ch: env.titleRects[i].ch, line: env.titleRects[i].line, until: budget.until[i] });
    }
  }

  function update(dtIn: number, env: CatEnv): CatPose {
    if (disposed) return pose;
    const dt = clamp(dtIn, 0, 0.1);
    envRef = env;
    syncEnv(env);
    /* 时钟优先用 env.now；调用方没推进它时自己走（决策与冷却不会卡死） */
    now = env.now > lastEnvNow ? env.now : now + dt;
    lastEnvNow = env.now;
    if (firstFrame) {
      firstFrame = false;
      nextDecide = now + rng.range(persona.decide[0], persona.decide[1]);
      buildSpine();
      finishPose(0);
    }
    if (!env.active) return pose; /* 影片期间：猫不活动 */
    budget.heal(now, dt);
    stepFsm(dt, env);
    stepMotion(dt, env);
    stepGuard(dt, env);
    stepPosture(dt);
    stepHead(dt);
    buildSpine();
    stepFeetNow(dt, env);
    /* 兴趣点：玩具行为盯着目标，否则每隔 4–9 s 换一个（多数时候是某个字，偶尔什么都不理） */
    attnT -= dt;
    if (attnT <= 0) {
      attnT = rng.range(4, 9);
      const rs = env.titleRects;
      const r = rs.length && rng.chance(0.75) ? rs[rng.int(rs.length)] : null;
      attn = r ? { x: r.x + r.w / 2, y: r.y + r.h / 2 } : null;
    }
    stepSecondary(secondary, {
      dt,
      now,
      state: cur,
      speedBL: speed / bodyLen,
      gait,
      face: heading + headYaw.x,
      hx: pose.spine[0],
      hy: pose.spine[1],
      interest: toy && toy.rects.length ? toyCenter(env) : attn,
      archCm: archCmNow,
      landed,
      rng,
      seed
    });
    coat.step(dt, now, rng);
    finishPose(dt);
    refreshBitten(env);
    return pose;
  }

  function dispose(): void {
    disposed = true;
    footEvents.length = 0;
    bitten.length = 0;
  }

  function force(name: string): boolean {
    const env = envRef;
    if (name in POSTURES) {
      enter(name as StateName);
      return true;
    }
    const kind = TOY_FORCE[name];
    if (kind && env) {
      const site = planToyKind(kind, rng, env, budget, px, py, bodyLen, now);
      if (!site) return false;
      startToy(env, site);
      return true;
    }
    return false;
  }

  function debug(): CatBrainDebug {
    return {
      state: cur,
      t: now,
      stT,
      stDur,
      round,
      rollAt,
      speed: speed / bodyLen,
      gait,
      hz,
      cyc,
      scale,
      bodyLen,
      charH,
      inkThick,
      restRatio: rest.ratio(),
      restRatioAll: rest.ratioAll(),
      ignoreUntil,
      nextDecide,
      toyStreak,
      decisions: nDecide,
      rolls: nRoll,
      toyYes: nYes,
      toyDropped: nDrop,
      toy: toy ? toy.kind : null,
      frac: budget.frac.slice(),
      until: budget.until.slice(),
      familiar: budget.familiar.slice(),
      lineFirst: budget.lineFirst.slice(),
      hips: hips.slice(),
      narrow,
      mouth: mouthOf(),
      feet: feet.map((f) => ({ x: f.x, y: f.y, z: f.z, planted: f.planted, phase: f.phase })),
      log: log.slice(-24)
    };
  }

  const brain: CatBrain = {
    update,
    footEvents,
    bitten,
    secondary: secondary.out,
    coat: coat.out,
    state: cur,
    dispose,
    force,
    debug
  };
  return brain;
}
