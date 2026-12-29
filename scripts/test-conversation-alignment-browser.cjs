// Exercise the real observer separately from native editor focus and virtual list layout.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const source = fs.readFileSync(process.env.ALIGN_BASELINE || path.join(__dirname, "../assets/inject/renderer-inject.js"), "utf8");
const block = (start, end) => {
  const a = source.indexOf(start), b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start);
  return source.slice(a, b);
};

async function main() {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1680, height: 900 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const pane = active => `<main data-app-shell-active-page="${active}">
      <div class="thread-scroll-container">
        <div class="mx-auto w-full max-w-(--thread-body-max-width)" data-thread-user-message-navigation-content>
          <div data-virtualized-turn>${"<div class='line'><div>response</div></div>".repeat(3750)}</div>
        </div>
        <div data-thread-scroll-footer><div class="mx-auto w-full max-w-(--thread-composer-max-width)"><textarea></textarea></div></div>
      </div>
    </main>`;
    await page.setContent(`<style>
      body{margin:0}main{margin-left:300px}[data-app-shell-active-page=false]{display:none}
      .thread-scroll-container{height:800px;overflow:auto}.mx-auto{position:relative;margin:auto}
    </style><nav id="app-shell-sidebar"><button data-app-action-sidebar-thread-row>thread</button></nav>${pane(true)}${pane(false)}`);
    await page.evaluate(`
      const selectors = {conversationViewContentAnchor:"[data-thread-user-message-navigation-content]",
        conversationViewScrollContainer:".thread-scroll-container",conversationViewFooter:"[data-thread-scroll-footer]"};
      const settings = {conversationView:true,conversationViewMaxWidth:900};
      const conversationViewMinWidth = 320, conversationViewWidth = () => 900;
      const codexPlusSettings = () => settings, visibleElement = el => el.getBoundingClientRect().width > 0;
      const sendCodexPlusDiagnostic = () => {};
      ${block("  // 旧版（26.9xx 之前）内容容器类名清单", "  function codexNativeFastMenuProps(")}
      ${block("  function conversationViewRememberOriginals(", "  window.__codexPlusConversationViewCleanup")}
      ${block("  function ensureConversationViewRuntime(", "  function refreshConversationView(")}
      const align = conversationViewAlignNow;
      window.passes = 0;
      conversationViewAlignNow = () => { window.passes++; align(); };
      window.align = align;
      window.findContent = conversationViewFindContentEl;
      window.stopAlign = cleanupConversationView;
      ensureConversationViewRuntime();
      align();
    `);
    const result = await page.evaluate(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const settle = async () => { for (let n = 0; n < 5; n++) await frame(); };
      const [first, second] = document.querySelectorAll("main");
      const row = document.querySelector("button");
      await settle();
      window.passes = 0;
      for (let i = 0; i < 12; i++) {
        row.classList.toggle("hover");
        second.querySelector(".line").classList.toggle("stream");
        first.querySelector(".line").append(document.createElement("span"));
        await frame();
      }
      await settle();
      const noise = window.passes;
      first.dataset.appShellActivePage = "false";
      second.dataset.appShellActivePage = "true";
      await settle();
      const aligned = pane => {
        const hosts = pane.querySelectorAll(".thread-scroll-container > .mx-auto, [data-thread-scroll-footer] > .mx-auto");
        return hosts.length === 2 && [...hosts].every(el => el.style.maxWidth === "900px");
      };
      const switched = aligned(second) && !aligned(first);
      const measure = () => {
        const times = [];
        for (let n = 0; n < 24; n++) {
          const start = performance.now();
          window.align();
          times.push(performance.now() - start);
        }
        return +times.sort((a, b) => a - b)[11].toFixed(2);
      };
      const anchoredMs = measure();
      second.querySelector(".mx-auto").removeAttribute("data-thread-user-message-navigation-content");
      const structuralMs = measure();
      const content = second.querySelector(".mx-auto");
      const classes = content.className;
      content.className = "";
      const turn = content.firstElementChild;
      // 排除浏览器自身换行重排的时间，单独量查找，同时统计误入消息的样式查询。
      void content.offsetWidth;
      const originalStyle = window.getComputedStyle;
      let turnReads = 0;
      window.getComputedStyle = (...args) => {
        if (turn.contains(args[0])) turnReads++;
        return originalStyle(...args);
      };
      const misses = [];
      for (let n = 0; n < 7; n++) {
        const start = performance.now();
        window.findContent();
        misses.push(performance.now() - start);
      }
      window.getComputedStyle = originalStyle;
      const missingMs = +misses.sort((a, b) => a - b)[3].toFixed(2);
      turn.firstElementChild.className = classes;
      const pickedMessage = turn.contains(window.findContent());
      content.className = classes;
      const footer = second.querySelector("[data-thread-scroll-footer]");
      const old = footer.firstElementChild;
      const fresh = old.cloneNode(true);
      fresh.removeAttribute("style");
      old.replaceWith(fresh);
      await settle();
      const rebuilt = aligned(second) && !old.style.maxWidth;
      window.stopAlign();
      return { noise, switched, rebuilt, anchoredMs, structuralMs, missingMs, turnReads, pickedMessage };
    });
    console.log(JSON.stringify(result));
    assert.deepEqual(errors, []);
    if (!process.env.ALIGN_BASELINE) {
      assert.equal(result.noise, 0, "sidebar hover and cached-page streaming should not realign");
      assert.equal(result.turnReads, 0, "layout fallback must not ask for each message's computed style");
      assert.equal(result.pickedMessage, false, "utility classes inside a message do not make it a layout host");
      assert.ok(result.switched, "the active-page attribute alone must switch targets");
      assert.ok(result.rebuilt, "a replacement composer must be aligned and the old one restored");
    }
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
