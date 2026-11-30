/**
 * Pure-TS Terrain, GIS, Medical Volume & VTK Unstructured Grid Importers:
 * - `.hgt` — NASA SRTM digital elevation tiles (big-endian int16 square grid)
 * - `.asc` — Esri ASCII Grid terrain elevation
 * - `.dem` — USGS ASCII Digital Elevation Model (Type A/B records & grid fallback)
 * - `.cityjson` — OGC CityJSON 3D city models (v1.0 / v1.1 / v2.0)
 * - `.gml` — OGC CityGML 3D building polygons (`<gml:posList>` / `<gml:coordinates>`)
 * - `.vtu` — VTK XML UnstructuredGrid (ASCII & inline base64 binary cells)
 * - `.nrrd` — 3D Slicer NRRD medical volume (raw / gzip / ascii -> 2D heightfield or 3D iso-surface)
 * - `.nii` / `.nii.gz` — NIfTI-1 MRI/CT brain scan volume -> 3D iso-surface mesh
 */
import * as pako from 'pako';
import { generateSphericalUvs } from './geometry';
import type { MeshData } from './types';

export const TERRAIN_MEDICAL_EXTENSIONS = [
  '.vtu',
  '.cityjson',
  '.gml',
  '.dem',
  '.hgt',
  '.asc',
  '.nrrd',
  '.nii',
  '.nii.gz',
] as const;

function finalizeTerrainMesh(
  positions: Float64Array,
  uvs: Float64Array | null,
  indices: Uint32Array,
  sourceName: string,
  sourceFormat: string,
): MeshData {
  if (positions.length < 9 || indices.length < 3) {
    throw new Error(`No triangle geometry extracted from "${sourceName}"`);
  }
  const hasOriginalUvs = Boolean(uvs && uvs.length === (positions.length / 3) * 2);
  const finalUvs = hasOriginalUvs ? uvs! : generateSphericalUvs(positions);
  return {
    positions,
    uvs: finalUvs,
    indices,
    hasOriginalUvs,
    sourceName,
    sourceFormat,
    warnings: [],
  };
}

function buildHeightfieldMesh(
  grid: Float32Array,
  cols: number,
  rows: number,
  sourceName: string,
  sourceFormat: string,
  cellSize = 1,
  noData = -32768,
): MeshData {
  // Decimate large terrain grids to <= 128x128 for crisp, responsive real-time rendering
  const maxDim = 128;
  const stepX = Math.max(1, Math.ceil((cols - 1) / maxDim));
  const stepY = Math.max(1, Math.ceil((rows - 1) / maxDim));
  const outCols = Math.max(2, Math.floor((cols - 1) / stepX) + 1);
  const outRows = Math.max(2, Math.floor((rows - 1) / stepY) + 1);

  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < grid.length; i++) {
    const v = grid[i];
    if (Number.isFinite(v) && Math.abs(v - noData) > 1e-3 && v > -32000) {
      if (v < minZ) minZ = v;
      if (v > maxZ) maxZ = v;
    }
  }
  if (!Number.isFinite(minZ)) {
    minZ = 0;
    maxZ = 1;
  }
  const spanXY = Math.max(1e-6, Math.max(cols - 1, rows - 1) * cellSize);
  const elevSpan = Math.max(1e-6, maxZ - minZ);
  // Keep vertical relief well-proportioned (roughly 15–30% of horizontal span)
  const heightNorm = Math.min(0.35, Math.max(0.05, elevSpan / spanXY)) * (2.0 / elevSpan);

  const positions = new Float64Array(outCols * outRows * 3);
  const uvs = new Float64Array(outCols * outRows * 2);

  for (let r = 0; r < outRows; r++) {
    const sr = Math.min(rows - 1, r * stepY);
    const v = r / Math.max(1, outRows - 1);
    for (let c = 0; c < outCols; c++) {
      const sc = Math.min(cols - 1, c * stepX);
      const u = c / Math.max(1, outCols - 1);
      const rawZ = grid[sr * cols + sc];
      const zVal = Number.isFinite(rawZ) && Math.abs(rawZ - noData) > 1e-3 && rawZ > -32000 ? rawZ : minZ;
      const vi = r * outCols + c;
      positions[vi * 3] = (u - 0.5) * 2.0;
      positions[vi * 3 + 1] = (zVal - minZ) * heightNorm;
      positions[vi * 3 + 2] = (v - 0.5) * 2.0;
      uvs[vi * 2] = u;
      uvs[vi * 2 + 1] = v;
    }
  }

  const quads = (outCols - 1) * (outRows - 1);
  const indices = new Uint32Array(quads * 6);
  let p = 0;
  for (let r = 0; r < outRows - 1; r++) {
    for (let c = 0; c < outCols - 1; c++) {
      const a = r * outCols + c;
      const b = a + 1;
      const d = (r + 1) * outCols + c;
      const e = d + 1;
      indices[p++] = a;
      indices[p++] = d;
      indices[p++] = b;
      indices[p++] = b;
      indices[p++] = d;
      indices[p++] = e;
    }
  }

  return finalizeTerrainMesh(positions, uvs, indices, sourceName, sourceFormat);
}

// ============================================================================
// 1. NASA SRTM Elevation Tile (.hgt)
// ============================================================================
export function parseHgtFile(bytes: Uint8Array, sourceName: string): MeshData {
  const numSamples = Math.floor(bytes.byteLength / 2);
  const dim = Math.round(Math.sqrt(numSamples));
  if (dim < 2 || dim * dim * 2 > bytes.byteLength) {
    throw new Error(`"${sourceName}" is not a valid square SRTM .hgt elevation grid (${bytes.byteLength} bytes)`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const grid = new Float32Array(dim * dim);
  for (let i = 0; i < dim * dim; i++) {
    grid[i] = dv.getInt16(i * 2, false);
  }
  return buildHeightfieldMesh(grid, dim, dim, sourceName, `NASA SRTM (${dim}x${dim} .hgt)`, 30, -32768);
}

// ============================================================================
// 2. Esri ASCII Grid (.asc)
// ============================================================================
export function parseAscGrid(text: string, sourceName: string): MeshData {
  const lines = text.split(/\r?\n/);
  let cols = 0;
  let rows = 0;
  let cellSize = 1;
  let noData = -9999;
  let dataStart = 0;

  for (let i = 0; i < Math.min(lines.length, 16); i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const m = /^([a-zA-Z_]+)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)$/.exec(trimmed);
    if (!m) {
      dataStart = i;
      break;
    }
    const key = m[1].toLowerCase();
    const val = parseFloat(m[2]);
    if (key === 'ncols') cols = Math.round(val);
    else if (key === 'nrows') rows = Math.round(val);
    else if (key === 'cellsize') cellSize = val || 1;
    else if (key === 'nodata_value') noData = val;
    dataStart = i + 1;
  }

  if (cols < 2 || rows < 2) {
    throw new Error(`Invalid Esri ASCII Grid header in "${sourceName}" (ncols=${cols}, nrows=${rows})`);
  }

  const grid = new Float32Array(cols * rows);
  let idx = 0;
  for (let i = dataStart; i < lines.length && idx < grid.length; i++) {
    const parts = lines[i].trim().split(/\s+/);
    for (const s of parts) {
      if (!s) continue;
      grid[idx++] = parseFloat(s);
      if (idx >= grid.length) break;
    }
  }
  return buildHeightfieldMesh(grid, cols, rows, sourceName, `Esri ASCII Grid (${cols}x${rows})`, cellSize, noData);
}

// ============================================================================
// 3. USGS ASCII Digital Elevation Model (.dem)
// ============================================================================
export function parseDemFile(text: string, sourceName: string): MeshData {
  // Check for standard USGS 1024-byte ASCII DEM header + Type B profiles
  if (text.length >= 1024) {
    const numColsStr = text.slice(858, 864).trim();
    const numCols = parseInt(numColsStr, 10);
    if (numCols >= 2 && numCols <= 4096) {
      const profiles: number[][] = [];
      let maxRows = 0;
      const body = text.slice(1024).trim().split(/\s+/);
      let bp = 0;
      while (bp + 9 < body.length && profiles.length < numCols) {
        // Type B profile header: rowId, colId, mRows, nCols, x0, y0, datum, minZ, maxZ
        const mRows = parseInt(body[bp + 2], 10);
        if (!Number.isFinite(mRows) || mRows < 2 || mRows > 8192) break;
        bp += 9;
        const col: number[] = [];
        for (let r = 0; r < mRows && bp < body.length; r++) {
          col.push(parseFloat(body[bp++]) || 0);
        }
        if (col.length > maxRows) maxRows = col.length;
        profiles.push(col);
      }
      if (profiles.length >= 2 && maxRows >= 2) {
        const cols = profiles.length;
        const rows = maxRows;
        const grid = new Float32Array(cols * rows);
        for (let c = 0; c < cols; c++) {
          const p = profiles[c];
          for (let r = 0; r < rows; r++) {
            const sr = Math.min(p.length - 1, Math.round((r / (rows - 1)) * (p.length - 1)));
            grid[(rows - 1 - r) * cols + c] = p[sr] ?? 0;
          }
        }
        return buildHeightfieldMesh(grid, cols, rows, sourceName, `USGS DEM (${cols}x${rows})`);
      }
    }
  }

  // Fallback: whitespace-separated numeric elevation matrix (e.g. simple ASCII DEM / XYZ grid)
  const matrix: number[][] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^[#;a-zA-Z]/.test(trimmed)) continue;
    const nums = trimmed.split(/[\s,]+/).map(Number).filter(Number.isFinite);
    if (nums.length >= 2) matrix.push(nums);
  }
  if (matrix.length >= 2) {
    const cols = Math.min(...matrix.map((r) => r.length));
    const rows = matrix.length;
    const grid = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) grid[r * cols + c] = matrix[r][c];
    }
    return buildHeightfieldMesh(grid, cols, rows, sourceName, `DEM Elevation (${cols}x${rows})`);
  }

  throw new Error(`Could not parse elevation profiles from DEM "${sourceName}"`);
}

// ============================================================================
// 4. OGC CityJSON (.cityjson)
// ============================================================================
export function parseCityJson(text: string, sourceName: string): MeshData {
  const doc = JSON.parse(text) as {
    type?: string;
    vertices?: number[][];
    transform?: { scale?: number[]; translate?: number[] };
    CityObjects?: Record<string, { geometry?: Array<{ type?: string; boundaries?: unknown }> }>;
  };
  if (!Array.isArray(doc.vertices) || doc.vertices.length < 3) {
    throw new Error(`CityJSON "${sourceName}" has no vertices array`);
  }
  const scale = doc.transform?.scale ?? [1, 1, 1];
  const trans = doc.transform?.translate ?? [0, 0, 0];

  const verts = doc.vertices.map((v) => [
    v[0] * (scale[0] ?? 1) + (trans[0] ?? 0),
    v[2] * (scale[2] ?? 1) + (trans[2] ?? 0), // Z-up -> Y-up
    -(v[1] * (scale[1] ?? 1) + (trans[1] ?? 0)),
  ]);

  // Center around mean so large UTM/geodetic coordinates don't lose float32 precision
  let cx = 0, cy = 0, cz = 0;
  for (const v of verts) { cx += v[0]; cy += v[1]; cz += v[2]; }
  cx /= verts.length; cy /= verts.length; cz /= verts.length;

  const positions = new Float64Array(verts.length * 3);
  for (let i = 0; i < verts.length; i++) {
    positions[i * 3] = verts[i][0] - cx;
    positions[i * 3 + 1] = verts[i][1] - cy;
    positions[i * 3 + 2] = verts[i][2] - cz;
  }

  const indices: number[] = [];
  const emitRing = (ring: unknown) => {
    if (!Array.isArray(ring) || ring.length === 0) return;
    if (typeof ring[0] === 'number') {
      const r = ring as number[];
      if (r.length < 3) return;
      for (let i = 1; i + 1 < r.length; i++) {
        indices.push(r[0], r[i], r[i + 1]);
      }
    } else if (Array.isArray(ring[0]) && typeof ring[0][0] === 'number') {
      // Surface = [exteriorRing, ...holeRings]: triangulate exterior ring
      emitRing(ring[0]);
    } else {
      // Solid / MultiSolid / CompositeSolid / MultiSurface container (can have length 1!)
      for (const sub of ring) emitRing(sub);
    }
  };

  for (const obj of Object.values(doc.CityObjects ?? {})) {
    for (const geom of obj.geometry ?? []) {
      emitRing(geom.boundaries);
    }
  }

  return finalizeTerrainMesh(positions, null, new Uint32Array(indices), sourceName, 'OGC CityJSON (.cityjson)');
}

// ============================================================================
// 5. OGC CityGML (.gml)
// ============================================================================
export function parseGmlFile(text: string, sourceName: string): MeshData {
  const posList: number[] = [];
  const idxList: number[] = [];

  // Match <gml:posList>...</gml:posList> and <gml:coordinates>...</gml:coordinates>
  const re = /<(?:[a-zA-Z0-9_-]+:)?(?:posList|coordinates)\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?(?:posList|coordinates)>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const nums = match[1].trim().split(/[\s,]+/).map(Number).filter(Number.isFinite);
    const nPts = Math.floor(nums.length / 3);
    if (nPts < 3) continue;
    // Strip duplicated closing vertex if present
    let count = nPts;
    if (
      count >= 4 &&
      Math.abs(nums[0] - nums[(count - 1) * 3]) < 1e-6 &&
      Math.abs(nums[1] - nums[(count - 1) * 3 + 1]) < 1e-6 &&
      Math.abs(nums[2] - nums[(count - 1) * 3 + 2]) < 1e-6
    ) {
      count--;
    }
    if (count < 3) continue;
    const base = posList.length / 3;
    for (let i = 0; i < count; i++) {
      // Z-up -> Y-up
      posList.push(nums[i * 3], nums[i * 3 + 2], -nums[i * 3 + 1]);
    }
    for (let i = 1; i + 1 < count; i++) {
      idxList.push(base, base + i, base + i + 1);
    }
  }

  if (posList.length < 9) {
    throw new Error(`No 3D <gml:posList> polygons found in CityGML "${sourceName}"`);
  }

  // Re-center geodetic coordinates
  const vCount = posList.length / 3;
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < vCount; i++) {
    cx += posList[i * 3]; cy += posList[i * 3 + 1]; cz += posList[i * 3 + 2];
  }
  cx /= vCount; cy /= vCount; cz /= vCount;
  const positions = new Float64Array(posList.length);
  for (let i = 0; i < vCount; i++) {
    positions[i * 3] = posList[i * 3] - cx;
    positions[i * 3 + 1] = posList[i * 3 + 1] - cy;
    positions[i * 3 + 2] = posList[i * 3 + 2] - cz;
  }

  return finalizeTerrainMesh(positions, null, new Uint32Array(idxList), sourceName, 'OGC CityGML (.gml)');
}

// ============================================================================
// 6. VTK XML UnstructuredGrid (.vtu)
// ============================================================================
function decodeVtuDataArray(tagAttrs: string, body: string): number[] {
  const fmtMatch = /format\s*=\s*["']([^"']+)["']/i.exec(tagAttrs);
  const typeMatch = /type\s*=\s*["']([^"']+)["']/i.exec(tagAttrs);
  const fmt = (fmtMatch?.[1] ?? 'ascii').toLowerCase();
  const dtype = (typeMatch?.[1] ?? 'Float32').toLowerCase();

  if (fmt === 'ascii') {
    return body.trim().split(/\s+/).map(Number).filter(Number.isFinite);
  }
  if (fmt === 'binary') {
    const clean = body.replace(/\s+/g, '');
    const binStr = atob(clean);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
    // VTK inline binary DataArray starts with a 4-byte uint32 byte-length header
    const payload = bytes.byteLength > 4 ? bytes.subarray(4) : bytes;
    const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const out: number[] = [];
    if (dtype === 'float64') {
      for (let o = 0; o + 8 <= payload.byteLength; o += 8) out.push(dv.getFloat64(o, true));
    } else if (dtype === 'float32') {
      for (let o = 0; o + 4 <= payload.byteLength; o += 4) out.push(dv.getFloat32(o, true));
    } else if (dtype === 'int64' || dtype === 'uint64') {
      for (let o = 0; o + 8 <= payload.byteLength; o += 8) out.push(Number(dv.getBigInt64(o, true)));
    } else if (dtype === 'int32' || dtype === 'uint32') {
      for (let o = 0; o + 4 <= payload.byteLength; o += 4) out.push(dv.getInt32(o, true));
    } else if (dtype === 'uint8' || dtype === 'int8') {
      for (let o = 0; o < payload.byteLength; o++) out.push(payload[o]);
    }
    return out;
  }
  return [];
}

export function parseVtuFile(text: string, sourceName: string): MeshData {
  const pointsSec = /<Points>([\s\S]*?)<\/Points>/i.exec(text)?.[1] ?? '';
  const cellsSec = /<Cells>([\s\S]*?)<\/Cells>/i.exec(text)?.[1] ?? '';
  const daRe = /<DataArray\b([^>]*)>([\s\S]*?)<\/DataArray>/gi;

  const ptMatch = daRe.exec(pointsSec);
  if (!ptMatch) throw new Error(`No <Points><DataArray> found in VTU "${sourceName}"`);
  const pts = decodeVtuDataArray(ptMatch[1], ptMatch[2]);
  if (pts.length < 9) throw new Error(`VTU "${sourceName}" contains fewer than 3 vertices`);

  let conn: number[] = [];
  let offsets: number[] = [];
  let types: number[] = [];
  daRe.lastIndex = 0;
  let cm: RegExpExecArray | null;
  while ((cm = daRe.exec(cellsSec)) !== null) {
    const name = /Name\s*=\s*["']([^"']+)["']/i.exec(cm[1])?.[1]?.toLowerCase() ?? '';
    const arr = decodeVtuDataArray(cm[1], cm[2]);
    if (name === 'connectivity') conn = arr;
    else if (name === 'offsets') offsets = arr;
    else if (name === 'types') types = arr;
  }

  const indices: number[] = [];
  const pushFace = (vs: number[]) => {
    for (let i = 1; i + 1 < vs.length; i++) indices.push(vs[0], vs[i], vs[i + 1]);
  };

  let prev = 0;
  for (let c = 0; c < offsets.length; c++) {
    const end = offsets[c];
    const cell = conn.slice(prev, end);
    prev = end;
    const t = types[c] ?? 5;
    if (t === 5 && cell.length >= 3) {
      indices.push(cell[0], cell[1], cell[2]);
    } else if ((t === 9 || t === 7) && cell.length >= 3) {
      pushFace(cell);
    } else if (t === 10 && cell.length >= 4) {
      // Tetrahedron (4 triangles)
      const [a, b, d, e] = cell;
      indices.push(a, c === -1 ? b : d, b, a, b, e, b, d, e, d, a, e);
    } else if (t === 12 && cell.length >= 8) {
      // Hexahedron (6 quads -> 12 triangles)
      const [v0, v1, v2, v3, v4, v5, v6, v7] = cell;
      pushFace([v0, v3, v2, v1]);
      pushFace([v4, v5, v6, v7]);
      pushFace([v0, v1, v5, v4]);
      pushFace([v2, v3, v7, v6]);
      pushFace([v0, v4, v7, v3]);
      pushFace([v1, v2, v6, v5]);
    } else if (cell.length >= 3) {
      pushFace(cell);
    }
  }

  const positions = new Float64Array(pts);
  return finalizeTerrainMesh(positions, null, new Uint32Array(indices), sourceName, 'VTK UnstructuredGrid (.vtu)');
}

// ============================================================================
// 7. 3D Volume Iso-Surface Extractor (Shared by .nrrd and .nii / .nii.gz)
// ============================================================================
function extractVolumeIsoSurface(
  rawVol: Float32Array,
  nx: number,
  ny: number,
  nz: number,
  sourceName: string,
  sourceFormat: string,
): MeshData {
  // Downsample large medical volumes to <= 48^3 so mesh extraction stays instant in browser
  const maxD = 48;
  const sx = Math.max(1, Math.ceil(nx / maxD));
  const sy = Math.max(1, Math.ceil(ny / maxD));
  const sz = Math.max(1, Math.ceil(nz / maxD));
  const dx = Math.max(1, Math.floor(nx / sx));
  const dy = Math.max(1, Math.floor(ny / sy));
  const dz = Math.max(1, Math.floor(nz / sz));

  const vol = new Float32Array(dx * dy * dz);
  let minV = Infinity;
  let maxV = -Infinity;
  for (let z = 0; z < dz; z++) {
    for (let y = 0; y < dy; y++) {
      for (let x = 0; x < dx; x++) {
        const v = rawVol[(z * sz) * nx * ny + (y * sy) * nx + x * sx] || 0;
        vol[z * dx * dy + y * dx + x] = v;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
    }
  }
  const threshold = minV + (maxV - minV) * 0.35;
  const isSolid = (x: number, y: number, z: number): boolean => {
    if (x < 0 || y < 0 || z < 0 || x >= dx || y >= dy || z >= dz) return false;
    return vol[z * dx * dy + y * dx + x] > threshold;
  };

  const posList: number[] = [];
  const idxList: number[] = [];
  const scale = 2.0 / Math.max(dx, dy, dz);
  const hx = dx * 0.5;
  const hy = dy * 0.5;
  const hz = dz * 0.5;

  const emitQuad = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    p3: [number, number, number],
  ) => {
    const base = posList.length / 3;
    for (const p of [p0, p1, p2, p3]) {
      posList.push((p[0] - hx) * scale, (p[1] - hy) * scale, (p[2] - hz) * scale);
    }
    idxList.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  for (let z = 0; z < dz; z++) {
    for (let y = 0; y < dy; y++) {
      for (let x = 0; x < dx; x++) {
        if (!isSolid(x, y, z)) continue;
        if (!isSolid(x + 1, y, z)) emitQuad([x + 1, y, z], [x + 1, y + 1, z], [x + 1, y + 1, z + 1], [x + 1, y, z + 1]);
        if (!isSolid(x - 1, y, z)) emitQuad([x, y, z + 1], [x, y + 1, z + 1], [x, y + 1, z], [x, y, z]);
        if (!isSolid(x, y + 1, z)) emitQuad([x, y + 1, z], [x, y + 1, z + 1], [x + 1, y + 1, z + 1], [x + 1, y + 1, z]);
        if (!isSolid(x, y - 1, z)) emitQuad([x, y, z + 1], [x, y, z], [x + 1, y, z], [x + 1, y, z + 1]);
        if (!isSolid(x, y, z + 1)) emitQuad([x, y, z + 1], [x + 1, y, z + 1], [x + 1, y + 1, z + 1], [x, y + 1, z + 1]);
        if (!isSolid(x, y, z - 1)) emitQuad([x + 1, y, z], [x, y, z], [x, y + 1, z], [x + 1, y + 1, z]);
      }
    }
  }

  return finalizeTerrainMesh(new Float64Array(posList), null, new Uint32Array(idxList), sourceName, sourceFormat);
}

// ============================================================================
// 8. 3D Slicer NRRD (.nrrd)
// ============================================================================
export function parseNrrdFile(bytes: Uint8Array, sourceName: string): MeshData {
  // Find blank line (\n\n or \r\n\r\n) separating ASCII header from binary payload
  let headerEnd = -1;
  let dataStart = -1;
  for (let i = 0; i < Math.min(bytes.byteLength - 1, 16384); i++) {
    if (bytes[i] === 0x0a && bytes[i + 1] === 0x0a) {
      headerEnd = i;
      dataStart = i + 2;
      break;
    }
    if (i + 3 < bytes.byteLength && bytes[i] === 0x0d && bytes[i + 1] === 0x0a && bytes[i + 2] === 0x0d && bytes[i + 3] === 0x0a) {
      headerEnd = i;
      dataStart = i + 4;
      break;
    }
  }
  if (headerEnd < 0) throw new Error(`Invalid NRRD header in "${sourceName}" (missing blank line separator)`);

  const hdrText = new TextDecoder().decode(bytes.subarray(0, headerEnd));
  if (!hdrText.startsWith('NRRD')) throw new Error(`"${sourceName}" does not start with NRRD magic`);

  const fields = new Map<string, string>();
  for (const line of hdrText.split(/\r?\n/)) {
    if (!line || line.startsWith('#') || line.startsWith('NRRD')) continue;
    const idx = line.indexOf(':');
    if (idx > 0) fields.set(line.slice(0, idx).trim().toLowerCase(), line.slice(idx + 1).trim());
  }

  const sizes = (fields.get('sizes') ?? '').split(/\s+/).map(Number).filter((n) => n > 0);
  const dtype = (fields.get('type') ?? 'uint8').toLowerCase();
  const encoding = (fields.get('encoding') ?? 'raw').toLowerCase();
  const le = (fields.get('endian') ?? 'little').toLowerCase() !== 'big';
  if (sizes.length < 2) throw new Error(`NRRD "${sourceName}" requires at least 2 dimensions`);

  const nx = sizes[0];
  const ny = sizes[1];
  const nz = sizes[2] ?? 1;
  const totalVoxels = nx * ny * nz;
  const scalars = new Float32Array(totalVoxels);

  let payload = bytes.subarray(dataStart);
  if (encoding === 'gzip' || encoding === 'gz') {
    payload = pako.inflate(payload);
  }

  if (encoding === 'ascii' || encoding === 'txt' || encoding === 'text') {
    const nums = new TextDecoder().decode(payload).trim().split(/\s+/).map(Number);
    for (let i = 0; i < Math.min(totalVoxels, nums.length); i++) scalars[i] = nums[i] || 0;
  } else {
    const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    if (dtype.includes('float') || dtype === 'single') {
      for (let i = 0; i < totalVoxels && i * 4 + 4 <= payload.byteLength; i++) scalars[i] = dv.getFloat32(i * 4, le);
    } else if (dtype.includes('double')) {
      for (let i = 0; i < totalVoxels && i * 8 + 8 <= payload.byteLength; i++) scalars[i] = dv.getFloat64(i * 8, le);
    } else if (dtype.includes('short') || dtype.includes('int16')) {
      const unsigned = dtype.startsWith('u');
      for (let i = 0; i < totalVoxels && i * 2 + 2 <= payload.byteLength; i++) {
        scalars[i] = unsigned ? dv.getUint16(i * 2, le) : dv.getInt16(i * 2, le);
      }
    } else {
      for (let i = 0; i < totalVoxels && i < payload.byteLength; i++) scalars[i] = payload[i];
    }
  }

  if (nz <= 1) {
    return buildHeightfieldMesh(scalars, nx, ny, sourceName, `NRRD 2D Surface (${nx}x${ny})`);
  }
  return extractVolumeIsoSurface(scalars, nx, ny, nz, sourceName, `NRRD 3D Volume (${nx}x${ny}x${nz})`);
}

// ============================================================================
// 9. NIfTI-1 Medical Brain / MRI Volume (.nii / .nii.gz)
// ============================================================================
export function parseNiftiFile(bytes: Uint8Array, sourceName: string): MeshData {
  // Auto-inflate .nii.gz
  const raw = bytes.byteLength > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b ? pako.inflate(bytes) : bytes;
  if (raw.byteLength < 352) throw new Error(`"${sourceName}" is too small for a NIfTI-1 header (348 bytes)`);

  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const le = dv.getInt32(0, true) === 348;
  if (!le && dv.getInt32(0, false) !== 348) {
    throw new Error(`"${sourceName}" does not have a valid NIfTI-1 sizeof_hdr (348)`);
  }

  const nx = Math.max(1, dv.getInt16(42, le));
  const ny = Math.max(1, dv.getInt16(44, le));
  const nz = Math.max(1, dv.getInt16(46, le));
  const datatype = dv.getInt16(70, le); // 2=uint8, 4=int16, 8=int32, 16=float32, 64=float64, 512=uint16
  const voxOff = Math.max(352, Math.round(dv.getFloat32(108, le)) || 352);
  const totalVoxels = nx * ny * nz;
  if (totalVoxels <= 0 || totalVoxels > 256 * 1024 * 1024) {
    throw new Error(`Invalid NIfTI dimensions ${nx}x${ny}x${nz} in "${sourceName}"`);
  }

  const payload = raw.subarray(voxOff);
  const pdv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const scalars = new Float32Array(totalVoxels);

  if (datatype === 16) {
    for (let i = 0; i < totalVoxels && i * 4 + 4 <= payload.byteLength; i++) scalars[i] = pdv.getFloat32(i * 4, le);
  } else if (datatype === 64) {
    for (let i = 0; i < totalVoxels && i * 8 + 8 <= payload.byteLength; i++) scalars[i] = pdv.getFloat64(i * 8, le);
  } else if (datatype === 4 || datatype === 512) {
    for (let i = 0; i < totalVoxels && i * 2 + 2 <= payload.byteLength; i++) {
      scalars[i] = datatype === 512 ? pdv.getUint16(i * 2, le) : pdv.getInt16(i * 2, le);
    }
  } else if (datatype === 8) {
    for (let i = 0; i < totalVoxels && i * 4 + 4 <= payload.byteLength; i++) scalars[i] = pdv.getInt32(i * 4, le);
  } else {
    for (let i = 0; i < totalVoxels && i < payload.byteLength; i++) scalars[i] = payload[i];
  }

  if (nz <= 1) {
    return buildHeightfieldMesh(scalars, nx, ny, sourceName, `NIfTI 2D (${nx}x${ny})`);
  }
  return extractVolumeIsoSurface(scalars, nx, ny, nz, sourceName, `NIfTI MRI Volume (${nx}x${ny}x${nz})`);
}
