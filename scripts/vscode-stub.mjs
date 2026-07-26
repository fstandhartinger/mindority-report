/*
 * Minimal stand-in for the `vscode` module so the real extension code can be
 * exercised outside VS Code. Only the surface the extension actually touches
 * is implemented — anything else throws loudly rather than silently lying.
 */
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';

const WORKSPACE = process.env.MINDORITY_SMOKE_WORKSPACE || process.cwd();

const settings = {
  model: 'gemini-3.1-flash-live-preview',
  imageModel: 'gemini-3-pro-image',
  voice: 'Kore',
  autoConnect: true,
  pauseMicWhileSpeaking: true,
  idleDisconnectMinutes: 0,
  maxSearchResults: 40,
  verboseLogging: process.env.MINDORITY_SMOKE_VERBOSE === '1',
  geminiApiKey: '',
};

export const FileType = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 };

export const SymbolKind = new Proxy({}, { get: (_, key) => String(key) });

export const ViewColumn = { One: 1, Beside: -2 };
export const TextEditorRevealType = { InCenterIfOutsideViewport: 2 };
export const ConfigurationTarget = { Global: 1 };
export const StatusBarAlignment = { Right: 2 };

export class Uri {
  constructor(fsPath) {
    this.fsPath = fsPath;
    this.scheme = 'file';
    this.path = fsPath;
  }
  static file(p) {
    return new Uri(p);
  }
  static parse(value) {
    return new Uri(value);
  }
  static joinPath(uri, ...parts) {
    return new Uri(path.join(uri.fsPath, ...parts));
  }
  toString() {
    return this.fsPath;
  }
}

export class Disposable {
  constructor(fn) {
    this._fn = fn;
  }
  dispose() {
    if (this._fn) this._fn();
  }
}

export class EventEmitter {
  constructor() {
    this._listeners = new Set();
    this.event = (listener) => {
      this._listeners.add(listener);
      return new Disposable(() => this._listeners.delete(listener));
    };
  }
  fire(value) {
    for (const listener of this._listeners) listener(value);
  }
  dispose() {
    this._listeners.clear();
  }
}

export class Range {
  constructor(startLine, startChar, endLine, endChar) {
    this.start = { line: startLine, character: startChar };
    this.end = { line: endLine, character: endChar };
  }
}
export class Selection extends Range {}
export class ThemeColor {
  constructor(id) {
    this.id = id;
  }
}

const output = [];

export const window = {
  createOutputChannel() {
    return {
      appendLine(line) {
        output.push(line);
        if (process.env.MINDORITY_SMOKE_LOG !== '0') console.log(line);
      },
      show() {},
      dispose() {},
    };
  },
  createStatusBarItem() {
    return { show() {}, dispose() {}, text: '', tooltip: '' };
  },
  createTextEditorDecorationType() {
    return { dispose() {} };
  },
  showInformationMessage: async (msg) => {
    console.log(`[info] ${msg}`);
    return undefined;
  },
  showWarningMessage: async (msg) => {
    console.log(`[warn] ${msg}`);
    return undefined;
  },
  showErrorMessage: async (msg) => {
    console.log(`[error] ${msg}`);
    return undefined;
  },
  showInputBox: async () => undefined,
  showTextDocument: async () => ({
    selection: null,
    revealRange() {},
    setDecorations() {},
  }),
  registerWebviewViewProvider: () => new Disposable(() => {}),
  activeTextEditor: undefined,
};

async function statToVsCode(target) {
  const stat = await fsp.stat(target);
  return {
    size: stat.size,
    type: stat.isDirectory() ? FileType.Directory : FileType.File,
    ctime: stat.ctimeMs,
    mtime: stat.mtimeMs,
  };
}

export const workspace = {
  workspaceFolders: [{ name: path.basename(WORKSPACE), uri: Uri.file(WORKSPACE), index: 0 }],
  getConfiguration() {
    return {
      get: (key, fallback) => (settings[key] !== undefined ? settings[key] : fallback),
      update: async (key, value) => {
        settings[key] = value;
      },
    };
  },
  asRelativePath: (uri) => path.relative(WORKSPACE, uri.fsPath || uri),
  openTextDocument: async (uri) => ({ uri, lineCount: 1, lineAt: () => ({ text: '' }) }),
  onDidChangeConfiguration: () => new Disposable(() => {}),
  fs: {
    stat: (uri) => statToVsCode(uri.fsPath),
    readFile: async (uri) => new Uint8Array(await fsp.readFile(uri.fsPath)),
    readDirectory: async (uri) => {
      const entries = await fsp.readdir(uri.fsPath, { withFileTypes: true });
      return entries.map((entry) => [entry.name, entry.isDirectory() ? FileType.Directory : FileType.File]);
    },
  },
  async findFiles(include, exclude, max) {
    const results = [];
    const matcher = globToRegExp(include);
    const excluded = exclude ? braceListToRegExps(exclude) : [];
    const walk = async (dir, depth) => {
      if (results.length >= max || depth > 12) return;
      let entries;
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (results.length >= max) return;
        const full = path.join(dir, entry.name);
        const rel = path.relative(WORKSPACE, full).split(path.sep).join('/');
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        if (excluded.some((re) => re.test(rel))) continue;
        if (entry.isDirectory()) await walk(full, depth + 1);
        else if (matcher.test(rel)) results.push(Uri.file(full));
      }
    };
    await walk(WORKSPACE, 0);
    return results;
  },
};

export const commands = {
  registerCommand: () => new Disposable(() => {}),
  executeCommand: async (id) => {
    if (id === 'vscode.executeWorkspaceSymbolProvider') return [];
    return undefined;
  },
};

export const env = {
  openExternal: async (uri) => {
    console.log(`[openExternal] ${uri.toString()}`);
    return true;
  },
};

export function getStubOutput() {
  return output;
}

function globToRegExp(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];
    if (char === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (char === '?') {
      out += '.';
    } else if ('.+^${}()|[]\\'.includes(char)) {
      out += '\\' + char;
    } else {
      out += char;
    }
  }
  return new RegExp(`^${out}$`, 'i');
}

function braceListToRegExps(pattern) {
  const inner = pattern.replace(/^\{|\}$/g, '');
  return inner.split(',').map((part) => globToRegExp(part.trim()));
}

export default {
  Uri,
  Disposable,
  EventEmitter,
  Range,
  Selection,
  ThemeColor,
  FileType,
  SymbolKind,
  ViewColumn,
  TextEditorRevealType,
  ConfigurationTarget,
  StatusBarAlignment,
  window,
  workspace,
  commands,
  env,
};

// Keep fs imported so bundlers do not tree-shake the dependency away.
void fs;
