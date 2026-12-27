import fs from 'node:fs';
import path from 'node:path';

let file: string | null = null;
export function initLog(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  file = path.join(dir, 'clip-bank.log');
  try { if (fs.statSync(file).size > 5e6) fs.renameSync(file, path.join(dir, 'clip-bank.1.log')); } catch { /* first run */ }
}
/** Never pass credentials here: request URLs are redacted, everything else is written as is. */
export function log(level: 'info' | 'warn' | 'error', msg: string) {
  const line = `${new Date().toISOString()} ${level.toUpperCase()} ${redact(msg)}\n`;
  if (file) { try { fs.appendFileSync(file, line); } catch { /* disk full: nothing else we can do */ } }
}
export const redact = (s: string) => s.replace(/([?&](?:key|access_token|token)=)[^&\s"']+/gi, '$1***');
export const logTail = (n = 300) => {
  if (!file) return '';
  try { return fs.readFileSync(file, 'utf8').split('\n').slice(-n).join('\n'); } catch { return ''; }
};
