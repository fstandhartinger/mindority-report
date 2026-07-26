import * as vscode from 'vscode';

let outputChannel: vscode.OutputChannel | undefined;
let verbose = false;

function getChannel(): vscode.OutputChannel {
  if (!outputChannel) {
    outputChannel = vscode.window.createOutputChannel('Mindority Report');
  }
  return outputChannel;
}

export function setVerboseLogging(value: boolean): void {
  verbose = value;
}

export function isVerbose(): boolean {
  return verbose;
}

/** Always logged. Keep these meaningful — this channel is the user's debug view. */
export function log(category: string, message: string, data?: unknown): void {
  write(category, message, data);
}

/** Only logged when `mindorityReport.verboseLogging` is on (per-chunk noise). */
export function trace(category: string, message: string, data?: unknown): void {
  if (!verbose) return;
  write(category, message, data);
}

function write(category: string, message: string, data?: unknown): void {
  const timestamp = new Date().toISOString().slice(11, 23);
  let line = `[${timestamp}] [${category}] ${message}`;
  if (data !== undefined) {
    try {
      const serialized = typeof data === 'string' ? data : JSON.stringify(data);
      line += ` | ${serialized}`;
    } catch {
      line += ' | [unserializable]';
    }
  }
  getChannel().appendLine(line);
}

export function showLogs(): void {
  getChannel().show(true);
}

export function disposeLogger(): void {
  outputChannel?.dispose();
  outputChannel = undefined;
}
