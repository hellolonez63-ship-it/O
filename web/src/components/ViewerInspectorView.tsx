import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Binary,
  CheckCircle2,
  Download,
  FileBox,
  Image as ImageIcon,
  Info,
  Loader2,
  Sparkles,
  Upload,
} from 'lucide-react';
import { convertToMobileRx3, triggerDownload } from '../engine/converter';
import { exportMeshToGlb, exportMeshToObjZip } from '../engine/exporters';
import { generateDemoBallAssets } from '../engine/geometry';
import {
  ALL_ACCEPT_ATTR,
  classifyDroppedFiles,
  decodeImageFile,
  loadAnyModelFile,
  loadRx3TextureArchive,
} from '../engine/importers';
import { STOCK_RADIUS } from '../engine/rx3';
import { rgbaToDataUrl, rgbaToPngBlob } from '../engine/textures';
import type {
  ConversionResult,
  MeshData,
  RgbaImage,
  Rx3ParsedModel,
  Rx3ParsedTextures,
} from '../engine/types';
import type { ConverterSeedPayload } from './ConverterView';
import { Viewport3D, type ViewportMeshInput } from './Viewport3D';

interface ViewerInspectorViewProps {
  incomingResult?: ConversionResult | null;
  onSendToConverter: (payload: ConverterSeedPayload) => void;
}

type InspectorTab = 'overview' | 'textures' | 'chunks';

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export const ViewerInspectorView: React.FC<ViewerInspectorViewProps> = ({
  incomingResult,
  onSendToConverter,
}) => {
  const [mesh, setMesh] = useState<MeshData | null>(null);
  const [parsedModel, setParsedModel] = useState<Rx3ParsedModel | null>(null);
  const [parsedTextures, setParsedTextures] = useState<Rx3ParsedTextures | null>(null);
  const [colorImg, setColorImg] = useState<RgbaImage | null>(null);
  const [normalImg, setNormalImg] = useState<RgbaImage | null>(null);
  const [tab, setTab] = useState<InspectorTab>('overview');
  const [selectedTexIdx, setSelectedTexIdx] = useState(0);
  const [selectedMipIdx, setSelectedMipIdx] = useState(0);
  const [exporting, setExporting] = useState<'glb' | 'obj' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Load incoming compiled RX3 when user clicks "Inspect RX3 Chunks" from Converter
  useEffect(() => {
    if (!incomingResult) return;
    const pm = incomingResult.parsedModel;
    const pt = incomingResult.parsedTextures;
    setMesh({
      positions: pm.positions,
      uvs: pm.uvs,
      indices: pm.indices,
      normals: pm.normals,
      tangents: pm.tangents,
      hasOriginalUvs: true,
      sourceName: incomingResult.modelFileName,
      sourceFormat: pm.isMobileLayout ? 'RX3 (Mobile)' : 'RX3 (PC / Legacy)',
      warnings: [],
    });
    setParsedModel(pm);
    setParsedTextures(pt);
    setColorImg(pt.textures[0]?.mips[0] ?? null);
    setNormalImg(pt.textures[1]?.mips[0] ?? null);
    setSelectedTexIdx(0);
    setSelectedMipIdx(0);
    setTab('chunks');
    setError(null);
  }, [incomingResult]);

  // Seed with a compiled demo RX3 if nothing loaded yet
  useEffect(() => {
    if (mesh || incomingResult) return;
    const demo = generateDemoBallAssets(512);
    const compiled = convertToMobileRx3(demo.mesh, demo.color, demo.normal, {
      ballId: 1,
      textureSize: 512,
      radius: STOCK_RADIUS,
      keepSourceScale: false,
      flipV: false,
      flipNormalY: false,
      autoDxt5nm: true,
      includeFolderPath: false,
    });
    const pm = compiled.parsedModel;
    const pt = compiled.parsedTextures;
    setMesh({
      positions: pm.positions,
      uvs: pm.uvs,
      indices: pm.indices,
      normals: pm.normals,
      tangents: pm.tangents,
      hasOriginalUvs: true,
      sourceName: 'ball_1.rx3 (Demo)',
      sourceFormat: 'RX3 (Mobile)',
      warnings: [],
    });
    setParsedModel(pm);
    setParsedTextures(pt);
    setColorImg(pt.textures[0]?.mips[0] ?? null);
    setNormalImg(pt.textures[1]?.mips[0] ?? null);
  }, [mesh, incomingResult]);

  const handleFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setError(null);
    try {
      const classified = await classifyDroppedFiles(files);

      let nextMesh = mesh;
      let nextParsedModel = parsedModel;
      let nextParsedTextures = parsedTextures;
      let nextColor = colorImg;
      let nextNormal = normalImg;

      if (classified.modelFile) {
        const bundle = await loadAnyModelFile(
          classified.modelFile,
          classified.mtlFile,
          classified.companionMap,
        );
        nextMesh = bundle.mesh;
        nextParsedModel = bundle.parsedRx3Model ?? null;
        if (!classified.rx3TextureFile) {
          nextParsedTextures = null;
        }
        if (bundle.mesh.extractedColor && !classified.colorFile && !classified.rx3TextureFile) {
          nextColor = bundle.mesh.extractedColor;
          nextNormal = bundle.mesh.extractedNormal ?? null;
        } else if (!classified.colorFile && !classified.rx3TextureFile) {
          nextColor = null;
          nextNormal = null;
        }
      }

      if (classified.rx3TextureFile) {
        const texBundle = await loadRx3TextureArchive(classified.rx3TextureFile);
        nextParsedTextures = texBundle.parsed;
        if (texBundle.color) nextColor = texBundle.color;
        if (texBundle.normal) nextNormal = texBundle.normal;
        setSelectedTexIdx(0);
        setSelectedMipIdx(0);
      }

      if (classified.colorFile) {
        nextColor = await decodeImageFile(classified.colorFile);
      }
      if (classified.normalFile) {
        nextNormal = await decodeImageFile(classified.normalFile);
      }

      if (
        !classified.modelFile &&
        !classified.rx3TextureFile &&
        !classified.colorFile &&
        !classified.normalFile
      ) {
        throw new Error(
          `Unsupported file(s): ${classified.unsupportedFiles.map((f) => f.name).join(', ')}`,
        );
      }

      setMesh(nextMesh);
      setParsedModel(nextParsedModel);
      setParsedTextures(nextParsedTextures);
      setColorImg(nextColor);
      setNormalImg(nextNormal);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const viewportMesh = useMemo<ViewportMeshInput | null>(() => {
    if (!mesh) return null;
    return {
      positions: mesh.positions,
      uvs: mesh.uvs,
      indices: mesh.indices,
      normals: mesh.normals,
      label: mesh.sourceName,
      formatBadge: mesh.sourceFormat,
    };
  }, [mesh]);

  // All inspectable textures (from RX3 archive or standalone/embedded images)
  const inspectableTextures = useMemo(() => {
    if (parsedTextures && parsedTextures.textures.length > 0) {
      return parsedTextures.textures;
    }
    const list: Array<{
      name: string;
      width: number;
      height: number;
      formatName: string;
      mipCount: number;
      mips: RgbaImage[];
    }> = [];
    if (colorImg) {
      list.push({
        name: colorImg.name || 'Color Texture',
        width: colorImg.width,
        height: colorImg.height,
        formatName: colorImg.sourceFormat || 'Image',
        mipCount: 1,
        mips: [colorImg],
      });
    }
    if (normalImg) {
      list.push({
        name: normalImg.name || 'Normal Map',
        width: normalImg.width,
        height: normalImg.height,
        formatName: normalImg.sourceFormat || 'Image',
        mipCount: 1,
        mips: [normalImg],
      });
    }
    return list;
  }, [parsedTextures, colorImg, normalImg]);

  const activeTex = inspectableTextures[Math.min(selectedTexIdx, Math.max(0, inspectableTextures.length - 1))];
  const activeMip = activeTex?.mips[Math.min(selectedMipIdx, Math.max(0, activeTex.mips.length - 1))];
  const activeMipUrl = useMemo(() => (activeMip ? rgbaToDataUrl(activeMip) : ''), [activeMip]);

  const handleExportGlb = async () => {
    if (!mesh) return;
    setExporting('glb');
    setError(null);
    try {
      const stem = mesh.sourceName.replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_') || 'fifa_ball';
      const blob = await exportMeshToGlb(mesh, colorImg, normalImg, stem);
      triggerDownload(blob, `${stem}.glb`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(null);
    }
  };

  const handleExportObjZip = async () => {
    if (!mesh) return;
    setExporting('obj');
    setError(null);
    try {
      const stem = mesh.sourceName.replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_') || 'fifa_ball';
      const blob = await exportMeshToObjZip(mesh, colorImg, normalImg, stem);
      triggerDownload(blob, `${stem}_obj.zip`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className="flex flex-col lg:flex-row lg:h-full w-full lg:overflow-hidden">
      {/* Main 3D Stage */}
      <div className="relative h-[44vh] min-h-[300px] max-h-[480px] lg:h-full lg:max-h-none lg:flex-1 border-b lg:border-b-0 lg:border-r border-white/[0.07]">
        <Viewport3D
          mesh={viewportMesh}
          colorTexture={colorImg}
          normalTexture={normalImg}
          onDropFiles={handleFiles}
          emptyHint="Drop any .zip/.vpk/.bsa/.ba2/.img/.szs/.big/.cpk archive, .rx3, .blend, .nif, .bfres, .step/.iges, .hgt, .nii.gz, or 180+ 3D/texture formats"
          topLeftSlot={
            mesh ? (
              <div className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-surface-1/85 backdrop-blur-md border border-white/10 text-xs">
                <FileBox className="w-3.5 h-3.5 text-pitch-400" />
                <span className="font-medium text-slate-100 truncate max-w-[180px]">
                  {mesh.sourceName}
                </span>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-pitch-500/15 text-pitch-300">
                  {mesh.sourceFormat}
                </span>
              </div>
            ) : null
          }
        />
      </div>

      {/* Right Inspector Drawer */}
      <aside className="w-full lg:w-[420px] xl:w-[450px] bg-surface-1 flex flex-col lg:overflow-hidden">
        {/* Top File Drop & Action Bar */}
        <div className="p-3.5 border-b border-white/[0.07] space-y-2.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex-1 py-2 px-3 rounded-lg bg-surface-2 hover:bg-surface-3 border border-white/10 hover:border-pitch-500/40 text-xs font-medium text-slate-100 flex items-center justify-center gap-2 transition"
            >
              <Upload className="w-3.5 h-3.5 text-pitch-400" />
              Open .ZIP / 3D / RX3
            </button>
            {mesh && (
              <button
                type="button"
                onClick={() =>
                  onSendToConverter({
                    mesh,
                    color: colorImg,
                    normal: normalImg,
                    nonce: Date.now(),
                  })
                }
                className="py-2 px-3 rounded-lg bg-pitch-500 hover:bg-pitch-400 text-surface-0 text-xs font-semibold flex items-center gap-1.5 transition shrink-0"
              >
                Convert <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Reverse Export: .RX3 -> .GLB / .OBJ for Blender & Prisma3D */}
          {mesh && (
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={exporting !== null}
                onClick={handleExportGlb}
                className="py-1.5 px-2.5 rounded-lg bg-surface-2 hover:bg-surface-3 disabled:opacity-50 border border-white/10 hover:border-sky-400/40 text-[11px] font-medium text-slate-200 flex items-center justify-center gap-1.5 transition"
                title="Export 3D model + embedded textures as .glb (Blender / Prisma3D Android)"
              >
                {exporting === 'glb' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
                ) : (
                  <Download className="w-3.5 h-3.5 text-sky-400" />
                )}
                Export .GLB
              </button>
              <button
                type="button"
                disabled={exporting !== null}
                onClick={handleExportObjZip}
                className="py-1.5 px-2.5 rounded-lg bg-surface-2 hover:bg-surface-3 disabled:opacity-50 border border-white/10 hover:border-indigo-400/40 text-[11px] font-medium text-slate-200 flex items-center justify-center gap-1.5 transition"
                title="Export .obj + .mtl + PNG textures in a ZIP"
              >
                {exporting === 'obj' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                ) : (
                  <Download className="w-3.5 h-3.5 text-indigo-400" />
                )}
                Export .OBJ + PNGs
              </button>
            </div>
          )}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={ALL_ACCEPT_ATTR}
            className="hidden"
            onChange={(e) => {
              if (e.target.files) handleFiles(Array.from(e.target.files));
              e.target.value = '';
            }}
          />

          <p className="text-[11px] text-slate-500 font-mono text-center">
            Tip: Select both <span className="text-slate-300">ball_N.rx3</span> &amp;{' '}
            <span className="text-slate-300">ball_N_textures.rx3</span> together
          </p>

          {error && (
            <div className="p-2 rounded-lg bg-red-500/10 border border-red-500/30 flex items-start gap-2 text-xs text-red-300">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
              <span>{error}</span>
            </div>
          )}

          {/* Inspector Sub-tabs */}
          <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-surface-0 border border-white/[0.07]">
            {(
              [
                { id: 'overview', label: 'Overview', icon: Info },
                { id: 'textures', label: `Textures (${inspectableTextures.length})`, icon: ImageIcon },
                { id: 'chunks', label: 'RX3 Chunks', icon: Binary },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`py-1.5 px-2 rounded-md text-[11px] font-medium flex items-center justify-center gap-1.5 transition ${
                    tab === t.id
                      ? 'bg-surface-2 text-pitch-400 border border-white/10'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Scrollable Inspector Content */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {tab === 'overview' && mesh && (
            <>
              {/* Compatibility Status Card */}
              <div
                className={`rounded-xl p-3 border ${
                  parsedModel?.isMobileLayout
                    ? 'bg-pitch-500/10 border-pitch-500/30'
                    : 'bg-surface-2 border-white/10'
                }`}
              >
                <div className="flex items-center gap-2">
                  {parsedModel?.isMobileLayout ? (
                    <CheckCircle2 className="w-4 h-4 text-pitch-400 shrink-0" />
                  ) : (
                    <Sparkles className="w-4 h-4 text-sky-400 shrink-0" />
                  )}
                  <span className="text-xs font-semibold text-white">
                    {parsedModel?.isMobileLayout
                      ? 'FIFA 16 Mobile Ready (RGBA8 / 20B Stride)'
                      : `${mesh.sourceFormat} — Ready to Convert`}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                  {parsedModel?.isMobileLayout
                    ? 'Matches stock com.ea.gp.fifaworld vertex layout (4f16 + 3s10n + 2f16) and renderable object binding.'
                    : 'Click "Convert →" above to repackage this mesh into the FIFA 16 Mobile Android engine format.'}
                </p>
              </div>

              {/* Metrics Grid */}
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg bg-surface-2 border border-white/[0.06] p-2.5">
                  <span className="text-[10px] uppercase tracking-wider text-slate-500">Vertices</span>
                  <p className="text-base font-mono font-semibold text-white mt-0.5">
                    {(mesh.positions.length / 3).toLocaleString()}
                  </p>
                </div>
                <div className="rounded-lg bg-surface-2 border border-white/[0.06] p-2.5">
                  <span className="text-[10px] uppercase tracking-wider text-slate-500">Triangles</span>
                  <p className="text-base font-mono font-semibold text-white mt-0.5">
                    {Math.floor(mesh.indices.length / 3).toLocaleString()}
                  </p>
                </div>
                {parsedModel && (
                  <>
                    <div className="rounded-lg bg-surface-2 border border-white/[0.06] p-2.5">
                      <span className="text-[10px] uppercase tracking-wider text-slate-500">
                        Mean Radius
                      </span>
                      <p className="text-base font-mono font-semibold text-white mt-0.5">
                        {parsedModel.meanRadius.toFixed(2)}
                        <span className="text-[10px] text-slate-500 ml-1">(stock 10)</span>
                      </p>
                    </div>
                    <div className="rounded-lg bg-surface-2 border border-white/[0.06] p-2.5">
                      <span className="text-[10px] uppercase tracking-wider text-slate-500">
                        Outward Winding
                      </span>
                      <p
                        className={`text-base font-mono font-semibold mt-0.5 ${
                          parsedModel.outwardRatio > 0.95 ? 'text-pitch-400' : 'text-amber-400'
                        }`}
                      >
                        {(parsedModel.outwardRatio * 100).toFixed(1)}%
                      </p>
                    </div>
                  </>
                )}
              </div>

              {/* RX3 Vertex Format & Names */}
              {parsedModel && (
                <div className="space-y-2.5">
                  <div>
                    <span className="block text-[11px] font-medium text-slate-400 mb-1">
                      Vertex Format Descriptor (Stride: {parsedModel.stride} B)
                    </span>
                    <div className="rounded-lg bg-surface-0 border border-white/[0.07] p-2.5 font-mono text-[11px] text-pitch-300 break-all">
                      {parsedModel.vertexFormat}
                    </div>
                  </div>

                  {parsedModel.objectNames.length > 0 && (
                    <div>
                      <span className="block text-[11px] font-medium text-slate-400 mb-1">
                        Object Bindings
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {parsedModel.objectNames.map((n, i) => (
                          <span
                            key={i}
                            className="px-2 py-1 rounded bg-surface-2 border border-white/10 font-mono text-[11px] text-slate-200"
                          >
                            {n}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {parsedModel.textureNames.length > 0 && (
                    <div>
                      <span className="block text-[11px] font-medium text-slate-400 mb-1">
                        Referenced Texture Names
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {parsedModel.textureNames.map((n, i) => (
                          <span
                            key={i}
                            className="px-2 py-1 rounded bg-indigo-500/15 border border-indigo-500/25 font-mono text-[11px] text-indigo-300"
                          >
                            {n}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {tab === 'textures' && (
            <>
              {inspectableTextures.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/10 p-6 text-center text-xs text-slate-400">
                  No textures loaded. Drop a <span className="font-mono text-slate-200">*_textures.rx3</span>,{' '}
                  <span className="font-mono text-slate-200">.dds</span>, or{' '}
                  <span className="font-mono text-slate-200">.png</span> onto the 3D viewport.
                </div>
              ) : (
                <div className="space-y-3">
                  {/* Texture Selector Pills */}
                  <div className="flex flex-wrap gap-1.5">
                    {inspectableTextures.map((t, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => {
                          setSelectedTexIdx(idx);
                          setSelectedMipIdx(0);
                        }}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-mono border transition ${
                          selectedTexIdx === idx
                            ? 'bg-pitch-500/20 border-pitch-500/40 text-pitch-300'
                            : 'bg-surface-2 border-white/10 text-slate-400 hover:text-white'
                        }`}
                      >
                        {t.name}
                      </button>
                    ))}
                  </div>

                  {activeTex && activeMip && (
                    <div className="rounded-xl bg-surface-2 border border-white/10 p-3 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <p className="text-xs font-mono font-semibold text-white">
                            {activeTex.name}
                          </p>
                          <p className="text-[11px] font-mono text-slate-400">
                            {activeMip.width}×{activeMip.height} · {activeTex.formatName} ·{' '}
                            {activeTex.mipCount} mip{activeTex.mipCount === 1 ? '' : 's'}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            const blob = await rgbaToPngBlob(activeMip);
                            triggerDownload(blob, `${activeTex.name.replace(/[^\w.-]+/g, '_')}.png`);
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-surface-3 hover:bg-white/10 border border-white/10 text-xs text-slate-200 flex items-center gap-1.5 transition"
                        >
                          <Download className="w-3.5 h-3.5 text-pitch-400" />
                          PNG
                        </button>
                      </div>

                      <div className="rounded-lg overflow-hidden checker-bg border border-white/10 aspect-square flex items-center justify-center">
                        <img
                          src={activeMipUrl}
                          alt={activeTex.name}
                          className="max-w-full max-h-full object-contain"
                          style={{ imageRendering: activeMip.width <= 64 ? 'pixelated' : 'auto' }}
                        />
                      </div>

                      {/* Mipmap Strip */}
                      {activeTex.mips.length > 1 && (
                        <div>
                          <span className="block text-[10px] uppercase tracking-wider text-slate-500 mb-1.5">
                            Mipmap Chain ({activeTex.mips.length} levels)
                          </span>
                          <div className="flex flex-wrap gap-1">
                            {activeTex.mips.map((m, mi) => (
                              <button
                                key={mi}
                                type="button"
                                onClick={() => setSelectedMipIdx(mi)}
                                className={`px-2 py-1 rounded text-[10px] font-mono border transition ${
                                  selectedMipIdx === mi
                                    ? 'bg-pitch-500/20 border-pitch-500/50 text-pitch-300'
                                    : 'bg-surface-0 border-white/10 text-slate-400 hover:text-white'
                                }`}
                              >
                                L{mi} ({m.width}²)
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {tab === 'chunks' && (
            <div className="space-y-4">
              {!parsedModel && !parsedTextures ? (
                <div className="rounded-xl border border-dashed border-white/10 p-6 text-center text-xs text-slate-400">
                  Binary chunk inspection is available for <span className="font-mono text-pitch-400">.rx3</span> files.
                  Drop an RX3 model or texture file — or convert your current model first!
                </div>
              ) : (
                <>
                  {parsedModel && (
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-semibold text-slate-200">
                          Model RX3 ({parsedModel.magic} v{parsedModel.version})
                        </span>
                        <span className="text-[11px] font-mono text-slate-400">
                          {formatBytes(parsedModel.fileSize)} · {parsedModel.chunks.length} chunks
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {parsedModel.chunks.map((c, idx) => {
                          const pct = Math.max(2, (c.size / parsedModel.totalSize) * 100);
                          return (
                            <div
                              key={idx}
                              className="rounded-lg bg-surface-2 border border-white/[0.06] p-2 font-mono text-[11px]"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-pitch-400">{c.hexId}</span>
                                <span className="text-slate-200 truncate flex-1 text-right">
                                  {c.label}
                                </span>
                              </div>
                              <div className="flex items-center justify-between text-[10px] text-slate-500 mt-1">
                                <span>offset 0x{c.offset.toString(16).toUpperCase().padStart(6, '0')}</span>
                                <span>{formatBytes(c.size)}</span>
                              </div>
                              <div className="h-1 rounded-full bg-surface-0 mt-1.5 overflow-hidden">
                                <div
                                  className="h-full bg-pitch-500/70 rounded-full"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {parsedTextures && (
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-semibold text-slate-200">
                          Textures RX3 ({parsedTextures.magic} v{parsedTextures.version})
                        </span>
                        <span className="text-[11px] font-mono text-slate-400">
                          {formatBytes(parsedTextures.fileSize)} · {parsedTextures.chunks.length} chunks
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {parsedTextures.chunks.map((c, idx) => {
                          const pct = Math.max(2, (c.size / parsedTextures.totalSize) * 100);
                          return (
                            <div
                              key={idx}
                              className="rounded-lg bg-surface-2 border border-white/[0.06] p-2 font-mono text-[11px]"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-indigo-400">{c.hexId}</span>
                                <span className="text-slate-200 truncate flex-1 text-right">
                                  {c.label}
                                </span>
                              </div>
                              <div className="flex items-center justify-between text-[10px] text-slate-500 mt-1">
                                <span>offset 0x{c.offset.toString(16).toUpperCase().padStart(6, '0')}</span>
                                <span>{formatBytes(c.size)}</span>
                              </div>
                              <div className="h-1 rounded-full bg-surface-0 mt-1.5 overflow-hidden">
                                <div
                                  className="h-full bg-indigo-400/70 rounded-full"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
