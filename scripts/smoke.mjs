/*
 * Builds the smoke harness (real extension code + a stubbed `vscode`) and runs
 * it. With --serve it just stays up so you can open the page yourself.
 */
import * as esbuild from 'esbuild';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const outfile = path.join(root, 'tmp', 'smoke-harness.cjs');

fs.mkdirSync(path.dirname(outfile), { recursive: true });

await esbuild.build({
  entryPoints: [path.join(here, 'smoke-entry.ts')],
  bundle: true,
  outfile,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: 'inline',
  logLevel: 'warning',
  alias: { vscode: path.join(here, 'vscode-stub.mjs') },
});

console.log(`Built ${path.relative(root, outfile)}`);

if (process.argv.includes('--build-only')) process.exit(0);

const child = spawn(process.execPath, [outfile], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, MINDORITY_SMOKE_WORKSPACE: root },
});

let url = '';
child.stdout.on('data', (chunk) => {
  const text = chunk.toString();
  process.stdout.write(text);
  const match = text.match(/SMOKE_URL=(\S+)/);
  if (match) url = match[1];
});

const deadline = Date.now() + 20000;
while (!url && Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 200));
}

if (!url) {
  console.error('SMOKE FAIL: harness never reported a URL');
  child.kill();
  process.exit(1);
}

fs.writeFileSync(path.join(root, 'tmp', 'smoke-url.txt'), url);
console.log(`\nMicrophone page: ${url}\n`);

if (process.argv.includes('--serve')) {
  console.log('Serving. Press Ctrl+C to stop.');
  await new Promise(() => {});
}

// Basic non-browser checks.
const failures = [];
const page = await fetch(url).then((r) => r.text());
if (!page.includes('id="feed"')) failures.push('page is missing the feed container');
if (page.length < 20000) failures.push(`page is suspiciously small (${page.length} bytes)`);

// The client scripts ship as base64 data URIs — decode and verify them.
const scripts = [...page.matchAll(/src="data:text\/javascript;base64,([^"]+)"/g)].map(([, b64]) =>
  Buffer.from(b64, 'base64').toString('utf-8')
);
if (scripts.length !== 2) failures.push(`expected 2 inlined scripts, found ${scripts.length}`);
if (!scripts[0]?.includes('MINDORITY_CONFIG')) failures.push('bootstrap script is missing the config');
if (!scripts[1]?.includes('acquireVsCodeApi')) failures.push('client script does not look like app.js');
for (const [index, source] of scripts.entries()) {
  try {
    new (await import('vm')).Script(source);
  } catch (error) {
    failures.push(`inlined script #${index} does not parse: ${error.message}`);
  }
}

const noToken = await fetch(url.split('?')[0]).then((r) => r.status);
if (noToken !== 403) failures.push(`page without a token returned ${noToken}, expected 403`);

const mermaid = await fetch(url.replace('/?', '/vendor/mermaid.min.js?'));
if (!mermaid.ok) failures.push(`bundled mermaid returned ${mermaid.status}`);
const mermaidBody = await mermaid.text();
if (mermaidBody.length < 100000) failures.push(`bundled mermaid is too small (${mermaidBody.length} bytes)`);

child.kill('SIGTERM');

if (failures.length) {
  console.error('\nSMOKE FAIL:');
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}

console.log('SMOKE PASS: page, token guard and bundled mermaid all served correctly.');
process.exit(0);
