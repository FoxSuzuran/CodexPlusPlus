// 只回放合成事件，隔离用户数据和所有真实桥接调用。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const file = process.env.TOKENLENS_SCRIPT ||
  path.join(process.env.APPDATA, "Codex++/user_scripts/market-tokenlens-for-codex.js");

async function exercise(browser, filename, baseline) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: `<html lang="en"><body>
    <div data-app-shell-active-page="false" style="display:none">
      <div data-composer-surface-variant><textarea></textarea></div>
    </div>
    <main data-app-shell-active-page="true"><div data-codex-composer-root data-composer-placement="thread">
      <span data-above-composer-conversation-id="local:current-thread"></span>
      <div data-composer-surface-variant><textarea></textarea></div>
    </div></main></body></html>` }));
  await page.goto("https://fixture.invalid/");
  const source = fs.readFileSync(filename, "utf8").replace(
    "function codexPlusUsageTurnSnapshot(turn, now) {",
    "function codexPlusUsageTurnSnapshot(turn, now) { window.metrics.snapshots++;"
  ).replace("function codexPlusUsagePositionPopover() {",
    "function codexPlusUsagePositionPopover() { window.metrics.positions++;");
  assert.ok(source.includes("window.metrics.snapshots++") && source.includes("window.metrics.positions++"));
  const result = await page.evaluate(async ({ source, baseline }) => {
    const check = (ok, message) => { if (!ok) throw Error(message); };
    const threadId = "current-thread";
    const state = window.metrics = { snapshots: 0, positions: 0, geometry: 0, hiddenCards: 0, lookups: 0 };
    const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
    let hidden = false;
    Object.defineProperty(document, "hidden", { get: () => hidden });
    const visibility = value => {
      hidden = value;
      document.dispatchEvent(new Event("visibilitychange"));
    };
    for (const card of document.querySelectorAll("[data-composer-surface-variant]")) {
      const original = card.getClientRects.bind(card);
      card.getClientRects = () => {
        state.geometry++;
        if (card.closest('[data-app-shell-active-page="false"]')) state.hiddenCards++;
        return original();
      };
    }
    const listeners = new Map(), requests = [];
    const service = { measurementVersion: 1, cached() {
      state.lookups++;
      return { decodeSpeed: 42, cache: 50, contextTokens: 300, modelContextWindow: 1000 };
    } };
    window.__codexPlusRemoteSessionRecoveryDispatcher = {
      subscribe(name, handle) { listeners.set(name, handle); return () => listeners.delete(name); },
    };
    window.codexPlus = {
      extension(fn) { fn({ get: name => name === "codexpp.usage" ? service : null, call: (route, payload) => {
        if (route === "/settings/public") return Promise.resolve({ codexAppUsageStatusLine: true });
        check(route === "/thread-usage-history", "unexpected call");
        return new Promise(resolve => requests.push({ id: payload.session_id, resolve }));
      } }); },
      call() { throw Error("TokenLens must call through its own extension context"); },
    };
    // 独立执行脚本，禁用详情里的外部数据源。
    const marker = "async function codexPlusUsageRefreshMagpieUsage(force = false) {";
    check(source.includes(marker), "missing usage stub target");
    new Function(source.replace(marker, marker + "return {ok:true};"))();
    const api = window.__codexPlusThroughputStatusLineRuntime;
    const tick = async () => {
      api.sync();
      await new Promise(r => setTimeout(r, 12));
      await nextFrame();
    };
    await tick();
    check(listeners.size === 8, "event registration");
    const send = (method, data, id = threadId) => listeners.get(method)({ threadId: id, turnId: "one", ...data });
    const tool = i => send("item/completed", { item: { id: `cmd-${i}`, type: "commandExecution", durationMs: 7 } });
    send("turn/started", { turn: { id: "one" } });
    const bar = () => document.getElementById("codex-plus-throughput-statusline");
    check(bar()?.isConnected, "missing status bar");
    await nextFrame();
    const durations = [];
    for (let i = 0; i < 600; i++) tool(i);
    await nextFrame();
    state.snapshots = state.lookups = 0;
    for (let block = 0; block < 7; block++) {
      const start = performance.now();
      for (let i = 0; i < 60; i++) tool(600 + block * 60 + i);
      durations.push(performance.now() - start);
      await nextFrame();
    }
    const result = { snapshots: state.snapshots, lookups: state.lookups, medianMs: durations.sort((a,b) => a-b)[3],
      hiddenCards: state.hiddenCards };
    if (!baseline) {
      check(!result.snapshots && !result.lookups && !result.hiddenCards, "collapsed details performed extra work");
      document.documentElement.lang = "zh-CN";
      await tick();
      check(bar().getAttribute("aria-label").includes("吞吐"), "locale did not refresh");
      document.documentElement.lang = "en";
      await tick();
      send("turn/completed", { turn: { id: "one" } }, "another-thread");
      await nextFrame();
      check(!requests.length, "a background turn reloaded the foreground history");
    }
    visibility(true);
    state.geometry = state.lookups = state.snapshots = 0;
    for (let i = 0; i < 5; i++) {
      tool(1020 + i);
      await tick();
    }
    result.background = { geometry: state.geometry, lookups: state.lookups, snapshots: state.snapshots };
    visibility(false);
    await new Promise(r => setTimeout(r, 20));
    if (!baseline) {
      check(!result.background.geometry && !result.background.lookups && !result.background.snapshots, "hidden timer");
      check(state.geometry === 1, "visibility return must refresh the active composer once");
    }
    const usage = { inputTokens: 80, outputTokens: 20, cachedInputTokens: 40, totalTokens: 100 };
    for (let i = 0; i < 100; i++) send("thread/tokenUsage/updated", { tokenUsage: { total: usage, last: usage } });
    await nextFrame();
    const speed = bar().querySelector("button");
    check(speed.textContent.includes("42"), "throughput missing");
    speed.click();
    await nextFrame();
    const popup = document.getElementById("codex-plus-throughput-popover");
    check(popup && !popup.hidden, "missing popover");
    popup.querySelector('[data-role="tool-toggle"]').click();
    const toolText = popup.querySelector(".codex-plus-throughput-tool-row")?.textContent;
    check(toolText?.replaceAll(",", "").includes("1025"), "tool count mismatch " + toolText);
    result.tools = 1025;
    const rect = speed.getBoundingClientRect.bind(speed);
    let reads = 0;
    speed.getBoundingClientRect = () => { reads++; return rect(); };
    const { x, y } = rect();
    for (let i = 0; i < 120; i++) {
      document.dispatchEvent(new PointerEvent("pointermove", { clientX: x + 1, clientY: y + 1 }));
    }
    await nextFrame();
    result.pointerReads = reads;
    if (!baseline) check(reads === 1, "unbatched pointer events");
    state.positions = 0;
    for (let i = 0; i < 120; i++) window.dispatchEvent(new Event("scroll"));
    await nextFrame();
    result.positions = state.positions;
    if (!baseline) {
      check(state.positions === 1, "unbatched scroll");
      const indicator = document.querySelector("[data-above-composer-conversation-id]");
      const switchTo = async id => {
        indicator.setAttribute("data-above-composer-conversation-id", id);
        await tick();
        bar().querySelector("button").click();
        await nextFrame();
      };
      await switchTo("another-thread");
      check(requests.at(-1).id === "another-thread", "missing history after switch");
      requests[0].resolve({ history: [] });
      await nextFrame();
      bar().querySelector("button").click();
      await nextFrame();
      check(requests.length === 2, "late result cleared current history request");
      requests[1].resolve({ history: [] });
      await switchTo(threadId);
      send("turn/completed", { turn: { id: "one" } });
      await nextFrame();
      check(bar().dataset.state === "completed", "completion was dropped");
      check(document.querySelectorAll("#codex-plus-throughput-statusline").length === 1, "duplicate mount");
    }
    api.dispose();
    requests.forEach(r => r.resolve({ history: [] }));
    visibility(true);
    visibility(false);
    await nextFrame();
    check(!listeners.size && !bar() && !popup.isConnected, "cleanup failed");
    return result;
  }, { source, baseline });
  await page.close();
  assert.deepEqual(errors, []);
  return result;
}

(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const before = process.env.TOKENLENS_BEFORE;
    for (const baseline of before ? [true, false, false, true] : [false]) {
      const result = await exercise(browser, baseline ? before : file, baseline);
      console.log(baseline ? "before" : "after", JSON.stringify(result));
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
