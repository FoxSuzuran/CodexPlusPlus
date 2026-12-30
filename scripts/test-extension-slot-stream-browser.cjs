const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const folder = path.resolve(__dirname, "../assets/inject/renderer-inject");
const source = fs.readFileSync(path.join(folder, "92-extension-slots.js"), "utf8");
const baseline = process.env.SLOT_BASELINE && fs.readFileSync(process.env.SLOT_BASELINE, "utf8");

async function replay(browser, script, label) {
  const page = await browser.newPage();
  try {
    const rows = Array.from({ length: 100 }, (_, i) =>
      `<div data-app-action-sidebar-thread-row data-app-action-sidebar-thread-id="local:${i}">
        <button data-thread-title-trigger>Thread ${i}</button></div>`).join("");
    const turns = Array.from({ length: 24 }, (_, i) =>
      `<article data-turn-key="${i}"><p>${"<span>word </span>".repeat(100)}</p></article>`).join("");
    const pages = Array.from({ length: 5 }, (_, i) =>
      `<main data-app-shell-active-page="${!i}" ${i ? "hidden" : ""}><div class="thread-scroll-container"><div>${turns}</div></div></main>`).join("");
    await page.setContent(`<aside>${rows}</aside>${pages}`);
    return await page.evaluate(({ script, label }) => {
      let reads = 0, queries = 0, scheduled = null, disposed = 0;
      const registry = { slots: new Map(), messageActions: new Map(), messageDecorations: new Map() };
      for (const slot of ["sessionRow.suffix", "turn.after", "thread.bottom"]) {
        registry.slots.set(slot, { id: slot, slot, scriptKey: "fixture", render({ container }) {
          container.textContent = slot;
          return () => { disposed++; };
        } });
      }
      const query = document.querySelectorAll.bind(document);
      document.querySelectorAll = selector => { queries++; return query(selector); };
      const runtime = new Function("codexPlusRegistry", "visibleElement", "setTimeout", `
        const codexPlusExtensionItems = map => [...map.values()];
        const markCodexPlusExtensionNode = node => node.setAttribute("data-codex-plus-ext", "test");
        const isExtensionUiNode = node => !!node.closest("[data-codex-plus-ext]");
        const runCodexPlusExtensionCallback = (key, name, callback) => ({ok:true, value:callback()});
        ${script}
        installCodexPlusSlotStyle = () => {};
        syncCodexPlusMessageObserver = () => {};
        return { full:refreshCodexPlusUiSlots, stream:scheduleCodexPlusMessageSlotsRefresh };
      `)(registry, node => {
        reads++;
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      }, callback => { scheduled = callback; return 1; });
      const runMessage = () => {
        runtime.stream();
        const callback = scheduled;
        scheduled = null;
        callback?.();
      };
      runtime.full();
      const sidebar = query('[data-codex-plus-ui-slot="sessionRow.suffix"]');
      const timings = [];
      const text = document.querySelector("main p span").firstChild;
      for (let step = 0; step < 36; step++) {
        text.data = `chunk-${step}`;
        queries = reads = 0;
        const start = performance.now();
        runMessage();
        if (step >= 4) timings.push(performance.now() - start);
      }
      const result = { label, medianMs: timings.sort((a, b) => a - b)[16], queries, reads };
      if (disposed || sidebar.length !== 100 || ![...sidebar].every(node => node.isConnected)) {
        throw Error("Unchanged sidebar entries were lost");
      }
      const pages = query("main");
      pages[0].dataset.appShellActivePage = "false";
      pages[1].dataset.appShellActivePage = "true";
      pages[0].hidden = true;
      pages[1].hidden = false;
      if (label === "after") pages[2].hidden = false; // 切换过渡帧，缓存页仍有尺寸。
      runMessage();
      if (pages[0].querySelector("[data-codex-plus-ui-slot]") ||
          pages[1].querySelectorAll("[data-codex-plus-ui-slot]").length !== 25 || disposed !== 25) {
        throw Error("Thread ownership or cleanup mismatch");
      }
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      reads = 0;
      runMessage();
      result.hiddenReads = reads;
      return result;
    }, { script, label });
  } finally { await page.close(); }
}

(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const results = [];
    for (const label of baseline ? ["before", "after", "after", "before"] : ["after"]) {
      const result = await replay(browser, label === "before" ? baseline : source, label);
      results.push(result);
      if (label === "after") {
        assert.equal(result.hiddenReads, 0);
        assert.equal(result.reads, 25);
        assert.equal(result.queries, 3);
      }
    }
    console.log(JSON.stringify(results));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
