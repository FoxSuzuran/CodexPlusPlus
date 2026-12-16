const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const current = process.env.CONTEXT_SCRIPT ||
  path.join(process.env.APPDATA, "Codex++/user_scripts/market-codex-context-used-meter.js");
const a = "00000001-1111-2222-3333-444444444444", b = "00000002-1111-2222-3333-444444444444";
const pane = (id, active) => `<main data-app-shell-active-page="${active}" ${active ? "" : "hidden"}>
  <div class="thread-scroll-container"><div data-turn-key="turn"><span>reply</span></div>
  <div data-above-composer-conversation-id="local:${id}"></div></div>
  <div data-codex-composer-root></div>
</main>`;

async function replay(browser, file, before) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  try {
    const script = fs.readFileSync(file, "utf8")
      .replaceAll("import(appServerUrl)", "load(appServerUrl)")
      .replaceAll("import(signalUrl)", "load(signalUrl)")
      .replace("  restoreLegacyCaptureHooks();", `
        scanStatusReactContextUsage = id => {
          calls.status++;
          if (!calls.allowReading) return null;
          return parseStatusContextUsageObject({usedTokens:id === key ? 120 : 440, contextWindow:1000},"fixture",id);
        };
        scanWindowForContextUsage = () => { calls.fallback++; return null; };
        restoreLegacyCaptureHooks();`);
    assert.ok(script.includes("calls.status++") && !script.includes("import("));
    const start = Date.UTC(2026, 0, 1);
    await page.clock.install({ time: start });
    await page.clock.pauseAt(start + 60000);
    await page.route("**/*", route => route.fulfill({ contentType:"text/html", body:
      `<body><aside><button aria-current="page" data-app-action-sidebar-thread-id="local:${a}">A</button></aside>
       ${pane(a,false)}${pane(b,true)}</body>` }));
    await page.goto("https://fixture.invalid/");
    await page.evaluate(({script, key}) => {
      const calls = window.counts = {loads:0, status:0, fallback:0, allowReading:true};
      const load = () => { calls.loads++; return Promise.reject(Error("Synthetic missing module")); };
      new Function("location","load","calls","key", script)({href:"app://-/index.html"}, load, calls, key);
    }, {script,key:a});
    const info = () => page.evaluate(() => {
      const state = window.__codexContextMeter.getState();
      return { id:state.activeConversationId, reading:state.lastReading?.used ?? null, ...window.counts };
    });
    await page.clock.runFor(1000);
    const active = await info();
    assert.equal(active.id, before ? a : b);
    if (!before) assert.equal(active.reading,440);
    await page.evaluate(() => {
      for (let i = 0; i < 30; i++) window.__codexContextMeter.refresh();
    });
    await page.clock.runFor(50);
    const repeated = await info();
    if (!before) assert.equal(repeated.loads, 2);
    for (let j = 0; j < 5; j++) {
      await page.evaluate(() => window.__codexContextMeter.refresh());
      await page.clock.runFor(100);
    }
    const after = await info();
    if (before) assert.ok(after.loads > repeated.loads);
    else assert.equal(after.loads, 2);
    await page.evaluate(() => {
      for (const main of document.querySelectorAll("main")) {
        main.hidden = !main.hidden;
        main.dataset.appShellActivePage = String(!main.hidden);
      }
    });
    await page.clock.runFor(100);
    if (!before) {
      const switched = await info();
      assert.equal(switched.id, a);
      assert.equal(switched.reading,120);
      await page.evaluate(() => {
        document.querySelector("main:not([hidden]) [data-turn-key]").append(document.createElement("code"));
      });
      await page.clock.runFor(600);
      assert.equal((await info()).status, switched.status);
      await page.evaluate(b => {
        document.querySelector("main:not([hidden]) [data-above-composer-conversation-id]")
          .setAttribute("data-above-composer-conversation-id", b);
      }, b);
      await page.clock.runFor(100);
      assert.equal((await info()).id, b, "a reused pane updates without waiting for the periodic scan");
      await page.clock.runFor(4000);
      assert.ok((await info()).loads >= 4, "retry after a missing module");
    }
    await page.evaluate(() => {
      document.querySelectorAll("main").forEach(n => n.remove());
      window.counts.allowReading = false;
    });
    await page.clock.runFor(1200);
    const first = await info();
    await page.clock.runFor(16000);
    const last = await info();
    if (!before) {
      assert.equal(last.status, first.status);
      assert.equal(last.loads, first.loads);
      assert.equal(last.reading, null);
      await page.evaluate(() => {
        window.counts.allowReading = true;
        document.body.insertAdjacentHTML("beforeend", '<main><div data-thread-find-composer="true"></div></main>');
      });
      await page.clock.runFor(5500);
      assert.equal((await info()).reading,120, "legacy composer fallback");
    }
    console.log(JSON.stringify({before, mountedMatches:active.id === b, imports:after.loads,
      offPageStatus:last.status-first.status, offPageImports:last.loads-first.loads}));
    await page.evaluate(() => window.__codexContextMeter.destroy());
    await page.clock.runFor(5500);
    assert.equal(await page.locator("#codex-context-meter").count(),0);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

(async () => {
  const browser = await chromium.launch({channel:"msedge", headless:true});
  try {
    if (process.env.CONTEXT_BASELINE) await replay(browser, process.env.CONTEXT_BASELINE, true);
    await replay(browser, current, false);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode=1; });
