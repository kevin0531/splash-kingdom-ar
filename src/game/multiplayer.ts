import type { ClientMessage, ServerMessage } from '../../shared/protocol';
import { sanitizeServerMessage } from '../../shared/sanitize';
import { P2pMultiplayerEngine } from './p2pRoomHost';

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected';

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private p2p: P2pMultiplayerEngine | null = null;
  private mode: 'ws' | 'p2p';
  private onMessage: (msg: ServerMessage) => void;
  private onStatus: (status: ConnectionStatus) => void;
  private pendingQueue: ClientMessage[] = [];

  constructor(
    onMessage: (msg: ServerMessage) => void,
    onStatus: (status: ConnectionStatus) => void,
  ) {
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    // Use local/custom WebSocket in dev or when VITE_WS_URL is explicitly configured;
    // otherwise use serverless WebRTC P2P (works out-of-the-box on GitHub Pages HTTPS!).
    const customWs = import.meta.env.VITE_WS_URL as string | undefined;
    this.mode = import.meta.env.DEV || Boolean(customWs) ? 'ws' : 'p2p';
  }

  public getTransportMode(): 'ws' | 'p2p' {
    return this.mode;
  }

  public connect(): void {
    if (this.mode === 'p2p') {
      if (!this.p2p) {
        this.p2p = new P2pMultiplayerEngine(this.onMessage, this.onStatus);
      }
      return;
    }

    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    this.onStatus('connecting');
    const customWs = import.meta.env.VITE_WS_URL as string | undefined;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = customWs || `${proto}//${window.location.host}/ws`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      this.onStatus('connected');
      while (this.pendingQueue.length > 0 && ws.readyState === WebSocket.OPEN) {
        const next = this.pendingQueue.shift();
        if (next) ws.send(JSON.stringify(next));
      }
    };

    ws.onmessage = (event) => {
      try {
        const parsed = JSON.parse(String(event.data));
        const safe = sanitizeServerMessage(parsed);
        if (safe) this.onMessage(safe);
      } catch {
        // ignore malformed frames
      }
    };

    ws.onclose = () => {
      if (this.ws === ws) {
        this.ws = null;
        this.onStatus('disconnected');
      }
    };

    ws.onerror = () => {
      // Seamlessly fall back to P2P if local WS endpoint is unavailable
      if (this.ws === ws) {
        this.ws = null;
        this.mode = 'p2p';
        this.p2p = new P2pMultiplayerEngine(this.onMessage, this.onStatus);
        const queued = [...this.pendingQueue];
        this.pendingQueue = [];
        for (const q of queued) {
          void this.p2p.send(q);
        }
      }
    };
  }

  public send(msg: ClientMessage): void {
    if (this.mode === 'p2p') {
      if (!this.p2p) {
        this.p2p = new P2pMultiplayerEngine(this.onMessage, this.onStatus);
      }
      void this.p2p.send(msg);
      return;
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    } else {
      this.pendingQueue.push(msg);
      this.connect();
    }
  }

  public disconnect(): void {
    this.pendingQueue = [];
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    if (this.p2p) {
      this.p2p.disconnect();
      this.p2p = null;
    }
    this.onStatus('disconnected');
  }
}
