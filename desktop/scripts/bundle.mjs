// Empacota o servidor (server/) num único arquivo e copia a interface (web/dist) para dentro do app.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const out = path.resolve(here, '../app');

const web = path.join(root, 'web/dist');
if (!fs.existsSync(path.join(web, 'index.html'))) {
  console.error('A interface não está compilada. Rode "npm run build" na raiz do projeto antes.');
  process.exit(1);
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

await build({
  entryPoints: [path.join(root, 'server/src/index.ts')],
  outfile: path.join(out, 'server.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  // dependências opcionais do "ws"
  external: ['bufferutil', 'utf-8-validate'],
  // o servidor usa import.meta.url, que não existe em CJS
  define: {
    'import.meta.url': '__importMetaUrl',
    __AMA_VERSION__: JSON.stringify(JSON.parse(fs.readFileSync(path.resolve(here, '../package.json'), 'utf8')).version),
  },
  banner: { js: "const __importMetaUrl = require('url').pathToFileURL(__filename).href;" },
  logLevel: 'warning',
});

fs.cpSync(web, path.join(out, 'web'), { recursive: true });
console.log('App preparado em', out);
