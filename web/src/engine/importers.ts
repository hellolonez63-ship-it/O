import JSZip from 'jszip';
import * as pako from 'pako';
import * as THREE from 'three';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { AMFLoader } from 'three/examples/jsm/loaders/AMFLoader.js';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KMZLoader } from 'three/examples/jsm/loaders/KMZLoader.js';
import { LWOLoader } from 'three/examples/jsm/loaders/LWOLoader.js';
import { MD2Loader } from 'three/examples/jsm/loaders/MD2Loader.js';
import { MMDLoader } from 'three/examples/jsm/loaders/MMDLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
import { USDZLoader } from 'three/examples/jsm/loaders/USDZLoader.js';
import { VOXLoader, VOXMesh } from 'three/examples/jsm/loaders/VOXLoader.js';
import { VRMLLoader } from 'three/examples/jsm/loaders/VRMLLoader.js';
import { VTKLoader } from 'three/examples/jsm/loaders/VTKLoader.js';

import { ASSIMP_EXTENSIONS, convertWithAssimpToGlb } from './assimpBridge';
import {
  BOSS_GAME_EXTENSIONS,
  isSourceEngineMdl,
  parseBmdFile,
  parseBspFile,
  parseGr2File,
  parseMdl0OrBrresFile,
  parseNifFile,
  parseNsbmdFile,
  parseSourceVvdVtx,
} from './bossFormats';
import { CAD_EXTENSIONS, parseCadFile } from './cadBridge';
import { extractGameArchive, GAME_ARCHIVE_EXTENSIONS } from './gameArchives';
import {
  parseBabylonJson,
  parseDffFile,
  parseFmdlFile,
  parseGtsText,
  parseHoudiniGeo,
  parseIrrmeshXml,
  parseIvText,
  parseMqoText,
  parseMviewFile,
  parsePlgText,
  parsePskFile,
  parseRawTriangles,
  parseRwxText,
  parseSmfText,
  parseThreeJson,
  parseTriFile,
  parseX3dXml,
  parseXpsAscii,
} from './gameFormats';
import { generateSphericalUvs } from './geometry';
import {
  parseLasFile,
  parseLazFile,
  parsePcdFile,
  parsePtsText,
  parseXyzFile,
  POINT_CLOUD_EXTENSIONS,
} from './pointClouds';
import {
  parse3dsBchOrCgfx,
  parse3dsMaxPreview,
  parseBattlefrontMsh,
  parseBethesdaMaterial,
  parseBethesdaMaterialStandalone,
  parseBfresFile,
  parseCapcomModOrGmd,
  parseCinema4d,
  parseEaLegacyModel,
  parseHkxFile,
  parseMd5Anim,
  parseN64F3dex2,
  parseNamcoNud,
  parsePs1Tmd,
  parsePsaFile,
  parsePspGmo,
  parseQuakeMap,
  parseRageYdr,
  parseSegaNinja,
  parseUnrealUpk,
  RETRO_CONSOLE_EXTENSIONS,
} from './retroConsoleFormats';
import { isRx3TexturesFile, readRx3Model, readRx3Textures } from './rx3';
import {
  parseAscGrid,
  parseCityJson,
  parseDemFile,
  parseGmlFile,
  parseHgtFile,
  parseNiftiFile,
  parseNrrdFile,
  parseVtuFile,
  TERRAIN_MEDICAL_EXTENSIONS,
} from './terrainMedical';
import { decodeImageFile, extractImageFromHtmlSource } from './textures';
import type { MeshData, RgbaImage, Rx3ParsedModel, Rx3ParsedTextures } from './types';

export const CUSTOM_GAME_EXTENSIONS = [
  '.mview',
  '.fmdl',
  '.psk',
  '.pskx',
  '.dff',
  '.rwx',
  '.mqo',
  '.babylon',
  '.three',
  '.json',
  '.x3d',
  '.irrmesh',
  '.raw',
  '.smf',
  '.gts',
  '.iv',
  '.ascii',
  '.tri',
  '.geo',
  '.plg',
] as const;

export const MODEL_EXTENSIONS = [
  // Core FIFA & modern 3D formats
  '.rx3',
  '.glb',
  '.gltf',
  '.vrm',
  '.obj',
  '.fbx',
  '.stl',
  '.ply',
  '.dae',
  '.3ds',
  '.usdz',
  '.usd',
  '.usda',
  '.usdc',
  '.3mf',
  '.amf',
  '.kmz',
  '.wrl',
  '.vrml',
  '.vtk',
  '.vtp',
  '.lwo',
  '.md2',
  '.off',
  '.vox',
  '.pmd',
  '.pmx',
  // Game & specialty formats (.mview, .fmdl, .psk, .dff, .mqo, .babylon, .x3d, etc.)
  ...CUSTOM_GAME_EXTENSIONS,
  // Boss-level game modding formats (.nif, .bsp, .vvd, .vtx, .gr2, .brres, .mdl0, .bmd, .bdl, .nsbmd)
  ...BOSS_GAME_EXTENSIONS,
  // Advanced game engines & retro console ROMs (.bfres, .mod, .gmd, .nud, .msh, .ydr, .tmd, .gmo, .f3dex2, .dl, .bch, .cgfx, .map, .hkx, .upk, .u, .bgsm, .bgem, .md5anim, .psa, .nj, .xj, .ebm, .o, .c4d, .max)
  ...RETRO_CONSOLE_EXTENSIONS,
  // Terrain, GIS, Medical Volumes & VTK Unstructured (.hgt, .asc, .dem, .cityjson, .gml, .vtu, .nrrd, .nii, .nii.gz)
  ...TERRAIN_MEDICAL_EXTENSIONS,
  // Industrial CAD via OpenCASCADE WASM (.step, .stp, .iges, .igs, .brep)
  ...CAD_EXTENSIONS,
  // LiDAR & 3D Scan Point Clouds (.las, .laz, .pcd, .xyz, .pts)
  ...POINT_CLOUD_EXTENSIONS,
  // Assimp WebAssembly engine formats (.blend, .x, .smd, .mdl, .md3, .md5mesh, .dxf, .b3d, .ms3d, etc.)
  ...ASSIMP_EXTENSIONS,
] as const;

export const ARCHIVE_EXTENSIONS = ['.zip', ...GAME_ARCHIVE_EXTENSIONS] as const;

export const TEXTURE_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.avif',
  '.dds',
  '.ktx',
  '.ktx2',
  '.vtf',
  '.tpl',
  '.pvr',
  '.astc',
  '.sgi',
  '.rgb',
  '.nut',
  '.ftex',
  '.txd',
  '.tga',
  '.tif',
  '.tiff',
  '.hdr',
  '.exr',
  '.bmp',
  '.gif',
  '.svg',
  // Game Engine, Mobile GPU, Console & Retro Modding Textures (+23)
  '.fsh',
  '.pkm',
  '.blp',
  '.iwi',
  '.xnb',
  '.tex',
  '.bti',
  '.tex0',
  '.bntx',
  '.ctpk',
  '.gim',
  '.tim',
  '.tm2',
  '.utx',
  '.spr',
  '.wal',
  '.mip',
  '.pcx',
  '.lbm',
  '.iff',
  '.gvr',
  '.xvr',
  '.dtx',
  // VFX, Cinema, HDR & Scientific/Medical Textures (+11)
  '.pfm',
  '.dpx',
  '.cin',
  '.pic',
  '.rgbe',
  '.xyze',
  '.fits',
  '.fit',
  '.dcm',
  '.rgba',
  '.bw',
  // Creative Suite, Pixel Art & OS Icon Formats (+11)
  '.qoi',
  '.psd',
  '.psb',
  '.xcf',
  '.aseprite',
  '.ora',
  '.kra',
  '.ico',
  '.cur',
  '.icns',
  '.ff',
  // Netpbm & Classic Workstation Bitmaps (+10)
  '.ppm',
  '.pgm',
  '.pbm',
  '.pam',
  '.pnm',
  '.xbm',
  '.xpm',
  '.ras',
  '.sun',
  '.wbmp',
] as const;

export const FORMAT_CATEGORY_SUMMARY = [
  {
    title: 'Modern, Console & Boss-Level Game Engines',
    formats: '.rx3, .fmdl, .mview, .blend, .nif, .bgsm/.bgem, .bsp, .map, .mdl/.vvd/.vtx, .gr2, .hkx, .upk/.u, .bfres, .brres, .mdl0, .bmd/.bdl, .nsbmd, .bch/.cgfx, .f3dex2/.dl, .tmd, .gmo, .mod/.gmd, .nud, .msh, .ydr, .nj/.xj, .ebm/.o, .glb, .gltf, .vrm, .fbx, .obj, .dae, .usdz, .psk/.psa, .dff, .c4d, .max',
  },
  {
    title: 'CAD (OpenCASCADE WASM), LiDAR, GIS & Medical',
    formats: '.step, .stp, .iges, .igs, .brep, .las, .laz, .pcd, .xyz, .pts, .hgt, .asc, .dem, .cityjson, .gml, .nrrd, .nii/.nii.gz, .stl, .ply, .3mf, .amf, .vtk, .vtp, .vtu, .off, .dxf',
  },
  {
    title: 'Assimp WASM & Classic 3D Formats',
    formats: '.3ds, .ase, .ask, .wrl, .vrml, .x, .smd, .vta, .md2, .md3, .md5mesh, .md5anim, .mdc, .iqm, .ms3d, .b3d, .ac, .ac3d, .cob, .scn, .lwo, .lws, .lxo, .ndo, .nff, .ogex, .pk3, .q3o, .sib, .vox, .pmd, .pmx, .mqo, .babylon, .x3d, .irrmesh, .raw, .smf, .gts, .iv, .ascii, .tri, .geo, .plg',
  },
  {
    title: 'Game Archives & 80 Texture Formats (Auto-Unpack)',
    formats: '.zip, .vpk, .bsa, .ba2, .img, .szs, .arc, .pak, .wad, .mpq, .big, .gma, .cpk, .afs, .fpk/.pck · .png, .webp, .dds, .ktx/.ktx2, .vtf, .fsh, .pkm, .blp, .iwi, .xnb, .tex, .bti, .tex0, .bntx, .ctpk, .tpl, .pvr, .astc, .gim, .tim, .tm2, .psd/.psb, .xcf, .aseprite, .ora, .kra, .qoi, .pfm, .dpx, .cin, .fits, .dcm, .pcx, .lbm, .iff, .ppm/.pgm/.pbm/.pam, .ico/.icns, .hdr, .exr, .tga, .sgi',
  },
] as const;

export const ALL_ACCEPT_ATTR = [
  ...ARCHIVE_EXTENSIONS,
  ...MODEL_EXTENSIONS,
  '.mtl',
  '.bin',
  '.dir',
  ...TEXTURE_EXTENSIONS,
].join(',');

export function getExtension(filename: string): string {
  const low = filename.toLowerCase();
  if (low.endsWith('.nii.gz')) return '.nii.gz';
  const idx = low.lastIndexOf('.');
  return idx >= 0 ? low.slice(idx) : '';
}

function baseNameOf(path: string): string {
  const clean = path.replace(/\\/g, '/');
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

/**
 * Unpack any .zip archives inside a dropped/selected file list so every tool
 * (Converter, 3D Viewer, Batch Pack) automatically finds models, textures,
 * .mtl libraries, and .gltf external .bin/image buffers inside uploaded ZIPs.
 */
export async function expandDroppedFiles(
  inputFiles: File[],
  depth = 0,
): Promise<{
  files: File[];
  companionMap: Map<string, File>;
  unpackedZips: string[];
}> {
  const outFiles: File[] = [];
  const companionMap = new Map<string, File>();
  const unpackedZips: string[] = [];

  const registerCompanion = (pathKey: string, file: File) => {
    const norm = pathKey.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    companionMap.set(norm, file);
    const base = baseNameOf(norm);
    if (!companionMap.has(base)) {
      companionMap.set(base, file);
    }
  };

  for (const f of inputFiles) {
    const ext = getExtension(f.name);
    if (ext === '.zip' && depth < 2) {
      try {
        const zip = await JSZip.loadAsync(await f.arrayBuffer());
        unpackedZips.push(f.name);
        const extracted: File[] = [];
        const entries = Object.values(zip.files);
        for (const entry of entries) {
          if (entry.dir) continue;
          const relPath = entry.name.replace(/\\/g, '/');
          // Ignore macOS metadata / hidden files
          if (relPath.startsWith('__MACOSX/') || relPath.includes('/__MACOSX/')) continue;
          const bname = baseNameOf(relPath);
          if (!bname || bname.startsWith('._') || bname === '.DS_Store' || bname === 'Thumbs.db') {
            continue;
          }
          const blob = await entry.async('blob');
          const extractedFile = new File([blob], bname, { type: blob.type });
          registerCompanion(relPath, extractedFile);
          extracted.push(extractedFile);
        }
        // Recursively handle nested zips / game archives (1 level)
        if (extracted.some((ef) => (ARCHIVE_EXTENSIONS as readonly string[]).includes(getExtension(ef.name))) && depth < 1) {
          const nested = await expandDroppedFiles(extracted, depth + 1);
          outFiles.push(...nested.files);
          for (const [k, v] of nested.companionMap) registerCompanion(k, v);
          unpackedZips.push(...nested.unpackedZips);
        } else {
          outFiles.push(...extracted);
        }
      } catch (err) {
        throw new Error(
          `Could not open ZIP "${f.name}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } else if ((GAME_ARCHIVE_EXTENSIONS as readonly string[]).includes(ext) && depth < 2) {
      try {
        const archiveBytes = new Uint8Array(await f.arrayBuffer());
        // CryEngine / generic ZIP-based .pak archives start with PK\x03\x04 — unpack via JSZip
        if (
          ext === '.pak' &&
          archiveBytes.byteLength >= 4 &&
          archiveBytes[0] === 0x50 &&
          archiveBytes[1] === 0x4b &&
          archiveBytes[2] === 0x03 &&
          archiveBytes[3] === 0x04
        ) {
          const zip = await JSZip.loadAsync(archiveBytes);
          unpackedZips.push(f.name);
          const extracted: File[] = [];
          for (const entry of Object.values(zip.files)) {
            if (entry.dir) continue;
            const relPath = entry.name.replace(/\\/g, '/');
            const bname = baseNameOf(relPath);
            if (!bname) continue;
            const blob = await entry.async('blob');
            const extractedFile = new File([blob], bname, { type: blob.type });
            registerCompanion(relPath, extractedFile);
            extracted.push(extractedFile);
          }
          outFiles.push(...extracted);
          continue;
        }

        // Gather companion buffers (e.g. *_000.vpk for *_dir.vpk, or .dir for GTA VER1 .img)
        const companionBytes = new Map<string, Uint8Array>();
        for (const other of inputFiles) {
          if (other === f) continue;
          const oLow = other.name.toLowerCase();
          if (oLow.endsWith('.dir') || /_\d{3}\.vpk$/.test(oLow)) {
            companionBytes.set(other.name, new Uint8Array(await other.arrayBuffer()));
          }
        }

        const entries = extractGameArchive(archiveBytes, f.name, companionBytes);
        unpackedZips.push(f.name);
        const extracted: File[] = [];
        for (const entry of entries) {
          const relPath = entry.path.replace(/\\/g, '/');
          const bname = baseNameOf(relPath);
          if (!bname) continue;
          const extractedFile = new File([entry.data.slice().buffer as ArrayBuffer], bname);
          registerCompanion(relPath, extractedFile);
          extracted.push(extractedFile);
        }
        if (extracted.some((ef) => (ARCHIVE_EXTENSIONS as readonly string[]).includes(getExtension(ef.name))) && depth < 1) {
          const nested = await expandDroppedFiles(extracted, depth + 1);
          outFiles.push(...nested.files);
          for (const [k, v] of nested.companionMap) registerCompanion(k, v);
          unpackedZips.push(...nested.unpackedZips);
        } else {
          outFiles.push(...extracted);
        }
      } catch (err) {
        throw new Error(
          `Could not unpack archive "${f.name}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } else {
      outFiles.push(f);
      registerCompanion(f.name, f);
    }
  }

  return { files: outFiles, companionMap, unpackedZips };
}

/** Pure-JS Geomview OFF (.off) mesh parser. */
function parseOffGeometry(text: string): THREE.BufferGeometry {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/#.*$/, '').trim())
    .filter((l) => l.length > 0);
  let cursor = 0;
  if (lines[0]?.toUpperCase().startsWith('OFF')) {
    const rest = lines[0].slice(3).trim();
    if (rest.length > 0) {
      lines[0] = rest;
    } else {
      cursor = 1;
    }
  }
  const counts = (lines[cursor++] || '').split(/\s+/).map(Number);
  const vCount = counts[0] || 0;
  const fCount = counts[1] || 0;
  if (vCount <= 0 || fCount <= 0) {
    throw new Error('Invalid OFF file header');
  }

  const positions = new Float32Array(vCount * 3);
  for (let i = 0; i < vCount && cursor < lines.length; i++, cursor++) {
    const parts = lines[cursor].split(/\s+/).map(Number);
    positions[i * 3] = parts[0] || 0;
    positions[i * 3 + 1] = parts[1] || 0;
    positions[i * 3 + 2] = parts[2] || 0;
  }

  const indices: number[] = [];
  for (let i = 0; i < fCount && cursor < lines.length; i++, cursor++) {
    const parts = lines[cursor].split(/\s+/).map(Number);
    const n = parts[0] || 0;
    if (n < 3) continue;
    // Fan triangulate n-gon face
    for (let k = 1; k + 1 < n; k++) {
      indices.push(parts[1], parts[1 + k], parts[2 + k]);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setIndex(indices);
  return geom;
}

function collectThreeObjectMeshes(
  root: THREE.Object3D,
  sourceName: string,
  sourceFormat: string,
  flipVFromOpenGL: boolean,
): MeshData {
  root.updateMatrixWorld(true);
  const posList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];
  const warnings: string[] = [];
  let hasOriginalUvs = false;
  let missingUvMeshCount = 0;
  let baseVertex = 0;
  let extractedColor: RgbaImage | null = null;
  let extractedNormal: RgbaImage | null = null;

  const vTmp = new THREE.Vector3();

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    const geom = obj.geometry as THREE.BufferGeometry;
    const posAttr = geom.getAttribute('position');
    if (!posAttr || posAttr.count === 0) return;

    // Try extracting embedded textures from material(s)
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!mat) continue;
      const m = mat as THREE.MeshStandardMaterial & {
        map?: THREE.Texture;
        normalMap?: THREE.Texture;
      };
      if (!extractedColor && m.map && m.map.image) {
        extractedColor = extractImageFromHtmlSource(m.map.image, m.map.name || 'embedded_color');
      }
      if (!extractedNormal && m.normalMap && m.normalMap.image) {
        extractedNormal = extractImageFromHtmlSource(
          m.normalMap.image,
          m.normalMap.name || 'embedded_normal',
        );
      }
    }

    const uvAttr = geom.getAttribute('uv');
    const n = posAttr.count;
    const matWorld = obj.matrixWorld;
    const det = matWorld.determinant();

    const localPos = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      vTmp.fromBufferAttribute(posAttr, i).applyMatrix4(matWorld);
      localPos[i * 3] = vTmp.x;
      localPos[i * 3 + 1] = vTmp.y;
      localPos[i * 3 + 2] = vTmp.z;
      posList.push(vTmp.x, vTmp.y, vTmp.z);
    }

    if (uvAttr && uvAttr.count === n) {
      hasOriginalUvs = true;
      for (let i = 0; i < n; i++) {
        const u = uvAttr.getX(i);
        const v = uvAttr.getY(i);
        uvList.push(u, flipVFromOpenGL ? 1.0 - v : v);
      }
    } else {
      missingUvMeshCount++;
      const fallbackUvs = generateSphericalUvs(localPos);
      for (let i = 0; i < fallbackUvs.length; i++) {
        uvList.push(fallbackUvs[i]);
      }
    }

    const indexAttr = geom.getIndex();
    if (indexAttr) {
      const cnt = indexAttr.count;
      for (let i = 0; i + 2 < cnt; i += 3) {
        const a = indexAttr.getX(i) + baseVertex;
        const b = indexAttr.getX(i + 1) + baseVertex;
        const c = indexAttr.getX(i + 2) + baseVertex;
        if (det < 0) {
          idxList.push(a, c, b);
        } else {
          idxList.push(a, b, c);
        }
      }
    } else {
      for (let i = 0; i + 2 < n; i += 3) {
        const a = i + baseVertex;
        const b = i + 1 + baseVertex;
        const c = i + 2 + baseVertex;
        if (det < 0) {
          idxList.push(a, c, b);
        } else {
          idxList.push(a, b, c);
        }
      }
    }

    baseVertex += n;
  });

  if (posList.length === 0 || idxList.length === 0) {
    throw new Error(`No triangle mesh geometry found in "${sourceName}"`);
  }

  if (missingUvMeshCount > 0) {
    warnings.push(`Mesh had no UV coordinates — generated automatic spherical UV projection.`);
  }

  return {
    positions: new Float64Array(posList),
    uvs: new Float64Array(uvList),
    indices: new Uint32Array(idxList),
    hasOriginalUvs,
    sourceName,
    sourceFormat,
    warnings,
    extractedColor,
    extractedNormal,
  };
}

function collectBufferGeometry(
  geom: THREE.BufferGeometry,
  sourceName: string,
  sourceFormat: string,
  flipVFromOpenGL: boolean,
): MeshData {
  const mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial());
  return collectThreeObjectMeshes(mesh, sourceName, sourceFormat, flipVFromOpenGL);
}

function cleanCompanionUri(rawUrl: string): string {
  let decoded = rawUrl;
  try {
    decoded = decodeURIComponent(rawUrl);
  } catch {
    decoded = rawUrl;
  }
  return decoded
    .replace(/\\/g, '/')
    .replace(/^(\.?\/)+/, '')
    .toLowerCase();
}

function findCompanionFile(companionMap: Map<string, File> | undefined, rawUrl: string): File | null {
  if (!companionMap || companionMap.size === 0) return null;
  const cleaned = cleanCompanionUri(rawUrl);
  return companionMap.get(cleaned) ?? companionMap.get(baseNameOf(cleaned)) ?? null;
}

const TRANSPARENT_1X1_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const NON_BROWSER_TEX_EXTS = new Set(['.tga', '.dds', '.ftex', '.txd', '.tif', '.tiff', '.hdr', '.exr']);

/** Build a LoadingManager that resolves companion .bin / texture URIs from an unpacked ZIP or multi-file drop. */
function makeCompanionManager(companionMap?: Map<string, File>): {
  manager: THREE.LoadingManager;
  missingUris: string[];
  deferredTexFiles: Map<string, File>;
  revokeAll: () => void;
} {
  const manager = new THREE.LoadingManager();
  const blobUrls: string[] = [];
  const missingUris: string[] = [];
  const deferredTexFiles = new Map<string, File>();

  manager.setURLModifier((rawUrl: string) => {
    if (rawUrl.startsWith('blob:') || rawUrl.startsWith('data:')) return rawUrl;
    const hit = findCompanionFile(companionMap, rawUrl);
    if (hit) {
      // Non-browser image formats (.tga/.dds/.ftex/.txd/.tif/.hdr/.exr) are decoded via decodeImageFile()
      if (NON_BROWSER_TEX_EXTS.has(getExtension(hit.name))) {
        deferredTexFiles.set(rawUrl, hit);
        return TRANSPARENT_1X1_PNG;
      }
      const blobUrl = URL.createObjectURL(hit);
      blobUrls.push(blobUrl);
      return blobUrl;
    }
    // Blender/Assimp relative URIs like "//texture_0001.jpg" would otherwise trigger a broken network fetch
    if (rawUrl.startsWith('//') || (!rawUrl.startsWith('http://') && !rawUrl.startsWith('https://'))) {
      if (!missingUris.includes(rawUrl)) missingUris.push(rawUrl);
      return TRANSPARENT_1X1_PNG;
    }
    return rawUrl;
  });

  return {
    manager,
    missingUris,
    deferredTexFiles,
    revokeAll: () => {
      for (const u of blobUrls) URL.revokeObjectURL(u);
    },
  };
}

export interface LoadedModelBundle {
  mesh: MeshData;
  parsedRx3Model?: Rx3ParsedModel;
}

export async function loadAnyModelFile(
  file: File,
  mtlFile?: File | null,
  companionMap?: Map<string, File>,
): Promise<LoadedModelBundle> {
  const ext = getExtension(file.name);
  const buf = await file.arrayBuffer();

  // 1. RX3 (Mobile or PC)
  if (ext === '.rx3') {
    const bytes = new Uint8Array(buf);
    if (isRx3TexturesFile(bytes)) {
      throw new Error(
        `"${file.name}" is an RX3 texture archive, not a 3D model. Drop it into the textures slot or alongside the model .rx3.`,
      );
    }
    const parsed = readRx3Model(bytes);
    return {
      mesh: {
        positions: parsed.positions,
        uvs: parsed.uvs,
        indices: parsed.indices,
        normals: parsed.normals,
        tangents: parsed.tangents,
        hasOriginalUvs: true,
        sourceName: file.name,
        sourceFormat: parsed.isMobileLayout ? 'RX3 (Mobile)' : 'RX3 (PC / Legacy)',
        warnings: [],
      },
      parsedRx3Model: parsed,
    };
  }

async function parseGlbBufferToMesh(
  glbBytes: ArrayBuffer,
  sourceName: string,
  formatLabel: string,
  companionMap?: Map<string, File>,
): Promise<MeshData> {
  const { manager, missingUris, deferredTexFiles, revokeAll } = makeCompanionManager(companionMap);
  try {
    const loader = new GLTFLoader(manager);
    const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
      loader.parse(glbBytes, '', (res) => resolve(res), (err) => reject(err));
    });
    const mesh = collectThreeObjectMeshes(gltf.scene, sourceName, formatLabel, false);

    // Clear 1x1 placeholder textures injected for missing or deferred (.tga/.dds) URIs
    if (missingUris.length > 0 || deferredTexFiles.size > 0) {
      if (mesh.extractedColor && mesh.extractedColor.width === 1 && mesh.extractedColor.height === 1) {
        mesh.extractedColor = null;
      }
      if (mesh.extractedNormal && mesh.extractedNormal.width === 1 && mesh.extractedNormal.height === 1) {
        mesh.extractedNormal = null;
      }
    }

    // Inspect GLB JSON chunk for external image URIs (e.g. Blender "//DROPLETS.tga" or "//texture_0001.jpg")
    const bytes = new Uint8Array(glbBytes);
    if (bytes.byteLength >= 20 && bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46) {
      try {
        const dv = new DataView(glbBytes);
        const jsonLen = dv.getUint32(12, true);
        const doc = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen))) as {
          images?: Array<{ uri?: string; name?: string }>;
          textures?: Array<{ source?: number }>;
          materials?: Array<{
            pbrMetallicRoughness?: { baseColorTexture?: { index?: number } };
            normalTexture?: { index?: number };
          }>;
        };

        for (const uri of missingUris) {
          mesh.warnings.push(
            `External texture "${uri}" referenced by "${sourceName}" was not included — drop it alongside the model or pack it in a .zip.`,
          );
        }

        // Decode companion textures that browsers can't load via <img> (e.g. .tga, .dds, .ftex, .txd) or missed URIs
        if (companionMap && companionMap.size > 0 && doc.images && doc.images.length > 0) {
          const resolveImgIdx = async (texIdx?: number): Promise<RgbaImage | null> => {
            if (texIdx === undefined) return null;
            const srcIdx = doc.textures?.[texIdx]?.source;
            if (srcIdx === undefined) return null;
            const uri = doc.images?.[srcIdx]?.uri;
            if (!uri) return null;
            const hit = findCompanionFile(companionMap, uri);
            if (!hit) return null;
            try {
              return await decodeImageFile(hit);
            } catch {
              return null;
            }
          };

          for (const mat of doc.materials ?? []) {
            if (!mesh.extractedColor) {
              const cIdx = mat.pbrMetallicRoughness?.baseColorTexture?.index;
              const img = await resolveImgIdx(cIdx);
              if (img) mesh.extractedColor = img;
            }
            if (!mesh.extractedNormal) {
              const nIdx = mat.normalTexture?.index;
              const img = await resolveImgIdx(nIdx);
              if (img) mesh.extractedNormal = img;
            }
          }
        }
      } catch {
        // Non-fatal JSON inspection error
      }
    }

    return mesh;
  } finally {
    revokeAll();
  }
}

async function loadViaAssimpWasm(
  file: File,
  formatLabel: string,
  companionMap?: Map<string, File>,
): Promise<{ mesh: MeshData; parsedRx3Model?: Rx3ParsedModel }> {
  const glbBytes = await convertWithAssimpToGlb(file, companionMap);
  const mesh = await parseGlbBufferToMesh(
    glbBytes.slice().buffer as ArrayBuffer,
    file.name,
    formatLabel,
    companionMap,
  );
  return { mesh };
}

  // 2. GLB / GLTF / VRM (with full companion .bin + texture resolution for unpacked Sketchfab ZIPs!)
  if (ext === '.glb' || ext === '.gltf' || ext === '.vrm') {
    const { manager, revokeAll } = makeCompanionManager(companionMap);
    try {
      const loader = new GLTFLoader(manager);
      let gltf: { scene: THREE.Group };
      if (ext === '.gltf' && companionMap && companionMap.size > 0) {
        const gltfUrl = URL.createObjectURL(file);
        try {
          gltf = await loader.loadAsync(gltfUrl);
        } finally {
          URL.revokeObjectURL(gltfUrl);
        }
      } else {
        gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
          loader.parse(buf, '', (res) => resolve(res), (err) => reject(err));
        });
      }
      const mesh = collectThreeObjectMeshes(
        gltf.scene,
        file.name,
        ext === '.vrm' ? 'VRM (.vrm)' : ext === '.glb' ? 'glTF Binary (.glb)' : 'glTF (.gltf)',
        false,
      );
      return { mesh };
    } finally {
      revokeAll();
    }
  }

  // 3. OBJ (+ optional MTL)
  if (ext === '.obj') {
    const text = new TextDecoder().decode(buf);
    const { manager, revokeAll } = makeCompanionManager(companionMap);
    try {
      const objLoader = new OBJLoader(manager);
      if (mtlFile) {
        try {
          const mtlText = await mtlFile.text();
          const mtlLoader = new MTLLoader(manager);
          const materials = mtlLoader.parse(mtlText, '');
          materials.preload();
          objLoader.setMaterials(materials);
        } catch {
          // Non-fatal; geometry still loads cleanly
        }
      }
      const group = objLoader.parse(text);
      const mesh = collectThreeObjectMeshes(group, file.name, 'Wavefront OBJ (.obj)', true);
      return { mesh };
    } finally {
      revokeAll();
    }
  }

  // 4. FBX (with automatic Assimp WASM fallback for legacy/ASCII FBX!)
  if (ext === '.fbx') {
    const { manager, revokeAll } = makeCompanionManager(companionMap);
    try {
      const loader = new FBXLoader(manager);
      const group = loader.parse(buf, '');
      const mesh = collectThreeObjectMeshes(group, file.name, 'Autodesk FBX (.fbx)', true);
      return { mesh };
    } catch {
      return loadViaAssimpWasm(file, 'Autodesk FBX (.fbx via Assimp)', companionMap);
    } finally {
      revokeAll();
    }
  }

  // 5. STL
  if (ext === '.stl') {
    const loader = new STLLoader();
    const geom = loader.parse(buf);
    const mesh = collectBufferGeometry(geom, file.name, 'STL (.stl)', true);
    return { mesh };
  }

  // 6. PLY
  if (ext === '.ply') {
    const loader = new PLYLoader();
    const geom = loader.parse(buf);
    const mesh = collectBufferGeometry(geom, file.name, 'PLY (.ply)', true);
    return { mesh };
  }

  // 7. Collada (.dae) (with Assimp fallback)
  if (ext === '.dae') {
    const text = new TextDecoder().decode(buf);
    const { manager, revokeAll } = makeCompanionManager(companionMap);
    try {
      const loader = new ColladaLoader(manager);
      const dae = loader.parse(text, '');
      const mesh = collectThreeObjectMeshes(dae.scene, file.name, 'Collada (.dae)', true);
      return { mesh };
    } catch {
      return loadViaAssimpWasm(file, 'Collada (.dae via Assimp)', companionMap);
    } finally {
      revokeAll();
    }
  }

  // 8. 3DS (hardened multi-mesh / multi-material + companion texture & Assimp fallback)
  if (ext === '.3ds') {
    const { manager, deferredTexFiles, revokeAll } = makeCompanionManager(companionMap);
    try {
      const loader = new TDSLoader(manager);
      const group = loader.parse(buf, '');
      const mesh = collectThreeObjectMeshes(group, file.name, '3D Studio (.3ds)', true);
      // Decode deferred non-browser companion textures (e.g. .tga/.dds referenced by 3DS materials)
      if (!mesh.extractedColor && deferredTexFiles.size > 0) {
        for (const [, texFile] of deferredTexFiles) {
          try {
            const decoded = await decodeImageFile(texFile);
            if (!mesh.extractedColor) mesh.extractedColor = decoded;
          } catch {
            // Non-fatal
          }
        }
      }
      return { mesh };
    } catch {
      return loadViaAssimpWasm(file, '3D Studio (.3ds via Assimp)', companionMap);
    } finally {
      revokeAll();
    }
  }

  // 9. USDZ / USD / USDA / USDC (Apple / Pixar Universal Scene Description)
  if (ext === '.usdz' || ext === '.usd' || ext === '.usda' || ext === '.usdc') {
    const bytes = new Uint8Array(buf);
    // Detect binary Pixar Crate ("PXR-USDC") — Three.js USDZLoader only supports ASCII USDA
    if (
      bytes.byteLength >= 8 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x58 &&
      bytes[2] === 0x52 &&
      bytes[3] === 0x2d &&
      bytes[4] === 0x55 &&
      bytes[5] === 0x53 &&
      bytes[6] === 0x44 &&
      bytes[7] === 0x43
    ) {
      throw new Error(
        `Binary Pixar Crate "${file.name}" (.usdc / binary .usd) is not supported by Three.js USDZLoader — export as ASCII .usda, .usdz (with USDA), or .glb.`,
      );
    }
    const loader = new USDZLoader();
    let parseBuf = buf;
    // USDZLoader.parse() always expects a ZIP container; wrap standalone ASCII .usda/.usd in an in-memory ZIP
    const isZip = bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
    if (!isZip) {
      const zip = new JSZip();
      const entryName = ext === '.usda' ? file.name : `${file.name.replace(/\.[^.]+$/, '')}.usda`;
      zip.file(entryName, bytes);
      parseBuf = await zip.generateAsync({ type: 'arraybuffer', compression: 'STORE' });
    }
    const group = loader.parse(parseBuf);
    const mesh = collectThreeObjectMeshes(group, file.name, `USD (${ext})`, false);
    return { mesh };
  }

  // 10. 3MF (3D Manufacturing Format)
  if (ext === '.3mf') {
    const loader = new ThreeMFLoader();
    const group = loader.parse(buf);
    const mesh = collectThreeObjectMeshes(group, file.name, '3MF (.3mf)', true);
    return { mesh };
  }

  // 11. AMF (Additive Manufacturing Format)
  if (ext === '.amf') {
    const loader = new AMFLoader();
    const group = loader.parse(buf);
    const mesh = collectThreeObjectMeshes(group, file.name, 'AMF (.amf)', true);
    return { mesh };
  }

  // 12. KMZ (SketchUp / Google Earth Zipped Collada)
  if (ext === '.kmz') {
    const loader = new KMZLoader();
    const kmz = loader.parse(buf);
    const mesh = collectThreeObjectMeshes(kmz.scene, file.name, 'KMZ (.kmz)', true);
    return { mesh };
  }

  // 13. VRML (.wrl / .vrml)
  if (ext === '.wrl' || ext === '.vrml') {
    const text = new TextDecoder().decode(buf);
    const loader = new VRMLLoader();
    const scene = loader.parse(text, '');
    const mesh = collectThreeObjectMeshes(scene, file.name, `VRML (${ext})`, true);
    return { mesh };
  }

  // 14. VTK / VTP (.vtk / .vtp) — pad tiny files <250B because Three.js VTKLoader slices (0, 250) unconditionally
  if (ext === '.vtk' || ext === '.vtp') {
    const loader = new VTKLoader();
    let vtkBuf = buf;
    if (buf.byteLength < 256) {
      const padded = new Uint8Array(256);
      padded.fill(0x20);
      padded.set(new Uint8Array(buf), 0);
      vtkBuf = padded.buffer;
    }
    const geom = loader.parse(vtkBuf, '');
    const mesh = collectBufferGeometry(geom, file.name, `VTK (${ext})`, true);
    return { mesh };
  }

  // 15. LightWave (.lwo) (with Assimp fallback)
  if (ext === '.lwo') {
    try {
      const loader = new LWOLoader();
      const lwo = loader.parse(buf, '', file.name);
      const group = new THREE.Group();
      for (const m of lwo.meshes) group.add(m);
      const mesh = collectThreeObjectMeshes(group, file.name, 'LightWave (.lwo)', true);
      return { mesh };
    } catch {
      return loadViaAssimpWasm(file, 'LightWave (.lwo via Assimp)', companionMap);
    }
  }

  // 16. MD2 (.md2)
  if (ext === '.md2') {
    const loader = new MD2Loader();
    const geom = loader.parse(buf);
    const mesh = collectBufferGeometry(geom, file.name, 'MD2 (.md2)', true);
    return { mesh };
  }

  // 17. OFF (.off)
  if (ext === '.off') {
    const text = new TextDecoder().decode(buf);
    const geom = parseOffGeometry(text);
    const mesh = collectBufferGeometry(geom, file.name, 'Geomview OFF (.off)', true);
    return { mesh };
  }

  // 18. MagicaVoxel (.vox)
  if (ext === '.vox') {
    const loader = new VOXLoader();
    const chunks = loader.parse(buf) as unknown[];
    const group = new THREE.Group();
    for (const chunk of chunks) {
      const voxMesh = new VOXMesh(chunk as never);
      group.add(voxMesh);
    }
    const mesh = collectThreeObjectMeshes(group, file.name, 'MagicaVoxel (.vox)', true);
    return { mesh };
  }

  // 19. MikuMikuDance (.pmd / .pmx)
  if (ext === '.pmd' || ext === '.pmx') {
    const { manager, revokeAll } = makeCompanionManager(companionMap);
    const url = URL.createObjectURL(file);
    try {
      const loader = new MMDLoader(manager);
      const skinned = await new Promise<THREE.SkinnedMesh>((resolve, reject) => {
        loader.load(url, resolve, undefined, reject);
      });
      const mesh = collectThreeObjectMeshes(skinned, file.name, `MikuMikuDance (${ext})`, true);
      return { mesh };
    } finally {
      URL.revokeObjectURL(url);
      revokeAll();
    }
  }

  // 20–39. Custom Game & Open 3D Engine Formats (.mview, .fmdl, .psk, .dff, .mqo, .babylon, .x3d, etc.)
  const bytes = new Uint8Array(buf);
  if (ext === '.mview') return { mesh: await parseMviewFile(bytes, file.name) };
  if (ext === '.fmdl') return { mesh: parseFmdlFile(bytes, file.name) };
  if (ext === '.psk' || ext === '.pskx') return { mesh: parsePskFile(bytes, file.name) };
  if (ext === '.dff') {
    // Auto-pair companion RenderWare Texture Dictionary (.txd) if dropped alongside or inside the same .zip
    let txdFile: File | null = null;
    if (companionMap && companionMap.size > 0) {
      const stem = file.name.replace(/\.[^.]+$/, '').toLowerCase();
      txdFile = companionMap.get(`${stem}.txd`) ?? null;
      if (!txdFile) {
        for (const [, cf] of companionMap) {
          if (getExtension(cf.name) === '.txd') {
            txdFile = cf;
            break;
          }
        }
      }
    }
    const txdBytes = txdFile ? new Uint8Array(await txdFile.arrayBuffer()) : undefined;
    return { mesh: parseDffFile(bytes, file.name, txdBytes, txdFile?.name) };
  }
  if (ext === '.tri') return { mesh: parseTriFile(bytes, file.name) };
  if (ext === '.rwx') return { mesh: parseRwxText(new TextDecoder().decode(buf), file.name) };
  if (ext === '.mqo') return { mesh: parseMqoText(new TextDecoder().decode(buf), file.name) };
  if (ext === '.babylon') return { mesh: parseBabylonJson(new TextDecoder().decode(buf), file.name) };
  if (ext === '.three' || ext === '.json') {
    const txt = new TextDecoder().decode(buf);
    try {
      return { mesh: parseThreeJson(txt, file.name) };
    } catch {
      return { mesh: parseBabylonJson(txt, file.name) };
    }
  }
  if (ext === '.x3d') return { mesh: parseX3dXml(new TextDecoder().decode(buf), file.name) };
  if (ext === '.irrmesh') return { mesh: parseIrrmeshXml(new TextDecoder().decode(buf), file.name) };
  if (ext === '.raw') return { mesh: parseRawTriangles(new TextDecoder().decode(buf), file.name) };
  if (ext === '.smf') return { mesh: parseSmfText(new TextDecoder().decode(buf), file.name) };
  if (ext === '.gts') return { mesh: parseGtsText(new TextDecoder().decode(buf), file.name) };
  if (ext === '.iv') return { mesh: parseIvText(new TextDecoder().decode(buf), file.name) };
  if (ext === '.ascii') return { mesh: parseXpsAscii(new TextDecoder().decode(buf), file.name) };
  if (ext === '.geo') return { mesh: parseHoudiniGeo(new TextDecoder().decode(buf), file.name) };
  if (ext === '.plg') return { mesh: parsePlgText(new TextDecoder().decode(buf), file.name) };

  // 40–44. Industrial CAD via OpenCASCADE WASM (.step / .stp / .iges / .igs / .brep)
  if ((CAD_EXTENSIONS as readonly string[]).includes(ext)) {
    return { mesh: await parseCadFile(bytes, file.name, ext) };
  }

  // 45–49. LiDAR & 3D Scan Point Clouds (.las / .laz / .pcd / .xyz / .pts)
  if (ext === '.las') return { mesh: parseLasFile(bytes, file.name) };
  if (ext === '.laz') return { mesh: await parseLazFile(bytes, file.name) };
  if (ext === '.pcd') return { mesh: parsePcdFile(buf, file.name) };
  if (ext === '.xyz') return { mesh: await parseXyzFile(new TextDecoder().decode(buf), file.name) };
  if (ext === '.pts') return { mesh: parsePtsText(new TextDecoder().decode(buf), file.name) };

  // 50–59. Boss-Level Game Modding Formats (.nif, .bsp, .vvd/.vtx/+Source .mdl, .gr2, .brres/.mdl0, .bmd/.bdl, .nsbmd)
  if (ext === '.nif') return { mesh: parseNifFile(bytes, file.name) };
  if (ext === '.bsp') return { mesh: parseBspFile(bytes, file.name) };
  if (ext === '.brres' || ext === '.mdl0') return { mesh: parseMdl0OrBrresFile(bytes, file.name) };
  if (ext === '.bmd' || ext === '.bdl') return { mesh: parseBmdFile(bytes, file.name) };
  if (ext === '.nsbmd') return { mesh: parseNsbmdFile(bytes, file.name) };
  if (ext === '.gr2') return { mesh: parseGr2File(bytes, file.name) };

  // Valve Source Engine .mdl (v44-53) + companion .vvd & .vtx (or direct .vvd/.vtx drop)
  if (ext === '.vvd' || ext === '.vtx' || (ext === '.mdl' && isSourceEngineMdl(bytes))) {
    const stem = file.name
      .replace(/\.(dx90|dx80|sw)\.vtx$/i, '')
      .replace(/\.[^.]+$/, '')
      .toLowerCase();

    const findBySuffix = (suffixes: string[]): File | null => {
      if (!companionMap) return null;
      for (const sfx of suffixes) {
        const direct = companionMap.get(`${stem}${sfx}`);
        if (direct) return direct;
      }
      for (const [, cf] of companionMap) {
        const low = cf.name.toLowerCase();
        if (suffixes.some((sfx) => low.endsWith(sfx))) return cf;
      }
      return null;
    };

    const vvdFile = ext === '.vvd' ? file : findBySuffix(['.vvd']);
    const vtxFile = ext === '.vtx' ? file : findBySuffix(['.dx90.vtx', '.dx80.vtx', '.sw.vtx', '.vtx']);

    if (vvdFile) {
      const vvdBytes = vvdFile === file ? bytes : new Uint8Array(await vvdFile.arrayBuffer());
      const vtxBytes = vtxFile
        ? vtxFile === file
          ? bytes
          : new Uint8Array(await vtxFile.arrayBuffer())
        : null;
      return { mesh: parseSourceVvdVtx(vvdBytes, vtxBytes, file.name) };
    }
    if (ext === '.vtx') {
      throw new Error(
        `Source Engine "${file.name}" needs its companion .vvd vertex file — drop the .mdl + .vvd + .vtx together (or inside a .gma / .zip).`,
      );
    }
  }

  // 55–59. Terrain, GIS, Medical Volumes & VTK Unstructured (.hgt, .asc, .dem, .cityjson, .gml, .vtu, .nrrd, .nii, .nii.gz)
  if (ext === '.hgt') return { mesh: parseHgtFile(new Uint8Array(buf), file.name) };
  if (ext === '.asc') return { mesh: parseAscGrid(new TextDecoder().decode(buf), file.name) };
  if (ext === '.dem') return { mesh: parseDemFile(new TextDecoder().decode(buf), file.name) };
  if (ext === '.cityjson') return { mesh: parseCityJson(new TextDecoder().decode(buf), file.name) };
  if (ext === '.gml') return { mesh: parseGmlFile(new TextDecoder().decode(buf), file.name) };
  if (ext === '.vtu') return { mesh: parseVtuFile(new TextDecoder().decode(buf), file.name) };
  if (ext === '.nrrd') return { mesh: parseNrrdFile(new Uint8Array(buf), file.name) };
  if (ext === '.nii' || ext === '.nii.gz') return { mesh: parseNiftiFile(new Uint8Array(buf), file.name) };

  // 60–85. Advanced Game Engine & Retro Console ROM Parsers
  if (ext === '.map') return { mesh: parseQuakeMap(new TextDecoder().decode(buf), file.name) };
  if (ext === '.md5anim') return { mesh: parseMd5Anim(new TextDecoder().decode(buf), file.name) };
  if (ext === '.psa') return { mesh: parsePsaFile(new Uint8Array(buf), file.name) };
  if (ext === '.bgsm' || ext === '.bgem') return { mesh: parseBethesdaMaterialStandalone(new Uint8Array(buf), file.name) };
  if (ext === '.hkx') return { mesh: parseHkxFile(new Uint8Array(buf), file.name) };
  if (ext === '.upk' || ext === '.u') return { mesh: parseUnrealUpk(new Uint8Array(buf), file.name) };
  if (ext === '.tmd') return { mesh: parsePs1Tmd(new Uint8Array(buf), file.name) };
  if (ext === '.gmo') return { mesh: parsePspGmo(new Uint8Array(buf), file.name) };
  if (ext === '.f3dex2' || ext === '.dl') {
    let compBuf: Uint8Array | undefined;
    if (companionMap) {
      for (const [k, cf] of companionMap) {
        if (k.endsWith('.vtx') || k.endsWith('.bin')) {
          compBuf = new Uint8Array(await cf.arrayBuffer());
          break;
        }
      }
    }
    return { mesh: parseN64F3dex2(new Uint8Array(buf), file.name, compBuf) };
  }
  if (ext === '.bfres') return { mesh: parseBfresFile(new Uint8Array(buf), file.name) };
  if (ext === '.bch' || ext === '.cgfx') return { mesh: parse3dsBchOrCgfx(new Uint8Array(buf), file.name) };
  if (ext === '.mod' || ext === '.gmd') return { mesh: parseCapcomModOrGmd(new Uint8Array(buf), file.name) };
  if (ext === '.nud') return { mesh: parseNamcoNud(new Uint8Array(buf), file.name) };
  if (ext === '.msh') return { mesh: parseBattlefrontMsh(new Uint8Array(buf), file.name) };
  if (ext === '.nj' || ext === '.xj') return { mesh: parseSegaNinja(new Uint8Array(buf), file.name) };
  if (ext === '.ebm' || ext === '.o') return { mesh: parseEaLegacyModel(new Uint8Array(buf), file.name) };
  if (ext === '.ydr') return { mesh: parseRageYdr(new Uint8Array(buf), file.name) };
  if (ext === '.c4d') return { mesh: parseCinema4d(new Uint8Array(buf), file.name) };
  if (ext === '.max') return { mesh: parse3dsMaxPreview(new Uint8Array(buf), file.name) };

  // 60–100+. Assimp WebAssembly C++ Engine Formats (.blend, .x, .smd, .mdl, .md3, .md5mesh, .dxf, .b3d, .ms3d, .ac, .ase, .cob, .lxo, .ogex, .sib, etc.)
  if ((ASSIMP_EXTENSIONS as readonly string[]).includes(ext)) {
    // .zgl is gzip/zlib-compressed .xgl; inflate to .xgl so Assimp WASM imports it reliably
    if (ext === '.zgl') {
      const bytes = new Uint8Array(buf);
      if (bytes.byteLength > 2 && ((bytes[0] === 0x1f && bytes[1] === 0x8b) || bytes[0] === 0x78)) {
        try {
          const inflated = pako.inflate(bytes);
          const xglFile = new File([inflated], file.name.replace(/\.zgl$/i, '.xgl'));
          return await loadViaAssimpWasm(xglFile, 'Assimp 3D (.zgl)', companionMap);
        } catch {
          // Fall through to Assimp direct
        }
      }
    }
    const prettyName =
      ext === '.blend'
        ? 'Blender (.blend)'
        : ext === '.x'
          ? 'DirectX (.x)'
          : ext === '.smd'
            ? 'Valve Source (.smd)'
            : ext === '.dxf'
              ? 'AutoCAD DXF (.dxf)'
              : ext === '.md5mesh'
                ? 'id Tech 4 (.md5mesh)'
                : `Assimp 3D (${ext})`;
    return loadViaAssimpWasm(file, prettyName, companionMap);
  }

  throw new Error(
    `Unsupported 3D model extension "${ext}". Supported: ${MODEL_EXTENSIONS.length}+ 3D formats (or .zip archives containing them)`,
  );
}

export interface ClassifiedDrop {
  modelFile: File | null;
  mtlFile: File | null;
  rx3TextureFile: File | null;
  colorFile: File | null;
  normalFile: File | null;
  extraTextureFiles: File[];
  unsupportedFiles: File[];
  companionMap: Map<string, File>;
  unpackedZips: string[];
}

function isNormalName(name: string): boolean {
  const low = name.toLowerCase();
  return (
    low.includes('_n_') ||
    low.includes('_nm') ||
    low.includes('nrm') ||
    low.includes('normal') ||
    low.includes('bump') ||
    low.includes('_n.')
  );
}

function isSpecName(name: string): boolean {
  const low = name.toLowerCase();
  return (
    low.includes('_s_') ||
    low.includes('srm') ||
    low.includes('spec') ||
    low.includes('rough') ||
    low.includes('metal') ||
    low.includes('_ao') ||
    low.includes('occlusion')
  );
}

function isDiffuseName(name: string): boolean {
  const low = name.toLowerCase();
  return (
    low.includes('_c_') ||
    low.includes('_cm') ||
    low.includes('bsm') ||
    low.includes('diffuse') ||
    low.includes('albedo') ||
    low.includes('basecolor') ||
    low.includes('base_color') ||
    low.includes('color') ||
    low.includes('colour')
  );
}

// Prefer richer model formats if an archive contains multiple models (and keep companion .vvd/.vtx & generic .json/.xml last)
function modelPriority(ext: string): number {
  const order = [
    '.glb',
    '.gltf',
    '.rx3',
    '.fmdl',
    '.mview',
    '.blend',
    '.nif',
    '.step',
    '.stp',
    '.iges',
    '.igs',
    '.brep',
    '.brres',
    '.mdl0',
    '.bmd',
    '.bdl',
    '.nsbmd',
    '.bfres',
    '.bch',
    '.cgfx',
    '.mod',
    '.gmd',
    '.nud',
    '.msh',
    '.ydr',
    '.tmd',
    '.gmo',
    '.gr2',
    '.mdl',
    '.fbx',
    '.obj',
    '.dae',
    '.usdz',
    '.usd',
    '.psk',
    '.pskx',
    '.dff',
    '.bsp',
    '.map',
    '.3ds',
    '.x',
    '.smd',
    '.3mf',
    '.amf',
    '.ply',
    '.stl',
    '.las',
    '.laz',
    '.pcd',
    '.xyz',
    '.pts',
  ];
  const idx = order.indexOf(ext);
  if (idx >= 0) return idx;
  if (ext === '.vvd' || ext === '.vtx' || ext === '.bgsm' || ext === '.bgem' || ext === '.md5anim' || ext === '.psa') return 900;
  if (ext === '.json' || ext === '.xml') return 999;
  return 99;
}

/** Smartly unpack .zip archives and sort dropped files into model, RX3 texture archive, color texture, normal map, and MTL. */
export async function classifyDroppedFiles(rawFiles: File[]): Promise<ClassifiedDrop> {
  const { files, companionMap, unpackedZips } = await expandDroppedFiles(rawFiles);

  const res: ClassifiedDrop = {
    modelFile: null,
    mtlFile: null,
    rx3TextureFile: null,
    colorFile: null,
    normalFile: null,
    extraTextureFiles: [],
    unsupportedFiles: [],
    companionMap,
    unpackedZips,
  };

  const modelCandidates: File[] = [];
  const textureCandidates: File[] = [];

  for (const f of files) {
    const ext = getExtension(f.name);
    if (ext === '.mtl') {
      res.mtlFile = f;
    } else if (ext === '.bin') {
      // Companion glTF binary buffer — already registered in companionMap
      continue;
    } else if (ext === '.rx3') {
      const bytes = new Uint8Array(await f.slice(0, Math.min(f.size, 65536)).arrayBuffer());
      const low = f.name.toLowerCase();
      if (low.includes('_texture') || isRx3TexturesFile(bytes)) {
        res.rx3TextureFile = f;
      } else {
        modelCandidates.push(f);
      }
    } else if ((MODEL_EXTENSIONS as readonly string[]).includes(ext)) {
      modelCandidates.push(f);
    } else if ((TEXTURE_EXTENSIONS as readonly string[]).includes(ext)) {
      textureCandidates.push(f);
    } else {
      res.unsupportedFiles.push(f);
    }
  }

  if (modelCandidates.length > 0) {
    modelCandidates.sort((a, b) => modelPriority(getExtension(a.name)) - modelPriority(getExtension(b.name)));
    res.modelFile = modelCandidates[0];
  }

  // If a RenderWare .dff is paired with a .txd, let parseDffFile extract both color & normal from the .txd via companionMap
  const modelExt = res.modelFile ? getExtension(res.modelFile.name) : '';
  const filteredTextureCandidates =
    modelExt === '.dff'
      ? textureCandidates.filter((tf) => getExtension(tf.name) !== '.txd')
      : textureCandidates;

  // If Bethesda .bgsm/.bgem material descriptor was dropped alongside .nif + .dds, honor its diffuse/normal paths first
  if (modelExt === '.nif') {
    const matFile = modelCandidates.find((f) => {
      const e = getExtension(f.name);
      return e === '.bgsm' || e === '.bgem';
    });
    if (matFile) {
      try {
        const matInfo = parseBethesdaMaterial(new Uint8Array(await matFile.arrayBuffer()));
        if (matInfo?.diffusePath) {
          const dBase = baseNameOf(matInfo.diffusePath).toLowerCase();
          const match = filteredTextureCandidates.find((tf) => tf.name.toLowerCase() === dBase);
          if (match) res.colorFile = match;
        }
        if (matInfo?.normalPath) {
          const nBase = baseNameOf(matInfo.normalPath).toLowerCase();
          const match = filteredTextureCandidates.find((tf) => tf.name.toLowerCase() === nBase);
          if (match) res.normalFile = match;
        }
      } catch {
        // Fallback to filename heuristics below
      }
    }
  }

  // Classify image textures by filename heuristics
  const remaining: File[] = [];
  for (const tf of filteredTextureCandidates) {
    if (tf === res.colorFile || tf === res.normalFile) continue;
    if (!res.normalFile && isNormalName(tf.name)) {
      res.normalFile = tf;
    } else if (!res.colorFile && isDiffuseName(tf.name)) {
      res.colorFile = tf;
    } else if (isSpecName(tf.name)) {
      res.extraTextureFiles.push(tf);
    } else {
      remaining.push(tf);
    }
  }
  for (const tf of remaining) {
    if (!res.colorFile) {
      res.colorFile = tf;
    } else if (!res.normalFile) {
      res.normalFile = tf;
    } else {
      res.extraTextureFiles.push(tf);
    }
  }

  return res;
}

export async function loadRx3TextureArchive(file: File): Promise<{
  parsed: Rx3ParsedTextures;
  color: RgbaImage | null;
  normal: RgbaImage | null;
}> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const parsed = readRx3Textures(bytes);
  let color: RgbaImage | null = null;
  let normal: RgbaImage | null = null;

  for (const entry of parsed.textures) {
    const mip0 = entry.mips[0];
    if (!mip0) continue;
    const low = entry.name.toLowerCase();
    if (!normal && (low.includes('nm') || low.includes('nrm') || low.includes('normal'))) {
      normal = { ...mip0, name: entry.name };
    } else if (!color) {
      color = { ...mip0, name: entry.name };
    } else if (!normal) {
      normal = { ...mip0, name: entry.name };
    }
  }
  return { parsed, color, normal };
}

export { decodeImageFile };
