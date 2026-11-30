import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, '..');
const destDir = path.join(webRoot, 'public', 'wasm');

fs.mkdirSync(destDir, { recursive: true });

const copies = [
  {
    src: path.join(webRoot, 'node_modules', 'assimpjs', 'dist', 'assimpjs.js'),
    dst: path.join(destDir, 'assimpjs.js'),
  },
  {
    src: path.join(webRoot, 'node_modules', 'assimpjs', 'dist', 'assimpjs.wasm'),
    dst: path.join(destDir, 'assimpjs.wasm'),
  },
  {
    src: path.join(webRoot, 'node_modules', 'occt-import-js', 'dist', 'occt-import-js.js'),
    dst: path.join(destDir, 'occt-import-js.js'),
  },
  {
    src: path.join(webRoot, 'node_modules', 'occt-import-js', 'dist', 'occt-import-js.wasm'),
    dst: path.join(destDir, 'occt-import-js.wasm'),
  },
  {
    src: path.join(webRoot, 'node_modules', 'laz-perf', 'lib', 'web', 'laz-perf.wasm'),
    dst: path.join(destDir, 'laz-perf.wasm'),
  },
];

for (const { src, dst } of copies) {
  if (!fs.existsSync(src)) {
    throw new Error(`Missing WASM asset: ${src}. Did npm install run?`);
  }
  fs.copyFileSync(src, dst);
}
console.log(
  `[copy-wasm] Copied ${copies.map((c) => path.basename(c.dst)).join(', ')} -> public/wasm/`,
);
