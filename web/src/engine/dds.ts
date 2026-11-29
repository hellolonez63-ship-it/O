import type { RgbaImage } from './types';

function rgb565ToRgb(c: number): [number, number, number] {
  const r5 = (c >> 11) & 0x1f;
  const g6 = (c >> 5) & 0x3f;
  const b5 = c & 0x1f;
  return [(r5 << 3) | (r5 >> 2), (g6 << 2) | (g6 >> 4), (b5 << 3) | (b5 >> 2)];
}

export function decodeDxt1(src: Uint8Array, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const bw = Math.max(1, Math.ceil(width / 4));
  const bh = Math.max(1, Math.ceil(height / 4));
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);

  let p = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      if (p + 8 > src.byteLength) return out;
      const c0 = dv.getUint16(p, true);
      const c1 = dv.getUint16(p + 2, true);
      const bits = dv.getUint32(p + 4, true);
      p += 8;

      const [r0, g0, b0] = rgb565ToRgb(c0);
      const [r1, g1, b1] = rgb565ToRgb(c1);
      const pal: [number, number, number, number][] = [
        [r0, g0, b0, 255],
        [r1, g1, b1, 255],
        c0 > c1
          ? [Math.floor((2 * r0 + r1) / 3), Math.floor((2 * g0 + g1) / 3), Math.floor((2 * b0 + b1) / 3), 255]
          : [Math.floor((r0 + r1) / 2), Math.floor((g0 + g1) / 2), Math.floor((b0 + b1) / 2), 255],
        c0 > c1
          ? [Math.floor((r0 + 2 * r1) / 3), Math.floor((g0 + 2 * g1) / 3), Math.floor((b0 + 2 * b1) / 3), 255]
          : [0, 0, 0, 0],
      ];

      for (let y = 0; y < 4; y++) {
        const py = by * 4 + y;
        if (py >= height) continue;
        for (let x = 0; x < 4; x++) {
          const px = bx * 4 + x;
          if (px >= width) continue;
          const code = (bits >>> (2 * (y * 4 + x))) & 3;
          const idx = (py * width + px) * 4;
          const c = pal[code];
          out[idx] = c[0];
          out[idx + 1] = c[1];
          out[idx + 2] = c[2];
          out[idx + 3] = c[3];
        }
      }
    }
  }
  return out;
}

export function decodeDxt3(src: Uint8Array, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const bw = Math.max(1, Math.ceil(width / 4));
  const bh = Math.max(1, Math.ceil(height / 4));
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);

  let p = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      if (p + 16 > src.byteLength) return out;
      const aLo = dv.getUint32(p, true);
      const aHi = dv.getUint32(p + 4, true);
      const c0 = dv.getUint16(p + 8, true);
      const c1 = dv.getUint16(p + 10, true);
      const bits = dv.getUint32(p + 12, true);
      p += 16;

      const [r0, g0, b0] = rgb565ToRgb(c0);
      const [r1, g1, b1] = rgb565ToRgb(c1);
      const pal: [number, number, number][] = [
        [r0, g0, b0],
        [r1, g1, b1],
        [Math.floor((2 * r0 + r1) / 3), Math.floor((2 * g0 + g1) / 3), Math.floor((2 * b0 + b1) / 3)],
        [Math.floor((r0 + 2 * r1) / 3), Math.floor((g0 + 2 * g1) / 3), Math.floor((b0 + 2 * b1) / 3)],
      ];

      for (let y = 0; y < 4; y++) {
        const py = by * 4 + y;
        if (py >= height) continue;
        for (let x = 0; x < 4; x++) {
          const px = bx * 4 + x;
          if (px >= width) continue;
          const pix = y * 4 + x;
          const code = (bits >>> (2 * pix)) & 3;
          const alpha4 = pix < 8 ? (aLo >>> (4 * pix)) & 0xf : (aHi >>> (4 * (pix - 8))) & 0xf;
          const idx = (py * width + px) * 4;
          const c = pal[code];
          out[idx] = c[0];
          out[idx + 1] = c[1];
          out[idx + 2] = c[2];
          out[idx + 3] = (alpha4 << 4) | alpha4;
        }
      }
    }
  }
  return out;
}

function decodeBc4Block(src: Uint8Array, offset: number): Uint8Array {
  const a0 = src[offset];
  const a1 = src[offset + 1];
  const pal = new Uint8Array(8);
  pal[0] = a0;
  pal[1] = a1;
  if (a0 > a1) {
    for (let k = 2; k < 8; k++) {
      pal[k] = Math.floor(((8 - k) * a0 + (k - 1) * a1 + 3) / 7);
    }
  } else {
    for (let k = 2; k < 6; k++) {
      pal[k] = Math.floor(((6 - k) * a0 + (k - 1) * a1 + 2) / 5);
    }
    pal[6] = 0;
    pal[7] = 255;
  }

  // 48-bit little-endian index table across 6 bytes (offset+2..offset+7)
  const lo =
    src[offset + 2] |
    (src[offset + 3] << 8) |
    (src[offset + 4] << 16) |
    ((src[offset + 5] & 0xff) * 16777216);
  const hi = src[offset + 6] | (src[offset + 7] << 8);

  const vals = new Uint8Array(16);
  // Use BigInt for exact 3-bit extraction across 48 bits
  const bits = BigInt(lo >>> 0) | (BigInt(hi) << 32n);
  for (let i = 0; i < 16; i++) {
    const code = Number((bits >> BigInt(3 * i)) & 7n);
    vals[i] = pal[code];
  }
  return vals;
}

export function decodeDxt5(src: Uint8Array, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const bw = Math.max(1, Math.ceil(width / 4));
  const bh = Math.max(1, Math.ceil(height / 4));
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);

  let p = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      if (p + 16 > src.byteLength) return out;
      const alphas = decodeBc4Block(src, p);
      const c0 = dv.getUint16(p + 8, true);
      const c1 = dv.getUint16(p + 10, true);
      const bits = dv.getUint32(p + 12, true);
      p += 16;

      const [r0, g0, b0] = rgb565ToRgb(c0);
      const [r1, g1, b1] = rgb565ToRgb(c1);
      const pal: [number, number, number][] = [
        [r0, g0, b0],
        [r1, g1, b1],
        [Math.floor((2 * r0 + r1) / 3), Math.floor((2 * g0 + g1) / 3), Math.floor((2 * b0 + b1) / 3)],
        [Math.floor((r0 + 2 * r1) / 3), Math.floor((g0 + 2 * g1) / 3), Math.floor((b0 + 2 * b1) / 3)],
      ];

      for (let y = 0; y < 4; y++) {
        const py = by * 4 + y;
        if (py >= height) continue;
        for (let x = 0; x < 4; x++) {
          const px = bx * 4 + x;
          if (px >= width) continue;
          const pix = y * 4 + x;
          const code = (bits >>> (2 * pix)) & 3;
          const idx = (py * width + px) * 4;
          const c = pal[code];
          out[idx] = c[0];
          out[idx + 1] = c[1];
          out[idx + 2] = c[2];
          out[idx + 3] = alphas[pix];
        }
      }
    }
  }
  return out;
}

export function decodeBc5(src: Uint8Array, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const bw = Math.max(1, Math.ceil(width / 4));
  const bh = Math.max(1, Math.ceil(height / 4));

  let p = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      if (p + 16 > src.byteLength) return out;
      const reds = decodeBc4Block(src, p);
      const greens = decodeBc4Block(src, p + 8);
      p += 16;

      for (let y = 0; y < 4; y++) {
        const py = by * 4 + y;
        if (py >= height) continue;
        for (let x = 0; x < 4; x++) {
          const px = bx * 4 + x;
          if (px >= width) continue;
          const pix = y * 4 + x;
          const idx = (py * width + px) * 4;
          out[idx] = reds[pix];
          out[idx + 1] = greens[pix];
          out[idx + 2] = 255;
          out[idx + 3] = 255;
        }
      }
    }
  }
  return out;
}

function maskShift(mask: number): { shift: number; bits: number } {
  if (mask === 0) return { shift: 0, bits: 0 };
  let shift = 0;
  let m = mask >>> 0;
  while ((m & 1) === 0 && shift < 32) {
    m >>>= 1;
    shift++;
  }
  let bits = 0;
  while ((m & 1) === 1) {
    m >>>= 1;
    bits++;
  }
  return { shift, bits };
}

export function decodeDds(bytes: Uint8Array, name = 'texture.dds'): RgbaImage {
  if (bytes.byteLength < 128) {
    throw new Error(`Invalid DDS file (${bytes.byteLength} bytes)`);
  }
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'DDS ') {
    throw new Error(`Not a DDS file (magic=${magic})`);
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const height = dv.getUint32(12, true);
  const width = dv.getUint32(16, true);
  const pfFlags = dv.getUint32(80, true);
  const fourcc = String.fromCharCode(bytes[84], bytes[85], bytes[86], bytes[87]);
  const rgbBitCount = dv.getUint32(88, true);
  const rMask = dv.getUint32(92, true);
  const gMask = dv.getUint32(96, true);
  const bMask = dv.getUint32(100, true);
  const aMask = dv.getUint32(104, true);

  let dataOffset = 128;
  let format = fourcc;

  if ((pfFlags & 0x4) !== 0) {
    // DDPF_FOURCC
    if (fourcc === 'DX10') {
      const dxgiFormat = dv.getUint32(128, true);
      dataOffset = 148;
      if (dxgiFormat === 71 || dxgiFormat === 72) format = 'DXT1';
      else if (dxgiFormat === 74 || dxgiFormat === 75) format = 'DXT3';
      else if (dxgiFormat === 77 || dxgiFormat === 78) format = 'DXT5';
      else if (dxgiFormat === 83 || dxgiFormat === 84) format = 'ATI2';
      else if (dxgiFormat === 28 || dxgiFormat === 29) format = 'RGBA8';
      else if (dxgiFormat === 87 || dxgiFormat === 91) format = 'BGRA8';
      else throw new Error(`Unsupported DX10 DXGI format: ${dxgiFormat}`);
    }

    const body = bytes.subarray(dataOffset);
    let data: Uint8ClampedArray;
    if (format === 'DXT1') {
      data = decodeDxt1(body, width, height);
    } else if (format === 'DXT3') {
      data = decodeDxt3(body, width, height);
    } else if (format === 'DXT5') {
      data = decodeDxt5(body, width, height);
    } else if (format === 'ATI2' || format === 'BC5U') {
      data = decodeBc5(body, width, height);
    } else if (format === 'RGBA8') {
      data = new Uint8ClampedArray(body.subarray(0, width * height * 4));
    } else if (format === 'BGRA8') {
      data = new Uint8ClampedArray(width * height * 4);
      for (let i = 0; i < width * height; i++) {
        data[i * 4] = body[i * 4 + 2];
        data[i * 4 + 1] = body[i * 4 + 1];
        data[i * 4 + 2] = body[i * 4];
        data[i * 4 + 3] = body[i * 4 + 3];
      }
    } else {
      throw new Error(`Unsupported DDS FourCC format: ${format}`);
    }
    return { width, height, data, name, sourceFormat: `DDS (${format})` };
  }

  // Uncompressed RGB/RGBA DDS
  const bpp = rgbBitCount / 8;
  if (bpp !== 3 && bpp !== 4) {
    throw new Error(`Unsupported uncompressed DDS bit depth: ${rgbBitCount}`);
  }
  const rs = maskShift(rMask);
  const gs = maskShift(gMask);
  const bs = maskShift(bMask);
  const as = maskShift(aMask);
  const body = bytes.subarray(dataOffset);
  const out = new Uint8ClampedArray(width * height * 4);

  const scale = (val: number, bits: number) =>
    bits === 0 ? 255 : bits === 8 ? val : Math.round((val * 255) / ((1 << bits) - 1));

  for (let i = 0; i < width * height; i++) {
    const o = i * bpp;
    const px =
      bpp === 4
        ? (body[o] | (body[o + 1] << 8) | (body[o + 2] << 16) | (body[o + 3] << 24)) >>> 0
        : body[o] | (body[o + 1] << 8) | (body[o + 2] << 16);
    const r = rs.bits ? (px >>> rs.shift) & ((1 << rs.bits) - 1) : 0;
    const g = gs.bits ? (px >>> gs.shift) & ((1 << gs.bits) - 1) : 0;
    const b = bs.bits ? (px >>> bs.shift) & ((1 << bs.bits) - 1) : 0;
    const a = as.bits ? (px >>> as.shift) & ((1 << as.bits) - 1) : 255;
    out[i * 4] = scale(r, rs.bits);
    out[i * 4 + 1] = scale(g, gs.bits);
    out[i * 4 + 2] = scale(b, bs.bits);
    out[i * 4 + 3] = as.bits ? scale(a, as.bits) : 255;
  }
  return { width, height, data: out, name, sourceFormat: `DDS (${rgbBitCount}-bit)` };
}

export function decodeTga(bytes: Uint8Array, name = 'texture.tga'): RgbaImage {
  if (bytes.byteLength < 18) throw new Error('Invalid TGA file');
  const idLen = bytes[0];
  const colorMapType = bytes[1];
  const imageType = bytes[2];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = dv.getUint16(12, true);
  const height = dv.getUint16(14, true);
  const pixelDepth = bytes[16];
  const descriptor = bytes[17];

  if (colorMapType !== 0) throw new Error('Color-mapped TGA is not supported');
  const bpp = pixelDepth / 8;
  if (bpp !== 1 && bpp !== 3 && bpp !== 4) {
    throw new Error(`Unsupported TGA bit depth: ${pixelDepth}`);
  }

  let offset = 18 + idLen;
  const totalPixels = width * height;
  const raw = new Uint8ClampedArray(totalPixels * 4);

  const readPixel = (dstIdx: number) => {
    if (bpp === 1) {
      const v = bytes[offset++];
      raw[dstIdx] = v;
      raw[dstIdx + 1] = v;
      raw[dstIdx + 2] = v;
      raw[dstIdx + 3] = 255;
    } else if (bpp === 3) {
      const b = bytes[offset++];
      const g = bytes[offset++];
      const r = bytes[offset++];
      raw[dstIdx] = r;
      raw[dstIdx + 1] = g;
      raw[dstIdx + 2] = b;
      raw[dstIdx + 3] = 255;
    } else {
      const b = bytes[offset++];
      const g = bytes[offset++];
      const r = bytes[offset++];
      const a = bytes[offset++];
      raw[dstIdx] = r;
      raw[dstIdx + 1] = g;
      raw[dstIdx + 2] = b;
      raw[dstIdx + 3] = a;
    }
  };

  if (imageType === 2 || imageType === 3) {
    for (let i = 0; i < totalPixels; i++) {
      readPixel(i * 4);
    }
  } else if (imageType === 10 || imageType === 11) {
    let i = 0;
    while (i < totalPixels && offset < bytes.byteLength) {
      const header = bytes[offset++];
      const count = (header & 0x7f) + 1;
      if (header & 0x80) {
        const tmpOffset = offset;
        for (let k = 0; k < count && i < totalPixels; k++, i++) {
          offset = tmpOffset;
          readPixel(i * 4);
        }
      } else {
        for (let k = 0; k < count && i < totalPixels; k++, i++) {
          readPixel(i * 4);
        }
      }
    }
  } else {
    throw new Error(`Unsupported TGA image type: ${imageType}`);
  }

  const topOrigin = (descriptor & 0x20) !== 0;
  if (topOrigin) {
    return { width, height, data: raw, name, sourceFormat: `TGA (${pixelDepth}-bit)` };
  }

  // Flip vertically for bottom-left origin
  const flipped = new Uint8ClampedArray(totalPixels * 4);
  const rowBytes = width * 4;
  for (let y = 0; y < height; y++) {
    const srcRow = (height - 1 - y) * rowBytes;
    const dstRow = y * rowBytes;
    flipped.set(raw.subarray(srcRow, srcRow + rowBytes), dstRow);
  }
  return { width, height, data: flipped, name, sourceFormat: `TGA (${pixelDepth}-bit)` };
}
