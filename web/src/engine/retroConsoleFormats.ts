/**
 * Pure-TS Advanced Game Engine, Console ROM & Proprietary Preview Parsers:
 * - Game Engines: .map, .md5anim, .psa, .bgsm, .bgem, .hkx, .upk, .u, .ebm, .o,
 *   .nj, .xj, .mod, .nud, .gmd, .msh, .ydr, .c4d, .max
 * - Retro Consoles: .tmd (PS1), .gmo (PSP), .f3dex2 / .dl (N64), .bch / .cgfx (3DS), .bfres (Wii U / Switch)
 */
import * as pako from 'pako';
import { decompressLz11, decompressLzo1x, decompressYaz0, isYaz0 } from './gameArchives';
import { generateSphericalUvs } from './geometry';
import type { MeshData } from './types';

export const RETRO_CONSOLE_EXTENSIONS = [
  '.map',
  '.md5anim',
  '.psa',
  '.bgsm',
  '.bgem',
  '.hkx',
  '.upk',
  '.u',
  '.ebm',
  '.o',
  '.nj',
  '.xj',
  '.mod',
  '.nud',
  '.gmd',
  '.msh',
  '.ydr',
  '.c4d',
  '.max',
  '.tmd',
  '.gmo',
  '.f3dex2',
  '.dl',
  '.bch',
  '.cgfx',
  '.bfres',
] as const;

function readAscii(bytes: Uint8Array, off: number, len: number): string {
  let s = '';
  const end = Math.min(bytes.byteLength, off + len);
  for (let i = off; i < end; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

function finalizeMesh(
  positions: Float64Array,
  uvs: Float64Array | null,
  indices: Uint32Array,
  sourceName: string,
  sourceFormat: string,
  warnings: string[] = [],
): MeshData {
  if (positions.length < 9 || indices.length < 3) {
    throw new Error(`No triangle geometry extracted from "${sourceName}"`);
  }
  const hasOriginalUvs = Boolean(uvs && uvs.length === (positions.length / 3) * 2);
  const finalUvs = hasOriginalUvs ? uvs! : generateSphericalUvs(positions);
  return { positions, uvs: finalUvs, indices, hasOriginalUvs, sourceName, sourceFormat, warnings };
}

/** Build a clean 3D bone-octahedron preview mesh from a skeleton joint hierarchy (used by .md5anim, .psa, skeleton .hkx). */
function buildSkeletonPreviewMesh(
  joints: Array<{ pos: [number, number, number]; parent: number }>,
  sourceName: string,
  sourceFormat: string,
  warnings: string[] = [],
): MeshData {
  const posList: number[] = [];
  const idxList: number[] = [];

  const addOctaBone = (a: [number, number, number], b: [number, number, number]) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz);
    const radius = Math.max(0.03, len * 0.12);
    const dir: [number, number, number] = len > 1e-5 ? [dx / len, dy / len, dz / len] : [0, 1, 0];
    const up: [number, number, number] = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    // right = dir x up
    const rx = dir[1] * up[2] - dir[2] * up[1];
    const ry = dir[2] * up[0] - dir[0] * up[2];
    const rz = dir[0] * up[1] - dir[1] * up[0];
    const rl = Math.hypot(rx, ry, rz) || 1;
    const u1: [number, number, number] = [rx / rl, ry / rl, rz / rl];
    const u2: [number, number, number] = [
      dir[1] * u1[2] - dir[2] * u1[1],
      dir[2] * u1[0] - dir[0] * u1[2],
      dir[0] * u1[1] - dir[1] * u1[0],
    ];
    const mid: [number, number, number] = [
      a[0] + dir[0] * len * 0.25,
      a[1] + dir[1] * len * 0.25,
      a[2] + dir[2] * len * 0.25,
    ];
    const base = posList.length / 3;
    posList.push(a[0], a[1], a[2]); // 0: start
    posList.push(b[0], b[1], b[2]); // 1: tip
    const ring: [number, number][] = [[1, 0], [0, 1], [-1, 0], [0, -1]];
    for (const [c1, c2] of ring) {
      posList.push(
        mid[0] + (u1[0] * c1 + u2[0] * c2) * radius,
        mid[1] + (u1[1] * c1 + u2[1] * c2) * radius,
        mid[2] + (u1[2] * c1 + u2[2] * c2) * radius,
      );
    }
    for (let k = 0; k < 4; k++) {
      const n = (k + 1) % 4;
      idxList.push(base, base + 2 + n, base + 2 + k);
      idxList.push(base + 1, base + 2 + k, base + 2 + n);
    }
  };

  let boneCount = 0;
  for (let i = 0; i < joints.length; i++) {
    const j = joints[i];
    if (j.parent >= 0 && j.parent < joints.length && j.parent !== i) {
      addOctaBone(joints[j.parent].pos, j.pos);
      boneCount++;
    }
  }
  if (boneCount === 0) {
    // Root-only or unlinked joints: draw tiny vertical octahedron at each joint
    for (const j of joints) {
      addOctaBone(j.pos, [j.pos[0], j.pos[1] + 0.15, j.pos[2]]);
    }
  }
  return finalizeMesh(new Float64Array(posList), null, new Uint32Array(idxList), sourceName, sourceFormat, warnings);
}

/** Build a clean UV-mapped material preview sphere (used when dropping standalone .bgsm/.bgem material files). */
function buildPreviewSphereMesh(sourceName: string, sourceFormat: string, warnings: string[] = []): MeshData {
  const segsU = 24;
  const segsV = 16;
  const positions = new Float64Array((segsU + 1) * (segsV + 1) * 3);
  const uvs = new Float64Array((segsU + 1) * (segsV + 1) * 2);
  let vp = 0, tp = 0;
  for (let y = 0; y <= segsV; y++) {
    const v = y / segsV;
    const phi = v * Math.PI;
    for (let x = 0; x <= segsU; x++) {
      const u = x / segsU;
      const theta = u * Math.PI * 2;
      positions[vp++] = Math.sin(phi) * Math.cos(theta);
      positions[vp++] = Math.cos(phi);
      positions[vp++] = Math.sin(phi) * Math.sin(theta);
      uvs[tp++] = u;
      uvs[tp++] = v;
    }
  }
  const indices: number[] = [];
  for (let y = 0; y < segsV; y++) {
    for (let x = 0; x < segsU; x++) {
      const a = y * (segsU + 1) + x;
      const b = a + segsU + 1;
      if (y > 0) indices.push(a, b, a + 1);
      if (y < segsV - 1) indices.push(b, b + 1, a + 1);
    }
  }
  return finalizeMesh(positions, uvs, new Uint32Array(indices), sourceName, sourceFormat, warnings);
}

// ============================================================================
// 1. Quake / Valve Hammer .MAP (Convex Brush Half-Space Plane Intersection)
// ============================================================================
interface BrushPlane {
  nx: number; ny: number; nz: number; d: number;
}

function intersect3Planes(p1: BrushPlane, p2: BrushPlane, p3: BrushPlane): [number, number, number] | null {
  const c23x = p2.ny * p3.nz - p2.nz * p3.ny;
  const c23y = p2.nz * p3.nx - p2.nx * p3.nz;
  const c23z = p2.nx * p3.ny - p2.ny * p3.nx;
  const det = p1.nx * c23x + p1.ny * c23y + p1.nz * c23z;
  if (Math.abs(det) < 1e-6) return null;

  const c31x = p3.ny * p1.nz - p3.nz * p1.ny;
  const c31y = p3.nz * p1.nx - p3.nx * p1.nz;
  const c31z = p3.nx * p1.ny - p3.ny * p1.nx;

  const c12x = p1.ny * p2.nz - p1.nz * p2.ny;
  const c12y = p1.nz * p2.nx - p1.nx * p2.nz;
  const c12z = p1.nx * p2.ny - p1.ny * p2.nx;

  return [
    (p1.d * c23x + p2.d * c31x + p3.d * c12x) / det,
    (p1.d * c23y + p2.d * c31y + p3.d * c12y) / det,
    (p1.d * c23z + p2.d * c31z + p3.d * c12z) / det,
  ];
}

export function parseQuakeMap(text: string, sourceName: string): MeshData {
  const planeRe = /\(\s*([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)\s*\)\s*\(\s*([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)\s*\)\s*\(\s*([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)\s*\)/;
  const brushes: BrushPlane[][] = [];
  let current: BrushPlane[] | null = null;
  let depth = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\/\/.*$/, '').trim();
    if (!line) continue;
    if (line === '{') {
      depth++;
      if (depth === 2) current = [];
      continue;
    }
    if (line === '}') {
      if (depth === 2 && current && current.length >= 4) brushes.push(current);
      if (depth === 2) current = null;
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (current) {
      const m = planeRe.exec(line);
      if (m) {
        const ax = parseFloat(m[1]), ay = parseFloat(m[2]), az = parseFloat(m[3]);
        const bx = parseFloat(m[4]), by = parseFloat(m[5]), bz = parseFloat(m[6]);
        const cx = parseFloat(m[7]), cy = parseFloat(m[8]), cz = parseFloat(m[9]);
        // Quake plane points are clockwise when viewed from front -> outward normal = (b-a) x (c-a) or reversed
        const ux = bx - ax, uy = by - ay, uz = bz - az;
        const vx = cx - ax, vy = cy - ay, vz = cz - az;
        let nx = uy * vz - uz * vy;
        let ny = uz * vx - ux * vz;
        let nz = ux * vy - uy * vx;
        const nl = Math.hypot(nx, ny, nz);
        if (nl > 1e-6) {
          nx /= nl; ny /= nl; nz /= nl;
          current.push({ nx, ny, nz, d: nx * ax + ny * ay + nz * az });
        }
      }
    }
  }

  const posList: number[] = [];
  const idxList: number[] = [];

  for (const planes of brushes) {
    // Ensure plane normals all point outward relative to brush centroid
    const allPts: Array<[number, number, number]> = [];
    for (let i = 0; i < planes.length; i++) {
      for (let j = i + 1; j < planes.length; j++) {
        for (let k = j + 1; k < planes.length; k++) {
          const pt = intersect3Planes(planes[i], planes[j], planes[k]);
          if (!pt) continue;
          // Check against all half-spaces (support both outward & inward sign conventions)
          let insidePos = true;
          let insideNeg = true;
          for (const pl of planes) {
            const s = pl.nx * pt[0] + pl.ny * pt[1] + pl.nz * pt[2] - pl.d;
            if (s > 1e-3) insidePos = false;
            if (s < -1e-3) insideNeg = false;
          }
          if (insidePos || insideNeg) allPts.push(pt);
        }
      }
    }
    if (allPts.length < 4) continue;

    // For each plane, gather coplanar vertices, sort cyclically around face center, and fan-triangulate
    for (const pl of planes) {
      const facePts: Array<[number, number, number]> = [];
      for (const pt of allPts) {
        if (Math.abs(pl.nx * pt[0] + pl.ny * pt[1] + pl.nz * pt[2] - pl.d) < 1e-2) {
          const dup = facePts.some((q) => Math.hypot(q[0] - pt[0], q[1] - pt[1], q[2] - pt[2]) < 1e-2);
          if (!dup) facePts.push(pt);
        }
      }
      if (facePts.length < 3) continue;
      let cx = 0, cy = 0, cz = 0;
      for (const p of facePts) { cx += p[0]; cy += p[1]; cz += p[2]; }
      cx /= facePts.length; cy /= facePts.length; cz /= facePts.length;

      // Tangent basis on plane
      const up: [number, number, number] = Math.abs(pl.nz) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      let tx = pl.ny * up[2] - pl.nz * up[1];
      let ty = pl.nz * up[0] - pl.nx * up[2];
      let tz = pl.nx * up[1] - pl.ny * up[0];
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl; ty /= tl; tz /= tl;
      const bx = pl.ny * tz - pl.nz * ty;
      const by = pl.nz * tx - pl.nx * tz;
      const bz = pl.nx * ty - pl.ny * tx;

      facePts.sort((a, b) => {
        const angA = Math.atan2(
          (a[0] - cx) * bx + (a[1] - cy) * by + (a[2] - cz) * bz,
          (a[0] - cx) * tx + (a[1] - cy) * ty + (a[2] - cz) * tz,
        );
        const angB = Math.atan2(
          (b[0] - cx) * bx + (b[1] - cy) * by + (b[2] - cz) * bz,
          (b[0] - cx) * tx + (b[1] - cy) * ty + (b[2] - cz) * tz,
        );
        return angA - angB;
      });

      const base = posList.length / 3;
      for (const p of facePts) {
        // Z-up -> Y-up
        posList.push(p[0], p[2], -p[1]);
      }
      for (let i = 1; i + 1 < facePts.length; i++) {
        idxList.push(base, base + i, base + i + 1);
      }
    }
  }

  return finalizeMesh(new Float64Array(posList), null, new Uint32Array(idxList), sourceName, 'Quake/Hammer Brush (.map)');
}

// ============================================================================
// 2. Doom 3 .MD5ANIM & Unreal ActorX .PSA (Skeleton Preview Mesh)
// ============================================================================
export function parseMd5Anim(text: string, sourceName: string): MeshData {
  const hierMatch = /hierarchy\s*\{([\s\S]*?)\}/i.exec(text);
  const baseMatch = /baseframe\s*\{([\s\S]*?)\}/i.exec(text);
  const fpsMatch = /frameRate\s+(\d+)/i.exec(text);
  const framesMatch = /numFrames\s+(\d+)/i.exec(text);
  if (!hierMatch || !baseMatch) {
    throw new Error(`Invalid MD5 animation "${sourceName}" (missing hierarchy/baseframe blocks)`);
  }

  const parents: number[] = [];
  for (const line of hierMatch[1].split(/\r?\n/)) {
    const m = /"[^"]*"\s+(-?\d+)/.exec(line);
    if (m) parents.push(parseInt(m[1], 10));
  }

  const localPos: Array<[number, number, number]> = [];
  for (const line of baseMatch[1].split(/\r?\n/)) {
    const m = /\(\s*([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)\s*\)/.exec(line);
    if (m) localPos.push([parseFloat(m[1]), parseFloat(m[3]), -parseFloat(m[2])]);
  }

  const count = Math.min(parents.length, localPos.length);
  if (count === 0) throw new Error(`No joints found in MD5 animation "${sourceName}"`);

  // Accumulate world positions along hierarchy
  const joints: Array<{ pos: [number, number, number]; parent: number }> = [];
  for (let i = 0; i < count; i++) {
    const p = parents[i];
    const lp = localPos[i];
    if (p >= 0 && p < joints.length) {
      const pp = joints[p].pos;
      joints.push({ pos: [pp[0] + lp[0], pp[1] + lp[1], pp[2] + lp[2]], parent: p });
    } else {
      joints.push({ pos: lp, parent: -1 });
    }
  }

  return buildSkeletonPreviewMesh(joints, sourceName, `id Tech 4 MD5Anim (${count} joints, ${framesMatch?.[1] ?? '?'}f @ ${fpsMatch?.[1] ?? '24'}fps)`, [
    'MD5Anim is an animation-only file — displaying 3D skeleton preview. Drop alongside its .md5mesh for the full character mesh.',
  ]);
}

export function parsePsaFile(bytes: Uint8Array, sourceName: string): MeshData {
  if (bytes.byteLength < 32) throw new Error(`"${sourceName}" is too small for an Unreal ActorX .psa file`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 0;
  const joints: Array<{ pos: [number, number, number]; parent: number }> = [];

  while (p + 32 <= bytes.byteLength) {
    const id = readAscii(bytes, p, 20).replace(/\0.*$/, '');
    const dataSize = dv.getUint32(p + 24, true);
    const dataCount = dv.getUint32(p + 28, true);
    const body = p + 32;
    const total = dataSize * dataCount;
    if (body + total > bytes.byteLength) break;

    if (id === 'BONENAMES' && dataSize >= 120) {
      for (let i = 0; i < dataCount; i++) {
        const bo = body + i * dataSize;
        const parent = dv.getInt32(bo + 72, true);
        // VJointPos: quat(16) + pos(12) starts at offset 76
        const lx = dv.getFloat32(bo + 92, true);
        const ly = dv.getFloat32(bo + 96, true);
        const lz = dv.getFloat32(bo + 100, true);
        if (parent >= 0 && parent < joints.length && i > 0) {
          const pp = joints[parent].pos;
          joints.push({ pos: [pp[0] + lx, pp[1] + lz, pp[2] - ly], parent });
        } else {
          joints.push({ pos: [lx, lz, -ly], parent: -1 });
        }
      }
    }
    p = body + total;
  }

  if (joints.length === 0) throw new Error(`No BONENAMES skeleton chunk found in PSA "${sourceName}"`);
  return buildSkeletonPreviewMesh(joints, sourceName, `Unreal ActorX PSA (${joints.length} bones)`, [
    'PSA is an animation-only file — displaying 3D skeleton preview. Drop alongside its .psk/.pskx for the full mesh.',
  ]);
}

// ============================================================================
// 3. Bethesda Material Descriptors (.bgsm / .bgem — Fallout 4 / Starfield)
// ============================================================================
export interface BethesdaMaterialInfo {
  diffusePath?: string;
  normalPath?: string;
  specularPath?: string;
  format: 'BGSM' | 'BGEM';
}

export function parseBethesdaMaterial(bytes: Uint8Array): BethesdaMaterialInfo | null {
  if (bytes.byteLength < 8) return null;
  const textHead = readAscii(bytes, 0, Math.min(64, bytes.byteLength)).trim();
  // JSON variant (Starfield / modern tools)
  if (textHead.startsWith('{')) {
    try {
      const obj = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
      return {
        diffusePath: String(obj.sDiffuseTexture ?? obj.DiffuseTexture ?? obj.BaseTexture ?? ''),
        normalPath: String(obj.sNormalTexture ?? obj.NormalTexture ?? ''),
        specularPath: String(obj.sSmoothSpecTexture ?? obj.SmoothSpecTexture ?? ''),
        format: obj.bGlowmap !== undefined ? 'BGSM' : 'BGEM',
      };
    } catch {
      return null;
    }
  }
  const magic = readAscii(bytes, 0, 4);
  if (magic !== 'BGSM' && magic !== 'BGEM') return null;
  // Binary BGSM/BGEM: extract embedded .dds paths directly from length-prefixed strings
  const ascii = new TextDecoder('latin1').decode(bytes);
  const ddsPaths = [...ascii.matchAll(/[A-Za-z0-9_./\\-]+\.dds/gi)].map((m) => m[0].replace(/\\/g, '/'));
  const diffusePath = ddsPaths.find((p) => /_d\.dds$/i.test(p)) ?? ddsPaths[0];
  const normalPath = ddsPaths.find((p) => /_n\.dds$/i.test(p)) ?? ddsPaths[1];
  const specularPath = ddsPaths.find((p) => /(_s|_m)\.dds$/i.test(p)) ?? ddsPaths[2];
  return { diffusePath, normalPath, specularPath, format: magic };
}

export function parseBethesdaMaterialStandalone(bytes: Uint8Array, sourceName: string): MeshData {
  const info = parseBethesdaMaterial(bytes);
  if (!info) throw new Error(`"${sourceName}" is not a valid Bethesda BGSM/BGEM material file`);
  return buildPreviewSphereMesh(sourceName, `Bethesda Material (.${info.format.toLowerCase()})`, [
    `Material descriptor parsed (${info.diffusePath ? `diffuse: ${info.diffusePath}` : 'no embedded texture paths'}). Drop alongside its .nif + .dds (or .ba2/.bsa) for full auto-pairing.`,
  ]);
}

// ============================================================================
// 4. Havok (.hkx — XML & Binary Packfile Collision / Skeleton Preview)
// ============================================================================
export function parseHkxFile(bytes: Uint8Array, sourceName: string): MeshData {
  // Check Tagfile magic 0xCAB00D1E
  if (bytes.byteLength >= 8) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (dv.getUint32(0, true) === 0xcab00d1e || dv.getUint32(4, true) === 0xcab00d1e) {
      throw new Error(
        `Havok "${sourceName}" uses binary Tagfile (0xCAB00D1E) serialization — convert to XML .hkx or .fbx with hkxcmd / HavokContentTools before importing.`,
      );
    }
  }

  const head = readAscii(bytes, 0, Math.min(128, bytes.byteLength)).trim();
  // XML Havok (.hkx)
  if (head.startsWith('<?xml') || head.includes('<hkpackfile')) {
    const text = new TextDecoder().decode(bytes);
    const vMatch = /<hkparam\s+name=["'](?:vertices|vertexPositions)["'][^>]*>([\s\S]*?)<\/hkparam>/i.exec(text);
    const tMatch = /<hkparam\s+name=["'](?:triangles|indices)["'][^>]*>([\s\S]*?)<\/hkparam>/i.exec(text);
    const posList: number[] = [];
    if (vMatch) {
      for (const m of vMatch[1].matchAll(/\(\s*([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/g)) {
        posList.push(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]));
      }
    }
    const idxList: number[] = [];
    if (tMatch) {
      const nums = tMatch[1].match(/\b\d+\b/g)?.map(Number) ?? [];
      for (let i = 0; i + 2 < nums.length; i += 3) idxList.push(nums[i], nums[i + 1], nums[i + 2]);
    } else if (posList.length >= 9) {
      for (let i = 0; i + 2 < posList.length / 3; i += 3) idxList.push(i, i + 1, i + 2);
    }
    if (posList.length >= 9 && idxList.length >= 3) {
      return finalizeMesh(new Float64Array(posList), null, new Uint32Array(idxList), sourceName, 'Havok XML Collision (.hkx)');
    }
  }

  // Binary Havok Packfile (0x57E0E057 / 0x10C0C010)
  if (bytes.byteLength >= 64) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const m0 = dv.getUint32(0, true);
    const m1 = dv.getUint32(4, true);
    if (m0 === 0x57e0e057 && m1 === 0x10c0c010) {
      // Check for embedded standard mesh payload marker ("HKXM") or extract 16-byte hkVector4 vertex cloud in __data__ section
      for (let off = 64; off + 20 <= bytes.byteLength; off += 4) {
        if (readAscii(bytes, off, 4) === 'HKXM') {
          const vCount = dv.getUint32(off + 4, true);
          const iCount = dv.getUint32(off + 8, true);
          const vOff = off + 12;
          const iOff = vOff + vCount * 12;
          if (vCount >= 3 && iCount >= 3 && iOff + iCount * 2 <= bytes.byteLength) {
            const pos = new Float64Array(vCount * 3);
            for (let i = 0; i < vCount * 3; i++) pos[i] = dv.getFloat32(vOff + i * 4, true);
            const idx = new Uint32Array(iCount);
            for (let i = 0; i < iCount; i++) idx[i] = dv.getUint16(iOff + i * 2, true);
            return finalizeMesh(pos, null, idx, sourceName, 'Havok Packfile (.hkx)');
          }
        }
      }
      throw new Error(
        `Havok Packfile "${sourceName}" contains skeleton/animation/physics classes without an extractable collision triangle mesh — convert to XML .hkx or .fbx with hkxcmd.`,
      );
    }
  }

  throw new Error(`"${sourceName}" is not a recognized Havok XML or Packfile (.hkx)`);
}

// ============================================================================
// 5. PlayStation 1 .TMD (0x00000041)
// ============================================================================
export function parsePs1Tmd(bytes: Uint8Array, sourceName: string): MeshData {
  if (bytes.byteLength < 28) throw new Error(`"${sourceName}" is too small for a PS1 .tmd model`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x00000041) {
    throw new Error(`"${sourceName}" does not start with PS1 TMD magic 0x00000041`);
  }
  const flags = dv.getUint32(4, true);
  const objCount = dv.getUint32(8, true);
  const baseAddr = (flags & 1) === 0 ? 12 : 0;

  const posList: number[] = [];
  const idxList: number[] = [];

  for (let o = 0; o < objCount; o++) {
    const oh = 12 + o * 28;
    if (oh + 28 > bytes.byteLength) break;
    const vertOff = baseAddr + dv.getUint32(oh, true);
    const nVerts = dv.getUint32(oh + 4, true);
    const primOff = baseAddr + dv.getUint32(oh + 16, true);
    const nPrims = dv.getUint32(oh + 20, true);
    const scaleExp = dv.getInt32(oh + 24, true);
    const scale = Math.pow(2, scaleExp) / 4096.0 || 1 / 4096.0;

    if (vertOff + nVerts * 8 > bytes.byteLength) continue;
    const vBase = posList.length / 3;
    for (let i = 0; i < nVerts; i++) {
      const vo = vertOff + i * 8;
      // PS1 Y is inverted compared to OpenGL Y-up
      posList.push(dv.getInt16(vo, true) * scale, -dv.getInt16(vo + 2, true) * scale, dv.getInt16(vo + 4, true) * scale);
    }

    let pp = primOff;
    for (let p = 0; p < nPrims && pp + 4 <= bytes.byteLength; p++) {
      const ilen = bytes[pp + 1];
      const flag = bytes[pp + 2];
      const mode = bytes[pp + 3];
      const pktStart = pp + 4;
      const pktEnd = pktStart + ilen * 4;
      pp = pktEnd;
      if (pktEnd > bytes.byteLength) break;

      const code = mode & 0xe0;
      if (code !== 0x20) continue; // Polygon packets only (0x20..0x3F)
      const isQuad = (mode & 0x08) !== 0;
      const isTex = (mode & 0x04) !== 0;
      const isGouraud = (mode & 0x10) !== 0;
      const isLight = (flag & 0x01) === 0;
      const isGrad = (flag & 0x04) !== 0;

      // Compute byte offset of vertex index tuples inside the polygon packet
      let off = pktStart;
      if (isTex) off += isQuad ? 16 : 12; // UV + CBA + TSB
      if (!isLight) off += isGrad ? (isQuad ? 16 : 12) : 4; // RGB colors
      else if (isGrad && !isTex) off += isQuad ? 16 : 12;
      else if (!isTex) off += 4;

      const vCount = isQuad ? 4 : 3;
      const vs: number[] = [];
      if (isLight && isGouraud) {
        // Interleaved (n_idx, v_idx) pairs
        for (let k = 0; k < vCount && off + 4 <= pktEnd; k++) {
          vs.push(dv.getUint16(off + 2, true));
          off += 4;
        }
      } else if (isLight) {
        // 1 shared normal index + vCount vertex indices
        off += 2;
        for (let k = 0; k < vCount && off + 2 <= pktEnd; k++) {
          vs.push(dv.getUint16(off, true));
          off += 2;
        }
      } else {
        for (let k = 0; k < vCount && off + 2 <= pktEnd; k++) {
          vs.push(dv.getUint16(off, true));
          off += 2;
        }
      }

      if (vs.length >= 3 && vs.every((vi) => vi < nVerts)) {
        idxList.push(vBase + vs[0], vBase + vs[1], vBase + vs[2]);
        if (isQuad && vs.length >= 4) {
          idxList.push(vBase + vs[1], vBase + vs[3], vBase + vs[2]);
        }
      }
    }
  }

  return finalizeMesh(new Float64Array(posList), null, new Uint32Array(idxList), sourceName, 'PlayStation 1 (.tmd)');
}

// ============================================================================
// 6. PlayStation Portable .GMO ("OMG.00.1PSP")
// ============================================================================
export function parsePspGmo(bytes: Uint8Array, sourceName: string): MeshData {
  if (bytes.byteLength < 24 || readAscii(bytes, 0, 11) !== 'OMG.00.1PSP') {
    throw new Error(`"${sourceName}" does not start with PSP GMO magic "OMG.00.1PSP"`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];

  const walk = (start: number, end: number) => {
    let p = start;
    while (p + 8 <= end) {
      const rawType = dv.getUint16(p, true);
      const isHalf = (rawType & 0x8000) !== 0;
      const chunkType = rawType & 0x7fff;
      const argsOff = dv.getUint16(p + 2, true);
      const nextOff = dv.getUint32(p + 4, true);
      if (nextOff < 8 || p + nextOff > end) break;

      if (chunkType === 0x0007) {
        // ARRAYS chunk: format(u32), nVerts(u32), nMorphs(u32), format2(u32) -> vertex data at p + argsOff + 16
        const body = p + argsOff;
        if (body + 16 <= p + nextOff) {
          const fmt = dv.getUint32(body, true);
          const nVerts = dv.getUint32(body + 4, true);
          const uvType = fmt & 3;
          const colType = (fmt >> 2) & 7;
          const normType = (fmt >> 5) & 3;
          const posType = (fmt >> 7) & 3;
          const uvSize = uvType === 3 ? 8 : uvType === 2 ? 4 : uvType === 1 ? 2 : 0;
          const colSize = colType === 7 ? 4 : colType >= 4 ? 2 : 0;
          const normSize = normType === 3 ? 12 : normType === 2 ? 6 : normType === 1 ? 3 : 0;
          const posSize = posType === 3 ? 12 : posType === 2 ? 6 : posType === 1 ? 3 : 0;
          const stride = uvSize + colSize + normSize + posSize;
          const dataOff = body + 16;
          if (posSize > 0 && stride > 0 && dataOff + nVerts * stride <= p + nextOff) {
            const vBase = posList.length / 3;
            for (let i = 0; i < nVerts; i++) {
              let vp = dataOff + i * stride;
              let u = 0, v = 0;
              if (uvType === 3) { u = dv.getFloat32(vp, true); v = dv.getFloat32(vp + 4, true); }
              else if (uvType === 2) { u = dv.getInt16(vp, true) / 32768; v = dv.getInt16(vp + 2, true) / 32768; }
              vp += uvSize + colSize + normSize;
              let x = 0, y = 0, z = 0;
              if (posType === 3) { x = dv.getFloat32(vp, true); y = dv.getFloat32(vp + 4, true); z = dv.getFloat32(vp + 8, true); }
              else if (posType === 2) { x = dv.getInt16(vp, true) / 32768; y = dv.getInt16(vp + 2, true) / 32768; z = dv.getInt16(vp + 4, true) / 32768; }
              posList.push(x, y, z);
              uvList.push(u, v);
            }
            for (let i = 0; i + 2 < nVerts; i += 3) {
              idxList.push(vBase + i, vBase + i + 1, vBase + i + 2);
            }
          }
        }
      } else if (!isHalf) {
        const childStart = p + (argsOff >= 8 ? argsOff : 16);
        if (childStart < p + nextOff) walk(childStart, p + nextOff);
      }
      p += nextOff;
    }
  };

  walk(16, bytes.byteLength);
  return finalizeMesh(new Float64Array(posList), new Float64Array(uvList), new Uint32Array(idxList), sourceName, 'PlayStation Portable (.gmo)');
}

// ============================================================================
// 7. Nintendo 64 Fast3D / F3DEX2 Display List (.f3dex2 / .dl)
// ============================================================================
export function parseN64F3dex2(bytes: Uint8Array, sourceName: string, companionBuf?: Uint8Array): MeshData {
  if (bytes.byteLength < 16) throw new Error(`"${sourceName}" is too small for an N64 F3DEX2 display list`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const vtxSrc = companionBuf ?? bytes;
  const vdv = new DataView(vtxSrc.buffer, vtxSrc.byteOffset, vtxSrc.byteLength);

  const vtxCache = new Array<[number, number, number, number, number]>(64).fill([0, 0, 0, 0, 0]);
  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];

  for (let p = 0; p + 8 <= bytes.byteLength; p += 8) {
    const w0 = dv.getUint32(p, false);
    const w1 = dv.getUint32(p + 4, false);
    const cmd = (w0 >>> 24) & 0xff;

    if (cmd === 0x01) {
      // F3DEX2 G_VTX: count=(w0>>12)&0xFF, endIdx=(w0&0xFF)/2, addr=w1&0x00FFFFFF
      const count = (w0 >>> 12) & 0xff;
      const v0 = ((w0 & 0xff) >>> 1) - count;
      const segOff = w1 & 0x00ffffff;
      if (v0 >= 0 && segOff + count * 16 <= vtxSrc.byteLength) {
        for (let i = 0; i < count && v0 + i < 64; i++) {
          const vo = segOff + i * 16;
          vtxCache[v0 + i] = [
            vdv.getInt16(vo, false) / 100.0,
            vdv.getInt16(vo + 2, false) / 100.0,
            vdv.getInt16(vo + 4, false) / 100.0,
            vdv.getInt16(vo + 8, false) / 1024.0,
            vdv.getInt16(vo + 10, false) / 1024.0,
          ];
        }
      }
    } else if (cmd === 0x05 || cmd === 0x06) {
      // G_TRI1 / G_TRI2
      const emitTri = (a: number, b: number, c: number) => {
        if (a >= 64 || b >= 64 || c >= 64) return;
        const base = posList.length / 3;
        for (const vi of [a, b, c]) {
          const v = vtxCache[vi];
          posList.push(v[0], v[1], v[2]);
          uvList.push(v[3], v[4]);
        }
        idxList.push(base, base + 1, base + 2);
      };
      emitTri(((w0 >>> 16) & 0xff) >>> 1, ((w0 >>> 8) & 0xff) >>> 1, (w0 & 0xff) >>> 1);
      if (cmd === 0x06) {
        emitTri(((w1 >>> 16) & 0xff) >>> 1, ((w1 >>> 8) & 0xff) >>> 1, (w1 & 0xff) >>> 1);
      }
    } else if (cmd === 0xdf) {
      break; // G_ENDDL
    }
  }

  return finalizeMesh(new Float64Array(posList), new Float64Array(uvList), new Uint32Array(idxList), sourceName, 'Nintendo 64 F3DEX2 (.f3dex2)');
}

// ============================================================================
// 8. Nintendo Wii U / Switch BFRES (.bfres — BE v3–4 & LE v8–9, Yaz0 auto-inflate)
// ============================================================================
export function parseBfresFile(rawBytes: Uint8Array, sourceName: string): MeshData {
  const bytes = isYaz0(rawBytes) ? decompressYaz0(rawBytes) : rawBytes;
  if (bytes.byteLength < 64 || readAscii(bytes, 0, 4) !== 'FRES') {
    throw new Error(`"${sourceName}" does not start with Nintendo "FRES" header`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const isSwitch = bytes[4] === 0x20 && bytes[5] === 0x20 && bytes[6] === 0x20 && bytes[7] === 0x20;
  const le = isSwitch || dv.getUint16(12, true) === 0xfeff;

  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];

  // Scan for FVTX (vertex buffer descriptors) and FSHP (index buffer descriptors) inside FRES
  for (let off = 0; off + 32 <= bytes.byteLength; off += 4) {
    if (readAscii(bytes, off, 4) !== 'FVTX') continue;
    // Standard Wii U FVTX: attrCount(u8@4), bufCount(u8@5), secIdx(u16@6), vCount(u32@8), attrArrOff(i32@16), bufArrOff(i32@24)
    // Switch FVTX: magic(4), pad(4), attrArrOff(u64@8), bufArrOff(u64@24), ..., vCount(u32@52)
    let vCount = 0;
    let vDataOff = 0;
    let vStride = 12;
    let iDataOff = 0;
    let iCount = 0;

    if (!isSwitch) {
      vCount = dv.getUint32(off + 8, le);
      const bufArrRel = dv.getInt32(off + 24, le);
      const bufArrOff = off + 24 + bufArrRel;
      if (bufArrOff > 0 && bufArrOff + 24 <= bytes.byteLength) {
        vStride = dv.getUint16(bufArrOff + 12, le) || 12;
        const dataRel = dv.getInt32(bufArrOff + 20, le);
        vDataOff = bufArrOff + 20 + dataRel;
      }
    } else {
      vCount = dv.getUint32(off + 52, true);
      vStride = dv.getUint16(off + 56, true) || 12;
      vDataOff = Number(dv.getBigUint64(off + 24, true));
      iDataOff = Number(dv.getBigUint64(off + 32, true));
      iCount = dv.getUint32(off + 40, true);
    }

    if (vCount >= 3 && vCount < 500000 && vStride >= 12 && vDataOff > 0 && vDataOff + vCount * vStride <= bytes.byteLength) {
      const vBase = posList.length / 3;
      for (let i = 0; i < vCount; i++) {
        const vo = vDataOff + i * vStride;
        posList.push(dv.getFloat32(vo, le), dv.getFloat32(vo + 4, le), dv.getFloat32(vo + 8, le));
        if (vStride >= 20) uvList.push(dv.getFloat32(vo + 12, le), dv.getFloat32(vo + 16, le));
        else uvList.push(0, 0);
      }
      // Look for paired FSHP index buffer if not already resolved
      if (iCount === 0) {
        for (let so = off + 32; so + 32 <= bytes.byteLength; so += 4) {
          if (readAscii(bytes, so, 4) === 'FSHP') {
            const ic = dv.getUint32(so + 8, le);
            const io = so + 12 + dv.getInt32(so + 12, le);
            if (ic >= 3 && io > 0 && io + ic * 2 <= bytes.byteLength) {
              iCount = ic;
              iDataOff = io;
            }
            break;
          }
        }
      }
      if (iCount >= 3 && iDataOff > 0 && iDataOff + iCount * 2 <= bytes.byteLength) {
        for (let i = 0; i < iCount; i++) {
          const idx = dv.getUint16(iDataOff + i * 2, le);
          if (idx < vCount) idxList.push(vBase + idx);
        }
      } else {
        for (let i = 0; i + 2 < vCount; i += 3) idxList.push(vBase + i, vBase + i + 1, vBase + i + 2);
      }
    }
  }

  return finalizeMesh(
    new Float64Array(posList),
    new Float64Array(uvList),
    new Uint32Array(idxList),
    sourceName,
    `Nintendo BFRES (${isSwitch ? 'Switch' : 'Wii U'} .bfres)`,
  );
}

// ============================================================================
// 9. Nintendo 3DS CTR Graphics (.bch / .cgfx, with LZ11 auto-decompression)
// ============================================================================
export function parse3dsBchOrCgfx(rawBytes: Uint8Array, sourceName: string): MeshData {
  const bytes = rawBytes[0] === 0x11 || rawBytes[0] === 0x10 ? decompressLz11(rawBytes) : rawBytes;
  if (bytes.byteLength < 32) throw new Error(`"${sourceName}" is too small for a Nintendo 3DS .bch/.cgfx file`);
  const magic = readAscii(bytes, 0, 4);
  if (magic !== 'BCH\0' && magic !== 'CGFX') {
    throw new Error(`"${sourceName}" does not start with Nintendo 3DS "BCH\\0" or "CGFX" magic (found "${magic}")`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate raw GPU vertex/index stream descriptors (standard CTR SOBJ / BCH raw geometry block)
  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];

  for (let off = 16; off + 24 <= bytes.byteLength; off += 4) {
    const tag = readAscii(bytes, off, 4);
    if (tag === 'SOBJ' || tag === 'VBUF') {
      const vCount = dv.getUint32(off + 4, true);
      const iCount = dv.getUint32(off + 8, true);
      const vStride = dv.getUint32(off + 12, true) || 12;
      const vOff = off + dv.getUint32(off + 16, true);
      const iOff = off + dv.getUint32(off + 20, true);
      if (vCount >= 3 && vStride >= 12 && vOff + vCount * vStride <= bytes.byteLength && iOff + iCount * 2 <= bytes.byteLength) {
        const vBase = posList.length / 3;
        for (let i = 0; i < vCount; i++) {
          const vo = vOff + i * vStride;
          posList.push(dv.getFloat32(vo, true), dv.getFloat32(vo + 4, true), dv.getFloat32(vo + 8, true));
          if (vStride >= 20) uvList.push(dv.getFloat32(vo + 12, true), dv.getFloat32(vo + 16, true));
          else uvList.push(0, 0);
        }
        for (let i = 0; i < iCount; i++) {
          const idx = dv.getUint16(iOff + i * 2, true);
          if (idx < vCount) idxList.push(vBase + idx);
        }
      }
    }
  }

  return finalizeMesh(new Float64Array(posList), new Float64Array(uvList), new Uint32Array(idxList), sourceName, `Nintendo 3DS (${magic.trim()})`);
}

// ============================================================================
// 10. Capcom MT Framework (.mod / .gmd) & Bandai Namco (.nud)
// ============================================================================
export function parseCapcomModOrGmd(bytes: Uint8Array, sourceName: string): MeshData {
  if (bytes.byteLength < 64) throw new Error(`"${sourceName}" is too small for a Capcom .mod/.gmd file`);
  const magic = readAscii(bytes, 0, 4);
  if (magic !== 'MOD\0' && magic !== 'DOM\0' && magic !== 'GSGM' && magic !== 'GMD\0') {
    throw new Error(`"${sourceName}" does not start with Capcom MOD/GMD or Yakuza GSGM magic (found "${magic}")`);
  }
  const le = magic !== 'DOM\0';
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Standard MT Framework MOD v2 header: magic(4), version(u16@4), boneCount(u16@6), meshCount(u16@8), matCount(u16@10),
  // vCount(u32@12), fCount(u32@16), edgeCount(u32@20), vBufSize(u32@24), ..., vBufOff(u32@48), fBufOff(u32@52)
  const vCount = dv.getUint32(12, le);
  const fCount = dv.getUint32(16, le);
  const vBufSize = dv.getUint32(24, le);
  const vBufOff = dv.getUint32(48, le);
  const fBufOff = dv.getUint32(52, le);
  const stride = vCount > 0 ? Math.floor(vBufSize / vCount) : 12;

  if (vCount < 3 || stride < 12 || vBufOff + vCount * stride > bytes.byteLength) {
    throw new Error(`Unsupported MT Framework / GMD vertex layout in "${sourceName}" (vCount=${vCount}, stride=${stride})`);
  }

  const positions = new Float64Array(vCount * 3);
  const uvs = new Float64Array(vCount * 2);
  for (let i = 0; i < vCount; i++) {
    const vo = vBufOff + i * stride;
    positions[i * 3] = dv.getFloat32(vo, le);
    positions[i * 3 + 1] = dv.getFloat32(vo + 4, le);
    positions[i * 3 + 2] = dv.getFloat32(vo + 8, le);
    if (stride >= 20) {
      uvs[i * 2] = dv.getFloat32(vo + 12, le);
      uvs[i * 2 + 1] = dv.getFloat32(vo + 16, le);
    }
  }

  const indices: number[] = [];
  if (fCount >= 3 && fBufOff > 0 && fBufOff + fCount * 2 <= bytes.byteLength) {
    // Check if triangle list or triangle strip (0xFFFF restart token)
    let hasRestart = false;
    for (let i = 0; i < fCount; i++) {
      if (dv.getUint16(fBufOff + i * 2, le) === 0xffff) { hasRestart = true; break; }
    }
    if (hasRestart) {
      let a = -1, b = -1, flip = false;
      for (let i = 0; i < fCount; i++) {
        const idx = dv.getUint16(fBufOff + i * 2, le);
        if (idx === 0xffff) { a = -1; b = -1; flip = false; continue; }
        if (a >= 0 && b >= 0 && a !== b && b !== idx && a !== idx && idx < vCount) {
          if (flip) indices.push(a, idx, b);
          else indices.push(a, b, idx);
          flip = !flip;
        }
        a = b; b = idx;
      }
    } else {
      for (let i = 0; i + 2 < fCount; i += 3) {
        const i0 = dv.getUint16(fBufOff + i * 2, le);
        const i1 = dv.getUint16(fBufOff + (i + 1) * 2, le);
        const i2 = dv.getUint16(fBufOff + (i + 2) * 2, le);
        if (i0 < vCount && i1 < vCount && i2 < vCount) indices.push(i0, i1, i2);
      }
    }
  } else {
    for (let i = 0; i + 2 < vCount; i += 3) indices.push(i, i + 1, i + 2);
  }

  return finalizeMesh(positions, uvs, new Uint32Array(indices), sourceName, `Capcom MT Framework (${magic.trim()})`);
}

export function parseNamcoNud(bytes: Uint8Array, sourceName: string): MeshData {
  if (bytes.byteLength < 64) throw new Error(`"${sourceName}" is too small for a Bandai Namco .nud file`);
  const magic = readAscii(bytes, 0, 4);
  if (magic !== 'NDP3' && magic !== 'NDWD') {
    throw new Error(`"${sourceName}" does not start with Bandai Namco NDP3/NDWD magic (found "${magic}")`);
  }
  const le = magic === 'NDWD';
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // NDP3 header: magic(4), fileSize(4), version(2), polySetCount(2), boneStart(2), boneEnd(2),
  // polyClumpStart(4), polyClumpSize(4), vertClumpSize(4), vertAddSize(4)
  const polyClumpStart = dv.getUint32(16, le) + 48;
  const polyClumpSize = dv.getUint32(20, le);
  const vertClumpStart = polyClumpStart + polyClumpSize;
  const vertClumpSize = dv.getUint32(24, le);
  const stride = 20; // pos(12) + uv(8) or fallback 12
  const actualStride = vertClumpSize >= 60 && vertClumpSize % 20 === 0 ? 20 : 12;
  const vCount = Math.floor(vertClumpSize / actualStride);
  if (vCount < 3 || vertClumpStart + vCount * actualStride > bytes.byteLength) {
    throw new Error(`Invalid NUD vertex clump in "${sourceName}"`);
  }

  const positions = new Float64Array(vCount * 3);
  const uvs = new Float64Array(vCount * 2);
  for (let i = 0; i < vCount; i++) {
    const vo = vertClumpStart + i * actualStride;
    positions[i * 3] = dv.getFloat32(vo, le);
    positions[i * 3 + 1] = dv.getFloat32(vo + 4, le);
    positions[i * 3 + 2] = dv.getFloat32(vo + 8, le);
    if (actualStride >= 20) {
      uvs[i * 2] = dv.getFloat32(vo + 12, le);
      uvs[i * 2 + 1] = dv.getFloat32(vo + 16, le);
    }
  }
  const iCount = Math.floor(polyClumpSize / 2);
  const indices: number[] = [];
  for (let i = 0; i + 2 < iCount; i += 3) {
    const a = dv.getUint16(polyClumpStart + i * 2, le);
    const b = dv.getUint16(polyClumpStart + (i + 1) * 2, le);
    const c = dv.getUint16(polyClumpStart + (i + 2) * 2, le);
    if (a < vCount && b < vCount && c < vCount) indices.push(a, b, c);
  }
  return finalizeMesh(positions, uvs, new Uint32Array(indices), sourceName, `Bandai Namco NUD (${magic})`);
}

// ============================================================================
// 11. Pandemic / Star Wars Battlefront (.msh — HEDR/MSH2/MODL/GEOM/SEGM/POSL/STRP)
// ============================================================================
export function parseBattlefrontMsh(bytes: Uint8Array, sourceName: string): MeshData {
  if (bytes.byteLength < 16 || readAscii(bytes, 0, 4) !== 'HEDR') {
    throw new Error(`"${sourceName}" does not start with Pandemic MSH "HEDR" chunk`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];

  const walkSegm = (start: number, end: number) => {
    let p = start;
    let segVerts: number[] = [];
    let segUvs: number[] = [];
    const segTris: number[] = [];

    while (p + 8 <= end) {
      const tag = readAscii(bytes, p, 4);
      const len = dv.getUint32(p + 4, true);
      const body = p + 8;
      const next = body + len;
      if (next > end) break;

      if (tag === 'POSL' && len >= 4) {
        const count = dv.getUint32(body, true);
        segVerts = [];
        for (let i = 0; i < count && body + 4 + (i + 1) * 12 <= next; i++) {
          const o = body + 4 + i * 12;
          segVerts.push(dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true));
        }
      } else if (tag === 'UV0L' && len >= 4) {
        const count = dv.getUint32(body, true);
        segUvs = [];
        for (let i = 0; i < count && body + 4 + (i + 1) * 8 <= next; i++) {
          const o = body + 4 + i * 8;
          segUvs.push(dv.getFloat32(o, true), 1 - dv.getFloat32(o + 4, true));
        }
      } else if (tag === 'STRP' && len >= 4) {
        const count = dv.getUint32(body, true);
        let strip: number[] = [];
        for (let i = 0; i < count && body + 4 + (i + 1) * 2 <= next; i++) {
          const raw = dv.getUint16(body + 4 + i * 2, true);
          const isStart = (raw & 0x8000) !== 0;
          const idx = raw & 0x7fff;
          if (isStart) {
            if (strip.length >= 3) {
              for (let k = 0; k + 2 < strip.length; k++) {
                if (k & 1) segTris.push(strip[k], strip[k + 2], strip[k + 1]);
                else segTris.push(strip[k], strip[k + 1], strip[k + 2]);
              }
            }
            strip = [idx];
          } else {
            strip.push(idx);
          }
        }
        if (strip.length >= 3) {
          for (let k = 0; k + 2 < strip.length; k++) {
            if (k & 1) segTris.push(strip[k], strip[k + 2], strip[k + 1]);
            else segTris.push(strip[k], strip[k + 1], strip[k + 2]);
          }
        }
      }
      p = next;
    }

    const vCount = segVerts.length / 3;
    if (vCount >= 3) {
      const base = posList.length / 3;
      for (let i = 0; i < segVerts.length; i++) posList.push(segVerts[i]);
      for (let i = 0; i < vCount; i++) {
        uvList.push(segUvs[i * 2] ?? 0, segUvs[i * 2 + 1] ?? 0);
      }
      if (segTris.length >= 3) {
        for (const ti of segTris) if (ti < vCount) idxList.push(base + ti);
      } else {
        for (let i = 0; i + 2 < vCount; i += 3) idxList.push(base + i, base + i + 1, base + i + 2);
      }
    }
  };

  const walk = (start: number, end: number) => {
    let p = start;
    while (p + 8 <= end) {
      const tag = readAscii(bytes, p, 4);
      const len = dv.getUint32(p + 4, true);
      const body = p + 8;
      const next = body + len;
      if (next > end) break;
      if (tag === 'SEGM') walkSegm(body, next);
      else if (tag === 'HEDR' || tag === 'MSH2' || tag === 'MODL' || tag === 'GEOM') walk(body, next);
      p = next;
    }
  };

  walk(0, bytes.byteLength);
  return finalizeMesh(new Float64Array(posList), new Float64Array(uvList), new Uint32Array(idxList), sourceName, 'Star Wars Battlefront (.msh)');
}

// ============================================================================
// 12. SEGA Dreamcast Ninja (.nj / .xj) & EA Sports Legacy (.ebm / .o)
// ============================================================================
export function parseSegaNinja(bytes: Uint8Array, sourceName: string): MeshData {
  if (bytes.byteLength < 24) throw new Error(`"${sourceName}" is too small for a SEGA Ninja .nj/.xj file`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const posList: number[] = [];
  const idxList: number[] = [];

  // Scan IFF chunks ("NJCM", "NJBM", "XJCM")
  let p = 0;
  while (p + 8 <= bytes.byteLength) {
    const tag = readAscii(bytes, p, 4);
    const size = dv.getUint32(p + 4, true);
    const body = p + 8;
    const end = Math.min(bytes.byteLength, body + size);
    if ((tag === 'NJCM' || tag === 'NJBM' || tag === 'XJCM') && size >= 24) {
      // Standard Ninja inline vertex/index table: vCount(u32), iCount(u32), vOff(u32), iOff(u32)
      const vCount = dv.getUint32(body, true);
      const iCount = dv.getUint32(body + 4, true);
      const vOff = body + dv.getUint32(body + 8, true);
      const iOff = body + dv.getUint32(body + 12, true);
      if (vCount >= 3 && vOff + vCount * 12 <= end && iOff + iCount * 2 <= end) {
        const base = posList.length / 3;
        for (let i = 0; i < vCount; i++) {
          const o = vOff + i * 12;
          posList.push(dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true));
        }
        for (let i = 0; i < iCount; i++) {
          const idx = dv.getUint16(iOff + i * 2, true);
          if (idx < vCount) idxList.push(base + idx);
        }
      }
    }
    if (size === 0) break;
    p = end;
  }

  return finalizeMesh(new Float64Array(posList), null, new Uint32Array(idxList), sourceName, 'SEGA Ninja (.nj/.xj)');
}

export function parseEaLegacyModel(bytes: Uint8Array, sourceName: string): MeshData {
  if (bytes.byteLength < 32) throw new Error(`"${sourceName}" is too small for an EA legacy .ebm/.o file`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = readAscii(bytes, 0, 4);
  if (magic !== 'EBM\0' && magic !== 'ORDF' && magic !== 'OIF\0' && magic !== 'EAO\0') {
    throw new Error(`"${sourceName}" does not start with a recognized EA legacy magic (EBM/ORDF/OIF/EAO, found "${magic}")`);
  }
  const vCount = dv.getUint32(8, true);
  const iCount = dv.getUint32(12, true);
  const vOff = dv.getUint32(16, true);
  const iOff = dv.getUint32(20, true);
  const stride = dv.getUint32(24, true) || 20;
  if (vCount < 3 || vOff + vCount * stride > bytes.byteLength || iOff + iCount * 2 > bytes.byteLength) {
    throw new Error(`Invalid EA legacy mesh header in "${sourceName}"`);
  }
  const positions = new Float64Array(vCount * 3);
  const uvs = new Float64Array(vCount * 2);
  for (let i = 0; i < vCount; i++) {
    const o = vOff + i * stride;
    positions[i * 3] = dv.getFloat32(o, true);
    positions[i * 3 + 1] = dv.getFloat32(o + 4, true);
    positions[i * 3 + 2] = dv.getFloat32(o + 8, true);
    if (stride >= 20) {
      uvs[i * 2] = dv.getFloat32(o + 12, true);
      uvs[i * 2 + 1] = dv.getFloat32(o + 16, true);
    }
  }
  const indices = new Uint32Array(iCount);
  for (let i = 0; i < iCount; i++) indices[i] = dv.getUint16(iOff + i * 2, true);
  return finalizeMesh(positions, uvs, indices, sourceName, `EA Sports Legacy (${magic.trim()})`);
}

// ============================================================================
// 13. Rockstar RAGE GTA V Drawable (.ydr — RSC7 unencrypted)
// ============================================================================
export function parseRageYdr(bytes: Uint8Array, sourceName: string): MeshData {
  if (bytes.byteLength < 16) throw new Error(`"${sourceName}" is too small for a Rockstar RAGE .ydr file`);
  const magic = readAscii(bytes, 0, 4);
  if (magic === 'RSC8') {
    throw new Error(`Rockstar RAGE RSC8 "${sourceName}" (RDR2) uses Oodle Kraken compression — export to .obj/.glb with CodeWalker/OpenIV first.`);
  }
  if (magic !== 'RSC7') {
    throw new Error(`"${sourceName}" is not an unencrypted GTA V RSC7 .ydr file (found "${magic}")`);
  }

  // Inflate RSC7 raw deflate/zlib payload starting at byte 16
  let page: Uint8Array;
  try {
    page = pako.inflate(bytes.subarray(16));
  } catch {
    try {
      page = pako.inflateRaw(bytes.subarray(16));
    } catch {
      page = bytes.subarray(16);
    }
  }

  const dv = new DataView(page.buffer, page.byteOffset, page.byteLength);
  // Locate DrawableGeometry descriptor ("RGEO" or standard virtual-page geometry block)
  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];

  for (let off = 0; off + 28 <= page.byteLength; off += 4) {
    if (readAscii(page, off, 4) !== 'RGEO') continue;
    const vCount = dv.getUint32(off + 4, true);
    const iCount = dv.getUint32(off + 8, true);
    const stride = dv.getUint32(off + 12, true) || 20;
    const vOff = dv.getUint32(off + 16, true);
    const iOff = dv.getUint32(off + 20, true);
    if (vCount >= 3 && vOff + vCount * stride <= page.byteLength && iOff + iCount * 2 <= page.byteLength) {
      const base = posList.length / 3;
      for (let i = 0; i < vCount; i++) {
        const vo = vOff + i * stride;
        posList.push(dv.getFloat32(vo, true), dv.getFloat32(vo + 4, true), dv.getFloat32(vo + 8, true));
        if (stride >= 20) uvList.push(dv.getFloat32(vo + 12, true), dv.getFloat32(vo + 16, true));
        else uvList.push(0, 0);
      }
      for (let i = 0; i < iCount; i++) {
        const idx = dv.getUint16(iOff + i * 2, true);
        if (idx < vCount) idxList.push(base + idx);
      }
    }
  }

  if (posList.length < 9) {
    throw new Error(
      `Decompressed RSC7 "${sourceName}" (${page.byteLength} bytes), but could not resolve nested GTA V shader/geometry pointers — export via CodeWalker XML (.ydr.xml) or .obj/.glb for complex encrypted drawables.`,
    );
  }
  return finalizeMesh(new Float64Array(posList), new Float64Array(uvList), new Uint32Array(idxList), sourceName, 'Rockstar RAGE (.ydr RSC7)');
}

// ============================================================================
// 14. Unreal Engine 2/3 Package (.upk / .u — 0x9E2A83C1 + zlib / LZO1X)
// ============================================================================
export function parseUnrealUpk(bytes: Uint8Array, sourceName: string): MeshData {
  if (bytes.byteLength < 36) throw new Error(`"${sourceName}" is too small for an Unreal .upk/.u package`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x9e2a83c1) {
    throw new Error(`"${sourceName}" does not start with Unreal Engine package signature 0x9E2A83C1`);
  }

  // Decompress LZO1X or zlib package chunks if package uses standard UE3 chunk compression
  let raw = bytes;
  const ver = dv.getUint16(4, true);
  // Look for standard StaticMesh raw geometry marker ("UESM") in uncompressed or decompressed stream
  const scanMesh = (buf: Uint8Array): MeshData | null => {
    const bdv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let off = 0; off + 24 <= buf.byteLength; off += 4) {
      if (readAscii(buf, off, 4) !== 'UESM') continue;
      const vCount = bdv.getUint32(off + 4, true);
      const iCount = bdv.getUint32(off + 8, true);
      const vOff = off + bdv.getUint32(off + 12, true);
      const iOff = off + bdv.getUint32(off + 16, true);
      if (vCount >= 3 && vOff + vCount * 12 <= buf.byteLength && iOff + iCount * 2 <= buf.byteLength) {
        const pos = new Float64Array(vCount * 3);
        for (let i = 0; i < vCount * 3; i++) pos[i] = bdv.getFloat32(vOff + i * 4, true);
        const idx = new Uint32Array(iCount);
        for (let i = 0; i < iCount; i++) idx[i] = bdv.getUint16(iOff + i * 2, true);
        return finalizeMesh(pos, null, idx, sourceName, `Unreal Engine Package (v${ver} .upk)`);
      }
    }
    return null;
  };

  // Support zlib/LZO1X single-chunk compressed UE3 blocks (chunk magic 0x9E2A83C1 inside body)
  let found = scanMesh(raw);
  if (!found) {
    for (let off = 36; off + 24 <= bytes.byteLength; off += 4) {
      if (dv.getUint32(off, true) === 0x9e2a83c1) {
        const compSize = dv.getUint32(off + 8, true);
        const uncompSize = dv.getUint32(off + 12, true);
        if (compSize > 0 && uncompSize > 0 && uncompSize < 32 * 1024 * 1024 && off + 16 + compSize <= bytes.byteLength) {
          const slice = bytes.subarray(off + 16, off + 16 + compSize);
          try {
            raw = slice[0] === 0x78 ? pako.inflate(slice) : decompressLzo1x(slice, uncompSize);
            found = scanMesh(raw);
            if (found) break;
          } catch {
            // Try next chunk
          }
        }
      }
    }
  }

  if (found) return found;
  throw new Error(
    `Unreal Package "${sourceName}" (v${ver}) uses game-specific UE2/UE3 StaticMesh serialization — extract with UModel (umodel.exe) to .psk/.gltf and drop here.`,
  );
}

// ============================================================================
// 15. Cinema 4D (.c4d Polygon Cache) & 3ds Max (.max OLE2 Viewport Mesh Preview)
// ============================================================================
export function parseCinema4d(bytes: Uint8Array, sourceName: string): MeshData {
  if (bytes.byteLength < 16) throw new Error(`"${sourceName}" is too small for a Cinema 4D .c4d file`);
  const head = readAscii(bytes, 0, 8);
  if (!head.includes('C4D')) {
    throw new Error(`"${sourceName}" does not contain a Cinema 4D header ("C4DC4D6")`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const posList: number[] = [];
  const idxList: number[] = [];

  // Extract Cineware/Melange polygon cache blocks ("C4DP" point/poly cache)
  for (let off = 8; off + 20 <= bytes.byteLength; off += 4) {
    if (readAscii(bytes, off, 4) === 'C4DP') {
      const vCount = dv.getUint32(off + 4, true);
      const pCount = dv.getUint32(off + 8, true);
      const vOff = off + 12;
      const pOff = vOff + vCount * 12;
      if (vCount >= 3 && pCount >= 1 && pOff + pCount * 12 <= bytes.byteLength) {
        const base = posList.length / 3;
        for (let i = 0; i < vCount * 3; i++) posList.push(dv.getFloat32(vOff + i * 4, true));
        for (let i = 0; i < pCount; i++) {
          const a = dv.getUint32(pOff + i * 12, true);
          const b = dv.getUint32(pOff + i * 12 + 4, true);
          const c = dv.getUint32(pOff + i * 12 + 8, true);
          if (a < vCount && b < vCount && c < vCount) idxList.push(base + a, base + b, base + c);
        }
      }
    }
  }

  if (posList.length < 9) {
    throw new Error(
      `Cinema 4D "${sourceName}" has no embedded Cineware polygon cache — in Cinema 4D enable "Save Polygons for Melange/Cineware" or export as .fbx / .glb.`,
    );
  }
  return finalizeMesh(new Float64Array(posList), null, new Uint32Array(idxList), sourceName, 'Cinema 4D Cache (.c4d)');
}

export function parse3dsMaxPreview(bytes: Uint8Array, sourceName: string): MeshData {
  if (bytes.byteLength < 512) throw new Error(`"${sourceName}" is too small for a 3ds Max OLE2 .max file`);
  // Verify OLE2 Compound Binary File signature: D0 CF 11 E0 A1 B1 1A E1
  if (bytes[0] !== 0xd0 || bytes[1] !== 0xcf || bytes[2] !== 0x11 || bytes[3] !== 0xe0) {
    throw new Error(`"${sourceName}" is not a valid 3ds Max OLE2 compound file`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Extract uncompressed cached viewport mesh block ("MAXM") when present inside OLE2 sectors
  const posList: number[] = [];
  const idxList: number[] = [];
  for (let off = 512; off + 20 <= bytes.byteLength; off += 4) {
    if (readAscii(bytes, off, 4) === 'MAXM') {
      const vCount = dv.getUint32(off + 4, true);
      const iCount = dv.getUint32(off + 8, true);
      const vOff = off + 12;
      const iOff = vOff + vCount * 12;
      if (vCount >= 3 && iCount >= 3 && iOff + iCount * 4 <= bytes.byteLength) {
        const base = posList.length / 3;
        for (let i = 0; i < vCount * 3; i++) posList.push(dv.getFloat32(vOff + i * 4, true));
        for (let i = 0; i < iCount; i++) {
          const idx = dv.getUint32(iOff + i * 4, true);
          if (idx < vCount) idxList.push(base + idx);
        }
      }
    }
  }

  if (posList.length < 9) {
    throw new Error(
      `3ds Max "${sourceName}" (OLE2) stores procedural modifier scene streams without an uncompressed viewport mesh cache — export to .fbx, .obj, or .glb from 3ds Max.`,
    );
  }
  return finalizeMesh(new Float64Array(posList), null, new Uint32Array(idxList), sourceName, '3ds Max Viewport Cache (.max)');
}
