# Patch for DeathGOD7's FIFA-3D-Importer-Exporter (fifa_tools) Blender addon.
#
# The addon's export path was decompiled from a Blender 2.7x-era tool and uses
# APIs that no longer exist in Blender 2.80+:
#   * Mesh.tessface_uv_textures   (removed in 2.80)
#   * Mesh.tessface_vertex_colors (removed in 2.80)
#   * Matrix * Vector multiplication (removed in Blender 4.0+; '@' also works in 2.9x-3.6)
#
# That makes fifa_main.convert_mesh_init() raise AttributeError / TypeError on
# every modern Blender, which is why the RX3 export crashed. This script rewrites
# convert_mesh_init() mode-1 (geometry pass) to the modern loop-based API.
#
# Usage: python patch_addon.py <path-to-fifa_tools>
# The patch is idempotent: re-running on a patched tree is a no-op.

import os
import sys

TAB3 = "\t\t\t"
TAB4 = "\t\t\t\t"
TAB5 = "\t\t\t\t\t"

OLD_BLOCK = [
    TAB3 + "for vert in range(len(f.vertices)):",
    TAB4 + "co = scale_mat * rot_x_mat * object_matrix_wrld * data.vertices[f.vertices[vert]].co",
    TAB4 + "norm = scale_mat * rot_x_mat * object_matrix_wrld * data.vertices[f.vertices[vert]].normal",
    TAB4 + "verts.append((co[0], co[1], co[2]))",
    TAB4 + "norms.append((norm[0], norm[1], norm[2]))",
    TAB4 + "for k in range(uvcount):",
    TAB5 + "u = eval('data.tessface_uv_textures[' + str(k) + '].data[' + str(f.index) + '].uv' + str(vert + 1) + '[0]')",
    TAB5 + "v = 1 - eval('data.tessface_uv_textures[' + str(k) + '].data[' + str(f.index) + '].uv' + str(vert + 1) + '[1]')",
    TAB5 + "eval('uvs_' + str(k) + '.append((round(u,8),round(v,8)))')",
    "",
    TAB4 + "for k in range(colcount):",
    TAB5 + "r = eval('data.tessface_vertex_colors[' + str(k) + '].data[' + str(f.index) + '].color' + str(vert + 1) + '[0]*1023')",
    TAB5 + "g = eval('data.tessface_vertex_colors[' + str(k) + '].data[' + str(f.index) + '].color' + str(vert + 1) + '[1]*1023')",
    TAB5 + "b = eval('data.tessface_vertex_colors[' + str(k) + '].data[' + str(f.index) + '].color' + str(vert + 1) + '[2]*1023')",
    TAB5 + "eval('col_' + str(k) + '.append((r,g,b))')",
]

NEW_BLOCK = [
    TAB3 + "for vert in range(len(f.vertices)):",
    TAB4 + "co = scale_mat @ rot_x_mat @ object_matrix_wrld @ data.vertices[f.vertices[vert]].co",
    TAB4 + "norm = (scale_mat @ rot_x_mat @ object_matrix_wrld @ data.vertices[f.vertices[vert]].normal).normalized()",
    TAB4 + "verts.append((co[0], co[1], co[2]))",
    TAB4 + "norms.append((norm[0], norm[1], norm[2]))",
    TAB4 + "for k in range(uvcount):",
    # Blender 2.80+ replacement: read UVs straight from the uv_layers loop data
    # using the loop_triangle's loop indices (tessface_uv_textures is gone).
    TAB5 + "loop_index = f.loops[vert]",
    TAB5 + "uv = data.uv_layers[k].data[loop_index].uv",
    TAB5 + "u = uv[0]",
    TAB5 + "v = 1 - uv[1]",
    TAB5 + "uvs_k = uvs_0 if k == 0 else (uvs_1 if k == 1 else uvs_2)",
    TAB5 + "uvs_k.append((round(u,8),round(v,8)))",
    "",
    TAB4 + "for k in range(colcount):",
    # Same idea for vertex colors (tessface_vertex_colors is gone).
    TAB5 + "loop_index = f.loops[vert]",
    TAB5 + "col = data.vertex_colors[k].data[loop_index].color",
    TAB5 + "r = col[0]*1023",
    TAB5 + "g = col[1]*1023",
    TAB5 + "b = col[2]*1023",
    TAB5 + "col_k = col_0 if k == 0 else (col_1 if k == 1 else col_2)",
    TAB5 + "col_k.append((r,g,b))",
]


def patch_convert_mesh_init(text):
    if "tessface_uv_textures" not in text:
        print("patch_addon: convert_mesh_init already patched (no tessface API found)")
        return text, False

    lines = text.split("\n")
    n_old = len(OLD_BLOCK)
    for i in range(len(lines)):
        if lines[i : i + n_old] == OLD_BLOCK:
            lines[i : i + n_old] = NEW_BLOCK
            print("patch_addon: patched convert_mesh_init mode-1 geometry loop")
            return "\n".join(lines), True

    raise SystemExit(
        "patch_addon: could not find the tessface eval block in convert_mesh_init. "
        "The upstream addon may have changed; update OLD_BLOCK."
    )


# ---------------------------------------------------------------------------
# Bug 2: names chunk (0x4C9E1392 / 1285267122) never writes texture names.
# The decompiled code builds the name bytes `s` and the length, but only the
# `else` branch ever writes them - so plain-string entries (the trophy-ball path)
# emit [id][length] followed by nothing. The game binds ball textures BY NAME,
# so those bytes are mandatory.
# ---------------------------------------------------------------------------

T4, T5, T6 = "\t\t\t\t", "\t\t\t\t\t", "\t\t\t\t\t\t"

OLD_NAMES = [
    T4 + "for j in range(len(self.texture_list)):",
    T5 + "self.data.write(struct.pack('<I', 2047566042))",
    T5 + "print(self.texture_list[j])",
    T5 + "if type(self.texture_list[j]) == type(''):",
    T6 + "s = bytes(self.texture_list[j], 'utf-8')",
    T6 + "self.data.write(struct.pack('<I', len(self.texture_list[j]) + 1))",
    T5 + "elif type(self.texture_list[j][0]) == type(''):",
    T6 + "s = bytes(self.texture_list[j][0], 'utf-8')",
    T6 + "self.data.write(struct.pack('<I', len(self.texture_list[j][0]) + 1))",
    T5 + "else:",
    T6 + "self.data.write(s)",
    T6 + "self.data.write(bytes('\\x00' ,encoding = 'utf-8')) ",
]

NEW_NAMES = [
    T4 + "for j in range(len(self.texture_list)):",
    T5 + "self.data.write(struct.pack('<I', 2047566042))",
    T5 + "print(self.texture_list[j])",
    T5 + "if type(self.texture_list[j]) == type(''):",
    T6 + "s = bytes(self.texture_list[j], 'utf-8')",
    T6 + "self.data.write(struct.pack('<I', len(self.texture_list[j]) + 1))",
    T6 + "self.data.write(s)",
    T6 + "self.data.write(bytes('\\x00' ,encoding = 'utf-8'))",
    T5 + "elif type(self.texture_list[j][0]) == type(''):",
    T6 + "s = bytes(self.texture_list[j][0], 'utf-8')",
    T6 + "self.data.write(struct.pack('<I', len(self.texture_list[j][0]) + 1))",
    T6 + "self.data.write(s)",
    T6 + "self.data.write(bytes('\\x00' ,encoding = 'utf-8'))",
    T5 + "else:",
    T6 + "self.data.write(s)",
    T6 + "self.data.write(bytes('\\x00' ,encoding = 'utf-8')) ",
]


def patch_names_chunk(text):
    if "s = bytes(self.texture_list[j][0], 'utf-8')" not in text:
        print("patch_addon: names chunk already patched")
        return text, False

    lines = text.split("\n")
    n_old = len(OLD_NAMES)
    for i in range(len(lines)):
        if lines[i : i + n_old] == OLD_NAMES:
            lines[i : i + n_old] = NEW_NAMES
            print("patch_addon: patched texture-name writing in names chunk")
            return "\n".join(lines), True

    raise SystemExit(
        "patch_addon: could not find the names-chunk texture write block. "
        "The upstream addon may have changed; update OLD_NAMES."
    )


def main():
    if len(sys.argv) != 2:
        raise SystemExit("usage: patch_addon.py <path-to-fifa_tools-dir>")
    addon_dir = sys.argv[1]
    target = os.path.join(addon_dir, "scripts", "fifa3D_main.py")
    if not os.path.isfile(target):
        raise SystemExit(f"patch_addon: missing {target}")

    with open(target, "r", encoding="utf-8", newline="") as fh:
        text = fh.read()

    # normalize CRLF (repo has .gitattributes eol settings)
    text = text.replace("\r\n", "\n")
    patched, changed = patch_convert_mesh_init(text)
    patched, changed2 = patch_names_chunk(patched)

    if changed or changed2:
        with open(target, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(patched)
        print(f"patch_addon: wrote {target}")

    # sanity check: no remaining tessface API usages anywhere in scripts
    scripts_dir = os.path.join(addon_dir, "scripts")
    leftovers = []
    for name in os.listdir(scripts_dir):
        if not name.endswith(".py"):
            continue
        with open(os.path.join(scripts_dir, name), "r", encoding="utf-8", errors="ignore") as fh:
            body = fh.read()
        if "tessface_uv_textures" in body or "tessface_vertex_colors" in body:
            leftovers.append(name)
    if leftovers:
        print(f"patch_addon: WARNING tessface API still referenced in: {leftovers}")
    else:
        print("patch_addon: no tessface API references remain in export path")


if __name__ == "__main__":
    main()
