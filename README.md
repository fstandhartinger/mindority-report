# Mindority Report

A conversational AI codebase explorer for VS Code (and forks like Cursor) with voice interface, Mermaid diagrams, and visual code walkthroughs — powered by Gemini Live.

Talk to your codebase. Ask questions with your voice or text, and get answers with diagrams, code references, and spoken explanations.

## Features

- **Voice conversations** — speak to the AI via a browser-based microphone page; hear responses through audio playback
- **Mermaid diagrams** — architecture, data flow, and relationship diagrams generated on the fly
- **Code references** — clickable links that open files at specific lines in your editor
- **Code walkthroughs** — guided tours with markdown explainers, diagrams, and code blocks
- **Codebase search** — the AI searches your workspace files, symbols, and directory structure using VS Code APIs
- **Infographic generation** — AI-generated images for visual explanations
- **Text input** — type questions if you prefer not to use voice

## Getting Started

### 1. Get a Gemini API Key

You need a Google Gemini API key (free tier available):

1. Go to [Google AI Studio — API Keys](https://ai.google.dev/gemini-api/docs/api-key)
2. Click **Create API Key**
3. Copy the key

### 2. Install the Extension

#### Quick Install (one command)

```bash
git clone https://github.com/fstandhartinger/mindority-report.git && cd mindority-report && npm install && npm run build && npx @vscode/vsce package && code --install-extension mindority-report-0.1.0.vsix
```

For **Cursor**, replace `code` with `cursor` in the last step. Then reload the window (`Ctrl+Shift+P` > "Developer: Reload Window").

#### For Development

1. Open the `mindority-report` folder in VS Code/Cursor
2. Press `F5` to launch the Extension Development Host
3. The extension will be available in the new window

### 3. Configure the API Key

The first time you open the panel, you'll be prompted to enter your API key with a link to get one. The key is saved automatically so you only enter it once.

You can also configure it manually:

- **VS Code Settings**: search for "Mindority Report" > `Gemini Api Key`
- **Environment variable**: `export GOOGLE_GEMINI_API_KEY=your_key` in your shell profile
- **.env file**: `GOOGLE_GEMINI_API_KEY=your_key` in your workspace root

### 4. Open the Panel

- Click the **Mindority Report radar icon** in the Activity Bar (left sidebar), or
- Click the **microphone icon** in the editor title bar, or
- Open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) and run **Mindority Report: Open Panel**

### 5. Start Talking

Click the microphone button in the panel to open the browser-based audio capture page. Click the mic on that page to start recording. Your speech is transcribed and sent to Gemini Live, which responds with voice and visual elements in the panel.

You can also type questions in the text input at the bottom of the panel.

## How It Works

```
Browser Mic Page  ──WebSocket──>  Audio Server (localhost)
                                       │
                                       v
VS Code Webview Panel  <──────  Extension Host  ──WebSocket──>  Gemini Live API
   (chat UI, diagrams,          (orchestrator)
    audio playback)
```

1. Audio is captured in a browser page (for microphone access) and streamed via WebSocket to a local server in the extension
2. The extension forwards audio to Gemini Live API over WebSocket
3. Gemini responds with transcriptions, audio, tool calls (file search, code reading), and visual elements
4. The extension renders everything in a VS Code webview panel

## Requirements

- VS Code 1.85+ (or Cursor / any VS Code fork)
- Node.js 20+
- A [Google Gemini API key](https://ai.google.dev/gemini-api/docs/api-key)
- A browser with microphone access (for voice input)

## Tech Stack

- **Gemini 3.1 Flash Live** — real-time multimodal AI with audio I/O, tool calling, and transcription
- **VS Code Webview API** — rich panel UI with chat, diagrams, and audio playback
- **Mermaid.js** — diagram rendering
- **WebSocket** — real-time communication (browser ↔ extension ↔ Gemini)
- **esbuild** — fast TypeScript bundling

## License

MIT
