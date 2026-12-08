"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Pause, Play, RotateCcw, Volume2, VolumeX } from "lucide-react";
import {
  CFG,
  clamp,
  lightToPct,
  setVariant,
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
import type { CatEnv } from "../ink-cat/behavior/types";
import type { CatFrame, InkCat as LiveCat } from "../ink-cat/integrate";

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
  const sealRef = useRef<HTMLDivElement>(null);
  const replayRef = useRef<HTMLButtonElement>(null);
  const soundRef = useRef<HTMLButtonElement>(null);
  const catCanvasRef = useRef<HTMLCanvasElement>(null);
  const catToggleRef = useRef<HTMLButtonElement>(null);

  const [soundOn, setSoundOn] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [catPaused, setCatPaused] = useState(false);
  const [catReady, setCatReady] = useState(false);
  const soundOnRef = useRef(false);
  const reducedRef = useRef(false);
  const navigatingRef = useRef(false);
  const engineRef = useRef<{ replay: () => void; enter: () => void; catToggle: () => void } | null>(null);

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
    /* 空缺填活：默认 3（完整版）；?v=0–4 保留为调试开关（0 = 改造前的线上现状） */
    setVariant(params.has("v") ? Number(params.get("v") || 0) : 3);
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

    function drawInk(st: InkState | null, tilt = 0.35, ox = 0, oy = 0) {
      /* 记下最近一次的相机 / 侧光：活猫的 CatFrame 要与墨层用同一组参数 */
      lastDraw.st = st;
      lastDraw.tilt = tilt;
      lastDraw.ox = ox;
      lastDraw.oy = oy;
      /* uHalo 由 ixTick 写入；默认关闭（半径 0、强度 0） */
      if (!gl || !st || !L || !canvas || !progInk || !progComp || !tone || !glyphTex || !paperTex || !fleckTex || !inkTex || !fbo) return;
      const g = gl;
      /* 第一遍：墨的模拟 → 离屏纹理 */
      g.bindFramebuffer(g.FRAMEBUFFER, fbo);
      g.viewport(0, 0, canvas.width, canvas.height);
      g.useProgram(progInk);
      g.uniform2f(UI.uRes, L.w, L.h);
      g.uniform2f(UI.uOrigin, L.w / 2 + ox, L.h / 2 + oy);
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
      g.uniform1f(UI.uCreep, st.creep);
      g.uniform1f(UI.uStain, st.stain);
      g.uniform1f(UI.uDryCenter, st.dryCenter);
      g.uniform1f(UI.uGlyphWet, st.glyphWet);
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
      g.uniform2f(UC.uOrigin, L.w / 2 + ox, L.h / 2 + oy);
      g.uniform1f(UC.uTilt, tilt);
      g.uniform4f(UC.uHalo, halo.x, halo.y, halo.r, halo.w);
      g.uniform1f(UC.uCam, camNow);
      g.uniform1f(UC.uPaperK, paperK);
      g.uniform3fv(UC.uPaperCol, paperCol);
      g.uniform2f(UC.uC, L.cx, L.cy);
      g.uniform2f(UC.uAB, L.a, L.b);
      g.uniform1f(UC.uDefocus, st.defocus + st.breath);
      g.uniform1f(UC.uEdgeRecede, st.edgeRecede);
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
      /* 活猫：着色器编译已改成异步提交（KHR_parallel_shader_compile），主线程不再被卡住，
         所以不再需要「放进静默窗口」—— 预演里已经提交过，这里只是兜底（?pre=off、短版影片、模块到得晚）。
         就绪后由下面这行在落款时刻淡入。 */
      if (catOn && !catFailed && catStage < 2 && catMod) {
        catStage1();
        catStage2();
      }
      if (cat && !catShown && t >= (S.sign ? S.sign[0] : S.total)) catShow();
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
      /* 猫：把第二个 WebGL 上下文、着色器程序的提交与网格构建都放进预演。
         着色器提交只要 0.3 ms，编译在驱动线程并行进行（实测 rAF 间隔 ≤ 4.3 ms）；
         网格构建（SDF 采样 + Surface Nets + 蒙皮权重）是一次性的 200 多毫秒主线程活儿，
         必须落在预演里 —— 落到影片期间（模块到得晚、tick 里兜底初始化）实测是 125–142 ms 的主线程块。
         所以这里**等模块到了再初始化**，不留给 tick 兜底。 */
      if (catOn && !catFailed) {
        catPrefetch();
        try {
          await Promise.resolve(catPending);
        } catch {
          /* 预取失败：catFailed 已置位 */
        }
        catStage1();
        catStage2();
      }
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
      catHide(); /* 重播：猫回到落款时刻重新入场 */
      if (ixRaf) { cancelAnimationFrame(ixRaf); ixRaf = 0; } /* 重播：影片结束前不交还交互 */
      if (dom) dom.style.transform = "";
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
      /* 先让两帧过去再取 t0 并开钟：消掉 t≈0.003 那处首帧卡顿 */
      let warm = 0;
      const start = () => {
        if (++warm < 2) {
          raf = requestAnimationFrame(start);
          return;
        }
        t0 = performance.now();
        lastNow = 0;
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(start);
    }

    function finish() {
      playing = false;
      done = true;
      cancelAnimationFrame(raf);
      render(S.total);
      root.setAttribute("data-state", "done");
      if (ixOn) { ptr.act = 0; ptr.last = performance.now(); ixWake(); } /* 落款完成后交互淡入 */
      replay!.style.visibility = "visible";
      replay!.style.opacity = "1";
      try {
        sessionStorage.setItem(CFG.key, "1");
      } catch {
        /* 无痕模式等场景下忽略 */
      }
      /* 影片结束：猫开始自由活动（两段初始化都还没做完就现在补完） */
      if (catOn && !catFailed) {
        catPrefetch();
        if (catStage === 1) catStage2();
        else if (catStage === 0) {
          void Promise.resolve(catPending).then(() => {
            catStage1();
            catStage2();
            if (cat && !catShown) catShow();
          });
        }
        if (cat && !catShown) catShow();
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
      const from = window.location.pathname;
      const push = () => {
        let pushed = false;
        try {
          router.push("/modules");
          pushed = true;
        } catch {
          /* 客户端路由本身抛错：交给下面的整页跳转 */
        }
        /* 兜底：客户端路由没接住（chunk 404、RSC 请求失败、被缓存恢复打断）就整页跳转，
           绝不让一次失败的点击把 Enter 永久锁死 */
        timers.push(
          window.setTimeout(
            () => {
              if (window.location.pathname !== from) return;
              navigatingRef.current = false;
              window.location.assign("/modules");
            },
            pushed ? 1500 : 0
          )
        );
      };
      if (reduce) {
        timers.push(window.setTimeout(push, 460));
        return;
      }
      router.prefetch("/modules");
      timers.push(window.setTimeout(() => cover!.classList.add("is-leaving"), 1460));
      timers.push(window.setTimeout(push, 1780));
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

    /* 从往返缓存（bfcache）恢复回来的页面会带着上一次点击留下的锁：不解除的话 Enter 再也点不动 */
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      navigatingRef.current = false;
      root.classList.remove("ink-handoff");
      cover!.classList.remove("is-exiting", "is-leaving");
    };
    window.addEventListener("pageshow", onPageShow);

    engineRef.current = { replay: handleReplay, enter: handleEnter, catToggle: handleCatToggle };

    /* ================= 指针 / 触摸驱动的侧光（?ix=1 变体，默认关）=================
       光随指针走、墨随光动：只驱动已有的侧光（位置随 x、角度随 y）与极轻微的镜头偏移（≤2%），
       不加光球 / 粒子 / 拖尾 / 霓虹。指针经临界阻尼平滑（不弹），停下后长尾衰减，
       静止后停掉循环（移动端长时间停留不发热）。入场影片期间不响应，落款完成后淡入。 */
    /* ?ix=light 侧光跟随（已被否决「不加新元素」）/ halo 墨晕圆 / seal 朱印；默认关 */
    /* 交互新元素：默认同时开墨晕圆与朱印（指针或手指移动出墨晕圆，按下处渗朱印）；
       ?ix=halo|seal|light 单独开一种，?ix=off|none|0 全关（调试与对比用） */
    const ixMode = params.get("ix") || "both";
    const ixOff = ixMode === "off" || ixMode === "none" || ixMode === "0";
    const ixOn = ixMode === "light" && !reducedNow;
    const ptr = { x: 0.5, y: 0.5, sx: 0.5, sy: 0.5, last: -1e9, act: 0 };
    /* 墨晕圆：圆心追 30% 剩余距离（滞后就是重量），离开 0.75 s 涨满整张、回来 0.5 s 收回。
       live = 指针还在（按着或悬停在页面上）。只有 pointerup / pointercancel / 指针移出文档之后，
       idle 才允许判离开——按住不动（没有 pointermove）不算离开。 */
    const halo = { x: 0, y: 0, sx: 0, sy: 0, r: 0, w: 0, live: false, last: -1e9 };
    const haloOn = !ixOff && (ixMode === "halo" || ixMode === "both") && !reducedNow;
    let ixRaf = 0;
    let ixLast = 0;
    const ixTick = (now: number) => {
      ixRaf = 0;
      if (disposed || !ixOn || !L || !dom) return;
      const dt = Math.min(0.05, ixLast ? (now - ixLast) / 1000 : 0.016);
      ixLast = now;
      const idle = (now - ptr.last) / 1000;
      const k = 1 - Math.exp(-dt / 0.16); /* 临界阻尼时间常数 160 ms */
      ptr.sx += (ptr.x - ptr.sx) * k;
      ptr.sy += (ptr.y - ptr.sy) * k;
      const target = idle < 0.6 ? 1 : 0;
      ptr.act += (target - ptr.act) * (1 - Math.exp(-dt / (target ? 0.12 : 0.9)));
      const ox = (ptr.sx - 0.5) * L.w * 0.02 * ptr.act;
      const oy = (ptr.sy - 0.5) * L.h * 0.014 * ptr.act;
      const lx = L.lightX0 + (L.lightX1 - L.lightX0) * ptr.sx;
      const lk = 0.16 + 0.84 * ptr.act;
      const tilt = 0.35 + (ptr.sy - 0.5) * 0.22;
      dom.style.transform = "translate(" + ox.toFixed(2) + "px," + oy.toFixed(2) + "px)" + (camNow === 1 ? "" : " scale(" + camNow.toFixed(5) + ")");
      /* 无 WebGL 时也保留有限响应：只有标题上的光带渐变跟随（CSS 变量） */
      sheen.style.setProperty("--ic-lx", lightToPct(lx, L).toFixed(2) + "%");
      sheen.style.setProperty("--ic-sheen", (ptr.act > 0.01 ? 0.55 * ptr.act : 0).toFixed(3));
      if (gl) {
        const st = inkState(S.total, S, L);
        st.lightX = lx;
        st.lightK = lk;
        st.wet = st.wet * (1 - 0.4 * ptr.act); /* 墨被光「唤醒」一点湿高光 */
        drawInk(st, tilt, ox, oy);
      }
      const moving = Math.abs(ptr.x - ptr.sx) + Math.abs(ptr.y - ptr.sy) > 0.0015 || ptr.act > 0.004 || idle < 1.2;
      if (moving) ixRaf = requestAnimationFrame(ixTick);
      else {
        ixLast = 0;
        ptr.act = 0;
        dom.style.transform = camNow === 1 ? "" : "scale(" + camNow.toFixed(5) + ")";
        sheen.style.setProperty("--ic-sheen", "0.000");
      }
    };
    const ixWake = () => {
      if (ixOn && !ixRaf && done) ixRaf = requestAnimationFrame(ixTick);
    };
    const onPtr = (e: PointerEvent) => {
      if (!cover) return;
      const r = cover.getBoundingClientRect();
      if (ixOn) {
        ptr.x = clamp((e.clientX - r.left) / r.width, 0, 1);
        ptr.y = clamp((e.clientY - r.top) / r.height, 0, 1);
        ptr.last = performance.now();
        ixWake();
      }
      if (haloOn && done) {
        halo.x = e.clientX - r.left;
        halo.y = e.clientY - r.top;
        halo.live = true;
        halo.last = performance.now();
        haloWake();
      }
    };
    /* —— 墨晕圆循环 —— */
    let haloRaf = 0;
    let haloLast = 0;
    const haloTick = (now: number) => {
      haloRaf = 0;
      if (disposed || !haloOn || !L || !gl) return;
      const dt = Math.min(0.05, haloLast ? (now - haloLast) / 1000 : 0.016);
      haloLast = now;
      const idle = (now - (halo.last || -1e9)) / 1000;
      halo.sx += (halo.x - halo.sx) * 0.3;
      halo.sy += (halo.y - halo.sy) * 0.3;
      const base = Math.min(L.w, L.h) * 0.17;
      const full = Math.hypot(L.w, L.h);
      const away = !halo.live && idle > 0.6;
      const rT = away ? full : base;
      halo.r += (rT - halo.r) * (1 - Math.exp(-dt / (away ? 0.25 : 0.16)));
      const wT = away ? 0 : 1;
      halo.w += (wT - halo.w) * (1 - Math.exp(-dt / (away ? 0.3 : 0.12)));
      const st = inkState(S.total, S, L);
      drawInk(st, 0.35, 0, 0);
      const moving = Math.abs(halo.x - halo.sx) + Math.abs(halo.y - halo.sy) > 0.5 || Math.abs(rT - halo.r) > 1 || halo.w > 0.004 || idle < 1;
      if (moving) haloRaf = requestAnimationFrame(haloTick);
      else {
        haloLast = 0;
        /* 指针还在：停在当前半径与权重（不涨满、不淡出、不清零）；只有指针不在了才收干净 */
        if (!halo.live) { halo.w = 0; halo.r = 0; }
      }
    };
    const haloWake = () => { if (haloOn && !haloRaf) haloRaf = requestAnimationFrame(haloTick); };
    /* 指针真的不在了才允许判离开：抬起 / 被系统取消 / 移出文档（元素之间移动不算） */
    const haloRelease = (e: Event) => {
      if (!haloOn || !halo.live) return;
      if (e.type === "pointerout" && (e as PointerEvent).relatedTarget) return;
      halo.live = false;
      haloWake();
    };
    /* —— 朱印：按下处渗开一枚极淡朱痕，松开后定住并淡到很淡（同一时刻只留一枚，不堆积） —— */
    const sealOn = !ixOff && (ixMode === "seal" || ixMode === "both") && !reducedNow;
    const onSealDown = (e: PointerEvent) => {
      if (!sealOn || !done || !cover || !sealRef.current) return;
      const r = cover.getBoundingClientRect();
      const s = sealRef.current;
      s.style.left = (e.clientX - r.left).toFixed(1) + "px";
      s.style.top = (e.clientY - r.top).toFixed(1) + "px";
      s.classList.remove("is-settled");
      s.classList.add("is-on");
    };
    const onSealUp = () => {
      const s = sealRef.current;
      if (!s || !s.classList.contains("is-on")) return;
      s.classList.remove("is-on");
      s.classList.add("is-settled");
    };

    /* ================= 事件 ================= */
    const onPointerDown = (e: PointerEvent) => {
      onPtr(e);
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
    window.addEventListener("pointermove", onPtr, { passive: true });
    window.addEventListener("pointerdown", onSealDown, { passive: true });
    window.addEventListener("pointerup", onSealUp, { passive: true });
    window.addEventListener("pointercancel", onSealUp, { passive: true });
    window.addEventListener("pointerup", haloRelease, { passive: true });
    window.addEventListener("pointercancel", haloRelease, { passive: true });
    window.addEventListener("pointerout", haloRelease, { passive: true });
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
      /* 猫模块只预取（拉取 + 求值）；重活分两段放进静默窗口，见 tick 里的 catStage1 / catStage2 */
      catPrefetch();
      if (params.has("capture") || params.has("t")) {
        S = CFG.full as Schedule;
        root.setAttribute("data-state", "capture");
        render(params.has("t") ? parseFloat(params.get("t") || "0") || 0 : 0);
        if (catOn) {
          catPrefetch();
          void Promise.resolve(catPending).then(() => {
            catStage1();
            catStage2();
          });
        }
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

    /* ================= 活猫：延后加载；落款时入场、影片结束后自由活动 ================= */
    /* 预热放在显影（1.96–2.52 s）之后的静默窗口里：动态 import + 第二个 WebGL 上下文 + 字墨场，
       主线程卡顿落在静默期、画面不可见；落款（4.80 s）淡入，影片结束（5.60 s）后 env.active 打开。 */
    const CAT_WARM_T = 2.6;
    const catOn = params.get("cat") !== "0";
    const catForceActive = params.has("capture") || params.has("t");
    let cat: LiveCat | null = null;
    let catGl: WebGLRenderingContext | null = null;
    let catRaf = 0;
    let catLast = 0;
    let catT0 = 0;
    let catNow = 0;
    let catManual = false;
    let catFailed = false;
    let catStage = 0; /* 0 未开始 / 1 上下文与字墨场就绪 / 2 猫已建好 */
    let catReadyNow = false; /* 着色器已编译完成（猫的时钟从这一刻起算） */
    let catMod: typeof import("../ink-cat/integrate") | null = null;
    let catPending: Promise<unknown> | null = null;
    let catShown = false;
    let catPausedNow = reducedNow;
    let catField: { w: number; h: number; data: Uint8Array } | null = null;
    let catRects: CatEnv["titleRects"] = [];
    let catAvoid: CatEnv["avoid"] = [];
    let catSafe: CatEnv["safe"] = { top: 0, right: 0, bottom: 0, left: 0 };
    let catResizeT = 0;
    const lastDraw = { st: null as InkState | null, tilt: 0.35, ox: 0, oy: 0 };

    function readSafeInsets(): CatEnv["safe"] {
      if (!cover) return { top: 0, right: 0, bottom: 0, left: 0 };
      const p = document.createElement("div");
      p.style.cssText =
        "position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;" +
        "padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)";
      cover.appendChild(p);
      const cs = getComputedStyle(p);
      const s = {
        top: parseFloat(cs.paddingTop) || 0,
        right: parseFloat(cs.paddingRight) || 0,
        bottom: parseFloat(cs.paddingBottom) || 0,
        left: parseFloat(cs.paddingLeft) || 0
      };
      cover.removeChild(p);
      return s;
    }

    /** 控件命中区（舞台坐标）：猫可路过，不得驻留 */
    function refreshCatAvoid(): void {
      if (!cover) return;
      const sr = cover.getBoundingClientRect();
      const k = camNow || 1;
      const out: CatEnv["avoid"] = [];
      for (const el of [enter, replay, soundRef.current, catToggleRef.current]) {
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        out.push({ x: (r.left - sr.left) / k, y: (r.top - sr.top) / k, w: r.width / k, h: r.height / k });
      }
      catAvoid = out;
    }

    /** 标题墨场 + 逐字包围盒（舞台坐标）：啃字阈值与玩具行为都靠它 */
    function buildCatField(): boolean {
      if (!L || !cover || !title) return false;
      const sr = cover.getBoundingClientRect();
      const k = camNow || 1;
      const cs = getComputedStyle(title);
      const font = cs.fontWeight + " " + L.fpx + "px " + cs.fontFamily;
      const lines = Array.from(title.querySelectorAll<HTMLElement>(".ic-line"));
      const rects: CatEnv["titleRects"] = [];
      const draws: { ch: string; x: number; y: number }[] = [];
      for (let li = 0; li < lines.length; li++) {
        for (const s of Array.from(lines[li].querySelectorAll<HTMLElement>(".ic-w"))) {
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
            const r = range.getBoundingClientRect();
            const ch = node.textContent!.charAt(j);
            if (ch === " " || r.width <= 0) continue;
            rects.push({ x: (r.left - sr.left) / k, y: (r.top - sr.top) / k, w: r.width / k, h: r.height / k, line: li, ch: rects.length, ink: 0 });
            draws.push({ ch, x: (r.left - sr.left) / k, y: (pr.bottom - sr.top) / k });
          }
        }
      }
      if (!rects.length) return false;
      const fw = Math.max(2, Math.ceil(L.w));
      const fh = Math.max(2, Math.ceil(L.h));
      const c = document.createElement("canvas");
      c.width = fw;
      c.height = fh;
      const x2 = c.getContext("2d", { willReadFrequently: true });
      if (!x2) return false;
      x2.fillStyle = "#000";
      x2.fillRect(0, 0, fw, fh);
      x2.fillStyle = "#fff";
      x2.font = font;
      x2.textBaseline = "alphabetic";
      x2.textAlign = "left";
      /* 三个亚像素偏移各画一遍：便宜的轻微模糊，啃痕边缘才不像刀切 */
      x2.globalAlpha = 1 / 3;
      for (const d of draws) {
        x2.fillText(d.ch, d.x, d.y);
        x2.fillText(d.ch, d.x + 0.6, d.y);
        x2.fillText(d.ch, d.x, d.y + 0.6);
      }
      x2.globalAlpha = 1;
      const img = x2.getImageData(0, 0, fw, fh).data;
      const data = new Uint8Array(fw * fh);
      for (let i = 0, n = fw * fh; i < n; i++) data[i] = img[i * 4];
      let maxCov = 1e-6;
      const cov: number[] = [];
      for (const r of rects) {
        const x0 = Math.max(0, Math.floor(r.x));
        const x1 = Math.min(fw, Math.ceil(r.x + r.w));
        const y0 = Math.max(0, Math.floor(r.y));
        const y1 = Math.min(fh, Math.ceil(r.y + r.h));
        let sum = 0;
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) sum += data[yy * fw + xx];
        const v = sum / (255 * Math.max(1, (x1 - x0) * (y1 - y0)));
        cov.push(v);
        if (v > maxCov) maxCov = v;
      }
      for (let i = 0; i < rects.length; i++) rects[i].ink = cov[i] / maxCov;
      catField = { w: fw, h: fh, data };
      catRects = rects;
      return true;
    }

    function sizeCatCanvas(): void {
      const cv = catCanvasRef.current;
      if (!cv || !L) return;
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
      if (cv.width !== w || cv.height !== h) {
        cv.width = w;
        cv.height = h;
      }
    }

    function catEnv(t: number): CatEnv {
      return {
        stage: { w: L ? L.w : 1, h: L ? L.h : 1 },
        safe: catSafe,
        titleRects: catRects,
        avoid: catAvoid,
        now: t,
        active: done || catForceActive || catManual
      };
    }

    function catFrame(t: number): CatFrame {
      return {
        res: L ? [L.w, L.h] : [1, 1],
        cam: camNow,
        origin: L ? [L.w / 2 + lastDraw.ox, L.h / 2 + lastDraw.oy] : [0, 0],
        /* 侧光方向（屏幕平面，y 向下）：与 createInkCat 的 lightDir 同一个常量 */
        lightDir: [0.944, 0.33],
        time: t
      };
    }

    function catTick(now: number): void {
      catRaf = 0;
      if (!cat || !catGl || !L || disposed) return;
      /* 着色器还在后台编译：只查一次完成状态（不阻塞主线程），不推进模拟、不画 */
      if (!cat.ready()) {
        catLast = 0;
        catRaf = requestAnimationFrame(catTick);
        return;
      }
      if (!catReadyNow) {
        catReadyNow = true;
        catT0 = now;
        catNow = 0;
        setCatReady(true);
        setCatPaused(catPausedNow);
        if (done || catForceActive || curT >= (S.sign ? S.sign[0] : S.total)) catShow();
      }
      const dt = catLast ? Math.min(0.05, (now - catLast) / 1000) : 0.016;
      catLast = now;
      catNow = (now - catT0) / 1000;
      cat.step(dt, catEnv(catNow));
      cat.draw(catFrame(catNow));
      if (!catPausedNow && !catManual) catRaf = requestAnimationFrame(catTick);
    }

    function catWake(): void {
      if (!cat || catRaf || disposed || catManual) return;
      catLast = 0;
      catRaf = requestAnimationFrame(catTick);
    }

    function catRedraw(): void {
      if (!cat || !catGl || !L || !cat.ready()) return;
      cat.draw(catFrame(catNow));
    }

    function catShow(): void {
      const cv = catCanvasRef.current;
      /* 着色器没就绪不显示：tick 里每帧都会再调一次，就绪后自然淡入 */
      if (!cat || !cv || !cat.ready()) return;
      if (!catShown) {
        catShown = true;
        cv.classList.add("is-on");
      }
      catWake();
    }

    function catHide(): void {
      const cv = catCanvasRef.current;
      if (cv && catShown) cv.classList.remove("is-on");
      catShown = false;
      if (catRaf) {
        cancelAnimationFrame(catRaf);
        catRaf = 0;
      }
    }

    /** 模块预取（boot 之后）：只拉取与求值，解析代价小；真正的重活分两段放进静默窗口 */
    function catPrefetch(): void {
      if (catPending || !catOn || disposed) return;
      catPending = import("../ink-cat/integrate")
        .then((m) => {
          catMod = m;
        })
        .catch(() => {
          catFailed = true;
        });
    }

    /** 阶段一：第二个 WebGL 上下文 + 标题墨场与逐字包围盒 —— 放在显影后的静默窗口（2.52–3.10 s） */
    function catStage1(): void {
      if (catStage !== 0 || !catMod || !catOn || catFailed || disposed) return;
      const cv = catCanvasRef.current;
      if (!cv || !L) return;
      try {
        catSafe = readSafeInsets();
        refreshCatAvoid();
        if (!buildCatField() || !catField) {
          catFailed = true;
          return;
        }
        sizeCatCanvas();
        const opts: WebGLContextAttributes = {
          alpha: true,
          premultipliedAlpha: true,
          antialias: true,
          depth: true,
          stencil: false,
          preserveDrawingBuffer: true,
          powerPreference: "high-performance"
        };
        /* three.js（r163 起）只支持 WebGL2：优先 webgl2，拿不到就放弃猫（不留半只） */
        const g = (cv.getContext("webgl2", opts) || cv.getContext("webgl", opts) || cv.getContext("experimental-webgl", opts)) as WebGLRenderingContext | null;
        if (!g) {
          catFailed = true;
          return;
        }
        catGl = g;
        catStage = 1;
      } catch (e) {
        catFailed = true;
        if (params.has("debug")) console.warn("[cat]", e && (e as Error).message);
      }
    }

    /** 阶段二：建猫（着色器编译在这里）—— 放在侧光后的静默窗口（3.70–4.20 s） */
    function catStage2(): void {
      if (catStage !== 1 || !catMod || !catGl || !L || !catField || !catOn || catFailed || disposed) return;
      try {
        const area = L.w * L.h;
        const grid = area > 1.0e6 ? 256 : area > 0.6e6 ? 192 : 128;
        /* 入场点：落款线（右下）附近，行为模块会夹进漫游安全区、不压控件 */
        const sr = cover ? cover.getBoundingClientRect() : null;
        const sgn = sign ? sign.getBoundingClientRect() : null;
        const start = sr && sgn ? { x: (sgn.left - sr.left + sgn.width / 2) / (camNow || 1), y: (sgn.top - sr.top + sgn.height / 2) / (camNow || 1), heading: Math.PI } : undefined;
        /* 调试：?tune=hiK:120,hiAmb:40 覆盖纸面层调参（免得每调一次就重建）；?surface=0 不画纸面层（只调造型时用） */
        const tuneRaw = params.get("tune");
        const tuneAll: Record<string, number> = {};
        if (tuneRaw) {
          for (const kv of tuneRaw.split(",")) {
            const [k, v] = kv.split(":");
            if (k && v !== undefined && isFinite(Number(v))) tuneAll[k.trim()] = Number(v);
          }
        }
        const tunePatch: Record<string, number> = {};
        for (const k of ["hiAmb", "wetK", "printSoft", "stainK", "dispMax"]) if (k in tuneAll) tunePatch[k] = tuneAll[k];
        const optNum = (k: string) => (k in tuneAll ? tuneAll[k] : undefined);
        cat = catMod.createInkCat({
          gl: catGl,
          stage: { w: L.w, h: L.h },
          grid,
          /* 不给 seed：行为层用时间种子，每次进入封面都是一只不同的猫（姿态组合 / 路线 / 节奏 / 花纹） */
          titleRects: catRects,
          inkField: catField,
          paused: catPausedNow,
          lightDir: [0.944, 0.33],
          start,
          refract: optNum("refract"),
          hiK: optNum("hiK"),
          printK: optNum("printK"),
          tune: Object.keys(tunePatch).length ? tunePatch : undefined,
          surface: params.get("surface") !== "0"
        });
        /* 着色器还在后台编译：猫的时钟与就绪状态都留给 catTick（编译完成后才开钟） */
        catStage = 2;
      } catch (e) {
        catFailed = true;
        cat = null;
        if (params.has("debug")) console.warn("[cat]", e && (e as Error).message);
      }
    }

    /** 视口变了：字墨场与逐字包围盒都要重做（啃痕场是按旧尺寸建的），所以整只重建 */
    function rebuildCat(): void {
      if (!cat || disposed) return;
      catHide();
      cat.dispose();
      cat = null;
      catReadyNow = false; /* 重建后着色器要重新编译，就绪状态复位 */
      catStage = 1;
      catStage2();
    }

    const onCatResize = () => {
      if (!cat) return;
      window.clearTimeout(catResizeT);
      catResizeT = window.setTimeout(rebuildCat, 300);
    };
    window.addEventListener("resize", onCatResize);

    function handleCatToggle() {
      const next = !catPausedNow;
      catPausedNow = next;
      setCatPaused(next);
      if (!cat) return;
      cat.setPaused(next);
      if (next) {
        if (catRaf) {
          cancelAnimationFrame(catRaf);
          catRaf = 0;
        }
        catRedraw();
      } else {
        catWake();
      }
    }

    /* 抓帧 / 自检用（仅在带 ?capture / ?debug / ?t 时挂出）：确定性步进与状态读回 */
    if (params.has("capture") || params.has("debug") || params.has("t")) {
      (window as unknown as Record<string, unknown>).__cat = {
        ready: () => !!cat && cat.ready(),
        info: () => ({
          ready: !!cat && cat.ready(),
          shown: catShown,
          paused: catPausedNow,
          state: cat ? cat.brain.state : null,
          bitten: cat ? cat.brain.bitten : [],
          measure: cat ? cat.measure() : null,
          grid: cat ? cat.water.grid : 0,
          /* 新猫的骨架读数（调试 / 验收用）：px/cm、根位置、脊柱跨度（cm） */
          cat3d: cat && cat.cat3d ? cat.cat3d() : null,
          stats: cat && cat.stats ? cat.stats() : null,
          canvas: catCanvasRef.current ? [catCanvasRef.current.width, catCanvasRef.current.height] : [0, 0],
          rects: catRects.length
        }),
        force: (name: string) => (cat && cat.brain.force ? cat.brain.force(name) : false),
        manual: (on: boolean) => {
          catManual = on;
          if (on && catRaf) {
            cancelAnimationFrame(catRaf);
            catRaf = 0;
          } else if (!on) catWake();
        },
        step: (dt: number, n = 1) => {
          if (!cat) return;
          for (let i = 0; i < n; i++) {
            catNow += dt;
            cat.step(dt, catEnv(catNow));
          }
        },
        draw: () => catRedraw(),
        tune: (patch: Record<string, number>) => cat && cat.setTune(patch)
      };
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      for (const t of timers) window.clearTimeout(t);
      window.clearTimeout(rz);
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPtr);
      window.removeEventListener("pointerdown", onSealDown);
      window.removeEventListener("pointerup", onSealUp);
      window.removeEventListener("pointercancel", onSealUp);
      window.removeEventListener("pointerup", haloRelease);
      window.removeEventListener("pointercancel", haloRelease);
      window.removeEventListener("pointerout", haloRelease);
      if (ixRaf) cancelAnimationFrame(ixRaf);
      if (haloRaf) cancelAnimationFrame(haloRaf);
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
      enter.removeEventListener("click", onEnterClick);
      canvas.removeEventListener("webglcontextlost", onCtxLost);
      if (mq && mq.removeEventListener) mq.removeEventListener("change", onMq);
      catHide();
      window.removeEventListener("resize", onCatResize);
      window.removeEventListener("pageshow", onPageShow);
      window.clearTimeout(catResizeT);
      if (cat) {
        cat.dispose();
        cat = null;
      }
      catGl = null;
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

  const onCatToggle = () => {
    engineRef.current?.catToggle();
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
      <canvas className="ic-cat-live" ref={catCanvasRef} aria-hidden="true" />
      <div className="ic-grain" ref={grainRef} aria-hidden="true" />
      <div className="ic-seal" ref={sealRef} aria-hidden="true" />
      <div className="ic-ctl" data-ic-ctl="">
        <button className="ic-replay" ref={replayRef} type="button" aria-label="重播入场" onClick={() => engineRef.current?.replay()}>
          <RotateCcw aria-hidden="true" />
          <span>Replay</span>
        </button>
        {!reduced && (
          <button
            className="ic-sound"
            ref={soundRef}
            type="button"
            aria-pressed={soundOn}
            aria-label={soundOn ? "关闭落墨声" : "打开落墨声"}
            onClick={onSound}
          >
            {soundOn ? <Volume2 aria-hidden="true" /> : <VolumeX aria-hidden="true" />}
            <span>Sound</span>
          </button>
        )}
        {/* W3C 2.2.2：常驻动画必须可暂停。默认播放，prefers-reduced-motion 下默认停 */}
        <button
          className="ic-cat-toggle"
          ref={catToggleRef}
          type="button"
          aria-pressed={catPaused}
          aria-label="暂停活猫动画"
          disabled={!catReady}
          onClick={onCatToggle}
        >
          {catPaused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
          <span>{catPaused ? "Play" : "Pause"}</span>
        </button>
      </div>
    </main>
  );
}
