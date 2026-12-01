// Gera o "pacote do app" (servidor + interface) que o app baixa para se atualizar sem reinstalar:
// release/app-payload-<versão>.json.gz = gzip de { version, shellVersion, files: { caminho: base64 } }
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '../app');
const pkg = JSON.parse(fs.readFileSync(path.resolve(here, '../package.json'), 'utf8'));
const outDir = path.resolve(here, '../release');
if (!fs.existsSync(path.join(appDir, 'server.cjs'))) {
  console.error('Rode "npm run bundle" antes.');
  process.exit(1);
}

const files = {};
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else files[path.relative(appDir, p).split(path.sep).join('/')] = fs.readFileSync(p).toString('base64');
  }
};
walk(appDir);

fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `app-payload-${pkg.version}.json.gz`);
fs.writeFileSync(out, zlib.gzipSync(JSON.stringify({ version: pkg.version, shellVersion: pkg.shellVersion, files }), { level: 9 }));
console.log(`Pacote ${pkg.version}: ${out} (${(fs.statSync(out).size / 1024).toFixed(0)} KB, ${Object.keys(files).length} arquivos)`);
