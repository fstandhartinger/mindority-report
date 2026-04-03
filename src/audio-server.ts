import * as http from 'http';
import WebSocket, { WebSocketServer } from 'ws';
import { log } from './logger';

const AUDIO_PAGE_HTML = /*html*/ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Mindority Report</title>
  <style>
    :root {
      --bg: #09090b;
      --bg-elevated: #111113;
      --bg-surface: #18181b;
      --bg-hover: #1f1f23;
      --border: #27272a;
      --border-subtle: #1e1e21;
      --cyan: #22d3ee;
      --cyan-soft: rgba(34,211,238,0.08);
      --cyan-glow: rgba(34,211,238,0.25);
      --purple: #a78bfa;
      --purple-soft: rgba(167,139,250,0.1);
      --green: #34d399;
      --amber: #fbbf24;
      --red: #fb7185;
      --text: #fafafa;
      --text-2: #a1a1aa;
      --text-3: #52525b;
      --mono: 'Cascadia Code', 'Fira Code', 'JetBrains Mono', monospace;
      --sans: -apple-system, 'Segoe UI', system-ui, sans-serif;
      --ease: cubic-bezier(0.16, 1, 0.3, 1);
    }
    * { margin:0; padding:0; box-sizing:border-box; }

    body {
      font-family: var(--sans);
      background: var(--bg);
      color: var(--text);
      height: 100vh;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    /* ===== HEADER ===== */
    .hdr {
      height: 44px;
      padding: 0 16px;
      background: var(--bg-elevated);
      border-bottom: 1px solid var(--border-subtle);
      display: flex;
      align-items: center;
      gap: 10px;
      flex-shrink: 0;
      z-index: 100;
    }
    .hdr-orb {
      width: 8px; height: 8px; border-radius: 50%;
      background: var(--text-3);
      transition: all 0.4s;
    }
    .hdr-orb.on { background: var(--cyan); box-shadow: 0 0 8px var(--cyan-glow); }
    .hdr-title {
      font-size: 11px; font-weight: 600; letter-spacing: 1.5px;
      text-transform: uppercase; color: var(--text-2);
    }
    .hdr-wave {
      margin-left: auto;
      display: flex; align-items: center; gap: 2px; height: 20px;
      opacity: 0; transition: opacity 0.3s;
    }
    .hdr-wave.on { opacity: 1; }
    .hdr-wave i {
      display: block; width: 2px; border-radius: 1px;
      background: var(--cyan);
    }
    .hdr-wave i:nth-child(1) { height: 6px; animation: w 1.2s 0s ease-in-out infinite; }
    .hdr-wave i:nth-child(2) { height: 12px; animation: w 1.2s .15s ease-in-out infinite; }
    .hdr-wave i:nth-child(3) { height: 18px; animation: w 1.2s .3s ease-in-out infinite; }
    .hdr-wave i:nth-child(4) { height: 12px; animation: w 1.2s .45s ease-in-out infinite; }
    .hdr-wave i:nth-child(5) { height: 6px; animation: w 1.2s .6s ease-in-out infinite; }
    @keyframes w { 0%,100%{transform:scaleY(.3);opacity:.4} 50%{transform:scaleY(1);opacity:1} }

    /* ===== SCROLL AREA ===== */
    .feed {
      flex: 1;
      overflow-y: auto;
      overflow-x: hidden;
      padding: 20px 14px 100px;
      display: flex;
      flex-direction: column;
      gap: 16px;
      scroll-behavior: smooth;
      z-index: 1;
    }
    .feed::-webkit-scrollbar { width: 3px; }
    .feed::-webkit-scrollbar-thumb { background: var(--border); border-radius: 3px; }

    /* ===== CARDS ===== */
    .c {
      max-width: 100%;
      flex-shrink: 0;
      animation: pop .4s var(--ease) both;
    }
    @keyframes pop {
      from { opacity:0; transform:translateY(12px) scale(.98); }
      to { opacity:1; transform:translateY(0) scale(1); }
    }
    .c-tag {
      font-size: 9px; font-weight: 700; letter-spacing: 1.5px;
      text-transform: uppercase; margin-bottom: 5px;
      font-family: var(--mono);
    }
    /* User */
    .c.u { align-self: flex-end; max-width: 88%; }
    .c.u .c-tag { color: var(--purple); text-align: right; }
    .c.u .c-body {
      background: var(--purple-soft);
      border: 1px solid rgba(167,139,250,0.18);
      border-radius: 14px 14px 4px 14px;
      padding: 10px 14px; font-size: 13px; line-height: 1.6;
    }
    /* Assistant */
    .c.a .c-tag { color: var(--text-3); }
    .c.a .c-body {
      background: var(--bg-elevated);
      border: 1px solid var(--border-subtle);
      border-radius: 4px 14px 14px 14px;
      padding: 12px 16px; font-size: 13px; line-height: 1.7;
    }

    /* ===== DIAGRAM (expandable) ===== */
    .dia {
      width: 100%;
      flex-shrink: 0;
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      border-radius: 12px;
      overflow: hidden;
      cursor: pointer;
      transition: box-shadow 0.3s;
      animation: pop .5s var(--ease) both;
    }
    .dia:hover { box-shadow: 0 0 0 1px var(--cyan), 0 0 20px rgba(34,211,238,0.06); }
    .dia-inner {
      padding: 28px 18px;
      display: flex; justify-content: center; align-items: center;
      min-height: min(64vh, 520px);
    }
    .dia-inner .mermaid { width: 100%; }
    .dia-inner .mermaid svg { width: 100% !important; height: auto !important; max-height: min(60vh, 500px); min-height: 220px; }
    .dia-cap {
      padding: 8px 16px 10px;
      font-size: 11px; color: var(--text-3);
      border-top: 1px solid var(--border-subtle);
      display: flex; align-items: center; gap: 6px;
    }
    .dia-cap::before { content: ''; width: 4px; height: 4px; border-radius: 50%; background: var(--cyan); }
    .dia-expand-hint {
      margin-left: auto; font-size: 10px; color: var(--text-3); opacity: 0;
      transition: opacity 0.2s;
    }
    .dia:hover .dia-expand-hint { opacity: 1; }

    /* ===== FULLSCREEN OVERLAY ===== */
    .overlay {
      position: fixed; inset: 0;
      background: rgba(0,0,0,0.92);
      backdrop-filter: blur(8px);
      z-index: 1000;
      display: none;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 20px;
      cursor: pointer;
      animation: fade-in .25s ease;
    }
    .overlay.open { display: flex; }
    @keyframes fade-in { from{opacity:0} to{opacity:1} }
    .overlay-content {
      width: min(98vw, 1800px);
      max-width: 98vw;
      max-height: 90vh;
      min-height: 70vh;
      overflow: auto;
      cursor: default;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .overlay-content .mermaid { width: 100%; }
    .overlay-content .mermaid svg {
      width: min(96vw, 1700px) !important;
      height: auto !important;
      max-height: 88vh !important;
      max-width: none !important;
    }
    .overlay-close {
      position: absolute; top: 12px; right: 16px;
      background: var(--bg-surface); border: 1px solid var(--border);
      color: var(--text-2); border-radius: 8px;
      padding: 6px 14px; font-size: 11px; cursor: pointer;
      font-family: var(--mono);
    }
    .overlay-close:hover { background: var(--bg-hover); color: var(--text); }

    /* ===== CODE REF ===== */
    .cref {
      display: flex; align-items: center; gap: 10px;
      padding: 8px 12px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-subtle);
      border-left: 2px solid var(--cyan);
      border-radius: 3px 10px 10px 3px;
      cursor: pointer; transition: all .2s var(--ease);
      flex-shrink: 0;
      animation: slide-r .35s var(--ease) both;
    }
    @keyframes slide-r { from{opacity:0;transform:translateX(-12px)} to{opacity:1;transform:translateX(0)} }
    .cref:hover { background: var(--cyan-soft); border-color: var(--cyan); }
    .cref-icon { color: var(--cyan); flex-shrink: 0; opacity: 0.7; }
    .cref-main { min-width: 0; flex: 1; }
    .cref-path { font-family: var(--mono); font-size: 12px; color: var(--cyan); }
    .cref-line { font-family: var(--mono); font-size: 10px; color: var(--amber); margin-left: 4px; }
    .cref-desc { font-size: 11px; color: var(--text-3); margin-top: 1px; }
    .cref-open {
      margin-left: auto;
      font-size: 9px;
      text-transform: uppercase;
      letter-spacing: 1px;
      color: var(--cyan);
      opacity: 0.8;
      flex-shrink: 0;
    }
    .cref:nth-child(2) { animation-delay: .06s; }
    .cref:nth-child(3) { animation-delay: .12s; }

    /* ===== CODE BLOCK ===== */
    .cblock {
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
      flex-shrink: 0;
      animation: pop .4s var(--ease) both;
    }
    .cblock-hdr {
      display: flex; align-items: center; gap: 8px;
      padding: 6px 12px;
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border-subtle);
      font-family: var(--mono); font-size: 11px; color: var(--text-3);
      cursor: default;
    }
    .cblock-hdr:hover { color: var(--cyan); }
    .cblock-path { color: inherit; }
    .cblock-open {
      margin-left: auto;
      font-size: 9px;
      text-transform: uppercase;
      letter-spacing: 1px;
      color: var(--cyan);
      opacity: 0.85;
    }
    .cblock-lang {
      font-size: 9px; text-transform: uppercase; letter-spacing: 1px;
      color: var(--text-3); background: var(--bg); padding: 2px 6px; border-radius: 4px;
    }
    .cblock pre {
      padding: 12px 14px;
      font-family: var(--mono); font-size: 12px; line-height: 1.6;
      color: var(--text); overflow-x: auto;
      white-space: pre; tab-size: 2;
    }
    .cblock pre .ln { color: var(--text-3); user-select: none; display: inline-block; width: 3ch; text-align: right; margin-right: 12px; }

    /* ===== PROMPT BLOCK ===== */
    .pblock {
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
      flex-shrink: 0;
      animation: pop .4s var(--ease) both;
    }
    .pblock-hdr {
      display: flex; align-items: center; gap: 8px;
      padding: 8px 14px;
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border-subtle);
    }
    .pblock-badge {
      font-size: 9px; font-weight: 700; text-transform: uppercase;
      letter-spacing: 1px; color: var(--bg);
      background: var(--cyan); padding: 2px 8px; border-radius: 4px;
    }
    .pblock-target { font-size: 11px; color: var(--text-2); margin-left: 4px; }
    .pblock-copy {
      margin-left: auto;
      background: var(--bg); border: 1px solid var(--border);
      color: var(--text-2); border-radius: 6px;
      padding: 4px 10px; font-size: 10px; cursor: pointer;
      font-family: var(--mono); transition: all 0.2s;
    }
    .pblock-copy:hover { background: var(--cyan-soft); border-color: var(--cyan); color: var(--cyan); }
    .pblock-copy.copied { background: rgba(52,211,153,0.1); border-color: var(--green); color: var(--green); }
    .pblock-body {
      padding: 14px 16px;
      font-family: var(--mono); font-size: 12px; line-height: 1.7;
      color: var(--text); white-space: pre-wrap; word-break: break-word;
      min-height: 1px;
      overflow: auto;
      max-height: min(52vh, 520px);
    }

    /* ===== MARKDOWN EXPLAINER ===== */
    .mdoc {
      background: linear-gradient(180deg, rgba(34,211,238,0.06), rgba(17,17,19,0.96));
      border: 1px solid rgba(34,211,238,0.18);
      border-radius: 12px;
      overflow: hidden;
      flex-shrink: 0;
      animation: pop .4s var(--ease) both;
    }
    .mdoc-hdr {
      display: flex; align-items: center; gap: 8px;
      padding: 10px 14px;
      background: rgba(9,9,11,0.55);
      border-bottom: 1px solid rgba(34,211,238,0.1);
      font-family: var(--mono); font-size: 10px; letter-spacing: 1px;
      text-transform: uppercase; color: var(--cyan);
    }
    .mdoc-body {
      padding: 14px 16px 16px;
      font-size: 13px; line-height: 1.7; color: var(--text);
    }
    .mdoc-body h1, .mdoc-body h2, .mdoc-body h3 {
      margin: 0 0 8px; font-size: 13px; line-height: 1.4; color: var(--text);
    }
    .mdoc-body h1 { font-size: 14px; }
    .mdoc-body h2 { margin-top: 12px; color: var(--cyan); }
    .mdoc-body h3 { margin-top: 10px; color: var(--text-2); }
    .mdoc-body p { margin: 0 0 10px; }
    .mdoc-body ul, .mdoc-body ol { margin: 0 0 12px 18px; padding: 0; }
    .mdoc-body li { margin: 0 0 6px; }
    .mdoc-body code {
      font-family: var(--mono); font-size: 12px; color: var(--cyan);
      background: rgba(34,211,238,0.08); border: 1px solid rgba(34,211,238,0.15);
      border-radius: 4px; padding: 1px 5px;
    }

    /* ===== INFOGRAPHIC ===== */
    .infographic { width:100%; border-radius:10px; overflow:hidden; border:1px solid var(--border); flex-shrink:0; animation: pop .5s var(--ease) both; }
    .infographic img { width:100%; height:auto; display:block; }

    /* ===== HTML FRAME ===== */
    .hframe { width:100%; border-radius:10px; overflow:hidden; border:1px solid var(--border); flex-shrink:0; }
    .hframe iframe { width:100%; min-height:300px; border:none; background:#fff; }

    /* ===== THINKING ===== */
    .think {
      display:flex; align-items:center; gap:8px;
      padding:8px 14px; color:var(--text-3);
      font-size:11px; font-family:var(--mono); letter-spacing:.5px;
    }
    .think-spin {
      width:14px; height:14px;
      border:2px solid var(--border);
      border-top-color:var(--cyan);
      border-radius:50%;
      animation: spin .7s linear infinite;
    }
    @keyframes spin { to{transform:rotate(360deg)} }

    /* ===== INPUT ===== */
    .inp {
      padding: 8px 12px 10px;
      background: var(--bg-elevated);
      border-top: 1px solid var(--border-subtle);
      flex-shrink: 0;
      z-index: 100;
    }
    .inp-row { display:flex; gap:8px; align-items:flex-end; }
    .inp-text {
      flex:1;
      background: var(--bg-surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 9px 12px;
      color: var(--text); font-size: 13px; font-family: var(--sans);
      resize: none; min-height: 38px; max-height: 120px;
      outline: none; transition: border-color .2s;
    }
    .inp-text:focus { border-color: var(--cyan); }
    .inp-text::placeholder { color: var(--text-3); }
    .btn-mic {
      width:40px; height:40px;
      border-radius:50%;
      border:1.5px solid var(--border);
      background:transparent; color:var(--text-2);
      cursor:pointer; display:flex; align-items:center; justify-content:center;
      transition: all .2s; flex-shrink:0;
    }
    .btn-mic:hover { border-color:var(--cyan); color:var(--cyan); background:var(--cyan-soft); }
    .btn-mic.recording {
      border-color: var(--red);
      color: var(--red);
      background: rgba(251,113,133,0.12);
      box-shadow: 0 0 0 4px rgba(251,113,133,0.08);
    }
    .btn-mic svg { width:18px; height:18px; }
    .btn-send {
      width:38px; height:38px;
      border-radius:8px;
      border:1px solid var(--border);
      background:transparent; color:var(--text-2);
      cursor:pointer; display:flex; align-items:center; justify-content:center;
      transition: all .2s; flex-shrink:0;
    }
    .btn-send:hover { border-color:var(--cyan); color:var(--cyan); }
    .btn-send svg { width:16px; height:16px; }

    /* ===== AUDIO CONTROLS ===== */
    .audio-controls {
      display: flex; align-items: center; gap: 14px;
      padding: 4px 4px 6px;
      font-size: 11px; color: var(--text-3);
    }
    .audio-toggle {
      display: flex; align-items: center; gap: 6px; cursor: pointer;
      user-select: none; transition: color 0.2s;
    }
    .audio-toggle:hover { color: var(--text-2); }
    .audio-toggle input[type="checkbox"] {
      appearance: none; -webkit-appearance: none;
      width: 28px; height: 16px; border-radius: 8px;
      background: var(--bg-surface); border: 1px solid var(--border);
      position: relative; cursor: pointer; transition: all 0.2s;
      flex-shrink: 0;
    }
    .audio-toggle input[type="checkbox"]::after {
      content: ''; position: absolute; top: 2px; left: 2px;
      width: 10px; height: 10px; border-radius: 50%;
      background: var(--text-3); transition: all 0.2s;
    }
    .audio-toggle input[type="checkbox"]:checked {
      background: rgba(34,211,238,0.2); border-color: var(--cyan);
    }
    .audio-toggle input[type="checkbox"]:checked::after {
      left: 14px; background: var(--cyan);
    }
    .mute-btn {
      display: flex; align-items: center; gap: 4px;
      background: none; border: 1px solid var(--border); border-radius: 6px;
      color: var(--text-3); cursor: pointer; padding: 2px 8px;
      font-size: 11px; font-family: var(--sans); transition: all 0.2s;
    }
    .mute-btn:hover { border-color: var(--text-3); color: var(--text-2); }
    .mute-btn.muted { border-color: var(--red); color: var(--red); background: rgba(251,113,133,0.08); }
    .mute-btn svg { width: 14px; height: 14px; }

    .err { background:rgba(251,113,133,0.08); border:1px solid rgba(251,113,133,0.2); color:var(--red); padding:8px 12px; border-radius:8px; font-size:12px; }

    /* ===== MIC MODAL ===== */
    .modal-overlay {
      position: fixed; inset: 0;
      background: rgba(0,0,0,0.85);
      backdrop-filter: blur(12px);
      z-index: 2000;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      animation: fade-in .3s ease;
    }
    .modal-overlay.hidden { display: none; }
    .modal-card {
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      border-radius: 20px;
      padding: 40px 48px;
      text-align: center;
      max-width: 400px;
    }
    .modal-card h2 {
      font-size: 20px; color: var(--text); margin-bottom: 12px;
      font-weight: 600;
    }
    .modal-card p {
      font-size: 13px; color: var(--text-2); line-height: 1.6;
      margin-bottom: 24px;
    }
    .modal-mic-btn {
      width: 120px; height: 120px;
      border-radius: 50%;
      border: 3px solid var(--cyan);
      background: transparent;
      color: var(--cyan);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 48px;
      transition: all 0.3s;
      animation: mic-pulse 2s ease-in-out infinite;
    }
    .modal-mic-btn:hover {
      background: rgba(34, 211, 238, 0.1);
      box-shadow: 0 0 40px rgba(34, 211, 238, 0.4);
    }
    @keyframes mic-pulse {
      0%, 100% { box-shadow: 0 0 0 0 rgba(34, 211, 238, 0.4); }
      50% { box-shadow: 0 0 0 20px rgba(34, 211, 238, 0); }
    }
    .modal-hint {
      font-size: 11px; color: var(--text-3); margin-top: 16px;
    }
  </style>
</head>
<body>

  <div class="hdr">
    <div class="hdr-orb" id="orb"></div>
    <span class="hdr-title">Mindority Report</span>
    <div class="hdr-wave" id="wave"><i></i><i></i><i></i><i></i><i></i></div>
  </div>

  <div class="feed" id="feed">
    <div class="c a"><div class="c-body" style="color:var(--text-2);font-size:12px;">
      Ready. Ask about your codebase &mdash; I'll answer with diagrams and voice.
    </div></div>
  </div>

  <!-- Fullscreen diagram overlay -->
  <div class="overlay" id="overlay">
    <button class="overlay-close" id="overlayClose">ESC to close</button>
    <div class="overlay-content" id="overlayContent"></div>
  </div>

  <!-- Mic activation modal -->
  <div class="modal-overlay" id="micModal">
    <div class="modal-card">
      <h2>Start Speaking</h2>
      <p>Click the microphone to start a voice conversation about your codebase</p>
      <button class="modal-mic-btn" id="modalMicBtn">&#127908;</button>
      <p class="modal-hint">Your browser will ask for microphone permission</p>
    </div>
  </div>

  <div class="inp">
    <div class="audio-controls">
      <label class="audio-toggle" title="Recommended when using speakers instead of headphones">
        <input type="checkbox" id="pauseMicToggle" checked>
        <span>Pause mic while speaking</span>
      </label>
      <button class="mute-btn" id="muteBtn" title="Mute audio output">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" id="muteIcon">
          <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
          <path d="M15.54 8.46a5 5 0 0 1 0 7.07" id="mutePath1"/>
          <path d="M19.07 4.93a10 10 0 0 1 0 14.14" id="mutePath2"/>
        </svg>
        <span id="muteLabel">Mute</span>
      </button>
    </div>
    <div class="inp-row">
      <button class="btn-mic" id="mic" title="Toggle microphone">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/>
          <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
          <line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>
        </svg>
      </button>
      <textarea class="inp-text" id="txt" placeholder="Ask about your codebase..." rows="1"></textarea>
      <button class="btn-send" id="snd" title="Send">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 2L11 13"/><path d="M22 2L15 22 11 13 2 9 22 2"/></svg>
      </button>
    </div>
  </div>

  <script defer src="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"></script>
  <script>
  (function() {
    var wsUrl = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host;
    var ws = new WebSocket(wsUrl);

    var connected = false, pending = '', curBubble = null;
    var mermaidInitialized = false;
    var recording = false;
    var audioCtxCapture = null;
    var mediaStream = null;
    var processor = null;
    var localMuteAudio = false;
    var TARGET_SAMPLE_RATE = 16000;

    var $ = function(id) { return document.getElementById(id); };
    var feed = $('feed'), orb = $('orb'), wave = $('wave'),
        overlay = $('overlay'), overlayContent = $('overlayContent');

    // ===== RENDER HELPERS =====
    function esc(t) { var d = document.createElement('div'); d.textContent = t; return d.innerHTML; }
    function scroll() { requestAnimationFrame(function() { feed.scrollTop = feed.scrollHeight; }); }
    function renderInlineMarkdown(text) {
      return esc(text)
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/\`([^\`]+)\`/g, '<code>$1</code>');
    }
    function markdownToHtml(markdown) {
      var lines = (markdown || '').replace(/\r/g, '').split('\\n');
      var html = [];
      var paragraph = [];
      var listType = '';
      function flushParagraph() {
        if (!paragraph.length) return;
        html.push('<p>' + renderInlineMarkdown(paragraph.join(' ')) + '</p>');
        paragraph = [];
      }
      function closeList() {
        if (!listType) return;
        html.push('</' + listType + '>');
        listType = '';
      }
      for (var idx = 0; idx < lines.length; idx++) {
        var trimmed = lines[idx].trim();
        if (!trimmed) { flushParagraph(); closeList(); continue; }
        var heading = trimmed.match(/^(#{1,3})\\s+(.*)$/);
        if (heading) {
          flushParagraph(); closeList();
          var level = Math.min(3, heading[1].length);
          html.push('<h' + level + '>' + renderInlineMarkdown(heading[2]) + '</h' + level + '>');
          continue;
        }
        var ulItem = trimmed.match(/^[-*]\\s+(.*)$/);
        if (ulItem) {
          flushParagraph();
          if (listType !== 'ul') { closeList(); listType = 'ul'; html.push('<ul>'); }
          html.push('<li>' + renderInlineMarkdown(ulItem[1]) + '</li>');
          continue;
        }
        var olItem = trimmed.match(/^\\d+\\.\\s+(.*)$/);
        if (olItem) {
          flushParagraph();
          if (listType !== 'ol') { closeList(); listType = 'ol'; html.push('<ol>'); }
          html.push('<li>' + renderInlineMarkdown(olItem[1]) + '</li>');
          continue;
        }
        paragraph.push(trimmed);
      }
      flushParagraph(); closeList();
      return html.join('');
    }

    function getMermaidApi() { return globalThis.mermaid; }
    function ensureMermaidInitialized() {
      var api = getMermaidApi();
      if (!api || typeof api.initialize !== 'function') return false;
      if (mermaidInitialized) return true;
      api.initialize({
        startOnLoad: false, theme: 'dark',
        themeVariables: {
          darkMode: true, background: '#111113',
          primaryColor: '#18181b', primaryTextColor: '#fafafa',
          primaryBorderColor: '#22d3ee', lineColor: '#22d3ee',
          secondaryColor: '#7c3aed', tertiaryColor: '#34d399',
          fontFamily: '-apple-system,Segoe UI,sans-serif', fontSize: '13px',
        },
      });
      mermaidInitialized = true;
      return true;
    }

    if (!ensureMermaidInitialized()) {
      window.addEventListener('load', function() { ensureMermaidInitialized(); });
    }

    function wsSend(msg) {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    }

    function card(role, html) {
      var c = document.createElement('div');
      c.className = 'c ' + (role === 'user' ? 'u' : 'a');
      var tag = document.createElement('div');
      tag.className = 'c-tag';
      tag.textContent = role === 'user' ? 'YOU' : 'MR';
      var body = document.createElement('div');
      body.className = 'c-body';
      body.innerHTML = html;
      c.appendChild(tag);
      c.appendChild(body);
      feed.appendChild(c);
      scroll();
      return body;
    }

    function addDiagram(code, caption) {
      var dia = document.createElement('div');
      dia.className = 'dia';
      var inner = document.createElement('div');
      inner.className = 'dia-inner';
      var m = document.createElement('div');
      m.className = 'mermaid';
      m.textContent = code;
      inner.appendChild(m);
      dia.appendChild(inner);
      var cap = document.createElement('div');
      cap.className = 'dia-cap';
      cap.innerHTML = esc(caption || 'Diagram') + '<span class="dia-expand-hint">click to expand</span>';
      dia.appendChild(cap);
      dia.addEventListener('click', function() {
        overlayContent.innerHTML = '';
        var clone = document.createElement('div');
        clone.className = 'mermaid';
        overlayContent.appendChild(clone);
        overlay.classList.add('open');
        renderMermaid(clone, code);
      });
      feed.appendChild(dia);
      renderMermaid(m, code);
      scroll();
    }

    function addCodeRef(path, line, endLine, desc, auto) {
      var r = document.createElement('div');
      r.className = 'cref';
      r.onclick = function() { wsSend({ type: 'open-file', path: path, line: line, endLine: endLine }); };
      var ln = line ? (endLine ? ':' + line + '-' + endLine : ':' + line) : '';
      r.innerHTML = '<svg class="cref-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>'
        + '<div class="cref-main"><div><span class="cref-path">' + esc(path) + '</span><span class="cref-line">' + ln + '</span></div>'
        + '<div class="cref-desc">' + esc(desc) + '</div></div>'
        + '<span class="cref-open">open</span>';
      feed.appendChild(r);
      scroll();
    }

    function addCodeBlock(code, lang, filePath, startLine, caption) {
      var b = document.createElement('div');
      b.className = 'cblock';
      var hdr = '';
      if (filePath) {
        hdr = '<div class="cblock-hdr" data-path="' + esc(filePath) + '" data-line="' + (startLine || 1) + '">'
          + '<span class="cblock-path">' + esc(filePath) + (startLine ? ':' + startLine : '') + '</span>'
          + '<span class="cblock-open">open</span>'
          + '<span class="cblock-lang">' + esc(lang) + '</span></div>';
      } else {
        hdr = '<div class="cblock-hdr"><span class="cblock-lang">' + esc(lang) + '</span></div>';
      }
      var lines = code.split('\\n');
      var base = startLine || 1;
      var numbered = lines.map(function(l, i) { return '<span class="ln">' + (base + i) + '</span>' + esc(l); }).join('\\n');
      b.innerHTML = hdr + '<pre>' + numbered + '</pre>';
      var hdrEl = b.querySelector('.cblock-hdr');
      if (hdrEl && filePath) {
        hdrEl.style.cursor = 'pointer';
        hdrEl.onclick = function() { wsSend({ type: 'open-file', path: filePath, line: startLine || 1 }); };
      }
      feed.appendChild(b);
      scroll();
    }

    function addPromptBlock(prompt, target) {
      var p = document.createElement('div');
      p.className = 'pblock';
      var hdr = document.createElement('div');
      hdr.className = 'pblock-hdr';
      hdr.innerHTML = '<span class="pblock-badge">PROMPT</span><span class="pblock-target">for ' + esc(target) + '</span>';
      var copyBtn = document.createElement('button');
      copyBtn.className = 'pblock-copy';
      copyBtn.textContent = 'Copy';
      copyBtn.onclick = function(e) {
        e.stopPropagation();
        navigator.clipboard.writeText(prompt).then(function() {
          copyBtn.textContent = 'Copied!';
          copyBtn.classList.add('copied');
          setTimeout(function() { copyBtn.textContent = 'Copy'; copyBtn.classList.remove('copied'); }, 2000);
        });
      };
      hdr.appendChild(copyBtn);
      var body = document.createElement('div');
      body.className = 'pblock-body';
      body.textContent = prompt;
      p.appendChild(hdr);
      p.appendChild(body);
      feed.appendChild(p);
      scroll();
    }

    function addMarkdownContent(markdown, title) {
      var w = document.createElement('div');
      w.className = 'mdoc';
      var hdr = document.createElement('div');
      hdr.className = 'mdoc-hdr';
      hdr.textContent = title || 'Walkthrough';
      var body = document.createElement('div');
      body.className = 'mdoc-body';
      body.innerHTML = markdownToHtml(markdown);
      w.appendChild(hdr);
      w.appendChild(body);
      feed.appendChild(w);
      scroll();
    }

    function addInfographic(b64, cap) {
      var w = document.createElement('div');
      w.className = 'infographic';
      var img = document.createElement('img');
      img.src = 'data:image/png;base64,' + b64;
      w.appendChild(img);
      feed.appendChild(w);
      scroll();
    }

    function addHtml(html, cap) {
      var w = document.createElement('div');
      w.className = 'hframe';
      var f = document.createElement('iframe');
      f.src = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
      f.sandbox = 'allow-scripts';
      w.appendChild(f);
      feed.appendChild(w);
      scroll();
    }

    function showThink() {
      hideThink();
      var d = document.createElement('div');
      d.className = 'think'; d.id = 'think';
      d.innerHTML = '<div class="think-spin"></div>Researching\u2026';
      feed.appendChild(d); scroll();
    }
    function hideThink() { var e = $('think'); if (e) e.remove(); }

    // ===== MERMAID RENDERER =====
    function renderMermaid(el, code, attempt) {
      var tries = attempt || 0;
      var sanitized = code
        .replace(/\x60\x60\x60mermaid/g, '')
        .replace(/\x60\x60\x60/g, '')
        .replace(/\t/g, '  ')
        .trim();
      var validStarts = ['flowchart','graph','sequenceDiagram','classDiagram','stateDiagram','erDiagram','gantt','pie','journey','gitgraph','mindmap','timeline'];
      var firstWord = sanitized.split(/[\s\n]/)[0];
      if (!validStarts.some(function(s) { return firstWord.indexOf(s) === 0; })) {
        el.innerHTML = '<div style="padding:12px;color:var(--text-3);font-size:12px;font-family:var(--mono);">Could not render diagram (invalid syntax).<br><pre style="margin-top:8px;white-space:pre-wrap;color:var(--text-2);">' + esc(code) + '</pre></div>';
        return;
      }
      el.textContent = sanitized;
      try {
        var api = getMermaidApi();
        if (!ensureMermaidInitialized() || !api || typeof api.run !== 'function') {
          if (tries < 20) {
            el.innerHTML = '<div style="padding:12px;color:var(--text-3);font-size:12px;font-family:var(--mono);">Loading diagram renderer...</div>';
            setTimeout(function() {
              if (el.isConnected) renderMermaid(el, code, tries + 1);
            }, 250);
            return;
          }
          el.innerHTML = '<div style="padding:12px;color:var(--text-3);font-size:12px;font-family:var(--mono);">Diagram rendering library is unavailable right now.<br><pre style="margin-top:8px;white-space:pre-wrap;color:var(--text-2);">' + esc(sanitized) + '</pre></div>';
          return;
        }
        api.run({ nodes: [el] });
      } catch (e) {
        el.innerHTML = '<div style="padding:12px;color:var(--text-3);font-size:12px;font-family:var(--mono);">Diagram syntax error: ' + esc(e.message) + '<br><pre style="margin-top:8px;white-space:pre-wrap;color:var(--text-2);">' + esc(sanitized) + '</pre></div>';
      }
    }

    // ===== TRANSCRIPT HELPERS =====
    var _transcriptLeakMarkers = [
      'functioncalls', 'functionresponses',
      'search_files', 'read_file', 'list_files', 'search_symbols',
      'get_file_structure', 'show_mermaid_diagram', 'show_code_reference',
      'show_code_block', 'show_prompt', 'show_markdown_content',
      'show_html_content', 'generate_infographic',
      '"result"', '"response"', '\x60\x60\x60',
    ];
    function filterTranscript(text) {
      if (!text) return '';
      var lower = text.toLowerCase();
      for (var i = 0; i < _transcriptLeakMarkers.length; i++) {
        if (lower.indexOf(_transcriptLeakMarkers[i]) !== -1) return '';
      }
      var punctMatches = text.match(/[{}[\]<>]/g);
      if (punctMatches && punctMatches.length > 3) return '';
      if (/^\s*[{[]/.test(text) && /[}:\]]\s*$/.test(text)) return '';
      return text.replace(/\x60/g, '');
    }

    function mergeTranscript(previous, chunk) {
      if (!previous) return chunk.trimStart();
      if (!chunk) return previous;
      var overlapLimit = Math.min(previous.length, chunk.length, 80);
      for (var size = overlapLimit; size > 0; size--) {
        if (previous.slice(-size) === chunk.slice(0, size)) {
          return previous + chunk.slice(size);
        }
      }
      if (/^[\s,.;:!?)]/.test(chunk) || /[\s(\/\-]$/.test(previous)) {
        return previous + chunk;
      }
      return previous + ' ' + chunk.trimStart();
    }

    // ===== OVERLAY =====
    overlay.addEventListener('click', function(e) { if (e.target === overlay) overlay.classList.remove('open'); });
    $('overlayClose').addEventListener('click', function() { overlay.classList.remove('open'); });
    document.addEventListener('keydown', function(e) { if (e.key === 'Escape') overlay.classList.remove('open'); });

    // ===== AUDIO PLAYBACK =====
    var SOURCE_SAMPLE_RATE = 24000;
    var PLAYBACK_CHUNK_SAMPLES = 7680;
    var INITIAL_BUFFER_TIME = 0.16;
    var SCHEDULE_AHEAD_TIME = 0.3;
    var audioCtx = null;
    var audioInitPromise = null;
    var gainNode = null;
    var audioPlaying = false;
    var pendingAudioChunks = [];
    var scheduledAudioQueue = [];
    var activeSources = new Set();
    var scheduledTime = 0;
    var scheduleTimer = null;
    var queuePollTimer = null;
    var audioFlushGeneration = 0;

    function setWavePlaying(value) {
      if (audioPlaying === value) return;
      audioPlaying = value;
      wave.classList.toggle('on', value);
    }

    function decodePcm16(base64) {
      var raw = atob(base64);
      if (raw.length < 2) return null;
      var len = raw.length & ~1;
      var bytes = new Uint8Array(len);
      for (var i = 0; i < len; i++) bytes[i] = raw.charCodeAt(i);
      var view = new DataView(bytes.buffer);
      var samples = new Float32Array(len / 2);
      for (var i = 0; i < samples.length; i++) {
        samples[i] = view.getInt16(i * 2, true) / 32768;
      }
      return samples;
    }

    function createAudioBuffer(audioData) {
      var buffer = audioCtx.createBuffer(1, audioData.length, SOURCE_SAMPLE_RATE);
      buffer.getChannelData(0).set(audioData);
      return buffer;
    }

    function splitIntoPlaybackChunks(samples) {
      var offset = 0;
      while (offset < samples.length) {
        var chunkSize = Math.min(PLAYBACK_CHUNK_SAMPLES, samples.length - offset);
        scheduledAudioQueue.push(samples.slice(offset, offset + chunkSize));
        offset += chunkSize;
      }
    }

    function handleSourceEnded(source, generation) {
      activeSources.delete(source);
      if (generation !== audioFlushGeneration) return;
      if (!scheduledAudioQueue.length && !activeSources.size) {
        setWavePlaying(false);
      }
    }

    function clearScheduleTimer() {
      if (scheduleTimer) { clearTimeout(scheduleTimer); scheduleTimer = null; }
    }
    function stopQueuePolling() {
      if (queuePollTimer) { clearInterval(queuePollTimer); queuePollTimer = null; }
    }

    function scheduleNextBuffers() {
      if (!audioCtx || !gainNode) return;
      clearScheduleTimer();
      stopQueuePolling();
      var scheduledAny = false;
      while (scheduledAudioQueue.length > 0 && scheduledTime < audioCtx.currentTime + SCHEDULE_AHEAD_TIME) {
        var audioData = scheduledAudioQueue.shift();
        var audioBuffer = createAudioBuffer(audioData);
        var source = audioCtx.createBufferSource();
        var generation = audioFlushGeneration;
        source.buffer = audioBuffer;
        source.connect(gainNode);
        source.onended = (function(s, g) { return function() { handleSourceEnded(s, g); }; })(source, generation);
        var startTime = Math.max(scheduledTime, audioCtx.currentTime);
        source.start(startTime);
        activeSources.add(source);
        scheduledTime = startTime + audioBuffer.duration;
        scheduledAny = true;
      }
      if (scheduledAny) setWavePlaying(true);
      if (scheduledAudioQueue.length > 0) {
        var delayMs = Math.max(20, Math.round((scheduledTime - audioCtx.currentTime) * 1000) - 60);
        scheduleTimer = setTimeout(function() { scheduleNextBuffers(); }, delayMs);
        return;
      }
      if (activeSources.size > 0 && !queuePollTimer) {
        queuePollTimer = setInterval(function() {
          if (scheduledAudioQueue.length > 0) { scheduleNextBuffers(); return; }
          if (!activeSources.size) stopQueuePolling();
        }, 80);
      }
    }

    function queueAudioSamples(samples) {
      if (!audioCtx || !gainNode) { pendingAudioChunks.push(samples); return; }
      var wasIdle = scheduledAudioQueue.length === 0 && activeSources.size === 0;
      splitIntoPlaybackChunks(samples);
      if (wasIdle) scheduledTime = audioCtx.currentTime + INITIAL_BUFFER_TIME;
      scheduleNextBuffers();
    }

    function drainPendingAudioChunks() {
      while (pendingAudioChunks.length) {
        var samples = pendingAudioChunks.shift();
        if (samples) queueAudioSamples(samples);
      }
    }

    function ensureAudio() {
      if (audioInitPromise) return audioInitPromise;
      audioInitPromise = new Promise(function(resolve) {
        audioCtx = new AudioContext({ latencyHint: 'playback' });
        gainNode = audioCtx.createGain();
        gainNode.connect(audioCtx.destination);
        if (audioCtx.state === 'suspended') {
          audioCtx.resume().then(function() { drainPendingAudioChunks(); resolve(); });
        } else {
          drainPendingAudioChunks();
          resolve();
        }
      });
      return audioInitPromise;
    }

    function flushAudio() {
      audioFlushGeneration++;
      clearScheduleTimer();
      stopQueuePolling();
      pendingAudioChunks.length = 0;
      scheduledAudioQueue.length = 0;
      scheduledTime = audioCtx ? audioCtx.currentTime : 0;
      activeSources.forEach(function(source) {
        try { source.onended = null; source.stop(); } catch(e) {}
      });
      activeSources.clear();
      if (gainNode && audioCtx) {
        try { gainNode.disconnect(); } catch(e) {}
        gainNode = audioCtx.createGain();
        gainNode.gain.setValueAtTime(1, audioCtx.currentTime);
        gainNode.connect(audioCtx.destination);
      }
      setWavePlaying(false);
    }

    function feedAudio(base64) {
      if (localMuteAudio) return;
      var samples = decodePcm16(base64);
      if (!samples || !samples.length) return;
      var generation = audioFlushGeneration;
      if (!audioInitPromise) {
        ensureAudio().then(function() {
          if (generation !== audioFlushGeneration) return;
          queueAudioSamples(samples);
        });
      } else {
        queueAudioSamples(samples);
        if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
      }
    }

    document.addEventListener('click', function() {
      ensureAudio().then(function() {
        if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
      });
    });

    // ===== MIC CAPTURE =====
    function downsampleBuffer(buffer, inputRate, outputRate) {
      if (outputRate >= inputRate) return buffer;
      var sampleRateRatio = inputRate / outputRate;
      var newLength = Math.round(buffer.length / sampleRateRatio);
      var result = new Float32Array(newLength);
      var offsetResult = 0;
      var offsetBuffer = 0;
      while (offsetResult < result.length) {
        var nextOffsetBuffer = Math.round((offsetResult + 1) * sampleRateRatio);
        var accum = 0;
        var count = 0;
        for (var i = offsetBuffer; i < nextOffsetBuffer && i < buffer.length; i++) {
          accum += buffer[i];
          count++;
        }
        result[offsetResult] = count > 0 ? accum / count : 0;
        offsetResult++;
        offsetBuffer = nextOffsetBuffer;
      }
      return result;
    }

    function startRecording() {
      if (recording) return;
      navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
      }).then(function(stream) {
        mediaStream = stream;
        audioCtxCapture = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
        var source = audioCtxCapture.createMediaStreamSource(stream);
        processor = audioCtxCapture.createScriptProcessor(2048, 1, 1);
        processor.onaudioprocess = function(e) {
          if (!recording || ws.readyState !== WebSocket.OPEN) return;
          var sourceRate = e.inputBuffer.sampleRate || audioCtxCapture.sampleRate || TARGET_SAMPLE_RATE;
          var input = e.inputBuffer.getChannelData(0);
          var float32 = sourceRate === TARGET_SAMPLE_RATE ? input : downsampleBuffer(input, sourceRate, TARGET_SAMPLE_RATE);
          var int16 = new Int16Array(float32.length);
          for (var i = 0; i < float32.length; i++) {
            var s = Math.max(-1, Math.min(1, float32[i]));
            int16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
          }
          var uint8 = new Uint8Array(int16.buffer);
          var binary = '';
          for (var i = 0; i < uint8.length; i++) binary += String.fromCharCode(uint8[i]);
          wsSend({ type: 'audio', data: btoa(binary) });
        };
        var muteNode = audioCtxCapture.createGain();
        muteNode.gain.value = 0;
        source.connect(processor);
        processor.connect(muteNode);
        muteNode.connect(audioCtxCapture.destination);
        recording = true;
        $('mic').classList.add('recording');
      }).catch(function(err) {
        card('a', '<div class="err">Could not access microphone: ' + esc(err.message) + '</div>');
      });
    }

    function stopRecording() {
      recording = false;
      $('mic').classList.remove('recording');
      if (mediaStream) { mediaStream.getTracks().forEach(function(t) { t.stop(); }); mediaStream = null; }
      if (processor) { processor.disconnect(); processor = null; }
      if (audioCtxCapture) { audioCtxCapture.close(); audioCtxCapture = null; }
    }

    // ===== AUDIO CONTROL TOGGLES =====
    $('pauseMicToggle').addEventListener('change', function() {
      wsSend({ type: 'set-pause-mic', data: this.checked });
    });
    $('muteBtn').addEventListener('click', function() {
      var muted = !this.classList.contains('muted');
      localMuteAudio = muted;
      this.classList.toggle('muted', muted);
      $('muteLabel').textContent = muted ? 'Unmute' : 'Mute';
      if (muted) {
        $('mutePath1').style.display = 'none';
        $('mutePath2').style.display = 'none';
        flushAudio();
      } else {
        $('mutePath1').style.display = '';
        $('mutePath2').style.display = '';
      }
      wsSend({ type: 'set-mute-audio', data: muted });
    });

    // ===== MIC BUTTON & MODAL =====
    $('mic').addEventListener('click', function() {
      ensureAudio();
      if (recording) { stopRecording(); } else { startRecording(); }
    });

    $('modalMicBtn').addEventListener('click', function() {
      $('micModal').classList.add('hidden');
      ensureAudio();
      startRecording();
    });

    // ===== TEXT INPUT =====
    $('txt').addEventListener('keydown', function(e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
    });
    $('txt').addEventListener('input', function() {
      var t = $('txt'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 120) + 'px';
    });
    $('snd').addEventListener('click', send);

    function send() {
      var t = $('txt'), v = t.value.trim();
      if (!v) return;
      ensureAudio();
      if (!connected) { card('a', '<div class="err">Not connected to extension.</div>'); return; }
      card('user', esc(v));
      showThink();
      wsSend({ type: 'text', data: v });
      t.value = ''; t.style.height = 'auto';
    }

    // ===== WEBSOCKET MESSAGE HANDLER =====
    ws.onopen = function() {
      connected = true;
      orb.classList.add('on');
    };
    ws.onclose = function() {
      connected = false;
      orb.classList.remove('on');
      hideThink();
      flushAudio();
      stopRecording();
    };
    ws.onerror = function() {
      connected = false;
      orb.classList.remove('on');
    };
    ws.onmessage = function(event) {
      var m;
      try { m = JSON.parse(event.data); } catch(e) { return; }
      switch (m.type) {
        case 'connected': connected = true; orb.classList.add('on'); break;
        case 'disconnected':
          connected = false; orb.classList.remove('on');
          hideThink(); flushAudio(); stopRecording();
          if (!pending && !curBubble) {
            card('a', '<div class="err">Connection to Gemini Live dropped. The panel will reconnect automatically.</div>');
          }
          break;
        case 'audio': feedAudio(m.data); break;
        case 'input-transcription':
          if (m.data && m.data.trim()) { card('user', esc(m.data)); showThink(); }
          break;
        case 'output-transcription': {
          hideThink();
          var clean = filterTranscript(m.data);
          if (clean && clean.trim()) {
            pending = mergeTranscript(pending, clean);
            if (!curBubble) { curBubble = card('a', esc(pending)); }
            else { curBubble.innerHTML = esc(pending); }
          }
          scroll();
          break;
        }
        case 'mermaid': hideThink(); addDiagram(m.data, m.caption); break;
        case 'code-reference': hideThink(); addCodeRef(m.path, m.line, m.endLine, m.description, m.auto); break;
        case 'code-block': hideThink(); addCodeBlock(m.code, m.language, m.filePath, m.startLine, m.caption); break;
        case 'prompt-block': hideThink(); addPromptBlock(m.prompt, m.targetAgent); break;
        case 'markdown-content': hideThink(); addMarkdownContent(m.markdown, m.title); break;
        case 'infographic': hideThink(); addInfographic(m.data, m.caption); break;
        case 'html-content': hideThink(); addHtml(m.html, m.caption); break;
        case 'interrupted':
          flushAudio();
          curBubble = null; pending = '';
          break;
        case 'turn-complete':
          hideThink();
          curBubble = null; pending = '';
          break;
        case 'error':
          hideThink(); flushAudio(); stopRecording();
          card('a', '<div class="err">' + esc(m.data) + '</div>');
          break;
        case 'set-pause-mic':
          if ($('pauseMicToggle')) $('pauseMicToggle').checked = !!m.data;
          break;
        case 'set-mute-audio': {
          var btn = $('muteBtn');
          if (btn) {
            localMuteAudio = !!m.data;
            btn.classList.toggle('muted', !!m.data);
            $('muteLabel').textContent = m.data ? 'Unmute' : 'Mute';
            if (m.data) {
              $('mutePath1').style.display = 'none';
              $('mutePath2').style.display = 'none';
              flushAudio();
            } else {
              $('mutePath1').style.display = '';
              $('mutePath2').style.display = '';
            }
          }
          break;
        }
      }
    };
  })();
  </script>
</body>
</html>`;

export class AudioServer {
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private port = 0;
  private onAudio: (base64Pcm: string) => void;
  private onMessage: ((msg: any) => void) | undefined;
  private clients: Set<WebSocket> = new Set();

  constructor(onAudio: (base64Pcm: string) => void, onMessage?: (msg: any) => void) {
    this.onAudio = onAudio;
    this.onMessage = onMessage;
  }

  async start(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => {
        log('audio-server', `HTTP ${req.method || 'GET'} ${req.url || '/'}`);
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(AUDIO_PAGE_HTML);
      });

      this.wss = new WebSocketServer({ server: this.server });
      this.wss.on('connection', (ws) => {
        log('audio-server', 'Browser client connected via WebSocket');
        this.clients.add(ws);
        let audioMessages = 0;
        ws.on('message', (data) => {
          try {
            const msg = JSON.parse(data.toString());
            if (msg.type === 'audio') {
              audioMessages++;
              if (audioMessages === 1 || audioMessages % 30 === 0) {
                log('audio-server', `Audio chunk received from browser (#${audioMessages})`, {
                  dataLength: msg.data?.length || 0,
                });
              }
              this.onAudio(msg.data);
            } else if (this.onMessage) {
              this.onMessage(msg);
            }
          } catch (e: any) {
            log('audio-server', `Failed to parse browser message: ${e.message}`);
          }
        });
        ws.on('close', () => {
          this.clients.delete(ws);
          log('audio-server', 'Browser client WebSocket closed', {
            audioMessages,
          });
        });
        ws.on('error', (e) => {
          this.clients.delete(ws);
          log('audio-server', `Browser client WebSocket error: ${e.message}`);
        });
      });

      this.server.listen(0, '127.0.0.1', () => {
        const addr = this.server!.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
          log('audio-server', `Listening on http://127.0.0.1:${this.port}`);
          resolve(this.port);
        } else {
          reject(new Error('Failed to start audio server'));
        }
      });
    });
  }

  getPort(): number {
    return this.port;
  }

  broadcastMessage(msg: any): void {
    const data = JSON.stringify(msg);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(data);
      }
    }
  }

  stop(): void {
    this.clients.clear();
    this.wss?.close();
    this.server?.close();
    this.wss = null;
    this.server = null;
  }
}
