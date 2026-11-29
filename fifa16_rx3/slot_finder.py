#!/usr/bin/env python3
"""Build a "slot finder" ball pack for FIFA 16 mobile (FIFA 14 engine).

Every slot ball_N gets the same plain UV sphere, textured with its own number
N printed in big digits (and a per-slot background colour). Install the pack,
start a match, and the number on the ball tells you which slot the game loads.

  python slot_finder.py --out-dir /tmp/finder --first 0 --last 50
"""
import argparse
import colorsys
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFont

import mobile_ball as mb

FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
]


def uv_sphere(n_lat=24, n_lon=48, radius=mb.STOCK_RADIUS):
    """Lat-long sphere, +Y up. u = longitude / 2pi, v = 0 at the north pole
    (glTF convention, image row 0 = top), seam vertices duplicated."""
    th = np.linspace(0, np.pi, n_lat + 1)
    ph = np.linspace(0, 2 * np.pi, n_lon + 1)
    T, P = np.meshgrid(th, ph, indexing="ij")
    pos = np.stack([np.sin(T) * np.sin(P), np.cos(T), np.sin(T) * np.cos(P)], -1).reshape(-1, 3) * radius
    uv = np.stack([P / (2 * np.pi), T / np.pi], -1).reshape(-1, 2)
    idx = []
    w = n_lon + 1
    for i in range(n_lat):
        for j in range(n_lon):
            a, b, c, d = i * w + j, i * w + j + 1, (i + 1) * w + j, (i + 1) * w + j + 1
            if i > 0:
                idx += [a, c, b]
            if i < n_lat - 1:
                idx += [b, c, d]
    return pos, uv, np.array(idx, dtype=np.int64)


def font(size):
    for f in FONT_CANDIDATES:
        if os.path.exists(f):
            return ImageFont.truetype(f, size)
    return ImageFont.load_default(size=size)


def number_texture(n, size=512):
    r, g, b = colorsys.hsv_to_rgb((n * 0.618034) % 1.0, 0.55, 0.95)
    img = Image.new("RGB", (size, size), (int(r * 255), int(g * 255), int(b * 255)))
    # draw the label upright, then squeeze it horizontally 2x because a
    # lat-long map stretches width 2x on the sphere
    label = str(n)
    f = font(int(size * 0.30))
    tmp = Image.new("RGBA", (size, size // 2), (0, 0, 0, 0))
    d = ImageDraw.Draw(tmp)
    bb = d.textbbox((0, 0), label, font=f, stroke_width=10)
    tw, th = bb[2] - bb[0], bb[3] - bb[1]
    d.text(((size - tw) / 2 - bb[0], (size // 2 - th) / 2 - bb[1]), label, font=f,
           fill=(255, 255, 255, 255), stroke_width=10, stroke_fill=(0, 0, 0, 255))
    # underline (like pool balls) so 6/9, 16/91 etc. can't be confused upside down
    ux0, ux1 = (size - tw) / 2 + 6, (size + tw) / 2 - 6
    uy = (size // 2 + th) / 2 + 4
    d.rectangle([ux0 - 6, uy - 6, ux1 + 6, uy + 20], fill=(0, 0, 0, 255))
    d.rectangle([ux0, uy, ux1, uy + 14], fill=(255, 255, 255, 255))
    tile = tmp.crop(((size - tw) // 2 - 4, 0, (size + tw) // 2 + 4, size // 2))
    tile = tile.resize((max(1, tile.width // 2), int(tile.height * 0.55)), Image.LANCZOS)
    for row, v in enumerate((0.30, 0.52, 0.74)):
        for k in range(4):
            u = (k + 0.5 * (row % 2) + 0.25) / 4
            x = int(u * size - tile.width / 2) % size
            y = int(v * size - tile.height / 2)
            for dx in (x, x - size):  # wrap across the seam
                img.paste(tile, (dx, y), tile)
    # thin black rings at the tropics so the ball still reads as spinning
    d2 = ImageDraw.Draw(img)
    for v in (0.12, 0.88):
        d2.rectangle([0, int(v * size) - 3, size, int(v * size) + 3], fill=(0, 0, 0))
    return img


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--first", type=int, default=0)
    ap.add_argument("--last", type=int, default=50)
    ap.add_argument("--size", type=int, default=512)
    a = ap.parse_args()

    pos, uv, idx = uv_sphere()
    idx = mb.fix_winding(pos, idx)
    nrm = mb.smooth_normals(pos, idx)
    tan = mb.tangents(pos, uv, nrm, idx)
    model = mb.build_model(pos, nrm, tan, uv, idx)
    flat = mb.mip_chain(mb.load_texture(None, a.size, normal=True))
    os.makedirs(a.out_dir, exist_ok=True)
    for n in range(a.first, a.last + 1):
        mb.write_rx3(os.path.join(a.out_dir, f"ball_{n}.rx3"), model)
        col = mb.mip_chain(mb.load_texture(number_texture(n, a.size), a.size))
        mb.write_rx3(os.path.join(a.out_dir, f"ball_{n}_textures.rx3"), mb.build_textures([col, flat]))
    print(f"slot_finder: wrote slots {a.first}-{a.last} to {a.out_dir}")


if __name__ == "__main__":
    main()
