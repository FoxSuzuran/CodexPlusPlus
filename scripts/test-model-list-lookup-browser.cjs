// 只比较一次自检定位当前模型列表的开销，保留真实 DOM 结构，不计目录获取或菜单绘制。
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

function lookup(file) {
  const code = fs.readFileSync(file, "utf8");
  const start = code.indexOf("  function codexPlusModelPickerCurrentList(");
  const old = code.indexOf("  function codexPlusModelPickerMenu(");
  const end = code.indexOf("\n  }", code.indexOf("  function codexPlusModelPickerList("));
  assert.ok(Math.max(start, old) > 0 && end > Math.max(start, old));
  return code.slice(Math.max(start, old), end + 4) + (start < 0
    ? "\nreturn () => codexPlusModelPickerList(codexPlusModelPickerMenu());"
    : "\nreturn codexPlusModelPickerCurrentList;");
}

(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage();
    const current = lookup(path.resolve(__dirname, "../assets/inject/renderer-inject/71-model-picker-groups.js"));
    const previous = process.env.MODEL_LIST_BASELINE && lookup(process.env.MODEL_LIST_BASELINE);
    for (const size of [41, 400]) {
      await page.setContent(`<div data-model-picker-view="grid"><button role="menuitemradio"></button></div>
        <div data-model-picker-view="simple"><div id="list">${'<button role="menuitemradio">Model</button>'.repeat(size)}</div></div>`);
      const samples = await page.evaluate(({ current, previous }) => {
        const original = Element.prototype.querySelectorAll;
        let queries = 0;
        Element.prototype.querySelectorAll = function (selector) {
          if (selector.includes("menuitemradio")) queries++;
          return original.call(this, selector);
        };
        const results = [];
        const lookup = [new Function(current)(), previous && new Function(previous)()];
        for (const before of previous ? [true, false, false, true] : [false]) {
          const find = lookup[Number(before)];
          const list = document.getElementById("list");
          for (let i = 0; i < 12; i++) find();
          queries = 0;
          const at = performance.now();
          for (let i = 0; i < 250; i++) {
            if (find() !== list) throw Error("incorrect menu");
          }
          results.push({ before, queries, ms: +(performance.now() - at).toFixed(2) });
          const next = list.cloneNode(true);
          list.replaceWith(next);
          if (find() !== next) throw Error("stale list");
          next.parentElement.hidden = true;
          if (find() !== next) throw Error("lost temporarily hidden reasoning panel");
          next.parentElement.hidden = false;
        }
        document.getElementById("list").parentElement.remove();
        if (lookup[0]()) throw Error("picked grid after removal");
        return results;
      }, { current, previous });
      for (const sample of samples) assert.equal(sample.queries, sample.before ? 500 : 250);
      console.log(JSON.stringify({ size, samples }));
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
