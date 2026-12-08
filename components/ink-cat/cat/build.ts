/**
 * 一次性构建猫的网格：身体（距离场 → Surface Nets）+ 耳（薄壳）+ 眼（球）+ 胡须（细条）。
 * 全部由代码生成，不读任何外部模型、贴图或预制动画。
 */
import { BONE_INDEX, BOUNDS, J, SIZE, WHISKER_ROOT, earFrame, eyeForward, mirror, type V3 } from "./anatomy";
import { catField, computeSkin } from "./field";
import { FUR, furFlow, furLiftBias, furScale } from "./fur";
import { surfaceNets } from "./mesher";

/**
 * 毛丝几何：实例化。每根毛只有一个实例（毛根 + 法线 + 毛流 + 毛长 / 粗细 / 抬起角 / 随机 id），
 * 模板几何（(seg+1)*2 个顶点，全猫共用一份）在顶点着色器里沿「毛流 + 抬起角」长出中心线，
 * 再按「毛方向 × 视线」展开成面向镜头的细带。
 */
export interface CatStrands {
  /** 模板顶点：(沿毛长 0..1, 横向 ±1, 0) */
  template: Float32Array;
  /** 模板索引（seg 个四边形） */
  indices: Uint16Array;
  /** 每根毛：毛根（绑定坐标） */
  root: Float32Array;
  /** 每根毛：毛根处的表面法线（绑定坐标） */
  normal: Float32Array;
  /** 每根毛：毛流方向（绑定坐标，切平面内单位向量） */
  flow: Float32Array;
  /** 每根毛：（毛长 cm, 粗细 cm, 抬起角 rad, 随机 id 0..1） */
  params: Float32Array;
  /** 每根毛：环境遮蔽 */
  ao: Float32Array;
  /** 每根毛：所属毛簇的随机量（0..1）—— 同一簇的毛共用一个值，簇与簇之间因此有明暗与反光的差别 */
  cid: Float32Array;
  /**
   * 每根毛：（毛缕 0..1, 白袜上界的采样高度偏移 cm）。
   * 毛缕 = 沿毛流拉长的噪声：同一缕的毛同亮同暗、长短一致，相邻的缕明暗交替（毛被读成「一缕一缕」）；
   * 偏移 = 这根毛采样 blackness() 时在高度上挪多少 —— 四条腿的白袜上界因此各不相同、走向不规则。
   * 两个量都在 CPU 上按毛根算一次（放进顶点着色器要多算十几次噪声）。
   */
  extra: Float32Array;
  /**
   * 每根毛：到簇心的偏移（绑定坐标，切平面内）+ 这簇的收拢强度（0 = 不收拢）。
   * 偏移是**绑定坐标里的向量**，在顶点着色器里加到毛根上之后才做蒙皮 —— 簇心因此跟毛根走同一套骨骼权重，动画时毛簇不会散。
   */
  clump: Float32Array;
  skinIndex: Uint16Array;
  skinWeight: Float32Array;
  /** 段数 */
  seg: number;
  /** 毛丝根数 */
  count: number;
}

/** 3D 值噪声（0..1）：毛流扰动在 CPU 上按毛根算一次（顶点着色器里算会让 180 万个顶点各多几次噪声） */
function noise3(x: number, y: number, z: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);
  const h = (a: number, b: number, c: number): number => {
    let n = Math.imul(a, 374761393) ^ Math.imul(b, 668265263) ^ Math.imul(c, 1274126177);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  const l = (a: number, b: number, t: number): number => a + (b - a) * t;
  const x00 = l(h(ix, iy, iz), h(ix + 1, iy, iz), ux);
  const x10 = l(h(ix, iy + 1, iz), h(ix + 1, iy + 1, iz), ux);
  const x01 = l(h(ix, iy, iz + 1), h(ix + 1, iy, iz + 1), ux);
  const x11 = l(h(ix, iy + 1, iz + 1), h(ix + 1, iy + 1, iz + 1), ux);
  return l(l(x00, x10, uy), l(x01, x11, uy), uz);
}

const smooth = (a: number, b: number, v: number): number => {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 在长毛的表面上按面积加权撒毛丝：底绒（短、密、贴伏）+ 针毛（长、稀、抬起）。每根毛只存一个实例 */
function buildStrands(
  pos: number[],
  nor: number[],
  part: number[],
  flow: Float32Array,
  furScale: Float32Array,
  ao: Float32Array,
  skin: number[],
  wgt: number[],
  idx: number[]
): CatStrands {
  const tri: number[] = [];
  const cdf: number[] = [];
  let total = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i];
    const b = idx[i + 1];
    const c = idx[i + 2];
    if (part[a] > 2.5) continue;
    /* 只跳过真正无毛的三角形（鼻镜 / 眼睑 / 爪垫，furScale = 0）：阈值放宽到 0.05 ——
       头部的毛长比例本来就小（0.28–0.5），用 0.2 会把眼周与脸颊整片判成无毛 */
    if (furScale[a] < 0.05 || furScale[b] < 0.05 || furScale[c] < 0.05) continue;
    const ax = pos[a * 3];
    const ay = pos[a * 3 + 1];
    const az = pos[a * 3 + 2];
    const e1x = pos[b * 3] - ax;
    const e1y = pos[b * 3 + 1] - ay;
    const e1z = pos[b * 3 + 2] - az;
    const e2x = pos[c * 3] - ax;
    const e2y = pos[c * 3 + 1] - ay;
    const e2z = pos[c * 3 + 2] - az;
    const area = 0.5 * Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
    if (area <= 0) continue;
    /* 按「要盖住的墨量」加权，不是按面积：短毛部位（脸 / 四肢 / 爪 / 耳）的毛只有 0.25–0.5 cm，
       同样的面积要更多的毛根才盖得住皮肤（品红皮肤测试里腿和吻部整片露底） */
    total += area / (0.3 + 0.7 * Math.min(1.6, (furScale[a] + furScale[b] + furScale[c]) / 3));
    cdf.push(total);
    tri.push(a, b, c);
  }
  const rnd = mulberry32(20261207);
  const pick = (): number => {
    const r = rnd() * total;
    let lo = 0;
    let hi = cdf.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid] < r) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const SEG = FUR.seg;
  const count = FUR.under + FUR.guard;
  /* 模板几何：全猫共用一份，(SEG+1)*2 个顶点 */
  const template = new Float32Array((SEG + 1) * 2 * 3);
  for (let i = 0; i <= SEG; i++) {
    for (let k = 0; k < 2; k++) {
      const v = i * 2 + k;
      template[v * 3] = i / SEG;
      template[v * 3 + 1] = k === 0 ? -1 : 1;
      template[v * 3 + 2] = 0;
    }
  }
  const indices = new Uint16Array(SEG * 6);
  for (let i = 0; i < SEG; i++) {
    const q = i * 2;
    indices[i * 6] = q;
    indices[i * 6 + 1] = q + 1;
    indices[i * 6 + 2] = q + 3;
    indices[i * 6 + 3] = q;
    indices[i * 6 + 4] = q + 3;
    indices[i * 6 + 5] = q + 2;
  }
  /* 实例属性：每根毛 3+3+3+4+1+4+4 = 22 个数（skinIndex 是 uint16），15 万根约 12 MB */
  const root = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  const flowA = new Float32Array(count * 3);
  const params = new Float32Array(count * 4);
  const aoS = new Float32Array(count);
  const scaleS = new Float32Array(count);
  const extra = new Float32Array(count * 2);
  /* 白袜上界的采样高度偏移（cm，正 = 上界下移）：左前 / 右前 / 左后 / 右后 四条腿各不相同 */
  const SOCK = [1.4, -0.9, -1.5, 0.6];
  const skinIndex = new Uint16Array(count * 4);
  const skinWeight = new Float32Array(count * 4);
  /* 每根毛的毛根 / 法线 / 毛流：循环里复用这三个数组，不逐根新建 */
  const p: [number, number, number] = [0, 0, 0];
  const nr: [number, number, number] = [0, 0, 0];
  const fl: [number, number, number] = [0, 0, 0];
  for (let n = 0; n < count; n++) {
    const guard = n >= FUR.under;
    const ti = pick() * 3;
    const a = tri[ti];
    const b = tri[ti + 1];
    const c = tri[ti + 2];
    let u = rnd();
    let w = rnd();
    if (u + w > 1) {
      u = 1 - u;
      w = 1 - w;
    }
    const w0 = 1 - u - w;
    /* 重心插值直接写进复用的数组里：40 万根毛每根再开 4 个小数组的话，构建时间会翻一倍 */
    const a3 = a * 3;
    const b3 = b * 3;
    const c3 = c * 3;
    p[0] = pos[a3] * w0 + pos[b3] * u + pos[c3] * w;
    p[1] = pos[a3 + 1] * w0 + pos[b3 + 1] * u + pos[c3 + 1] * w;
    p[2] = pos[a3 + 2] * w0 + pos[b3 + 2] * u + pos[c3 + 2] * w;
    nr[0] = nor[a3] * w0 + nor[b3] * u + nor[c3] * w;
    nr[1] = nor[a3 + 1] * w0 + nor[b3 + 1] * u + nor[c3 + 1] * w;
    nr[2] = nor[a3 + 2] * w0 + nor[b3 + 2] * u + nor[c3 + 2] * w;
    const nl = Math.hypot(nr[0], nr[1], nr[2]) || 1;
    const nx = nr[0] / nl;
    const ny = nr[1] / nl;
    const nz = nr[2] / nl;
    /* 毛流：投回切平面并归一化，再在切平面内随机偏一点（毛流不是一根根平行线） */
    fl[0] = flow[a3] * w0 + flow[b3] * u + flow[c3] * w;
    fl[1] = flow[a3 + 1] * w0 + flow[b3 + 1] * u + flow[c3 + 1] * w;
    fl[2] = flow[a3 + 2] * w0 + flow[b3 + 2] * u + flow[c3 + 2] * w;
    const fd = fl[0] * nx + fl[1] * ny + fl[2] * nz;
    let fx = fl[0] - nx * fd;
    let fy = fl[1] - ny * fd;
    let fz = fl[2] - nz * fd;
    const fl2 = Math.hypot(fx, fy, fz) || 1;
    fx /= fl2;
    fy /= fl2;
    fz /= fl2;
    const sx = fy * nz - fz * ny;
    const sy = fz * nx - fx * nz;
    const sz = fx * ny - fy * nx;
    /* 毛缕：沿毛流拉长的噪声。坐标系用**未加扰动**的毛流（fx/fy/fz）与它的法向叉积（sx/sy/sz），
       相邻的毛才落在同一缕里；沿毛流 0.35/cm、垂直毛流 2.6/cm —— 约 3 cm 长、0.4 cm 宽的一缕 */
    const la = p[0] * fx + p[1] * fy + p[2] * fz;
    const lc = p[0] * sx + p[1] * sy + p[2] * sz;
    const ln = p[0] * nx + p[1] * ny + p[2] * nz;
    const lock =
      0.62 * noise3(la * FUR.lockAlong, lc * FUR.lockAcross + 7.3, ln * 0.4 + 2.1) +
      0.38 * noise3(la * FUR.lockAlong * 2.4 + 5.5, lc * FUR.lockAcross * 2.1 + 3.1, ln * 0.9 + 5.5);
    /* 白袜上界：腿上的毛在采样 blackness() 时把高度挪一挪 —— 每条腿一个偏移（各不相同），
       再叠一道「前高后低」的斜边和一层参差噪声；腿以外的部位偏移为 0 */
    const legFront = p[0] > -3;
    const legM = legFront
      ? smooth(0.6, 2.2, p[0]) * (1 - smooth(9.8, 11.6, p[0]))
      : (1 - smooth(-8.0, -6.2, p[0])) * (1 - smooth(-23.0, -24.5, p[0]));
    const sockOff =
      legM *
      (SOCK[(legFront ? 0 : 2) + (p[1] > 0 ? 0 : 1)] +
        (p[0] - (legFront ? 6.0 : -15.5)) * 0.3 +
        (noise3(p[0] * 1.25 + 3.3, p[1] * 1.25 + 8.1, p[2] * 0.4 + 1.7) - 0.5) * 2.4);
    /* 毛流扰动：低频（相邻区域差 10–25°，肩 / 臀 / 腿后侧的走向变化）+ 中频（把单根毛的偏角放大）+ 每根毛自己的随机偏角。
       三者都是在切平面内绕法线转同一个角度，所以不会把毛流推出切平面，也不会造出新的奇点 */
    const aLow = (noise3(p[0] * FUR.flowLowFreq, p[1] * FUR.flowLowFreq, p[2] * FUR.flowLowFreq) - 0.5) * 2 * FUR.flowLow;
    const aMid = (noise3(p[0] * FUR.flowMidFreq + 17.3, p[1] * FUR.flowMidFreq + 5.1, p[2] * FUR.flowMidFreq + 9.7) - 0.5) * 2 * FUR.flowMid;
    const fr = aLow + aMid + (rnd() - 0.5) * 2 * FUR.frizz;
    const cf = Math.cos(fr);
    const sf = Math.sin(fr);
    fx = fx * cf + sx * sf;
    fy = fy * cf + sy * sf;
    fz = fz * cf + sz * sf;
    const fs = furScale[a] * w0 + furScale[b] * u + furScale[c] * w;
    const aoV = ao[a] * w0 + ao[b] * u + ao[c] * w;
    /* 毛长：躯干上就是 FUR.len 的范围；面部 / 腿下段 / 爪 / 耳按部位比例缩短。
       再乘一个均值 1 的随机量（±lenJitter）：轮廓的参差靠它，量级不变（不长成一只长毛猫） */
    const lr = guard ? FUR.guardLen : FUR.len;
    const jit = 1 - FUR.lenJitter + 2 * FUR.lenJitter * rnd();
    const L = (lr[0] + (lr[1] - lr[0]) * rnd()) * (0.3 + 0.7 * Math.min(1.6, fs)) * jit;
    scaleS[n] = fs;
    const ar = guard ? FUR.guardLift : FUR.lift;
    /* 尾尖：尾轴与法线的夹角越大，毛越要顺着尾轴立起来（furLiftBias）—— 毛流一路收拢到尾尖，尾尖不炸毛 */
    const lift = ar[0] + (ar[1] - ar[0]) * rnd() + furLiftBias(0, p, nr);
    const W = (guard ? FUR.guardWidth : FUR.width) * (0.8 + 0.4 * rnd());
    const rid = rnd();
    const o = n * 3;
    const q = n * 4;
    root[o] = p[0];
    root[o + 1] = p[1];
    root[o + 2] = p[2];
    normal[o] = nx;
    normal[o + 1] = ny;
    normal[o + 2] = nz;
    flowA[o] = fx;
    flowA[o + 1] = fy;
    flowA[o + 2] = fz;
    params[q] = L;
    params[q + 1] = W;
    params[q + 2] = lift;
    params[q + 3] = rid;
    aoS[n] = aoV;
    extra[n * 2] = lock;
    extra[n * 2 + 1] = sockOff;
    /* 蒙皮：跟毛根所在三角形里重心最大的那个顶点走（毛很短，差异可忽略） */
    const dv = w0 >= u && w0 >= w ? a : u >= w ? b : c;
    for (let k = 0; k < 4; k++) {
      skinIndex[q + k] = skin[dv * 4 + k];
      skinWeight[q + k] = wgt[dv * 4 + k];
    }
  }
  /* —— 毛簇（clumping）——
     毛根本身已经是按面积均匀随机撒的，所以「按顺序扫毛根、周围 FUR.clump 内没有簇心就自己当簇心」就是一个
     dart-throwing Poisson 盘：簇心是蓝噪声分布（不是网格），每簇的毛丝数也自然不均匀。
     簇心取的是**毛根数组里的另一根毛**，偏移量存成绑定坐标里的向量，顶点着色器里加到毛根上再做蒙皮 ——
     簇心因此跟毛根共用同一套 skinIndex / skinWeight，动画时不会散。 */
  const clump = new Float32Array(count * 4);
  const cid = new Float32Array(count);
  const CR = FUR.clump;
  const NX = Math.ceil((BOUNDS.max[0] - BOUNDS.min[0]) / CR) + 3;
  const NY = Math.ceil((BOUNDS.max[1] - BOUNDS.min[1]) / CR) + 3;
  const NZ = Math.ceil((BOUNDS.max[2] - BOUNDS.min[2]) / CR) + 3;
  const cellOf = (v: number, lo: number, n: number): number => Math.max(1, Math.min(n - 2, Math.floor((v - lo) / CR) + 1));
  const cellCenter = new Int32Array(NX * NY * NZ).fill(-1);
  const isCenter = new Uint8Array(count);
  const CR2 = CR * CR;
  for (let n = 0; n < count; n++) {
    const x = root[n * 3];
    const y = root[n * 3 + 1];
    const z = root[n * 3 + 2];
    const ci = cellOf(x, BOUNDS.min[0], NX);
    const cj = cellOf(y, BOUNDS.min[1], NY);
    const ck = cellOf(z, BOUNDS.min[2], NZ);
    const here = (ck * NY + cj) * NX + ci;
    /* 这一格里已经有簇心，或 26 个邻格里有一个簇心离得比 CR 近 → 这根毛并进已有的簇 */
    let ok = cellCenter[here] < 0;
    if (ok) {
      for (let dk = -1; dk <= 1 && ok; dk++) {
        for (let dj = -1; dj <= 1 && ok; dj++) {
          for (let di = -1; di <= 1; di++) {
            const c = cellCenter[here + (dk * NY + dj) * NX + di];
            if (c < 0) continue;
            const dx = root[c * 3] - x;
            const dy = root[c * 3 + 1] - y;
            const dz = root[c * 3 + 2] - z;
            if (dx * dx + dy * dy + dz * dz < CR2) {
              ok = false;
              break;
            }
          }
        }
      }
    }
    if (ok) {
      cellCenter[here] = n;
      isCenter[n] = 1;
    }
  }
  for (let n = 0; n < count; n++) {
    const q = n * 4;
    if (isCenter[n]) {
      clump[q + 3] = 0;
      cid[n] = noise3(root[n * 3] * 3.1 + 4.2, root[n * 3 + 1] * 3.1 + 8.8, root[n * 3 + 2] * 3.1 + 1.6);
      continue;
    }
    const x = root[n * 3];
    const y = root[n * 3 + 1];
    const z = root[n * 3 + 2];
    const ci = cellOf(x, BOUNDS.min[0], NX);
    const cj = cellOf(y, BOUNDS.min[1], NY);
    const ck = cellOf(z, BOUNDS.min[2], NZ);
    const here = (ck * NY + cj) * NX + ci;
    let best = -1;
    let bd = Infinity;
    for (let dk = -1; dk <= 1; dk++) {
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const c = cellCenter[here + (dk * NY + dj) * NX + di];
          if (c < 0) continue;
          const dx = root[c * 3] - x;
          const dy = root[c * 3 + 1] - y;
          const dz = root[c * 3 + 2] - z;
          const d = dx * dx + dy * dy + dz * dz;
          if (d < bd) {
            bd = d;
            best = c;
          }
        }
      }
    }
    if (best < 0) continue;
    /* 偏移投回切平面：簇心是另一根毛的毛根，本来就在表面上，投掉法向分量只是防止在高曲率处（耳、趾）把毛拉进体内 */
    const nx = normal[n * 3];
    const ny = normal[n * 3 + 1];
    const nz = normal[n * 3 + 2];
    let ox = root[best * 3] - x;
    let oy = root[best * 3 + 1] - y;
    let oz = root[best * 3 + 2] - z;
    const d = ox * nx + oy * ny + oz * nz;
    ox -= nx * d;
    oy -= ny * d;
    oz -= nz * d;
    clump[q] = ox;
    clump[q + 1] = oy;
    clump[q + 2] = oz;
    /* 收拢强度：每簇一个随机量（有的簇紧、有的松）；短毛部位（面部 / 爪 / 耳）按毛长比例收弱，否则偏移比毛还长；
       针毛只收一半 —— 簇梢里探出来的长毛就是它，轮廓上的绒尖也靠它 */
    const cr = noise3(root[best * 3] * 3.1 + 4.2, root[best * 3 + 1] * 3.1 + 8.8, root[best * 3 + 2] * 3.1 + 1.6);
    cid[n] = cr;
    const short = Math.min(1, scaleS[n] / 0.8);
    const g = n >= FUR.under ? 0.5 : 1;
    /* 尾巴：又细又圆，0.55 cm 的毛簇在尾干上只剩几簇围一圈，收拢的毛梢读成一片片鱼鳞 —— 尾上的收拢减到三成 */
    const tailK = 1 - 0.7 * smooth(-19.0, -23.0, x);
    clump[q + 3] = FUR.clumpPull * (0.6 + 0.8 * cr) * short * g * tailK;
  }
  return { template, indices, root, normal, flow: flowA, params, ao: aoS, clump, cid, extra, skinIndex, skinWeight, seg: SEG, count };
}

export interface CatMesh {
  positions: Float32Array;
  normals: Float32Array;
  skinIndex: Uint16Array;
  skinWeight: Float32Array;
  /** 0 身体 / 1 耳背 / 2 耳内 / 3 眼球 / 4 胡须 */
  part: Float32Array;
  /** 部位自用的二维坐标：眼 = 相对视轴的（水平, 垂直）；胡须 =（沿长度的 0..1, 横向 -1..1） */
  uv: Float32Array;
  /** 环境遮蔽（1 = 无遮挡）：沿法线向外取几个点看距离场，离表面越近越暗 */
  ao: Float32Array;
  /** 毛流方向（单位向量，切平面内）：shell 毛发按它倾斜 */
  flow: Float32Array;
  /** 毛长比例（1 = 标准；鼻镜 / 眼睑 / 爪垫接近 0） */
  furScale: Float32Array;
  indices: Uint32Array;
  vertexCount: number;
  /** 身体网格的顶点数（诊断用） */
  bodyVertices: number;
  /** 毛撮几何（底绒 + 针毛） */
  strands: CatStrands;
  buildMs: number;
}

const norm = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

class Builder {
  pos: number[] = [];
  nor: number[] = [];
  skin: number[] = [];
  wgt: number[] = [];
  part: number[] = [];
  uv: number[] = [];
  idx: number[] = [];
  get count() {
    return this.pos.length / 3;
  }
  /** 加一个顶点；骨骼权重给 1 根（可给 2 根按 w 混合） */
  vert(p: V3, n: V3, part: number, u: number, v: number, b0: number, b1 = b0, w = 0): number {
    const i = this.count;
    this.pos.push(p[0], p[1], p[2]);
    this.nor.push(n[0], n[1], n[2]);
    this.skin.push(b0, b1, 0, 0);
    this.wgt.push(1 - w, w, 0, 0);
    this.part.push(part);
    this.uv.push(u, v);
    return i;
  }
  tri(a: number, b: number, c: number) {
    this.idx.push(a, b, c);
  }
  quad(a: number, b: number, c: number, d: number) {
    this.idx.push(a, b, c, a, c, d);
  }
}

/** 耳朵：一片朝前凹进去的三角壳（耳背 + 耳窝 + 耳缘）。坐标系见 anatomy.ts 的 EAR。 */
function addEar(b: Builder, side: 1 | -1): void {
  const fr = earFrame(side);
  const base: V3 = fr.base;
  const { R, U, F, H, W } = fr;
  const NU = 32;
  const NV = 20;
  const bone = BONE_INDEX[side === 1 ? "earL" : "earR"];
  const head = BONE_INDEX.head;
  /* 耳形：根部宽、耳尖圆钝（真猫的耳尖是圆的，不是尖刺） */
  const halfW = (v: number) => (W / 2) * Math.pow(Math.max(0, 1 - Math.pow(v, 2.4)), 0.62);
  /* 耳壁：耳缘薄、耳心厚 —— 耳背因此是一个向后鼓的锥面，耳窝是一个真正凹进去的腔 */
  const thick = (u: number, v: number) => fr.thickRim + fr.thickMid * Math.max(0, 1 - u * u) * (1 - v);
  const at = (u: number, v: number, inner: boolean): V3 => {
    const hw = halfW(v);
    /* 耳窝：耳根深、耳尖浅的漏斗形 */
    const cup = -fr.cup * Math.pow(Math.max(0, 1 - u * u), 0.62) * (1 - 0.6 * v) - 0.3 * v * v;
    const t = thick(u, v);
    const y = cup + (inner ? t / 2 : -t / 2);
    return add(add(add(base, R, u * hw), U, v * H), F, y);
  };
  const nOut = (u: number, v: number): V3 => {
    /* 数值法线：外表面朝背侧 */
    const e = 0.02;
    const p0 = at(u, v, false);
    const pu = at(Math.min(1, u + e), v, false);
    const pv = at(u, Math.min(1, v + e), false);
    const n = norm(cross([pu[0] - p0[0], pu[1] - p0[1], pu[2] - p0[2]], [pv[0] - p0[0], pv[1] - p0[1], pv[2] - p0[2]]));
    /* 外表面法线与 F 反向 */
    return n[0] * F[0] + n[1] * F[1] + n[2] * F[2] > 0 ? [-n[0], -n[1], -n[2]] : n;
  };
  const outer: number[][] = [];
  const inner: number[][] = [];
  for (let j = 0; j <= NV; j++) {
    const v = j / NV;
    const ro: number[] = [];
    const ri: number[] = [];
    for (let i = 0; i <= NU; i++) {
      const u = (i / NU) * 2 - 1;
      const no = nOut(u, v);
      ro.push(b.vert(at(u, v, false), no, 1, u, v, head, bone, 0.35 + 0.65 * v));
      ri.push(b.vert(at(u, v, true), [-no[0], -no[1], -no[2]], 2, u, v, head, bone, 0.35 + 0.65 * v));
    }
    outer.push(ro);
    inner.push(ri);
  }
  for (let j = 0; j < NV; j++) {
    for (let i = 0; i < NU; i++) {
      b.quad(outer[j][i], outer[j + 1][i], outer[j + 1][i + 1], outer[j][i + 1]);
      b.quad(inner[j][i], inner[j][i + 1], inner[j + 1][i + 1], inner[j + 1][i]);
    }
  }
  /* 两侧的边（耳缘） */
  for (let j = 0; j < NV; j++) {
    b.quad(outer[j][0], inner[j][0], inner[j + 1][0], outer[j + 1][0]);
    b.quad(outer[j][NU], outer[j + 1][NU], inner[j + 1][NU], inner[j][NU]);
  }
}

/** 眼球：一个小球；uv = 相对视轴的（水平, 垂直），着色器据此画虹膜与竖瞳。 */
function addEye(b: Builder, side: 1 | -1): void {
  const c: V3 = side === 1 ? J.eye : mirror(J.eye);
  /* 视轴向外偏约 30°：真猫的眼裂在头的前外侧，从侧面也看得见半个眼睛 */
  const fwd = eyeForward(side);
  const upv = norm([-0.06, 0, 1]);
  const right = norm(cross(upv, fwd));
  const up2 = norm(cross(fwd, right));
  const R = SIZE.eyeR;
  const NU = 20;
  const NV = 14;
  const head = BONE_INDEX.head;
  const rows: number[][] = [];
  for (let j = 0; j <= NV; j++) {
    const th = (j / NV) * Math.PI;
    const row: number[] = [];
    for (let i = 0; i <= NU; i++) {
      const ph = (i / NU) * Math.PI * 2;
      const d: V3 = [Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), Math.cos(th)];
      const p = add(c, d, R);
      const u = d[0] * right[0] + d[1] * right[1] + d[2] * right[2];
      const v = d[0] * up2[0] + d[1] * up2[1] + d[2] * up2[2];
      row.push(b.vert(p, d, 3, u, v, head));
    }
    rows.push(row);
  }
  for (let j = 0; j < NV; j++) for (let i = 0; i < NU; i++) b.quad(rows[j][i], rows[j][i + 1], rows[j + 1][i + 1], rows[j + 1][i]);
}

/** 胡须：每侧 8 根，三排从胡须垫长出；uv =（沿长度 0..1, 横向 -1..1）。 */
function addWhiskers(b: Builder, side: 1 | -1): void {
  const head = BONE_INDEX.head;
  const root: V3 = [WHISKER_ROOT[0], WHISKER_ROOT[1] * side, WHISKER_ROOT[2]];
  const specs: [number, number, number, number, number, number, number][] = [
    /* [方位角（相对正前，弧度）, 仰角, 长度, 根部前后偏移, 根部上下偏移, 向后弯的量, 向下垂的量]
       评审：「等粗的白色粗线束，呈放射状且不随头部弧度弯曲」「稀疏、极细、等长、纯白，没有从毛囊长出的锥形粗细变化」。
       所以：根数 12 → 8；长度拉开档次（3.2–6.0 cm）；每一根都沿头部弧度向后弯、向下垂（不是放射状直线）；
       根部粗、梢部极细。 */
    [0.62, 0.26, 4.6, 0.3, 0.4, 0.55, 0.3],
    [0.86, 0.14, 6.0, 0.02, 0.34, 0.6, 0.34],
    [1.06, 0.04, 5.2, -0.28, 0.26, 0.55, 0.3],
    [0.7, 0.04, 4.0, 0.24, 0.1, 0.5, 0.3],
    [0.92, -0.06, 5.6, -0.04, 0.04, 0.6, 0.34],
    [1.1, -0.14, 4.2, -0.32, -0.04, 0.55, 0.3],
    [0.76, -0.16, 3.2, 0.18, -0.22, 0.5, 0.26],
    [0.98, -0.24, 3.8, -0.12, -0.3, 0.55, 0.28]
  ];
  for (const [az, el, len, dz, dy, bend, droop] of specs) {
    /* 细条：沿长度 12 段（弧线要够圆） */
    const SEG = 12;
    const r0 = add(root, [1, 0, 0], dz);
    const r1 = add(r0, [0, 0, 1], dy);
    const prev: number[] = [];
    let px = r1[0];
    let py = r1[1];
    let pz = r1[2];
    for (let s = 0; s <= SEG; s++) {
      const t = s / SEG;
      /* 方向沿毛长转：方位角向后转（贴着头部弧度绕过去）、仰角向下垂 —— 中心线是积分出来的弧，
         不是「直线 + 一点下垂」 */
      const azT = az + bend * t * t;
      const elT = el - droop * t * t;
      const dir = norm([Math.cos(azT) * Math.cos(elT), Math.sin(azT) * side * Math.cos(elT), Math.sin(elT)]);
      const side2 = norm(cross(dir, [0, 0, 1]));
      const upv = norm(cross(side2, dir));
      /* 根粗梢细：根部半径 0.075 cm、梢部 0.02 cm（盲测尺度下根部约 1.4 px；梢部再靠 alpha 渐隐） */
      const rad = 0.02 + 0.055 * Math.pow(1 - t, 0.7);
      /* 四棱柱而不是扁条：扁条从侧面看会变成一条零宽的线，评审读成「带黑色端点的虚线」 */
      prev.push(b.vert([px - side2[0] * rad, py - side2[1] * rad, pz - side2[2] * rad], [-side2[0], -side2[1], -side2[2]], 4, t, 0, head));
      prev.push(b.vert([px + upv[0] * rad, py + upv[1] * rad, pz + upv[2] * rad], upv, 4, t, 0, head));
      prev.push(b.vert([px + side2[0] * rad, py + side2[1] * rad, pz + side2[2] * rad], side2, 4, t, 0, head));
      prev.push(b.vert([px - upv[0] * rad, py - upv[1] * rad, pz - upv[2] * rad], [-upv[0], -upv[1], -upv[2]], 4, t, 0, head));
      const step = len / SEG;
      px += dir[0] * step;
      py += dir[1] * step;
      pz += dir[2] * step;
    }
    for (let s = 0; s < SEG; s++) {
      const a = prev[s * 4];
      for (let k = 0; k < 4; k++) {
        const k2 = (k + 1) % 4;
        b.quad(a + k, a + k2, a + 4 + k2, a + 4 + k);
      }
    }
  }
}

export function buildCatMesh(cell = 0.25): CatMesh {
  const t0 = typeof performance !== "undefined" ? performance.now() : 0;
  const body = surfaceNets(catField, BOUNDS.min, BOUNDS.max, cell);
  const skin = computeSkin(body.positions, body.vertexCount);
  const b = new Builder();
  for (let v = 0; v < body.vertexCount; v++) {
    b.pos.push(body.positions[v * 3], body.positions[v * 3 + 1], body.positions[v * 3 + 2]);
    b.nor.push(body.normals[v * 3], body.normals[v * 3 + 1], body.normals[v * 3 + 2]);
    b.skin.push(skin.skinIndex[v * 4], skin.skinIndex[v * 4 + 1], skin.skinIndex[v * 4 + 2], skin.skinIndex[v * 4 + 3]);
    b.wgt.push(skin.skinWeight[v * 4], skin.skinWeight[v * 4 + 1], skin.skinWeight[v * 4 + 2], skin.skinWeight[v * 4 + 3]);
    b.part.push(0);
    b.uv.push(0, 0);
  }
  for (let i = 0; i < body.indices.length; i++) b.idx.push(body.indices[i]);
  addEar(b, 1);
  addEar(b, -1);
  addEye(b, 1);
  addEye(b, -1);
  addWhiskers(b, 1);
  addWhiskers(b, -1);
  /* 环境遮蔽：沿法线向外取 3 个点（近 / 中 / 远），被别的体块挡住的地方更暗（腿根、腋下、颈下、腹下） */
  const ao = new Float32Array(b.count);
  const HS = [0.5, 1.4, 3.0];
  for (let v = 0; v < b.count; v++) {
    if (b.part[v] !== 0) {
      ao[v] = 1;
      continue;
    }
    const x = b.pos[v * 3];
    const y = b.pos[v * 3 + 1];
    const z = b.pos[v * 3 + 2];
    const nx = b.nor[v * 3];
    const ny = b.nor[v * 3 + 1];
    const nz = b.nor[v * 3 + 2];
    let occ = 0;
    for (let s = 0; s < HS.length; s++) {
      const h = HS[s];
      const d = catField(x + nx * h, y + ny * h, z + nz * h);
      occ += Math.max(0, (h - d) / h);
    }
    ao[v] = 1 - Math.min(1, (occ / HS.length) * 1.1);
  }
  /* 毛流方向 */
  const flow = new Float32Array(b.count * 3);
  for (let v = 0; v < b.count; v++) {
    furFlow(b.part[v], [b.pos[v * 3], b.pos[v * 3 + 1], b.pos[v * 3 + 2]], [b.nor[v * 3], b.nor[v * 3 + 1], b.nor[v * 3 + 2]], flow, v * 3);
  }
  /* 毛长比例 */
  const fur = new Float32Array(b.count);
  for (let v = 0; v < b.count; v++) {
    fur[v] = furScale(b.part[v], [b.pos[v * 3], b.pos[v * 3 + 1], b.pos[v * 3 + 2]]);
  }
  /* 毛撮几何 */
  const strands = buildStrands(b.pos, b.nor, b.part, flow, fur, ao, b.skin, b.wgt, b.idx);
  const t1 = typeof performance !== "undefined" ? performance.now() : 0;
  return {
    positions: new Float32Array(b.pos),
    normals: new Float32Array(b.nor),
    skinIndex: new Uint16Array(b.skin),
    skinWeight: new Float32Array(b.wgt),
    part: new Float32Array(b.part),
    uv: new Float32Array(b.uv),
    ao,
    flow,
    furScale: fur,
    indices: new Uint32Array(b.idx),
    vertexCount: b.count,
    bodyVertices: body.vertexCount,
    strands,
    buildMs: t1 - t0
  };
}
