const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { chromium } = require("playwright");

const installed = path.join(process.env.APPDATA, "Codex++/user_scripts/market-bennett-ui-improvements.js");
const sidebar = `<aside class="pointer-events-auto relative flex">
  <div><button>新对话</button><button>搜索</button><button>插件</button><button>自动化</button></div>
  ${Array.from({length: 160}, (_, i) => `<a href="#${i}">thread ${i}</a>`).join("")}</aside>`;
const actions = `<div>
  <button id="hidden" style="display:none">Search</button>
  <button id="other" style="position:relative;top:100px">Search</button>
  <button id="new"><span>Quick chat</span><kbd>Ctrl+N</kbd></button>
  <button id="find" aria-label="Search">搜索</button>
  <button id="plugins">Plugin</button><button id="auto">Automations</button>
  <button id="combo" aria-label="Search">Search Plugins</button>
</div>`;

async function replay(browser, file, before) {
  const source = fs.readFileSync(file, "utf8");
  const start = source.indexOf('  "sidebar-action-grid"(api) {');
  const end = source.indexOf("\n  },", start);
  assert.ok(start >= 0 && end > start);
  const feature = source.slice(start, end + "\n  }".length);
  const page = await browser.newPage();
  try {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const startTime = Date.UTC(2026, 0, 1);
    await page.clock.install({ time: startTime });
    await page.clock.pauseAt(startTime + 60_000);
    await page.setContent(`${sidebar}<main></main>`);
    await page.evaluate(`(() => {
      let reads = 0, scans = 0, hidden = false;
      const bounds = Element.prototype.getBoundingClientRect;
      const query = Element.prototype.querySelectorAll;
      Element.prototype.getBoundingClientRect = function () { reads++; return bounds.call(this); };
      Element.prototype.querySelectorAll = function (selector) {
        if (this.tagName === "ASIDE" && selector === "button, a") scans++;
        return query.call(this, selector);
      };
      Object.defineProperty(document, "hidden", { get: () => hidden });
      const dispose = ({${feature}})["sidebar-action-grid"]({log: {info() {}}});
      window.grid = {
        dispose,
        take() { const result = {reads, scans}; reads = scans = 0; return result; },
        visibility(value) { hidden = value; document.dispatchEvent(new Event("visibilitychange")); },
      };
    })()`);
    const take = () => page.evaluate(() => window.grid.take());
    const buttons = () => page.evaluate(() =>
      [...document.querySelectorAll('[data-codexpp-sidebar-action-grid="button"]')].map(node => node.id));
    const initial = await take();
    for (let i = 0; i < 24; i++) {
      await page.evaluate(() => document.querySelector("main").insertAdjacentHTML("beforeend", "<article><p>stream</p></article>"));
      await page.clock.runFor(140);
    }
    const streaming = await take();
    console.log(JSON.stringify({ before, initial, streaming }));
    if (before) {
      assert.equal(streaming.scans, 24);
      assert.ok(streaming.reads > 160 * 24);
    } else {
      assert.equal(initial.reads, 0);
      assert.deepEqual(streaming, { reads: 0, scans: 0 });
    }
    await page.evaluate(html => {
      window.grid.visibility(true);
      document.querySelector("aside").innerHTML = html;
    }, actions);
    await page.clock.runFor(150);
    if (!before) assert.deepEqual(await take(), { reads: 0, scans: 0 });
    await page.evaluate(() => window.grid.visibility(false));
    await page.clock.runFor(150);
    assert.deepEqual(await buttons(), ["new", "find", "plugins", "auto"]);
    await page.evaluate(() => document.querySelector("aside").remove());
    await page.clock.runFor(150);
    await take();
    await page.evaluate(() => document.querySelector("main").append("x"));
    await page.clock.runFor(150);
    if (!before) assert.deepEqual(await take(), { reads: 0, scans: 0 });
    await page.evaluate(html => document.body.insertAdjacentHTML("afterbegin",
      `<section><aside class="pointer-events-auto relative flex">${html}</aside></section>`), actions);
    await page.clock.runFor(150);
    assert.deepEqual(await buttons(), ["new", "find", "plugins", "auto"]);
    await page.evaluate(() => {
      window.grid.visibility(true);
      document.querySelector("#find").append("x");
    });
    await page.clock.runFor(150);
    await page.evaluate(() => { window.grid.dispose(); window.grid.visibility(false); });
    await page.clock.runFor(150);
    assert.deepEqual(await buttons(), []);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

test("Bennett sidebar actions ignore streaming, handle remount and resume after visibility changes", async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    if (process.env.BENNETT_BASELINE) await replay(browser, process.env.BENNETT_BASELINE, true);
    await replay(browser, process.env.BENNETT_SCRIPT || installed, false);
  } finally { await browser.close(); }
});
