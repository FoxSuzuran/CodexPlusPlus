const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const dir = path.join(__dirname, "../assets/inject/renderer-inject");
const read = name => fs.readFileSync(path.join(dir, name), "utf8");
const share = read("80-session-share.js");
const style = read("10-style.js");
const source = share.slice(share.indexOf("  const codexPlusToastLimit"), share.indexOf("  function retireSessionSharing"));
const css = style.slice(style.indexOf("      #codex-plus-toast-stack {"), style.indexOf("      .codex-delete-confirm-overlay {"));

async function main() {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 720, height: 680 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setContent(`<style>${css}</style><main></main>`);
    const result = await page.evaluate(async source => {
      const timers = new Map();
      let id = 0, reads = 0, undone = 0;
      const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
        ...height, get() { reads++; return height.get.call(this); },
      });
      const show = new Function("setTimeout", "clearTimeout", "postJson", "refreshRecentConversationsForHost",
        source + "\nreturn showToast;")(
        (callback, ms) => { timers.set(++id, { callback, ms }); return id; },
        key => timers.delete(key),
        async () => ({ status: "undone", message: "已恢复".repeat(32) }),
        async () => true,
      );
      const live = () => Array.from(document.querySelectorAll(".codex-delete-toast"));
      const spaced = () => {
        const rects = live().reverse().map(node => node.getBoundingClientRect());
        return rects.every((rect, i) => rect.right === innerWidth - 24 &&
          rect.top === (i ? rects[i - 1].bottom + 8 : 56));
      };
      const old = show("最早一条");
      show("第一条");
      show("换行".repeat(42), { type: "warn" });
      show("可以撤销", { undoToken: "fixture", onUndone: () => undone++ });
      old();
      await Promise.all(document.getAnimations().map(animation => animation.finished));
      const initial = live().map(node => node.querySelector(".codex-delete-toast-text").textContent.slice(0, 3));
      const positioned = spaced();
      live()[2].querySelector("button").click();
      await new Promise(resolve => setTimeout(resolve, 0));
      const resized = spaced() && [...timers.values()].some(timer => timer.ms === 5000);
      live()[1].querySelector(".codex-delete-toast-close").click();
      const closed = timers.size === 2 && live().length === 2 && spaced();
      for (const item of timers.values()) item.callback();
      const expired = timers.size === 0 && !live().length;
      document.getElementById("codex-plus-toast-stack")?.remove();
      let actions = 0;
      show("操作", { actionLabel: "执行", onAction: () => actions++ });
      live()[0].querySelector("button").click();
      await new Promise(resolve => setTimeout(resolve, 0));
      return { initial, positioned, resized, undone, closed, expired, actions, remaining: live().length, reads };
    }, source);
    assert.deepEqual(errors, []);
    assert.deepEqual(result, {
      initial: ["第一条", "换行换", "可以撤"], positioned: true, resized: true,
      undone: 1, closed: true, expired: true, actions: 1, remaining: 0, reads: 0,
    });
    console.log(JSON.stringify(result));
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
