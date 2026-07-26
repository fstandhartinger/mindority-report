import * as path from 'path';
import * as vscode from 'vscode';
import { log } from './logger';

const EXCLUDE_GLOB =
  '{**/node_modules/**,**/.git/**,**/dist/**,**/build/**,**/out/**,**/.next/**,**/target/**,**/vendor/**,**/*.min.js,**/*.lock,**/package-lock.json}';

const MAX_FILE_BYTES = 2_000_000;
const MAX_READ_LINES = 400;
const MAX_LINE_CHARS = 400;
const MAX_STRUCTURE_LINES = 250;

export interface SearchHit {
  path: string;
  matches?: { line: number; text: string }[];
}

/**
 * Read-only view of the workspace exposed to the model.
 *
 * Everything here is async and bounded: these run on the extension host, and a
 * synchronous read of a large tree used to freeze the whole window.
 */
export class CodebaseTools {
  private get maxResults(): number {
    return vscode.workspace.getConfiguration('mindorityReport').get<number>('maxSearchResults', 40);
  }

  private get root(): string {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
  }

  hasWorkspace(): boolean {
    return !!this.root;
  }

  private toUri(filePath: string): vscode.Uri {
    if (path.isAbsolute(filePath)) return vscode.Uri.file(filePath);
    return vscode.Uri.file(path.join(this.root, filePath));
  }

  private toRelative(uri: vscode.Uri): string {
    const root = this.root;
    if (!root) return uri.fsPath;
    const relative = path.relative(root, uri.fsPath);
    return relative.startsWith('..') ? uri.fsPath : relative.split(path.sep).join('/');
  }

  private async readText(uri: vscode.Uri): Promise<string | null> {
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (stat.size > MAX_FILE_BYTES) return null;
      const bytes = await vscode.workspace.fs.readFile(uri);
      // Skip binaries — a NUL byte early on is a good enough signal.
      if (Buffer.from(bytes.subarray(0, 1024)).includes(0)) return null;
      return Buffer.from(bytes).toString('utf-8');
    } catch {
      return null;
    }
  }

  async searchFiles(pattern: string, query?: string): Promise<{ files: SearchHit[]; note?: string }> {
    if (!this.root) return { files: [], note: 'No folder is open in this window.' };

    const glob = normalizeGlob(pattern);
    const uris = await vscode.workspace.findFiles(glob, EXCLUDE_GLOB, this.maxResults * 4);
    if (!uris.length) {
      return { files: [], note: `No files matched ${glob}.` };
    }

    if (!query) {
      return {
        files: uris.slice(0, this.maxResults).map((uri) => ({ path: this.toRelative(uri) })),
        note:
          uris.length > this.maxResults
            ? `${uris.length} files matched, showing the first ${this.maxResults}.`
            : undefined,
      };
    }

    const needle = query.toLowerCase();
    const results: SearchHit[] = [];

    for (const uri of uris) {
      if (results.length >= this.maxResults) break;
      const content = await this.readText(uri);
      if (!content) continue;

      const lines = content.split('\n');
      const matches: { line: number; text: string }[] = [];
      for (let i = 0; i < lines.length && matches.length < 8; i++) {
        if (lines[i].toLowerCase().includes(needle)) {
          matches.push({ line: i + 1, text: lines[i].trim().slice(0, MAX_LINE_CHARS) });
        }
      }
      if (matches.length) results.push({ path: this.toRelative(uri), matches });
    }

    return {
      files: results,
      note: results.length ? undefined : `No file matching ${glob} contains "${query}".`,
    };
  }

  async readFile(
    filePath: string,
    startLine?: number,
    endLine?: number
  ): Promise<{ path: string; content: string; totalLines: number; truncated: boolean }> {
    const uri = this.toUri(filePath);
    const content = await this.readText(uri);
    if (content === null) {
      throw new Error(`Cannot read ${filePath} — it does not exist, is binary, or is too large.`);
    }

    const lines = content.split('\n');
    const relative = this.toRelative(uri);

    const explicitRange = startLine !== undefined || endLine !== undefined;
    const start = Math.max(0, (startLine || 1) - 1);
    const requestedEnd = explicitRange ? endLine || lines.length : Math.min(lines.length, MAX_READ_LINES);
    const end = Math.min(lines.length, Math.max(start + 1, Math.min(requestedEnd, start + MAX_READ_LINES)));

    const numbered = lines
      .slice(start, end)
      .map((line, index) => `${start + index + 1}: ${line.slice(0, MAX_LINE_CHARS)}`)
      .join('\n');

    const truncated = end < lines.length;
    const suffix = truncated ? `\n… ${lines.length - end} more lines. Ask for a specific range to see them.` : '';

    return { path: relative, content: numbered + suffix, totalLines: lines.length, truncated };
  }

  async listFiles(
    directory?: string,
    pattern?: string
  ): Promise<{ directory: string; entries: { name: string; type: string; path: string }[] }> {
    if (!this.root) return { directory: '', entries: [] };

    const uri = directory ? this.toUri(directory) : vscode.Uri.file(this.root);
    let raw: [string, vscode.FileType][];
    try {
      raw = await vscode.workspace.fs.readDirectory(uri);
    } catch {
      throw new Error(`Cannot list ${directory || '.'} — the directory does not exist.`);
    }

    const matcher = pattern ? globToRegExp(pattern) : null;
    const entries = raw
      .filter(([name]) => !name.startsWith('.') && name !== 'node_modules')
      .filter(([name]) => !matcher || matcher.test(name))
      .sort((a, b) => {
        const aDir = a[1] === vscode.FileType.Directory;
        const bDir = b[1] === vscode.FileType.Directory;
        if (aDir !== bDir) return aDir ? -1 : 1;
        return a[0].localeCompare(b[0]);
      })
      .slice(0, 100)
      .map(([name, type]) => ({
        name,
        type: type === vscode.FileType.Directory ? 'directory' : 'file',
        path: this.toRelative(vscode.Uri.joinPath(uri, name)),
      }));

    return { directory: this.toRelative(uri) || '.', entries };
  }

  async searchSymbols(
    query: string
  ): Promise<{ symbols: { name: string; kind: string; path: string; line: number }[]; note?: string }> {
    const symbols = await vscode.commands.executeCommand<vscode.SymbolInformation[]>(
      'vscode.executeWorkspaceSymbolProvider',
      query
    );

    if (!symbols?.length) {
      return {
        symbols: [],
        note: 'No symbols found. The language server may still be indexing — search_files is a reliable fallback.',
      };
    }

    return {
      symbols: symbols.slice(0, this.maxResults).map((symbol) => ({
        name: symbol.name,
        kind: vscode.SymbolKind[symbol.kind],
        path: this.toRelative(symbol.location.uri),
        line: symbol.location.range.start.line + 1,
      })),
    };
  }

  async getFileStructure(rootPath?: string): Promise<{ tree: string }> {
    if (!this.root) return { tree: '(no folder open)' };

    const startUri = rootPath ? this.toUri(rootPath) : vscode.Uri.file(this.root);
    const lines: string[] = [`${path.basename(startUri.fsPath)}/`];
    let truncated = false;

    const walk = async (uri: vscode.Uri, prefix: string, depth: number): Promise<void> => {
      if (depth > 3 || lines.length >= MAX_STRUCTURE_LINES) {
        truncated = true;
        return;
      }
      let entries: [string, vscode.FileType][];
      try {
        entries = await vscode.workspace.fs.readDirectory(uri);
      } catch {
        return;
      }

      const filtered = entries
        .filter(([name]) => !name.startsWith('.') && name !== 'node_modules' && name !== 'dist' && name !== 'out')
        .sort((a, b) => {
          const aDir = a[1] === vscode.FileType.Directory;
          const bDir = b[1] === vscode.FileType.Directory;
          if (aDir !== bDir) return aDir ? -1 : 1;
          return a[0].localeCompare(b[0]);
        });

      for (let i = 0; i < filtered.length; i++) {
        if (lines.length >= MAX_STRUCTURE_LINES) {
          truncated = true;
          return;
        }
        const [name, type] = filtered[i];
        const isLast = i === filtered.length - 1;
        lines.push(`${prefix}${isLast ? '└── ' : '├── '}${name}${type === vscode.FileType.Directory ? '/' : ''}`);
        if (type === vscode.FileType.Directory) {
          await walk(vscode.Uri.joinPath(uri, name), prefix + (isLast ? '    ' : '│   '), depth + 1);
        }
      }
    };

    await walk(startUri, '', 0);
    if (truncated) {
      lines.push('… truncated. Ask for a specific subdirectory to see more.');
    }
    return { tree: lines.join('\n') };
  }

  /** A short orientation blob injected at session start so the model is not blind. */
  async describeWorkspace(): Promise<string> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) return 'No folder is currently open in VS Code.';

    const parts: string[] = [`Workspace: ${folder.name} (${folder.uri.fsPath})`];

    try {
      const top = await this.listFiles();
      parts.push(
        `Top level: ${top.entries.map((e) => (e.type === 'directory' ? e.name + '/' : e.name)).join(', ')}`
      );
    } catch {
      /* ignore */
    }

    for (const manifest of ['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'pom.xml', 'build.gradle']) {
      const content = await this.readText(this.toUri(manifest));
      if (content) {
        parts.push(`${manifest} (first 40 lines):\n${content.split('\n').slice(0, 40).join('\n')}`);
        break;
      }
    }

    const readme = await this.readText(this.toUri('README.md'));
    if (readme) {
      parts.push(`README.md (first 60 lines):\n${readme.split('\n').slice(0, 60).join('\n')}`);
    }

    const summary = parts.join('\n\n');
    log('tools', 'Workspace orientation built', { bytes: summary.length });
    return summary.slice(0, 8000);
  }
}

/** Turns loose model input like "src" or "*.ts" into a workable glob. */
function normalizeGlob(pattern: string): string {
  const value = (pattern || '**/*').trim();
  if (!value || value === '.' || value === './') return '**/*';
  if (value.includes('*')) {
    // "*.ts" should search the whole tree, not just the root.
    if (!value.includes('/') && value.startsWith('*')) return `**/${value}`;
    return value;
  }
  // A bare path: treat a directory as "everything under it".
  if (value.endsWith('/')) return `${value}**/*`;
  if (!path.extname(value)) return `${value}/**/*`;
  return `**/${value}`;
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped.replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
}
