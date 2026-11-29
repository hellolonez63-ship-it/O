# dds_tools.py - Pure-python DDS writer/reader (DXT1/DXT5 + full mipmap chain).
#
# Why: the FIFA 3D Importer/Exporter addon embeds texture data into RX3 files by
# reading a *real compressed* DDS (DXT1/DXT5) with a mip chain. The previous
# workflow built a flat uncompressed A8R8G8B8 DDS, which the RX3 writer mislabels
# as DXT1 (comp_id 0) and truncates (it assumes 1 byte per pixel), producing
# broken textures in game.
#
# This module encodes images to DXT1/DXT5 with a full mipmap chain so the RX3
# texture chunk writer reads exactly what it expects.
#
# Usage: python dds_tools.py <input.(png|jpg|...)> <output.dds> [--format DXT5] [--max-dim 1024]

import struct
import sys

try:
    import numpy as np
except ImportError:  # pragma: no cover
    np = None

from PIL import Image


def to_square_pot(img, max_dim=1024):
    """Resize to a square power-of-two image (<= max_dim)."""
    w, h = img.size
    dim = 1
    while dim * 2 <= max(w, h) and dim * 2 <= max_dim:
        dim *= 2
    dim = min(dim, max_dim)
    if (w, h) != (dim, dim):
        img = img.resize((dim, dim), Image.LANCZOS)
    return img


def generate_mipmaps(img):
    """Full standard mip chain down to 1x1 (box filter)."""
    mips = [img]
    w, h = img.size
    while w > 1 or h > 1:
        w, h = max(w // 2, 1), max(h // 2, 1)
        mips.append(mips[-1].resize((w, h), Image.BOX))
    return mips


def _blocks(rgba):
    """(H,W,C) uint8 -> (blockcount, 16, C) plus block grid dims."""
    h, w, c = rgba.shape
    bh, bw = h // 4, w // 4
    b = rgba[: bh * 4, : bw * 4, :].reshape(bh, 4, bw, 4, c)
    b = b.transpose(0, 2, 1, 3, 4)  # (bh, bw, 4, 4, c)
    return b.reshape(bh * bw, 16, c), bh, bw


def _rgb565_to_rgb(c):
    r = (((c >> 11) & 0x1F) << 3) | (((c >> 11) & 0x1F) >> 2)
    g = (((c >> 5) & 0x3F) << 2) | (((c >> 5) & 0x3F) >> 4)
    b = ((c & 0x1F) << 3) | ((c & 0x1F) >> 2)
    return np.stack([r, g, b], axis=-1).astype(np.int32)


def encode_dxt1_blocks(rgba):
    """(H,W,4) uint8 -> (bytes, bh, bw). Opaque 4-color-mode DXT1 color blocks."""
    flat, bh, bw = _blocks(rgba)
    rgb = flat[:, :, :3].astype(np.int32)
    mn = rgb.min(axis=1)
    mx = rgb.max(axis=1)
    span = (mx - mn) >> 3  # small inset
    p0 = np.clip(mn + span, 0, 255).astype(np.int64)
    p1 = np.clip(mx - span, 0, 255).astype(np.int64)
    c0 = ((p0[:, 0] >> 3) << 11) | ((p0[:, 1] >> 2) << 5) | (p0[:, 2] >> 3)
    c1 = ((p1[:, 0] >> 3) << 11) | ((p1[:, 1] >> 2) << 5) | (p1[:, 2] >> 3)
    # 4-color mode requires c0 > c1 (as uint16)
    swap = c0 <= c1
    c0s = np.where(swap, c1, c0)
    c1s = np.where(swap, c0, c1)

    pal = np.empty((flat.shape[0], 4, 3), dtype=np.int32)
    pal[:, 0] = _rgb565_to_rgb(c0s)
    pal[:, 1] = _rgb565_to_rgb(c1s)
    pal[:, 2] = (2 * pal[:, 0] + pal[:, 1]) // 3
    pal[:, 3] = (pal[:, 0] + 2 * pal[:, 1]) // 3

    d = ((rgb[:, :, None, :] - pal[:, None, :, :]) ** 2).sum(axis=3)
    idx = d.argmin(axis=2).astype(np.uint64)

    bits = np.zeros(flat.shape[0], dtype=np.uint64)
    for i in range(16):
        bits |= (idx[:, i] & np.uint64(3)) << np.uint64(2 * i)

    n = flat.shape[0]
    out = np.empty((n, 8), dtype=np.uint8)
    out[:, 0:2] = c0s.astype("<u2").reshape(n, 1).view(np.uint8)
    out[:, 2:4] = c1s.astype("<u2").reshape(n, 1).view(np.uint8)
    out[:, 4:8] = bits.astype("<u8").reshape(n, 1).view(np.uint8)[:, 0:4]
    return out.tobytes(), bh, bw


def encode_dxt5_blocks(rgba):
    """(H,W,4) uint8 -> (bytes, bh, bw). DXT5 = 8B alpha block + 8B color block."""
    color, bh, bw = encode_dxt1_blocks(rgba)
    color = np.frombuffer(color, dtype=np.uint8).reshape(bh * bw, 8)

    flat, _, _ = _blocks(rgba)
    a = flat[:, :, 3].astype(np.int64)
    a0 = a.max(axis=1)
    a1 = a.min(axis=1)
    # 8-value mode needs a0 > a1; for uniform blocks step a1 down one.
    a1 = np.where(a0 <= a1, np.maximum(a0 - 1, 0), a1)

    pal = np.empty((a0.shape[0], 8), dtype=np.int64)
    pal[:, 0] = a0
    pal[:, 1] = a1
    for k in range(2, 8):
        w0, w1 = 8 - k, k - 1
        pal[:, k] = (a0 * w0 + a1 * w1 + 3) // 7

    d = ((a[:, :, None] - pal[:, None, :]) ** 2)
    idx = d.argmin(axis=2).astype(np.uint64)

    bits = np.zeros(a0.shape[0], dtype=np.uint64)
    for i in range(16):
        bits |= (idx[:, i] & np.uint64(7)) << np.uint64(3 * i)

    n = a0.shape[0]
    out = np.empty((n, 16), dtype=np.uint8)
    out[:, 0:1] = a0.astype(np.uint8).reshape(n, 1)
    out[:, 1:2] = a1.astype(np.uint8).reshape(n, 1)
    out[:, 2:6] = (bits & np.uint64(0xFFFFFFFF)).astype("<u4").reshape(n, 1).view(np.uint8)
    out[:, 6:8] = ((bits >> np.uint64(32)) & np.uint64(0xFFFF)).astype("<u2").reshape(n, 1).view(np.uint8)
    out[:, 8:16] = color
    return out.tobytes(), bh, bw


# ---------------------------------------------------------------------------
# decoding (for round-trip self tests)
# ---------------------------------------------------------------------------

def decode_dxt1(data, w, h):
    out = np.zeros((h, w, 3), dtype=np.uint8)
    bh, bw = h // 4, w // 4
    blocks = np.frombuffer(data, dtype=np.uint8).reshape(bh * bw, 8)
    c0 = blocks[:, 0:2].copy().view("<u2").reshape(bh * bw)
    c1 = blocks[:, 2:4].copy().view("<u2").reshape(bh * bw)
    bits = blocks[:, 4:8].copy().view("<u4").reshape(bh * bw).astype(np.uint64)
    for by in range(bh):
        for bx in range(bw):
            i = by * bw + bx
            p0, p1 = _rgb565_to_rgb(c0[i:i + 1])[0], _rgb565_to_rgb(c1[i:i + 1])[0]
            p2 = (2 * p0 + p1) // 3
            p3 = (p0 + 2 * p1) // 3
            pal = np.stack([p0, p1, p2, p3])
            b = bits[i]
            for y in range(4):
                for x in range(4):
                    code = int((b >> np.uint64(2 * (y * 4 + x))) & np.uint64(3))
                    out[by * 4 + y, bx * 4 + x] = pal[code]
    return out


def decode_dxt5(data, w, h):
    color = decode_dxt1(data[:, 8:], w, h) if data.ndim == 2 else None
    raise NotImplementedError


def decode_dds(path):
    """Minimal DDS reader returning (H,W,4) uint8 - used for self tests only."""
    raw = open(path, "rb").read()
    h, w, mips = struct.unpack("<II", raw[12:20])[0], struct.unpack("<II", raw[16:24])[0], struct.unpack("<H", raw[28:30])[0]
    h = struct.unpack("<I", raw[12:16])[0]
    w = struct.unpack("<I", raw[16:20])[0]
    mips = struct.unpack("<H", raw[28:30])[0]
    fourcc = raw[84:88]
    body = raw[128:]
    if fourcc == b"DXT1":
        out = np.zeros((h, w, 4), dtype=np.uint8)
        out[:, :, :3] = decode_dxt1(body[: (w // 4) * (h // 4) * 8], w, h)
        out[:, :, 3] = 255
        return out, h, w, mips, "DXT1"
    if fourcc == b"DXT5":
        bh, bw = h // 4, w // 4
        blocks = np.frombuffer(body[: bh * bw * 16], dtype=np.uint8).reshape(bh * bw, 16)
        out = np.zeros((h, w, 4), dtype=np.uint8)
        out[:, :, :3] = decode_dxt1(np.ascontiguousarray(blocks[:, 8:16]).tobytes(), w, h)
        a0 = blocks[:, 0].astype(np.int64)
        a1 = blocks[:, 1].astype(np.int64)
        bits = (blocks[:, 2:6].copy().view("<u4").reshape(-1).astype(np.uint64)
                | (blocks[:, 6:8].copy().view("<u2").reshape(-1).astype(np.uint64) << np.uint64(32)))
        for by in range(bh):
            for bx in range(bw):
                i = by * bw + bx
                lo, hi = a0[i], a1[i]
                pal = [lo, hi]
                for k in range(2, 8):
                    w0, w1 = 8 - k, k - 1
                    pal.append((lo * w0 + hi * w1 + 3) // 7)
                pal = np.array(pal)
                b = bits[i]
                for y in range(4):
                    for x in range(4):
                        code = int((b >> np.uint64(3 * (y * 4 + x))) & np.uint64(7))
                        out[by * 4 + y, bx * 4 + x, 3] = pal[code]
        return out, h, w, mips, "DXT5"
    raise ValueError(f"unsupported fourcc {fourcc}")


# ---------------------------------------------------------------------------
# top level
# ---------------------------------------------------------------------------

def write_dds(img, out_path, fmt="DXT5", max_dim=1024):
    """Encode a PIL image to a mipmapped DXT1/DXT5 DDS file."""
    if np is None:
        raise RuntimeError("dds_tools requires numpy")
    img = img.convert("RGBA")
    img = to_square_pot(img, max_dim)
    mips = generate_mipmaps(img)
    w, h = img.size

    chunks = []
    for m in mips:
        arr = np.asarray(m, dtype=np.uint8).copy()
        mw, mh = m.size
        pad_w, pad_h = (4 - mw % 4) % 4, (4 - mh % 4) % 4
        if pad_w or pad_h:
            arr = np.pad(arr, ((0, pad_h), (0, pad_w), (0, 0)), mode="edge")
        if fmt == "DXT1":
            data, _, _ = encode_dxt1_blocks(arr)
        else:
            data, _, _ = encode_dxt5_blocks(arr)
        chunks.append(data)

    fourcc = b"DXT1" if fmt == "DXT1" else b"DXT5"
    DDSD_CAPS, DDSD_HEIGHT, DDSD_WIDTH = 0x1, 0x2, 0x4
    DDSD_PIXELFORMAT, DDSD_MIPMAPCOUNT, DDSD_LINEARSIZE = 0x1000, 0x20000, 0x80000
    DDSCAPS_TEXTURE, DDSCAPS_MIPMAP, DDSCAPS_COMPLEX = 0x1000, 0x400000, 0x8
    linear = (w * h) // 2 if fmt == "DXT1" else (w * h)
    flags = DDSD_CAPS | DDSD_HEIGHT | DDSD_WIDTH | DDSD_PIXELFORMAT | DDSD_MIPMAPCOUNT | DDSD_LINEARSIZE
    header = struct.pack(
        "<4s7I44s2I4s5I5I",
        b"DDS ", 124, flags, h, w, linear, 0, len(mips),
        b"\x00" * 44,
        32, 0x4,
        fourcc,
        0, 0, 0, 0, 0,
        DDSCAPS_TEXTURE | DDSCAPS_MIPMAP | DDSCAPS_COMPLEX, 0, 0, 0, 0,
    )
    assert len(header) == 128, len(header)

    with open(out_path, "wb") as fh:
        fh.write(header)
        for c in chunks:
            fh.write(c)
    return out_path


def main(argv):
    import argparse

    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("dst")
    ap.add_argument("--format", default="DXT5", choices=["DXT1", "DXT5"])
    ap.add_argument("--max-dim", type=int, default=1024)
    args = ap.parse_args(argv)
    img = Image.open(args.src)
    write_dds(img, args.dst, args.format, args.max_dim)
    print(f"dds_tools: wrote {args.dst} ({args.format}, max {args.max_dim})")


if __name__ == "__main__":
    main(sys.argv[1:])
