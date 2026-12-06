import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const srcDir = path.join(rootDir, 'node_modules', 'stockfish', 'bin');
const destDir = path.join(rootDir, 'public', 'stockfish');

const files = [
  'stockfish-19-lite-single.js',
  'stockfish-19-lite-single.wasm',
];

fs.mkdirSync(destDir, { recursive: true });

for (const file of files) {
  const srcPath = path.join(srcDir, file);
  const destPath = path.join(destDir, file);

  if (!fs.existsSync(srcPath)) {
    console.warn(`[copy-stockfish] Missing source file: ${srcPath}`);
    continue;
  }

  let shouldCopy = !fs.existsSync(destPath);
  if (!shouldCopy) {
    const srcStat = fs.statSync(srcPath);
    const destStat = fs.statSync(destPath);
    if (srcStat.size !== destStat.size || srcStat.mtimeMs > destStat.mtimeMs) {
      shouldCopy = true;
    }
  }

  if (shouldCopy) {
    fs.copyFileSync(srcPath, destPath);
    console.log(`[copy-stockfish] Copied ${file} to public/stockfish/`);
  }
}
