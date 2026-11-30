import { generateSphericalUvs } from './geometry';
import type { MeshData } from './types';

interface OcctMesh {
  name?: string;
  color?: [number, number, number];
  attributes: {
    position: { array: number[] };
    normal?: { array: number[] };
  };
  index: { array: number[] };
}

interface OcctResult {
  success: boolean;
  meshes: OcctMesh[];
}

interface OcctModule {
  ReadStepFile(content: Uint8Array, params: Record<string, unknown> | null): OcctResult;
  ReadIgesFile(content: Uint8Array, params: Record<string, unknown> | null): OcctResult;
  ReadBrepFile(content: Uint8Array, params: Record<string, unknown> | null): OcctResult;
}

type OcctFactory = (opts?: { locateFile?: (path: string) => string }) => Promise<OcctModule>;

declare global {
  interface Window {
    occtimportjs?: OcctFactory;
  }
}

export const CAD_EXTENSIONS = ['.step', '.stp', '.iges', '.igs', '.brep'] as const;

let cachedOcctPromise: Promise<OcctModule> | null = null;

function loadOcctScriptOnce(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-occt="true"]`) as HTMLScriptElement | null;
    if (existing && window.occtimportjs) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.dataset.occt = 'true';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load OpenCASCADE WASM runtime from ${src}`));
    document.head.appendChild(script);
  });
}

async function getOcctModule(): Promise<OcctModule> {
  if (cachedOcctPromise) return cachedOcctPromise;

  cachedOcctPromise = (async () => {
    if (
      typeof window !== 'undefined' &&
      typeof document !== 'undefined' &&
      typeof document.querySelector === 'function'
    ) {
      await loadOcctScriptOnce('/wasm/occt-import-js.js');
      if (typeof window.occtimportjs !== 'function') {
        throw new Error('OpenCASCADE WASM factory failed to initialize');
      }
      return window.occtimportjs({
        locateFile: (path: string) => (path.startsWith('/') ? path : `/wasm/${path}`),
      });
    }
    const pkg = 'occt-import-js';
    const mod = await import(/* @vite-ignore */ pkg);
    const factory = (mod.default ?? mod) as unknown as OcctFactory;
    return factory();
  })();

  try {
    return await cachedOcctPromise;
  } catch (err) {
    cachedOcctPromise = null;
    throw err;
  }
}

/**
 * Import industrial CAD files (.step / .stp, .iges / .igs, .brep) via lazy-loaded
 * OpenCASCADE WebAssembly (`occt-import-js`) and tessellate them into triangle MeshData.
 */
export async function parseCadFile(
  bytes: Uint8Array,
  sourceName: string,
  ext: string,
): Promise<MeshData> {
  const occt = await getOcctModule();
  const params = {
    linearUnit: 'millimeter',
    linearDeflectionType: 'bounding_box_ratio',
    linearDeflection: 0.0025,
    angularDeflection: 0.35,
  };

  let res: OcctResult;
  let formatLabel: string;
  if (ext === '.step' || ext === '.stp') {
    res = occt.ReadStepFile(bytes, params);
    formatLabel = `STEP CAD (${ext})`;
  } else if (ext === '.iges' || ext === '.igs') {
    res = occt.ReadIgesFile(bytes, params);
    formatLabel = `IGES CAD (${ext})`;
  } else {
    res = occt.ReadBrepFile(bytes, params);
    formatLabel = 'OpenCASCADE BREP (.brep)';
  }

  if (!res.success || !res.meshes || res.meshes.length === 0) {
    throw new Error(`OpenCASCADE could not tessellate CAD file "${sourceName}"`);
  }

  const posList: number[] = [];
  const nrmList: number[] = [];
  const idxList: number[] = [];
  let hasNormals = true;
  let baseVert = 0;

  for (const m of res.meshes) {
    const pos = m.attributes?.position?.array;
    const idx = m.index?.array;
    if (!pos || pos.length === 0 || !idx || idx.length === 0) continue;
    const nrm = m.attributes?.normal?.array;
    const vCount = Math.floor(pos.length / 3);
    if (!nrm || nrm.length !== pos.length) hasNormals = false;

    for (let i = 0; i < vCount * 3; i++) {
      posList.push(pos[i]);
      if (nrm && nrm.length === pos.length) nrmList.push(nrm[i]);
    }
    for (let i = 0; i < idx.length; i++) {
      idxList.push(idx[i] + baseVert);
    }
    baseVert += vCount;
  }

  if (posList.length === 0 || idxList.length === 0) {
    throw new Error(`No tessellated triangle geometry found in CAD file "${sourceName}"`);
  }

  const positions = new Float64Array(posList);
  const uvs = generateSphericalUvs(positions);

  return {
    positions,
    uvs,
    indices: new Uint32Array(idxList),
    normals: hasNormals && nrmList.length === posList.length ? new Float64Array(nrmList) : undefined,
    hasOriginalUvs: false,
    sourceName,
    sourceFormat: formatLabel,
    warnings: ['CAD B-Rep surfaces had no UV coordinates — generated automatic spherical UV projection.'],
  };
}
