import * as pako from 'pako';
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { TIFFLoader } from 'three/examples/jsm/loaders/TIFFLoader.js';
import { decodeAstc, decodeNut, decodePvr, decodeSgi, decodeTpl, decodeVtf } from './consoleTextures';
import { decodeDds, decodeDxt1, decodeDxt3, decodeDxt5, decodeTga } from './dds';
import {
  decodeBlp,
  decodeBntx,
  decodeBti,
  decodeCtpk,
  decodeDtx,
  decodeFsh,
  decodeGim,
  decodeGvr,
  decodeIffOrLbm,
  decodeIwi,
  decodePcx,
  decodePkm,
  decodeSpr,
  decodeTex0,
  decodeTexContainer,
  decodeTim,
  decodeTm2,
  decodeUtx,
  decodeWalOrMip,
  decodeXnb,
  decodeXvr,
} from './extraGameTextures';
import {
  decodeAseprite,
  decodeCineon,
  decodeDicom,
  decodeDpx,
  decodeFarbfeld,
  decodeFits,
  decodeIcns,
  decodeIcoOrCur,
  decodeNetpbm,
  decodePfm,
  decodePsdOrPsb,
  decodeQoi,
  decodeRadianceOrSoftimagePic,
  decodeSgiAlias,
  decodeSunRaster,
  decodeWbmp,
  decodeXbm,
  decodeXcf,
  decodeXpm,
  extractMergedPngFromZipDoc,
} from './extraProTextures';
import { parseFtexFile, parseTxdFile } from './gameFormats';
import type { RgbaImage } from './types';

export function createFlatNormal(size: number): RgbaImage {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 128;
    data[i + 1] = 128;
    data[i + 2] = 255;
    data[i + 3] = 255;
  }
  return { width: size, height: size, data, name: 'flat_normal', sourceFormat: 'Generated' };
}

export interface AutoNormalOptions {
  strength?: number;     // 0.5 .. 8.0, default 2.6
  smoothPasses?: number; // 0 .. 3, default 1
  invert?: boolean;      // invert height (bumps vs grooves)
}

/** Generate a seamless tangent-space normal map from a color texture using Sobel gradients. */
export function generateNormalFromColor(
  img: RgbaImage,
  opts: AutoNormalOptions = {},
): RgbaImage {
  const w = img.width;
  const h = img.height;
  const strength = opts.strength ?? 2.6;
  const smoothPasses = Math.max(0, Math.min(4, Math.round(opts.smoothPasses ?? 1)));
  const sign = opts.invert ? -1 : 1;

  // Luminance heightmap
  let height = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    height[i] =
      (0.299 * img.data[o] + 0.587 * img.data[o + 1] + 0.114 * img.data[o + 2]) / 255.0;
  }

  // Optional separable 3-tap box smoothing (wraps horizontally to avoid UV seam artifacts)
  if (smoothPasses > 0) {
    let tmp = new Float32Array(w * h);
    for (let pass = 0; pass < smoothPasses; pass++) {
      // Horizontal (wrap)
      for (let y = 0; y < h; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
          const xm = (x - 1 + w) % w;
          const xp = (x + 1) % w;
          tmp[row + x] = (height[row + xm] + height[row + x] * 2 + height[row + xp]) * 0.25;
        }
      }
      // Vertical (clamp)
      for (let y = 0; y < h; y++) {
        const ym = Math.max(0, y - 1) * w;
        const yc = y * w;
        const yp = Math.min(h - 1, y + 1) * w;
        for (let x = 0; x < w; x++) {
          height[yc + x] = (tmp[ym + x] + tmp[yc + x] * 2 + tmp[yp + x]) * 0.25;
        }
      }
    }
  }

  // 3x3 Sobel filter -> tangent-space normal (B=255, A=255 for FIFA Mobile)
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const ym = Math.max(0, y - 1) * w;
    const yc = y * w;
    const yp = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x++) {
      const xm = (x - 1 + w) % w;
      const xp = (x + 1) % w;

      const tl = height[ym + xm], t = height[ym + x], tr = height[ym + xp];
      const l = height[yc + xm], r = height[yc + xp];
      const bl = height[yp + xm], b = height[yp + x], br = height[yp + xp];

      const gx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const gy = (bl + 2 * b + br) - (tl + 2 * t + tr);

      let nx = -gx * strength * sign;
      let ny = -gy * strength * sign;
      const nz = 1.0;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;

      const dst = (yc + x) * 4;
      out[dst] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      out[dst + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
      out[dst + 2] = 255;
      out[dst + 3] = 255;
    }
  }

  return {
    width: w,
    height: h,
    data: out,
    name: `${(img.name || 'color').replace(/\.[^.]+$/, '')}_auto_normal.png`,
    sourceFormat: 'Auto Sobel',
  };
}

/** High-quality Lanczos-3 / area resize working in both browser and Node.js. */
export function resizeRgba(img: RgbaImage, targetW: number, targetH: number): RgbaImage {
  if (img.width === targetW && img.height === targetH) {
    return {
      width: targetW,
      height: targetH,
      data: new Uint8ClampedArray(img.data),
      name: img.name,
      sourceFormat: img.sourceFormat,
    };
  }

  // Use Canvas2D if available in browser for fast hardware-accelerated high-quality resampling
  if (typeof document !== 'undefined') {
    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = img.width;
    srcCanvas.height = img.height;
    const sctx = srcCanvas.getContext('2d');
    if (sctx) {
      const idata = new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
      sctx.putImageData(idata, 0, 0);

      // Multi-step halving for crisp downsampling (avoids aliasing when shrinking 2048 -> 512)
      let curCanvas = srcCanvas;
      let cw = img.width;
      let ch = img.height;
      while (cw / 2 >= targetW && ch / 2 >= targetH && (cw / 2 !== targetW || ch / 2 !== targetH)) {
        const nw = Math.max(targetW, Math.floor(cw / 2));
        const nh = Math.max(targetH, Math.floor(ch / 2));
        const next = document.createElement('canvas');
        next.width = nw;
        next.height = nh;
        const nctx = next.getContext('2d')!;
        nctx.imageSmoothingEnabled = true;
        nctx.imageSmoothingQuality = 'high';
        nctx.drawImage(curCanvas, 0, 0, nw, nh);
        curCanvas = next;
        cw = nw;
        ch = nh;
      }

      const dstCanvas = document.createElement('canvas');
      dstCanvas.width = targetW;
      dstCanvas.height = targetH;
      const dctx = dstCanvas.getContext('2d')!;
      dctx.imageSmoothingEnabled = true;
      dctx.imageSmoothingQuality = 'high';
      dctx.drawImage(curCanvas, 0, 0, targetW, targetH);
      const out = dctx.getImageData(0, 0, targetW, targetH);
      return {
        width: targetW,
        height: targetH,
        data: out.data,
        name: img.name,
        sourceFormat: img.sourceFormat,
      };
    }
  }

  // Pure-JS bilinear/box fallback (for Node CLI tests)
  const out = new Uint8ClampedArray(targetW * targetH * 4);
  const scaleX = img.width / targetW;
  const scaleY = img.height / targetH;

  if (scaleX >= 2 && scaleY >= 2) {
    // Area average
    for (let y = 0; y < targetH; y++) {
      const y0 = Math.floor(y * scaleY);
      const y1 = Math.min(img.height, Math.max(y0 + 1, Math.ceil((y + 1) * scaleY)));
      for (let x = 0; x < targetW; x++) {
        const x0 = Math.floor(x * scaleX);
        const x1 = Math.min(img.width, Math.max(x0 + 1, Math.ceil((x + 1) * scaleX)));
        let r = 0, g = 0, b = 0, a = 0, cnt = 0;
        for (let sy = y0; sy < y1; sy++) {
          for (let sx = x0; sx < x1; sx++) {
            const o = (sy * img.width + sx) * 4;
            r += img.data[o];
            g += img.data[o + 1];
            b += img.data[o + 2];
            a += img.data[o + 3];
            cnt++;
          }
        }
        const dst = (y * targetW + x) * 4;
        out[dst] = Math.round(r / cnt);
        out[dst + 1] = Math.round(g / cnt);
        out[dst + 2] = Math.round(b / cnt);
        out[dst + 3] = Math.round(a / cnt);
      }
    }
  } else {
    // Bilinear
    for (let y = 0; y < targetH; y++) {
      const fy = (y + 0.5) * scaleY - 0.5;
      const y0 = Math.max(0, Math.min(img.height - 1, Math.floor(fy)));
      const y1 = Math.max(0, Math.min(img.height - 1, y0 + 1));
      const wy = Math.max(0, Math.min(1, fy - y0));
      for (let x = 0; x < targetW; x++) {
        const fx = (x + 0.5) * scaleX - 0.5;
        const x0 = Math.max(0, Math.min(img.width - 1, Math.floor(fx)));
        const x1 = Math.max(0, Math.min(img.width - 1, x0 + 1));
        const wx = Math.max(0, Math.min(1, fx - x0));
        const i00 = (y0 * img.width + x0) * 4;
        const i10 = (y0 * img.width + x1) * 4;
        const i01 = (y1 * img.width + x0) * 4;
        const i11 = (y1 * img.width + x1) * 4;
        const dst = (y * targetW + x) * 4;
        for (let c = 0; c < 4; c++) {
          const top = img.data[i00 + c] * (1 - wx) + img.data[i10 + c] * wx;
          const bot = img.data[i01 + c] * (1 - wx) + img.data[i11 + c] * wx;
          out[dst + c] = Math.round(top * (1 - wy) + bot * wy);
        }
      }
    }
  }

  return { width: targetW, height: targetH, data: out, name: img.name, sourceFormat: img.sourceFormat };
}

/** Exact port of mobile_ball.py: load_texture(color, size, normal=False). */
export function prepareColorTexture(img: RgbaImage, size: number): RgbaImage {
  const resized = resizeRgba(img, size, size);
  const data = new Uint8ClampedArray(resized.data);
  for (let i = 3; i < data.length; i += 4) {
    data[i] = 255;
  }
  return { ...resized, data };
}

/** Exact port of mobile_ball.py: load_texture(normal, size, normal=True), including DXT5nm auto-swizzle! */
export function prepareNormalTexture(
  img: RgbaImage | null,
  size: number,
  opts: { autoDxt5nm?: boolean; flipY?: boolean } = {},
): { image: RgbaImage; dxt5nmDetected: boolean } {
  if (!img) {
    return { image: createFlatNormal(size), dxt5nmDetected: false };
  }
  const resized = resizeRgba(img, size, size);
  const data = new Uint8ClampedArray(resized.data);
  const pixels = size * size;

  let dxt5nmDetected = false;
  if (opts.autoDxt5nm !== false) {
    let rSum = 0, aSum = 0;
    for (let i = 0; i < data.length; i += 4) {
      rSum += data[i];
      aSum += data[i + 3];
    }
    const rMean = rSum / pixels;
    const aMean = aSum / pixels;
    let rVar = 0, aVar = 0;
    for (let i = 0; i < data.length; i += 4) {
      const dr = data[i] - rMean;
      const da = data[i + 3] - aMean;
      rVar += dr * dr;
      aVar += da * da;
    }
    const rStd = Math.sqrt(rVar / pixels);
    const aStd = Math.sqrt(aVar / pixels);
    if (rStd < 2 && rMean > 250 && aStd > 2) {
      dxt5nmDetected = true;
      for (let i = 0; i < data.length; i += 4) {
        data[i] = data[i + 3];
      }
    }
  }

  for (let i = 0; i < data.length; i += 4) {
    if (opts.flipY) {
      data[i + 1] = 255 - data[i + 1];
    }
    data[i + 2] = 255;
    data[i + 3] = 255;
  }

  return { image: { ...resized, data }, dxt5nmDetected };
}

/** Exact port of mobile_ball.py: mip_chain(img) -> full mip chain down to 1x1. */
export function generateMipChain(img: RgbaImage): RgbaImage[] {
  const levels: RgbaImage[] = [];
  let cur = img;
  while (true) {
    levels.push(cur);
    if (cur.width === 1 && cur.height === 1) break;
    const nw = Math.max(1, cur.width >> 1);
    const nh = Math.max(1, cur.height >> 1);
    // Box filter 2x2 downsample (clean, crisp, deterministic)
    const out = new Uint8ClampedArray(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      const sy0 = y * 2;
      const sy1 = Math.min(cur.height - 1, sy0 + 1);
      for (let x = 0; x < nw; x++) {
        const sx0 = x * 2;
        const sx1 = Math.min(cur.width - 1, sx0 + 1);
        const i00 = (sy0 * cur.width + sx0) * 4;
        const i10 = (sy0 * cur.width + sx1) * 4;
        const i01 = (sy1 * cur.width + sx0) * 4;
        const i11 = (sy1 * cur.width + sx1) * 4;
        const dst = (y * nw + x) * 4;
        for (let c = 0; c < 4; c++) {
          out[dst + c] = Math.round(
            (cur.data[i00 + c] + cur.data[i10 + c] + cur.data[i01 + c] + cur.data[i11 + c]) / 4,
          );
        }
      }
    }
    cur = { width: nw, height: nh, data: out };
  }
  return levels;
}

function decodeKtx1(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 68) throw new Error(`"${sourceName}" is too small for KTX1`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const le = dv.getUint32(12, true) === 0x04030201;
  const glFormat = dv.getUint32(28, le);
  const glInternal = dv.getUint32(32, le);
  const width = dv.getUint32(36, le);
  const height = Math.max(1, dv.getUint32(40, le));
  const kvBytes = dv.getUint32(60, le);
  const imgOff = 64 + kvBytes;
  if (imgOff + 4 > bytes.byteLength) throw new Error(`Truncated KTX1 "${sourceName}"`);
  const imgSize = dv.getUint32(imgOff, le);
  const payload = bytes.subarray(imgOff + 4, Math.min(bytes.byteLength, imgOff + 4 + imgSize));

  let rgba: Uint8ClampedArray;
  let fmtLabel = 'RGBA8';
  if (glInternal === 0x83f0 || glInternal === 0x83f1 || glInternal === 0x8c4c || glInternal === 0x8c4d) {
    rgba = decodeDxt1(payload, width, height);
    fmtLabel = 'DXT1';
  } else if (glInternal === 0x83f2 || glInternal === 0x8c4e) {
    rgba = decodeDxt3(payload, width, height);
    fmtLabel = 'DXT3';
  } else if (glInternal === 0x83f3 || glInternal === 0x8c4f) {
    rgba = decodeDxt5(payload, width, height);
    fmtLabel = 'DXT5';
  } else if (glFormat === 0x1907 || glInternal === 0x8051) {
    rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = payload[i * 3] ?? 0;
      rgba[i * 4 + 1] = payload[i * 3 + 1] ?? 0;
      rgba[i * 4 + 2] = payload[i * 3 + 2] ?? 0;
      rgba[i * 4 + 3] = 255;
    }
    fmtLabel = 'RGB8';
  } else {
    rgba = new Uint8ClampedArray(width * height * 4);
    rgba.set(payload.subarray(0, rgba.length));
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `KTX1 (${fmtLabel})` };
}

function decodeKtx2(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 104) throw new Error(`"${sourceName}" is too small for KTX2`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const vkFormat = dv.getUint32(12, true);
  const width = dv.getUint32(20, true);
  const height = Math.max(1, dv.getUint32(24, true));
  const supercomp = dv.getUint32(44, true); // 0=none, 1=BasisLZ, 2=Zstd, 3=Zlib
  if (vkFormat === 0 || supercomp === 1 || supercomp === 2) {
    throw new Error(
      `KTX2 "${sourceName}" uses Basis Universal / Zstd supercompression — transcode to PNG or DDS before importing.`,
    );
  }
  const lvl0Off = Number(dv.getBigUint64(80, true));
  const lvl0Len = Number(dv.getBigUint64(88, true));
  let payload: Uint8Array = bytes.subarray(lvl0Off, Math.min(bytes.byteLength, lvl0Off + lvl0Len));
  if (supercomp === 3) {
    payload = pako.inflate(payload);
  }

  let rgba: Uint8ClampedArray;
  let fmtLabel = 'RGBA8';
  if (vkFormat >= 131 && vkFormat <= 134) {
    rgba = decodeDxt1(payload, width, height);
    fmtLabel = 'BC1/DXT1';
  } else if (vkFormat === 135 || vkFormat === 136) {
    rgba = decodeDxt3(payload, width, height);
    fmtLabel = 'BC2/DXT3';
  } else if (vkFormat === 137 || vkFormat === 138) {
    rgba = decodeDxt5(payload, width, height);
    fmtLabel = 'BC3/DXT5';
  } else if (vkFormat === 44 || vkFormat === 50) {
    rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = payload[i * 4 + 2] ?? 0;
      rgba[i * 4 + 1] = payload[i * 4 + 1] ?? 0;
      rgba[i * 4 + 2] = payload[i * 4] ?? 0;
      rgba[i * 4 + 3] = payload[i * 4 + 3] ?? 255;
    }
    fmtLabel = 'BGRA8';
  } else if (vkFormat === 23 || vkFormat === 29) {
    rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = payload[i * 3] ?? 0;
      rgba[i * 4 + 1] = payload[i * 3 + 1] ?? 0;
      rgba[i * 4 + 2] = payload[i * 3 + 2] ?? 0;
      rgba[i * 4 + 3] = 255;
    }
    fmtLabel = 'RGB8';
  } else {
    rgba = new Uint8ClampedArray(width * height * 4);
    rgba.set(payload.subarray(0, rgba.length));
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `KTX2 (${fmtLabel})` };
}

/** Decode any uploaded image file (PNG, JPG, WebP, BMP, GIF, SVG, AVIF, DDS, KTX, KTX2, TGA, TIFF, FTEX, TXD, HDR, EXR) into RgbaImage. */
export async function decodeImageFile(file: File): Promise<RgbaImage> {
  const lower = file.name.toLowerCase();
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);

  // Pro & Console Texture Decoders (.vtf, .tpl, .pvr, .astc, .sgi/.rgb, .nut)
  if (
    lower.endsWith('.vtf') ||
    (bytes.byteLength >= 4 && bytes[0] === 0x56 && bytes[1] === 0x54 && bytes[2] === 0x46 && bytes[3] === 0x00)
  ) {
    return decodeVtf(bytes, file.name);
  }
  if (
    lower.endsWith('.tpl') ||
    (bytes.byteLength >= 4 && bytes[0] === 0x00 && bytes[1] === 0x20 && bytes[2] === 0xaf && bytes[3] === 0x30)
  ) {
    return decodeTpl(bytes, file.name);
  }
  if (lower.endsWith('.pvr')) {
    return decodePvr(bytes, file.name);
  }
  if (
    lower.endsWith('.astc') ||
    (bytes.byteLength >= 4 && bytes[0] === 0x13 && bytes[1] === 0xab && bytes[2] === 0xa1 && bytes[3] === 0x5c)
  ) {
    return decodeAstc(bytes, file.name);
  }
  if (
    lower.endsWith('.sgi') ||
    lower.endsWith('.rgb') ||
    (bytes.byteLength >= 512 && bytes[0] === 0x01 && bytes[1] === 0xda && (bytes[2] === 0 || bytes[2] === 1))
  ) {
    return decodeSgi(bytes, file.name);
  }
  if (
    lower.endsWith('.nut') ||
    (bytes.byteLength >= 4 &&
      bytes[0] === 0x4e &&
      bytes[1] === 0x54 &&
      (bytes[2] === 0x50 || bytes[2] === 0x57))
  ) {
    return decodeNut(bytes, file.name);
  }

  // Extra Game, Console & Retro Modding Textures (23)
  if (lower.endsWith('.fsh')) return decodeFsh(bytes, file.name);
  if (lower.endsWith('.pkm')) return decodePkm(bytes, file.name);
  if (lower.endsWith('.blp')) return decodeBlp(bytes, file.name);
  if (lower.endsWith('.iwi')) return decodeIwi(bytes, file.name);
  if (lower.endsWith('.xnb')) return decodeXnb(bytes, file.name);
  if (lower.endsWith('.tex')) return decodeTexContainer(bytes, file.name);
  if (lower.endsWith('.bti')) return decodeBti(bytes, file.name);
  if (lower.endsWith('.tex0')) return decodeTex0(bytes, file.name);
  if (lower.endsWith('.bntx')) return decodeBntx(bytes, file.name);
  if (lower.endsWith('.ctpk')) return decodeCtpk(bytes, file.name);
  if (lower.endsWith('.gim')) return decodeGim(bytes, file.name);
  if (lower.endsWith('.tim')) return decodeTim(bytes, file.name);
  if (lower.endsWith('.tm2')) return decodeTm2(bytes, file.name);
  if (lower.endsWith('.utx')) return decodeUtx(bytes, file.name);
  if (lower.endsWith('.spr')) return decodeSpr(bytes, file.name);
  if (lower.endsWith('.wal') || lower.endsWith('.mip')) return decodeWalOrMip(bytes, file.name);
  if (lower.endsWith('.pcx')) return decodePcx(bytes, file.name);
  if (lower.endsWith('.lbm') || lower.endsWith('.iff')) return decodeIffOrLbm(bytes, file.name);
  if (lower.endsWith('.gvr')) return decodeGvr(bytes, file.name);
  if (lower.endsWith('.xvr')) return decodeXvr(bytes, file.name);
  if (lower.endsWith('.dtx')) return decodeDtx(bytes, file.name);

  // Extra VFX, HDR, Scientific, Creative Suite, Icons & Netpbm/Classic Bitmaps (32)
  const decodeEmbeddedPng = (pngBytes: Uint8Array, name: string) =>
    decodeBrowserImageBlob(new Blob([pngBytes.slice().buffer as ArrayBuffer], { type: 'image/png' }), name);
  if (lower.endsWith('.pfm')) return decodePfm(bytes, file.name);
  if (lower.endsWith('.dpx')) return decodeDpx(bytes, file.name);
  if (lower.endsWith('.cin')) return decodeCineon(bytes, file.name);
  if (lower.endsWith('.pic') || lower.endsWith('.rgbe') || lower.endsWith('.xyze')) {
    return decodeRadianceOrSoftimagePic(bytes, file.name);
  }
  if (lower.endsWith('.fits') || lower.endsWith('.fit')) return decodeFits(bytes, file.name);
  if (lower.endsWith('.dcm')) return decodeDicom(bytes, file.name);
  if (lower.endsWith('.rgba') || lower.endsWith('.bw')) return decodeSgiAlias(bytes, file.name);
  if (lower.endsWith('.qoi')) return decodeQoi(bytes, file.name);
  if (lower.endsWith('.psd') || lower.endsWith('.psb')) return decodePsdOrPsb(bytes, file.name);
  if (lower.endsWith('.xcf')) return decodeXcf(bytes, file.name);
  if (lower.endsWith('.aseprite')) return decodeAseprite(bytes, file.name);
  if (lower.endsWith('.ora') || lower.endsWith('.kra')) {
    return extractMergedPngFromZipDoc(bytes, file.name, decodeEmbeddedPng);
  }
  if (lower.endsWith('.ico') || lower.endsWith('.cur')) {
    return decodeIcoOrCur(bytes, file.name, decodeEmbeddedPng);
  }
  if (lower.endsWith('.icns')) return decodeIcns(bytes, file.name, decodeEmbeddedPng);
  if (lower.endsWith('.ff')) return decodeFarbfeld(bytes, file.name);
  if (
    lower.endsWith('.ppm') ||
    lower.endsWith('.pgm') ||
    lower.endsWith('.pbm') ||
    lower.endsWith('.pam') ||
    lower.endsWith('.pnm')
  ) {
    return decodeNetpbm(bytes, file.name);
  }
  if (lower.endsWith('.xbm')) return decodeXbm(bytes, file.name);
  if (lower.endsWith('.xpm')) return decodeXpm(bytes, file.name);
  if (lower.endsWith('.ras') || lower.endsWith('.sun')) return decodeSunRaster(bytes, file.name);
  if (lower.endsWith('.wbmp')) return decodeWbmp(bytes, file.name);

  // Check Khronos KTX1 / KTX2 magic or extension
  if (
    lower.endsWith('.ktx') ||
    (bytes.byteLength >= 12 && bytes[0] === 0xab && bytes[1] === 0x4b && bytes[2] === 0x54 && bytes[3] === 0x58 && bytes[5] === 0x31)
  ) {
    return decodeKtx1(bytes, file.name);
  }
  if (
    lower.endsWith('.ktx2') ||
    (bytes.byteLength >= 12 && bytes[0] === 0xab && bytes[1] === 0x4b && bytes[2] === 0x54 && bytes[3] === 0x58 && bytes[5] === 0x32)
  ) {
    return decodeKtx2(bytes, file.name);
  }

  // Check RenderWare Texture Dictionary (.txd, chunk 0x0016)
  if (
    lower.endsWith('.txd') ||
    (bytes.byteLength >= 12 &&
      bytes[0] === 0x16 &&
      bytes[1] === 0x00 &&
      bytes[2] === 0x00 &&
      bytes[3] === 0x00)
  ) {
    const list = parseTxdFile(bytes, file.name);
    const nonNormal = list.find(
      (t) => !/(_nrm|_nm|normal|bump|_n)$/i.test(t.name || ''),
    );
    return nonNormal ?? list[0];
  }

  // Check Fox Engine .ftex magic or extension (PES / eFootball ball textures!)
  if (
    lower.endsWith('.ftex') ||
    (bytes.byteLength >= 4 &&
      bytes[0] === 0x46 &&
      bytes[1] === 0x54 &&
      bytes[2] === 0x45 &&
      bytes[3] === 0x58)
  ) {
    return parseFtexFile(bytes, file.name);
  }

  // Check DDS magic or extension
  if (
    lower.endsWith('.dds') ||
    (bytes.byteLength >= 4 &&
      bytes[0] === 0x44 &&
      bytes[1] === 0x44 &&
      bytes[2] === 0x53 &&
      bytes[3] === 0x20)
  ) {
    return decodeDds(bytes, file.name);
  }

  if (lower.endsWith('.tga')) {
    return decodeTga(bytes, file.name);
  }

  if (lower.endsWith('.tif') || lower.endsWith('.tiff')) {
    const loader = new TIFFLoader();
    const res = loader.parse(buf as unknown as Iterable<number>);
    return {
      width: res.width,
      height: res.height,
      data: new Uint8ClampedArray(res.data),
      name: file.name,
      sourceFormat: 'TIFF',
    };
  }

  if (lower.endsWith('.hdr') || lower.endsWith('.rgbe')) {
    const loader = new RGBELoader();
    const res = loader.parse(buf);
    const pixels = res.width * res.height;
    const rgba = new Uint8ClampedArray(pixels * 4);
    const src = res.data as unknown as Float32Array | Uint16Array;
    for (let i = 0; i < pixels; i++) {
      // Tone-map HDR float values into displayable 0-255 sRGB
      for (let c = 0; c < 3; c++) {
        const v = Number(src[i * 4 + c]) || 0;
        const mapped = v / (1 + Math.max(0, v));
        rgba[i * 4 + c] = Math.max(0, Math.min(255, Math.round(Math.pow(Math.max(0, mapped), 1 / 2.2) * 255)));
      }
      rgba[i * 4 + 3] = 255;
    }
    return { width: res.width, height: res.height, data: rgba, name: file.name, sourceFormat: 'HDR' };
  }

  if (lower.endsWith('.exr')) {
    const loader = new EXRLoader();
    const res = loader.parse(buf);
    const pixels = res.width * res.height;
    const rgba = new Uint8ClampedArray(pixels * 4);
    const src = res.data as unknown as Float32Array | Uint16Array;
    for (let i = 0; i < pixels; i++) {
      for (let c = 0; c < 3; c++) {
        const v = Number(src[i * 4 + c]) || 0;
        const mapped = v / (1 + Math.max(0, v));
        rgba[i * 4 + c] = Math.max(0, Math.min(255, Math.round(Math.pow(Math.max(0, mapped), 1 / 2.2) * 255)));
      }
      rgba[i * 4 + 3] = 255;
    }
    return { width: res.width, height: res.height, data: rgba, name: file.name, sourceFormat: 'EXR' };
  }

  return decodeBrowserImageBlob(new Blob([buf], { type: file.type || 'image/png' }), file.name);
}

export async function decodeBrowserImageBlob(blob: Blob, name = 'image'): Promise<RgbaImage> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`Could not decode image "${name}"`));
      el.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const idata = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const ext = name.includes('.') ? name.split('.').pop()!.toUpperCase() : 'IMG';
    return {
      width: canvas.width,
      height: canvas.height,
      data: idata.data,
      name,
      sourceFormat: ext,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function extractImageFromHtmlSource(
  source: HTMLImageElement | HTMLCanvasElement | ImageBitmap | { data: Uint8Array | Uint8ClampedArray; width: number; height: number },
  name = 'embedded',
): RgbaImage | null {
  if ('data' in source && source.data && typeof source.width === 'number') {
    const raw = source.data;
    const pixels = source.width * source.height;
    if (raw.length === pixels * 4) {
      return { width: source.width, height: source.height, data: new Uint8ClampedArray(raw), name, sourceFormat: 'Embedded' };
    }
    if (raw.length === pixels * 3) {
      const rgba = new Uint8ClampedArray(pixels * 4);
      for (let i = 0; i < pixels; i++) {
        rgba[i * 4] = raw[i * 3];
        rgba[i * 4 + 1] = raw[i * 3 + 1];
        rgba[i * 4 + 2] = raw[i * 3 + 2];
        rgba[i * 4 + 3] = 255;
      }
      return { width: source.width, height: source.height, data: rgba, name, sourceFormat: 'Embedded' };
    }
  }
  if (typeof document === 'undefined') return null;
  const w = 'naturalWidth' in source ? source.naturalWidth || source.width : source.width;
  const h = 'naturalHeight' in source ? source.naturalHeight || source.height : source.height;
  if (!w || !h) return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(source as CanvasImageSource, 0, 0);
  const idata = ctx.getImageData(0, 0, w, h);
  return { width: w, height: h, data: idata.data, name, sourceFormat: 'Embedded' };
}

export function rgbaToDataUrl(img: RgbaImage): string {
  if (typeof document === 'undefined') return '';
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d')!;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return canvas.toDataURL('image/png');
}

export async function rgbaToPngBlob(img: RgbaImage): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d')!;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode PNG'));
    }, 'image/png');
  });
}
