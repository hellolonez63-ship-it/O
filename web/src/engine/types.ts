export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  name?: string;
  sourceFormat?: string;
}

export interface MeshData {
  positions: Float64Array; // length = numVerts * 3
  uvs: Float64Array;       // length = numVerts * 2
  indices: Uint32Array;    // length = numTris * 3
  normals?: Float64Array;  // length = numVerts * 3
  tangents?: Float64Array; // length = numVerts * 3
  hasOriginalUvs: boolean;
  sourceName: string;
  sourceFormat: string;
  warnings: string[];
  extractedColor?: RgbaImage | null;
  extractedNormal?: RgbaImage | null;
}

export interface Rx3ChunkInfo {
  id: number;
  hexId: string;
  label: string;
  offset: number;
  size: number;
}

export interface Rx3ParsedModel {
  magic: string;
  version: number;
  totalSize: number;
  fileSize: number;
  chunks: Rx3ChunkInfo[];
  vertexFormat: string;
  objectNames: string[];
  textureNames: string[];
  positions: Float64Array;
  uvs: Float64Array;
  normals: Float64Array;
  tangents: Float64Array;
  indices: Uint32Array;
  vertexCount: number;
  triangleCount: number;
  stride: number;
  meanRadius: number;
  outwardRatio: number;
  isMobileLayout: boolean;
}

export interface Rx3ParsedTextureEntry {
  name: string;
  width: number;
  height: number;
  formatCode: number;
  formatName: string;
  mipCount: number;
  mips: RgbaImage[];
}

export interface Rx3ParsedTextures {
  magic: string;
  version: number;
  totalSize: number;
  fileSize: number;
  chunks: Rx3ChunkInfo[];
  textures: Rx3ParsedTextureEntry[];
  isMobileLayout: boolean;
}

export type TextureSize = 256 | 512 | 1024 | 2048 | 4096;

export interface ConversionOptions {
  ballId: number;
  textureSize: TextureSize;
  radius: number;
  keepSourceScale: boolean;
  flipV: boolean;
  flipNormalY: boolean;
  autoDxt5nm: boolean;
  includeFolderPath: boolean;
}

export interface ConversionStats {
  sourceVerts: number;
  sourceTris: number;
  weldedVerts: number;
  triangles: number;
  flippedTriangles: number;
  scaleFactor: number;
  sourceMeanRadius: number;
  outputMeanRadius: number;
  dxt5nmDetected: boolean;
  usedFlatNormal: boolean;
  modelBytesSize: number;
  textureBytesSize: number;
  mipLevels: number;
}

export interface ConversionResult {
  modelBytes: Uint8Array;
  textureBytes: Uint8Array;
  modelFileName: string;
  textureFileName: string;
  parsedModel: Rx3ParsedModel;
  parsedTextures: Rx3ParsedTextures;
  stats: ConversionStats;
  logs: string[];
}
