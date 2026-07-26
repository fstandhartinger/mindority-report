import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { ApiKeyStore } from './api-key';
import { AudioServer } from './audio-server';
import { CodebaseTools } from './codebase-tools';
import { GeminiImageClient } from './gemini-image-client';
import { GeminiLiveClient, LiveStatus } from './gemini-live-client';
import { log, trace } from './logger';
import { describeToolCall } from './tools';

const MERMAID_CDN = 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js';
const TOOL_TIMEOUT_MS = 25_000;
const IMAGE_TOOL_TIMEOUT_MS = 120_000;
const MAX_HISTORY = 400;

/** Anything that can receive messages from the session (a webview, mostly). */
export interface ClientSink {
  readonly id: string;
  post(message: any): void;
}

type MicOwner = 'vscode' | 'browser' | null;

interface CodeReferenceCandidate {
  path: string;
  line?: number;
  endLine?: number;
  description: string;
  /** Lower sorts first: a file the model actually read beats a search hit. */
  weight: number;
}

interface TurnState {
  startedAt: number;
  toolNames: string[];
  candidates: CodeReferenceCandidate[];
  explicitReferences: number;
  assistantText: string;
}

/**
 * Owns everything stateful: the Gemini session, the local microphone server,
 * conversation history and every attached view.
 *
 * Views come and go (the sidebar view is destroyed whenever the user switches
 * activity bar tabs); the session outlives them and replays its history so the
 * conversation never appears to reset.
 */
export class MindoritySession implements vscode.Disposable {
  private readonly context: vscode.ExtensionContext;
  private readonly apiKeys: ApiKeyStore;
  private readonly tools = new CodebaseTools();
  private readonly sinks = new Map<string, ClientSink>();

  private live: GeminiLiveClient | undefined;
  private images: GeminiImageClient | undefined;
  private audioServer: AudioServer | undefined;
  private audioServerStarting: Promise<AudioServer | undefined> | undefined;

  private history: any[] = [];
  private status: LiveStatus | 'needs-key' = 'idle';
  private statusDetail = '';
  private turn: TurnState | null = null;
  private modelSpeaking = false;
  private micOwner: MicOwner = null;
  private activeSinkId: string | undefined;
  private muted = false;
  private pauseMicWhileSpeaking: boolean;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private contextPreamble: string | undefined;
  private contextPreambleTask: Promise<string> | undefined;

  private readonly statusEmitter = new vscode.EventEmitter<{ status: string; detail: string }>();
  readonly onDidChangeStatus = this.statusEmitter.event;

  constructor(context: vscode.ExtensionContext, apiKeys: ApiKeyStore) {
    this.context = context;
    this.apiKeys = apiKeys;
    this.pauseMicWhileSpeaking = config().get<boolean>('pauseMicWhileSpeaking', true);
  }

  // ------------------------------------------------------------------- views

  registerSink(sink: ClientSink): vscode.Disposable {
    this.sinks.set(sink.id, sink);
    log('session', `View attached: ${sink.id} (${this.sinks.size} total)`);
    this.sendStateTo(sink);
    void this.ensureStarted();
    return new vscode.Disposable(() => {
      this.sinks.delete(sink.id);
      if (this.activeSinkId === sink.id) this.activeSinkId = undefined;
      log('session', `View detached: ${sink.id} (${this.sinks.size} left)`);
      if (this.micOwner === 'vscode') this.micOwner = null;
    });
  }

  get hasViews(): boolean {
    return this.sinks.size > 0;
  }

  private sendStateTo(sink: ClientSink): void {
    sink.post(this.stateMessage());
  }

  private stateMessage(): any {
    return {
      type: 'state',
      status: this.status,
      detail: this.statusDetail,
      muted: this.muted,
      pauseMicWhileSpeaking: this.pauseMicWhileSpeaking,
      history: this.history,
    };
  }

  /** Client config injected into every page. */
  clientConfig(): Record<string, unknown> {
    return { pauseMicWhileSpeaking: this.pauseMicWhileSpeaking, muted: this.muted };
  }

  /** Port of the local asset/microphone server, or 0 while it is starting. */
  audioServerPort(): number {
    return this.audioServer?.getPort() ?? 0;
  }

  mermaidSources(): string[] {
    const local = this.audioServer?.getAssetUrl('mermaid.min.js');
    return local ? [local, MERMAID_CDN] : [MERMAID_CDN];
  }

  // ------------------------------------------------------------- broadcasting

  private broadcast(message: any, options?: { record?: boolean }): void {
    if (options?.record !== false) this.record(message);
    for (const sink of this.sinks.values()) sink.post(message);
    this.audioServer?.broadcast(message);
  }

  /**
   * Exactly one surface plays the answer, otherwise it is heard twice — once
   * in the sidebar and once in the panel, or once in the browser tab.
   *
   * The browser page wins while it owns the microphone (the user is standing
   * at that tab); otherwise the most recently used VS Code view plays, and the
   * browser only plays when no VS Code view is open at all.
   */
  private broadcastAudio(base64: string): void {
    if (this.muted) return;
    const message = { type: 'audio', data: base64 };

    if (this.micOwner === 'browser') {
      this.audioServer?.broadcast(message);
      return;
    }

    const target = this.activeSink();
    if (target) {
      target.post(message);
      return;
    }
    this.audioServer?.broadcast(message);
  }

  private activeSink(): ClientSink | undefined {
    if (this.activeSinkId) {
      const sink = this.sinks.get(this.activeSinkId);
      if (sink) return sink;
    }
    return this.sinks.values().next().value;
  }

  private record(message: any): void {
    switch (message.type) {
      case 'user-text':
      case 'input-transcription':
      case 'output-transcription':
      case 'turn-complete':
      case 'mermaid':
      case 'code-reference':
      case 'code-block':
      case 'prompt-block':
      case 'markdown-content':
      case 'infographic':
      case 'html-content':
        this.history.push(message);
        if (this.history.length > MAX_HISTORY) this.history.splice(0, this.history.length - MAX_HISTORY);
        break;
      default:
        break;
    }
  }

  private setStatus(status: LiveStatus | 'needs-key', detail = ''): void {
    this.status = status;
    this.statusDetail = detail;
    this.broadcast({ type: 'status', status, detail }, { record: false });
    this.statusEmitter.fire({ status, detail });
  }

  // -------------------------------------------------------------- lifecycle

  /** Boots the audio server and the live client. Safe to call repeatedly. */
  async ensureStarted(): Promise<void> {
    await this.ensureAudioServer();
    const client = await this.ensureLiveClient();
    if (client && config().get<boolean>('autoConnect', true)) {
      client.connect();
      this.touchIdle();
    }
  }

  private async ensureAudioServer(): Promise<AudioServer | undefined> {
    if (this.audioServer) return this.audioServer;
    if (this.audioServerStarting) return this.audioServerStarting;

    this.audioServerStarting = (async () => {
      const server = new AudioServer({
        extensionPath: this.context.extensionPath,
        getClientConfig: () => this.clientConfig(),
        onAudio: (pcm) => this.handleIncomingAudio(pcm, 'browser'),
        onMessage: (msg) => void this.handleClientMessage(msg, 'browser'),
      });
      try {
        await server.start();
        this.audioServer = server;
        return server;
      } catch (error: any) {
        log('session', `Audio server failed to start: ${error.message}`);
        this.audioServerStarting = undefined;
        return undefined;
      }
    })();

    return this.audioServerStarting;
  }

  private async ensureLiveClient(): Promise<GeminiLiveClient | undefined> {
    const apiKey = await this.apiKeys.get();
    if (!apiKey) {
      this.setStatus('needs-key', 'no API key');
      return undefined;
    }

    const settings = config();
    const model = settings.get<string>('model', 'gemini-3.1-flash-live-preview');
    const voice = settings.get<string>('voice', 'Kore');
    const imageModel = settings.get<string>('imageModel', 'gemini-3-pro-image');

    if (!this.contextPreambleTask) {
      this.contextPreambleTask = this.tools.describeWorkspace();
    }
    this.contextPreamble = await this.contextPreambleTask;

    if (this.images) this.images.update(apiKey, imageModel);
    else this.images = new GeminiImageClient(apiKey, imageModel);

    if (this.live) {
      this.live.updateConfig({ apiKey, model, voice, contextPreamble: this.contextPreamble });
      return this.live;
    }

    this.live = new GeminiLiveClient(
      { apiKey, model, voice, contextPreamble: this.contextPreamble },
      {
        onAudio: (audio) => {
          this.modelSpeaking = true;
          this.touchIdle();
          this.broadcastAudio(audio);
        },
        onInputTranscription: (text) => {
          this.beginTurn();
          this.touchIdle();
          this.broadcast({ type: 'input-transcription', data: text });
        },
        onOutputTranscription: (text) => {
          if (this.turn) this.turn.assistantText += text;
          this.broadcast({ type: 'output-transcription', data: text }, { record: false });
        },
        onToolCall: (toolCall) => this.handleToolCall(toolCall),
        onInterrupted: () => {
          this.modelSpeaking = false;
          this.finishTurn('interrupted', { emitFallback: false });
          this.broadcast({ type: 'interrupted' }, { record: false });
        },
        onTurnComplete: () => {
          this.modelSpeaking = false;
          this.finishTurn('turn-complete', { emitFallback: true });
          this.broadcast({ type: 'turn-complete' });
        },
        onStatus: (status, detail) => {
          if (status !== 'connected') this.modelSpeaking = false;
          this.setStatus(status, detail);
        },
        onFatalError: (message) => {
          this.modelSpeaking = false;
          this.finishTurn('fatal-error', { emitFallback: false });
          this.broadcast({ type: 'error', data: message, canRetry: true }, { record: false });
          void this.offerKeyFix(message);
        },
      }
    );

    return this.live;
  }

  private async offerKeyFix(message: string): Promise<void> {
    if (!/api key/i.test(message)) return;
    const FIX = 'Set API key';
    const choice = await vscode.window.showErrorMessage(message, FIX);
    if (choice === FIX) {
      await vscode.commands.executeCommand('mindorityReport.setApiKey');
    }
  }

  // --------------------------------------------------------------- messaging

  /** Handles a message coming from any client (webview or browser page). */
  async handleClientMessage(message: any, origin: 'vscode' | 'browser', sinkId?: string): Promise<void> {
    if (!message || typeof message !== 'object') return;
    // Remember which view the user is actually driving so spoken answers come
    // out of that one rather than every open surface at once.
    if (sinkId && message.type !== 'client-log') this.activeSinkId = sinkId;

    switch (message.type) {
      case 'ready':
      case 'hello':
        // A browser tab has no state until we hand it one — send status,
        // toggles and the conversation so far.
        if (origin === 'browser') this.audioServer?.broadcast(this.stateMessage());
        break;

      case 'client-log':
        trace(message.category || 'client', message.message || '', message.data);
        break;

      case 'text': {
        const text = String(message.data || '').trim();
        if (!text) return;
        this.touchIdle();
        // Echoed back to every surface so they all show the same conversation.
        this.broadcast({ type: 'user-text', data: text });
        this.beginTurn(text);
        const client = await this.ensureLiveClient();
        if (!client) {
          this.promptForKeyFromUi();
          return;
        }
        client.sendText(text);
        break;
      }

      case 'audio':
        this.handleIncomingAudio(message.data, origin);
        break;

      case 'mic-state':
        this.micOwner = message.data ? origin : this.micOwner === origin ? null : this.micOwner;
        log('session', `Microphone owner: ${this.micOwner ?? 'none'}`);
        if (message.data) {
          void this.ensureLiveClient().then((client) => client?.connect());
          // Stop the other surface's microphone so both do not stream at once.
          const stop = { type: 'stop-mic' };
          if (origin === 'vscode') this.audioServer?.broadcast(stop);
          else for (const sink of this.sinks.values()) sink.post(stop);
        }
        break;

      case 'set-pause-mic':
        this.pauseMicWhileSpeaking = !!message.data;
        void config().update('pauseMicWhileSpeaking', this.pauseMicWhileSpeaking, vscode.ConfigurationTarget.Global);
        this.relay({ type: 'set-pause-mic', data: this.pauseMicWhileSpeaking }, origin);
        break;

      case 'set-mute-audio':
        this.muted = !!message.data;
        this.relay({ type: 'set-mute-audio', data: this.muted }, origin);
        break;

      case 'open-file':
        await this.openFile(message.path, message.line, message.endLine);
        break;

      case 'open-mic-page':
        await this.openMicPage();
        break;

      case 'reconnect':
        await this.reconnect();
        break;

      case 'new-session':
        this.newSession();
        break;

      case 'set-api-key':
        await vscode.commands.executeCommand('mindorityReport.setApiKey');
        break;

      default:
        trace('session', `Unhandled client message: ${message.type}`);
    }
  }

  /** Sends a message to every client except the one it came from. */
  private relay(message: any, origin: 'vscode' | 'browser'): void {
    if (origin === 'vscode') this.audioServer?.broadcast(message);
    else for (const sink of this.sinks.values()) sink.post(message);
  }

  private handleIncomingAudio(pcm: string, origin: 'vscode' | 'browser'): void {
    if (!pcm) return;
    if (this.micOwner && this.micOwner !== origin) return;
    if (this.modelSpeaking && this.pauseMicWhileSpeaking) return;
    this.touchIdle();
    void this.ensureLiveClient().then((client) => client?.sendAudio(pcm));
  }

  private promptForKeyFromUi(): void {
    this.broadcast(
      {
        type: 'error',
        data: 'No Gemini API key is configured yet. Run “Mindority Report: Set Gemini API Key”.',
        canRetry: false,
      },
      { record: false }
    );
    void vscode.commands.executeCommand('mindorityReport.setApiKey');
  }

  // --------------------------------------------------------------- commands

  async ask(text: string): Promise<void> {
    await this.ensureStarted();
    this.broadcast({ type: 'user-text', data: text });
    this.beginTurn(text);
    const client = await this.ensureLiveClient();
    if (!client) {
      this.promptForKeyFromUi();
      return;
    }
    client.sendText(text);
  }

  async reconnect(): Promise<void> {
    this.contextPreamble = undefined;
    this.contextPreambleTask = undefined;
    const client = await this.ensureLiveClient();
    if (!client) {
      this.promptForKeyFromUi();
      return;
    }
    client.retryNow();
  }

  newSession(): void {
    this.history = [];
    this.turn = null;
    this.modelSpeaking = false;
    this.live?.reset();
    this.broadcast({ type: 'clear' }, { record: false });
    log('session', 'New session started');
  }

  async openMicPage(): Promise<void> {
    const server = await this.ensureAudioServer();
    const url = server?.getUrl();
    if (!url) {
      void vscode.window.showErrorMessage(
        'Mindority Report: the local microphone page could not be started. Check the output log for details.'
      );
      return;
    }
    log('session', 'Opening microphone page in the browser');
    await vscode.env.openExternal(vscode.Uri.parse(url));
  }

  async openFile(filePath: string, line?: number, endLine?: number): Promise<void> {
    const resolved = resolveWorkspacePath(filePath);
    if (!resolved || !fs.existsSync(resolved)) {
      log('session', 'open-file: not found', { filePath, resolved });
      void vscode.window.showWarningMessage(`Mindority Report: could not find ${filePath}`);
      return;
    }

    try {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(resolved));
      const editor = await vscode.window.showTextDocument(document, {
        viewColumn: vscode.ViewColumn.One,
        preserveFocus: false,
        preview: true,
      });
      if (line) {
        const start = Math.max(0, Math.min(line - 1, document.lineCount - 1));
        const end = Math.max(start, Math.min((endLine || line) - 1, document.lineCount - 1));
        const range = new vscode.Range(start, 0, end, document.lineAt(end).text.length);
        editor.selection = new vscode.Selection(range.start, range.start);
        editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
        highlight(editor, range);
      }
    } catch (error: any) {
      log('session', `open-file failed: ${error.message}`, { filePath });
      void vscode.window.showWarningMessage(`Mindority Report: could not open ${filePath}`);
    }
  }

  refreshConfiguration(): void {
    const settings = config();
    this.pauseMicWhileSpeaking = settings.get<boolean>('pauseMicWhileSpeaking', true);
    this.broadcast({ type: 'set-pause-mic', data: this.pauseMicWhileSpeaking }, { record: false });
    void this.ensureLiveClient();
  }

  // ------------------------------------------------------------------- turns

  private beginTurn(preview?: string): void {
    if (this.turn) return;
    this.turn = {
      startedAt: Date.now(),
      toolNames: [],
      candidates: [],
      explicitReferences: 0,
      assistantText: '',
    };
    trace('turn', 'Turn started', preview ? { preview: preview.slice(0, 120) } : undefined);
  }

  private finishTurn(reason: string, options: { emitFallback: boolean }): void {
    const turn = this.turn;
    if (!turn) return;
    this.turn = null;

    if (options.emitFallback && turn.explicitReferences === 0 && turn.candidates.length) {
      // The user explicitly wants clickable code links; if the model forgot to
      // emit them, surface the most relevant files it touched. Files it opened
      // and symbols it resolved beat bare search hits.
      const ranked = [...turn.candidates].sort((a, b) => a.weight - b.weight).slice(0, 3);
      for (const candidate of ranked) {
        this.broadcast({
          type: 'code-reference',
          path: candidate.path,
          line: candidate.line,
          endLine: candidate.endLine,
          description: candidate.description,
          auto: true,
        });
      }
    }

    if (turn.assistantText.trim()) {
      // Record the merged transcript once so history replays as one bubble.
      this.record({ type: 'output-transcription', data: turn.assistantText });
    }

    log('turn', 'Turn finished', {
      reason,
      ms: Date.now() - turn.startedAt,
      tools: turn.toolNames,
      references: turn.explicitReferences,
    });
  }

  private addCandidate(candidate: CodeReferenceCandidate): void {
    if (!this.turn) return;
    // One card per file: three links into the same file is noise, not help.
    const existing = this.turn.candidates.find((c) => c.path === candidate.path);
    if (existing) {
      if (candidate.weight < existing.weight) Object.assign(existing, candidate);
      return;
    }
    this.turn.candidates.push(candidate);
  }

  // -------------------------------------------------------------- tool calls

  private async handleToolCall(toolCall: any): Promise<void> {
    const calls: any[] = toolCall?.functionCalls || [];
    if (!calls.length) return;

    this.beginTurn();
    this.touchIdle();
    this.broadcast({ type: 'activity', data: describeToolCall(calls[0].name, calls[0].args) }, { record: false });

    const responses = [];
    for (const call of calls) {
      if (this.turn) this.turn.toolNames.push(call.name);
      log('tool', `Running ${call.name}`, call.args);
      const started = Date.now();
      let result: any;
      try {
        result = await withTimeout(
          this.runTool(call.name, call.args || {}),
          call.name === 'generate_infographic' ? IMAGE_TOOL_TIMEOUT_MS : TOOL_TIMEOUT_MS,
          `${call.name} timed out`
        );
      } catch (error: any) {
        log('tool', `${call.name} failed: ${error.message}`);
        result = { error: error.message };
      }
      trace('tool', `${call.name} finished in ${Date.now() - started}ms`);
      responses.push({ name: call.name, id: call.id, response: { result } });
    }

    this.broadcast({ type: 'activity', data: 'Thinking…' }, { record: false });
    this.live?.sendToolResponse(responses);
  }

  private async runTool(name: string, args: any): Promise<any> {
    switch (name) {
      case 'search_files': {
        const result = await this.tools.searchFiles(args.pattern, args.query);
        for (const file of result.files.slice(0, 3)) {
          this.addCandidate({
            path: file.path,
            line: file.matches?.[0]?.line,
            description: args.query ? `Contains “${args.query}”` : 'Turned up while researching this answer',
            weight: 3,
          });
        }
        return result;
      }

      case 'read_file': {
        const result = await this.tools.readFile(args.path, args.startLine, args.endLine);
        this.addCandidate({
          path: result.path,
          line: args.startLine,
          endLine: args.endLine,
          description: 'Read while answering this question',
          weight: 1,
        });
        return result;
      }

      case 'list_files':
        return this.tools.listFiles(args.directory, args.pattern);

      case 'search_symbols': {
        const result = await this.tools.searchSymbols(args.query);
        for (const symbol of result.symbols.slice(0, 3)) {
          this.addCandidate({
            path: symbol.path,
            line: symbol.line,
            description: `${symbol.kind} ${symbol.name}`,
            weight: 2,
          });
        }
        return result;
      }

      case 'get_file_structure':
        return this.tools.getFileStructure(args.path);

      case 'show_mermaid_diagram':
        this.broadcast({ type: 'mermaid', data: args.diagram, caption: args.caption || '' });
        return { success: true, message: 'Diagram is now visible to the user.' };

      case 'show_code_reference':
        if (this.turn) this.turn.explicitReferences++;
        this.broadcast({
          type: 'code-reference',
          path: args.path,
          line: args.line,
          endLine: args.endLine,
          description: args.description,
        });
        return { success: true, message: 'Clickable code reference shown.' };

      case 'show_code_block':
        if (args.filePath) {
          this.addCandidate({
            path: args.filePath,
            line: args.startLine,
            description: args.caption || 'Code shown in the walkthrough',
            weight: 0,
          });
        }
        this.broadcast({
          type: 'code-block',
          code: args.code,
          language: args.language || 'text',
          filePath: args.filePath,
          startLine: args.startLine,
          caption: args.caption || '',
        });
        return { success: true, message: 'Code block shown.' };

      case 'show_markdown_content':
        this.broadcast({ type: 'markdown-content', markdown: args.markdown, title: args.title || '' });
        return { success: true, message: 'Explainer shown.' };

      case 'show_prompt':
        this.broadcast({
          type: 'prompt-block',
          prompt: args.prompt,
          targetAgent: args.targetAgent || 'a coding agent',
        });
        return { success: true, message: 'Prompt shown with a copy button.' };

      case 'show_html_content':
        this.broadcast({ type: 'html-content', html: args.html, caption: args.caption || '' });
        return { success: true, message: 'HTML view shown.' };

      case 'generate_infographic': {
        if (!this.images) throw new Error('The image model is not configured.');
        const base64 = await this.images.generateImage(args.prompt);
        this.broadcast({ type: 'infographic', data: base64, caption: args.prompt });
        return { success: true, message: 'Infographic generated and shown.' };
      }

      default:
        return { error: `Unknown tool: ${name}` };
    }
  }

  // -------------------------------------------------------------- idle timer

  private touchIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const minutes = config().get<number>('idleDisconnectMinutes', 10);
    if (!minutes || minutes <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (!this.live?.isConnected) return;
      log('session', `Idle for ${minutes} minutes — closing the Gemini session to save quota`);
      this.live.disconnect();
      this.setStatus('idle', 'idle — will reconnect on your next question');
    }, minutes * 60_000);
  }

  dispose(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.live?.disconnect();
    this.live = undefined;
    this.audioServer?.stop();
    this.audioServer = undefined;
    this.sinks.clear();
    this.statusEmitter.dispose();
  }
}

// ----------------------------------------------------------------- utilities

function config(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration('mindorityReport');
}

function resolveWorkspacePath(filePath: string): string | undefined {
  if (!filePath) return undefined;
  if (path.isAbsolute(filePath)) return filePath;
  for (const folder of vscode.workspace.workspaceFolders || []) {
    const candidate = path.join(folder.uri.fsPath, filePath);
    if (fs.existsSync(candidate)) return candidate;
  }
  const first = vscode.workspace.workspaceFolders?.[0];
  return first ? path.join(first.uri.fsPath, filePath) : undefined;
}

function highlight(editor: vscode.TextEditor, range: vscode.Range): void {
  const decoration = vscode.window.createTextEditorDecorationType({
    backgroundColor: 'rgba(34, 211, 238, 0.14)',
    border: '1px solid rgba(34, 211, 238, 0.4)',
    isWholeLine: true,
  });
  editor.setDecorations(decoration, [range]);
  setTimeout(() => decoration.dispose(), 4000);
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}
