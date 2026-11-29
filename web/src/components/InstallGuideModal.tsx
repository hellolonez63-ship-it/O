import React, { useState } from 'react';
import { CheckCircle2, Copy, Smartphone, X } from 'lucide-react';

interface InstallGuideModalProps {
  open: boolean;
  onClose: () => void;
}

const PATH = 'Android/data/com.ea.gp.fifaworld/data/sceneassets/ball/';

export const InstallGuideModal: React.FC<InstallGuideModalProps> = ({ open, onClose }) => {
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText(PATH);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl bg-surface-1 border border-white/10 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Smartphone className="w-5 h-5 text-pitch-400" />
            <h3 className="text-base font-semibold text-white">FIFA 16 Mobile Install &amp; Format Guide</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs text-slate-300 leading-relaxed max-h-[75vh] overflow-y-auto">
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-pitch-400 mb-1.5">
              1. Where to install on Android
            </h4>
            <p className="mb-2">
              Copy both <code className="font-mono text-white">ball_&lt;id&gt;.rx3</code> and{' '}
              <code className="font-mono text-white">ball_&lt;id&gt;_textures.rx3</code> into:
            </p>
            <div className="flex items-center justify-between gap-2 rounded-lg bg-surface-0 border border-white/10 px-3 py-2 font-mono text-[11px] text-pitch-300">
              <span className="truncate">{PATH}</span>
              <button
                type="button"
                onClick={copyPath}
                className="px-2 py-1 rounded bg-surface-2 hover:bg-surface-3 text-slate-200 flex items-center gap-1 shrink-0 transition"
              >
                {copied ? <CheckCircle2 className="w-3.5 h-3.5 text-pitch-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="text-slate-400 mt-2">
              Team ball IDs come from <code className="font-mono text-slate-300">data/db/fifa_ng_db.db</code>.
              If you aren&apos;t sure which ID your match uses, generate a pack in the{' '}
              <strong className="text-white">Slot Finder</strong> tab!
            </p>
          </div>

          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-pitch-400 mb-1.5">
              2. Why Mobile RX3 is different from PC FIFA
            </h4>
            <ul className="list-disc pl-4 space-y-1 text-slate-300">
              <li>
                The Android FIFA 14/16 engine cannot sample PC DXT1/DXT5 textures (balls show up
                plain white/shiny). This converter writes stock uncompressed{' '}
                <strong className="text-white">RGBA8</strong> (<code className="font-mono">ball_cm</code> +{' '}
                <code className="font-mono">ball_nm.Raster</code>) with a full mipmap chain.
              </li>
              <li>
                Model vertices are packed to the exact 20-byte mobile stride:{' '}
                <code className="font-mono text-slate-200">4f16 pos · 3s10n nrm · 3s10n tan · 2f16 uv</code>,
                material <code className="font-mono text-slate-200">ball_.FxRenderableSimple</code>,
                radius <code className="font-mono text-slate-200">10.0</code>, and outward CCW winding.
              </li>
              <li>
                Older EA normal maps using <strong className="text-white">DXT5nm</strong> swizzle (X in
                alpha, R=255) are automatically detected and swizzled back so shading never looks dark on one side.
              </li>
            </ul>
          </div>

          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-pitch-400 mb-1.5">
              3. Supported Formats (100% In-Browser)
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono text-[11px]">
              <div className="rounded-lg bg-surface-2 border border-white/[0.06] p-2.5">
                <span className="block text-[10px] uppercase text-slate-500 mb-1">
                  3D Models (18 Formats + .ZIP)
                </span>
                <span className="text-slate-200">
                  .zip archives, .rx3 (Mobile &amp; PC), .glb, .gltf (+ .bin), .obj (+ .mtl), .fbx,
                  .usdz, .3mf, .amf, .kmz, .stl, .ply, .dae, .3ds, .wrl/.vrml, .vtk, .lwo, .md2, .off
                </span>
              </div>
              <div className="rounded-lg bg-surface-2 border border-white/[0.06] p-2.5">
                <span className="block text-[10px] uppercase text-slate-500 mb-1">
                  Textures (up to 4096×4096)
                </span>
                <span className="text-slate-200">
                  .png, .jpg, .webp, .dds (DXT1/3/5/BC5/RGBA), .tga, .tif/.tiff, .bmp, *_textures.rx3
                </span>
              </div>
            </div>
            <p className="text-slate-400 mt-2">
              Everything runs 100% offline inside your browser — zero server uploads, zero file-size
              limits. In the <strong className="text-white">3D Viewer</strong> you can also export any{' '}
              <code className="font-mono text-slate-200">.rx3</code> back to{' '}
              <code className="font-mono text-slate-200">.glb</code> or{' '}
              <code className="font-mono text-slate-200">.obj + PNG</code> for Blender or Prisma3D on
              Android, and you can tap <strong className="text-white">Install App</strong> (or Chrome
              menu → <em>Add to Home screen</em>) to use RX3 Studio offline like a native app!
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
