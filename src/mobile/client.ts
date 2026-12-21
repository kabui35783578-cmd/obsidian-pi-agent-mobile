import {
  decodePairCode,
  remoteEndpoint,
  remoteId,
  remoteSecret,
  REMOTE_PATH,
  seal,
  unseal,
  type Envelope,
  type RemoteCredential,
} from "../shared/mobile-wire.ts";
import { RelayMuxClient, relayExchange, relayEventSession, type RelayEventBatch } from "../shared/relay-wire.ts";
export type RemoteTransport = (
  url: string,
  envelope: Envelope,
) => Promise<Envelope>;
export class MobileClient {
  credential?: RemoteCredential;
  description: any;
  connected = false;
  status = "尚未连接服务端";
  private listeners = new Set<(event: any) => void>();
  private generation = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private cursor = 0;
  private streamId = "";
  private failures = 0;
  private paused = false;
  private eventSession?: ReturnType<typeof relayEventSession>;
  private eventSessionStarted = 0;
  private mux?: RelayMuxClient;
  private relayMode?: "mux" | "legacy";
  private connecting = false;
  get isConnecting() { return this.connecting; }
  private readonly transport: RemoteTransport;
  constructor(transport: RemoteTransport) {
    this.transport = transport;
  }
  subscribe(listener: (event: any) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private emit(event: any) {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        /* Isolate view failures from the polling loop. */
      }
    }
  }
  private async exchange(
    secret: string,
    header: Pick<Envelope, "identity" | "requestId" | "kind">,
    endpoint: string,
    method: string,
    params: any,
    relay?: RemoteCredential["relay"],
    reusableEventChannel = false,
  ) {
    const request = await seal(
      secret,
      header,
      { issuedAt: Date.now(), method, params },
      "request",
    );
    if (relay && reusableEventChannel && this.eventSession && Date.now() - this.eventSessionStarted >= 40000) {
      this.eventSession.close();
      this.eventSession = undefined;
    }
    if (relay && reusableEventChannel && !this.eventSession) {
      this.eventSession = relayEventSession(endpoint, relay);
      this.eventSessionStarted = Date.now();
    }
    const eventSession = reusableEventChannel ? this.eventSession : undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const response = await Promise.race([
      relay ? reusableEventChannel ? eventSession!.request(request) : relayExchange(endpoint, relay, request) : this.transport(endpoint + REMOTE_PATH, request),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => {
            eventSession?.close();
            if (this.eventSession === eventSession) this.eventSession = undefined;
            reject(Error("服务端连接超时，请检查网络和服务状态"));
          },
          30_000,
        );
      }),
    ]).finally(() => clearTimeout(timer));
    if (
      response?.identity !== header.identity ||
      response.requestId !== header.requestId ||
      response.kind !== header.kind
    )
      throw Error("服务端响应与请求不匹配，连接已拒绝");
    const body = await unseal<{ ok: boolean; result?: any; error?: string }>(
      secret,
      response,
      "response",
    );
    if (!body.ok) throw Error(body.error || "服务端操作未完成");
    return body.result;
  }
  async pair(
    input: string,
    name: string,
    endpoint?: string,
  ): Promise<RemoteCredential> {
    const code = decodePairCode(input);
    endpoint = remoteEndpoint(endpoint || code.endpoint);
    const secret = remoteSecret();
    const result = await this.exchange(
      code.secret,
      { identity: code.pairId, requestId: remoteId(), kind: "pair" },
      endpoint || code.endpoint,
      "pair",
      { clientId: remoteId(), secret, name },
      code.relay,
    );
    if (result.hostId !== code.hostId) throw Error("配对服务端身份不匹配");
    return {
      endpoint,
      deviceId: result.deviceId,
      secret,
      hostId: result.hostId,
      vaultName: result.vaultName,
      relay: code.relay,
    };
  }
  async connect(credential: RemoteCredential) {
    this.pause();
    const generation = this.generation;
    this.connecting = true;
    if (this.credential?.hostId !== credential.hostId || this.credential?.deviceId !== credential.deviceId)
      this.description = undefined;
    this.credential = credential;
    this.relayMode = undefined;
    this.connected = false;
    this.status = "正在连接服务端…";
    this.emit({ type: "connection" });
    const checkCurrent = () => {
      if (generation !== this.generation || credential !== this.credential)
        throw Error("服务端连接已切换");
    };
    try {
      let description;
      if (credential.relay) {
        const mux = this.createMux(credential);
        try {
          description = await mux.call("host.describe", {}, 8_000);
        } catch {
          mux.close();
          if (this.mux === mux) this.mux = undefined;
          checkCurrent();
          // Probe with a read only. Never resend a command after a transport failure.
          description = await this.callLegacy(credential, "host.describe", {});
        }
      } else description = await this.callLegacy(credential, "host.describe", {});
      checkCurrent();
      if (description.hostId !== credential.hostId)
        throw Error("服务端身份已变化，请重新配对");
      this.relayMode = this.mux ? "mux" : "legacy";
      this.description = description;
      this.connected = true;
      this.status = "已连接 · " + description.vaultName;
      this.failures = 0;
      this.cursor = 0;
      this.streamId = "";
      this.connecting = false;
      this.emit({ type: "connection" });
      this.resume();
      return description;
    } catch (error) {
      if (generation !== this.generation || credential !== this.credential) throw error;
      this.mux?.close();
      this.mux = undefined;
      this.connecting = false;
      this.connected = false;
      this.status = error instanceof Error ? error.message : String(error);
      this.emit({ type: "connection" });
      throw error;
    }
  }
  async call<T = any>(method: string, params: any = {}): Promise<T> {
    const credential = this.credential;
    if (!credential) throw Error("请先与服务端配对");
    if (credential.relay && this.relayMode === "mux") {
      if (!this.mux) throw Error("服务端连接已暂停");
      return this.mux.call<T>(method, params);
    }
    return this.callLegacy(credential, method, params);
  }
  private callLegacy(credential: RemoteCredential, method: string, params: any) {
    return this.exchange(
      credential.secret,
      { identity: credential.deviceId, requestId: remoteId(), kind: "rpc" },
      credential.endpoint,
      method,
      params,
      credential.relay,
      method === "events.poll",
    );
  }
  mutation<T = any>(
    method: string,
    params: any = {},
    operationId: string = remoteId(),
  ): Promise<T> {
    return this.call(method, { ...params, operationId });
  }
  pause() {
    this.paused = true;
    this.generation++;
    this.connecting = false;
    this.mux?.close();
    this.mux = undefined;
    this.eventSession?.close();
    this.eventSession = undefined;
    this.eventSessionStarted = 0;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
  resume() {
    const credential = this.credential;
    if (!credential || !this.paused || this.connecting) return;
    if (credential.relay && !this.relayMode) {
      const generation = this.generation + 1;
      void this.connect(credential).catch(() => {
        if (this.generation !== generation || this.credential !== credential) return;
        this.timer = setTimeout(() => this.resume(), this.retryDelay(++this.failures));
      });
      return;
    }
    this.paused = false;
    const generation = ++this.generation;
    if (credential.relay && this.relayMode === "mux") {
      const mux = this.mux ?? this.createMux(credential);
      mux.subscribe(batch => {
        if (generation === this.generation) this.receiveBatch(batch);
      }, { after: this.cursor, streamId: this.streamId });
    } else void this.poll(generation);
  }
  close() {
    this.pause();
    this.connected = false;
    this.listeners.clear();
  }
  private createMux(credential: RemoteCredential) {
    const mux: RelayMuxClient = new RelayMuxClient(credential, connected => {
      if (this.mux !== mux || this.paused || credential !== this.credential) return;
      const previous = this.connected;
      this.connected = connected;
      this.status = connected ? this.connectedStatus() : "连接中断，正在重试…";
      if (previous !== connected) this.emit({ type: "connection" });
    });
    return this.mux = mux;
  }
  private connectedStatus() {
    return "已连接 · " + (this.description?.vaultName || this.credential?.vaultName);
  }
  private retryDelay(failures: number) {
    return failures ? Math.min(30_000, 1000 * 2 ** Math.min(failures - 1, 5)) : 0;
  }
  private receiveBatch(batch: RelayEventBatch) {
    const connectionChanged = !this.connected || this.status !== this.connectedStatus();
    this.cursor = batch.cursor;
    this.streamId = batch.streamId;
    this.connected = true;
    this.failures = 0;
    this.status = this.connectedStatus();
    if (batch.reset)
      this.emit({ type: "remote.reset", streams: batch.streams, artifacts: batch.artifacts });
    for (const item of batch.events)
      this.emit({ ...item.event, remoteSequence: item.seq });
    if (connectionChanged) this.emit({ type: "connection" });
  }
  private async poll(generation: number) {
    const previousConnected = this.connected,
      previousStatus = this.status;
    try {
      const batch = await this.call("events.poll", {
        after: this.cursor,
        streamId: this.streamId,
      });
      if (generation !== this.generation) return;
      this.receiveBatch(batch);
    } catch (error) {
      if (generation !== this.generation) return;
      this.connected = false;
      this.failures++;
      this.status =
        "连接中断，将重试：" +
        (error instanceof Error ? error.message : String(error));
      if (this.connected !== previousConnected || this.status !== previousStatus)
        this.emit({ type: "connection" });
    }
    if (generation !== this.generation || this.paused) return;
    this.timer = setTimeout(
      () => void this.poll(generation),
      this.retryDelay(this.failures),
    );
  }
}
