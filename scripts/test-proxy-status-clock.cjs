// 比较状态条引擎实际代码。固定轮询结果和逻辑时钟，不访问用户会话或网络。
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function sample(browser, file, before) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.setContent(`<main data-app-shell-active-page="true">
      ${"<article><div>stream</div><code>message</code></article>".repeat(1600)}
      <div data-codex-composer-root data-composer-placement="thread">
        <span data-above-composer-conversation-id="local:here"></span>
        <div data-composer-surface-variant><textarea></textarea></div>
      </div></main>`);
    const result = await page.evaluate(async script => {
      const timers = new Map();
      let serial = 0, now = 60000, calls = 0, requests = [], scans = 0, measures = 0;
      const clock = {
        setInterval(fn, delay) { timers.set(++serial, { fn, delay, next: now + delay }); return serial; },
        clearInterval(id) { timers.delete(id); },
      };
      const marker = document.querySelector("span");
      const node = () => document.getElementById("codex-plus-proxy-request-status");
      const query = document.querySelector.bind(document);
      document.querySelector = selector => { scans++; return query(selector); };
      const rect = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function () { measures++; return rect.call(this); };
      const api = new Function("window", "Date", "reply", `${script}
        codexPlusProxyStatusHost.call = reply;
        return { start: startCodexPlusProxyStatus, refresh: codexPlusProxyStatusRefresh,
          stop: stopCodexPlusProxyStatus };`)(clock, { now: () => now },
        async () => { calls++; return { status: "ok", requests }; });
      const advance = async ms => {
        const end = now + ms;
        let callbacks = 0;
        const initial = { calls, scans, measures };
        const start = performance.now();
        while (now < end) {
          now += 100;
          for (const t of [...timers.values()]) {
            if (t.next > now) continue;
            t.next += t.delay;
            callbacks++;
            t.fn();
            for (let i = 0; i < 5; i++) await Promise.resolve();
          }
        }
        return { callbacks, calls: calls - initial.calls, scans: scans - initial.scans,
          measures: measures - initial.measures, ms: +(performance.now() - start).toFixed(2) };
      };
      try {
        api.start();
        await advance(1200);
        const idle = await advance(60000);
        requests = [{ threadId: "elsewhere", phase: "generating", startedAtMs: now }];
        await api.refresh();
        const other = await advance(60000);
        if (node()?.dataset.hidden === "false") throw Error("wrong thread");
        requests = [{ threadId: "here", model: "fixture", phase: "generating", startedAtMs: now }, ...requests];
        await api.refresh();
        const active = await advance(60000);
        const duration = node().querySelector(".codex-plus-proxy-meta").textContent;
        marker.setAttribute("data-above-composer-conversation-id", "local:away");
        await advance(500);
        if (node().dataset.hidden !== "true") throw Error("stale status");
        marker.setAttribute("data-above-composer-conversation-id", "local:here");
        await advance(500);
        if (node().dataset.hidden !== "false") throw Error("return to active thread");
        requests = [];
        await api.refresh();
        if (node().dataset.idle !== "true") throw Error("lost idle hold");
        await advance(4500);
        if (node().dataset.hidden !== "true") throw Error("expired hold");
        Object.defineProperty(document, "hidden", { value: true, configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
        const hidden = await advance(60000);
        Object.defineProperty(document, "hidden", { value: false, configurable: true });
        requests = [{ threadId: "here", phase: "waiting" }];
        document.dispatchEvent(new Event("visibilitychange"));
        await advance(1200);
        if (node().dataset.phase !== "waiting") throw Error("resume");
        api.stop();
        if (timers.size || node()) throw Error("dispose");
        return { idle, other, active, hidden, duration };
      } finally { api.stop(); }
    }, fs.readFileSync(file, "utf8"));
    console.log(JSON.stringify({ before, ...result }));
    assert.deepEqual(errors, []);
    assert.equal(result.hidden.callbacks, 0);
    assert.match(result.duration, before ? /59s|1m00s/ : /1m00s/);
    for (const stage of [result.idle, result.other, result.active]) assert.equal(stage.calls, 50);
    if (!before) {
      assert.equal(result.idle.callbacks, 50);
      assert.equal(result.other.callbacks, 50);
      assert.ok(result.active.measures <= 50);
      assert.ok(result.active.scans <= 50);
    }
  } finally { await page.close(); }
}

(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const old = process.env.PROXY_CLOCK_BASELINE;
    const current = path.resolve(__dirname, "../assets/extensions/proxy-request-status/status.js");
    for (const before of old ? [true, false, false, true] : [false]) {
      await sample(browser, before ? old : current, before);
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
