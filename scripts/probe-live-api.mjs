/**
 * Standalone test for Gemini 3.1 Flash Live WebSocket connection.
 * Run: node test-websocket.mjs
 */
import WebSocket from 'ws';
import { readFileSync } from 'fs';

// Load API key from .env
let apiKey = process.env.GOOGLE_GEMINI_API_KEY;
if (!apiKey) {
  try {
    const env = readFileSync('.env', 'utf-8');
    const match = env.match(/^GOOGLE_GEMINI_API_KEY=(.+)$/m);
    if (match) apiKey = match[1].trim();
  } catch {}
}

if (!apiKey) {
  console.error('ERROR: No API key found. Set GOOGLE_GEMINI_API_KEY or add to .env');
  process.exit(1);
}

console.log('API key found:', apiKey.substring(0, 10) + '...');

const MODEL = 'gemini-3.1-flash-live-preview';
const WS_URL = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${apiKey}`;

console.log(`\nConnecting to Gemini Live API (model: ${MODEL})...`);

const ws = new WebSocket(WS_URL);
let setupComplete = false;

ws.on('open', () => {
  console.log('WebSocket CONNECTED');

  // Send setup message
  const setup = {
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
        parts: [{ text: 'You are a helpful assistant. Keep responses very short.' }],
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    },
  };

  console.log('Sending setup...');
  ws.send(JSON.stringify(setup));
});

ws.on('message', (data) => {
  const msg = JSON.parse(data.toString());

  if (msg.setupComplete) {
    setupComplete = true;
    console.log('Setup COMPLETE - session is live!\n');

    // Send a text message to test (Gemini 3.1 Flash Live uses realtimeInput)
    console.log('Sending test message: "Hello, say hi in one sentence"');
    ws.send(JSON.stringify({
      realtimeInput: {
        text: 'Hello, say hi in one sentence.',
      },
    }));
    return;
  }

  if (msg.serverContent) {
    const sc = msg.serverContent;

    if (sc.modelTurn?.parts) {
      for (const part of sc.modelTurn.parts) {
        if (part.inlineData) {
          console.log(`  [AUDIO] Received ${part.inlineData.data.length} bytes (base64)`);
        }
        if (part.text) {
          console.log(`  [TEXT] ${part.text}`);
        }
      }
    }

    if (sc.inputTranscription?.text) {
      console.log(`  [INPUT_TRANSCRIPT] "${sc.inputTranscription.text}"`);
    }

    if (sc.outputTranscription?.text) {
      console.log(`  [OUTPUT_TRANSCRIPT] "${sc.outputTranscription.text}"`);
    }

    if (sc.turnComplete) {
      console.log('\n--- Turn complete ---');
      console.log('\nTest PASSED! Closing connection...');
      ws.close();
    }
  }

  if (msg.toolCall) {
    console.log('  [TOOL_CALL]', JSON.stringify(msg.toolCall, null, 2));
  }
});

ws.on('error', (err) => {
  console.error('WebSocket ERROR:', err.message);
});

ws.on('close', (code, reason) => {
  console.log(`WebSocket CLOSED (code: ${code}, reason: ${reason || 'none'})`);
  process.exit(0);
});

// Timeout after 30 seconds
setTimeout(() => {
  console.error('\nTIMEOUT: No response after 30 seconds');
  ws.close();
  process.exit(1);
}, 30000);
