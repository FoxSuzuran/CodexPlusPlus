// 用相同的段落、滚动位置和窗口宽度对照原生布局，包含第一次就跳到长回复中部的情况。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const read = name => fs.readFileSync(path.resolve(__dirname, "../assets/inject/renderer-inject", name), "utf8");
const css = read("10-style.js").match(/@media screen \{\s*\.thread-scroll-container \[data-virtualized-turn\][^]*?\n      \}/)[0];
const turns = read("12-measured-turns.js");

async function run(browser, optimized, scenario) {
  const fractional = scenario === "fractional";
  const page = await browser.newPage({ viewport: { width: 1050, height: 710 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    const spans = count => "<span>output </span>".repeat(count);
    const rows = Array.from({length: 174}, (_, i) => `<div data-local-conversation-item-target-ids="tool">
      <p data-line="${i}"><span>${i} </span>${spans(18 + i % 39)}</p></div>`).join("");
    await page.setContent(`<style>
      [data-app-shell-active-page=false]{display:none}
      .thread-scroll-container{width:870px;height:646px;overflow:auto;overflow-anchor:none}
      p{margin:0;font:14px/${fractional ? 23.5 : 24}px monospace}
    </style><main data-app-shell-active-page="false">
      <div class="thread-scroll-container">
        <article data-virtualized-turn style="height: 17000px; contain: size; overflow-y: clip;">
          <div data-turn-key="turn">${rows}<div data-local-conversation-item-target-ids="special">
            <p id="mixed">${spans(16)}<button>Copy</button></p><p id="short">short</p>
          </div></div>
        </article>
        <textarea></textarea>
      </div></main>`);
    await page.evaluate(({ optimized, css, turns }) => {
      if (optimized) {
        new Function("codexPlusIsWindowsPlatform", `${turns}\ninstallCodexPlusMeasuredTurns();`)(true);
        const sheet = document.createElement("style");
        sheet.textContent = css;
        document.head.append(sheet);
      }
      const main = document.querySelector("main");
      const scroller = main.firstElementChild;
      const turn = scroller.firstElementChild;
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const settle = async () => { await frame(); await frame(); await frame(); };
      window.sample = async mode => {
        main.dataset.appShellActivePage = "false";
        await settle();
        if (mode === "resize") scroller.style.width = "590px";
        if (mode === "append") turn.querySelector("p").append(" extra".repeat(90));
        if (mode === "replace") turn.querySelector("p").replaceWith(turn.querySelector('[data-line="100"]').cloneNode(true));
        if (mode === "zoom") document.body.style.zoom = "1.25";
        if (mode === "paneZoom") scroller.style.zoom = "1.25";
        if (mode === "font") {
          const style = document.createElement("style");
          style.textContent = "p { font-size:17px }";
          document.head.append(style);
        }
        if (mode === "theme") {
          document.documentElement.dataset.theme = "other";
          document.body.style.setProperty("--row-height", "28px");
        }
        if (mode === "cleanup") window.__codexPlusMeasuredTurnsCleanup?.();
        main.dataset.appShellActivePage = "true";
        if (mode === "focus") turn.querySelector("button").focus({preventScroll:true});
        else document.querySelector("textarea").focus({preventScroll:true});
        scroller.scrollTop = mode === "start" ? 0 : mode === "end" ? 5900 : 3850;
        await settle();
        const visibility = selector => getComputedStyle(turn.querySelector(selector)).contentVisibility;
        const at = y => document.elementFromPoint(100, y)?.closest("p")?.dataset.line;
        const geometry = [scroller.scrollHeight, scroller.scrollTop, turn.firstElementChild.offsetHeight,
          at(55), at(295), at(529), document.activeElement.tagName];
        return {geometry, marked:turn.hasAttribute("data-codex-plus-text-measured"),
          paragraphs:turn.querySelectorAll("[data-codex-plus-text-height]").length,
          visibility:visibility("p"), mixed:visibility("#mixed"), short:visibility("#short")};
      };
    }, {optimized, css, turns});
    const samples = {};
    const modes = scenario === "scroll" ? ["cold", "cached", "start", "end", "focus", "print", "cleanup"]
      : fractional ? ["cold", "cached", "end"] : ["cold", "cached", scenario, "cleanup"];
    for (const mode of modes) {
      if (mode === "print" || mode === "cleanup") await page.emulateMedia({media:mode === "print" ? "print" : "screen"});
      const { geometry, visibility, marked, paragraphs, mixed, short } = await page.evaluate(mode => window.sample(mode), mode);
      assert.ok(geometry[3] && geometry[4] && geometry[5], `blank text in ${mode}`);
      assert.equal(mixed, "visible");
      assert.equal(short, "visible");
      if (fractional) assert.equal(marked, false);
      if (optimized && !fractional && ["cached", "start", "end"].includes(mode)) {
        assert.equal(marked, true, mode);
        assert.equal(paragraphs, 174);
        assert.equal(visibility, "auto");
      }
      if (["cold", "focus", "resize", "append", "replace", "print", "cleanup", "theme", "zoom", "paneZoom", "font"].includes(mode)) {
        assert.equal(visibility, "visible", mode);
      }
      if (mode === "cleanup") assert.equal(paragraphs, 0);
      const picture = await page.screenshot({ clip: { x: 14, y: 16, width: 548, height: 600 } });
      samples[mode] = { geometry, picture };
    }
    assert.deepEqual(errors, []);
    return samples;
  } finally { await page.close(); }
}

(async () => {
  const browser = await chromium.launch({channel:"msedge", headless:true});
  try {
    for (const scenario of ["zoom", "paneZoom", "font", "theme", "scroll", "fractional", "resize", "append", "replace"]) {
      const baseline = await run(browser, false, scenario);
      const candidate = await run(browser, true, scenario);
      for (const mode of Object.keys(baseline)) {
        assert.deepEqual(candidate[mode].geometry, baseline[mode].geometry, mode);
        assert.ok(candidate[mode].picture.equals(baseline[mode].picture), `${mode} pixels`);
      }
      console.log("PASS measured text, matching pixels and positions", scenario, Object.keys(baseline).length);
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
