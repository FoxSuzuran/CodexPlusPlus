const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const source = fs.readFileSync(path.join(root, "assets/inject/renderer-inject.js"), "utf8");
function functions(script) {
  const selector = script.match(/^  const scanRelevantBaseSelector = \[[^]*?^  \]\.join\(", "\);$/m)?.[0] ?? "";
  const virtualized = ["isVirtualizedTurnMutation"].filter(name => script.includes(`function ${name}(`));
  return [selector, ...["isExtensionUiNode", "scanRelevantSelector", "nodeSelfOrAncestorMatchesScanRelevance",
    ...virtualized,
    "isScanRelevantNode", "isChatContentMutation", "shouldScheduleScan",
    "nodeOrAncestorLooksLikeCodexUserBubble", "nodeLooksLikeCodexUserBubble"].map(name => {
    const match = script.match(new RegExp(`^  function ${name}\\([^]*?^  \\}`, "m"));
    assert.ok(match, name);
    return match[0];
  })].join("\n");
}

(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<main><section data-testid="conversation-turn" data-content-search-turn-key="1">
      <div class="prose" id="stream"></div></section></main><nav data-app-navigation-rail></nav>`);
    const run = async script => page.evaluate(({script, timing}) => {
      const selectors = { sidebarThread: "[data-app-action-sidebar-thread-id]",
        appHeader: "header", archiveNav: "[data-archive]", pluginNavButton: "[data-plugin]",
        disabledInstallButton: "[data-disabled-install]" };
      const [codexPlusPageClass, codexPlusSidebarNavId, codexPlusRailNavId, codexPlusRailExtensionsId,
        codexPlusRailProviderId, codexPlusRailRemoteId, codexPlusRailWeixinId, codexPlusRailTasksId,
        codexServiceTierBadgeClass, sessionShareButtonClass, sessionCopyMenuItemClass,
        capacityAutoRetryChipId, quotaAutoContinueChipId] = Array.from({ length: 13 }, (_, i) => `fixture-${i}`);
      const isCodexPlusExtensionNode = () => false;
      let marketplace = false;
      let marketplaceChecks = 0;
      const codexPluginMarketplacePatchEnabled = () => { marketplaceChecks++; return marketplace; };
      const shouldScan = eval(`(() => { ${script}; return shouldScheduleScan; })()`);
      const stream = document.getElementById("stream");
      let streamScans = 0;
      for (let i = 0; i < 200; i++) {
        const node = document.createElement(i % 2 ? "pre" : "p");
        node.textContent = "streamed output";
        stream.append(node);
        if (shouldScan([{ target: stream, addedNodes: [node], removedNodes: [] }])) streamScans++;
        if (shouldScan([{ target: stream, addedNodes: [], removedNodes: [node] }])) streamScans++;
        node.remove();
      }
      const check = (html, expected, parent = stream) => {
        const template = document.createElement("template");
        template.innerHTML = html;
        const node = template.content.firstElementChild;
        parent.append(node);
        const actual = shouldScan([{ target: parent, addedNodes: [node], removedNodes: [] }]);
        node.remove();
        if (actual !== expected) throw new Error(`Unexpected relevance: ${html}`);
      };
      check('<div data-testid="conversation-turn"></div>', true);
      check('<div><div data-message-author-role="user"></div></div>', true);
      check('<div data-composer-footer-responsive></div>', true);
      check('<div data-codex-composer-root></div>', true);
      check('<div><div data-codex-composer-root></div></div>', true, document.body);
      for (const attributeName of ["data-app-shell-active-page", "data-codex-composer-root"]) {
        if (!shouldScan([{ target: document.body, type: "attributes", attributeName, addedNodes: [], removedNodes: [] }])) {
          throw Error(`Missed structural change ${attributeName}`);
        }
      }
      check('<div data-codex-plus-ext="test"><button>Custom</button></div>', false);
      check('<div data-app-action-sidebar-thread-id="native"></div>', true,
        document.querySelector("nav"));
      check('<button data-disabled-install></button>', false);
      marketplace = true;
      check('<button data-disabled-install></button>', true);
      marketplaceChecks = 0;
      const burst = Array.from({ length: 200 }, () => ({
        target: stream, addedNodes: [document.createElement("p")], removedNodes: [],
      }));
      shouldScan(burst);
      const checks = marketplaceChecks;
      // 同一批次的高亮分片往往共享父节点。用真实 MutationRecord 回放，
      // 单独计数祖先查找和后代查询，避免把机器负载写进断言。
      const scroller = document.createElement("div");
      scroller.className = "thread-scroll-container";
      scroller.innerHTML = '<section data-virtualized-turn><pre><code></code></pre></section>';
      document.body.append(scroller);
      const code = scroller.querySelector("code");
      const observer = new MutationObserver(() => {});
      observer.observe(code, { childList: true });
      for (let i = 0; i < 512; i++) {
        const token = document.createElement("span");
        token.textContent = `token${i}`;
        code.append(token);
      }
      const tokens = observer.takeRecords();
      code.append(document.createTextNode("text"));
      const text = observer.takeRecords();
      const controls = document.createElement("div");
      controls.innerHTML = "<div data-codex-approval-surface></div>";
      code.append(controls);
      const approval = observer.takeRecords();
      observer.disconnect();
      const closest = Element.prototype.closest, query = Element.prototype.querySelector;
      let ancestors = 0, descendants = 0;
      Element.prototype.closest = function (...args) { ancestors++; return closest.apply(this, args); };
      Element.prototype.querySelector = function (...args) { descendants++; return query.apply(this, args); };
      try {
        if (shouldScan(tokens) || shouldScan(text)) throw Error("streaming tokens triggered a scan");
      } finally {
        Element.prototype.closest = closest;
        Element.prototype.querySelector = query;
      }
      if (!shouldScan([...tokens, ...approval])) throw Error("missed nested approval after tokens");
      if (!shouldScan([...tokens, { type: "childList", target: document.querySelector("nav"),
        addedNodes: [document.querySelector("nav")], removedNodes: [] }])) throw Error("missed mixed navigation");
      const times = [];
      if (timing) {
        for (let i = 0; i < 26; i++) {
          const start = performance.now();
          for (let n = 0; n < 10; n++) {
            if (shouldScan(tokens)) throw Error("token scan");
          }
          if (i >= 6) times.push((performance.now() - start) / 10);
        }
        times.sort((a, b) => a - b);
      }
      scroller.remove();
      return { streamScans, marketplaceChecks: checks, records: tokens.length, ancestors, descendants,
        ...(timing ? { p50Ms: times[9], p95Ms: times[18] } : {}) };
    }, { script: functions(script), timing: process.env.CODEX_RENDERER_TIMING === "1" });
    if (process.env.CODEX_RENDERER_BASELINE) {
      const baseline = await run(fs.readFileSync(process.env.CODEX_RENDERER_BASELINE, "utf8"));
      console.log(JSON.stringify({ baseline }));
    }
    const candidate = await run(source);
    assert.equal(candidate.streamScans, 0, "streamed descendants must not trigger full scans");
    assert.equal(candidate.marketplaceChecks, 1, "resolve the scan selector once per mutation batch");
    assert.equal(candidate.records, 512);
    assert.ok(candidate.ancestors <= 6, "resolve turn ancestry once for each batch");
    assert.equal(candidate.descendants, 0, "leaf tokens have no controls below them");
    console.log(JSON.stringify({ candidate, structuralCases: 11 }));
    if (process.env.CODEX_RENDERER_TIMING === "1" && process.env.CODEX_RENDERER_BASELINE) {
      console.log(JSON.stringify({ repeatCandidate: await run(source) }));
      console.log(JSON.stringify({ repeatBaseline: await run(fs.readFileSync(process.env.CODEX_RENDERER_BASELINE, "utf8")) }));
    }

    await page.setContent(`<style>[data-app-shell-active-page="false"]{display:none}</style>
      <div data-app-shell-active-page="false"><div data-codex-composer-root data-composer-placement="thread">
      <div data-above-composer-conversation-id="local:cached-thread"></div>
      <div data-composer-surface-variant><textarea></textarea></div></div></div>
      <div id="host" data-app-shell-active-page="true"><div data-codex-composer-root data-composer-placement="thread">
      <div data-above-composer-conversation-id="local:thread-fixture"></div>
      <div data-composer-surface-variant><textarea></textarea></div></div></div>`);
    const proxyStatus = await page.evaluate(async script => {
      const intervals = new Map();
      let requests = [], rectReads = 0;
      const originalRect = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function () { rectReads++; return originalRect.call(this); };
      const scope = {
        setInterval(callback, delay) { intervals.set(delay, callback); return delay; },
        clearInterval(id) { intervals.delete(id); }, setTimeout: setTimeout.bind(window), clearTimeout: clearTimeout.bind(window),
      };
      const runtime = new Function("window", "fetchRequests", script + `
        codexPlusProxyStatusHost.call = fetchRequests;
        startCodexPlusProxyStatus();
        return { refresh: codexPlusProxyStatusRefresh, dispose: stopCodexPlusProxyStatus };
      `)(scope, async () => ({ status: "ok", requests }));
      const observer = new MutationObserver(() => {});
      observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
      const tick = () => intervals.get(500)?.();
      try {
        await new Promise(resolve => setTimeout(resolve, 0));
        await runtime.refresh();
        observer.takeRecords();
        const idleReads = rectReads;
        if (intervals.has(500)) throw new Error("idle status starts its clock");
        for (let i = 0; i < 5; i++) tick();
        const idleWrites = observer.takeRecords().length;
        if (rectReads !== idleReads || idleWrites) throw new Error("idle proxy status scans layout or writes DOM");

        requests = [{ threadId: "thread-fixture", phase: "waiting", model: "fixture" }];
        await runtime.refresh();
        let node = document.getElementById("codex-plus-proxy-request-status");
        if (!node || node.dataset.hidden === "true") throw new Error("active request is missing");
        if (!intervals.has(500)) throw new Error("active status clock missing");
        observer.takeRecords();
        for (let i = 0; i < 5; i++) tick();
        if (observer.takeRecords().length) throw new Error("unchanged proxy status rewrites DOM");

        requests[0] = { ...requests[0], phase: "retrying", autoRetries: 2 };
        await runtime.refresh();
        if (!node.querySelector(".codex-plus-proxy-phase").textContent.includes("2")) {
          throw new Error("retry count did not update");
        }
        node.remove();
        tick();
        node = document.getElementById("codex-plus-proxy-request-status");
        if (!node || !node.querySelector(".codex-plus-proxy-phase")) throw new Error("status did not remount");
        const beforeSwitch = rectReads;
        document.querySelector("#host [data-above-composer-conversation-id]")
          .setAttribute("data-above-composer-conversation-id", "local:other-thread");
        tick();
        if (node.dataset.hidden !== "true") throw new Error("request leaked into another conversation");
        if (intervals.has(500)) throw new Error("background status clock still active");
        observer.takeRecords();
        for (let i = 0; i < 5; i++) tick();
        if (observer.takeRecords().length) throw new Error("hidden proxy status repeats attribute writes");
        if (rectReads !== beforeSwitch) throw new Error("background requests must skip composer geometry");
        document.querySelector("#host").setAttribute("data-app-shell-active-page", "false");
        document.querySelector('[data-app-shell-active-page="false"]:not(#host)').setAttribute("data-app-shell-active-page", "true");
        requests = [{ threadId: "cached-thread", phase: "generating" }, requests[0]];
        await runtime.refresh();
        if (node.dataset.hidden !== "false" || node.dataset.phase !== "generating"
            || !node.closest('[data-app-shell-active-page="true"]')) {
          throw new Error("request status did not follow the newly active conversation");
        }
        if (rectReads !== beforeSwitch + 1) throw new Error("only the active composer is measured");
        runtime.dispose();
        if (document.getElementById("codex-plus-proxy-request-status")) throw new Error("status survived disposal");
        if (/\bnode\s*:/.test(script.match(/const codexPlusProxyStatusState = \{[^]*?\n  \};/)[0])) {
          throw new Error("persistent state retains a DOM reference");
        }
        return { idleLayoutReads: 0, idleWrites, stableWrites: 0, backgroundLayoutReads: 0,
          switchedLayoutReads: 1, remount: true, threadIsolation: true, disposal: true };
      } finally {
        observer.disconnect();
        runtime.dispose();
        Element.prototype.getBoundingClientRect = originalRect;
      }
    }, fs.readFileSync(path.join(root, "assets/extensions/proxy-request-status/status.js"), "utf8"));
    console.log(JSON.stringify({ proxyStatus }));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
