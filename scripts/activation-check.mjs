/*
 * Loads the built dist/extension.js with a stubbed `vscode` module and runs
 * activate()/deactivate(). Catches the class of failure where the extension
 * bundle throws on load and VS Code silently shows nothing.
 */
import Module from 'module';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

process.env.MINDORITY_SMOKE_WORKSPACE = root;
process.env.MINDORITY_SMOKE_LOG = '0';

const stub = await import(pathToFileURL(path.join(here, 'vscode-stub.mjs')).href);

const registered = [];
stub.commands.registerCommand = (id, handler) => {
  registered.push({ id, handler });
  return new stub.Disposable(() => {});
};

const views = [];
stub.window.registerWebviewViewProvider = (id, provider) => {
  views.push({ id, provider });
  return new stub.Disposable(() => {});
};

const vscodeExports = { ...stub, default: undefined };
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return vscodeExports;
  return originalLoad.call(this, request, parent, isMain);
};

const require = Module.createRequire(import.meta.url);
const extension = require(path.join(root, 'dist', 'extension.js'));

const secrets = new Map();
const context = {
  extensionPath: root,
  extensionUri: stub.Uri.file(root),
  subscriptions: [],
  extension: { packageJSON: { version: 'test' } },
  secrets: {
    get: async (key) => secrets.get(key),
    store: async (key, value) => void secrets.set(key, value),
    delete: async (key) => void secrets.delete(key),
  },
};

const failures = [];

try {
  extension.activate(context);
} catch (error) {
  failures.push(`activate() threw: ${error.stack || error.message}`);
}

// Every command declared in package.json must actually be registered.
const manifest = require(path.join(root, 'package.json'));
const declared = manifest.contributes.commands.map((c) => c.command);
const missing = declared.filter((id) => !registered.some((r) => r.id === id));
if (missing.length) failures.push(`commands declared but never registered: ${missing.join(', ')}`);

const extra = registered.map((r) => r.id).filter((id) => !declared.includes(id));
if (extra.length) failures.push(`commands registered but not declared: ${extra.join(', ')}`);

// The activity bar container only appears if a view is contributed to it.
const containerId = manifest.contributes.viewsContainers.activitybar[0].id;
const containerViews = manifest.contributes.views?.[containerId] || [];
if (!containerViews.length) {
  failures.push(`the "${containerId}" activity bar container has no views, so its icon will never appear`);
}
for (const view of containerViews) {
  if (!views.some((v) => v.id === view.id)) {
    failures.push(`view ${view.id} is declared but no provider was registered`);
  }
}

// Menu entries must reference real commands.
for (const [menu, items] of Object.entries(manifest.contributes.menus || {})) {
  for (const item of items) {
    if (item.command && !declared.includes(item.command)) {
      failures.push(`menu ${menu} references unknown command ${item.command}`);
    }
  }
}
for (const binding of manifest.contributes.keybindings || []) {
  if (!declared.includes(binding.command)) {
    failures.push(`keybinding references unknown command ${binding.command}`);
  }
}

// The webview must render without throwing.
try {
  const view = {
    webview: {
      options: {},
      html: '',
      postMessage: () => {},
      onDidReceiveMessage: () => new stub.Disposable(() => {}),
    },
    onDidDispose: () => new stub.Disposable(() => {}),
  };
  await views[0].provider.resolveWebviewView(view);
  if (!view.webview.html.includes('id="feed"')) failures.push('sidebar view rendered no usable HTML');
  if (view.webview.html.includes('could not load its UI')) failures.push('sidebar view rendered the error fallback');
} catch (error) {
  failures.push(`resolveWebviewView threw: ${error.stack || error.message}`);
}

try {
  extension.deactivate();
} catch (error) {
  failures.push(`deactivate() threw: ${error.message}`);
}

Module._load = originalLoad;

if (failures.length) {
  console.error('ACTIVATION FAIL:');
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}

console.log(
  `ACTIVATION PASS: ${registered.length} commands, ${views.length} view provider(s), webview renders.`
);
process.exit(0);
