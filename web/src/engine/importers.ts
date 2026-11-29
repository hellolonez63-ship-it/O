import * as THREE from 'three';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';

import { generateSphericalUvs } from './geometry';
import { isRx3TexturesFile, readRx3Model, readRx3Textures } from './rx3';
import { decodeImageFile, extractImageFromHtmlSource } from './textures';
import type { MeshData, RgbaImage, Rx3ParsedModel, Rx3ParsedTextures } from './types';

export const MODEL_EXTENSIONS = [
  '.rx3',
  '.glb',
  '.gltf',
  '.obj',
  '.fbx',
  '.stl',
  '.ply',
  '.dae',
  '.3ds',
] as const;

export const TEXTURE_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.dds',
  '.tga',
  '.bmp',
  '.gif',
  '.svg',
] as const;

export function getExtension(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(idx).toLowerCase() : '';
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
      const m = mat as THREE.MeshStandardMaterial & { map?: THREE.Texture; normalMap?: THREE.Texture };
      if (!extractedColor && m.map && m.map.image) {
        extractedColor = extractImageFromHtmlSource(m.map.image, m.map.name || 'embedded_color');
      }
      if (!extractedNormal && m.normalMap && m.normalMap.image) {
        extractedNormal = extractImageFromHtmlSource(m.normalMap.image, m.normalMap.name || 'embedded_normal');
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
    warnings.push(
      `Mesh had no UV coordinates — generated automatic spherical UV projection.`,
    );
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

export interface LoadedModelBundle {
  mesh: MeshData;
  parsedRx3Model?: Rx3ParsedModel;
}

export async function loadAnyModelFile(
  file: File,
  mtlFile?: File | null,
): Promise<LoadedModelBundle> {
  const ext = getExtension(file.name);
  const buf = await file.arrayBuffer();

  // 1. RX3 (Mobile or PC)
  if (ext === '.rx3') {
    const bytes = new Uint8Array(buf);
    if (isRx3TexturesFile(bytes)) {
      throw new Error(`"${file.name}" is an RX3 texture archive, not a 3D model. Drop it into the textures slot or alongside the model .rx3.`);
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

  // 2. GLB / GLTF
  if (ext === '.glb' || ext === '.gltf') {
    const loader = new GLTFLoader();
    const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
      loader.parse(buf, '', (res) => resolve(res), (err) => reject(err));
    });
    // glTF already uses v=0 at top, matching FIFA RX3 directly
    const mesh = collectThreeObjectMeshes(gltf.scene, file.name, ext === '.glb' ? 'glTF Binary (.glb)' : 'glTF (.gltf)', false);
    return { mesh };
  }

  // 3. OBJ (+ optional MTL)
  if (ext === '.obj') {
    const text = new TextDecoder().decode(buf);
    const objLoader = new OBJLoader();
    if (mtlFile) {
      try {
        const mtlText = await mtlFile.text();
        const mtlLoader = new MTLLoader();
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
  }

  // 4. FBX
  if (ext === '.fbx') {
    const loader = new FBXLoader();
    const group = loader.parse(buf, '');
    const mesh = collectThreeObjectMeshes(group, file.name, 'Autodesk FBX (.fbx)', true);
    return { mesh };
  }

  // 5. STL
  if (ext === '.stl') {
    const loader = new STLLoader();
    const geom = loader.parse(buf);
    const mesh = collectBufferGeometry(geom, file.name, 'Stereolithography (.stl)', true);
    return { mesh };
  }

  // 6. PLY
  if (ext === '.ply') {
    const loader = new PLYLoader();
    const geom = loader.parse(buf);
    const mesh = collectBufferGeometry(geom, file.name, 'Polygon File (.ply)', true);
    return { mesh };
  }

  // 7. Collada (.dae)
  if (ext === '.dae') {
    const text = new TextDecoder().decode(buf);
    const loader = new ColladaLoader();
    const dae = loader.parse(text, '');
    const mesh = collectThreeObjectMeshes(dae.scene, file.name, 'Collada (.dae)', true);
    return { mesh };
  }

  // 8. 3DS
  if (ext === '.3ds') {
    const loader = new TDSLoader();
    const group = loader.parse(buf, '');
    const mesh = collectThreeObjectMeshes(group, file.name, '3D Studio (.3ds)', true);
    return { mesh };
  }

  throw new Error(`Unsupported 3D model extension "${ext}". Supported: ${MODEL_EXTENSIONS.join(', ')}`);
}

export interface ClassifiedDrop {
  modelFile: File | null;
  mtlFile: File | null;
  rx3TextureFile: File | null;
  colorFile: File | null;
  normalFile: File | null;
  extraTextureFiles: File[];
  unsupportedFiles: File[];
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
  return low.includes('_s_') || low.includes('srm') || low.includes('spec') || low.includes('rough') || low.includes('metal');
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

/** Smartly sort a batch of dropped files into model, RX3 texture archive, color texture, normal map, and MTL. */
export async function classifyDroppedFiles(files: File[]): Promise<ClassifiedDrop> {
  const res: ClassifiedDrop = {
    modelFile: null,
    mtlFile: null,
    rx3TextureFile: null,
    colorFile: null,
    normalFile: null,
    extraTextureFiles: [],
    unsupportedFiles: [],
  };

  const textureCandidates: File[] = [];

  for (const f of files) {
    const ext = getExtension(f.name);
    if (ext === '.mtl') {
      res.mtlFile = f;
    } else if (ext === '.rx3') {
      const bytes = new Uint8Array(await f.slice(0, Math.min(f.size, 65536)).arrayBuffer());
      const low = f.name.toLowerCase();
      if (low.includes('_texture') || isRx3TexturesFile(bytes)) {
        res.rx3TextureFile = f;
      } else {
        res.modelFile = f;
      }
    } else if ((MODEL_EXTENSIONS as readonly string[]).includes(ext)) {
      res.modelFile = f;
    } else if ((TEXTURE_EXTENSIONS as readonly string[]).includes(ext)) {
      textureCandidates.push(f);
    } else {
      res.unsupportedFiles.push(f);
    }
  }

  // Classify image textures by filename heuristics
  const remaining: File[] = [];
  for (const tf of textureCandidates) {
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
