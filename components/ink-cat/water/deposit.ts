/**
 * 脚印沉积层：独立的 RGBA8 通道，与水波解耦。
 *   .r = 墨量（落地加法），.g = 水（落地取 MAX），都是 0..1 的普通 8 位量，LINEAR 可直接采样。
 *
 * 淡去（与帧率无关）：
 *   ink' = max(ink · exp(−dt/τ_ink) − ε_ink·dt + 抖动, 0)
 *   wet' = max(wet · exp(−dt/τ_wet) − ε_wet·dt + 抖动, 0)
 * 指数项管形状，线性减项管收尾。
 *
 * 抖动 = 随机舍入：8 位定点下，纯乘法衰减每帧只减零点几个量化级，四舍五入之后原地不动 ——
 * 实测墨量会卡在 0.4392（112/255）上永久残留。写入前加一个 ±0.5 LSB、逐帧变化的偏置，
 * 舍入的期望值就是浮点值本身：既不卡死，也不引入帧率依赖（抖动幅度只有满量程的 0.2%）。
 * 16 位打包的高度场没有这个问题（每步死区减掉整整 1 个量化级），所以只有沉积层需要它。
 *
 * 爪印形状：1 个掌垫 + 4 个趾垫。边缘距离被纸纹噪声扰动、内部浓度也被噪声调制 ——
 * 硬边爪印是廉价的，纸纹要吃进边缘里。噪声在舞台坐标里算，镜头推近时与纸面同步。
 */

/** 墨迹 e 折时间（秒） */
export const INK_TAU = 3.2;
/** 水痕 e 折时间（秒）：比墨干得快 */
export const WET_TAU = 1.8;
/** 线性收尾项（每秒）：指数衰减到尾巴之后由它接手，把最后一点残影清掉 */
export const INK_EPS = 0.06;
export const WET_EPS = 0.05;
/** 一次盖印最多几个爪印（WebGL1 循环界必须是常量） */
export const MAX_PRINTS = 8;
/**
 * 沉积层长边上限（像素）与相对舞台的倍率。
 * 倍率取 1（长边超 1024 的舞台按 1024 截）：爪印半径只有 11–14 px，一半分辨率下趾垫只剩 2–3 个纹素，
 * 形状糊成一团；实测 1280×800 舞台取 0.8 倍（1024×640）时趾垫与掌垫分得开。
 */
export const DEPOSIT_MAX = 1600;
export const DEPOSIT_SCALE = 1.0;

export const DEPOSIT_NOISE = [
  "float hash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }",
  "float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);",
  "  return mix(mix(hash(i), hash(i+vec2(1.0,0.0)), u.x), mix(hash(i+vec2(0.0,1.0)), hash(i+vec2(1.0,1.0)), u.x), u.y); }",
  "float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 3; i++){ s += a * vnoise(p); p = p * 2.03 + vec2(19.7, 7.3); a *= 0.5; } return s / 0.875; }"
].join("\n");

export const DEPOSIT_BODY = [
  "uniform sampler2D uPrev;",
  "uniform vec2 uStage;",
  "uniform float uFade;",
  "uniform float uSeed;",
  "uniform vec4 uInk;",
  "uniform vec4 uWet;",
  "uniform vec4 uPrint[8];",
  "uniform float uPrintS[8];",
  "varying vec2 vUv;",
  DEPOSIT_NOISE,
  "float ell(vec2 l, vec2 c, vec2 rad, float ang){",
  "  vec2 d = l - c;",
  "  float ca = cos(ang), sa = sin(ang);",
  "  d = vec2(ca * d.x + sa * d.y, -sa * d.x + ca * d.y);",
  "  return length(d / rad);",
  "}",
  "/* 爪垫到中心的归一化距离（掌垫 + 4 个趾垫取最近）；+x 是爪尖方向，nz 是纸纹对边缘的扰动 */",
  "float pawDist(vec2 l, float nz){",
  "  float d = ell(l, vec2(-0.20, 0.0), vec2(0.60, 0.70), 0.0);",
  "  for (int i = 0; i < 4; i++) {",
  "    float k = float(i) - 1.5;",
  "    float a = k * 0.60;",
  "    vec2 c = vec2(cos(a), sin(a)) * (1.12 - 0.08 * abs(k)) + vec2(-0.06, 0.0);",
  "    d = min(d, ell(l, c, vec2(0.26, 0.20), a));",
  "  }",
  "  return d + nz;",
  "}",
  "/* 浓度：中心浓、边缘淡。显示端按阈值收干，所以边缘先干、中心最后干（不是整枚印一起变淡） */",
  "float paw(vec2 l, float nz){ return 1.0 - smoothstep(0.42, 1.0, pawDist(l, nz)); }",
  "void main(){",
  "  vec2 p = vUv * uStage;",
  "  vec4 prev = texture2D(uPrev, vUv);",
  "  /* 淡去速率 = 纸纹（哪一片干得快）× 浓度（浓墨干得慢、淡边干得快）—— 破掉「整枚印均匀变淡」 */",
  "  float dry = vnoise(p * 0.055 + 7.7);",
  "  float rate = mix(0.62, 1.5, dry) * mix(1.35, 0.72, prev.r);",
  "  float ink = prev.r * exp(-uFade * rate / uInk.x) - uInk.y * uFade;",
  "  float wet = prev.g * exp(-uFade * mix(0.8, 1.35, dry) / uWet.x) - uWet.y * uFade;",
  "  float dth = (hash(p + uSeed) - 0.5) / 255.0;",
  "  ink = max(ink + dth, 0.0);",
  "  wet = max(wet + dth, 0.0);",
  "  for (int i = 0; i < 8; i++) {",
  "    float s = uPrintS[i];",
  "    if (s > 0.0) {",
  "      vec2 q = p - uPrint[i].xy;",
  "      float r = max(uPrint[i].z, 1.0);",
  "      if (dot(q, q) < 6.25 * r * r) {",
  "        float ca = cos(uPrint[i].w), sa = sin(uPrint[i].w);",
  "        vec2 l = vec2(ca * q.x + sa * q.y, -sa * q.x + ca * q.y) / r;",
  "        float n1 = fbm(p * 0.17 + 3.1);",
  "        float n2 = vnoise(p * 0.33 + 11.0);",
  "        float nz = n1 * 0.62 + n2 * 0.38 - 0.5;",
  "        /* 边缘噪声只做「不规则湿边」，幅度必须小于趾垫间隙（否则掌垫与趾垫会被填平成一团） */",
  "        float m = paw(l, nz * 0.26);",
  "        float wm = paw(l * 0.80, nz * 0.20 + 0.05);",
  "        ink += m * s * (0.72 + 0.34 * n2);",
  "        wet = max(wet, wm * s);",
  "      }",
  "    }",
  "  }",
  "  gl_FragColor = vec4(clamp(ink, 0.0, 1.0), clamp(wet, 0.0, 1.0), 0.0, 1.0);",
  "}"
].join("\n");
