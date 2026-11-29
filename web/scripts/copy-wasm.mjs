import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = resolve(root, 'node_modules/assimpjs/dist');
const dstDir = resolve(root, 'public/wasm');

if (existsSync(srcDir)) {
  mkdirSync(dstDir, { recursive: true });
  for (const name of ['assimpjs.js', 'assimpjs.wasm']) {
    const src = resolve(srcDir, name);
    if (existsSync(src)) {
      copyFileSync(src, resolve(dstDir, name));
    }
  }
}
