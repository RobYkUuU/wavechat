import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
const files = fs.readdirSync('test').filter((f) => f.endsWith('.test.ts'));
await build({ entryPoints: files.map((f) => 'test/' + f), outdir: 'dist-test', bundle: true, platform: 'node', target: 'node22', format: 'cjs', sourcemap: 'inline', outExtension: { '.js': '.cjs' }, external: ['tesseract.js', '@tesseract.js-data/eng', 'onnxruntime-web'], logLevel: 'warning' });
const only = process.argv[2];
const r = spawnSync(process.execPath, ['--no-warnings', '--enable-source-maps', '--test', ...files.filter((f) => !only || f.includes(only)).map((f) => 'dist-test/' + f.replace(/\.ts$/, '.cjs'))], { stdio: 'inherit' });
process.exit(r.status ?? 1);
