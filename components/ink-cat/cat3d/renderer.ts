/**
 * 新猫 —— three.js 渲染器。
 *
 * 真三维场景：正交相机斜俯视 35°（几何正确的投影，脚精确落在行为模块给的舞台坐标上）、
 * SkinnedMesh 骨骼蒙皮（38 根骨骼，每帧由 rig.ts 解算后直接写 bone.matrixWorld）、
 * 自写 GLSL 水墨材质（ink.ts）、inverted hull 描边、解析接触阴影。
 *
 * 画进宿主画布当前绑定的帧缓冲（预乘 alpha，叠在标题 DOM 之上）。
 */
import * as THREE from "three";
import { buildCatMesh } from "./build";
import { B, BONES } from "./skeleton";
import { solveCat3D, type Solved } from "./rig";
import { FS_BODY, FS_EYE, FS_SHADOW, PALETTE, VS_BODY, VS_EYE, VS_SHADOW } from "./ink";
import { JOINTS, TAIL, type V3 } from "./sdf";
import type { Cat3DState } from "./pose";

export interface Cat3DFrame {
  /** 封面镜头的推近系数与原点（与墨层同一个变换） */
  cam: number;
  origin: [number, number];
  /** 侧光带（封面给的）：位置 / 宽度 / 强度 / 倾斜 / 基准 y */
  lightX: number;
  lightW: number;
  lightK: number;
  tilt: number;
  /** 舞台尺寸（CSS px） */
  res: [number, number];
  time: number;
  lightPivotY?: number;
}

export interface Cat3DRenderer {
  /** 着色器编译 / 链接是否完成（不阻塞主线程；未完成时 draw 什么都不画） */
  ready(): boolean;
  /** solved 由 rig.ts 解算好（integrate 也要用它算嘴的位置，所以不在这里重复解算） */
  draw(solved: Solved, state: Cat3DState, frame: Cat3DFrame): void;
  /** WebGL 资源计数（验收「旧猫资源已释放」用）：几何 / 纹理 / 着色器程序数量 */
  stats(): { geometries: number; textures: number; programs: number };
  dispose(): void;
}

const DEG = Math.PI / 180;
const TILT = 35 * DEG;
const COS_T = Math.cos(TILT);
const SIN_T = Math.sin(TILT);
const LIGHT: [number, number, number] = (() => {
  const v: [number, number, number] = [0.92, -0.32, 0.62];
  const l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
})();
const SHADOW_DIR: [number, number] = [(LIGHT[0] / LIGHT[2]) * 0.3, (LIGHT[1] / LIGHT[2]) * 0.3];
const v3 = (c: readonly [number, number, number]): THREE.Vector3 => new THREE.Vector3(c[0], c[1], c[2]);

export function createCat3DRenderer(gl: WebGLRenderingContext): Cat3DRenderer {
  const canvas = gl.canvas as HTMLCanvasElement | null;
  if (!canvas) throw new Error("cat3d: 没有画布");

  const renderer = new THREE.WebGLRenderer({
    canvas,
    context: gl as WebGL2RenderingContext,
    alpha: true,
    premultipliedAlpha: true,
    antialias: true,
    depth: true,
    stencil: false,
    preserveDrawingBuffer: true,
    powerPreference: "high-performance"
  });
  renderer.autoClear = false;
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;

  /* —— 网格与蒙皮 —— */
  const meshData = buildCatMesh(0.55);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(meshData.positions, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(meshData.normals, 3));
  geo.setAttribute("skinIndex", new THREE.BufferAttribute(meshData.skinIndex, 4));
  geo.setAttribute("skinWeight", new THREE.BufferAttribute(meshData.skinWeight, 4));
  geo.setIndex(new THREE.BufferAttribute(meshData.indices, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

  const bones: THREE.Bone[] = [];
  const inverses: THREE.Matrix4[] = [];
  for (let i = 0; i < BONES.length; i++) {
    const b = new THREE.Bone();
    b.matrixAutoUpdate = false;
    b.matrixWorldAutoUpdate = false;
    b.matrixWorld.identity();
    bones.push(b);
    inverses.push(new THREE.Matrix4().makeTranslation(-BONES[i].pos[0], -BONES[i].pos[1], -BONES[i].pos[2]));
  }
  const skeleton = new THREE.Skeleton(bones, inverses);

  const mkU = (outline: number): Record<string, THREE.IUniform> => ({
    uRes: { value: new THREE.Vector2(1, 1) },
    uOrigin: { value: new THREE.Vector2(0, 0) },
    uCam: { value: 1 },
    uOutline: { value: outline },
    uL: { value: v3(LIGHT) },
    uV: { value: new THREE.Vector3(0, Math.cos(TILT), Math.sin(TILT)) },
    uLightX: { value: 0 },
    uLightW: { value: 1 },
    uLightK: { value: 0 },
    uTilt: { value: 0 },
    uPivotY: { value: 0 },
    uTime: { value: 0 },
    uT0: { value: v3(PALETTE.t0) },
    uT1: { value: v3(PALETTE.t1) },
    uT2: { value: v3(PALETTE.t2) },
    uT3: { value: v3(PALETTE.t3) },
    uT4: { value: v3(PALETTE.t4) },
    uInk: { value: v3(PALETTE.ink) },
    uJade: { value: v3(PALETTE.jade) },
    uCoat: { value: new THREE.Vector3(2, 0.5, 0.6) },
    uMask: { value: new THREE.Vector4(1.2, 5.5, 6.5, 0) }
  });

  const uBody = mkU(0);
  const uLine = mkU(1);
  const matBody = new THREE.ShaderMaterial({ uniforms: uBody, vertexShader: VS_BODY, fragmentShader: FS_BODY, side: THREE.DoubleSide });
  const matLine = new THREE.ShaderMaterial({ uniforms: uLine, vertexShader: VS_BODY, fragmentShader: FS_BODY, side: THREE.BackSide, depthWrite: false });

  const body = new THREE.SkinnedMesh(geo, matBody);
  const outline = new THREE.SkinnedMesh(geo, matLine);
  for (const m of [body, outline]) {
    m.bindMode = THREE.DetachedBindMode;
    m.bindMatrix.identity();
    m.bindMatrixInverse.identity();
    m.bind(skeleton, new THREE.Matrix4());
    m.frustumCulled = false;
  }

  /* —— 眼睛 / 鼻 / 胡须：跟着头骨走 —— */
  const uEye = {
    uJade: { value: v3(PALETTE.jade) },
    uInk: { value: v3(PALETTE.ink) },
    uT0: { value: v3(PALETTE.t0) },
    uBlink: { value: 0 }
  };
  const matEye = new THREE.ShaderMaterial({ uniforms: uEye, vertexShader: VS_EYE, fragmentShader: FS_EYE, side: THREE.DoubleSide, depthTest: false });
  const eyeGeo = new THREE.CircleGeometry(0.95, 20);
  const eyes: THREE.Mesh[] = [];
  for (const side of [1, -1]) {
    const e = new THREE.Mesh(eyeGeo, matEye);
    /* 头骨局部（相对 atlas）：眼在脸的前侧，朝前略外 */
    e.position.set(3.6, side * 2.15, 1.25);
    e.rotation.set(0, side * 0.42, 0);
    e.renderOrder = 3;
    eyes.push(e);
  }
  const noseMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(PALETTE.cinnabar[0], PALETTE.cinnabar[1], PALETTE.cinnabar[2]) });
  const nose = new THREE.Mesh(new THREE.CircleGeometry(0.5, 3), noseMat);
  nose.position.set(6.5, 0, 0.1);
  nose.rotation.set(0, Math.PI / 2, Math.PI);
  nose.renderOrder = 3;
  const headGroup = new THREE.Group();
  headGroup.add(eyes[0], eyes[1], nose);
  headGroup.matrixAutoUpdate = false;

  /* 胡须：6 根细墨线（每侧 3 根） */
  const whiskerPts: number[] = [];
  for (const side of [1, -1]) {
    for (const [dz, len] of [[0.25, 6.2], [-0.05, 7.0], [-0.35, 5.6]] as [number, number][]) {
      whiskerPts.push(5.2, side * 1.7, -0.2 + dz * 0.4, 5.0 - 0.6, side * (1.7 + len), -0.2 + dz * 2.2);
    }
  }
  const whiskerGeo = new THREE.BufferGeometry();
  whiskerGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(whiskerPts), 3));
  const whiskers = new THREE.LineSegments(whiskerGeo, new THREE.LineBasicMaterial({ color: new THREE.Color(PALETTE.ink[0], PALETTE.ink[1], PALETTE.ink[2]) }));
  whiskers.renderOrder = 3;
  headGroup.add(whiskers);

  /* —— 场景层级：group（舞台映射 + 位姿）→ 猫体 / 描边 / 头部附件 —— */
  const group = new THREE.Group();
  group.add(body, outline, headGroup);
  const scene = new THREE.Scene();
  scene.add(group);

  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -4000, 4000);

  /* —— 接触阴影：全屏 quad —— */
  const occ = new Float32Array(14 * 4);
  const occK = new Float32Array(14);
  const uShadow = {
    uOcc: { value: occ },
    uOccK: { value: occK },
    uShadowDir: { value: new THREE.Vector2(SHADOW_DIR[0], SHADOW_DIR[1]) },
    uRes: { value: new THREE.Vector2(1, 1) },
    uShadowCol: { value: v3(PALETTE.shadow) },
    uCam: { value: 1 },
    uBox: { value: new THREE.Vector4(0, 0, 1, 1) }
  };
  const quadGeo = new THREE.BufferGeometry();
  quadGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0]), 3));
  quadGeo.setIndex([0, 1, 2, 2, 1, 3]);
  const shadowMat = new THREE.ShaderMaterial({
    uniforms: uShadow,
    vertexShader: VS_SHADOW,
    fragmentShader: FS_SHADOW,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor
  });
  const shadowQuad = new THREE.Mesh(quadGeo, shadowMat);
  shadowQuad.frustumCulled = false;
  shadowQuad.renderOrder = -1;
  const sceneShadow = new THREE.Scene();
  sceneShadow.add(shadowQuad);
  const camQuad = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);

  let readyFlag = false;
  let failed = false;
  let dead = false;
  let fails = 0;
  const maskCur = new THREE.Vector4(1.2, 5.5, 6.5, 0);
  let maskInit = false;
  let lastTime = 0;

  /**
   * 预热：用绑定姿态画一帧，把「第一次 draw」的一次性开销（几何体上传、骨骼纹理创建、
   * 着色器首次使用）留在初始化阶段。不预热的话它会落在影片结束后的第一帧上
   * —— 实测是 125–129 ms 的主线程块。
   */
  function warmUp(): void {
    const st: Cat3DState = {
      root: { x: 0, y: 0, heading: 0 },
      spine: [
        [JOINTS.withers[0], JOINTS.withers[1], JOINTS.withers[2]],
        [JOINTS.thorax[0], JOINTS.thorax[1], JOINTS.thorax[2]],
        [JOINTS.lumbar[0], JOINTS.lumbar[1], JOINTS.lumbar[2]],
        [JOINTS.hip[0], JOINTS.hip[1], JOINTS.hip[2]]
      ],
      neck: [JOINTS.neckRoot[0], JOINTS.neckRoot[1], JOINTS.neckRoot[2]],
      feet: [
        [JOINTS.frontToe[0], JOINTS.frontToe[1], 0],
        [JOINTS.frontToe[0], -JOINTS.frontToe[1], 0],
        [JOINTS.hindToe[0], JOINTS.hindToe[1], 0],
        [JOINTS.hindToe[0], -JOINTS.hindToe[1], 0]
      ],
      tail: TAIL.map((t) => [t[0], t[1], t[2]] as [number, number, number]),
      head: { yaw: 0, pitch: 0, roll: 0, jaw: 0 },
      ears: [0, 0],
      earTwitch: [0, 0],
      earTurn: [0, 0],
      breath: 0,
      breathAmp: 0,
      blink: 0,
      whisker: 0,
      arch: 0,
      pawWeight: [0, 0, 0, 0],
      coat: { pattern: 2, seed: 0.5, tone: 0.6 },
      k: 3,
      ratio: 1
    };
    const bw = Math.max(2, gl.drawingBufferWidth);
    const bh = Math.max(2, gl.drawingBufferHeight);
    /* 画三帧、姿态各不相同：GPU 侧的管线状态（混合、深度、裁剪）在不同姿态下才会全部走到 */
    for (let i = 0; i < 3; i++) {
      const s2: Cat3DState = JSON.parse(JSON.stringify(st));
      s2.spine[i % 4][2] += 0.6 * (i - 1);
      s2.tail[i % 9][1] += 1.5 * (i - 1);
      s2.feet[i % 4][2] += 0.8 * i;
      s2.breath = i * 0.3;
      s2.blink = i * 0.4;
      s2.head.yaw = 0.3 * (i - 1);
      draw(solveCat3D(s2), s2, { cam: 1, origin: [0, 0], lightX: 0, lightW: 1, lightK: 0.5 * i, tilt: 0, res: [bw, bh], time: i * 0.37 });
    }
  }

  /* 着色器异步编译：three.js 用 KHR_parallel_shader_compile，主线程不阻塞 */
  try {
    Promise.all([renderer.compileAsync(scene, cam), renderer.compileAsync(sceneShadow, camQuad)])
      .then(() => {
        readyFlag = true;
        try {
          warmUp();
        } catch {
          /* 预热失败不影响后续：下一次 draw 会再试 */
        }
      })
      .catch((e: unknown) => {
        failed = true;
        if (typeof console !== "undefined") console.warn("[cat3d] 着色器编译失败：" + (e instanceof Error ? e.message : String(e)));
      });
  } catch (e) {
    failed = true;
    if (typeof console !== "undefined") console.warn("[cat3d] 初始化失败：" + (e instanceof Error ? e.message : String(e)));
  }

  const m4 = new THREE.Matrix4();
  const q4 = new THREE.Quaternion();
  const p3 = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);

  function draw(solved: Solved, st: Cat3DState, frame: Cat3DFrame): void {
    if (dead || failed || !readyFlag || gl.isContextLost()) return;
    const rw = frame.res[0];
    const rh = frame.res[1];
    if (!(rw > 0 && rh > 0)) return;

    try {

      /* 骨骼：直接写 matrixWorld（蒙皮矩阵 = 当前 × 绑定逆） */
      for (let i = 0; i < BONES.length; i++) {
        p3.set(solved.pos[i * 3], solved.pos[i * 3 + 1], solved.pos[i * 3 + 2]);
        q4.set(solved.rot[i * 4], solved.rot[i * 4 + 1], solved.rot[i * 4 + 2], solved.rot[i * 4 + 3]);
        bones[i].matrixWorld.compose(p3, q4, one);
      }
      skeleton.update();

      /* 头部附件跟着头骨 */
      m4.compose(
        p3.set(solved.pos[B.head * 3], solved.pos[B.head * 3 + 1], solved.pos[B.head * 3 + 2]),
        q4.set(solved.rot[B.head * 4], solved.rot[B.head * 4 + 1], solved.rot[B.head * 4 + 2], solved.rot[B.head * 4 + 3]),
        one
      );
      headGroup.matrix.copy(m4);
      headGroup.matrixWorld.copy(m4);
      uEye.uBlink.value = st.blink;
      /* 胡须摆动：绕吻部左右摆一点 */
      whiskers.rotation.set(0, st.whisker * 0.12, 0);

      /* 整体位姿：舞台坐标 → 世界（y 向下 → 镜像；35° 俯视下纸面 y 被压缩 cos35°，除回去脚才落在舞台坐标上） */
      const k = st.k;
      group.scale.set(k, -k, k);
      group.position.set(st.root.x, -st.root.y / COS_T, 0);
      group.rotation.order = "ZYX";
      group.rotation.set(0, 0, -st.root.heading);
      group.updateMatrixWorld(true);

      /* 相机：正交、斜俯视 35°，对准整张舞台 */
      const cx = rw / 2;
      const cyW = -(rh / 2) / COS_T;
      const D = 2000;
      cam.left = -cx;
      cam.right = cx;
      cam.top = rh / 2;
      cam.bottom = -rh / 2;
      cam.near = -4000;
      cam.far = 4000;
      cam.position.set(cx, cyW - SIN_T * D, COS_T * D);
      cam.up.set(0, 1, 0);
      cam.lookAt(cx, cyW, 0);
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld(true);

      const camK = frame.cam > 0 ? frame.cam : 1;
      const ox = frame.origin[0];
      const oy = frame.origin[1];
      const pivotY = typeof frame.lightPivotY === "number" && isFinite(frame.lightPivotY) ? frame.lightPivotY : rh / 2;

      for (const u of [uBody, uLine]) {
        (u.uRes.value as THREE.Vector2).set(rw, rh);
        (u.uOrigin.value as THREE.Vector2).set(ox, oy);
        u.uCam.value = frame.cam;
        u.uLightX.value = frame.lightX;
        u.uLightW.value = Math.max(1, frame.lightW);
        u.uLightK.value = Math.max(0, frame.lightK);
        u.uTilt.value = frame.tilt;
        u.uPivotY.value = pivotY;
        u.uTime.value = frame.time;
        (u.uCoat.value as THREE.Vector3).set(st.coat.pattern, st.coat.seed, st.coat.tone);
      }
      /* 千变万化：blaze 宽窄 / 前肢袜高 / 后肢袜高 / 尾尖白 都由 coat.seed 派生，
         每次进入封面是一只不同的奶牛猫，但始终读得出是黑白花 */
      const sd = st.coat.seed;
      const h1 = Math.abs((sd * 7.31) % 1);
      const h2 = Math.abs((sd * 13.7) % 1);
      const h3 = Math.abs((sd * 23.9) % 1);
      const target = new THREE.Vector4(0.38 + h1 * 0.85, 2.8 + h2 * 6, 3 + h3 * 9, h1 > 0.55 ? 1 : 0);
      /* coat 换一次（每 20–40 秒）时花纹不能突变：向目标缓动，速率与行为层的 seed / tone 缓动一致（0.8/s） */
      const dt = Math.max(0, Math.min(0.1, frame.time - lastTime));
      lastTime = frame.time;
      if (!maskInit) {
        maskCur.copy(target);
        maskInit = true;
      } else {
        maskCur.lerp(target, Math.min(1, dt * 0.8));
      }
      (uBody.uMask.value as THREE.Vector4).copy(maskCur);
      (uLine.uMask.value as THREE.Vector4).copy(maskCur);
      /* 描边线宽：按舞台分辨率给一个屏幕上的固定像素宽度（笔锋由噪声在片元里调） */
      uLine.uOutline.value = 1.6 + 0.25 * st.k;

      /* 接触阴影的遮挡体（舞台坐标：x、y 直接用，高度按 sin35° 投到屏幕上方） */
      let n = 0;
      const push = (p: THREE.Vector3, r: number, kk: number): void => {
        if (n >= 14) return;
        /* 猫局部 → 舞台：沿朝向 / 横向分解 */
        const cs = Math.cos(st.root.heading);
        const sn = Math.sin(st.root.heading);
        const sx = st.root.x + (p.x * cs - p.y * sn) * k;
        const sy = st.root.y + (p.x * sn + p.y * cs) * k - p.z * k * SIN_T;
        occ[n * 4] = sx;
        occ[n * 4 + 1] = sy;
        occ[n * 4 + 2] = p.z * k * SIN_T;
        occ[n * 4 + 3] = Math.max(0.5, r * k);
        occK[n++] = kk;
      };
      for (let i = 0; i < 4; i++) push(solved.paws[i], 2.1, 0.78);
      push(p3.set(solved.pos[B.spine0 * 3], solved.pos[B.spine0 * 3 + 1], solved.pos[B.spine0 * 3 + 2]), 5.2, 0.3);
      push(p3.set(solved.pos[B.spine1 * 3], solved.pos[B.spine1 * 3 + 1], solved.pos[B.spine1 * 3 + 2]), 5.8, 0.3);
      push(p3.set(solved.pos[B.spine2 * 3], solved.pos[B.spine2 * 3 + 1], solved.pos[B.spine2 * 3 + 2]), 5.2, 0.3);
      push(p3.set(solved.pos[B.spine3 * 3], solved.pos[B.spine3 * 3 + 1], solved.pos[B.spine3 * 3 + 2]), 5.6, 0.3);
      push(m4.elements.length ? p3.set(solved.pos[B.head * 3], solved.pos[B.head * 3 + 1], solved.pos[B.head * 3 + 2]) : p3, 4.2, 0.3);
      for (let i = 1; i <= 6; i++) push(p3.set(solved.pos[(B.tail0 + i) * 3], solved.pos[(B.tail0 + i) * 3 + 1], solved.pos[(B.tail0 + i) * 3 + 2]), 1.9, 0.2 - i * 0.015);
      for (; n < 14; n++) occK[n] = 0;

      /* —— 画：先阴影，再猫 —— */
      const vp = gl.getParameter(gl.VIEWPORT) as Int32Array;
      renderer.setRenderTarget(null);
      renderer.setViewport(vp[0], vp[1], vp[2], vp[3]);
      renderer.setScissorTest(false);

      (uShadow.uRes.value as THREE.Vector2).set(rw, rh);
      uShadow.uCam.value = frame.cam;
      /* 阴影范围：猫的包围盒（舞台坐标）外扩 */
      const bx = st.root.x;
      const by = st.root.y;
      const ext = 95 * k * 0.5;
      (uShadow.uBox.value as THREE.Vector4).set(bx - ext, by - ext * 0.8, bx + ext, by + ext * 0.9);
      renderer.render(sceneShadow, camQuad);

      renderer.render(scene, cam);
      renderer.resetState();
      fails = 0;
    } catch {
      if (++fails >= 3) dead = true;
      try {
        renderer.resetState();
      } catch {
        /* 上下文已丢：忽略 */
      }
    }
  }

  function dispose(): void {
    if (dead) return;
    dead = true;
    try {
      geo.dispose();
      eyeGeo.dispose();
      whiskerGeo.dispose();
      quadGeo.dispose();
      matBody.dispose();
      matLine.dispose();
      matEye.dispose();
      noseMat.dispose();
      shadowMat.dispose();
      (whiskers.material as THREE.Material).dispose();
      skeleton.dispose();
      renderer.dispose();
    } catch {
      /* 上下文已丢：忽略 */
    }
  }

  return {
    ready: () => readyFlag && !failed,
    draw,
    stats: () => ({
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      programs: renderer.info.programs ? renderer.info.programs.length : 0
    }),
    dispose
  };
}
