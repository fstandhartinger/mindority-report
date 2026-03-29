import * as http from 'http';
import WebSocket, { WebSocketServer } from 'ws';
import { log } from './logger';

const AUDIO_PAGE_HTML = /*html*/ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Mindority Report — Microphone</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: 'Segoe UI', system-ui, sans-serif;
      background: #0a0a1a;
      color: #e8e8f0;
      height: 100vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 24px;
    }
    h1 { font-size: 18px; color: #00d4ff; letter-spacing: 1px; }
    .status { font-size: 13px; color: #8888aa; }
    .status.connected { color: #10b981; }
    .status.recording { color: #00d4ff; }
    .status.error { color: #ef4444; }
    .mic-btn {
      width: 120px; height: 120px;
      border-radius: 50%;
      border: 3px solid #00d4ff;
      background: transparent;
      color: #00d4ff;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: all 0.3s;
      font-size: 48px;
    }
    .mic-btn:hover:not(:disabled) {
      background: rgba(0, 212, 255, 0.1);
      box-shadow: 0 0 30px rgba(0, 212, 255, 0.3);
    }
    .mic-btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
      box-shadow: none;
    }
    .mic-btn.recording {
      background: rgba(239, 68, 68, 0.15);
      border-color: #ef4444;
      color: #ef4444;
      animation: pulse 1.5s ease-in-out infinite;
    }
    @keyframes pulse {
      0%, 100% { box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.4); }
      50% { box-shadow: 0 0 0 20px rgba(239, 68, 68, 0); }
    }
    .hint { font-size: 12px; color: #555577; max-width: 300px; text-align: center; }
    .viz { display: flex; align-items: center; gap: 3px; height: 40px; }
    .viz .bar { width: 4px; background: #00d4ff; border-radius: 2px; transition: height 0.05s; height: 4px; }
    .viz.recording .bar { background: #ef4444; }
  </style>
</head>
<body>
  <h1>MINDORITY REPORT</h1>
  <div class="status" id="status">Connecting to extension...</div>
  <div class="viz" id="viz"></div>
  <button class="mic-btn" id="mic">&#127908;</button>
  <div class="hint">Click to start/stop recording. Audio streams directly to Gemini Live API via the VS Code extension.</div>

  <script>
    const wsUrl = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host;
    const ws = new WebSocket(wsUrl);
    const statusEl = document.getElementById('status');
    const micBtn = document.getElementById('mic');
    const vizEl = document.getElementById('viz');

    let recording = false;
    let audioCtx = null;
    let mediaStream = null;
    let processor = null;
    const TARGET_SAMPLE_RATE = 16000;

    // Create visualizer bars
    for (let i = 0; i < 20; i++) {
      const bar = document.createElement('div');
      bar.className = 'bar';
      vizEl.appendChild(bar);
    }
    const bars = vizEl.querySelectorAll('.bar');

    micBtn.disabled = true;

    ws.onopen = () => {
      statusEl.textContent = 'Connected to extension';
      statusEl.className = 'status connected';
      micBtn.disabled = false;
    };
    ws.onclose = () => {
      statusEl.textContent = 'Disconnected from extension';
      statusEl.className = 'status error';
      micBtn.disabled = true;
      stopRecording();
    };
    ws.onerror = () => {
      statusEl.textContent = 'Connection error';
      statusEl.className = 'status error';
      micBtn.disabled = true;
    };

    micBtn.addEventListener('click', () => {
      if (recording) {
        stopRecording();
      } else {
        startRecording();
      }
    });

    async function startRecording() {
      try {
        if (ws.readyState !== WebSocket.OPEN) {
          statusEl.textContent = 'Extension connection is not ready yet';
          statusEl.className = 'status error';
          return;
        }

        mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
          }
        });

        audioCtx = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
        const source = audioCtx.createMediaStreamSource(mediaStream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 64;
        source.connect(analyser);

        processor = audioCtx.createScriptProcessor(2048, 1, 1);
        processor.onaudioprocess = (e) => {
          if (!recording || ws.readyState !== WebSocket.OPEN) return;
          const sourceRate = e.inputBuffer.sampleRate || audioCtx.sampleRate || TARGET_SAMPLE_RATE;
          const input = e.inputBuffer.getChannelData(0);
          const float32 = sourceRate === TARGET_SAMPLE_RATE
            ? input
            : downsampleBuffer(input, sourceRate, TARGET_SAMPLE_RATE);
          const int16 = new Int16Array(float32.length);
          for (let i = 0; i < float32.length; i++) {
            const s = Math.max(-1, Math.min(1, float32[i]));
            int16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
          }
          const uint8 = new Uint8Array(int16.buffer);
          let binary = '';
          for (let i = 0; i < uint8.length; i++) binary += String.fromCharCode(uint8[i]);
          ws.send(JSON.stringify({ type: 'audio', data: btoa(binary) }));
        };
        source.connect(processor);
        processor.connect(audioCtx.destination);

        // Visualizer
        const dataArray = new Uint8Array(analyser.frequencyBinCount);
        function updateViz() {
          if (!recording) return;
          analyser.getByteFrequencyData(dataArray);
          bars.forEach((bar, i) => {
            const val = dataArray[i] || 0;
            bar.style.height = Math.max(4, val / 6) + 'px';
          });
          requestAnimationFrame(updateViz);
        }

        recording = true;
        micBtn.classList.add('recording');
        vizEl.classList.add('recording');
        statusEl.textContent = 'Recording...';
        statusEl.className = 'status recording';
        updateViz();
      } catch (e) {
        statusEl.textContent = 'Microphone access denied: ' + e.message;
        statusEl.className = 'status error';
      }
    }

    function stopRecording() {
      recording = false;
      micBtn.classList.remove('recording');
      vizEl.classList.remove('recording');
      bars.forEach(b => b.style.height = '4px');
      if (mediaStream) { mediaStream.getTracks().forEach(t => t.stop()); mediaStream = null; }
      if (processor) { processor.disconnect(); processor = null; }
      if (audioCtx) { audioCtx.close(); audioCtx = null; }
      if (ws.readyState === WebSocket.OPEN) {
        statusEl.textContent = 'Connected to extension';
        statusEl.className = 'status connected';
      }
    }

    function downsampleBuffer(buffer, inputRate, outputRate) {
      if (outputRate >= inputRate) return buffer;
      const sampleRateRatio = inputRate / outputRate;
      const newLength = Math.round(buffer.length / sampleRateRatio);
      const result = new Float32Array(newLength);
      let offsetResult = 0;
      let offsetBuffer = 0;
      while (offsetResult < result.length) {
        const nextOffsetBuffer = Math.round((offsetResult + 1) * sampleRateRatio);
        let accum = 0;
        let count = 0;
        for (let i = offsetBuffer; i < nextOffsetBuffer && i < buffer.length; i++) {
          accum += buffer[i];
          count++;
        }
        result[offsetResult] = count > 0 ? accum / count : 0;
        offsetResult++;
        offsetBuffer = nextOffsetBuffer;
      }
      return result;
    }
  </script>
</body>
</html>`;

export class AudioServer {
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private port = 0;
  private onAudio: (base64Pcm: string) => void;

  constructor(onAudio: (base64Pcm: string) => void) {
    this.onAudio = onAudio;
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
        log('audio-server', 'Browser microphone page connected via WebSocket');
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
            }
          } catch (e: any) {
            log('audio-server', `Failed to parse browser message: ${e.message}`);
          }
        });
        ws.on('close', () => {
          log('audio-server', 'Browser microphone page WebSocket closed', {
            audioMessages,
          });
        });
        ws.on('error', (e) => {
          log('audio-server', `Browser microphone page WebSocket error: ${e.message}`);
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

  stop(): void {
    this.wss?.close();
    this.server?.close();
    this.wss = null;
    this.server = null;
  }
}
