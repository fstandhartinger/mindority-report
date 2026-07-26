/*
 * Boots a real MindoritySession outside VS Code (see scripts/vscode-stub.mjs)
 * and prints the microphone page URL, so the whole client + transport + Gemini
 * path can be driven from a browser in CI or by hand.
 *
 *   node scripts/smoke.mjs            # build + run + drive with Playwright
 *   node scripts/smoke.mjs --serve    # just keep the server up for manual use
 */
import * as path from 'path';
import * as vscode from 'vscode';
import { ApiKeyStore } from '../src/api-key';
import { MindoritySession, ClientSink } from '../src/session';

const apiKey = process.env.GOOGLE_GEMINI_API_KEY || process.env.GEMINI_API_KEY || '';

const secrets = new Map<string, string>();
if (apiKey) secrets.set('mindorityReport.geminiApiKey', apiKey);

const context = {
  extensionPath: path.resolve(__dirname, '..'),
  extensionUri: vscode.Uri.file(path.resolve(__dirname, '..')),
  subscriptions: [] as { dispose(): void }[],
  secrets: {
    get: async (key: string) => secrets.get(key),
    store: async (key: string, value: string) => void secrets.set(key, value),
    delete: async (key: string) => void secrets.delete(key),
  },
} as unknown as vscode.ExtensionContext;

async function main(): Promise<void> {
  const session = new MindoritySession(context, new ApiKeyStore(context));

  const received: any[] = [];
  const sink: ClientSink = {
    id: 'smoke',
    post: (message: any) => {
      received.push(message);
      if (message.type !== 'audio') {
        process.stdout.write(`[panel] ${message.type}\n`);
      }
    },
  };
  session.registerSink(sink);

  await session.ensureStarted();

  // Reach into the session the same way the extension does.
  const url = await (session as any).ensureAudioServer().then((server: any) => server?.getUrl());
  if (!url) {
    console.error('SMOKE FAIL: audio server did not start');
    process.exit(1);
  }

  console.log(`SMOKE_URL=${url}`);
  console.log('SMOKE_READY');

  const question = process.env.MINDORITY_SMOKE_ASK;
  if (question) {
    const summary = await runQuestion(session, received, question);
    console.log(`SMOKE_RESULT=${JSON.stringify(summary)}`);
    session.dispose();
    process.exit(0);
  }

  process.on('SIGINT', () => {
    session.dispose();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    session.dispose();
    process.exit(0);
  });
}

/** Asks one question and waits for the turn to finish, then reports what came back. */
async function runQuestion(
  session: MindoritySession,
  received: any[],
  question: string
): Promise<Record<string, unknown>> {
  const timeoutMs = Number(process.env.MINDORITY_SMOKE_TIMEOUT || 120000);
  const start = Date.now();

  const connected = await waitFor(() => received.some((m) => m.type === 'status' && m.status === 'connected'), 30000);
  if (!connected) {
    return { ok: false, reason: 'never reached the connected state' };
  }

  const before = received.length;
  await session.ask(question);
  await waitFor(() => received.slice(before).some((m) => m.type === 'turn-complete'), timeoutMs);

  const slice = received.slice(before);
  const counts: Record<string, number> = {};
  for (const message of slice) counts[message.type] = (counts[message.type] || 0) + 1;

  const transcript = slice
    .filter((m) => m.type === 'output-transcription')
    .map((m) => m.data)
    .join('');

  return {
    ok: !!counts['turn-complete'],
    elapsedMs: Date.now() - start,
    counts,
    transcript: transcript.slice(0, 400),
    audioChunks: counts['audio'] || 0,
    visuals: ['mermaid', 'code-reference', 'code-block', 'markdown-content', 'prompt-block', 'infographic', 'html-content']
      .filter((type) => counts[type])
      .map((type) => `${type}x${counts[type]}`),
  };
}

function waitFor(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const tick = () => {
      if (predicate()) return resolve(true);
      if (Date.now() > deadline) return resolve(false);
      setTimeout(tick, 200);
    };
    tick();
  });
}

void main().catch((error) => {
  console.error('SMOKE FAIL:', error);
  process.exit(1);
});
