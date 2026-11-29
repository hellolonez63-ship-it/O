import { STOCK_RADIUS } from './rx3';
import type { MeshData, RgbaImage } from './types';

function roundTo(v: number, decimals: number): number {
  const f = Math.pow(10, decimals);
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

/** Exact port of mobile_ball.py: weld(pos, uv, idx). */
export function weldVertices(
  pos: Float64Array,
  uv: Float64Array,
  idx: Uint32Array,
): { positions: Float64Array; uvs: Float64Array; indices: Uint32Array } {
  const n = pos.length / 3;
  const map = new Map<string, number>();
  const keepIndices: number[] = [];
  const remap = new Uint32Array(n);

  for (let i = 0; i < n; i++) {
    const key =
      `${roundTo(pos[i * 3], 4)}_${roundTo(pos[i * 3 + 1], 4)}_${roundTo(pos[i * 3 + 2], 4)}_` +
      `${roundTo(uv[i * 2], 5)}_${roundTo(uv[i * 2 + 1], 5)}`;
    let mapped = map.get(key);
    if (mapped === undefined) {
      mapped = keepIndices.length;
      map.set(key, mapped);
      keepIndices.push(i);
    }
    remap[i] = mapped;
  }

  const m = keepIndices.length;
  const outPos = new Float64Array(m * 3);
  const outUv = new Float64Array(m * 2);
  for (let j = 0; j < m; j++) {
    const src = keepIndices[j];
    outPos[j * 3] = pos[src * 3];
    outPos[j * 3 + 1] = pos[src * 3 + 1];
    outPos[j * 3 + 2] = pos[src * 3 + 2];
    outUv[j * 2] = uv[src * 2];
    outUv[j * 2 + 1] = uv[src * 2 + 1];
  }

  const outIdx = new Uint32Array(idx.length);
  for (let k = 0; k < idx.length; k++) {
    outIdx[k] = remap[idx[k]];
  }
  return { positions: outPos, uvs: outUv, indices: outIdx };
}

/** Center mesh at bounding-box midpoint and scale mean radius to targetRadius (0 = keep scale). */
export function centerAndScale(
  pos: Float64Array,
  targetRadius: number,
): { positions: Float64Array; sourceMeanRadius: number; scaleFactor: number; outputMeanRadius: number } {
  const n = pos.length / 3;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let rawRadSum = 0;

  for (let i = 0; i < n; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
    rawRadSum += Math.hypot(x, y, z);
  }

  const cx = (maxX + minX) * 0.5;
  const cy = (maxY + minY) * 0.5;
  const cz = (maxZ + minZ) * 0.5;

  const centered = new Float64Array(pos.length);
  let cenRadSum = 0;
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3] - cx;
    const y = pos[i * 3 + 1] - cy;
    const z = pos[i * 3 + 2] - cz;
    centered[i * 3] = x;
    centered[i * 3 + 1] = y;
    centered[i * 3 + 2] = z;
    cenRadSum += Math.hypot(x, y, z);
  }

  const meanCenRad = n > 0 ? cenRadSum / n : 1;
  const scaleFactor = targetRadius > 0 && meanCenRad > 1e-9 ? targetRadius / meanCenRad : 1.0;

  for (let i = 0; i < centered.length; i++) {
    centered[i] *= scaleFactor;
  }

  return {
    positions: centered,
    sourceMeanRadius: n > 0 ? rawRadSum / n : 0,
    scaleFactor,
    outputMeanRadius: meanCenRad * scaleFactor,
  };
}

/** Exact port of mobile_ball.py: fix_winding(pos, idx). */
export function fixWinding(
  pos: Float64Array,
  idx: Uint32Array,
): { indices: Uint32Array; flippedCount: number; totalTriangles: number } {
  const out = new Uint32Array(idx);
  const tris = Math.floor(out.length / 3);
  let flipped = 0;

  for (let t = 0; t < tris; t++) {
    const ia = out[t * 3] * 3;
    const ib = out[t * 3 + 1] * 3;
    const ic = out[t * 3 + 2] * 3;
    const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
    const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
    const cx = pos[ic], cy = pos[ic + 1], cz = pos[ic + 2];

    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;

    const dot = nx * (ax + bx + cx) + ny * (ay + by + cy) + nz * (az + bz + cz);
    if (dot < 0) {
      const tmp = out[t * 3 + 1];
      out[t * 3 + 1] = out[t * 3 + 2];
      out[t * 3 + 2] = tmp;
      flipped++;
    }
  }

  return { indices: out, flippedCount: flipped, totalTriangles: tris };
}

/** Exact port of mobile_ball.py: smooth_normals(pos, idx). */
export function computeSmoothNormals(pos: Float64Array, idx: Uint32Array): Float64Array {
  const n = pos.length / 3;
  const pidMap = new Map<string, number>();
  const pid = new Uint32Array(n);
  let groupCount = 0;

  for (let i = 0; i < n; i++) {
    const key = `${roundTo(pos[i * 3], 4)}_${roundTo(pos[i * 3 + 1], 4)}_${roundTo(pos[i * 3 + 2], 4)}`;
    let g = pidMap.get(key);
    if (g === undefined) {
      g = groupCount++;
      pidMap.set(key, g);
    }
    pid[i] = g;
  }

  const acc = new Float64Array(groupCount * 3);
  const tris = Math.floor(idx.length / 3);
  for (let t = 0; t < tris; t++) {
    const i0 = idx[t * 3];
    const i1 = idx[t * 3 + 1];
    const i2 = idx[t * 3 + 2];
    const ax = pos[i0 * 3], ay = pos[i0 * 3 + 1], az = pos[i0 * 3 + 2];
    const bx = pos[i1 * 3], by = pos[i1 * 3 + 1], bz = pos[i1 * 3 + 2];
    const cx = pos[i2 * 3], cy = pos[i2 * 3 + 1], cz = pos[i2 * 3 + 2];

    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const fx = e1y * e2z - e1z * e2y;
    const fy = e1z * e2x - e1x * e2z;
    const fz = e1x * e2y - e1y * e2x;

    for (const vi of [i0, i1, i2]) {
      const g = pid[vi] * 3;
      acc[g] += fx;
      acc[g + 1] += fy;
      acc[g + 2] += fz;
    }
  }

  const nrm = new Float64Array(n * 3);
  let negCount = 0;
  for (let i = 0; i < n; i++) {
    const g = pid[i] * 3;
    let nx = acc[g], ny = acc[g + 1], nz = acc[g + 2];
    const ln = Math.hypot(nx, ny, nz);
    const px = pos[i * 3], py = pos[i * 3 + 1], pz = pos[i * 3 + 2];
    if (ln > 1e-12) {
      nx /= ln;
      ny /= ln;
      nz /= ln;
    } else {
      const pl = Math.max(Math.hypot(px, py, pz), 1e-9);
      nx = px / pl;
      ny = py / pl;
      nz = pz / pl;
    }
    nrm[i * 3] = nx;
    nrm[i * 3 + 1] = ny;
    nrm[i * 3 + 2] = nz;
    if (nx * px + ny * py + nz * pz < 0) negCount++;
  }

  if (n > 0 && negCount / n > 0.5) {
    for (let i = 0; i < nrm.length; i++) nrm[i] = -nrm[i];
  }
  return nrm;
}

/** Exact port of mobile_ball.py: tangents(pos, uv, nrm, idx). */
export function computeTangents(
  pos: Float64Array,
  uv: Float64Array,
  nrm: Float64Array,
  idx: Uint32Array,
): Float64Array {
  const n = pos.length / 3;
  const acc = new Float64Array(n * 3);
  const tris = Math.floor(idx.length / 3);

  for (let t = 0; t < tris; t++) {
    const i0 = idx[t * 3];
    const i1 = idx[t * 3 + 1];
    const i2 = idx[t * 3 + 2];
    const e1x = pos[i1 * 3] - pos[i0 * 3];
    const e1y = pos[i1 * 3 + 1] - pos[i0 * 3 + 1];
    const e1z = pos[i1 * 3 + 2] - pos[i0 * 3 + 2];
    const e2x = pos[i2 * 3] - pos[i0 * 3];
    const e2y = pos[i2 * 3 + 1] - pos[i0 * 3 + 1];
    const e2z = pos[i2 * 3 + 2] - pos[i0 * 3 + 2];

    const d1u = uv[i1 * 2] - uv[i0 * 2];
    const d1v = uv[i1 * 2 + 1] - uv[i0 * 2 + 1];
    const d2u = uv[i2 * 2] - uv[i0 * 2];
    const d2v = uv[i2 * 2 + 1] - uv[i0 * 2 + 1];

    let r = d1u * d2v - d2u * d1v;
    if (Math.abs(r) < 1e-12) r = 1e-12;
    const invR = 1.0 / r;
    const tx = (e1x * d2v - e2x * d1v) * invR;
    const ty = (e1y * d2v - e2y * d1v) * invR;
    const tz = (e1z * d2v - e2z * d1v) * invR;

    for (const vi of [i0, i1, i2]) {
      acc[vi * 3] += tx;
      acc[vi * 3 + 1] += ty;
      acc[vi * 3 + 2] += tz;
    }
  }

  const out = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    const nx = nrm[i * 3], ny = nrm[i * 3 + 1], nz = nrm[i * 3 + 2];
    let tx = acc[i * 3], ty = acc[i * 3 + 1], tz = acc[i * 3 + 2];
    const dot = tx * nx + ty * ny + tz * nz;
    tx -= nx * dot;
    ty -= ny * dot;
    tz -= nz * dot;
    const ln = Math.hypot(tx, ty, tz);
    if (ln > 1e-9) {
      out[i * 3] = tx / ln;
      out[i * 3 + 1] = ty / ln;
      out[i * 3 + 2] = tz / ln;
    } else {
      // Fallback: cross(nrm, (0,0,1)) else cross(nrm, (0,1,0))
      let ax = ny * 1 - nz * 0;
      let ay = nz * 0 - nx * 1;
      let az = nx * 0 - ny * 0;
      let al = Math.hypot(ax, ay, az);
      if (al <= 1e-3) {
        ax = ny * 0 - nz * 1;
        ay = nz * 0 - nx * 0;
        az = nx * 1 - ny * 0;
        al = Math.max(Math.hypot(ax, ay, az), 1e-9);
      }
      out[i * 3] = ax / al;
      out[i * 3 + 1] = ay / al;
      out[i * 3 + 2] = az / al;
    }
  }
  return out;
}

/** Exact port of slot_finder.py: uv_sphere(n_lat=24, n_lon=48, radius=10.0). */
export function generateUvSphere(
  nLat = 24,
  nLon = 48,
  radius = STOCK_RADIUS,
): MeshData {
  const numVerts = (nLat + 1) * (nLon + 1);
  const positions = new Float64Array(numVerts * 3);
  const uvs = new Float64Array(numVerts * 2);

  let vi = 0;
  for (let i = 0; i <= nLat; i++) {
    const th = (i / nLat) * Math.PI;
    const sinT = Math.sin(th);
    const cosT = Math.cos(th);
    for (let j = 0; j <= nLon; j++) {
      const ph = (j / nLon) * Math.PI * 2;
      positions[vi * 3] = sinT * Math.sin(ph) * radius;
      positions[vi * 3 + 1] = cosT * radius;
      positions[vi * 3 + 2] = sinT * Math.cos(ph) * radius;
      uvs[vi * 2] = ph / (Math.PI * 2);
      uvs[vi * 2 + 1] = th / Math.PI;
      vi++;
    }
  }

  const idxList: number[] = [];
  const w = nLon + 1;
  for (let i = 0; i < nLat; i++) {
    for (let j = 0; j < nLon; j++) {
      const a = i * w + j;
      const b = i * w + j + 1;
      const c = (i + 1) * w + j;
      const d = (i + 1) * w + j + 1;
      if (i > 0) idxList.push(a, c, b);
      if (i < nLat - 1) idxList.push(b, c, d);
    }
  }

  return {
    positions,
    uvs,
    indices: new Uint32Array(idxList),
    hasOriginalUvs: true,
    sourceName: 'FIFA Sphere (Built-in)',
    sourceFormat: 'UV Sphere',
    warnings: [],
  };
}

/** Generate clean equirectangular spherical UVs for models lacking TEXCOORD_0 (e.g. STL). */
export function generateSphericalUvs(pos: Float64Array): Float64Array {
  const n = pos.length / 3;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;

  const uvs = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3] - cx;
    const y = pos[i * 3 + 1] - cy;
    const z = pos[i * 3 + 2] - cz;
    const r = Math.max(Math.hypot(x, y, z), 1e-9);
    const phi = Math.atan2(x, z); // [-pi, pi]
    const theta = Math.acos(Math.max(-1, Math.min(1, y / r))); // [0, pi]
    uvs[i * 2] = (phi / (2 * Math.PI) + 1) % 1;
    uvs[i * 2 + 1] = theta / Math.PI;
  }
  return uvs;
}

/** Generate a sleek modern match-ball demo texture + panel-seam normal map (32-panel inspired). */
export function generateDemoBallAssets(size = 512): {
  mesh: MeshData;
  color: RgbaImage;
  normal: RgbaImage;
} {
  // 12 icosahedron vertices (pentagon centers on the unit sphere)
  const phi = (1 + Math.sqrt(5)) / 2;
  const rawCenters: [number, number, number][] = [
    [-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0],
    [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi],
    [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1],
  ];
  const pentCenters = rawCenters.map(([x, y, z]) => {
    const l = Math.hypot(x, y, z);
    return [x / l, y / l, z / l] as [number, number, number];
  });

  // 20 icosahedron face centers (hexagon centers)
  const hexCenters: [number, number, number][] = [];
  const faces = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  for (const [a, b, c] of faces) {
    const x = pentCenters[a][0] + pentCenters[b][0] + pentCenters[c][0];
    const y = pentCenters[a][1] + pentCenters[b][1] + pentCenters[c][1];
    const z = pentCenters[a][2] + pentCenters[b][2] + pentCenters[c][2];
    const l = Math.hypot(x, y, z);
    hexCenters.push([x / l, y / l, z / l]);
  }

  const allSites = [
    ...pentCenters.map((v) => ({ v, isPent: true })),
    ...hexCenters.map((v) => ({ v, isPent: false })),
  ];

  const colorData = new Uint8ClampedArray(size * size * 4);
  const heightMap = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const vCoord = (y + 0.5) / size;
    const th = vCoord * Math.PI;
    const sinT = Math.sin(th);
    const cosT = Math.cos(th);
    for (let x = 0; x < size; x++) {
      const uCoord = (x + 0.5) / size;
      const ph = uCoord * Math.PI * 2;
      const sx = sinT * Math.sin(ph);
      const sy = cosT;
      const sz = sinT * Math.cos(ph);

      // Find nearest and second nearest Voronoi site on unit sphere (maximizing dot product)
      let best1 = -2, best2 = -2;
      let bestIdx = 0;
      for (let i = 0; i < allSites.length; i++) {
        const s = allSites[i].v;
        // Slightly weight pentagons so the classic truncated-icosahedron proportions look crisp
        const bias = allSites[i].isPent ? 0.014 : 0.0;
        const d = sx * s[0] + sy * s[1] + sz * s[2] + bias;
        if (d > best1) {
          best2 = best1;
          best1 = d;
          bestIdx = i;
        } else if (d > best2) {
          best2 = d;
        }
      }

      const seamDist = best1 - best2; // 0 at seam
      const isPent = allSites[bestIdx].isPent;
      const idx = (y * size + x) * 4;

      // Subtle leather pebble micro-grain
      const grain = Math.sin(sx * 95 + sy * 83) * Math.cos(sz * 91 - sy * 77) * 0.5 + 0.5;
      const seamFactor = Math.max(0, Math.min(1, seamDist / 0.018));

      // Modern tournament ball palette: pearl white panels, deep carbon pentagons, emerald accent trim
      let r: number, g: number, b: number;
      if (seamDist < 0.0045) {
        // Dark stitched groove
        r = 22; g = 26; b = 32;
      } else if (isPent) {
        if (seamDist < 0.015) {
          // Pitch-emerald inner trim ring
          r = 16; g = 232; b = 138;
        } else {
          // Carbon geometric dark panel
          r = 20 + grain * 10;
          g = 25 + grain * 12;
          b = 34 + grain * 14;
        }
      } else {
        // Pearl white hexagon panel with subtle contour shimmer
        const tint = 236 + grain * 14;
        r = tint;
        g = tint + 2;
        b = Math.min(255, tint + 6);
      }

      colorData[idx] = Math.round(r);
      colorData[idx + 1] = Math.round(g);
      colorData[idx + 2] = Math.round(b);
      colorData[idx + 3] = 255;

      heightMap[y * size + x] = seamFactor * 0.85 + grain * 0.15;
    }
  }

  // Derive tangent-space normal map from heightMap
  const normalData = new Uint8ClampedArray(size * size * 4);
  const strength = 3.2;
  for (let y = 0; y < size; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(size - 1, y + 1);
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = (heightMap[y * size + xp] - heightMap[y * size + xm]) * strength;
      const dy = (heightMap[yp * size + x] - heightMap[ym * size + x]) * strength;
      let nx = -dx, ny = -dy, nz = 1.0;
      const len = Math.hypot(nx, ny, nz);
      nx /= len; ny /= len;
      const idx = (y * size + x) * 4;
      normalData[idx] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      normalData[idx + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
      normalData[idx + 2] = 255;
      normalData[idx + 3] = 255;
    }
  }

  return {
    mesh: generateUvSphere(28, 56, STOCK_RADIUS),
    color: { width: size, height: size, data: colorData, name: 'demo_pro_ball_color.png', sourceFormat: 'Procedural' },
    normal: { width: size, height: size, data: normalData, name: 'demo_pro_ball_normal.png', sourceFormat: 'Procedural' },
  };
}
