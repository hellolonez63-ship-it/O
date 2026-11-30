import * as pako from 'pako';
import * as THREE from 'three';
import { decodeDxt1, decodeDxt3, decodeDxt5 } from './dds';
import { generateSphericalUvs } from './geometry';
import { float16ToFloat32 } from './rx3';
import { decodeBrowserImageBlob } from './textures';
import type { MeshData, RgbaImage } from './types';

function readNullTermString(bytes: Uint8Array, start: number): { str: string; next: number } {
  let end = start;
  while (end < bytes.byteLength && bytes[end] !== 0) end++;
  let str = '';
  for (let i = start; i < end; i++) str += String.fromCharCode(bytes[i]);
  return { str, next: Math.min(bytes.byteLength, end + 1) };
}

function finalizeCustomMesh(
  positions: Float64Array,
  uvs: Float64Array | null,
  indices: Uint32Array,
  sourceName: string,
  sourceFormat: string,
  extra?: {
    extractedColor?: RgbaImage | null;
    extractedNormal?: RgbaImage | null;
    warnings?: string[];
  },
): MeshData {
  if (positions.length === 0 || indices.length === 0) {
    throw new Error(`No triangle geometry found in "${sourceName}"`);
  }
  const warnings = [...(extra?.warnings ?? [])];
  let finalUvs: Float64Array;
  let hasOriginalUvs = false;
  if (uvs && uvs.length === (positions.length / 3) * 2) {
    finalUvs = uvs;
    hasOriginalUvs = true;
  } else {
    finalUvs = generateSphericalUvs(positions);
    warnings.push('Mesh had no UV coordinates — generated automatic spherical UV projection.');
  }

  return {
    positions,
    uvs: finalUvs,
    indices,
    hasOriginalUvs,
    sourceName,
    sourceFormat,
    warnings,
    extractedColor: extra?.extractedColor ?? null,
    extractedNormal: extra?.extractedNormal ?? null,
  };
}

// ============================================================================
// 1. MARMOSET VIEWER (.mview) — real archive + scene.json + .dat + textures!
// ============================================================================
interface MviewSubMesh {
  material?: string;
  indexCount?: number;
  wireIndexCount?: number;
}

interface MviewMeshEntry {
  name?: string;
  file?: string;
  indexCount?: number;
  wireCount?: number;
  vertexCount?: number;
  indexTypeSize?: number;
  secondaryTexCoord?: number;
  vertexColor?: number;
  subMeshes?: MviewSubMesh[];
}

interface MviewMaterialEntry {
  name?: string;
  albedoTex?: string;
  diffuseTex?: string;
  normalTex?: string;
  albedo?: { tex?: string };
  normal?: { tex?: string };
}

export async function parseMviewFile(bytes: Uint8Array, sourceName: string): Promise<MeshData> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const files = new Map<string, { type: string; data: Uint8Array }>();

  let p = 0;
  while (p < bytes.byteLength) {
    const nameRes = readNullTermString(bytes, p);
    if (!nameRes.str || nameRes.next >= bytes.byteLength) break;
    const typeRes = readNullTermString(bytes, nameRes.next);
    p = typeRes.next;
    if (p + 12 > bytes.byteLength) break;

    const flags = dv.getUint32(p, true);
    const storedSize = dv.getUint32(p + 4, true);
    // const rawSize = dv.getUint32(p + 8, true);
    p += 12;
    if (p + storedSize > bytes.byteLength) break;

    const slice = bytes.subarray(p, p + storedSize);
    p += storedSize;

    let data: Uint8Array = slice;
    if ((flags & 1) !== 0) {
      try {
        data = pako.inflateRaw(slice);
      } catch {
        try {
          data = pako.inflate(slice);
        } catch {
          data = slice;
        }
      }
    }
    files.set(nameRes.str, { type: typeRes.str, data });
  }

  const sceneFile = files.get('scene.json');
  if (!sceneFile) {
    throw new Error(`"${sourceName}" is not a valid Marmoset .mview archive (missing scene.json)`);
  }

  const scene = JSON.parse(new TextDecoder().decode(sceneFile.data)) as {
    meshes?: MviewMeshEntry[];
    materials?: MviewMaterialEntry[];
  };

  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];
  let baseVert = 0;

  for (const m of scene.meshes ?? []) {
    if (!m.file) continue;
    const dat = files.get(m.file)?.data;
    if (!dat) continue;
    const mdv = new DataView(dat.buffer, dat.byteOffset, dat.byteLength);

    const idxSize = m.indexTypeSize || 2;
    const indexCount =
      m.indexCount ??
      (m.subMeshes ?? []).reduce((sum, sm) => sum + (sm.indexCount || 0), 0);
    const wireCount =
      m.wireCount ??
      (m.subMeshes ?? []).reduce((sum, sm) => sum + (sm.wireIndexCount || 0), 0);
    const vCount = m.vertexCount || 0;
    if (vCount <= 0 || indexCount <= 0) continue;

    // Indices sit at the start of the .dat file
    let off = 0;
    const idxByteLen = indexCount * idxSize;
    const wireByteLen = wireCount * idxSize;
    if (idxByteLen + wireByteLen >= dat.byteLength) continue;

    for (let i = 0; i < indexCount; i++) {
      const vi =
        idxSize === 4
          ? mdv.getUint32(off + i * 4, true)
          : mdv.getUint16(off + i * 2, true);
      idxList.push(vi + baseVert);
    }
    off += idxByteLen + wireByteLen;

    // Vertex stride in Marmoset .dat:
    // pos(3f32 = 12) + uv0(2f32 = 8) + [uv1(8)] + tangent/bitangent/normal(12 bytes: 3x4u8n) + [color(4)]
    const remaining = dat.byteLength - off;
    const exactStride = Math.floor(remaining / vCount);
    const stride =
      exactStride >= 20
        ? exactStride
        : 32 + (m.secondaryTexCoord ? 8 : 0) + (m.vertexColor ? 4 : 0);

    for (let i = 0; i < vCount; i++) {
      const vo = off + i * stride;
      if (vo + 20 > dat.byteLength) break;
      posList.push(
        mdv.getFloat32(vo, true),
        mdv.getFloat32(vo + 4, true),
        mdv.getFloat32(vo + 8, true),
      );
      uvList.push(mdv.getFloat32(vo + 12, true), 1.0 - mdv.getFloat32(vo + 16, true));
    }
    baseVert += vCount;
  }

  // Extract albedo & normal textures from .mview materials if present
  let extractedColor: RgbaImage | null = null;
  let extractedNormal: RgbaImage | null = null;

  const decodeMviewTex = async (texName?: string): Promise<RgbaImage | null> => {
    if (!texName) return null;
    const entry = files.get(texName);
    if (!entry) return null;
    const low = texName.toLowerCase();
    const mime =
      entry.type && entry.type.startsWith('image/')
        ? entry.type
        : low.endsWith('.jpg') || low.endsWith('.jpeg')
          ? 'image/jpeg'
          : low.endsWith('.webp')
            ? 'image/webp'
            : 'image/png';
    try {
      const blob = new Blob([entry.data.slice().buffer as ArrayBuffer], { type: mime });
      return await decodeBrowserImageBlob(blob, texName);
    } catch {
      return null;
    }
  };

  for (const mat of scene.materials ?? []) {
    const alb = mat.albedoTex || mat.albedo?.tex || mat.diffuseTex;
    const nrm = mat.normalTex || mat.normal?.tex;
    if (!extractedColor && alb) extractedColor = await decodeMviewTex(alb);
    if (!extractedNormal && nrm) extractedNormal = await decodeMviewTex(nrm);
  }
  // Fallback: pick any jpg/png inside the archive if material fields used custom names
  if (!extractedColor || !extractedNormal) {
    for (const [fname] of files) {
      const low = fname.toLowerCase();
      if (!/\.(png|jpe?g|webp)$/.test(low) || low.includes('sky')) continue;
      const isNorm = low.includes('normal') || low.includes('nrm') || low.includes('_nm');
      if (isNorm && !extractedNormal) {
        extractedNormal = await decodeMviewTex(fname);
      } else if (!isNorm && !extractedColor) {
        extractedColor = await decodeMviewTex(fname);
      }
    }
  }

  return finalizeCustomMesh(
    new Float64Array(posList),
    uvList.length > 0 ? new Float64Array(uvList) : null,
    new Uint32Array(idxList),
    sourceName,
    'Marmoset Viewer (.mview)',
    { extractedColor, extractedNormal },
  );
}

// ============================================================================
// 2. KONAMI FOX ENGINE (.fmdl) — PES / eFootball / MGSV 3D Ball Models!
// ============================================================================
export function parseFmdlFile(bytes: Uint8Array, sourceName: string): MeshData {
  if (bytes.byteLength < 64) throw new Error(`"${sourceName}" is too small for an FMDL file`);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'FMDL') {
    throw new Error(`"${sourceName}" does not have FMDL magic header (found "${magic}")`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // FMDL v2.03 / v2.04 header layout:
  // 0x00: "FMDL"
  // 0x04: float32 version (2.03 or 2.04)
  // 0x08: u64 blocksOffset (typically 0x40)
  // 0x10: u64 block0Flags
  // 0x18: u64 block1Flags
  // 0x20: u32 block0Count
  // 0x24: u32 block1Count
  // 0x28: u32 block0Offset
  // 0x2C: u32 block0Length
  // 0x30: u32 block1Offset
  // 0x34: u32 block1Length
  const blocksOffset = Number(dv.getBigUint64(0x08, true));
  const block0Count = dv.getUint32(0x20, true);
  const block1Count = dv.getUint32(0x24, true);
  const block0Offset = dv.getUint32(0x28, true);
  const block1Offset = dv.getUint32(0x30, true);

  interface Section0 { id: number; count: number; offset: number }
  interface Section1 { id: number; offset: number; length: number }

  const sec0 = new Map<number, Section0>();
  const sec1 = new Map<number, Section1>();

  let p = blocksOffset;
  for (let i = 0; i < block0Count && p + 8 <= bytes.byteLength; i++) {
    const id = dv.getUint16(p, true);
    const count = dv.getUint16(p + 2, true);
    const offset = dv.getUint32(p + 4, true);
    sec0.set(id, { id, count, offset });
    p += 8;
  }
  for (let i = 0; i < block1Count && p + 12 <= bytes.byteLength; i++) {
    const id = dv.getUint32(p, true);
    const offset = dv.getUint32(p + 4, true);
    const length = dv.getUint32(p + 8, true);
    sec1.set(id, { id, offset, length });
    p += 12;
  }

  // Block1 section 2 = Vertex & Index binary data buffer
  const bufSec = sec1.get(2);
  if (!bufSec) {
    throw new Error(`FMDL "${sourceName}" has no Block1 geometry buffer (section 2)`);
  }
  const geomBase = block1Offset + bufSec.offset;

  // Block0 section 16 (0x10) = BufferOffsets (3 entries: [0]=positions, [1]=extra/uvs, [2]=indices)
  const bufOffSec = sec0.get(16);
  // Block0 section 3 = MeshInfos (48 bytes each)
  const meshInfoSec = sec0.get(3);
  // Block0 section 4 = MeshFormatEntries (8 bytes each)
  const meshFmtSec = sec0.get(4);
  // Block0 section 6 = VertexFormatEntries (4 bytes each: usage u8, dataType u8, offset u16)
  const vertFmtSec = sec0.get(6);

  if (!bufOffSec || !meshInfoSec) {
    throw new Error(`FMDL "${sourceName}" is missing MeshInfo or BufferOffset tables`);
  }

  const bufOffsets: Array<{ flag: number; length: number; offset: number }> = [];
  for (let i = 0; i < bufOffSec.count; i++) {
    const o = block0Offset + bufOffSec.offset + i * 16;
    bufOffsets.push({
      flag: dv.getUint32(o, true),
      length: dv.getUint32(o + 4, true),
      offset: dv.getUint32(o + 8, true),
    });
  }

  // Parse MeshFormats (id=4) & VertexFormats (id=6) to locate UV offset & stride per mesh
  interface FmdlMeshFmt { bufferOffsetIndex: number; vertexFormatCount: number; stride: number; dataOffset: number }
  const meshFormats: FmdlMeshFmt[] = [];
  if (meshFmtSec) {
    for (let i = 0; i < meshFmtSec.count; i++) {
      const o = block0Offset + meshFmtSec.offset + i * 8;
      meshFormats.push({
        bufferOffsetIndex: bytes[o],
        vertexFormatCount: bytes[o + 1],
        stride: bytes[o + 2],
        dataOffset: dv.getUint32(o + 4, true),
      });
    }
  }

  interface FmdlVertFmt { usage: number; dataType: number; offset: number }
  const vertFormats: FmdlVertFmt[] = [];
  if (vertFmtSec) {
    for (let i = 0; i < vertFmtSec.count; i++) {
      const o = block0Offset + vertFmtSec.offset + i * 4;
      vertFormats.push({
        usage: bytes[o],
        dataType: bytes[o + 1],
        offset: dv.getUint16(o + 2, true),
      });
    }
  }

  const posBufBase = geomBase + (bufOffsets[0]?.offset ?? 0);
  const extBufBase = geomBase + (bufOffsets[1]?.offset ?? 0);
  const idxBufBase = geomBase + (bufOffsets[2]?.offset ?? 0);

  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];
  let baseVert = 0;

  // Each MeshInfo entry is 48 bytes
  for (let mi = 0; mi < meshInfoSec.count; mi++) {
    const mo = block0Offset + meshInfoSec.offset + mi * 48;
    const vertStart = dv.getUint32(mo + 12, true);
    const vertCount = dv.getUint32(mo + 16, true);
    const firstFaceVert = dv.getUint32(mo + 24, true);
    const faceVertCount = dv.getUint32(mo + 28, true);
    const firstMeshFmt = dv.getUint16(mo + 32, true);
    const meshFmtCount = dv.getUint16(mo + 34, true);
    const firstVertFmt = dv.getUint16(mo + 36, true);

    if (vertCount === 0 || faceVertCount === 0) continue;

    // Determine position stream & UV stream from MeshFormat/VertexFormat
    let posStreamOffset = vertStart * 12;
    let posStride = 12;
    let uvStreamBase = extBufBase;
    let uvStride = 0;
    let uvAttrOffset = -1;
    let uvDataType = 7; // 7 = float16x2, 1 = float32x2

    let vfCursor = firstVertFmt;
    for (let f = 0; f < meshFmtCount && firstMeshFmt + f < meshFormats.length; f++) {
      const mf = meshFormats[firstMeshFmt + f];
      const streamBase =
        mf.bufferOffsetIndex === 0
          ? posBufBase
          : mf.bufferOffsetIndex === 1
            ? extBufBase
            : geomBase + (bufOffsets[mf.bufferOffsetIndex]?.offset ?? 0);

      for (let v = 0; v < mf.vertexFormatCount && vfCursor < vertFormats.length; v++, vfCursor++) {
        const vf = vertFormats[vfCursor];
        if (vf.usage === 0) {
          // POSITION
          posStreamOffset = mf.dataOffset + vf.offset;
          posStride = mf.stride || 12;
        } else if (vf.usage === 8 && uvAttrOffset < 0) {
          // TEXCOORD0
          uvStreamBase = streamBase + mf.dataOffset;
          uvStride = mf.stride;
          uvAttrOffset = vf.offset;
          uvDataType = vf.dataType;
        }
      }
    }

    for (let i = 0; i < vertCount; i++) {
      const po = posBufBase + posStreamOffset + i * posStride;
      if (po + 12 > bytes.byteLength) break;
      posList.push(
        dv.getFloat32(po, true),
        dv.getFloat32(po + 4, true),
        dv.getFloat32(po + 8, true),
      );

      if (uvAttrOffset >= 0 && uvStride > 0) {
        const uo = uvStreamBase + i * uvStride + uvAttrOffset;
        if (uvDataType === 1 && uo + 8 <= bytes.byteLength) {
          uvList.push(dv.getFloat32(uo, true), dv.getFloat32(uo + 4, true));
        } else if (uo + 4 <= bytes.byteLength) {
          uvList.push(
            float16ToFloat32(dv.getUint16(uo, true)),
            float16ToFloat32(dv.getUint16(uo + 2, true)),
          );
        } else {
          uvList.push(0, 0);
        }
      }
    }

    for (let i = 0; i < faceVertCount; i++) {
      const io = idxBufBase + (firstFaceVert + i) * 2;
      if (io + 2 > bytes.byteLength) break;
      idxList.push(dv.getUint16(io, true) + baseVert);
    }

    baseVert += vertCount;
  }

  return finalizeCustomMesh(
    new Float64Array(posList),
    uvList.length === (posList.length / 3) * 2 ? new Float64Array(uvList) : null,
    new Uint32Array(idxList),
    sourceName,
    'PES / Fox Engine (.fmdl)',
  );
}

// ============================================================================
// 3. KONAMI FOX ENGINE TEXTURE (.ftex) — PES / eFootball Ball Textures!
// ============================================================================
export function parseFtexFile(bytes: Uint8Array, sourceName: string): RgbaImage {
  if (bytes.byteLength < 64) throw new Error(`"${sourceName}" is too small for FTEX`);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'FTEX') throw new Error(`"${sourceName}" is not a Fox Engine .ftex file`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Header:
  // 0x04: f32 version
  // 0x08: u16 pixelFormat (0=RGBA8, 1=L8, 2=DXT1, 4=DXT5)
  // 0x0A: u16 width
  // 0x0C: u16 height
  // 0x0E: u16 depth
  // 0x10: u8 mipCount
  const fmt = dv.getUint16(0x08, true);
  const width = dv.getUint16(0x0a, true);
  const height = dv.getUint16(0x0c, true);
  const mipCount = bytes[0x10];

  // Mip descriptors start at 0x40 (16 bytes each: offset u32, uncompressedSize u32, compressedSize u32, ...)
  const mip0Off = dv.getUint32(0x40, true);
  const mip0RawSize = dv.getUint32(0x44, true);
  const mip0ChunkSize = dv.getUint32(0x48, true);

  let payload: Uint8Array;
  const start = mip0Off >= 0x40 ? mip0Off : 0x40 + mipCount * 16;
  const chunkSlice = bytes.subarray(start, Math.min(bytes.byteLength, start + (mip0ChunkSize || mip0RawSize)));
  if (mip0ChunkSize > 0 && mip0ChunkSize < mip0RawSize) {
    try {
      payload = pako.inflate(chunkSlice);
    } catch {
      payload = chunkSlice;
    }
  } else {
    payload = chunkSlice;
  }

  let rgba: Uint8ClampedArray;
  let fmtLabel = 'RGBA8';
  if (fmt === 2) {
    rgba = decodeDxt1(payload, width, height);
    fmtLabel = 'DXT1';
  } else if (fmt === 3) {
    rgba = decodeDxt3(payload, width, height);
    fmtLabel = 'DXT3';
  } else if (fmt === 4) {
    rgba = decodeDxt5(payload, width, height);
    fmtLabel = 'DXT5';
  } else {
    rgba = new Uint8ClampedArray(width * height * 4);
    rgba.set(payload.subarray(0, rgba.length));
  }

  return { width, height, data: rgba, name: sourceName, sourceFormat: `FTEX (${fmtLabel})` };
}

// ============================================================================
// 4. UNREAL ENGINE ACTORX (.psk / .pskx)
// ============================================================================
export function parsePskFile(bytes: Uint8Array, sourceName: string): MeshData {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 0;
  let pts: Float64Array | null = null;
  const wedges: Array<{ ptIdx: number; u: number; v: number }> = [];
  const faces: number[] = [];

  while (p + 32 <= bytes.byteLength) {
    let chunkId = '';
    for (let i = 0; i < 20 && bytes[p + i] !== 0; i++) chunkId += String.fromCharCode(bytes[p + i]);
    const dataSize = dv.getUint32(p + 24, true);
    const dataCount = dv.getUint32(p + 28, true);
    p += 32;
    const chunkEnd = p + dataSize * dataCount;
    if (chunkEnd > bytes.byteLength) break;

    if (chunkId.startsWith('PNTS')) {
      pts = new Float64Array(dataCount * 3);
      for (let i = 0; i < dataCount; i++) {
        const o = p + i * dataSize;
        pts[i * 3] = dv.getFloat32(o, true);
        pts[i * 3 + 1] = dv.getFloat32(o + 8, true);
        pts[i * 3 + 2] = dv.getFloat32(o + 4, true);
      }
    } else if (chunkId.startsWith('VTXW')) {
      for (let i = 0; i < dataCount; i++) {
        const o = p + i * dataSize;
        const ptIdx = dataSize >= 16 ? dv.getUint32(o, true) : dv.getUint16(o, true);
        const u = dv.getFloat32(o + 4, true);
        const v = dv.getFloat32(o + 8, true);
        wedges.push({ ptIdx, u, v });
      }
    } else if (chunkId.startsWith('FACE')) {
      const idxBytes = dataSize >= 18 ? 4 : 2;
      for (let i = 0; i < dataCount; i++) {
        const o = p + i * dataSize;
        if (idxBytes === 4) {
          faces.push(dv.getUint32(o, true), dv.getUint32(o + 4, true), dv.getUint32(o + 8, true));
        } else {
          faces.push(dv.getUint16(o, true), dv.getUint16(o + 2, true), dv.getUint16(o + 4, true));
        }
      }
    }
    p = chunkEnd;
  }

  if (!pts || wedges.length === 0 || faces.length === 0) {
    throw new Error(`Could not find valid PNTS/VTXW/FACE chunks in "${sourceName}"`);
  }

  const pos = new Float64Array(wedges.length * 3);
  const uv = new Float64Array(wedges.length * 2);
  for (let i = 0; i < wedges.length; i++) {
    const pi = wedges[i].ptIdx;
    pos[i * 3] = pts[pi * 3] ?? 0;
    pos[i * 3 + 1] = pts[pi * 3 + 1] ?? 0;
    pos[i * 3 + 2] = pts[pi * 3 + 2] ?? 0;
    uv[i * 2] = wedges[i].u;
    uv[i * 2 + 1] = wedges[i].v;
  }

  return finalizeCustomMesh(pos, uv, new Uint32Array(faces), sourceName, 'Unreal ActorX (.psk)');
}

// ============================================================================
// 5. RENDERWARE BINARY STREAM (.dff + .txd — GTA / Classic EA Sports)
// ============================================================================
function readFixedCString(bytes: Uint8Array, offset: number, maxLen: number): string {
  let end = offset;
  const limit = Math.min(bytes.byteLength, offset + maxLen);
  while (end < limit && bytes[end] !== 0) end++;
  let out = '';
  for (let i = offset; i < end; i++) out += String.fromCharCode(bytes[i]);
  return out.trim();
}

function isLikelyNormalTexName(name: string): boolean {
  const low = name.toLowerCase();
  return (
    low.includes('_nrm') ||
    low.includes('_nm') ||
    low.includes('normal') ||
    low.includes('bump') ||
    low.endsWith('_n')
  );
}

/**
 * Parse a RenderWare Texture Dictionary (.txd, chunk 0x0016) into RGBA images.
 * Supports D3D8 (GTA III/VC) & D3D9 (GTA SA / RW 3.6) TextureNative chunks:
 * DXT1, DXT3, DXT5, BGRA8888, BGRX888, RGB565, ARGB1555, ARGB4444, and PAL8.
 */
export function parseTxdFile(bytes: Uint8Array, sourceName: string): RgbaImage[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const textures: RgbaImage[] = [];

  const decodeNative = (structStart: number, structEnd: number) => {
    if (structStart + 88 > structEnd) return;
    const platformId = dv.getUint32(structStart, true); // 8 = D3D8, 9 = D3D9
    const name = readFixedCString(bytes, structStart + 8, 32) || `txd_tex_${textures.length}`;
    const rasterFormat = dv.getUint32(structStart + 0x48, true);
    const d3dFmtOrAlpha = dv.getUint32(structStart + 0x4c, true);
    const width = dv.getUint16(structStart + 0x50, true);
    const height = dv.getUint16(structStart + 0x52, true);
    const depth = bytes[structStart + 0x54];
    const compressionOrFlags = bytes[structStart + 0x57];

    if (width === 0 || height === 0 || width > 8192 || height > 8192) return;

    let cur = structStart + 88;
    const isPal8 = (rasterFormat & 0x2000) !== 0;
    const isPal4 = (rasterFormat & 0x4000) !== 0;
    let palette: Uint8Array | null = null;

    if (isPal8) {
      if (cur + 1024 > structEnd) return;
      palette = bytes.subarray(cur, cur + 1024);
      cur += 1024;
    } else if (isPal4) {
      if (cur + 64 > structEnd) return;
      palette = bytes.subarray(cur, cur + 64);
      cur += 64;
    }

    if (cur + 4 > structEnd) return;
    const mip0Size = dv.getUint32(cur, true);
    cur += 4;
    if (mip0Size === 0 || cur + mip0Size > structEnd) return;
    const payload = bytes.subarray(cur, cur + mip0Size);

    // Detect DXT FourCC (D3D9) or compression byte (D3D8)
    const fourCC = String.fromCharCode(
      d3dFmtOrAlpha & 0xff,
      (d3dFmtOrAlpha >> 8) & 0xff,
      (d3dFmtOrAlpha >> 16) & 0xff,
      (d3dFmtOrAlpha >> 24) & 0xff,
    );
    const isDxt1 =
      (platformId === 9 && fourCC === 'DXT1') ||
      (platformId === 8 && compressionOrFlags === 1);
    const isDxt3 =
      (platformId === 9 && fourCC === 'DXT3') ||
      (platformId === 8 && compressionOrFlags === 3);
    const isDxt5 =
      (platformId === 9 && fourCC === 'DXT5') ||
      (platformId === 8 && compressionOrFlags === 5);

    let rgba: Uint8ClampedArray;
    let fmtLabel = 'RGBA8';

    if (isDxt1) {
      rgba = decodeDxt1(payload, width, height);
      fmtLabel = 'DXT1';
    } else if (isDxt3) {
      rgba = decodeDxt3(payload, width, height);
      fmtLabel = 'DXT3';
    } else if (isDxt5) {
      rgba = decodeDxt5(payload, width, height);
      fmtLabel = 'DXT5';
    } else if (palette && isPal8) {
      rgba = new Uint8ClampedArray(width * height * 4);
      const count = Math.min(width * height, payload.byteLength);
      for (let i = 0; i < count; i++) {
        const pi = payload[i] * 4;
        rgba[i * 4] = palette[pi];
        rgba[i * 4 + 1] = palette[pi + 1];
        rgba[i * 4 + 2] = palette[pi + 2];
        rgba[i * 4 + 3] = palette[pi + 3];
      }
      fmtLabel = 'PAL8';
    } else if (palette && isPal4) {
      rgba = new Uint8ClampedArray(width * height * 4);
      const total = width * height;
      for (let i = 0; i < total; i++) {
        const b = payload[i >> 1] ?? 0;
        const idx = (i & 1) === 0 ? b & 0x0f : (b >> 4) & 0x0f;
        const pi = idx * 4;
        rgba[i * 4] = palette[pi];
        rgba[i * 4 + 1] = palette[pi + 1];
        rgba[i * 4 + 2] = palette[pi + 2];
        rgba[i * 4 + 3] = palette[pi + 3];
      }
      fmtLabel = 'PAL4';
    } else if (depth === 16 || (rasterFormat & 0x0f00) === 0x0200 || (rasterFormat & 0x0f00) === 0x0100 || (rasterFormat & 0x0f00) === 0x0300) {
      rgba = new Uint8ClampedArray(width * height * 4);
      const pdv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
      const baseFmt = rasterFormat & 0x0f00;
      const count = Math.min(width * height, Math.floor(payload.byteLength / 2));
      for (let i = 0; i < count; i++) {
        const v = pdv.getUint16(i * 2, true);
        if (baseFmt === 0x0200) {
          // RGB565
          rgba[i * 4] = Math.round(((v >> 11) & 0x1f) * (255 / 31));
          rgba[i * 4 + 1] = Math.round(((v >> 5) & 0x3f) * (255 / 63));
          rgba[i * 4 + 2] = Math.round((v & 0x1f) * (255 / 31));
          rgba[i * 4 + 3] = 255;
        } else if (baseFmt === 0x0300) {
          // ARGB4444
          rgba[i * 4] = ((v >> 8) & 0x0f) * 17;
          rgba[i * 4 + 1] = ((v >> 4) & 0x0f) * 17;
          rgba[i * 4 + 2] = (v & 0x0f) * 17;
          rgba[i * 4 + 3] = ((v >> 12) & 0x0f) * 17;
        } else {
          // ARGB1555
          rgba[i * 4] = Math.round(((v >> 10) & 0x1f) * (255 / 31));
          rgba[i * 4 + 1] = Math.round(((v >> 5) & 0x1f) * (255 / 31));
          rgba[i * 4 + 2] = Math.round((v & 0x1f) * (255 / 31));
          rgba[i * 4 + 3] = (v & 0x8000) ? 255 : 0;
        }
      }
      fmtLabel = baseFmt === 0x0200 ? 'RGB565' : baseFmt === 0x0300 ? 'ARGB4444' : 'ARGB1555';
    } else {
      // Uncompressed 32-bit BGRA8888 (0x0500) or BGRX888 (0x0600)
      rgba = new Uint8ClampedArray(width * height * 4);
      const hasAlpha = (rasterFormat & 0x0f00) !== 0x0600;
      const count = Math.min(width * height, Math.floor(payload.byteLength / 4));
      for (let i = 0; i < count; i++) {
        const s = i * 4;
        rgba[s] = payload[s + 2];     // R (from BGRA)
        rgba[s + 1] = payload[s + 1]; // G
        rgba[s + 2] = payload[s];     // B
        rgba[s + 3] = hasAlpha ? payload[s + 3] : 255;
      }
      fmtLabel = hasAlpha ? 'BGRA8888' : 'BGRX888';
    }

    textures.push({
      width,
      height,
      data: rgba,
      name,
      sourceFormat: `TXD (${fmtLabel})`,
    });
  };

  const walk = (start: number, end: number) => {
    let p = start;
    while (p + 12 <= end) {
      const type = dv.getUint32(p, true);
      const size = dv.getUint32(p + 4, true);
      const bodyStart = p + 12;
      const bodyEnd = Math.min(end, bodyStart + size);

      if (type === 0x0015) {
        // TextureNative -> first child is Struct (0x0001)
        if (bodyStart + 12 <= bodyEnd && dv.getUint32(bodyStart, true) === 0x0001) {
          const sSize = dv.getUint32(bodyStart + 4, true);
          decodeNative(bodyStart + 12, Math.min(bodyEnd, bodyStart + 12 + sSize));
        }
      } else if (type === 0x0016) {
        // TextureDictionary -> recurse into children
        walk(bodyStart, bodyEnd);
      }

      p = bodyEnd;
    }
  };

  walk(0, bytes.byteLength);
  if (textures.length === 0) {
    throw new Error(`No decodable textures found in RenderWare TXD "${sourceName}"`);
  }
  return textures;
}

export function parseDffFile(
  bytes: Uint8Array,
  sourceName: string,
  companionTxdBytes?: Uint8Array,
  companionTxdName?: string,
): MeshData {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const posList: number[] = [];
  const nrmList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];
  const referencedTexNames: string[] = [];
  let hasAnyUvs = false;
  let hasAnyNormals = false;
  let baseVert = 0;

  const extractMaterialTexNames = (start: number, end: number) => {
    let p = start;
    while (p + 12 <= end) {
      const type = dv.getUint32(p, true);
      const size = dv.getUint32(p + 4, true);
      const bodyStart = p + 12;
      const bodyEnd = Math.min(end, bodyStart + size);

      if (type === 0x0008 || type === 0x0007) {
        // MaterialList (0x0008) or Material (0x0007) -> recurse
        extractMaterialTexNames(bodyStart, bodyEnd);
      } else if (type === 0x0006) {
        // Texture (0x0006) -> first String (0x0002) child is the diffuse/normal texture name
        let tp = bodyStart;
        while (tp + 12 <= bodyEnd) {
          const cType = dv.getUint32(tp, true);
          const cSize = dv.getUint32(tp + 4, true);
          const cBody = tp + 12;
          const cEnd = Math.min(bodyEnd, cBody + cSize);
          if (cType === 0x0002) {
            const name = readFixedCString(bytes, cBody, cEnd - cBody);
            if (name && !referencedTexNames.includes(name)) {
              referencedTexNames.push(name);
            }
            break; // First string is texture name (second is alpha mask)
          }
          tp = cEnd;
        }
      }

      p = bodyEnd;
    }
  };

  const walk = (start: number, end: number) => {
    let p = start;
    while (p + 12 <= end) {
      const type = dv.getUint32(p, true);
      const size = dv.getUint32(p + 4, true);
      const bodyStart = p + 12;
      const bodyEnd = Math.min(end, bodyStart + size);

      if (type === 0x000f) {
        // RW Geometry -> first child is Struct (0x0001), sibling includes MaterialList (0x0008)
        if (bodyStart + 12 <= bodyEnd && dv.getUint32(bodyStart, true) === 0x0001) {
          const sSize = dv.getUint32(bodyStart + 4, true);
          const sOff = bodyStart + 12;
          const sEnd = Math.min(bodyEnd, sOff + sSize);
          if (sOff + 16 <= sEnd) {
            const flags = dv.getUint32(sOff, true);
            const numTris = dv.getUint32(sOff + 4, true);
            const numVerts = dv.getUint32(sOff + 8, true);
            let cur = sOff + 16;

            // Optional pre-RW3.4 surface props (12 bytes) — skip if version < 0x34000
            const rwVer = dv.getUint32(bodyStart + 8, true);
            const verNum = (rwVer & 0xffff0000) ? ((rwVer >> 14) & 0x3ff00) + 0x30000 : rwVer << 8;
            if (verNum < 0x34000) cur += 12;

            const hasPrelit = (flags & 0x08) !== 0;
            const numTexSets = ((flags & 0xff0000) >> 16) || ((flags & 0x04) ? 1 : (flags & 0x80) ? 2 : 0);
            const isNative = (flags & 0x01000000) !== 0;

            if (!isNative && numVerts > 0 && numTris > 0) {
              if (hasPrelit) cur += numVerts * 4;
              const uvStart = cur;
              cur += numTexSets * numVerts * 8;
              const triStart = cur;
              cur += numTris * 8;
              // MorphTarget: bounding sphere (16B) + hasPositions (4B) + hasNormals (4B)
              const hasPositions = cur + 20 <= sEnd ? dv.getUint32(cur + 16, true) !== 0 : true;
              const hasNormals = cur + 24 <= sEnd ? dv.getUint32(cur + 20, true) !== 0 : false;
              cur += 24;
              const posStart = cur;
              const nrmStart = posStart + (hasPositions ? numVerts * 12 : 0);

              if (hasPositions && posStart + numVerts * 12 <= sEnd) {
                const readNorms = hasNormals && nrmStart + numVerts * 12 <= sEnd;
                if (readNorms) hasAnyNormals = true;
                if (numTexSets > 0) hasAnyUvs = true;

                for (let i = 0; i < numVerts; i++) {
                  const po = posStart + i * 12;
                  // Proper right-handed rotation from RW Z-up (x, y, z) -> Y-up (x, z, -y) (det = +1)
                  posList.push(
                    dv.getFloat32(po, true),
                    dv.getFloat32(po + 8, true),
                    -dv.getFloat32(po + 4, true),
                  );
                  if (readNorms) {
                    const no = nrmStart + i * 12;
                    nrmList.push(
                      dv.getFloat32(no, true),
                      dv.getFloat32(no + 8, true),
                      -dv.getFloat32(no + 4, true),
                    );
                  } else {
                    nrmList.push(0, 1, 0);
                  }
                  if (numTexSets > 0 && uvStart + i * 8 + 8 <= sEnd) {
                    uvList.push(
                      dv.getFloat32(uvStart + i * 8, true),
                      dv.getFloat32(uvStart + i * 8 + 4, true),
                    );
                  } else {
                    uvList.push(0, 0);
                  }
                }
                for (let t = 0; t < numTris; t++) {
                  const to = triStart + t * 8;
                  const v2 = dv.getUint16(to, true);
                  const v1 = dv.getUint16(to + 2, true);
                  // to + 4 = matId
                  const v3 = dv.getUint16(to + 6, true);
                  idxList.push(v1 + baseVert, v2 + baseVert, v3 + baseVert);
                }
                baseVert += numVerts;
              }
            }
          }
          // Scan remaining children of Geometry (MaterialList 0x0008, Extensions, etc.)
          extractMaterialTexNames(sEnd, bodyEnd);
        }
      } else if (type === 0x0010 || type === 0x001a) {
        // Clump or GeometryList -> recurse
        walk(bodyStart, bodyEnd);
      }

      p = bodyEnd;
    }
  };

  walk(0, bytes.byteLength);

  // Pair companion .txd textures using DFF MaterialList texture names + normal-map heuristics
  let extractedColor: RgbaImage | null = null;
  let extractedNormal: RgbaImage | null = null;
  const warnings: string[] = [];

  if (companionTxdBytes) {
    try {
      const txdTextures = parseTxdFile(companionTxdBytes, companionTxdName || 'companion.txd');
      const byLower = new Map(txdTextures.map((t) => [(t.name || '').toLowerCase(), t]));

      // 1. Prefer exact material texture references from the DFF MaterialList
      for (const refName of referencedTexNames) {
        const hit = byLower.get(refName.toLowerCase());
        if (!hit) continue;
        if (isLikelyNormalTexName(refName)) {
          if (!extractedNormal) extractedNormal = hit;
        } else if (!extractedColor) {
          extractedColor = hit;
        }
      }

      // 2. Fallback to remaining textures in the TXD dictionary
      for (const tex of txdTextures) {
        const isNrm = isLikelyNormalTexName(tex.name || '');
        if (isNrm && !extractedNormal) {
          extractedNormal = tex;
        } else if (!isNrm && !extractedColor) {
          extractedColor = tex;
        }
      }
      if (!extractedColor && txdTextures.length > 0) {
        extractedColor = txdTextures[0];
      }
    } catch (err) {
      warnings.push(
        `Could not decode companion TXD "${companionTxdName || 'companion.txd'}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const mesh = finalizeCustomMesh(
    new Float64Array(posList),
    hasAnyUvs ? new Float64Array(uvList) : null,
    new Uint32Array(idxList),
    sourceName,
    companionTxdBytes ? 'RenderWare (.dff + .txd)' : 'RenderWare (.dff)',
    { extractedColor, extractedNormal, warnings },
  );
  if (hasAnyNormals && nrmList.length === posList.length) {
    mesh.normals = new Float64Array(nrmList);
  }
  return mesh;
}

// ============================================================================
// 6. TEXT / XML / JSON FORMAT PARSERS (.mqo, .babylon, .x3d, .irrmesh, .raw,
//    .smf, .gts, .rwx, .iv, .ascii/.xps, .geo, .plg, .tri, .three/.json)
// ============================================================================
export function parseMqoText(text: string, sourceName: string): MeshData {
  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];

  const objRegex = /Object\s+"[^"]*"\s*\{([\s\S]*?)^\}/gm;
  let match: RegExpExecArray | null;
  let foundAny = false;

  const parseBlock = (block: string) => {
    const vMatch = block.match(/vertex\s+(\d+)\s*\{([\s\S]*?)\}/);
    const fMatch = block.match(/face\s+(\d+)\s*\{([\s\S]*?)\}/);
    if (!vMatch || !fMatch) return;

    const verts: [number, number, number][] = [];
    for (const line of vMatch[2].split(/\r?\n/)) {
      const nums = line.trim().split(/\s+/).map(Number);
      if (nums.length >= 3 && !nums.slice(0, 3).some(Number.isNaN)) {
        verts.push([nums[0], nums[1], nums[2]]);
      }
    }

    for (const line of fMatch[2].split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      const vm = t.match(/V\(([^)]+)\)/);
      if (!vm) continue;
      const vIdx = vm[1].trim().split(/\s+/).map(Number);
      const uvm = t.match(/UV\(([^)]+)\)/);
      const uvVals = uvm ? uvm[1].trim().split(/\s+/).map(Number) : null;

      if (vIdx.length < 3) continue;
      const base = posList.length / 3;
      for (let i = 0; i < vIdx.length; i++) {
        const pt = verts[vIdx[i]] ?? [0, 0, 0];
        posList.push(pt[0], pt[1], pt[2]);
        uvList.push(uvVals?.[i * 2] ?? 0, uvVals?.[i * 2 + 1] ?? 0);
      }
      for (let k = 1; k + 1 < vIdx.length; k++) {
        idxList.push(base, base + k, base + k + 1);
      }
    }
  };

  while ((match = objRegex.exec(text)) !== null) {
    foundAny = true;
    parseBlock(match[1]);
  }
  if (!foundAny) parseBlock(text);

  return finalizeCustomMesh(
    new Float64Array(posList),
    uvList.length > 0 ? new Float64Array(uvList) : null,
    new Uint32Array(idxList),
    sourceName,
    'Metasequoia (.mqo)',
  );
}

export function parseBabylonJson(text: string, sourceName: string): MeshData {
  const data = JSON.parse(text) as {
    meshes?: Array<{
      positions?: number[];
      uvs?: number[];
      indices?: number[];
    }>;
  };
  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];
  let base = 0;

  for (const m of data.meshes ?? []) {
    if (!m.positions || !m.indices) continue;
    const n = Math.floor(m.positions.length / 3);
    for (let i = 0; i < n * 3; i++) posList.push(m.positions[i]);
    if (m.uvs && m.uvs.length >= n * 2) {
      for (let i = 0; i < n; i++) {
        uvList.push(m.uvs[i * 2], 1.0 - m.uvs[i * 2 + 1]);
      }
    }
    for (const idx of m.indices) idxList.push(idx + base);
    base += n;
  }

  return finalizeCustomMesh(
    new Float64Array(posList),
    uvList.length === (posList.length / 3) * 2 ? new Float64Array(uvList) : null,
    new Uint32Array(idxList),
    sourceName,
    'Babylon.js (.babylon)',
  );
}

export function parseThreeJson(text: string, sourceName: string): MeshData {
  const json = JSON.parse(text);
  // Try BufferGeometry JSON or ObjectLoader JSON
  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];
  let base = 0;

  const extractGeom = (geom: THREE.BufferGeometry) => {
    const pos = geom.getAttribute('position');
    if (!pos) return;
    const uv = geom.getAttribute('uv');
    for (let i = 0; i < pos.count; i++) {
      posList.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      if (uv) uvList.push(uv.getX(i), 1.0 - uv.getY(i));
    }
    const idx = geom.getIndex();
    if (idx) {
      for (let i = 0; i < idx.count; i++) idxList.push(idx.getX(i) + base);
    } else {
      for (let i = 0; i < pos.count; i++) idxList.push(i + base);
    }
    base += pos.count;
  };

  if (json.data?.attributes?.position) {
    const loader = new THREE.BufferGeometryLoader();
    extractGeom(loader.parse(json));
  } else {
    const loader = new THREE.ObjectLoader();
    const obj = loader.parse(json);
    obj.traverse((child) => {
      if (child instanceof THREE.Mesh && child.geometry) {
        extractGeom(child.geometry);
      }
    });
  }

  return finalizeCustomMesh(
    new Float64Array(posList),
    uvList.length === (posList.length / 3) * 2 ? new Float64Array(uvList) : null,
    new Uint32Array(idxList),
    sourceName,
    'Three.js JSON (.json)',
  );
}

export function parseX3dXml(text: string, sourceName: string): MeshData {
  const parser = new DOMParser();
  const doc = parser.parseFromString(text, 'application/xml');
  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];
  let base = 0;

  const faceSets = Array.from(doc.getElementsByTagName('IndexedFaceSet'));
  for (const ifs of faceSets) {
    const coordEl = ifs.getElementsByTagName('Coordinate')[0];
    if (!coordEl) continue;
    const pts = (coordEl.getAttribute('point') || '').trim().split(/[\s,]+/).map(Number);
    const tcEl = ifs.getElementsByTagName('TextureCoordinate')[0];
    const tcs = tcEl ? (tcEl.getAttribute('point') || '').trim().split(/[\s,]+/).map(Number) : [];
    const coordIdx = (ifs.getAttribute('coordIndex') || '').trim().split(/[\s,]+/).map(Number);

    const nVerts = Math.floor(pts.length / 3);
    for (let i = 0; i < nVerts; i++) {
      posList.push(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]);
      if (tcs.length >= nVerts * 2) {
        uvList.push(tcs[i * 2], 1.0 - tcs[i * 2 + 1]);
      }
    }

    let poly: number[] = [];
    for (const ci of coordIdx) {
      if (ci < 0 || Number.isNaN(ci)) {
        for (let k = 1; k + 1 < poly.length; k++) {
          idxList.push(poly[0] + base, poly[k] + base, poly[k + 1] + base);
        }
        poly = [];
      } else {
        poly.push(ci);
      }
    }
    if (poly.length >= 3) {
      for (let k = 1; k + 1 < poly.length; k++) {
        idxList.push(poly[0] + base, poly[k] + base, poly[k + 1] + base);
      }
    }
    base += nVerts;
  }

  return finalizeCustomMesh(
    new Float64Array(posList),
    uvList.length === (posList.length / 3) * 2 ? new Float64Array(uvList) : null,
    new Uint32Array(idxList),
    sourceName,
    'Web3D X3D (.x3d)',
  );
}

export function parseIrrmeshXml(text: string, sourceName: string): MeshData {
  const parser = new DOMParser();
  const doc = parser.parseFromString(text, 'application/xml');
  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];
  let base = 0;

  for (const buf of Array.from(doc.getElementsByTagName('buffer'))) {
    const vEl = buf.getElementsByTagName('vertices')[0];
    const iEl = buf.getElementsByTagName('indices')[0];
    if (!vEl || !iEl) continue;
    let count = 0;
    for (const line of (vEl.textContent || '').split(/\r?\n/)) {
      const p = line.trim().split(/\s+/);
      if (p.length < 3) continue;
      posList.push(Number(p[0]), Number(p[1]), Number(p[2]));
      // Standard irrmesh row: x y z nx ny nz color u v
      if (p.length >= 9) {
        uvList.push(Number(p[7]), Number(p[8]));
      }
      count++;
    }
    const nums = (iEl.textContent || '').trim().split(/\s+/).map(Number);
    for (const idx of nums) {
      if (!Number.isNaN(idx)) idxList.push(idx + base);
    }
    base += count;
  }

  return finalizeCustomMesh(
    new Float64Array(posList),
    uvList.length === (posList.length / 3) * 2 ? new Float64Array(uvList) : null,
    new Uint32Array(idxList),
    sourceName,
    'Irrlicht (.irrmesh)',
  );
}

export function parseRawTriangles(text: string, sourceName: string): MeshData {
  const posList: number[] = [];
  const idxList: number[] = [];
  for (const line of text.split(/\r?\n/)) {
    const nums = line.trim().split(/\s+/).map(Number);
    if (nums.length >= 9 && !nums.slice(0, 9).some(Number.isNaN)) {
      const base = posList.length / 3;
      for (let i = 0; i < 9; i++) posList.push(nums[i]);
      idxList.push(base, base + 1, base + 2);
      if (nums.length >= 12 && !nums.slice(9, 12).some(Number.isNaN)) {
        posList.push(nums[9], nums[10], nums[11]);
        idxList.push(base, base + 2, base + 3);
      }
    }
  }
  return finalizeCustomMesh(new Float64Array(posList), null, new Uint32Array(idxList), sourceName, 'Raw Triangles (.raw)');
}

export function parseSmfText(text: string, sourceName: string): MeshData {
  const posList: number[] = [];
  const idxList: number[] = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith('v ')) {
      const p = t.split(/\s+/).slice(1).map(Number);
      if (p.length >= 3) posList.push(p[0], p[1], p[2]);
    } else if (t.startsWith('f ')) {
      const p = t.split(/\s+/).slice(1).map((x) => parseInt(x, 10) - 1);
      for (let k = 1; k + 1 < p.length; k++) {
        idxList.push(p[0], p[k], p[k + 1]);
      }
    }
  }
  return finalizeCustomMesh(new Float64Array(posList), null, new Uint32Array(idxList), sourceName, 'Simple Model (.smf)');
}

export function parseGtsText(text: string, sourceName: string): MeshData {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const [nv, ne, nf] = lines[0].split(/\s+/).map(Number);
  const pos = new Float64Array(nv * 3);
  for (let i = 0; i < nv; i++) {
    const p = lines[1 + i].split(/\s+/).map(Number);
    pos[i * 3] = p[0]; pos[i * 3 + 1] = p[1]; pos[i * 3 + 2] = p[2];
  }
  const edges: [number, number][] = [];
  for (let i = 0; i < ne; i++) {
    const p = lines[1 + nv + i].split(/\s+/).map(Number);
    edges.push([p[0] - 1, p[1] - 1]);
  }
  const idxList: number[] = [];
  for (let i = 0; i < nf; i++) {
    const [e1, e2] = lines[1 + nv + ne + i].split(/\s+/).map((x) => parseInt(x, 10) - 1);
    const a = edges[e1];
    const b = edges[e2];
    if (!a || !b) continue;
    const shared = a[0] === b[0] || a[0] === b[1] ? a[0] : a[1];
    const otherA = a[0] === shared ? a[1] : a[0];
    const otherB = b[0] === shared ? b[1] : b[0];
    idxList.push(shared, otherA, otherB);
  }
  return finalizeCustomMesh(pos, null, new Uint32Array(idxList), sourceName, 'GNU Surface (.gts)');
}

export function parseRwxText(text: string, sourceName: string): MeshData {
  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];
  let hasUv = false;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    if (cmd === 'vertex' || cmd === 'vertexext') {
      posList.push(Number(parts[1]), Number(parts[2]), Number(parts[3]));
      const uvIdx = parts.findIndex((p) => p.toLowerCase() === 'uv');
      if (uvIdx >= 0 && parts.length > uvIdx + 2) {
        hasUv = true;
        uvList.push(Number(parts[uvIdx + 1]), Number(parts[uvIdx + 2]));
      } else {
        uvList.push(0, 0);
      }
    } else if (cmd === 'triangle' || cmd === 'triangleext') {
      idxList.push(Number(parts[1]) - 1, Number(parts[2]) - 1, Number(parts[3]) - 1);
    } else if (cmd === 'quad' || cmd === 'quadext') {
      const a = Number(parts[1]) - 1, b = Number(parts[2]) - 1, c = Number(parts[3]) - 1, d = Number(parts[4]) - 1;
      idxList.push(a, b, c, a, c, d);
    } else if (cmd === 'polygon' || cmd === 'polygonext') {
      const cnt = Number(parts[1]);
      for (let k = 1; k + 1 < cnt; k++) {
        idxList.push(Number(parts[2]) - 1, Number(parts[2 + k]) - 1, Number(parts[3 + k]) - 1);
      }
    }
  }
  return finalizeCustomMesh(
    new Float64Array(posList),
    hasUv ? new Float64Array(uvList) : null,
    new Uint32Array(idxList),
    sourceName,
    'RenderWare Script (.rwx)',
  );
}

export function parseIvText(text: string, sourceName: string): MeshData {
  const coordMatch = text.match(/point\s*\[([\s\S]*?)\]/);
  const idxMatch = text.match(/coordIndex\s*\[([\s\S]*?)\]/);
  if (!coordMatch || !idxMatch) {
    throw new Error(`No Coordinate/IndexedFaceSet found in Open Inventor file "${sourceName}"`);
  }
  const pts = coordMatch[1].trim().split(/[\s,]+/).map(Number).filter((x) => !Number.isNaN(x));
  const rawIdx = idxMatch[1].trim().split(/[\s,]+/).map(Number).filter((x) => !Number.isNaN(x));
  const idxList: number[] = [];
  let poly: number[] = [];
  for (const ci of rawIdx) {
    if (ci < 0) {
      for (let k = 1; k + 1 < poly.length; k++) idxList.push(poly[0], poly[k], poly[k + 1]);
      poly = [];
    } else {
      poly.push(ci);
    }
  }
  return finalizeCustomMesh(new Float64Array(pts), null, new Uint32Array(idxList), sourceName, 'Open Inventor (.iv)');
}

export function parseXpsAscii(text: string, sourceName: string): MeshData {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/#.*$/, '').trim()).filter((l) => l.length > 0);
  let p = 0;
  const boneCount = parseInt(lines[p++], 10);
  if (Number.isNaN(boneCount)) throw new Error(`Invalid XPS ASCII header in "${sourceName}"`);
  // Skip bones (name, parentIndex, x y z)
  p += boneCount * 3;
  const meshCount = parseInt(lines[p++], 10);

  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];
  let base = 0;

  for (let m = 0; m < meshCount && p < lines.length; m++) {
    p++; // mesh name
    const uvLayers = parseInt(lines[p++], 10) || 1;
    const texCount = parseInt(lines[p++], 10) || 0;
    p += texCount * 2; // tex filename + uv layer idx
    const vertCount = parseInt(lines[p++], 10) || 0;
    for (let v = 0; v < vertCount && p < lines.length; v++) {
      const xyz = lines[p++].split(/\s+/).map(Number);
      posList.push(xyz[0] || 0, xyz[1] || 0, xyz[2] || 0);
      p++; // normal
      p++; // rgba
      let u = 0, vt = 0;
      for (let ul = 0; ul < uvLayers; ul++) {
        const uvLine = lines[p++]?.split(/\s+/).map(Number) ?? [0, 0];
        if (ul === 0) { u = uvLine[0] || 0; vt = uvLine[1] || 0; }
      }
      uvList.push(u, vt);
      if (boneCount > 0) p += 2; // bone indices + weights
    }
    const faceCount = parseInt(lines[p++], 10) || 0;
    for (let f = 0; f < faceCount && p < lines.length; f++) {
      const tri = lines[p++].split(/\s+/).map(Number);
      idxList.push((tri[0] || 0) + base, (tri[1] || 0) + base, (tri[2] || 0) + base);
    }
    base += vertCount;
  }

  return finalizeCustomMesh(
    new Float64Array(posList),
    new Float64Array(uvList),
    new Uint32Array(idxList),
    sourceName,
    'XNALara XPS (.ascii)',
  );
}

export function parseTriFile(bytes: Uint8Array, sourceName: string): MeshData {
  // Support both FaceGen binary FRTRI003 and simple ASCII tri
  const magic = String.fromCharCode(...bytes.subarray(0, 8));
  if (magic.startsWith('FRTRI')) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const vCount = dv.getUint32(8, true);
    const triCount = dv.getUint32(12, true);
    const quadCount = dv.getUint32(16, true);
    const uvCount = dv.getUint32(32, true);
    let p = 64;
    const pos = new Float64Array(vCount * 3);
    for (let i = 0; i < vCount; i++) {
      pos[i * 3] = dv.getFloat32(p, true);
      pos[i * 3 + 1] = dv.getFloat32(p + 4, true);
      pos[i * 3 + 2] = dv.getFloat32(p + 8, true);
      p += 12;
    }
    const idxList: number[] = [];
    for (let i = 0; i < triCount; i++) {
      idxList.push(dv.getUint32(p, true), dv.getUint32(p + 4, true), dv.getUint32(p + 8, true));
      p += 12;
    }
    for (let i = 0; i < quadCount; i++) {
      const a = dv.getUint32(p, true), b = dv.getUint32(p + 4, true), c = dv.getUint32(p + 8, true), d = dv.getUint32(p + 12, true);
      idxList.push(a, b, c, a, c, d);
      p += 16;
    }
    let uv: Float64Array | null = null;
    if (uvCount === vCount && p + uvCount * 8 <= bytes.byteLength) {
      uv = new Float64Array(vCount * 2);
      for (let i = 0; i < vCount; i++) {
        uv[i * 2] = dv.getFloat32(p, true);
        uv[i * 2 + 1] = 1.0 - dv.getFloat32(p + 4, true);
        p += 8;
      }
    }
    return finalizeCustomMesh(pos, uv, new Uint32Array(idxList), sourceName, 'FaceGen (.tri)');
  }
  return parseRawTriangles(new TextDecoder().decode(bytes), sourceName);
}

export function parsePlgText(text: string, sourceName: string): MeshData {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/#.*$/, '').trim()).filter(Boolean);
  const header = lines[0].split(/\s+/);
  const nv = parseInt(header[1], 10);
  const nf = parseInt(header[2], 10);
  const pos = new Float64Array(nv * 3);
  for (let i = 0; i < nv; i++) {
    const p = lines[1 + i].split(/\s+/).map(Number);
    pos[i * 3] = p[0]; pos[i * 3 + 1] = p[1]; pos[i * 3 + 2] = p[2];
  }
  const idxList: number[] = [];
  for (let i = 0; i < nf && 1 + nv + i < lines.length; i++) {
    const p = lines[1 + nv + i].split(/\s+/);
    const cnt = parseInt(p[1], 10);
    for (let k = 1; k + 1 < cnt; k++) {
      idxList.push(parseInt(p[2], 10), parseInt(p[2 + k], 10), parseInt(p[3 + k], 10));
    }
  }
  return finalizeCustomMesh(pos, null, new Uint32Array(idxList), sourceName, 'REND386 (.plg)');
}

export function parseHoudiniGeo(text: string, sourceName: string): MeshData {
  // Support classic Houdini PGEOMETRY V5 ASCII .geo
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const ptsLine = lines.find((l) => l.startsWith('NPoints'));
  if (!ptsLine) return parseSmfText(text, sourceName);
  const nv = parseInt(ptsLine.split(/\s+/)[1], 10);
  const startIdx = lines.findIndex((l) => l.startsWith('PointAttrib')) + 1;
  const posList: number[] = [];
  let cursor = startIdx;
  while (posList.length / 3 < nv && cursor < lines.length) {
    const nums = lines[cursor++].split(/\s+/).map(Number);
    if (nums.length >= 3 && !nums.slice(0, 3).some(Number.isNaN)) {
      posList.push(nums[0], nums[1], nums[2]);
    }
  }
  const idxList: number[] = [];
  for (; cursor < lines.length; cursor++) {
    const m = lines[cursor].match(/^Poly\s+(\d+)\s*<\s*(.+)$/);
    if (!m) continue;
    const verts = m[2].trim().split(/\s+/).map((x) => parseInt(x, 10)).filter((x) => !Number.isNaN(x));
    for (let k = 1; k + 1 < verts.length; k++) {
      idxList.push(verts[0], verts[k], verts[k + 1]);
    }
  }
  return finalizeCustomMesh(new Float64Array(posList), null, new Uint32Array(idxList), sourceName, 'Houdini (.geo)');
}
