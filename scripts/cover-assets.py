# -*- coding: utf-8 -*-
"""「墨」封面素材生成器（可复现）。

产出（public/cover/）：
  paper.webp  512x512 灰度+alpha：alpha=纸面高度场（纤维 + 帘纹 + 丝络 + 云母闪点）
  grain.webp  256x256 灰度+alpha：alpha=胶片颗粒
  flecks.png  64x64  RGBA 数据图：R/G=格内位置，B=尺寸，A=强度（着色器按 8px 格取云母闪点）
  fonts/cover-display.woff2、fonts/cover-sans.woff2：按封面实际文案子集化的可变字体

用法：
  python scripts/cover-assets.py                 # 只生成纸纹 / 颗粒 / 闪点
  python scripts/cover-assets.py --fonts         # 另需上游完整可变字体（--font-src 指向目录）
"""
import os
import sys
import json
import numpy as np
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "public", "cover")
os.makedirs(os.path.join(OUT, "fonts"), exist_ok=True)

PAPER_RGB = (229, 221, 202)      # --ink-paper #e5ddca
TILE = 512
LAYED_PERIOD = 4                 # 帘纹周期（px）：竹帘留下的周期性横纹
CHAIN_PERIOD = 64                # 丝络周期（px）
FLECK_N = 64                     # 云母闪点网格：64x64 格，每格 8px
FLECK_CELL = TILE // FLECK_N
FLECK_COUNT = 48


def pnoise(n, beta, seed):
    """FFT 周期噪声：天然无缝平铺。beta 越大越低频。"""
    rng = np.random.default_rng(seed)
    fx = np.fft.fftfreq(n)[:, None]
    fy = np.fft.fftfreq(n)[None, :]
    r = np.sqrt(fx * fx + fy * fy)
    r[0, 0] = 1.0
    amp = 1.0 / (r ** beta)
    amp[0, 0] = 0.0
    phase = rng.uniform(0.0, 2.0 * np.pi, size=(n, n))
    x = np.fft.ifft2(amp * np.exp(1j * phase)).real
    x -= x.mean()
    x /= (x.std() + 1e-9)
    return x


def fiber_layer(n, count, seed):
    """长纤维：以横向为主（顺着帘纹方向），带轻微弯曲；2x 超采样抗锯齿 + 九宫环绕平铺。"""
    S = 2
    img = Image.new("L", (n * S, n * S), 0)
    d = ImageDraw.Draw(img)
    rng = np.random.default_rng(seed)
    for _ in range(count):
        x = rng.uniform(0, n)
        y = rng.uniform(0, n)
        ang = rng.normal(0.0, 0.42)
        ln = rng.uniform(30.0, 170.0)
        w = rng.uniform(0.7, 1.6)
        a = int(rng.uniform(0.16, 0.62) * 255)
        dx, dy = np.cos(ang) * ln, np.sin(ang) * ln
        bend = rng.normal(0.0, 0.10) * ln * 0.5
        mx = x + dx * 0.5 - np.sin(ang) * bend
        my = y + dy * 0.5 + np.cos(ang) * bend
        for ox in (-n, 0, n):
            for oy in (-n, 0, n):
                pts = [((x + ox) * S, (y + oy) * S), ((mx + ox) * S, (my + oy) * S), ((x + dx + ox) * S, (y + dy + oy) * S)]
                d.line(pts, fill=a, width=max(1, int(round(w * S))))
    img = img.resize((n, n), Image.LANCZOS)
    return np.asarray(img, dtype=np.float64) / 255.0


def build_paper():
    n = TILE
    fine = pnoise(n, 1.4, 3)
    mid = pnoise(n, 2.0, 5)
    lowf = pnoise(n, 2.6, 11)
    lowf = (lowf - lowf.min()) / (lowf.max() - lowf.min())
    fib = fiber_layer(n, 260, 7)

    yy = np.arange(n)[:, None] * np.ones((1, n))
    laid = 0.5 + 0.5 * np.cos(2.0 * np.pi * yy / LAYED_PERIOD)
    laid = laid * (0.55 + 0.45 * lowf)

    xx = np.arange(n)[None, :] * np.ones((n, 1))
    c = np.abs(((xx + CHAIN_PERIOD / 2.0) % CHAIN_PERIOD) - CHAIN_PERIOD / 2.0)
    chain = np.exp(-(c ** 2) / (2.0 * 1.1 ** 2))

    h = 0.40 + 0.055 * fine + 0.06 * mid + 0.30 * fib + 0.055 * laid + 0.028 * chain

    # 云母闪点：位置同时写进瓦片与数据图，着色器按格取到的是同一批点
    rng = np.random.default_rng(20261203)
    cells = rng.choice(FLECK_N * FLECK_N, size=FLECK_COUNT, replace=False)
    fleck = np.zeros((n, n))
    data = np.zeros((FLECK_N, FLECK_N, 4), dtype=np.uint8)
    for idx in cells:
        cy, cx = divmod(int(idx), FLECK_N)
        rx = rng.uniform(0.12, 0.88)
        ry = rng.uniform(0.12, 0.88)
        size = rng.uniform(0.45, 1.0)
        inten = rng.uniform(0.55, 1.0)
        data[cy, cx] = [int(rx * 255), int(ry * 255), int(size * 255), int(inten * 255)]
        px = (cx + rx) * FLECK_CELL
        py = (cy + ry) * FLECK_CELL
        for dy in range(-2, 3):
            for dx in range(-2, 3):
                X = int(np.floor(px)) + dx
                Y = int(np.floor(py)) + dy
                dist = np.hypot(X + 0.5 - px, Y + 0.5 - py)
                v = inten * np.exp(-(dist ** 2) / (2.0 * 0.55 ** 2))
                fleck[Y % n, X % n] = max(fleck[Y % n, X % n], v)
    h = np.clip(h + 0.24 * fleck, 0.0, 1.0)

    # 灰度 + alpha：alpha 既是 CSS 遮罩强度，也是着色器里的纸面高度场
    # （注意：L.convert("LA") 会把 alpha 填成 255，必须用 merge 显式写入；灰度通道置零省体积）
    band = Image.fromarray(np.round(h * 255).astype(np.uint8), "L")
    zero = Image.fromarray(np.zeros((n, n), dtype=np.uint8), "L")
    la = Image.merge("LA", (zero, band))
    la.save(os.path.join(OUT, "paper.webp"), "WEBP", quality=30, alpha_quality=60, method=6)
    Image.fromarray(data, "RGBA").save(os.path.join(OUT, "flecks.png"), optimize=True)
    return {"mean": float(h.mean()), "std": float(h.std()), "min": float(h.min()), "max": float(h.max())}


def build_grain():
    n = 256
    g = pnoise(n, 0.55, 23)
    a = np.clip(0.42 + 0.26 * g, 0.0, 1.0)
    band = Image.fromarray(np.round(a * 255).astype(np.uint8), "L")
    zero = Image.fromarray(np.zeros((n, n), dtype=np.uint8), "L")
    la = Image.merge("LA", (zero, band))
    la.save(os.path.join(OUT, "grain.webp"), "WEBP", quality=30, alpha_quality=60, method=6)
    return {"mean": float(a.mean()), "std": float(a.std())}


def build_fonts(src_dir):
    from fontTools import subset
    from fontTools.ttLib import TTFont

    sets = {
        "display": ("NotoSerifSC-wght.ttf", "cover-display.woff2",
                    "Welcome to Ninglo's World. 以墨观势 · 驭数入墨"),
        "sans": ("NotoSansSC-wght.ttf", "cover-sans.woff2",
                 "Ninglo · Vault of Ink Enter Replay Sound 0123456789 / modules →"),
    }
    man = {}
    for tag, (src, out, text) in sets.items():
        p = os.path.join(src_dir, src)
        if not os.path.exists(p) or os.path.getsize(p) < 1000000:
            print("skip", tag, "(no full font at", p, ")")
            continue
        opts = subset.Options()
        opts.flavor = "woff2"
        opts.layout_features = ["kern", "liga", "locl", "ccmp", "mark", "mkmk"]
        opts.notdef_outline = True
        opts.name_IDs = [1, 2, 5]
        opts.hinting = False
        opts.drop_tables += ["DSIG"]
        font = TTFont(p)
        sub = subset.Subsetter(opts)
        sub.populate(unicodes=sorted(set(ord(c) for c in text)))
        sub.subset(font)
        font.flavor = "woff2"
        o = os.path.join(OUT, "fonts", out)
        font.save(o)
        axes = ["%s:%g-%g" % (a.axisTag, a.minValue, a.maxValue) for a in font["fvar"].axes] if "fvar" in font else []
        man[tag] = {"file": out, "bytes": os.path.getsize(o), "chars": text,
                    "glyphs": len(font.getGlyphOrder()), "axes": axes,
                    "version": font["name"].getDebugName(5)}
        print(tag, man[tag]["bytes"], "bytes", man[tag]["glyphs"], "glyphs", axes)
    if man:
        with open(os.path.join(OUT, "fonts", "fonts.json"), "w", encoding="utf-8") as f:
            json.dump(man, f, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    stats = {"paper": build_paper(), "grain": build_grain()}
    for name in ("paper.webp", "grain.webp", "flecks.png"):
        print(name, os.path.getsize(os.path.join(OUT, name)), "bytes")
    print(json.dumps(stats))
    if "--fonts" in sys.argv:
        src = None
        for i, a in enumerate(sys.argv):
            if a == "--font-src" and i + 1 < len(sys.argv):
                src = sys.argv[i + 1]
        build_fonts(src or os.path.join(HERE, "..", "_scratch", "fonts"))
