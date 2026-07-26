/**
 * Test Gemini 3.1 Flash Live WebSocket with tool calling.
 * Run: node test-toolcalling.mjs
 */
import WebSocket from 'ws';
import { readFileSync } from 'fs';

let apiKey = process.env.GOOGLE_GEMINI_API_KEY;
if (!apiKey) {
  try {
    const env = readFileSync('.env', 'utf-8');
    const match = env.match(/^GOOGLE_GEMINI_API_KEY=(.+)$/m);
    if (match) apiKey = match[1].trim();
  } catch {}
}

if (!apiKey) { console.error('No API key'); process.exit(1); }

const MODEL = 'gemini-3.1-flash-live-preview';
const WS_URL = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${apiKey}`;

const TOOLS = [{
  functionDeclarations: [{
    name: 'list_files',
    description: 'List files in a directory',
    parameters: {
      type: 'object',
      properties: {
        directory: { type: 'string', description: 'Directory path' },
      },
    },
  }, {
    name: 'show_mermaid_diagram',
    description: 'Display a Mermaid diagram to the user',
    parameters: {
      type: 'object',
      properties: {
        diagram: { type: 'string', description: 'Mermaid diagram code' },
        caption: { type: 'string', description: 'Caption' },
      },
      required: ['diagram'],
    },
  }],
}];

console.log('Connecting...');
const ws = new WebSocket(WS_URL);

ws.on('open', () => {
  console.log('CONNECTED');
  ws.send(JSON.stringify({
    setup: {
      model: `models/${MODEL}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } },
        },
      },
      systemInstruction: {
        parts: [{ text: 'You are a codebase explorer. Always use tools to answer. Keep responses very short.' }],
      },
      tools: TOOLS,
      outputAudioTranscription: {},
    },
  }));
});

ws.on('message', (data) => {
  const msg = JSON.parse(data.toString());

  if (msg.setupComplete) {
    console.log('Setup complete.\n');
    console.log('Sending: "List the files in this project and show a diagram of the structure"');
    ws.send(JSON.stringify({
      realtimeInput: {
        text: 'List the files in the current directory and then show me a mermaid diagram of a simple project structure.',
      },
    }));
    return;
  }

  if (msg.toolCall) {
    console.log('\n=== TOOL CALL ===');
    for (const fc of msg.toolCall.functionCalls) {
      console.log(`  Tool: ${fc.name}`);
      console.log(`  Args: ${JSON.stringify(fc.args)}`);
      console.log(`  ID:   ${fc.id}`);
    }

    // Send mock responses
    const responses = msg.toolCall.functionCalls.map(fc => ({
      name: fc.name,
      id: fc.id,
      response: {
        result: fc.name === 'list_files'
          ? { entries: [{ name: 'src', type: 'directory' }, { name: 'package.json', type: 'file' }] }
          : { success: true, message: 'Diagram displayed' },
      },
    }));

    console.log('Sending tool responses...');
    ws.send(JSON.stringify({ toolResponse: { functionResponses: responses } }));
    return;
  }

  if (msg.serverContent) {
    const sc = msg.serverContent;
    if (sc.modelTurn?.parts) {
      for (const part of sc.modelTurn.parts) {
        if (part.inlineData) console.log(`  [AUDIO] ${part.inlineData.data.length}b`);
        if (part.text) console.log(`  [TEXT] ${part.text}`);
      }
    }
    if (sc.outputTranscription?.text) {
      console.log(`  [TRANSCRIPT] "${sc.outputTranscription.text}"`);
    }
    if (sc.turnComplete) {
      console.log('\n--- Turn complete. Test PASSED! ---');
      ws.close();
    }
  }
});

ws.on('error', (e) => console.error('ERROR:', e.message));
ws.on('close', (code) => { console.log(`CLOSED (${code})`); process.exit(0); });
setTimeout(() => { console.error('TIMEOUT'); ws.close(); process.exit(1); }, 45000);
