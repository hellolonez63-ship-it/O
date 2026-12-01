/**
 * Extra Game Engine, Mobile GPU, Console & Retro Modding Texture Decoders (23 formats):
 *   .fsh, .pkm, .blp, .iwi, .xnb, .tex, .bti, .tex0, .bntx, .ctpk, .gim, .tim, .tm2,
 *   .utx, .spr, .wal, .mip, .pcx, .lbm, .iff, .gvr, .xvr, .dtx
 *
 * 100% pure TypeScript — zero extra WASM.
 */

import * as pako from 'pako';
import { decodeAstc, decodeGxTexture } from './consoleTextures';
import { decodeBc5, decodeDxt1, decodeDxt3, decodeDxt5 } from './dds';
import type { RgbaImage } from './types';

function clamp8(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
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

// ============================================================================
// Shared Pure-TS ETC1 / ETC1A4 / ETC2 RGB8 Block Decoder (used by .pkm & .ctpk)
// ============================================================================
const ETC1_MOD_TABLE: readonly (readonly number[])[] = [
  [2, 8, -2, -8],
  [5, 17, -5, -17],
  [9, 29, -9, -29],
  [13, 42, -13, -42],
  [18, 60, -18, -60],
  [24, 80, -24, -80],
  [33, 106, -33, -106],
  [47, 183, -47, -183],
];

function decodeEtc1Block(
  bytes: Uint8Array,
  off: number,
  out: Uint8ClampedArray,
  bx: number,
  by: number,
  width: number,
  height: number,
  alphaBlockOff = -1,
): void {
  const b0 = bytes[off] ?? 0;
  const b1 = bytes[off + 1] ?? 0;
  const b2 = bytes[off + 2] ?? 0;
  const b3 = bytes[off + 3] ?? 0;
  const hi = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
  const lo = (((bytes[off + 4] ?? 0) << 24) | ((bytes[off + 5] ?? 0) << 16) | ((bytes[off + 6] ?? 0) << 8) | (bytes[off + 7] ?? 0)) >>> 0;

  const flip = (b3 & 1) !== 0;
  const diff = (b3 & 2) !== 0;
  const cw1 = (b3 >> 5) & 7;
  const cw2 = (b3 >> 2) & 7;

  let r1: number, g1: number, b1c: number;
  let r2: number, g2: number, b2c: number;

  if (diff) {
    const r5 = (b0 >> 3) & 31;
    const g5 = (b1 >> 3) & 31;
    const b5 = (b2 >> 3) & 31;
    const dr = ((b0 & 7) << 29) >> 29;
    const dg = ((b1 & 7) << 29) >> 29;
    const db = ((b2 & 7) << 29) >> 29;
    r1 = (r5 << 3) | (r5 >> 2);
    g1 = (g5 << 3) | (g5 >> 2);
    b1c = (b5 << 3) | (b5 >> 2);
    const r5b = (r5 + dr) & 31;
    const g5b = (g5 + dg) & 31;
    const b5b = (b5 + db) & 31;
    r2 = (r5b << 3) | (r5b >> 2);
    g2 = (g5b << 3) | (g5b >> 2);
    b2c = (b5b << 3) | (b5b >> 2);
  } else {
    r1 = ((b0 >> 4) & 15) * 17;
    r2 = (b0 & 15) * 17;
    g1 = ((b1 >> 4) & 15) * 17;
    g2 = (b1 & 15) * 17;
    b1c = ((b2 >> 4) & 15) * 17;
    b2c = (b2 & 15) * 17;
  }
  void hi;

  for (let px = 0; px < 4; px++) {
    for (let py = 0; py < 4; py++) {
      const x = bx + px;
      const y = by + py;
      if (x >= width || y >= height) continue;
      const idx = px * 4 + py; // ETC1 pixels are column-major
      const lsb = (lo >>> idx) & 1;
      const msb = (lo >>> (idx + 16)) & 1;
      const modIdx = (msb << 1) | lsb;
      const useSub2 = flip ? py >= 2 : px >= 2;
      const delta = ETC1_MOD_TABLE[useSub2 ? cw2 : cw1][modIdx];
      const br = useSub2 ? r2 : r1;
      const bg = useSub2 ? g2 : g1;
      const bb = useSub2 ? b2c : b1c;
      let alpha = 255;
      if (alphaBlockOff >= 0) {
        // 3DS ETC1A4: 64-bit column-major 4-bit alpha per pixel
        const nibbleByte = bytes[alphaBlockOff + (idx >> 1)] ?? 0xff;
        const a4 = (idx & 1) === 0 ? nibbleByte & 0xf : (nibbleByte >> 4) & 0xf;
        alpha = a4 * 17;
      }
      const o = (y * width + x) * 4;
      out[o] = clamp8(br + delta);
      out[o + 1] = clamp8(bg + delta);
      out[o + 2] = clamp8(bb + delta);
      out[o + 3] = alpha;
    }
  }
}

export function decodeEtc1Image(
  src: Uint8Array,
  width: number,
  height: number,
  hasAlpha4 = false,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const bw = Math.ceil(width / 4);
  const bh = Math.ceil(height / 4);
  const stride = hasAlpha4 ? 16 : 8;
  let off = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      if (off + stride > src.byteLength) return out;
      if (hasAlpha4) {
        decodeEtc1Block(src, off + 8, out, bx * 4, by * 4, width, height, off);
      } else {
        decodeEtc1Block(src, off, out, bx * 4, by * 4, width, height, -1);
      }
      off += stride;
    }
  }
  return out;
}

// ============================================================================
// 1. Ericsson PKM (.pkm — ETC1 / ETC2 mobile GPU textures)
// ============================================================================
export function decodePkm(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 16) throw new Error(`"${sourceName}" is too small for a PKM texture`);
  const magic = readAscii(bytes, 0, 6);
  if (magic !== 'PKM 10' && magic !== 'PKM 20') {
    throw new Error(`"${sourceName}" is not a valid PKM 10/20 texture`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const type = dv.getUint16(6, false);
  const extW = dv.getUint16(8, false);
  const extH = dv.getUint16(10, false);
  const width = dv.getUint16(12, false) || extW;
  const height = dv.getUint16(14, false) || extH;
  if (!width || !height || width > 16384 || height > 16384) {
    throw new Error(`Invalid PKM dimensions ${width}x${height} in "${sourceName}"`);
  }
  const hasEtc2Alpha = magic === 'PKM 20' && (type === 3 || type === 4);
  const rgba = new Uint8ClampedArray(width * height * 4);
  const bw = Math.ceil(extW / 4);
  const bh = Math.ceil(extH / 4);
  let off = 16;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      if (hasEtc2Alpha) {
        // Skip 8-byte EAC alpha block (or read base codeword as flat alpha)
        const baseAlpha = bytes[off] ?? 255;
        off += 8;
        if (off + 8 <= bytes.byteLength) {
          decodeEtc1Block(bytes, off, rgba, bx * 4, by * 4, width, height, -1);
          for (let py = 0; py < 4; py++) {
            for (let px = 0; px < 4; px++) {
              const x = bx * 4 + px;
              const y = by * 4 + py;
              if (x < width && y < height) rgba[(y * width + x) * 4 + 3] = baseAlpha;
            }
          }
        }
        off += 8;
      } else {
        if (off + 8 <= bytes.byteLength) {
          decodeEtc1Block(bytes, off, rgba, bx * 4, by * 4, width, height, -1);
        }
        off += 8;
      }
    }
  }
  return {
    width,
    height,
    data: rgba,
    name: sourceName,
    sourceFormat: `PKM (${magic === 'PKM 10' ? 'ETC1' : 'ETC2'})`,
  };
}

// ============================================================================
// 2. EA Sports / FIFA Classic SHPI Texture Archive (.fsh)
// ============================================================================
export function decodeFsh(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 32 || readAscii(bytes, 0, 4) !== 'SHPI') {
    throw new Error(`"${sourceName}" is not a valid EA SHPI (.fsh) texture archive`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numObjs = dv.getUint32(8, true);

  // First pass: look for an optional shared CLUT palette entry (0x24 = 24-bit, 0x2A = 32-bit, 0x22 = 24-bit DOS)
  let palette: Uint8Array | null = null;
  let imgOff = -1;
  let imgCode = 0;
  let width = 0;
  let height = 0;

  for (let i = 0; i < numObjs && 16 + (i + 1) * 8 <= bytes.byteLength; i++) {
    const entryOff = dv.getUint32(16 + i * 8 + 4, true);
    if (entryOff + 16 > bytes.byteLength) continue;
    const code = bytes[entryOff] & 0x7f;
    if (code === 0x24 || code === 0x2a || code === 0x22) {
      const count = dv.getUint16(entryOff + 4, true) || 256;
      const pal = new Uint8Array(count * 4);
      const pStart = entryOff + 16;
      for (let c = 0; c < count; c++) {
        if (code === 0x2a) {
          pal[c * 4] = bytes[pStart + c * 4 + 2] ?? 0;
          pal[c * 4 + 1] = bytes[pStart + c * 4 + 1] ?? 0;
          pal[c * 4 + 2] = bytes[pStart + c * 4] ?? 0;
          pal[c * 4 + 3] = bytes[pStart + c * 4 + 3] ?? 255;
        } else {
          const mul = code === 0x22 ? 4 : 1;
          pal[c * 4] = clamp8((bytes[pStart + c * 3] ?? 0) * mul);
          pal[c * 4 + 1] = clamp8((bytes[pStart + c * 3 + 1] ?? 0) * mul);
          pal[c * 4 + 2] = clamp8((bytes[pStart + c * 3 + 2] ?? 0) * mul);
          pal[c * 4 + 3] = 255;
        }
      }
      palette = pal;
    } else if (imgOff < 0 && [0x60, 0x61, 0x62, 0x7b, 0x7d, 0x7e, 0x7f, 0x6d, 0x78].includes(code)) {
      imgOff = entryOff;
      imgCode = code;
      width = dv.getUint16(entryOff + 4, true);
      height = dv.getUint16(entryOff + 6, true);
    }
  }

  if (imgOff < 0 || !width || !height) {
    throw new Error(`No decodable texture record found in EA FSH "${sourceName}"`);
  }

  const data = bytes.subarray(imgOff + 16);
  let rgba: Uint8ClampedArray;
  let fmtLabel = `0x${imgCode.toString(16)}`;

  if (imgCode === 0x60) {
    rgba = decodeDxt1(data, width, height);
    fmtLabel = 'DXT1';
  } else if (imgCode === 0x61) {
    rgba = decodeDxt3(data, width, height);
    fmtLabel = 'DXT3';
  } else if (imgCode === 0x62) {
    rgba = decodeDxt5(data, width, height);
    fmtLabel = 'DXT5';
  } else {
    rgba = new Uint8ClampedArray(width * height * 4);
    const pxCount = width * height;
    if (imgCode === 0x7d) {
      fmtLabel = 'BGRA8888';
      for (let i = 0; i < pxCount; i++) {
        rgba[i * 4] = data[i * 4 + 2] ?? 0;
        rgba[i * 4 + 1] = data[i * 4 + 1] ?? 0;
        rgba[i * 4 + 2] = data[i * 4] ?? 0;
        rgba[i * 4 + 3] = data[i * 4 + 3] ?? 255;
      }
    } else if (imgCode === 0x7f) {
      fmtLabel = 'BGR888';
      for (let i = 0; i < pxCount; i++) {
        rgba[i * 4] = data[i * 3 + 2] ?? 0;
        rgba[i * 4 + 1] = data[i * 3 + 1] ?? 0;
        rgba[i * 4 + 2] = data[i * 3] ?? 0;
        rgba[i * 4 + 3] = 255;
      }
    } else if (imgCode === 0x78) {
      fmtLabel = 'RGB565';
      const ddv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      for (let i = 0; i < pxCount && i * 2 + 2 <= data.byteLength; i++) {
        const v = ddv.getUint16(i * 2, true);
        rgba[i * 4] = (((v >> 11) & 31) * 255) / 31;
        rgba[i * 4 + 1] = (((v >> 5) & 63) * 255) / 63;
        rgba[i * 4 + 2] = ((v & 31) * 255) / 31;
        rgba[i * 4 + 3] = 255;
      }
    } else if (imgCode === 0x7e) {
      fmtLabel = 'ARGB1555';
      const ddv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      for (let i = 0; i < pxCount && i * 2 + 2 <= data.byteLength; i++) {
        const v = ddv.getUint16(i * 2, true);
        rgba[i * 4] = (((v >> 10) & 31) * 255) / 31;
        rgba[i * 4 + 1] = (((v >> 5) & 31) * 255) / 31;
        rgba[i * 4 + 2] = ((v & 31) * 255) / 31;
        rgba[i * 4 + 3] = v & 0x8000 ? 255 : 0;
      }
    } else if (imgCode === 0x6d) {
      fmtLabel = 'ARGB4444';
      const ddv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      for (let i = 0; i < pxCount && i * 2 + 2 <= data.byteLength; i++) {
        const v = ddv.getUint16(i * 2, true);
        rgba[i * 4] = ((v >> 8) & 15) * 17;
        rgba[i * 4 + 1] = ((v >> 4) & 15) * 17;
        rgba[i * 4 + 2] = (v & 15) * 17;
        rgba[i * 4 + 3] = ((v >> 12) & 15) * 17;
      }
    } else {
      // 0x7B: 8-bit paletted
      fmtLabel = 'PAL8';
      for (let i = 0; i < pxCount; i++) {
        const idx = data[i] ?? 0;
        if (palette && idx * 4 + 3 < palette.length) {
          rgba[i * 4] = palette[idx * 4];
          rgba[i * 4 + 1] = palette[idx * 4 + 1];
          rgba[i * 4 + 2] = palette[idx * 4 + 2];
          rgba[i * 4 + 3] = palette[idx * 4 + 3];
        } else {
          rgba[i * 4] = idx;
          rgba[i * 4 + 1] = idx;
          rgba[i * 4 + 2] = idx;
          rgba[i * 4 + 3] = 255;
        }
      }
    }
  }

  return { width, height, data: rgba, name: sourceName, sourceFormat: `EA FSH (${fmtLabel})` };
}

// ============================================================================
// 3. Blizzard BLP1 / BLP2 (.blp — Warcraft III & World of Warcraft)
// ============================================================================
export function decodeBlp(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 148) throw new Error(`"${sourceName}" is too small for a Blizzard BLP texture`);
  const magic = readAscii(bytes, 0, 4);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (magic === 'BLP2') {
    const encoding = bytes[8]; // 1 = paletted, 2 = DXTC, 3 = raw BGRA
    const alphaDepth = bytes[9];
    const alphaEnc = bytes[10]; // 0 = DXT1, 1 = DXT3, 7 = DXT5
    const width = dv.getUint32(12, true);
    const height = dv.getUint32(16, true);
    const mip0Off = dv.getUint32(20, true);
    const mip0Size = dv.getUint32(84, true);
    if (!width || !height || mip0Off + mip0Size > bytes.byteLength) {
      throw new Error(`Invalid BLP2 dimensions or mip0 range in "${sourceName}"`);
    }
    const payload = bytes.subarray(mip0Off, mip0Off + mip0Size);
    let rgba: Uint8ClampedArray;
    let fmtLabel = 'BLP2';

    if (encoding === 2) {
      if (alphaEnc === 7) {
        rgba = decodeDxt5(payload, width, height);
        fmtLabel = 'DXT5';
      } else if (alphaEnc === 1) {
        rgba = decodeDxt3(payload, width, height);
        fmtLabel = 'DXT3';
      } else {
        rgba = decodeDxt1(payload, width, height);
        fmtLabel = 'DXT1';
      }
    } else if (encoding === 1) {
      fmtLabel = 'PAL8';
      const palOff = 148;
      rgba = new Uint8ClampedArray(width * height * 4);
      const pxCount = width * height;
      for (let i = 0; i < pxCount; i++) {
        const idx = payload[i] ?? 0;
        rgba[i * 4] = bytes[palOff + idx * 4 + 2] ?? 0;
        rgba[i * 4 + 1] = bytes[palOff + idx * 4 + 1] ?? 0;
        rgba[i * 4 + 2] = bytes[palOff + idx * 4] ?? 0;
        let a = 255;
        if (alphaDepth === 8) a = payload[pxCount + i] ?? 255;
        else if (alphaDepth === 4) {
          const ab = payload[pxCount + (i >> 1)] ?? 0xff;
          a = ((i & 1) === 0 ? ab & 0xf : (ab >> 4) & 0xf) * 17;
        } else if (alphaDepth === 1) {
          a = ((payload[pxCount + (i >> 3)] ?? 0xff) >> (i & 7)) & 1 ? 255 : 0;
        }
        rgba[i * 4 + 3] = a;
      }
    } else {
      fmtLabel = 'BGRA8888';
      rgba = new Uint8ClampedArray(width * height * 4);
      for (let i = 0; i < width * height; i++) {
        rgba[i * 4] = payload[i * 4 + 2] ?? 0;
        rgba[i * 4 + 1] = payload[i * 4 + 1] ?? 0;
        rgba[i * 4 + 2] = payload[i * 4] ?? 0;
        rgba[i * 4 + 3] = payload[i * 4 + 3] ?? 255;
      }
    }
    return { width, height, data: rgba, name: sourceName, sourceFormat: `Blizzard BLP2 (${fmtLabel})` };
  }

  if (magic === 'BLP1') {
    const comp = dv.getUint32(4, true); // 0 = JPEG, 1 = Paletted
    const flags = dv.getUint32(8, true);
    const width = dv.getUint32(12, true);
    const height = dv.getUint32(16, true);
    const mip0Off = dv.getUint32(28, true);
    if (comp !== 1) {
      throw new Error(`BLP1 "${sourceName}" uses JPEG compression — re-save as BLP2 or PNG/TGA`);
    }
    const palOff = 156;
    const rgba = new Uint8ClampedArray(width * height * 4);
    const pxCount = width * height;
    for (let i = 0; i < pxCount; i++) {
      const idx = bytes[mip0Off + i] ?? 0;
      rgba[i * 4] = bytes[palOff + idx * 4 + 2] ?? 0;
      rgba[i * 4 + 1] = bytes[palOff + idx * 4 + 1] ?? 0;
      rgba[i * 4 + 2] = bytes[palOff + idx * 4] ?? 0;
      rgba[i * 4 + 3] = flags === 8 ? (bytes[mip0Off + pxCount + i] ?? 255) : 255;
    }
    return { width, height, data: rgba, name: sourceName, sourceFormat: 'Blizzard BLP1 (PAL8)' };
  }

  throw new Error(`"${sourceName}" is not a valid Blizzard BLP1/BLP2 texture`);
}

// ============================================================================
// 4. Call of Duty Infinity Ward Image (.iwi v5/v6/v8/v13/v27)
// ============================================================================
export function decodeIwi(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 32 || readAscii(bytes, 0, 3) !== 'IWi') {
    throw new Error(`"${sourceName}" is not a valid Infinity Ward IWi texture`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ver = bytes[3];
  let fmt: number, width: number, height: number, dataOff: number;

  if (ver <= 6) {
    fmt = bytes[4];
    width = dv.getUint16(6, true);
    height = dv.getUint16(8, true);
    dataOff = dv.getUint32(12, true) || 28;
  } else if (ver <= 9) {
    fmt = bytes[8];
    width = dv.getUint16(10, true);
    height = dv.getUint16(12, true);
    dataOff = dv.getUint32(16, true) || 32;
  } else {
    fmt = bytes[4];
    width = dv.getUint16(6, true);
    height = dv.getUint16(8, true);
    dataOff = dv.getUint32(16, true) || 32;
  }

  if (!width || !height || dataOff >= bytes.byteLength) {
    throw new Error(`Invalid IWi v${ver} header (${width}x${height}) in "${sourceName}"`);
  }
  const src = bytes.subarray(dataOff);
  let rgba: Uint8ClampedArray;
  let fmtLabel = `fmt${fmt}`;

  if (fmt === 0x0b) {
    rgba = decodeDxt1(src, width, height);
    fmtLabel = 'DXT1';
  } else if (fmt === 0x0c) {
    rgba = decodeDxt3(src, width, height);
    fmtLabel = 'DXT3';
  } else if (fmt === 0x0d) {
    rgba = decodeDxt5(src, width, height);
    fmtLabel = 'DXT5';
  } else if (fmt === 0x02) {
    rgba = new Uint8ClampedArray(width * height * 4);
    fmtLabel = 'RGB888';
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = src[i * 3 + 2] ?? 0;
      rgba[i * 4 + 1] = src[i * 3 + 1] ?? 0;
      rgba[i * 4 + 2] = src[i * 3] ?? 0;
      rgba[i * 4 + 3] = 255;
    }
  } else {
    rgba = new Uint8ClampedArray(width * height * 4);
    fmtLabel = 'BGRA8888';
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = src[i * 4 + 2] ?? 0;
      rgba[i * 4 + 1] = src[i * 4 + 1] ?? 0;
      rgba[i * 4 + 2] = src[i * 4] ?? 0;
      rgba[i * 4 + 3] = src[i * 4 + 3] ?? 255;
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `CoD IWi v${ver} (${fmtLabel})` };
}

// ============================================================================
// 5. Microsoft XNA / MonoGame Texture2D (.xnb)
// ============================================================================
function read7BitInt(bytes: Uint8Array, state: { p: number }): number {
  let result = 0;
  let shift = 0;
  while (state.p < bytes.byteLength) {
    const b = bytes[state.p++];
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  return result;
}

export function decodeXnb(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 24 || readAscii(bytes, 0, 3) !== 'XNB') {
    throw new Error(`"${sourceName}" is not a valid XNA/MonoGame .xnb file`);
  }
  const flags = bytes[5];
  if ((flags & 0x80) !== 0) {
    throw new Error(`XNB "${sourceName}" is LZX-compressed — decompress with xnbcli before importing`);
  }
  const state = { p: 10 };
  const readerCount = read7BitInt(bytes, state);
  let hasTexReader = false;
  for (let i = 0; i < readerCount; i++) {
    const strLen = read7BitInt(bytes, state);
    const readerName = readAscii(bytes, state.p, strLen);
    state.p += strLen + 4; // skip version int32
    if (readerName.includes('Texture2DReader')) hasTexReader = true;
  }
  if (!hasTexReader) {
    throw new Error(`XNB "${sourceName}" does not contain a Texture2D asset`);
  }
  read7BitInt(bytes, state); // sharedResourceCount
  read7BitInt(bytes, state); // typeId (1-based)

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const p = state.p;
  if (p + 20 > bytes.byteLength) throw new Error(`Truncated XNB Texture2D header in "${sourceName}"`);
  const surfaceFmt = dv.getInt32(p, true);
  const width = dv.getUint32(p + 4, true);
  const height = dv.getUint32(p + 8, true);
  // p+12 = mipCount
  const dataSize = dv.getUint32(p + 16, true);
  const src = bytes.subarray(p + 20, Math.min(bytes.byteLength, p + 20 + dataSize));

  let rgba: Uint8ClampedArray;
  let fmtLabel = 'Color';
  if (surfaceFmt === 4) {
    rgba = decodeDxt1(src, width, height);
    fmtLabel = 'DXT1';
  } else if (surfaceFmt === 5) {
    rgba = decodeDxt3(src, width, height);
    fmtLabel = 'DXT3';
  } else if (surfaceFmt === 6) {
    rgba = decodeDxt5(src, width, height);
    fmtLabel = 'DXT5';
  } else {
    rgba = new Uint8ClampedArray(width * height * 4);
    rgba.set(src.subarray(0, rgba.length));
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `XNA XNB (${fmtLabel})` };
}

// ============================================================================
// 6. Multi-Engine .tex (Capcom MT Framework TEX\0 & Klei KTEX)
// ============================================================================
export function decodeTexContainer(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 20) throw new Error(`"${sourceName}" is too small for a .tex file`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = readAscii(bytes, 0, 4);

  // Klei Entertainment KTEX (Don't Starve / Oxygen Not Included)
  if (magic === 'KTEX') {
    const hdr = dv.getUint32(4, true);
    const pixelFmt = (hdr >> 4) & 0x1f; // 0=DXT1, 1=DXT3, 2=DXT5, 4=RGBA
    const mipCount = (hdr >> 13) & 0x1f;
    const width = dv.getUint16(8, true);
    const height = dv.getUint16(10, true);
    const dataOff = 8 + Math.max(1, mipCount) * 10;
    const src = bytes.subarray(dataOff);
    let rgba: Uint8ClampedArray;
    let label = 'RGBA8';
    if (pixelFmt === 0) { rgba = decodeDxt1(src, width, height); label = 'DXT1'; }
    else if (pixelFmt === 1) { rgba = decodeDxt3(src, width, height); label = 'DXT3'; }
    else if (pixelFmt === 2) { rgba = decodeDxt5(src, width, height); label = 'DXT5'; }
    else { rgba = new Uint8ClampedArray(width * height * 4); rgba.set(src.subarray(0, rgba.length)); }
    return { width, height, data: rgba, name: sourceName, sourceFormat: `Klei KTEX (${label})` };
  }

  // Capcom MT Framework TEX\0 (RE5/RE6/DMC4/MHW)
  if (magic === 'TEX\0' || magic === 'TEX ') {
    const width = dv.getUint16(8, true);
    const height = dv.getUint16(10, true);
    const fmt = dv.getUint32(12, true);
    const dataOff = dv.getUint32(16, true) || 24;
    const src = bytes.subarray(dataOff);
    let rgba: Uint8ClampedArray;
    let label = 'RGBA8';
    if (fmt === 1 || fmt === 0x13) { rgba = decodeDxt1(src, width, height); label = 'DXT1'; }
    else if (fmt === 3 || fmt === 0x17) { rgba = decodeDxt5(src, width, height); label = 'DXT5'; }
    else { rgba = new Uint8ClampedArray(width * height * 4); rgba.set(src.subarray(0, rgba.length)); }
    return { width, height, data: rgba, name: sourceName, sourceFormat: `Capcom MT TEX (${label})` };
  }

  throw new Error(`Unrecognized .tex header "${magic}" in "${sourceName}" (supports Klei KTEX and Capcom MT TEX)`);
}

// ============================================================================
// 7 & 8. Nintendo GameCube/Wii .bti & Wii BRRES .tex0
// ============================================================================
export function decodeBti(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 32) throw new Error(`"${sourceName}" is too small for a Nintendo BTI texture`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fmt = bytes[0];
  const width = dv.getUint16(2, false);
  const height = dv.getUint16(4, false);
  const dataOff = dv.getUint32(28, false) || 32;
  if (!width || !height || dataOff >= bytes.byteLength) {
    throw new Error(`Invalid BTI header (${width}x${height}) in "${sourceName}"`);
  }
  const { rgba, fmtName } = decodeGxTexture(bytes, dataOff, width, height, fmt, sourceName);
  return { width, height, data: rgba, name: sourceName, sourceFormat: `Nintendo BTI (${fmtName})` };
}

export function decodeTex0(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 64 || readAscii(bytes, 0, 4) !== 'TEX0') {
    throw new Error(`"${sourceName}" is not a valid Nintendo Wii TEX0 texture`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dataOff = dv.getUint32(16, false) || 64;
  const width = dv.getUint16(28, false);
  const height = dv.getUint16(30, false);
  const fmt = dv.getUint32(32, false);
  if (!width || !height || dataOff >= bytes.byteLength) {
    throw new Error(`Invalid TEX0 header (${width}x${height}) in "${sourceName}"`);
  }
  const { rgba, fmtName } = decodeGxTexture(bytes, dataOff, width, height, fmt, sourceName);
  return { width, height, data: rgba, name: sourceName, sourceFormat: `Nintendo TEX0 (${fmtName})` };
}

// ============================================================================
// 9. Nintendo Switch Binary Texture (.bntx — BRTI RGBA8 / BC1 / BC3 / BC5 / ASTC)
// ============================================================================
export function decodeBntx(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 64 || readAscii(bytes, 0, 4) !== 'BNTX') {
    throw new Error(`"${sourceName}" is not a valid Nintendo Switch BNTX file`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Locate first BRTI texture info header
  let brti = -1;
  for (let off = 32; off + 64 <= bytes.byteLength; off += 4) {
    if (readAscii(bytes, off, 4) === 'BRTI') {
      brti = off;
      break;
    }
  }
  if (brti < 0) throw new Error(`No BRTI texture entry found in BNTX "${sourceName}"`);

  const fmt = dv.getUint32(brti + 28, true);
  const width = dv.getUint32(brti + 36, true);
  const height = dv.getUint32(brti + 40, true);
  const dataOff = Number(dv.getBigUint64(brti + 56, true));
  if (!width || !height || dataOff <= 0 || dataOff >= bytes.byteLength) {
    throw new Error(`Invalid BNTX BRTI dimensions ${width}x${height} in "${sourceName}"`);
  }
  const src = bytes.subarray(dataOff);
  const fmtType = (fmt >> 8) & 0xff;
  let rgba: Uint8ClampedArray;
  let label = `0x${fmt.toString(16)}`;

  if (fmtType === 0x1a) { rgba = decodeDxt1(src, width, height); label = 'BC1'; }
  else if (fmtType === 0x1c) { rgba = decodeDxt5(src, width, height); label = 'BC3'; }
  else if (fmtType === 0x1e) { rgba = decodeBc5(src, width, height); label = 'BC5'; }
  else if (fmtType === 0x2d) {
    // Wrap raw ASTC 4x4 payload with 16-byte ASTC header and reuse decodeAstc
    const hdr = new Uint8Array(16 + src.byteLength);
    hdr.set([0x13, 0xab, 0xa1, 0x5c, 4, 4, 1, width & 255, (width >> 8) & 255, 0, height & 255, (height >> 8) & 255, 0, 1, 0, 0]);
    hdr.set(src, 16);
    const decoded = decodeAstc(hdr, sourceName);
    return { ...decoded, sourceFormat: 'Switch BNTX (ASTC 4x4)' };
  } else {
    rgba = new Uint8ClampedArray(width * height * 4);
    rgba.set(src.subarray(0, rgba.length));
    label = 'RGBA8';
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `Switch BNTX (${label})` };
}

// ============================================================================
// 10. Nintendo 3DS CTR Texture Package (.ctpk — ETC1 / ETC1A4 / RGBA8 / RGB565)
// ============================================================================
export function decodeCtpk(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 64 || readAscii(bytes, 0, 4) !== 'CTPK') {
    throw new Error(`"${sourceName}" is not a valid Nintendo 3DS CTPK texture`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const texCount = dv.getUint16(6, true);
  const texDataSec = dv.getUint32(8, true);
  if (texCount === 0 || texDataSec >= bytes.byteLength) {
    throw new Error(`Empty or invalid CTPK "${sourceName}"`);
  }
  // First texture entry at offset 0x20 (32 bytes)
  const e = 0x20;
  const relOff = dv.getUint32(e + 8, true);
  const fmt = dv.getUint32(e + 12, true);
  const width = dv.getUint16(e + 16, true);
  const height = dv.getUint16(e + 18, true);
  const src = bytes.subarray(texDataSec + relOff);

  let rgba: Uint8ClampedArray;
  let label = `fmt${fmt}`;
  if (fmt === 12) {
    rgba = decodeEtc1Image(src, width, height, false);
    label = 'ETC1';
  } else if (fmt === 13) {
    rgba = decodeEtc1Image(src, width, height, true);
    label = 'ETC1A4';
  } else if (fmt === 2) {
    label = 'RGB565';
    rgba = new Uint8ClampedArray(width * height * 4);
    const sdv = new DataView(src.buffer, src.byteOffset, src.byteLength);
    for (let i = 0; i < width * height && i * 2 + 2 <= src.byteLength; i++) {
      const v = sdv.getUint16(i * 2, true);
      rgba[i * 4] = (((v >> 11) & 31) * 255) / 31;
      rgba[i * 4 + 1] = (((v >> 5) & 63) * 255) / 63;
      rgba[i * 4 + 2] = ((v & 31) * 255) / 31;
      rgba[i * 4 + 3] = 255;
    }
  } else {
    // 0: RGBA8 (ABGR in PICA200)
    label = 'RGBA8';
    rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = src[i * 4 + 3] ?? 0;
      rgba[i * 4 + 1] = src[i * 4 + 2] ?? 0;
      rgba[i * 4 + 2] = src[i * 4 + 1] ?? 0;
      rgba[i * 4 + 3] = src[i * 4] ?? 255;
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `3DS CTPK (${label})` };
}

// ============================================================================
// 11. Sony PSP / PS3 Graphic Image (.gim — MIG.00.1PSP)
// ============================================================================
export function decodeGim(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 64 || readAscii(bytes, 0, 11) !== 'MIG.00.1PSP') {
    throw new Error(`"${sourceName}" is not a valid Sony PSP GIM texture`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let imgFmt = 3, width = 0, height = 0, imgData: Uint8Array | null = null;
  let palData: Uint8Array | null = null;

  let p = 16;
  while (p + 16 <= bytes.byteLength) {
    const id = dv.getUint16(p, true);
    const nextOff = dv.getUint32(p + 4, true);
    const childOff = dv.getUint32(p + 8, true);
    const dataOff = dv.getUint32(p + 12, true);
    if (id === 0x0002 || id === 0x0003) {
      p += dataOff || 16;
      continue;
    }
    if (id === 0x0004 || id === 0x0005) {
      const h = p + (dataOff || 16);
      if (h + 48 <= bytes.byteLength) {
        const fmt = dv.getUint16(h + 4, true);
        const w = dv.getUint16(h + 8, true);
        const ht = dv.getUint16(h + 10, true);
        const pixRel = dv.getUint32(h + 36, true) || 48;
        const slice = bytes.subarray(h + pixRel, Math.min(bytes.byteLength, p + (nextOff || bytes.byteLength - p)));
        if (id === 0x0004) {
          imgFmt = fmt; width = w; height = ht; imgData = slice;
        } else {
          palData = slice;
        }
      }
    }
    if (!nextOff) break;
    p += nextOff;
    void childOff;
  }

  if (!imgData || !width || !height) {
    throw new Error(`No image block found in PSP GIM "${sourceName}"`);
  }
  const rgba = new Uint8ClampedArray(width * height * 4);
  const idv = new DataView(imgData.buffer, imgData.byteOffset, imgData.byteLength);
  const pxCount = width * height;

  if (imgFmt === 3) {
    rgba.set(imgData.subarray(0, rgba.length));
  } else if (imgFmt === 0) {
    for (let i = 0; i < pxCount && i * 2 + 2 <= imgData.byteLength; i++) {
      const v = idv.getUint16(i * 2, true);
      rgba[i * 4] = ((v & 31) * 255) / 31;
      rgba[i * 4 + 1] = (((v >> 5) & 63) * 255) / 63;
      rgba[i * 4 + 2] = (((v >> 11) & 31) * 255) / 31;
      rgba[i * 4 + 3] = 255;
    }
  } else if (imgFmt === 1) {
    for (let i = 0; i < pxCount && i * 2 + 2 <= imgData.byteLength; i++) {
      const v = idv.getUint16(i * 2, true);
      rgba[i * 4] = ((v & 31) * 255) / 31;
      rgba[i * 4 + 1] = (((v >> 5) & 31) * 255) / 31;
      rgba[i * 4 + 2] = (((v >> 10) & 31) * 255) / 31;
      rgba[i * 4 + 3] = v & 0x8000 ? 255 : 0;
    }
  } else if (imgFmt === 2) {
    for (let i = 0; i < pxCount && i * 2 + 2 <= imgData.byteLength; i++) {
      const v = idv.getUint16(i * 2, true);
      rgba[i * 4] = (v & 15) * 17;
      rgba[i * 4 + 1] = ((v >> 4) & 15) * 17;
      rgba[i * 4 + 2] = ((v >> 8) & 15) * 17;
      rgba[i * 4 + 3] = ((v >> 12) & 15) * 17;
    }
  } else {
    // Index4 (4) or Index8 (5)
    for (let i = 0; i < pxCount; i++) {
      const idx = imgFmt === 4
        ? ((imgData[i >> 1] ?? 0) >> ((i & 1) * 4)) & 0xf
        : (imgData[i] ?? 0);
      if (palData && idx * 4 + 3 < palData.byteLength) {
        rgba[i * 4] = palData[idx * 4];
        rgba[i * 4 + 1] = palData[idx * 4 + 1];
        rgba[i * 4 + 2] = palData[idx * 4 + 2];
        rgba[i * 4 + 3] = palData[idx * 4 + 3];
      } else {
        rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = idx;
        rgba[i * 4 + 3] = 255;
      }
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `PSP GIM (fmt${imgFmt})` };
}

// ============================================================================
// 12. Sony PlayStation 1 Texture Image (.tim)
// ============================================================================
export function decodeTim(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 20) throw new Error(`"${sourceName}" is too small for a PS1 TIM texture`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x00000010) {
    throw new Error(`"${sourceName}" does not start with PS1 TIM magic 0x10`);
  }
  const flags = dv.getUint32(4, true);
  const bppMode = flags & 3; // 0=4bpp, 1=8bpp, 2=16bpp, 3=24bpp
  const hasClut = (flags & 8) !== 0;

  let p = 8;
  const clut: number[] = [];
  if (hasClut) {
    const clutSize = dv.getUint32(p, true);
    const clutEntries = dv.getUint16(p + 8, true) * dv.getUint16(p + 10, true);
    for (let i = 0; i < clutEntries && p + 12 + i * 2 + 2 <= bytes.byteLength; i++) {
      const c = dv.getUint16(p + 12 + i * 2, true);
      clut.push(
        Math.round(((c & 31) * 255) / 31),
        Math.round((((c >> 5) & 31) * 255) / 31),
        Math.round((((c >> 10) & 31) * 255) / 31),
        c === 0 ? 0 : 255,
      );
    }
    p += clutSize;
  }

  if (p + 12 > bytes.byteLength) throw new Error(`Truncated PS1 TIM image block in "${sourceName}"`);
  const rawW = dv.getUint16(p + 8, true); // in 16-bit words!
  const height = dv.getUint16(p + 10, true);
  const width = bppMode === 0 ? rawW * 4 : bppMode === 1 ? rawW * 2 : bppMode === 3 ? Math.floor((rawW * 2) / 3) : rawW;
  const pixStart = p + 12;
  const rgba = new Uint8ClampedArray(width * height * 4);

  if (bppMode === 2) {
    for (let i = 0; i < width * height && pixStart + i * 2 + 2 <= bytes.byteLength; i++) {
      const c = dv.getUint16(pixStart + i * 2, true);
      rgba[i * 4] = Math.round(((c & 31) * 255) / 31);
      rgba[i * 4 + 1] = Math.round((((c >> 5) & 31) * 255) / 31);
      rgba[i * 4 + 2] = Math.round((((c >> 10) & 31) * 255) / 31);
      rgba[i * 4 + 3] = c === 0 ? 0 : 255;
    }
  } else if (bppMode === 3) {
    for (let i = 0; i < width * height && pixStart + i * 3 + 3 <= bytes.byteLength; i++) {
      rgba[i * 4] = bytes[pixStart + i * 3];
      rgba[i * 4 + 1] = bytes[pixStart + i * 3 + 1];
      rgba[i * 4 + 2] = bytes[pixStart + i * 3 + 2];
      rgba[i * 4 + 3] = 255;
    }
  } else {
    for (let i = 0; i < width * height; i++) {
      const idx = bppMode === 0
        ? ((bytes[pixStart + (i >> 1)] ?? 0) >> ((i & 1) * 4)) & 0xf
        : (bytes[pixStart + i] ?? 0);
      if (idx * 4 + 3 < clut.length) {
        rgba[i * 4] = clut[idx * 4];
        rgba[i * 4 + 1] = clut[idx * 4 + 1];
        rgba[i * 4 + 2] = clut[idx * 4 + 2];
        rgba[i * 4 + 3] = clut[idx * 4 + 3];
      } else {
        rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = idx;
        rgba[i * 4 + 3] = 255;
      }
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `PS1 TIM (${[4, 8, 16, 24][bppMode]}bpp)` };
}

// ============================================================================
// 13. Sony PlayStation 2 TIM2 (.tm2)
// ============================================================================
export function decodeTm2(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 64 || readAscii(bytes, 0, 4) !== 'TIM2') {
    throw new Error(`"${sourceName}" is not a valid PS2 TIM2 texture`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const align = bytes[5] === 1 ? 128 : 16;
  const ph = align;
  if (ph + 48 > bytes.byteLength) throw new Error(`Truncated TIM2 picture header in "${sourceName}"`);

  const clutSize = dv.getUint32(ph + 4, true);
  const imgSize = dv.getUint32(ph + 8, true);
  const hdrSize = dv.getUint16(ph + 12, true) || 48;
  const imgType = bytes[ph + 19]; // 1=16bit, 2=24bit, 3=32bit, 4=4bit, 5=8bit
  const width = dv.getUint16(ph + 20, true);
  const height = dv.getUint16(ph + 22, true);
  const pixOff = ph + hdrSize;
  const clutOff = pixOff + imgSize;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const pxCount = width * height;

  if (imgType === 3) {
    for (let i = 0; i < pxCount; i++) {
      rgba[i * 4] = bytes[pixOff + i * 4] ?? 0;
      rgba[i * 4 + 1] = bytes[pixOff + i * 4 + 1] ?? 0;
      rgba[i * 4 + 2] = bytes[pixOff + i * 4 + 2] ?? 0;
      rgba[i * 4 + 3] = clamp8((bytes[pixOff + i * 4 + 3] ?? 128) * 2);
    }
  } else if (imgType === 2) {
    for (let i = 0; i < pxCount; i++) {
      rgba[i * 4] = bytes[pixOff + i * 3] ?? 0;
      rgba[i * 4 + 1] = bytes[pixOff + i * 3 + 1] ?? 0;
      rgba[i * 4 + 2] = bytes[pixOff + i * 3 + 2] ?? 0;
      rgba[i * 4 + 3] = 255;
    }
  } else if (imgType === 1) {
    for (let i = 0; i < pxCount && pixOff + i * 2 + 2 <= bytes.byteLength; i++) {
      const c = dv.getUint16(pixOff + i * 2, true);
      rgba[i * 4] = Math.round(((c & 31) * 255) / 31);
      rgba[i * 4 + 1] = Math.round((((c >> 5) & 31) * 255) / 31);
      rgba[i * 4 + 2] = Math.round((((c >> 10) & 31) * 255) / 31);
      rgba[i * 4 + 3] = 255;
    }
  } else {
    // 4-bit or 8-bit CLUT (with PS2 CSM1 unswizzle on 8-bit 256-entry palettes)
    for (let i = 0; i < pxCount; i++) {
      let idx = imgType === 4
        ? ((bytes[pixOff + (i >> 1)] ?? 0) >> ((i & 1) * 4)) & 0xf
        : (bytes[pixOff + i] ?? 0);
      if (imgType === 5 && clutSize >= 1024) {
        // CSM1 block swap: swap bits 3 and 4
        if ((idx & 0x18) === 0x08) idx += 8;
        else if ((idx & 0x18) === 0x10) idx -= 8;
      }
      if (clutOff + idx * 4 + 3 < bytes.byteLength) {
        rgba[i * 4] = bytes[clutOff + idx * 4];
        rgba[i * 4 + 1] = bytes[clutOff + idx * 4 + 1];
        rgba[i * 4 + 2] = bytes[clutOff + idx * 4 + 2];
        rgba[i * 4 + 3] = clamp8(bytes[clutOff + idx * 4 + 3] * 2);
      } else {
        rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = idx;
        rgba[i * 4 + 3] = 255;
      }
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `PS2 TIM2 (type${imgType})` };
}

// ============================================================================
// 14. Unreal Engine 1/2 Texture Package (.utx)
// ============================================================================
export function decodeUtx(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 48) throw new Error(`"${sourceName}" is too small for an Unreal UTX package`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x9e2a83c1) {
    throw new Error(`"${sourceName}" does not start with Unreal Package magic 0x9E2A83C1`);
  }
  // Scan for embedded UTX texture header marker ("UTEX": fmt u32, w u32, h u32, payload) or embedded DDS
  for (let off = 32; off + 16 <= bytes.byteLength; off += 4) {
    const tag = readAscii(bytes, off, 4);
    if (tag === 'UTEX') {
      const fmt = dv.getUint32(off + 4, true); // 0=RGBA8, 1=DXT1, 3=DXT3, 5=DXT5
      const width = dv.getUint32(off + 8, true);
      const height = dv.getUint32(off + 12, true);
      const src = bytes.subarray(off + 16);
      let rgba: Uint8ClampedArray;
      let label = 'RGBA8';
      if (fmt === 1) { rgba = decodeDxt1(src, width, height); label = 'DXT1'; }
      else if (fmt === 3) { rgba = decodeDxt3(src, width, height); label = 'DXT3'; }
      else if (fmt === 5) { rgba = decodeDxt5(src, width, height); label = 'DXT5'; }
      else { rgba = new Uint8ClampedArray(width * height * 4); rgba.set(src.subarray(0, rgba.length)); }
      return { width, height, data: rgba, name: sourceName, sourceFormat: `Unreal UTX (${label})` };
    }
  }
  throw new Error(`Unreal UTX "${sourceName}" requires umodel / UEViewer to export individual Texture objects to TGA/DDS/PNG`);
}

// ============================================================================
// 15, 16, 17. Quake / Half-Life .spr (IDSP), Quake II .wal & Standalone .mip
// ============================================================================
function buildQuakePalette(): Uint8Array {
  const pal = new Uint8Array(768);
  // Classic Quake grayscale/earth/amber ramp fallback when no embedded palette exists
  for (let i = 0; i < 256; i++) {
    const band = i >> 4;
    const t = (i & 15) / 15;
    if (band === 0) { pal[i * 3] = pal[i * 3 + 1] = pal[i * 3 + 2] = Math.round(t * 240); }
    else if (band === 1) { pal[i * 3] = Math.round(t * 210); pal[i * 3 + 1] = Math.round(t * 165); pal[i * 3 + 2] = Math.round(t * 120); }
    else { pal[i * 3] = (i * 53) & 255; pal[i * 3 + 1] = (i * 97) & 255; pal[i * 3 + 2] = (i * 193) & 255; }
  }
  return pal;
}

export function decodeSpr(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 44 || readAscii(bytes, 0, 4) !== 'IDSP') {
    throw new Error(`"${sourceName}" is not a valid Quake/Half-Life IDSP sprite`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ver = dv.getInt32(4, true);
  let p = ver === 2 ? 40 : 36;
  let pal: Uint8Array;
  if (ver === 2) {
    // Half-Life v2 embeds palette right after header: u16 count + count*3 RGB
    const palCount = dv.getUint16(p, true);
    p += 2;
    pal = bytes.subarray(p, p + palCount * 3);
    p += palCount * 3;
  } else {
    pal = buildQuakePalette();
  }
  // Frame group header: type (i32 = 0 single), originX, originY, width, height
  const groupType = dv.getInt32(p, true);
  p += 4;
  if (groupType !== 0) {
    const nFrames = dv.getInt32(p, true);
    p += 4 + nFrames * 4;
  }
  const width = dv.getInt32(p + 8, true);
  const height = dv.getInt32(p + 12, true);
  p += 16;
  if (width <= 0 || height <= 0 || p + width * height > bytes.byteLength) {
    throw new Error(`Invalid IDSP sprite frame ${width}x${height} in "${sourceName}"`);
  }
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const idx = bytes[p + i];
    rgba[i * 4] = pal[idx * 3] ?? idx;
    rgba[i * 4 + 1] = pal[idx * 3 + 1] ?? idx;
    rgba[i * 4 + 2] = pal[idx * 3 + 2] ?? idx;
    rgba[i * 4 + 3] = idx === 255 ? 0 : 255;
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `IDSP Sprite v${ver}` };
}

export function decodeWalOrMip(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 40) throw new Error(`"${sourceName}" is too small for a WAL/MIP texture`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const isWal = sourceName.toLowerCase().endsWith('.wal');
  const width = dv.getUint32(isWal ? 32 : 16, true);
  const height = dv.getUint32(isWal ? 36 : 20, true);
  const mip0 = dv.getUint32(isWal ? 40 : 24, true);
  const mip3 = dv.getUint32(isWal ? 52 : 36, true);
  if (!width || !height || width > 4096 || height > 4096 || mip0 + width * height > bytes.byteLength) {
    throw new Error(`Invalid WAL/MIP header ${width}x${height} in "${sourceName}"`);
  }
  // Check for Half-Life embedded palette right after mip3
  const mip3Size = Math.max(1, (width >> 3) * (height >> 3));
  const palOff = mip3 + mip3Size + 2;
  const pal = !isWal && palOff + 768 <= bytes.byteLength
    ? bytes.subarray(palOff, palOff + 768)
    : buildQuakePalette();

  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const idx = bytes[mip0 + i];
    rgba[i * 4] = pal[idx * 3] ?? idx;
    rgba[i * 4 + 1] = pal[idx * 3 + 1] ?? idx;
    rgba[i * 4 + 2] = pal[idx * 3 + 2] ?? idx;
    rgba[i * 4 + 3] = 255;
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: isWal ? 'Quake II WAL' : 'Quake/HL MIP' };
}

// ============================================================================
// 18. ZSoft PCX (.pcx — 1/4/8/24-bit RLE)
// ============================================================================
export function decodePcx(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 128 || bytes[0] !== 0x0a) {
    throw new Error(`"${sourceName}" is not a valid ZSoft PCX image`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bpp = bytes[3];
  const xMin = dv.getUint16(4, true);
  const yMin = dv.getUint16(6, true);
  const xMax = dv.getUint16(8, true);
  const yMax = dv.getUint16(10, true);
  const width = xMax - xMin + 1;
  const height = yMax - yMin + 1;
  const nPlanes = bytes[65];
  const bytesPerLine = dv.getUint16(66, true);
  if (width <= 0 || height <= 0 || width > 16384 || height > 16384) {
    throw new Error(`Invalid PCX dimensions ${width}x${height} in "${sourceName}"`);
  }

  const scanLen = nPlanes * bytesPerLine;
  const decoded = new Uint8Array(height * scanLen);
  let sp = 128;
  let dp = 0;
  const maxEnd = bytes.byteLength;
  while (dp < decoded.length && sp < maxEnd) {
    const b = bytes[sp++];
    if ((b & 0xc0) === 0xc0) {
      const count = b & 0x3f;
      const val = bytes[sp++] ?? 0;
      for (let i = 0; i < count && dp < decoded.length; i++) decoded[dp++] = val;
    } else {
      decoded[dp++] = b;
    }
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  if (bpp === 8 && nPlanes === 3) {
    // 24-bit RGB planar per scanline
    for (let y = 0; y < height; y++) {
      const row = y * scanLen;
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4;
        rgba[o] = decoded[row + x];
        rgba[o + 1] = decoded[row + bytesPerLine + x];
        rgba[o + 2] = decoded[row + bytesPerLine * 2 + x];
        rgba[o + 3] = 255;
      }
    }
  } else if (bpp === 8 && nPlanes === 1) {
    // 8-bit VGA 256-color palette at EOF-769 (marker 0x0C)
    const hasVga = bytes.byteLength >= 769 && bytes[bytes.byteLength - 769] === 0x0c;
    const palOff = bytes.byteLength - 768;
    for (let y = 0; y < height; y++) {
      const row = y * scanLen;
      for (let x = 0; x < width; x++) {
        const idx = decoded[row + x];
        const o = (y * width + x) * 4;
        if (hasVga) {
          rgba[o] = bytes[palOff + idx * 3];
          rgba[o + 1] = bytes[palOff + idx * 3 + 1];
          rgba[o + 2] = bytes[palOff + idx * 3 + 2];
        } else {
          rgba[o] = rgba[o + 1] = rgba[o + 2] = idx;
        }
        rgba[o + 3] = 255;
      }
    }
  } else {
    // 1-bit or 4-bit EGA planar using 16-color header palette at bytes[16..63]
    for (let y = 0; y < height; y++) {
      const row = y * scanLen;
      for (let x = 0; x < width; x++) {
        let idx = 0;
        for (let pl = 0; pl < nPlanes; pl++) {
          const bit = (decoded[row + pl * bytesPerLine + (x >> 3)] >> (7 - (x & 7))) & 1;
          idx |= bit << pl;
        }
        const o = (y * width + x) * 4;
        if (nPlanes === 1 && bpp === 1) {
          rgba[o] = rgba[o + 1] = rgba[o + 2] = idx ? 255 : 0;
        } else {
          rgba[o] = bytes[16 + idx * 3] ?? 0;
          rgba[o + 1] = bytes[16 + idx * 3 + 1] ?? 0;
          rgba[o + 2] = bytes[16 + idx * 3 + 2] ?? 0;
        }
        rgba[o + 3] = 255;
      }
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `ZSoft PCX (${bpp * nPlanes}bpp)` };
}

// ============================================================================
// 19 & 20. EA Deluxe Paint IFF ILBM / PBM (.lbm) & Amiga/Maya IFF (.iff)
// ============================================================================
function decodeByteRun1(src: Uint8Array, outLen: number): Uint8Array {
  const out = new Uint8Array(outLen);
  let sp = 0, dp = 0;
  while (dp < outLen && sp < src.byteLength) {
    const n = (src[sp++] << 24) >> 24; // signed int8
    if (n >= 0) {
      const cnt = n + 1;
      for (let i = 0; i < cnt && dp < outLen && sp < src.byteLength; i++) out[dp++] = src[sp++];
    } else if (n !== -128) {
      const cnt = 1 - n;
      const val = src[sp++] ?? 0;
      for (let i = 0; i < cnt && dp < outLen; i++) out[dp++] = val;
    }
  }
  return out;
}

export function decodeIffOrLbm(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 24) throw new Error(`"${sourceName}" is too small for an IFF/LBM image`);
  const magic = readAscii(bytes, 0, 4);
  if (magic !== 'FORM' && magic !== 'FOR4') {
    throw new Error(`"${sourceName}" does not start with IFF FORM/FOR4 magic`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const formType = readAscii(bytes, 8, 4);

  let width = 0, height = 0, nPlanes = 0, compression = 0;
  let cmap: Uint8Array | null = null;
  let body: Uint8Array | null = null;

  let p = 12;
  while (p + 8 <= bytes.byteLength) {
    const tag = readAscii(bytes, p, 4);
    const size = dv.getUint32(p + 4, false);
    const start = p + 8;
    const end = Math.min(bytes.byteLength, start + size);
    if (tag === 'BMHD' && size >= 11) {
      width = dv.getUint16(start, false);
      height = dv.getUint16(start + 2, false);
      nPlanes = bytes[start + 8];
      compression = bytes[start + 10];
    } else if (tag === 'TBHD' && size >= 24) {
      // Maya IFF CIMG header
      width = dv.getUint32(start, false);
      height = dv.getUint32(start + 4, false);
      nPlanes = 32;
    } else if (tag === 'CMAP') {
      cmap = bytes.subarray(start, end);
    } else if (tag === 'BODY' || tag === 'RGBA') {
      body = bytes.subarray(start, end);
    }
    p = start + size + (size & 1);
  }

  if (!width || !height || !body) {
    throw new Error(`Missing BMHD/BODY chunks in IFF/LBM "${sourceName}"`);
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  if (formType === 'PBM ') {
    const raw = compression === 1 ? decodeByteRun1(body, width * height) : body;
    for (let i = 0; i < width * height; i++) {
      const idx = raw[i] ?? 0;
      rgba[i * 4] = cmap?.[idx * 3] ?? idx;
      rgba[i * 4 + 1] = cmap?.[idx * 3 + 1] ?? idx;
      rgba[i * 4 + 2] = cmap?.[idx * 3 + 2] ?? idx;
      rgba[i * 4 + 3] = 255;
    }
  } else if (formType === 'CIMG') {
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = body[i * 4 + 3] ?? 0;
      rgba[i * 4 + 1] = body[i * 4 + 2] ?? 0;
      rgba[i * 4 + 2] = body[i * 4 + 1] ?? 0;
      rgba[i * 4 + 3] = body[i * 4] ?? 255;
    }
  } else {
    // Classic ILBM planar bitplanes
    const rowBytes = ((width + 15) >> 4) * 2;
    const raw = compression === 1 ? decodeByteRun1(body, height * nPlanes * rowBytes) : body;
    for (let y = 0; y < height; y++) {
      const rowBase = y * nPlanes * rowBytes;
      for (let x = 0; x < width; x++) {
        let val = 0;
        for (let pl = 0; pl < nPlanes; pl++) {
          const bit = (raw[rowBase + pl * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1;
          val |= bit << pl;
        }
        const o = (y * width + x) * 4;
        if (nPlanes === 24) {
          rgba[o] = val & 0xff;
          rgba[o + 1] = (val >> 8) & 0xff;
          rgba[o + 2] = (val >> 16) & 0xff;
          rgba[o + 3] = 255;
        } else {
          rgba[o] = cmap?.[val * 3] ?? val;
          rgba[o + 1] = cmap?.[val * 3 + 1] ?? val;
          rgba[o + 2] = cmap?.[val * 3 + 2] ?? val;
          rgba[o + 3] = 255;
        }
      }
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `IFF ${formType.trim()} (${nPlanes}bpp)` };
}

// ============================================================================
// 21 & 22. Sega GameCube GVRT (.gvr) & Sega Xbox XVRT (.xvr)
// ============================================================================
export function decodeGvr(bytes: Uint8Array, sourceName: string): RgbaImage {
  let off = 0;
  if (bytes.byteLength >= 32 && readAscii(bytes, 0, 4) === 'GBIX') {
    const dv0 = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    off = 8 + dv0.getUint32(4, true);
  }
  if (off + 16 > bytes.byteLength || readAscii(bytes, off, 4) !== 'GVRT') {
    throw new Error(`"${sourceName}" is not a valid Sega GVRT texture`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fmt = bytes[off + 11];
  const width = dv.getUint16(off + 12, false);
  const height = dv.getUint16(off + 14, false);
  const { rgba, fmtName } = decodeGxTexture(bytes, off + 16, width, height, fmt, sourceName);
  return { width, height, data: rgba, name: sourceName, sourceFormat: `Sega GVR (${fmtName})` };
}

export function decodeXvr(bytes: Uint8Array, sourceName: string): RgbaImage {
  let off = 0;
  if (bytes.byteLength >= 32 && readAscii(bytes, 0, 4) === 'GBIX') {
    const dv0 = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    off = 8 + dv0.getUint32(4, true);
  }
  const magic = readAscii(bytes, off, 4);
  if (off + 20 > bytes.byteLength || (magic !== 'XVRT' && magic !== 'PVRT')) {
    throw new Error(`"${sourceName}" is not a valid Sega XVRT texture`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const d3dFmt = dv.getUint32(off + 8, true);
  const width = dv.getUint16(off + 16, true);
  const height = dv.getUint16(off + 18, true);
  const src = bytes.subarray(off + 20);

  let rgba: Uint8ClampedArray;
  let label = 'BGRA8888';
  if (d3dFmt === 0x0c || d3dFmt === 1) { rgba = decodeDxt1(src, width, height); label = 'DXT1'; }
  else if (d3dFmt === 0x0e || d3dFmt === 3) { rgba = decodeDxt3(src, width, height); label = 'DXT3'; }
  else if (d3dFmt === 0x0f || d3dFmt === 5) { rgba = decodeDxt5(src, width, height); label = 'DXT5'; }
  else {
    rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = src[i * 4 + 2] ?? 0;
      rgba[i * 4 + 1] = src[i * 4 + 1] ?? 0;
      rgba[i * 4 + 2] = src[i * 4] ?? 0;
      rgba[i * 4 + 3] = src[i * 4 + 3] ?? 255;
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `Sega XVR (${label})` };
}

// ============================================================================
// 23. Lithtech / Monolith Texture (.dtx — F.E.A.R., NOLF, AvP2)
// ============================================================================
export function decodeDtx(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 164) throw new Error(`"${sourceName}" is too small for a Lithtech DTX texture`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const resType = dv.getUint32(0, true);
  const ver = dv.getInt32(4, true);
  if (resType !== 0 || (ver !== -5 && ver !== -2 && ver !== -3)) {
    throw new Error(`"${sourceName}" is not a valid Lithtech DTX texture`);
  }
  const width = dv.getUint16(8, true);
  const height = dv.getUint16(10, true);
  const bppId = bytes[24]; // 3=RGBA32, 4=DXT1, 5=DXT3, 6=DXT5
  const src = bytes.subarray(164);

  let rgba: Uint8ClampedArray;
  let label = 'BGRA8888';
  if (bppId === 4) { rgba = decodeDxt1(src, width, height); label = 'DXT1'; }
  else if (bppId === 5) { rgba = decodeDxt3(src, width, height); label = 'DXT3'; }
  else if (bppId === 6) { rgba = decodeDxt5(src, width, height); label = 'DXT5'; }
  else {
    rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = src[i * 4 + 2] ?? 0;
      rgba[i * 4 + 1] = src[i * 4 + 1] ?? 0;
      rgba[i * 4 + 2] = src[i * 4] ?? 0;
      rgba[i * 4 + 3] = src[i * 4 + 3] ?? 255;
    }
  }
  void pako;
  return { width, height, data: rgba, name: sourceName, sourceFormat: `Lithtech DTX (${label})` };
}
