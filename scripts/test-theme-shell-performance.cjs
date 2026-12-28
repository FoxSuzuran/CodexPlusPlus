// 真实 Chromium 回归：NODE_PATH 中须可解析 playwright；可用 CODEX_TEST_BROWSER_PATH 指定浏览器。
// node scripts/test-theme-shell-performance.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const asset = name => fs.readFileSync(path.join(root, "assets/inject", name), "utf8");
const extract = (source, name) => {
  const match = source.match(new RegExp(`^  function ${name}\\([^]*?^  \\}`, "m"));
  assert.ok(match, name);
  return match[0];
};
const timelineMarker = "data-dream-has-timeline-composer";
const layoutFixtures = process.env.CODEX_THEME_LAYOUT_CSS_OUTPUT
  ? JSON.parse(fs.readFileSync(process.env.CODEX_THEME_LAYOUT_CSS_OUTPUT, "utf8")) : null;

async function checkMarkdownTables(page) {
  // 原生宽表格借用正文两侧的空间。收起摘要栏时正文已达上限，外侧留白仍会变大。
  await page.setContent(`<html data-dream-skin="active"><style>
    * { box-sizing: border-box }
    .pane { container-type: inline-size; width: 1300px }
    .pane.open { width: 1000px }
    article { max-width: 800px; margin: auto }
    [data-wide-block] {
      --markdown-table-gutter: calc(50cqi - 50%);
      --markdown-table-panel-gutter: calc(var(--markdown-table-gutter) / 2);
      --edge-fade-distance: 96px;
    }
    [data-wide-block][data-scrollable] {
      box-sizing: content-box; width: 100%;
      padding-inline: var(--markdown-table-panel-gutter);
      margin-inline: calc(-1 * var(--markdown-table-panel-gutter));
    }
    [data-wide-block][data-scrollable] > .horizontal-scroll-fade-mask {
      display: flex; margin-inline: inherit; overflow-x: auto;
      padding-inline-start: var(--markdown-table-gutter);
      margin-inline-start: calc(-1 * var(--markdown-table-gutter));
    }
    .wrapper, table { min-width: 100%; width: fit-content; flex-shrink: 0 }
    table { border-spacing: 0 }
    td { min-width: 144px }
  </style><div class="pane open"><article data-markdown-text-style="assistant-message">
    <div data-markdown-table="true" data-wide-block data-scrollable="true">
      <div class="horizontal-scroll-fade-mask"><div class="wrapper">
        <table><tr><td>项目</td><td>原版</td><td>当前</td><td>说明</td></tr></table>
      </div></div>
    </div>
  </article></div></html>`);
  await page.addStyleTag({content: asset("upstream/dream-skin/windows/dream-skin.css")});
  await page.addStyleTag({content: asset("dream-skin-native-shell-compat.css")});
  for (const open of [true, false, true]) {
    const result = await page.evaluate(open => {
      document.querySelector(".pane").classList.toggle("open", open);
      const prose = document.querySelector("article").getBoundingClientRect();
      const scroller = document.querySelector(".horizontal-scroll-fade-mask");
      const table = document.querySelector("table");
      const rect = table.getBoundingClientRect();
      const fits = scroller.scrollWidth === scroller.clientWidth;
      table.style.minWidth = "1200px";
      const fade = getComputedStyle(scroller).getPropertyValue("--edge-fade-distance").trim();
      scroller.scrollLeft = scroller.scrollWidth;
      const last = table.rows[0].lastElementChild.getBoundingClientRect();
      const reachable = scroller.scrollLeft > 0 && Math.abs(last.right - prose.right) <= 1;
      scroller.scrollLeft = 0;
      table.style.minWidth = "";
      return { width: scroller.clientWidth, offset: rect.left - prose.left, fits, reachable, fade };
    }, open);
    assert.deepEqual(result, { width: 800, offset: 0, fits: true, reachable: true, fade: "12px" }, `summary open=${open}`);
  }
  await page.evaluate(() => document.documentElement.removeAttribute("data-dream-skin"));
  assert.equal(await page.$eval("[data-wide-block]", n => getComputedStyle(n).paddingLeft), "50px");
  console.log("Markdown tables fit the reply with summary open/closed and scroll when oversized");
}

async function run() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CODEX_TEST_BROWSER_PATH });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    // 只使用仓库自带资源，不访问个人会话或网络。
    const artwork = "data:image/png;base64," + fs.readFileSync(path.join(root, "assets/inject/dream-skin-default.png")).toString("base64");
    for (const platform of ["windows"]) {
      const css = [asset(`upstream/dream-skin/${platform}/dream-skin.css`),
        asset("dream-skin-native-shell-compat.css"), asset("dream-skin-community-compat.css")].join("\n");
      let runtime = asset(`upstream/dream-skin/${platform}/renderer-inject.js`);
      const values = {
        __DREAM_SKIN_VERSION_JSON__: "shell-regression-test",
        __DREAM_SKIN_APPEARANCE_PRESETS_JSON__: JSON.parse(asset(`upstream/dream-skin/${platform}/appearance-presets.json`)),
        __DREAM_SKIN_STYLE_REVISION_JSON__: platform,
        __DREAM_SKIN_PAYLOAD_REVISION_JSON__: platform,
        __DREAM_SKIN_CSS_JSON__: css,
        __DREAM_SKIN_ART_JSON__: artwork,
        __DREAM_SKIN_THEME_JSON__: { id: "shell-test", appearance: "light", art: { taskMode: "full" } },
      };
      for (const [key, value] of Object.entries(values)) runtime = runtime.replaceAll(key, () => JSON.stringify(value));
      await page.setContent(`
        <style>#backdrop {background:rgb(12,34,56)}
          @layer properties, theme, base, components, utilities;
          @layer components { [data-app-shell-surface-backing]::before { content:""; background:rgba(240,255,241,.7) !important } }
        </style>
        <div data-app-shell-surface-backing></div>
        <aside class="app-shell-left-panel"><button aria-label="切换模式">Codex</button></aside>
        <header class="app-header-tint"></header>
        <main data-app-shell-main-surface>
          <section id="timeline" data-app-action-timeline-scroll>
            <div id="footer" class="pointer-events-none absolute">
              <div id="backdrop" class="pointer-events-none absolute bg-surface"></div>
              <div id="thread-chrome" class="composer-surface-chrome"></div>
            </div>
            <div id="decoy"><div class="composer-surface-chrome"></div></div>
          </section>
        </main>`);
      await page.evaluate(runtime);
      await page.evaluate(() => {
        Object.assign(document.documentElement.dataset, {codexOs: "win32", dreamArtWide: "true", dreamTaskMode: "full"});
      });
      const marked = (id, marker, expected) => page.waitForFunction(
        ({id, marker, expected}) => document.getElementById(id).hasAttribute(marker) === expected,
        {id, marker, expected});
      await marked("footer", timelineMarker, true);
      for (const mode of ["ambient", "banner", "full"]) {
        const background = await page.evaluate(mode => {
          document.documentElement.dataset.dreamTaskMode = mode;
          return getComputedStyle(document.querySelector("[data-app-shell-surface-backing]"), "::before").backgroundColor;
        }, mode);
        assert.equal(background, "rgba(0, 0, 0, 0)", `duplicate backing in ${mode}`);
      }
      assert.equal(await page.$eval('button[aria-label="切换模式"]', n =>
        getComputedStyle(n, "::after").content), "none", "mode switch should not paint a decoration");
      assert.equal(await page.$eval("#decoy", n => n.hasAttribute("data-dream-has-timeline-composer")), false);
      assert.equal(await page.$eval("#backdrop", n => getComputedStyle(n).backgroundColor), "rgba(0, 0, 0, 0)");
      const nativeHas = await page.evaluate(() => {
        const selectors = [];
        const walk = rules => { for (const rule of rules) {
          if (rule.selectorText?.includes(":has(")) selectors.push(rule.selectorText);
          if (rule.cssRules) walk(rule.cssRules);
        }};
        walk(window.__CODEX_DREAM_SKIN_STATE__.styleSheet.cssRules);
        return selectors;
      });
      const live = [
        "[data-app-shell-main-content-top-fade]:not(:has(*))",
        '[data-tooltip-keyboard-navigation="true"][data-interactive="true"]:is(:has(> .w-90.rounded-xl > .h-toolbar)',
        '[data-radix-popper-content-wrapper] > :is([data-default-side-offset], :has([role="tooltip"][id])',
        ':has([data-ds-part="composer"]:focus-within)',
      ];
      assert.deepEqual(nativeHas.filter(selector =>
        live.reduce((remaining, item) => remaining.replaceAll(item, ""), selector).includes(":has(")),
        [], `${platform}: only top-fade, tooltip and live composer focus may use :has()`);

      // 条件属性、归属属性、动态类名变化均须由真实 observer 刷新。
      await page.$eval("#thread-chrome", n => n.className = "unrelated");
      await marked("footer", timelineMarker, false);
      assert.equal(await page.$eval("#backdrop", n => getComputedStyle(n).backgroundColor), "rgb(12, 34, 56)");
      await page.$eval("#thread-chrome", n => n.className = "test_ComposerLayoutRoot_123");
      await marked("footer", timelineMarker, true);
      await page.$eval("#footer", n => n.classList.remove("absolute"));
      await marked("footer", timelineMarker, false);
      await page.$eval("#footer", n => n.classList.add("absolute"));
      await marked("footer", timelineMarker, true);
      await page.$eval("#timeline", n => n.removeAttribute("data-app-action-timeline-scroll"));
      await marked("footer", timelineMarker, false);
      await page.$eval("#timeline", n => n.setAttribute("data-app-action-timeline-scroll", ""));
      await marked("footer", timelineMarker, true);

      // detached 路由也应清理；重新注入后不得留下旧属性/定时器。
      await page.$eval("#footer", n => { window.detachedFooter = n; n.remove(); });
      await page.waitForFunction(() => !window.detachedFooter.hasAttribute("data-dream-has-timeline-composer"));
      await page.evaluate(runtime);
      await page.evaluate(() => window.__CODEX_DREAM_SKIN_STATE__.cleanup());
      assert.equal(await page.locator(`[${timelineMarker}]`).count(), 0);
      assert.equal(await page.evaluate(() => document.adoptedStyleSheets.length), 0);
      console.log(`${platform}: stylesheet, mutation and cleanup regressions passed`);
    }

    await checkMarkdownTables(page);
    await page.setContent(`<html data-dream-skin="active" data-dream-art-wide="true" data-dream-task-mode="full"><body>
      <main data-app-shell-main-surface><section id="directory" class="@container/skills-grid"><div data-app-shell-inline-page-header></div></section>
      <section id="other"><div data-app-shell-inline-page-header></div></section></main></body></html>`);
    await page.addStyleTag({content: asset("dream-skin-native-shell-compat.css")});
    for (const surface of ["#fff", "#141414"]) {
      await page.evaluate(surface => document.documentElement.style.setProperty("--color-token-main-surface-primary", surface), surface);
      assert.match(await page.$eval("#directory", node => getComputedStyle(node).backgroundColor), /0\.78\)/);
      assert.equal(await page.$eval("#other", node => getComputedStyle(node).backgroundColor), "rgba(0, 0, 0, 0)");
    }
    await page.evaluate(() => {
      document.documentElement.style.setProperty("--color-token-main-surface-primary", "#fff");
      document.documentElement.style.setProperty("--ds-panel", "#000");
    });
    assert.equal(await page.$eval("#directory", node => getComputedStyle(node).backgroundColor), "color(srgb 0 0 0 / 0.78)");
    await page.evaluate(() => document.documentElement.removeAttribute("data-dream-skin"));
    assert.equal(await page.$eval("#directory", node => getComputedStyle(node).backgroundColor), "rgba(0, 0, 0, 0)");

    // 新版 header 在 main 外，aside 在 workspace 内；同时保留旧版结构。
    for (const structure of ["legacy", "workspace"]) {
      await page.setContent(`<style>@layer theme,base,utilities;
        @layer utilities { #sidebar {margin-top:8px!important} #header {margin-inline-end:4px!important;height:52px!important} }
        #header {background:rgb(11,22,33);backdrop-filter:blur(12px)}
        </style>${structure === "workspace"
          ? '<div data-app-shell-workspace><aside id="sidebar" data-ds-part="sidebar"></aside><main></main></div><header id="header" data-ds-part="header"></header>'
          : '<aside id="sidebar" data-ds-part="sidebar"></aside><main><header id="header" data-ds-part="header"></header></main>'}`);
      await page.addStyleTag({content: asset("dream-skin-native-shell-compat.css")});
      const margins = () => page.evaluate(() => [getComputedStyle(document.getElementById("sidebar")).marginTop,
        getComputedStyle(document.getElementById("header")).marginInlineEnd,
        getComputedStyle(document.getElementById("header")).height]);
      const state = (os, active) => page.evaluate(({os,active}) => {
        Object.assign(document.documentElement.dataset, {codexOs:os, codexWindowChrome:"application-menu"});
        if (active) document.documentElement.dataset.dreamSkin = "active";
        else delete document.documentElement.dataset.dreamSkin;
      }, {os, active});
      await state("win32", true);
      assert.deepEqual(await margins(), ["8px", "4px", "52px"], "no theme layout declaration preserves native geometry");
      assert.deepEqual(await page.$eval("#header", n => [getComputedStyle(n).backgroundColor, getComputedStyle(n).backdropFilter]), ["rgb(11, 22, 33)", "blur(12px)"]);
      if (layoutFixtures) {
        const unchanged = await page.addStyleTag({content: layoutFixtures.unchanged});
        assert.deepEqual(await margins(), ["8px", "4px", "52px"]);
        await unchanged.evaluate(n => n.remove());
        for (const [name, expected] of [["custom", ["6px", "12px", "64px"]], ["aligned", ["0px", "0px", "52px"]]]) {
          const style = await page.addStyleTag({content: layoutFixtures[name]});
          await state("win32", true);
          assert.deepEqual(await margins(), expected, `${structure}/${name}: authored values override native important utilities`);
          await state("darwin", true);
          assert.deepEqual(await margins(), ["8px", "4px", "52px"], "Windows layout declarations are isolated");
          await state("win32", false);
          assert.deepEqual(await margins(), ["8px", "4px", "52px"], "disabled theme restores native geometry");
          await state("win32", true);
          await style.evaluate(n => n.remove());
          assert.deepEqual(await margins(), ["8px", "4px", "52px"], "switching to an unconfigured theme restores defaults");
        }
      }
    }
    console.log(layoutFixtures
      ? "Windows theme layout: actual Rust-compiled CSS, custom values, theme switch, disable and platform isolation passed"
      : "Windows theme layout: native defaults passed; compiled CSS checks require CODEX_THEME_LAYOUT_CSS_OUTPUT");

    const styles = asset("renderer-inject/10-style.js");
    const pages = asset("renderer-inject/40-backend-settings.js");
    const layering = styles.match(/html\[data-codex-plus-(?:legacy-page-open|page-open|page-sidebar="open")\][^{]+\{[^}]+\}/g);
    assert.ok(layering?.length);
    assert.ok(layering.every(rule => !rule.includes(":has(")));
    await page.setContent(`<style>${layering.join("\n")}</style>
      <style id="codex-delete-style-page-popups">#outside {z-index:2147483645}</style>
      <div id="outside"><div role="menu"></div></div>
      <aside class="app-shell-left-panel"><nav data-sidebar-navigation-root class="sidebar-popover-background"></nav></aside>
      <main data-app-shell-active-page="true"><header data-app-shell-titlebar></header></main>
      <div class="codex-plus-page-overlay" data-codex-plus-surface="native" data-codex-plus-sidebar="open">
        <div id="inside"><div role="menu"></div></div>
      </div>`);
    await page.evaluate(`(() => {
      const styleId = "codex-delete-style";
      const codexPlusPageClass = "codex-plus-page-overlay";
      const codexPlusRailSelector = "nav[data-app-navigation-rail]";
      const codexPlusRailDestinationSelector = "[data-sidebar-destination]";
      ${extract(pages, "syncCodexPlusLegacyPageStacking")}
      ${extract(pages, "syncCodexPlusRailNativeSelection")}
      window.syncPage = syncCodexPlusRailNativeSelection;
      document.documentElement.setAttribute("data-codex-plus-page-sidebar", "open");
      window.syncPage();
    })()`);
    assert.equal(await page.$eval("#outside", n => getComputedStyle(n).zIndex), "auto");
    assert.equal(await page.$eval("#inside", n => getComputedStyle(n).zIndex), "auto");
    const shell = () => page.evaluate(() => ["nav", "main", "header", "aside"].map(tag => {
      const style = getComputedStyle(document.querySelector(tag));
      return tag === "aside" ? style.zIndex : style.visibility;
    }));
    assert.deepEqual(await shell(), ["hidden", "hidden", "visible", "2147482002"]);
    await page.evaluate(() => document.documentElement.removeAttribute("data-codex-plus-page-sidebar"));
    assert.deepEqual(await shell(), ["visible", "hidden", "visible", "2147482002"]);
    await page.evaluate(() => { window.syncPage(); window.syncPage(); });
    assert.equal(await page.locator("#codex-delete-style-page-popups").count(), 0);
    await page.locator(".codex-plus-page-overlay").evaluate(n => n.remove());
    await page.evaluate(() => window.syncPage());
    assert.equal(await page.locator("#codex-delete-style-page-popups").count(), 0);
    assert.equal(await page.$eval("#outside", n => getComputedStyle(n).zIndex), "auto");
    assert.deepEqual(await shell(), ["visible", "visible", "visible", "auto"]);
    console.log("Legacy sidebar stacking, native popup isolation and close cleanup passed");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
