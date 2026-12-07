/**
 * 新猫的 three.js 渲染器：SkinnedMesh + 自写 GLSL，纯代码逐帧渲染。
 *
 * 相机：正交、仰角由调用方给（封面用 33° 左右，比旧猫的 55° 低得多，侧面轮廓才立得住）。
 * 地面是 z = 0 的平面：屏幕 x = 地面 x·k，屏幕 y = 地面 y·sin(仰角)·k − 高度·cos(仰角)·k。
 * 脚（高度 0）因此精确落在行为层给的舞台坐标上，脚印与水波才对得上。
 */
import * as THREE from "three";
import { BONES } from "./anatomy";
import { buildCatMesh } from "./build";
import { BIND_INVERSE, BONE_COUNT, makeSolved, solveCat, type CatState } from "./rig";
import { FS, VS } from "./shader";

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
  geo.setIndex(new THREE.BufferAttribute(data.indices, 1));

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

  const uniforms = {
    uLightDir: { value: new THREE.Vector3(0.55, -0.45, 0.7).normalize() },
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
    uPupil: { value: 0.25 }
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VS,
    fragmentShader: FS,
    side: THREE.DoubleSide,
    transparent: false,
    depthTest: true,
    depthWrite: true
  });
  const mesh = new THREE.SkinnedMesh(geo, mat);
  mesh.bind(skeleton, new THREE.Matrix4());
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  const scene = new THREE.Scene();
  scene.add(mesh);

  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -2000, 2000);
  const solved = makeSolved();
  let compiled = false;
  let disposed = false;
  /* 着色器异步编译（KHR_parallel_shader_compile）：提交后主线程不阻塞 */
  const compile = renderer.compileAsync(scene, cam).then(
    () => {
      compiled = true;
    },
    (e) => {
      if (typeof console !== "undefined") console.warn("[cat] 着色器编译失败：" + String(e && (e as Error).message ? (e as Error).message : e));
    }
  );
  void compile;

  const vLight = new THREE.Vector3();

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
      uniforms.uViewDir.value.set(0, -ce, se);
      vLight.set(frame.light[0], frame.light[1], frame.light[2]).normalize();
      uniforms.uLightDir.value.copy(vLight);
      uniforms.uSeed.value = state.coat.seed;
      uniforms.uTone.value = state.coat.tone;
      uniforms.uBlink.value = state.blink;
      uniforms.uWhisker.value = state.whisker;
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
      mat.dispose();
      skeleton.dispose();
      renderer.dispose();
    }
  };
}

export { BONES };
