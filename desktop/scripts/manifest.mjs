// Gera o latest.json que o app consulta para saber se há atualização.
// Uso: node scripts/manifest.mjs <pasta-com-os-arquivos> <url-base-de-download>
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [dir, base] = process.argv.slice(2);
const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.resolve(here, '../package.json'), 'utf8'));
const asset = (name) => {
  const f = path.join(dir, name);
  if (!fs.existsSync(f)) return undefined;
  const buf = fs.readFileSync(f);
  return { url: `${base}/${name}`, sha256: crypto.createHash('sha256').update(buf).digest('hex'), size: buf.length };
};
const v = pkg.version;
const latest = {
  version: v,
  shellVersion: pkg.shellVersion,
  date: new Date().toISOString(),
  payload: asset(`app-payload-${v}.json.gz`),
  installers: {
    'win32-x64': asset(`AllMyAgents-${v}-win-x64.exe`),
    'darwin-arm64': asset(`AllMyAgents-${v}-mac-arm64.zip`),
    'darwin-x64': asset(`AllMyAgents-${v}-mac-x64.zip`),
  },
};
if (!latest.payload) {
  console.error('Pacote do app não encontrado em', dir);
  process.exit(1);
}
fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify(latest, null, 2));
console.log(JSON.stringify(latest, null, 2));
