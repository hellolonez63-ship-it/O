/**
 * Lazy-loaded browser & Node bridge to Assimp compiled to WebAssembly (`assimpjs`).
 * Supports 38+ C++ Assimp formats including .blend, .x, .ac, .ase, .b3d, .cob, .dxf,
 * .iqm, .lws, .lxo, .md3, .md5mesh, .mdc, .mdl, .ms3d, .ndo, .nff, .ogex, .pk3,
 * .q3d, .q3o, .q3s, .scn, .sib, .smd, .vta, .xgl, .zgl, .3d, .uc, .assbin, .mesh, etc.
 */

interface AssimpFile {
  GetPath(): string;
  GetContent(): Uint8Array;
}

interface AssimpResult {
  IsSuccess(): boolean;
  GetErrorCode(): string;
  FileCount(): number;
  GetFile(index: number): AssimpFile;
}

interface AssimpFileList {
  AddFile(name: string, content: Uint8Array): void;
}

interface AssimpModule {
  FileList: new () => AssimpFileList;
  ConvertFileList(fileList: AssimpFileList, format: string): AssimpResult;
}

type AssimpFactory = (opts?: { locateFile?: (path: string) => string }) => Promise<AssimpModule>;

declare global {
  interface Window {
    assimpjs?: AssimpFactory;
  }
}

let cachedModulePromise: Promise<AssimpModule> | null = null;

function loadScriptOnce(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-assimpjs="true"]`) as HTMLScriptElement | null;
    if (existing && window.assimpjs) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.dataset.assimpjs = 'true';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load Assimp WASM runtime from ${src}`));
    document.head.appendChild(script);
  });
}

async function getAssimpModule(): Promise<AssimpModule> {
  if (cachedModulePromise) return cachedModulePromise;

  cachedModulePromise = (async () => {
    if (
      typeof window !== 'undefined' &&
      typeof document !== 'undefined' &&
      typeof document.querySelector === 'function'
    ) {
      await loadScriptOnce('/wasm/assimpjs.js');
      if (typeof window.assimpjs !== 'function') {
        throw new Error('Assimp WASM factory failed to initialize');
      }
      return window.assimpjs({
        locateFile: (path: string) => (path.startsWith('/') ? path : `/wasm/${path}`),
      });
    }
    // Node.js fallback for CLI verification tests (keep Vite from bundling assimpjs into main chunk)
    const pkg = 'assimpjs';
    const mod = await import(/* @vite-ignore */ pkg);
    const factory = (mod.default ?? mod) as unknown as AssimpFactory;
    return factory();
  })();

  try {
    return await cachedModulePromise;
  } catch (err) {
    cachedModulePromise = null;
    throw err;
  }
}

export const ASSIMP_EXTENSIONS = [
  '.blend',
  '.x',
  '.ac',
  '.ac3d',
  '.acc',
  '.ase',
  '.ask',
  '.b3d',
  '.bvh',
  '.cob',
  '.scn',
  '.csm',
  '.dxf',
  '.enff',
  '.nff',
  '.hmp',
  '.iqm',
  '.lws',
  '.lxo',
  '.md3',
  '.pk3',
  '.md5mesh',
  '.mdc',
  '.mdl',
  '.ms3d',
  '.ndo',
  '.ogex',
  '.prj',
  '.q3d',
  '.q3o',
  '.q3s',
  '.sib',
  '.smd',
  '.vta',
  '.3d',
  '.uc',
  '.xgl',
  '.zgl',
  '.assbin',
  '.mesh',
  '.xml',
] as const;

/**
 * Convert a 3D model file (and optional companion files from a ZIP/multi-drop) into
 * binary glTF 2.0 (.glb) using the Assimp WebAssembly engine.
 */
export async function convertWithAssimpToGlb(
  mainFile: File,
  companionMap?: Map<string, File>,
): Promise<Uint8Array> {
  const ajs = await getAssimpModule();
  const fileList = new ajs.FileList();

  const mainBytes = new Uint8Array(await mainFile.arrayBuffer());
  fileList.AddFile(mainFile.name, mainBytes);

  // Add companion files (textures, .mtl, .md5anim, .bin, etc.) so Assimp resolves references
  const addedNames = new Set<string>([mainFile.name.toLowerCase()]);
  if (companionMap) {
    for (const [key, cf] of companionMap) {
      if (cf === mainFile) continue;
      const cleanName = cf.name;
      if (addedNames.has(cleanName.toLowerCase()) || addedNames.has(key.toLowerCase())) continue;
      // Skip huge unrelated files
      if (cf.size > 64 * 1024 * 1024) continue;
      addedNames.add(cleanName.toLowerCase());
      addedNames.add(key.toLowerCase());
      const bytes = new Uint8Array(await cf.arrayBuffer());
      fileList.AddFile(cleanName, bytes);
    }
  }

  let result = ajs.ConvertFileList(fileList, 'glb2');
  if (!result.IsSuccess() || result.FileCount() === 0) {
    const errCode = result.GetErrorCode();
    if (mainFile.name.toLowerCase().endsWith('.blend')) {
      throw new Error(
        `Could not parse "${mainFile.name}" (${errCode}). Blender 4.x zstd-compressed .blend files aren't supported by Assimp WASM yet — in Blender, save with "Compress File" unchecked or export as .glb.`,
      );
    }
    throw new Error(`Assimp WASM could not convert "${mainFile.name}": ${errCode || 'unknown error'}`);
  }

  const outFile = result.GetFile(0);
  return new Uint8Array(outFile.GetContent());
}
