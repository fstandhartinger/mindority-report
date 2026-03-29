import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

export class CodebaseTools {
  private static readonly MAX_STRUCTURE_LINES = 250;

  private getWorkspaceRoot(): string {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
  }

  private resolvePath(filePath: string): string {
    if (path.isAbsolute(filePath)) return filePath;
    return path.join(this.getWorkspaceRoot(), filePath);
  }

  private globToRegExp(glob: string): RegExp {
    const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`^${escaped.replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
  }

  async searchFiles(
    pattern: string,
    query?: string
  ): Promise<{ files: { path: string; matches?: { line: number; text: string }[] }[] }> {
    const root = this.getWorkspaceRoot();
    if (!root) return { files: [] };

    const uris = await vscode.workspace.findFiles(pattern, '**/node_modules/**', 50);
    const results: { path: string; matches?: { line: number; text: string }[] }[] = [];

    for (const uri of uris) {
      const relativePath = path.relative(root, uri.fsPath);

      if (query) {
        try {
          const content = fs.readFileSync(uri.fsPath, 'utf-8');
          const lines = content.split('\n');
          const matches: { line: number; text: string }[] = [];

          for (let i = 0; i < lines.length; i++) {
            if (lines[i].toLowerCase().includes(query.toLowerCase())) {
              matches.push({ line: i + 1, text: lines[i].trim().substring(0, 200) });
            }
          }

          if (matches.length > 0) {
            results.push({ path: relativePath, matches: matches.slice(0, 10) });
          }
        } catch {
          // skip unreadable files
        }
      } else {
        results.push({ path: relativePath });
      }
    }

    return { files: results.slice(0, 30) };
  }

  async readFile(
    filePath: string,
    startLine?: number,
    endLine?: number
  ): Promise<{ path: string; content: string; totalLines: number }> {
    const resolved = this.resolvePath(filePath);

    const content = fs.readFileSync(resolved, 'utf-8');
    const lines = content.split('\n');

    if (startLine !== undefined || endLine !== undefined) {
      const start = Math.max(0, (startLine || 1) - 1);
      const end = Math.min(lines.length, endLine || lines.length);
      const sliced = lines.slice(start, end);
      const numbered = sliced.map((line, i) => `${start + i + 1}: ${line}`).join('\n');
      return { path: filePath, content: numbered, totalLines: lines.length };
    }

    // For full file, limit to first 200 lines to avoid token overflow
    const limited = lines.slice(0, 200);
    const numbered = limited.map((line, i) => `${i + 1}: ${line}`).join('\n');
    const suffix = lines.length > 200 ? `\n... (${lines.length - 200} more lines)` : '';
    return { path: filePath, content: numbered + suffix, totalLines: lines.length };
  }

  async listFiles(
    directory?: string,
    pattern?: string
  ): Promise<{ entries: { name: string; type: string; path: string }[] }> {
    const dir = directory ? this.resolvePath(directory) : this.getWorkspaceRoot();

    if (!fs.existsSync(dir)) {
      return { entries: [] };
    }

    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const results: { name: string; type: string; path: string }[] = [];

    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;

      const relativePath = path.relative(this.getWorkspaceRoot(), path.join(dir, entry.name));
      const type = entry.isDirectory() ? 'directory' : 'file';

      if (pattern) {
        if (!this.globToRegExp(pattern).test(entry.name)) continue;
      }

      results.push({ name: entry.name, type, path: relativePath });
    }

    return { entries: results.slice(0, 50) };
  }

  async searchSymbols(
    query: string
  ): Promise<{ symbols: { name: string; kind: string; path: string; line: number }[] }> {
    const symbols = await vscode.commands.executeCommand<vscode.SymbolInformation[]>(
      'vscode.executeWorkspaceSymbolProvider',
      query
    );

    if (!symbols) return { symbols: [] };

    const root = this.getWorkspaceRoot();
    return {
      symbols: symbols.slice(0, 30).map((s) => ({
        name: s.name,
        kind: vscode.SymbolKind[s.kind],
        path: path.relative(root, s.location.uri.fsPath),
        line: s.location.range.start.line + 1,
      })),
    };
  }

  async getFileStructure(
    rootPath?: string
  ): Promise<{ tree: string }> {
    const root = rootPath ? this.resolvePath(rootPath) : this.getWorkspaceRoot();
    const lines: string[] = [];
    let truncated = false;

    const walk = (dir: string, prefix: string, depth: number) => {
      if (depth > 4 || lines.length >= CodebaseTools.MAX_STRUCTURE_LINES) {
        truncated = true;
        return;
      }
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }

      const filtered = entries.filter(
        (e) => !e.name.startsWith('.') && e.name !== 'node_modules' && e.name !== 'dist'
      );

      filtered.sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

      for (let i = 0; i < filtered.length; i++) {
        if (lines.length >= CodebaseTools.MAX_STRUCTURE_LINES) {
          truncated = true;
          return;
        }
        const entry = filtered[i];
        const isLast = i === filtered.length - 1;
        const connector = isLast ? '└── ' : '├── ';
        const icon = entry.isDirectory() ? '📁 ' : '📄 ';

        lines.push(`${prefix}${connector}${icon}${entry.name}`);

        if (entry.isDirectory()) {
          const newPrefix = prefix + (isLast ? '    ' : '│   ');
          walk(path.join(dir, entry.name), newPrefix, depth + 1);
        }
      }
    };

    lines.push(path.basename(root) + '/');
    walk(root, '', 0);

    if (truncated) {
      lines.push('… structure truncated for size; ask for a subdirectory if you need more detail');
    }

    return { tree: lines.join('\n') };
  }
}
