import { SequentialSession } from "./sequential-session.ts";
import { createClientChannel, type Transport } from "@getpaseo/relay/e2ee";
import { relayEndpoint, remoteId, seal, unseal, type Envelope, type RemoteCredential } from "./mobile-wire.ts";

export function relaySocket(endpoint: string, route: string, role: "server" | "client", connectionId?: string) {
  const url = new URL("/ws", relayEndpoint(endpoint));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("serverId", route);
  url.searchParams.set("role", role);
  url.searchParams.set("v", "2");
  if (connectionId) url.searchParams.set("connectionId", connectionId);
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  return ws;
}

export function relayAdapter(ws: WebSocket): Transport {
  const transport: Transport = {
    send: data => ws.send(data), close: (code, reason) => ws.close(code, reason),
    onmessage: null, onclose: null, onerror: null,
  };
  ws.addEventListener("message", event => {
    if (typeof event.data !== "string" && !(event.data instanceof ArrayBuffer)) { ws.close(); return; }
    transport.onmessage?.({ data: event.data, isBinary: typeof event.data !== "string" });
  });
  ws.addEventListener("close", event => transport.onclose?.(event.code, event.reason));
  ws.addEventListener("error", () => transport.onerror?.(Error("远程连接失败")));
  return transport;
}

export function relayExchange(endpoint: string, relay: { route: string; key: string }, envelope: Envelope): Promise<Envelope> {
  return new Promise((resolve, reject) => {
    const ws = relaySocket(endpoint, relay.route, "client"), transport = relayAdapter(ws);
    let finished = false;
    const finish = (error?: Error, value?: Envelope) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      ws.close();
      if (error) reject(error); else resolve(value!);
    };
    const timer = setTimeout(() => finish(Error("远程连接超时")), 25000);
    ws.addEventListener("close", () => finish(Error("远程连接已断开")));
    ws.addEventListener("error", () => finish(Error("远程连接失败")));
    ws.addEventListener("open", () => {
      void (async () => {
        let channel: Awaited<ReturnType<typeof createClientChannel>>;
        channel = await createClientChannel(transport, relay.key, {
          onopen: () => { void channel.send(JSON.stringify(envelope)).catch(error => finish(error)); },
          onmessage: data => {
            try { if (typeof data !== "string" || data.length > 6_000_000) throw Error("远程响应无效"); finish(undefined, JSON.parse(data)); }
            catch { finish(Error("远程响应无效")); }
          },
          onerror: error => finish(error),
        });
      })().catch(error => finish(error));
    });
  });
}

/** Reuse the encrypted channel only for sequential long polls. */
export function relayEventSession(endpoint: string, relay: { route: string; key: string }) {
  return new SequentialSession<Envelope, Envelope>((message, fail) => new Promise((resolve, reject) => {
    const ws = relaySocket(endpoint, relay.route, "client"), transport = relayAdapter(ws);
    let opened = false, settled = false, closed = false;
    const timer = setTimeout(() => { if (!settled) { settled = true; ws.close(); reject(Error("远程连接超时")); } }, 25000);
    const failed = (error: Error) => {
      if (closed) return;
      closed = true;
      if (!settled) { settled = true; clearTimeout(timer); reject(error); }
      else if (opened) fail(error);
    };
    ws.addEventListener("close", () => failed(Error("远程连接已断开")));
    ws.addEventListener("error", () => failed(Error("远程连接失败")));
    ws.addEventListener("open", () => {
      void (async () => {
        let channel: Awaited<ReturnType<typeof createClientChannel>>;
        channel = await createClientChannel(transport, relay.key, {
          onopen: () => { opened = true; if (!settled) { settled = true; clearTimeout(timer); resolve({ send: value => channel.send(JSON.stringify(value)), close: () => { closed = true; ws.close(); } }); } },
          onmessage: data => { try { if (typeof data !== "string" || data.length > 6_000_000) throw Error(); message(JSON.parse(data)); } catch { fail(Error("远程响应无效")); } },
          onerror: error => failed(error),
        });
      })().catch(error => failed(error instanceof Error ? error : Error(String(error))));
    });
  }));
}

export type RelayMuxRequestType = "rpc" | "events.subscribe" | "ping";
export type RelayMuxReplyType = "rpc.result" | "events.push" | "pong";
export type RelayMuxFrame<T> = { mux: 1; type: T; envelope: Envelope };
export interface RelayEventBatch {
  streamId: string;
  cursor: number;
  reset: boolean;
  events: { seq: number; event: any }[];
  streams: { conversationId: string; text: string; seq: number }[];
  artifacts: import("./mobile-artifacts.ts").MobileArtifactActivity[];
}

type MuxPending = {
  type: "rpc" | "ping";
  envelope: Envelope;
  sent: boolean;
  finish: (error?: Error, result?: any) => void;
};
type ClientChannel = Awaited<ReturnType<typeof createClientChannel>>;

export class RelayMuxClient {
  private socket?: WebSocket;
  private channel?: ClientChannel;
  private pending = new Map<string, MuxPending>();
  private sending = Promise.resolve();
  private receiving = Promise.resolve();
  private reconnect?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private handshake?: ReturnType<typeof setTimeout>;
  private backoff = 1000;
  private closed = false;
  private position: { streamId?: string; after?: number } = {};
  private listener?: (batch: RelayEventBatch) => void;
  private readonly credential: RemoteCredential;
  private readonly onConnection?: (connected: boolean) => void;

  constructor(credential: RemoteCredential, onConnection?: (connected: boolean) => void) {
    if (!credential.relay) throw Error("缺少中继连接资料");
    this.credential = credential;
    this.onConnection = onConnection;
  }

  async call<T = any>(method: string, params: unknown = {}, timeout = 25_000): Promise<T> {
    return this.request<T>("rpc", method, params, timeout);
  }

  subscribe(listener: (batch: RelayEventBatch) => void, position = this.position) {
    this.listener = listener;
    this.position = position;
    if (this.channel) void this.subscribeChannel(this.socket!).catch(() => this.socket?.close());
    else this.connect();
    return () => {
      if (this.listener !== listener) return;
      this.listener = undefined;
      this.socket?.close();
    };
  }

  private wrap(method: string, params: unknown) {
    const { deviceId: identity, secret } = this.credential;
    return seal(secret, { identity, requestId: remoteId(), kind: "rpc" },
      { method, params, issuedAt: Date.now() }, "request");
  }

  private async request<T>(
    type: MuxPending["type"], method: string, params: unknown, timeout = 25_000,
  ): Promise<T> {
    if (this.closed) throw Error("远程连接已关闭");
    const envelope = await this.wrap(method, params);
    if (this.closed) throw Error("远程连接已关闭");
    if (this.pending.size >= 128) throw Error("远程请求过多");
    return new Promise<T>((resolve, reject) => {
      const finish = (error?: Error, result?: T) => {
        clearTimeout(timer);
        this.pending.delete(envelope.requestId);
        if (error) reject(error);
        else resolve(result as T);
      };
      const timer = setTimeout(() => {
        finish(Error("远程连接超时"));
        this.socket?.close();
      }, timeout);
      this.pending.set(envelope.requestId, { type, envelope, sent: false, finish });
      this.connect();
      this.pump();
    });
  }

  private send(socket: WebSocket, frame: RelayMuxFrame<RelayMuxRequestType>) {
    const next = this.sending.then(() => {
      if (this.socket !== socket || !this.channel || socket.readyState !== WebSocket.OPEN)
        throw Error("远程连接已断开");
      return this.channel.send(JSON.stringify(frame));
    });
    this.sending = next.catch(() => {});
    return next;
  }

  private pump() {
    const socket = this.socket;
    if (!socket || !this.channel) return;
    let inFlight = 0;
    for (const item of this.pending.values()) if (item.sent && item.type === "rpc") inFlight++;
    for (const item of this.pending.values()) {
      if (item.sent || (item.type === "rpc" && inFlight >= 16)) continue;
      item.sent = true;
      if (item.type === "rpc") inFlight++;
      void this.send(socket, { mux: 1, type: item.type, envelope: item.envelope })
        .catch(() => socket.close());
    }
  }

  private async subscribeChannel(socket: WebSocket) {
    const envelope = await this.wrap("events.subscribe", this.position);
    if (this.listener && this.socket === socket)
      await this.send(socket, { mux: 1, type: "events.subscribe", envelope });
  }

  private async receive(socket: WebSocket, data: unknown) {
    if (this.socket !== socket) return;
    if (typeof data !== "string" || data.length > 6_000_000) throw Error("远程响应无效");
    const { mux, type, envelope } = JSON.parse(data) as RelayMuxFrame<RelayMuxReplyType>;
    if (mux !== 1 || envelope?.identity !== this.credential.deviceId || envelope.kind !== "rpc")
      throw Error("远程响应无效");
    const value = await unseal<{ ok: boolean; result?: any; error?: string }>(
      this.credential.secret, envelope, "response");
    if (this.socket !== socket) return;
    this.backoff = 1000;
    if (type === "events.push") {
      const batch = value.result as RelayEventBatch;
      if (!value.ok || !batch || !this.listener) return;
      if (batch.streamId === this.position.streamId && batch.cursor <= (this.position.after ?? -1) && !batch.reset) return;
      this.position = { streamId: batch.streamId, after: batch.cursor };
      this.listener(batch);
      return;
    }
    const pending = this.pending.get(envelope.requestId);
    if (!pending || type !== (pending.type === "ping" ? "pong" : "rpc.result")) return;
    pending.finish(value.ok ? undefined : Error(value.error ?? "远程请求失败"), value.result);
    if (value.ok) this.onConnection?.(true);
    this.pump();
  }

  private connect() {
    if (this.closed || this.socket || this.reconnect) return;
    const { endpoint, relay } = this.credential;
    const socket = relaySocket(endpoint, relay!.route, "client");
    this.socket = socket;
    this.handshake = setTimeout(() => socket.close(), 25_000);
    socket.addEventListener("close", () => this.disconnected(socket));
    socket.addEventListener("error", () => socket.close());
    socket.addEventListener("open", () => {
      void (async () => {
        let channel: ClientChannel;
        channel = await createClientChannel(relayAdapter(socket), relay!.key, {
          onopen: () => {
            if (this.socket !== socket) return;
            clearTimeout(this.handshake);
            this.channel = channel;
            this.pump();
            if (this.listener) {
              void this.subscribeChannel(socket).catch(() => socket.close());
              // A resumed cursor may be current, so the host need not send an event batch.
              void this.request("ping", "ping", {}).catch(() => socket.close());
            }
            this.heartbeat = setInterval(() => {
              void this.request("ping", "ping", {}).catch(() => socket.close());
            }, 25_000);
          },
          onmessage: data => {
            this.receiving = this.receiving.then(() => this.receive(socket, data))
              .catch(() => socket.close());
          },
          onerror: () => socket.close(),
        });
      })().catch(() => socket.close());
    });
  }

  private disconnected(socket: WebSocket) {
    if (this.socket !== socket) return;
    this.socket = this.channel = undefined;
    clearInterval(this.heartbeat);
    clearTimeout(this.handshake);
    for (const item of this.pending.values()) item.finish(Error("远程连接已断开"));
    if (!this.closed) {
      this.reconnect = setTimeout(() => {
        this.reconnect = undefined;
        if (this.listener || this.pending.size) this.connect();
      }, this.backoff);
      this.backoff = Math.min(this.backoff * 2, 30_000);
      this.onConnection?.(false);
    }
  }

  close() {
    this.closed = true;
    clearTimeout(this.reconnect);
    this.listener = undefined;
    if (this.socket) {
      const socket = this.socket;
      this.disconnected(socket);
      socket.close();
    }
    for (const item of this.pending.values()) item.finish(Error("远程连接已关闭"));
  }
}
