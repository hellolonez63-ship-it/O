import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Box,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileCode2,
  Image as ImageIcon,
  Layers,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  buildMultiSlotZipBlob,
  convertToMobileRx3,
  triggerDownload,
} from '../engine/converter';
import { generateDemoBallAssets, generateUvSphere } from '../engine/geometry';
import {
  ALL_ACCEPT_ATTR,
  classifyDroppedFiles,
  decodeImageFile,
  loadAnyModelFile,
  loadRx3TextureArchive,
} from '../engine/importers';
import { STOCK_RADIUS } from '../engine/rx3';
import { generateNormalFromColor, rgbaToDataUrl } from '../engine/textures';
import type {
  ConversionOptions,
  ConversionResult,
  MeshData,
  RgbaImage,
  TextureSize,
} from '../engine/types';
import { Viewport3D, type ViewportMeshInput } from './Viewport3D';

export interface ConverterSeedPayload {
  mesh: MeshData;
  color: RgbaImage | null;
  normal: RgbaImage | null;
  nonce: number;
}

interface ConverterViewProps {
  seedPayload?: ConverterSeedPayload | null;
  onInspectResult?: (result: ConversionResult) => void;
}

const DEFAULT_OPTIONS: ConversionOptions = {
  ballId: 1,
  textureSize: 512,
  radius: STOCK_RADIUS,
  keepSourceScale: false,
  flipV: false,
  flipNormalY: false,
  autoDxt5nm: true,
  includeFolderPath: false,
};

const INSTALL_PATH = 'Android/data/com.ea.gp.fifaworld/data/sceneassets/ball/';

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export const ConverterView: React.FC<ConverterViewProps> = ({
  seedPayload,
  onInspectResult,
}) => {
  const [mesh, setMesh] = useState<MeshData | null>(null);
  const [colorImg, setColorImg] = useState<RgbaImage | null>(null);
  const [normalImg, setNormalImg] = useState<RgbaImage | null>(null);
  const [autoNormalEnabled, setAutoNormalEnabled] = useState(false);
  const [autoNormalStrength, setAutoNormalStrength] = useState(2.6);
  const [autoNormalSmooth, setAutoNormalSmooth] = useState(1);
  const [autoNormalInvert, setAutoNormalInvert] = useState(false);
  const [options, setOptions] = useState<ConversionOptions>(DEFAULT_OPTIONS);
  const [slotMode, setSlotMode] = useState<'single' | 'range'>('single');
  const [rangeStart, setRangeStart] = useState(1);
  const [rangeEnd, setRangeEnd] = useState(50);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<'compiled' | 'source'>('compiled');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showLogs, setShowLogs] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);

  const anyInputRef = useRef<HTMLInputElement | null>(null);
  const colorInputRef = useRef<HTMLInputElement | null>(null);
  const normalInputRef = useRef<HTMLInputElement | null>(null);

  // Load demo ball on initial mount so the studio is alive immediately
  useEffect(() => {
    const demo = generateDemoBallAssets(512);
    setMesh(demo.mesh);
    setColorImg(demo.color);
    setNormalImg(demo.normal);
  }, []);

  // Accept incoming payload from 3D Viewer ("Send to Converter")
  useEffect(() => {
    if (!seedPayload) return;
    setMesh(seedPayload.mesh);
    if (seedPayload.color) setColorImg(seedPayload.color);
    if (seedPayload.normal !== undefined) setNormalImg(seedPayload.normal);
    setError(null);
    setNotice(`Loaded "${seedPayload.mesh.sourceName}" from 3D Viewer`);
  }, [seedPayload]);

  // Effective normal map: either auto-generated from color (Sobel) or uploaded/extracted
  const effectiveNormalImg = useMemo<RgbaImage | null>(() => {
    if (autoNormalEnabled && colorImg) {
      return generateNormalFromColor(colorImg, {
        strength: autoNormalStrength,
        smoothPasses: autoNormalSmooth,
        invert: autoNormalInvert,
      });
    }
    return normalImg;
  }, [autoNormalEnabled, colorImg, autoNormalStrength, autoNormalSmooth, autoNormalInvert, normalImg]);

  // Compile Mobile RX3 live for preview (capped at 1024px so 2048/4096 never lag UI; full res compiled on download!)
  const compiled = useMemo<{ result: ConversionResult | null; compileError: string | null }>(() => {
    if (!mesh || !colorImg) return { result: null, compileError: null };
    try {
      const previewTexSize = (Math.min(options.textureSize, 1024) as TextureSize);
      const res = convertToMobileRx3(mesh, colorImg, effectiveNormalImg, {
        ...options,
        textureSize: previewTexSize,
      });
      return { result: res, compileError: null };
    } catch (err) {
      return {
        result: null,
        compileError: err instanceof Error ? err.message : String(err),
      };
    }
  }, [mesh, colorImg, effectiveNormalImg, options]);

  const colorThumb = useMemo(() => (colorImg ? rgbaToDataUrl(colorImg) : ''), [colorImg]);
  const normalThumb = useMemo(
    () => (effectiveNormalImg ? rgbaToDataUrl(effectiveNormalImg) : ''),
    [effectiveNormalImg],
  );

  const viewportMesh = useMemo<ViewportMeshInput | null>(() => {
    if (previewMode === 'compiled' && compiled.result) {
      const pm = compiled.result.parsedModel;
      return {
        positions: pm.positions,
        uvs: pm.uvs,
        indices: pm.indices,
        normals: pm.normals,
        label: compiled.result.modelFileName,
        formatBadge: 'Compiled Mobile RX3',
      };
    }
    if (mesh) {
      return {
        positions: mesh.positions,
        uvs: mesh.uvs,
        indices: mesh.indices,
        normals: mesh.normals,
        label: mesh.sourceName,
        formatBadge: mesh.sourceFormat,
      };
    }
    return null;
  }, [previewMode, compiled.result, mesh]);

  const viewportColor = useMemo<RgbaImage | null>(() => {
    if (previewMode === 'compiled' && compiled.result) {
      return compiled.result.parsedTextures.textures[0]?.mips[0] ?? colorImg;
    }
    return colorImg;
  }, [previewMode, compiled.result, colorImg]);

  const viewportNormal = useMemo<RgbaImage | null>(() => {
    if (previewMode === 'compiled' && compiled.result) {
      return compiled.result.parsedTextures.textures[1]?.mips[0] ?? null;
    }
    return effectiveNormalImg;
  }, [previewMode, compiled.result, effectiveNormalImg]);

  const handleUniversalFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const classified = await classifyDroppedFiles(files);
      const messages: string[] = [];
      if (classified.unpackedZips.length > 0) {
        messages.push(`Unpacked ${classified.unpackedZips.join(', ')}`);
      }

      let nextMesh = mesh;
      let nextColor = colorImg;
      let nextNormal = normalImg;

      // 1. Model file
      if (classified.modelFile) {
        const bundle = await loadAnyModelFile(
          classified.modelFile,
          classified.mtlFile,
          classified.companionMap,
        );
        nextMesh = bundle.mesh;
        messages.push(`Model: ${classified.modelFile.name}`);
        if (bundle.mesh.extractedColor && !classified.colorFile && !classified.rx3TextureFile) {
          nextColor = bundle.mesh.extractedColor;
          messages.push('extracted embedded color map');
        }
        if (bundle.mesh.extractedNormal && !classified.normalFile && !classified.rx3TextureFile) {
          nextNormal = bundle.mesh.extractedNormal;
          messages.push('extracted embedded normal map');
        } else if (bundle.mesh.extractedColor && !bundle.mesh.extractedNormal && !classified.normalFile) {
          // Clear previous demo normal if new GLB/FBX has its own color map and no normal
          nextNormal = null;
        }
        // Try to infer ball ID from filename like ball_951.rx3
        const idMatch = classified.modelFile.name.match(/ball[_-]?(\d+)/i);
        if (idMatch) {
          const parsedId = parseInt(idMatch[1], 10);
          if (!Number.isNaN(parsedId)) {
            setOptions((prev) => ({ ...prev, ballId: parsedId }));
          }
        }
      }

      // 2. RX3 texture archive (*_textures.rx3)
      if (classified.rx3TextureFile) {
        const texBundle = await loadRx3TextureArchive(classified.rx3TextureFile);
        if (texBundle.color) nextColor = texBundle.color;
        if (texBundle.normal) nextNormal = texBundle.normal;
        messages.push(`RX3 textures: ${classified.rx3TextureFile.name}`);
      }

      // 3. Standalone Color texture
      if (classified.colorFile) {
        nextColor = await decodeImageFile(classified.colorFile);
        messages.push(`Color: ${classified.colorFile.name}`);
        // If user dropped ONLY a texture and no model yet, ensure built-in sphere is loaded
        if (!nextMesh) {
          nextMesh = generateUvSphere(28, 56, STOCK_RADIUS);
          messages.push('mapped onto built-in FIFA sphere');
        }
      }

      // 4. Standalone Normal map
      if (classified.normalFile) {
        nextNormal = await decodeImageFile(classified.normalFile);
        messages.push(`Normal: ${classified.normalFile.name}`);
      }

      if (classified.unsupportedFiles.length > 0 && messages.length === 0) {
        throw new Error(
          `Unsupported file(s): ${classified.unsupportedFiles.map((f) => f.name).join(', ')}`,
        );
      }

      setMesh(nextMesh);
      setColorImg(nextColor);
      setNormalImg(nextNormal);
      if (messages.length > 0) setNotice(messages.join(' · '));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleLoadBuiltInSphere = () => {
    setMesh(generateUvSphere(28, 56, STOCK_RADIUS));
    setError(null);
    setNotice('Switched model to built-in smooth FIFA UV sphere (drop any 2D ball texture!)');
  };

  const handleLoadDemo = () => {
    const demo = generateDemoBallAssets(512);
    setMesh(demo.mesh);
    setColorImg(demo.color);
    setNormalImg(demo.normal);
    setOptions(DEFAULT_OPTIONS);
    setError(null);
    setNotice('Loaded procedural 32-panel FIFA Demo Ball');
  };

  const activeBallIds = useMemo<number[]>(() => {
    if (slotMode === 'single') return [Math.max(0, Math.floor(options.ballId))];
    const lo = Math.max(0, Math.min(rangeStart, rangeEnd));
    const hi = Math.min(lo + 199, Math.max(rangeStart, rangeEnd));
    const ids: number[] = [];
    for (let i = lo; i <= hi; i++) ids.push(i);
    return ids;
  }, [slotMode, options.ballId, rangeStart, rangeEnd]);

  // Estimate uncompressed texture RX3 bytes (2 textures * w*h*4 * 4/3 mips)
  const estTexBytes = useMemo(() => {
    const s = options.textureSize;
    return Math.round(2 * s * s * 4 * 1.334);
  }, [options.textureSize]);

  const compileFullResolution = async (): Promise<ConversionResult | null> => {
    if (!mesh || !colorImg) return null;
    if (options.textureSize <= 1024 && compiled.result) {
      return compiled.result;
    }
    setExportStatus(`Building ${options.textureSize}×${options.textureSize} RGBA8 mipmaps...`);
    await new Promise((r) => setTimeout(r, 20));
    return convertToMobileRx3(mesh, colorImg, effectiveNormalImg, options);
  };

  const handleDownloadZip = async () => {
    if (!mesh || !colorImg) return;
    setError(null);
    try {
      const full = await compileFullResolution();
      if (!full) return;
      const count = activeBallIds.length;
      setExportStatus(
        count > 1
          ? `Packing ${count} slots (${count * 2} .rx3 files)...`
          : 'Packing ZIP archive...',
      );
      await new Promise((r) => setTimeout(r, 15));
      const blob = await buildMultiSlotZipBlob(
        full.modelBytes,
        full.textureBytes,
        activeBallIds,
        options.includeFolderPath,
        (pct) => {
          if (count > 1 || options.textureSize >= 2048) {
            setExportStatus(`Compressing ZIP (${pct}%)...`);
          }
        },
      );
      const zipName =
        count > 1
          ? `fifa16_mobile_balls_${activeBallIds[0]}-${activeBallIds[activeBallIds.length - 1]}_${options.textureSize}px.zip`
          : `fifa16_mobile_ball_${activeBallIds[0]}_${options.textureSize}px.zip`;
      triggerDownload(blob, zipName);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExportStatus(null);
    }
  };

  const handleDownloadSingleFile = async (kind: 'model' | 'textures') => {
    if (!mesh || !colorImg) return;
    setError(null);
    try {
      if (kind === 'model' && compiled.result) {
        triggerDownload(compiled.result.modelBytes, compiled.result.modelFileName);
        return;
      }
      const full = await compileFullResolution();
      if (!full) return;
      triggerDownload(
        kind === 'model' ? full.modelBytes : full.textureBytes,
        kind === 'model' ? full.modelFileName : full.textureFileName,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExportStatus(null);
    }
  };

  const handleCopyInstallPath = async () => {
    try {
      await navigator.clipboard.writeText(INSTALL_PATH);
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const activeError = error || compiled.compileError;

  return (
    <div className="flex flex-col lg:flex-row lg:h-full w-full lg:overflow-hidden">
      {/* Left / Main 3D Stage */}
      <div className="relative h-[44vh] min-h-[300px] max-h-[480px] lg:h-full lg:max-h-none lg:flex-1 border-b lg:border-b-0 lg:border-r border-white/[0.07]">
        <Viewport3D
          mesh={viewportMesh}
          colorTexture={viewportColor}
          normalTexture={viewportNormal}
          onDropFiles={handleUniversalFiles}
          topLeftSlot={
            <div className="flex items-center p-0.5 rounded-lg bg-surface-1/85 backdrop-blur-md border border-white/10">
              <button
                type="button"
                onClick={() => setPreviewMode('compiled')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition flex items-center gap-1.5 ${
                  previewMode === 'compiled'
                    ? 'bg-pitch-500/20 text-pitch-400 border border-pitch-500/30'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-pitch-400" />
                Mobile RX3 Output
              </button>
              <button
                type="button"
                onClick={() => setPreviewMode('source')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition ${
                  previewMode === 'source'
                    ? 'bg-sky-500/20 text-sky-300 border border-sky-500/30'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                Source Input
              </button>
            </div>
          }
        />

        {/* Quick inspect compiled RX3 button */}
        {compiled.result && onInspectResult && (
          <button
            type="button"
            onClick={() => onInspectResult(compiled.result!)}
            className="absolute bottom-3 right-3 z-20 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-1/90 backdrop-blur-md border border-white/10 hover:border-pitch-500/40 text-xs font-medium text-slate-200 hover:text-pitch-400 transition shadow-lg"
          >
            <FileCode2 className="w-3.5 h-3.5" />
            Inspect RX3 Chunks
          </button>
        )}
      </div>

      {/* Right Docked Studio Control Panel */}
      <aside className="w-full lg:w-[410px] xl:w-[440px] bg-surface-1 flex flex-col lg:overflow-y-auto">
        <div className="p-4 space-y-4">
          {/* Universal Drop Zone */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                1. Source Files (Anything → RX3)
              </h2>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleLoadBuiltInSphere}
                  className="text-[11px] px-2 py-0.5 rounded bg-surface-2 hover:bg-surface-3 border border-white/10 text-slate-300 hover:text-white transition"
                  title="Use a smooth UV sphere so you only need a 2D texture"
                >
                  UV Sphere
                </button>
                <button
                  type="button"
                  onClick={handleLoadDemo}
                  className="text-[11px] px-2 py-0.5 rounded bg-surface-2 hover:bg-surface-3 border border-white/10 text-pitch-400 hover:text-pitch-300 transition flex items-center gap-1"
                >
                  <Sparkles className="w-3 h-3" /> Demo
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={() => anyInputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleUniversalFiles(Array.from(e.dataTransfer.files || []));
              }}
              className="w-full group rounded-xl border border-dashed border-white/15 hover:border-pitch-500/60 bg-surface-2/60 hover:bg-pitch-500/[0.04] p-3.5 text-left transition flex items-center gap-3"
            >
              <div className="w-10 h-10 rounded-lg bg-pitch-500/10 border border-pitch-500/20 flex items-center justify-center shrink-0 group-hover:scale-105 transition">
                {busy ? (
                  <RefreshCw className="w-5 h-5 text-pitch-400 animate-spin" />
                ) : (
                  <Upload className="w-5 h-5 text-pitch-400" />
                )}
              </div>
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-100">
                  Drop .ZIP archive, 3D model, or textures
                </p>
                <p className="text-[11px] text-slate-400 font-mono truncate mt-0.5">
                  .zip .blend .fmdl .mview .glb .fbx .obj .psk .dff .x .smd .usdz .rx3 + 70 more
                </p>
              </div>
            </button>
            <input
              ref={anyInputRef}
              type="file"
              multiple
              accept={ALL_ACCEPT_ATTR}
              className="hidden"
              onChange={(e) => {
                if (e.target.files) handleUniversalFiles(Array.from(e.target.files));
                e.target.value = '';
              }}
            />

            {/* Status Banners */}
            {activeError && (
              <div className="mt-2.5 p-2.5 rounded-lg bg-red-500/10 border border-red-500/30 flex items-start gap-2 text-xs text-red-300">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
                <span>{activeError}</span>
              </div>
            )}
            {notice && !activeError && (
              <div className="mt-2.5 px-2.5 py-2 rounded-lg bg-pitch-500/10 border border-pitch-500/25 flex items-center gap-2 text-xs text-pitch-300">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-pitch-400" />
                <span className="truncate">{notice}</span>
              </div>
            )}
            {mesh?.warnings.map((w, i) => (
              <div
                key={i}
                className="mt-2 px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/25 flex items-start gap-2 text-[11px] text-amber-300"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
                <span>{w}</span>
              </div>
            ))}
          </div>

          {/* Loaded Slots: Model + Color + Normal */}
          <div className="space-y-2">
            {/* 3D Model Card */}
            <div className="rounded-xl bg-surface-2 border border-white/[0.07] p-2.5 flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-lg bg-surface-3 border border-white/10 flex items-center justify-center shrink-0">
                <Box className="w-5 h-5 text-sky-400" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-medium text-slate-100 truncate">
                    {mesh ? mesh.sourceName : 'No model loaded'}
                  </span>
                  {mesh && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 font-mono shrink-0">
                      {mesh.sourceFormat}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-400 font-mono mt-0.5">
                  {mesh
                    ? `${(mesh.positions.length / 3).toLocaleString()} verts · ${Math.floor(mesh.indices.length / 3).toLocaleString()} tris`
                    : 'Upload any 3D mesh or use UV Sphere'}
                </p>
              </div>
            </div>

            {/* Color & Normal Texture Cards Side-by-Side */}
            <div className="grid grid-cols-2 gap-2">
              {/* Color Texture */}
              <div className="rounded-xl bg-surface-2 border border-white/[0.07] p-2 flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-slate-300 flex items-center gap-1">
                    <ImageIcon className="w-3 h-3 text-pitch-400" /> Color (cm)
                  </span>
                  <button
                    type="button"
                    onClick={() => colorInputRef.current?.click()}
                    className="text-[10px] text-pitch-400 hover:underline font-medium"
                  >
                    Replace
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => colorInputRef.current?.click()}
                  className="relative h-20 w-full rounded-lg overflow-hidden checker-bg border border-white/10 group"
                >
                  {colorThumb ? (
                    <img
                      src={colorThumb}
                      alt="Color texture"
                      className="w-full h-full object-cover group-hover:scale-105 transition"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-[11px] text-slate-500">
                      Pick image / DDS
                    </div>
                  )}
                  {colorImg && (
                    <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/75 text-[10px] font-mono text-slate-200">
                      {colorImg.width}×{colorImg.height}
                    </span>
                  )}
                </button>
                <input
                  ref={colorInputRef}
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp,.dds,.tga,.bmp,.gif,.svg,.rx3"
                  className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                      try {
                        setError(null);
                        if (f.name.toLowerCase().endsWith('.rx3')) {
                          const res = await loadRx3TextureArchive(f);
                          if (res.color) setColorImg(res.color);
                        } else {
                          setColorImg(await decodeImageFile(f));
                        }
                      } catch (err) {
                        setError(err instanceof Error ? err.message : String(err));
                      }
                    }
                    e.target.value = '';
                  }}
                />
              </div>

              {/* Normal Texture */}
              <div className="rounded-xl bg-surface-2 border border-white/[0.07] p-2 flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-slate-300 flex items-center gap-1">
                    <Layers className="w-3 h-3 text-indigo-400" /> Normal (nm)
                  </span>
                  <div className="flex items-center gap-1.5">
                    {normalImg && (
                      <button
                        type="button"
                        onClick={() => setNormalImg(null)}
                        title="Use flat normal map"
                        className="text-slate-500 hover:text-red-400 transition"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => normalInputRef.current?.click()}
                      className="text-[10px] text-indigo-400 hover:underline font-medium"
                    >
                      {normalImg ? 'Replace' : 'Add'}
                    </button>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => normalInputRef.current?.click()}
                  className="relative h-20 w-full rounded-lg overflow-hidden border border-white/10 group bg-[#8080ff]/20"
                >
                  {normalThumb ? (
                    <img
                      src={normalThumb}
                      alt="Normal map"
                      className="w-full h-full object-cover group-hover:scale-105 transition"
                    />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center text-[11px] text-indigo-300/80 bg-[#7c7cff]/15">
                      <span>Flat Normal</span>
                      <span className="text-[10px] font-mono text-indigo-300/60">(128,128,255)</span>
                    </div>
                  )}
                  {effectiveNormalImg && (
                    <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/75 text-[10px] font-mono text-slate-200">
                      {effectiveNormalImg.width}×{effectiveNormalImg.height}
                    </span>
                  )}
                  {autoNormalEnabled && colorImg && (
                    <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-indigo-500/90 text-[9px] font-bold text-white">
                      Auto Sobel
                    </span>
                  )}
                  {!autoNormalEnabled && compiled.result?.stats.dxt5nmDetected && (
                    <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-amber-500/90 text-[9px] font-bold text-black">
                      DXT5nm Fixed
                    </span>
                  )}
                </button>
                <input
                  ref={normalInputRef}
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp,.dds,.tga,.bmp,.gif,.svg,.rx3"
                  className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                      try {
                        setError(null);
                        setAutoNormalEnabled(false);
                        if (f.name.toLowerCase().endsWith('.rx3')) {
                          const res = await loadRx3TextureArchive(f);
                          if (res.normal) setNormalImg(res.normal);
                        } else {
                          setNormalImg(await decodeImageFile(f));
                        }
                      } catch (err) {
                        setError(err instanceof Error ? err.message : String(err));
                      }
                    }
                    e.target.value = '';
                  }}
                />
              </div>
            </div>

            {/* Auto Normal Map Generator from Color Texture */}
            <div className="rounded-xl bg-surface-2/80 border border-white/[0.07] p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer font-medium">
                  <input
                    type="checkbox"
                    checked={autoNormalEnabled}
                    disabled={!colorImg}
                    onChange={(e) => setAutoNormalEnabled(e.target.checked)}
                    className="rounded accent-indigo-400"
                  />
                  <span className="flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                    Auto-Generate Normal from Color
                  </span>
                </label>
                {autoNormalEnabled && (
                  <span className="text-[10px] font-mono text-indigo-300">
                    {autoNormalStrength.toFixed(1)}x
                  </span>
                )}
              </div>
              {autoNormalEnabled && colorImg && (
                <div className="space-y-2 pt-1 border-t border-white/[0.06]">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <div className="flex justify-between text-[10px] text-slate-400 mb-0.5">
                        <span>Bump Strength</span>
                        <span className="font-mono text-slate-300">{autoNormalStrength.toFixed(1)}</span>
                      </div>
                      <input
                        type="range"
                        min={0.5}
                        max={6.0}
                        step={0.1}
                        value={autoNormalStrength}
                        onChange={(e) => setAutoNormalStrength(parseFloat(e.target.value))}
                        className="w-full accent-indigo-400 cursor-pointer"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between text-[10px] text-slate-400 mb-0.5">
                        <span>Smoothing</span>
                        <span className="font-mono text-slate-300">{autoNormalSmooth}px</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={3}
                        step={1}
                        value={autoNormalSmooth}
                        onChange={(e) => setAutoNormalSmooth(parseInt(e.target.value, 10))}
                        className="w-full accent-indigo-400 cursor-pointer"
                      />
                    </div>
                  </div>
                  <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoNormalInvert}
                      onChange={(e) => setAutoNormalInvert(e.target.checked)}
                      className="rounded accent-indigo-400"
                    />
                    <span>Invert seams / height</span>
                  </label>
                </div>
              )}
            </div>
          </div>

          {/* Section 2: Export Settings */}
          <div className="pt-2 border-t border-white/[0.07] space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              2. FIFA 16 Mobile Output Settings
            </h2>

            {/* Ball Slot IDs: Single OR Multi-Slot Range (e.g. 1-50) */}
            <div className="rounded-xl bg-surface-2/80 border border-white/[0.07] p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-slate-300">Ball Slot IDs</span>
                <div className="flex items-center p-0.5 rounded-lg bg-surface-0 border border-white/10">
                  <button
                    type="button"
                    onClick={() => setSlotMode('single')}
                    className={`px-2 py-0.5 rounded-md text-[10px] font-medium transition ${
                      slotMode === 'single'
                        ? 'bg-pitch-500/20 text-pitch-300'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Single ID
                  </button>
                  <button
                    type="button"
                    onClick={() => setSlotMode('range')}
                    className={`px-2 py-0.5 rounded-md text-[10px] font-medium transition ${
                      slotMode === 'range'
                        ? 'bg-pitch-500/20 text-pitch-300'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Range (1–50+)
                  </button>
                </div>
              </div>

              {slotMode === 'single' ? (
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={0}
                    max={99999}
                    value={options.ballId}
                    onChange={(e) =>
                      setOptions((o) => ({
                        ...o,
                        ballId: Math.max(0, parseInt(e.target.value || '0', 10) || 0),
                      }))
                    }
                    className="w-24 rounded-lg bg-surface-0 border border-white/10 focus:border-pitch-500/60 focus:outline-none px-2.5 py-1.5 text-sm font-mono text-white"
                  />
                  <span className="text-[11px] font-mono text-slate-400 truncate">
                    ball_{options.ballId}.rx3 + ball_{options.ballId}_textures.rx3
                  </span>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[10px] text-slate-500 mb-0.5">From ID</label>
                      <input
                        type="number"
                        min={0}
                        max={9999}
                        value={rangeStart}
                        onChange={(e) =>
                          setRangeStart(Math.max(0, parseInt(e.target.value || '0', 10) || 0))
                        }
                        className="w-full rounded-lg bg-surface-0 border border-white/10 focus:border-pitch-500/60 focus:outline-none px-2.5 py-1.5 text-sm font-mono text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-slate-500 mb-0.5">To ID</label>
                      <input
                        type="number"
                        min={0}
                        max={9999}
                        value={rangeEnd}
                        onChange={(e) =>
                          setRangeEnd(Math.max(0, parseInt(e.target.value || '0', 10) || 0))
                        }
                        className="w-full rounded-lg bg-surface-0 border border-white/10 focus:border-pitch-500/60 focus:outline-none px-2.5 py-1.5 text-sm font-mono text-white"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {[
                      { label: '1–10', a: 1, b: 10 },
                      { label: '1–25', a: 1, b: 25 },
                      { label: '1–50', a: 1, b: 50 },
                      { label: '0–50', a: 0, b: 50 },
                    ].map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() => {
                          setRangeStart(p.a);
                          setRangeEnd(p.b);
                        }}
                        className="px-2 py-0.5 rounded bg-surface-0 hover:bg-surface-3 border border-white/10 text-[10px] font-mono text-slate-300 transition"
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <p className="text-[10px] font-mono text-pitch-300/90">
                    Outputs ball_{activeBallIds[0]} … ball_{activeBallIds[activeBallIds.length - 1]}{' '}
                    ({activeBallIds.length * 2} .rx3 files in ZIP)
                  </p>
                </div>
              )}
            </div>

            {/* Texture Resolution: 256, 512, 1024, 2048, 4096 */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] text-slate-400">Texture Quality (RGBA8 + Mips)</label>
                <span className="text-[10px] font-mono text-slate-400">
                  ~{formatBytes(estTexBytes)} / slot
                </span>
              </div>
              <div className="grid grid-cols-5 gap-1">
                {([256, 512, 1024, 2048, 4096] as const).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => setOptions((o) => ({ ...o, textureSize: sz }))}
                    className={`py-1.5 rounded-lg text-[11px] font-mono border transition ${
                      options.textureSize === sz
                        ? 'bg-pitch-500/20 border-pitch-500/50 text-pitch-300 font-semibold'
                        : 'bg-surface-2 border-white/10 text-slate-400 hover:text-white'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>
              <p className="text-[10px] text-slate-500 mt-1">
                {options.textureSize === 256 && 'Compact (~0.7 MB) — ultra lightweight'}
                {options.textureSize === 512 && 'Stock FIFA 16 Mobile default (~2.7 MB)'}
                {options.textureSize === 1024 && 'HD (~11.2 MB) — crisp on modern phones'}
                {options.textureSize === 2048 && '2K Ultra HD (~44.7 MB) — built at full res on download'}
                {options.textureSize === 4096 && '4K Max (~179 MB) — huge uncompressed RGBA8, best for single slot'}
              </p>
              {slotMode === 'range' && activeBallIds.length * estTexBytes > 400 * 1024 * 1024 && (
                <div className="mt-1.5 p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-300 flex items-start gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
                  <span>
                    {activeBallIds.length} slots × {options.textureSize}px is ~
                    {formatBytes(activeBallIds.length * estTexBytes)} raw! Use 512px or 1024px for
                    large 1–50 packs so your phone doesn&apos;t run out of memory.
                  </span>
                </div>
              )}
            </div>

            {/* Radius */}
            <div className="flex items-center gap-2.5">
              <div className="flex-1">
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] text-slate-400">
                    Target Radius <span className="font-mono text-slate-500">(stock = 10.0)</span>
                  </label>
                  <label className="flex items-center gap-1.5 text-[11px] text-slate-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={options.keepSourceScale}
                      onChange={(e) =>
                        setOptions((o) => ({ ...o, keepSourceScale: e.target.checked }))
                      }
                      className="rounded accent-pitch-500"
                    />
                    Keep source
                  </label>
                </div>
                <input
                  type="number"
                  step={0.5}
                  min={1}
                  max={50}
                  disabled={options.keepSourceScale}
                  value={options.radius}
                  onChange={(e) =>
                    setOptions((o) => ({
                      ...o,
                      radius: Math.max(0.1, parseFloat(e.target.value) || STOCK_RADIUS),
                    }))
                  }
                  className="w-full rounded-lg bg-surface-2 border border-white/10 focus:border-pitch-500/60 focus:outline-none px-2.5 py-1.5 text-sm font-mono text-white disabled:opacity-40"
                />
              </div>
            </div>

            {/* Checkboxes Grid */}
            <div className="mt-3 grid grid-cols-2 gap-y-2 gap-x-3 text-xs text-slate-300">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={options.flipV}
                  onChange={(e) => setOptions((o) => ({ ...o, flipV: e.target.checked }))}
                  className="rounded accent-pitch-500"
                />
                <span>Flip UV (V)</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={options.flipNormalY}
                  onChange={(e) => setOptions((o) => ({ ...o, flipNormalY: e.target.checked }))}
                  className="rounded accent-pitch-500"
                />
                <span>Invert Normal Y</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={options.autoDxt5nm}
                  onChange={(e) => setOptions((o) => ({ ...o, autoDxt5nm: e.target.checked }))}
                  className="rounded accent-pitch-500"
                />
                <span>Auto-fix DXT5nm</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={options.includeFolderPath}
                  onChange={(e) =>
                    setOptions((o) => ({ ...o, includeFolderPath: e.target.checked }))
                  }
                  className="rounded accent-pitch-500"
                />
                <span>ZIP data/ path</span>
              </label>
            </div>
          </div>

          {/* Section 3: Export Actions */}
          <div className="pt-2 border-t border-white/[0.07] space-y-2.5">
            <button
              type="button"
              disabled={!compiled.result || exportStatus !== null}
              onClick={handleDownloadZip}
              className="w-full py-2.5 px-4 rounded-xl bg-pitch-500 hover:bg-pitch-400 active:scale-[0.99] disabled:opacity-50 disabled:pointer-events-none text-surface-0 font-semibold text-sm flex items-center justify-center gap-2 shadow-lg shadow-pitch-500/20 transition"
            >
              {exportStatus ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{exportStatus}</span>
                </>
              ) : (
                <>
                  <Archive className="w-4 h-4" />
                  <span>
                    {slotMode === 'range' && activeBallIds.length > 1
                      ? `Download Balls ${activeBallIds[0]}–${activeBallIds[activeBallIds.length - 1]} (.ZIP)`
                      : `Download Mobile RX3 (.ZIP · ${options.textureSize}px)`}
                  </span>
                </>
              )}
            </button>

            {compiled.result && (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={exportStatus !== null}
                  onClick={() => handleDownloadSingleFile('model')}
                  className="py-2 px-2.5 rounded-lg bg-surface-2 hover:bg-surface-3 disabled:opacity-50 border border-white/10 text-xs text-slate-200 flex items-center justify-between gap-1.5 transition"
                >
                  <span className="font-mono truncate">{compiled.result.modelFileName}</span>
                  <span className="text-[10px] font-mono text-pitch-400 shrink-0 flex items-center gap-1">
                    {formatBytes(compiled.result.stats.modelBytesSize)}
                    <Download className="w-3 h-3" />
                  </span>
                </button>

                <button
                  type="button"
                  disabled={exportStatus !== null}
                  onClick={() => handleDownloadSingleFile('textures')}
                  className="py-2 px-2.5 rounded-lg bg-surface-2 hover:bg-surface-3 disabled:opacity-50 border border-white/10 text-xs text-slate-200 flex items-center justify-between gap-1.5 transition"
                >
                  <span className="font-mono truncate">_textures.rx3</span>
                  <span className="text-[10px] font-mono text-pitch-400 shrink-0 flex items-center gap-1">
                    {formatBytes(estTexBytes)}
                    <Download className="w-3 h-3" />
                  </span>
                </button>
              </div>
            )}

            {/* Install Path Helper */}
            <div className="rounded-lg bg-surface-2/80 border border-white/[0.06] px-2.5 py-2 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="block text-[10px] uppercase tracking-wider text-slate-500">
                  Android Install Folder
                </span>
                <code className="block text-[11px] font-mono text-slate-300 truncate">
                  {INSTALL_PATH}
                </code>
              </div>
              <button
                type="button"
                onClick={handleCopyInstallPath}
                className="p-1.5 rounded-md bg-surface-3 hover:bg-white/10 text-slate-300 shrink-0 transition"
                title="Copy Android install path"
              >
                {copiedPath ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-pitch-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
            </div>

            {/* Expandable Build Log */}
            {compiled.result && (
              <div className="rounded-lg bg-surface-0/70 border border-white/[0.06] overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowLogs((v) => !v)}
                  className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-mono text-slate-400 hover:text-slate-200 transition"
                >
                  <span className="flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-pitch-400" />
                    Verified Mobile RX3 · {compiled.result.stats.weldedVerts} verts ·{' '}
                    {compiled.result.stats.mipLevels} mips
                  </span>
                  {showLogs ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>
                {showLogs && (
                  <div className="px-3 pb-2.5 pt-1 border-t border-white/[0.06] font-mono text-[10px] leading-relaxed text-slate-400 space-y-1">
                    {compiled.result.logs.map((line, idx) => (
                      <div key={idx} className="break-all">
                        <span className="text-pitch-500/70">&gt;</span> {line}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
};
