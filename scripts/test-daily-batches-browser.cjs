const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const current = process.env.DAILY_SCRIPT ||
  path.join(process.env.APPDATA, "Codex++/user_scripts/market-codex-daily-token-usage.js");
const baseline = process.env.DAILY_BASELINE;

async function replay(browser, file, before) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: `
      <style>.codex-dialog{position:fixed;inset:0}</style>
      <header class="draggable"></header>
      <main data-app-shell-active-page="true">
        <div data-above-composer-conversation-id="local:active"></div>
        <div data-virtualized-turn data-turn-key="active-turn"></div>
      </main>
      <main data-app-shell-active-page="false">
        <div data-turn-key="inactive-turn"><div data-testid="exec-shell-body"></div></div>
      </main>` }));
    await page.goto("https://fixture.invalid/");
    await page.addScriptTag({ content: fs.readFileSync(file, "utf8") });
    await page.locator("#codex-daily-token-usage").waitFor();
    const result = await page.evaluate(async () => {
      const api = window.__codexDailyTokenUsage;
      const turn = document.querySelector("[data-virtualized-turn]");
      const root = document.querySelector("#codex-daily-token-usage");
      const header = document.querySelector("header");
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const card = '<div data-testid="exec-shell-body">output</div>';
      const count = () => Object.values(api.__test.getRawState().days)
        .reduce((n, day) => n + Object.keys(day.toolEvents || {}).length, 0);
      await wait(180);
      let visible = true;
      Object.defineProperty(document, "visibilityState", { get: () => visible ? "visible" : "hidden" });
      const switchTo = value => {
        visible = value;
        document.dispatchEvent(new Event("visibilitychange"));
      };
      let checks = 0, previews = 0, scans = 0;
      const closest = Element.prototype.closest;
      Element.prototype.closest = function(selector) {
        checks++;
        return closest.call(this, selector);
      };
      for (const proto of [Document.prototype, Element.prototype]) {
        const query = proto.querySelectorAll;
        proto.querySelectorAll = function(selector) {
          if (selector.includes("data-image-preview-toolbar")) previews++;
          if (selector.includes("exec-shell-body")) scans++;
          return query.call(this, selector);
        };
      }
      // A single observer delivery can contain thousands of style changes after a tab switch.
      await frame();
      checks = 0;
      header.insertAdjacentHTML("beforeend", "<button>menu</button>");
      turn.insertAdjacentHTML("beforeend", card);
      for (let i = 0; i < 2000; i++) turn.style.height = `${i + 1}px`;
      await Promise.resolve();
      const burstChecks = checks;
      switchTo(false);
      checks = previews = scans = 0;
      const dialog = document.createElement("div");
      dialog.className = "codex-dialog";
      dialog.innerHTML = "<div data-image-preview-toolbar></div>";
      document.body.append(dialog);
      for (let i = 0; i < 100; i++) {
        header.classList.toggle("changed");
        turn.insertAdjacentHTML("beforeend", card);
        await Promise.resolve();
      }
      await frame();
      await frame();
      await wait(160);
      const hidden = { checks, previews, scans, calls: count() };
      checks = previews = scans = 0;
      switchTo(true);
      await frame();
      await frame();
      await wait(30);
      const resumed = { previews, scans, calls: count(), hidden: root.hidden };
      dialog.remove();
      await frame();
      await frame();
      const restored = !root.hidden;

      const toolbar = dialog.firstElementChild;
      toolbar.removeAttribute("data-image-preview-toolbar");
      document.body.append(dialog);
      await frame();
      await frame();
      toolbar.setAttribute("data-image-preview-toolbar", "");
      await frame();
      await frame();
      const lateToolbar = root.hidden;
      toolbar.removeAttribute("data-image-preview-toolbar");
      await frame();
      await frame();
      const lateClose = !root.hidden;
      dialog.remove();
      turn.insertAdjacentHTML("beforeend", card.repeat(923));
      // Let the real timer collect new cards before timing unchanged batches.
      await wait(200);
      const calls = count();
      const times = [];
      for (let i = 0; i < 12; i++) {
        await frame();
        const start = performance.now();
        if (api.__test.processDomToolCalls()) throw Error("duplicate tool event");
        if (i >= 3) times.push(performance.now() - start);
      }
      times.sort((a, b) => a - b);
      const finalCalls = count();
      api.destroy();
      switchTo(false);
      switchTo(true);
      await frame();
      return { burstChecks, hidden, resumed, restored, lateToolbar, lateClose, calls, finalCalls,
        destroyed: !root.isConnected, medianMs: Number(times[4].toFixed(2)) };
    });
    console.log(JSON.stringify({ before, ...result }));
    assert.deepEqual(errors, []);
    assert.equal(result.calls, 1024);
    assert.equal(result.finalCalls, result.calls);
    assert.equal(result.restored, true);
    assert.equal(result.destroyed, true);
    assert.equal(result.resumed.calls, 101);
    if (before) {
      assert.ok(result.burstChecks > 2000);
      assert.ok(result.hidden.checks > 0);
    } else {
      assert.ok(result.burstChecks < 20);
      assert.deepEqual(result.hidden, { checks: 0, previews: 0, scans: 0, calls: 0 });
      assert.deepEqual(result.resumed, { previews: 1, scans: 1, calls: 101, hidden: true });
      assert.equal(result.lateToolbar, true);
      assert.equal(result.lateClose, true);
    }
  } finally {
    await page.close();
  }
}

(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    for (const before of baseline ? [true, false, false, true] : [false]) {
      await replay(browser, before ? baseline : current, before);
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
