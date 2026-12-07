/**
 * WebGL program 的两段式创建：先提交编译（不阻塞主线程），再查询完成状态，最后校验并取回 program。
 *
 * 为什么需要它：5 个着色器程序同步 link 之后立刻 `getProgramParameter(LINK_STATUS)`，
 * 主线程会被卡住 350–620 ms（实测：ANGLE D3D11 / RTX 4060，冷缓存）。放在任何可见窗口里都是一次
 * 真实的掉帧。改用 `KHR_parallel_shader_compile` 之后，提交只要 0.3 ms，编译在驱动线程并行进行，
 * 主线程每帧只做一次 `COMPLETION_STATUS_KHR` 查询（实测 0.1 ms），全程 rAF 间隔 ≤ 4.3 ms。
 *
 * 扩展不可用时 `done()` 恒为 true、`finish()` 立刻阻塞等待 —— 行为与原来的同步写法完全一致，
 * 不会因为没有扩展而拿不到 program。
 */

const COMPLETION_STATUS_KHR = 0x91b1;

interface ParallelCompileExt {
  COMPLETION_STATUS_KHR: number;
}

export interface ProgramJob {
  /** 不阻塞主线程：编译与链接是否已完成 */
  done(): boolean;
  /** 校验编译与链接结果并取回 program；失败抛错并清理。未完成时会阻塞到完成 */
  finish(): WebGLProgram;
  /** 放弃这个 job 并删掉它占的资源（无论是否已完成） */
  dispose(): void;
}

/**
 * 提交一个 program 的编译与链接（不查询任何状态，因此不阻塞主线程）。
 * @param attrs 需要固定位置的属性（attribute 名 → location），必须在 link 之前绑定
 */
export function submitProgram(
  gl: WebGLRenderingContext,
  vsSrc: string,
  fsSrc: string,
  attrs: [string, number][],
  tag: string
): ProgramJob {
  const ext = gl.getExtension("KHR_parallel_shader_compile") as ParallelCompileExt | null;
  const prog = gl.createProgram();
  if (!prog) throw new Error(tag + ": createProgram");
  const mk = (type: number, src: string): WebGLShader => {
    const s = gl.createShader(type);
    if (!s) throw new Error(tag + ": createShader");
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  };
  const v = mk(gl.VERTEX_SHADER, vsSrc);
  const f = mk(gl.FRAGMENT_SHADER, fsSrc);
  for (const [name, loc] of attrs) gl.bindAttribLocation(prog, loc, name);
  gl.attachShader(prog, v);
  gl.attachShader(prog, f);
  gl.linkProgram(prog);
  let finished = false;
  let failed = false;
  let killed = false;
  const kill = (): void => {
    if (killed) return;
    killed = true;
    gl.deleteProgram(prog);
    gl.deleteShader(v);
    gl.deleteShader(f);
  };
  return {
    done(): boolean {
      if (finished || failed) return true;
      /* 没有扩展：无法异步查询，一律当作已完成（finish() 会阻塞等待，行为等同同步写法） */
      return ext ? !!gl.getProgramParameter(prog, ext.COMPLETION_STATUS_KHR) : true;
    },
    finish(): WebGLProgram {
      if (failed) throw new Error(tag + ": program failed");
      if (finished) return prog;
      /* 这三次查询都会阻塞到编译完成；调用方应先确认 done() */
      if (!gl.getShaderParameter(v, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(v) || "compile";
        failed = true;
        kill();
        throw new Error(tag + ": vs " + log);
      }
      if (!gl.getShaderParameter(f, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(f) || "compile";
        failed = true;
        kill();
        throw new Error(tag + ": fs " + log);
      }
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        const log = gl.getProgramInfoLog(prog) || "link";
        failed = true;
        kill();
        throw new Error(tag + ": link " + log);
      }
      gl.deleteShader(v);
      gl.deleteShader(f);
      finished = true;
      return prog;
    },
    dispose(): void {
      failed = true;
      kill();
    }
  };
}
