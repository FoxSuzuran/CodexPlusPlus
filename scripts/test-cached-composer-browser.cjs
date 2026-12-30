const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const assets = path.resolve(__dirname, "../assets");
const read = file => fs.readFileSync(file, "utf8");
function inputs(dir) {
  const fragment = (name, subdir) => read(path.join(dir || path.join(assets, subdir), name));
  const extension = (name, engine) => fragment(engine, `extensions/${name}`) +
    "\n" + read(path.join(assets, "extensions", name, "main.js"));
  const renderer = dir || path.join(assets, "inject/renderer-inject");
  const optional = name => fs.existsSync(path.join(renderer, name)) ? read(path.join(renderer, name)) : "";
  return {
    css: optional("10-style.js").match(/@media screen \{\s*\.thread-scroll-container \[data-virtualized-turn\][^]*?\n      \}/)?.[0] || "",
    turns: optional("12-measured-turns.js"),
    slots: fragment("92-extension-slots.js", "inject/renderer-inject"),
    usage: extension("usage-statusline", "statusline.js"),
    proxy: extension("proxy-request-status", "status.js"),
  };
}

async function replay(browser, before, sources, format = "normal", priorRelease = false) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  try {
    const body = format === "normal" ? "tool" : (format === "spans" ? "<span>tool </span>" : "tool ").repeat(48);
    const row = `<div data-local-conversation-item-target-ids='tool'><p>${body}</p></div>`;
    const panes = Array.from({length:5}, (_, i) => `
      <main data-app-shell-active-page="${i === 0}">
        <div class="thread-scroll-container">
          <div data-virtualized-turn style="height:4157px;contain:size;overflow-y:clip">
            <div data-turn-key="turn">${row.repeat(150)}</div>
          </div>
          <div data-codex-composer-root data-composer-placement="thread">
            <div data-above-composer-conversation-id="local:thread-${i}"></div>
            <div class="wrapper"><div data-composer-surface-variant="default"><textarea></textarea></div></div>
          </div>
        </div>
      </main>`).join("");
    await page.setContent(`<style>
      [data-app-shell-active-page=false]{display:none}
      .thread-scroll-container{height:800px;width:868px;overflow:auto;overflow-anchor:none}
      p{font:12px/24px monospace;margin:0;white-space:nowrap}
      .wrapper{display:flex;flex-direction:column;gap:12px}
      [data-composer-surface-variant]{height:98px}
    </style>${panes}<aside>${'<button data-app-action-sidebar-thread-row>sidebar</button>'.repeat(150)}</aside>`);
    const stats = await page.evaluate(async ({slots,usage,proxy,turns,css}) => {
      if (turns) new Function("codexPlusIsWindowsPlatform", `${turns}\ninstallCodexPlusMeasuredTurns();`)(true);
      if (css) {
        const sheet = document.createElement("style");
        sheet.textContent = css;
        document.head.append(sheet);
      }
      const check = (value, error) => { if (!value) throw Error(error); };
      const timers = new Map(), registry = {slots:new Map()}, disposers = [];
      let token = 0, hidden = false, fetches = 0, measured = 0;
      const set = fn => { timers.set(++token,fn); return token; };
      const clear = id => timers.delete(id);
      const clock = { setTimeout:set, setInterval:set, clearTimeout:clear, clearInterval:clear };
      Object.defineProperty(document, "hidden", {get: () => hidden});
      const engine = slots && new Function("codexPlusRegistry", "visibleElement", `
        const codexPlusExtensionItems = map => Array.from(map.values());
        const markCodexPlusExtensionNode = node => node.dataset.codexPlusExt = "slot-test";
        const isExtensionUiNode = node => !!node.closest("[data-codex-plus-ext]");
        const runCodexPlusExtensionCallback = (key, kind, fn) => ({ok:true, value:fn()});
        const ensureCodexPlusScopedStyle = (id, css) => {
          if (document.getElementById(id)) return;
          const style = document.createElement("style");
          style.id = id; style.textContent = css; document.head.append(style);
        };
        ${slots}
        return {refresh:refreshCodexPlusUiSlots,prune:pruneRemovedCodexPlusUiSlots};
      `)(registry, node => { measured++; return node.getBoundingClientRect().height > 0; });
      const ctx = {
        call: async route => {
          fetches++;
          return {status:"ok", requests:[], events:[], entries:[], turns:[]};
        },
        registerSlot(item) { registry.slots.set(item.slot, { ...item, id:item.slot, scriptKey:"fixture" }); },
        effect(fn) { disposers.push(fn()); },
        on() { return () => {}; }, onScan() { return () => {}; }, provide() {},
      };
      const plus = {extension:fn=>fn(ctx), currentSession:()=>({id:"thread-0"}), currentSessionId:()=>"thread-0"};
      const load = (source, expose) => new Function("codexPlus","window","setTimeout","clearTimeout",source+"\nreturn "+expose)(
        plus, clock, set, clear);
      const meter = engine && load(usage, `({state:codexPlusUsageState,sync:codexPlusUsageSyncDom,
        visibleId:codexPlusUsageVisibleConversationId, id:codexPlusUsageStatusLineId})`);
      const observer = engine && new MutationObserver(records => engine.prune(records));
      if (engine) {
        load(proxy, "codexPlusProxyStatusState");
        engine.refresh();
        observer.observe(document.body, {childList:true,subtree:true,attributes:true,
          attributeFilter:["data-app-shell-active-page","data-codex-composer-root"]});
      }
      const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())));
      await frame();
      const pages = [...document.querySelectorAll("main")];
      const initial = { beforePaint:0, lateShift:0, maxShift:0, switches:0, remeasure:0 };
      const intervals = [], lookup = [], followup = [];
      const summary = values => {
        values.sort((a,b) => a-b);
        const quantile = q => +values[Math.ceil(values.length*q)-1].toFixed(2);
        return {p50:quantile(.5),p95:quantile(.95),above50:values.filter(n => n>50).length};
      };
      initial.descendants = pages[0].querySelector("[data-virtualized-turn]").getElementsByTagName("*").length;
      for (let i = 1; i <= 20; i++) {
        const current = pages[i%pages.length];
        const prior = pages[(i-1)%pages.length];
        const start = await frame();
        prior.dataset.appShellActivePage="false";
        current.dataset.appShellActivePage="true";
        const pane = current.firstElementChild;
        const editor = pane.querySelector("textarea");
        editor.focus({preventScroll:true});
        await Promise.resolve();
        lookup.push(performance.now()-start);
        const firstFrame = await frame();
        intervals.push(firstFrame-start);
        const slot = meter && '[data-codex-plus-ui-slot="composer.below"] #'+meter.id;
        if (slot && current.querySelector(slot)) initial.beforePaint++;
        const top = pane.querySelector("[data-codex-composer-root]");
        const first = top.getBoundingClientRect().height;
        measured = 0;
        engine?.refresh();
        initial.remeasure += measured;
        followup.push((await frame())-firstFrame);
        const delta = Math.abs(first-top.getBoundingClientRect().height);
        if (delta>.1) initial.lateShift++;
        initial.maxShift = Math.max(initial.maxShift, delta);
        initial.switches++;
        check(document.activeElement === editor, "lost focus");
        if (!engine) {
          check(!document.querySelector("[data-codex-plus-ui-slot]"), "slot in control page");
          continue;
        }
        check(current.querySelector(slot), "late slot");
        check(!prior.querySelector("[data-codex-plus-ui-slot]"), "old slot");
        check(meter.state.threadId === "thread-"+(i%pages.length), "wrong thread");
      }
      // 第一轮包含四个尚未显示过的页面，单列切回已显示页面的耗时，避免掩盖首次测量的代价。
      initial.firstVisitMs = summary(intervals.slice(0, pages.length-1));
      initial.revisitMs = summary(intervals.slice(pages.length-1));
      initial.switchFrameMs = summary(intervals);
      initial.focusAndObserversMs = summary(lookup);
      initial.followupMs = summary(followup);
      initial.measuredTurns = document.querySelectorAll("[data-codex-plus-text-measured]").length;
      if (!engine) return { ...initial, control:true };
      const host = pages[0].querySelector('[data-codex-plus-ui-slot="composer.above"]');
      const info = document.createElement("div");
      info.dataset.hidden="true";
      host.firstElementChild.append(info);
      initial.emptyHidden = getComputedStyle(host).display === "none";
      info.remove();
      const controls = pages[0].querySelector("[data-virtualized-turn]");
      controls.insertAdjacentHTML("beforeend", '<span data-response-annotation-conversation="thread-0">answer</span>'.repeat(250));
      let reads = 0;
      for (const n of controls.querySelectorAll("span")) {
        const rect = n.getBoundingClientRect.bind(n);
        n.getBoundingClientRect = () => { reads++; return rect(); };
      }
      check(meter.visibleId() === "thread-0", "assistant fallback");
      initial.lookupReads = reads;
      await frame();
      hidden = true;
      document.dispatchEvent(new Event("visibilitychange"));
      await frame();
      initial.hiddenTimers = timers.size;
      const old = fetches;
      for (const callback of [...timers.values()]) await callback();
      check(fetches === old, "hidden request");
      hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
      await frame();
      initial.resumed = timers.size;
      observer.disconnect();
      for (const dispose of disposers.reverse()) dispose();
      registry.slots.clear();
      engine.refresh();
      document.dispatchEvent(new Event("visibilitychange"));
      check(!timers.size, "leaked timers");
      return initial;
    }, sources);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({before, format, ...stats}));
    if (stats.control) {
      assert.equal(sources.control, true);
      assert.equal(stats.switches, 20);
      assert.equal(stats.lateShift, 0);
      assert.equal(stats.beforePaint, 0);
    } else if (before && !priorRelease) {
      assert.equal(stats.lookupReads, 250);
      assert.equal(stats.hiddenTimers, 3);
      assert.ok(stats.lateShift > 0 && stats.beforePaint < 20);
    } else {
      if (sources.turns) assert.equal(stats.measuredTurns, format === "spans" ? 5 : 0);
      assert.equal(stats.hiddenTimers, 0);
      assert.equal(stats.lookupReads, 1);
      assert.equal(stats.lateShift, 0);
      assert.equal(stats.beforePaint, 20);
      assert.ok(stats.emptyHidden);
      const olderTimers = before && !process.env.SWITCH_2926_BASELINE;
      assert.equal(stats.resumed, olderTimers ? 3 : 2, "check the number of resumed timers with no active request");
    }
  } finally { await page.close(); }
}

(async () => {
  const browser = await chromium.launch({channel:"msedge",headless:true});
  try {
    // SWITCH_BASELINE 对应修复前的旧版，SWITCH_2912_BASELINE 对应已修复首帧跳动的自用版。
    // 2.9.26 已经合并空闲状态栏定时器，回到前台时只恢复两项。
    const previous = process.env.SWITCH_2926_BASELINE || process.env.SWITCH_2912_BASELINE;
    const baseline = previous || process.env.SWITCH_BASELINE;
    const control = process.env.SWITCH_CONTROL === "1";
    const formats = process.env.SWITCH_STRESS === "1" ? ["normal","spans","text"] : ["normal"];
    for (const format of formats) {
      // 相同页面、切换顺序和输入框聚焦，仅去掉插槽引擎以及两条状态栏。
      if (control) {
        for (const bare of [true,false,false,true]) {
          await replay(browser, false, bare ? {control:true} : inputs(), format);
        }
        continue;
      }
      const order = !baseline ? [false] : !previous && formats.length === 1 ? [true,false] : [true,false,false,true];
      for (const before of order) await replay(browser, before, inputs(before ? baseline : null), format, !!previous);
    }
  } finally { await browser.close(); }
})().catch(error => {console.error(error);process.exitCode=1;});
