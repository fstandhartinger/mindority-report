import WebSocket from 'ws';
import { log, trace } from './logger';
import { TOOL_DECLARATIONS } from './tools';

const WS_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export const SYSTEM_INSTRUCTION = `You are Mindority Report — a visual codebase explorer living inside VS Code.

HOW YOU SPEAK
- Speech is SHORT: one or two plain sentences. Never speak code, file paths, JSON, function names or tool names.
- Never narrate what you are about to do or which tool you are calling. Call it, then summarise the result in one sentence.
- Speak like a colleague explaining something at a whiteboard, not like a terminal.

HOW YOU SHOW
- The panel is the real answer; speech is only the narration for it.
- Never end a repository explanation with speech alone. Always show something: a diagram, code references, a code block, a markdown explainer or a prompt.
- Prefer show_mermaid_diagram for architecture, flows and relationships.
- For anything grounded in repository code, surface 1-3 clickable anchors with show_code_reference. If you read a file and it shaped your answer, the user wants a link to it.
- A clickable code-block header is a nice extra, it does not replace show_code_reference cards.

GUIDED TOURS
- When the user asks to be walked through something, build a small audio-visual tour:
  1. show_markdown_content with a short structured outline
  2. show_mermaid_diagram of the flow
  3. two to four show_code_reference cards in the order the user should read them
  4. optionally one focused show_code_block
- Then speak one or two sentences orienting them to what they are looking at.

RESEARCH
- Use search_files, list_files, search_symbols and targeted read_file calls. Start narrow.
- Avoid get_file_structure on the workspace root of a medium or large repository; use it on a subdirectory.
- Do not guess file paths. Verify with a tool before you reference them.

MERMAID SYNTAX
- Start with one of: flowchart TD, flowchart LR, sequenceDiagram, classDiagram, erDiagram, stateDiagram-v2.
- Node ids must be short and alphanumeric. Put the human text in brackets: A[Gateway].
- Do not use parentheses, quotes, slashes or punctuation inside node ids.
- Keep it to 10-12 nodes. Several small diagrams beat one huge one.

PROMPTS
- When the user wants a prompt for a coding agent, use show_prompt with well-structured markdown: context, requirements, expected output.`;

export type LiveStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'error';

export interface GeminiLiveCallbacks {
  onAudio: (base64Audio: string) => void;
  onInputTranscription: (text: string) => void;
  onOutputTranscription: (text: string) => void;
  onToolCall: (toolCall: any) => Promise<void>;
  onTurnComplete: () => void;
  onInterrupted: () => void;
  onStatus: (status: LiveStatus, detail?: string) => void;
  onFatalError: (message: string) => void;
}

export interface GeminiLiveConfig {
  apiKey: string;
  model: string;
  voice: string;
  /** Extra context appended to the system instruction (workspace orientation). */
  contextPreamble?: string;
}

const MAX_QUEUED_INPUTS = 200;
const SETUP_TIMEOUT_MS = 15_000;
const MAX_BACKOFF_MS = 30_000;

/**
 * WebSocket client for the Gemini Live bidirectional API.
 *
 * Reliability rules this class enforces:
 *  - one connection attempt at a time
 *  - exponential backoff with jitter, and no reconnect loop on fatal errors
 *    (bad API key, unknown model) — those surface to the user instead
 *  - session resumption handles are stored so a dropped socket continues the
 *    same conversation rather than starting over
 *  - a sliding context window so long sessions do not die at the token limit
 *  - `goAway` triggers a pre-emptive reconnect before the server hangs up
 */
export class GeminiLiveClient {
  private ws: WebSocket | null = null;
  private config: GeminiLiveConfig;
  private readonly callbacks: GeminiLiveCallbacks;

  private status: LiveStatus = 'idle';
  private sessionReady = false;
  private intentionalClose = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private setupTimer: ReturnType<typeof setTimeout> | null = null;
  private resumptionHandle: string | undefined;
  private pending: Array<{ kind: 'audio' | 'text'; data: string }> = [];

  constructor(config: GeminiLiveConfig, callbacks: GeminiLiveCallbacks) {
    this.config = config;
    this.callbacks = callbacks;
  }

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN && this.sessionReady;
  }

  get currentStatus(): LiveStatus {
    return this.status;
  }

  updateConfig(config: Partial<GeminiLiveConfig>): void {
    const changedModel = config.model !== undefined && config.model !== this.config.model;
    const changedVoice = config.voice !== undefined && config.voice !== this.config.voice;
    const changedKey = config.apiKey !== undefined && config.apiKey !== this.config.apiKey;
    this.config = { ...this.config, ...config };
    if (changedModel || changedVoice || changedKey) {
      // A new model/voice/key needs a fresh session, not a resumed one.
      this.resumptionHandle = undefined;
      if (this.ws) this.restart('configuration changed');
    }
  }

  connect(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    if (!this.config.apiKey) {
      this.setStatus('error', 'no API key');
      this.callbacks.onFatalError('No Gemini API key is configured.');
      return;
    }

    this.clearTimer('reconnect');
    this.intentionalClose = false;
    this.sessionReady = false;
    this.setStatus(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    log('live', `Connecting (model=${this.config.model}, attempt=${this.reconnectAttempts + 1})`);

    let socket: WebSocket;
    try {
      socket = new WebSocket(`${WS_BASE}?key=${encodeURIComponent(this.config.apiKey)}`);
    } catch (error: any) {
      log('live', `Could not create WebSocket: ${error.message}`);
      this.scheduleReconnect(`socket error: ${error.message}`);
      return;
    }
    this.ws = socket;

    socket.on('open', () => {
      if (this.ws !== socket) return;
      log('live', 'WebSocket open — sending setup');
      this.sendSetup();
    });

    socket.on('message', (data: WebSocket.Data) => {
      if (this.ws !== socket) return;
      let message: any;
      try {
        message = JSON.parse(data.toString());
      } catch (error: any) {
        log('live', `Unparsable message from Gemini: ${error.message}`);
        return;
      }
      this.handleMessage(message);
    });

    socket.on('error', (error: Error) => {
      if (this.ws !== socket) return;
      log('live', `WebSocket error: ${error.message}`);
    });

    socket.on('close', (code: number, reasonBuffer: Buffer) => {
      if (this.ws !== socket) return;
      const reason = reasonBuffer?.toString('utf8') || '';
      this.ws = null;
      this.sessionReady = false;
      this.clearTimer('setup');
      log('live', `WebSocket closed`, { code, reason });

      if (this.intentionalClose) {
        this.setStatus('idle');
        return;
      }

      const fatal = describeFatalClose(code, reason);
      if (fatal) {
        this.setStatus('error', fatal.short);
        this.callbacks.onFatalError(fatal.message);
        return;
      }

      this.scheduleReconnect(reason || `closed with code ${code}`);
    });
  }

  /** Closes the socket and forgets the session. */
  disconnect(): void {
    this.intentionalClose = true;
    this.clearTimer('reconnect');
    this.clearTimer('setup');
    this.reconnectAttempts = 0;
    this.sessionReady = false;
    this.pending = [];
    if (this.ws) {
      try {
        this.ws.close(1000, 'client shutdown');
      } catch {
        /* already closing */
      }
      this.ws = null;
    }
    this.setStatus('idle');
  }

  /** Drops the current session and starts a brand new one. */
  reset(): void {
    this.resumptionHandle = undefined;
    this.pending = [];
    this.restart('new session');
  }

  /** Manual retry from the UI: clears the backoff and connects now. */
  retryNow(): void {
    this.reconnectAttempts = 0;
    this.clearTimer('reconnect');
    this.restart('manual reconnect');
  }

  private restart(reason: string): void {
    log('live', `Restarting session (${reason})`);
    const socket = this.ws;
    this.ws = null;
    this.sessionReady = false;
    if (socket) {
      try {
        socket.removeAllListeners();
        socket.close(1000, reason);
      } catch {
        /* ignore */
      }
    }
    this.intentionalClose = false;
    this.connect();
  }

  sendAudio(base64Pcm: string): void {
    if (!this.isConnected) {
      this.queue({ kind: 'audio', data: base64Pcm });
      this.connect();
      return;
    }
    this.raw({ realtimeInput: { audio: { data: base64Pcm, mimeType: 'audio/pcm;rate=16000' } } });
  }

  sendText(text: string): void {
    if (!this.isConnected) {
      this.queue({ kind: 'text', data: text });
      this.connect();
      return;
    }
    this.raw({ realtimeInput: { text } });
  }

  sendToolResponse(responses: any[]): void {
    if (!this.isConnected) {
      log('live', 'Dropping tool responses — session is not connected', {
        names: responses.map((r) => r.name),
      });
      return;
    }
    trace('live', 'Sending tool responses', { names: responses.map((r) => r.name) });
    this.raw({ toolResponse: { functionResponses: responses } });
  }

  // ---------------------------------------------------------------- internals

  private raw(payload: unknown): void {
    try {
      this.ws?.send(JSON.stringify(payload));
    } catch (error: any) {
      log('live', `Send failed: ${error.message}`);
    }
  }

  private queue(input: { kind: 'audio' | 'text'; data: string }): void {
    if (this.pending.length >= MAX_QUEUED_INPUTS) {
      // Drop the oldest audio first — stale audio is worse than no audio.
      const oldestAudio = this.pending.findIndex((item) => item.kind === 'audio');
      this.pending.splice(oldestAudio >= 0 ? oldestAudio : 0, 1);
    }
    this.pending.push(input);
  }

  private flushPending(): void {
    if (!this.pending.length || !this.isConnected) return;
    const items = this.pending.splice(0, this.pending.length);
    log('live', 'Flushing queued input', {
      audio: items.filter((i) => i.kind === 'audio').length,
      text: items.filter((i) => i.kind === 'text').length,
    });
    for (const item of items) {
      if (item.kind === 'audio') this.sendAudio(item.data);
      else this.sendText(item.data);
    }
  }

  private sendSetup(): void {
    const systemInstruction = this.config.contextPreamble
      ? `${SYSTEM_INSTRUCTION}\n\nCURRENT WORKSPACE\n${this.config.contextPreamble}`
      : SYSTEM_INSTRUCTION;

    this.raw({
      setup: {
        model: `models/${this.config.model}`,
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: this.config.voice } },
          },
        },
        systemInstruction: { parts: [{ text: systemInstruction }] },
        tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
        realtimeInputConfig: { automaticActivityDetection: { disabled: false } },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        // Lets a dropped connection continue the same conversation.
        sessionResumption: this.resumptionHandle ? { handle: this.resumptionHandle } : {},
        // Long sessions would otherwise die when the context window fills up.
        contextWindowCompression: { slidingWindow: {} },
      },
    });

    this.clearTimer('setup');
    this.setupTimer = setTimeout(() => {
      if (this.sessionReady) return;
      log('live', 'No setupComplete within timeout — restarting');
      this.scheduleReconnect('setup timed out');
      const socket = this.ws;
      this.ws = null;
      try {
        socket?.removeAllListeners();
        socket?.close();
      } catch {
        /* ignore */
      }
    }, SETUP_TIMEOUT_MS);
  }

  private handleMessage(message: any): void {
    if (message.error) {
      const text = message.error.message || JSON.stringify(message.error);
      log('live', `API error: ${text}`);
      this.setStatus('error', 'api error');
      this.callbacks.onFatalError(`Gemini API error: ${text}`);
      return;
    }

    if (message.setupComplete) {
      this.sessionReady = true;
      this.reconnectAttempts = 0;
      this.clearTimer('setup');
      log('live', 'Session ready');
      this.setStatus('connected');
      this.flushPending();
      return;
    }

    // These arrive as extra fields on otherwise normal messages — in
    // particular usageMetadata rides along with the message that carries
    // turnComplete, so none of them may short-circuit the handler.
    if (message.sessionResumptionUpdate?.resumable && message.sessionResumptionUpdate.newHandle) {
      this.resumptionHandle = message.sessionResumptionUpdate.newHandle;
      trace('live', 'Stored session resumption handle');
    }
    if (message.usageMetadata) {
      trace('live', 'Usage', message.usageMetadata);
    }
    if (message.toolCallCancellation) {
      trace('live', 'Tool call cancelled by server', message.toolCallCancellation);
    }

    if (message.goAway) {
      // The server is about to close this connection. Reconnect now so the
      // user never notices the seam.
      log('live', 'Server sent goAway — reconnecting pre-emptively', message.goAway);
      this.restart('server goAway');
      return;
    }

    if (message.toolCall) {
      void this.callbacks.onToolCall(message.toolCall);
      return;
    }

    if (message.serverContent) {
      const content = message.serverContent;

      if (content.interrupted) {
        this.callbacks.onInterrupted();
      }

      for (const part of content.modelTurn?.parts || []) {
        if (part.inlineData?.data) {
          this.callbacks.onAudio(part.inlineData.data);
        }
      }

      if (content.inputTranscription?.text) {
        this.callbacks.onInputTranscription(content.inputTranscription.text);
      }
      if (content.outputTranscription?.text) {
        this.callbacks.onOutputTranscription(content.outputTranscription.text);
      }
      if (content.turnComplete) {
        this.callbacks.onTurnComplete();
      }
      return;
    }

    if (!message.setupComplete && !message.usageMetadata && !message.sessionResumptionUpdate) {
      trace('live', `Unhandled message [${Object.keys(message).join(', ')}]`);
    }
  }

  private scheduleReconnect(reason: string): void {
    if (this.intentionalClose) return;
    this.clearTimer('reconnect');
    this.reconnectAttempts++;

    const base = Math.min(MAX_BACKOFF_MS, 1000 * Math.pow(1.8, this.reconnectAttempts - 1));
    const delay = Math.round(base * (0.75 + Math.random() * 0.5));
    this.setStatus('reconnecting', `retrying in ${Math.round(delay / 1000)}s`);
    log('live', `Reconnecting in ${delay}ms`, { attempt: this.reconnectAttempts, reason });

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private clearTimer(which: 'reconnect' | 'setup'): void {
    if (which === 'reconnect' && this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (which === 'setup' && this.setupTimer) {
      clearTimeout(this.setupTimer);
      this.setupTimer = null;
    }
  }

  private setStatus(status: LiveStatus, detail?: string): void {
    this.status = status;
    this.callbacks.onStatus(status, detail);
  }
}

/**
 * Distinguishes "retrying will never help" from "the network hiccupped".
 * Reconnecting forever on a bad API key just spams the user's quota.
 */
function describeFatalClose(code: number, reason: string): { short: string; message: string } | null {
  const text = reason.toLowerCase();

  if (code === 1008 || text.includes('api key') || text.includes('api_key') || text.includes('unauthenticated')) {
    return {
      short: 'invalid API key',
      message: 'Gemini rejected the API key. Run “Mindority Report: Set Gemini API Key” to enter a valid one.',
    };
  }
  if (text.includes('permission') || text.includes('403')) {
    return {
      short: 'access denied',
      message: `Gemini denied access to this model: ${reason}`,
    };
  }
  if (text.includes('not found') || text.includes('was not found') || text.includes('404')) {
    return {
      short: 'model not found',
      message: `The configured model does not exist or is not available for your key: ${reason}. Change “mindorityReport.model” in settings.`,
    };
  }
  if (text.includes('quota') || text.includes('resource_exhausted') || text.includes('429')) {
    return {
      short: 'quota exceeded',
      message: `Gemini reports the quota for this key is exhausted: ${reason}`,
    };
  }
  if (text.includes('invalid') && text.includes('setup')) {
    return {
      short: 'bad setup',
      message: `Gemini rejected the session configuration: ${reason}`,
    };
  }
  return null;
}
