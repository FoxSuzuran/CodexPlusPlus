const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const file = process.env.DAILY_SCRIPT || path.join(process.env.APPDATA || "", "Codex++/user_scripts/market-codex-daily-token-usage.js");
const source = fs.readFileSync(file, "utf8");

function fixture(body = "{}", mime = "application/json", script = source) {
  const listeners = new Map(), storage = new Map();
  const stats = { parses: 0, clones: 0 };
  const listen = (type, callback) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(callback);
  };
  const response = { headers: { get: () => mime }, clone() {
    stats.clones++;
    return { text: async () => body };
  } };
  class Xhr {
    open() {}
    send() {}
    addEventListener(type, callback) { this.listener = callback; }
    getResponseHeader() { return mime; }
  }
  class Socket {
    addEventListener(type, callback) { this.listener = callback; }
  }
  const document = {
    readyState: "loading", addEventListener() {}, removeEventListener() {},
    querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
    documentElement: { getAttribute: () => null },
  };
  const location = { href: "app://-/index.html", pathname: "/index.html" };
  const window = {
    location, fetch: async () => response, XMLHttpRequest: Xhr, WebSocket: Socket,
    addEventListener: listen, removeEventListener: (type, callback) => listeners.get(type)?.delete(callback),
    setTimeout: () => 1, clearTimeout() {}, clearInterval() {},
  };
  const context = vm.createContext({
    window, document, location, URL, Blob, console, atob, TextDecoder, Uint8Array,
    localStorage: {
      getItem: key => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key),
    },
    JSON: { stringify: JSON.stringify, parse(text) { stats.parses++; return JSON.parse(text); } },
  });
  vm.runInContext(script, context);
  const api = window.__codexDailyTokenUsage;
  api.__test.installStandaloneCapture();
  stats.parses = 0;
  return { window, api, stats, listeners, response, context,
    emit: (type, payload) => { for (const cb of listeners.get(type) || []) cb(type === "message" ? { data: payload } : { detail: payload }); },
    flush: () => new Promise(resolve => setImmediate(resolve)),
  };
}

const usage = id => ({
  id, model: "fixture-model", conversation_id: "fixture",
  usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
});
const turns = api => Object.values(api.__test.getRawState().days).flatMap(day => Object.values(day.turns || {}));
const nativeUsage = (threadId, total, extra = {}) => ({
  type: "mcp-notification", method: "thread/tokenUsage/updated",
  params: { threadId, turnId: "native-turn",
    tokenUsage: { total: { inputTokens: total * 2 / 3, outputTokens: total / 3,
      cachedInputTokens: total / 3, reasoningOutputTokens: total / 6, totalTokens: total },
    last: { inputTokens: 2, outputTokens: 1, totalTokens: 3 }, modelContextWindow: 272000 } },
  ...extra,
});
function historyRows(api, threadId, rows) {
  return api.__test.parseSessionUsagesFromJsonl([
    { type: "session_meta", payload: { id: threadId, timestamp: rows[0][0] } },
    ...rows.map(([timestamp, total, model = "fixture-model"]) => ({
      type: "token_count", timestamp, model,
      info: { total_token_usage: { input_tokens: total * 2 / 3, output_tokens: total / 3,
        cached_input_tokens: total / 3, reasoning_output_tokens: total / 6, total_tokens: total } },
    })),
  ].map(JSON.stringify).join("\n"));
}

function dailyBridge(f, list, read) {
  const listeners = new Map();
  f.window.codexPlus = {
    extension(apply) {
      const ctx = {
        get: name => name === "sessionQuery" ? { listSessions: async opts => opts.archived ? [] : list } : null,
        on: (name, handler) => listeners.set(name, handler),
        call: async (route, request) => {
          assert.equal(route, "/thread-usage-history");
          assert.equal(request.daily, true);
          return read(request.session_id);
        },
        dispose: () => listeners.clear(),
      };
      apply(ctx);
      return ctx;
    },
    call() { throw Error("Daily must use its extension context"); },
  };
  return listeners;
}

const now = () => new Date().toISOString();
const nativeRow = (f, input, model = "main", timestamp = now()) => ({
  dateKey: f.api.__test.getDateKey(Date.parse(timestamp)), timestamp, model, calls: 1,
  usage: { inputTokens: input, outputTokens: 10, totalTokens: input + 10,
    cachedInputTokens: input / 2, reasoningOutputTokens: 5 },
});
const answer = (id, rows) => ({ status: "ok", dailyVersion: 1, complete: true, session_id: id, rows });

test("daily host reconciles only covered sessions, replacing stale higher totals and live duplicates", async () => {
  const f = fixture();
  const list = ["a", "b", "a"].map(id => ({ id, updatedAt: Date.now() }));
  const calls = [];
  const rows = [nativeRow(f, 80), nativeRow(f, 50, "other")];
  const listeners = dailyBridge(f, list, id => {
    calls.push(id);
    return id === "b" ? { status: "failed", dailyVersion: 1 } : answer(id, rows);
  });
  for (const id of ["a","b"]) {
    for (const r of historyRows(f.api, id, [[now(), 300]])) f.api.__test.upsertHistorySessionUsage(r);
  }
  f.emit("message", nativeUsage("a", 330));
  await f.api.runHistoryBackfill();
  assert.equal(f.api.getSnapshot().total, 450);
  assert.equal(f.api.getSnapshot().cached, 165);
  assert.equal(f.api.getSnapshot().reasoning, 60);
  assert.equal(f.api.getHistoryBackfillStatus().lastResult.complete, false);
  assert.deepEqual(calls.sort(), ["a","b"]);
  f.emit("message", nativeUsage("a", 390));
  await f.api.runHistoryBackfill();
  assert.equal(f.api.getSnapshot().total, 450);
  rows.pop();
  await f.api.runHistoryBackfill();
  assert.equal(f.api.getSnapshot().total, 390);
  assert.equal(f.api.getSnapshot().calls, 2);
  assert.ok(listeners.size);
  f.api.destroy();
  assert.equal(listeners.size, 0);
});

test("a partial or malformed daily snapshot preserves the previous whole thread", async () => {
  const f = fixture(), list = [{ id: "a", updatedAt: Date.now() }];
  let reply = answer("a", [nativeRow(f, 100)]);
  dailyBridge(f, list, () => reply);
  await f.api.runHistoryBackfill();
  assert.equal(f.api.getSnapshot().total, 110);
  for (reply of [{ ...answer("a", [nativeRow(f, 20)]), complete: false },
    answer("b", [nativeRow(f, 80)]), answer("a", [{ ...nativeRow(f, 30), timestamp: "invalid" }]),
    { status: "pending", dailyVersion: 1 }, answer("a", [])]) {
    await f.api.runHistoryBackfill();
    assert.equal(f.api.getSnapshot().total, 110);
  }
});

test("a corrected local date moves the confirmed total and identical rows can be restored", async () => {
  const f = fixture(), prior = new Date();
  prior.setDate(prior.getDate() - 1);
  const old = nativeRow(f, 80, "main", prior.toISOString());
  const current = nativeRow(f, 80);
  let reply = answer("a", [old]);
  dailyBridge(f, ["a", "b"].map(id => ({ id, updatedAt: Date.now() })),
    id => id === "a" ? reply : answer(id, [old]));
  await f.api.runHistoryBackfill();
  assert.equal(f.api.getSnapshot(old.dateKey).total, 180);
  reply = { ...answer("a", [current]), complete: false };
  await f.api.runHistoryBackfill();
  assert.equal(f.api.getSnapshot(old.dateKey).total, 180);
  reply.complete = true;
  await f.api.runHistoryBackfill();
  assert.equal(f.api.getSnapshot(old.dateKey).total, 90);
  assert.equal(f.api.getSnapshot(old.dateKey).unconfirmedTokens, 90);
  assert.equal(f.api.getSnapshot().total, 90);
  reply = answer("a", [old]);
  await f.api.runHistoryBackfill();
  assert.equal(f.api.getSnapshot(old.dateKey).total, 180);
  assert.equal(f.api.getSnapshot(old.dateKey).unconfirmedTokens, 0);
  assert.equal(f.api.getSnapshot().total, 0);
});

test("only a complete catalog separates unconfirmed legacy captures, including old dates", async () => {
  const f = fixture(), list = [{ id: "a", updatedAt: Date.now() }];
  const prior = new Date();
  prior.setDate(prior.getDate() - 1);
  const day = f.api.__test.getDateKey(prior.getTime());
  for (const row of historyRows(f.api, "missing", [[now(), 300]])) f.api.__test.upsertHistorySessionUsage(row);
  for (const row of historyRows(f.api, "a", [[prior.toISOString(), 90]])) f.api.__test.upsertHistorySessionUsage(row);
  const listeners = dailyBridge(f, list, id => answer(id, [nativeRow(f, 20)]));
  await f.api.runHistoryBackfill();
  assert.equal(f.api.getSnapshot().total, 30);
  assert.equal(f.api.getSnapshot().unconfirmedTokens, 300);
  assert.equal(f.api.getSnapshot(day).total, 0);
  assert.equal(f.api.getSnapshot(day).unconfirmedTokens, 90);
  assert.equal(turns(f.api).length, 3);
  listeners.get("codex/turn/completed")({threadId:"missing"});
  f.api.refresh();
  await f.flush();
  assert.equal(f.api.getSnapshot().total, 60);
  assert.equal(f.api.getSnapshot().unconfirmedTokens, 0);
});

test("the last pending segment completes reconciliation without waiting for another catalog scan", async () => {
  const f = fixture();
  const list = ["a", "b"].map(id => ({ id, updatedAt: Date.now() }));
  let reads = 0;
  dailyBridge(f, list, id => {
    if (id === "a") return answer(id, [nativeRow(f, 20)]);
    if (++reads === 1) return { status: "pending", dailyVersion: 1, bytesRead: 128 };
    return answer(id, []);
  });
  for (const row of historyRows(f.api, "missing", [[now(), 300]])) f.api.__test.upsertHistorySessionUsage(row);
  await f.api.runHistoryBackfill();
  assert.equal(f.api.getHistoryBackfillStatus().lastResult.complete, false);
  assert.equal(f.api.getSnapshot().total, 330);
  f.api.refresh();
  await f.flush();
  assert.equal(reads, 2);
  assert.equal(f.api.getHistoryBackfillStatus().lastResult.complete, true);
  assert.equal(f.api.getSnapshot().unconfirmedTokens, 300);
  assert.equal(f.api.getSnapshot().total, 30);
});

test("a large catalog finishes under the old reader limit without replaying the first chunk", async () => {
  const f = fixture();
  const start = Date.now();
  const list = Array.from({ length: 12 }, (_, i) => ({ id: `big-${i}`, updatedAt: start }));
  const partial = new Map(), reads = new Map();
  let evicted = 0, peak = 0;
  dailyBridge(f, list, id => {
    reads.set(id, (reads.get(id) || 0) + 1);
    const pass = (partial.get(id) || 0) + 1;
    partial.delete(id);
    if (pass === 3) return answer(id, [nativeRow(f, 20)]);
    partial.set(id, pass);
    peak = Math.max(peak, partial.size);
    if (partial.size > 7) {
      partial.delete(partial.keys().next().value);
      evicted++;
    }
    return { status: "pending", dailyVersion: 1, bytesRead: 16777216 };
  });
  await f.api.runHistoryBackfill();
  assert.equal(f.api.getHistoryBackfillStatus().lastResult.complete, false);
  for (let i = 1; i <= 16; i++) {
    vm.runInContext(`Date.now = () => ${start + i * 5000}`, f.context);
    f.api.refresh();
    await f.flush();
  }
  assert.equal(evicted, 0);
  assert.ok(peak <= 3);
  assert.equal(reads.size, list.length);
  assert.deepEqual([...reads.values()], Array(list.length).fill(3));
  assert.equal(f.api.getHistoryBackfillStatus().lastResult.complete, true);
  assert.equal(f.api.getSnapshot().total, 30 * list.length);
});

test("a foreground session can jump ahead of the catalog backlog", async () => {
  const f = fixture();
  const list = Array.from({ length: 10 }, (_, i) => ({ id: `big-${i}`, updatedAt: Date.now() }));
  const calls = [];
  dailyBridge(f, list, id => {
    calls.push(id);
    return id === "big-9" ? answer(id, [nativeRow(f, 20)]) : { status: "pending", dailyVersion: 1, bytesRead: 1024 };
  });
  await f.api.runHistoryBackfill();
  assert.ok(!calls.includes("big-9"));
  f.window.codexPlus.currentSession = () => ({ id: "big-9" });
  calls.length = 0;
  f.api.refresh();
  await f.flush();
  assert.equal(calls[0], "big-9");
  assert.equal(f.api.getSnapshot().total, 30);
  assert.equal(f.api.getHistoryBackfillStatus().lastResult.complete, false);
});

test("legacy host recovers after stale catalog, observes local midnight and ignores duplicate totals", async () => {
  const f = fixture(), first = new Date();
  first.setDate(first.getDate() - 1);
  const prior = first.toISOString();
  const item = (time, before, input) => ({ observed_at: time, usage: { inputTokens: input, outputTokens: 10,
    cachedTokens: input / 2, totalTokens: input + 10, contextUsed: before + input + 10 } });
  const rows = [item(prior, 900, 90), item(now(), 1000, 40), item(now(), 1000, 40), item(prior, 900, 90)];
  dailyBridge(f, [], id => ({ status: "ok", session_id: id, history: rows }));
  f.window.__codexPlusSessionsCall = async (method, opts) => {
    assert.equal(method, "list");
    return { data: opts.archived ? [] : [{ id: "legacy", model: "m", updatedAt: Date.now() }] };
  };
  await f.api.runHistoryBackfill();
  assert.equal(f.api.getSnapshot().total, 50);
  assert.equal(f.api.getSnapshot().calls, 1);
  assert.equal(f.api.getSnapshot(f.api.__test.getDateKey(+first)).total, 100);
  assert.equal(f.api.getHistoryBackfillStatus().lastResult.complete, false);
});

test("destroying a pending daily read prevents a late update", async () => {
  const f = fixture();
  let resolve;
  dailyBridge(f, [{ id: "test", updatedAt: Date.now() }], () => new Promise(done => { resolve = done; }));
  const pending = f.api.runHistoryBackfill();
  await f.flush();
  f.api.destroy();
  resolve(answer("test", [nativeRow(f, 80)]));
  await pending;
  assert.equal(f.api.getSnapshot().total, 0);
});

test("idle refresh does not rescan tool cards", () => {
  const f = fixture();
  let scans = 0;
  f.context.document.querySelectorAll = selector => {
    if (selector.includes("exec-shell-body")) scans++;
    return [];
  };
  for (let n = 0; n < 60; n++) f.api.refresh();
  assert.equal(scans, 0);
});

test("changing or clearing a price recalculates cached days without changing tokens", async () => {
  const f = fixture(), prior = new Date();
  prior.setDate(prior.getDate() - 1);
  const rows = [nativeRow(f, 100, "my-model"), nativeRow(f, 200, "my-model", prior.toISOString())];
  dailyBridge(f, [{ id: "a", updatedAt: Date.now() }], id => answer(id, rows));
  await f.api.runHistoryBackfill();
  const yesterday = rows[1].dateKey;
  assert.equal(f.api.getSnapshot().cost, 0);
  assert.equal(f.api.getSnapshot(yesterday).cost, 0);
  f.api.setModelPrice("my-model", { input: 2, cachedInput: 1, output: 4, reasoning: 2 });
  assert.equal(f.api.getSnapshot().cost, 180 / 1e6);
  assert.equal(f.api.getSnapshot(yesterday).cost, 330 / 1e6);
  f.api.clearModelPrice("my-model");
  assert.equal(f.api.getSnapshot().cost, 0);
  assert.equal(f.api.getSnapshot().total, 110);
});

test("100 tool cards in one turn use one lookup and keep independent identities", () => {
  const f = fixture(), turn = { getAttribute: () => "turn" };
  const cards = Array.from({ length: 100 }, () => ({
    closest: selector => selector === "[data-turn-key]" ? turn : null,
    getAttribute: name => name === "data-testid" ? "exec-shell-body" : null,
  }));
  let queries = 0;
  turn.querySelectorAll = f.context.document.querySelectorAll = () => { queries++; return cards; };
  const events = f.api.__test.extractDomToolCallEvents();
  assert.equal(new Set(events.map(event => event.id)).size, 100);
  assert.equal(queries, 1);
});

test("daily deduplication preserves expiry boundaries and out-of-order timestamps", () => {
  const model = new Map();
  const script = source.replace("    __test: {", "    __test: { createRecentKeyFilter,");
  const seen = fixture("{}", "application/json", script).api.__test.createRecentKeyFilter(3000);
  function check(key, now) {
    for (const [id, time] of model) if (now - time > 12000) model.delete(id);
    const duplicate = model.has(key);
    if (!duplicate) model.set(key, now);
    assert.equal(seen(key, now), duplicate, `${key} at ${now}`);
  }
  check("first", 20000);
  check("earlier", 1000);
  check("earlier", 13000);
  check("earlier", 13001);
  check("first", 32000);
  check("first", 32001);
  for (let i = 0; i < 5000; i++) {
    check(`key-${i % 89}`, 40000 + 57 * i - ((i * 131) % 15000));
  }
});

test("replaying a large tool batch skips expiry walks and preserves the event count", () => {
  const script = source.replace("    const keys = new Map();", `    const keys = new Map();
    keys[Symbol.iterator] = function* () {
      window.visited = (window.visited || 0) + keys.size;
      yield* this.entries();
    };`);
  assert.notEqual(script, source);
  const { api, window } = fixture("{}", "application/json", script);
  const t = Date.now();
  const record = (id, timestamp) => api.__test.recordToolCall({ name: "exec_command", id, timestamp });
  for (let i = 0; i < 1024; i++) assert.equal(record(`call-${i}`, t), true);
  for (let i = 0; i < 1024; i++) assert.equal(record(`call-${i}`, t + 12000), false);
  assert.equal(window.visited || 0, 0);
  assert.equal(record("next", t + 12001), true);
  assert.equal(window.visited, 1024);
  const days = Object.values(api.__test.getRawState().days);
  assert.equal(days.reduce((sum, day) => sum + Object.keys(day.toolEvents).length, 0), 1025);
});

test("host notifications are coalesced and a background session can finish while the active one is idle", async () => {
  const f = fixture(), reads = [], sessions = ["a", "b"].map(id => ({ id, updatedAt: Date.now() }));
  let input = 10;
  const listeners = dailyBridge(f, sessions, id => {
    reads.push(id);
    return answer(id, [nativeRow(f, id === "a" ? 50 : input)]);
  });
  f.window.codexPlus.currentSession = () => ({ id: "local:a" });
  await f.api.runHistoryBackfill();
  assert.equal(f.api.getSnapshot().total, 80);
  input = 80;
  for (let i = 0; i < 40; i++) listeners.get("codex/thread/tokenUsage/updated")({ threadId: "local:b" });
  f.context.document.visibilityState = "hidden";
  f.api.refresh();
  await f.flush();
  assert.equal(reads.length, 2);
  f.context.document.visibilityState = "visible";
  f.api.refresh();
  f.api.refresh();
  await f.flush();
  assert.deepEqual(reads, ["a", "b", "b"]);
  assert.equal(f.api.getSnapshot().total, 150);
});

test("a cached reply after a background notification and a failed read are retried without a list change", async () => {
  const f = fixture();
  const start = Date.now();
  const reads = { cached: 0, failed: 0, idle: 0 };
  const listeners = dailyBridge(f, Object.keys(reads).map(id => ({ id, updatedAt: start })), id => {
    reads[id]++;
    if (id === "failed" && reads[id] === 2) throw new Error("file busy");
    return answer(id, [nativeRow(f, reads[id] > 2 ? 90 : 10)]);
  });
  await f.api.runHistoryBackfill();
  for (const threadId of ["cached", "failed"]) listeners.get("codex/turn/completed")({ threadId });
  f.api.refresh();
  await f.flush();
  assert.equal(f.api.getSnapshot().total, 60);
  assert.equal(f.api.getHistoryBackfillStatus().lastResult.complete, false);
  for (const delay of [2000, 5000, 12500, 26000]) {
    vm.runInContext(`Date.now = () => ${start + delay}`, f.context);
    f.api.refresh();
    await f.flush();
    if (delay === 2000) assert.equal(reads.cached, 2);
  }
  assert.deepEqual(reads, { cached: 3, failed: 3, idle: 1 });
  assert.equal(f.api.getSnapshot().total, 220);
  assert.equal(f.api.getHistoryBackfillStatus().lastResult.complete, true);
});

test("twelve sessions share two readers and notices during an outstanding read are retained", async () => {
  const f = fixture(), ids = Array.from({ length: 12 }, (_, i) => `thread-${i}`);
  const counts = new Map();
  let peak = 0, active = 0, release;
  const listeners = dailyBridge(f, ids.map(id => ({ id, updatedAt: Date.now() })), async id => {
    const n = (counts.get(id) || 0) + 1;
    counts.set(id, n);
    peak = Math.max(++active, peak);
    if (id === ids[0] && n === 1) await new Promise(done => { release = done; });
    await f.flush();
    active--;
    return answer(id, [nativeRow(f, n * 10)]);
  });
  const pending = f.api.runHistoryBackfill();
  await f.flush();
  for (let n = 0; n < 120; n++) listeners.get("codex/thread/tokenUsage/updated")({ threadId: ids[0] });
  release();
  await pending;
  f.api.refresh();
  await f.flush();
  await f.flush();
  assert.equal(peak, 2);
  assert.equal(counts.get(ids[0]), 2);
  assert.equal([...counts.values()].reduce((a,b) => a + b), 13);
  assert.equal(f.api.getSnapshot().total, 250);
  assert.equal(f.api.getSnapshot().calls, 12);
});

test("native app-server notifications decode tokenUsage.total, not tokenUsage.last", () => {
  const f = fixture(), payload = nativeUsage("native", 90);
  const candidates = f.api.__test.findUsageCandidates(payload);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].usage.total, 90);
  assert.equal(candidates[0].usage.cached, 30);
  assert.equal(candidates[0].nativeCumulative, true);
  assert.equal(candidates[0].conversationKey, "native");
});

test("native live deltas grow beside history; replay, stale totals and partial backfill do not double count", () => {
  const f = fixture(), now = new Date().toISOString();
  for (const row of historyRows(f.api, "native", [[now, 30]])) f.api.__test.upsertHistorySessionUsage(row);
  for (const total of [60, 60, 45, 90]) f.emit("message", nativeUsage("native", total));
  assert.equal(f.api.getSnapshot().total, 90);
  assert.equal(f.api.getSnapshot().calls, 3);
  assert.equal(f.api.getSnapshot().cached, 30);
  assert.equal(turns(f.api).length, 3);
  for (const row of historyRows(f.api, "native", [[now, 30], [now, 60]])) f.api.__test.upsertHistorySessionUsage(row);
  assert.equal(f.api.getSnapshot().total, 90);
  assert.equal(turns(f.api).length, 2);
  for (const row of historyRows(f.api, "native", [[now, 30], [now, 60], [now, 90]])) f.api.__test.upsertHistorySessionUsage(row);
  assert.equal(f.api.getSnapshot().total, 90);
  assert.equal(turns(f.api).length, 1);
  f.emit("message", nativeUsage("native", 120));
  assert.equal(f.api.getSnapshot().total, 120);
});

test("another thread's later history watermark cannot delete uncovered native usage", () => {
  const f = fixture(), now = Date.now(), dateKey = f.api.__test.getDateKey(now);
  for (const row of historyRows(f.api, "native-a", [[new Date(now - 10000).toISOString(), 30]])) {
    f.api.__test.upsertHistorySessionUsage(row);
  }
  f.emit("message", nativeUsage("native-a", 60));
  for (const row of historyRows(f.api, "native-b", [[new Date(now + 10000).toISOString(), 60]])) {
    f.api.__test.upsertHistorySessionUsage(row);
  }
  f.api.__test.markHistoryCoverageComplete([dateKey]);
  f.api.__test.pruneSupersededUsageTurns([dateKey]);
  assert.equal(f.api.getSnapshot().total, 120);
  f.emit("message", nativeUsage("native-a", 90));
  assert.equal(f.api.getSnapshot().total, 150);
});

test("a long session's prior-day tokens are excluded from today's live updates", () => {
  const f = fixture(), now = new Date(), yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  yesterday.setHours(23, 0, 0, 0);
  const today = f.api.__test.getDateKey(now.getTime());
  const prior = f.api.__test.getDateKey(yesterday.getTime());
  for (const row of historyRows(f.api, "long", [[yesterday.toISOString(), 900], [now.toISOString(), 930]])) {
    f.api.__test.upsertHistorySessionUsage(row);
  }
  f.emit("message", nativeUsage("long", 960));
  assert.equal(f.api.getSnapshot(today).total, 60);
  assert.equal(f.api.getSnapshot(prior).total, 900);
});

test("native notifications in nested string envelopes use one decode and keep model attribution", () => {
  const f = fixture(), now = new Date().toISOString();
  for (const row of historyRows(f.api, "nested-native", [[now, 30]])) f.api.__test.upsertHistorySessionUsage(row);
  f.stats.parses = 0;
  f.emit("message", JSON.stringify({ data: nativeUsage("nested-native", 60) }));
  assert.equal(f.stats.parses, 1);
  assert.equal(f.api.getSnapshot().total, 60);
  assert.equal(f.api.getSnapshot().models[0].model, "fixture-model");
});

test("destroyed captures cannot change persisted totals", () => {
  const f = fixture();
  f.api.destroy();
  assert.equal(f.api.__test.processCapturePayload(usage("after-destroy"), "test"), false);
  assert.equal(turns(f.api).length, 0);
});

test("a forked thread resolves its actual rollout once and continues with live deltas", async () => {
  const f = fixture(), now = new Date().toISOString(), requests = [];
  const threadId = "01a11927-0be9-7e51-b2cd-bfb061d5577f";
  const forkId = "01a11983-a0cf-7412-99a1-1614bef06d05";
  const actualPath = `C:\\Users\\fixture\\.codex\\sessions\\2026\\10\\08\\rollout-original-${threadId}_${forkId}.jsonl`;
  const history = [
    { type: "session_meta", payload: { id: forkId, timestamp: now } },
    { type: "token_count", timestamp: now, model: "fixture-model",
      info: { total_token_usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 } } },
  ].map(JSON.stringify).join("\n");
  f.window.electronBridge = { sendMessageFromView(message) {
    requests.push(message.request);
    const { id, method, params } = message.request;
    if (method === "fs/readFile") assert.equal(params.path, actualPath);
    f.emit("message", { type: "mcp-response", hostId: "local", message: {
      id, result: method === "thread/read"
        ? { thread: { id: threadId, path: actualPath } }
        : { dataBase64: Buffer.from(history).toString("base64") },
    } });
    return Promise.resolve();
  } };
  f.emit("message", nativeUsage(threadId, 60));
  await f.flush(); await f.flush();
  assert.equal(f.api.getSnapshot().total, 60);
  f.emit("message", nativeUsage(threadId, 90));
  assert.equal(f.api.getSnapshot().total, 90);
  assert.deepEqual(requests.map(r => r.method), ["thread/read", "fs/readFile"]);
  assert.equal(f.listeners.get("message").size, 1);
  assert.ok(turns(f.api).every(t => t.conversationKey === threadId));
});

test("destroy cancels pending native history listeners and ignores late results", async () => {
  const f = fixture();
  let request;
  f.window.electronBridge = { sendMessageFromView(message) {
    request = message.request;
    return Promise.resolve();
  } };
  f.emit("message", nativeUsage("unread", 60));
  await f.flush();
  assert.equal(f.listeners.get("message").size, 2);
  f.api.destroy();
  assert.equal(f.listeners.get("message").size, 0);
  f.emit("message", { type: "mcp-response", hostId: "local", message: {
    id: request.id, result: { thread: { id: "unread", path: "/unused.jsonl" } },
  } });
  await f.flush();
  assert.equal(turns(f.api).length, 0);
});

test("simultaneous new tasks queue bounded history reads and retain the newest pending usage", async () => {
  const f = fixture(), reads = [];
  f.window.electronBridge = { sendMessageFromView({ request }) {
    const { id, method, params } = request;
    const reply = result => f.emit("message", {
      type: "mcp-response", hostId: "local", message: { id, result },
    });
    if (method === "thread/read") {
      reply({ thread: { id: params.threadId, path: `/sessions/${params.threadId}.jsonl` } });
    } else {
      reads.push(() => {
        const threadId = params.path.split("/").pop().replace(".jsonl", "");
        const history = [
          { type: "session_meta", payload: { id: threadId, timestamp: new Date().toISOString() } },
          { type: "token_count", timestamp: new Date().toISOString(), model: "fixture-model",
            info: { total_token_usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 } } },
        ].map(JSON.stringify).join("\n");
        reply({ dataBase64: Buffer.from(history).toString("base64") });
      });
    }
    return Promise.resolve();
  } };
  for (const id of ["new-a", "new-b", "new-c", "new-d"]) f.emit("message", nativeUsage(id, 60));
  f.emit("message", nativeUsage("new-a", 90));
  await f.flush(); await f.flush();
  assert.equal(reads.length, 2);
  reads[0](); reads[1]();
  await f.flush(); await f.flush();
  assert.equal(reads.length, 4);
  reads[2](); reads[3]();
  await f.flush(); await f.flush();
  assert.equal(f.api.getSnapshot().total, 270);
  assert.equal(f.listeners.get("message").size, 1);
});

test("invalid and oversized native history cannot become a complete usage baseline", async () => {
  for (const result of [{}, { dataBase64: Buffer.alloc(129).toString("base64") }]) {
    const f = fixture("{}", "application/json",
      source.replace("const HISTORY_MAX_SESSION_BYTES = 128 * 1024 * 1024;",
        "const HISTORY_MAX_SESSION_BYTES = 128;"));
    f.window.electronBridge = { sendMessageFromView({ request: { id, method } }) {
      f.emit("message", { type: "mcp-response", hostId: "local", message: {
        id, result: method === "thread/read"
          ? { thread: { id: "invalid", path: "/invalid.jsonl" } } : result,
      } });
      return Promise.resolve();
    } };
    f.emit("message", nativeUsage("invalid", 600));
    await f.flush(); await f.flush();
    assert.equal(f.api.getSnapshot().total, 0);
    assert.equal(f.listeners.get("message").size, 1);
  }
});

test("switching to an external source while native history is pending suppresses its late capture", async () => {
  const f = fixture();
  let pending;
  f.window.electronBridge = { sendMessageFromView({ request }) {
    pending = request;
    return Promise.resolve();
  } };
  f.emit("message", nativeUsage("pending-native", 60));
  await f.flush();
  f.window.__codexTokenUsage = { export: () => ({ turns: [{
    turnId: "external", model: "fixture-model", createdAt: new Date().toISOString(),
    usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 },
  }] }) };
  f.api.__test.syncFromSource();
  f.emit("message", { type: "mcp-response", hostId: "local", message: {
    id: pending.id, result: { thread: { id: "pending-native", path: "/pending.jsonl" } },
  } });
  await f.flush();
  const history = [
    { type: "session_meta", payload: { id: "pending-native", timestamp: new Date().toISOString() } },
    { type: "token_count", timestamp: new Date().toISOString(), model: "fixture-model",
      info: { total_token_usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 } } },
  ].map(JSON.stringify).join("\n");
  f.emit("message", { type: "mcp-response", hostId: "local", message: {
    id: pending.id, result: { dataBase64: Buffer.from(history).toString("base64") },
  } });
  await f.flush(); await f.flush();
  assert.equal(f.api.__test.getSourceMode(), "external");
  assert.equal(f.api.getSnapshot().total, 30);
});

test("fetch rejects assets and binary/code MIME before cloning, keeps original response", async () => {
  for (const [url, mime] of [
    ["app://-/assets/codex.js", "text/javascript"],
    ["https://codex.example/assets/data", "application/json"],
    ["https://codex.example/api/responses", "application/javascript"],
    ["https://codex.example/api/chat", "text/css"],
    ["https://codex.example/api/chat", "image/svg+xml"],
    ["https://codex.example/api/chat", "text/html"],
  ]) {
    const f = fixture(JSON.stringify(usage("skip")), mime);
    assert.equal(await f.window.fetch(url), f.response);
    await f.flush();
    assert.equal(f.stats.clones, 0, `${url} ${mime}`);
    assert.equal(f.stats.parses, 0);
  }
});

test("JSON MIME, vendor JSON and known text/unknown MIME endpoints remain captured", async () => {
  for (const [url, mime] of [
    ["https://relay.example/rpc", "application/json; charset=utf-8"],
    ["https://relay.example/rpc", "application/vnd.api+json"],
    ["https://relay.example/responses", "text/plain"],
    ["https://relay.example/responses", ""],
  ]) {
    const f = fixture(JSON.stringify(usage("accepted")), mime);
    await f.window.fetch(url); await f.flush();
    assert.equal(f.stats.clones, 1);
    assert.equal(f.stats.parses, 1);
    assert.equal(turns(f.api).length, 1);
  }
});

test("one JSON decode is shared by usage, model and tool processors; replay does not double count", () => {
  const f = fixture();
  const payload = { ...usage("one"), output: [{ type: "function_call", id: "tool-one", name: "fixture_tool", arguments: "{}" }] };
  const text = JSON.stringify(payload);
  f.api.__test.processCapturePayload(text, "test");
  assert.equal(f.stats.parses, 1);
  const before = JSON.stringify(f.api.getSnapshot());
  f.api.__test.processCapturePayload(text, "test");
  assert.equal(f.stats.parses, 2);
  assert.equal(JSON.stringify(f.api.getSnapshot()), before);
  assert.equal(turns(f.api).length, 1);
});

test("SSE and NDJSON preserve every usage frame without three decoding passes", async () => {
  for (const [mime, body] of [
    ["text/event-stream", `data: ${JSON.stringify(usage("sse-a"))}\n\ndata: ${JSON.stringify(usage("sse-b"))}\n\ndata: [DONE]`],
    ["application/x-ndjson", `${JSON.stringify(usage("ndjson-a"))}\n${JSON.stringify(usage("ndjson-b"))}`],
  ]) {
    const f = fixture(body, mime);
    await f.window.fetch("https://relay.example/rpc"); await f.flush();
    assert.equal(f.stats.parses, mime === "text/event-stream" ? 2 : 3);
    assert.equal(turns(f.api).length, 2);
  }
});

test("ordinary streaming text does not throw JSON parse errors", () => {
  const f = fixture();
  for (let i = 0; i < 100; i++) {
    f.emit("message", { type: "mcp-notification", method: "item/agentMessage/delta",
      params: { threadId: "fixture", delta: "ordinary prose without JSON\nmore text" } });
  }
  assert.equal(f.stats.parses, 0);
  assert.equal(turns(f.api).length, 0);
});

test("nested JSON bodies decode once per message and never reuse another message's cache", () => {
  const f = fixture();
  const payload = { body: JSON.stringify(usage("cached-body")) };
  f.api.__test.processCapturePayload(payload, "test");
  assert.equal(f.stats.parses, 1);
  assert.equal(turns(f.api).length, 1);
  const before = f.stats.parses;
  f.api.__test.processCapturePayload(payload, "test");
  assert.equal(f.stats.parses, before + 1);
  assert.equal(turns(f.api).length, 1);
});

test("XHR uses the same filter; native socket delivery and usage parsing remain intact", () => {
  const skipped = fixture(JSON.stringify(usage("xhr-skipped")), "text/javascript");
  const xhr = new skipped.window.XMLHttpRequest();
  xhr.open("GET", "app://-/assets/native.js"); xhr.send(); xhr.responseText = "{}"; xhr.listener();
  assert.equal(skipped.stats.parses, 0);
  const f = fixture(JSON.stringify(usage("xhr-ok")));
  const valid = new f.window.XMLHttpRequest();
  valid.open("GET", "https://relay.example/responses"); valid.send(); valid.responseText = JSON.stringify(usage("xhr-ok")); valid.listener();
  const socket = new f.window.WebSocket("wss://relay.example");
  socket.listener({ data: JSON.stringify(usage("socket-ok")) });
  assert.equal(f.stats.parses, 2);
  assert.equal(turns(f.api).length, 2);
});

test("one listener per message source, repeated installation is idempotent, destroy removes both", () => {
  const f = fixture();
  f.api.__test.installStandaloneCapture();
  assert.equal(f.listeners.get("message").size, 1);
  assert.equal(f.listeners.get("codex-message-from-view").size, 1);
  f.emit("message", JSON.stringify(usage("message")));
  f.emit("codex-message-from-view", JSON.stringify(usage("codex-message")));
  assert.equal(f.stats.parses, 2);
  assert.equal(turns(f.api).length, 2);
  f.api.destroy();
  assert.equal(f.listeners.get("message").size, 0);
  assert.equal(f.listeners.get("codex-message-from-view").size, 0);
});

test("nested envelopes and capture size limit retain existing behavior", () => {
  const f = fixture();
  f.api.__test.processCapturePayload({ data: { response: usage("nested") } }, "nested");
  assert.equal(turns(f.api).length, 1);
  f.stats.parses = 0;
  assert.equal(f.api.__test.processCapturePayload("x".repeat(2_000_001), "oversized"), false);
  assert.equal(f.stats.parses, 0);
});

test("external usage suppresses duplicate capture and empty external sources fall back", () => {
  const f = fixture();
  f.window.__codexTokenUsage = { export: () => ({ turns: [{
    turnId: "external", model: "fixture-model", createdAt: new Date().toISOString(),
    usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
  }] }) };
  f.api.__test.syncFromSource();
  assert.equal(f.api.__test.getSourceMode(), "external");
  assert.equal(f.api.__test.isCaptureInstalled(), false);
  f.emit("message", JSON.stringify(usage("ignored-external")));
  assert.equal(turns(f.api).length, 1);
  f.window.__codexTokenUsage.export = () => ({ turns: [] });
  for (let i = 0; i < 4; i++) f.api.__test.syncFromSource();
  assert.equal(f.api.__test.getSourceMode(), "standalone");
  assert.equal(f.listeners.get("message").size, 1);
  f.emit("message", JSON.stringify(usage("fallback")));
  assert.equal(turns(f.api).length, 2);
});

test("history JSONL cumulative backfill stays idempotent", () => {
  const f = fixture(), timestamp = new Date().toISOString();
  const text = [
    { type: "session_meta", payload: { id: "history", timestamp } },
    ...[30, 60].map(total => ({
      type: "token_count", timestamp, model: "fixture-model",
      info: { total_token_usage: { input_tokens: total / 3, output_tokens: total * 2 / 3, total_tokens: total } },
    })),
  ].map(JSON.stringify).join("\n");
  const groups = f.api.__test.parseSessionUsagesFromJsonl(text);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].usage.total, 60);
  f.api.__test.upsertHistorySessionUsage(groups[0]);
  const before = JSON.stringify(f.api.getSnapshot());
  f.api.__test.upsertHistorySessionUsage(groups[0]);
  assert.equal(JSON.stringify(f.api.getSnapshot()), before);
  assert.equal(turns(f.api).length, 1);
});
