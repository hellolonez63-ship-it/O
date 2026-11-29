import React, { useMemo, useState } from 'react';
import { Archive, Hash, Loader2, Sparkles } from 'lucide-react';
import { triggerDownload } from '../engine/converter';
import { generateUvSphere } from '../engine/geometry';
import { STOCK_RADIUS } from '../engine/rx3';
import { buildSlotFinderPackZip, renderSlotNumberTexture } from '../engine/slotFinder';
import { Viewport3D, type ViewportMeshInput } from './Viewport3D';

export const SlotFinderView: React.FC = () => {
  const [first, setFirst] = useState(0);
  const [last, setLast] = useState(25);
  const [previewSlot, setPreviewSlot] = useState(7);
  const [texSize, setTexSize] = useState<256 | 512>(256);
  const [includeFolderPath, setIncludeFolderPath] = useState(true);
  const [building, setBuilding] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; slot: number } | null>(
    null,
  );

  const sphere = useMemo(() => generateUvSphere(24, 48, STOCK_RADIUS), []);
  const viewportMesh = useMemo<ViewportMeshInput>(
    () => ({
      positions: sphere.positions,
      uvs: sphere.uvs,
      indices: sphere.indices,
      label: `ball_${previewSlot}.rx3`,
      formatBadge: 'Slot Finder',
    }),
    [sphere, previewSlot],
  );

  const previewTex = useMemo(() => renderSlotNumberTexture(previewSlot, 512), [previewSlot]);

  const count = Math.max(1, Math.min(200, Math.abs(last - first) + 1));
  // Rough zipped size estimate: 256 -> ~90KB/slot zipped, 512 -> ~240KB/slot zipped
  const estMb = ((count * (texSize === 256 ? 0.095 : 0.28))).toFixed(1);

  const handleBuild = async () => {
    const lo = Math.max(0, Math.min(first, last));
    const hi = Math.min(lo + 199, Math.max(first, last));
    setBuilding(true);
    setProgress({ done: 0, total: hi - lo + 1, slot: lo });
    try {
      const zip = await buildSlotFinderPackZip(
        lo,
        hi,
        texSize,
        includeFolderPath,
        (done, total, slot) => setProgress({ done, total, slot }),
      );
      triggerDownload(zip, `fifa16_slot_finder_${lo}-${hi}.zip`);
    } finally {
      setBuilding(false);
    }
  };

  return (
    <div className="flex flex-col lg:flex-row lg:h-full w-full lg:overflow-hidden">
      {/* 3D Live Preview of Numbered Slot Ball */}
      <div className="relative h-[42vh] min-h-[300px] max-h-[460px] lg:h-full lg:max-h-none lg:flex-1 border-b lg:border-b-0 lg:border-r border-white/[0.07]">
        <Viewport3D
          mesh={viewportMesh}
          colorTexture={previewTex}
          normalTexture={null}
          topLeftSlot={
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-surface-1/85 backdrop-blur-md border border-white/10 text-xs">
              <Hash className="w-3.5 h-3.5 text-pitch-400" />
              <span className="font-mono font-semibold text-white">ball_{previewSlot}.rx3</span>
              <span className="text-[10px] text-slate-400">Live Preview</span>
            </div>
          }
        />
      </div>

      {/* Right Slot Finder Pack Controls */}
      <aside className="w-full lg:w-[410px] xl:w-[440px] bg-surface-1 p-5 overflow-y-auto space-y-5">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-pitch-500/15 border border-pitch-500/25 text-[11px] font-mono text-pitch-300 mb-2">
            <Sparkles className="w-3 h-3" /> slot_finder.py in Browser
          </div>
          <h2 className="text-lg font-semibold text-white">Ball Slot Finder Pack</h2>
          <p className="text-xs text-slate-400 mt-1 leading-relaxed">
            Not sure which <code className="text-slate-200 font-mono">ball_N.rx3</code> slot your
            FIFA 16 Mobile mod actually loads in a match? Generate numbered test balls, drop them
            into <code className="text-slate-200 font-mono">sceneassets/ball/</code>, start a match,
            and read the number printed right on the ball!
          </p>
        </div>

        {/* Interactive Preview Slot Slider */}
        <div className="rounded-xl bg-surface-2 border border-white/[0.07] p-3.5 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-300 font-medium">Preview Slot Number</span>
            <span className="font-mono text-pitch-400 font-semibold">#{previewSlot}</span>
          </div>
          <input
            type="range"
            min={Math.min(first, last)}
            max={Math.max(first, last)}
            value={Math.max(Math.min(first, last), Math.min(Math.max(first, last), previewSlot))}
            onChange={(e) => setPreviewSlot(parseInt(e.target.value, 10))}
            className="w-full accent-pitch-500 cursor-pointer"
          />
          <p className="text-[11px] text-slate-500">
            Underlined like pool balls (so 6 &amp; 9 are unmistakable) with black tropical spin rings.
          </p>
        </div>

        {/* Slot Range */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">First Slot</label>
            <input
              type="number"
              min={0}
              max={9999}
              value={first}
              onChange={(e) => setFirst(Math.max(0, parseInt(e.target.value || '0', 10) || 0))}
              className="w-full rounded-lg bg-surface-2 border border-white/10 focus:border-pitch-500/60 focus:outline-none px-3 py-2 text-sm font-mono text-white"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Last Slot</label>
            <input
              type="number"
              min={0}
              max={9999}
              value={last}
              onChange={(e) => setLast(Math.max(0, parseInt(e.target.value || '0', 10) || 0))}
              className="w-full rounded-lg bg-surface-2 border border-white/10 focus:border-pitch-500/60 focus:outline-none px-3 py-2 text-sm font-mono text-white"
            />
          </div>
        </div>

        {/* Quick Range Presets */}
        <div className="flex flex-wrap gap-1.5">
          {[
            { label: '0 – 25', a: 0, b: 25 },
            { label: '0 – 50', a: 0, b: 50 },
            { label: '1 – 100', a: 1, b: 100 },
            { label: '900 – 960', a: 900, b: 960 },
          ].map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => {
                setFirst(p.a);
                setLast(p.b);
                setPreviewSlot(p.a + 1);
              }}
              className="px-2.5 py-1 rounded-lg bg-surface-2 hover:bg-surface-3 border border-white/10 text-[11px] font-mono text-slate-300 transition"
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* Resolution */}
        <div>
          <label className="block text-[11px] text-slate-400 mb-1.5">Texture Resolution</label>
          <div className="grid grid-cols-2 gap-2">
            {([256, 512] as const).map((sz) => (
              <button
                key={sz}
                type="button"
                onClick={() => setTexSize(sz)}
                className={`py-2 px-3 rounded-lg border text-xs font-mono transition ${
                  texSize === sz
                    ? 'bg-pitch-500/20 border-pitch-500/50 text-pitch-300 font-semibold'
                    : 'bg-surface-2 border-white/10 text-slate-400 hover:text-white'
                }`}
              >
                {sz}×{sz} {sz === 256 ? '(Fast)' : '(Stock)'}
              </button>
            ))}
          </div>
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={includeFolderPath}
            onChange={(e) => setIncludeFolderPath(e.target.checked)}
            className="rounded accent-pitch-500"
          />
          <span>
            Wrap files inside <code className="font-mono text-slate-200">data/sceneassets/ball/</code>
          </span>
        </label>

        {/* Summary & Generate */}
        <div className="rounded-xl bg-surface-0/70 border border-white/[0.06] p-3 text-xs font-mono text-slate-400 flex items-center justify-between">
          <span>{count} slots ({count * 2} .rx3 files)</span>
          <span className="text-slate-300">~{estMb} MB ZIP</span>
        </div>

        {building && progress && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-mono text-pitch-300">
              <span>Building ball_{progress.slot}.rx3...</span>
              <span>
                {progress.done}/{progress.total}
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-surface-2 overflow-hidden">
              <div
                className="h-full bg-pitch-500 transition-all duration-150"
                style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }}
              />
            </div>
          </div>
        )}

        <button
          type="button"
          disabled={building}
          onClick={handleBuild}
          className="w-full py-2.5 px-4 rounded-xl bg-pitch-500 hover:bg-pitch-400 disabled:opacity-50 text-surface-0 font-semibold text-sm flex items-center justify-center gap-2 shadow-lg shadow-pitch-500/20 transition"
        >
          {building ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Generating Pack...
            </>
          ) : (
            <>
              <Archive className="w-4 h-4" />
              Generate Slot Finder ZIP ({count} balls)
            </>
          )}
        </button>
      </aside>
    </div>
  );
};
