// 以空白浏览器上下文加载完整注入包。使用仓库内置的测试入口，所有桥接调用在页内返回。
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const source = fs.readFileSync(path.resolve(__dirname, "../assets/inject/renderer-inject.js"), "utf8");
const thread = "00000000-1111-2222-3333-444444444444";

async function replay(browser, rail) {
  const page = await browser.newPage({ viewport: { width: 1350, height: 800 }, serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  try {
    const nav = rail ? '<nav data-app-navigation-rail><button data-sidebar-destination="home">Home</button></nav>'
      : '<nav aria-label="聊天历史记录"><button aria-label="新聊天">New</button></nav>';
    const body = `<style>aside{width:280px}.thread-scroll-container{height:400px;overflow:auto}</style>
      <aside class="app-shell-left-panel">${nav}
      <div data-app-action-sidebar-thread-row data-app-action-sidebar-thread-id="local:${thread}">
        <span data-thread-title>Fixture</span><button aria-label="Pin">Pin</button>
      </div></aside>
      <div data-app-shell-workspace><main data-app-shell-active-page="true">
        <div class="thread-scroll-container"><div data-turn-key="turn">response</div></div>
        <div data-codex-composer-root data-composer-placement="thread">
          <div data-above-composer-conversation-id="local:${thread}"></div>
          <div data-composer-surface-variant><div class="ProseMirror" contenteditable="true">draft</div></div>
        </div>
      </main></div>`;
    await page.route("**/*", route => route.request().url() === "https://fixture.invalid/"
      ? route.fulfill({ contentType: "text/html", body }) : route.abort());
    await page.goto("https://fixture.invalid/");
    await page.evaluate(() => {
      window.process = { versions: { node: "fixture" } };
      window.__CODEX_PLUS_EXTERNAL_DREAM_SKIN_RUNTIME__ = true;
      window.__CODEX_SESSION_DELETE_HELPER__ = "https://fixture.invalid";
      window.__codexPlusUserScripts = { scripts: {} };
      window.__codexSessionDeleteBridge = async route => {
        if (route === "/settings/get") return { enhancementsEnabled: true, providerSyncEnabled: false,
          codexAppSessionDelete: true, codexAppMarkdownExport: true };
        if (route === "/backend/status") return { status: "ok", version: "fixture" };
        return { status: "ok", scripts: [], packages: [], items: [], sections: [] };
      };
      window.readyCount = 0;
      window.addEventListener("codex-plus:renderer-ready", () => window.readyCount++);
      document.querySelector(".ProseMirror").focus();
    });
    for (const generation of [1, 2]) {
      await page.addScriptTag({ content: source });
      await page.waitForTimeout(750);
      const result = await page.evaluate(() => {
        const count = selector => document.querySelectorAll(selector).length;
        return {
          generation: window.__codexPlusRuntimeGeneration, ready: window.readyCount, api: !!window.codexPlus,
          menus: count('[data-codex-plus-ext="session-more-menu"]'), actions: count(".codex-session-actions"),
          nav: count("#codex-plus-rail-nav, #codex-plus-sidebar-nav"),
          style: count("#codex-delete-style"), focused: document.activeElement.textContent === "draft",
          failures: [...(window.__codexSessionDeleteScanFailures || []),
            ...(window.__codexSessionDeleteAttachButtonFailures || [])].map(value => String(value).split("\n")[0]),
        };
      });
      console.log(JSON.stringify({ rail, ...result }));
      assert.deepEqual(errors, []);
      assert.deepEqual(result, { generation, ready: generation, api: true, menus: 1, actions: 1,
        nav: 1, style: 1, focused: true, failures: [] });
    }
    const button = rail ? "#codex-plus-rail-nav button" : "#codex-plus-sidebar-nav button:first-child";
    await page.locator(button).first().click({ timeout: 4000 });
    const overlay = page.locator("[data-app-shell-workspace] .codex-plus-page-overlay");
    await overlay.waitFor({ state: "attached", timeout: 4000 });
    assert.equal(await overlay.count(), 1);
    assert.equal(await overlay.locator('[data-codex-plus-panel="home"]').count(), 1);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    await replay(browser, false);
    await replay(browser, true);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
