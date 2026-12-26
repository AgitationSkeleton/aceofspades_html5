#!/usr/bin/env python3
"""Render the site favicon from the game's own player head model (playerhead.kv6).

Blue team colouring as in src/model.c: voxels whose colour is 0 are team-coloured and drawn
in the team colour times 0.75 (classic blue 0,0,255 -> 0,0,191). Per-face shading follows
kv6_render: top 1.0, bottom 0.6, sides 0.95 / 0.9 / 0.85 / 0.8.

Usage (from the repo root):
    python -I tools/make-favicon.py [path/to/playerhead.kv6] [--view front|34] [--out web/icons]

Default model: build-wasm/cmake/assets/kv6/playerhead.kv6 (the 0.75 one from bsresources.zip,
which the game uses). Needs Pillow.
"""
import argparse
import os
import struct
import sys

from PIL import Image

TEAM = (0, 0, 255)                      # classic Blue
TEAM_SHADE = 0.75                       # model.c: team colour * 0.75
OUTLINE = (12, 12, 20, 255)
DARK_BG = (16, 16, 24, 255)             # apple-touch-icon background (iOS has no alpha)

# kv6 visfaces bits (file axes: x right, y front/back, z down)
VIS_NEG_X, VIS_POS_X, VIS_NEG_Y, VIS_POS_Y, VIS_TOP, VIS_BOTTOM = 1, 2, 4, 8, 16, 32
# model.c maps file y -> game z: front (+y) = POS_Z 0.9, +x side = POS_X 0.8, top 1.0
SHADE_FRONT, SHADE_SIDE, SHADE_TOP = 0.9, 0.8, 1.0


def load_kv6(path):
    d = open(path, "rb").read()
    if d[:4] != b"Kvxl":
        sys.exit(f"{path}: not a kv6 file")
    xs, ys, zs = struct.unpack_from("<3i", d, 4)
    n = struct.unpack_from("<i", d, 28)[0]
    o = 32
    raw = []
    for _ in range(n):
        col, z, vis, _light = struct.unpack_from("<IHBB", d, o)
        o += 8
        # stored as BGR: low byte is blue (model.c swaps red/blue)
        b, g, r = col & 0xFF, (col >> 8) & 0xFF, (col >> 16) & 0xFF
        if (r | g | b) == 0:
            r, g, b = (int(c * TEAM_SHADE) for c in TEAM)
        raw.append(((r, g, b), z, vis))
    o += 4 * xs                          # xlen table
    vox = {}
    k = 0
    for x in range(xs):
        for y in range(ys):
            cnt = struct.unpack_from("<H", d, o)[0]
            o += 2
            for _ in range(cnt):
                col, z, vis = raw[k]
                k += 1
                vox[(x, y, z)] = (col, vis)
    return (xs, ys, zs), vox


def shade(col, f):
    return tuple(min(255, int(c * f)) for c in col) + (255,)


def render(dims, vox, s, d):
    """Orthographic oblique view of the face (+y side), s px per voxel on the front face.
    d = 0: straight front view. d > 0: 3/4 view: each voxel of depth shifts d px right and up,
    so the top and the +x side show as d px wide strips per voxel."""
    xs, ys, zs = dims
    w, h = xs * s + ys * d, zs * s + ys * d
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    px = img.load()

    def fill(x0, y0, cw, ch, c):
        for yy in range(y0, y0 + ch):
            for xx in range(x0, x0 + cw):
                if 0 <= xx < w and 0 <= yy < h:
                    px[xx, yy] = c

    # Painter's order: far layers first (small y); in a layer bottom first (the voxel above
    # covers this one's top) and low x first (the voxel at x+1 covers this one's side).
    for (x, y, z) in sorted(vox, key=lambda p: (p[1], p[0], -p[2])):
        col, vis = vox[(x, y, z)]
        t = ys - 1 - y                     # depth behind the front face
        X = x * s + d * t
        Y = z * s + d * (ys - t)
        if d:
            if vis & VIS_TOP:
                c = shade(col, SHADE_TOP)
                for k in range(1, d + 1):
                    fill(X + k, Y - k, s, 1, c)
            if vis & VIS_POS_X:
                c = shade(col, SHADE_SIDE)
                for k in range(1, d + 1):
                    fill(X + s - 1 + k, Y - k + 1, 1, s, c)
        if vis & VIS_POS_Y:
            fill(X, Y, s, s, shade(col, SHADE_FRONT))
    return img


def outline(img):
    """1 px dark outline (8-neighbour) around the silhouette."""
    w, h = img.size
    out = Image.new("RGBA", (w + 2, h + 2), (0, 0, 0, 0))
    out.paste(img, (1, 1))
    src = out.copy().load()
    px = out.load()
    for y in range(h + 2):
        for x in range(w + 2):
            if src[x, y][3]:
                continue
            if any(0 <= x + i < w + 2 and 0 <= y + j < h + 2 and src[x + i, y + j][3]
                   for i in (-1, 0, 1) for j in (-1, 0, 1)):
                px[x, y] = OUTLINE
    return out


def fit(img, size, bg=(0, 0, 0, 0)):
    """Nearest-neighbour scale by the largest integer factor that fits, centred."""
    f = max(1, min(size // img.width, size // img.height))
    big = img.resize((img.width * f, img.height * f), Image.NEAREST)
    canvas = Image.new("RGBA", (size, size), bg)
    canvas.alpha_composite(big, ((size - big.width) // 2, (size - big.height) // 2))
    return canvas


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    root = os.path.dirname(here)
    ap = argparse.ArgumentParser()
    ap.add_argument("kv6", nargs="?",
                    default=os.path.join(root, "build-wasm", "cmake", "assets", "kv6", "playerhead.kv6"))
    ap.add_argument("--view", choices=["front", "34"], default="front")
    ap.add_argument("--out", default=os.path.join(root, "web", "icons"))
    ap.add_argument("--preview", action="store_true", help="only write a preview-<view>.png (16 px front / 32 px 3/4)")
    a = ap.parse_args()

    dims, vox = load_kv6(a.kv6)
    # The front view at 2 px per voxel is 6*2 + outline = 14 px and fits 16 px; the 3/4 view
    # needs 2 px per voxel plus 1 px of depth per voxel = 20 px, too big for 16, and its 32 px
    # form (4 px + 1 px depth) is a different render. So the icons all use the front view; the
    # 3/4 view is kept as a --preview for comparison.
    os.makedirs(a.out, exist_ok=True)
    if a.preview:
        img = fit(outline(render(dims, vox, 2, 0)), 16) if a.view == "front" else \
            fit(outline(render(dims, vox, 4, 1)), 32)
        p = os.path.join(a.out, f"preview-{a.view}.png")
        img.save(p)
        print(p, img.size)
        return
    if a.view != "front":
        sys.exit("the icons use the front view; --view 34 only works with --preview")

    base = outline(render(dims, vox, 2, 0))          # 14 x 14
    i16, i32, i48 = fit(base, 16), fit(base, 32), fit(base, 48)
    i32.save(os.path.join(a.out, "favicon-32.png"))
    i48.save(os.path.join(a.out, "favicon.ico"), sizes=[(16, 16), (32, 32), (48, 48)],
             append_images=[i16, i32])
    fit(base, 192).save(os.path.join(a.out, "icon-192.png"))
    fit(base, 512).save(os.path.join(a.out, "icon-512.png"))
    fit(base, 180, DARK_BG).convert("RGB").save(os.path.join(a.out, "apple-touch-icon.png"))
    print("wrote favicon.ico, favicon-32.png, icon-192.png, icon-512.png, apple-touch-icon.png to", a.out)

if __name__ == "__main__":
    main()
