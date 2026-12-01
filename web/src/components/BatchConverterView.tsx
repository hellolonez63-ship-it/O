import React, { useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Hash,
  Layers,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { convertToMobileRx3, triggerDownload } from '../engine/converter';
import { generateUvSphere } from '../engine/geometry';
import {
  ALL_ACCEPT_ATTR,
  decodeImageFile,
  expandDroppedFiles,
  getExtension,
  loadAnyModelFile,
  loadRx3TextureArchive,
  MODEL_EXTENSIONS,
  TEXTURE_EXTENSIONS,
} from '../engine/importers';
import { isRx3TexturesFile, STOCK_RADIUS } from '../engine/rx3';
import { generateNormalFromColor, rgbaToDataUrl } from '../engine/textures';
import type { MeshData, RgbaImage, TextureSize } from '../engine/types';
import { Viewport3D, type ViewportMeshInput } from './Viewport3D';

interface BatchBallItem {
  uid: string;
  ballId: number;
  label: string;
  mesh: MeshData;
  color: RgbaImage | null;
  normal: RgbaImage | null;
  thumbUrl: string;
  status: 'ready' | 'building' | 'done' | 'error';
  errorMsg?: string;
  outputBytes?: number;
}

function stemOf(filename: string): string {
  return filename
    .replace(/\.[^.]+$/, '')
    .replace(/(_textures|_texture|_c_bsm_alp|_n_nrm|_s_srm|_color|_colour|_diffuse|_albedo|_normal|_nrm|_nm|_cm)$/i, '')
    .toLowerCase();
}

function inferBallId(filename: string, fallback: number): number {
  const m = filename.match(/(?:ball[_-]?|slot[_-]?)(\d+)/i) || filename.match(/(\d+)/);
  if (m) {
    const n = parseInt(m[1], 10);
    if (!Number.isNaN(n) && n >= 0 && n <= 99999) return n;
  }
  return fallback;
}

function isNormalFilename(name: string): boolean {
  const low = name.toLowerCase();
  return (
    low.includes('_n_') ||
    low.includes('_nm') ||
    low.includes('nrm') ||
    low.includes('normal') ||
    low.includes('bump')
  );
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export const BatchConverterView: React.FC = () => {
  const [items, setItems] = useState<BatchBallItem[]>([]);
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [startId, setStartId] = useState(1);
  const [textureSize, setTextureSize] = useState<TextureSize>(512);
  const [autoNormalMissing, setAutoNormalMissing] = useState(true);
  const [normalStrength, setNormalStrength] = useState(2.4);
  const [flipV, setFlipV] = useState(false);
  const [includeFolderPath, setIncludeFolderPath] = useState(true);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [building, setBuilding] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const selectedItem = useMemo(
    () => items.find((it) => it.uid === selectedUid) ?? items[0] ?? null,
    [items, selectedUid],
  );

  const previewMesh = useMemo<ViewportMeshInput | null>(() => {
    if (!selectedItem) return null;
    return {
      positions: selectedItem.mesh.positions,
      uvs: selectedItem.mesh.uvs,
      indices: selectedItem.mesh.indices,
      normals: selectedItem.mesh.normals,
      label: `ball_${selectedItem.ballId}.rx3`,
      formatBadge: selectedItem.mesh.sourceFormat,
    };
  }, [selectedItem]);

  const previewNormal = useMemo<RgbaImage | null>(() => {
    if (!selectedItem) return null;
    if (selectedItem.normal) return selectedItem.normal;
    if (autoNormalMissing && selectedItem.color) {
      return generateNormalFromColor(selectedItem.color, { strength: normalStrength, smoothPasses: 1 });
    }
    return null;
  }, [selectedItem, autoNormalMissing, normalStrength]);

  const handleAddFiles = async (rawFiles: File[]) => {
    if (rawFiles.length === 0) return;
    setLoadingFiles(true);
    setError(null);
    try {
      const { files, companionMap } = await expandDroppedFiles(rawFiles);
      // Group dropped/unpacked files into models, rx3 textures, mtl, and image textures
      const modelFiles: File[] = [];
      const rx3TexMap = new Map<string, File>();
      const mtlMap = new Map<string, File>();
      const colorImages: File[] = [];
      const normalImages = new Map<string, File>();

      for (const f of files) {
        const ext = getExtension(f.name);
        if (ext === '.mtl') {
          mtlMap.set(stemOf(f.name), f);
        } else if (ext === '.bin') {
          continue;
        } else if (ext === '.rx3') {
          const head = new Uint8Array(await f.slice(0, Math.min(f.size, 65536)).arrayBuffer());
          if (f.name.toLowerCase().includes('_texture') || isRx3TexturesFile(head)) {
            rx3TexMap.set(stemOf(f.name), f);
          } else {
            modelFiles.push(f);
          }
        } else if ((MODEL_EXTENSIONS as readonly string[]).includes(ext)) {
          modelFiles.push(f);
        } else if ((TEXTURE_EXTENSIONS as readonly string[]).includes(ext)) {
          if (isNormalFilename(f.name)) {
            normalImages.set(stemOf(f.name), f);
          } else {
            colorImages.push(f);
          }
        }
      }

      const colorByStem = new Map<string, File>();
      for (const cf of colorImages) {
        colorByStem.set(stemOf(cf.name), cf);
      }

      const usedColorFiles = new Set<File>();
      const created: BatchBallItem[] = [];
      let nextId = items.length > 0 ? Math.max(...items.map((x) => x.ballId)) + 1 : startId;

      // 1. Process all 3D models (pairing with matching stem textures if dropped together)
      for (const mf of modelFiles) {
        const stem = stemOf(mf.name);
        const bundle = await loadAnyModelFile(mf, mtlMap.get(stem), companionMap);
        let col: RgbaImage | null = bundle.mesh.extractedColor ?? null;
        let nrm: RgbaImage | null = bundle.mesh.extractedNormal ?? null;

        const rx3TexFile = rx3TexMap.get(stem);
        if (rx3TexFile) {
          const parsedTex = await loadRx3TextureArchive(rx3TexFile);
          if (parsedTex.color) col = parsedTex.color;
          if (parsedTex.normal) nrm = parsedTex.normal;
        }
        const matchedColor = colorByStem.get(stem);
        if (matchedColor) {
          col = await decodeImageFile(matchedColor);
          usedColorFiles.add(matchedColor);
        }
        const matchedNormal = normalImages.get(stem);
        if (matchedNormal) {
          nrm = await decodeImageFile(matchedNormal);
        }

        const ballId = inferBallId(mf.name, nextId);
        nextId = Math.max(nextId + 1, ballId + 1);

        created.push({
          uid: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          ballId,
          label: mf.name,
          mesh: bundle.mesh,
          color: col,
          normal: nrm,
          thumbUrl: col ? rgbaToDataUrl(col) : '',
          status: col ? 'ready' : 'error',
          errorMsg: col ? undefined : 'Missing color texture (pair with a PNG/DDS of same name)',
        });
      }

      // 2. Remaining standalone color textures -> wrap onto built-in FIFA UV sphere
      for (const cf of colorImages) {
        if (usedColorFiles.has(cf)) continue;
        const stem = stemOf(cf.name);
        const col = await decodeImageFile(cf);
        const matchedNormal = normalImages.get(stem);
        const nrm = matchedNormal ? await decodeImageFile(matchedNormal) : null;
        const ballId = inferBallId(cf.name, nextId);
        nextId = Math.max(nextId + 1, ballId + 1);

        const sphere = generateUvSphere(28, 56, STOCK_RADIUS);
        sphere.sourceName = cf.name;
        sphere.sourceFormat = 'Texture → UV Sphere';

        created.push({
          uid: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          ballId,
          label: cf.name,
          mesh: sphere,
          color: col,
          normal: nrm,
          thumbUrl: rgbaToDataUrl(col),
          status: 'ready',
        });
      }

      if (created.length === 0) {
        throw new Error('No supported 3D models or color textures found in dropped files.');
      }

      setItems((prev) => [...prev, ...created]);
      if (!selectedUid && created[0]) setSelectedUid(created[0].uid);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingFiles(false);
    }
  };

  const handleAutoNumberSequential = () => {
    setItems((prev) =>
      prev.map((item, idx) => ({
        ...item,
        ballId: startId + idx,
      })),
    );
  };

  const handleBuildPack = async () => {
    const valid = items.filter((it) => it.color !== null);
    if (valid.length === 0) return;

    setBuilding(true);
    setProgress({ done: 0, total: valid.length });
    setError(null);

    const zip = new JSZip();
    const prefix = includeFolderPath ? 'data/sceneassets/ball/' : '';
    let builtCount = 0;

    for (const item of items) {
      if (!item.color) continue;
      setItems((prev) =>
        prev.map((x) => (x.uid === item.uid ? { ...x, status: 'building', errorMsg: undefined } : x)),
      );
      await new Promise((r) => setTimeout(r, 0));

      try {
        const effectiveNormal =
          item.normal ??
          (autoNormalMissing
            ? generateNormalFromColor(item.color, { strength: normalStrength, smoothPasses: 1 })
            : null);

        const res = convertToMobileRx3(item.mesh, item.color, effectiveNormal, {
          ballId: item.ballId,
          textureSize,
          radius: STOCK_RADIUS,
          keepSourceScale: false,
          flipV,
          flipNormalY: false,
          autoDxt5nm: true,
          includeFolderPath,
        });

        zip.file(`${prefix}${res.modelFileName}`, res.modelBytes);
        zip.file(`${prefix}${res.textureFileName}`, res.textureBytes);
        builtCount++;

        setItems((prev) =>
          prev.map((x) =>
            x.uid === item.uid
              ? {
                  ...x,
                  status: 'done',
                  outputBytes: res.modelBytes.byteLength + res.textureBytes.byteLength,
                }
              : x,
          ),
        );
      } catch (err) {
        setItems((prev) =>
          prev.map((x) =>
            x.uid === item.uid
              ? { ...x, status: 'error', errorMsg: err instanceof Error ? err.message : String(err) }
              : x,
          ),
        );
      }
      setProgress({ done: builtCount, total: valid.length });
    }

    try {
      if (builtCount > 0) {
        const blob = await zip.generateAsync({
          type: 'blob',
          compression: 'DEFLATE',
          compressionOptions: { level: 5 },
        });
        triggerDownload(blob, `fifa16_mobile_ball_pack_${builtCount}_balls.zip`);
      }
    } finally {
      setBuilding(false);
    }
  };

  const readyCount = items.filter((it) => it.color !== null).length;

  return (
    <div className="flex flex-col lg:flex-row lg:h-full w-full lg:overflow-hidden">
      {/* Left 3D Preview of Selected Queue Ball */}
      <div className="relative h-[42vh] min-h-[300px] max-h-[460px] lg:h-full lg:max-h-none lg:flex-1 border-b lg:border-b-0 lg:border-r border-white/[0.07]">
        <Viewport3D
          mesh={previewMesh}
          colorTexture={selectedItem?.color ?? null}
          normalTexture={previewNormal}
          onDropFiles={handleAddFiles}
          emptyHint="Drop multiple .glb / .obj / .rx3 balls or 2D ball textures (.png, .jpg, .dds) at once to build a full FIFA 16 Mobile ball pack!"
          topLeftSlot={
            selectedItem ? (
              <div className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-surface-1/85 backdrop-blur-md border border-white/10 text-xs">
                <Hash className="w-3.5 h-3.5 text-pitch-400" />
                <span className="font-mono font-semibold text-white">
                  ball_{selectedItem.ballId}.rx3
                </span>
                <span className="text-[10px] text-slate-400 truncate max-w-[140px]">
                  {selectedItem.label}
                </span>
              </div>
            ) : null
          }
        />
      </div>

      {/* Right Batch Queue & Pack Controls */}
      <aside className="w-full lg:w-[440px] xl:w-[480px] bg-surface-1 flex flex-col lg:h-full lg:overflow-hidden">
        <div className="p-4 border-b border-white/[0.07] space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-white flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-pitch-400" />
                Batch Ball Pack Converter
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Drop 2 to 50+ balls or 2D textures — compile into one install-ready ZIP.
              </p>
            </div>
            {items.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setItems([]);
                  setSelectedUid(null);
                }}
                className="text-[11px] px-2 py-1 rounded bg-surface-2 hover:bg-red-500/15 text-slate-400 hover:text-red-300 border border-white/10 transition"
              >
                Clear
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              handleAddFiles(Array.from(e.dataTransfer.files || []));
            }}
            className="w-full py-3 px-3.5 rounded-xl border border-dashed border-white/15 hover:border-pitch-500/60 bg-surface-2/60 hover:bg-pitch-500/[0.04] flex items-center justify-center gap-2.5 text-xs font-medium text-slate-200 transition"
          >
            {loadingFiles ? (
              <Loader2 className="w-4 h-4 text-pitch-400 animate-spin" />
            ) : (
              <Plus className="w-4 h-4 text-pitch-400" />
            )}
            <span>Add .ZIP/.VPK/.BSA/.BA2/.IMG/.SZS/.BIG archives, 143 3D/CAD/GIS/Medical models, or 80 texture formats (.psd, .fsh, .blp, .qoi, .vtf…)</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={ALL_ACCEPT_ATTR}
            className="hidden"
            onChange={(e) => {
              if (e.target.files) handleAddFiles(Array.from(e.target.files));
              e.target.value = '';
            }}
          />

          {error && (
            <div className="p-2 rounded-lg bg-red-500/10 border border-red-500/30 flex items-start gap-2 text-xs text-red-300">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
              <span>{error}</span>
            </div>
          )}
        </div>

        {/* Queue List */}
        <div className="flex-1 lg:overflow-y-auto p-3 space-y-2 min-h-[140px]">
          {items.length === 0 ? (
            <div className="h-full min-h-[140px] flex flex-col items-center justify-center text-center p-6 text-slate-500">
              <Upload className="w-7 h-7 mb-2 text-slate-600" />
              <p className="text-xs font-medium text-slate-400">Queue is empty</p>
              <p className="text-[11px] mt-1 max-w-xs">
                Drop a folder of <span className="font-mono text-slate-300">.glb</span> balls or{' '}
                <span className="font-mono text-slate-300">.png/.dds</span> ball textures — IDs are
                auto-assigned and editable per ball.
              </p>
            </div>
          ) : (
            items.map((item) => {
              const active = selectedItem?.uid === item.uid;
              return (
                <div
                  key={item.uid}
                  onClick={() => setSelectedUid(item.uid)}
                  className={`rounded-xl p-2 border flex items-center gap-2.5 cursor-pointer transition ${
                    active
                      ? 'bg-pitch-500/10 border-pitch-500/40'
                      : 'bg-surface-2 border-white/[0.06] hover:border-white/15'
                  }`}
                >
                  {/* Thumbnail */}
                  <div className="w-11 h-11 rounded-lg overflow-hidden checker-bg border border-white/10 shrink-0">
                    {item.thumbUrl ? (
                      <img src={item.thumbUrl} alt={item.label} className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-[10px] text-red-400 font-mono">
                        NO TEX
                      </div>
                    )}
                  </div>

                  {/* Info */}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium text-slate-100 truncate">
                        {item.label}
                      </span>
                      {item.status === 'done' && (
                        <CheckCircle2 className="w-3.5 h-3.5 text-pitch-400 shrink-0" />
                      )}
                      {item.status === 'building' && (
                        <Loader2 className="w-3.5 h-3.5 text-pitch-400 animate-spin shrink-0" />
                      )}
                      {item.status === 'error' && (
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      )}
                    </div>
                    <p className="text-[10px] font-mono text-slate-400 truncate mt-0.5">
                      {item.errorMsg
                        ? item.errorMsg
                        : `${item.mesh.sourceFormat} · ${item.normal ? 'Custom NRM' : autoNormalMissing ? 'Auto NRM' : 'Flat NRM'}${item.outputBytes ? ` · ${formatBytes(item.outputBytes)}` : ''}`}
                    </p>
                  </div>

                  {/* Editable Ball ID */}
                  <div
                    className="flex items-center gap-1 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span className="text-[10px] font-mono text-slate-500">#</span>
                    <input
                      type="number"
                      min={0}
                      max={99999}
                      value={item.ballId}
                      onChange={(e) => {
                        const val = Math.max(0, parseInt(e.target.value || '0', 10) || 0);
                        setItems((prev) =>
                          prev.map((x) => (x.uid === item.uid ? { ...x, ballId: val } : x)),
                        );
                      }}
                      className="w-16 rounded-md bg-surface-0 border border-white/10 focus:border-pitch-500/60 focus:outline-none px-1.5 py-1 text-xs font-mono text-white text-center"
                    />
                    <button
                      type="button"
                      onClick={() => setItems((prev) => prev.filter((x) => x.uid !== item.uid))}
                      className="p-1 text-slate-500 hover:text-red-400 transition"
                      title="Remove ball"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Bottom Shared Pack Settings & Build CTA */}
        <div className="p-4 border-t border-white/[0.08] bg-surface-1 space-y-3">
          {/* Start ID + Sequential Button + Texture Size */}
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[10px] uppercase tracking-wider text-slate-500 mb-1">
                Renumber From ID
              </label>
              <div className="flex gap-1">
                <input
                  type="number"
                  min={0}
                  value={startId}
                  onChange={(e) => setStartId(Math.max(0, parseInt(e.target.value || '0', 10) || 0))}
                  className="w-16 rounded-lg bg-surface-2 border border-white/10 px-2 py-1 text-xs font-mono text-white"
                />
                <button
                  type="button"
                  disabled={items.length === 0}
                  onClick={handleAutoNumberSequential}
                  className="flex-1 px-2 py-1 rounded-lg bg-surface-2 hover:bg-surface-3 disabled:opacity-40 border border-white/10 text-[11px] text-slate-200 transition"
                >
                  Apply 1..N
                </button>
              </div>
            </div>

            <div>
              <label className="block text-[10px] uppercase tracking-wider text-slate-500 mb-1">
                Texture Size
              </label>
              <div className="grid grid-cols-5 gap-1">
                {([256, 512, 1024, 2048, 4096] as const).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => setTextureSize(sz)}
                    className={`py-1 rounded-lg text-[10px] font-mono border transition ${
                      textureSize === sz
                        ? 'bg-pitch-500/20 border-pitch-500/50 text-pitch-300 font-semibold'
                        : 'bg-surface-2 border-white/10 text-slate-400 hover:text-white'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Auto Normal + Toggles */}
          <div className="space-y-2 text-xs text-slate-300">
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoNormalMissing}
                  onChange={(e) => setAutoNormalMissing(e.target.checked)}
                  className="rounded accent-pitch-500"
                />
                <span className="flex items-center gap-1">
                  <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                  Auto-generate Normal Map when missing
                </span>
              </label>
              {autoNormalMissing && (
                <span className="font-mono text-[11px] text-indigo-300">
                  {normalStrength.toFixed(1)}x
                </span>
              )}
            </div>
            {autoNormalMissing && (
              <input
                type="range"
                min={0.5}
                max={6.0}
                step={0.1}
                value={normalStrength}
                onChange={(e) => setNormalStrength(parseFloat(e.target.value))}
                className="w-full accent-indigo-400 cursor-pointer"
              />
            )}
            <div className="flex items-center justify-between gap-3 pt-0.5">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={flipV}
                  onChange={(e) => setFlipV(e.target.checked)}
                  className="rounded accent-pitch-500"
                />
                <span>Flip UV (V)</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeFolderPath}
                  onChange={(e) => setIncludeFolderPath(e.target.checked)}
                  className="rounded accent-pitch-500"
                />
                <span>Wrap in data/sceneassets/ball/</span>
              </label>
            </div>
          </div>

          {building && progress && (
            <div className="space-y-1">
              <div className="flex justify-between text-[11px] font-mono text-pitch-300">
                <span>Compiling ball pack...</span>
                <span>
                  {progress.done}/{progress.total}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-surface-2 overflow-hidden">
                <div
                  className="h-full bg-pitch-500 transition-all"
                  style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }}
                />
              </div>
            </div>
          )}

          <button
            type="button"
            disabled={building || readyCount === 0}
            onClick={handleBuildPack}
            className="w-full py-2.5 px-4 rounded-xl bg-pitch-500 hover:bg-pitch-400 disabled:opacity-40 text-surface-0 font-semibold text-sm flex items-center justify-center gap-2 shadow-lg shadow-pitch-500/20 transition"
          >
            {building ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Building Pack...
              </>
            ) : (
              <>
                <Archive className="w-4 h-4" />
                Build &amp; Download Pack ({readyCount} {readyCount === 1 ? 'Ball' : 'Balls'})
              </>
            )}
          </button>
        </div>
      </aside>
    </div>
  );
};
