# Mindority Report

Talk to your codebase. A conversational AI code explorer for VS Code (and forks like Cursor) that answers with **spoken explanations, Mermaid diagrams and clickable code links** — powered by Gemini Live.

Ask *"guide me through the WhatsApp integration"* and you get a short outline, an architecture diagram, three code cards that jump straight to the right lines, and a voice walking you through what you are looking at.

## Features

- **Sidebar view** — a radar icon in the activity bar, the same way Claude Code and Codex show up. Also opens as a full editor panel.
- **Voice in, voice out** — talk to it, hear the answer. Microphone works inside the panel, with a one-click browser fallback when the host blocks it.
- **Mermaid diagrams** — architecture, sequences and data flow, rendered from a bundled copy of Mermaid (works offline), expandable to full screen.
- **Clickable code references** — cards that open the file at the exact lines, with a highlight. If the model forgets to link the files it read, they are added automatically.
- **Guided tours** — markdown outline → diagram → code cards → snippet, narrated.
- **Prompt hand-off** — ask for a prompt for another coding agent and get a copy-ready block.
- **Editor integration** — right-click a selection or a file and ask about it; `Ctrl+Alt+M` focuses the view.
- **Generated infographics** — for the rare thing a diagram cannot express.

## Install

```bash
git clone https://github.com/fstandhartinger/mindority-report.git
cd mindority-report
npm install
npm run build
npm run package
code --install-extension mindority-report-0.2.0.vsix
```

For **Cursor**, replace `code` with `cursor` in the last step. Then reload the window
(`Ctrl+Shift+P` → *Developer: Reload Window*).

For development, open the folder and press `F5` to launch an Extension Development Host.

## Set up the API key

You need a Google Gemini API key — the free tier is enough to try it out.

1. Get one at [Google AI Studio](https://ai.google.dev/gemini-api/docs/api-key).
2. Run **Mindority Report: Set Gemini API Key** from the command palette.

The key is stored in your OS keychain via VS Code's secret storage, not in `settings.json`.
A key found in `GOOGLE_GEMINI_API_KEY` or in a workspace `.env` is picked up automatically,
and a key left over in the old `mindorityReport.geminiApiKey` setting is migrated on first use.

## Use it

- Click the **radar icon** in the activity bar (or press `Ctrl+Alt+M`).
- Type a question, or click the microphone and just talk.
- Click any code card to jump to that code; click a diagram to blow it up.
- Right-click a selection in the editor → **Ask Mindority about this Selection**.

If the panel cannot get microphone permission, use the ↗ button in its header (or
**Mindority Report: Open Microphone Page in Browser**) to open a local page that can.
Both surfaces share the same conversation.

### Commands

| Command | What it does |
| --- | --- |
| `Mindority Report: Focus Sidebar View` | Show the view (`Ctrl+Alt+M`) |
| `Mindority Report: Open Panel in Editor` | Open the full-width editor panel |
| `Mindority Report: New Session` | Clear the conversation and start fresh |
| `Mindority Report: Open Microphone Page in Browser` | Voice input via a local browser page |
| `Mindority Report: Reconnect` | Re-establish the Gemini Live session |
| `Mindority Report: Set Gemini API Key` | Store the key in the OS keychain |
| `Mindority Report: Show Logs` | Open the output channel |
| `Mindority Report: Ask about this Selection` / `this File` | Explain code from the editor or explorer |

### Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| `mindorityReport.model` | `gemini-3.1-flash-live-preview` | Live model |
| `mindorityReport.imageModel` | `gemini-3-pro-image` | Infographic model |
| `mindorityReport.voice` | `Kore` | Spoken voice |
| `mindorityReport.autoConnect` | `true` | Connect when the view opens |
| `mindorityReport.pauseMicWhileSpeaking` | `true` | Prevents the assistant hearing itself on speakers |
| `mindorityReport.idleDisconnectMinutes` | `10` | Close the session when idle (0 = never) |
| `mindorityReport.maxSearchResults` | `40` | Cap on files returned per search |
| `mindorityReport.verboseLogging` | `false` | Per-chunk protocol logging |

## How it works

```
                       ┌──────────────────────┐
  Sidebar view ───────▶│                      │◀──── WebSocket ─── Gemini Live
  Editor panel ───────▶│   MindoritySession   │
  Browser mic page ───▶│  (extension host)    │────▶ VS Code APIs (search, symbols, open file)
                       └──────────────────────┘
```

- `MindoritySession` owns the Gemini connection, the conversation history and every
  attached surface. Views are throwaway; the session outlives them and replays history,
  so switching activity bar tabs never loses the conversation.
- The panel, the sidebar view and the browser page all run **the same client**
  (`media/app.js`) — only the transport differs (`postMessage` vs WebSocket).
- The local microphone page is bound to `127.0.0.1` and guarded by a random token,
  so nothing else on the machine can attach to the session.
- Audio is 16 kHz PCM up, 24 kHz PCM down, played through a 24 kHz `AudioContext` with
  a scheduled buffer queue.

## Development

```bash
npm run watch      # rebuild on change
npm run check      # typecheck + build + activation check + smoke test
npm run serve      # run the client outside VS Code, in a browser
```

`npm run check` runs three things worth knowing about:

- **typecheck + build** — `media/app.js` is validated with `vm.Script` at build time,
  because it ships to the webview byte for byte and a syntax error there is otherwise
  an invisible "the panel does nothing" failure.
- **activation check** (`scripts/activation-check.mjs`) — loads the built bundle with a
  stubbed `vscode`, runs `activate()`, and asserts every declared command is registered,
  every menu entry points at a real command, and the activity bar container actually has
  a view (without one, the icon never appears).
- **smoke test** (`scripts/smoke.mjs`) — boots a real session outside VS Code and checks
  the served page, the token guard and the bundled Mermaid.

With `GOOGLE_GEMINI_API_KEY` set you can also do a full round-trip against the real API:

```bash
node scripts/smoke.mjs --build-only
MINDORITY_SMOKE_ASK="Explain this repo with a diagram" node tmp/smoke-harness.cjs
```

## Requirements

- VS Code 1.85+ (or Cursor / another VS Code fork)
- Node.js 20+
- A [Google Gemini API key](https://ai.google.dev/gemini-api/docs/api-key)

## License

MIT
