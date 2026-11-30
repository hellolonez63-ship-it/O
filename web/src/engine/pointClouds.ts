import { PCDLoader } from 'three/examples/jsm/loaders/PCDLoader.js';
import { XYZLoader } from 'three/examples/jsm/loaders/XYZLoader.js';
import type { MeshData, RgbaImage } from './types';

export const POINT_CLOUD_EXTENSIONS = ['.las', '.laz', '.pcd', '.xyz', '.pts'] as const;

interface RawPointCloud {
  positions: Float64Array; // 3 * N
  colors?: Uint8Array;     // 3 * N (0..255)
}

/**
 * Convert a 3D point cloud into a watertight triangulated surface mesh so it renders
 * smoothly in the 3D Viewer AND converts cleanly to FIFA .rx3 and standard .glb.
 * Uses spherical angular resampling around the centroid (and bakes point RGB colors
 * into an equirectangular color texture when vertex colors are available).
 */
function triangulatePointCloud(
  cloud: RawPointCloud,
  sourceName: string,
  sourceFormat: string,
): MeshData {
  const nPts = Math.floor(cloud.positions.length / 3);
  if (nPts < 3) {
    throw new Error(`Point cloud "${sourceName}" has fewer than 3 points`);
  }

  // Compute centroid & bounding radius
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < nPts; i++) {
    cx += cloud.positions[i * 3];
    cy += cloud.positions[i * 3 + 1];
    cz += cloud.positions[i * 3 + 2];
  }
  cx /= nPts;
  cy /= nPts;
  cz /= nPts;

  let maxR = 0;
  for (let i = 0; i < nPts; i++) {
    const r = Math.hypot(
      cloud.positions[i * 3] - cx,
      cloud.positions[i * 3 + 1] - cy,
      cloud.positions[i * 3 + 2] - cz,
    );
    if (r > maxR) maxR = r;
  }
  if (maxR < 1e-9) maxR = 1;

  // Choose grid resolution based on point count (keep crisp while staying well below RX3's 65k index limit)
  const segU = nPts >= 4000 ? 64 : nPts >= 500 ? 40 : 24;
  const segV = Math.floor(segU / 2);

  // Accumulate radial surface distance + optional RGB colors into spherical bins
  const binR = new Float64Array(segU * segV);
  const binCount = new Uint32Array(segU * segV);
  const binColR = new Float64Array(segU * segV);
  const binColG = new Float64Array(segU * segV);
  const binColB = new Float64Array(segU * segV);

  const hasColor = Boolean(cloud.colors && cloud.colors.length >= nPts * 3);
  let populatedBins = 0;

  for (let i = 0; i < nPts; i++) {
    const dx = cloud.positions[i * 3] - cx;
    const dy = cloud.positions[i * 3 + 1] - cy;
    const dz = cloud.positions[i * 3 + 2] - cz;
    const r = Math.hypot(dx, dy, dz);
    if (r < 1e-9) continue;

    const u = Math.atan2(dz, dx) / (2 * Math.PI) + 0.5;
    const v = Math.acos(Math.max(-1, Math.min(1, dy / r))) / Math.PI;
    const ix = Math.min(segU - 1, Math.max(0, Math.floor(u * segU)));
    const iy = Math.min(segV - 1, Math.max(0, Math.floor(v * segV)));
    const b = iy * segU + ix;
    if (binCount[b] === 0) populatedBins++;
    binR[b] += r;
    binCount[b]++;
    if (hasColor && cloud.colors) {
      binColR[b] += cloud.colors[i * 3];
      binColG[b] += cloud.colors[i * 3 + 1];
      binColB[b] += cloud.colors[i * 3 + 2];
    }
  }

  // If the scan covers a decent fraction of the spherical shell, build a clean continuous radial mesh;
  // otherwise (very sparse / planar LiDAR strips) build crisp micro-octahedron splats for every sampled point!
  const coverage = populatedBins / (segU * segV);
  if (coverage >= 0.2) {
    // Average populated bins
    let meanR = 0;
    for (let b = 0; b < segU * segV; b++) {
      if (binCount[b] > 0) {
        binR[b] /= binCount[b];
        meanR += binR[b];
        if (hasColor) {
          binColR[b] /= binCount[b];
          binColG[b] /= binCount[b];
          binColB[b] /= binCount[b];
        }
      }
    }
    meanR = populatedBins > 0 ? meanR / populatedBins : maxR;

    // Fill empty bins via iterative neighbor diffusion
    const filled = new Uint8Array(segU * segV);
    for (let b = 0; b < segU * segV; b++) if (binCount[b] > 0) filled[b] = 1;

    for (let pass = 0; pass < 8; pass++) {
      let anyEmpty = false;
      const nextR = new Float64Array(binR);
      const nextF = new Uint8Array(filled);
      for (let iy = 0; iy < segV; iy++) {
        for (let ix = 0; ix < segU; ix++) {
          const b = iy * segU + ix;
          if (filled[b]) continue;
          anyEmpty = true;
          let sum = 0, cnt = 0, cr = 0, cg = 0, cb = 0;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = iy + dy;
            if (ny < 0 || ny >= segV) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = (ix + dx + segU) % segU;
              const nb = ny * segU + nx;
              if (filled[nb]) {
                sum += binR[nb];
                cr += binColR[nb];
                cg += binColG[nb];
                cb += binColB[nb];
                cnt++;
              }
            }
          }
          if (cnt > 0) {
            nextR[b] = sum / cnt;
            if (hasColor) {
              binColR[b] = cr / cnt;
              binColG[b] = cg / cnt;
              binColB[b] = cb / cnt;
            }
            nextF[b] = 1;
          }
        }
      }
      binR.set(nextR);
      filled.set(nextF);
      if (!anyEmpty) break;
    }
    for (let b = 0; b < segU * segV; b++) {
      if (!filled[b]) binR[b] = meanR;
    }

    const vCols = segU + 1;
    const vRows = segV + 1;
    const positions = new Float64Array(vCols * vRows * 3);
    const uvs = new Float64Array(vCols * vRows * 2);

    for (let iy = 0; iy < vRows; iy++) {
      const v = iy / segV;
      const phi = v * Math.PI;
      const sinPhi = Math.sin(phi);
      const cosPhi = Math.cos(phi);
      const by = Math.min(segV - 1, iy);
      for (let ix = 0; ix < vCols; ix++) {
        const u = ix / segU;
        const theta = (u - 0.5) * 2 * Math.PI;
        const bx = ix % segU;
        const r = binR[by * segU + bx];
        const vi = iy * vCols + ix;
        positions[vi * 3] = cx + r * sinPhi * Math.cos(theta);
        positions[vi * 3 + 1] = cy + r * cosPhi;
        positions[vi * 3 + 2] = cz + r * sinPhi * Math.sin(theta);
        uvs[vi * 2] = u;
        uvs[vi * 2 + 1] = v;
      }
    }

    const indices = new Uint32Array(segU * segV * 6);
    let ip = 0;
    for (let iy = 0; iy < segV; iy++) {
      for (let ix = 0; ix < segU; ix++) {
        const a = iy * vCols + ix;
        const b = a + 1;
        const c = a + vCols;
        const d = c + 1;
        indices[ip++] = a; indices[ip++] = b; indices[ip++] = c;
        indices[ip++] = b; indices[ip++] = d; indices[ip++] = c;
      }
    }

    let extractedColor: RgbaImage | null = null;
    if (hasColor) {
      const texW = segU;
      const texH = segV;
      const rgba = new Uint8ClampedArray(texW * texH * 4);
      for (let i = 0; i < texW * texH; i++) {
        rgba[i * 4] = Math.max(0, Math.min(255, Math.round(binColR[i])));
        rgba[i * 4 + 1] = Math.max(0, Math.min(255, Math.round(binColG[i])));
        rgba[i * 4 + 2] = Math.max(0, Math.min(255, Math.round(binColB[i])));
        rgba[i * 4 + 3] = 255;
      }
      extractedColor = {
        width: texW,
        height: texH,
        data: rgba,
        name: `${sourceName}_point_colors.png`,
        sourceFormat: 'Point Cloud RGB',
      };
    }

    return {
      positions,
      uvs,
      indices,
      hasOriginalUvs: false,
      sourceName,
      sourceFormat,
      extractedColor,
      warnings: [
        `Reconstructed triangulated surface mesh from ${nPts.toLocaleString()} scan points (${segU}×${segV} spherical grid).`,
      ],
    };
  }

  // Sparse / non-closed LiDAR scan: subsample up to 4,000 points and create crisp octahedron splats (6 verts / 8 tris each)
  const maxSplats = 4000;
  const step = Math.max(1, Math.floor(nPts / maxSplats));
  const splatCount = Math.min(maxSplats, Math.ceil(nPts / step));
  const rad = maxR * 0.015;

  const positions = new Float64Array(splatCount * 6 * 3);
  const uvs = new Float64Array(splatCount * 6 * 2);
  const indices = new Uint32Array(splatCount * 8 * 3);

  const offsets = [
    [0, rad, 0],
    [0, -rad, 0],
    [rad, 0, 0],
    [-rad, 0, 0],
    [0, 0, rad],
    [0, 0, -rad],
  ];
  const octTris = [
    0, 4, 2, 0, 2, 5, 0, 5, 3, 0, 3, 4,
    1, 2, 4, 1, 5, 2, 1, 3, 5, 1, 4, 3,
  ];

  for (let s = 0; s < splatCount; s++) {
    const pi = Math.min(nPts - 1, s * step);
    const px = cloud.positions[pi * 3];
    const py = cloud.positions[pi * 3 + 1];
    const pz = cloud.positions[pi * 3 + 2];
    const r = Math.hypot(px - cx, py - cy, pz - cz) || 1;
    const u = Math.atan2(pz - cz, px - cx) / (2 * Math.PI) + 0.5;
    const v = Math.acos(Math.max(-1, Math.min(1, (py - cy) / r))) / Math.PI;
    const vb = s * 6;
    for (let k = 0; k < 6; k++) {
      positions[(vb + k) * 3] = px + offsets[k][0];
      positions[(vb + k) * 3 + 1] = py + offsets[k][1];
      positions[(vb + k) * 3 + 2] = pz + offsets[k][2];
      uvs[(vb + k) * 2] = u;
      uvs[(vb + k) * 2 + 1] = v;
    }
    const ib = s * 24;
    for (let k = 0; k < 24; k++) {
      indices[ib + k] = vb + octTris[k];
    }
  }

  return {
    positions,
    uvs,
    indices,
    hasOriginalUvs: false,
    sourceName,
    sourceFormat,
    warnings: [
      `Triangulated ${nPts.toLocaleString()} sparse LiDAR/scan points into ${splatCount.toLocaleString()} 3D surface splats.`,
    ],
  };
}

// ============================================================================
// ASPRS LAS 1.0–1.4 Binary Parser (.las) & LASzip Compressed (.laz via laz-perf)
// ============================================================================
interface LasHeader {
  pointDataOffset: number;
  pointFormat: number;
  pointRecordLength: number;
  pointCount: number;
  scaleX: number; scaleY: number; scaleZ: number;
  offsetX: number; offsetY: number; offsetZ: number;
}

function readLasHeader(bytes: Uint8Array, sourceName: string): LasHeader {
  if (bytes.byteLength < 227) throw new Error(`"${sourceName}" is too small for a LAS/LAZ file`);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'LASF') throw new Error(`"${sourceName}" does not start with LASF signature`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const vMajor = bytes[24];
  const vMinor = bytes[25];
  const pointDataOffset = dv.getUint32(96, true);
  const rawFormat = bytes[104];
  const pointFormat = rawFormat & 0x3f; // strip LAZ compression bits (0x80 / 0x40)
  const pointRecordLength = dv.getUint16(105, true);
  let pointCount = dv.getUint32(107, true);
  if (vMajor === 1 && vMinor >= 4 && pointCount === 0 && bytes.byteLength >= 255) {
    pointCount = Number(dv.getBigUint64(247, true));
  }

  return {
    pointDataOffset,
    pointFormat,
    pointRecordLength,
    pointCount,
    scaleX: dv.getFloat64(131, true) || 0.001,
    scaleY: dv.getFloat64(139, true) || 0.001,
    scaleZ: dv.getFloat64(147, true) || 0.001,
    offsetX: dv.getFloat64(155, true),
    offsetY: dv.getFloat64(163, true),
    offsetZ: dv.getFloat64(171, true),
  };
}

function rgbOffsetForLasFormat(fmt: number): number {
  if (fmt === 2) return 20;
  if (fmt === 3 || fmt === 5) return 28;
  if (fmt === 7 || fmt === 8) return 30;
  return -1;
}

export function parseLasFile(bytes: Uint8Array, sourceName: string): MeshData {
  const hdr = readLasHeader(bytes, sourceName);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const maxReadable = Math.floor((bytes.byteLength - hdr.pointDataOffset) / Math.max(12, hdr.pointRecordLength));
  const total = Math.min(hdr.pointCount, maxReadable);
  if (total < 3) throw new Error(`No readable points in LAS file "${sourceName}"`);

  // Cap at 150,000 sampled points in-browser for fast responsive parsing
  const step = Math.max(1, Math.floor(total / 150000));
  const outCount = Math.ceil(total / step);
  const positions = new Float64Array(outCount * 3);
  const rgbOff = rgbOffsetForLasFormat(hdr.pointFormat);
  const hasRgb = rgbOff >= 0 && rgbOff + 6 <= hdr.pointRecordLength;
  const colors = hasRgb ? new Uint8Array(outCount * 3) : undefined;

  for (let i = 0; i < outCount; i++) {
    const o = hdr.pointDataOffset + i * step * hdr.pointRecordLength;
    const x = dv.getInt32(o, true) * hdr.scaleX + hdr.offsetX;
    const y = dv.getInt32(o + 4, true) * hdr.scaleY + hdr.offsetY;
    const z = dv.getInt32(o + 8, true) * hdr.scaleZ + hdr.offsetZ;
    // LiDAR Z-up -> Y-up right-handed rotation (x, z, -y)
    positions[i * 3] = x;
    positions[i * 3 + 1] = z;
    positions[i * 3 + 2] = -y;
    if (colors) {
      const r16 = dv.getUint16(o + rgbOff, true);
      const g16 = dv.getUint16(o + rgbOff + 2, true);
      const b16 = dv.getUint16(o + rgbOff + 4, true);
      colors[i * 3] = r16 > 255 ? r16 >> 8 : r16;
      colors[i * 3 + 1] = g16 > 255 ? g16 >> 8 : g16;
      colors[i * 3 + 2] = b16 > 255 ? b16 >> 8 : b16;
    }
  }

  return triangulatePointCloud({ positions, colors }, sourceName, 'LiDAR LAS (.las)');
}

export async function parseLazFile(bytes: Uint8Array, sourceName: string): Promise<MeshData> {
  const hdr = readLasHeader(bytes, sourceName);
  // If actually uncompressed LAS saved with .laz extension, decode directly
  if ((bytes[104] & 0x80) === 0 && (bytes[104] & 0x40) === 0) {
    return parseLasFile(bytes, sourceName);
  }

  const { createLazPerf } = await import('laz-perf');
  const lp = await createLazPerf(
    typeof window !== 'undefined' && typeof document !== 'undefined' && typeof document.querySelector === 'function'
      ? { locateFile: (p: string) => (p.startsWith('/') ? p : `/wasm/${p}`) }
      : undefined,
  );

  const filePtr = lp._malloc(bytes.byteLength);
  const ptPtr = lp._malloc(Math.max(64, hdr.pointRecordLength));
  const laszip = new lp.LASZip();
  try {
    lp.HEAPU8.set(bytes, filePtr);
    laszip.open(filePtr, bytes.byteLength);
    const total = Math.min(laszip.getCount(), hdr.pointCount || laszip.getCount());
    const recLen = laszip.getPointLength() || hdr.pointRecordLength;
    const fmt = laszip.getPointFormat() & 0x3f;
    const rgbOff = rgbOffsetForLasFormat(fmt);
    const hasRgb = rgbOff >= 0 && rgbOff + 6 <= recLen;

    const maxRead = Math.min(total, 150000);
    const positions = new Float64Array(maxRead * 3);
    const colors = hasRgb ? new Uint8Array(maxRead * 3) : undefined;
    let dv = new DataView(lp.HEAPU8.buffer);

    for (let i = 0; i < maxRead; i++) {
      laszip.getPoint(ptPtr);
      // Emscripten ALLOW_MEMORY_GROWTH can detach HEAPU8.buffer during getPoint()
      if (dv.buffer !== lp.HEAPU8.buffer) {
        dv = new DataView(lp.HEAPU8.buffer);
      }
      const x = dv.getInt32(ptPtr, true) * hdr.scaleX + hdr.offsetX;
      const y = dv.getInt32(ptPtr + 4, true) * hdr.scaleY + hdr.offsetY;
      const z = dv.getInt32(ptPtr + 8, true) * hdr.scaleZ + hdr.offsetZ;
      positions[i * 3] = x;
      positions[i * 3 + 1] = z;
      positions[i * 3 + 2] = -y;
      if (colors) {
        const r16 = dv.getUint16(ptPtr + rgbOff, true);
        const g16 = dv.getUint16(ptPtr + rgbOff + 2, true);
        const b16 = dv.getUint16(ptPtr + rgbOff + 4, true);
        colors[i * 3] = r16 > 255 ? r16 >> 8 : r16;
        colors[i * 3 + 1] = g16 > 255 ? g16 >> 8 : g16;
        colors[i * 3 + 2] = b16 > 255 ? b16 >> 8 : b16;
      }
    }

    return triangulatePointCloud({ positions, colors }, sourceName, 'LiDAR LAZ (.laz)');
  } finally {
    laszip.delete();
    lp._free(ptPtr);
    lp._free(filePtr);
  }
}

export function parsePcdFile(buf: ArrayBuffer, sourceName: string): MeshData {
  const loader = new PCDLoader();
  const points = loader.parse(buf);
  const posAttr = points.geometry.getAttribute('position');
  if (!posAttr || posAttr.count < 3) throw new Error(`No points found in PCD "${sourceName}"`);
  const colAttr = points.geometry.getAttribute('color');
  const positions = new Float64Array(posAttr.count * 3);
  const colors = colAttr ? new Uint8Array(posAttr.count * 3) : undefined;
  for (let i = 0; i < posAttr.count; i++) {
    positions[i * 3] = posAttr.getX(i);
    positions[i * 3 + 1] = posAttr.getY(i);
    positions[i * 3 + 2] = posAttr.getZ(i);
    if (colors && colAttr) {
      colors[i * 3] = Math.round(Math.max(0, Math.min(1, colAttr.getX(i))) * 255);
      colors[i * 3 + 1] = Math.round(Math.max(0, Math.min(1, colAttr.getY(i))) * 255);
      colors[i * 3 + 2] = Math.round(Math.max(0, Math.min(1, colAttr.getZ(i))) * 255);
    }
  }
  return triangulatePointCloud({ positions, colors }, sourceName, 'Point Cloud (.pcd)');
}

export async function parseXyzFile(text: string, sourceName: string): Promise<MeshData> {
  const loader = new XYZLoader();
  let positions: Float64Array | null = null;
  let colors: Uint8Array | undefined;

  try {
    // Three.js r170 XYZLoader.parse(text) returns BufferGeometry synchronously (despite stale @types/three signature)
    const geom = (loader.parse as unknown as (t: string) => import('three').BufferGeometry)(text);
    const posAttr = geom?.getAttribute?.('position');
    if (posAttr && posAttr.count >= 3) {
      positions = new Float64Array(posAttr.count * 3);
      const colAttr = geom.getAttribute('color');
      if (colAttr) colors = new Uint8Array(posAttr.count * 3);
      for (let i = 0; i < posAttr.count; i++) {
        positions[i * 3] = posAttr.getX(i);
        positions[i * 3 + 1] = posAttr.getY(i);
        positions[i * 3 + 2] = posAttr.getZ(i);
        if (colors && colAttr) {
          colors[i * 3] = Math.round(Math.max(0, Math.min(1, colAttr.getX(i))) * 255);
          colors[i * 3 + 1] = Math.round(Math.max(0, Math.min(1, colAttr.getY(i))) * 255);
          colors[i * 3 + 2] = Math.round(Math.max(0, Math.min(1, colAttr.getZ(i))) * 255);
        }
      }
    }
  } catch {
    // Fall through to flexible ASCII parser
  }

  if (!positions) {
    return parsePtsText(text, sourceName, 'Point Cloud (.xyz)');
  }
  return triangulatePointCloud({ positions, colors }, sourceName, 'Point Cloud (.xyz)');
}

export function parsePtsText(text: string, sourceName: string, label = '3D Scan (.pts)'): MeshData {
  const posList: number[] = [];
  const colList: number[] = [];
  let hasColor = false;

  const lines = text.split(/\r?\n/);
  for (let li = 0; li < lines.length; li++) {
    const t = lines[li].trim();
    if (!t || t.startsWith('#') || t.startsWith('//')) continue;
    const parts = t.split(/[\s,;]+/).map(Number);
    // First line in .pts is often just the point count (1 integer)
    if (parts.length < 3 || parts.slice(0, 3).some(Number.isNaN)) continue;
    posList.push(parts[0], parts[1], parts[2]);
    // .pts standard: x y z intensity r g b (7 cols) or x y z r g b (6 cols)
    if (parts.length >= 7 && !parts.slice(4, 7).some(Number.isNaN)) {
      hasColor = true;
      const scale = Math.max(parts[4], parts[5], parts[6]) <= 1 ? 255 : 1;
      colList.push(parts[4] * scale, parts[5] * scale, parts[6] * scale);
    } else if (parts.length === 6 && !parts.slice(3, 6).some(Number.isNaN)) {
      hasColor = true;
      const scale = Math.max(parts[3], parts[4], parts[5]) <= 1 ? 255 : 1;
      colList.push(parts[3] * scale, parts[4] * scale, parts[5] * scale);
    }
  }

  return triangulatePointCloud(
    {
      positions: new Float64Array(posList),
      colors: hasColor && colList.length === posList.length ? new Uint8Array(colList) : undefined,
    },
    sourceName,
    label,
  );
}
