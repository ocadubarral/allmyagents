#!/usr/bin/env node
// CLI falso do Claude Code para testes: imita a saída stream-json real.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');

if (args[0] === '--version') {
  console.log('9.9.9 (Claude Code)');
  process.exit(0);
}
const credFile = process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, '.credentials.json') : null;

if (args[0] === 'auth' && args[1] === 'status') {
  const env = process.env;
  const subscription = !!credFile && fs.existsSync(credFile);
  const loggedIn = !!(env.CLAUDE_CODE_OAUTH_TOKEN || env.ANTHROPIC_API_KEY || env.FAKE_LOGGED_IN || subscription);
  out({
    loggedIn,
    authMethod: env.CLAUDE_CODE_OAUTH_TOKEN ? 'oauth_token' : env.ANTHROPIC_API_KEY ? 'api_key' : subscription ? 'claude.ai' : 'none',
  });
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'login') {
  // mesmo texto do CLI real; o código chega pelo stdin
  process.stdout.write(
    "Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?fake=1\nPaste code here if prompted > ",
  );
  process.stdin.once('data', (d) => {
    if (String(d).trim() === 'CODIGO-OK') {
      fs.writeFileSync(credFile, '{}');
      console.log('\nLogin successful.');
      process.exit(0);
    }
    console.log("\nCouldn't log in: That code wasn't accepted.");
    process.exit(1);
  });
}

let prompt = '';
if (args[0] !== 'auth') process.stdin.on('data', (d) => (prompt += d));
if (args[0] !== 'auth') process.stdin.on('end', async () => {
  const session = flag('--resume') ?? randomUUID();
  const model = flag('--model') ?? 'claude-default';
  out({ type: 'system', subtype: 'init', session_id: session, model });
  if (prompt.includes('FALHAR')) {
    console.error('erro simulado: limite de uso atingido');
    process.exit(1);
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const wait = prompt.includes('DEMORAR') ? 3000 : 30;
  out({ type: 'assistant', session_id: session, message: { id: 'm1', content: [{ type: 'tool_use', id: 'tu_1', name: 'Bash', input: { command: 'ls -la' } }] } });
  await sleep(wait);
  out({ type: 'user', session_id: session, message: { content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'README.md\nsrc' }] } });
  const reply =
    `Recebi: **${prompt.trim()}**\n\n` +
    `- modelo: ${model}\n- esforço: ${flag('--effort') ?? 'padrão'}\n- permissão: ${flag('--permission-mode')}\n` +
    `- retomada: ${flag('--resume') ? 'sim' : 'não'}\n- config: ${process.env.CLAUDE_CONFIG_DIR ? 'isolada' : 'máquina'}\n` +
    `- token: ${process.env.CLAUDE_CODE_OAUTH_TOKEN ? 'sim' : 'não'}\n- cwd: ${process.cwd()}`;
  out({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text' } } });
  for (const chunk of reply.match(/.{1,12}/gs)) {
    out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: chunk } } });
    await sleep(15);
  }
  out({ type: 'assistant', session_id: session, message: { id: 'm2', content: [{ type: 'text', text: reply }] } });
  out({ type: 'result', subtype: 'success', is_error: false, session_id: session, total_cost_usd: 0.0123, duration_ms: 4200, num_turns: 2, result: reply, usage: { input_tokens: 1200, output_tokens: 80 } });
});
