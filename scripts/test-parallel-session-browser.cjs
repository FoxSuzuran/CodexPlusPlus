const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const style = fs.readFileSync(path.join(__dirname, "../assets/inject/renderer-inject/10-style.js"), "utf8");
const rule = style.match(/@media screen \{\s*\.thread-scroll-container \[data-virtualized-turn\][^]*?\n      \}/)[0];

async function replay(page, css) {
  const turn = (index) => {
    const locked = "margin-top: 32px; contain: size; overflow-y: clip;";
    const sizing = index === 1 ? "" : index === 2 ? `height: auto; ${locked}`
      : index === 3 ? `height: 40%; ${locked}` : `height: ${410 + index * 12.5}px; ${locked}`;
    return `<article data-virtualized-turn style="${sizing}">
      <div data-turn-key="${index}" ${index === 4 ? "data-live-response-surface" : ""}>
        <p>${"<span>word </span>".repeat(100)}</p><button>Copy</button>
      </div></article>`;
  };
  const turns = Array.from({ length: 24 }, (_, i) => turn(i)).join("");
  await page.setContent(`<style>
    .thread-scroll-container { height: 640px; width: 760px; overflow: auto; overflow-anchor: none; }
    p { margin: 0; }
    ${css}
    </style>${Array.from({ length: 5 }, (_, i) => `
    <main data-app-shell-active-page="${i === 0}" ${i === 0 ? "" : "hidden"}>
      <div class="thread-scroll-container">${turns}</div>
    </main>`).join("")}`);
  return page.evaluate(async () => {
    const pages = [...document.querySelectorAll("main")];
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const snapshots = [], timings = [];
    for (let step = 0; step < 20; step++) {
      const active = step % pages.length;
      for (const [i, page] of pages.entries()) {
        if (i !== active) page.querySelector("[data-live-response-surface] p").append(" update");
      }
      const start = performance.now();
      for (const [i, page] of pages.entries()) {
        page.hidden = i !== active;
        page.dataset.appShellActivePage = String(i === active);
      }
      const view = pages[active].firstElementChild;
      const turns = view.children;
      if (step >= 5) view.style.width = "600px";
      if (step >= 10) turns[6].style.height = "785.5px";
      view.scrollTop = step >= 15 ? view.scrollHeight : 2400 + active * 485;
      const position = () => [view.scrollHeight, view.scrollTop, turns[6 + active].getBoundingClientRect().top];
      const before = position();
      await frame();
      await frame();
      timings.push(performance.now() - start);
      snapshots.push([before, position()]);
    }
    const current = document.querySelector("main:not([hidden])").firstElementChild;
    const nodes = [...current.children];
    const auto = () => nodes.map(node => getComputedStyle(node).contentVisibility === "auto");
    const normal = auto();
    nodes[7].querySelector("button").focus({ preventScroll: true });
    const focused = auto();
    nodes[7].querySelector("button").blur();
    nodes[8].style.removeProperty("height");
    const unlocked = auto();
    return { snapshots, normal, focused, unlocked, medianMs: timings.sort((a, b) => a - b)[10] };
  });
}

async function main() {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const original = await replay(page, "");
    const optimized = await replay(page, rule);
    assert.deepEqual(optimized.snapshots, original.snapshots);
    const eligible = Array.from({ length: 24 }, (_, i) => ![1, 2, 3, 4, 23].includes(i));
    assert.deepEqual(optimized.normal, eligible);
    assert.deepEqual(optimized.focused, eligible.map((on, i) => on && i !== 7));
    assert.deepEqual(optimized.unlocked, eligible.map((on, i) => on && i !== 8));
    await page.emulateMedia({ media: "print" });
    assert.equal(await page.locator("main:not([hidden]) article").evaluateAll(nodes =>
      nodes.some(node => getComputedStyle(node).contentVisibility === "auto")), false);
    assert.deepEqual(errors, []);
    console.log({ sessions: 5, switches: optimized.snapshots.length, matchingGeometry: true,
      medianMs: [original.medianMs, optimized.medianMs] });
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
