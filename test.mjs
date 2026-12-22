import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { webcrypto } from "node:crypto";
const bundle = await fs.readFile("main.js", "utf8");
test("legacy desktop pairing survives cloud switching, failure, restart and removal", async () => {
  const module = { exports: {} };
  const api = { Plugin: class {}, Component: class {}, ItemView: class {}, Modal: class {}, PluginSettingTab: class {} };
  runInNewContext(bundle, {
    module, exports: module.exports, crypto: webcrypto, TextEncoder, TextDecoder,
    atob, btoa, URL, require() { return api; },
  });
  const credential = () => ({ hostId:webcrypto.randomUUID(), deviceId:webcrypto.randomUUID(),
    endpoint:"https://example.org", secret:Buffer.alloc(32,42).toString("base64url") });
  const desktop = credential(), cloud = credential();
  const values = new Map([["pi-agent-mobile-connection",JSON.stringify(desktop)]]);
  let fail = false;
  const create = async () => {
    const p = new module.exports.default();
    p.app = {secretStorage:{getSecret:k=>values.get(k),setSecret:(k,v)=>values.set(k,v)},
      workspace:{ getLeavesOfType:()=>[] }, saveLocalStorage(){}};
    p.reminders = {disconnect(){}};
    p.openChat = async () => {};
    p.client.connect = async c => {
      p.client.credential = c;
      if (fail && c.hostId === cloud.hostId) throw Error("offline");
      return p.client.description = {cloud:c.hostId === cloud.hostId};
    };
    await p.restore();
    return p;
  };
  let p = await create();
  assert.equal(p.target,"desktop");
  await p.changeTarget(async()=>cloud);
  p = await create();
  assert.equal(p.target,"cloud");
  await p.selectTarget("desktop");
  assert.equal(p.client.credential.deviceId,desktop.deviceId);
  fail = true;
  await assert.rejects(p.selectTarget("cloud"),/offline/);
  assert.equal(p.client.credential.deviceId,desktop.deviceId);
  fail = false;
  await p.selectTarget("cloud");
  assert.equal(p.client.credential.deviceId,cloud.deviceId);
  p.forget();
  assert.equal(p.client.credential,undefined);
  await p.selectTarget("desktop");
  assert.equal(p.client.credential.deviceId,desktop.deviceId);
});
test("BRAT three-file entry loads with only the Obsidian API", () => {
  const module = { exports: {} };
  const calls = [];
  const api = { Plugin: class {}, Component: class {}, ItemView: class {}, Modal: class {}, PluginSettingTab: class {} };
  runInNewContext(bundle, {
    module, exports: module.exports, crypto: webcrypto, TextEncoder, TextDecoder,
    require(name) { calls.push(name); assert.equal(name, "obsidian"); return api; },
  });
  const plugin = new module.exports.default();
  assert.ok(plugin.client);
  assert.ok(calls.length > 0);
  assert.ok(calls.every((name) => name === "obsidian"));
});
test("all 18 desktop avatars are embedded and need no extra downloaded files", () => {
  const images = [...bundle.matchAll(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/g)];
  assert.equal(images.length, 18);
  for (const [, data] of images) assert.match(Buffer.from(data, "base64").toString(), /^<svg/);
});
test("desktop avatar IDs and task expressions resolve in the phone bundle", async () => {
  const { EMOTION_SHAPE_ORDER, EMOTION_COLORS, resolveEmotionAvatar, emotionForProgress } =
    await import("./src/shared/emotion-ball/index.ts");
  for (const { key: shape } of EMOTION_SHAPE_ORDER) {
    for (const { key } of EMOTION_COLORS) {
      const avatar = resolveEmotionAvatar("builtin:" + shape + ":" + key);
      assert.equal(avatar?.shape, shape);
      assert.equal(avatar?.colorKey, key);
    }
  }
  assert.equal(resolveEmotionAvatar("constructor:blue"), null);
  assert.equal(emotionForProgress({ phase: "tool", toolName: "vault_search" }), "40");
  assert.equal(emotionForProgress({ phase: "responding" }), "39");
  assert.match(bundle, /Copyright \(c\) 2026 sam70361/);
});
test("mobile manifest and release metadata agree", async () => {
  const manifest = JSON.parse(await fs.readFile("manifest.json", "utf8"));
  const pkg = JSON.parse(await fs.readFile("package.json", "utf8"));
  const versions = JSON.parse(await fs.readFile("versions.json", "utf8"));
  assert.equal(manifest.id, "pi-agent-mobile");
  assert.equal(manifest.isDesktopOnly, false);
  assert.equal(manifest.version, pkg.version);
  assert.equal(versions[manifest.version], manifest.minAppVersion);
});

// A remote pairing must retain relay information; otherwise the client sends HTTP to the relay.
test("remote pairing preserves and validates its relay details", async () => {
  const { encodePairCode, decodePairCode, remoteId, remoteSecret } = await import("./src/shared/mobile-wire.ts");
  const code = { v: 1, endpoint: "https://relay.example", pairId: remoteId(), hostId: remoteId(), secret: remoteSecret(), expiresAt: Date.now() + 60000, relay: { route: "obot-" + remoteId(), key: "A".repeat(43) + "=" } };
  assert.deepEqual(decodePairCode(encodePairCode(code)).relay, code.relay);
  assert.throws(() => decodePairCode(encodePairCode({ ...code, endpoint: "http://relay.example" })), /远程连接资料无效/);
  assert.throws(() => decodePairCode(encodePairCode({ ...code, relay: { ...code.relay, route: "invalid" } })), /远程连接资料无效/);
});
test("shipped stylesheet includes the current phone styles", async () => {
  const marker = "/* Phone companion (source: src/mobile/mobile.css). */";
  const styles = await fs.readFile("styles.css", "utf8");
  const phone = await fs.readFile("src/mobile/mobile.css", "utf8");
  const shipped = styles.slice(styles.indexOf(marker) + marker.length + 1);
  const font = await fs.readFile("src/mobile/assets/dm-sans-latin.woff2");
  const license = (await fs.readFile("licenses/dm-sans-OFL.txt", "utf8")).trimEnd();
  assert.ok(shipped.startsWith("/*\n" + license + "\n*/\n"));
  const data = shipped.match(/data:font\/woff2;base64,([A-Za-z0-9+/=]+)/);
  assert.ok(data);
  assert.deepEqual(Buffer.from(data[1], "base64"), font);
  assert.equal(shipped.slice(shipped.indexOf("*/\n") + 3)
    .replace(data[0], "./assets/dm-sans-latin.woff2"), phone);
});

async function createMobileView() {
  const { build } = await import("esbuild");
  const output = await build({
    stdin: {
      contents: 'export { MobileChatView } from "./src/mobile/view.ts";',
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: "browser",
    format: "cjs",
    external: ["obsidian"],
    write: false,
  });
  const module = { exports: {} };
  const api = { Plugin: class {}, Component: class {}, ItemView: class {}, Modal: class {}, PluginSettingTab: class {} };
  runInNewContext(output.outputFiles[0].text, {
    module, exports: module.exports, crypto: webcrypto, TextEncoder, TextDecoder,
    require(name) { assert.equal(name, "obsidian"); return api; },
  });

  return Object.create(module.exports.MobileChatView.prototype);
}

test("cloud lists individual chats and opens the tapped conversation instead of the last selection", async () => {
  const view = await createMobileView();
  const agent = { id: "manager", name: "总管", role: "manager", scope: "", description: "" };
  const chat = (id, title, preview, date) => ({
    id, title, preview, updatedAt: "2026-01-" + date + "T13:00:00Z",
    agentId: agent.id, source: "weixin", messageCount: 2,
  });
  const first = chat("a", "项目计划", "讨论", "01");
  const second = chat("b", "读书", "Notes", "02");
  const homeList = {};
  const node = () => ({
    dataset: {}, children: [], classList: {toggle() {}}, setAttribute() {},
    createSpan() {}, createDiv: () => node(), createEl: () => node(),
    addEventListener(type, fn) { this[type] = fn; },
    insertBefore(child) { this.children.push(child); },
  });
  let opened;
  Object.assign(view, {
    app: {saveLocalStorage() {}, loadLocalStorage: () => second.id},
    plugin: {target: "cloud", localKey: key => key, client: {connected: true, description: {agents:[agent]}}},
    homeList, homeContacts: {parentElement: homeList}, homeSearch: {value: ""},
    homeRows: node(), homeEntries: new Map(), cachedContacts: [agent],
    summariesLoaded: true, summaries: [first, second, {...first, id:"hidden", archive:{}},
      {...second, id:"empty", messageCount:0}, {...second, id:"task", background:true}],
    avatars: {render(){}, refresh(){}}, controls(){}, relativeTime: () => "今天",
    saveDraft(){}, renderInteractions(){}, input:{}, generation:0, setScreen(){},
    resizeInput(){}, timeline:{setText(){}}, openConversation: async id => {opened=id;},
  });
  view.renderHome();
  assert.deepEqual(view.homeRows.children.map(row => row.dataset.conversationId), ["b", "a"]);
  view.homeRows.children[1].click();
  assert.equal(opened, "a");
  view.homeRows = node();
  view.homeSearch.value = "notes";
  view.renderHome();
  assert.equal(view.homeRows.children[0].dataset.conversationId, "b");
  assert.equal(view.homeRows.children.length, 1);
  view.homeRows = node();
  view.homeSearch.value = "计划";
  view.renderHome();
  assert.equal(view.homeRows.children[0].dataset.conversationId, "a");
  view.homeRows = node();
  view.homeSearch.value = "";
  view.plugin.target = "desktop";
  view.pinnedAgents = () => [];
  view.bindContact = () => {};
  view.renderHome();
  assert.equal(view.homeRows.children.length, 1);
  assert.equal(view.homeRows.children[0].dataset.agentId, agent.id);
});

test("a saved streamed stage clears the mobile buffer before the next reply", async () => {
  const view = await createMobileView();
  const id = "chat";
  let visible = "";
  let refreshes = 0;
  Object.assign(view, {
    conversation: { id },
    artifactActivity: new Map(),
    streams: new Map(),
    streamNodes: new Map(),
    dirtyStreams: new Set(),
    delegationViews: new Map(),
    ensureStreamNode() {},
    flushStreams() { visible = this.streams.get(id)?.text ?? ""; },
    updateResponseStatus() {},
    queueRefresh() { refreshes++; },
  });
  const delta = (text, sequence) => view.onEvent({
    type: "chat.delta", conversationId: id, delta: text, remoteSequence: sequence,
  });
  delta("已保存的阶段回复", 100);
  assert.equal(visible, "已保存的阶段回复");
  view.onEvent({ type: "chat.streamReset", conversationId: id, remoteSequence: 101 });
  assert.equal(visible, "");
  delta("迟到的数据", 100);
  assert.equal(visible, "");
  delta("下一段", 102);
  assert.equal(visible, "下一段");
  assert.equal(refreshes, 1);

  const row = { dataset: {}, hidden: false };
  const ordinary = { role: "assistant", kind: "progress", text: "下一段", at: "now" };
  let disposed = 0;
  const painted = { row, shown: "下一段", renderer: { update() { assert.fail("repainted a complete bubble"); }, dispose() { disposed++; } } };
  Object.assign(view, {
    conversation: { id, messages: [], totalMessages: 0 },
    refreshVersion: 0, timeline: { scrollHeight: 100, scrollTop: 0, clientHeight: 100 },
    ensureStreamNode() { return painted; }, updateScrollButton() {},
    conversationCache: { invalidate() {} },
  });
  view.streamNodes.set(id, painted);
  view.onEvent({ type: "chat.streamReset", conversationId: id, remoteSequence: 103, stage: { index: 0, message: ordinary } });
  assert.equal(view.conversation.messages[0], ordinary);
  assert.equal(row.dataset.messageIndex, "0");
  assert.equal(row.hidden, false);
  assert.equal(disposed, 1);
  assert.equal(view.streamNodes.has(id), false);
  assert.equal(refreshes, 1, "a committed stage should not request the conversation again");

  view.timeline.querySelector = () => null;
  view.pendingSends = new Map();
  view.conversation.messages.push({ role: "user", text: "写一份杜甫笔记", at: "later" });
  const activity = { conversationId: id, toolCallId: "draft-tool", title: "杜甫笔记" };
  assert.equal(view.artifactActivity.has(id), false, "sending text does not invent a tool card");
  view.rememberArtifactActivity(activity);
  assert.equal(view.artifactActivity.get(id)?.get(activity.toolCallId), activity);
  view.rememberArtifactActivity({ ...activity, kind: "markdown" });
  assert.equal(view.artifactActivity.get(id)?.get(activity.toolCallId)?.kind, "markdown");
  view.artifactActivity.clear();

  const paintedRow = {};
  const opening = "我来按时间线梳理杜甫的一生。";
  view.streams.set(id, { text: opening, seq: 104 });
  view.ensureStreamNode = (_, text) => {
    assert.equal(text, opening);
    return { row: paintedRow };
  };
  assert.equal(view.findArtifactReply(id), paintedRow);
  view.streams.delete(id);
  view.conversation.messages.push({ role: "assistant", text: opening, at: "later" });
  view.timeline.querySelector = (selector) => {
    assert.equal(selector, '[data-message-index="2"]');
    return paintedRow;
  };
  assert.equal(view.findArtifactReply(id), paintedRow, "the committed opening remains the card anchor");
});

test("mobile supports multi-folder agentScopes, Office evaluation/blocks/plain-text copy, and LiveGuidance", async () => {
  const { agentFolders, formatAgentScope } = await import("./src/shared/agent-scopes.ts");
  assert.deepEqual(agentFolders({ role: "folder", scope: "工作", folders: ["工作", "项目/A"] }), ["工作", "项目/A"]);
  assert.equal(formatAgentScope({ role: "folder", scope: "工作", folders: ["工作", "项目/A"] }), "工作、项目/A");

  const { artifactOfficePreview, formatOfficeAsPlainText, wordSectionBlocks } = await import("./src/shared/artifacts.ts");
  const { evaluateExcelWorkbook, formatExcelEvalValue } = await import("./src/shared/excel-formula.ts");
  const book = artifactOfficePreview("excel", JSON.stringify({
    sheets: [{ name: "汇总", rows: [[10, 20, null]], formulas: { C1: "=SUM(A1:B1)" } }],
  }), "表");
  const evalMap = evaluateExcelWorkbook(book);
  assert.equal(formatExcelEvalValue(evalMap.get(0)?.get("C1")), "30");
  assert.match(formatOfficeAsPlainText("excel", JSON.stringify({
    sheets: [{ name: "汇总", rows: [["项目", "金额"], ["A", 30]] }],
  }), "表"), /项目\t金额/);

  const doc = artifactOfficePreview("word", JSON.stringify({
    title: "报告",
    sections: [{
      heading: "一",
      blocks: [
        { type: "paragraph", text: "前段" },
        { type: "image", image: { data: "data:image/png;base64,AAAA", width: 100, height: 80, alt: "插图" } },
        { type: "paragraph", text: "后段" },
      ],
    }],
  }), "报告");
  assert.deepEqual(wordSectionBlocks(doc.sections[0]).map((b) => b.type), ["paragraph", "image", "paragraph"]);

  const { build } = await import("esbuild");
  const output = await build({
    stdin: { contents: 'export { MobileChatView } from "./src/mobile/view.ts";', resolveDir: process.cwd() },
    bundle: true, platform: "browser", format: "cjs", external: ["obsidian"], write: false,
  });
  const mod = { exports: {} };
  const icons = [];
  const api = {
    Plugin: class {}, Component: class {}, ItemView: class {}, Modal: class {}, PluginSettingTab: class {},
    setIcon(_el, name) { icons.push(name); },
  };
  runInNewContext(output.outputFiles[0].text, {
    module: mod, exports: mod.exports, crypto: webcrypto, TextEncoder, TextDecoder,
    require(name) { assert.equal(name, "obsidian"); return api; },
  });
  const view = Object.create(mod.exports.MobileChatView.prototype);
  const attrs = {};
  Object.assign(view, {
    statusEl: { toggleClass() {}, hidden: false },
    statusTitle: { textContent: "", setText(v) { this.textContent = v; } },
    statusText: { textContent: "", hidden: false, setText(v) { this.textContent = v; } },
    homeMode: true, bottomNav: { hidden: false },
    retryButton: { hidden: true },
    header: { querySelector: () => null },
    responseStatus: null,
    plugin: { client: { connected: true, status: "已连接", credential: {} } },
    conversation: { id: "c1", status: "running", archive: undefined },
    input: { value: "", disabled: false, placeholder: "" },
    sendButton: { disabled: true, getAttribute(k) { return attrs[k]; }, setAttribute(k, v) { attrs[k] = v; } },
    attachmentEl: { empty() {} },
    pendingSends: new Map(),
    outbox: () => undefined,
    updateResponseStatus() {},
    shownAttachment: "",
    previousRunning: undefined,
  });
  view.controls();
  assert.equal(view.bottomNav.hidden, false);
  view.plugin.client.connected = false;
  view.plugin.client.isConnecting = true;
  view.controls();
  assert.equal(view.statusEl.hidden, true);
  view.plugin.client.isConnecting = false;
  view.controls();
  assert.equal(view.statusEl.hidden, false);
  view.plugin.client.connected = true;
  view.plugin.client.description = {};
  view.controls();
  assert.equal(view.bottomNav.hidden, false);
  assert.equal(icons.at(-1), "square");
  assert.equal(attrs["aria-label"], "停止电脑任务");
  view.input.value = "再补充一条要求";
  view.controls();
  assert.equal(icons.at(-1), "arrow-up");
  assert.equal(attrs["aria-label"], "补充到当前任务");
  assert.equal(view.sendButton.disabled, false);
});

test("long streams coalesce paints and preserve the reader's position", async () => {
  const { build } = await import("esbuild");
  const output = await build({
    entryPoints: ["src/mobile/view.ts"], bundle: true, platform: "browser",
    format: "cjs", external: ["obsidian"], write: false,
  });
  const module = { exports: {} };
  const api = { Plugin: class {}, Component: class {}, ItemView: class {}, Modal: class {}, PluginSettingTab: class {} };
  runInNewContext(output.outputFiles[0].text, {
    module, exports: module.exports, crypto: webcrypto, TextEncoder, TextDecoder, require: () => api,
  });
  const view = Object.create(module.exports.MobileChatView.prototype);
  const frames = [], paints = [];
  const win = { requestAnimationFrame(fn) { return frames.push(fn); } };
  const timeline = { ownerDocument: { defaultView: win }, scrollTop: 190, scrollHeight: 2000, clientHeight: 600 };
  const stream = { text: "x".repeat(17000) };
  Object.assign(view, {
    conversation: { id: "a" }, lastStreamPaint: 100, timeline, scrollButton: { hidden: true },
    streams: new Map([["a", stream]]), dirtyStreams: new Set(["a"]), delegationViews: new Map(),
    streamNodes: new Map([["a", { row: {}, shown: "", renderer: { isConnected: true, update(text) { paints.push(text); } } }]]),
  });
  view.scheduleStream();
  view.scheduleStream();
  assert.equal(frames.length, 1);
  frames.shift()(116);
  assert.equal(paints.length, 0);
  stream.text += "end";
  frames.shift()(150);
  assert.deepEqual(paints, [stream.text]);
  assert.equal(timeline.scrollTop, 190);
  assert.equal(view.scrollButton.hidden, false);
  timeline.scrollTop = 1390;
  stream.text += "!";
  view.dirtyStreams.add("a");
  view.flushStreams();
  assert.equal(timeline.scrollTop, timeline.scrollHeight);
});

test("directory preview is isolated by pairing and contains only display fields", async () => {
  const { readContacts, saveContacts } = await import("./src/mobile/contact-cache.ts");
  const store = new Map();
  const app = { loadLocalStorage: k => store.get(k), saveLocalStorage: (k, v) => store.set(k, v) };
  const pair = { hostId: "desktop", deviceId: "phone" };
  const agents = [{ id: "a", role: "manager", name: "总管", avatarBuiltinId: "coordinator",
    description: "private", prompt: "private", path: "private", avatar: "private/file.png" },
    { id: "b", role: "folder", name: "小红", avatar: "private/file.png" }];
  saveContacts(app, pair, agents);
  assert.doesNotMatch(JSON.stringify([...store.values()]), /private/);
  assert.deepEqual(readContacts(app, pair).map(a => a.avatar), ["builtin:coordinator", "小"]);
  assert.deepEqual(readContacts(app, { ...pair, deviceId: "other" }), []);
  assert.deepEqual(readContacts(app, { ...pair, hostId: "other" }), []);
  saveContacts(app, pair);
  assert.deepEqual(readContacts(app, pair), []);
  assert.deepEqual(readContacts({ loadLocalStorage() { throw Error("unavailable"); } }, pair), []);
});

test("paired cold start has a credential before view registration and never waits for the network", async () => {
  const module = { exports: {} };
  const api = { Plugin: class {}, Component: class {}, ItemView: class {}, Modal: class {}, PluginSettingTab: class {} };
  runInNewContext(bundle, {
    module, exports: module.exports, crypto: webcrypto, TextEncoder, TextDecoder, atob, URL,
    require: () => api,
  });
  const plugin = new module.exports.default();
  const pair = { endpoint: "https://example.invalid", deviceId: webcrypto.randomUUID(),
    hostId: webcrypto.randomUUID(), secret: Buffer.alloc(32).toString("base64url") };
  plugin.app = { secretStorage: { getSecret: () => JSON.stringify(pair) } };
  plugin.client.connect = () => new Promise(() => {});
  const registered = new Error("registration reached");
  plugin.registerView = () => {
    assert.equal(plugin.client.credential?.hostId, pair.hostId);
    assert.equal(plugin.client.connected, false);
    throw registered;
  };
  await assert.rejects(plugin.onload(), error => error === registered);
});

test("Make sends no reminder content to Shortcuts and accepts a matching response only once", async () => {
  const { ReminderBridge, SHORTCUT_NAME, REMINDER_ACTION } = await import("./src/mobile/reminder-bridge.ts");
  let data;
  const store = { loadLocalStorage: () => data, saveLocalStorage: (_, value) => { data = value; } };
  const bridge = new ReminderBridge(store);
  const vault = "工作 & 个人 + 20%";
  const request = new URL(bridge.start(vault));
  assert.equal(request.protocol, "shortcuts:");
  assert.equal(request.hostname, "x-callback-url");
  assert.equal(request.pathname, "/run-shortcut");
  assert.equal(request.searchParams.get("name"), SHORTCUT_NAME);
  assert.equal(request.searchParams.has("input"), false);
  assert.equal(bridge.start(vault), undefined);
  const callback = new URL(request.searchParams.get("x-success"));
  assert.equal(callback.hostname, REMINDER_ACTION);
  assert.equal(callback.searchParams.get("vault"), vault);
  const params = Object.fromEntries(callback.searchParams);
  assert.equal(bridge.receive({ ...params, nonce: "wrong", result: "OBOT" }), false);
  assert.equal(bridge.waiting, true);
  assert.equal(bridge.receive({ ...params, result: "OBOT\r\n拿快递 & 买咖啡\n<script>\n" }), true);
  assert.deepEqual(bridge.titles, ["拿快递 & 买咖啡", "<script>"]);
  assert.ok(bridge.verified);
  assert.equal(bridge.receive({ ...params, result: "OBOT" }), false);
  assert.doesNotMatch(JSON.stringify(data), /咖啡|script/);
  const restored = new ReminderBridge(store);
  assert.ok(restored.verified);
  assert.equal(restored.titles, undefined);
  restored.disconnect();
  assert.equal(data, null);
  bridge.dispose();
});

test("Make handles invalid results, cancellation, timeouts and unlink during a request", async () => {
  const { ReminderBridge, reminderTitles } = await import("./src/mobile/reminder-bridge.ts");
  assert.equal(reminderTitles(""), undefined);
  assert.equal(reminderTitles("OBOT\n" + "x\n".repeat(21)), undefined);
  assert.equal(reminderTitles("x".repeat(13000)), undefined);
  assert.deepEqual(reminderTitles("OBOT\n"), []);
  let saved;
  const store = { loadLocalStorage: () => saved, saveLocalStorage: (_, v) => { saved = structuredClone(v); } };
  const bridge = new ReminderBridge(store);
  for (const status of ["cancel", "error", "success"]) {
    const url = new URL(bridge.start("vault"));
    const params = new URL(url.searchParams.get("x-" + status)).searchParams;
    assert.equal(params.get("status"), status);
    bridge.receive(Object.fromEntries(params));
    assert.equal(bridge.verified, 0);
    assert.equal(bridge.waiting, false);
    assert.ok(bridge.message);
  }
  bridge.start("vault");
  const nonce = saved.pending.nonce;
  bridge.disconnect();
  assert.equal(bridge.receive({ nonce, status: "success", result: "OBOT\nx" }), false);
  saved = { pending: { nonce, expires: Date.now() - 1 } };
  const expired = new ReminderBridge(store);
  assert.equal(expired.waiting, false);
  bridge.start("vault");
  bridge.dispose();
  const restored = new ReminderBridge(store);
  assert.equal(restored.receive({ nonce: saved.pending.nonce, status: "success", result: "OBOT" }), true);
  assert.deepEqual(restored.titles, []);
  restored.dispose();
});
