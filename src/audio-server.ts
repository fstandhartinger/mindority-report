import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import type { Socket } from 'net';
import WebSocket, { WebSocketServer } from 'ws';
import { log } from './logger';
import { buildPageHtml, loadAssets } from './webview-html';

const MERMAID_CDN = 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js';

export interface AudioServerOptions {
  extensionPath: string;
  onAudio: (base64Pcm: string) => void;
  onMessage: (msg: any) => void;
  getClientConfig: () => Record<string, unknown>;
}

/**
 * A tiny loopback HTTP + WebSocket server.
 *
 * It exists because a VS Code webview cannot always get microphone access,
 * while a real browser tab always can. The page it serves is the exact same
 * client as the panel — only the transport differs.
 *
 * Access is guarded by a random token in the URL so that other processes on
 * the machine cannot silently attach to the session.
 */
export class AudioServer {
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private sockets = new Set<Socket>();
  private clients = new Set<WebSocket>();
  private port = 0;
  private readonly token = crypto.randomBytes(16).toString('hex');
  private readonly options: AudioServerOptions;

  constructor(options: AudioServerOptions) {
    this.options = options;
  }

  async start(): Promise<number> {
    if (this.server) return this.port;

    return new Promise<number>((resolve, reject) => {
      const server = http.createServer((req, res) => this.handleRequest(req, res));
      this.server = server;

      server.on('connection', (socket) => {
        this.sockets.add(socket);
        socket.on('close', () => this.sockets.delete(socket));
      });

      server.on('error', (error) => {
        log('audio-server', `HTTP server error: ${error.message}`);
        reject(error);
      });

      this.wss = new WebSocketServer({ noServer: true });
      server.on('upgrade', (req, socket, head) => {
        if (!this.isAuthorized(req)) {
          log('audio-server', 'Rejected unauthorized WebSocket upgrade', { url: req.url });
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }
        this.wss!.handleUpgrade(req, socket as Socket, head, (ws) => this.attachClient(ws));
      });

      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (address && typeof address === 'object') {
          this.port = address.port;
          log('audio-server', `Listening on ${this.getUrl()}`);
          resolve(this.port);
        } else {
          reject(new Error('Audio server did not bind to a port'));
        }
      });
    });
  }

  getPort(): number {
    return this.port;
  }

  /** URL of the microphone page, including the access token. */
  getUrl(): string {
    return this.port ? `http://127.0.0.1:${this.port}/?t=${this.token}` : '';
  }

  /** URL the VS Code webview can use to load the bundled mermaid build. */
  getAssetUrl(name: string): string {
    return this.port ? `http://127.0.0.1:${this.port}/vendor/${name}?t=${this.token}` : '';
  }

  get clientCount(): number {
    return this.clients.size;
  }

  broadcast(msg: any): void {
    if (!this.clients.size) return;
    const data = JSON.stringify(msg);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(data);
        } catch (error: any) {
          log('audio-server', `Failed to send to browser client: ${error.message}`);
        }
      }
    }
  }

  stop(): void {
    for (const client of this.clients) {
      try {
        client.close();
      } catch {
        /* already gone */
      }
    }
    this.clients.clear();
    this.wss?.close();
    this.wss = null;
    // close() alone leaves keep-alive sockets hanging around.
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    this.server?.close();
    this.server = null;
    this.port = 0;
    log('audio-server', 'Stopped');
  }

  // ---------------------------------------------------------------- internals

  private isAuthorized(req: http.IncomingMessage): boolean {
    // Loopback-only binding plus a token in the query string. Also reject
    // requests with a foreign Host header (DNS rebinding).
    const host = (req.headers.host || '').split(':')[0];
    if (host && host !== '127.0.0.1' && host !== 'localhost') return false;
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    return url.searchParams.get('t') === this.token;
  }

  private handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    log('audio-server', `HTTP ${req.method || 'GET'} ${url.pathname}`);

    // The browser asks for this without our token; serving it keeps the tab
    // branded and the console clean.
    if (url.pathname === '/favicon.ico' || url.pathname === '/favicon.png') {
      this.serveFile(path.join(this.mediaDir(), 'logo.png'), 'image/png', res);
      return;
    }

    if (!this.isAuthorized(req)) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden — open this page from VS Code so it carries the access token.');
      return;
    }

    if (url.pathname.startsWith('/vendor/')) {
      this.serveVendorAsset(url.pathname.slice('/vendor/'.length), res);
      return;
    }

    if (url.pathname !== '/' && url.pathname !== '/index.html') {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }

    let html: string;
    try {
      const assets = loadAssets(this.options.extensionPath);
      html = buildPageHtml(assets, {
        host: 'browser',
        showMicModal: true,
        config: { ...this.options.getClientConfig(), token: this.token },
        mermaidSources: [`/vendor/mermaid.min.js?t=${this.token}`, MERMAID_CDN],
      });
    } catch (error: any) {
      log('audio-server', `Failed to render microphone page: ${error.message}`);
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(`Mindority Report failed to render this page: ${error.message}`);
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(html);
  }

  private serveVendorAsset(name: string, res: http.ServerResponse): void {
    if (name !== 'mermaid.min.js') {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    const assets = loadAssets(this.options.extensionPath);
    if (!assets.mermaid) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Bundled mermaid is not available in this build');
      return;
    }
    this.serveFile(assets.mermaid, 'text/javascript; charset=utf-8', res);
  }

  private serveFile(file: string, contentType: string, res: http.ServerResponse): void {
    if (!fs.existsSync(file)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=86400',
      // The VS Code webview lives on a different origin.
      'Access-Control-Allow-Origin': '*',
    });
    fs.createReadStream(file).pipe(res);
  }

  private mediaDir(): string {
    return loadAssets(this.options.extensionPath).dir;
  }

  private attachClient(ws: WebSocket): void {
    this.clients.add(ws);
    log('audio-server', `Browser client connected (${this.clients.size} total)`);

    let audioMessages = 0;
    ws.on('message', (data) => {
      let msg: any;
      try {
        msg = JSON.parse(data.toString());
      } catch (error: any) {
        log('audio-server', `Ignoring unparsable browser message: ${error.message}`);
        return;
      }
      if (msg?.type === 'audio') {
        audioMessages++;
        this.options.onAudio(msg.data);
        return;
      }
      this.options.onMessage(msg);
    });

    ws.on('close', () => {
      this.clients.delete(ws);
      log('audio-server', `Browser client disconnected (${audioMessages} audio chunks received)`);
      this.options.onMessage({ type: 'browser-client-gone' });
    });

    ws.on('error', (error) => {
      this.clients.delete(ws);
      log('audio-server', `Browser client error: ${error.message}`);
    });
  }
}
