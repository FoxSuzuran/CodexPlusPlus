// 读取 Vite 生产包，保留完整外壳、路由、样式加载顺序，只替换 IPC。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const dist = path.resolve(__dirname, "../apps/codex-plus-manager/dist");
const managerVersion = require("../apps/codex-plus-manager/package.json").version;
const screenshots = process.env.CODEX_LAYOUT_SCREENSHOTS;
const catalog = process.env.CODEX_LAYOUT_CATALOG
  ? JSON.parse(fs.readFileSync(process.env.CODEX_LAYOUT_CATALOG, "utf8"))
  : { total: 1042, items: Array.from({length: 12}, (_, i) => ({
      id: String(i), name: "主题 " + (i + 1), authorDisplayName: "Theme Author", version: "1.0.0",
      downloadCount: 1789 - i, favoriteCount: i, packageBytes: 1280000,
    })) };

async function main() {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage({viewport:{width:1182,height:820},locale:"zh-CN"});
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on("pageerror", err => { errors.push(err.message); console.error(err.stack); });
    await page.route("**/*", route => {
      const {origin, pathname} = new URL(route.request().url());
      if (origin === "https://api.dreamskin.cc" && process.env.CODEX_LAYOUT_CATALOG &&
          /^\/v1\/themes\/[\w-]+\/preview\/thumbnail$/.test(pathname)) return route.continue();
      if (origin !== "http://localhost" || !/^\/(?:index.html|assets\/[\w.-]+)?$/.test(pathname))
        return route.abort();
      return route.fulfill({ path:path.join(dist, pathname === "/" ? "index.html" : pathname) });
    });
    await page.addInitScript(({ catalog, version }) => {
      const local = {status:"ok",moduleInstalled:true,enabled:true,enhancementsEnabled:true,
        activeName:"丛雨",transparencySupported:true,userTransparency:null,themes:[]};
      window.__TAURI_INTERNALS__ = {
        metadata: {currentWindow:{label:"main"},currentWebview:{label:"main"}},
        transformCallback: () => 1, unregisterCallback: () => {},
        invoke: async (cmd, args) => {
          if (cmd === "list_tools") return {status:"ok",activeTool:"codex",tools:[
            {id:"codex",name:"Codex",switchable:true,active:true,relayCount:1},
            {id:"claude",name:"Claude",switchable:true,active:false,relayCount:1},
          ]};
          if (cmd === "load_gateway_usage") return {status:"ok",totals:{calls:360,inputTokens:76000,outputTokens:9400},costs:[{amount:34.92,currency:"USD"}]};
          if (cmd === "load_gateway") return {status:"ok",gateway:{bindings:{}},pool:Array.from({length:7},(_,i)=>({id:`test${i}`,name:`test${i}`})),
            agents:["codex","claude","claude-desktop"].map(agent=>({agent,enabled:true})),helperRunning:true,port:52280};
          if (cmd === "manager_skin_request") {
            const {action, sort} = args.payload;
            if (action === "community") return {status:"ok",total:catalog.total,pages:Math.ceil(catalog.total/48),
              items: sort === "popular" ? catalog.items : [...catalog.items].reverse()};
            return local;
          }
          if (cmd === "load_settings") return {status:"ok",settings:{enhancementsEnabled:true}};
          if (cmd === "list_local_sessions") return {status:"ok",sessions:[],total:0,limit:50,offset:0};
          if (cmd === "plugin:app|version") return version;
          return new Promise(()=>{});
        },
      };
    }, { catalog, version: managerVersion });
    async function capture(name) {
      if (!screenshots) return;
      await page.screenshot({path:path.join(screenshots,`${name}.png`),animations:"disabled"});
    }
    try {
      await page.goto("http://localhost/?previewRoute=home");
      await page.locator(".home-metric").first().waitFor();
      await page.getByText("360 次",{exact:true}).waitFor();
      await page.getByText("端口 52280",{exact:true}).waitFor();
      await page.locator(".home-agent-card").nth(1).waitFor();
      for (const width of [1182, 960, 820, 1440]) {
        await page.setViewportSize({width,height:820});
        await capture(`home-${width}`);
        const searchFits = await page.locator(".cx-side-search-button").evaluate(button => {
          const rect = button.getBoundingClientRect();
          return [...button.children].every(child => {
            const box = child.getBoundingClientRect();
            return box.top >= rect.top && box.bottom <= rect.bottom && box.right <= rect.right;
          });
        });
        assert.ok(searchFits, `sidebar shortcut at ${width}`);
        const result = await page.locator(".home-metrics").evaluate(row => {
          const cards = Array.from(row.querySelectorAll(".home-metric"));
          return {
            width: row.clientWidth,
            grid: getComputedStyle(row).display,
            cards: cards.map(c => {
              const box = c.getBoundingClientRect();
              return {x:box.x,y:box.y,width:box.width,height:box.height};
            }),
            fits: [row,...row.querySelectorAll("button,span,small,strong")].every(e=>e.scrollWidth<=e.clientWidth+1),
          };
        });
        assert.equal(result.grid,"grid");
        assert.equal(result.cards.length,4);
        assert.ok(result.fits,JSON.stringify(result));
        assert.equal(new Set(result.cards.map(box=>box.x)).size, result.width<=340?1:result.width<=720?2:4);
        assert.ok(result.cards.every((a,i)=>result.cards.slice(i+1).every(b=>
          b.x>=a.x+a.width || b.y>=a.y+a.height)));
        console.log("Home",width, result.width, result.cards.length, "cards");
      }
      await page.goto("http://localhost/?previewRoute=dreamSkin");
      await page.getByRole("button",{name:"DreamSkin 社区"}).click();
      await page.getByRole("combobox",{name:"社区排序"}).click();
      await page.getByRole("option",{name:"下载量最高"}).click();
      await page.locator(".skin-filters").getByText("下载量最高").waitFor();
      await page.locator(".skin-stats").first().waitFor();
      await page.getByRole("slider").fill("60");
      for (const width of [1182,960,820]) {
        await page.setViewportSize({width,height:820});
        if (screenshots) await page.evaluate(async()=> {
          await Promise.all([...document.querySelectorAll(".skin-cover img")].slice(0,3).map(img=>img.decode().catch(()=>{})));
        });
        await capture(`skins-${width}`);
        const clipped = await page.locator(".skin-library").evaluate(root =>
          [root,...root.querySelectorAll(".skin-transparency,.skin-header,.skin-filters,.skin-info,.skin-stats,.skin-actions,.app-select-trigger")]
            .filter(el=>el.scrollWidth>el.clientWidth+1 || el.getBoundingClientRect().right>innerWidth+1)
            .map(el=>el.className));
        assert.deepEqual(clipped,[],`skins ${width}: ${clipped}`);
        console.log("Skins",width,"fits");
      }
      await page.setViewportSize({width:960,height:560});
      await page.goto("http://localhost/?previewRoute=sessions");
      const panel = page.locator(".session-maintenance-content");
      const summary = page.locator(".session-maintenance-summary");
      await summary.waitFor();
      if (!await panel.isVisible()) await summary.click();
      await panel.waitFor();
      const surface = await panel.evaluate(node => {
        const style = getComputedStyle(node);
        return [style.overflowY, style.overscrollBehaviorY];
      });
      assert.deepEqual(surface, ["visible", "auto"]);
      await summary.evaluate(node => node.scrollIntoView({block:"start"}));
      const top = await panel.evaluate(node => node.getBoundingClientRect().top);
      await page.mouse.move(550, Math.max(140, top + 30));
      await page.mouse.wheel(0, 320);
      await page.waitForFunction(y => document.querySelector(".session-maintenance-content").getBoundingClientRect().top < y - 5, top);
      assert.equal(await panel.evaluate(node => node.scrollTop),0);
      console.log("Sessions maintenance wheel scrolls the page");
      assert.deepEqual(errors,[]);
    } catch (error) {
      console.error((await page.locator("body").innerText()).slice(0,500));
      await capture("layout-failure");
      throw error;
    }
  } finally { await browser.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
