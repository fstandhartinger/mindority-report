import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { log } from './logger';

export type ClientHost = 'vscode' | 'browser';

export interface PageOptions {
  host: ClientHost;
  /** Extra config exposed to the client as window.MINDORITY_CONFIG. */
  config: Record<string, unknown>;
  /** Ordered list of URLs the client tries when loading mermaid. */
  mermaidSources: string[];
  /** Show the big "start speaking" modal (browser page only). */
  showMicModal?: boolean;
}

const ASSET_DIR_CANDIDATES = ['media', '../media'];

let cachedAssets: { css: string; js: string; mermaid: string | null; dir: string } | null = null;

/**
 * Resolves the media directory. The extension bundle lives in dist/, so media
 * is one level up; during tests the cwd may already be the repo root.
 */
function resolveMediaDir(extensionPath: string): string {
  for (const candidate of ASSET_DIR_CANDIDATES) {
    const dir = path.join(extensionPath, candidate);
    if (fs.existsSync(path.join(dir, 'app.js'))) return dir;
  }
  throw new Error(`Mindority Report: could not locate media assets under ${extensionPath}`);
}

/**
 * Reads the client assets from disk once. Assets are real files (not template
 * literals) precisely so that nothing can mangle the JavaScript on its way to
 * the webview.
 */
export function loadAssets(extensionPath: string): {
  css: string;
  js: string;
  mermaid: string | null;
  dir: string;
} {
  if (cachedAssets) return cachedAssets;

  const dir = resolveMediaDir(extensionPath);
  const css = fs.readFileSync(path.join(dir, 'app.css'), 'utf-8');
  const js = fs.readFileSync(path.join(dir, 'app.js'), 'utf-8');

  // Fail loudly here rather than shipping a webview that silently does nothing.
  try {
    new vm.Script(js, { filename: 'app.js' });
  } catch (error: any) {
    throw new Error(`Mindority Report: media/app.js has a syntax error (${error?.message})`);
  }

  let mermaid: string | null = null;
  const mermaidPath = path.join(dir, 'vendor', 'mermaid.min.js');
  if (fs.existsSync(mermaidPath)) {
    mermaid = mermaidPath;
  } else {
    log('assets', 'Bundled mermaid not found — the client will fall back to the CDN', { mermaidPath });
  }

  cachedAssets = { css, js, mermaid, dir };
  log('assets', 'Client assets loaded', { dir, cssBytes: css.length, jsBytes: js.length, mermaid: !!mermaid });
  return cachedAssets;
}

export function clearAssetCache(): void {
  cachedAssets = null;
}

function scriptDataUri(source: string): string {
  return `data:text/javascript;base64,${Buffer.from(source, 'utf-8').toString('base64')}`;
}

const SVG = {
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>',
  send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2L11 13"/><path d="M22 2L15 22 11 13 2 9 22 2"/></svg>',
  speaker:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07" id="mutePath1"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14" id="mutePath2"/></svg>',
  restart:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
  external:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
};

export function buildPageHtml(assets: { css: string; js: string }, options: PageOptions): string {
  const { host, config, mermaidSources } = options;
  const isVsCode = host === 'vscode';
  const bootstrap = `window.MINDORITY_CONFIG=${JSON.stringify({ ...config, host, mermaidSources })};`;

  const headerActions = [
    isVsCode
      ? `<button class="icon-btn" id="browserBtn" type="button" title="Open the microphone page in a browser">${SVG.external}</button>`
      : '',
    `<button class="icon-btn" id="reconnectBtn" type="button" title="Reconnect to Gemini Live">${SVG.restart}</button>`,
    `<button class="icon-btn" id="clearBtn" type="button" title="Start a new session">${SVG.plus}</button>`,
  ]
    .filter(Boolean)
    .join('\n        ');

  const micModal = options.showMicModal
    ? `
  <div class="modal-overlay" id="micModal">
    <div class="modal-card">
      <h2>Start speaking</h2>
      <p>This page has microphone access. Click below and just talk — your question goes straight to the assistant and the answer appears here and in VS Code.</p>
      <button class="modal-mic-btn" id="modalMicBtn" type="button" aria-label="Start listening">${SVG.mic}</button>
      <p class="modal-hint">Your browser will ask for microphone permission.</p>
      <button class="banner-btn" id="modalSkip" type="button">Just use text</button>
    </div>
  </div>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Mindority Report</title>
  ${isVsCode ? '' : '<link rel="icon" type="image/png" href="/favicon.png">'}
  <style>
${assets.css}
  </style>
</head>
<body>
  <div class="hdr">
    <div class="hdr-orb" id="orb"></div>
    <span class="hdr-title">Mindority</span>
    <span class="hdr-status" id="status">starting…</span>
    <div class="hdr-wave" id="wave"><i></i><i></i><i></i><i></i><i></i></div>
    <div class="hdr-actions">
        ${headerActions}
    </div>
  </div>

  <div class="banner" id="banner">
    <span class="banner-text" id="bannerText"></span>
    <button class="banner-btn" id="bannerBtn" type="button"></button>
  </div>

  <div class="feed" id="feed"></div>

  <div class="overlay" id="overlay">
    <button class="overlay-close" id="overlayClose" type="button">ESC to close</button>
    <div class="overlay-content" id="overlayContent"></div>
  </div>

  <div class="toast" id="toast"></div>
${micModal}

  <div class="inp">
    <div class="audio-controls">
      <label class="audio-toggle" title="Recommended when using speakers instead of headphones">
        <input type="checkbox" id="pauseMicToggle" checked>
        <span>Pause mic while speaking</span>
      </label>
      <button class="mini-btn" id="muteBtn" type="button" title="Mute spoken answers">
        ${SVG.speaker}
        <span id="muteLabel">Mute</span>
      </button>
    </div>
    <div class="inp-row">
      <button class="btn-mic" id="mic" type="button" title="Start listening" aria-pressed="false">${SVG.mic}</button>
      <textarea class="inp-text" id="txt" placeholder="Ask about your codebase…" rows="1"></textarea>
      <button class="btn-send" id="snd" type="button" title="Send">${SVG.send}</button>
    </div>
  </div>

  <script src="${scriptDataUri(bootstrap)}"></script>
  <script src="${scriptDataUri(assets.js)}"></script>
</body>
</html>`;
}
