import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { GeminiLiveClient } from './gemini-live-client';
import { GeminiImageClient } from './gemini-image-client';
import { CodebaseTools } from './codebase-tools';
import { getWebviewContent, getWebviewScript } from './webview-content';
import { AudioServer } from './audio-server';
import { log, disposeLogger } from './logger';

let panel: vscode.WebviewPanel | undefined;
let geminiClient: GeminiLiveClient | undefined;
let imageClient: GeminiImageClient | undefined;
let audioServer: AudioServer | undefined;

let modelSpeaking = false;
let pauseMicWhileSpeaking = true;
let muteAudio = false;

function broadcastMessage(msg: any): void {
  if (msg.type === 'audio' && muteAudio) {
    // Don't send audio to webview/browser when muted
  } else {
    panel?.webview.postMessage(msg);
  }
  audioServer?.broadcastMessage(msg);
}

interface CodeReferenceCandidate {
  path: string;
  line?: number;
  endLine?: number;
  description: string;
  source: string;
}

interface TurnDiagnostics {
  startedAt: number | null;
  trigger: string | null;
  toolNames: string[];
  codeReferenceCandidates: CodeReferenceCandidate[];
  explicitCodeReferences: number;
  autoCodeReferences: number;
  visualToolCalls: string[];
}

let currentTurn = createTurnDiagnostics();

function createTurnDiagnostics(): TurnDiagnostics {
  return {
    startedAt: null,
    trigger: null,
    toolNames: [],
    codeReferenceCandidates: [],
    explicitCodeReferences: 0,
    autoCodeReferences: 0,
    visualToolCalls: [],
  };
}

function beginTurn(trigger: string, preview?: string): void {
  if (currentTurn.startedAt !== null) return;
  currentTurn.startedAt = Date.now();
  currentTurn.trigger = trigger;
  log('turn', `Turn started (${trigger})`, preview ? { preview } : undefined);
}

function restartTurn(trigger: string, preview?: string): void {
  finishTurn('superseded-by-new-input');
  currentTurn = createTurnDiagnostics();
  beginTurn(trigger, preview);
}

function trackToolCall(name: string): void {
  beginTurn('tool-call');
  currentTurn.toolNames.push(name);
}

function trackVisualTool(name: string): void {
  currentTurn.visualToolCalls.push(name);
}

function addCodeReferenceCandidate(candidate: CodeReferenceCandidate): void {
  const key = `${candidate.path}:${candidate.line || 0}:${candidate.endLine || 0}`;
  const existing = currentTurn.codeReferenceCandidates.find(
    (item) => `${item.path}:${item.line || 0}:${item.endLine || 0}` === key
  );
  if (existing) return;
  currentTurn.codeReferenceCandidates.push(candidate);
}

function noteExplicitCodeReference(): void {
  currentTurn.explicitCodeReferences++;
}

function emitFallbackCodeReferences(): number {
  if ((!panel && !audioServer) || currentTurn.explicitCodeReferences > 0) return 0;

  const refs = currentTurn.codeReferenceCandidates.slice(0, 3);
  if (!refs.length) return 0;

  for (const ref of refs) {
    broadcastMessage({
      type: 'code-reference',
      path: ref.path,
      line: ref.line,
      endLine: ref.endLine,
      description: ref.description,
      auto: true,
    });
  }

  currentTurn.autoCodeReferences += refs.length;
  log('turn', 'Inserted fallback code references', { refs });
  return refs.length;
}

function finishTurn(
  reason: string,
  options?: { emitFallbackCodeReferences?: boolean; error?: string }
): void {
  const active =
    currentTurn.startedAt !== null ||
    currentTurn.toolNames.length > 0 ||
    currentTurn.codeReferenceCandidates.length > 0;

  if (!active) return;

  if (options?.emitFallbackCodeReferences) {
    emitFallbackCodeReferences();
  }

  log('turn', 'Turn summary', {
    reason,
    trigger: currentTurn.trigger,
    durationMs: currentTurn.startedAt ? Date.now() - currentTurn.startedAt : null,
    toolNames: currentTurn.toolNames,
    visualToolCalls: currentTurn.visualToolCalls,
    codeReferenceCandidateCount: currentTurn.codeReferenceCandidates.length,
    explicitCodeReferences: currentTurn.explicitCodeReferences,
    autoCodeReferences: currentTurn.autoCodeReferences,
    error: options?.error,
  });

  currentTurn = createTurnDiagnostics();
}

function resolveWorkspacePath(filePath: string): string {
  if (path.isAbsolute(filePath)) return filePath;
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  return root ? path.join(root, filePath) : filePath;
}

export function activate(context: vscode.ExtensionContext) {
  log('extension', 'Mindority Report extension activating');

  const openCmd = vscode.commands.registerCommand('mindority-report.open', async () => {
    log('command', 'mindority-report.open command invoked');
    if (panel) {
      log('command', 'Panel already exists, revealing');
      panel.reveal(vscode.ViewColumn.Beside);
      return;
    }

    panel = vscode.window.createWebviewPanel(
      'mindorityReport',
      'Mindority Report',
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(context.extensionUri, 'media'),
        ],
      }
    );

    let apiKey = getApiKey();
    if (!apiKey) {
      log('auth', 'No Gemini API key found — prompting user');
      const GET_KEY = 'Get API Key';
      const ENTER_KEY = 'Enter API Key';
      const choice = await vscode.window.showWarningMessage(
        'Mindority Report needs a Google Gemini API key to work.',
        { modal: true, detail: 'You can get a free API key from Google AI Studio in seconds.' },
        GET_KEY, ENTER_KEY
      );
      if (choice === GET_KEY) {
        void vscode.env.openExternal(vscode.Uri.parse('https://ai.google.dev/gemini-api/docs/api-key'));
        // After opening the page, prompt for the key
        apiKey = await vscode.window.showInputBox({
          title: 'Mindority Report — Enter Gemini API Key',
          prompt: 'Paste your Google Gemini API key here (starts with AIza...)',
          placeHolder: 'AIza...',
          ignoreFocusOut: true,
          password: false,
        }) || '';
      } else if (choice === ENTER_KEY) {
        apiKey = await vscode.window.showInputBox({
          title: 'Mindority Report — Enter Gemini API Key',
          prompt: 'Paste your Google Gemini API key (get one free at ai.google.dev/gemini-api/docs/api-key)',
          placeHolder: 'AIza...',
          ignoreFocusOut: true,
          password: false,
        }) || '';
      }
      if (apiKey) {
        // Save to VS Code settings so the user never has to enter it again
        await vscode.workspace.getConfiguration('mindorityReport').update('geminiApiKey', apiKey, vscode.ConfigurationTarget.Global);
        log('auth', 'API key saved to global settings');
      } else {
        log('auth', 'User cancelled API key entry');
        panel.dispose();
        panel = undefined;
        return;
      }
    }
    log('auth', 'Gemini API key found');

    imageClient = new GeminiImageClient(apiKey);
    log('extension', 'GeminiImageClient created');
    const codebaseTools = new CodebaseTools();
    log('extension', 'CodebaseTools created');

    geminiClient = new GeminiLiveClient(apiKey, {
      onAudio: (base64Audio: string) => {
        modelSpeaking = true;
        log('gemini', `Audio received (${base64Audio.length} chars base64)`);
        broadcastMessage({ type: 'audio', data: base64Audio });
      },
      onText: (text: string) => {
        log('gemini', `Text received: ${text.substring(0, 120)}`);
      },
      onInputTranscription: (text: string) => {
        beginTurn('input-transcription', text.substring(0, 120));
        log('gemini', `Input transcription: ${text.substring(0, 120)}`);
        broadcastMessage({ type: 'input-transcription', data: text });
      },
      onOutputTranscription: (text: string) => {
        log('gemini', `Output transcription: ${text.substring(0, 120)}`);
        broadcastMessage({ type: 'output-transcription', data: text });
      },
      onToolCall: async (toolCall: any) => {
        const toolNames = toolCall.functionCalls?.map((fc: any) => fc.name).join(', ') || 'unknown';
        log('gemini', `Tool call received: [${toolNames}]`);
        const results = await handleToolCalls(toolCall, codebaseTools, imageClient!);
        log('gemini', `Tool responses sent for: [${toolNames}]`);
        geminiClient?.sendToolResponse(results);
      },
      onInterrupted: () => {
        modelSpeaking = false;
        log('gemini', 'Model interrupted (barge-in) — flushing audio');
        finishTurn('interrupted');
        broadcastMessage({ type: 'interrupted' });
      },
      onTurnComplete: () => {
        modelSpeaking = false;
        log('gemini', 'Turn complete');
        finishTurn('turn-complete', { emitFallbackCodeReferences: true });
        broadcastMessage({ type: 'turn-complete' });
      },
      onError: (error: string) => {
        modelSpeaking = false;
        log('gemini', `Error: ${error}`);
        finishTurn('error', { emitFallbackCodeReferences: true, error });
        broadcastMessage({ type: 'error', data: error });
      },
      onConnected: () => {
        log('gemini', 'Connected to Gemini Live');
        broadcastMessage({ type: 'connected' });
      },
      onDisconnected: () => {
        modelSpeaking = false;
        log('gemini', 'Disconnected from Gemini Live');
        finishTurn('disconnected', { emitFallbackCodeReferences: true });
        broadcastMessage({ type: 'disconnected' });
      },
    });
    log('extension', 'GeminiLiveClient created');

    panel.webview.onDidReceiveMessage(
      async (message) => {
        log('webview', `Message received: type=${message.type}`, message.type === 'audio' ? { dataLength: message.data?.length } : undefined);
        switch (message.type) {
          case 'connect':
            await geminiClient?.connect();
            break;
          case 'disconnect':
            geminiClient?.disconnect();
            break;
          case 'audio':
            if (modelSpeaking && pauseMicWhileSpeaking) {
              // Drop mic audio while model is speaking to prevent feedback loop
            } else {
              geminiClient?.sendAudio(message.data);
            }
            break;
          case 'text':
            log('webview', `Text message from webview: ${message.data?.substring(0, 120)}`);
            restartTurn('text', message.data?.substring(0, 120));
            geminiClient?.sendText(message.data);
            break;
          case 'set-pause-mic':
            pauseMicWhileSpeaking = !!message.data;
            log('webview', `pauseMicWhileSpeaking set to ${pauseMicWhileSpeaking}`);
            audioServer?.broadcastMessage({ type: 'set-pause-mic', data: pauseMicWhileSpeaking });
            break;
          case 'set-mute-audio':
            muteAudio = !!message.data;
            log('webview', `muteAudio set to ${muteAudio}`);
            audioServer?.broadcastMessage({ type: 'set-mute-audio', data: muteAudio });
            break;
          case 'open-mic': {
            const port = audioServer?.getPort();
            log('webview', `open-mic requested, port=${port}`);
            if (port) {
              vscode.env.openExternal(vscode.Uri.parse(`http://127.0.0.1:${port}`));
            } else {
              log('webview', 'open-mic failed: audio server has no port yet');
              void vscode.window.showErrorMessage('Mindority Report: microphone page is not ready yet.');
            }
            break;
          }
          case 'webview-log':
            log(
              message.category || 'webview',
              message.message || 'Webview log event',
              message.data
            );
            break;
          case 'open-file': {
            const resolvedPath = resolveWorkspacePath(message.path);
            log('webview', `open-file: ${message.path} line=${message.line}`, {
              requestedPath: message.path,
              resolvedPath,
            });

            if (!fs.existsSync(resolvedPath)) {
              log('webview', 'open-file failed: file does not exist', {
                requestedPath: message.path,
                resolvedPath,
              });
              void vscode.window.showErrorMessage(`Mindority Report: Could not open ${message.path}`);
              break;
            }

            try {
              const uri = vscode.Uri.file(resolvedPath);
              const doc = await vscode.workspace.openTextDocument(uri);
              const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
              if (message.line) {
                const line = Math.max(0, message.line - 1);
                const endLine = message.endLine ? Math.max(0, message.endLine - 1) : line;
                const range = new vscode.Range(line, 0, endLine, 0);
                editor.selection = new vscode.Selection(range.start, range.end);
                editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
                const decoration = vscode.window.createTextEditorDecorationType({
                  backgroundColor: 'rgba(0, 212, 255, 0.15)',
                  border: '1px solid rgba(0, 212, 255, 0.4)',
                  isWholeLine: true,
                });
                editor.setDecorations(decoration, [range]);
                setTimeout(() => decoration.dispose(), 5000);
              }
            } catch (e: any) {
              log('webview', `open-file failed: ${e.message}`, {
                requestedPath: message.path,
                resolvedPath,
              });
              void vscode.window.showErrorMessage(`Mindority Report: Could not open ${message.path}`);
            }
            break;
          }
        }
      },
      undefined,
      context.subscriptions
    );

    let audioServerUrl: string | undefined;
    audioServer = new AudioServer((base64Pcm) => {
      if (modelSpeaking && pauseMicWhileSpeaking) {
        // Drop mic audio while model is speaking to prevent feedback loop
      } else {
        void geminiClient?.connect();
        geminiClient?.sendAudio(base64Pcm);
      }
    }, (msg) => {
      // Handle non-audio messages from browser clients
      switch (msg.type) {
        case 'text':
          log('audio-server', `Text message from browser: ${msg.data?.substring(0, 120)}`);
          restartTurn('text', msg.data?.substring(0, 120));
          void geminiClient?.connect();
          geminiClient?.sendText(msg.data);
          break;
        case 'set-pause-mic':
          pauseMicWhileSpeaking = !!msg.data;
          log('audio-server', `pauseMicWhileSpeaking set to ${pauseMicWhileSpeaking}`);
          panel?.webview.postMessage({ type: 'set-pause-mic', data: pauseMicWhileSpeaking });
          break;
        case 'set-mute-audio':
          muteAudio = !!msg.data;
          log('audio-server', `muteAudio set to ${muteAudio}`);
          panel?.webview.postMessage({ type: 'set-mute-audio', data: muteAudio });
          break;
        case 'open-file': {
          const resolvedPath = resolveWorkspacePath(msg.path);
          log('audio-server', `open-file from browser: ${msg.path} line=${msg.line}`);
          if (!fs.existsSync(resolvedPath)) {
            log('audio-server', 'open-file failed: file does not exist');
            break;
          }
          try {
            const uri = vscode.Uri.file(resolvedPath);
            void vscode.workspace.openTextDocument(uri).then(doc => {
              void vscode.window.showTextDocument(doc, vscode.ViewColumn.One).then(editor => {
                if (msg.line) {
                  const line = Math.max(0, msg.line - 1);
                  const endLine = msg.endLine ? Math.max(0, msg.endLine - 1) : line;
                  const range = new vscode.Range(line, 0, endLine, 0);
                  editor.selection = new vscode.Selection(range.start, range.end);
                  editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
                  const decoration = vscode.window.createTextEditorDecorationType({
                    backgroundColor: 'rgba(0, 212, 255, 0.15)',
                    border: '1px solid rgba(0, 212, 255, 0.4)',
                    isWholeLine: true,
                  });
                  editor.setDecorations(decoration, [range]);
                  setTimeout(() => decoration.dispose(), 5000);
                }
              });
            });
          } catch (e: any) {
            log('audio-server', `open-file failed: ${e.message}`);
          }
          break;
        }
      }
    });
    log('audio', 'Starting audio server');
    try {
      const port = await audioServer.start();
      log('audio', `Audio server started on port ${port}`);
      audioServerUrl = `http://127.0.0.1:${port}`;
    } catch (e: any) {
      log('audio', `Audio server failed to start: ${e.message}`);
      void vscode.window.showErrorMessage('Mindority Report: could not start local microphone page.');
    }

    // Encode webview JS as base64 data URI (Cursor blocks both inline scripts and vscode-resource loads)
    const scriptContent = getWebviewScript();
    validateWebviewScript(scriptContent);
    const scriptBase64 = Buffer.from(scriptContent, 'utf-8').toString('base64');
    const scriptUri = `data:text/javascript;base64,${scriptBase64}`;
    log('extension', `Webview script encoded as data URI (${scriptContent.length} bytes, ${scriptBase64.length} base64)`);

    panel.webview.html = getWebviewContent(panel.webview, context.extensionUri, audioServerUrl, scriptUri);
    void geminiClient.connect();
    log('gemini', 'Initial Gemini Live connection requested on panel open');

    panel.onDidDispose(
      () => {
        log('extension', 'Panel disposed, cleaning up');
        geminiClient?.disconnect();
        geminiClient = undefined;
        audioServer?.stop();
        audioServer = undefined;
        panel = undefined;
      },
      null,
      context.subscriptions
    );
  });

  context.subscriptions.push(openCmd);
  log('extension', 'Mindority Report extension activated');
}

function getApiKey(): string | undefined {
  // 1. VS Code setting
  const config = vscode.workspace.getConfiguration('mindorityReport');
  const configKey = config.get<string>('geminiApiKey');
  if (configKey) return configKey;

  // 2. Environment variable
  if (process.env.GOOGLE_GEMINI_API_KEY) return process.env.GOOGLE_GEMINI_API_KEY;

  // 3. .env file in extension directory or workspace
  const envPaths = [
    path.join(__dirname, '..', '.env'),
    ...(vscode.workspace.workspaceFolders?.map(f => path.join(f.uri.fsPath, '.env')) || []),
  ];
  for (const envPath of envPaths) {
    try {
      const content = fs.readFileSync(envPath, 'utf-8');
      const match = content.match(/^GOOGLE_GEMINI_API_KEY=(.+)$/m);
      if (match) {
        const raw = match[1].trim();
        return raw.replace(/^['"]|['"]$/g, '');
      }
    } catch {
      // file not found, continue
    }
  }

  return undefined;
}

function validateWebviewScript(scriptContent: string): void {
  try {
    new vm.Script(scriptContent);
  } catch (error: any) {
    const message = error?.message || 'unknown parse error';
    log('extension', `Generated webview script failed syntax validation: ${message}`);
    throw new Error(`Mindority Report: generated webview script is invalid (${message})`);
  }
}

async function handleToolCalls(
  toolCall: any,
  codebaseTools: CodebaseTools,
  imgClient: GeminiImageClient
): Promise<any[]> {
  const responses: any[] = [];

  for (const fc of toolCall.functionCalls) {
    trackToolCall(fc.name);
    log('tool', `Executing tool: ${fc.name}`, { id: fc.id, args: fc.args });
    let result: any;
    try {
      switch (fc.name) {
        case 'search_files':
          result = await codebaseTools.searchFiles(fc.args.pattern, fc.args.query);
          for (const file of result.files.slice(0, 3)) {
            addCodeReferenceCandidate({
              path: file.path,
              line: file.matches?.[0]?.line,
              description: fc.args.query
                ? `Search hit for "${fc.args.query}"`
                : 'Relevant file found while researching this answer',
              source: 'search_files',
            });
          }
          break;
        case 'read_file':
          result = await codebaseTools.readFile(fc.args.path, fc.args.startLine, fc.args.endLine);
          addCodeReferenceCandidate({
            path: result.path || fc.args.path,
            line: fc.args.startLine,
            endLine: fc.args.endLine,
            description: 'Relevant code inspected for this answer',
            source: 'read_file',
          });
          break;
        case 'list_files':
          result = await codebaseTools.listFiles(fc.args.directory, fc.args.pattern);
          break;
        case 'search_symbols':
          result = await codebaseTools.searchSymbols(fc.args.query);
          for (const symbol of result.symbols.slice(0, 3)) {
            addCodeReferenceCandidate({
              path: symbol.path,
              line: symbol.line,
              description: `Symbol match: ${symbol.name}`,
              source: 'search_symbols',
            });
          }
          break;
        case 'get_file_structure':
          result = await codebaseTools.getFileStructure(fc.args.path);
          break;
        case 'generate_infographic':
          result = await generateInfographic(imgClient, fc.args.prompt);
          trackVisualTool(fc.name);
          break;
        case 'show_mermaid_diagram':
          broadcastMessage({
            type: 'mermaid',
            data: fc.args.diagram,
            caption: fc.args.caption || '',
          });
          trackVisualTool(fc.name);
          result = { success: true, message: 'Diagram displayed to user' };
          break;
        case 'show_code_reference':
          broadcastMessage({
            type: 'code-reference',
            path: fc.args.path,
            line: fc.args.line,
            endLine: fc.args.endLine,
            description: fc.args.description,
          });
          noteExplicitCodeReference();
          trackVisualTool(fc.name);
          result = { success: true, message: 'Code reference shown to user' };
          break;
        case 'show_html_content':
          broadcastMessage({
            type: 'html-content',
            html: fc.args.html,
            caption: fc.args.caption || '',
          });
          trackVisualTool(fc.name);
          result = { success: true, message: 'HTML content displayed to user' };
          break;
        case 'show_markdown_content':
          broadcastMessage({
            type: 'markdown-content',
            markdown: fc.args.markdown,
            title: fc.args.title || '',
          });
          trackVisualTool(fc.name);
          result = { success: true, message: 'Markdown explainer displayed to user' };
          break;
        case 'show_code_block':
          broadcastMessage({
            type: 'code-block',
            code: fc.args.code,
            language: fc.args.language || 'typescript',
            filePath: fc.args.filePath,
            startLine: fc.args.startLine,
            caption: fc.args.caption || '',
          });
          if (fc.args.filePath) {
            addCodeReferenceCandidate({
              path: fc.args.filePath,
              line: fc.args.startLine,
              description: fc.args.caption || 'Relevant code shown in the walkthrough',
              source: 'show_code_block',
            });
          }
          trackVisualTool(fc.name);
          result = { success: true, message: 'Code block displayed to user' };
          break;
        case 'show_prompt':
          broadcastMessage({
            type: 'prompt-block',
            prompt: fc.args.prompt,
            targetAgent: fc.args.targetAgent || 'Coding Agent',
          });
          trackVisualTool(fc.name);
          result = { success: true, message: 'Prompt displayed to user with copy button' };
          break;
        default:
          log('tool', `Unknown tool called: ${fc.name}`);
          result = { error: `Unknown tool: ${fc.name}` };
      }
      log('tool', `Tool ${fc.name} completed successfully`, {
        resultKeys: result ? Object.keys(result) : null,
        resultBytes: Buffer.byteLength(JSON.stringify(result ?? null), 'utf8'),
      });
    } catch (e: any) {
      log('tool', `Tool ${fc.name} failed with error: ${e.message}`);
      result = { error: e.message };
    }

    responses.push({
      name: fc.name,
      id: fc.id,
      response: { result },
    });
  }

  return responses;
}

async function generateInfographic(
  imgClient: GeminiImageClient,
  prompt: string
): Promise<any> {
  try {
    const imageBase64 = await imgClient.generateImage(prompt);
    broadcastMessage({
      type: 'infographic',
      data: imageBase64,
      caption: prompt,
    });
    return { success: true, message: 'Infographic generated and displayed to user' };
  } catch (e: any) {
    return { error: e.message };
  }
}

export function deactivate() {
  log('extension', 'Mindority Report extension deactivating');
  geminiClient?.disconnect();
  audioServer?.stop();
  disposeLogger();
}
