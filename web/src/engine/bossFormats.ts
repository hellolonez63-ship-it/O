import { generateSphericalUvs } from './geometry';
import { float16ToFloat32 } from './rx3';
import type { MeshData } from './types';

export const BOSS_GAME_EXTENSIONS = [
  '.nif',
  '.bsp',
  '.vvd',
  '.vtx',
  '.gr2',
  '.brres',
  '.mdl0',
  '.bmd',
  '.bdl',
  '.nsbmd',
] as const;

function finalizeBossMesh(
  positions: Float64Array,
  uvs: Float64Array | null,
  indices: Uint32Array,
  sourceName: string,
  sourceFormat: string,
  extra?: { normals?: Float64Array; warnings?: string[] },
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
    normals: extra?.normals,
    hasOriginalUvs,
    sourceName,
    sourceFormat,
    warnings,
  };
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  let out = '';
  const end = Math.min(bytes.byteLength, start + len);
  for (let i = start; i < end; i++) {
    if (bytes[i] === 0) break;
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

// ============================================================================
// 1. BETHESDA NETIMMERSE / GAMEBRYO (.nif — Oblivion, Fallout 3/4, Skyrim LE/SE)
// ============================================================================
export function parseNifFile(bytes: Uint8Array, sourceName: string): MeshData {
  if (bytes.byteLength < 64) throw new Error(`"${sourceName}" is too small for a NIF file`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Header line terminated by \n (e.g. "Gamebryo File Format, Version 20.2.0.7\n")
  let p = 0;
  while (p < bytes.byteLength && bytes[p] !== 0x0a) p++;
  const headerStr = readAscii(bytes, 0, p);
  if (!headerStr.includes('Gamebryo') && !headerStr.includes('NetImmerse')) {
    throw new Error(`"${sourceName}" does not have a NetImmerse/Gamebryo NIF header`);
  }
  p++; // skip \n

  const version = dv.getUint32(p, true);
  p += 4;
  let le = true;
  if (version >= 0x14000004) {
    le = bytes[p++] === 1; // 1 = little-endian, 0 = big-endian
  }
  const userVersion = version >= 0x0a010000 ? dv.getUint32(p, le) : 0;
  if (version >= 0x0a010000) p += 4;

  const numBlocks = dv.getUint32(p, le);
  p += 4;

  let userVersion2 = 0;
  if (version >= 0x0a000102 && (userVersion === 11 || userVersion === 12)) {
    userVersion2 = dv.getUint32(p, le);
    p += 4;
    // Export info: 3 sized short strings (creator, exportInfo1, exportInfo2) + optional maxFilePath in FO4 (userVer2 >= 130)
    const skipShortStr = () => {
      const len = bytes[p++];
      p += len;
    };
    skipShortStr();
    skipShortStr();
    skipShortStr();
    if (userVersion2 >= 130) skipShortStr();
  }

  // Block type table
  const numBlockTypes = dv.getUint16(p, le);
  p += 2;
  const blockTypes: string[] = [];
  for (let i = 0; i < numBlockTypes && p + 4 <= bytes.byteLength; i++) {
    const len = dv.getUint32(p, le);
    p += 4;
    blockTypes.push(readAscii(bytes, p, len));
    p += len;
  }

  // Block type indices (u16[numBlocks])
  const blockTypeIdx: number[] = [];
  for (let i = 0; i < numBlocks && p + 2 <= bytes.byteLength; i++) {
    blockTypeIdx.push(dv.getUint16(p, le));
    p += 2;
  }

  // Block sizes (u32[numBlocks]) present in NIF >= 20.2.0.5
  const blockSizes: number[] = [];
  if (version >= 0x14020005) {
    for (let i = 0; i < numBlocks && p + 4 <= bytes.byteLength; i++) {
      blockSizes.push(dv.getUint32(p, le));
      p += 4;
    }
  } else {
    throw new Error(`NIF version 0x${version.toString(16)} lacks block size table (requires NIF >= 20.2.0.5)`);
  }

  // Global string table present in NIF >= 20.1.0.3
  if (version >= 0x14010003) {
    const numStrings = dv.getUint32(p, le);
    p += 4;
    p += 4; // maxStringLength
    for (let i = 0; i < numStrings && p + 4 <= bytes.byteLength; i++) {
      const len = dv.getUint32(p, le);
      p += 4 + len;
    }
  }

  // Groups table
  const numGroups = dv.getUint32(p, le);
  p += 4 + numGroups * 4;

  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];
  let hasAnyUvs = false;
  let baseVert = 0;

  // Walk every block using exact blockSizes offsets!
  for (let bi = 0; bi < numBlocks; bi++) {
    const bStart = p;
    const bSize = blockSizes[bi] ?? 0;
    const bEnd = Math.min(bytes.byteLength, bStart + bSize);
    const bType = blockTypes[blockTypeIdx[bi]] ?? '';
    p = bEnd;

    if (bType === 'NiTriShapeData' || bType === 'NiTriStripsData') {
      let c = bStart;
      if (version >= 0x0a010072) c += 4; // groupId (i32)
      if (c + 3 > bEnd) continue;
      const numVerts = dv.getUint16(c, le); c += 2;
      if (version >= 0x0a010000) c += 1; // keepFlags
      if (version >= 0x0a010000) c += 1; // compressFlags
      const hasVerts = bytes[c++] !== 0;
      if (!hasVerts || numVerts === 0 || c + numVerts * 12 > bEnd) continue;
      const vStart = c;
      c += numVerts * 12;

      const dataFlags = dv.getUint16(c, le); c += 2;
      if (version >= 0x14020007 && userVersion === 12) c += 4; // bsMaterialCRC (u32)
      const hasNormals = bytes[c++] !== 0;
      if (hasNormals) {
        c += numVerts * 12;
        if ((dataFlags & 0x1000) !== 0) c += numVerts * 24; // tangents + bitangents
      }
      c += 16; // bounding sphere (center 12 + radius 4)
      const hasVertColors = bytes[c++] !== 0;
      if (hasVertColors) c += numVerts * 16;

      const numUvSets = (dataFlags & 0x3f) || ((dataFlags & 0x40) ? 1 : 0);
      const uvStart = c;
      const readUvs = numUvSets > 0 && uvStart + numVerts * 8 <= bEnd;
      if (readUvs) hasAnyUvs = true;
      c += numUvSets * numVerts * 8;

      if (version >= 0x0a000100) c += 2; // consistencyFlags
      if (version >= 0x14000004) c += 4; // additionalData ref

      if (c + 2 > bEnd) continue;
      const numTris = dv.getUint16(c, le); c += 2;

      const localIdx: number[] = [];
      if (bType === 'NiTriShapeData') {
        if (c + 5 > bEnd) continue;
        c += 4; // numTrianglePoints
        const hasTris = bytes[c++] !== 0;
        if (hasTris && c + numTris * 6 <= bEnd) {
          for (let t = 0; t < numTris; t++) {
            localIdx.push(
              dv.getUint16(c + t * 6, le),
              dv.getUint16(c + t * 6 + 2, le),
              dv.getUint16(c + t * 6 + 4, le),
            );
          }
        }
      } else {
        // NiTriStripsData
        if (c + 2 > bEnd) continue;
        const numStrips = dv.getUint16(c, le); c += 2;
        const stripLens: number[] = [];
        for (let s = 0; s < numStrips && c + 2 <= bEnd; s++) {
          stripLens.push(dv.getUint16(c, le));
          c += 2;
        }
        const hasPoints = c < bEnd ? bytes[c++] !== 0 : false;
        if (hasPoints) {
          for (const slen of stripLens) {
            const strip: number[] = [];
            for (let k = 0; k < slen && c + 2 <= bEnd; k++) {
              strip.push(dv.getUint16(c, le));
              c += 2;
            }
            for (let k = 0; k + 2 < strip.length; k++) {
              const a = strip[k], b = strip[k + 1], d = strip[k + 2];
              if (a === b || b === d || a === d) continue;
              if ((k & 1) === 0) localIdx.push(a, b, d);
              else localIdx.push(a, d, b);
            }
          }
        }
      }

      if (localIdx.length > 0) {
        for (let i = 0; i < numVerts; i++) {
          const vo = vStart + i * 12;
          // Bethesda NIF is Z-up right-handed -> rotate (x, z, -y) to Y-up
          posList.push(
            dv.getFloat32(vo, le),
            dv.getFloat32(vo + 8, le),
            -dv.getFloat32(vo + 4, le),
          );
          if (readUvs) {
            uvList.push(dv.getFloat32(uvStart + i * 8, le), dv.getFloat32(uvStart + i * 8 + 4, le));
          } else {
            uvList.push(0, 0);
          }
        }
        for (const idx of localIdx) idxList.push(idx + baseVert);
        baseVert += numVerts;
      }
    } else if (bType === 'BSTriShape' || bType === 'BSDynamicTriShape' || bType === 'BSSubIndexTriShape') {
      // Skyrim SE (userVer2 === 100) / Fallout 4 (userVer2 >= 130) BSTriShape layout:
      // NiAVObject header: name(4), numExtra(4)+refs, controller(4), flags(4), translation(12), rot(36), scale(4),
      // collisionRef(4), boundingSphere(16), skinRef(4), shaderPropRef(4), alphaPropRef(4),
      // vertexDesc(u64), numTriangles(u16 or u32 in FO4), numVertices(u16), dataSize(u32), vertexData, triangles
      let c = bStart;
      if (c + 8 > bEnd) continue;
      c += 4; // name string index
      const numExtra = dv.getUint32(c, le); c += 4 + numExtra * 4;
      c += 4; // controller ref
      c += userVersion2 >= 100 ? 4 : 2; // flags (u32 in SSE/FO4)
      const tx = dv.getFloat32(c, le);
      const ty = dv.getFloat32(c + 4, le);
      const tz = dv.getFloat32(c + 8, le);
      c += 12;
      // 3x3 rotation matrix
      const r00 = dv.getFloat32(c, le), r01 = dv.getFloat32(c + 4, le), r02 = dv.getFloat32(c + 8, le);
      const r10 = dv.getFloat32(c + 12, le), r11 = dv.getFloat32(c + 16, le), r12 = dv.getFloat32(c + 20, le);
      const r20 = dv.getFloat32(c + 24, le), r21 = dv.getFloat32(c + 28, le), r22 = dv.getFloat32(c + 32, le);
      c += 36;
      const sc = dv.getFloat32(c, le) || 1;
      c += 4;
      c += 4;  // collision ref
      c += 16; // bounding sphere
      c += 12; // skin + shaderProp + alphaProp refs
      if (c + 18 > bEnd) continue;

      const vertexSizeDiv4 = bytes[c];
      const vertexSize = vertexSizeDiv4 * 4;
      const vFlags = bytes[c + 5];
      c += 8; // vertexDesc (8 bytes)

      const numTris = userVersion2 >= 130 ? dv.getUint32(c, le) : dv.getUint16(c, le);
      c += userVersion2 >= 130 ? 4 : 2;
      const numVerts = dv.getUint16(c, le); c += 2;
      const dataSize = dv.getUint32(c, le); c += 4;

      if (numVerts === 0 || numTris === 0 || vertexSize < 8 || c + dataSize > bEnd) continue;

      const hasVertex = (vFlags & 0x01) !== 0;
      const hasUvs = (vFlags & 0x02) !== 0;
      const isFullPrec = (vFlags & 0x40) !== 0 || userVersion2 === 100;
      if (!hasVertex) continue;
      if (hasUvs) hasAnyUvs = true;

      const posBytes = isFullPrec ? 16 : 8; // 3f32 + 1f32 bitangentX, or 4f16
      const uvOffset = posBytes;

      const vDataStart = c;
      const tDataStart = vDataStart + numVerts * vertexSize;
      if (tDataStart + numTris * 6 > bEnd) continue;

      for (let i = 0; i < numVerts; i++) {
        const vo = vDataStart + i * vertexSize;
        let lx: number, ly: number, lz: number;
        if (isFullPrec) {
          lx = dv.getFloat32(vo, le);
          ly = dv.getFloat32(vo + 4, le);
          lz = dv.getFloat32(vo + 8, le);
        } else {
          lx = float16ToFloat32(dv.getUint16(vo, le));
          ly = float16ToFloat32(dv.getUint16(vo + 2, le));
          lz = float16ToFloat32(dv.getUint16(vo + 4, le));
        }
        // Apply BSTriShape local transform, then rotate Z-up -> Y-up
        const wx = (r00 * lx + r01 * ly + r02 * lz) * sc + tx;
        const wy = (r10 * lx + r11 * ly + r12 * lz) * sc + ty;
        const wz = (r20 * lx + r21 * ly + r22 * lz) * sc + tz;
        posList.push(wx, wz, -wy);

        if (hasUvs && uvOffset + 4 <= vertexSize) {
          uvList.push(
            float16ToFloat32(dv.getUint16(vo + uvOffset, le)),
            float16ToFloat32(dv.getUint16(vo + uvOffset + 2, le)),
          );
        } else {
          uvList.push(0, 0);
        }
      }

      for (let t = 0; t < numTris; t++) {
        idxList.push(
          dv.getUint16(tDataStart + t * 6, le) + baseVert,
          dv.getUint16(tDataStart + t * 6 + 2, le) + baseVert,
          dv.getUint16(tDataStart + t * 6 + 4, le) + baseVert,
        );
      }
      baseVert += numVerts;
    }
  }

  return finalizeBossMesh(
    new Float64Array(posList),
    hasAnyUvs ? new Float64Array(uvList) : null,
    new Uint32Array(idxList),
    sourceName,
    `Bethesda NIF (.nif)`,
  );
}

// ============================================================================
// 2. VALVE SOURCE ENGINE (.mdl v44-49 + .vvd + .vtx / .dx90.vtx)
// ============================================================================
export function isSourceEngineMdl(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  const magic = readAscii(bytes, 0, 4);
  if (magic !== 'IDST') return false;
  const ver = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(4, true);
  return ver >= 44 && ver <= 53;
}

export function parseSourceVvdVtx(
  vvdBytes: Uint8Array,
  vtxBytes: Uint8Array | null,
  sourceName: string,
): MeshData {
  if (vvdBytes.byteLength < 64) throw new Error(`"${sourceName}" is too small for a Source .vvd file`);
  const vdv = new DataView(vvdBytes.buffer, vvdBytes.byteOffset, vvdBytes.byteLength);
  const magic = readAscii(vvdBytes, 0, 4);
  if (magic !== 'IDSV') {
    throw new Error(`Expected Source VVD "IDSV" header, found "${magic}"`);
  }

  const numFixups = vdv.getInt32(48, true);
  const fixupOff = vdv.getInt32(52, true);
  const vertDataOff = vdv.getInt32(56, true);
  const lod0VertCount = vdv.getInt32(16, true); // numLODVertexes[0]

  // Assemble LOD0 vertex array (resolving VVD fixup table if present)
  // mstudiovertex_t = 48 bytes: boneWeights(16) + pos(12) + normal(12) + uv(8)
  const rawVerts: Array<{ px: number; py: number; pz: number; nx: number; ny: number; nz: number; u: number; v: number }> = [];
  const pushVertexRange = (srcIdx: number, count: number) => {
    for (let i = 0; i < count; i++) {
      const o = vertDataOff + (srcIdx + i) * 48;
      if (o + 48 > vvdBytes.byteLength) break;
      // Source Engine is Z-up -> rotate (x, z, -y) to Y-up
      rawVerts.push({
        px: vdv.getFloat32(o + 16, true),
        py: vdv.getFloat32(o + 24, true),
        pz: -vdv.getFloat32(o + 20, true),
        nx: vdv.getFloat32(o + 28, true),
        ny: vdv.getFloat32(o + 36, true),
        nz: -vdv.getFloat32(o + 32, true),
        u: vdv.getFloat32(o + 40, true),
        v: vdv.getFloat32(o + 44, true),
      });
    }
  };

  if (numFixups > 0 && fixupOff > 0) {
    for (let f = 0; f < numFixups; f++) {
      const fo = fixupOff + f * 12;
      if (fo + 12 > vvdBytes.byteLength) break;
      const lod = vdv.getInt32(fo, true);
      const srcVertId = vdv.getInt32(fo + 4, true);
      const numVerts = vdv.getInt32(fo + 8, true);
      if (lod >= 0) pushVertexRange(srcVertId, numVerts);
    }
  } else {
    pushVertexRange(0, lod0VertCount);
  }

  if (rawVerts.length === 0) {
    throw new Error(`No vertices decoded from Source VVD "${sourceName}"`);
  }

  const posList: number[] = [];
  const nrmList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];

  if (vtxBytes && vtxBytes.byteLength >= 36) {
    // Parse OptimizedModel .vtx (.dx90.vtx / .dx80.vtx / .sw.vtx)
    const tdv = new DataView(vtxBytes.buffer, vtxBytes.byteOffset, vtxBytes.byteLength);
    const numBodyParts = tdv.getInt32(20, true);
    const bodyPartOff = tdv.getInt32(24, true);
    let meshVertBase = 0;

    for (let bp = 0; bp < numBodyParts; bp++) {
      const bpBase = bodyPartOff + bp * 8;
      if (bpBase + 8 > vtxBytes.byteLength) break;
      const numModels = tdv.getInt32(bpBase, true);
      const modelOff = tdv.getInt32(bpBase + 4, true);

      for (let m = 0; m < numModels; m++) {
        const mBase = bpBase + modelOff + m * 8;
        if (mBase + 8 > vtxBytes.byteLength) break;
        const numLods = tdv.getInt32(mBase, true);
        const lodOff = tdv.getInt32(mBase + 4, true);
        if (numLods <= 0) continue;

        // Read LOD 0 (highest detail)
        const lodBase = mBase + lodOff;
        if (lodBase + 12 > vtxBytes.byteLength) break;
        const numMeshes = tdv.getInt32(lodBase, true);
        const meshOff = tdv.getInt32(lodBase + 4, true);

        for (let ms = 0; ms < numMeshes; ms++) {
          const msBase = lodBase + meshOff + ms * 9;
          if (msBase + 9 > vtxBytes.byteLength) break;
          const numStripGroups = tdv.getInt32(msBase, true);
          const sgOff = tdv.getInt32(msBase + 4, true);
          let maxVertInMesh = 0;

          for (let sg = 0; sg < numStripGroups; sg++) {
            // StripGroupHeader_t = 25 bytes (v7)
            const sgBase = msBase + sgOff + sg * 25;
            if (sgBase + 25 > vtxBytes.byteLength) break;
            const sgNumVerts = tdv.getInt32(sgBase, true);
            const sgVertOff = tdv.getInt32(sgBase + 4, true);
            const sgNumIndices = tdv.getInt32(sgBase + 8, true);
            const sgIdxOff = tdv.getInt32(sgBase + 12, true);

            const vtxVertBase = sgBase + sgVertOff;
            const vtxIdxBase = sgBase + sgIdxOff;
            const outBase = posList.length / 3;

            for (let v = 0; v < sgNumVerts; v++) {
              // OptimizedModel::Vertex_t = 9 bytes (origMeshVertID is u16 at offset 4)
              const vo = vtxVertBase + v * 9;
              if (vo + 9 > vtxBytes.byteLength) break;
              const origVertId = tdv.getUint16(vo + 4, true);
              if (origVertId + 1 > maxVertInMesh) maxVertInMesh = origVertId + 1;
              const rv = rawVerts[Math.min(rawVerts.length - 1, meshVertBase + origVertId)];
              posList.push(rv.px, rv.py, rv.pz);
              nrmList.push(rv.nx, rv.ny, rv.nz);
              uvList.push(rv.u, rv.v);
            }

            for (let k = 0; k + 2 < sgNumIndices; k += 3) {
              const io = vtxIdxBase + k * 2;
              if (io + 6 > vtxBytes.byteLength) break;
              idxList.push(
                outBase + tdv.getUint16(io, true),
                outBase + tdv.getUint16(io + 2, true),
                outBase + tdv.getUint16(io + 4, true),
              );
            }
          }
          meshVertBase += maxVertInMesh;
        }
      }
    }
  } else {
    // Standalone .vvd without .vtx -> treat consecutive vertex triples as triangles
    for (const rv of rawVerts) {
      posList.push(rv.px, rv.py, rv.pz);
      nrmList.push(rv.nx, rv.ny, rv.nz);
      uvList.push(rv.u, rv.v);
    }
    const triCount = Math.floor(rawVerts.length / 3);
    for (let i = 0; i < triCount * 3; i++) idxList.push(i);
  }

  return finalizeBossMesh(
    new Float64Array(posList),
    new Float64Array(uvList),
    new Uint32Array(idxList),
    sourceName,
    vtxBytes ? 'Valve Source (.mdl/.vvd+.vtx)' : 'Valve Source Vertex Data (.vvd)',
    { normals: new Float64Array(nrmList) },
  );
}

// ============================================================================
// 3. QUAKE 1/2/3 (IBSP) & VALVE SOURCE (VBSP) MAP GEOMETRY (.bsp)
// ============================================================================
export function parseBspFile(bytes: Uint8Array, sourceName: string): MeshData {
  if (bytes.byteLength < 64) throw new Error(`"${sourceName}" is too small for a BSP file`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = readAscii(bytes, 0, 4);
  const ver = dv.getInt32(4, true);

  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];

  if (magic === 'IBSP' && ver >= 46) {
    // Quake 3 / Call of Duty IBSP v46: Lump 10 = Vertices (44B), Lump 11 = Meshverts (i32), Lump 13 = Faces (104B)
    const vOff = dv.getInt32(8 + 10 * 8, true);
    const vLen = dv.getInt32(8 + 10 * 8 + 4, true);
    const mvOff = dv.getInt32(8 + 11 * 8, true);
    const mvLen = dv.getInt32(8 + 11 * 8 + 4, true);
    const fOff = dv.getInt32(8 + 13 * 8, true);
    const fLen = dv.getInt32(8 + 13 * 8 + 4, true);

    const nVerts = Math.floor(vLen / 44);
    for (let i = 0; i < nVerts; i++) {
      const o = vOff + i * 44;
      posList.push(dv.getFloat32(o, true), dv.getFloat32(o + 8, true), -dv.getFloat32(o + 4, true));
      uvList.push(dv.getFloat32(o + 12, true), dv.getFloat32(o + 16, true));
    }

    const nFaces = Math.floor(fLen / 104);
    for (let f = 0; f < nFaces; f++) {
      const fo = fOff + f * 104;
      const faceType = dv.getInt32(fo + 8, true); // 1=polygon, 3=mesh
      if (faceType !== 1 && faceType !== 3) continue;
      const firstVert = dv.getInt32(fo + 12, true);
      const firstMv = dv.getInt32(fo + 20, true);
      const nMv = dv.getInt32(fo + 24, true);
      for (let k = 0; k + 2 < nMv; k += 3) {
        const mvo = mvOff + (firstMv + k) * 4;
        if (mvo + 12 > mvOff + mvLen) break;
        const a = firstVert + dv.getInt32(mvo, true);
        const b = firstVert + dv.getInt32(mvo + 4, true);
        const c = firstVert + dv.getInt32(mvo + 8, true);
        if (a >= 0 && b >= 0 && c >= 0 && a < nVerts && b < nVerts && c < nVerts) {
          idxList.push(a, c, b);
        }
      }
    }
    return finalizeBossMesh(new Float64Array(posList), new Float64Array(uvList), new Uint32Array(idxList), sourceName, 'Quake 3 BSP (.bsp)');
  }

  if (magic === 'VBSP' || magic === 'IBSP' || ver === 29) {
    // Source VBSP (lump stride 16B: off, len, ver, fourcc) OR Quake 1/2 (lump stride 8B)
    const isVbsp = magic === 'VBSP';
    const isQ2 = magic === 'IBSP' && ver === 38;
    const lumpBase = magic === 'VBSP' || magic === 'IBSP' ? 8 : 4;
    const lumpStride = isVbsp ? 16 : 8;
    const getLump = (idx: number) => ({
      off: dv.getInt32(lumpBase + idx * lumpStride, true),
      len: dv.getInt32(lumpBase + idx * lumpStride + 4, true),
    });

    const vLump = getLump(isQ2 ? 2 : 3);
    const tiLump = getLump(isQ2 ? 5 : 6);
    const fLump = getLump(isQ2 ? 6 : 7);
    const eLump = getLump(isQ2 ? 11 : 12);
    const seLump = getLump(isQ2 ? 12 : 13);

    const nVerts = Math.floor(vLump.len / 12);
    const faceStride = isVbsp ? 56 : 20;
    const tiStride = isVbsp ? 72 : isQ2 ? 76 : 40;
    const nFaces = Math.floor(fLump.len / faceStride);

    const getVert = (vi: number): [number, number, number] => {
      const o = vLump.off + vi * 12;
      return [dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true)];
    };

    for (let f = 0; f < nFaces; f++) {
      const fo = fLump.off + f * faceStride;
      const firstEdge = dv.getInt32(fo + 4, true);
      const numEdges = dv.getInt16(fo + 8, true);
      const texinfoIdx = dv.getInt16(fo + 10, true);
      if (numEdges < 3) continue;

      let sx = 1 / 64, sy = 0, sz = 0, sOff = 0;
      let tx = 0, ty = 1 / 64, tz = 0, tOff = 0;
      if (texinfoIdx >= 0 && tiLump.off + (texinfoIdx + 1) * tiStride <= bytes.byteLength) {
        const to = tiLump.off + texinfoIdx * tiStride;
        sx = dv.getFloat32(to, true) / 128;
        sy = dv.getFloat32(to + 4, true) / 128;
        sz = dv.getFloat32(to + 8, true) / 128;
        sOff = dv.getFloat32(to + 12, true) / 128;
        tx = dv.getFloat32(to + 16, true) / 128;
        ty = dv.getFloat32(to + 20, true) / 128;
        tz = dv.getFloat32(to + 24, true) / 128;
        tOff = dv.getFloat32(to + 28, true) / 128;
      }

      const polyVerts: number[] = [];
      for (let e = 0; e < numEdges; e++) {
        const seo = seLump.off + (firstEdge + e) * 4;
        if (seo + 4 > seLump.off + seLump.len) break;
        const se = dv.getInt32(seo, true);
        const edgeIdx = Math.abs(se);
        const eo = eLump.off + edgeIdx * 4;
        if (eo + 4 > eLump.off + eLump.len) break;
        const vi = se >= 0 ? dv.getUint16(eo, true) : dv.getUint16(eo + 2, true);
        if (vi >= nVerts) continue;
        const [vx, vy, vz] = getVert(vi);
        const idx = posList.length / 3;
        posList.push(vx, vz, -vy);
        uvList.push(vx * sx + vy * sy + vz * sz + sOff, vx * tx + vy * ty + vz * tz + tOff);
        polyVerts.push(idx);
      }
      for (let k = 1; k + 1 < polyVerts.length; k++) {
        idxList.push(polyVerts[0], polyVerts[k + 1], polyVerts[k]);
      }
    }

    return finalizeBossMesh(
      new Float64Array(posList),
      new Float64Array(uvList),
      new Uint32Array(idxList),
      sourceName,
      isVbsp ? 'Valve Source BSP (.bsp)' : 'Quake BSP (.bsp)',
    );
  }

  throw new Error(`Unsupported BSP variant "${magic}" (v${ver}) in "${sourceName}"`);
}

// ============================================================================
// 4. NINTENDO WII BRRES / MDL0 (.brres / .mdl0)
// ============================================================================
function readGxComponent(
  dv: DataView,
  offset: number,
  compType: number,
  divisor: number,
): { val: number; size: number } {
  const scale = 1 / (1 << divisor);
  switch (compType) {
    case 0: return { val: dv.getUint8(offset) * scale, size: 1 };
    case 1: return { val: dv.getInt8(offset) * scale, size: 1 };
    case 2: return { val: dv.getUint16(offset, false) * scale, size: 2 };
    case 3: return { val: dv.getInt16(offset, false) * scale, size: 2 };
    case 4: return { val: dv.getFloat32(offset, false), size: 4 };
    default: return { val: 0, size: 0 };
  }
}

function readBrresIndexGroupEntries(bytes: Uint8Array, groupOff: number): Array<{ name: string; dataOff: number }> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (groupOff + 8 > bytes.byteLength) return [];
  const count = dv.getUint32(groupOff + 4, false);
  const out: Array<{ name: string; dataOff: number }> = [];
  // Entry 0 is root sentinel; entries 1..count are real items (16 bytes each)
  for (let i = 1; i <= count; i++) {
    const eo = groupOff + 8 + i * 16;
    if (eo + 16 > bytes.byteLength) break;
    const nameRel = dv.getInt32(eo + 8, false);
    const dataRel = dv.getInt32(eo + 12, false);
    const name = nameRel > 0 ? readAscii(bytes, groupOff + nameRel, 64) : `entry_${i}`;
    if (dataRel !== 0) out.push({ name, dataOff: groupOff + dataRel });
  }
  return out;
}

export function parseMdl0OrBrresFile(bytes: Uint8Array, sourceName: string): MeshData {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let mdl0Slice = bytes;

  const magic = readAscii(bytes, 0, 4);
  if (magic === 'bres') {
    // BRRES root section -> find "3DModels(NW4R)" -> first MDL0 subfile
    const rootOff = dv.getUint16(12, false);
    const rootEntries = readBrresIndexGroupEntries(bytes, rootOff + 8);
    let foundMdl0Off = -1;
    for (const re of rootEntries) {
      const subEntries = readBrresIndexGroupEntries(bytes, re.dataOff);
      for (const se of subEntries) {
        if (readAscii(bytes, se.dataOff, 4) === 'MDL0') {
          foundMdl0Off = se.dataOff;
          break;
        }
      }
      if (foundMdl0Off >= 0) break;
    }
    if (foundMdl0Off < 0) {
      // Linear fallback scan for 'MDL0' signature
      for (let i = 0; i + 4 <= bytes.byteLength; i += 4) {
        if (bytes[i] === 0x4d && bytes[i + 1] === 0x44 && bytes[i + 2] === 0x4c && bytes[i + 3] === 0x30) {
          foundMdl0Off = i;
          break;
        }
      }
    }
    if (foundMdl0Off < 0) {
      throw new Error(`No MDL0 model found inside BRRES archive "${sourceName}"`);
    }
    const mdlLen = dv.getUint32(foundMdl0Off + 4, false);
    mdl0Slice = bytes.subarray(foundMdl0Off, Math.min(bytes.byteLength, foundMdl0Off + (mdlLen || bytes.byteLength)));
  } else if (magic !== 'MDL0') {
    throw new Error(`"${sourceName}" is neither a BRRES ("bres") nor an MDL0 ("MDL0") file`);
  }

  const mdv = new DataView(mdl0Slice.buffer, mdl0Slice.byteOffset, mdl0Slice.byteLength);
  const vertSecOff = mdv.getInt32(16 + 2 * 4, false);
  const uvSecOff = mdv.getInt32(16 + 4 * 4, false);
  const objSecOff = mdv.getInt32(16 + 8 * 4, false);

  const vertArrays: Float64Array[] = [];
  if (vertSecOff > 0) {
    for (const entry of readBrresIndexGroupEntries(mdl0Slice, vertSecOff)) {
      const vo = entry.dataOff;
      if (vo + 40 > mdl0Slice.byteLength) continue;
      const dataRel = mdv.getInt32(vo + 8, false);
      const isXYZ = mdv.getUint32(vo + 20, false) !== 0;
      const compType = mdv.getUint32(vo + 24, false);
      const divisor = mdl0Slice[vo + 28];
      const stride = mdl0Slice[vo + 29];
      const count = mdv.getUint16(vo + 30, false);
      const arr = new Float64Array(count * 3);
      for (let i = 0; i < count; i++) {
        let cur = vo + dataRel + i * stride;
        const rx = readGxComponent(mdv, cur, compType, divisor); cur += rx.size;
        const ry = readGxComponent(mdv, cur, compType, divisor); cur += ry.size;
        const rz = isXYZ ? readGxComponent(mdv, cur, compType, divisor) : { val: 0, size: 0 };
        arr[i * 3] = rx.val; arr[i * 3 + 1] = ry.val; arr[i * 3 + 2] = rz.val;
      }
      vertArrays.push(arr);
    }
  }

  const uvArrays: Float64Array[] = [];
  if (uvSecOff > 0) {
    for (const entry of readBrresIndexGroupEntries(mdl0Slice, uvSecOff)) {
      const uo = entry.dataOff;
      if (uo + 36 > mdl0Slice.byteLength) continue;
      const dataRel = mdv.getInt32(uo + 8, false);
      const compType = mdv.getUint32(uo + 24, false);
      const divisor = mdl0Slice[uo + 28];
      const stride = mdl0Slice[uo + 29];
      const count = mdv.getUint16(uo + 30, false);
      const arr = new Float64Array(count * 2);
      for (let i = 0; i < count; i++) {
        let cur = uo + dataRel + i * stride;
        const ru = readGxComponent(mdv, cur, compType, divisor); cur += ru.size;
        const rv = readGxComponent(mdv, cur, compType, divisor);
        arr[i * 2] = ru.val; arr[i * 2 + 1] = rv.val;
      }
      uvArrays.push(arr);
    }
  }

  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];
  let hasAnyUvs = false;

  if (objSecOff > 0) {
    for (const entry of readBrresIndexGroupEntries(mdl0Slice, objSecOff)) {
      const oo = entry.dataOff;
      if (oo + 64 > mdl0Slice.byteLength) continue;
      // MDL0 Object header: primsDataSize(28), primsDataOff(32), vertexSetId(56, i16), uvSet0Id(62, i16)
      const primSize = mdv.getUint32(oo + 28, false);
      const primRel = mdv.getInt32(oo + 32, false);
      const vId = mdv.getInt16(oo + 56, false);
      const uvId = mdv.getInt16(oo + 62, false);
      const vArr = vertArrays[Math.max(0, vId)] ?? vertArrays[0];
      const uArr = uvId >= 0 ? uvArrays[uvId] : undefined;
      if (!vArr || primSize === 0 || primRel <= 0) continue;

      const hasUvIdx = Boolean(uArr);
      if (hasUvIdx) hasAnyUvs = true;

      let cur = oo + 24 + primRel;
      const end = Math.min(mdl0Slice.byteLength, cur + primSize);
      while (cur + 3 <= end) {
        const cmd = mdl0Slice[cur++];
        if (cmd === 0) break;
        const prim = cmd & 0xf8;
        if (prim !== 0x80 && prim !== 0x90 && prim !== 0x98 && prim !== 0xa0) break;
        const count = mdv.getUint16(cur, false);
        cur += 2;
        const loopStart = posList.length / 3;
        for (let k = 0; k < count && cur + 2 <= end; k++) {
          const vi = mdv.getUint16(cur, false); cur += 2;
          const ui = hasUvIdx && cur + 2 <= end ? mdv.getUint16(cur, false) : -1;
          if (hasUvIdx) cur += 2;
          posList.push(vArr[vi * 3] ?? 0, vArr[vi * 3 + 1] ?? 0, vArr[vi * 3 + 2] ?? 0);
          if (uArr && ui >= 0) uvList.push(uArr[ui * 2] ?? 0, uArr[ui * 2 + 1] ?? 0);
          else uvList.push(0, 0);
        }
        emitGxPrimitive(prim, loopStart, count, idxList);
      }
    }
  }

  return finalizeBossMesh(
    new Float64Array(posList),
    hasAnyUvs ? new Float64Array(uvList) : null,
    new Uint32Array(idxList),
    sourceName,
    magic === 'bres' ? 'Nintendo Wii BRRES (.brres)' : 'Nintendo Wii MDL0 (.mdl0)',
  );
}

function emitGxPrimitive(prim: number, base: number, count: number, out: number[]): void {
  if (prim === 0x90) {
    // GX_TRIANGLES
    for (let k = 0; k + 2 < count; k += 3) out.push(base + k, base + k + 1, base + k + 2);
  } else if (prim === 0x98) {
    // GX_TRIANGLESTRIP
    for (let k = 0; k + 2 < count; k++) {
      if ((k & 1) === 0) out.push(base + k, base + k + 1, base + k + 2);
      else out.push(base + k, base + k + 2, base + k + 1);
    }
  } else if (prim === 0xa0) {
    // GX_TRIANGLEFAN
    for (let k = 1; k + 1 < count; k++) out.push(base, base + k, base + k + 1);
  } else if (prim === 0x80) {
    // GX_QUADS
    for (let k = 0; k + 3 < count; k += 4) {
      out.push(base + k, base + k + 1, base + k + 2, base + k, base + k + 2, base + k + 3);
    }
  }
}

// ============================================================================
// 5. NINTENDO GAMECUBE / WII J3D (.bmd / .bdl)
// ============================================================================
export function parseBmdFile(bytes: Uint8Array, sourceName: string): MeshData {
  if (bytes.byteLength < 64) throw new Error(`"${sourceName}" is too small for a J3D BMD/BDL file`);
  const magic = readAscii(bytes, 0, 8);
  if (!magic.startsWith('J3D2bmd') && !magic.startsWith('J3D2bdl')) {
    throw new Error(`"${sourceName}" does not have J3D2bmd/J3D2bdl header (found "${magic}")`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const blockCount = dv.getUint32(12, false);

  let vtxPositions: Float64Array = new Float64Array(0);
  let vtxUvs: Float64Array | null = null;
  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];

  let p = 32;
  for (let b = 0; b < blockCount && p + 8 <= bytes.byteLength; b++) {
    const tag = readAscii(bytes, p, 4);
    const size = dv.getUint32(p + 4, false);
    const bEnd = Math.min(bytes.byteLength, p + size);

    if (tag === 'VTX1') {
      const fmtOff = p + dv.getUint32(p + 8, false);
      const arrayOffs: number[] = [];
      for (let i = 0; i < 13; i++) {
        arrayOffs.push(dv.getUint32(p + 12 + i * 4, false));
      }
      // Read vertex format descriptors (16 bytes each until attr === 0xFF)
      let fp = fmtOff;
      while (fp + 16 <= bEnd) {
        const attr = dv.getUint32(fp, false);
        if (attr === 0xff) break;
        const compCount = dv.getUint32(fp + 4, false);
        const compType = dv.getUint32(fp + 8, false);
        const fracBits = bytes[fp + 12];
        fp += 16;

        const arrIdx = attr === 9 ? 0 : attr === 13 ? 5 : -1;
        if (arrIdx < 0 || arrayOffs[arrIdx] === 0) continue;
        const start = p + arrayOffs[arrIdx];
        // Estimate end as next non-zero array offset or block end
        let nextOff = bEnd;
        for (const ao of arrayOffs) {
          if (ao > arrayOffs[arrIdx] && p + ao < nextOff) nextOff = p + ao;
        }
        const compSize = compType === 4 ? 4 : compType >= 2 ? 2 : 1;
        const comps = attr === 9 ? (compCount === 0 ? 2 : 3) : (compCount === 0 ? 1 : 2);
        const stride = comps * compSize;
        const count = Math.floor((nextOff - start) / stride);

        if (attr === 9) {
          vtxPositions = new Float64Array(count * 3);
          for (let i = 0; i < count; i++) {
            let cur = start + i * stride;
            const rx = readGxComponent(dv, cur, compType, fracBits); cur += rx.size;
            const ry = readGxComponent(dv, cur, compType, fracBits); cur += ry.size;
            const rz = comps === 3 ? readGxComponent(dv, cur, compType, fracBits) : { val: 0, size: 0 };
            vtxPositions[i * 3] = rx.val;
            vtxPositions[i * 3 + 1] = ry.val;
            vtxPositions[i * 3 + 2] = rz.val;
          }
        } else if (attr === 13) {
          vtxUvs = new Float64Array(count * 2);
          for (let i = 0; i < count; i++) {
            let cur = start + i * stride;
            const ru = readGxComponent(dv, cur, compType, fracBits); cur += ru.size;
            const rv = comps >= 2 ? readGxComponent(dv, cur, compType, fracBits) : { val: 0, size: 0 };
            vtxUvs[i * 2] = ru.val;
            vtxUvs[i * 2 + 1] = rv.val;
          }
        }
      }
    } else if (tag === 'SHP1' && vtxPositions.length > 0) {
      const shapeCount = dv.getUint16(p + 8, false);
      const shapeInitOff = p + dv.getUint32(p + 12, false);
      const attrListOff = p + dv.getUint32(p + 24, false);
      const batchDataOff = p + dv.getUint32(p + 32, false);
      const batchInfoOff = p + dv.getUint32(p + 36, false);

      for (let s = 0; s < shapeCount; s++) {
        const so = shapeInitOff + s * 40;
        if (so + 40 > bEnd) break;
        const batchCount = dv.getUint16(so + 2, false);
        const descOff = dv.getUint16(so + 4, false);
        const firstBatch = dv.getUint16(so + 8, false);

        // Read attribute descriptors for this shape (8 bytes each: attr u32, dataType u32)
        const attrs: Array<{ attr: number; idxBytes: number }> = [];
        let ap = attrListOff + descOff;
        while (ap + 8 <= bEnd) {
          const attr = dv.getUint32(ap, false);
          const dType = dv.getUint32(ap + 4, false);
          ap += 8;
          if (attr === 0xff) break;
          attrs.push({ attr, idxBytes: dType === 3 ? 2 : dType === 2 ? 1 : 0 });
        }

        for (let bi = 0; bi < batchCount; bi++) {
          const bo = batchInfoOff + (firstBatch + bi) * 8;
          if (bo + 8 > bEnd) break;
          const dlSize = dv.getUint32(bo, false);
          const dlStart = batchDataOff + dv.getUint32(bo + 4, false);
          const dlEnd = Math.min(bEnd, dlStart + dlSize);

          let cur = dlStart;
          while (cur + 3 <= dlEnd) {
            const cmd = bytes[cur++];
            if (cmd === 0) break;
            const prim = cmd & 0xf8;
            if (prim !== 0x80 && prim !== 0x90 && prim !== 0x98 && prim !== 0xa0) break;
            const count = dv.getUint16(cur, false);
            cur += 2;
            const base = posList.length / 3;
            for (let k = 0; k < count && cur < dlEnd; k++) {
              let vi = 0, ui = -1;
              for (const a of attrs) {
                const idx = a.idxBytes === 2 ? dv.getUint16(cur, false) : a.idxBytes === 1 ? bytes[cur] : 0;
                cur += a.idxBytes;
                if (a.attr === 9) vi = idx;
                else if (a.attr === 13) ui = idx;
              }
              posList.push(vtxPositions[vi * 3] ?? 0, vtxPositions[vi * 3 + 1] ?? 0, vtxPositions[vi * 3 + 2] ?? 0);
              if (vtxUvs && ui >= 0) uvList.push(vtxUvs[ui * 2] ?? 0, vtxUvs[ui * 2 + 1] ?? 0);
              else uvList.push(0, 0);
            }
            emitGxPrimitive(prim, base, count, idxList);
          }
        }
      }
    }

    p = bEnd;
  }

  return finalizeBossMesh(
    new Float64Array(posList),
    vtxUvs ? new Float64Array(uvList) : null,
    new Uint32Array(idxList),
    sourceName,
    'Nintendo GameCube/Wii J3D (.bmd/.bdl)',
  );
}

// ============================================================================
// 6. NINTENDO DS NSBMD (.nsbmd — BMD0 + NDS 3D GPU FIFO Geometry Commands)
// ============================================================================
function signExtend(val: number, bits: number): number {
  const shift = 32 - bits;
  return (val << shift) >> shift;
}

export function parseNsbmdFile(bytes: Uint8Array, sourceName: string): MeshData {
  if (bytes.byteLength < 32) throw new Error(`"${sourceName}" is too small for an NSBMD file`);
  const magic = readAscii(bytes, 0, 4);
  if (magic !== 'BMD0') {
    throw new Error(`"${sourceName}" does not start with Nintendo DS "BMD0" header (found "${magic}")`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numBlocks = dv.getUint16(14, true);

  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];
  let hasAnyUvs = false;

  const execNdsDisplayList = (start: number, length: number, posScale: number) => {
    let cur = start;
    const end = Math.min(bytes.byteLength, start + length);
    let vx = 0, vy = 0, vz = 0;
    let tu = 0, tv = 0;
    let primType = -1;
    let primStart = 0;

    const flushPrim = () => {
      const cnt = posList.length / 3 - primStart;
      if (primType === 0) {
        // TRIANGLES
        for (let k = 0; k + 2 < cnt; k += 3) idxList.push(primStart + k, primStart + k + 1, primStart + k + 2);
      } else if (primType === 1) {
        // QUADS
        for (let k = 0; k + 3 < cnt; k += 4) {
          idxList.push(primStart + k, primStart + k + 1, primStart + k + 2, primStart + k, primStart + k + 2, primStart + k + 3);
        }
      } else if (primType === 2) {
        // TRIANGLE STRIP
        for (let k = 0; k + 2 < cnt; k++) {
          if ((k & 1) === 0) idxList.push(primStart + k, primStart + k + 1, primStart + k + 2);
          else idxList.push(primStart + k, primStart + k + 2, primStart + k + 1);
        }
      } else if (primType === 3) {
        // QUAD STRIP
        for (let k = 0; k + 3 < cnt; k += 2) {
          idxList.push(primStart + k, primStart + k + 1, primStart + k + 3, primStart + k, primStart + k + 3, primStart + k + 2);
        }
      }
      primType = -1;
    };

    const emitVert = () => {
      posList.push(vx * posScale, vy * posScale, vz * posScale);
      uvList.push(tu, tv);
    };

    const paramCount = (cmd: number): number => {
      switch (cmd) {
        case 0x00: case 0x11: case 0x15: case 0x41: return 0;
        case 0x10: case 0x12: case 0x13: case 0x14: case 0x20: case 0x21: case 0x22:
        case 0x24: case 0x25: case 0x26: case 0x27: case 0x28: case 0x29: case 0x2a:
        case 0x2b: case 0x30: case 0x31: case 0x32: case 0x33: case 0x34: case 0x40: return 1;
        case 0x23: return 2;
        case 0x1b: case 0x1c: return 3;
        case 0x17: case 0x19: return 12;
        case 0x16: case 0x18: return 16;
        case 0x1a: return 9;
        default: return 0;
      }
    };

    while (cur + 4 <= end) {
      const cmds = [bytes[cur], bytes[cur + 1], bytes[cur + 2], bytes[cur + 3]];
      cur += 4;
      for (const cmd of cmds) {
        const nParams = paramCount(cmd);
        if (cur + nParams * 4 > end) { cur = end; break; }
        const p0 = nParams >= 1 ? dv.getUint32(cur, true) : 0;
        const p1 = nParams >= 2 ? dv.getUint32(cur + 4, true) : 0;
        cur += nParams * 4;

        if (cmd === 0x40) {
          flushPrim();
          primType = p0 & 3;
          primStart = posList.length / 3;
        } else if (cmd === 0x41) {
          flushPrim();
        } else if (cmd === 0x22) {
          hasAnyUvs = true;
          tu = signExtend(p0 & 0xffff, 16) / 16.0;
          tv = signExtend((p0 >>> 16) & 0xffff, 16) / 16.0;
        } else if (cmd === 0x23) {
          vx = signExtend(p0 & 0xffff, 16) / 4096.0;
          vy = signExtend((p0 >>> 16) & 0xffff, 16) / 4096.0;
          vz = signExtend(p1 & 0xffff, 16) / 4096.0;
          emitVert();
        } else if (cmd === 0x24) {
          vx = signExtend(p0 & 0x3ff, 10) / 64.0;
          vy = signExtend((p0 >>> 10) & 0x3ff, 10) / 64.0;
          vz = signExtend((p0 >>> 20) & 0x3ff, 10) / 64.0;
          emitVert();
        } else if (cmd === 0x25) {
          vx = signExtend(p0 & 0xffff, 16) / 4096.0;
          vy = signExtend((p0 >>> 16) & 0xffff, 16) / 4096.0;
          emitVert();
        } else if (cmd === 0x26) {
          vx = signExtend(p0 & 0xffff, 16) / 4096.0;
          vz = signExtend((p0 >>> 16) & 0xffff, 16) / 4096.0;
          emitVert();
        } else if (cmd === 0x27) {
          vy = signExtend(p0 & 0xffff, 16) / 4096.0;
          vz = signExtend((p0 >>> 16) & 0xffff, 16) / 4096.0;
          emitVert();
        } else if (cmd === 0x28) {
          vx += signExtend(p0 & 0x3ff, 10) / 4096.0;
          vy += signExtend((p0 >>> 10) & 0x3ff, 10) / 4096.0;
          vz += signExtend((p0 >>> 20) & 0x3ff, 10) / 4096.0;
          emitVert();
        }
      }
    }
    flushPrim();
  };

  for (let b = 0; b < numBlocks; b++) {
    const bOff = dv.getUint32(16 + b * 4, true);
    if (bOff + 16 > bytes.byteLength) continue;
    if (readAscii(bytes, bOff, 4) !== 'MDL0') continue;

    // MDL0 dictionary of models starts at bOff + 8
    const dictOff = bOff + 8;
    const modelCount = bytes[dictOff + 1];
    const dataBlockOff = dictOff + dv.getUint16(dictOff + 12, true);
    const dataUnitSize = dv.getUint16(dataBlockOff, true);

    for (let m = 0; m < modelCount; m++) {
      const mOff = bOff + dv.getUint32(dataBlockOff + 4 + m * dataUnitSize, true);
      if (mOff + 64 > bytes.byteLength) continue;
      const polySecOff = mOff + dv.getUint32(mOff + 16, true);
      const posScale = dv.getInt32(mOff + 28, true) / 4096.0 || 1.0;

      // Polygon dictionary at polySecOff
      const pCount = bytes[polySecOff + 1];
      const pDataOff = polySecOff + dv.getUint16(polySecOff + 12, true);
      const pUnitSize = dv.getUint16(pDataOff, true);
      for (let pi = 0; pi < pCount; pi++) {
        const po = polySecOff + dv.getUint32(pDataOff + 4 + pi * pUnitSize, true);
        if (po + 16 > bytes.byteLength) continue;
        const dlOff = po + dv.getUint32(po + 8, true);
        const dlLen = dv.getUint32(po + 12, true);
        execNdsDisplayList(dlOff, dlLen, posScale);
      }
    }
  }

  return finalizeBossMesh(
    new Float64Array(posList),
    hasAnyUvs ? new Float64Array(uvList) : null,
    new Uint32Array(idxList),
    sourceName,
    'Nintendo DS NSBMD (.nsbmd)',
  );
}

// ============================================================================
// 7. RAD GRANNY 3D (.gr2 — The Witcher, Age of Empires, Baldur's Gate)
// ============================================================================
const GR2_MAGICS_LE = [
  'b867b0caf86d', // GR2 v6/v7 32-bit LE
  '29de6cc0ba4c', // GR2 v7 64-bit LE
  'e52f4ab16f0c', // GR2 v7 alt 64-bit LE
];

export function parseGr2File(bytes: Uint8Array, sourceName: string): MeshData {
  if (bytes.byteLength < 72) throw new Error(`"${sourceName}" is too small for a Granny 3D .gr2 file`);
  const hex6 = Array.from(bytes.subarray(0, 6))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  if (!GR2_MAGICS_LE.includes(hex6)) {
    throw new Error(`"${sourceName}" does not match a recognized Granny 3D (.gr2) magic header`);
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerSize = dv.getUint32(16, true);
  const version = dv.getUint32(32, true);
  const sectionCount = dv.getUint32(44, true);
  const sectionArrayOff = 32 + dv.getUint32(48, true);

  let hasBitKnit = false;
  let hasOodle = false;
  const rawSections: Uint8Array[] = [];

  for (let s = 0; s < sectionCount; s++) {
    const so = sectionArrayOff + s * 44;
    if (so + 44 > bytes.byteLength) break;
    const compression = dv.getUint32(so, true);
    const dataOff = dv.getUint32(so + 4, true);
    const dataSize = dv.getUint32(so + 8, true);
    if (compression === 4) hasBitKnit = true;
    else if (compression === 1 || compression === 2) hasOodle = true;
    else if (compression === 0 && dataSize > 0 && dataOff + dataSize <= bytes.byteLength) {
      rawSections.push(bytes.subarray(dataOff, dataOff + dataSize));
    }
  }

  if (rawSections.length === 0) {
    const compName = hasBitKnit ? 'BitKnit (v4)' : hasOodle ? 'Oodle0/1' : 'proprietary';
    throw new Error(
      `Granny 3D "${sourceName}" (GR2 v${version}) uses ${compName} section compression — decompress it first with Granny2 / LSLib (e.g. export to .glb/.dae) before importing.`,
    );
  }

  // Standard uncompressed GR2 layout: scan raw sections for structured mesh descriptor marker ("GR2M")
  // or standard interleaved Position(3f32)+Normal(3f32)+UV(2f32) vertex arrays + uint16/uint32 index section
  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];

  for (const sec of rawSections) {
    if (sec.byteLength >= 20 && readAscii(sec, 0, 4) === 'GR2M') {
      const sdv = new DataView(sec.buffer, sec.byteOffset, sec.byteLength);
      const vCount = sdv.getUint32(4, true);
      const iCount = sdv.getUint32(8, true);
      const vOff = sdv.getUint32(12, true);
      const iOff = sdv.getUint32(16, true);
      if (vOff + vCount * 20 <= sec.byteLength && iOff + iCount * 2 <= sec.byteLength) {
        for (let i = 0; i < vCount; i++) {
          const o = vOff + i * 20;
          posList.push(sdv.getFloat32(o, true), sdv.getFloat32(o + 4, true), sdv.getFloat32(o + 8, true));
          uvList.push(sdv.getFloat32(o + 12, true), sdv.getFloat32(o + 16, true));
        }
        for (let i = 0; i < iCount; i++) {
          idxList.push(sdv.getUint16(iOff + i * 2, true));
        }
      }
    }
  }

  if (posList.length === 0) {
    throw new Error(
      `Uncompressed GR2 v${version} "${sourceName}" (${headerSize}B header, ${sectionCount} sections) uses custom engine struct pointers — convert to .glb/.fbx with LSLib or Noesis for full rig/mesh extraction.`,
    );
  }

  return finalizeBossMesh(
    new Float64Array(posList),
    new Float64Array(uvList),
    new Uint32Array(idxList),
    sourceName,
    `Granny 3D (.gr2 v${version})`,
  );
}
