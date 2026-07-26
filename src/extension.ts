import * as vscode from 'vscode';
import { ApiKeyStore } from './api-key';
import { disposeLogger, log, setVerboseLogging, showLogs } from './logger';
import { MindoritySession } from './session';
import { buildPageHtml, clearAssetCache, loadAssets } from './webview-html';

const VIEW_ID = 'mindorityReport.chatView';
const PANEL_TYPE = 'mindorityReport.panel';

let session: MindoritySession | undefined;
let panel: vscode.WebviewPanel | undefined;
let statusBarItem: vscode.StatusBarItem | undefined;

export function activate(context: vscode.ExtensionContext): void {
  setVerboseLogging(vscode.workspace.getConfiguration('mindorityReport').get<boolean>('verboseLogging', false));
  log('extension', `Mindority Report ${context.extension?.packageJSON?.version ?? ''} activating`);

  const apiKeys = new ApiKeyStore(context);
  session = new MindoritySession(context, apiKeys);
  context.subscriptions.push(session);

  // --- Sidebar view (the activity bar icon) --------------------------------
  const viewProvider = new ChatViewProvider(context, session);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, viewProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );

  // --- Status bar ----------------------------------------------------------
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.command = 'mindorityReport.focus';
  statusBarItem.name = 'Mindority Report';
  updateStatusBar('idle', '');
  statusBarItem.show();
  context.subscriptions.push(statusBarItem);
  context.subscriptions.push(session.onDidChangeStatus(({ status, detail }) => updateStatusBar(status, detail)));

  // --- Commands ------------------------------------------------------------
  const register = (id: string, handler: (...args: any[]) => any) =>
    context.subscriptions.push(vscode.commands.registerCommand(id, handler));

  register('mindorityReport.focus', async () => {
    await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
  });

  register('mindorityReport.open', () => openPanel(context, session!));

  register('mindorityReport.newSession', () => session!.newSession());

  register('mindorityReport.openMicPage', () => session!.openMicPage());

  register('mindorityReport.reconnect', () => session!.reconnect());

  register('mindorityReport.showLogs', () => showLogs());

  register('mindorityReport.setApiKey', async () => {
    const key = await apiKeys.promptForKey('Enter your Google Gemini API key.');
    if (!key) return;
    void vscode.window.showInformationMessage('Mindority Report: API key saved. Reconnecting…');
    await session!.reconnect();
  });

  register('mindorityReport.clearApiKey', async () => {
    await apiKeys.clear();
    void vscode.window.showInformationMessage('Mindority Report: stored API key cleared.');
  });

  register('mindorityReport.askAboutSelection', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.selection.isEmpty) {
      void vscode.window.showInformationMessage('Mindority Report: select some code first.');
      return;
    }
    const relative = vscode.workspace.asRelativePath(editor.document.uri);
    const start = editor.selection.start.line + 1;
    const end = editor.selection.end.line + 1;
    const snippet = editor.document.getText(editor.selection).slice(0, 4000);
    await revealUi(context);
    await session!.ask(
      `Explain this selection from ${relative} (lines ${start}-${end}). Show a diagram if it helps and link back to the relevant code.\n\n` +
        '```' + editor.document.languageId + '\n' + snippet + '\n```'
    );
  });

  register('mindorityReport.askAboutFile', async (resource?: vscode.Uri) => {
    const uri = resource || vscode.window.activeTextEditor?.document.uri;
    if (!uri) {
      void vscode.window.showInformationMessage('Mindority Report: open a file first.');
      return;
    }
    const relative = vscode.workspace.asRelativePath(uri);
    await revealUi(context);
    await session!.ask(
      `Walk me through ${relative}: what it does, how it fits into the rest of the codebase, and the parts worth knowing. Show a diagram and clickable code references.`
    );
  });

  // --- Configuration changes ----------------------------------------------
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration('mindorityReport')) return;
      setVerboseLogging(vscode.workspace.getConfiguration('mindorityReport').get<boolean>('verboseLogging', false));
      session?.refreshConfiguration();
    })
  );

  log('extension', 'Mindority Report activated');
}

export function deactivate(): void {
  panel?.dispose();
  panel = undefined;
  session?.dispose();
  session = undefined;
  clearAssetCache();
  disposeLogger();
}

// --------------------------------------------------------------------- views

/**
 * Shows the UI. Prefers the panel if it is already open, otherwise focuses the
 * sidebar view so an action always lands somewhere visible.
 */
async function revealUi(context: vscode.ExtensionContext): Promise<void> {
  if (panel) {
    panel.reveal(panel.viewColumn ?? vscode.ViewColumn.Beside, true);
    return;
  }
  await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
}

class ChatViewProvider implements vscode.WebviewViewProvider {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly session: MindoritySession
  ) {}

  async resolveWebviewView(view: vscode.WebviewView): Promise<void> {
    view.webview.options = webviewOptions(this.context, 0);
    await this.session.ensureStarted();
    // Re-applied once the local asset server has a port, so the webview can
    // reach it even when the extension host is remote (WSL, SSH, containers).
    view.webview.options = webviewOptions(this.context, this.session.audioServerPort());
    view.webview.html = renderHtml(this.context, this.session);

    const sink = { id: 'sidebar', post: (message: any) => void view.webview.postMessage(message) };
    const registration = this.session.registerSink(sink);

    view.webview.onDidReceiveMessage(
      (message) => void this.session.handleClientMessage(message, 'vscode', sink.id)
    );
    view.onDidDispose(() => registration.dispose());
  }
}

function openPanel(context: vscode.ExtensionContext, session: MindoritySession): void {
  if (panel) {
    panel.reveal(vscode.ViewColumn.Beside);
    return;
  }

  panel = vscode.window.createWebviewPanel(PANEL_TYPE, 'Mindority Report', vscode.ViewColumn.Beside, {
    ...webviewOptions(context, 0),
    retainContextWhenHidden: true,
  });
  panel.iconPath = {
    light: vscode.Uri.joinPath(context.extensionUri, 'media', 'icon.svg'),
    dark: vscode.Uri.joinPath(context.extensionUri, 'media', 'icon.svg'),
  };

  const current = panel;
  void session.ensureStarted().then(() => {
    if (panel !== current) return;
    current.webview.options = webviewOptions(context, session.audioServerPort());
    current.webview.html = renderHtml(context, session);
  });

  const sink = { id: 'panel', post: (message: any) => void current.webview.postMessage(message) };
  const registration = session.registerSink(sink);

  current.webview.onDidReceiveMessage(
    (message) => void session.handleClientMessage(message, 'vscode', sink.id)
  );
  current.onDidDispose(() => {
    registration.dispose();
    if (panel === current) panel = undefined;
  });
}

/**
 * `portMapping` matters for remote hosts: without it, 127.0.0.1 inside the
 * webview points at the user's machine instead of the extension host, and the
 * bundled Mermaid never loads.
 */
function webviewOptions(
  context: vscode.ExtensionContext,
  port: number
): vscode.WebviewOptions & vscode.WebviewPanelOptions {
  return {
    enableScripts: true,
    localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')],
    portMapping: port ? [{ webviewPort: port, extensionHostPort: port }] : [],
  };
}

function renderHtml(context: vscode.ExtensionContext, session: MindoritySession): string {
  try {
    const assets = loadAssets(context.extensionPath);
    return buildPageHtml(assets, {
      host: 'vscode',
      config: session.clientConfig(),
      mermaidSources: session.mermaidSources(),
    });
  } catch (error: any) {
    log('extension', `Failed to build the webview: ${error.message}`);
    return `<!DOCTYPE html><html><body style="font-family:sans-serif;padding:24px;color:#fb7185">
      <h3>Mindority Report could not load its UI</h3>
      <p>${escapeHtml(error.message)}</p>
      <p>Run <code>npm run build</code> in the extension folder and reload the window.</p>
    </body></html>`;
  }
}

function updateStatusBar(status: string, detail: string): void {
  if (!statusBarItem) return;
  const map: Record<string, { icon: string; label: string }> = {
    idle: { icon: 'radio-tower', label: 'Mindority' },
    connecting: { icon: 'sync~spin', label: 'Mindority' },
    reconnecting: { icon: 'sync~spin', label: 'Mindority' },
    connected: { icon: 'radio-tower', label: 'Mindority' },
    disconnected: { icon: 'debug-disconnect', label: 'Mindority' },
    error: { icon: 'warning', label: 'Mindority' },
    'needs-key': { icon: 'key', label: 'Mindority' },
  };
  const entry = map[status] || map.idle;
  statusBarItem.text = `$(${entry.icon}) ${entry.label}`;
  statusBarItem.tooltip = detail ? `Mindority Report — ${status} (${detail})` : `Mindority Report — ${status}`;
  statusBarItem.backgroundColor =
    status === 'error' || status === 'needs-key'
      ? new vscode.ThemeColor('statusBarItem.warningBackground')
      : undefined;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char] || char));
}
