"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { RotateCcw, Volume2, VolumeX } from "lucide-react";
import {
  CFG,
  clamp,
  domState,
  grainOffset,
  inkState,
  maskCss,
  type InkState,
  type Layout,
  type Schedule
} from "./timeline";
import { COMP_U, DISC12, FS_COMP, FS_INK, INK_U, VS } from "./shader";
import { audioReady, playInkDrop, unlockAudio } from "./sound";
import InkCat from "./InkCat";

const useIsoLayout = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/** 首帧不等 JS：这段内联脚本只在 <html> 上打标记，CSS 据此决定首帧近空白；无 JS 时直接是完整封面 */
const INLINE_BOOT =
  "(function(d){d.classList.add('js');try{if(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches)d.classList.add('rm')}catch(e){}})(document.documentElement);";

/* 素材常量：与 scripts/cover-assets.py 的输出对齐 */
const PAPER_SCALE = 512;
const PAPER_MEAN = 0.433;
const PAPER_STD = 0.06;
const FLECK_N = 64;
const FLECK_CELL = 8;

type Vec3 = [number, number, number];

function mix3(a: Vec3, b: Vec3, k: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

export default function InkCover() {
  const router = useRouter();
  const coverRef = useRef<HTMLElement>(null);
  const domRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const sheenRef = useRef<HTMLDivElement>(null);
  const eyebrowRef = useRef<HTMLParagraphElement>(null);
  const subRef = useRef<HTMLParagraphElement>(null);
  const enterWrapRef = useRef<HTMLDivElement>(null);
  const enterRef = useRef<HTMLButtonElement>(null);
  const signRef = useRef<HTMLDivElement>(null);
  const grainRef = useRef<HTMLDivElement>(null);
  const replayRef = useRef<HTMLButtonElement>(null);

  const [soundOn, setSoundOn] = useState(false);
  const [reduced, setReduced] = useState(false);
  const soundOnRef = useRef(false);
  const reducedRef = useRef(false);
  const navigatingRef = useRef(false);
  const engineRef = useRef<{ replay: () => void; enter: () => void } | null>(null);

  useIsoLayout(() => {
    const root = document.documentElement;
    const cover = coverRef.current;
    const dom = domRef.current;
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    const title = titleRef.current;
    const sheen = sheenRef.current;
    const eyebrow = eyebrowRef.current;
    const sub = subRef.current;
    const enterWrap = enterWrapRef.current;
    const enter = enterRef.current;
    const sign = signRef.current;
    const grain = grainRef.current;
    const replay = replayRef.current;
    if (!cover || !dom || !canvas || !wrap || !title || !sheen || !eyebrow || !sub || !enterWrap || !enter || !sign || !grain || !replay) {
      return;
    }

    const params = new URLSearchParams(location.search);
    const mq = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    let reducedNow = root.classList.contains("rm") || !!(mq && mq.matches);
    reducedRef.current = reducedNow;
    setReduced(reducedNow);
    /* 客户端导航回到封面时内联脚本不会重跑：这里补上标记，并清掉上一次交给大厅的承接标记 */
    root.classList.add("js");
    root.classList.remove("ink-handoff");

    const timers: number[] = [];
    let raf = 0;
    let disposed = false;

    /* ================= 版面测量 ================= */
    let L: Layout | null = null;
    let camNow = 1;

    function measure() {
      if (!cover || !title) return;
      const sr = cover.getBoundingClientRect();
      const tr = title.getBoundingClientRect();
      const k = camNow;
      const tx = (tr.left - sr.left) / k;
      const ty = (tr.top - sr.top) / k;
      const tw = tr.width / k;
      const th = tr.height / k;
      const fpx = parseFloat(getComputedStyle(title).fontSize);
      const pad = fpx * 0.32;
      L = {
        w: sr.width,
        h: sr.height,
        tx,
        ty,
        tw,
        th,
        fpx,
        cx: tx + tw / 2,
        cy: ty + th * CFG.impactY,
        a: tw * CFG.bloomA,
        b: th * CFG.bloomB,
        gRect: [tx - pad, ty - pad, tw + pad * 2, th + pad * 2],
        dropR: clamp(fpx * 0.058, 4.5, 10),
        lightX0: tx - tw * 0.16,
        lightX1: tx + tw * 1.16,
        lightW: clamp(tw * 0.085, 36, 110),
        blobs: [
          { x: tx + tw / 2 - tx, y: ty + th * CFG.impactY - ty, r: Math.hypot(tw * 0.5, th * 0.6) * 1.06, s: 0.36, d: 0.0 },
          { x: tw * 0.14, y: th * 0.68, r: tw * 0.52, s: 0.44, d: 0.2 },
          { x: tw * 0.88, y: th * 0.3, r: tw * 0.52, s: 0.44, d: 0.3 }
        ]
      };
    }

    /* ================= WebGL ================= */
    let gl: WebGLRenderingContext | null = null;
    let progInk: WebGLProgram | null = null;
    let progComp: WebGLProgram | null = null;
    let vbo: WebGLBuffer | null = null;
    let glyphTex: WebGLTexture | null = null;
    let paperTex: WebGLTexture | null = null;
    let fleckTex: WebGLTexture | null = null;
    let inkTex: WebGLTexture | null = null;
    let fbo: WebGLFramebuffer | null = null;
    const UI: Record<string, WebGLUniformLocation | null> = {};
    const UC: Record<string, WebGLUniformLocation | null> = {};
    let qScale = 1;

    function compile(g: WebGLRenderingContext, type: number, src: string) {
      const s = g.createShader(type);
      if (!s) throw new Error("shader");
      g.shaderSource(s, src);
      g.compileShader(s);
      if (!g.getShaderParameter(s, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(s) || "shader");
      return s;
    }

    function program(g: WebGLRenderingContext, fs: string) {
      const p = g.createProgram();
      if (!p) throw new Error("program");
      g.attachShader(p, compile(g, g.VERTEX_SHADER, VS));
      g.attachShader(p, compile(g, g.FRAGMENT_SHADER, fs));
      g.linkProgram(p);
      if (!g.getProgramParameter(p, g.LINK_STATUS)) throw new Error(g.getProgramInfoLog(p) || "link");
      return p;
    }

    function texFromImage(g: WebGLRenderingContext, img: TexImageSource, repeat: boolean, nearest: boolean) {
      const t = g.createTexture();
      if (!t) throw new Error("texture");
      g.bindTexture(g.TEXTURE_2D, t);
      g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, false);
      g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, nearest ? g.NEAREST : g.LINEAR);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, nearest ? g.NEAREST : g.LINEAR);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, repeat ? g.REPEAT : g.CLAMP_TO_EDGE);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, repeat ? g.REPEAT : g.CLAMP_TO_EDGE);
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, img);
      return t;
    }

    function initGL(): boolean {
      if (params.has("nowebgl") || !canvas) return false;
      const opts: WebGLContextAttributes = {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: "high-performance"
      };
      try {
        gl = (canvas.getContext("webgl", opts) || canvas.getContext("experimental-webgl", opts)) as WebGLRenderingContext | null;
      } catch {
        gl = null;
      }
      if (!gl) return false;
      const g = gl;
      try {
        progInk = program(g, FS_INK);
        progComp = program(g, FS_COMP);
        vbo = g.createBuffer();
        g.bindBuffer(g.ARRAY_BUFFER, vbo);
        g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), g.STATIC_DRAW);
        const bind = (p: WebGLProgram, names: string[], bag: Record<string, WebGLUniformLocation | null>) => {
          g.useProgram(p);
          const loc = g.getAttribLocation(p, "aPos");
          g.enableVertexAttribArray(loc);
          g.vertexAttribPointer(loc, 2, g.FLOAT, false, 0, 0);
          for (const n of names) bag[n] = g.getUniformLocation(p, n);
        };
        bind(progInk, INK_U, UI);
        bind(progComp, COMP_U, UC);
        glyphTex = g.createTexture();
        g.bindTexture(g.TEXTURE_2D, glyphTex);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
        g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, 1, 1, 0, g.RGBA, g.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
        inkTex = g.createTexture();
        fbo = g.createFramebuffer();
        g.disable(g.BLEND);
        g.clearColor(0, 0, 0, 0);
        return true;
      } catch (e) {
        if (params.has("debug")) console.warn("[ink] shader:", e && (e as Error).message);
        gl = null;
        return false;
      }
    }

    function sizeCanvas() {
      if (!gl || !L || !canvas || !inkTex) return;
      const g = gl;
      const dpr = Math.min(window.devicePixelRatio || 1, CFG.dprMax);
      const s = dpr * 1.035 * qScale;
      let w = Math.max(2, Math.round(L.w * s));
      let h = Math.max(2, Math.round(L.h * s));
      const maxPx = 2560 * 1600;
      if (w * h > maxPx) {
        const f = Math.sqrt(maxPx / (w * h));
        w = Math.round(w * f);
        h = Math.round(h * f);
      }
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        g.bindTexture(g.TEXTURE_2D, inkTex);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
        g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, w, h, 0, g.RGBA, g.UNSIGNED_BYTE, null);
        g.bindFramebuffer(g.FRAMEBUFFER, fbo);
        g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, inkTex, 0);
        g.bindFramebuffer(g.FRAMEBUFFER, null);
      }
      g.viewport(0, 0, w, h);
    }

    /* 字形覆盖率贴图：逐字按 DOM 的实际位置画，保证与真实文本逐像素对齐 */
    function buildGlyph() {
      if (!gl || !L || !title || !cover || !glyphTex) return;
      const g = gl;
      const sr = cover.getBoundingClientRect();
      const k = camNow;
      const gr = L.gRect;
      const cs = getComputedStyle(title);
      const font = cs.fontWeight + " " + L.fpx + "px " + cs.fontFamily;
      const spans = title.querySelectorAll<HTMLElement>(".ic-line, .ic-w");
      const chars: { ch: string; x: number; y: number }[] = [];
      for (const s of Array.from(spans)) {
        const node = s.firstChild;
        if (!node || node.nodeType !== 3) continue;
        const probe = document.createElement("span");
        probe.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
        s.appendChild(probe);
        const pr = probe.getBoundingClientRect();
        s.removeChild(probe);
        for (let j = 0; j < node.textContent!.length; j++) {
          const range = document.createRange();
          range.setStart(node, j);
          range.setEnd(node, j + 1);
          const rect = range.getBoundingClientRect();
          chars.push({ ch: node.textContent!.charAt(j), x: (rect.left - sr.left) / k, y: (pr.bottom - sr.top) / k });
        }
      }
      const level = (scale: number, color: string) => {
        const c = document.createElement("canvas");
        c.width = Math.max(2, Math.ceil(gr[2] * scale));
        c.height = Math.max(2, Math.ceil(gr[3] * scale));
        const x = c.getContext("2d")!;
        x.scale(scale, scale);
        x.translate(-gr[0], -gr[1]);
        x.fillStyle = color;
        x.font = font;
        x.textBaseline = "alphabetic";
        x.textAlign = "left";
        for (const n of chars) if (n.ch !== " ") x.fillText(n.ch, n.x, n.y);
        return c;
      };
      const sT = clamp(77 / L.fpx, 0.5, 1);
      const sW = clamp(18.9 / L.fpx, 0.1, 0.5);
      const sV = clamp(5.9 / L.fpx, 0.03, 0.2);
      const tw = Math.max(2, Math.ceil(gr[2] * sT));
      const thh = Math.max(2, Math.ceil(gr[3] * sT));
      const comb = document.createElement("canvas");
      comb.width = tw;
      comb.height = thh;
      const cg = comb.getContext("2d")!;
      cg.fillStyle = "#000";
      cg.fillRect(0, 0, tw, thh);
      cg.globalCompositeOperation = "lighter";
      cg.imageSmoothingEnabled = true;
      cg.imageSmoothingQuality = "high";
      cg.drawImage(level(sT, "#ff0000"), 0, 0, tw, thh);
      cg.drawImage(level(sW, "#00ff00"), 0, 0, tw, thh);
      cg.drawImage(level(sV, "#0000ff"), 0, 0, tw, thh);
      g.bindTexture(g.TEXTURE_2D, glyphTex);
      g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, false);
      g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, comb);
    }

    function tokenRGB(name: string): Vec3 {
      const v = getComputedStyle(root).getPropertyValue(name).trim();
      const m = /^#([0-9a-f]{6})$/i.exec(v);
      if (!m) return [0.898, 0.867, 0.792];
      const n = parseInt(m[1], 16);
      return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    }

    let tone: Vec3[] | null = null;
    let warm: Vec3 = [1, 1, 1];
    let cool: Vec3 = [1, 1, 1];
    let paperCol: Vec3 = [0.898, 0.867, 0.792];
    /* 纸纹强度：与样式表里 .ic-paper 的 opacity 一致；导出降级终态图时临时置 0（那张图只含墨） */
    let paperK = 0.07;

    function readTokens() {
      const paper = tokenRGB("--ink-paper");
      const muted = tokenRGB("--ink-paper-muted");
      const faint = tokenRGB("--ink-paper-faint");
      const gold = tokenRGB("--ink-gold");
      const jade = tokenRGB("--ink-jade");
      /* 墨分五色：清（偏青玉）→ 淡 → 重 → 浓（宣纸）→ 焦（偏金） */
      tone = [mix3(faint, jade, 0.35), mix3(muted, faint, 0.6), muted, paper, mix3(paper, gold, 0.22)];
      paperCol = paper;
      warm = mix3([1, 1, 1], [gold[0] / paper[0], gold[1] / paper[1], gold[2] / paper[2]], 0.35);
      cool = mix3([1, 1, 1], [jade[0] / paper[0], jade[1] / paper[1], jade[2] / paper[2]], 0.35);
    }

    function drawInk(st: InkState | null) {
      if (!gl || !st || !L || !canvas || !progInk || !progComp || !tone || !glyphTex || !paperTex || !fleckTex || !inkTex || !fbo) return;
      const g = gl;
      /* 第一遍：墨的模拟 → 离屏纹理 */
      g.bindFramebuffer(g.FRAMEBUFFER, fbo);
      g.viewport(0, 0, canvas.width, canvas.height);
      g.useProgram(progInk);
      g.uniform2f(UI.uRes, L.w, L.h);
      g.uniform2f(UI.uOrigin, L.w / 2, L.h / 2);
      g.uniform1f(UI.uCam, camNow);
      g.uniform2f(UI.uC, L.cx, L.cy);
      g.uniform2f(UI.uAB, L.a, L.b);
      g.uniform1f(UI.uBloom, st.bloom);
      g.uniform1f(UI.uImpact, st.impact);
      g.uniform1f(UI.uGlyphK, st.glyphK);
      g.uniform1f(UI.uSharp, st.sharp);
      g.uniform1f(UI.uConv, st.conv);
      g.uniform1f(UI.uRecede, st.recede);
      g.uniform1f(UI.uFocus, st.focus);
      g.uniform1f(UI.uAniso, CFG.aniso);
      g.uniform1f(UI.uWet, st.wet);
      g.uniform1f(UI.uDropY, st.dropY);
      g.uniform1f(UI.uDropA, st.dropA);
      g.uniform1f(UI.uDropR, L.dropR);
      g.uniform1f(UI.uDropS, st.dropS);
      g.uniform4f(UI.uGRect, L.gRect[0], L.gRect[1], L.gRect[2], L.gRect[3]);
      g.uniform1f(UI.uPaperScale, PAPER_SCALE);
      g.uniform1f(UI.uPaperMean, PAPER_MEAN);
      g.uniform1f(UI.uPaperStd, PAPER_STD);
      g.activeTexture(g.TEXTURE0);
      g.bindTexture(g.TEXTURE_2D, glyphTex);
      g.uniform1i(UI.uGlyph, 0);
      g.activeTexture(g.TEXTURE1);
      g.bindTexture(g.TEXTURE_2D, paperTex);
      g.uniform1i(UI.uPaper, 1);
      g.drawArrays(g.TRIANGLE_STRIP, 0, 4);

      /* 第二遍：镜头与材质 → 屏幕 */
      g.bindFramebuffer(g.FRAMEBUFFER, null);
      g.viewport(0, 0, canvas.width, canvas.height);
      g.useProgram(progComp);
      g.uniform2f(UC.uRes, L.w, L.h);
      g.uniform2f(UC.uOrigin, L.w / 2, L.h / 2);
      g.uniform1f(UC.uCam, camNow);
      g.uniform1f(UC.uPaperK, paperK);
      g.uniform3fv(UC.uPaperCol, paperCol);
      g.uniform2f(UC.uC, L.cx, L.cy);
      g.uniform1f(UC.uDefocus, st.defocus);
      g.uniform1f(UC.uLightX, st.lightX);
      g.uniform1f(UC.uLightW, L.lightW);
      g.uniform1f(UC.uLightK, st.lightK);
      g.uniform1f(UC.uRecede, st.recede);
      g.uniform1f(UC.uSharp, st.sharp);
      g.uniform1f(UC.uFade, st.fade);
      g.uniform1f(UC.uPaperScale, PAPER_SCALE);
      g.uniform1f(UC.uPaperMean, PAPER_MEAN);
      g.uniform1f(UC.uPaperStd, PAPER_STD);
      g.uniform1f(UC.uFleckCell, FLECK_CELL);
      g.uniform1f(UC.uFleckN, FLECK_N);
      g.uniform2fv(UC.uOff, DISC12);
      for (let i = 0; i < 5; i++) g.uniform3fv(UC["uTone" + i], tone[i]);
      g.uniform3fv(UC.uWarm, warm);
      g.uniform3fv(UC.uCool, cool);
      g.activeTexture(g.TEXTURE0);
      g.bindTexture(g.TEXTURE_2D, inkTex);
      g.uniform1i(UC.uInk, 0);
      g.activeTexture(g.TEXTURE1);
      g.bindTexture(g.TEXTURE_2D, paperTex);
      g.uniform1i(UC.uPaper, 1);
      g.activeTexture(g.TEXTURE2);
      g.bindTexture(g.TEXTURE_2D, fleckTex);
      g.uniform1i(UC.uFleck, 2);
      g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
    }

    /* ================= 落款：线条猫 + 落款线 ================= */
    const rulePath = sign.querySelector<SVGPathElement>("path.rule");
    const ruleLit = sign.querySelector<SVGPathElement>("path.rule-lit");
    const ruleGrad = sign.querySelector<SVGLinearGradientElement>("#ic-rule-lit");
    const signPaths = Array.from(sign.querySelectorAll<SVGPathElement>("path.d:not(.rule)"));
    const signFills = Array.from(sign.querySelectorAll<SVGElement>(".f"));
    const fronts: SVGPathElement[] = signPaths.map((p) => {
      const f = p.cloneNode(true) as SVGPathElement;
      f.setAttribute("class", "front");
      f.style.visibility = "hidden";
      p.parentNode?.insertBefore(f, p.nextSibling);
      return f;
    });
    let signN = 0;
    for (const p of signPaths) signN = Math.max(signN, Number(p.getAttribute("data-i") || 0));
    signN += 1;

    function applyRule(p: number) {
      if (!rulePath) return;
      rulePath.style.visibility = p > 0 ? "visible" : "hidden";
      rulePath.style.strokeDashoffset = (1 - p).toFixed(4);
    }

    function applySign(P: number, frontK: number) {
      const spread = 4;
      const total = signN + spread;
      for (let i = 0; i < signPaths.length; i++) {
        const k = Number(signPaths[i].getAttribute("data-i") || 0);
        const prog = clamp((P * total - k) / spread, 0, 1);
        signPaths[i].style.visibility = prog > 0 ? "visible" : "hidden";
        signPaths[i].style.strokeDashoffset = (1 - prog).toFixed(4);
        const f = fronts[i];
        const on = prog > 0.02 && prog < 0.999 && frontK > 0.01;
        f.style.visibility = on ? "visible" : "hidden";
        if (on) {
          f.style.strokeDasharray = "0.14 1";
          f.style.strokeDashoffset = (-(prog - 0.14)).toFixed(4);
          f.style.opacity = (frontK * 0.9).toFixed(3);
        }
      }
      const fill = clamp((P - 0.62) / 0.38, 0, 1);
      for (const f of signFills) {
        f.style.opacity = (fill * (f.classList.contains("vol") ? 0.06 : 1)).toFixed(3);
      }
    }

    /* 侧光扫过落款线：把着色器里的光带换算到这只猫的 viewBox 单位 */
    function applyRuleLight(lightX: number, lightK: number) {
      if (!ruleGrad || !ruleLit || !L || !cover || !sign) return;
      if (lightK < 0.004) {
        ruleLit.style.opacity = "0";
        return;
      }
      const sr = cover.getBoundingClientRect();
      const br = sign.getBoundingClientRect();
      const scale = br.width / 104 / camNow;
      const boxLeft = (br.left - sr.left) / camNow;
      const boxTop = (br.top - sr.top) / camNow;
      const ruleY = boxTop + 24 * scale;
      const bandX = lightX - (ruleY - L.cy) * 0.35;
      const vx = (bandX - boxLeft) / scale;
      const half = Math.max(12, L.lightW / scale);
      ruleGrad.setAttribute("x1", (vx - half).toFixed(2));
      ruleGrad.setAttribute("x2", (vx + half).toFixed(2));
      ruleLit.style.opacity = lightK.toFixed(3);
    }

    /* ================= 落到 DOM ================= */
    const last: Record<string, string | number> = {};

    function apply(t: number, S: Schedule) {
      if (!L || !dom || !title || !wrap || !sheen || !eyebrow || !sub || !enterWrap || !grain) return;
      const d = domState(t, S, L);
      const ink = inkState(t, S, L);
      if (Math.abs(d.cam - (Number(last.cam) || 1)) > 1e-5) {
        last.cam = d.cam;
        camNow = d.cam;
        /* 相机只作用在文字层（will-change: transform → 合成器缩放，不重栅格）；画布里的相机在着色器内 */
        dom.style.transform = d.cam === 1 ? "" : "scale(" + d.cam.toFixed(5) + ")";
      }
      const m = maskCss(d.mask, L.blobs);
      if (m !== last.mask) {
        last.mask = m;
        title.style.setProperty("-webkit-mask-image", m);
        title.style.setProperty("mask-image", m);
      }
      const f = d.blur > 0.04 ? "blur(" + d.blur.toFixed(2) + "px)" : "none";
      if (f !== last.blur) {
        last.blur = f;
        wrap.style.filter = f;
      }
      const ia = d.inkA.toFixed(3);
      if (ia !== last.inkA) {
        last.inkA = ia;
        title.style.opacity = ia;
      }
      const lx = d.lx.toFixed(2) + "%";
      if (lx !== last.lx) {
        last.lx = lx;
        sheen.style.setProperty("--ic-lx", lx);
      }
      /* 侧光层常驻绘制（见 .ic-sheen）：窗口外把渐变 alpha 归零即可，
         不用 opacity 0/1 开关 —— 那会让这一层在侧光窗口首次出现时才新建 Graphite 管线 */
      const sh = (d.sheen > 0.004 ? d.sheen : 0).toFixed(3);
      if (sh !== last.sheen) {
        last.sheen = sh;
        sheen.style.setProperty("--ic-sheen", sh);
      }
      const c = d.content.toFixed(3);
      if (c !== last.content) {
        last.content = c;
        eyebrow.style.opacity = c;
        sub.style.opacity = c;
        enterWrap.style.opacity = c;
        enterWrap.style.visibility = d.content > 0.001 ? "visible" : "hidden";
      }
      const gk = d.grain.toFixed(3);
      if (gk !== last.grain) {
        last.grain = gk;
        grain.style.opacity = gk;
      }
      if (d.grainStep !== last.grainStep) {
        last.grainStep = d.grainStep;
        const o = grainOffset(d.grainStep);
        grain.style.transform = "translate3d(" + o[0] + "px," + o[1] + "px,0)";
      }
      const sg = d.sign.toFixed(4);
      if (sg !== last.sign || d.frontK !== last.frontK) {
        last.sign = sg;
        last.frontK = d.frontK;
        applySign(d.sign, d.frontK);
      }
      const rl = d.rule.toFixed(4);
      if (rl !== last.rule) {
        last.rule = rl;
        applyRule(d.rule);
      }
      const lk = ink.lightK.toFixed(3);
      if (lk !== last.ruleLight) {
        last.ruleLight = lk;
        applyRuleLight(ink.lightX, ink.lightK);
      }
      const wa = d.washA.toFixed(3);
      if (wa !== last.washA) {
        last.washA = wa;
        const wash = wrap.querySelector<HTMLElement>(".ic-wash");
        if (wash) wash.style.opacity = wa;
      }
    }

    /* ================= 播放控制 ================= */
    let S: Schedule = CFG.full as Schedule;
    let curT = 0;
    let t0 = 0;
    let lastNow = 0;
    let playing = false;
    let done = false;
    let skipAt = -1e9;
    let dropSounded = false;
    const q = { slow: 0, fixed: params.has("q") };

    function render(t: number) {
      if (!L) return;
      t = clamp(t, 0, S.total);
      curT = t;
      apply(t, S);
      drawInk(inkState(t, S, L));
    }

    function tick(now: number) {
      if (!playing || disposed) return;
      const t = (now - t0) / 1000;
      const dt = lastNow ? now - lastNow : 0;
      lastNow = now;
      /* 自适应：连续 10 个慢帧才降一档（原来 6 个太急，中端机会在头两秒就被降分辨率） */
      if (gl && !q.fixed && t > 0.6 && dt > 40) {
        if (++q.slow >= 10) {
          q.slow = 0;
          if (qScale > 0.5) {
            qScale *= 0.7;
            sizeCanvas();
          } else {
            goFallback();
            return;
          }
        }
      } else if (q.slow > 0) {
        q.slow -= 0.5;
      }
      /* 落墨声：只在墨滴触纸那一刻，且声音已打开、AudioContext 已运行 */
      if (!dropSounded && S.mode === "full" && S.drop && t >= S.drop[1]) {
        dropSounded = true;
        if (soundOnRef.current && !reducedRef.current && audioReady()) playInkDrop();
      }
      if (t >= S.total) {
        finish();
        return;
      }
      render(t);
      raf = requestAnimationFrame(tick);
    }

    /**
     * 开钟前的预演：首访冷启动的两处卡顿（0.39 s 洇开 133–254 ms、3.21 s 侧光 225–316 ms）
     * 已定位为 GPU 进程的 DOM 离屏栅格里 Skia Graphite + Dawn 首次创建渲染管线
     * （SVG 渐变描边 = 落款线；background-clip:text + 渐变 = .ic-sheen）。
     * 这里用真实元素、真实状态把首次管线创建推到开钟之前：层不透明度是合成期属性，
     * 栅格内容与管线不变，肉眼不可见（0.003）。预热后清掉增量缓存并回到 t=0。
     */
    const frames = (n: number) =>
      new Promise<void>((r) => {
        let k = 0;
        const f = () => (++k >= n ? r() : requestAnimationFrame(f));
        requestAnimationFrame(f);
      });
    async function preroll(sched: Schedule) {
      if (!dom) return;
      /* ?pre=off：跳过预演（仅用于对照复现：冷启动首访的两处卡顿会回来） */
      if (params.get("pre") === "off") return;
      dom.style.opacity = "0.003";
      /* 侧光窗口加密：管线键对渐变档位（LinearGradient4/8）、msaa-load 变体与光带位置敏感，
         预演点必须覆盖到实际会创建管线的那些状态（首轮只到 3.25/3.4 时 3.33 s 仍卡 117 ms） */
      const pts = [0.2, 0.7, 2.2, 4.4, 4.9, sched.total];
      for (let t = 3.2; t <= 3.62; t += 0.02) pts.push(+t.toFixed(2));
      for (const t of pts) {
        apply(t, sched);
        await frames(1);
      }
      dom.style.opacity = "";
      for (const k of Object.keys(last)) delete last[k];
      apply(0, sched);
      await frames(2);
    }

    function play(sched: Schedule) {
      cancelAnimationFrame(raf);
      S = sched;
      playing = true;
      done = false;
      q.slow = 0;
      dropSounded = false;
      for (const k of Object.keys(last)) delete last[k];
      root.setAttribute("data-state", "playing");
      replay!.style.visibility = "hidden";
      replay!.style.opacity = "0";
      render(0);
      t0 = performance.now();
      lastNow = 0;
      raf = requestAnimationFrame(tick);
    }

    function finish() {
      playing = false;
      done = true;
      cancelAnimationFrame(raf);
      render(S.total);
      root.setAttribute("data-state", "done");
      replay!.style.visibility = "visible";
      replay!.style.opacity = "1";
      try {
        sessionStorage.setItem(CFG.key, "1");
      } catch {
        /* 无痕模式等场景下忽略 */
      }
    }

    function skip() {
      if (!playing) return;
      skipAt = performance.now();
      finish();
    }

    function goFallback() {
      if (!root.classList.contains("no-gl")) {
        root.classList.add("no-gl");
        gl = null;
      }
      cancelAnimationFrame(raf);
      if (playing) {
        S = CFG.fallback as Schedule;
        t0 = performance.now();
        lastNow = 0;
        for (const k of Object.keys(last)) delete last[k];
        render(0);
        raf = requestAnimationFrame(tick);
      } else {
        for (const k of Object.keys(last)) delete last[k];
        render(S.total);
      }
    }

    /* ================= Enter：进 /modules 的方式与原封面一致 ================= */
    function handleEnter() {
      if (navigatingRef.current) return;
      navigatingRef.current = true;
      const reduce = !!(mq && mq.matches);
      root.classList.add("ink-handoff");
      cover!.classList.add("is-exiting");
      /* 承接线：从落款线的位置向左延伸（坐标取自落款线的实际屏幕位置） */
      if (cover && sign && L) {
        const sr = cover.getBoundingClientRect();
        const br = sign.getBoundingClientRect();
        const scale = br.width / 104 / camNow;
        const boxLeft = (br.left - sr.left) / camNow;
        const boxTop = (br.top - sr.top) / camNow;
        cover!.style.setProperty("--ic-handoff-y", (boxTop + 24 * scale).toFixed(1) + "px");
        cover!.style.setProperty("--ic-handoff-x", (boxLeft + 64 * scale).toFixed(1) + "px");
      }
      if (reduce) {
        timers.push(window.setTimeout(() => router.push("/modules"), 460));
        return;
      }
      router.prefetch("/modules");
      timers.push(window.setTimeout(() => cover!.classList.add("is-leaving"), 1460));
      timers.push(window.setTimeout(() => router.push("/modules"), 1780));
    }

    function handleReplay() {
      if (playing) return;
      replay!.blur();
      if (gl) play(CFG.full as Schedule);
      else {
        for (const k of Object.keys(last)) delete last[k];
        play(CFG.fallback as Schedule);
      }
    }

    engineRef.current = { replay: handleReplay, enter: handleEnter };

    /* ================= 事件 ================= */
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && t.closest("[data-ic-ctl]")) return; /* 声音开关与重播不算跳过 */
      if (playing) skip();
    };
    const onWheel = () => {
      if (playing) skip();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!playing) return;
      const k = e.key;
      const tg = e.target as HTMLElement | null;
      if (k === "Tab" || k === "Shift" || k === "Control" || k === "Alt" || k === "Meta") return;
      if (tg && tg.tagName === "BUTTON" && getComputedStyle(tg).visibility !== "hidden") return;
      skip();
    };
    const onEnterClick = (e: MouseEvent) => {
      if (performance.now() - skipAt < 400) {
        e.preventDefault();
        return;
      }
      handleEnter();
    };
    let rz = 0;
    const onResize = () => {
      window.clearTimeout(rz);
      rz = window.setTimeout(() => {
        measure();
        sizeCanvas();
        buildGlyph();
        for (const k of Object.keys(last)) delete last[k];
        render(done ? S.total : curT);
      }, 120);
    };
    const onMq = (e: MediaQueryListEvent) => {
      reducedNow = e.matches;
      reducedRef.current = reducedNow;
      setReduced(reducedNow);
      root.classList.toggle("rm", reducedNow);
      if (reducedNow && playing) finish();
    };
    const onCtxLost = (e: Event) => {
      e.preventDefault();
      goFallback();
    };

    window.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    enter.addEventListener("click", onEnterClick);
    canvas.addEventListener("webglcontextlost", onCtxLost);
    if (mq && mq.addEventListener) mq.addEventListener("change", onMq);

    /* ================= 启动 ================= */
    async function loadTextures() {
      if (!gl) return;
      const g = gl;
      const load = (src: string) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error("asset " + src));
          img.src = src;
        });
      const [paper, fleck] = await Promise.all([load("/cover/paper.webp"), load("/cover/flecks.png")]);
      paperTex = texFromImage(g, paper, true, false);
      fleckTex = texFromImage(g, fleck, false, true);
    }

    function boot() {
      if (disposed) return;
      /* 画布接管后隐藏 CSS 纸纹层（纸纹改由着色器画，相机推近时与墨严格同步） */
      if (gl) cover!.classList.add("is-live");
      measure();
      sizeCanvas();
      buildGlyph();
      readTokens();
      if (params.has("capture") || params.has("t")) {
        S = CFG.full as Schedule;
        root.setAttribute("data-state", "capture");
        render(params.has("t") ? parseFloat(params.get("t") || "0") || 0 : 0);
        return;
      }
      if (reducedNow) {
        S = CFG.full as Schedule;
        finish();
        return;
      }
      if (!gl) {
        play(CFG.fallback as Schedule);
        return;
      }
      let seen = false;
      try {
        seen = sessionStorage.getItem(CFG.key) === "1";
      } catch {
        /* 忽略 */
      }
      const sched = params.has("short") || (seen && !params.has("replay")) ? (CFG.short as Schedule) : (CFG.full as Schedule);
      /* 只有完整入场需要预演（二访短版与降级链路不需要）；预演完再开钟 */
      if (sched.mode === "full") void preroll(sched).then(() => play(sched));
      else play(sched);
    }

    const fontsReady =
      document.fonts && document.fonts.load
        ? Promise.all([
            document.fonts.load('500 64px "ZZ Cover Display"', "Welcome to Ninglo's World."),
            document.fonts.load('400 16px "ZZ Cover Display"', "以墨观势 · 驭数入墨"),
            document.fonts.load('600 14px "ZZ Cover Sans"', "Ninglo · Vault of Ink Enter Replay Sound")
          ]).catch(() => {})
        : Promise.resolve();

    const glOk = initGL();
    if (!glOk) root.classList.add("no-gl");
    /* 字体最多等 1.5 s；纸纹与闪点纹理最多等 4 s —— 慢连接上宁可晚一点开场，也不要静默降级成静态图 */
    const after = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));
    const fontsOk = Promise.race([fontsReady, after(1500)]);
    const texOk = glOk ? Promise.race([loadTextures().catch(() => {}), after(4000)]) : Promise.resolve();
    const ready = Promise.all([fontsOk, texOk]).then(() => {
      /* 纹理没赶上（超时或加载失败）：按无 WebGL 兜底，绝不留一块空画布 */
      if (glOk && (!paperTex || !fleckTex)) {
        gl = null;
        root.classList.add("no-gl");
      }
      boot();
    });

    /* 抓帧 / 自检用的接口（仅在带 ?capture / ?debug / ?t 时挂出） */
    if (params.has("capture") || params.has("debug") || params.has("t")) {
      (window as unknown as Record<string, unknown>).__ink = {
        ready,
        CFG,
        seek: (t: number) => render(t),
        info: () => ({
          mode: S.mode,
          state: root.getAttribute("data-state"),
          gl: !!gl,
          reduced: reducedNow,
          total: S.total,
          L,
          canvas: [canvas.width, canvas.height]
        }),
        exportWash: () => {
          S = CFG.full as Schedule;
          paperK = 0;
          render(CFG.full.total);
          paperK = 0.07;
          const gr = L!.gRect;
          const k = canvas.width / L!.w;
          const c = document.createElement("canvas");
          c.width = Math.round(gr[2] * k);
          c.height = Math.round(gr[3] * k);
          c.getContext("2d")!.drawImage(canvas, gr[0] * k, gr[1] * k, gr[2] * k, gr[3] * k, 0, 0, c.width, c.height);
          return c.toDataURL("image/png");
        }
      };
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      for (const t of timers) window.clearTimeout(t);
      window.clearTimeout(rz);
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
      enter.removeEventListener("click", onEnterClick);
      canvas.removeEventListener("webglcontextlost", onCtxLost);
      if (mq && mq.removeEventListener) mq.removeEventListener("change", onMq);
      engineRef.current = null;
      root.classList.remove("js", "rm", "no-gl");
      cover.classList.remove("is-live");
      root.removeAttribute("data-state");
      if (gl) {
        const g = gl;
        if (progInk) g.deleteProgram(progInk);
        if (progComp) g.deleteProgram(progComp);
        if (vbo) g.deleteBuffer(vbo);
        for (const t of [glyphTex, paperTex, fleckTex, inkTex]) if (t) g.deleteTexture(t);
        if (fbo) g.deleteFramebuffer(fbo);
      }
      gl = null;
    };
  }, []);

  const onSound = () => {
    const next = !soundOnRef.current;
    if (next) {
      const ok = unlockAudio();
      if (!ok) return;
    }
    soundOnRef.current = next;
    setSoundOn(next);
  };

  return (
    <main className="ink-cover" ref={coverRef}>
      <script dangerouslySetInnerHTML={{ __html: INLINE_BOOT }} />
      <link rel="preload" href="/cover/fonts/cover-display.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
      <link rel="preload" href="/cover/fonts/cover-sans.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
      <div className="ic-paper" aria-hidden="true" />
      <canvas className="ic-ink" ref={canvasRef} aria-hidden="true" />
      <div className="ic-dom" ref={domRef}>
        <div className="ic-content">
          <p className="ic-eyebrow" ref={eyebrowRef}>
            Ninglo · Vault of Ink
          </p>
          <div className="ic-title-wrap" ref={wrapRef}>
            <div className="ic-wash" aria-hidden="true" />
            <h1 className="ic-title" ref={titleRef}>
              <span className="ic-line">
                <span className="ic-w ic-a">Welcome</span> <span className="ic-w ic-a">to</span>
              </span>{" "}
              <span className="ic-line">
                <span className="ic-w ic-b">Ninglo&apos;s</span> <span className="ic-w ic-b">World.</span>
              </span>
            </h1>
            <div className="ic-sheen" ref={sheenRef} aria-hidden="true">
              <span className="ic-line">
                <span className="ic-w ic-a">Welcome</span> <span className="ic-w ic-a">to</span>
              </span>{" "}
              <span className="ic-line">
                <span className="ic-w ic-b">Ninglo&apos;s</span> <span className="ic-w ic-b">World.</span>
              </span>
            </div>
          </div>
          <p className="ic-sub" ref={subRef}>
            以墨观势 · 驭数入墨
          </p>
        </div>
        <div className="ic-enter-wrap" ref={enterWrapRef}>
          <button className="ic-enter" ref={enterRef} type="button" aria-label="进入 Zz.one 模块大厅">
            Enter
          </button>
        </div>
        <div className="ic-sign" ref={signRef} aria-hidden="true">
          <InkCat />
        </div>
        <div className="ic-handoff" aria-hidden="true" />
      </div>
      <div className="ic-grain" ref={grainRef} aria-hidden="true" />
      <div className="ic-ctl" data-ic-ctl="">
        <button className="ic-replay" ref={replayRef} type="button" aria-label="重播入场" onClick={() => engineRef.current?.replay()}>
          <RotateCcw aria-hidden="true" />
          <span>Replay</span>
        </button>
        {!reduced && (
          <button
            className="ic-sound"
            type="button"
            aria-pressed={soundOn}
            aria-label={soundOn ? "关闭落墨声" : "打开落墨声"}
            onClick={onSound}
          >
            {soundOn ? <Volume2 aria-hidden="true" /> : <VolumeX aria-hidden="true" />}
            <span>Sound</span>
          </button>
        )}
      </div>
    </main>
  );
}
