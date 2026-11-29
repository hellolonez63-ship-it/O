import { writeFileSync, mkdirSync } from 'node:fs';
import { convertToMobileRx3 } from '../src/engine/converter';
import { generateDemoBallAssets } from '../src/engine/geometry';
import { STOCK_RADIUS } from '../src/engine/rx3';

mkdirSync('/tmp/rx3_verify', { recursive: true });
const demo = generateDemoBallAssets(512);
const result = convertToMobileRx3(demo.mesh, demo.color, demo.normal, {
  ballId: 1,
  textureSize: 512,
  radius: STOCK_RADIUS,
  keepSourceScale: false,
  flipV: false,
  flipNormalY: false,
  autoDxt5nm: true,
  includeFolderPath: false,
});

writeFileSync('/tmp/rx3_verify/ball_1.rx3', result.modelBytes);
writeFileSync('/tmp/rx3_verify/ball_1_textures.rx3', result.textureBytes);

console.log('TS verify logs:');
for (const line of result.logs) console.log(' ', line);
console.log('Parsed back:', {
  isMobileModel: result.parsedModel.isMobileLayout,
  isMobileTextures: result.parsedTextures.isMobileLayout,
  verts: result.parsedModel.vertexCount,
  tris: result.parsedModel.triangleCount,
  outwardRatio: result.parsedModel.outwardRatio,
  texNames: result.parsedTextures.textures.map((t) => `${t.name} (${t.width}x${t.height}, ${t.mipCount} mips)`),
});
