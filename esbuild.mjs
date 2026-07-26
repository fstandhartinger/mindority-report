import * as esbuild from 'esbuild';
import { createRequire } from 'module';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';

const require = createRequire(import.meta.url);
const watch = process.argv.includes('--watch');

/**
 * media/app.js ships to the webview byte for byte, so a syntax error there is
 * an invisible failure at runtime — the panel just sits there doing nothing.
 * Catch it at build time instead.
 */
function validateClientScript() {
  const file = path.resolve('media/app.js');
  const source = fs.readFileSync(file, 'utf-8');
  new vm.Script(source, { filename: file });
  console.log(`Validated media/app.js (${(source.length / 1024).toFixed(1)} KB)`);
}

/** Copies the mermaid build into media/vendor so diagrams work offline. */
function vendorMermaid() {
  const target = path.resolve('media/vendor/mermaid.min.js');
  let source;
  try {
    source = require.resolve('mermaid/dist/mermaid.min.js');
  } catch {
    console.warn('mermaid is not installed — the client will fall back to the CDN.');
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const bytes = fs.readFileSync(source);
  if (!fs.existsSync(target) || fs.readFileSync(target).length !== bytes.length) {
    fs.writeFileSync(target, bytes);
  }
  console.log(`Vendored mermaid (${(bytes.length / 1024 / 1024).toFixed(1)} MB)`);
}

/** @type {import('esbuild').BuildOptions} */
const buildOptions = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: 'dist/extension.js',
  external: ['vscode'],
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  sourcemap: true,
  minify: !watch,
  logLevel: 'info',
};

validateClientScript();
vendorMermaid();

if (watch) {
  const ctx = await esbuild.context({
    ...buildOptions,
    plugins: [
      {
        name: 'validate-client',
        setup(build) {
          build.onEnd(() => {
            try {
              validateClientScript();
            } catch (error) {
              console.error(`media/app.js is invalid: ${error.message}`);
            }
          });
        },
      },
    ],
  });
  await ctx.watch();
  console.log('Watching for changes…');
} else {
  await esbuild.build(buildOptions);
  console.log('Build complete.');
}
