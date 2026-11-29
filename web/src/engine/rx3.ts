import { decodeDxt1, decodeDxt3, decodeDxt5 } from './dds';
import type {
  RgbaImage,
  Rx3ChunkInfo,
  Rx3ParsedModel,
  Rx3ParsedTextureEntry,
  Rx3ParsedTextures,
} from './types';

export const MAGIC_BYTES = new Uint8Array([0x52, 0x58, 0x33, 0x6c]); // "RX3l"
export const CID_IDXTABLE = 0x22b2be36;
export const CID_VFORMAT = 0xc28193f0;
export const CID_NAMES = 0x4c9b9eb2;
export const CID_NAMES_PC = 0x4c9e1392;
export const CID_INDICES = 0x005878f4;
export const CID_VERTS = 0x00587aa1;
export const CID_TRAILER = 0xd48d7880;
export const CID_TEXTABLE = 0x6bd085dc;
export const CID_TEXTURE = 0x7a0b60da;

export const MOBILE_VFORMAT =
  'p0:00:00:0001:4f16 n0:08:00:0001:3s10n g0:0C:00:0001:3s10n t0:10:00:0001:2f16';
export const MOBILE_OBJECT_NAME = 'ball_.FxRenderableSimple';
export const MOBILE_TEX_NAMES = ['ball_cm', 'ball_nm.Raster'] as const;
export const STOCK_RADIUS = 10.0;

const CHUNK_LABELS: Record<number, string> = {
  [CID_IDXTABLE]: 'Index Buffer Table',
  [CID_VFORMAT]: 'Vertex Format Descriptor',
  [CID_NAMES]: 'Name Table (Mobile)',
  [CID_NAMES_PC]: 'Name Table (PC/Legacy)',
  [CID_INDICES]: 'Index Buffer',
  [CID_VERTS]: 'Vertex Buffer',
  [CID_TRAILER]: 'Renderable Trailer',
  [CID_TEXTABLE]: 'Texture Table',
  [CID_TEXTURE]: 'Texture Data',
  0x573a826c: 'Collision / Bounds',
  0x1d3f50a6: 'Bone / Skeleton',
  0x8e6b4f90: 'Material Binding',
};

export function chunkLabel(cid: number): string {
  return CHUNK_LABELS[cid >>> 0] ?? 'Unknown Chunk';
}

export function hexChunkId(cid: number): string {
  return '0x' + (cid >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

// ------------------------------------------------------------------ IEEE 754 float16
const _f32View = new Float32Array(1);
const _u32View = new Uint32Array(_f32View.buffer);

/** Convert JS number to IEEE-754 binary16 (round-to-nearest-even, matching NumPy np.float16). */
export function float32ToFloat16(val: number): number {
  _f32View[0] = val;
  const x = _u32View[0];
  const sign = (x >>> 16) & 0x8000;
  let exp = ((x >>> 23) & 0xff) - 127 + 15;
  let mant = x & 0x7fffff;

  if (exp >= 31) {
    if (((x >>> 23) & 0xff) === 0xff && mant !== 0) {
      return sign | 0x7e00 | (mant >>> 13); // NaN
    }
    return sign | 0x7c00; // Inf
  }
  if (exp <= 0) {
    if (exp < -10) return sign;
    mant = (mant | 0x800000) >>> (1 - exp);
    // round to nearest even
    if ((mant & 0x1000) && ((mant & 0x2fff) !== 0x1000)) {
      mant += 0x2000;
    }
    return sign | (mant >>> 13);
  }

  // round to nearest even
  const roundBit = mant & 0x1000;
  const sticky = mant & 0xfff;
  const lsb = mant & 0x2000;
  if (roundBit && (sticky !== 0 || lsb !== 0)) {
    mant += 0x2000;
    if (mant & 0x800000) {
      mant = 0;
      exp += 1;
      if (exp >= 31) return sign | 0x7c00;
    }
  }
  return sign | (exp << 10) | (mant >>> 13);
}

export function float16ToFloat32(h: number): number {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) {
    return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  }
  if (e === 31) {
    return f ? NaN : s ? -Infinity : Infinity;
  }
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

// ------------------------------------------------------------------ 3s10n packing
function roundHalfToEven(x: number): number {
  // Matches NumPy np.round (banker's rounding) for exact byte parity with mobile_ball.py
  const f = Math.floor(x);
  const diff = x - f;
  if (diff > 0.5) return f + 1;
  if (diff < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

export function packS10nSingle(x: number, y: number, z: number): number {
  const qx = Math.max(-511, Math.min(511, roundHalfToEven(x * 511.0))) & 0x3ff;
  const qy = Math.max(-511, Math.min(511, roundHalfToEven(y * 511.0))) & 0x3ff;
  const qz = Math.max(-511, Math.min(511, roundHalfToEven(z * 511.0))) & 0x3ff;
  return (qx | (qy << 10) | (qz << 20)) >>> 0;
}

export function unpackS10nSingle(u: number): [number, number, number] {
  let x = u & 0x3ff;
  let y = (u >>> 10) & 0x3ff;
  let z = (u >>> 20) & 0x3ff;
  if (x >= 512) x -= 1024;
  if (y >= 512) y -= 1024;
  if (z >= 512) z -= 1024;
  return [x / 511.0, y / 511.0, z / 511.0];
}

// ------------------------------------------------------------------ RX3 container
export function pad16(b: Uint8Array): Uint8Array {
  const rem = b.byteLength % 16;
  if (rem === 0) return b;
  const out = new Uint8Array(b.byteLength + (16 - rem));
  out.set(b);
  return out;
}

export interface RawRx3Chunk {
  cid: number;
  offset: number;
  size: number;
  data: Uint8Array;
}

export function readRx3Container(bytes: Uint8Array): {
  magic: string;
  version: number;
  totalSize: number;
  chunks: RawRx3Chunk[];
} {
  if (bytes.byteLength < 16) {
    throw new Error('File too small to be an RX3 container');
  }
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'RX3l') {
    throw new Error(`Not a little-endian RX3 file (magic="${magic}")`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getUint32(4, true);
  const totalSize = dv.getUint32(8, true);
  const count = dv.getUint32(12, true);
  if (16 + count * 16 > bytes.byteLength) {
    throw new Error(`RX3 chunk table truncated (count=${count})`);
  }
  const chunks: RawRx3Chunk[] = [];
  let p = 16;
  for (let i = 0; i < count; i++) {
    const cid = dv.getUint32(p, true);
    const off = dv.getUint32(p + 4, true);
    const size = dv.getUint32(p + 8, true);
    p += 16;
    if (off + size > bytes.byteLength) {
      throw new Error(`RX3 chunk ${hexChunkId(cid)} extends past EOF`);
    }
    chunks.push({ cid, offset: off, size, data: bytes.subarray(off, off + size) });
  }
  return { magic, version, totalSize, chunks };
}

export function writeRx3Container(chunks: Array<{ cid: number; data: Uint8Array }>): Uint8Array {
  const count = chunks.length;
  let totalOff = 16 + 16 * count;
  for (const c of chunks) {
    if (c.data.byteLength % 16 !== 0) {
      throw new Error(`Chunk ${hexChunkId(c.cid)} is not 16-byte aligned (${c.data.byteLength})`);
    }
    totalOff += c.data.byteLength;
  }

  const out = new Uint8Array(totalOff);
  const dv = new DataView(out.buffer);
  out.set(MAGIC_BYTES, 0);
  dv.setUint32(4, 4, true);
  dv.setUint32(8, totalOff, true);
  dv.setUint32(12, count, true);

  let tablePos = 16;
  let bodyPos = 16 + 16 * count;
  for (const c of chunks) {
    dv.setUint32(tablePos, c.cid >>> 0, true);
    dv.setUint32(tablePos + 4, bodyPos, true);
    dv.setUint32(tablePos + 8, c.data.byteLength, true);
    dv.setUint32(tablePos + 12, 0, true);
    tablePos += 16;

    out.set(c.data, bodyPos);
    bodyPos += c.data.byteLength;
  }
  return out;
}

export function buildNamesChunk(entries: Array<[number, string]>): Uint8Array {
  const encoded: Array<{ hash: number; bytes: Uint8Array }> = entries.map(([h, name]) => {
    const arr = new Uint8Array(name.length + 1);
    for (let i = 0; i < name.length; i++) arr[i] = name.charCodeAt(i) & 0x7f;
    arr[name.length] = 0;
    return { hash: h >>> 0, bytes: arr };
  });

  let bodyLen = 0;
  for (const e of encoded) bodyLen += 8 + e.bytes.byteLength;
  const raw = new Uint8Array(16 + bodyLen);
  const dv = new DataView(raw.buffer);
  dv.setUint32(4, encoded.length, true);
  let p = 16;
  for (const e of encoded) {
    dv.setUint32(p, e.hash, true);
    dv.setUint32(p + 4, e.bytes.byteLength, true);
    raw.set(e.bytes, p + 8);
    p += 8 + e.bytes.byteLength;
  }
  const padded = pad16(raw);
  new DataView(padded.buffer).setUint32(0, padded.byteLength, true);
  return padded;
}

export function parseNamesChunk(data: Uint8Array): Array<{ hash: number; name: string }> {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const cnt = dv.getUint32(4, true);
  let p = 16;
  const out: Array<{ hash: number; name: string }> = [];
  for (let i = 0; i < cnt && p + 8 <= data.byteLength; i++) {
    const hash = dv.getUint32(p, true);
    const nl = dv.getUint32(p + 4, true);
    p += 8;
    if (nl === 0 || p + nl > data.byteLength) break;
    let s = '';
    for (let k = 0; k < nl - 1; k++) {
      const ch = data[p + k];
      if (ch === 0) break;
      s += String.fromCharCode(ch);
    }
    out.push({ hash, name: s });
    p += nl;
  }
  return out;
}

// ------------------------------------------------------------------ Vertex format parsing
export function parseVertexFormat(s: string): Record<string, { offset: number; type: string }> {
  const out: Record<string, { offset: number; type: string }> = {};
  for (const tok of s.trim().split(/\s+/)) {
    const parts = tok.split(':');
    if (parts.length >= 5) {
      out[parts[0]] = { offset: parseInt(parts[1], 16), type: parts[4] };
    }
  }
  return out;
}

function readAttr(
  vb: Uint8Array,
  n: number,
  stride: number,
  off: number,
  typ: string,
): Float64Array {
  const dv = new DataView(vb.buffer, vb.byteOffset, vb.byteLength);
  if (typ === '3f32') {
    const out = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      const base = i * stride + off;
      out[i * 3] = dv.getFloat32(base, true);
      out[i * 3 + 1] = dv.getFloat32(base + 4, true);
      out[i * 3 + 2] = dv.getFloat32(base + 8, true);
    }
    return out;
  }
  if (typ === '4f16' || typ === '3f16') {
    const out = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      const base = i * stride + off;
      out[i * 3] = float16ToFloat32(dv.getUint16(base, true));
      out[i * 3 + 1] = float16ToFloat32(dv.getUint16(base + 2, true));
      out[i * 3 + 2] = float16ToFloat32(dv.getUint16(base + 4, true));
    }
    return out;
  }
  if (typ === '2f16') {
    const out = new Float64Array(n * 2);
    for (let i = 0; i < n; i++) {
      const base = i * stride + off;
      out[i * 2] = float16ToFloat32(dv.getUint16(base, true));
      out[i * 2 + 1] = float16ToFloat32(dv.getUint16(base + 2, true));
    }
    return out;
  }
  if (typ === '2f32') {
    const out = new Float64Array(n * 2);
    for (let i = 0; i < n; i++) {
      const base = i * stride + off;
      out[i * 2] = dv.getFloat32(base, true);
      out[i * 2 + 1] = dv.getFloat32(base + 4, true);
    }
    return out;
  }
  if (typ === '3s10n' || typ === '3u10n') {
    const out = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      const u = dv.getUint32(i * stride + off, true);
      const [x, y, z] = unpackS10nSingle(u);
      out[i * 3] = x;
      out[i * 3 + 1] = y;
      out[i * 3 + 2] = z;
    }
    return out;
  }
  throw new Error(`Unsupported RX3 vertex attribute type: ${typ}`);
}

export function isRx3TexturesFile(bytes: Uint8Array): boolean {
  try {
    const { chunks } = readRx3Container(bytes);
    const hasTex = chunks.some((c) => c.cid === CID_TEXTURE || c.cid === CID_TEXTABLE);
    const hasVerts = chunks.some((c) => c.cid === CID_VERTS);
    return hasTex && !hasVerts;
  } catch {
    return false;
  }
}

export function readRx3Model(bytes: Uint8Array): Rx3ParsedModel {
  const { magic, version, totalSize, chunks } = readRx3Container(bytes);
  const chunkInfos: Rx3ChunkInfo[] = chunks.map((c) => ({
    id: c.cid,
    hexId: hexChunkId(c.cid),
    label: chunkLabel(c.cid),
    offset: c.offset,
    size: c.size,
  }));

  const vfChunk = chunks.find((c) => c.cid === CID_VFORMAT);
  if (!vfChunk) {
    throw new Error('RX3 file has no vertex format chunk (is this a _textures.rx3 file?)');
  }
  const vfDv = new DataView(vfChunk.data.buffer, vfChunk.data.byteOffset, vfChunk.data.byteLength);
  const slen = vfDv.getUint32(4, true);
  let vfStr = '';
  for (let i = 0; i < slen && 16 + i < vfChunk.data.byteLength; i++) {
    const ch = vfChunk.data[16 + i];
    if (ch === 0) break;
    vfStr += String.fromCharCode(ch);
  }
  const fmt = parseVertexFormat(vfStr);
  if (!fmt.p0) {
    throw new Error(`RX3 vertex format missing position (p0): "${vfStr}"`);
  }

  const vbs = chunks.filter((c) => c.cid === CID_VERTS);
  const ibs = chunks.filter((c) => c.cid === CID_INDICES);
  if (vbs.length === 0 || ibs.length === 0) {
    throw new Error('RX3 file missing vertex or index buffer chunks');
  }

  let totalVerts = 0;
  let totalIdx = 0;
  let stride = 0;
  const vbMeta: Array<{ n: number; stride: number; data: Uint8Array }> = [];
  const ibMeta: Array<{ ni: number; isz: number; data: Uint8Array }> = [];

  const pairCount = Math.min(vbs.length, ibs.length);
  for (let k = 0; k < pairCount; k++) {
    const vb = vbs[k].data;
    const ib = ibs[k].data;
    const vdv = new DataView(vb.buffer, vb.byteOffset, vb.byteLength);
    const idv = new DataView(ib.buffer, ib.byteOffset, ib.byteLength);
    const n = vdv.getUint32(4, true);
    const st = vdv.getUint32(8, true);
    const ni = idv.getUint32(4, true);
    const isz = idv.getUint32(8, true);
    stride = st;
    totalVerts += n;
    totalIdx += ni;
    vbMeta.push({ n, stride: st, data: vb.subarray(16, 16 + n * st) });
    ibMeta.push({ ni, isz, data: ib.subarray(16, 16 + ni * isz) });
  }

  const positions = new Float64Array(totalVerts * 3);
  const uvs = new Float64Array(totalVerts * 2);
  const normals = new Float64Array(totalVerts * 3);
  const tangents = new Float64Array(totalVerts * 3);
  const indices = new Uint32Array(totalIdx);

  let vBase = 0;
  let iBase = 0;
  for (let k = 0; k < pairCount; k++) {
    const { n, stride: st, data: vdata } = vbMeta[k];
    const { ni, isz, data: idata } = ibMeta[k];

    const p = readAttr(vdata, n, st, fmt.p0.offset, fmt.p0.type);
    positions.set(p, vBase * 3);

    if (fmt.t0) {
      const t = readAttr(vdata, n, st, fmt.t0.offset, fmt.t0.type);
      uvs.set(t, vBase * 2);
    }
    if (fmt.n0) {
      const nm = readAttr(vdata, n, st, fmt.n0.offset, fmt.n0.type);
      normals.set(nm, vBase * 3);
    }
    if (fmt.g0) {
      const tg = readAttr(vdata, n, st, fmt.g0.offset, fmt.g0.type);
      tangents.set(tg, vBase * 3);
    }

    const idv = new DataView(idata.buffer, idata.byteOffset, idata.byteLength);
    for (let j = 0; j < ni; j++) {
      indices[iBase + j] = (isz === 2 ? idv.getUint16(j * 2, true) : idv.getUint32(j * 4, true)) + vBase;
    }
    vBase += n;
    iBase += ni;
  }

  // Names
  const objectNames: string[] = [];
  const textureNames: string[] = [];
  for (const c of chunks) {
    if (c.cid === CID_NAMES || c.cid === CID_NAMES_PC) {
      for (const entry of parseNamesChunk(c.data)) {
        if (entry.hash === CID_TEXTURE || entry.hash === 2047566042) {
          textureNames.push(entry.name);
        } else {
          objectNames.push(entry.name);
        }
      }
    }
  }

  // Mean radius & outward winding ratio
  let radSum = 0;
  for (let i = 0; i < totalVerts; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    radSum += Math.hypot(x, y, z);
  }
  const meanRadius = totalVerts > 0 ? radSum / totalVerts : 0;

  let outward = 0;
  const tris = Math.floor(totalIdx / 3);
  for (let t = 0; t < tris; t++) {
    const ia = indices[t * 3] * 3;
    const ib = indices[t * 3 + 1] * 3;
    const ic = indices[t * 3 + 2] * 3;
    const ax = positions[ia], ay = positions[ia + 1], az = positions[ia + 2];
    const bx = positions[ib], by = positions[ib + 1], bz = positions[ib + 2];
    const cx = positions[ic], cy = positions[ic + 1], cz = positions[ic + 2];
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const dot = nx * (ax + bx + cx) + ny * (ay + by + cy) + nz * (az + bz + cz);
    if (dot >= 0) outward++;
  }
  const outwardRatio = tris > 0 ? outward / tris : 1;

  const isMobileLayout =
    vfStr === MOBILE_VFORMAT &&
    stride === 20 &&
    objectNames.includes(MOBILE_OBJECT_NAME);

  return {
    magic,
    version,
    totalSize,
    fileSize: bytes.byteLength,
    chunks: chunkInfos,
    vertexFormat: vfStr,
    objectNames,
    textureNames,
    positions,
    uvs,
    normals,
    tangents,
    indices,
    vertexCount: totalVerts,
    triangleCount: tris,
    stride,
    meanRadius,
    outwardRatio,
    isMobileLayout,
  };
}

// ------------------------------------------------------------------ RX3 texture reader
const RX3_TEX_FORMATS: Record<number, string> = {
  0: 'DXT1',
  1: 'DXT3',
  2: 'DXT5',
  3: 'RGBA8 (Mobile)',
  4: 'L8',
  5: 'A8L8',
};

export function readRx3Textures(bytes: Uint8Array): Rx3ParsedTextures {
  const { magic, version, totalSize, chunks } = readRx3Container(bytes);
  const chunkInfos: Rx3ChunkInfo[] = chunks.map((c) => ({
    id: c.cid,
    hexId: hexChunkId(c.cid),
    label: chunkLabel(c.cid),
    offset: c.offset,
    size: c.size,
  }));

  const names: string[] = [];
  for (const c of chunks) {
    if (c.cid === CID_NAMES || c.cid === CID_NAMES_PC) {
      for (const e of parseNamesChunk(c.data)) {
        names.push(e.name);
      }
    }
  }

  const texChunks = chunks.filter((c) => c.cid === CID_TEXTURE);
  const textures: Rx3ParsedTextureEntry[] = [];

  for (let ti = 0; ti < texChunks.length; ti++) {
    const data = texChunks[ti].data;
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    // Header: <IBBHHHHH (size, unk1, formatCode, unk2, w, h, depth, nmip)
    const formatCode = data[5];
    const width = dv.getUint16(8, true);
    const height = dv.getUint16(10, true);
    const nmip = dv.getUint16(14, true);
    const name = names[ti] ?? `texture_${ti}`;

    const mips: RgbaImage[] = [];
    let p = 16;
    let curW = width;
    let curH = height;

    for (let m = 0; m < nmip && p + 16 <= data.byteLength; m++) {
      const pitch = dv.getUint32(p, true);
      const rows = dv.getUint32(p + 4, true);
      const sz = dv.getUint32(p + 8, true);
      p += 16;
      if (p + sz > data.byteLength) break;
      const slice = data.subarray(p, p + sz);
      p += sz;

      let rgba: Uint8ClampedArray;
      const mw = formatCode === 3 ? Math.max(1, Math.floor(pitch / 4)) : Math.max(1, curW);
      const mh = formatCode === 3 ? Math.max(1, rows) : Math.max(1, curH);

      if (formatCode === 3) {
        rgba = new Uint8ClampedArray(slice.subarray(0, mw * mh * 4));
      } else if (formatCode === 0) {
        rgba = decodeDxt1(slice, mw, mh);
      } else if (formatCode === 1) {
        rgba = decodeDxt3(slice, mw, mh);
      } else if (formatCode === 2) {
        rgba = decodeDxt5(slice, mw, mh);
      } else {
        // Fallback: interpret as RGBA8 if sized appropriately
        rgba = new Uint8ClampedArray(mw * mh * 4);
        rgba.set(slice.subarray(0, rgba.length));
      }
      mips.push({
        width: mw,
        height: mh,
        data: rgba,
        name: `${name}_mip${m}`,
        sourceFormat: RX3_TEX_FORMATS[formatCode] ?? `Format #${formatCode}`,
      });
      curW = Math.max(1, curW >> 1);
      curH = Math.max(1, curH >> 1);
    }

    textures.push({
      name,
      width,
      height,
      formatCode,
      formatName: RX3_TEX_FORMATS[formatCode] ?? `Format #${formatCode}`,
      mipCount: mips.length,
      mips,
    });
  }

  const isMobileLayout =
    textures.length > 0 &&
    textures.every((t) => t.formatCode === 3) &&
    textures.some((t) => t.name === 'ball_cm');

  return {
    magic,
    version,
    totalSize,
    fileSize: bytes.byteLength,
    chunks: chunkInfos,
    textures,
    isMobileLayout,
  };
}

// ------------------------------------------------------------------ Mobile RX3 writers
/** Exact port of mobile_ball.py: build_model(pos, nrm, tan, uv, idx). */
export function buildMobileModelBytes(
  pos: Float64Array,
  nrm: Float64Array,
  tan: Float64Array,
  uv: Float64Array,
  idx: Uint32Array,
): Uint8Array {
  const n = pos.length / 3;
  if (n > 65535) {
    throw new Error(`Model has ${n.toLocaleString()} vertices (mobile RX3 16-bit index limit is 65,535)`);
  }

  // Vertex buffer: 16B header + n * 20B stride
  const vRaw = new Uint8Array(16 + n * 20);
  const vdv = new DataView(vRaw.buffer);
  vdv.setUint32(4, n, true);
  vdv.setUint32(8, 20, true);
  vdv.setUint32(12, 1, true);

  const oneF16 = float32ToFloat16(1.0);
  for (let i = 0; i < n; i++) {
    const o = 16 + i * 20;
    vdv.setUint16(o, float32ToFloat16(pos[i * 3]), true);
    vdv.setUint16(o + 2, float32ToFloat16(pos[i * 3 + 1]), true);
    vdv.setUint16(o + 4, float32ToFloat16(pos[i * 3 + 2]), true);
    vdv.setUint16(o + 6, oneF16, true);
    vdv.setUint32(o + 8, packS10nSingle(nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]), true);
    vdv.setUint32(o + 12, packS10nSingle(tan[i * 3], tan[i * 3 + 1], tan[i * 3 + 2]), true);
    vdv.setUint16(o + 16, float32ToFloat16(uv[i * 2]), true);
    vdv.setUint16(o + 18, float32ToFloat16(uv[i * 2 + 1]), true);
  }
  const vdata = pad16(vRaw);
  new DataView(vdata.buffer).setUint32(0, vdata.byteLength, true);

  // Index buffer: 16B header + len(idx) * 2B
  const iRaw = new Uint8Array(16 + idx.length * 2);
  const idv = new DataView(iRaw.buffer);
  idv.setUint32(4, idx.length, true);
  idv.setUint32(8, 2, true);
  idv.setUint32(12, 0, true);
  for (let i = 0; i < idx.length; i++) {
    idv.setUint16(16 + i * 2, idx[i], true);
  }
  const idata = pad16(iRaw);
  new DataView(idata.buffer).setUint32(0, idata.byteLength, true);

  // Vertex format chunk
  const vfStrBytes = new Uint8Array(MOBILE_VFORMAT.length + 1);
  for (let i = 0; i < MOBILE_VFORMAT.length; i++) vfStrBytes[i] = MOBILE_VFORMAT.charCodeAt(i);
  vfStrBytes[MOBILE_VFORMAT.length] = 0;
  const vfRaw = new Uint8Array(16 + vfStrBytes.byteLength);
  new DataView(vfRaw.buffer).setUint32(4, vfStrBytes.byteLength, true);
  vfRaw.set(vfStrBytes, 16);
  const vf = pad16(vfRaw);
  new DataView(vf.buffer).setUint32(0, vf.byteLength, true);

  // Index table chunk (32 bytes)
  const table = new Uint8Array(32);
  const tdv = new DataView(table.buffer);
  tdv.setUint32(0, 1, true);
  tdv.setUint32(16, idata.byteLength, true);
  tdv.setUint32(20, idx.length, true);
  tdv.setUint32(24, 2, true);
  tdv.setUint32(28, 0, true);

  // Trailer chunk (16 bytes)
  const trailer = new Uint8Array(16);
  new DataView(trailer.buffer).setUint32(0, 4, true);

  return writeRx3Container([
    { cid: CID_IDXTABLE, data: table },
    { cid: CID_VFORMAT, data: vf },
    { cid: CID_NAMES, data: buildNamesChunk([[CID_TRAILER, MOBILE_OBJECT_NAME]]) },
    { cid: CID_INDICES, data: idata },
    { cid: CID_VERTS, data: vdata },
    { cid: CID_TRAILER, data: trailer },
  ]);
}

function buildSingleTextureChunk(levels: RgbaImage[]): {
  chunk: Uint8Array;
  header16: Uint8Array;
} {
  const w = levels[0].width;
  const h = levels[0].height;
  let bodyLen = 0;
  for (const lv of levels) {
    bodyLen += 16 + lv.width * lv.height * 4;
  }
  const raw = new Uint8Array(16 + bodyLen);
  const dv = new DataView(raw.buffer);
  let p = 16;
  for (const lv of levels) {
    const sz = lv.width * lv.height * 4;
    dv.setUint32(p, lv.width * 4, true);
    dv.setUint32(p + 4, lv.height, true);
    dv.setUint32(p + 8, sz, true);
    dv.setUint32(p + 12, 0, true);
    raw.set(lv.data, p + 16);
    p += 16 + sz;
  }

  // <IBBHHHHH
  const writeHeader = (buf: Uint8Array, size: number) => {
    const hdv = new DataView(buf.buffer, buf.byteOffset, 16);
    hdv.setUint32(0, size, true);
    buf[4] = 1;
    buf[5] = 3; // RGBA8
    hdv.setUint16(6, 1, true);
    hdv.setUint16(8, w, true);
    hdv.setUint16(10, h, true);
    hdv.setUint16(12, 1, true);
    hdv.setUint16(14, levels.length, true);
  };

  const chunk = pad16(raw);
  writeHeader(chunk, chunk.byteLength);

  const header16 = new Uint8Array(16);
  writeHeader(header16, chunk.byteLength);
  return { chunk, header16 };
}

/** Exact port of mobile_ball.py: build_textures(tex_levels). */
export function buildMobileTexturesBytes(texLevelsList: RgbaImage[][]): Uint8Array {
  const texChunks: Array<{ cid: number; data: Uint8Array }> = [];
  const headers: Uint8Array[] = [];
  for (const lv of texLevelsList) {
    const { chunk, header16 } = buildSingleTextureChunk(lv);
    texChunks.push({ cid: CID_TEXTURE, data: chunk });
    headers.push(header16);
  }

  const table = new Uint8Array(16 + headers.length * 16);
  new DataView(table.buffer).setUint32(0, texChunks.length, true);
  for (let i = 0; i < headers.length; i++) {
    table.set(headers[i], 16 + i * 16);
  }

  const nameEntries: Array<[number, string]> = texChunks.map((_, i) => [
    CID_TEXTURE,
    MOBILE_TEX_NAMES[i] ?? `ball_tex_${i}`,
  ]);

  return writeRx3Container([
    { cid: CID_TEXTABLE, data: table },
    ...texChunks,
    { cid: CID_NAMES, data: buildNamesChunk(nameEntries) },
  ]);
}
