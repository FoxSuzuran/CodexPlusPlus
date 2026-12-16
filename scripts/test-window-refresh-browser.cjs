// 用合成页面回放主题挂载、心跳、输入区插槽和会话管理器查找。只读本地代码。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

function sources(folder) {
  const read = name => fs.readFileSync(path.join(folder || path.resolve(__dirname, "..",
    name === "assets.rs" ? "crates/codex-plus-core/src" : "assets/inject/renderer-inject"), name), "utf8");
  const between = (text, first, next) => {
    const start = text.indexOf(first);
    const end = text.indexOf(next, start);
    assert.ok(start >= 0 && end > start, first);
    return text.slice(start, end);
  };
  const rust = between(read("assets.rs"), "fn dream_skin_skin_api_bootstrap_script(", "fn dream_skin_target_payload_signature(");
  const skin = between(rust, "(() => {{", '"#,')
    .replaceAll("{{", "{").replaceAll("}}", "}");
  return {
    skin,
    backend: between(read("40-backend-settings.js"), "  function renderBackendStatus(", "  function withBackendTimeout("),
    slots: read("92-extension-slots.js"),
    manager: between(read("70-model-catalog.js"), "  function codexModelSubmitManager(", "  const codexCollaborationModeRuntime ="),
  };
}

async function replay(browser, before, scripts, mixed) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.setContent(`<div id="root">
      <aside class="app-shell-left-panel"><div id="navigation"><span class="codex-plus-sidebar-nav-status"></span></div>
        ${"<button>thread</button>".repeat(450)}</aside>
      <main class="main-surface"><div role="main">
        ${`<article><p>${"<span>word</span>".repeat(60)}</p></article>`.repeat(120)}
      </div><div data-codex-composer-root style="height:50px"></div></main>
      <main hidden><div data-codex-composer-root style="height:50px"></div></main></div>`);
    const result = await page.evaluate(async ({ scripts, before, mixed }) => {
      const assert = (ok, reason) => { if (!ok) throw Error(reason); };
      let queries = 0, rects = 0, hidden = false, timer = 0;
      const scheduled = new Map();
      const flush = async () => {
        await Promise.resolve();
        const jobs = Array.from(scheduled.values());
        scheduled.clear();
        jobs.forEach(fn => fn());
        await Promise.resolve();
      };
      const one = document.querySelector.bind(document), all = document.querySelectorAll.bind(document);
      document.querySelector = selector => { queries++; return one(selector); };
      document.querySelectorAll = selector => { queries++; return all(selector); };
      Object.defineProperty(document, "hidden", {get: () => hidden});
      const stats = {before};
      const median = (fn, n) => {
        const times = [];
        for (let sample = 0; sample < 9; sample++) {
          const start = performance.now();
          for (let i = 0; i < n; i++) fn();
          if (sample >= 2) times.push((performance.now() - start) * 1000 / n);
        }
        return +times.sort((a,b) => a-b)[3].toFixed(2);
      };
      const install = new Function("setTimeout", "clearTimeout", scripts.skin);
      const run = () => install(fn => { scheduled.set(++timer,fn); return timer; }, id => scheduled.delete(id));
      run();
      assert(all("article[data-ds-part=message]").length === 120, "initial messages");
      const text = one("article p");
      queries = 0;
      for (let i = 0; i < 40; i++) {
        text.insertAdjacentHTML("beforeend","<code><span>chunk</span></code>");
        await flush();
      }
      stats.streamPageQueries = queries;
      assert(before ? queries >= 40 : queries === 0, "streaming scan");
      const surface = one(".main-surface");
      surface.insertAdjacentHTML("beforeend", `<section><article id="new"></article>
        <div class="dream-skin-home"><div id="first"></div><div id="second"></div></div>
        <div data-feature="game-source"></div><div role="dialog" popover="hint"></div></section>`);
      await flush();
      assert(one("#new").dataset.dsPart === "message", "new message");
      assert(one("#first").dataset.dsPart === "home-hero", "first child");
      assert(one("[data-feature]").dataset.dsPart === "project-list", "precedence");
      assert(!one("[popover]").dataset.dsPart, "ignore preview hint");
      one("#first").remove();
      await flush();
      assert(one("#second").dataset.dsPart === "home-hero", "removed first child");
      if (!before) {
        const dialog = one("[popover]");
        dialog.removeAttribute("popover");
        await flush();
        assert(dialog.dataset.dsPart === "dialog", "late attributes");
        hidden = true;
        surface.insertAdjacentHTML("beforeend", "<article id='late'></article>");
        queries = 0;
        await flush();
        assert(!queries && !one("#late").dataset.dsPart, "hidden tab");
        hidden = false;
        document.dispatchEvent(new Event("visibilitychange"));
        await flush();
        assert(one("#late").dataset.dsPart === "message", "resume");
        surface.insertAdjacentHTML("beforeend", "<article></article>");
        await Promise.resolve();
        run();
        assert(!scheduled.size, "reinject cancels the old scan");
      }
      window.__CODEX_PLUS_DREAM_SKIN_API_OBSERVER__.disconnect();
      const backend = new Function(`
        let codexPlusVersion = "", codexPlusBackendStatus = {version:"1", status:"ok"}, codexPlusBridgeFailureCount = 0;
        const CODEX_PLUS_BRIDGE_FAILURE_THRESHOLD = 3, codexPlusSidebarNavId = "navigation",
          codexPlusRailNavId = "rail", codexPlusPageClass = "codex-plus-page-overlay";
        ${scripts.backend}
        return { render:renderBackendStatus, fail: n => codexPlusBridgeFailureCount = n };
      `)();
      backend.render();
      const observer = new MutationObserver(() => {});
      observer.observe(document.body,{subtree:true, childList:true, attributes:true});
      queries = 0;
      backend.render();
      stats.heartbeatPageQueries = queries;
      stats.heartbeatWrites = observer.takeRecords().length;
      observer.disconnect();
      stats.heartbeatUs = median(backend.render, 50);
      stats.heartbeatWithChangeUs = median(() => {
        text.classList.toggle("streaming");
        backend.render();
      }, 40);
      for (const cls of ["codex-plus-page-overlay","codex-plus-modal-overlay"]) {
        const overlay = document.createElement("div");
        overlay.className = cls;
        overlay.innerHTML = "<span data-codex-plus-version></span><span data-codex-backend-indicator></span><span data-codex-backend-status></span>";
        document.body.append(overlay);
        backend.fail(3); backend.render();
        assert(overlay.firstChild.textContent === "Codex++ 1" && overlay.lastChild.dataset.status === "degraded", "degraded");
        backend.fail(0); backend.render();
        assert(overlay.lastChild.dataset.status === "ok", "restored");
        overlay.remove();
      }
      if (!before) {
        assert(!stats.heartbeatWrites && !stats.heartbeatPageQueries, "idle heartbeat");
        const workspace = document.createElement("div");
        workspace.setAttribute("data-app-shell-workspace", "");
        workspace.innerHTML = `<div data-codex-plus-workspace-page class="codex-plus-page-overlay"><span data-codex-backend-status></span></div>`;
        document.body.append(workspace);
        document.documentElement.setAttribute("data-codex-plus-page-open", "");
        backend.fail(3); backend.render();
        assert(workspace.querySelector("span").dataset.status === "degraded", "workspace page heartbeat");
        backend.fail(0); backend.render();
        assert(workspace.querySelector("span").dataset.status === "ok", "workspace page recovery");
        workspace.remove();
        document.documentElement.removeAttribute("data-codex-plus-page-open");
        one("#navigation").id = "rail";
        one("#rail").innerHTML = '<span class="codex-plus-sidebar-nav-status"></span>';
        backend.render();
        assert(one("#rail span").dataset.status === "ok", "new rail");
      }
      const registry = {slots:new Map()};
      const refresh = new Function("codexPlusRegistry","visibleElement",`
        const codexPlusExtensionItems = map => [...map.values()];
        const markCodexPlusExtensionNode = node => node.dataset.codexPlusExt = "fixture";
        const isExtensionUiNode = node => !!node.closest("[data-codex-plus-ext]");
        const runCodexPlusExtensionCallback = (_, __, fn) => ({ok:true, value:fn()});
        ${scripts.slots}
        installCodexPlusSlotStyle = () => {};
        return refreshCodexPlusUiSlots;
      `)(registry, node => { rects++; return node.getBoundingClientRect().height > 0; });
      for (const slot of ["composer.above","composer.below"]) registry.slots.set(slot, {
        slot, id:slot, scriptKey:"test", render({container}) { container.textContent = slot; },
      });
      refresh();
      queries = rects = 0;
      refresh();
      stats.slotQueries = queries;
      stats.slotReads = rects;
      stats.slotUs = median(refresh, 45);
      assert(rects === (before ? 4 : 2) * (1 + 9 * 45), "visibility shared only within a refresh");
      assert(all("[data-codex-plus-ui-slot]").length === 2, "slot count");
      const pages = all("main");
      pages[0].hidden = true;
      pages[1].hidden = false;
      refresh();
      assert(pages[1].querySelectorAll("[data-codex-plus-ui-slot]").length === 2 &&
        !pages[0].querySelector("[data-codex-plus-ui-slot]"), "switched slots");
      const oldComposer = pages[1].querySelector("[data-codex-composer-root]");
      const replacement = oldComposer.cloneNode(false);
      registry.slots.set("rebuild", { slot:"composer.above", id:"rebuild", scriptKey:"fixture",
        render() { oldComposer.replaceWith(replacement); } });
      refresh();
      assert(replacement.querySelector('[data-codex-plus-ui-slot="composer.below"]'), "renderer replaced a pending anchor");
      const find = new Function(`${scripts.manager}; return codexModelSubmitManager;`)();
      const tag = {};
      const manager = { forHost: () => 1 };
      const module = { tag, getter(scope) {
        if (!scope) throw Error("AppServerManager RPC");
        return scope.get().forHost("local");
      }};
      for (let i = 0; i < 750; i++) module["export" + i] = () => i;
      one("#root").__reactContainer$fixture = {memoizedState: {memoizedState: {current:{scope:tag, get:()=>manager}}}};
      assert(find(module) === 1, "manager");
      stats.managerUs = median(() => find(module), 80);
      module.getter = function updated(scope) {
        if (!scope) throw Error("AppServerManager RPC");
        return 1 + scope.get().forHost("local");
      };
      assert(find(module) === 2, "new export");
      if (mixed) {
        // 不使用模拟时钟。计入实际等到下一次绘制回调的时间，单列同步 JS 时间。
        registry.slots.delete("rebuild");
        const root = one("#root");
        const primary = pages[0];
        pages[1].remove();
        const panes = [primary];
        while (panes.length < 5) {
          const pane = primary.cloneNode(true);
          pane.removeAttribute("id");
          for (const el of pane.querySelectorAll("[id]")) el.removeAttribute("id");
          root.appendChild(pane);
          panes.push(pane);
        }
        const replies = panes.map(n => n.querySelector("article p"));
        primary.hidden = false;
        refresh();
        const control = mixed === "control";
        if (control) {
          registry.slots.clear();
          refresh();
        } else {
          new Function(scripts.skin)();
          new Function("codexPlus", scripts.rainbow)({
            extension: fn => fn({ config:{}, effect: setup => { window.cleanupRainbow = setup(); } }),
          });
        }
        const meters = panes.map(n => {
          const host = n.querySelector("[data-codex-composer-root]");
          host.setAttribute("data-composer-surface-overflow", "");
          host.innerHTML = '<span role="img" aria-label="上下文用量 25%"><svg width="16" height="16"></svg></span>';
          return host.firstChild;
        });
        const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())));
        const count = 120;
        const frames = [], sync = [], changes = [];
        let active = 0;
        await frame();
        await frame();
        queries = rects = 0;
        let last = performance.now();
        for (let i = 0; i < count; i++) {
          const switchNow = i % 6 === 0;
          if (switchNow) {
            panes[active].hidden = true;
            active = (active + 1) % panes.length;
            panes[active].hidden = false;
          }
          for (const p of replies) p.insertAdjacentHTML("beforeend","<code><span>token</span></code>");
          replies[active].classList.toggle("streaming");
          if (i % 4 === 0) meters[active].setAttribute("aria-label", `上下文用量 ${25 + (i % 70)}%`);
          if (!control && (switchNow || i % 10 === 0)) {
            refresh();
            find(module);
          }
          if (!control && i % 60 === 0) backend.render();
          sync.push(performance.now() - last);
          const now = await frame();
          if (switchNow) changes.push(now - last);
          frames.push(now - last);
          last = now;
        }
        const summary = values => {
          values.sort((a,b) => a - b);
          const percentile = q => +values[Math.ceil(values.length*q)-1].toFixed(2);
          return { n:values.length, p50:percentile(.5), p95:percentile(.95), above50:values.filter(v=>v>50).length };
        };
        stats.mixed = {control, queries, rects, sync:summary(sync), frames:summary(frames), switches:summary(changes)};
        assert(all("[data-rainbow-part=meter]").length === (control ? 0 : 5), "all progress meters mounted");
        const expected = control ? 0 : 2;
        assert(all("[data-codex-plus-ui-slot]").length === expected &&
          panes[active].querySelectorAll("[data-codex-plus-ui-slot]").length === expected, "active composer slots");
        assert(replies.every(p => p.querySelectorAll("code").length === count + 40), "no lost output");
        window.cleanupRainbow?.();
        window.__CODEX_PLUS_DREAM_SKIN_API_OBSERVER__.disconnect();
      }
      return stats;
    }, {scripts, before, mixed});
    assert.deepEqual(errors, []);
    console.log(JSON.stringify(result));
  } finally { await page.close(); }
}

(async () => {
  const browser = await chromium.launch({channel:"msedge", headless:true});
  try {
    const baseline = process.env.REFRESH_BASELINE;
    const mixed = process.env.REFRESH_MIXED === "1";
    const sequence = mixed && baseline ? ["control",true,false,false,true,"control"] :
      baseline ? [true,false,false,true] : [false];
    for (const stage of sequence) {
      const before = stage === true;
      const files = sources(before ? baseline : null);
      if (mixed) {
        const rainbow = before ? process.env.RAINBOW_CONTEXT_BASELINE : process.env.RAINBOW_CONTEXT_SCRIPT;
        assert.ok(rainbow, "Use the matching local rainbow-context-bar script for mixed replay");
        files.rainbow = fs.readFileSync(rainbow, "utf8");
      }
      await replay(browser,before,files,stage === "control" ? stage : mixed);
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
