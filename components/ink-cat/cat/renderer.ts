/**
 * 新猫的 three.js 渲染器：SkinnedMesh + 自写 GLSL，纯代码逐帧渲染。
 *
 * - 毛发：皮肤层（SkinnedMesh）+ 毛丝层（SkinnedMesh + InstancedBufferGeometry，15 万根实例化细毛丝）。
 * - 软阴影：先从光源方向渲一张深度图（只有皮肤层参与投影），主着色器里做泊松盘 PCF。
 * - 相机：正交、仰角由调用方给（封面用 33° 左右，比旧猫的 55° 低得多，侧面轮廓才立得住）。
 * 地面是 z = 0 的平面：屏幕 x = 地面 x·k，屏幕 y = 地面 y·sin(仰角)·k − 高度·cos(仰角)·k。
 * 脚（高度 0）因此精确落在行为层给的舞台坐标上，脚印与水波才对得上。
 */
import * as THREE from "three";
import { BONES, BONE_INDEX } from "./anatomy";
import { buildCatMesh } from "./build";
import { FUR } from "./fur";
import { BIND_INVERSE, BONE_COUNT, makeSolved, solveCat, type CatState } from "./rig";
import { FS, GROUND_FS, GROUND_VS, SHADOW_FS, SHADOW_VS, STRAND_FS, STRAND_VS, VS } from "./shader";

export interface CatFrame {
  /** 画布像素尺寸 */
  res: [number, number];
  /** 画布像素 / 厘米 */
  k: number;
  /** 相机仰角（弧度）：地面在屏幕上的纵向压缩 = sin(elev) */
  elev: number;
  /** 侧光方向（世界坐标，未归一化）：指向光源 */
  light: [number, number, number];
  /** 秒 */
  time: number;
  /** 封面推近的中心（画布像素）；不给就是画布中心 */
  center?: [number, number];
  /** 封面推近倍数（1 = 不推近） */
  zoom?: number;
  /**
   * 地面：猫的软阴影落在上面。不给就不画。
   * opaque = 整块铺色（影棚地面，验收图用）；否则只在已有纸面上压暗（封面）。
   */
  ground?: { color: [number, number, number]; shadowK: number; opaque: boolean };
}

export interface CatRenderer {
  /** 着色器是否编译完成（查询不阻塞主线程） */
  ready(): boolean;
  /** 解算并画一帧（画进当前绑定的帧缓冲，不清屏） */
  draw(state: CatState, frame: CatFrame): void;
  /** 只解算不画（诊断 / 验收用）：返回嘴的位置与是否被拉直 */
  solve(state: CatState): { mouth: [number, number, number]; stretched: boolean };
  /** WebGL 资源计数 */
  stats(): { geometries: number; textures: number; programs: number };
  /** 网格构建耗时（ms） */
  buildMs: number;
  dispose(): void;
}

/** 网格分辨率（cm）：0.28 cm 一格 —— 构建约 0.5 s（放在封面的预演里，不占入场时间轴） */
const CELL = 0.28;
/** 阴影深度图分辨率 */
const SHADOW_RES = 1024;

export function createCatRenderer(gl: WebGLRenderingContext): CatRenderer {
  const canvas = gl.canvas as HTMLCanvasElement;
  const renderer = new THREE.WebGLRenderer({
    canvas,
    context: gl as WebGL2RenderingContext,
    antialias: true,
    alpha: true,
    premultipliedAlpha: true,
    preserveDrawingBuffer: true,
    powerPreference: "high-performance"
  });
  renderer.autoClear = false;
  renderer.setPixelRatio(1);
  renderer.setSize(canvas.width, canvas.height, false);

  const data = buildCatMesh(CELL);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(data.positions, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(data.normals, 3));
  geo.setAttribute("skinIndex", new THREE.BufferAttribute(data.skinIndex, 4));
  geo.setAttribute("skinWeight", new THREE.BufferAttribute(data.skinWeight, 4));
  geo.setAttribute("part", new THREE.BufferAttribute(data.part, 1));
  geo.setAttribute("uvw", new THREE.BufferAttribute(data.uv, 2));
  geo.setAttribute("ao", new THREE.BufferAttribute(data.ao, 1));
  geo.setAttribute("flow", new THREE.BufferAttribute(data.flow, 3));
  geo.setIndex(new THREE.BufferAttribute(data.indices, 1));

  /* 毛丝几何：实例化。模板 (seg+1)*2 个顶点全猫共用一份，每根毛只带 19 个浮点 + 4 个 uint16 实例属性 */
  const st = data.strands;
  const sgeo = new THREE.InstancedBufferGeometry();
  sgeo.setAttribute("position", new THREE.BufferAttribute(st.template, 3));
  sgeo.setIndex(new THREE.BufferAttribute(st.indices, 1));
  sgeo.setAttribute("root", new THREE.InstancedBufferAttribute(st.root, 3));
  sgeo.setAttribute("normal", new THREE.InstancedBufferAttribute(st.normal, 3));
  sgeo.setAttribute("flow", new THREE.InstancedBufferAttribute(st.flow, 3));
  sgeo.setAttribute("params", new THREE.InstancedBufferAttribute(st.params, 4));
  sgeo.setAttribute("ao", new THREE.InstancedBufferAttribute(st.ao, 1));
  sgeo.setAttribute("clump", new THREE.InstancedBufferAttribute(st.clump, 4));
  sgeo.setAttribute("cid", new THREE.InstancedBufferAttribute(st.cid, 1));
  sgeo.setAttribute("extra", new THREE.InstancedBufferAttribute(st.extra, 2));
  sgeo.setAttribute("skinIndex", new THREE.InstancedBufferAttribute(st.skinIndex, 4));
  sgeo.setAttribute("skinWeight", new THREE.InstancedBufferAttribute(st.skinWeight, 4));
  sgeo.instanceCount = st.count;

  const bones: THREE.Bone[] = [];
  const inverses: THREE.Matrix4[] = [];
  for (let i = 0; i < BONE_COUNT; i++) {
    const b = new THREE.Bone();
    b.matrixAutoUpdate = false;
    b.matrixWorldAutoUpdate = false;
    bones.push(b);
    inverses.push(new THREE.Matrix4().fromArray(BIND_INVERSE, i * 16));
  }
  const skeleton = new THREE.Skeleton(bones, inverses);
  const identity = new THREE.Matrix4();

  /* —— 阴影深度图 —— */
  const shadowRT = new THREE.WebGLRenderTarget(SHADOW_RES, SHADOW_RES, { depthBuffer: true, stencilBuffer: false, generateMipmaps: false });
  /* 硬件比较采样：LINEAR + compareFunction → 每个抽头是 2×2 纹素的双线性比较（阴影边缘没有纹素台阶） */
  const depthTex = new THREE.DepthTexture(SHADOW_RES, SHADOW_RES);
  depthTex.minFilter = THREE.LinearFilter;
  depthTex.magFilter = THREE.LinearFilter;
  depthTex.compareFunction = THREE.LessEqualCompare;
  shadowRT.depthTexture = depthTex;
  const shadowCam = new THREE.OrthographicCamera(-60, 60, 60, -60, 1, 900);
  const shadowMat = new THREE.ShaderMaterial({ vertexShader: SHADOW_VS, fragmentShader: SHADOW_FS, side: THREE.DoubleSide, colorWrite: false });
  /* 阴影投射体：皮肤层去掉胡须（part 4）—— 胡须的落影是一把细线，柔光下本该被虚掉，
     留在深度图里反而会在头部落影的边缘露出一排「梳齿」 */
  const casterIdx: number[] = [];
  for (let i = 0; i < data.indices.length; i += 3) {
    const a = data.indices[i];
    const b = data.indices[i + 1];
    const c = data.indices[i + 2];
    if (data.part[a] < 3.5 && data.part[b] < 3.5 && data.part[c] < 3.5) casterIdx.push(a, b, c);
  }
  const casterGeo = new THREE.BufferGeometry();
  casterGeo.setAttribute("position", geo.getAttribute("position"));
  casterGeo.setAttribute("normal", geo.getAttribute("normal"));
  casterGeo.setAttribute("skinIndex", geo.getAttribute("skinIndex"));
  casterGeo.setAttribute("skinWeight", geo.getAttribute("skinWeight"));
  casterGeo.setIndex(new THREE.BufferAttribute(new Uint32Array(casterIdx), 1));
  const caster = new THREE.SkinnedMesh(casterGeo, shadowMat);
  caster.bind(skeleton, identity);
  caster.frustumCulled = false;
  caster.matrixAutoUpdate = false;
  const shadowScene = new THREE.Scene();
  shadowScene.add(caster);

  /* —— 着色器参数（皮肤层与毛撮层共用） —— */
  const U = {
    uLightDir: { value: new THREE.Vector3(0.55, -0.45, 0.7).normalize() },
    /* 补光：主光的另一侧、偏低、偏冷；轮廓逆光：背后上方 —— 把毛尖打透 */
    uFillDir: { value: new THREE.Vector3(-0.6, -0.55, 0.25).normalize() },
    uRimDir: { value: new THREE.Vector3(-0.25, 0.75, 0.6).normalize() },
    uViewDir: { value: new THREE.Vector3(0, 0.84, 0.54) },
    uPaper: { value: new THREE.Vector3(0.914, 0.886, 0.812) },
    uInk: { value: new THREE.Vector3(0.07, 0.075, 0.07) },
    uInkSoft: { value: new THREE.Vector3(0.47, 0.475, 0.46) },
    uSheen: { value: new THREE.Vector3(0.27, 0.31, 0.3) },
    uNose: { value: new THREE.Vector3(0.76, 0.52, 0.48) },
    uIris: { value: new THREE.Vector3(0.78, 0.74, 0.36) },
    uSeed: { value: 0.37 },
    uTone: { value: 0.6 },
    uBlink: { value: 0 },
    uWhisker: { value: 0 },
    uPupil: { value: 0.25 },
    uFurDensity: { value: FUR.density },
    uFurLong: { value: FUR.long },
    /* 毛丝层的屏幕空间参数：画布像素尺寸（算「一个像素对应多长的世界长度」）与最小像素宽度 */
    uRes: { value: new THREE.Vector2(1, 1) },
    uFurMinPx: { value: FUR.minPx },
    uGroundZ: { value: 0 },
    uShadowMap: { value: depthTex },
    uShadowMatrix: { value: new THREE.Matrix4() },
    uShadowTexel: { value: new THREE.Vector2(1 / SHADOW_RES, 1 / SHADOW_RES) },
    uShadowBias: { value: 0.0006 },
    /* 半影半径（每个轴的 UV 单位；阴影相机的视锥收紧后两个轴的纹素大小不同） */
    uShadowSoft: { value: new THREE.Vector2(0.005, 0.005) },
    uShadowK: { value: 0.85 }
  };
  const skinMat = new THREE.ShaderMaterial({ uniforms: U, vertexShader: VS, fragmentShader: FS, side: THREE.DoubleSide, transparent: false, depthTest: true, depthWrite: true });
  /* 毛丝层：半透明软边混合、不写深度（毛与毛之间不需要排序），画在地面之后 */
  /* 选 (c) 不写深度 + alpha 混合：毛丝靠数量叠出毛被，逐根排序没有意义；写深度会在每根毛后面留下「洞」（只挡住后面的毛），
     alpha-to-coverage 要画布有 MSAA —— 上下文是外部传进来的，antialias 由调用方决定，不能依赖 */
  const strandMat = new THREE.ShaderMaterial({
    uniforms: U,
    vertexShader: STRAND_VS,
    fragmentShader: STRAND_FS,
    side: THREE.DoubleSide,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor
  });
  const skin = new THREE.SkinnedMesh(geo, skinMat);
  skin.bind(skeleton, identity);
  skin.frustumCulled = false;
  skin.matrixAutoUpdate = false;
  skin.renderOrder = 0;
  const strands = new THREE.SkinnedMesh(sgeo, strandMat);
  strands.bind(skeleton, identity);
  strands.frustumCulled = false;
  strands.matrixAutoUpdate = false;
  strands.renderOrder = 2;

  /* —— 地面：一块大平面，只为接住猫的软阴影 —— */
  /* 单位正方形（±1），每帧按阴影图的范围缩放：只盖住猫的落影那一块，不铺满画布 */
  const groundGeo = new THREE.BufferGeometry();
  groundGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  groundGeo.setIndex([0, 1, 2, 0, 2, 3]);
  const groundMat = new THREE.ShaderMaterial({
    uniforms: {
      uShadowMap: U.uShadowMap,
      uShadowMatrix: U.uShadowMatrix,
      uShadowTexel: U.uShadowTexel,
      uShadowBias: U.uShadowBias,
      uShadowSoft: U.uShadowSoft,
      uGround: { value: new THREE.Vector3(0, 0, 0) },
      uShadowK: { value: 0.5 },
      uOpaque: { value: 0 },
      uSoftK: { value: 3.0 },
      uPaws: { value: [new THREE.Vector2(), new THREE.Vector2(), new THREE.Vector2(), new THREE.Vector2()] },
      uPawH: { value: [0, 0, 0, 0] },
      uChain: { value: [new THREE.Vector2(), new THREE.Vector2(), new THREE.Vector2(), new THREE.Vector2(), new THREE.Vector2(), new THREE.Vector2(), new THREE.Vector2()] },
      uBodyDir: { value: new THREE.Vector2(1, 0) },
      uContactK: { value: 0.45 },
      uRes: { value: new THREE.Vector2(1, 1) }
    },
    vertexShader: GROUND_VS,
    fragmentShader: GROUND_FS,
    side: THREE.DoubleSide,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor
  });
  const groundMesh = new THREE.Mesh(groundGeo, groundMat);
  groundMesh.frustumCulled = false;
  groundMesh.renderOrder = -1;
  groundMesh.visible = false;

  const scene = new THREE.Scene();
  scene.add(groundMesh);
  scene.add(skin);
  scene.add(strands);

  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -600, 1600);
  const solved = makeSolved();
  let compiled = false;
  let disposed = false;
  /* 着色器异步编译（KHR_parallel_shader_compile）：提交后主线程不阻塞 */
  const jobs = [renderer.compileAsync(scene, cam), renderer.compileAsync(shadowScene, shadowCam)];
  let pending = jobs.length;
  for (const job of jobs) {
    void job.then(
      () => {
        if (--pending === 0) compiled = true;
      },
      (e) => {
        if (typeof console !== "undefined") console.warn("[cat] 着色器编译失败：" + String(e && (e as Error).message ? (e as Error).message : e));
      }
    );
  }

  const vLight = new THREE.Vector3();
  const headIdx = BONE_INDEX.head;

  return {
    buildMs: data.buildMs,
    ready() {
      return compiled && !disposed;
    },
    solve(state: CatState) {
      solveCat(state, solved);
      return { mouth: solved.mouth, stretched: solved.stretched };
    },
    draw(state: CatState, frame: CatFrame) {
      if (disposed || !compiled) return;
      solveCat(state, solved);
      for (let i = 0; i < BONE_COUNT; i++) bones[i].matrixWorld.fromArray(solved.matrices, i * 16);
      const [w, h] = frame.res;
      const k = frame.k;
      U.uRes.value.set(w, h);
      const se = Math.sin(frame.elev);
      const ce = Math.cos(frame.elev);
      /* 封面推近：以 center 为中心放大 zoom 倍 —— 画布中心对应「未推近画布」上的哪一点 */
      const zoom = frame.zoom && frame.zoom > 0 ? frame.zoom : 1;
      const cx = frame.center ? frame.center[0] : w / 2;
      const cy = frame.center ? frame.center[1] : h / 2;
      const px = cx + (w / 2 - cx) / zoom;
      const py = cy + (h / 2 - cy) / zoom;
      cam.left = -w / 2 / zoom / k;
      cam.right = w / 2 / zoom / k;
      cam.top = h / 2 / zoom / k;
      cam.bottom = -h / 2 / zoom / k;
      /* 画布中心对应的地面点（世界：x 向右、y 远离观众、z 向上） */
      const gx = px / k;
      const gy = -py / (se * k);
      cam.position.set(gx, gy - ce * 400, se * 400);
      cam.up.set(0, se, ce);
      cam.lookAt(gx, gy, 0);
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld(true);
      U.uViewDir.value.set(0, -ce, se);
      vLight.set(frame.light[0], frame.light[1], frame.light[2]).normalize();
      U.uLightDir.value.copy(vLight);
      U.uSeed.value = state.coat.seed;
      U.uTone.value = state.coat.tone;
      U.uBlink.value = state.blink;
      U.uWhisker.value = state.whisker;
      /* 竖瞳随光：头朝向光源时收成细缝，背光时放大；再叠一点缓慢的呼吸式起伏 */
      const M = solved.matrices;
      const ho = headIdx * 16;
      const facing = Math.max(0, M[ho] * vLight.x + M[ho + 1] * vLight.y + M[ho + 2] * vLight.z);
      U.uPupil.value = 0.2 + 0.45 * (1 - facing) + 0.04 * Math.sin(frame.time * 1.7);

      /* 阴影相机：按**光源空间**里关节的包围盒收紧（原来包住整只猫的球，一半纹素浪费在猫外面）——
         同样的深度图分辨率下，腿和爪的落影边缘更细；半影半径按世界长度给，不随视锥大小变 */
      const J3 = solved.joints;
      let mx = 0;
      let my = 0;
      let mz = 0;
      for (let i = 0; i < BONE_COUNT; i++) {
        mx += J3[i * 3];
        my += J3[i * 3 + 1];
        mz += J3[i * 3 + 2];
      }
      mx /= BONE_COUNT;
      my /= BONE_COUNT;
      mz /= BONE_COUNT;
      /* 光源空间的基：zc = 指向光源；xc / yc = 阴影相机的右 / 上（与 lookAt(up = (0,0,1)) 一致） */
      const zx = vLight.x;
      const zy = vLight.y;
      const zz = vLight.z;
      let xx = -zy;
      let xy = zx;
      const xz = 0;
      const xl = Math.hypot(xx, xy) || 1;
      xx /= xl;
      xy /= xl;
      const yx = zy * xz - zz * xy;
      const yy = zz * xx - zx * xz;
      const yz = zx * xy - zy * xx;
      let mnx = Infinity;
      let mxx = -Infinity;
      let mny = Infinity;
      let mxy = -Infinity;
      for (let i = 0; i < BONE_COUNT; i++) {
        const dx = J3[i * 3] - mx;
        const dy = J3[i * 3 + 1] - my;
        const dz = J3[i * 3 + 2] - mz;
        const lx = dx * xx + dy * xy + dz * xz;
        const ly = dx * yx + dy * yy + dz * yz;
        if (lx < mnx) mnx = lx;
        if (lx > mxx) mxx = lx;
        if (ly < mny) mny = ly;
        if (ly > mxy) mxy = ly;
      }
      const R = Math.max(mxx - mnx, mxy - mny) / 2 + 8;
      shadowCam.left = mnx - 8;
      shadowCam.right = mxx + 8;
      shadowCam.bottom = mny - 8;
      shadowCam.top = mxy + 8;
      shadowCam.position.set(mx + vLight.x * 400, my + vLight.y * 400, mz + vLight.z * 400);
      shadowCam.up.set(0, 0, 1);
      shadowCam.lookAt(mx, my, mz);
      shadowCam.updateProjectionMatrix();
      shadowCam.updateMatrixWorld(true);
      U.uShadowMatrix.value.multiplyMatrices(shadowCam.projectionMatrix, shadowCam.matrixWorldInverse);
      U.uShadowBias.value = 0.35 / (shadowCam.far - shadowCam.near);
      U.uShadowSoft.value.set(0.45 / Math.max(20, mxx - mnx + 16), 0.45 / Math.max(20, mxy - mny + 16));

      const g = frame.ground;
      groundMesh.visible = !!g;
      if (g) {
        groundMat.uniforms.uGround.value.set(g.color[0], g.color[1], g.color[2]);
        groundMat.uniforms.uShadowK.value = g.shadowK;
        groundMat.uniforms.uOpaque.value = g.opaque ? 1 : 0;
        groundMat.uniforms.uSoftK.value = g.opaque ? 3.0 : 1.8;
        groundMesh.position.set(mx, my, 0);
        /* 影棚地面要铺满画布；封面的纸面阴影只需要盖住猫的落影那一块 */
        /* 封面的纸面阴影要盖住落影最远的那一端（光斜时落影会被推到身体投影之外 40 cm 以上） */
        groundMesh.scale.set(g.opaque ? 600 : R + 45, g.opaque ? 600 : R + 45, 1);
        /* 接触阴影的位置：身体（颈根 ↔ 髋 ↔ 头）的地面投影折线与四只爪 */
        const nb = BONE_INDEX.spine0 * 3;
        const hp = BONE_INDEX.spine5 * 3;
        const ax = J3[nb] - J3[hp];
        const ay = J3[nb + 1] - J3[hp + 1];
        const al = Math.hypot(ax, ay) || 1;
        groundMat.uniforms.uBodyDir.value.set(ax / al, ay / al);
        for (let i = 0; i < 6; i++) {
          const o = BONE_INDEX["spine" + i] * 3;
          groundMat.uniforms.uChain.value[i].set(J3[o], J3[o + 1]);
        }
        groundMat.uniforms.uChain.value[6].set(J3[headIdx * 3], J3[headIdx * 3 + 1]);
        for (let i = 0; i < 4; i++) {
          groundMat.uniforms.uPaws.value[i].set(solved.paws[i * 3], solved.paws[i * 3 + 1]);
          /* 爪心离地 1.1 cm；抬起来的爪（摆动相）接触阴影要更淡更散 */
          groundMat.uniforms.uPawH.value[i] = Math.max(0, solved.paws[i * 3 + 2] - 1.1);
        }
        groundMat.uniforms.uContactK.value = g.opaque ? 0.58 : 0.45;
        groundMat.uniforms.uRes.value.set(w, h);
      }

      renderer.setRenderTarget(shadowRT);
      renderer.clear(true, true, false);
      renderer.render(shadowScene, shadowCam);
      renderer.setRenderTarget(null);
      renderer.render(scene, cam);
    },
    stats() {
      const i = renderer.info;
      return { geometries: i.memory.geometries, textures: i.memory.textures, programs: i.programs ? i.programs.length : 0 };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      geo.dispose();
      casterGeo.dispose();
      sgeo.dispose();
      skinMat.dispose();
      strandMat.dispose();
      shadowMat.dispose();
      groundGeo.dispose();
      groundMat.dispose();
      shadowRT.dispose();
      depthTex.dispose();
      skeleton.dispose();
      renderer.dispose();
    }
  };
}

export { BONES };
