import * as vscode from 'vscode';

let outputChannel: vscode.OutputChannel | undefined;

function getChannel(): vscode.OutputChannel {
  if (!outputChannel) {
    outputChannel = vscode.window.createOutputChannel('Mindority Report');
  }
  return outputChannel;
}

export function log(category: string, message: string, data?: any): void {
  const timestamp = new Date().toISOString();
  const prefix = `[${timestamp}] [${category}]`;
  let line = `${prefix} ${message}`;
  if (data !== undefined) {
    try {
      const serialized = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
      line += ` | ${serialized}`;
    } catch {
      line += ` | [unserializable data]`;
    }
  }
  getChannel().appendLine(line);
}

export function disposeLogger(): void {
  outputChannel?.dispose();
  outputChannel = undefined;
}
