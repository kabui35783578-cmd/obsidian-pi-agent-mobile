import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { createDaemonChannel, exportPublicKey, generateKeyPair } from "@getpaseo/relay/e2ee";
import { MobileClient } from "./src/mobile/client.ts";
import { remoteId, remoteSecret, seal, unseal } from "./src/shared/mobile-wire.ts";

const waitFor = async (condition) => {
  const deadline = Date.now() + 3000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, "timed out waiting for the relay");
    await sleep(5);
  }
};

function mockRelay(t, legacy = false) {
  const keys = generateKeyPair();
  const hostId = remoteId();
  const credential = {
    endpoint: "https://relay.example", deviceId: remoteId(), secret: remoteSecret(),
    hostId, vaultName: "test vault",
    relay: { route: "obot-" + hostId, key: exportPublicKey(keys.publicKey) },
  };
  const records = [];
  const sockets = [];
  const subscriptions = new Map();
  const description = { hostId, vaultName: credential.vaultName };
  const remoteBatch = (cursor, events = [], reset = false) =>
    ({ streamId: "session", cursor, events, reset, streams: [], artifacts: [] });
  const asBuffer = data => typeof data === "string" || data instanceof ArrayBuffer
    ? data : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);

  class Socket extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    binaryType = "arraybuffer";
    constructor() {
      super();
      sockets.push(this);
      this.transport = {
        onmessage: null, onclose: null, onerror: null,
        send: data => queueMicrotask(() => {
          if (this.readyState === 1) this.dispatchEvent(new MessageEvent("message", { data: asBuffer(data) }));
        }),
        close: () => this.close(),
      };
      queueMicrotask(() => {
        if (this.readyState !== 1) return;
        let channel;
        channel = createDaemonChannel(this.transport, keys, {
          onmessage: data => {
            void this.receive(data, channel).catch(() => this.close());
          },
        });
        void channel.catch(() => this.close());
        this.dispatchEvent(new Event("open"));
      });
    }
    send(data) {
      queueMicrotask(() => {
        if (this.readyState === 1)
          this.transport.onmessage?.({ data: asBuffer(data), isBinary: typeof data !== "string" });
      });
    }
    close() {
      if (this.readyState !== 1) return;
      this.readyState = 3;
      subscriptions.delete(this);
      queueMicrotask(() => {
        this.transport.onclose?.(1000, "");
        this.dispatchEvent(new Event("close"));
      });
    }
    async receive(data, channelPromise) {
      const frame = JSON.parse(data);
      if (legacy && frame.mux === 1) { this.close(); return; }
      const envelope = frame.envelope ?? frame;
      const request = await unseal(credential.secret, envelope, "request");
      const channel = await channelPromise;
      records.push({ request, type: frame.type });
      if (request.method === "events.subscribe") {
        subscriptions.set(this, channel);
        if (!request.params.streamId) await push(channel, remoteBatch(0, [], true));
        return;
      }
      if (request.method === "events.poll") {
        if (request.params.streamId) return;
      }
      if (request.method === "chat.submit" && request.params.disconnect) {
        this.close();
        return;
      }
      const result = request.method === "host.describe" ? description
        : request.method === "events.poll" ? remoteBatch(0, [], true)
        : request.method === "ping" ? null : request.params;
      const response = await seal(credential.secret, envelope, { ok: true, result }, "response");
      await channel.send(JSON.stringify(frame.mux === 1
        ? { mux: 1, type: frame.type === "ping" ? "pong" : "rpc.result", envelope: response }
        : response));
    }
  }
  async function push(channel, batch) {
    const header = { identity: credential.deviceId, requestId: remoteId(), kind: "rpc" };
    const envelope = await seal(credential.secret, header, { ok: true, result: batch }, "response");
    await channel.send(JSON.stringify({ mux: 1, type: "events.push", envelope }));
  }
  const original = globalThis.WebSocket;
  globalThis.WebSocket = Socket;
  t.after(() => {
    for (const socket of sockets) socket.close();
    globalThis.WebSocket = original;
  });
  return { credential, records, sockets, subscriptions, remoteBatch, push };
}

test("mobile uses one encrypted relay connection for RPCs and pushes and resumes from its saved cursor", async t => {
  const { credential, records, sockets, subscriptions, remoteBatch, push } = mockRelay(t);
  const client = new MobileClient(async () => { throw Error("unexpected HTTP"); });
  t.after(() => client.close());
  const events = [];
  client.subscribe(event => events.push(event));
  await client.connect(credential);
  await waitFor(() => events.some(event => event.type === "remote.reset"));
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => client.call("conversation.list", { i })));
  assert.deepEqual(results.map(result => result.i), Array.from({ length: 20 }, (_, i) => i));
  assert.equal(sockets.length, 1);
  assert.equal(records.filter(item => item.request.method === "events.poll").length, 0);
  const delta = { seq: 5, event: { type: "chat.delta", conversationId: "chat", delta: "text" } };
  const channel = [...subscriptions.values()][0];
  await push(channel, remoteBatch(5, [delta]));
  await push(channel, remoteBatch(5, [delta]));
  await waitFor(() => events.some(event => event.remoteSequence === 5));

  await assert.rejects(client.mutation("chat.submit", { disconnect: true }, "saved-operation"));
  await waitFor(() => !client.connected);
  await waitFor(() => client.connected && records.filter(item => item.type === "events.subscribe").length === 2);
  assert.equal(sockets.length, 2);
  assert.deepEqual(records.filter(item => item.type === "events.subscribe").at(-1).request.params,
    { after: 5, streamId: "session" });
  assert.equal(records.filter(item => item.request.method === "chat.submit").length, 1);

  client.pause();
  assert.equal(sockets.at(-1).readyState, 3);
  client.resume();
  await waitFor(() => records.filter(item => item.type === "events.subscribe").length === 3);
  assert.deepEqual(records.filter(item => item.type === "events.subscribe").at(-1).request.params,
    { after: 5, streamId: "session" });
  assert.equal(events.filter(event => event.remoteSequence === 5).length, 1);
});

test("mobile falls back to legacy relay polling when the desktop rejects mux", async t => {
  const { credential, records, sockets } = mockRelay(t, true);
  const client = new MobileClient(async () => { throw Error("unexpected HTTP"); });
  t.after(() => client.close());
  await client.connect(credential);
  await waitFor(() => records.some(item => item.request.method === "events.poll"));
  assert.equal(sockets[0].readyState, 3);
  assert.deepEqual(await client.mutation("chat.submit", { text: "hello" }, "operation"),
    { text: "hello", operationId: "operation" });
  assert.equal(records.filter(item => item.request.method === "chat.submit").length, 1);
  assert.ok(records.every(item => item.type === undefined));
});

test("direct LAN connection keeps the legacy HTTP transport", async t => {
  const credential = { endpoint: "http://127.0.0.1:31759", deviceId: remoteId(),
    secret: remoteSecret(), hostId: remoteId(), vaultName: "LAN vault" };
  const methods = [];
  const client = new MobileClient(async (url, envelope) => {
    assert.equal(url, credential.endpoint + "/pi-mobile/v1");
    const request = await unseal(credential.secret, envelope, "request");
    methods.push(request.method);
    if (request.method === "events.poll") client.pause();
    return seal(credential.secret, envelope, {
      ok: true, result: { hostId: credential.hostId, vaultName: credential.vaultName },
    }, "response");
  });
  t.after(() => client.close());
  await client.connect(credential);
  await waitFor(() => methods.includes("events.poll"));
  assert.deepEqual(methods, ["host.describe", "events.poll"]);
});
