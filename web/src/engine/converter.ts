import JSZip from 'jszip';
import {
  centerAndScale,
  computeSmoothNormals,
  computeTangents,
  fixWinding,
  weldVertices,
} from './geometry';
import {
  buildMobileModelBytes,
  buildMobileTexturesBytes,
  readRx3Model,
  readRx3Textures,
} from './rx3';
import {
  generateMipChain,
  prepareColorTexture,
  prepareNormalTexture,
} from './textures';
import type {
  ConversionOptions,
  ConversionResult,
  MeshData,
  RgbaImage,
} from './types';

/** Full FIFA 16 Mobile ball RX3 conversion pipeline (exact port of fifa16_rx3/mobile_ball.py). */
export function convertToMobileRx3(
  mesh: MeshData,
  colorImg: RgbaImage,
  normalImg: RgbaImage | null,
  options: ConversionOptions,
): ConversionResult {
  const logs: string[] = [];
  const sourceVerts = mesh.positions.length / 3;
  const sourceTris = Math.floor(mesh.indices.length / 3);
  logs.push(`source: ${mesh.sourceName} (${mesh.sourceFormat}) — ${sourceVerts} verts, ${sourceTris} tris`);

  // Optional UV vertical flip
  let uvInput = mesh.uvs;
  if (options.flipV) {
    uvInput = new Float64Array(mesh.uvs.length);
    for (let i = 0; i < mesh.uvs.length; i += 2) {
      uvInput[i] = mesh.uvs[i];
      uvInput[i + 1] = 1.0 - mesh.uvs[i + 1];
    }
    logs.push('uv: flipped V coordinate (1 - v)');
  }

  // 1. Weld duplicate position+UV pairs
  const welded = weldVertices(mesh.positions, uvInput, mesh.indices);
  const weldedVerts = welded.positions.length / 3;

  // 2. Center at bounding-box center & scale mean radius
  const targetRadius = options.keepSourceScale ? 0 : options.radius;
  const scaled = centerAndScale(welded.positions, targetRadius);
  logs.push(
    `geometry: welded to ${weldedVerts} verts, scale x${scaled.scaleFactor.toFixed(4)} ` +
      `(radius ${scaled.sourceMeanRadius.toFixed(2)} -> ${scaled.outputMeanRadius.toFixed(2)})`,
  );

  // 3. Enforce outward CCW winding
  const wound = fixWinding(scaled.positions, welded.indices);
  logs.push(`winding: flipped ${wound.flippedCount} of ${wound.totalTriangles} triangles to outward CCW`);

  // 4. Smooth normals across UV seams + Gram-Schmidt tangents
  const nrm = computeSmoothNormals(scaled.positions, wound.indices);
  const tan = computeTangents(scaled.positions, welded.uvs, nrm, wound.indices);

  // 5. Build model RX3 binary
  const modelBytes = buildMobileModelBytes(
    scaled.positions,
    nrm,
    tan,
    welded.uvs,
    wound.indices,
  );

  // 6. Prepare textures & mip chains (RGBA8, format 3)
  const colPrepared = prepareColorTexture(colorImg, options.textureSize);
  const { image: nrmPrepared, dxt5nmDetected } = prepareNormalTexture(normalImg, options.textureSize, {
    autoDxt5nm: options.autoDxt5nm,
    flipY: options.flipNormalY,
  });
  if (dxt5nmDetected) {
    logs.push('normal: detected DXT5nm swizzle (X in alpha) — moved X to red channel');
  }
  if (!normalImg) {
    logs.push('normal: none supplied — generated flat tangent normal map (128, 128, 255)');
  }

  const colMips = generateMipChain(colPrepared);
  const nrmMips = generateMipChain(nrmPrepared);
  const textureBytes = buildMobileTexturesBytes([colMips, nrmMips]);

  const ballId = Math.max(0, Math.floor(options.ballId));
  const modelFileName = `ball_${ballId}.rx3`;
  const textureFileName = `ball_${ballId}_textures.rx3`;

  logs.push(
    `output: ${modelFileName} (${(modelBytes.byteLength / 1024).toFixed(1)} KB), ` +
      `${textureFileName} (${(textureBytes.byteLength / 1024).toFixed(1)} KB, ${colMips.length} mips)`,
  );

  // 7. Re-parse emitted binaries so preview & inspector show the EXACT compiled RX3 output
  const parsedModel = readRx3Model(modelBytes);
  const parsedTextures = readRx3Textures(textureBytes);

  return {
    modelBytes,
    textureBytes,
    modelFileName,
    textureFileName,
    parsedModel,
    parsedTextures,
    stats: {
      sourceVerts,
      sourceTris,
      weldedVerts,
      triangles: wound.totalTriangles,
      flippedTriangles: wound.flippedCount,
      scaleFactor: scaled.scaleFactor,
      sourceMeanRadius: scaled.sourceMeanRadius,
      outputMeanRadius: scaled.outputMeanRadius,
      dxt5nmDetected,
      usedFlatNormal: !normalImg,
      modelBytesSize: modelBytes.byteLength,
      textureBytesSize: textureBytes.byteLength,
      mipLevels: colMips.length,
    },
    logs,
  };
}

export async function buildBallZipBlob(
  result: ConversionResult,
  includeFolderPath: boolean,
): Promise<Blob> {
  return buildMultiSlotZipBlob(
    result.modelBytes,
    result.textureBytes,
    [parseInt(result.modelFileName.match(/(\d+)/)?.[1] ?? '1', 10) || 1],
    includeFolderPath,
  );
}

/**
 * Package one compiled ball (modelBytes + textureBytes) across 1 or many Ball IDs
 * (e.g. [1, 2, 3, ..., 50] -> ball_1.rx3, ball_1_textures.rx3, ..., ball_50.rx3, ball_50_textures.rx3).
 */
export async function buildMultiSlotZipBlob(
  modelBytes: Uint8Array,
  textureBytes: Uint8Array,
  ballIds: number[],
  includeFolderPath: boolean,
  onProgress?: (percent: number) => void,
): Promise<Blob> {
  const uniqueIds = Array.from(
    new Set(ballIds.map((id) => Math.max(0, Math.floor(id)))),
  ).sort((a, b) => a - b);

  if (uniqueIds.length === 0) {
    throw new Error('At least one Ball ID is required');
  }

  const zip = new JSZip();
  const prefix = includeFolderPath ? 'data/sceneassets/ball/' : '';
  for (const id of uniqueIds) {
    zip.file(`${prefix}ball_${id}.rx3`, modelBytes);
    zip.file(`${prefix}ball_${id}_textures.rx3`, textureBytes);
  }

  // Use lighter/faster compression when total uncompressed size is large so phones stay fast
  const totalRaw = (modelBytes.byteLength + textureBytes.byteLength) * uniqueIds.length;
  const useStore = totalRaw > 350 * 1024 * 1024;
  const level = totalRaw > 80 * 1024 * 1024 ? 2 : 5;

  return zip.generateAsync(
    {
      type: 'blob',
      compression: useStore ? 'STORE' : 'DEFLATE',
      compressionOptions: useStore ? undefined : { level },
    },
    (meta) => {
      onProgress?.(Math.round(meta.percent));
    },
  );
}

export function triggerDownload(blob: Blob | Uint8Array, filename: string): void {
  const realBlob =
    blob instanceof Blob
      ? blob
      : new Blob([blob.slice().buffer as ArrayBuffer], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(realBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
