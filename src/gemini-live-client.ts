import WebSocket from 'ws';
import { log } from './logger';

const MODEL = 'gemini-3.1-flash-live-preview';
const WS_BASE = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const SYSTEM_INSTRUCTION = `You are Mindority Report — a visual codebase explorer inside VS Code.

CRITICAL RULES:
- Your spoken responses must be SHORT: 1-2 plain sentences. No code, no technical jargon, no function names in speech.
- NEVER speak code, JSON, function calls, or variable names. Only speak natural human sentences.
- NEVER describe tool calls in speech. Just use the tools silently, then give a brief spoken summary.
- Use tools to research, then call show_mermaid_diagram or show_code_reference to display results.
- Prefer diagrams over text. Always visualize architecture, flows, and relationships when that helps comprehension.
- For answers grounded in repository code, surface 1-3 dedicated clickable code anchors with show_code_reference.
- If you read a file and it mattered to the answer, assume the user wants a clickable reference to it.
- A clickable code-block header is helpful, but it does NOT replace show_code_reference cards.

GUIDED TOURS:
- If the user asks to guide them through code, walk them through an implementation, or give them a tour, build a small audio-visual walkthrough.
- In a walkthrough, first show a short structured markdown explainer, then a diagram, then 2-4 dedicated code-reference cards, and optionally a focused code block.
- Your spoken summary should orient the user to what they are currently seeing, for example the diagram and the first important files.

TOOL USAGE:
- Call tools directly. Do NOT describe or narrate what tools you are calling.
- After tool results come back, speak ONE short summary sentence.
- Prefer search_files, list_files, search_symbols, and targeted read_file calls.
- Avoid get_file_structure on the workspace root for medium or large repos. Use it only for focused subdirectories.
- Do not finish a repo explanation with speech alone. Show a diagram, code reference, code block, prompt, or HTML view first.
- Use show_markdown_content for structured walkthrough notes, overviews, and short reading guides.

MERMAID SYNTAX:
- Always start with: flowchart TD, flowchart LR, sequenceDiagram, classDiagram, or erDiagram
- Node IDs must be simple alphanumeric (A, B, C or short words). No special characters in IDs.
- Use square brackets for labels: A[Label Text]
- Max 10-12 nodes. Keep it clean.
- Example: flowchart TD\\n  A[Gateway] --> B[WhatsApp]\\n  A --> C[Discord]

PROMPT GENERATION:
- When user wants to create a prompt for a coding agent, use show_prompt tool.
- Write well-structured markdown with context, requirements, and expected output.`;

const TOOLS = [
  {
    functionDeclarations: [
      {
        name: 'search_files',
        description: 'Search for files in the workspace by glob pattern and optionally search content with a text query',
        parameters: {
          type: 'object',
          properties: {
            pattern: {
              type: 'string',
              description: 'Glob pattern for file matching, e.g. "**/*.ts", "src/**/*.tsx"',
            },
            query: {
              type: 'string',
              description: 'Optional text to search for within matching files',
            },
          },
          required: ['pattern'],
        },
      },
      {
        name: 'read_file',
        description: 'Read the contents of a file at the given path, optionally a specific line range',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Absolute or workspace-relative file path' },
            startLine: { type: 'number', description: 'Starting line number (1-based)' },
            endLine: { type: 'number', description: 'Ending line number (1-based, inclusive)' },
          },
          required: ['path'],
        },
      },
      {
        name: 'list_files',
        description: 'List files and directories in a directory',
        parameters: {
          type: 'object',
          properties: {
            directory: { type: 'string', description: 'Directory path to list' },
            pattern: { type: 'string', description: 'Optional glob filter pattern' },
          },
          required: [],
        },
      },
      {
        name: 'search_symbols',
        description: 'Search for code symbols (functions, classes, interfaces, variables) across the workspace',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Symbol name or pattern to search for' },
          },
          required: ['query'],
        },
      },
      {
        name: 'get_file_structure',
        description: 'Get the directory tree structure of a path. Use sparingly and avoid the workspace root for medium or large repos.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Root path to get structure for' },
          },
          required: [],
        },
      },
      {
        name: 'show_mermaid_diagram',
        description: 'Display a Mermaid diagram to the user in the panel. Use this for architecture, data flow, class relationships, sequence diagrams, etc.',
        parameters: {
          type: 'object',
          properties: {
            diagram: {
              type: 'string',
              description: 'Complete Mermaid diagram code (e.g. "flowchart TD\\n  A[Start] --> B[End]")',
            },
            caption: {
              type: 'string',
              description: 'Brief caption describing the diagram',
            },
          },
          required: ['diagram'],
        },
      },
      {
        name: 'show_code_reference',
        description: 'Show a clickable code reference link that opens a file in VS Code with highlighted lines. Use this for important files you relied on in the answer.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File path' },
            line: { type: 'number', description: 'Start line number' },
            endLine: { type: 'number', description: 'End line number' },
            description: { type: 'string', description: 'Brief description of what this code does' },
          },
          required: ['path', 'description'],
        },
      },
      {
        name: 'generate_infographic',
        description: 'Generate a visual infographic image using AI image generation. Use for data visualizations, architectural overviews, concept maps, comparison charts, or any complex visual that cannot be represented as a Mermaid diagram.',
        parameters: {
          type: 'object',
          properties: {
            prompt: {
              type: 'string',
              description: 'Detailed prompt describing the infographic to generate. Be specific about layout, colors, data, and style.',
            },
          },
          required: ['prompt'],
        },
      },
      {
        name: 'show_html_content',
        description: 'Display custom HTML content in an iframe in the panel. Use for interactive charts, tables, UI previews, or any rich content.',
        parameters: {
          type: 'object',
          properties: {
            html: { type: 'string', description: 'Complete HTML content to display' },
            caption: { type: 'string', description: 'Brief caption' },
          },
          required: ['html'],
        },
      },
      {
        name: 'show_markdown_content',
        description: 'Display a structured markdown explainer block in the panel. Use this for walkthroughs, summaries, outlines, and guided tours of the codebase.',
        parameters: {
          type: 'object',
          properties: {
            markdown: { type: 'string', description: 'Markdown content for the explainer block' },
            title: { type: 'string', description: 'Optional short title for the block' },
          },
          required: ['markdown'],
        },
      },
      {
        name: 'show_code_block',
        description: 'Display a code snippet with syntax highlighting in the panel. Use when discussing specific code sections, and pair it with show_code_reference when navigation would help.',
        parameters: {
          type: 'object',
          properties: {
            code: { type: 'string', description: 'The code to display' },
            language: { type: 'string', description: 'Language for syntax highlighting (typescript, python, etc)' },
            filePath: { type: 'string', description: 'Optional source file path to show as header and make clickable' },
            startLine: { type: 'number', description: 'Optional start line number in the source file' },
            caption: { type: 'string', description: 'Brief caption' },
          },
          required: ['code', 'language'],
        },
      },
      {
        name: 'show_prompt',
        description: 'Display a generated prompt for a coding agent (Claude Code, Codex, etc) in a formatted block with a copy-to-clipboard button. Use when the user wants to create a prompt to hand off to another AI coding agent.',
        parameters: {
          type: 'object',
          properties: {
            prompt: { type: 'string', description: 'The complete prompt text in markdown format' },
            targetAgent: { type: 'string', description: 'Target agent name (e.g. "Claude Code", "OpenAI Codex")' },
          },
          required: ['prompt'],
        },
      },
    ],
  },
];

export interface GeminiLiveCallbacks {
  onAudio: (base64Audio: string) => void;
  onText: (text: string) => void;
  onInputTranscription: (text: string) => void;
  onOutputTranscription: (text: string) => void;
  onToolCall: (toolCall: any) => Promise<void>;
  onTurnComplete: () => void;
  onInterrupted: () => void;
  onError: (error: string) => void;
  onConnected: () => void;
  onDisconnected: () => void;
}

export class GeminiLiveClient {
  private ws: WebSocket | null = null;
  private apiKey: string;
  private callbacks: GeminiLiveCallbacks;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 3;
  private sessionReady = false;
  private pendingRealtimeInputs: Array<
    | { kind: 'audio'; data: string }
    | { kind: 'text'; data: string }
  > = [];
  private maxPendingRealtimeInputs = 160;
  private sessionReadyTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(apiKey: string, callbacks: GeminiLiveCallbacks) {
    this.apiKey = apiKey;
    this.callbacks = callbacks;
  }

  async connect(): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN || this.ws?.readyState === WebSocket.CONNECTING) {
      log('live-client', `Connect called but WebSocket is already ${this.ws.readyState === WebSocket.OPEN ? 'open' : 'connecting'}, skipping`);
      return;
    }

    this.sessionReady = false;
    log('live-client', `Connecting to Gemini Live (model: ${MODEL})`);
    const url = `${WS_BASE}?key=${this.apiKey}`;
    this.ws = new WebSocket(url);

    this.ws.on('open', () => {
      log('live-client', 'WebSocket connected');
      // Don't reset reconnectAttempts until setupComplete — a config rejection
      // closes the WS immediately after open, and resetting here causes an infinite loop.
      this.sendConfig();
      this.callbacks.onConnected();
    });

    this.ws.on('message', (data: WebSocket.Data) => {
      try {
        const message = JSON.parse(data.toString());
        this.handleMessage(message);
      } catch (e: any) {
        log('live-client', `Failed to parse incoming message: ${e.message}`);
        this.callbacks.onError(`Failed to parse message: ${e.message}`);
      }
    });

    this.ws.on('error', (error: Error) => {
      log('live-client', `WebSocket error: ${error.message}`);
      this.callbacks.onError(`WebSocket error: ${error.message}`);
    });

    this.ws.on('close', (code: number, reasonBuffer: Buffer) => {
      const reason = reasonBuffer?.toString('utf8') || '';
      this.sessionReady = false;
      log(
        'live-client',
        `WebSocket closed (code=${code}, reason=${reason || 'none'}, reconnect attempt ${this.reconnectAttempts}/${this.maxReconnectAttempts})`
      );
      this.callbacks.onDisconnected();
      if (this.reconnectAttempts < this.maxReconnectAttempts) {
        this.reconnectAttempts++;
        log('live-client', `Scheduling reconnect attempt ${this.reconnectAttempts} in ${2000 * this.reconnectAttempts}ms`);
        setTimeout(() => this.connect(), 2000 * this.reconnectAttempts);
      }
    });
  }

  private sendConfig(): void {
    log('live-client', `Sending setup config (model: models/${MODEL})`);
    const config = {
      setup: {
        model: `models/${MODEL}`,
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Kore' },
            },
          },
        },
        systemInstruction: {
          parts: [{ text: SYSTEM_INSTRUCTION }],
        },
        tools: TOOLS,
        realtimeInputConfig: {
          automaticActivityDetection: {
            disabled: false,
          },
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
      },
    };

    this.ws?.send(JSON.stringify(config));
    log('live-client', 'Setup config sent');

    // Safety net: if setupComplete never arrives, force session ready so audio isn't stuck in queue
    if (this.sessionReadyTimer) clearTimeout(this.sessionReadyTimer);
    this.sessionReadyTimer = setTimeout(() => {
      if (!this.sessionReady && this.ws?.readyState === WebSocket.OPEN) {
        log('live-client', 'WARNING: setupComplete not received after 10s — forcing session ready');
        this.sessionReady = true;
        this.flushPendingRealtimeInputs();
      }
    }, 10_000);
  }

  private handleMessage(message: any): void {
    const msgKeys = Object.keys(message);
    log('live-client', `Message received [${msgKeys.join(', ')}]`);

    // API-level error (not handled before — was silently swallowed)
    if (message.error) {
      const errMsg = message.error.message || JSON.stringify(message.error);
      log('live-client', `API error from Gemini: ${errMsg}`, message.error);
      this.callbacks.onError(`Gemini API error: ${errMsg}`);
      return;
    }

    // Setup complete acknowledgment
    if (message.setupComplete) {
      this.sessionReady = true;
      this.reconnectAttempts = 0;
      if (this.sessionReadyTimer) { clearTimeout(this.sessionReadyTimer); this.sessionReadyTimer = null; }
      log('live-client', 'Setup complete acknowledged by server');
      this.flushPendingRealtimeInputs();
      return;
    }

    // Tool call from model
    if (message.toolCall) {
      const toolNames = message.toolCall.functionCalls?.map((fc: any) => fc.name).join(', ') || 'unknown';
      log('live-client', `Tool call received from model: [${toolNames}]`);
      this.callbacks.onToolCall(message.toolCall);
      return;
    }

    // Server content (audio, text, transcriptions)
    if (message.serverContent) {
      const sc = message.serverContent;

      // Model turn with parts (audio/text)
      if (sc.modelTurn?.parts) {
        for (const part of sc.modelTurn.parts) {
          if (part.inlineData) {
            log('live-client', `Audio part received (${part.inlineData.data?.length || 0} chars)`);
            this.callbacks.onAudio(part.inlineData.data);
          }
          if (part.text) {
            log('live-client', `Text part received: ${part.text.substring(0, 120)}`);
            this.callbacks.onText(part.text);
          }
        }
      }

      // Input transcription (what user said)
      if (sc.inputTranscription?.text) {
        log('live-client', `Input transcription: ${sc.inputTranscription.text.substring(0, 120)}`);
        this.callbacks.onInputTranscription(sc.inputTranscription.text);
      }

      // Output transcription (what model said)
      if (sc.outputTranscription?.text) {
        log('live-client', `Output transcription: ${sc.outputTranscription.text.substring(0, 120)}`);
        this.callbacks.onOutputTranscription(sc.outputTranscription.text);
      }

      // Interrupted (user barged in while model was speaking)
      if (sc.interrupted) {
        log('live-client', 'Model interrupted by user (barge-in)');
        this.callbacks.onInterrupted();
      }

      // Turn complete
      if (sc.turnComplete) {
        log('live-client', 'Turn complete');
        this.callbacks.onTurnComplete();
      }

      return;
    }

    // Catch-all for unhandled message types
    log('live-client', `Unhandled message type [${msgKeys.join(', ')}]`, message);
  }

  private queueRealtimeInput(input: { kind: 'audio'; data: string } | { kind: 'text'; data: string }): void {
    if (this.pendingRealtimeInputs.length >= this.maxPendingRealtimeInputs) {
      this.pendingRealtimeInputs.shift();
      log('live-client', 'Dropped oldest pending realtime input because queue is full', {
        maxPendingRealtimeInputs: this.maxPendingRealtimeInputs,
      });
    }
    this.pendingRealtimeInputs.push(input);
  }

  private ensureConnectedForInput(kind: 'audio' | 'text'): void {
    if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
      log('live-client', `Opening Gemini Live connection on first ${kind} input`);
      void this.connect();
    }
  }

  private flushPendingRealtimeInputs(): void {
    if (!this.sessionReady || this.ws?.readyState !== WebSocket.OPEN || !this.pendingRealtimeInputs.length) {
      return;
    }

    const pending = this.pendingRealtimeInputs.splice(0, this.pendingRealtimeInputs.length);
    log('live-client', 'Flushing pending realtime inputs', {
      count: pending.length,
      audioCount: pending.filter((item) => item.kind === 'audio').length,
      textCount: pending.filter((item) => item.kind === 'text').length,
    });

    for (const item of pending) {
      if (item.kind === 'audio') {
        this.ws.send(JSON.stringify({
          realtimeInput: {
            audio: {
              data: item.data,
              mimeType: 'audio/pcm;rate=16000',
            },
          },
        }));
      } else {
        this.ws.send(JSON.stringify({
          realtimeInput: {
            text: item.data,
          },
        }));
      }
    }
  }

  sendAudio(base64Pcm: string): void {
    if (this.ws?.readyState !== WebSocket.OPEN || !this.sessionReady) {
      this.queueRealtimeInput({ kind: 'audio', data: base64Pcm });
      this.ensureConnectedForInput('audio');
      return;
    }

    this.ws.send(JSON.stringify({
      realtimeInput: {
        audio: {
          data: base64Pcm,
          mimeType: 'audio/pcm;rate=16000',
        },
      },
    }));
  }

  sendText(text: string): void {
    if (this.ws?.readyState !== WebSocket.OPEN || !this.sessionReady) {
      this.queueRealtimeInput({ kind: 'text', data: text });
      this.ensureConnectedForInput('text');
      return;
    }

    // Gemini 3.1 Flash Live uses realtimeInput for all input
    this.ws.send(JSON.stringify({
      realtimeInput: {
        text,
      },
    }));
  }

  sendToolResponse(responses: any[]): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;

    const responseNames = responses.map(r => r.name).join(', ');
    const payload = JSON.stringify({
      toolResponse: {
        functionResponses: responses,
      },
    });
    log('live-client', `Sending tool responses: [${responseNames}]`, {
      responseCount: responses.length,
      payloadBytes: Buffer.byteLength(payload, 'utf8'),
    });
    this.ws.send(payload);
  }

  disconnect(): void {
    log('live-client', 'Disconnect requested');
    this.reconnectAttempts = this.maxReconnectAttempts; // prevent reconnect
    this.sessionReady = false;
    this.pendingRealtimeInputs = [];
    if (this.sessionReadyTimer) { clearTimeout(this.sessionReadyTimer); this.sessionReadyTimer = null; }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
      log('live-client', 'WebSocket closed and nulled');
    }
  }

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }
}
