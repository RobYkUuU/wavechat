import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { cleanOcr } from './tagging';

const req = createRequire(path.join(__dirname, 'x.js'));
const unpacked = (p: string) => p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
export function langDir() { return unpacked(path.join(path.dirname(req.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int')); }
export const ocrAvailable = () => { try { return fs.existsSync(path.join(langDir(), 'eng.traineddata.gz')); } catch { return false; } };

/** Offline Tesseract in its own worker thread; calls are serialized by the worker. */
let worker: Promise<any> | null = null;
function getWorker() {
  return (worker ??= (async () => {
    const T = req('tesseract.js');
    const w = await T.createWorker('eng', 1, { langPath: langDir(), cacheMethod: 'none', gzip: true, errorHandler: () => {},
      workerPath: unpacked(path.join(path.dirname(req.resolve('tesseract.js/package.json')), 'src/worker-script/node/index.js')) });
    await w.setParameters({ tessedit_pageseg_mode: '11' }); // sparse text: signs, labels, captions
    return w;
  })().catch((e) => { worker = null; throw e; }));
}
export async function ocr(image: string): Promise<string> {
  const { data } = await (await getWorker()).recognize(image, {}, { blocks: true, text: false });
  const words: { text: string; confidence: number }[] = [];
  for (const b of data.blocks ?? []) for (const p of b.paragraphs) for (const l of p.lines) for (const w of l.words) words.push(w);
  return cleanOcr(words);
}
export async function stopOcr() { const w = worker; worker = null; if (w) await (await w.catch(() => null))?.terminate(); }
