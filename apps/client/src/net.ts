/**
 * WebSocket transport with optional artificial latency (?lag=ms) applied to
 * both directions, for testing prediction and interpolation.
 */
import {
  PROTOCOL_VERSION,
  BIN,
  decodeMinimap,
  decodeSnapshot,
  type MinimapFrame,
  encodeInput,
  type ClientControl,
  type InputMsg,
  type ServerControl,
  type Snapshot,
} from '@arena/shared';

export interface NetHandlers {
  onControl(m: ServerControl): void;
  onSnapshot(s: Snapshot, recvAt: number): void;
  onMinimap?(f: MinimapFrame): void;
  onClose(code: number): void;
  onOpen(): void;
}

export class Net {
  private ws: WebSocket | null = null;
  rttMs = 0;
  /** True while the game socket is open. */
  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }
  private pingTimer: number | null = null;

  constructor(
    private readonly url: string,
    private readonly h: NetHandlers,
    private readonly lagMs = 0,
  ) {}

  connect(name: string, token: string | null): void {
    const ws = new WebSocket(this.url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      const hello: ClientControl = token
        ? { t: 'hello', v: PROTOCOL_VERSION, name, token }
        : { t: 'hello', v: PROTOCOL_VERSION, name };
      this.sendRaw(JSON.stringify(hello));
      this.pingTimer = window.setInterval(
        () => this.control({ t: 'ping', c: performance.now() }),
        2000,
      );
      this.h.onOpen();
    };
    ws.onmessage = (ev: MessageEvent<ArrayBuffer | string>) => {
      const deliver = (): void => {
        if (typeof ev.data === 'string') {
          const m = JSON.parse(ev.data) as ServerControl;
          if (m.t === 'pong') this.rttMs = performance.now() - m.c;
          this.h.onControl(m);
        } else {
          const bytes = new Uint8Array(ev.data);
          if (bytes[0] === BIN.minimap) {
            const f = decodeMinimap(bytes);
            if (f) this.h.onMinimap?.(f);
            return;
          }
          const s = decodeSnapshot(bytes);
          if (s) this.h.onSnapshot(s, performance.now());
        }
      };
      if (this.lagMs > 0) window.setTimeout(deliver, this.lagMs);
      else deliver();
    };
    ws.onclose = (ev) => {
      if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
      this.h.onClose(ev.code);
    };
  }

  input(m: InputMsg): void {
    this.sendRaw(encodeInput(m));
  }

  control(m: ClientControl): void {
    this.sendRaw(JSON.stringify(m));
  }

  private sendRaw(d: string | ArrayBuffer): void {
    const send = (): void => {
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(d);
    };
    if (this.lagMs > 0) window.setTimeout(send, this.lagMs);
    else send();
  }

  close(): void {
    this.ws?.close();
  }
}
