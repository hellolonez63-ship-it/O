# convert_ball.py - Blender headless driver: OBJ/GLB model + textures -> FIFA 16 mobile ball RX3.
#
# Why this exists: the FIFA-3D-Importer-Exporter addon's *operators* cannot run on
# Blender 3.6+ (they use removed APIs: material.texture_slots, material.use_transparency,
# Mesh.tessface_*) and its package __init__ crashes on a fresh machine (it pip-installs
# an empty wheel through a Linux-style python path). This driver bypasses the operator
# layer and the .NET/pythonnet layer entirely: it drives the addon's pure-python RX3
# writer (fifa_tools.scripts.fifa3D_main) directly with Blender-3.x-correct mesh data.
#
# Output (FIFA 16 mobile legacy RX3 ball):
#   trophy-ball_<id>.rx3            model geometry
#   trophy-ball_<id>_textures.rx3   DXT1/DXT5 texture data + names
#   ball_<id>.rx3                   copies with the in-game naming
#   ball_<id>_textures.rx3
#
# Run inside Blender:
#   blender --background --python convert_ball.py -- --model ball.obj --ball-id 951 \
#           --out-dir work_output/ --texture ball951_c_bsm_alp=path/to/x.dds ...

import argparse
import os
import platform
import shutil
import struct
import sys
import types

import bpy

# ---------------------------------------------------------------------------
# fifa_tools shim
# ---------------------------------------------------------------------------


class _NullLogger:
    def writeLog(self, *args, **kwargs):
        pass


def install_fifa_tools_shim(addon_dir):
    """Expose the addon's pure-python modules without executing its __init__.py.

    The real fifa_tools/__init__.py would try to pip-install pythonnet wheels and
    create config dirs - all of which is unnecessary for the RX3 *export* path and
    is exactly what crashed the old workflow. We stub the package namespace instead
    and let the real submodules (scripts.fifa3D_main etc.) import normally.
    """
    existing = sys.modules.get("fifa_tools")
    if existing is not None and getattr(existing, "__fifa_shim__", False):
        return existing

    addon_dir = os.path.abspath(addon_dir)
    if not os.path.isdir(os.path.join(addon_dir, "scripts")):
        raise SystemExit(f"convert_ball: addon scripts dir not found under {addon_dir}")

    stub = types.ModuleType("fifa_tools")
    stub.__fifa_shim__ = True
    stub.__path__ = [addon_dir]
    stub.addon_dir = addon_dir
    stub.bl_info = {
        "name": "FIFA 3D IMPORTER/EXPORTER (shim)",
        "version": (0, 70, "alpha"),
        "blender": (2, 80, 0),
    }
    maindir = os.path.expanduser("~" + chr(92) + "Documents" + chr(92) + "SE7EN" + chr(92) + "FIFA 3D")
    stub.maindir = maindir
    stub.logdir = maindir + chr(92) + "Logs"
    stub.texdir = maindir + chr(92) + "Textures"
    stub.libsdir = maindir + chr(92) + "Libs"
    stub.addonLoc = bpy.utils.user_resource("SCRIPTS", path="addons")
    stub.pythonVer = platform.python_version()
    stub.pythonArc = platform.architecture()[0]
    stub.version_text = "v0.70.alpha"
    stub.globalLogFile = _NullLogger()

    for d in (stub.maindir, stub.logdir, stub.texdir, stub.libsdir):
        try:
            os.makedirs(d, exist_ok=True)
        except OSError:
            pass

    sys.modules["fifa_tools"] = stub
    return stub


# ---------------------------------------------------------------------------
# scene registration the RX3 writer expects (normally done by fifa3D_layout)
# ---------------------------------------------------------------------------


def register_scene_props():
    if not hasattr(bpy.types.Scene, "export_path"):
        bpy.types.Scene.export_path = bpy.props.StringProperty(subtype="DIR_PATH")
    if not hasattr(bpy.types.Scene, "stadium_export_flag"):
        bpy.types.Scene.stadium_export_flag = bpy.props.BoolProperty()
    if not hasattr(bpy.types.Scene, "face_edit_head_flag"):
        bpy.types.Scene.face_edit_head_flag = bpy.props.BoolProperty()
    if not hasattr(bpy.types.Scene, "trophy_export_flag"):
        bpy.types.Scene.trophy_export_flag = bpy.props.BoolProperty()


# ---------------------------------------------------------------------------
# model import + prep
# ---------------------------------------------------------------------------


def import_model(filepath):
    ext = os.path.splitext(filepath)[1].lower()
    if ext in (".glb", ".gltf"):
        res = bpy.ops.import_scene.gltf(filepath=filepath)
        if res != {"FINISHED"}:
            raise SystemExit(f"convert_ball: glTF import failed: {res}")
        return
    if ext == ".obj":
        # Blender 3.6: python importer `import_scene.obj`; Blender 4.x: C++ `wm.obj_import`
        # (4.x keeps a compatibility alias, but try both to be safe).
        try:
            res = bpy.ops.import_scene.obj(filepath=filepath)
            if res == {"FINISHED"}:
                return
        except (AttributeError, RuntimeError):
            pass
        res = bpy.ops.wm.obj_import(filepath=filepath)
        if res != {"FINISHED"}:
            raise SystemExit(f"convert_ball: OBJ import failed: {res}")
        return
    raise SystemExit(f"convert_ball: unsupported model format {ext}")


def ensure_normals_color_layer(ob):
    """RX3 vertex chunks pack normals from the FIRST vertex-color layer (10-bit).

    The addon's importer stores normals in a 'col_normal' color layer on import and
    convert_mesh_to_bytes() reads entry.colors[0] for the 'n0:3s10n' descriptor.
    Without a color layer the exported ball has no normals at all, so we build one
    from the (smooth-shaded) vertex normals.
    """
    me = ob.data
    if len(me.uv_layers) == 0:
        raise SystemExit(f"convert_ball: mesh '{ob.name}' has no UV layer - cannot export RX3")
    if len(me.vertex_colors) == 0:
        me.vertex_colors.new(name="col_normal")
    me.update()
    color_data = me.vertex_colors[0].data
    # MeshLoopColor.color is 3-float RGB in Blender 2.8x-3.6 but 4-float RGBA in 4.x
    ncomp = len(color_data[0].color)
    for poly in me.polygons:
        for li in poly.loop_indices:
            n = me.vertices[me.loops[li].vertex_index].normal
            color_data[li].color = (n.x * 0.5 + 0.5, n.y * 0.5 + 0.5, n.z * 0.5 + 0.5, 1.0)[:ncomp]
    me.update()


def prepare_meshes(file_id):
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not meshes:
        raise SystemExit("convert_ball: no mesh objects found after import")
    for idx, ob in enumerate(meshes):
        low = ob.name.lower()
        if "ball" not in low and "trophy" not in low:
            ob.name = f"ball_{file_id}_{idx}"
        # smooth shading - a ball should never export faceted normals
        ob.data.polygons.foreach_set("use_smooth", [True] * len(ob.data.polygons))
        ob.data.update()
        ensure_normals_color_layer(ob)
    return meshes


# ---------------------------------------------------------------------------
# GLB texture extraction
# ---------------------------------------------------------------------------


def _save_blender_image(img, out_path):
    if img.packed_file is not None:
        img.filepath_raw = out_path
        img.file_format = "PNG"
        img.save()
        return out_path
    src = bpy.path.abspath(img.filepath)
    if os.path.isfile(src):
        shutil.copy2(src, out_path)
        return out_path
    # image lives only in memory (generated buffer)
    w, h = img.size
    import numpy as np

    arr = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(arr)
    arr = (np.clip(arr, 0, 1) * 255).astype("uint8").reshape(h, w, 4)[::-1]
    from PIL import Image

    Image.fromarray(arr, "RGBA").save(out_path)
    return out_path


def _classify_image(node, mat):
    """Guess the FIFA texture role of an image node: diffuse/normal/spec."""
    name = (node.image.name or "").lower()
    if any(k in name for k in ("bsm", "_alp", "diffuse", "_c_", "basecolor", "base_color")):
        return "bsm_alp"
    if any(k in name for k in ("nrm", "normal", "_n_")):
        return "n_nrm"
    if any(k in name for k in ("srm", "spec", "rough", "metal", "_s_")):
        return "srm"
    # fall back to where the node feeds
    for out in node.outputs:
        for link in mat.node_tree.links:
            if link.from_node == node and link.to_node != node:
                sock = link.to_socket.name.lower()
                if "normal" in sock:
                    return "n_nrm"
                if any(k in sock for k in ("base color", "diffuse", "albedo")):
                    return "bsm_alp"
                if any(k in sock for k in ("specular", "roughness", "metallic")):
                    return "srm"
    return None


def extract_gltf_textures(meshes, file_id, work_dir, max_dim):
    """Pull diffuse/normal/spec textures out of the imported glTF materials,
    convert them to mipmapped DXT DDS, and return [(tex_name, dds_path)]."""
    from PIL import Image

    # dds_tools.py lives next to this script; Blender's --python doesn't add it to sys.path
    script_dir = os.path.dirname(os.path.abspath(__file__))
    if script_dir not in sys.path:
        sys.path.insert(0, script_dir)
    import dds_tools

    found = {}
    for ob in meshes:
        for slot in ob.material_slots:
            mat = slot.material
            if not mat or not mat.use_nodes:
                continue
            for node in mat.node_tree.nodes:
                if node.type == "TEX_IMAGE" and node.image is not None:
                    role = _classify_image(node, mat)
                    if role and role not in found:
                        found[role] = node.image
    if not found:
        raise SystemExit("convert_ball: no image textures found in glTF materials")

    out = []
    role_fmt = {"bsm_alp": "DXT5", "n_nrm": "DXT1", "srm": "DXT1"}
    role_suffix = {"bsm_alp": "_c_bsm_alp", "n_nrm": "_n_nrm", "srm": "_s_srm"}
    for role, fmt in role_fmt.items():
        img = found.get(role)
        if img is None:
            continue
        png_path = os.path.join(work_dir, f"ball{file_id}{role_suffix[role]}.png")
        _save_blender_image(img, png_path)
        dds_path = os.path.join(work_dir, f"ball{file_id}{role_suffix[role]}.dds")
        dds_tools.write_dds(Image.open(png_path), dds_path, fmt, max_dim)
        out.append((f"ball{file_id}{role_suffix[role]}", dds_path))
    if not out:
        raise SystemExit("convert_ball: texture extraction produced nothing")
    return out


# ---------------------------------------------------------------------------
# RX3 export (bypasses the broken operators, uses fifa_main directly)
# ---------------------------------------------------------------------------


class Rx3ModelEntry:
    """Mirrors fifa3D_operators.fifa_3d_model (which lives behind a .NET import)."""

    def __init__(self):
        self.diffuseId = 0
        self.name = ""
        self.colorList = []
        self.boundBox = ()
        self.meshDescr = ""
        self.meshDescrShort = ""
        self.chunkLength = 0
        self.vertsCount = 0
        self.verts = []
        self.uvLayerCount = 0
        self.uvs = []
        self.indicesCount = 0
        self.indices = []
        self.colors = []
        self.normals = []
        self.material = 0


def dds_info(path):
    with open(path, "rb") as fh:
        head = fh.read(128)
    if head[:4] != b"DDS ":
        raise SystemExit(f"convert_ball: {path} is not a DDS file")
    w = int.from_bytes(head[16:20], "little")
    h = int.from_bytes(head[12:16], "little")
    mips = int.from_bytes(head[28:30], "little")
    fourcc = head[84:88]
    return w, h, mips, fourcc


def export_model_rx3(fifa_main, meshes, file_id, out_dir, texture_names):
    rx3 = fifa_main.fifa_rx3(out_dir + f"trophy-ball_{file_id}.rx3", 1)
    for ob in meshes:
        entry = Rx3ModelEntry()
        entry.name = ob.name
        entry.colorList, entry.boundBox, entry.meshDescr, entry.meshDescrShort, entry.chunkLength = (
            fifa_main.convert_mesh_init(ob, 0)
        )
        (
            entry.vertsCount,
            entry.verts,
            entry.uvLayerCount,
            entry.uvs,
            entry.indicesCount,
            entry.indices,
            entry.colors,
            entry.normals,
        ) = fifa_main.convert_mesh_init(ob, 1)
        rx3.object_list.append(entry)
        print(f"convert_ball: mesh '{ob.name}' -> verts={entry.vertsCount} tris={entry.indicesCount // 3} chunk={entry.chunkLength}B")

    # texture names go into the names chunk (the game binds textures by name)
    rx3.texture_list = list(texture_names)
    rx3.write_offsets(0)
    rx3.write_offsets(1)
    rx3.write_offsets_to_file()
    rx3.write_offset_data_to_file("fifa_tools" + chr(92))
    rx3.data.seek(rx3.offset_list[-1][1])
    rx3.data.seek(rx3.offset_list[-1][2], 1)
    rx3.data.write(bytes(fifa_main.sig, "utf-8"))
    rx3.data.close()
    print(f"convert_ball: wrote {out_dir}trophy-ball_{file_id}.rx3")


def export_textures_rx3(fifa_main, texture_entries, file_id, out_dir):
    """texture_entries: [(tex_name, dds_path)]"""
    textures_list = []
    for name, dds_path in texture_entries:
        w, h, mips, fourcc = dds_info(dds_path)
        if fourcc not in (b"DXT1", b"DXT5"):
            raise SystemExit(
                f"convert_ball: texture '{name}' ({dds_path}) must be a compressed DXT1/DXT5 DDS "
                f"with mipmaps (found fourcc={fourcc!r}, {w}x{h}, {mips} mips)"
            )
        if mips < 2:
            print(f"convert_ball: WARNING texture '{name}' has only {mips} mip level(s)")
        textures_list.append([name, os.path.abspath(dds_path), fourcc == b"DXT5", 0, 0, 0, 0, "", max(w, h)])

    status = fifa_main.write_textures_to_file(textures_list, "trophy-ball_", file_id)
    if status != "success":
        raise SystemExit(f"convert_ball: texture RX3 export failed: {status}")
    print(f"convert_ball: wrote {out_dir}trophy-ball_{file_id}_textures.rx3")


def verify_rx3(path, expect_textures=None):
    """Structural self-check: walk the offset table and chunk headers."""
    with open(path, "rb") as fh:
        d = fh.read()
    magic, _, total, count = struct.unpack("<4I", d[:16])
    if magic != 1815304274:
        raise SystemExit(f"verify_rx3: {path} bad magic {magic}")
    p = 16
    entries = []
    for _ in range(count):
        cid, off, size, zero = struct.unpack("<4I", d[p : p + 16])
        p += 16
        if zero != 0:
            raise SystemExit(f"verify_rx3: {path} reserved dword not zero")
        entries.append((cid, off, size))
    expected = 16 + count * 16
    for cid, off, size in entries:
        if off != expected:
            raise SystemExit(f"verify_rx3: {path} chunk {cid} at {off}, expected {expected}")
        expected = off + size
    if expected != total:
        raise SystemExit(f"verify_rx3: {path} chunks end at {expected}, header says {total}")
    if len(d) <= total:
        raise SystemExit(f"verify_rx3: {path} missing trailing signature")
    names_seen = []
    for cid, off, size in entries:
        if cid == 1285267122:
            cnt = struct.unpack("<I", d[off + 4 : off + 8])[0]
            p2 = off + 16
            for _ in range(cnt):
                _, nl = struct.unpack("<2I", d[p2 : p2 + 8])
                p2 += 8
                names_seen.append(d[p2 : p2 + nl - 1].decode("utf-8", "replace"))
                p2 += nl
    if expect_textures is not None:
        tex_in_file = [n for n in names_seen if n.startswith("ball") and ("bsm" in n or "nrm" in n or "srm" in n or n.count("_") >= 1)]
        if not tex_in_file:
            # model files carry object + texture names; textures file carries texture names only
            if count > 2 and not names_seen:
                raise SystemExit(f"verify_rx3: {path} names chunk empty")
    print(f"verify_rx3: {os.path.basename(path)} OK ({count} chunks, {len(d)} bytes, names={names_seen})")


def main():
    if "--" in sys.argv:
        argv = sys.argv[sys.argv.index("--") + 1 :]
    else:
        argv = sys.argv[1:]

    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True, help="path to .obj / .glb / .gltf")
    ap.add_argument("--ball-id", type=int, required=True)
    ap.add_argument("--out-dir", required=True, help="output directory (trailing slash added)")
    ap.add_argument("--addon-dir", required=True, help="path to the fifa_tools addon dir")
    ap.add_argument("--texture", action="append", default=[], metavar="NAME=DDS_PATH",
                    help="explicit DDS texture (repeatable); order matters")
    ap.add_argument("--textures-from-gltf", action="store_true",
                    help="extract diffuse/normal/spec textures from the glTF materials")
    ap.add_argument("--max-dim", type=int, default=1024)
    args = ap.parse_args(argv)

    out_dir = os.path.abspath(args.out_dir) + os.sep
    os.makedirs(out_dir, exist_ok=True)
    work_dir = os.path.abspath(os.path.join(out_dir, "..", "work_input"))
    if not os.path.isdir(work_dir):
        work_dir = out_dir

    # Blender + addon setup
    bpy.ops.wm.read_factory_settings(use_empty=True)
    register_scene_props()
    scn = bpy.context.scene
    scn.export_path = out_dir
    scn.stadium_export_flag = False
    scn.face_edit_head_flag = False

    install_fifa_tools_shim(args.addon_dir)
    import fifa_tools.scripts.fifa3D_main as fifa_main  # noqa: E402

    # model
    import_model(args.model)
    meshes = prepare_meshes(args.ball_id)
    print(f"convert_ball: {len(meshes)} mesh(es) prepared")

    # textures
    texture_entries = []
    for spec in args.texture:
        name, _, path = spec.partition("=")
        if not name or not path or not os.path.isfile(path):
            raise SystemExit(f"convert_ball: bad --texture spec {spec!r}")
        texture_entries.append((name, path))
    if args.textures_from_gltf:
        gltf_tex = extract_gltf_textures(meshes, args.ball_id, work_dir, args.max_dim)
        have = {n for n, _ in texture_entries}
        for name, path in gltf_tex:
            if name not in have:
                texture_entries.append((name, path))
    if not texture_entries:
        raise SystemExit("convert_ball: no textures given (use --texture or --textures-from-gltf)")
    # diffuse must come first in the names chunk (bsm_alp), then normal, then spec
    def tex_order(item):
        name = item[0].lower()
        if "bsm" in name:
            return 0
        if "nrm" in name:
            return 1
        return 2

    texture_entries.sort(key=tex_order)

    export_model_rx3(fifa_main, meshes, args.ball_id, out_dir, [name for name, _ in texture_entries])
    export_textures_rx3(fifa_main, texture_entries, args.ball_id, out_dir)

    # self-check both files so a bad export fails the run instead of shipping garbage
    verify_rx3(os.path.join(out_dir, f"trophy-ball_{args.ball_id}.rx3"))
    verify_rx3(os.path.join(out_dir, f"trophy-ball__{args.ball_id}_textures.rx3"))

    # canonical in-game file names
    # (the addon's write_textures_to_file() joins 'trophy-ball_' + '_<id>' and
    # produces a double underscore in the textures file name - handle both.)
    for candidates, dst_name in (
        ([f"trophy-ball_{args.ball_id}.rx3"], f"ball_{args.ball_id}.rx3"),
        (
            [f"trophy-ball__{args.ball_id}_textures.rx3", f"trophy-ball_{args.ball_id}_textures.rx3"],
            f"ball_{args.ball_id}_textures.rx3",
        ),
    ):
        src = next((c for c in candidates if os.path.isfile(os.path.join(out_dir, c))), None)
        if src is None:
            raise SystemExit(f"convert_ball: expected output {candidates} not found in {out_dir}")
        dst = os.path.join(out_dir, dst_name)
        shutil.copy2(os.path.join(out_dir, src), dst)
        print(f"convert_ball: copied {src} -> {dst}")

    print("convert_ball: DONE - files in " + out_dir)
    for f in sorted(os.listdir(out_dir)):
        print("  ", f, os.path.getsize(os.path.join(out_dir, f)))


if __name__ == "__main__":
    main()
