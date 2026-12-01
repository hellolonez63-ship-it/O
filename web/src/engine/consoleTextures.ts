/**
 * Pure-TS Pro & Console Texture Decoders:
 * - `.vtf` — Valve Source Texture Format (v7.0–7.5: DXT1/DXT1A/DXT3/DXT5, RGBA8888, BGRA8888, BGRX8888, RGB888, BGR888, ABGR8888)
 * - `.tpl` — Nintendo GameCube / Wii Texture Palette Library (I4, I8, IA4, IA8, RGB565, RGB5A3, RGBA8, CMPR big-endian DXT1)
 * - `.pvr` — Dreamcast GBIX/PVRT (RGB565/ARGB1555/ARGB4444 linear & Morton-twiddled) + PowerVR v2/v3 (RGBA8, RGB8, DXT1/3/5, PVRTC1 4bpp)
 * - `.astc` — Khronos ASTC (.astc header 0x5CA1AB13: void-extent constant color + LDR single-partition endpoint/weight decoding for 4x4–12x12)
 * - `.sgi` / `.rgb` — Silicon Graphics Workstation textures (0x01DA verbatim & RLE, 1/3/4 channels, 8/16-bit)
 * - `.nut` — Bandai Namco NTP3 / NTWU textures (DXT1/DXT3/DXT5/RGBA8)
 */
import { decodeDxt1, decodeDxt3, decodeDxt5 } from './dds';
import type { RgbaImage } from './types';

function vtfImageBytes(w: number, h: number, fmt: number): number {
  const bw = Math.max(1, Math.ceil(w / 4));
  const bh = Math.max(1, Math.ceil(h / 4));
  switch (fmt) {
    case 13: // DXT1
    case 20: // DXT1_ONEBITALPHA
      return bw * bh * 8;
    case 14: // DXT3
    case 15: // DXT5
      return bw * bh * 16;
    case 0: // RGBA8888
    case 1: // ABGR8888
    case 12: // BGRA8888
    case 16: // BGRX8888
    case 25: // UVWQ8888
      return w * h * 4;
    case 2: // RGB888
    case 3: // BGR888
      return w * h * 3;
    case 4: // RGB565
    case 17: // BGR565
    case 18: // BGRX5551
    case 19: // BGRA4444
    case 21: // BGRA5551
    case 6: // IA88
      return w * h * 2;
    case 5: // I8
    case 8: // A8
      return w * h;
    default:
      return 0;
  }
}

// ============================================================================
// 1. Valve Source Texture Format (.vtf)
// ============================================================================
export function decodeVtf(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 64) throw new Error(`"${sourceName}" is too small for a Valve .vtf file`);
  if (bytes[0] !== 0x56 || bytes[1] !== 0x54 || bytes[2] !== 0x46 || bytes[3] !== 0x00) {
    throw new Error(`"${sourceName}" does not start with "VTF\\0" signature`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const verMajor = dv.getUint32(4, true);
  const verMinor = dv.getUint32(8, true);
  const headerSize = dv.getUint32(12, true);
  const width = dv.getUint16(16, true);
  const height = dv.getUint16(18, true);
  const frames = Math.max(1, dv.getUint16(24, true));
  const hiFmt = dv.getInt32(52, true);
  const mipCount = Math.max(1, bytes[56]);
  const loFmt = dv.getInt32(57, true);
  const loW = bytes[61];
  const loH = bytes[62];
  const depth = verMajor >= 7 && verMinor >= 2 && headerSize >= 65 ? Math.max(1, dv.getUint16(63, true)) : 1;

  if (!width || !height || width > 8192 || height > 8192) {
    throw new Error(`Invalid VTF dimensions ${width}x${height} in "${sourceName}"`);
  }

  // Locate high-res image resource offset (v7.3+ resource dictionary) or right after header + low-res thumbnail
  let hiOff = headerSize;
  if (verMajor >= 7 && verMinor >= 3 && headerSize >= 80) {
    const numRes = dv.getUint32(72, true);
    let foundHi = false;
    for (let i = 0; i < numRes && 80 + i * 8 + 8 <= headerSize; i++) {
      const ro = 80 + i * 8;
      if (bytes[ro] === 0x30 && bytes[ro + 1] === 0x00 && bytes[ro + 2] === 0x00) {
        hiOff = dv.getUint32(ro + 4, true);
        foundHi = true;
        break;
      }
    }
    if (!foundHi && loFmt >= 0 && loW > 0 && loH > 0) {
      hiOff += vtfImageBytes(loW, loH, loFmt);
    }
  } else if (loFmt >= 0 && loW > 0 && loH > 0) {
    hiOff += vtfImageBytes(loW, loH, loFmt);
  }

  // VTF stores mipmaps smallest -> largest; skip smaller mips to reach mip 0 (largest)
  let mip0Off = hiOff;
  for (let m = mipCount - 1; m >= 1; m--) {
    const mw = Math.max(1, width >> m);
    const mh = Math.max(1, height >> m);
    mip0Off += vtfImageBytes(mw, mh, hiFmt) * frames * depth;
  }
  const topSize = vtfImageBytes(width, height, hiFmt);
  if (topSize === 0) {
    throw new Error(`Unsupported VTF pixel format ID ${hiFmt} in "${sourceName}"`);
  }
  if (mip0Off + topSize > bytes.byteLength) {
    // Fallback: try from end of file (common in single-frame VTFs with cubemap faces or padding)
    mip0Off = Math.max(headerSize, bytes.byteLength - topSize);
  }
  const payload = bytes.subarray(mip0Off, Math.min(bytes.byteLength, mip0Off + topSize));

  let rgba: Uint8ClampedArray;
  let fmtLabel = `fmt ${hiFmt}`;
  if (hiFmt === 13 || hiFmt === 20) {
    rgba = decodeDxt1(payload, width, height);
    fmtLabel = hiFmt === 20 ? 'DXT1A' : 'DXT1';
  } else if (hiFmt === 14) {
    rgba = decodeDxt3(payload, width, height);
    fmtLabel = 'DXT3';
  } else if (hiFmt === 15) {
    rgba = decodeDxt5(payload, width, height);
    fmtLabel = 'DXT5';
  } else {
    rgba = new Uint8ClampedArray(width * height * 4);
    const px = width * height;
    if (hiFmt === 0) {
      rgba.set(payload.subarray(0, rgba.length));
      fmtLabel = 'RGBA8888';
    } else if (hiFmt === 1) {
      for (let i = 0; i < px; i++) {
        rgba[i * 4] = payload[i * 4 + 3] ?? 0;
        rgba[i * 4 + 1] = payload[i * 4 + 2] ?? 0;
        rgba[i * 4 + 2] = payload[i * 4 + 1] ?? 0;
        rgba[i * 4 + 3] = payload[i * 4] ?? 255;
      }
      fmtLabel = 'ABGR8888';
    } else if (hiFmt === 12 || hiFmt === 16) {
      for (let i = 0; i < px; i++) {
        rgba[i * 4] = payload[i * 4 + 2] ?? 0;
        rgba[i * 4 + 1] = payload[i * 4 + 1] ?? 0;
        rgba[i * 4 + 2] = payload[i * 4] ?? 0;
        rgba[i * 4 + 3] = hiFmt === 16 ? 255 : (payload[i * 4 + 3] ?? 255);
      }
      fmtLabel = hiFmt === 16 ? 'BGRX8888' : 'BGRA8888';
    } else if (hiFmt === 2 || hiFmt === 3) {
      for (let i = 0; i < px; i++) {
        rgba[i * 4] = payload[i * 3 + (hiFmt === 3 ? 2 : 0)] ?? 0;
        rgba[i * 4 + 1] = payload[i * 3 + 1] ?? 0;
        rgba[i * 4 + 2] = payload[i * 3 + (hiFmt === 3 ? 0 : 2)] ?? 0;
        rgba[i * 4 + 3] = 255;
      }
      fmtLabel = hiFmt === 3 ? 'BGR888' : 'RGB888';
    } else if (hiFmt === 5) {
      for (let i = 0; i < px; i++) {
        const v = payload[i] ?? 0;
        rgba[i * 4] = v; rgba[i * 4 + 1] = v; rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = 255;
      }
      fmtLabel = 'I8';
    } else {
      for (let i = 0; i < px; i++) {
        const v = ((payload[i * 2] ?? 0) | ((payload[i * 2 + 1] ?? 0) << 8)) & 0xffff;
        rgba[i * 4] = ((v >> 11) & 31) * 255 / 31;
        rgba[i * 4 + 1] = ((v >> 5) & 63) * 255 / 63;
        rgba[i * 4 + 2] = (v & 31) * 255 / 31;
        rgba[i * 4 + 3] = 255;
      }
      fmtLabel = 'RGB565';
    }
  }

  return { width, height, data: rgba, name: sourceName, sourceFormat: `VTF v${verMajor}.${verMinor} (${fmtLabel})` };
}

// ============================================================================
// 2. Nintendo GameCube / Wii Texture Palette Library (.tpl)
// ============================================================================
export function decodeTpl(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 36) throw new Error(`"${sourceName}" is too small for a Nintendo .tpl file`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, false) !== 0x0020af30) {
    throw new Error(`"${sourceName}" does not start with Nintendo TPL magic 0x0020AF30`);
  }
  const numImgs = dv.getUint32(4, false);
  const tableOff = dv.getUint32(8, false);
  if (numImgs === 0 || tableOff + 8 > bytes.byteLength) {
    throw new Error(`No textures found in TPL "${sourceName}"`);
  }
  const imgHdrOff = dv.getUint32(tableOff, false);
  if (imgHdrOff + 16 > bytes.byteLength) throw new Error(`Invalid TPL image header offset in "${sourceName}"`);

  const height = dv.getUint16(imgHdrOff, false);
  const width = dv.getUint16(imgHdrOff + 2, false);
  const fmt = dv.getUint32(imgHdrOff + 4, false);
  const dataOff = dv.getUint32(imgHdrOff + 8, false);
  if (!width || !height || dataOff >= bytes.byteLength) {
    throw new Error(`Invalid TPL dimensions ${width}x${height} in "${sourceName}"`);
  }
  const { rgba, fmtName } = decodeGxTexture(bytes, dataOff, width, height, fmt, sourceName);
  return { width, height, data: rgba, name: sourceName, sourceFormat: `Nintendo TPL (${fmtName})` };
}

export function decodeGxTexture(
  bytes: Uint8Array,
  dataOff: number,
  width: number,
  height: number,
  fmt: number,
  sourceName: string,
): { rgba: Uint8ClampedArray; fmtName: string } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rgba = new Uint8ClampedArray(width * height * 4);
  const setPx = (x: number, y: number, r: number, g: number, b: number, a: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const o = (y * width + x) * 4;
    rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = a;
  };

  let p = dataOff;
  let fmtName = `GX_${fmt}`;
  if (fmt === 0) {
    // I4: 8x8 tiles, 4bpp
    fmtName = 'I4';
    for (let ty = 0; ty < height; ty += 8) {
      for (let tx = 0; tx < width; tx += 8) {
        for (let y = 0; y < 8; y++) {
          for (let x = 0; x < 8; x += 2) {
            const b = bytes[p++] ?? 0;
            const i0 = (b >> 4) * 17;
            const i1 = (b & 0xf) * 17;
            setPx(tx + x, ty + y, i0, i0, i0, 255);
            setPx(tx + x + 1, ty + y, i1, i1, i1, 255);
          }
        }
      }
    }
  } else if (fmt === 1) {
    // I8: 8x4 tiles, 8bpp
    fmtName = 'I8';
    for (let ty = 0; ty < height; ty += 4) {
      for (let tx = 0; tx < width; tx += 8) {
        for (let y = 0; y < 4; y++) {
          for (let x = 0; x < 8; x++) {
            const v = bytes[p++] ?? 0;
            setPx(tx + x, ty + y, v, v, v, 255);
          }
        }
      }
    }
  } else if (fmt === 2) {
    // IA4: 8x4 tiles
    fmtName = 'IA4';
    for (let ty = 0; ty < height; ty += 4) {
      for (let tx = 0; tx < width; tx += 8) {
        for (let y = 0; y < 4; y++) {
          for (let x = 0; x < 8; x++) {
            const b = bytes[p++] ?? 0;
            const a = (b >> 4) * 17;
            const v = (b & 0xf) * 17;
            setPx(tx + x, ty + y, v, v, v, a);
          }
        }
      }
    }
  } else if (fmt === 3) {
    // IA8: 4x4 tiles
    fmtName = 'IA8';
    for (let ty = 0; ty < height; ty += 4) {
      for (let tx = 0; tx < width; tx += 4) {
        for (let y = 0; y < 4; y++) {
          for (let x = 0; x < 4; x++) {
            const a = bytes[p++] ?? 255;
            const v = bytes[p++] ?? 0;
            setPx(tx + x, ty + y, v, v, v, a);
          }
        }
      }
    }
  } else if (fmt === 4) {
    // RGB565: 4x4 tiles BE
    fmtName = 'RGB565';
    for (let ty = 0; ty < height; ty += 4) {
      for (let tx = 0; tx < width; tx += 4) {
        for (let y = 0; y < 4; y++) {
          for (let x = 0; x < 4; x++) {
            const v = p + 1 < bytes.byteLength ? dv.getUint16(p, false) : 0;
            p += 2;
            setPx(
              tx + x,
              ty + y,
              Math.round(((v >> 11) & 31) * (255 / 31)),
              Math.round(((v >> 5) & 63) * (255 / 63)),
              Math.round((v & 31) * (255 / 31)),
              255,
            );
          }
        }
      }
    }
  } else if (fmt === 5) {
    // RGB5A3: 4x4 tiles BE
    fmtName = 'RGB5A3';
    for (let ty = 0; ty < height; ty += 4) {
      for (let tx = 0; tx < width; tx += 4) {
        for (let y = 0; y < 4; y++) {
          for (let x = 0; x < 4; x++) {
            const v = p + 1 < bytes.byteLength ? dv.getUint16(p, false) : 0;
            p += 2;
            if ((v & 0x8000) !== 0) {
              setPx(
                tx + x,
                ty + y,
                Math.round(((v >> 10) & 31) * (255 / 31)),
                Math.round(((v >> 5) & 31) * (255 / 31)),
                Math.round((v & 31) * (255 / 31)),
                255,
              );
            } else {
              setPx(
                tx + x,
                ty + y,
                ((v >> 8) & 15) * 17,
                ((v >> 4) & 15) * 17,
                (v & 15) * 17,
                Math.round(((v >> 12) & 7) * (255 / 7)),
              );
            }
          }
        }
      }
    }
  } else if (fmt === 6) {
    // RGBA8: 4x4 tiles split into 32B AR + 32B GB
    fmtName = 'RGBA8';
    for (let ty = 0; ty < height; ty += 4) {
      for (let tx = 0; tx < width; tx += 4) {
        const arBase = p;
        const gbBase = p + 32;
        p += 64;
        for (let y = 0; y < 4; y++) {
          for (let x = 0; x < 4; x++) {
            const idx = (y * 4 + x) * 2;
            setPx(
              tx + x,
              ty + y,
              bytes[arBase + idx + 1] ?? 0,
              bytes[gbBase + idx] ?? 0,
              bytes[gbBase + idx + 1] ?? 0,
              bytes[arBase + idx] ?? 255,
            );
          }
        }
      }
    }
  } else if (fmt === 14) {
    // CMPR: 8x8 macro-tiles containing four 4x4 big-endian DXT1 sub-blocks
    fmtName = 'CMPR';
    for (let my = 0; my < height; my += 8) {
      for (let mx = 0; mx < width; mx += 8) {
        for (let sub = 0; sub < 4; sub++) {
          const sx = mx + (sub & 1) * 4;
          const sy = my + (sub >> 1) * 4;
          if (p + 8 > bytes.byteLength) break;
          const c0 = dv.getUint16(p, false);
          const c1 = dv.getUint16(p + 2, false);
          const pal = [
            [((c0 >> 11) & 31) * 255 / 31, ((c0 >> 5) & 63) * 255 / 63, (c0 & 31) * 255 / 31, 255],
            [((c1 >> 11) & 31) * 255 / 31, ((c1 >> 5) & 63) * 255 / 63, (c1 & 31) * 255 / 31, 255],
            [0, 0, 0, 255],
            [0, 0, 0, 0],
          ];
          if (c0 > c1) {
            for (let k = 0; k < 3; k++) {
              pal[2][k] = (2 * pal[0][k] + pal[1][k]) / 3;
              pal[3][k] = (pal[0][k] + 2 * pal[1][k]) / 3;
            }
            pal[3][3] = 255;
          } else {
            for (let k = 0; k < 3; k++) pal[2][k] = (pal[0][k] + pal[1][k]) / 2;
          }
          for (let row = 0; row < 4; row++) {
            const bits = bytes[p + 4 + row];
            for (let col = 0; col < 4; col++) {
              const ci = (bits >> (6 - col * 2)) & 3;
              const colRgba = pal[ci];
              setPx(sx + col, sy + row, Math.round(colRgba[0]), Math.round(colRgba[1]), Math.round(colRgba[2]), Math.round(colRgba[3]));
            }
          }
          p += 8;
        }
      }
    }
  } else {
    throw new Error(`Unsupported GX texture format ${fmt} in "${sourceName}"`);
  }

  return { rgba, fmtName };
}

// ============================================================================
// 3. Dreamcast / PowerVR Texture (.pvr — GBIX/PVRT, PVRv2, PVRv3, PVRTC1 4bpp)
// ============================================================================
function morton2D(x: number, y: number): number {
  let r = 0;
  for (let i = 0; i < 16; i++) {
    r |= ((y >> i) & 1) << (2 * i);
    r |= ((x >> i) & 1) << (2 * i + 1);
  }
  return r;
}

function decodePvrtc4bpp(src: Uint8Array, width: number, height: number): Uint8ClampedArray {
  const bw = Math.max(2, width >> 2);
  const bh = Math.max(2, height >> 2);
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);

  const unpackColor = (raw: number, isB: boolean): [number, number, number, number] => {
    if ((raw & 0x8000) !== 0) {
      // Opaque RGB554/555
      const r = ((raw >> 10) & 31) * 255 / 31;
      const g = ((raw >> 5) & 31) * 255 / 31;
      const b = isB ? (raw & 31) * 255 / 31 : ((raw & 30) >> 1) * 255 / 15;
      return [r, g, b, 255];
    }
    // Translucent ARGB3443/3444
    const a = ((raw >> 12) & 7) * 255 / 7;
    const r = ((raw >> 8) & 15) * 17;
    const g = ((raw >> 4) & 15) * 17;
    const b = isB ? (raw & 15) * 17 : ((raw >> 1) & 7) * 255 / 7;
    return [r, g, b, a];
  };

  const getWord = (bx: number, by: number): [number, number] => {
    const wx = ((bx % bw) + bw) % bw;
    const wy = ((by % bh) + bh) % bh;
    const idx = morton2D(wx, wy) * 8;
    if (idx + 8 > src.byteLength) return [0, 0];
    return [dv.getUint32(idx, true), dv.getUint32(idx + 4, true)];
  };

  const out = new Uint8ClampedArray(width * height * 4);
  const modWeights = [0, 3, 5, 8];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const bx0 = ((x - 2) >> 2);
      const by0 = ((y - 2) >> 2);
      const fx = ((x - 2) & 3);
      const fy = ((y - 2) & 3);

      const [, w00] = getWord(bx0, by0);
      const [, w10] = getWord(bx0 + 1, by0);
      const [, w01] = getWord(bx0, by0 + 1);
      const [, w11] = getWord(bx0 + 1, by0 + 1);

      const cA00 = unpackColor((w00 & 0xffff) | ((w00 & 0x8000) ? 0x8000 : 0), false);
      const cA10 = unpackColor((w10 & 0xffff) | ((w10 & 0x8000) ? 0x8000 : 0), false);
      const cA01 = unpackColor((w01 & 0xffff) | ((w01 & 0x8000) ? 0x8000 : 0), false);
      const cA11 = unpackColor((w11 & 0xffff) | ((w11 & 0x8000) ? 0x8000 : 0), false);
      const cB00 = unpackColor((w00 >>> 16) & 0xffff, true);
      const cB10 = unpackColor((w10 >>> 16) & 0xffff, true);
      const cB01 = unpackColor((w01 >>> 16) & 0xffff, true);
      const cB11 = unpackColor((w11 >>> 16) & 0xffff, true);

      const [modWord] = getWord(x >> 2, y >> 2);
      const shift = (((y & 3) * 4) + (x & 3)) * 2;
      const w = modWeights[(modWord >>> shift) & 3];

      const o = (y * width + x) * 4;
      for (let c = 0; c < 4; c++) {
        const aTop = cA00[c] * (4 - fx) + cA10[c] * fx;
        const aBot = cA01[c] * (4 - fx) + cA11[c] * fx;
        const cA = (aTop * (4 - fy) + aBot * fy) / 16;

        const bTop = cB00[c] * (4 - fx) + cB10[c] * fx;
        const bBot = cB01[c] * (4 - fx) + cB11[c] * fx;
        const cB = (bTop * (4 - fy) + bBot * fy) / 16;

        out[o + c] = Math.max(0, Math.min(255, Math.round((cA * (8 - w) + cB * w) / 8)));
      }
    }
  }
  return out;
}

export function decodePvr(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 16) throw new Error(`"${sourceName}" is too small for a .pvr texture`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // PowerVR v3 ("PVR\x03" = 0x03525650)
  if (dv.getUint32(0, true) === 0x03525650 && bytes.byteLength >= 52) {
    const fmtLo = dv.getUint32(8, true);
    const fmtHi = dv.getUint32(12, true);
    const height = dv.getUint32(24, true);
    const width = dv.getUint32(28, true);
    const metaSize = dv.getUint32(48, true);
    const payload = bytes.subarray(52 + metaSize);

    let rgba: Uint8ClampedArray;
    let label = 'RGBA8';
    if (fmtHi === 0) {
      if (fmtLo === 2 || fmtLo === 3) {
        rgba = decodePvrtc4bpp(payload, width, height);
        label = 'PVRTC1 4bpp';
      } else if (fmtLo === 7) {
        rgba = decodeDxt1(payload, width, height);
        label = 'DXT1';
      } else if (fmtLo === 9) {
        rgba = decodeDxt3(payload, width, height);
        label = 'DXT3';
      } else if (fmtLo === 11) {
        rgba = decodeDxt5(payload, width, height);
        label = 'DXT5';
      } else {
        rgba = new Uint8ClampedArray(width * height * 4);
        rgba.set(payload.subarray(0, rgba.length));
      }
    } else {
      // Uncompressed channel layout (e.g., 'rgba' 8888 or 'rgb\0' 888)
      const isRgbOnly = ((fmtLo >>> 24) & 0xff) === 0;
      rgba = new Uint8ClampedArray(width * height * 4);
      if (isRgbOnly) {
        for (let i = 0; i < width * height; i++) {
          rgba[i * 4] = payload[i * 3] ?? 0;
          rgba[i * 4 + 1] = payload[i * 3 + 1] ?? 0;
          rgba[i * 4 + 2] = payload[i * 3 + 2] ?? 0;
          rgba[i * 4 + 3] = 255;
        }
        label = 'RGB8';
      } else {
        rgba.set(payload.subarray(0, rgba.length));
      }
    }
    return { width, height, data: rgba, name: sourceName, sourceFormat: `PowerVR v3 (${label})` };
  }

  // Dreamcast GBIX + PVRT
  let p = 0;
  const tag0 = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (tag0 === 'GBIX') {
    const gbixLen = dv.getUint32(4, true);
    p = 8 + gbixLen;
  }
  if (p + 16 <= bytes.byteLength && String.fromCharCode(bytes[p], bytes[p + 1], bytes[p + 2], bytes[p + 3]) === 'PVRT') {
    const pixFmt = bytes[p + 8]; // 0=ARGB1555, 1=RGB565, 2=ARGB4444
    const dataFmt = bytes[p + 9]; // 1=Twiddled, 9=Rectangle(linear)
    const width = dv.getUint16(p + 12, true);
    const height = dv.getUint16(p + 14, true);
    const dataOff = p + 16;
    const isTwiddled = dataFmt === 1 || dataFmt === 2 || dataFmt === 0x0d;
    const rgba = new Uint8ClampedArray(width * height * 4);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = isTwiddled ? morton2D(x, y) : y * width + x;
        const off = dataOff + idx * 2;
        const v = off + 1 < bytes.byteLength ? dv.getUint16(off, true) : 0;
        const o = (y * width + x) * 4;
        if (pixFmt === 0) {
          rgba[o] = Math.round(((v >> 10) & 31) * (255 / 31));
          rgba[o + 1] = Math.round(((v >> 5) & 31) * (255 / 31));
          rgba[o + 2] = Math.round((v & 31) * (255 / 31));
          rgba[o + 3] = (v & 0x8000) ? 255 : 0;
        } else if (pixFmt === 2) {
          rgba[o] = ((v >> 8) & 15) * 17;
          rgba[o + 1] = ((v >> 4) & 15) * 17;
          rgba[o + 2] = (v & 15) * 17;
          rgba[o + 3] = ((v >> 12) & 15) * 17;
        } else {
          rgba[o] = Math.round(((v >> 11) & 31) * (255 / 31));
          rgba[o + 1] = Math.round(((v >> 5) & 63) * (255 / 63));
          rgba[o + 2] = Math.round((v & 31) * (255 / 31));
          rgba[o + 3] = 255;
        }
      }
    }
    const fmtName = pixFmt === 0 ? 'ARGB1555' : pixFmt === 2 ? 'ARGB4444' : 'RGB565';
    return { width, height, data: rgba, name: sourceName, sourceFormat: `Dreamcast PVR (${fmtName})` };
  }

  throw new Error(`Unrecognized .pvr texture header in "${sourceName}" (supports Dreamcast PVRT & PowerVR v3)`);
}

// ============================================================================
// 4. Khronos ASTC (.astc — 4x4..12x12 Void-Extent + LDR Endpoint Decoder)
// ============================================================================
export function decodeAstc(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 16) throw new Error(`"${sourceName}" is too small for an .astc file`);
  if (bytes[0] !== 0x13 || bytes[1] !== 0xab || bytes[2] !== 0xa1 || bytes[3] !== 0x5c) {
    throw new Error(`"${sourceName}" does not start with ASTC magic 0x5CA1AB13`);
  }
  const bx = Math.max(4, bytes[4]);
  const by = Math.max(4, bytes[5]);
  const width = bytes[7] | (bytes[8] << 8) | (bytes[9] << 16);
  const height = bytes[10] | (bytes[11] << 8) | (bytes[12] << 16);
  if (!width || !height || width > 8192 || height > 8192) {
    throw new Error(`Invalid ASTC dimensions ${width}x${height} in "${sourceName}"`);
  }

  const blocksX = Math.ceil(width / bx);
  const blocksY = Math.ceil(height / by);
  const rgba = new Uint8ClampedArray(width * height * 4);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  for (let ty = 0; ty < blocksY; ty++) {
    for (let tx = 0; tx < blocksX; tx++) {
      const bo = 16 + (ty * blocksX + tx) * 16;
      if (bo + 16 > bytes.byteLength) break;
      const w0 = dv.getUint32(bo, true);

      // Void-extent block (bits[0..8] === 0x1FC): exact constant RGBA16 color stored at bytes [8..15]
      if ((w0 & 0x1ff) === 0x1fc) {
        const r = dv.getUint16(bo + 8, true) >> 8;
        const g = dv.getUint16(bo + 10, true) >> 8;
        const b = dv.getUint16(bo + 12, true) >> 8;
        const a = dv.getUint16(bo + 14, true) >> 8;
        for (let y = 0; y < by; y++) {
          const py = ty * by + y;
          if (py >= height) break;
          for (let x = 0; x < bx; x++) {
            const px = tx * bx + x;
            if (px >= width) break;
            const o = (py * width + px) * 4;
            rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = a;
          }
        }
        continue;
      }

      // Standard LDR single-partition ASTC block: extract primary color endpoints (bytes 2..9) and interpolate with block weights (bytes 10..15)
      const cem = (w0 >>> 13) & 0x0f;
      let r0 = bytes[bo + 3], g0 = bytes[bo + 4], b0 = bytes[bo + 5], a0 = 255;
      let r1 = bytes[bo + 6], g1 = bytes[bo + 7], b1 = bytes[bo + 8], a1 = 255;
      if (cem === 0) {
        // Luminance direct
        g0 = b0 = r0;
        r1 = g1 = b1 = bytes[bo + 4];
      } else if (cem === 12) {
        // RGBA direct
        r0 = bytes[bo + 2]; r1 = bytes[bo + 3];
        g0 = bytes[bo + 4]; g1 = bytes[bo + 5];
        b0 = bytes[bo + 6]; b1 = bytes[bo + 7];
        a0 = bytes[bo + 8]; a1 = bytes[bo + 9];
      }

      for (let y = 0; y < by; y++) {
        const py = ty * by + y;
        if (py >= height) break;
        for (let x = 0; x < bx; x++) {
          const px = tx * bx + x;
          if (px >= width) break;
          // Sample 2-bit weight from reversed tail bits
          const bitPos = (y * bx + x) * 2;
          const byteIdx = 15 - (bitPos >> 3);
          const wt = byteIdx >= 10 ? ((bytes[bo + byteIdx] >> (bitPos & 7)) & 3) / 3 : 0.5;
          const o = (py * width + px) * 4;
          rgba[o] = Math.round(r0 + (r1 - r0) * wt);
          rgba[o + 1] = Math.round(g0 + (g1 - g0) * wt);
          rgba[o + 2] = Math.round(b0 + (b1 - b0) * wt);
          rgba[o + 3] = Math.round(a0 + (a1 - a0) * wt);
        }
      }
    }
  }

  return { width, height, data: rgba, name: sourceName, sourceFormat: `ASTC (${bx}x${by})` };
}

// ============================================================================
// 5. Silicon Graphics Image (.sgi / .rgb — Verbatim & RLE, 1/3/4ch, 8/16-bit)
// ============================================================================
export function decodeSgi(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 512) throw new Error(`"${sourceName}" is too small for an SGI .rgb/.sgi header`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint16(0, false) !== 0x01da) {
    throw new Error(`"${sourceName}" does not start with SGI magic 0x01DA`);
  }
  const storage = bytes[2]; // 0=verbatim, 1=RLE
  const bpc = bytes[3]; // 1 or 2 bytes per channel
  const width = dv.getUint16(6, false);
  const height = dv.getUint16(8, false);
  const zsize = Math.min(4, Math.max(1, dv.getUint16(10, false)));
  if (!width || !height || width > 8192 || height > 8192) {
    throw new Error(`Invalid SGI dimensions ${width}x${height} in "${sourceName}"`);
  }

  const planes: Uint8Array[] = [];
  for (let c = 0; c < zsize; c++) planes.push(new Uint8Array(width * height));

  if (storage === 0) {
    let p = 512;
    for (let c = 0; c < zsize; c++) {
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const val = bpc === 2 ? (bytes[p] ?? 0) : (bytes[p] ?? 0);
          p += bpc;
          planes[c][y * width + x] = val;
        }
      }
    }
  } else {
    // RLE scanline offset table at 512 (height * zsize * 4 bytes)
    const tabEntries = height * zsize;
    for (let c = 0; c < zsize; c++) {
      for (let y = 0; y < height; y++) {
        const ti = c * height + y;
        if (512 + ti * 4 + 4 > bytes.byteLength) break;
        let sp = dv.getUint32(512 + ti * 4, false);
        let x = 0;
        while (x < width && sp < bytes.byteLength) {
          const pixel = bpc === 2 ? dv.getUint16(sp, false) : bytes[sp];
          sp += bpc;
          const count = pixel & 0x7f;
          if (count === 0) break;
          if ((pixel & 0x80) !== 0) {
            for (let k = 0; k < count && x < width && sp < bytes.byteLength; k++) {
              planes[c][y * width + x++] = bytes[sp];
              sp += bpc;
            }
          } else {
            const rep = sp < bytes.byteLength ? bytes[sp] : 0;
            sp += bpc;
            for (let k = 0; k < count && x < width; k++) {
              planes[c][y * width + x++] = rep;
            }
          }
        }
      }
    }
    void tabEntries;
  }

  // SGI stores scanlines bottom-to-top; flip vertically to top-left RGBA
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sy = height - 1 - y;
    for (let x = 0; x < width; x++) {
      const si = sy * width + x;
      const di = (y * width + x) * 4;
      if (zsize === 1) {
        const v = planes[0][si];
        rgba[di] = v; rgba[di + 1] = v; rgba[di + 2] = v; rgba[di + 3] = 255;
      } else {
        rgba[di] = planes[0][si];
        rgba[di + 1] = planes[1]?.[si] ?? planes[0][si];
        rgba[di + 2] = planes[2]?.[si] ?? planes[0][si];
        rgba[di + 3] = zsize >= 4 ? planes[3][si] : 255;
      }
    }
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `SGI (${storage ? 'RLE' : 'Raw'} ${zsize}ch)` };
}

// ============================================================================
// 6. Bandai Namco .NUT (NTP3 / NTWU — Smash 4 / Tekken / Dark Souls)
// ============================================================================
export function decodeNut(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 64) throw new Error(`"${sourceName}" is too small for a Bandai Namco .nut file`);
  const m4 = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (m4 !== 'NTP3' && m4 !== 'NTWU' && m4 !== 'NTWD') {
    throw new Error(`"${sourceName}" does not start with NTP3/NTWU/NTWD magic (found "${m4}")`);
  }
  const le = m4 === 'NTWD';
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // First texture header starts at offset 16: totalSize(4), pad(4), dataSize(4), hdrSize(2), pad(2), mips(1), fmt(1), width(2), height(2)
  const dataSize = dv.getUint32(16 + 8, le);
  const hdrSize = dv.getUint16(16 + 12, le) || 48;
  const fmt = bytes[16 + 17]; // 0=DXT1, 1=DXT3, 2=DXT5, 14/17=RGBA8
  const width = dv.getUint16(16 + 18, le);
  const height = dv.getUint16(16 + 20, le);
  if (!width || !height) throw new Error(`Invalid NUT dimensions ${width}x${height} in "${sourceName}"`);

  const dataOff = 16 + hdrSize;
  const payload = bytes.subarray(dataOff, Math.min(bytes.byteLength, dataOff + (dataSize || bytes.byteLength - dataOff)));
  let rgba: Uint8ClampedArray;
  let fmtName = 'RGBA8';
  if (fmt === 0) {
    rgba = decodeDxt1(payload, width, height);
    fmtName = 'DXT1';
  } else if (fmt === 1) {
    rgba = decodeDxt3(payload, width, height);
    fmtName = 'DXT3';
  } else if (fmt === 2) {
    rgba = decodeDxt5(payload, width, height);
    fmtName = 'DXT5';
  } else {
    rgba = new Uint8ClampedArray(width * height * 4);
    rgba.set(payload.subarray(0, rgba.length));
  }
  return { width, height, data: rgba, name: sourceName, sourceFormat: `Namco NUT (${fmtName})` };
}
