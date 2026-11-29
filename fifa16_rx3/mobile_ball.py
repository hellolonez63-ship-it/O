#!/usr/bin/env python3
"""Convert a (PC-style) FIFA ball RX3 into the Android FIFA 14 engine format
used by the "FIFA 16 mobile" community mods.

The mobile engine (com.ea.gp.fifaworld) cannot sample DXT textures and expects
the stock mobile layout, reverse-engineered from a working DATA 2023 ball:

  ball_N.rx3
    0x22B2BE36  index-buffer table      (1 entry)
    0xC28193F0  vertex format           "p0:00:00:0001:4f16 n0:08:00:0001:3s10n
                                         g0:0C:00:0001:3s10n t0:10:00:0001:2f16"
    0x4C9B9EB2  names                   "ball_.FxRenderableSimple"
    0x005878F4  indices                 uint16
    0x00587AA1  vertices                20-byte stride
    0xD48D7880  trailer                 (04 00 00 00 ...)

  ball_N_textures.rx3
    0x6BD085DC  texture table           (2 entries)
    0x7A0B60DA  texture  "ball_cm"      512x512 RGBA8 (format 3), full mip chain
    0x7A0B60DA  texture  "ball_nm.Raster" 512x512 RGBA8 normal map (B = A = 255)
    0x4C9B9EB2  names

Usage:
  python mobile_ball.py --model-rx3 ball_951.rx3 --color c.dds --normal n.dds \
      --ball-id 1 --out-dir out/
  python mobile_ball.py --selftest stock_ball_1.rx3 stock_ball_1_textures.rx3
"""
import argparse
import math
import os
import struct
import sys

import numpy as np
from PIL import Image

MAGIC = b"RX3l"
CID_IDXTABLE = 0x22B2BE36
CID_VFORMAT = 0xC28193F0
CID_NAMES = 0x4C9B9EB2
CID_INDICES = 0x005878F4
CID_VERTS = 0x00587AA1
CID_TRAILER = 0xD48D7880
CID_TEXTABLE = 0x6BD085DC
CID_TEXTURE = 0x7A0B60DA

MOBILE_VFORMAT = "p0:00:00:0001:4f16 n0:08:00:0001:3s10n g0:0C:00:0001:3s10n t0:10:00:0001:2f16"
MOBILE_OBJECT_NAME = "ball_.FxRenderableSimple"
MOBILE_TEX_NAMES = ("ball_cm", "ball_nm.Raster")
STOCK_RADIUS = 10.0  # stock mobile balls have a radius of ~10 units


# ---------------------------------------------------------------- RX3 container
def pad16(b):
    return b + b"\0" * (-len(b) % 16)


def read_rx3(path):
    d = open(path, "rb").read()
    if d[:4] != MAGIC:
        raise SystemExit(f"{path}: not an RX3 file")
    _, total, count = struct.unpack("<3I", d[4:16])
    chunks = []
    p = 16
    for _ in range(count):
        cid, off, size, _z = struct.unpack("<4I", d[p : p + 16])
        p += 16
        chunks.append((cid, d[off : off + size]))
    return chunks


def write_rx3(path, chunks):
    """chunks: list of (cid, bytes) - each already padded to 16."""
    count = len(chunks)
    off = 16 + 16 * count
    table = b""
    body = b""
    for cid, data in chunks:
        assert len(data) % 16 == 0, hex(cid)
        table += struct.pack("<4I", cid, off, len(data), 0)
        off += len(data)
        body += data
    out = MAGIC + struct.pack("<3I", 4, off, count) + table + body
    with open(path, "wb") as fh:
        fh.write(out)
    return out


def names_chunk(entries):
    """entries: [(hash, name)]"""
    body = b""
    for h, name in entries:
        s = name.encode("ascii") + b"\0"
        body += struct.pack("<2I", h, len(s)) + s
    raw = struct.pack("<4I", 0, len(entries), 0, 0) + body
    raw = pad16(raw)
    return struct.pack("<I", len(raw)) + raw[4:]


def parse_names(data):
    cnt = struct.unpack("<I", data[4:8])[0]
    p = 16
    out = []
    for _ in range(cnt):
        h, nl = struct.unpack("<2I", data[p : p + 8])
        p += 8
        out.append((h, data[p : p + nl - 1].decode("ascii", "replace")))
        p += nl
    return out


# ---------------------------------------------------------------- vertex packing
def pack_s10n(v):
    """v: (N,3) float in [-1,1] -> uint32 (x low bits, signed 10-bit)."""
    q = np.clip(np.round(v * 511.0), -511, 511).astype(np.int32) & 0x3FF
    return (q[:, 0] | (q[:, 1] << 10) | (q[:, 2] << 20)).astype(np.uint32)


def unpack_s10n(u):
    u = u.astype(np.int64)
    out = np.zeros((len(u), 3))
    for k in range(3):
        x = (u >> (10 * k)) & 0x3FF
        x = np.where(x >= 512, x - 1024, x)
        out[:, k] = x / 511.0
    return out


def parse_vformat(s):
    """'p0:00:00:0001:3f32 n0:0C:...' -> {semantic: (offset, type)}"""
    out = {}
    for tok in s.split():
        parts = tok.split(":")
        out[parts[0]] = (int(parts[1], 16), parts[4])
    return out


def read_attr(vb, n, stride, off, typ):
    raw = np.frombuffer(vb, np.uint8).reshape(n, stride)[:, off:]
    if typ == "3f32":
        return raw[:, :12].copy().view("<f4").reshape(n, 3).astype(np.float64)
    if typ == "4f16":
        return raw[:, :8].copy().view("<f2").reshape(n, 4).astype(np.float64)[:, :3]
    if typ == "2f16":
        return raw[:, :4].copy().view("<f2").reshape(n, 2).astype(np.float64)
    if typ == "2f32":
        return raw[:, :8].copy().view("<f4").reshape(n, 2).astype(np.float64)
    if typ == "3s10n":
        return unpack_s10n(raw[:, :4].copy().view("<u4").reshape(n))
    raise SystemExit(f"unsupported vertex attribute type {typ}")


def read_model(path):
    """Return positions (N,3), uvs (N,2), indices (M,) from any single-mesh RX3."""
    chunks = read_rx3(path)
    get = lambda cid: [d for c, d in chunks if c == cid]
    vf = get(CID_VFORMAT)[0]
    slen = struct.unpack("<I", vf[4:8])[0]
    fmt = parse_vformat(vf[16 : 16 + slen].split(b"\0")[0].decode())
    vbs = get(CID_VERTS)
    ibs = get(CID_INDICES)
    if len(vbs) != 1 or len(ibs) != 1:
        print(f"mobile_ball: WARNING {len(vbs)} vertex / {len(ibs)} index buffers; merging")
    P, T, I = [], [], []
    base = 0
    for vb, ib in zip(vbs, ibs):
        _, n, stride, _ = struct.unpack("<4I", vb[:16])
        data = vb[16 : 16 + n * stride]
        P.append(read_attr(data, n, stride, *fmt["p0"]))
        T.append(read_attr(data, n, stride, *fmt["t0"]))
        _, ni, isz, _ = struct.unpack("<4I", ib[:16])
        dt = "<u2" if isz == 2 else "<u4"
        I.append(np.frombuffer(ib[16 : 16 + ni * isz], dt).astype(np.int64) + base)
        base += n
    return np.vstack(P), np.vstack(T), np.concatenate(I)


# ---------------------------------------------------------------- glTF / GLB input
_CT = {5120: "i1", 5121: "u1", 5122: "<i2", 5123: "<u2", 5125: "<u4", 5126: "<f4"}
_NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def _node_matrix(node):
    if "matrix" in node:
        return np.array(node["matrix"], dtype=np.float64).reshape(4, 4).T
    t = np.array(node.get("translation", [0, 0, 0]), dtype=np.float64)
    x, y, z, w = node.get("rotation", [0, 0, 0, 1])
    r = np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ])
    sc = np.array(node.get("scale", [1, 1, 1]), dtype=np.float64)
    m = np.eye(4)
    m[:3, :3] = r * sc
    m[:3, 3] = t
    return m


def read_glb(path):
    """Return positions, uvs, indices and {'color': PIL, 'normal': PIL|None}."""
    import io
    import json

    d = open(path, "rb").read()
    if d[:4] != b"glTF":
        raise SystemExit(f"{path}: not a binary glTF (.glb)")
    p = 12
    j, binchunk = None, b""
    while p < len(d):
        ln, typ = struct.unpack("<I4s", d[p : p + 8])
        if typ == b"JSON":
            j = json.loads(d[p + 8 : p + 8 + ln])
        elif typ == b"BIN\0":
            binchunk = d[p + 8 : p + 8 + ln]
        p += 8 + ln
    if "KHR_draco_mesh_compression" in j.get("extensionsUsed", []):
        raise SystemExit("mobile_ball: Draco-compressed glTF is not supported")

    def view_bytes(vi):
        bv = j["bufferViews"][vi]
        if bv.get("buffer", 0) != 0:
            raise SystemExit("mobile_ball: external glTF buffers are not supported")
        o = bv.get("byteOffset", 0)
        return binchunk[o : o + bv["byteLength"]], bv.get("byteStride")

    def accessor(ai):
        a = j["accessors"][ai]
        dt = np.dtype(_CT[a["componentType"]])
        nc = _NC[a["type"]]
        raw, stride = view_bytes(a["bufferView"])
        off = a.get("byteOffset", 0)
        n = a["count"]
        isz = dt.itemsize * nc
        stride = stride or isz
        buf = np.frombuffer(raw, np.uint8, count=(n - 1) * stride + isz, offset=off)
        if stride == isz:
            arr = buf.view(dt).reshape(n, nc)
        else:
            arr = np.lib.stride_tricks.as_strided(buf, (n, isz), (stride, 1)).copy().view(dt).reshape(n, nc)
        arr = arr.astype(np.float64)
        if a.get("normalized"):
            arr /= float(np.iinfo(dt).max)
        return arr

    def image(tex_index):
        img = j["images"][j["textures"][tex_index]["source"]]
        if "bufferView" not in img:
            raise SystemExit("mobile_ball: external glTF images are not supported")
        raw, _ = view_bytes(img["bufferView"])
        return Image.open(io.BytesIO(raw))

    P, T, I, mats = [], [], [], []
    base = 0

    def walk(ni, parent):
        nonlocal base
        node = j["nodes"][ni]
        m = parent @ _node_matrix(node)
        if "mesh" in node:
            for prim in j["meshes"][node["mesh"]]["primitives"]:
                if prim.get("mode", 4) != 4:
                    continue
                pos = accessor(prim["attributes"]["POSITION"])
                if "TEXCOORD_0" not in prim["attributes"]:
                    raise SystemExit("mobile_ball: mesh has no UVs (TEXCOORD_0)")
                uv = accessor(prim["attributes"]["TEXCOORD_0"])
                idx = accessor(prim["indices"]).reshape(-1).astype(np.int64) if "indices" in prim else np.arange(len(pos))
                pos = pos @ m[:3, :3].T + m[:3, 3]
                if np.linalg.det(m[:3, :3]) < 0:
                    idx = idx.reshape(-1, 3)[:, [0, 2, 1]].reshape(-1)
                P.append(pos)
                T.append(uv)
                I.append(idx + base)
                mats.append(prim.get("material"))
                base += len(pos)
        for c in node.get("children", []):
            walk(c, m)

    scene = j["scenes"][j.get("scene", 0)]
    for ni in scene["nodes"]:
        walk(ni, np.eye(4))
    if not P:
        raise SystemExit("mobile_ball: no triangle meshes in glTF")
    used = [m for m in dict.fromkeys(mats) if m is not None]
    if len(used) > 1:
        print(f"mobile_ball: WARNING {len(used)} materials; using the first material's textures for the whole ball")
    tex = {"color": None, "normal": None}
    if used:
        mat = j["materials"][used[0]]
        pbr = mat.get("pbrMetallicRoughness", {})
        if "baseColorTexture" in pbr:
            tex["color"] = image(pbr["baseColorTexture"]["index"])
        if "normalTexture" in mat:
            tex["normal"] = image(mat["normalTexture"]["index"])
        if tex["color"] is None and "baseColorFactor" in pbr:
            c = tuple(int(round(255 * v)) for v in pbr["baseColorFactor"][:3]) + (255,)
            tex["color"] = Image.new("RGBA", (4, 4), c)
    if tex["color"] is None:
        raise SystemExit("mobile_ball: glTF has no base colour texture")
    print(f"mobile_ball: glTF {sum(len(x) for x in P)} verts, colour {tex['color'].size}, "
          f"normal {'yes' if tex['normal'] is not None else 'no (flat)'}")
    return np.vstack(P), np.vstack(T), np.concatenate(I), tex


# ---------------------------------------------------------------- geometry
def weld(pos, uv, idx):
    key = np.hstack([np.round(pos, 4), np.round(uv, 5)])
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    inv = inv.reshape(-1)
    return pos[first], uv[first], inv[idx]


def fix_winding(pos, idx):
    """The mobile engine culls clockwise faces: the stock ball has 99.9% of its
    triangles counter-clockwise seen from outside. Flip any triangle whose face
    normal points towards the ball centre (the PC export comes out inverted)."""
    tri = idx.reshape(-1, 3).copy()
    a, b, c = pos[tri[:, 0]], pos[tri[:, 1]], pos[tri[:, 2]]
    inward = np.sum(np.cross(b - a, c - a) * (a + b + c), axis=1) < 0
    tri[inward] = tri[inward][:, [0, 2, 1]]
    print(f"mobile_ball: flipped {int(inward.sum())} of {len(tri)} triangles to outward winding")
    return tri.reshape(-1)


def smooth_normals(pos, idx):
    tri = idx.reshape(-1, 3)
    # group by position only so normals are smooth across UV seams
    _, pid = np.unique(np.round(pos, 4), axis=0, return_inverse=True)
    pid = pid.reshape(-1)
    a, b, c = pos[tri[:, 0]], pos[tri[:, 1]], pos[tri[:, 2]]
    fn = np.cross(b - a, c - a)  # area weighted
    acc = np.zeros((pid.max() + 1, 3))
    for k in range(3):
        np.add.at(acc, pid[tri[:, k]], fn)
    n = acc[pid]
    ln = np.linalg.norm(n, axis=1, keepdims=True)
    fallback = pos / np.maximum(np.linalg.norm(pos, axis=1, keepdims=True), 1e-9)
    n = np.where(ln > 1e-12, n / np.maximum(ln, 1e-12), fallback)
    # keep outward facing (ball is centred on the origin)
    flip = np.sum(n * pos, axis=1) < 0
    if flip.mean() > 0.5:
        n = -n
    return n


def tangents(pos, uv, nrm, idx):
    tri = idx.reshape(-1, 3)
    p0, p1, p2 = pos[tri[:, 0]], pos[tri[:, 1]], pos[tri[:, 2]]
    w0, w1, w2 = uv[tri[:, 0]], uv[tri[:, 1]], uv[tri[:, 2]]
    e1, e2 = p1 - p0, p2 - p0
    d1, d2 = w1 - w0, w2 - w0
    r = d1[:, 0] * d2[:, 1] - d2[:, 0] * d1[:, 1]
    r = np.where(np.abs(r) < 1e-12, 1e-12, r)
    t = (e1 * d2[:, 1:2] - e2 * d1[:, 1:2]) / r[:, None]
    acc = np.zeros_like(pos)
    for k in range(3):
        np.add.at(acc, tri[:, k], t)
    acc -= nrm * np.sum(acc * nrm, axis=1, keepdims=True)  # Gram-Schmidt
    ln = np.linalg.norm(acc, axis=1, keepdims=True)
    # fallback: any vector perpendicular to the normal
    alt = np.cross(nrm, np.array([0.0, 0.0, 1.0]))
    alt2 = np.cross(nrm, np.array([0.0, 1.0, 0.0]))
    alt = np.where(np.linalg.norm(alt, axis=1, keepdims=True) > 1e-3, alt, alt2)
    alt /= np.linalg.norm(alt, axis=1, keepdims=True)
    return np.where(ln > 1e-9, acc / np.maximum(ln, 1e-9), alt)


# ---------------------------------------------------------------- writers
def build_model(pos, nrm, tan, uv, idx):
    n = len(pos)
    if n > 65535:
        raise SystemExit(f"mobile_ball: {n} vertices, more than 16-bit indices allow")
    vb = np.zeros(n, dtype=np.dtype([("p", "<f2", 4), ("n", "<u4"), ("g", "<u4"), ("t", "<f2", 2)]))
    vb["p"][:, :3] = pos.astype(np.float16)
    vb["p"][:, 3] = 1.0
    vb["n"] = pack_s10n(nrm)
    vb["g"] = pack_s10n(tan)
    vb["t"] = uv.astype(np.float16)
    vdata = pad16(struct.pack("<4I", 0, n, 20, 1) + vb.tobytes())
    vdata = struct.pack("<I", len(vdata)) + vdata[4:]

    ind = idx.astype("<u2").tobytes()
    idata = pad16(struct.pack("<4I", 0, len(idx), 2, 0) + ind)
    idata = struct.pack("<I", len(idata)) + idata[4:]

    s = MOBILE_VFORMAT.encode() + b"\0"
    vf = pad16(struct.pack("<4I", 0, len(s), 0, 0) + s)
    vf = struct.pack("<I", len(vf)) + vf[4:]

    table = struct.pack("<4I", 1, 0, 0, 0) + struct.pack("<4I", len(idata), len(idx), 2, 0)
    return [
        (CID_IDXTABLE, table),
        (CID_VFORMAT, vf),
        (CID_NAMES, names_chunk([(CID_TRAILER, MOBILE_OBJECT_NAME)])),
        (CID_INDICES, idata),
        (CID_VERTS, vdata),
        (CID_TRAILER, struct.pack("<4I", 4, 0, 0, 0)),
    ]


def mip_chain(img):
    """img: PIL RGBA, square power of two -> list of uint8 arrays (h,w,4)."""
    levels = []
    cur = img
    while True:
        levels.append(np.asarray(cur, dtype=np.uint8))
        w, h = cur.size
        if w == 1 and h == 1:
            break
        cur = cur.resize((max(1, w // 2), max(1, h // 2)), Image.LANCZOS if w > 4 else Image.BOX)
    return levels


def texture_chunk(levels):
    h, w = levels[0].shape[:2]
    body = b""
    for lv in levels:
        lh, lw = lv.shape[:2]
        body += struct.pack("<4I", lw * 4, lh, lw * lh * 4, 0) + lv.tobytes()
    head16 = struct.pack("<IBBHHHHH", 0, 1, 3, 1, w, h, 1, len(levels))
    raw = pad16(head16 + body)
    size = len(raw)
    return struct.pack("<I", size) + raw[4:], struct.pack("<IBBHHHHH", size, 1, 3, 1, w, h, 1, len(levels))


def build_textures(tex_levels):
    chunks, headers = [], []
    for lv in tex_levels:
        c, h = texture_chunk(lv)
        chunks.append((CID_TEXTURE, c))
        headers.append(h)
    table = struct.pack("<4I", len(chunks), 0, 0, 0) + b"".join(headers)
    return [(CID_TEXTABLE, table)] + chunks + [
        (CID_NAMES, names_chunk([(CID_TEXTURE, n) for n in MOBILE_TEX_NAMES[: len(chunks)]]))
    ]


def load_texture(path, size, normal=False):
    if normal and not path:
        return Image.new("RGBA", (size, size), (128, 128, 255, 255))  # flat normal map
    img = path if isinstance(path, Image.Image) else Image.open(path)
    img = img.convert("RGBA").resize((size, size), Image.LANCZOS)
    a = np.array(img)
    if normal:
        # PC FIFA normal maps keep only X/Y (blue = 0); the mobile stock maps
        # store X/Y in red/green with blue and alpha at 255.
        # Older EA balls (e.g. ball201) use the DXT5nm swizzle instead:
        # red pinned at 255, X in alpha, Y in green. Reading red as X would tilt
        # every normal sideways and leave one side of the ball dark in game.
        r, al = a[..., 0].astype(float), a[..., 3].astype(float)
        if r.std() < 2 and r.mean() > 250 and al.std() > 2:
            print("mobile_ball: normal map is DXT5nm (X in alpha) - moving X to red")
            a[..., 0] = a[..., 3]
        a[..., 2] = 255
        a[..., 3] = 255
    else:
        a[..., 3] = 255
    return Image.fromarray(a, "RGBA")


# ---------------------------------------------------------------- self test
def selftest(model_path, tex_path):
    """Rebuild the stock files through our writers and compare byte-for-byte."""
    ok = True
    chunks = read_rx3(model_path)
    rebuilt = []
    for cid, data in chunks:
        if cid == CID_NAMES:
            data = names_chunk(parse_names(data))
        rebuilt.append((cid, data))
    tmp = "/tmp/_selftest_model.rx3"
    out = write_rx3(tmp, rebuilt)
    same = out == open(model_path, "rb").read()
    print(f"selftest container/model: {'OK' if same else 'MISMATCH'}")
    ok &= same

    pos, uv, idx = read_model(model_path)
    # repack the stock vertex buffer with our packer
    vb = [d for c, d in chunks if c == CID_VERTS][0]
    _, n, stride, _ = struct.unpack("<4I", vb[:16])
    data = vb[16 : 16 + n * stride]
    nrm = read_attr(data, n, stride, 8, "3s10n")
    tan = read_attr(data, n, stride, 12, "3s10n")
    m = build_model(pos, nrm, tan, uv, idx)
    same = dict(m)[CID_VERTS] == vb and dict(m)[CID_INDICES] == [d for c, d in chunks if c == CID_INDICES][0]
    for cid in (CID_IDXTABLE, CID_VFORMAT, CID_NAMES, CID_TRAILER):
        same &= dict(m)[cid] == [d for c, d in chunks if c == cid][0]
    print(f"selftest model writer: {'OK' if same else 'MISMATCH'}")
    ok &= same

    tchunks = read_rx3(tex_path)
    levels_all = []
    for cid, data in tchunks:
        if cid != CID_TEXTURE:
            continue
        nmip = struct.unpack("<H", data[14:16])[0]
        p = 16
        levels = []
        for _ in range(nmip):
            pitch, rows, sz, _ = struct.unpack("<4I", data[p : p + 16])
            p += 16
            levels.append(np.frombuffer(data[p : p + sz], np.uint8).reshape(rows, pitch // 4, 4))
            p += sz
        levels_all.append(levels)
    t = build_textures(levels_all)
    out = write_rx3("/tmp/_selftest_tex.rx3", t)
    same = out == open(tex_path, "rb").read()
    print(f"selftest texture writer: {'OK' if same else 'MISMATCH'}")
    ok &= same
    return ok


# ---------------------------------------------------------------- main
def convert(model_rx3, color, normal, ball_id, out_dir, size=512, radius=STOCK_RADIUS):
    if model_rx3.lower().endswith((".glb", ".gltf")):
        pos, uv, idx, tex = read_glb(model_rx3)
        color = color or tex["color"]
        normal = normal or tex["normal"]
    else:
        pos, uv, idx = read_model(model_rx3)
    print(f"mobile_ball: source {len(pos)} verts, {len(idx) // 3} tris")
    pos, uv, idx = weld(pos, uv, idx)
    r = np.linalg.norm(pos, axis=1)
    centre = (pos.max(0) + pos.min(0)) / 2
    pos = pos - centre
    scale = radius / np.linalg.norm(pos, axis=1).mean() if radius else 1.0
    pos = pos * scale
    print(f"mobile_ball: welded to {len(pos)} verts, scale x{scale:.4f} (radius {r.mean():.2f} -> {radius})")
    idx = fix_winding(pos, idx)
    nrm = smooth_normals(pos, idx)
    tan = tangents(pos, uv, nrm, idx)

    os.makedirs(out_dir, exist_ok=True)
    mpath = os.path.join(out_dir, f"ball_{ball_id}.rx3")
    tpath = os.path.join(out_dir, f"ball_{ball_id}_textures.rx3")
    write_rx3(mpath, build_model(pos, nrm, tan, uv, idx))
    levels = [mip_chain(load_texture(color, size)), mip_chain(load_texture(normal, size, normal=True))]
    write_rx3(tpath, build_textures(levels))
    print(f"mobile_ball: wrote {mpath} ({os.path.getsize(mpath)} B), {tpath} ({os.path.getsize(tpath)} B)")
    return mpath, tpath


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--model-rx3", "--model", dest="model_rx3",
                    help="source ball: .glb (textures read from it) or a PC-format RX3")
    ap.add_argument("--color", help="colour texture (dds/png/jpg); optional for .glb")
    ap.add_argument("--normal", help="normal map (dds/png/jpg); omitted = flat")
    ap.add_argument("--ball-id", type=int, default=1)
    ap.add_argument("--out-dir", default="mobile_out")
    ap.add_argument("--size", type=int, default=512, help="texture size (stock mobile = 512)")
    ap.add_argument("--radius", type=float, default=STOCK_RADIUS, help="0 = keep source scale")
    ap.add_argument("--selftest", nargs=2, metavar=("STOCK_MODEL", "STOCK_TEXTURES"))
    a = ap.parse_args()
    if a.selftest:
        sys.exit(0 if selftest(*a.selftest) else 1)
    if not a.model_rx3:
        ap.error("--model is required")
    if not a.color and not a.model_rx3.lower().endswith((".glb", ".gltf")):
        ap.error("--color is required for RX3 input")
    if a.size & (a.size - 1):
        ap.error("--size must be a power of two")
    convert(a.model_rx3, a.color, a.normal, a.ball_id, a.out_dir, a.size, a.radius)


if __name__ == "__main__":
    main()
