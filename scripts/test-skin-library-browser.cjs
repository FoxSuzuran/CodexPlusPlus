// Render the actual launcher page with only its IPC boundary simulated.
const assert = require("node:assert/strict");
const path = require("node:path");
const { createRequire } = require("node:module");
const { chromium } = require("playwright");
const app = path.resolve(__dirname, "../apps/codex-plus-manager");
const { buildSync } = createRequire(path.join(app, "package.json"))("esbuild");

const result = buildSync({
  absWorkingDir: app, bundle: true, write: false, jsx: "automatic",
  alias: { "@": path.join(app, "src") }, outfile: "test.js",
  define: { "process.env.NODE_ENV": '"production"' },
  stdin: { resolveDir: app, loader: "tsx", contents: `
    import {createRoot} from "react-dom/client";
    import {DreamSkinPage} from "./src/DreamSkinPage";
    createRoot(document.getElementById("root")).render(<DreamSkinPage onRescue={() => {}}/>);
  ` },
});

(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setContent('<style>*{box-sizing:border-box}body{margin:10px}</style><div id="root"></div>');
    await page.evaluate(() => {
      const item = { name: "山水", id: "mountain", key: "stored:mountain" };
      const local = {status: "ok", moduleInstalled: true, enhancementsEnabled: true, themes: []};
      window.requests = [];
      window.__TAURI_INTERNALS__ = { invoke: async (command, {payload}) => {
        if (command !== "manager_skin_request") throw Error(command);
        window.requests.push(payload);
        switch (payload.action) {
          case "overview": return local;
          case "market": return new Promise(resolve => {
            window.finishMarket = () => resolve({status: "ok", themes: [{id: "late", name: "旧响应"}]});
          });
          case "community": return {status: "ok", pages: 2, items: payload.page ? [item] :
            Array.from({length: 15}, (_, i) => ({name: "a".repeat(100) + i, id: String(i)}))};
          case "installCommunity": return new Promise(resolve => {
            window.finishInstall = () => resolve({...local, themes: [item]});
          });
          case "activate": return {...local, enabled: true, activeName: item.name, themes: [{...item, active:true}]};
          default: throw Error(payload.action);
        }
      }};
    });
    for (const file of result.outputFiles) {
      if (file.path.endsWith(".css")) await page.addStyleTag({content: file.text});
      else await page.addScriptTag({content: file.text});
    }
    const click = name => page.getByRole("button", {name, exact:true}).click({timeout:5000});
    await click("主题市场");
    await click("DreamSkin 社区");
    await page.locator("article").first().waitFor({timeout:5000});
    await page.evaluate(() => window.finishMarket());
    for (const width of [300, 520, 1140]) {
      await page.setViewportSize({width, height:720});
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.equal(overflow, 0, `horizontal overflow at ${width}`);
      assert.equal(await page.locator("article").count(), 12);
    }
    await click("下一页");
    await page.getByText("山水", {exact:true}).waitFor({timeout:5000});
    await click("下载安装");
    assert.equal(await page.getByText("下载安装", {exact:true}).isDisabled(), true);
    await page.evaluate(() => window.finishInstall());
    await click("应用");
    await page.getByText("使用中", {exact:true}).waitFor({timeout:5000});
    assert.deepEqual(await page.evaluate(() => window.requests.slice(-2)), [
      {action:"installCommunity", id:"mountain"}, {action:"activate", key:"stored:mountain"},
    ]);
    assert.deepEqual(errors, []);
    console.log("PASS launcher skins: stale responses, pagination, 300/520/1140px, install lock and separate activation");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
