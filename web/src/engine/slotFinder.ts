import JSZip from 'jszip';
import {
  computeSmoothNormals,
  computeTangents,
  fixWinding,
  generateUvSphere,
} from './geometry';
import {
  buildMobileModelBytes,
  buildMobileTexturesBytes,
  STOCK_RADIUS,
} from './rx3';
import { createFlatNormal, generateMipChain } from './textures';
import type { RgbaImage } from './types';

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  let r = 0, g = 0, b = 0;
  switch (i % 6) {
    case 0: r = v; g = t; b = p; break;
    case 1: r = q; g = v; b = p; break;
    case 2: r = p; g = v; b = t; break;
    case 3: r = p; g = q; b = v; break;
    case 4: r = t; g = p; b = v; break;
    case 5: r = v; g = p; b = q; break;
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

/** Browser port of fifa16_rx3/slot_finder.py: number_texture(n, size). */
export function renderSlotNumberTexture(n: number, size = 512): RgbaImage {
  const [r, g, b] = hsvToRgb((n * 0.618034) % 1.0, 0.55, 0.95);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Background color
  ctx.fillStyle = `rgb(${r},${g},${b})`;
  ctx.fillRect(0, 0, size, size);

  // Render number onto temporary tile and squeeze horizontally 2x (equirectangular correction)
  const label = String(n);
  const tileCanvas = document.createElement('canvas');
  tileCanvas.width = size;
  tileCanvas.height = Math.floor(size / 2);
  const tctx = tileCanvas.getContext('2d')!;
  const fontSize = Math.floor(size * 0.30);
  tctx.font = `900 ${fontSize}px Inter, system-ui, -apple-system, sans-serif`;
  tctx.textAlign = 'center';
  tctx.textBaseline = 'middle';
  tctx.lineJoin = 'round';
  const strokeW = Math.max(4, Math.round(size * 0.032));

  const cx = tileCanvas.width / 2;
  const cy = tileCanvas.height * 0.44;
  tctx.lineWidth = strokeW;
  tctx.strokeStyle = '#000000';
  tctx.strokeText(label, cx, cy);
  tctx.fillStyle = '#ffffff';
  tctx.fillText(label, cx, cy);

  // Pool-ball style underline so 6/9, 16/91 are unambiguous
  const metrics = tctx.measureText(label);
  const tw = Math.max(fontSize * 0.6, metrics.width);
  const ux = cx - tw * 0.46;
  const uw = tw * 0.92;
  const uy = cy + fontSize * 0.44;
  const uh = Math.max(4, Math.round(size * 0.028));
  const pad = Math.max(2, Math.round(size * 0.012));

  tctx.fillStyle = '#000000';
  tctx.fillRect(ux - pad, uy - pad, uw + pad * 2, uh + pad * 2);
  tctx.fillStyle = '#ffffff';
  tctx.fillRect(ux, uy, uw, uh);

  const drawW = Math.max(1, Math.round((tw + strokeW * 2) * 0.5));
  const drawH = Math.round(tileCanvas.height * 0.56);
  const srcX = Math.max(0, Math.floor(cx - (tw + strokeW * 2) / 2));
  const srcW = Math.min(tileCanvas.width - srcX, Math.ceil(tw + strokeW * 2));

  const rows = [0.30, 0.52, 0.74];
  rows.forEach((v, rowIdx) => {
    for (let k = 0; k < 4; k++) {
      const u = (k + 0.5 * (rowIdx % 2) + 0.25) / 4;
      const x = Math.floor(u * size - drawW / 2);
      const y = Math.floor(v * size - drawH / 2);
      for (const dx of [x, x - size, x + size]) {
        if (dx + drawW < 0 || dx > size) continue;
        ctx.drawImage(tileCanvas, srcX, 0, srcW, tileCanvas.height, dx, y, drawW, drawH);
      }
    }
  });

  // Thin black tropical spin rings
  const ringH = Math.max(2, Math.round(size * 0.012));
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, Math.floor(0.12 * size) - Math.floor(ringH / 2), size, ringH);
  ctx.fillRect(0, Math.floor(0.88 * size) - Math.floor(ringH / 2), size, ringH);

  const idata = ctx.getImageData(0, 0, size, size);
  for (let i = 3; i < idata.data.length; i += 4) idata.data[i] = 255;

  return {
    width: size,
    height: size,
    data: idata.data,
    name: `slot_${n}_color`,
    sourceFormat: 'Slot Finder',
  };
}

export async function buildSlotFinderPackZip(
  first: number,
  last: number,
  size: 256 | 512,
  includeFolderPath: boolean,
  onProgress?: (done: number, total: number, currentSlot: number) => void,
): Promise<Blob> {
  const start = Math.max(0, Math.min(first, last));
  const end = Math.max(start, Math.max(first, last));
  const total = end - start + 1;

  // Shared sphere model RX3 (identical for every slot)
  const sphere = generateUvSphere(24, 48, STOCK_RADIUS);
  const wound = fixWinding(sphere.positions, sphere.indices);
  const nrm = computeSmoothNormals(sphere.positions, wound.indices);
  const tan = computeTangents(sphere.positions, sphere.uvs, nrm, wound.indices);
  const modelBytes = buildMobileModelBytes(
    sphere.positions,
    nrm,
    tan,
    sphere.uvs,
    wound.indices,
  );
  const flatNormalMips = generateMipChain(createFlatNormal(size));

  const zip = new JSZip();
  const prefix = includeFolderPath ? 'data/sceneassets/ball/' : '';

  for (let n = start; n <= end; n++) {
    const colImg = renderSlotNumberTexture(n, size);
    const colMips = generateMipChain(colImg);
    const texBytes = buildMobileTexturesBytes([colMips, flatNormalMips]);
    zip.file(`${prefix}ball_${n}.rx3`, modelBytes);
    zip.file(`${prefix}ball_${n}_textures.rx3`, texBytes);

    onProgress?.(n - start + 1, total, n);
    // Yield to browser paint loop every 2 slots so UI progress bar stays buttery smooth
    if ((n - start) % 2 === 1) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 4 } });
}
