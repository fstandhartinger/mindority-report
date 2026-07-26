import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { log } from './logger';

const SECRET_KEY = 'mindorityReport.geminiApiKey';
const GET_KEY_URL = 'https://ai.google.dev/gemini-api/docs/api-key';

/**
 * Resolves the Gemini API key.
 *
 * Order: OS secret store → deprecated setting (migrated on sight) →
 * GOOGLE_GEMINI_API_KEY env var → .env in the workspace root.
 */
export class ApiKeyStore {
  private readonly context: vscode.ExtensionContext;
  private cached: string | undefined;

  constructor(context: vscode.ExtensionContext) {
    this.context = context;
  }

  async get(): Promise<string | undefined> {
    if (this.cached) return this.cached;

    const stored = await this.context.secrets.get(SECRET_KEY);
    if (stored) {
      this.cached = stored;
      return stored;
    }

    // One-time migration away from plaintext settings.json.
    const config = vscode.workspace.getConfiguration('mindorityReport');
    const fromSettings = config.get<string>('geminiApiKey');
    if (fromSettings) {
      log('auth', 'Migrating API key from settings into the OS secret store');
      await this.set(fromSettings);
      try {
        await config.update('geminiApiKey', undefined, vscode.ConfigurationTarget.Global);
      } catch (error: any) {
        log('auth', `Could not clear the deprecated setting: ${error.message}`);
      }
      return fromSettings;
    }

    const fromEnv = process.env.GOOGLE_GEMINI_API_KEY || process.env.GEMINI_API_KEY;
    if (fromEnv) {
      this.cached = fromEnv;
      return fromEnv;
    }

    const fromDotEnv = readDotEnvKey();
    if (fromDotEnv) {
      this.cached = fromDotEnv;
      return fromDotEnv;
    }

    return undefined;
  }

  async set(key: string): Promise<void> {
    this.cached = key;
    await this.context.secrets.store(SECRET_KEY, key);
  }

  async clear(): Promise<void> {
    this.cached = undefined;
    await this.context.secrets.delete(SECRET_KEY);
  }

  /**
   * Asks for a key, offering to open the Google AI Studio page first.
   * Returns the key, or undefined if the user backed out.
   */
  async promptForKey(reason?: string): Promise<string | undefined> {
    const GET = 'Get a free key';
    const ENTER = 'I have a key';
    const choice = await vscode.window.showInformationMessage(
      reason || 'Mindority Report needs a Google Gemini API key.',
      { modal: true, detail: 'The free tier is enough to try it out. The key is stored in your OS keychain, not in settings.json.' },
      GET,
      ENTER
    );

    if (!choice) return undefined;
    if (choice === GET) {
      await vscode.env.openExternal(vscode.Uri.parse(GET_KEY_URL));
    }

    const entered = await vscode.window.showInputBox({
      title: 'Mindority Report — Gemini API key',
      prompt: `Paste your Google Gemini API key (get one at ${GET_KEY_URL})`,
      placeHolder: 'AIza…',
      ignoreFocusOut: true,
      password: true,
      validateInput: (value) => {
        const trimmed = value.trim();
        if (!trimmed) return 'The key cannot be empty.';
        if (trimmed.length < 20) return 'That looks too short for a Gemini API key.';
        if (/\s/.test(trimmed)) return 'The key should not contain spaces.';
        return undefined;
      },
    });

    if (!entered) return undefined;
    const key = entered.trim();
    await this.set(key);
    log('auth', 'API key stored in the OS secret store');
    return key;
  }
}

function readDotEnvKey(): string | undefined {
  const candidates = (vscode.workspace.workspaceFolders || []).map((folder) =>
    path.join(folder.uri.fsPath, '.env')
  );
  for (const file of candidates) {
    try {
      const content = fs.readFileSync(file, 'utf-8');
      const match = content.match(/^\s*(?:GOOGLE_GEMINI_API_KEY|GEMINI_API_KEY)\s*=\s*(.+)$/m);
      if (match) {
        return match[1].trim().replace(/^['"]|['"]$/g, '');
      }
    } catch {
      /* no .env here */
    }
  }
  return undefined;
}
