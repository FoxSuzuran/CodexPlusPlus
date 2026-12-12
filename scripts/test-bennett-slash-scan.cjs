const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const source = fs.readFileSync(process.env.BENNETT_SCRIPT ||
  path.join(process.env.APPDATA, "Codex++/user_scripts/market-bennett-ui-improvements.js"), "utf8");
const start = source.indexOf('  "slash-menu-polish"() {');
const end = source.indexOf("\n  },", start);
assert.ok(start >= 0 && end > start);

async function main() {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setContent(`<main>answer</main><nav></nav><section class="[container-name:home-main-content]"></section>
      <div contenteditable="true" class="ProseMirror"></div>`);
    const result = await page.evaluate(async feature => {
      let hidden = false, scans = 0;
      Object.defineProperty(document, "hidden", { get: () => hidden });
      const all = document.querySelectorAll.bind(document);
      document.querySelectorAll = selector => {
        if (selector.includes("container-name:home-main-content")) scans++;
        return all(selector);
      };
      const dispose = new Function(`return ({${feature}})["slash-menu-polish"]();`)();
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const wait = () => new Promise(resolve => setTimeout(resolve, 180));
      const editor = document.querySelector(".ProseMirror");
      const main = document.querySelector("main"), nav = document.querySelector("nav");
      const addNoise = parent => {
        const noise = document.createElement("span");
        noise.dataset.codexpp = "nav-group";
        parent.append(noise);
        return noise;
      };
      scans = 0;
      for (let i = 0; i < 20; i++) {
        main.firstChild.data += "a";
        nav.replaceChildren(document.createElement("button"));
        editor.textContent = `ordinary ${i}`;
        editor.dispatchEvent(new Event("input", { bubbles: true }));
        await frame();
      }
      const idle = scans;
      const home = addNoise(document.querySelector("section"));
      await frame();
      const beforeSlash = scans;
      editor.textContent = "/a";
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      await frame();
      const slash = scans > beforeSlash;
      const overlay = document.createElement("div");
      overlay.setAttribute("data-composer-overlay-floating-ui", "true");
      const inner = addNoise(overlay);
      document.body.append(overlay);
      await wait();
      const overlayClean = !inner.isConnected;
      editor.textContent = "";
      overlay.remove();
      await wait();
      hidden = true;
      document.dispatchEvent(new Event("visibilitychange"));
      const hiddenHome = addNoise(document.querySelector("section"));
      await wait();
      const paused = hiddenHome.isConnected;
      hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
      await wait();
      const resumed = !hiddenHome.isConnected;
      dispose();
      const after = scans;
      addNoise(document.querySelector("section"));
      document.dispatchEvent(new Event("visibilitychange"));
      await wait();
      return { idle, homeClean: !home.isConnected, slash, overlayClean, paused, resumed, disposed: scans === after };
    }, source.slice(start, end + "\n  }".length));
    console.log(JSON.stringify(result));
    assert.deepEqual(errors, []);
    assert.deepEqual(result, { idle: 0, homeClean: true, slash: true, overlayClean: true,
      paused: true, resumed: true, disposed: true });
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
