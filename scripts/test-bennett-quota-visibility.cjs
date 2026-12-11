const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const source = fs.readFileSync(process.env.BENNETT_SCRIPT ||
  path.join(process.env.APPDATA, "Codex++/user_scripts/market-bennett-ui-improvements.js"), "utf8");
const start = source.indexOf('  "hide-usage-alert"() {');
const end = source.indexOf("\n  },", start);
assert.ok(start >= 0 && end > start);
const feature = source.slice(start, end + "\n  }".length);

async function main() {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<div id="alerts"></div>
      <style>.banner { position: absolute; top: 10px; left: 10px; width: 400px; height: 50px; }</style>`);
    const result = await page.evaluate(async feature => {
      let hidden = true;
      let rectReads = 0;
      const rect = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function () {
        rectReads++;
        return rect.call(this);
      };
      Object.defineProperty(document, "hidden", { get: () => hidden });
      const dispose = new Function(`return ({${feature}})["hide-usage-alert"]();`)();
      const wait = () => new Promise(resolve => setTimeout(resolve, 150));
      const addAlert = (id, text) => {
        const alert = document.createElement("div");
        alert.id = id;
        alert.className = "banner";
        alert.textContent = text;
        alert.append(Object.assign(document.createElement("button"), { textContent: "Continue" }));
        document.getElementById("alerts").append(alert);
      };
      const hiddenAlert = id => document.getElementById(id)?.getAttribute("data-codex-plus-hidden-usage-alert") === "true";
      const setHidden = value => {
        hidden = value;
        document.dispatchEvent(new Event("visibilitychange"));
      };
      try {
        for (let i = 0; i < 100; i++) addAlert(`ordinary-${i}`, "A regular informational banner stays visible.");
        addAlert("quota", "Codex message limit reached; quota will reset. Upgrade to Plus.");
        await wait();
        const background = { rectReads, quotaHidden: hiddenAlert("quota") };
        rectReads = 0;
        setHidden(false);
        await wait();
        const resumed = { rectReads, quotaHidden: hiddenAlert("quota"), ordinaryHidden: hiddenAlert("ordinary-0") };
        rectReads = 0;
        addAlert("late", "Codex message limit reached; quota will reset. Upgrade to Plus.");
        setHidden(true);
        await wait();
        const hiddenAgain = { rectReads, quotaHidden: hiddenAlert("late") };
        setHidden(false);
        await wait();
        const lateRecovered = hiddenAlert("late");
        dispose();
        return { background, resumed, hiddenAgain, lateRecovered, removed: !hiddenAlert("quota") && !hiddenAlert("late") };
      } finally {
        Element.prototype.getBoundingClientRect = rect;
      }
    }, feature);
    console.log(JSON.stringify(result));
    assert.deepEqual(result.background, { rectReads: 0, quotaHidden: false });
    assert.equal(result.resumed.quotaHidden, true);
    assert.equal(result.resumed.ordinaryHidden, false);
    assert.ok(result.resumed.rectReads <= 101, "measure each eligible alert once");
    assert.deepEqual(result.hiddenAgain, { rectReads: 0, quotaHidden: false });
    assert.equal(result.lateRecovered, true);
    assert.equal(result.removed, true);
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
