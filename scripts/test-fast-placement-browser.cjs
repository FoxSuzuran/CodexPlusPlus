const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const source = fs.readFileSync(path.join(__dirname, "../assets/inject/renderer-inject/90-action-groups.js"), "utf8");
const start = source.indexOf("  function removeLegacyCodexServiceTierBadges(");
const end = source.indexOf("  function conversationViewRememberOriginals(", start);
assert.ok(start >= 0 && end > start);
const install = source.slice(start, end);

async function main() {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    for (const variant of ["home", "thread", "inline", "legacy"]) {
      for (const zoom of [0.8, 1, 1.25]) {
        await page.setContent(`<style>
          body{margin:0;zoom:${zoom};font:13px Arial}.composer{margin:40px 200px;width:700px}
          .utility{display:flex;height:50px}.body{border:1px solid;border-radius:18px;padding:10px}
          .footer{display:flex;align-items:center;justify-content:space-between;gap:10px}
          .grid{display:grid;grid-template-columns:1fr auto;gap:5px}.grid>.input{grid-column:1/-1}
          .controls{display:flex;align-items:center;gap:8px}.input{min-height:55px}button{height:30px}
          .codex-service-tier-badge{display:inline-flex;height:24px;width:70px}
          </style><div data-codex-plus-ext><div class="composer-footer"><button>openai</button></div></div>
          <div class="composer" data-ds-part="composer" ${variant === "legacy" ? "" : "data-codex-composer-root"}>
          ${variant === "home" ? `<div class="utility" data-composer-home-utility-bar-position="above"
            data-ds-part="composer-toolbar"><button>openai</button></div>` : ""}
          <div class="body" data-composer-body>
          ${["home", "thread"].includes(variant) ? `<div class="input" data-composer-input><div contenteditable="true"></div></div>` : ""}
          <div class="footer ${variant === "inline" ? "grid" : ""} ${variant === "legacy" ? "composer-footer" : ""}"
            ${variant !== "legacy" ? 'data-composer-footer-responsive data-ds-part="composer-toolbar"' : ""}>
          ${variant === "inline" ? `<div class="input" data-composer-input><div contenteditable="true"><button>openai</button></div></div>` : ""}
          <div class="controls"><button aria-label="更改权限">完全访问</button></div>
          <div class="controls"><button aria-label="选择强度"
            ${variant === "legacy" ? "data-composer-navigation-target='reasoning'" : "data-codex-intelligence-trigger"}
            >6.1 Sol 极高</button><button aria-label="发送">↑</button></div>
          </div></div></div>`);
        await page.evaluate(`(() => {
          const codexPlusBackendSettingsLoaded = true, codexPlusBackendSettings = { enhancementsEnabled: true };
          const codexServiceTierBadgeClass = "codex-service-tier-badge";
          const scheduleScan = () => refreshCodexNativeFastShortcuts();
          const showToast = message => { throw Error(message); };
          ${install}
          window.mountFast = () => {
            removeLegacyCodexServiceTierBadges();
            refreshCodexNativeFastShortcuts();
          };
          window.bindMenu = () => {
            const trigger = document.querySelector('[aria-label="选择强度"]');
            const root = { tag: 3 };
            root.stateNode = { current: root };
            const props = {
              serviceTierOptions: [{value:null}, {value:"priority", iconKind:"fast"}],
              selectedServiceTier: null,
              onSelectServiceTier(value) { props.selectedServiceTier = value; },
            };
            trigger.__reactFiber$fixture = root.child = { stateNode: trigger, return: root, memoizedProps: props };
          };
          window.setFast = enabled => { codexPlusBackendSettings.enhancementsEnabled = enabled; mountFast(); };
          bindMenu(); mountFast();
        })()`);
        const check = () => page.evaluate(() => {
          const badge = document.querySelector("[data-codex-native-fast-shortcut]");
          const footer = document.querySelector(".composer > .body > .footer");
          const b = badge?.getBoundingClientRect(), f = footer?.getBoundingClientRect();
          return { count: document.querySelectorAll("[data-codex-native-fast-shortcut],[data-codex-service-tier-badge]").length,
            inside: !!badge && !!footer && footer.contains(badge) && b.left >= f.left && b.right <= f.right && b.top >= f.top && b.bottom <= f.bottom,
            invalid: !!badge?.parentElement.closest('button,[role="button"],[contenteditable="true"],[data-composer-input],[data-composer-home-utility-bar-position]') };
        });
        let result = await check();
        assert.deepEqual(result, { count: 1, inside: true, invalid: false }, `${variant} ${zoom}`);
        const shortcut = page.locator("[data-codex-native-fast-shortcut]");
        await shortcut.click();
        assert.equal(await shortcut.textContent(), "⚡ Fast");
        await page.evaluate(() => {
          const composer = document.querySelector(".composer");
          composer.outerHTML = composer.outerHTML;
          const old = document.querySelector("[data-codex-native-fast-shortcut]");
          document.querySelector(".utility, [data-codex-plus-ext]").appendChild(old);
          document.body.insertAdjacentHTML("beforeend", '<button data-codex-service-tier-badge="true">legacy</button>');
          bindMenu(); mountFast(); mountFast();
        });
        result = await check();
        assert.deepEqual(result, { count: 1, inside: true, invalid: false }, `${variant} rebuild`);
        await page.evaluate(() => setFast(false));
        assert.equal((await check()).count, 0);
        await page.evaluate(() => { setFast(true); document.querySelector(".composer > .body > .footer").remove(); mountFast(); });
        assert.equal((await check()).count, 0, "missing footer must not fall back to the Home cap or an extension");
        console.log(`PASS Fast placement ${variant} ${zoom}, rebuild, stale badge and missing footer`);
      }
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
