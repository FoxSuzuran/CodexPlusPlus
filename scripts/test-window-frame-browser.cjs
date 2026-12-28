const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const baseline = process.env.WINDOW_BASELINE;
const read = (dir, name) => fs.readFileSync(path.join(dir, name), "utf8");
function inputs(dir) {
  const source = read(dir || path.join(__dirname, "../assets/inject"), "renderer-inject.js");
  const fn = name => {
    const match = source.match(new RegExp(`^  function ${name}\\([^]*?^  \\}`, "m"));
    assert.ok(match, name);
    return match[0];
  };
  const settings = source.slice(source.indexOf("  function defaultCodexPlusSettings()"), source.indexOf("  // Dream skin runtime"));
  const scroll = source.slice(source.indexOf("  function threadScrollRestoreEnabled("), source.indexOf("  async function postJson("));
  const constants = [...source.matchAll(/^  const codexThreadScroll\w+ = .+;$/gm)].map(m => m[0]).join("\n");
  const helpers = [constants, settings, scroll, fn("ensureCodexPlusScopedStyle"), fn("codexPluginMarketplacePatchEnabled")].join("\n");
  const slots = source.slice(source.indexOf("  function installCodexPlusSlotStyle("), source.indexOf("  /**\n   * 侧边面板："));
  assert.ok(slots.includes("function refreshCodexPlusMessageSlots("));
  return { helpers, slots, effects: read(dir || path.join(__dirname, "../assets/extensions/typing-effects"), "effects.js") };
}

async function replay(browser, label, files) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2 });
  try {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setContent(`<main><div class="thread-scroll-container" style="height:400px;overflow:auto">
      <div style="height:20000px"><article data-turn-key="a">reply</article></div></div>
      <section data-codex-composer-root style="position:fixed;left:45%;top:70%">
        <div class="ProseMirror" contenteditable="true" style="width:360px;line-height:24px">example</div>
      </section></main>`);
    const result = await page.evaluate(async ({ helpers, slots, effects, label }) => {
      const stats = { label, reads: 0, writes: 0, observerTimers: 0, hashSteps: 0 };
      const setup = new Function("localStorage", "setTimeout", `
        const sessionKey = x => x, codexPlusUiSlotCleanups = new Map(), codexPlusBackendSettingsLoaded = true, codexPlusMessageSlotRefreshDelayMs = 300,
          codexPlusBackendSettings = {codexAppThreadScrollRestore:true, codexAppPluginMarketplaceUnlock:true},
          conversationViewDefaultWidth = 900, codexPlusSettingsKey = "settings",
          codexPlusRegistry = {slots:new Map([["proxy",{slot:"composer.above"}],["usage",{slot:"composer.below"}]]),
            messageActions:new Map(), messageDecorations:new Map()},
          codexPlusExtensionItems = map => [...map.values()],
          isCodexPlusExtensionNode = el => !!el?.closest?.("[data-codex-plus-ext]");
        ${helpers}
        ${slots}
        return { style:installCodexPlusSlotStyle, ensure:ensureCodexPlusScopedStyle, messages:refreshCodexPlusMessageSlots,
          disconnect:()=>syncCodexPlusMessageObserver(false), save:saveThreadScrollPositionNow,
          onChange:syncThreadScrollStateForMutations, market:codexPluginMarketplacePatchEnabled };
      `);
      const api = setup({ getItem() { stats.reads++; return "{}"; }, setItem() { stats.writes++; } },
        () => ++stats.observerTimers);
      const scroller = document.querySelector(".thread-scroll-container");
      scroller.scrollTop = 19600;
      window.__codexThreadScrollEntries = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [
        `thread-${i}`, { top: 19600, scrollHeight: 20000, clientHeight: 400, at: i + 1, atBottom: true },
      ]));
      api.messages();
      const token = document.querySelector("article").firstChild;
      for (let i = 0; i < 200; i++) token.data = `reply-${i}`;
      await Promise.resolve();
      api.disconnect();
      if (label === "before" && !stats.observerTimers) throw Error("Baseline message observation was not exercised");
      api.style();
      const run = (fn, n) => {
        const samples = [];
        for (let j = 0; j < 9; j++) {
          const start = performance.now();
          for (let i = 0; i < n; i++) fn();
          if (j >= 2) samples.push((performance.now() - start) * 1000 / n);
        }
        return samples.sort((a, b) => a - b)[3];
      };
      stats.styleUs = run(api.style, 2000);
      api.save("thread-0", scroller);
      stats.reads = stats.writes = 0;
      stats.saveUs = run(() => api.save("thread-0", scroller), 500);
      const mutations = [{ target: token.parentNode, addedNodes: [token] }];
      stats.changeUs = run(() => { api.market(); api.onChange(mutations); }, 1000);
      const imul = Math.imul;
      Math.imul = (a, b) => { stats.hashSteps++; return imul(a, b); };
      api.style();
      Math.imul = imul;
      if (label === "after") {
        const a = api.ensure("verify-style", ".a{}", "fixture");
        if (a !== api.ensure("verify-style", ".a{}", "fixture")) throw Error("style was reinstalled");
        a.textContent = ".b{}";
        if (api.ensure("verify-style", ".a{}", "fixture").textContent !== ".a{}") throw Error("stale style");
        if (api.ensure("verify-style", ".c{}", "fixture").textContent !== ".c{}") throw Error("equal length update");
      }

      const editor = document.querySelector(".ProseMirror");
      editor.focus();
      window.getSelection().collapse(editor.firstChild, 3);
      stats.effects = [];
      for (const mode of ["stars", "rainbow", "fireworks"]) {
        let frame, seed = 183, clock = 100, clearPixels = 0, maxArea = 0;
        const random = Object.create(Math);
        random.random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
        const create = new Function("requestAnimationFrame", "cancelAnimationFrame", "Math", "performance",
          effects.replace("return Object.freeze({", "return Object.freeze({emit:emitCodexPlusTypingEffects,") +
          `\nreturn createCodexPlusTypingEffects(() => "${mode}")`);
        const effect = create(cb => { frame = cb; return 1; }, () => { frame = null; }, random, { now: () => clock });
        effect.install();
        if (!effect.emit(editor)) throw Error("Missing burst");
        const { canvas, context } = effect.state;
        const clear = context.clearRect.bind(context);
        context.clearRect = (x, y, w, h) => { clearPixels += w * h; clear(x, y, w, h); };
        const centers = [];
        let initialArea, initialClears;
        let calls = 0, time = 0;
        for (let i = 0; i < 110; i++) {
          clock += 16;
          if (i === 7 || i === 14) {
            editor.parentElement.style.left = i === 7 ? "76%" : "12%";
            effect.emit(editor);
          }
          if (!frame) break;
          const tick = frame;
          frame = null;
          const start = performance.now();
          tick(clock);
          time += performance.now() - start;
          if (i === 6) initialClears = clearPixels;
          calls++;
          if (!effect.state.canvas) break;
          maxArea = Math.max(maxArea, canvas.width * canvas.height);
          if (i === 0) initialArea = maxArea;
          const b = effect.state.bounds;
          for (const p of effect.state.particles) {
            if (p.x - b.left < 6 || p.y - b.top < 6 || p.x + 6 > b.left + b.width || p.y + 6 > b.top + b.height) {
              throw Error("Particle clipped");
            }
          }
          if ([0, 7, 14, 32].includes(i)) {
            const rect = canvas.getBoundingClientRect();
            if (Math.abs(rect.left - b.left) > .1 || Math.abs(rect.top - b.top) > .1) throw Error("Canvas offset");
            const p = effect.state.particles.at(-1);
            const x = Math.round((p.x - rect.left) * canvas.width / rect.width);
            const y = Math.round((p.y - rect.top) * canvas.height / rect.height);
            if (!context.getImageData(x - 7, y - 7, 15, 15).data.some((c, j) => j % 4 === 3 && c)) {
              throw Error("No pixels at expected coordinates");
            }
            centers.push([effect.state.particles.length, p.x, p.y]);
          }
          if ([6, 18, 36, 52].includes(i)) {
            // 跳转光标后，旧粒子消失的位置不能留下不透明像素。
            const { width, height } = canvas;
            const pixels = context.getImageData(0, 0, width, height).data;
            const points = effect.state.particles.map(p => [p.x - b.left, p.y - b.top]);
            for (let k = 3; k < pixels.length; k += 4) {
              if (!pixels[k]) continue;
              const index = (k - 3) / 4;
              const x = (index % width + 0.5) * b.width / width;
              const y = (Math.floor(index / width) + 0.5) * b.height / height;
              if (!points.some(([px, py]) => Math.abs(px - x) < 8 && Math.abs(py - y) < 8)) {
                throw Error(`Stale pixel in ${mode} at frame ${i}`);
              }
            }
          }
        }
        if (frame || effect.state.canvas || effect.state.particles.length) throw Error("Animation did not stop");
        effect.uninstall();
        editor.parentElement.style.left = "45%";
        stats.effects.push({mode, calls, clearPixels, initialClears, initialArea, maxArea, centers, time});
      }
      return stats;
    }, { ...files, label });
    assert.deepEqual(errors, []);
    return result;
  } finally { await page.close(); }
}

(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const before = baseline && inputs(baseline), after = inputs();
    const runs = [];
    for (const label of before ? ["before", "after", "after", "before"] : ["after"]) {
      const result = await replay(browser, label, label === "before" ? before : after);
      if (label === "after") {
        for (const key of ["writes", "reads", "observerTimers", "hashSteps"]) assert.equal(result[key], 0, key);
      }
      for (const [i, effect] of result.effects.entries()) {
        if (runs.length) assert.deepEqual(effect.centers, runs[0].effects[i].centers);
        if (label === "after") assert.ok(effect.clearPixels < 1920 * 1080 * effect.calls / 2);
      }
      runs.push(result);
      console.log(JSON.stringify(result, (key, value) => key === "centers" ? undefined : value));
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
