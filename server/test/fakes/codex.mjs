#!/usr/bin/env node
// CLI falso do Codex para testes: imita `codex exec --json`, login e catálogo de modelos.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const home = process.env.CODEX_HOME;
const authFile = home ? path.join(home, 'auth.json') : null;

if (args[0] === '--version') {
  console.log('codex-cli 0.0.0-fake');
  process.exit(0);
}
if (args[0] === 'debug' && args[1] === 'models') {
  out({
    models: [
      { slug: 'gpt-fake-sol', display_name: 'GPT-Fake-Sol', visibility: 'list', priority: 1, default_reasoning_level: 'low', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }] },
      { slug: 'gpt-fake-luna', display_name: 'GPT-Fake-Luna', visibility: 'list', priority: 2, default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }] },
      { slug: 'hidden', visibility: 'hide', supported_reasoning_levels: [] },
    ],
  });
  process.exit(0);
}
if (args[0] === 'login') {
  if (args[1] === 'status') {
    if (authFile && fs.existsSync(authFile)) {
      console.log('Logged in using ' + JSON.parse(fs.readFileSync(authFile, 'utf8')).mode);
      process.exit(0);
    }
    console.error('Not logged in');
    process.exit(1);
  }
  if (args.includes('--with-api-key')) {
    let key = '';
    process.stdin.on('data', (d) => (key += d));
    process.stdin.on('end', () => {
      if (!key.trim().startsWith('sk-')) {
        console.error('invalid api key');
        process.exit(1);
      }
      fs.writeFileSync(authFile, JSON.stringify({ mode: 'an API key' }));
      process.exit(0);
    });
  }
  if (args.includes('--device-auth')) {
    console.log('Follow these steps to sign in with ChatGPT using device code authorization:');
    console.log('1. Open this link in your browser: https://auth.openai.com/codex/device');
    console.log('2. Enter this one-time code: ABCD-1234');
    setTimeout(() => {
      fs.writeFileSync(authFile, JSON.stringify({ mode: 'ChatGPT' }));
      console.log('Successfully logged in');
      process.exit(0);
    }, 1500);
  }
} else if (args[0] === 'exec') {
  let prompt = '';
  process.stdin.on('data', (d) => (prompt += d));
  process.stdin.on('end', () => {
    const ri = args.indexOf('resume');
    const thread = ri >= 0 ? args[ri + 1] : randomUUID();
    const cfg = args.filter((a, i) => args[i - 1] === '-c');
    out({ type: 'thread.started', thread_id: thread });
    out({ type: 'turn.started' });
    out({ type: 'item.completed', item: { id: 'item_0', type: 'reasoning', text: '**Planejando** a resposta' } });
    out({ type: 'item.started', item: { id: 'item_1', type: 'command_execution', command: 'bash -lc ls', aggregated_output: '', status: 'in_progress' } });
    out({ type: 'item.completed', item: { id: 'item_1', type: 'command_execution', command: 'bash -lc ls', aggregated_output: 'README.md\n', exit_code: 0, status: 'completed' } });
    out({ type: 'item.completed', item: { id: 'item_2', type: 'file_change', changes: [{ path: 'src/app.ts', kind: 'update' }], status: 'completed' } });
    out({ type: 'item.completed', item: { id: 'item_3', type: 'agent_message', text: `Codex recebeu: ${prompt.trim()}\n\nconfig: ${cfg.join(' ')}\nretomada: ${ri >= 0 ? 'sim' : 'não'}\nhome: ${home ? 'isolada' : 'máquina'}` } });
    out({ type: 'turn.completed', usage: { input_tokens: 900, cached_input_tokens: 100, output_tokens: 40 } });
  });
}
