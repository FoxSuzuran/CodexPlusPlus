const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const installed = path.join(process.env.APPDATA, "Codex++/user_scripts/market-bennett-ui-improvements.js");
function features(file) {
  const source = fs.readFileSync(file, "utf8");
  return ["slash-menu-polish", "settings-search"].map(id => {
    const start = source.indexOf(`  "${id}"(`);
    const end = source.indexOf("\n  },", start);
    assert.ok(start >= 0 && end > start);
    return source.slice(start, end + 4);
  }).join(",\n");
}

async function replay(browser, file, before) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    const time = Date.UTC(2026, 0, 1);
    await page.clock.install({ time });
    await page.clock.pauseAt(time + 60_000);
    await page.setContent(`<main>${"<article><div>reply</div></article>".repeat(1000)}</main>
      <aside>${"<button>thread</button>".repeat(150)}</aside>
      <div class="ProseMirror" contenteditable="true">text</div>`);
    await page.evaluate(source => {
      const all = document.querySelectorAll.bind(document);
      const counters = { menus: 0, editors: 0, settings: 0, overlays: 0 };
      document.querySelectorAll = selector => {
        if (selector === '[data-codexpp-slash-menu="true"]') counters.menus++;
        if (selector === '.ProseMirror[contenteditable="true"]') counters.editors++;
        if (selector === "button, a") counters.settings++;
        if (selector === '[data-composer-overlay-floating-ui="true"]') counters.overlays++;
        return all(selector);
      };
      const methods = new Function(`return ({${source}})`)();
      const stop = [methods["slash-menu-polish"](), methods["settings-search"]({ log: { info() {} } })];
      window.inputTest = {
        take() {
          const snapshot = {...counters};
          for (const key of Object.keys(counters)) counters[key] = 0;
          return snapshot;
        },
        stop() { stop.forEach(fn => fn()); },
      };
    }, features(file));
    const take = () => page.evaluate(() => window.inputTest.take());
    await page.clock.runFor(100);
    await take();
    await page.clock.runFor(3000);
    const idle = await take();
    await page.evaluate(() => {
      const editor = document.querySelector(".ProseMirror");
      for (const key of ["a", "z", "Process", "1", "Backspace", " ", "Tab", "/"]) {
        for (let i = 0; i < 25; i++) {
          editor.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles:true }));
        }
      }
    });
    const typing = await take();
    for (let i = 0; i < 30; i++) {
      await page.evaluate(() => document.querySelector("article").append(document.createElement("code")));
      await page.clock.runFor(20);
    }
    const streaming = await take();
    console.log(JSON.stringify({before, idle, typing, streaming}));
    if (before) {
      assert.equal(typing.menus, 400);
      assert.ok(idle.editors >= 10 && streaming.settings >= 25);
      return;
    }
    for (const sample of [idle, typing, streaming]) {
      assert.deepEqual(sample, { menus:0, editors:0, settings:0, overlays:0 });
    }
    await page.evaluate(() => { document.querySelector(".ProseMirror").textContent = "  /skill"; });
    await page.clock.runFor(700);
    assert.ok((await take()).overlays >= 2);
    await page.evaluate(() => { document.querySelector(".ProseMirror").textContent = "ordinary"; });
    await page.clock.runFor(500);
    await take();
    await page.clock.runFor(1000);
    assert.equal((await take()).editors, 0);
    const navigated = await page.evaluate(() => {
      const menu = document.createElement("div");
      menu.dataset.codexppSlashMenu = "true";
      menu.innerHTML = '<div class="vertical-scroll-fade-mask"></div>';
      document.body.append(menu);
      document.dispatchEvent(new KeyboardEvent("keydown", {key:"PageDown", bubbles:true}));
      document.dispatchEvent(new KeyboardEvent("keydown", {key:"1", ctrlKey:true, bubbles:true}));
      menu.remove();
      return menu.dataset.codexppSlashInputMode;
    });
    assert.equal(navigated, "keyboard");
    assert.ok((await take()).menus >= 2);
    for (const exact of [true, false]) {
      await page.evaluate(exact => {
        const container = document.createElement("div");
        container.id = "options";
        if (exact) container.className = "window-fx-sidebar-surface w-token-sidebar";
        container.style.cssText = "height:400px;width:300px";
        document.body.append(container);
      }, exact);
      await page.clock.runFor(50);
      await page.evaluate(() => {
        document.querySelector("#options").insertAdjacentHTML("beforeend",
          "<nav><button>General</button><button>Appearance</button><button>Account</button></nav>");
      });
      await page.clock.runFor(100);
      const input = page.locator("#options [data-codexpp-settings-search] input");
      assert.equal(await input.count(), 1);
      await input.evaluate(node => {
        node.value = "appearance";
        node.dispatchEvent(new Event("input", {bubbles:true}));
      });
      await page.clock.runFor(80);
      assert.equal(await page.locator("#options nav > button:visible").count(), 1);
      await take();
      await page.clock.runFor(500);
      assert.equal((await take()).settings, 0, "result rendering should settle");
      await page.evaluate(() => document.querySelector("#options").remove());
      await page.clock.runFor(100);
    }
    await page.evaluate(() => window.inputTest.stop());
    await take();
    await page.clock.runFor(1000);
    assert.deepEqual(await take(), {menus:0, editors:0, settings:0, overlays:0});
  } finally {
    await page.close();
    assert.deepEqual(errors, []);
  }
}

(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless:true });
  try {
    if (process.env.BENNETT_INPUT_BASELINE) await replay(browser, process.env.BENNETT_INPUT_BASELINE, true);
    await replay(browser, process.env.BENNETT_SCRIPT || installed, false);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
