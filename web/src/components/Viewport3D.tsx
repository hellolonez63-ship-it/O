import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  Camera,
  Grid3X3,
  Layers,
  Pause,
  Play,
  RotateCcw,
  Sun,
  Upload,
} from 'lucide-react';
import type { RgbaImage } from '../engine/types';

export type RenderMode = 'pbr' | 'wireframe' | 'normals' | 'uv';
export type LightingPreset = 'stadium' | 'studio' | 'pitch';

export interface ViewportMeshInput {
  positions: Float64Array;
  uvs: Float64Array;
  indices: Uint32Array;
  normals?: Float64Array;
  label?: string;
  formatBadge?: string;
}

interface Viewport3DProps {
  mesh: ViewportMeshInput | null;
  colorTexture: RgbaImage | null;
  normalTexture: RgbaImage | null;
  onDropFiles?: (files: File[]) => void;
  topLeftSlot?: React.ReactNode;
  emptyHint?: string;
  className?: string;
}

function createUvCheckerTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const cells = 8;
  const step = size / cells;
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const dark = (x + y) % 2 === 0;
      ctx.fillStyle = dark ? '#18202c' : '#e2e8f0';
      ctx.fillRect(x * step, y * step, step, step);
      ctx.fillStyle = dark ? '#34f5a1' : '#0f172a';
      ctx.font = 'bold 14px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${String.fromCharCode(65 + x)}${y + 1}`, x * step + step / 2, y * step + step / 2);
    }
  }
  // Top-edge U/V arrow strip
  ctx.fillStyle = '#10e88a';
  ctx.fillRect(0, 0, size, 8);
  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(0, size - 8, size, 8);

  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function rgbaToThreeTexture(img: RgbaImage, isColor: boolean): THREE.DataTexture {
  const bytes = new Uint8Array(img.data.byteLength);
  bytes.set(img.data);
  const tex = new THREE.DataTexture(bytes, img.width, img.height, THREE.RGBAFormat);
  tex.flipY = false;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.needsUpdate = true;
  return tex;
}

export const Viewport3D: React.FC<Viewport3DProps> = ({
  mesh,
  colorTexture,
  normalTexture,
  onDropFiles,
  topLeftSlot,
  emptyHint = 'Drop any 3D model (.rx3, .glb, .obj, .fbx, .stl, .ply, .dae, .3ds) or ball texture here',
  className = '',
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const ballGroupRef = useRef<THREE.Group | null>(null);
  const lightsRef = useRef<{
    key: THREE.DirectionalLight;
    fill: THREE.DirectionalLight;
    rim: THREE.DirectionalLight;
    hemi: THREE.HemisphereLight;
  } | null>(null);

  const [renderMode, setRenderMode] = useState<RenderMode>('pbr');
  const [lighting, setLighting] = useState<LightingPreset>('stadium');
  const [autoSpin, setAutoSpin] = useState<boolean>(true);
  const [isDragOver, setIsDragOver] = useState<boolean>(false);
  const autoSpinRef = useRef<boolean>(true);

  useEffect(() => {
    autoSpinRef.current = autoSpin;
  }, [autoSpin]);

  // Initialize Three.js scene once
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(
      36,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.05,
      1000,
    );
    camera.position.set(0, 4.2, 28);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    rendererRef.current = renderer;

    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    // Procedural studio reflection environment (zero external requests)
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    scene.environmentIntensity = 0.45;
    pmrem.dispose();

    // Lighting rig
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x0f291e, 0.65);
    scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(16, 24, 18);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 2;
    key.shadow.camera.far = 80;
    const d = 16;
    key.shadow.camera.left = -d;
    key.shadow.camera.right = d;
    key.shadow.camera.top = d;
    key.shadow.camera.bottom = -d;
    key.shadow.bias = -0.0005;
    scene.add(key);

    const fill = new THREE.DirectionalLight(0x93c5fd, 0.85);
    fill.position.set(-20, 8, 12);
    scene.add(fill);

    const rim = new THREE.DirectionalLight(0x34f5a1, 0.9);
    rim.position.set(-6, 14, -22);
    scene.add(rim);

    lightsRef.current = { key, fill, rim, hemi };

    // Subtle shadow catcher floor disk
    const floorGeom = new THREE.CircleGeometry(18, 64);
    const floorMat = new THREE.ShadowMaterial({ opacity: 0.42 });
    const floor = new THREE.Mesh(floorGeom, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -10.15;
    floor.receiveShadow = true;
    scene.add(floor);

    // Subtle ring under ball
    const ringGeom = new THREE.RingGeometry(10.8, 11.05, 96);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x10e88a,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(ringGeom, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -10.12;
    scene.add(ring);

    const ballGroup = new THREE.Group();
    scene.add(ballGroup);
    ballGroupRef.current = ballGroup;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.minDistance = 13;
    controls.maxDistance = 68;
    controls.enablePan = false;
    controlsRef.current = controls;

    let rafId = 0;
    const clock = new THREE.Clock();

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(clock.getDelta(), 0.05);
      if (autoSpinRef.current && ballGroupRef.current) {
        ballGroupRef.current.rotation.y += dt * 0.42;
      }
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const ro = new ResizeObserver(() => {
      if (!container || !rendererRef.current || !cameraRef.current) return;
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      cameraRef.current.aspect = w / h;
      cameraRef.current.updateProjectionMatrix();
      rendererRef.current.setSize(w, h);
    });
    ro.observe(container);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      controls.dispose();
      envTex.dispose();
      floorGeom.dispose();
      floorMat.dispose();
      ringGeom.dispose();
      ringMat.dispose();
      renderer.dispose();
    };
  }, []);

  // Update lighting preset
  useEffect(() => {
    const lights = lightsRef.current;
    const scene = sceneRef.current;
    if (!lights || !scene) return;
    if (lighting === 'stadium') {
      lights.key.color.setHex(0xffffff);
      lights.key.intensity = 2.25;
      lights.fill.color.setHex(0x93c5fd);
      lights.fill.intensity = 0.85;
      lights.rim.color.setHex(0x34f5a1);
      lights.rim.intensity = 0.95;
      lights.hemi.color.setHex(0xdbeafe);
      lights.hemi.groundColor.setHex(0x0f291e);
      lights.hemi.intensity = 0.6;
      scene.environmentIntensity = 0.45;
    } else if (lighting === 'studio') {
      lights.key.color.setHex(0xfff7ed);
      lights.key.intensity = 1.9;
      lights.fill.color.setHex(0xe2e8f0);
      lights.fill.intensity = 1.15;
      lights.rim.color.setHex(0xffffff);
      lights.rim.intensity = 0.7;
      lights.hemi.color.setHex(0xffffff);
      lights.hemi.groundColor.setHex(0x1e293b);
      lights.hemi.intensity = 0.75;
      scene.environmentIntensity = 0.65;
    } else {
      // Daylight pitch
      lights.key.color.setHex(0xfffbeb);
      lights.key.intensity = 2.6;
      lights.fill.color.setHex(0xbae6fd);
      lights.fill.intensity = 1.0;
      lights.rim.color.setHex(0x86efac);
      lights.rim.intensity = 0.5;
      lights.hemi.color.setHex(0xe0f2fe);
      lights.hemi.groundColor.setHex(0x14532d);
      lights.hemi.intensity = 0.95;
      scene.environmentIntensity = 0.35;
    }
  }, [lighting]);

  // Rebuild ball mesh whenever geometry, textures, or renderMode changes
  useEffect(() => {
    const group = ballGroupRef.current;
    if (!group) return;

    // Clean up old children
    const disposables: Array<{ dispose: () => void }> = [];
    while (group.children.length > 0) {
      const child = group.children.pop()!;
      child.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
          obj.geometry?.dispose();
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (!m) continue;
            const sm = m as THREE.MeshStandardMaterial;
            sm.map?.dispose();
            sm.normalMap?.dispose();
            m.dispose();
          }
        }
      });
    }

    if (!mesh || mesh.positions.length === 0) return;

    // Normalize display geometry to radius ~10 centered at origin so any scale model frames cleanly
    const n = mesh.positions.length / 3;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = mesh.positions[i * 3];
      const y = mesh.positions[i * 3 + 1];
      const z = mesh.positions[i * 3 + 2];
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
    let maxR = 0;
    for (let i = 0; i < n; i++) {
      const r = Math.hypot(
        mesh.positions[i * 3] - cx,
        mesh.positions[i * 3 + 1] - cy,
        mesh.positions[i * 3 + 2] - cz,
      );
      if (r > maxR) maxR = r;
    }
    const displayScale = maxR > 1e-6 ? 10.0 / maxR : 1.0;

    const posF32 = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      posF32[i * 3] = (mesh.positions[i * 3] - cx) * displayScale;
      posF32[i * 3 + 1] = (mesh.positions[i * 3 + 1] - cy) * displayScale;
      posF32[i * 3 + 2] = (mesh.positions[i * 3 + 2] - cz) * displayScale;
    }
    const uvF32 = new Float32Array(mesh.uvs.length);
    for (let i = 0; i < mesh.uvs.length; i++) uvF32[i] = mesh.uvs[i];

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(posF32, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvF32, 2));
    geom.setIndex(new THREE.BufferAttribute(mesh.indices, 1));

    if (mesh.normals && mesh.normals.length === n * 3) {
      let hasNonZero = false;
      const nrmF32 = new Float32Array(n * 3);
      for (let i = 0; i < n * 3; i++) {
        nrmF32[i] = mesh.normals[i];
        if (Math.abs(nrmF32[i]) > 1e-4) hasNonZero = true;
      }
      if (hasNonZero) {
        geom.setAttribute('normal', new THREE.BufferAttribute(nrmF32, 3));
      } else {
        geom.computeVertexNormals();
      }
    } else {
      geom.computeVertexNormals();
    }

    let mat: THREE.Material;
    if (renderMode === 'normals') {
      mat = new THREE.MeshNormalMaterial({ flatShading: false });
    } else if (renderMode === 'uv') {
      const checker = createUvCheckerTexture();
      disposables.push(checker);
      mat = new THREE.MeshStandardMaterial({
        map: checker,
        roughness: 0.45,
        metalness: 0.05,
      });
    } else {
      const colTex = colorTexture ? rgbaToThreeTexture(colorTexture, true) : null;
      const nrmTex = normalTexture ? rgbaToThreeTexture(normalTexture, false) : null;
      if (colTex) disposables.push(colTex);
      if (nrmTex) disposables.push(nrmTex);

      mat = new THREE.MeshStandardMaterial({
        map: colTex,
        normalMap: nrmTex,
        normalScale: new THREE.Vector2(1.15, 1.15),
        color: colTex ? 0xffffff : 0xdbe4f0,
        roughness: 0.36,
        metalness: 0.04,
      });
    }

    const ballMesh = new THREE.Mesh(geom, mat);
    ballMesh.castShadow = true;
    ballMesh.receiveShadow = true;
    group.add(ballMesh);

    if (renderMode === 'wireframe') {
      const wireMat = new THREE.MeshBasicMaterial({
        color: 0x10e88a,
        wireframe: true,
        transparent: true,
        opacity: 0.45,
      });
      const wireMesh = new THREE.Mesh(geom.clone(), wireMat);
      wireMesh.scale.setScalar(1.003);
      group.add(wireMesh);
    }

    return () => {
      for (const d of disposables) d.dispose();
    };
  }, [mesh, colorTexture, normalTexture, renderMode]);

  const handleResetCamera = () => {
    if (!cameraRef.current || !controlsRef.current || !ballGroupRef.current) return;
    cameraRef.current.position.set(0, 4.2, 28);
    controlsRef.current.target.set(0, 0, 0);
    ballGroupRef.current.rotation.set(0, 0, 0);
    controlsRef.current.update();
  };

  const handleScreenshot = () => {
    if (!rendererRef.current || !sceneRef.current || !cameraRef.current) return;
    rendererRef.current.render(sceneRef.current, cameraRef.current);
    const dataUrl = rendererRef.current.domElement.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${(mesh?.label || 'fifa16-ball').replace(/[^\w.-]+/g, '_')}_preview.png`;
    a.click();
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (!onDropFiles) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (!onDropFiles) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    if (!onDropFiles) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length > 0) onDropFiles(files);
  };

  return (
    <div
      className={`relative w-full h-full min-h-[340px] stage-grid overflow-hidden select-none ${className}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Three.js Canvas Mount */}
      <div ref={mountRef} className="w-full h-full cursor-grab active:cursor-grabbing touch-none" />

      {/* Empty State */}
      {!mesh && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-6 text-center">
          <div className="w-16 h-16 rounded-2xl bg-surface-2/80 border border-white/10 flex items-center justify-center mb-4 shadow-2xl">
            <Upload className="w-7 h-7 text-pitch-400" />
          </div>
          <p className="text-sm font-medium text-slate-200 max-w-md">{emptyHint}</p>
          <p className="text-xs text-slate-500 mt-1.5 font-mono">
            .zip · .big · .cpk · .gma · .rx3 · .blend · .nif · .step · .iges · .fmdl · .mview · .las · .bmd · .brres · 125+ formats
          </p>
        </div>
      )}

      {/* Drag & Drop Highlight Overlay */}
      {isDragOver && (
        <div className="pointer-events-none absolute inset-3 rounded-2xl border-2 border-dashed border-pitch-400 bg-pitch-500/10 backdrop-blur-[2px] flex flex-col items-center justify-center z-30">
          <Upload className="w-10 h-10 text-pitch-400 mb-2 animate-bounce" />
          <p className="text-base font-semibold text-white">Drop files to load into 3D Stage</p>
          <p className="text-xs text-pitch-300 mt-1 font-mono">
            Auto-detects models, textures &amp; RX3 archives
          </p>
        </div>
      )}

      {/* Top-Left HUD Slot */}
      <div className="absolute top-3 left-3 z-20 flex flex-wrap items-center gap-2 max-w-[55%]">
        {topLeftSlot}
        {mesh && (
          <div className="hidden sm:flex items-center gap-2 px-2.5 py-1 rounded-lg bg-surface-1/85 backdrop-blur-md border border-white/10 text-[11px] font-mono text-slate-300">
            <span>{(mesh.positions.length / 3).toLocaleString()} verts</span>
            <span className="text-slate-600">·</span>
            <span>{Math.floor(mesh.indices.length / 3).toLocaleString()} tris</span>
          </div>
        )}
      </div>

      {/* Top-Right Viewport Controls HUD */}
      <div className="absolute top-3 right-3 z-20 flex flex-wrap items-center justify-end gap-1.5">
        {/* Render Mode Pills */}
        <div className="flex items-center p-0.5 rounded-lg bg-surface-1/85 backdrop-blur-md border border-white/10">
          {(
            [
              { id: 'pbr', label: 'PBR' },
              { id: 'wireframe', label: 'Wire' },
              { id: 'normals', label: 'Nrm' },
              { id: 'uv', label: 'UV' },
            ] as const
          ).map((mode) => (
            <button
              key={mode.id}
              type="button"
              onClick={() => setRenderMode(mode.id)}
              className={`px-2 py-1 rounded-md text-[11px] font-medium transition ${
                renderMode === mode.id
                  ? 'bg-pitch-500/20 text-pitch-400 border border-pitch-500/30'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              {mode.label}
            </button>
          ))}
        </div>

        {/* Lighting Preset Cycle */}
        <button
          type="button"
          onClick={() =>
            setLighting((prev) =>
              prev === 'stadium' ? 'studio' : prev === 'studio' ? 'pitch' : 'stadium',
            )
          }
          title="Switch lighting environment"
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-surface-1/85 backdrop-blur-md border border-white/10 text-[11px] font-medium text-slate-300 hover:text-white hover:border-white/20 transition"
        >
          <Sun className="w-3.5 h-3.5 text-amber-400" />
          <span className="capitalize hidden md:inline">{lighting}</span>
        </button>

        {/* Spin Toggle */}
        <button
          type="button"
          onClick={() => setAutoSpin((s) => !s)}
          title={autoSpin ? 'Pause turntable spin' : 'Resume turntable spin'}
          className={`p-1.5 rounded-lg bg-surface-1/85 backdrop-blur-md border transition ${
            autoSpin
              ? 'border-pitch-500/30 text-pitch-400'
              : 'border-white/10 text-slate-400 hover:text-white'
          }`}
        >
          {autoSpin ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
        </button>

        {/* Reset Camera */}
        <button
          type="button"
          onClick={handleResetCamera}
          title="Reset camera"
          className="p-1.5 rounded-lg bg-surface-1/85 backdrop-blur-md border border-white/10 text-slate-400 hover:text-white hover:border-white/20 transition"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>

        {/* Screenshot */}
        {mesh && (
          <button
            type="button"
            onClick={handleScreenshot}
            title="Save PNG snapshot"
            className="p-1.5 rounded-lg bg-surface-1/85 backdrop-blur-md border border-white/10 text-slate-400 hover:text-white hover:border-white/20 transition"
          >
            <Camera className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Bottom-Left Subtle Controls Legend */}
      <div className="pointer-events-none absolute bottom-3 left-3 z-10 hidden sm:flex items-center gap-3 text-[11px] text-slate-500 font-mono">
        <span className="flex items-center gap-1">
          <Layers className="w-3 h-3" /> Drag to orbit
        </span>
        <span>·</span>
        <span className="flex items-center gap-1">
          <Grid3X3 className="w-3 h-3" /> Scroll to zoom
        </span>
      </div>
    </div>
  );
};
