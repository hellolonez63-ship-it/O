/**
 * Extra VFX/HDR/Scientific, Creative Suite/Icons & Netpbm/Workstation Decoders (32 formats):
 *   VFX/HDR/Sci (11): .pfm, .dpx, .cin, .pic, .rgbe, .xyze, .fits, .fit, .dcm, .rgba, .bw
 *   Creative/OS (11): .qoi, .psd, .psb, .xcf, .aseprite, .ora, .kra, .ico, .cur, .icns, .ff
 *   Netpbm/Classic (10): .ppm, .pgm, .pbm, .pam, .pnm, .xbm, .xpm, .ras, .sun, .wbmp
 *
 * 100% pure TypeScript — zero extra WASM.
 */

import JSZip from 'jszip';
import * as pako from 'pako';
import { decodeSgi } from './consoleTextures';
import type { RgbaImage } from './types';

function clamp8(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function readAscii(bytes: Uint8Array, off: number, len: number): string {
  const end = Math.min(bytes.byteLength, off + len);
  let s = '';
  for (let i = off; i < end; i++) {
    const c = bytes[i];
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s;
}

function toneMapSrgb(linear: number): number {
  const v = Math.max(0, linear);
  const mapped = v / (1 + v);
  return clamp8(Math.pow(mapped, 1 / 2.2) * 255);
}

// ============================================================================
// 1. Portable FloatMap HDR (.pfm — PF RGB / Pf Grayscale)
// ============================================================================
export function decodePfm(bytes: Uint8Array, sourceName: string): RgbaImage {
  // Parse 3 ASCII lines: magic (PF|Pf), "width height", scale (<0 LE, >0 BE)
  let p = 0;
  const readLine = (): string => {
    let s = '';
    while (p < bytes.byteLength && bytes[p] !== 0x0a) {
      if (bytes[p] !== 0x0d) s += String.fromCharCode(bytes[p]);
      p++;
    }
    if (p < bytes.byteLength && bytes[p] === 0x0a) p++;
    return s.trim();
  };
  const magic = readLine();
  if (magic !== 'PF' && magic !== 'Pf') {
    throw new Error(`"${sourceName}" is not a valid PFM (PF/Pf) file`);
  }
  const dims = readLine().split(/\s+/);
  const width = Number(dims[0]);
  const height = Number(dims[1]);
  const scale = Number(readLine());
  if (!width || !height || !Number.isFinite(scale)) {
    throw new Error(`Invalid PFM header in "${sourceName}"`);
  }
  const le = scale < 0;
  const isColor = magic === 'PF';
  const ch = isColor ? 3 : 1;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rgba = new Uint8ClampedArray(width * height * 4);

  // PFM scanlines are stored bottom-to-top
  for (let y = 0; y < height; y++) {
    const dstY = height - 1 - y;
    for (let x = 0; x < width; x++) {
      const srcOff = p + (y * width + x) * ch * 4;
      if (srcOff + ch * 4 > bytes.byteLength) break;
      const o = (dstY * width + x) * 4;
      if (isColor) {
        rgba[o] = toneMapSrgb(dv.getFloat32(srcOff, le));
        rgba[o + 1] = toneMapSrgb(dv.getFloat32(srcOff + 4, le));
        rgba[o + 2] = toneMapSrgb(dv.getFloat32(srcOff + 8, le));
      } else {
        const g = toneMapSrgb(dv.getFloat32(srcOff, le));
        rgba[o] = rgba[o + 1] = rgba[o + 2] = g;
      }
      rgba[o + 3] = 255;
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `PFM HDR (${isColor ? 'RGB32F' : 'Gray32F'})` };
}

// ============================================================================
// 2 & 3. SMPTE DPX (.dpx) & Kodak Cineon (.cin)
// ============================================================================
export function decodeDpx(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 1664) throw new Error(`"${sourceName}" is too small for a DPX image`);
  const magic = readAscii(bytes, 0, 4);
  const le = magic === 'XPDS';
  if (magic !== 'SDPX' && magic !== 'XPDS') {
    throw new Error(`"${sourceName}" does not start with DPX magic SDPX/XPDS`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dataOff = dv.getUint32(4, le);
  const width = dv.getUint32(772, le);
  const height = dv.getUint32(776, le);
  const descriptor = bytes[800]; // 50=RGB, 51=RGBA, 6=Luma
  const bitDepth = bytes[803];
  const packing = dv.getUint16(804, le);
  if (!width || !height || dataOff >= bytes.byteLength) {
    throw new Error(`Invalid DPX header (${width}x${height}) in "${sourceName}"`);
  }
  const rgba = new Uint8ClampedArray(width * height * 4);
  const pxCount = width * height;

  if (bitDepth === 10 && descriptor === 50) {
    // 10-bit Method A packed RGB in 32-bit word: R[31..22] G[21..12] B[11..2]
    for (let i = 0; i < pxCount && dataOff + i * 4 + 4 <= bytes.byteLength; i++) {
      const w = dv.getUint32(dataOff + i * 4, le);
      const r10 = packing === 1 ? (w >>> 22) & 0x3ff : (w >>> 20) & 0x3ff;
      const g10 = packing === 1 ? (w >>> 12) & 0x3ff : (w >>> 10) & 0x3ff;
      const b10 = packing === 1 ? (w >>> 2) & 0x3ff : w & 0x3ff;
      rgba[i * 4] = (r10 * 255) / 1023;
      rgba[i * 4 + 1] = (g10 * 255) / 1023;
      rgba[i * 4 + 2] = (b10 * 255) / 1023;
      rgba[i * 4 + 3] = 255;
    }
  } else if (bitDepth === 16) {
    const ch = descriptor === 51 ? 4 : descriptor === 6 ? 1 : 3;
    for (let i = 0; i < pxCount && dataOff + (i + 1) * ch * 2 <= bytes.byteLength; i++) {
      const base = dataOff + i * ch * 2;
      if (ch === 1) {
        const g = dv.getUint16(base, le) >> 8;
        rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = g;
        rgba[i * 4 + 3] = 255;
      } else {
        rgba[i * 4] = dv.getUint16(base, le) >> 8;
        rgba[i * 4 + 1] = dv.getUint16(base + 2, le) >> 8;
        rgba[i * 4 + 2] = dv.getUint16(base + 4, le) >> 8;
        rgba[i * 4 + 3] = ch === 4 ? dv.getUint16(base + 6, le) >> 8 : 255;
      }
    }
  } else {
    // 8-bit RGB/RGBA/Luma
    const ch = descriptor === 51 ? 4 : descriptor === 6 ? 1 : 3;
    for (let i = 0; i < pxCount; i++) {
      const base = dataOff + i * ch;
      if (ch === 1) {
        rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = bytes[base] ?? 0;
        rgba[i * 4 + 3] = 255;
      } else {
        rgba[i * 4] = bytes[base] ?? 0;
        rgba[i * 4 + 1] = bytes[base + 1] ?? 0;
        rgba[i * 4 + 2] = bytes[base + 2] ?? 0;
        rgba[i * 4 + 3] = ch === 4 ? (bytes[base + 3] ?? 255) : 255;
      }
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `SMPTE DPX (${bitDepth}-bit)` };
}

export function decodeCineon(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 1024) throw new Error(`"${sourceName}" is too small for a Kodak Cineon image`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = dv.getUint32(0, false);
  const le = magic === 0xd75f2a80;
  if (magic !== 0x802a5fd7 && !le) {
    throw new Error(`"${sourceName}" does not start with Cineon magic 0x802A5FD7`);
  }
  const dataOff = dv.getUint32(4, le);
  const width = dv.getUint32(200, le);
  const height = dv.getUint32(204, le);
  if (!width || !height || dataOff >= bytes.byteLength) {
    throw new Error(`Invalid Cineon dimensions ${width}x${height} in "${sourceName}"`);
  }
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height && dataOff + i * 4 + 4 <= bytes.byteLength; i++) {
    const w = dv.getUint32(dataOff + i * 4, le);
    const r = ((w >>> 22) & 0x3ff) / 1023;
    const g = ((w >>> 12) & 0x3ff) / 1023;
    const b = ((w >>> 2) & 0x3ff) / 1023;
    rgba[i * 4] = clamp8(r * 255);
    rgba[i * 4 + 1] = clamp8(g * 255);
    rgba[i * 4 + 2] = clamp8(b * 255);
    rgba[i * 4 + 3] = 255;
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: 'Kodak Cineon (10-bit)' };
}

// ============================================================================
// 4, 5, 6. Radiance HDR (.rgbe / .xyze / .pic) & Softimage PIC (.pic)
// ============================================================================
export function decodeRadianceOrSoftimagePic(bytes: Uint8Array, sourceName: string): RgbaImage {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Softimage PIC magic: 0x5380F634
  if (bytes.byteLength >= 96 && dv.getUint32(0, false) === 0x5380f634) {
    const width = dv.getUint16(92, false);
    const height = dv.getUint16(94, false);
    let p = 104;
    const packets: Array<{ type: number; channels: number }> = [];
    while (p + 4 <= bytes.byteLength) {
      const chained = bytes[p];
      const type = bytes[p + 2];
      const channels = bytes[p + 3];
      packets.push({ type, channels });
      p += 4;
      if (!chained) break;
    }
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) rgba[i * 4 + 3] = 255;

    for (let y = 0; y < height; y++) {
      for (const pkt of packets) {
        const chIdx: number[] = [];
        if (pkt.channels & 0x80) chIdx.push(0);
        if (pkt.channels & 0x40) chIdx.push(1);
        if (pkt.channels & 0x20) chIdx.push(2);
        if (pkt.channels & 0x10) chIdx.push(3);
        let x = 0;
        if (pkt.type === 0) {
          // Uncompressed
          while (x < width && p + chIdx.length <= bytes.byteLength) {
            const o = (y * width + x) * 4;
            for (const c of chIdx) rgba[o + c] = bytes[p++];
            x++;
          }
        } else {
          // Pure / Mixed RLE
          while (x < width && p < bytes.byteLength) {
            const count = bytes[p++];
            if (pkt.type === 2 && count >= 128) {
              const run = count === 128 ? dv.getUint16(p, false) : count - 127;
              if (count === 128) p += 2;
              const vals = chIdx.map(() => bytes[p++] ?? 0);
              for (let r = 0; r < run && x < width; r++, x++) {
                const o = (y * width + x) * 4;
                chIdx.forEach((c, k) => { rgba[o + c] = vals[k]; });
              }
            } else {
              const lit = pkt.type === 2 ? count + 1 : count;
              for (let r = 0; r < lit && x < width; r++, x++) {
                const o = (y * width + x) * 4;
                for (const c of chIdx) rgba[o + c] = bytes[p++] ?? 0;
              }
            }
          }
        }
      }
    }
    return { width, height, data: rgba, name: sourceName, sourceFormat: 'Softimage PIC' };
  }

  // Radiance HDR (#?RADIANCE / #?RGBE) — supports both 32-bit_rle_rgbe and 32-bit_rle_xyze!
  let p = 0;
  let isXyze = sourceName.toLowerCase().endsWith('.xyze');
  const readLine = (): string => {
    let s = '';
    while (p < bytes.byteLength && bytes[p] !== 0x0a) {
      if (bytes[p] !== 0x0d) s += String.fromCharCode(bytes[p]);
      p++;
    }
    if (p < bytes.byteLength && bytes[p] === 0x0a) p++;
    return s;
  };
  while (p < bytes.byteLength) {
    const line = readLine();
    if (line.includes('xyze')) isXyze = true;
    if (line.trim() === '') break;
  }
  const resLine = readLine();
  const m = resLine.match(/-Y\s+(\d+)\s+\+X\s+(\d+)/);
  if (!m) throw new Error(`Invalid Radiance HDR resolution line "${resLine}" in "${sourceName}"`);
  const height = Number(m[1]);
  const width = Number(m[2]);
  const rgba = new Uint8ClampedArray(width * height * 4);
  const scan = new Uint8Array(width * 4);

  for (let y = 0; y < height; y++) {
    if (p + 4 <= bytes.byteLength && bytes[p] === 2 && bytes[p + 1] === 2 && ((bytes[p + 2] << 8) | bytes[p + 3]) === width) {
      // Adaptive RLE scanline
      p += 4;
      for (let ch = 0; ch < 4; ch++) {
        let x = 0;
        while (x < width && p < bytes.byteLength) {
          const code = bytes[p++];
          if (code > 128) {
            const run = code - 128;
            const val = bytes[p++] ?? 0;
            for (let r = 0; r < run && x < width; r++, x++) scan[x * 4 + ch] = val;
          } else {
            for (let r = 0; r < code && x < width; r++, x++) scan[x * 4 + ch] = bytes[p++] ?? 0;
          }
        }
      }
    } else {
      for (let x = 0; x < width; x++) {
        scan[x * 4] = bytes[p++] ?? 0;
        scan[x * 4 + 1] = bytes[p++] ?? 0;
        scan[x * 4 + 2] = bytes[p++] ?? 0;
        scan[x * 4 + 3] = bytes[p++] ?? 0;
      }
    }
    for (let x = 0; x < width; x++) {
      const e = scan[x * 4 + 3];
      let c0 = 0, c1 = 0, c2 = 0;
      if (e > 0) {
        const f = Math.pow(2, e - 128) / 256;
        c0 = (scan[x * 4] + 0.5) * f;
        c1 = (scan[x * 4 + 1] + 0.5) * f;
        c2 = (scan[x * 4 + 2] + 0.5) * f;
      }
      let r = c0, g = c1, b = c2;
      if (isXyze) {
        // CIE XYZ -> linear sRGB
        r = 3.2404542 * c0 - 1.5371385 * c1 - 0.4985314 * c2;
        g = -0.969266 * c0 + 1.8760108 * c1 + 0.041556 * c2;
        b = 0.0556434 * c0 - 0.2040259 * c1 + 1.0572252 * c2;
      }
      const o = (y * width + x) * 4;
      rgba[o] = toneMapSrgb(r);
      rgba[o + 1] = toneMapSrgb(g);
      rgba[o + 2] = toneMapSrgb(b);
      rgba[o + 3] = 255;
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: isXyze ? 'Radiance XYZE HDR' : 'Radiance RGBE HDR' };
}

// ============================================================================
// 7 & 8. NASA Astronomy FITS (.fits / .fit)
// ============================================================================
export function decodeFits(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 2880 || !readAscii(bytes, 0, 6).startsWith('SIMPLE')) {
    throw new Error(`"${sourceName}" is not a valid NASA FITS image`);
  }
  let bitpix = 8, width = 0, height = 0, bzero = 0, bscale = 1;
  let dataStart = 2880;
  for (let off = 0; off + 80 <= bytes.byteLength; off += 80) {
    const card = readAscii(bytes, off, 80);
    if (card.startsWith('END     ') || card.trim() === 'END') {
      dataStart = Math.ceil((off + 80) / 2880) * 2880;
      break;
    }
    const eq = card.indexOf('=');
    if (eq < 0) continue;
    const key = card.slice(0, eq).trim();
    const val = Number(card.slice(eq + 1).split('/')[0].trim());
    if (key === 'BITPIX') bitpix = val;
    else if (key === 'NAXIS1') width = val;
    else if (key === 'NAXIS2') height = val;
    else if (key === 'BZERO') bzero = val;
    else if (key === 'BSCALE') bscale = val;
  }
  if (!width || !height || dataStart >= bytes.byteLength) {
    throw new Error(`Invalid FITS image dimensions ${width}x${height} in "${sourceName}"`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = width * height;
  const vals = new Float64Array(count);
  let minV = Infinity, maxV = -Infinity;
  const bpp = Math.abs(bitpix) >> 3;

  for (let i = 0; i < count && dataStart + (i + 1) * bpp <= bytes.byteLength; i++) {
    const off = dataStart + i * bpp;
    let raw = 0;
    if (bitpix === 8) raw = bytes[off];
    else if (bitpix === 16) raw = dv.getInt16(off, false);
    else if (bitpix === 32) raw = dv.getInt32(off, false);
    else if (bitpix === -32) raw = dv.getFloat32(off, false);
    else if (bitpix === -64) raw = dv.getFloat64(off, false);
    const v = raw * bscale + bzero;
    vals[i] = Number.isFinite(v) ? v : 0;
    if (vals[i] < minV) minV = vals[i];
    if (vals[i] > maxV) maxV = vals[i];
  }
  const span = maxV - minV || 1;
  const rgba = new Uint8ClampedArray(count * 4);
  for (let y = 0; y < height; y++) {
    const dstY = height - 1 - y;
    for (let x = 0; x < width; x++) {
      const g = clamp8(((vals[y * width + x] - minV) / span) * 255);
      const o = (dstY * width + x) * 4;
      rgba[o] = rgba[o + 1] = rgba[o + 2] = g;
      rgba[o + 3] = 255;
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `NASA FITS (BITPIX ${bitpix})` };
}

// ============================================================================
// 9. Medical DICOM 2D Image (.dcm)
// ============================================================================
export function decodeDicom(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 140 || readAscii(bytes, 128, 4) !== 'DICM') {
    throw new Error(`"${sourceName}" is not a valid DICOM (.dcm) image`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let rows = 0, cols = 0, samples = 1, bitsAlloc = 8, pixelRep = 0;
  let monochrome1 = false;
  let winCenter: number | null = null, winWidth: number | null = null;
  let pixelDataOff = -1, pixelDataLen = 0;

  let p = 132;
  const explicitVRs = new Set(['OB', 'OW', 'OF', 'SQ', 'UT', 'UN', 'AE', 'AS', 'AT', 'CS', 'DA', 'DS', 'DT', 'FL', 'FD', 'IS', 'LO', 'LT', 'PN', 'SH', 'SL', 'SS', 'ST', 'TM', 'UI', 'UL', 'US']);
  const longVRs = new Set(['OB', 'OW', 'OF', 'SQ', 'UT', 'UN']);

  while (p + 8 <= bytes.byteLength) {
    const group = dv.getUint16(p, true);
    const elem = dv.getUint16(p + 2, true);
    const vr = readAscii(bytes, p + 4, 2);
    let valOff: number;
    let len: number;

    if (explicitVRs.has(vr)) {
      if (longVRs.has(vr)) {
        len = dv.getUint32(p + 8, true);
        valOff = p + 12;
      } else {
        len = dv.getUint16(p + 6, true);
        valOff = p + 8;
      }
    } else {
      // Implicit VR
      len = dv.getUint32(p + 4, true);
      valOff = p + 8;
    }

    if (group === 0x7fe0 && elem === 0x0010) {
      pixelDataOff = valOff;
      pixelDataLen = len === 0xffffffff ? bytes.byteLength - valOff : len;
      break;
    }
    if (len === 0xffffffff || valOff + len > bytes.byteLength) break;

    if (group === 0x0028) {
      if (elem === 0x0002 && len >= 2) samples = dv.getUint16(valOff, true);
      else if (elem === 0x0004) monochrome1 = readAscii(bytes, valOff, len).includes('MONOCHROME1');
      else if (elem === 0x0010 && len >= 2) rows = dv.getUint16(valOff, true);
      else if (elem === 0x0011 && len >= 2) cols = dv.getUint16(valOff, true);
      else if (elem === 0x0100 && len >= 2) bitsAlloc = dv.getUint16(valOff, true);
      else if (elem === 0x0103 && len >= 2) pixelRep = dv.getUint16(valOff, true);
      else if (elem === 0x1050) { const v = parseFloat(readAscii(bytes, valOff, len)); if (Number.isFinite(v)) winCenter = v; }
      else if (elem === 0x1051) { const v = parseFloat(readAscii(bytes, valOff, len)); if (Number.isFinite(v)) winWidth = v; }
    }
    p = valOff + len;
  }

  if (!rows || !cols || pixelDataOff < 0) {
    throw new Error(`Could not locate uncompressed PixelData (7FE0,0010) in DICOM "${sourceName}"`);
  }
  const rgba = new Uint8ClampedArray(cols * rows * 4);
  const count = cols * rows;

  if (samples === 3) {
    for (let i = 0; i < count; i++) {
      rgba[i * 4] = bytes[pixelDataOff + i * 3] ?? 0;
      rgba[i * 4 + 1] = bytes[pixelDataOff + i * 3 + 1] ?? 0;
      rgba[i * 4 + 2] = bytes[pixelDataOff + i * 3 + 2] ?? 0;
      rgba[i * 4 + 3] = 255;
    }
  } else if (bitsAlloc === 16) {
    const vals = new Float32Array(count);
    let minV = Infinity, maxV = -Infinity;
    for (let i = 0; i < count && pixelDataOff + i * 2 + 2 <= bytes.byteLength; i++) {
      const v = pixelRep ? dv.getInt16(pixelDataOff + i * 2, true) : dv.getUint16(pixelDataOff + i * 2, true);
      vals[i] = v;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const low = winCenter !== null && winWidth ? winCenter - winWidth / 2 : minV;
    const span = winCenter !== null && winWidth ? winWidth : (maxV - minV || 1);
    for (let i = 0; i < count; i++) {
      let g = clamp8(((vals[i] - low) / span) * 255);
      if (monochrome1) g = 255 - g;
      rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = 255;
    }
  } else {
    for (let i = 0; i < count; i++) {
      let g = bytes[pixelDataOff + i] ?? 0;
      if (monochrome1) g = 255 - g;
      rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = 255;
    }
  }
  void pixelDataLen;
  return { width: cols, height: rows, data: rgba, name: sourceName, sourceFormat: `Medical DICOM (${bitsAlloc}-bit)` };
}

// ============================================================================
// 10 & 11. SGI Aliases (.rgba / .bw)
// ============================================================================
export function decodeSgiAlias(bytes: Uint8Array, sourceName: string): RgbaImage {
  return decodeSgi(bytes, sourceName);
}

// ============================================================================
// 12. Quite OK Image (.qoi — complete exact qoif specification!)
// ============================================================================
export function decodeQoi(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 22 || readAscii(bytes, 0, 4) !== 'qoif') {
    throw new Error(`"${sourceName}" is not a valid QOI image`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = dv.getUint32(4, false);
  const height = dv.getUint32(8, false);
  if (!width || !height || width > 32768 || height > 32768) {
    throw new Error(`Invalid QOI dimensions ${width}x${height} in "${sourceName}"`);
  }
  const rgba = new Uint8ClampedArray(width * height * 4);
  const index = new Uint8Array(64 * 4);
  let r = 0, g = 0, b = 0, a = 255;
  let run = 0;
  let p = 14;
  const end = bytes.byteLength - 8;

  for (let px = 0; px < width * height; px++) {
    if (run > 0) {
      run--;
    } else if (p < end) {
      const b1 = bytes[p++];
      if (b1 === 0xfe) {
        r = bytes[p++]; g = bytes[p++]; b = bytes[p++];
      } else if (b1 === 0xff) {
        r = bytes[p++]; g = bytes[p++]; b = bytes[p++]; a = bytes[p++];
      } else if ((b1 & 0xc0) === 0x00) {
        const idx = (b1 & 0x3f) * 4;
        r = index[idx]; g = index[idx + 1]; b = index[idx + 2]; a = index[idx + 3];
      } else if ((b1 & 0xc0) === 0x40) {
        r = (r + ((b1 >> 4) & 3) - 2) & 0xff;
        g = (g + ((b1 >> 2) & 3) - 2) & 0xff;
        b = (b + (b1 & 3) - 2) & 0xff;
      } else if ((b1 & 0xc0) === 0x80) {
        const b2 = bytes[p++];
        const vg = (b1 & 0x3f) - 32;
        r = (r + vg - 8 + ((b2 >> 4) & 0x0f)) & 0xff;
        g = (g + vg) & 0xff;
        b = (b + vg - 8 + (b2 & 0x0f)) & 0xff;
      } else {
        run = b1 & 0x3f;
      }
      const hash = ((r * 3 + g * 5 + b * 7 + a * 11) & 63) * 4;
      index[hash] = r; index[hash + 1] = g; index[hash + 2] = b; index[hash + 3] = a;
    }
    const o = px * 4;
    rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = a;
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: 'QOI (Lossless)' };
}

// ============================================================================
// 13 & 14. Adobe Photoshop Document (.psd / .psb — composite raw & PackBits)
// ============================================================================
function decodePackBits(src: Uint8Array, start: number, outLen: number): { out: Uint8Array; next: number } {
  const out = new Uint8Array(outLen);
  let sp = start, dp = 0;
  while (dp < outLen && sp < src.byteLength) {
    const n = (src[sp++] << 24) >> 24;
    if (n >= 0) {
      const cnt = n + 1;
      for (let i = 0; i < cnt && dp < outLen && sp < src.byteLength; i++) out[dp++] = src[sp++];
    } else if (n !== -128) {
      const cnt = 1 - n;
      const v = src[sp++] ?? 0;
      for (let i = 0; i < cnt && dp < outLen; i++) out[dp++] = v;
    }
  }
  return { out, next: sp };
}

export function decodePsdOrPsb(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 34 || readAscii(bytes, 0, 4) !== '8BPS') {
    throw new Error(`"${sourceName}" is not a valid Adobe Photoshop PSD/PSB file`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ver = dv.getUint16(4, false); // 1=PSD, 2=PSB
  const isPsb = ver === 2;
  const channels = dv.getUint16(12, false);
  const height = dv.getUint32(14, false);
  const width = dv.getUint32(18, false);
  const depth = dv.getUint16(22, false);
  const colorMode = dv.getUint16(24, false); // 1=Gray, 2=Indexed, 3=RGB, 4=CMYK
  if (!width || !height || (depth !== 8 && depth !== 16)) {
    throw new Error(`Unsupported PSD/PSB ${width}x${height} ${depth}-bit in "${sourceName}"`);
  }

  let p = 26;
  const colorModeLen = dv.getUint32(p, false); p += 4;
  const palette = colorMode === 2 && colorModeLen >= 768 ? bytes.subarray(p, p + 768) : null;
  p += colorModeLen;
  const imgResLen = dv.getUint32(p, false); p += 4 + imgResLen;
  const layerLen = isPsb ? Number(dv.getBigUint64(p, false)) : dv.getUint32(p, false);
  p += (isPsb ? 8 : 4) + layerLen;

  if (p + 2 > bytes.byteLength) throw new Error(`Missing flattened Image Data section in "${sourceName}"`);
  const compression = dv.getUint16(p, false); p += 2;
  const bytesPerSample = depth >> 3;
  const rowBytes = width * bytesPerSample;
  const chData: Uint8Array[] = [];

  if (compression === 0) {
    for (let c = 0; c < channels; c++) {
      chData.push(bytes.subarray(p, p + height * rowBytes));
      p += height * rowBytes;
    }
  } else if (compression === 1) {
    // Skip per-scanline byte-count table (u16 for PSD, u32 for PSB)
    p += channels * height * (isPsb ? 4 : 2);
    for (let c = 0; c < channels; c++) {
      const plane = new Uint8Array(height * rowBytes);
      for (let y = 0; y < height; y++) {
        const res = decodePackBits(bytes, p, rowBytes);
        plane.set(res.out, y * rowBytes);
        p = res.next;
      }
      chData.push(plane);
    }
  } else {
    throw new Error(`Unsupported PSD compression mode ${compression} in "${sourceName}"`);
  }

  const sampleAt = (ch: number, px: number): number => {
    const arr = chData[ch];
    if (!arr) return 255;
    return bytesPerSample === 2 ? (arr[px * 2] ?? 0) : (arr[px] ?? 0);
  };

  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    if (colorMode === 3) {
      rgba[o] = sampleAt(0, i);
      rgba[o + 1] = sampleAt(1, i);
      rgba[o + 2] = sampleAt(2, i);
      rgba[o + 3] = channels >= 4 ? sampleAt(3, i) : 255;
    } else if (colorMode === 4) {
      // PSD stores CMYK inverted (255 = 0% ink)
      const c = 1 - sampleAt(0, i) / 255;
      const m = 1 - sampleAt(1, i) / 255;
      const y = 1 - sampleAt(2, i) / 255;
      const k = 1 - sampleAt(3, i) / 255;
      rgba[o] = clamp8((1 - c) * (1 - k) * 255);
      rgba[o + 1] = clamp8((1 - m) * (1 - k) * 255);
      rgba[o + 2] = clamp8((1 - y) * (1 - k) * 255);
      rgba[o + 3] = channels >= 5 ? sampleAt(4, i) : 255;
    } else if (colorMode === 2 && palette) {
      const idx = sampleAt(0, i);
      rgba[o] = palette[idx] ?? idx;
      rgba[o + 1] = palette[256 + idx] ?? idx;
      rgba[o + 2] = palette[512 + idx] ?? idx;
      rgba[o + 3] = 255;
    } else {
      const g = sampleAt(0, i);
      rgba[o] = rgba[o + 1] = rgba[o + 2] = g;
      rgba[o + 3] = channels >= 2 ? sampleAt(1, i) : 255;
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `Photoshop ${isPsb ? 'PSB' : 'PSD'} (${depth}-bit)` };
}

// ============================================================================
// 15. GIMP Native Image (.xcf — tile RLE + alpha compositing)
// ============================================================================
export function decodeXcf(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 32 || !readAscii(bytes, 0, 9).startsWith('gimp xcf ')) {
    throw new Error(`"${sourceName}" is not a valid GIMP XCF file`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const verStr = readAscii(bytes, 9, 4);
  const verNum = verStr === 'file' ? 0 : Number(verStr.slice(1)) || 0;
  const ptrSize = verNum >= 11 ? 8 : 4;
  const readPtr = (off: number) => (ptrSize === 8 ? Number(dv.getBigUint64(off, false)) : dv.getUint32(off, false));

  const width = dv.getUint32(14, false);
  const height = dv.getUint32(18, false);
  const baseType = dv.getUint32(22, false); // 0=RGB, 1=Gray
  let p = verNum >= 4 ? 30 : 26;

  // Skip image properties until PROP_END (0)
  let comp = 1;
  while (p + 8 <= bytes.byteLength) {
    const prop = dv.getUint32(p, false);
    const len = dv.getUint32(p + 4, false);
    p += 8;
    if (prop === 0) break;
    if (prop === 17 && len >= 1) comp = bytes[p];
    p += len;
  }

  // Collect layer pointers
  const layerPtrs: number[] = [];
  while (p + ptrSize <= bytes.byteLength) {
    const lp = readPtr(p);
    p += ptrSize;
    if (lp === 0) break;
    layerPtrs.push(lp);
  }
  if (layerPtrs.length === 0) throw new Error(`No layers found in GIMP XCF "${sourceName}"`);

  const canvas = new Uint8ClampedArray(width * height * 4);
  // Composite bottom-to-top
  for (let li = layerPtrs.length - 1; li >= 0; li--) {
    let lp = layerPtrs[li];
    if (lp + 16 > bytes.byteLength) continue;
    const lw = dv.getUint32(lp, false);
    const lh = dv.getUint32(lp + 4, false);
    const ltype = dv.getUint32(lp + 8, false); // 0=RGB, 1=RGBA, 2=Gray, 3=GrayA
    const nameLen = dv.getUint32(lp + 12, false);
    lp += 16 + nameLen;
    let offX = 0, offY = 0, visible = 1;
    while (lp + 8 <= bytes.byteLength) {
      const prop = dv.getUint32(lp, false);
      const len = dv.getUint32(lp + 4, false);
      lp += 8;
      if (prop === 0) break;
      if (prop === 8 && len >= 4) visible = dv.getUint32(lp, false);
      if (prop === 15 && len >= 8) { offX = dv.getInt32(lp, false); offY = dv.getInt32(lp + 4, false); }
      lp += len;
    }
    if (!visible) continue;
    const hierPtr = readPtr(lp);
    if (!hierPtr || hierPtr + 12 + ptrSize > bytes.byteLength) continue;
    const bpp = dv.getUint32(hierPtr + 8, false);
    const levelPtr = readPtr(hierPtr + 12);
    if (!levelPtr || levelPtr + 8 > bytes.byteLength) continue;

    const tilesX = Math.ceil(lw / 64);
    const tilesY = Math.ceil(lh / 64);
    let tp = levelPtr + 8;
    for (let ty = 0; ty < tilesY; ty++) {
      for (let tx = 0; tx < tilesX; tx++) {
        const tileOff = readPtr(tp);
        tp += ptrSize;
        if (!tileOff || tileOff >= bytes.byteLength) continue;
        const tw = Math.min(64, lw - tx * 64);
        const th = Math.min(64, lh - ty * 64);
        const tCount = tw * th;
        const tileBuf = new Uint8Array(tCount * bpp);
        if (comp === 0) {
          tileBuf.set(bytes.subarray(tileOff, tileOff + tileBuf.length));
        } else {
          // GIMP per-channel RLE
          let sp = tileOff;
          for (let ch = 0; ch < bpp; ch++) {
            let i = 0;
            while (i < tCount && sp < bytes.byteLength) {
              const n = bytes[sp++];
              if (n <= 127) {
                let run = n + 1;
                if (n === 127) { run = (bytes[sp++] << 8) | bytes[sp++]; }
                const v = bytes[sp++] ?? 0;
                for (let k = 0; k < run && i < tCount; k++, i++) tileBuf[i * bpp + ch] = v;
              } else {
                let lit = 256 - n;
                if (n === 128) { lit = (bytes[sp++] << 8) | bytes[sp++]; }
                for (let k = 0; k < lit && i < tCount; k++, i++) tileBuf[i * bpp + ch] = bytes[sp++] ?? 0;
              }
            }
          }
        }
        for (let y = 0; y < th; y++) {
          const dy = offY + ty * 64 + y;
          if (dy < 0 || dy >= height) continue;
          for (let x = 0; x < tw; x++) {
            const dx = offX + tx * 64 + x;
            if (dx < 0 || dx >= width) continue;
            const si = (y * tw + x) * bpp;
            let r = 0, g = 0, b = 0, a = 255;
            if (ltype === 0 || ltype === 1) {
              r = tileBuf[si]; g = tileBuf[si + 1]; b = tileBuf[si + 2];
              a = ltype === 1 ? tileBuf[si + 3] : 255;
            } else {
              r = g = b = tileBuf[si];
              a = ltype === 3 ? tileBuf[si + 1] : 255;
            }
            const di = (dy * width + dx) * 4;
            const fa = a / 255;
            canvas[di] = clamp8(r * fa + canvas[di] * (1 - fa));
            canvas[di + 1] = clamp8(g * fa + canvas[di + 1] * (1 - fa));
            canvas[di + 2] = clamp8(b * fa + canvas[di + 2] * (1 - fa));
            canvas[di + 3] = clamp8(a + canvas[di + 3] * (1 - fa));
          }
        }
      }
    }
  }
  void baseType;
  return { width, height, data: canvas, name: sourceName, sourceFormat: `GIMP XCF v${verNum}` };
}

// ============================================================================
// 16. Aseprite Pixel Art (.aseprite — zlib cel compositing)
// ============================================================================
export function decodeAseprite(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 144) throw new Error(`"${sourceName}" is too small for an Aseprite file`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint16(4, true) !== 0xa5e0) {
    throw new Error(`"${sourceName}" does not start with Aseprite magic 0xA5E0`);
  }
  const width = dv.getUint16(8, true);
  const height = dv.getUint16(10, true);
  const bpp = dv.getUint16(12, true); // 32=RGBA, 16=GrayA, 8=Indexed
  if (!width || !height) throw new Error(`Invalid Aseprite dimensions ${width}x${height} in "${sourceName}"`);

  // Parse frame 0 at byte 128
  const frameMagic = dv.getUint16(128 + 4, true);
  if (frameMagic !== 0xf1fa) throw new Error(`Invalid Aseprite frame header in "${sourceName}"`);
  const oldChunks = dv.getUint16(128 + 6, true);
  const newChunks = dv.getUint32(128 + 12, true);
  const numChunks = newChunks || oldChunks;

  const palette = new Uint8Array(256 * 4);
  const cels: Array<{ x: number; y: number; w: number; h: number; data: Uint8Array }> = [];
  let p = 144;
  for (let i = 0; i < numChunks && p + 6 <= bytes.byteLength; i++) {
    const cSize = dv.getUint32(p, true);
    const cType = dv.getUint16(p + 4, true);
    const body = p + 6;
    if (cType === 0x2019 && cSize >= 26) {
      // New palette chunk
      const first = dv.getUint32(body + 4, true);
      const last = dv.getUint32(body + 8, true);
      let cp = body + 20;
      for (let idx = first; idx <= last && cp + 6 <= p + cSize; idx++) {
        const flags = dv.getUint16(cp, true);
        palette[idx * 4] = bytes[cp + 2];
        palette[idx * 4 + 1] = bytes[cp + 3];
        palette[idx * 4 + 2] = bytes[cp + 4];
        palette[idx * 4 + 3] = bytes[cp + 5];
        cp += 6;
        if (flags & 1) { const nLen = dv.getUint16(cp, true); cp += 2 + nLen; }
      }
    } else if (cType === 0x2005 && cSize >= 26) {
      // Cel chunk
      const cx = dv.getInt16(body + 2, true);
      const cy = dv.getInt16(body + 4, true);
      const celType = dv.getUint16(body + 7, true); // 0=raw, 2=zlib
      if (celType === 0 || celType === 2) {
        const cw = dv.getUint16(body + 16, true);
        const ch = dv.getUint16(body + 18, true);
        const rawSlice = bytes.subarray(body + 20, p + cSize);
        const pix = celType === 2 ? pako.inflate(rawSlice) : rawSlice;
        cels.push({ x: cx, y: cy, w: cw, h: ch, data: pix });
      }
    }
    p += Math.max(6, cSize);
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  for (const cel of cels) {
    for (let y = 0; y < cel.h; y++) {
      const dy = cel.y + y;
      if (dy < 0 || dy >= height) continue;
      for (let x = 0; x < cel.w; x++) {
        const dx = cel.x + x;
        if (dx < 0 || dx >= width) continue;
        const idx = y * cel.w + x;
        let r = 0, g = 0, b = 0, a = 255;
        if (bpp === 32) {
          r = cel.data[idx * 4] ?? 0; g = cel.data[idx * 4 + 1] ?? 0; b = cel.data[idx * 4 + 2] ?? 0; a = cel.data[idx * 4 + 3] ?? 255;
        } else if (bpp === 16) {
          r = g = b = cel.data[idx * 2] ?? 0; a = cel.data[idx * 2 + 1] ?? 255;
        } else {
          const ci = cel.data[idx] ?? 0;
          r = palette[ci * 4]; g = palette[ci * 4 + 1]; b = palette[ci * 4 + 2]; a = palette[ci * 4 + 3];
        }
        const di = (dy * width + dx) * 4;
        const fa = a / 255;
        rgba[di] = clamp8(r * fa + rgba[di] * (1 - fa));
        rgba[di + 1] = clamp8(g * fa + rgba[di + 1] * (1 - fa));
        rgba[di + 2] = clamp8(b * fa + rgba[di + 2] * (1 - fa));
        rgba[di + 3] = clamp8(a + rgba[di + 3] * (1 - fa));
      }
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `Aseprite (${bpp}-bit)` };
}

// ============================================================================
// 17 & 18. OpenRaster (.ora) & Krita (.kra) — ZIP mergedimage.png extractor
// ============================================================================
export async function extractMergedPngFromZipDoc(
  bytes: Uint8Array,
  sourceName: string,
  decodePngBytes: (pngBytes: Uint8Array, name: string) => Promise<RgbaImage>,
): Promise<RgbaImage> {
  const zip = await JSZip.loadAsync(bytes);
  const entry = zip.file('mergedimage.png') ?? zip.file('Thumbnails/thumbnail.png') ?? zip.file('preview.png');
  if (!entry) {
    throw new Error(`No mergedimage.png preview found inside "${sourceName}"`);
  }
  const pngBytes = await entry.async('uint8array');
  const img = await decodePngBytes(pngBytes, sourceName);
  const isKra = sourceName.toLowerCase().endsWith('.kra');
  return { ...img, sourceFormat: isKra ? 'Krita (.kra)' : 'OpenRaster (.ora)' };
}

// ============================================================================
// 19 & 20. Windows Icon (.ico) & Cursor (.cur) — embedded PNG or DIB BMP
// ============================================================================
export async function decodeIcoOrCur(
  bytes: Uint8Array,
  sourceName: string,
  decodePngBytes: (pngBytes: Uint8Array, name: string) => Promise<RgbaImage>,
): Promise<RgbaImage> {
  if (bytes.byteLength < 22) throw new Error(`"${sourceName}" is too small for an ICO/CUR file`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const reserved = dv.getUint16(0, true);
  const type = dv.getUint16(2, true); // 1=ICO, 2=CUR
  const count = dv.getUint16(4, true);
  if (reserved !== 0 || (type !== 1 && type !== 2) || count === 0) {
    throw new Error(`"${sourceName}" is not a valid Windows ICO/CUR file`);
  }
  // Pick largest image entry
  let bestIdx = 0, bestArea = -1;
  for (let i = 0; i < count && 6 + (i + 1) * 16 <= bytes.byteLength; i++) {
    const e = 6 + i * 16;
    const w = bytes[e] || 256;
    const h = bytes[e + 1] || 256;
    if (w * h > bestArea) { bestArea = w * h; bestIdx = i; }
  }
  const e = 6 + bestIdx * 16;
  const imgSize = dv.getUint32(e + 8, true);
  const imgOff = dv.getUint32(e + 12, true);
  if (imgOff + imgSize > bytes.byteLength) throw new Error(`Truncated ICO/CUR entry in "${sourceName}"`);
  const entry = bytes.subarray(imgOff, imgOff + imgSize);

  // Embedded PNG (89 50 4E 47)
  if (entry[0] === 0x89 && entry[1] === 0x50 && entry[2] === 0x4e && entry[3] === 0x47) {
    const img = await decodePngBytes(entry, sourceName);
    return { ...img, sourceFormat: type === 2 ? 'Windows CUR (PNG)' : 'Windows ICO (PNG)' };
  }

  // Embedded DIB BMP (BITMAPINFOHEADER)
  const edv = new DataView(entry.buffer, entry.byteOffset, entry.byteLength);
  const hdrSize = edv.getUint32(0, true);
  const width = Math.abs(edv.getInt32(4, true));
  const height = Math.abs(edv.getInt32(8, true)) >> 1; // XOR + AND masks share double height
  const bpp = edv.getUint16(14, true);
  const rgba = new Uint8ClampedArray(width * height * 4);
  const palCount = bpp <= 8 ? (edv.getUint32(32, true) || (1 << bpp)) : 0;
  const palOff = hdrSize;
  const xorOff = palOff + palCount * 4;
  const rowStride = ((width * bpp + 31) >> 5) * 4;
  const andOff = xorOff + rowStride * height;
  const andStride = ((width + 31) >> 5) * 4;

  for (let y = 0; y < height; y++) {
    const srcY = height - 1 - y;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const andBit = andOff + srcY * andStride + (x >> 3) < entry.byteLength
        ? (entry[andOff + srcY * andStride + (x >> 3)] >> (7 - (x & 7))) & 1
        : 0;
      if (bpp === 32) {
        const s = xorOff + srcY * rowStride + x * 4;
        rgba[o] = entry[s + 2] ?? 0;
        rgba[o + 1] = entry[s + 1] ?? 0;
        rgba[o + 2] = entry[s] ?? 0;
        rgba[o + 3] = entry[s + 3] ?? 255;
      } else if (bpp === 24) {
        const s = xorOff + srcY * rowStride + x * 3;
        rgba[o] = entry[s + 2] ?? 0;
        rgba[o + 1] = entry[s + 1] ?? 0;
        rgba[o + 2] = entry[s] ?? 0;
        rgba[o + 3] = andBit ? 0 : 255;
      } else {
        let idx = 0;
        if (bpp === 8) idx = entry[xorOff + srcY * rowStride + x] ?? 0;
        else if (bpp === 4) idx = ((entry[xorOff + srcY * rowStride + (x >> 1)] ?? 0) >> ((x & 1) ? 0 : 4)) & 0xf;
        else idx = ((entry[xorOff + srcY * rowStride + (x >> 3)] ?? 0) >> (7 - (x & 7))) & 1;
        rgba[o] = entry[palOff + idx * 4 + 2] ?? 0;
        rgba[o + 1] = entry[palOff + idx * 4 + 1] ?? 0;
        rgba[o + 2] = entry[palOff + idx * 4] ?? 0;
        rgba[o + 3] = andBit ? 0 : 255;
      }
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `Windows ${type === 2 ? 'CUR' : 'ICO'} (${bpp}bpp)` };
}

// ============================================================================
// 21. macOS Icon (.icns — PNG chunks or PackBits RGB + alpha mask)
// ============================================================================
export async function decodeIcns(
  bytes: Uint8Array,
  sourceName: string,
  decodePngBytes: (pngBytes: Uint8Array, name: string) => Promise<RgbaImage>,
): Promise<RgbaImage> {
  if (bytes.byteLength < 16 || readAscii(bytes, 0, 4) !== 'icns') {
    throw new Error(`"${sourceName}" is not a valid macOS .icns file`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let bestPng: Uint8Array | null = null;
  let fallbackRgb: { size: number; data: Uint8Array } | null = null;

  let p = 8;
  while (p + 8 <= bytes.byteLength) {
    const tag = readAscii(bytes, p, 4);
    const len = dv.getUint32(p + 4, false);
    if (len < 8 || p + len > bytes.byteLength) break;
    const body = bytes.subarray(p + 8, p + len);
    if (body[0] === 0x89 && body[1] === 0x50 && body[2] === 0x4e && body[3] === 0x47) {
      if (!bestPng || body.byteLength > bestPng.byteLength) bestPng = body;
    } else if (tag === 'is32' || tag === 'il32' || tag === 'ih32' || tag === 'it32') {
      const sz = tag === 'is32' ? 16 : tag === 'il32' ? 32 : tag === 'ih32' ? 48 : 128;
      if (!fallbackRgb || sz > fallbackRgb.size) fallbackRgb = { size: sz, data: body };
    }
    p += len;
  }

  if (bestPng) {
    const img = await decodePngBytes(bestPng, sourceName);
    return { ...img, sourceFormat: 'macOS ICNS (PNG)' };
  }
  if (fallbackRgb) {
    const dim = fallbackRgb.size;
    const rgba = new Uint8ClampedArray(dim * dim * 4);
    for (let i = 0; i < dim * dim; i++) {
      rgba[i * 4] = fallbackRgb.data[i * 4 + 1] ?? 0;
      rgba[i * 4 + 1] = fallbackRgb.data[i * 4 + 2] ?? 0;
      rgba[i * 4 + 2] = fallbackRgb.data[i * 4 + 3] ?? 0;
      rgba[i * 4 + 3] = 255;
    }
    return { width: dim, height: dim, data: rgba, name: sourceName, sourceFormat: `macOS ICNS (${dim}x${dim})` };
  }
  throw new Error(`No decodable PNG or RGB icon entry found in "${sourceName}"`);
}

// ============================================================================
// 22. Suckless Farbfeld (.ff — 16-bit big-endian RGBA)
// ============================================================================
export function decodeFarbfeld(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 16 || readAscii(bytes, 0, 8) !== 'farbfeld') {
    throw new Error(`"${sourceName}" is not a valid Farbfeld (.ff) image`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = dv.getUint32(8, false);
  const height = dv.getUint32(12, false);
  if (!width || !height || 16 + width * height * 8 > bytes.byteLength) {
    throw new Error(`Invalid Farbfeld dimensions ${width}x${height} in "${sourceName}"`);
  }
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const o = 16 + i * 8;
    rgba[i * 4] = dv.getUint16(o, false) >> 8;
    rgba[i * 4 + 1] = dv.getUint16(o + 2, false) >> 8;
    rgba[i * 4 + 2] = dv.getUint16(o + 4, false) >> 8;
    rgba[i * 4 + 3] = dv.getUint16(o + 6, false) >> 8;
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: 'Farbfeld (16-bit RGBA)' };
}

// ============================================================================
// 23–27. Netpbm Complete Suite (.ppm, .pgm, .pbm, .pam, .pnm — P1 through P7)
// ============================================================================
export function decodeNetpbm(bytes: Uint8Array, sourceName: string): RgbaImage {
  let p = 0;
  const skipWs = () => {
    while (p < bytes.byteLength) {
      const c = bytes[p];
      if (c === 0x23) {
        while (p < bytes.byteLength && bytes[p] !== 0x0a) p++;
      } else if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) {
        p++;
      } else break;
    }
  };
  const nextTok = (): string => {
    skipWs();
    let s = '';
    while (p < bytes.byteLength) {
      const c = bytes[p];
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x23) break;
      s += String.fromCharCode(c);
      p++;
    }
    return s;
  };

  const magic = nextTok();
  if (!/^P[1-7]$/.test(magic)) throw new Error(`"${sourceName}" is not a valid Netpbm (P1–P7) file`);

  let width = 0, height = 0, maxval = 255, depth = 3;
  if (magic === 'P7') {
    while (p < bytes.byteLength) {
      let line = '';
      while (p < bytes.byteLength && bytes[p] !== 0x0a) { line += String.fromCharCode(bytes[p++]); }
      if (bytes[p] === 0x0a) p++;
      const t = line.trim();
      if (t === 'ENDHDR') break;
      if (t.startsWith('#') || !t) continue;
      const parts = t.split(/\s+/);
      if (parts[0] === 'WIDTH') width = Number(parts[1]);
      else if (parts[0] === 'HEIGHT') height = Number(parts[1]);
      else if (parts[0] === 'DEPTH') depth = Number(parts[1]);
      else if (parts[0] === 'MAXVAL') maxval = Number(parts[1]);
    }
  } else {
    width = Number(nextTok());
    height = Number(nextTok());
    if (magic !== 'P1' && magic !== 'P4') maxval = Number(nextTok());
    if (p < bytes.byteLength) p++; // single whitespace after header
  }

  if (!width || !height) throw new Error(`Invalid Netpbm dimensions ${width}x${height} in "${sourceName}"`);
  const rgba = new Uint8ClampedArray(width * height * 4);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const twoByte = maxval > 255;
  const scale = 255 / (maxval || 1);

  if (magic === 'P1') {
    for (let i = 0; i < width * height; i++) {
      const bit = Number(nextTok());
      const v = bit ? 0 : 255;
      rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = v;
      rgba[i * 4 + 3] = 255;
    }
  } else if (magic === 'P2') {
    for (let i = 0; i < width * height; i++) {
      const v = clamp8(Number(nextTok()) * scale);
      rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = v;
      rgba[i * 4 + 3] = 255;
    }
  } else if (magic === 'P3') {
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = clamp8(Number(nextTok()) * scale);
      rgba[i * 4 + 1] = clamp8(Number(nextTok()) * scale);
      rgba[i * 4 + 2] = clamp8(Number(nextTok()) * scale);
      rgba[i * 4 + 3] = 255;
    }
  } else if (magic === 'P4') {
    const rowBytes = Math.ceil(width / 8);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const bit = ((bytes[p + y * rowBytes + (x >> 3)] ?? 0) >> (7 - (x & 7))) & 1;
        const v = bit ? 0 : 255;
        const o = (y * width + x) * 4;
        rgba[o] = rgba[o + 1] = rgba[o + 2] = v;
        rgba[o + 3] = 255;
      }
    }
  } else if (magic === 'P5' || magic === 'P6' || magic === 'P7') {
    const ch = magic === 'P5' ? 1 : magic === 'P6' ? 3 : depth;
    for (let i = 0; i < width * height; i++) {
      const vals: number[] = [];
      for (let c = 0; c < ch; c++) {
        const raw = twoByte ? dv.getUint16(p, false) : (bytes[p] ?? 0);
        p += twoByte ? 2 : 1;
        vals.push(clamp8(raw * scale));
      }
      const o = i * 4;
      if (ch === 1) { rgba[o] = rgba[o + 1] = rgba[o + 2] = vals[0]; rgba[o + 3] = 255; }
      else if (ch === 2) { rgba[o] = rgba[o + 1] = rgba[o + 2] = vals[0]; rgba[o + 3] = vals[1]; }
      else { rgba[o] = vals[0]; rgba[o + 1] = vals[1]; rgba[o + 2] = vals[2]; rgba[o + 3] = ch >= 4 ? vals[3] : 255; }
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `Netpbm ${magic}` };
}

// ============================================================================
// 28 & 29. X11 Bitmap (.xbm) & X11 PixMap (.xpm)
// ============================================================================
export function decodeXbm(bytes: Uint8Array, sourceName: string): RgbaImage {
  const txt = new TextDecoder().decode(bytes);
  const wm = txt.match(/#define\s+\S+_width\s+(\d+)/);
  const hm = txt.match(/#define\s+\S+_height\s+(\d+)/);
  if (!wm || !hm) throw new Error(`Missing #define width/height in XBM "${sourceName}"`);
  const width = Number(wm[1]);
  const height = Number(hm[1]);
  const body = txt.slice(txt.indexOf('{') + 1, txt.lastIndexOf('}'));
  const vals = [...body.matchAll(/0x[0-9a-fA-F]+|\d+/g)].map((m) => Number(m[0]));
  const rowBytes = Math.ceil(width / 8);
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const bit = ((vals[y * rowBytes + (x >> 3)] ?? 0) >> (x & 7)) & 1; // XBM is LSB-first
      const v = bit ? 0 : 255;
      const o = (y * width + x) * 4;
      rgba[o] = rgba[o + 1] = rgba[o + 2] = v;
      rgba[o + 3] = 255;
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: 'X11 XBM (1-bit)' };
}

const XPM_NAMED: Record<string, [number, number, number, number]> = {
  none: [0, 0, 0, 0],
  black: [0, 0, 0, 255],
  white: [255, 255, 255, 255],
  red: [255, 0, 0, 255],
  green: [0, 128, 0, 255],
  lime: [0, 255, 0, 255],
  blue: [0, 0, 255, 255],
  yellow: [255, 255, 0, 255],
  cyan: [0, 255, 255, 255],
  magenta: [255, 0, 255, 255],
  gray: [128, 128, 128, 255],
  grey: [128, 128, 128, 255],
};

export function decodeXpm(bytes: Uint8Array, sourceName: string): RgbaImage {
  const txt = new TextDecoder().decode(bytes);
  const strings = [...txt.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  if (strings.length < 3) throw new Error(`Invalid XPM structure in "${sourceName}"`);
  const [width, height, nColors, cpp] = strings[0].trim().split(/\s+/).map(Number);
  if (!width || !height || !nColors || !cpp) {
    throw new Error(`Invalid XPM header "${strings[0]}" in "${sourceName}"`);
  }
  const map = new Map<string, [number, number, number, number]>();
  for (let i = 0; i < nColors; i++) {
    const line = strings[1 + i] ?? '';
    const key = line.slice(0, cpp);
    const cm = line.slice(cpp).match(/\bc\s+(\S+)/);
    const col = (cm?.[1] ?? '#000000').toLowerCase();
    if (col.startsWith('#') && col.length === 7) {
      map.set(key, [parseInt(col.slice(1, 3), 16), parseInt(col.slice(3, 5), 16), parseInt(col.slice(5, 7), 16), 255]);
    } else if (col.startsWith('#') && col.length === 4) {
      map.set(key, [parseInt(col[1], 16) * 17, parseInt(col[2], 16) * 17, parseInt(col[3], 16) * 17, 255]);
    } else {
      map.set(key, XPM_NAMED[col] ?? [128, 128, 128, 255]);
    }
  }
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = strings[1 + nColors + y] ?? '';
    for (let x = 0; x < width; x++) {
      const sym = row.slice(x * cpp, (x + 1) * cpp);
      const c = map.get(sym) ?? [0, 0, 0, 255];
      const o = (y * width + x) * 4;
      rgba[o] = c[0]; rgba[o + 1] = c[1]; rgba[o + 2] = c[2]; rgba[o + 3] = c[3];
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `X11 XPM (${nColors} colors)` };
}

// ============================================================================
// 30 & 31. Sun Raster (.ras / .sun — 1/8/24/32-bit raw & RLE)
// ============================================================================
export function decodeSunRaster(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 32) throw new Error(`"${sourceName}" is too small for a Sun Raster image`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, false) !== 0x59a66a95) {
    throw new Error(`"${sourceName}" does not start with Sun Raster magic 0x59A66A95`);
  }
  const width = dv.getUint32(4, false);
  const height = dv.getUint32(8, false);
  const depth = dv.getUint32(12, false);
  const type = dv.getUint32(20, false); // 1=std, 2=RLE, 3=RGB
  const mapType = dv.getUint32(24, false);
  const mapLen = dv.getUint32(28, false);
  const palOff = 32;
  const dataOff = 32 + mapLen;
  const rowBytes = (Math.ceil((width * depth) / 8) + 1) & ~1;

  let pix: Uint8Array;
  if (type === 2) {
    pix = new Uint8Array(height * rowBytes);
    let sp = dataOff, dp = 0;
    while (dp < pix.length && sp < bytes.byteLength) {
      const b = bytes[sp++];
      if (b === 0x80) {
        const cnt = bytes[sp++] ?? 0;
        if (cnt === 0) {
          pix[dp++] = 0x80;
        } else {
          const val = bytes[sp++] ?? 0;
          for (let i = 0; i <= cnt && dp < pix.length; i++) pix[dp++] = val;
        }
      } else {
        pix[dp++] = b;
      }
    }
  } else {
    pix = bytes.subarray(dataOff);
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  const palEntries = mapType === 1 ? Math.floor(mapLen / 3) : 0;
  for (let y = 0; y < height; y++) {
    const rBase = y * rowBytes;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (depth === 32) {
        const s = rBase + x * 4;
        rgba[o] = type === 3 ? pix[s + 1] : pix[s + 3];
        rgba[o + 1] = pix[s + 2];
        rgba[o + 2] = type === 3 ? pix[s + 3] : pix[s + 1];
        rgba[o + 3] = 255;
      } else if (depth === 24) {
        const s = rBase + x * 3;
        rgba[o] = type === 3 ? pix[s] : pix[s + 2];
        rgba[o + 1] = pix[s + 1];
        rgba[o + 2] = type === 3 ? pix[s + 2] : pix[s];
        rgba[o + 3] = 255;
      } else if (depth === 8) {
        const idx = pix[rBase + x] ?? 0;
        if (palEntries > idx) {
          rgba[o] = bytes[palOff + idx];
          rgba[o + 1] = bytes[palOff + palEntries + idx];
          rgba[o + 2] = bytes[palOff + palEntries * 2 + idx];
        } else {
          rgba[o] = rgba[o + 1] = rgba[o + 2] = idx;
        }
        rgba[o + 3] = 255;
      } else {
        const bit = ((pix[rBase + (x >> 3)] ?? 0) >> (7 - (x & 7))) & 1;
        rgba[o] = rgba[o + 1] = rgba[o + 2] = bit ? 0 : 255;
        rgba[o + 3] = 255;
      }
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `Sun Raster (${depth}-bit)` };
}

// ============================================================================
// 32. Wireless Bitmap (.wbmp — Type 0 monochrome)
// ============================================================================
export function decodeWbmp(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 5 || bytes[0] !== 0) {
    throw new Error(`"${sourceName}" is not a valid WBMP Type 0 bitmap`);
  }
  let p = 2;
  const readUintVar = (): number => {
    let val = 0;
    while (p < bytes.byteLength) {
      const b = bytes[p++];
      val = (val << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) break;
    }
    return val;
  };
  const width = readUintVar();
  const height = readUintVar();
  if (!width || !height || width > 16384 || height > 16384) {
    throw new Error(`Invalid WBMP dimensions ${width}x${height} in "${sourceName}"`);
  }
  const rowBytes = Math.ceil(width / 8);
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const bit = ((bytes[p + y * rowBytes + (x >> 3)] ?? 0) >> (7 - (x & 7))) & 1;
      const v = bit ? 255 : 0; // WBMP: 1 = white, 0 = black
      const o = (y * width + x) * 4;
      rgba[o] = rgba[o + 1] = rgba[o + 2] = v;
      rgba[o + 3] = 255;
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: 'WBMP (1-bit)' };
}
