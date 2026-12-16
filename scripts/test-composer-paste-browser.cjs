// 真实 Chromium 选区、粘贴事件与旧 execCommand。用一次 Range 替换模拟编辑器控制器，
// 只核对派发路径与文本，不把替身的执行时间当作 Codex 粘贴延迟。
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function replay(browser, file, before) {
  const source = fs.readFileSync(file, "utf8");
  const start = source.indexOf("  const codexPlusPasteFixMaxInlineLength = ");
  const end = source.indexOf("  function codexPlusPasteFixExtension(", start);
  assert.ok(start >= 0 && end > start);
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.setContent(`<aside><div class="ProseMirror" contenteditable="true">hidden</div></aside>
      <main><div class="ProseMirror" contenteditable="true"></div></main>`);
    const result = await page.evaluate(({ code, before }) => {
      const editor = document.querySelector("main .ProseMirror");
      const other = document.querySelector("aside .ProseMirror");
      const view = { dom: editor, editable: true };
      const stats = { commands: 0, inserts: 0, native: 0 };
      const command = document.execCommand.bind(document);
      document.execCommand = (...args) => {
        stats.commands++;
        return command(...args);
      };
      const controller = {
        view,
        insertTextAtSelection(text) {
          stats.inserts++;
          const range = getSelection().getRangeAt(0);
          range.deleteContents();
          range.insertNode(document.createTextNode(text));
        },
      };
      const fiber = { memoizedProps: { composerController: controller } };
      editor.parentElement.__reactFiber$fixture = {
        memoizedProps: { editor: { view: { dom: other }, insertTextAtSelection() { throw Error("wrong editor"); } } },
        return: fiber,
      };
      const handler = new Function(`const codexPlusBackendSettingsLoaded = true;
        const codexPlusSettings = () => ({pasteFix:true});
        ${code}
        return codexPlusPasteFixHandler;`)();
      document.addEventListener("paste", handler, true);
      editor.addEventListener("paste", () => stats.native++);
      function paste(text, extra = {}) {
        editor.innerHTML = "<span>左选区右</span>";
        editor.focus();
        const span = editor.firstChild;
        getSelection().setBaseAndExtent(span.firstChild, 1, span.firstChild, 3);
        const event = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", { value: {
          getData: type => type === "text/plain" ? text : "", ...extra,
        } });
        span.dispatchEvent(event);
        return event.defaultPrevented;
      }
      const text = Array.from({ length: 100 }, (_, i) => `中文 ${i} **test**`).join("\r\n");
      const intercepted = paste(text);
      const sample = { ...stats, intercepted, elements: editor.querySelectorAll("*").length };
      if (before) return sample;
      if (editor.textContent !== `左${text.replace(/\r\n/g, "\n")}右`) throw Error("selection");
      if (!paste("字".repeat(20000)) || editor.textContent !== `左${"字".repeat(20000)}右`) throw Error("boundary");
      const released = [
        paste("字".repeat(20001)), paste(""), paste("图片", { files: [new File([""], "img.png")] }),
        paste("附件", { items: [{ kind: "file" }] }),
      ];
      for (const prop of ["composing", "isDestroyed", "editable"]) {
        view[prop] = prop !== "editable";
        released.push(paste("组词"));
        view[prop] = !view[prop];
      }
      editor.contentEditable = "false";
      released.push(paste("只读"));
      editor.contentEditable = "true";
      fiber.memoizedProps = {};
      released.push(paste("无控制器"));
      if (released.some(Boolean) || stats.native !== released.length || stats.commands ||
          stats.inserts !== 2 || other.textContent !== "hidden") throw Error("fallback");
      return { ...sample, fallbacks: stats.native };
    }, { code: source.slice(start, end), before });
    console.log(JSON.stringify({ before, ...result }));
    assert.equal(result.intercepted, true);
    assert.equal(result.commands, before ? 1 : 0);
    assert.equal(result.inserts, before ? 0 : 1);
    assert.ok(before ? result.elements >= 100 : result.elements === 1);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    if (process.env.RAIL_BASELINE) await replay(browser, process.env.RAIL_BASELINE, true);
    await replay(browser, path.join(__dirname, "../assets/inject/renderer-inject.js"), false);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
