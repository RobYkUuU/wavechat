import { build } from 'esbuild';
import { build as vite } from 'vite';
import fs from 'node:fs';
fs.rmSync('dist', { recursive: true, force: true });
const common = { bundle: true, platform: 'node', target: 'node24', format: 'cjs', sourcemap: true, logLevel: 'warning', external: ['electron', 'tesseract.js', 'onnxruntime-web', '@tesseract.js-data/eng'] };
await Promise.all([
  build({ ...common, entryPoints: { 'main/main': 'src/main/main.ts', 'main/preload': 'src/main/preload.ts', 'engine/index': 'src/engine/index.ts', 'engine/vision-worker': 'src/engine/vision-worker.ts' }, outdir: 'dist', outExtension: { '.js': '.cjs' } }),
  vite({ logLevel: 'warn' }),
]);
console.log('Built dist/');
