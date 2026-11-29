# FIFA 16 Mobile — Ball RX3 Builder

GitHub Actions pipeline that converts a ball model (`.obj` or `.glb`) plus its
textures into the FIFA 16 (mobile/legacy) RX3 format:

- `ball_<id>.rx3` — ball geometry
- `ball_<id>_textures.rx3` — DXT-compressed texture data (bound by texture name)

Run it from the **Actions** tab → *Build FIFA 16 RX3 (Windows)* → *Run workflow*.
Defaults reproduce the trionda/mexico test ball (`ball_951`). To convert one of the
`.glb` balls in the Drive folder, paste its share URL into `model_url` and set
`textures_from_gltf = true` — textures are pulled out of the glTF materials
automatically (diffuse → `_c_bsm_alp` DXT5, normal → `_n_nrm` DXT1, spec → `_s_srm` DXT1).

## Why the old workflow failed

The pipeline drives [DeathGOD7's FIFA-3D-Importer-Exporter](https://github.com/DeathGOD7/FIFA-3D-Importer-Exporter)
Blender addon, which was **decompiled from a Blender 2.7x-era tool**. Every failure in
the previous workflow traces back to running its operator layer on a modern Blender
and a fresh machine:

| # | Problem | Fix |
|---|---------|-----|
| 1 | `import fifa_tools` crashed on fresh runners: the addon's `__init__.py` tried to pip-install an empty pythonnet wheel through a Linux-style `python.exe` path (`sys.prefix\bin\python.exe`), raising `FileNotFoundError` | `convert_ball.py` installs a **shim** package in its place — the RX3 export path is pure Python and never needs pythonnet/.NET |
| 2 | `convert_mesh_init()` used `Mesh.tessface_uv_textures` / `tessface_vertex_colors`, removed in Blender 2.80 → `AttributeError` on any mesh with UVs | `patch_addon.py` rewrites the geometry loop to the modern `loop_triangles` / `uv_layers` / `vertex_colors` API |
| 3 | `Matrix * Vector` multiplication removed in Blender 4.x | same patch switches to `@` (works in 2.9x–4.x) |
| 4 | The exporter required old-style material texture slots (`material.texture_slots`, `use_transparency`) → `AttributeError` or empty texture lists on 2.8+ node materials | driver builds the texture list directly from the DDS files, no material bookkeeping needed |
| 5 | `bpy.ops.mesh.fifa_export` / `mesh.texture_export` are invoke-only operators with no `execute()` — not callable reliably from background Blender | driver calls the addon's `fifa_rx3` writer classes directly |
| 6 | The hand-built DDS was uncompressed A8R8G8B8 **without mipmaps**; the RX3 writer assumes DXT1/DXT5 and mislabels/truncates it | textures must be DXT1/DXT5 with a mip chain; `dds_tools.py` encodes PNGs to proper mipmapped DXT (the Drive `.dds` files are already correct and used as-is) |
| 7 | Decompiled names-chunk writer never wrote texture *name bytes* (builds the string, then skips the write) → textures can't bind in game | `patch_addon.py` fixes the write |
| 8 | Texture file naming quirk: `write_textures_to_file('trophy-ball_', id)` produces a double underscore (`trophy-ball__951_textures.rx3`) | driver handles both spellings and copies everything to canonical `ball_<id>*` names |

## Repo layout

```
fifa16_rx3/
  patch_addon.py    # surgical fixes for the decompiled addon (idempotent, pinned addon commit)
  convert_ball.py   # Blender headless driver: OBJ/GLB + DDS -> ball_<id>.rx3 (+ _textures.rx3)
  dds_tools.py      # pure-python DXT1/DXT5 DDS encoder with mipmaps (for PNG/glTF textures)
.github/workflows/build-rx3.yml
```

## Local run (any OS with the `bpy` wheel)

```bash
git clone --depth 1 https://github.com/DeathGOD7/FIFA-3D-Importer-Exporter.git addon_repo
python fifa16_rx3/patch_addon.py addon_repo/fifa_tools

python fifa16_rx3/convert_ball.py -- \
  --model model.obj --ball-id 951 --out-dir out/ --addon-dir addon_repo/fifa_tools \
  --texture "ball951_c_bsm_alp=textures/ball951_c_bsm_alp.dds" \
  --texture "ball951_n_nrm=textures/ball951_n_nrm.dds" \
  --texture "ball951_s_srm=textures/ball951_s_srm.dds"
```

For `.glb` inputs add `--textures-from-gltf` instead of `--texture` flags.

## Texture requirements

- Square, power-of-two (1024×1024 recommended), DXT1/DXT5 with a full mipmap chain.
- Names follow the FIFA convention: `ball<id>_c_bsm_alp` (diffuse+alpha),
  `ball<id>_n_nrm` (normal), `ball<id>_s_srm` (specular) — the game binds them by name.
- PNG inputs are converted automatically in the workflow (diffuse → DXT5, masks → DXT1).

## Phone version (FIFA 16 mobile / Android FIFA 14 engine)

The Android engine can't read DXT textures (the ball shows up plain white and shiny).
`fifa16_rx3/mobile_ball.py` rewrites a ball into the stock mobile layout, which was
reverse-engineered from a working DATA 2023 ball:

* model: `4f16` positions, `3s10n` normal + tangent, `2f16` UV, material `ball_.FxRenderableSimple`
* textures: 2 × 512² uncompressed RGBA8 (`ball_cm`, `ball_nm.Raster`), full mip chain

```
python fifa16_rx3/mobile_ball.py --model-rx3 ball_951.rx3 --color c.dds --normal n.dds --ball-id 1 --out-dir out/
python fifa16_rx3/mobile_ball.py --selftest stock_ball_1.rx3 stock_ball_1_textures.rx3   # byte-exact round trip
```

The workflow runs this automatically and puts the phone files in `work_output/mobile/`.
Install: `Android/data/com.ea.gp.fifaworld/data/sceneassets/ball/`. The team ball IDs come
from `data/db/fifa_ng_db.db`, so the mod's DATA needs a `db` folder.

## RX3 Ball Studio Website (`web/`) — Cloudflare Pages

The `web/` app is a 100% client-side TypeScript + Three.js studio porting
`fifa16_rx3/mobile_ball.py` and `fifa16_rx3/slot_finder.py` directly to the browser
(byte-for-byte verified against `mobile_ball.py --selftest`):

- **Convert Anything → FIFA 16 Mobile `.rx3`**: `.glb`, `.gltf`, `.obj` (+ `.mtl`),
  `.fbx`, `.stl`, `.ply`, `.dae`, `.3ds`, PC `.rx3`, or texture-only (`.png`, `.jpg`,
  `.webp`, `.dds`, `.tga`, `*_textures.rx3` on a built-in UV sphere)
- **3D Viewer & RX3 Binary Inspector**: inspect `.rx3` + `_textures.rx3` chunks,
  vertex formats, outward winding, mipmap chains, PNG texture extraction, plus all
  9 3D model extensions with PBR / Wireframe / Normals / UV views
- **Slot Finder Pack Generator**: generate numbered `ball_0.rx3`–`ball_N.rx3` ZIP packs

### Local dev
```bash
cd web && npm install && npm run dev
```

### Deploy to Cloudflare Pages
- **GitHub integration (recommended)**: Connect this repo in Cloudflare Pages with
  - **Root directory**: `web`
  - **Build command**: `npm run build`
  - **Build output directory**: `dist`
- **Wrangler CLI**:
  ```bash
  cd web && npm run deploy:cf
  ```

