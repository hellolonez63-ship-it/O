import JSZip from 'jszip';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { computeSmoothNormals, computeTangents } from './geometry';
import { rgbaToPngBlob } from './textures';
import type { MeshData, RgbaImage } from './types';

function rgbaToCanvasTexture(img: RgbaImage, isColor: boolean): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d')!;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.name = img.name || (isColor ? 'albedo' : 'normal');
  tex.flipY = false;
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.needsUpdate = true;
  return tex;
}

/**
 * Export any loaded mesh (including FIFA .rx3!) + color/normal textures to a standard
 * binary glTF (.glb) file with embedded PNG textures — opens cleanly in Blender,
 * Prisma3D (Android), Blockbench, and Windows 3D Viewer.
 */
export async function exportMeshToGlb(
  mesh: MeshData,
  colorImg: RgbaImage | null,
  normalImg: RgbaImage | null,
  baseName = 'fifa_ball',
): Promise<Blob> {
  const n = mesh.positions.length / 3;
  const posF32 = new Float32Array(n * 3);
  for (let i = 0; i < n * 3; i++) posF32[i] = mesh.positions[i];

  const uvF32 = new Float32Array(mesh.uvs.length);
  for (let i = 0; i < mesh.uvs.length; i++) uvF32[i] = mesh.uvs[i];

  const norms =
    mesh.normals && mesh.normals.length === n * 3
      ? mesh.normals
      : computeSmoothNormals(mesh.positions, mesh.indices);
  const nrmF32 = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    let nx = norms[i * 3];
    let ny = norms[i * 3 + 1];
    let nz = norms[i * 3 + 2];
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-6) {
      nx /= len;
      ny /= len;
      nz /= len;
    } else {
      nx = 0;
      ny = 1;
      nz = 0;
    }
    nrmF32[i * 3] = nx;
    nrmF32[i * 3 + 1] = ny;
    nrmF32[i * 3 + 2] = nz;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(posF32, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(nrmF32, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvF32, 2));
  if (normalImg) {
    const tangs =
      mesh.tangents && mesh.tangents.length === n * 3
        ? mesh.tangents
        : computeTangents(mesh.positions, mesh.uvs, norms, mesh.indices);
    const tan4 = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      let tx = tangs[i * 3];
      let ty = tangs[i * 3 + 1];
      let tz = tangs[i * 3 + 2];
      const len = Math.hypot(tx, ty, tz);
      if (len > 1e-6) {
        tx /= len;
        ty /= len;
        tz /= len;
      } else {
        tx = 1;
        ty = 0;
        tz = 0;
      }
      tan4[i * 4] = tx;
      tan4[i * 4 + 1] = ty;
      tan4[i * 4 + 2] = tz;
      tan4[i * 4 + 3] = 1.0;
    }
    geom.setAttribute('tangent', new THREE.BufferAttribute(tan4, 4));
  }
  geom.setIndex(new THREE.BufferAttribute(new Uint32Array(mesh.indices), 1));

  const mapTex = colorImg ? rgbaToCanvasTexture(colorImg, true) : null;
  const normalTex = normalImg ? rgbaToCanvasTexture(normalImg, false) : null;

  const mat = new THREE.MeshStandardMaterial({
    name: `${baseName}_mat`,
    map: mapTex,
    normalMap: normalTex,
    roughness: 0.42,
    metalness: 0.04,
  });

  const threeMesh = new THREE.Mesh(geom, mat);
  threeMesh.name = baseName;

  const exporter = new GLTFExporter();
  try {
    const glbBuffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      exporter.parse(
        threeMesh,
        (res) => {
          if (res instanceof ArrayBuffer) {
            resolve(res);
          } else {
            reject(new Error('GLTFExporter returned JSON instead of binary GLB'));
          }
        },
        (err) => reject(err instanceof Error ? err : new Error(String(err))),
        { binary: true },
      );
    });
    return new Blob([glbBuffer], { type: 'model/gltf-binary' });
  } finally {
    geom.dispose();
    mapTex?.dispose();
    normalTex?.dispose();
    mat.dispose();
  }
}

/** Build Wavefront OBJ text (converts V back to OpenGL bottom-left origin: 1 - v). */
export function buildObjText(mesh: MeshData, baseName = 'fifa_ball', mtlFileName?: string): string {
  const n = mesh.positions.length / 3;
  const norms =
    mesh.normals && mesh.normals.length === n * 3
      ? mesh.normals
      : computeSmoothNormals(mesh.positions, mesh.indices);

  const lines: string[] = [];
  lines.push(`# Exported by RX3 Ball Studio`);
  if (mtlFileName) {
    lines.push(`mtllib ${mtlFileName}`);
  }
  lines.push(`o ${baseName}`);

  for (let i = 0; i < n; i++) {
    lines.push(
      `v ${mesh.positions[i * 3].toFixed(6)} ${mesh.positions[i * 3 + 1].toFixed(6)} ${mesh.positions[i * 3 + 2].toFixed(6)}`,
    );
  }
  for (let i = 0; i < n; i++) {
    const u = mesh.uvs[i * 2];
    const v = 1.0 - mesh.uvs[i * 2 + 1];
    lines.push(`vt ${u.toFixed(6)} ${v.toFixed(6)}`);
  }
  for (let i = 0; i < n; i++) {
    lines.push(
      `vn ${norms[i * 3].toFixed(6)} ${norms[i * 3 + 1].toFixed(6)} ${norms[i * 3 + 2].toFixed(6)}`,
    );
  }

  if (mtlFileName) {
    lines.push(`usemtl ${baseName}_mat`);
  }
  lines.push('s 1');

  const tris = Math.floor(mesh.indices.length / 3);
  for (let t = 0; t < tris; t++) {
    const a = mesh.indices[t * 3] + 1;
    const b = mesh.indices[t * 3 + 1] + 1;
    const c = mesh.indices[t * 3 + 2] + 1;
    lines.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}`);
  }

  return lines.join('\n') + '\n';
}

/** Export any loaded mesh + textures to a ready-to-open OBJ + MTL + PNG bundle (.zip). */
export async function exportMeshToObjZip(
  mesh: MeshData,
  colorImg: RgbaImage | null,
  normalImg: RgbaImage | null,
  baseName = 'fifa_ball',
): Promise<Blob> {
  const safe = baseName.replace(/[^\w.-]+/g, '_');
  const mtlName = `${safe}.mtl`;
  const colorName = `${safe}_color.png`;
  const normalName = `${safe}_normal.png`;

  const objText = buildObjText(mesh, safe, mtlName);
  const mtlLines = [
    '# Exported by RX3 Ball Studio',
    `newmtl ${safe}_mat`,
    'Ka 1.000 1.000 1.000',
    'Kd 1.000 1.000 1.000',
    'Ks 0.250 0.250 0.250',
    'Ns 64.0',
    'd 1.0',
  ];
  if (colorImg) mtlLines.push(`map_Kd ${colorName}`);
  if (normalImg) mtlLines.push(`map_Bump ${normalName}`);

  const zip = new JSZip();
  zip.file(`${safe}.obj`, objText);
  zip.file(mtlName, mtlLines.join('\n') + '\n');
  if (colorImg) {
    zip.file(colorName, await rgbaToPngBlob(colorImg));
  }
  if (normalImg) {
    zip.file(normalName, await rgbaToPngBlob(normalImg));
  }

  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}
