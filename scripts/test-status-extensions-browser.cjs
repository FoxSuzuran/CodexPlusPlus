const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const sources = Object.fromEntries([
  ["usage", "usage-statusline", "statusline.js"],
  ["proxy", "proxy-request-status", "status.js"],
].map(([kind, name, engine]) => [kind, [engine, "main.js"].map(file =>
  fs.readFileSync(path.join(root, "assets/extensions", name, file), "utf8")).join("\n")]));

async function main() {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  const pageErrors = [];
  try {
    const page = await browser.newPage();
    page.on("pageerror", error => pageErrors.push(error.message));
    await page.setContent(`<html lang="zh"><body>
      <div data-codex-plus-ui-slot><div id="above" data-codex-plus-ext="fixture"></div></div>
      <div data-codex-composer-root data-composer-placement="thread">
        <div data-above-composer-conversation-id="12345678-1234-1234-1234-123456789abc"></div>
        <div data-composer-surface-variant="default"><textarea></textarea></div>
        <div data-codex-plus-ui-slot><div id="below" data-codex-plus-ext="fixture"></div></div>
      </div>
    </body></html>`);
    const result = await page.evaluate(async sources => {
      const threadId = "12345678-1234-1234-1234-123456789abc";
      const check = (condition, message) => { if (!condition) throw new Error(message); };
      const mount = (kind, late = false) => {
        const timers = new Map(), cleanups = [], subscriptions = new Set();
        let next = 0, resolve;
        const pending = new Promise(done => { resolve = done; });
        const response = kind === "usage"
          ? { status: "ok", events: [{ t: new Date().toISOString(), turn_id: "turn", input_tokens: 100, cached_input_tokens: 50, context_tokens: 50, context_window: 100, output_tokens: 10 }] }
          : { status: "ok", requests: [{ threadId, phase: "generating", model: "fixture", startedAtMs: Date.now() }] };
        const clock = {
          setTimeout(fn) { const id = ++next; timers.set(id, fn); return id; },
          clearTimeout(id) { timers.delete(id); },
          setInterval(fn) { const id = ++next; timers.set(id, fn); return id; },
          clearInterval(id) { timers.delete(id); },
        };
        const ctx = {
          call: () => late ? pending : Promise.resolve(response),
          registerSlot({ slot, render }) {
            cleanups.push(render({ container: document.getElementById(slot === "composer.above" ? "above" : "below") }));
          },
          effect(fn) { cleanups.push(fn()); },
          onScan(fn) { subscriptions.add(fn); return () => subscriptions.delete(fn); },
          on(_event, fn) { subscriptions.add(fn); return () => subscriptions.delete(fn); },
          provide() {},
        };
        const api = new Function("codexPlus", "window", "setTimeout", "clearTimeout", sources[kind] + (kind === "usage"
          ? "\nreturn { tick: codexPlusUsageTick, state: codexPlusUsageState };"
          : "\nreturn { tick: codexPlusProxyStatusRefresh, render: codexPlusProxyStatusRender, state: codexPlusProxyStatusState };"))({
          extension: fn => fn(ctx), currentSession: () => ({ id: threadId }), currentSessionId: () => threadId,
        }, clock, clock.setTimeout, clock.clearTimeout);
        return { api, timers, subscriptions, resolve: () => resolve(response), stop: () => [...cleanups].reverse().forEach(fn => fn?.()) };
      };
      let toggles = 0, rebuilds = 0, lateResponses = 0;
      for (const kind of ["usage", "proxy"]) {
        const id = kind === "usage" ? "codex-plus-usage-statusline" : "codex-plus-proxy-request-status";
        const owner = kind === "usage" ? "usage-statusline" : "proxy-request-status";
        for (let round = 0; round < 12; round++) {
          const runtime = mount(kind);
          await Promise.resolve();
          await runtime.api.tick();
          check(document.getElementById(id)?.textContent.length > 0, `${kind} paints on enable`);
          if (kind === "proxy" && round === 0) {
            const node = document.getElementById(id);
            const parts = [...node.children], textNodes = parts.map(part => part.firstChild);
            const phase = node.querySelector(".codex-plus-proxy-phase");
            const meta = node.querySelector(".codex-plus-proxy-meta");
            const error = node.querySelector(".codex-plus-proxy-error");
            const dot = node.querySelector(".codex-plus-proxy-dot");
            const pulse = dot.getAnimations().find(animation => animation.animationName === "codex-plus-proxy-pulse");
            check(pulse && pulse.effect.getKeyframes().every(frame =>
              typeof frame.opacity === "string" && !("boxShadow" in frame)),
              "proxy pulse animates opacity without per-frame shadow painting");
            check(getComputedStyle(dot).willChange === "opacity", "proxy pulse keeps its own compositing layer");
            const changes = new MutationObserver(() => {});
            changes.observe(node, { childList: true, characterData: true, subtree: true });
            const request = runtime.api.state.requests[0];
            for (let elapsed = 1; elapsed <= 5; elapsed++) {
              runtime.api.state.nowMs = request.startedAtMs + elapsed * 1000;
              runtime.api.render();
              check(meta.textContent.includes(`${elapsed}s`), "proxy duration advances");
            }
            check(changes.takeRecords().every(record => record.type !== "childList"),
              "proxy duration updates existing text without rebuilding nodes");
            check(parts.every((part, index) => node.children[index] === part && part.firstChild === textNodes[index]),
              "proxy preserves status parts and text nodes");
            request.phase = "retrying";
            request.autoRetries = 2;
            request.attemptDetails = [{ code: "fixture-error", message: "fixture detail" }];
            runtime.api.render();
            check(phase.textContent.includes("2") && !error.hidden && error.title === "fixture detail",
              "proxy phase and error still update");
            request.attemptDetails = [];
            delete request.model;
            request.startedAtMs = 0;
            runtime.api.render();
            check(error.hidden && !error.textContent && !error.title && meta.hidden
              && getComputedStyle(error).display === "none" && getComputedStyle(meta).display === "none",
              "proxy clears stale metadata and errors");
            runtime.api.state.requests = [];
            runtime.api.render();
            check(node.dataset.idle === "true" && node.dataset.hidden === "false",
              "proxy reserves the same line between requests");
            runtime.api.state.requests = [{ threadId, phase: "waiting" }];
            runtime.api.render();
            check(node.dataset.hidden === "false" && node.dataset.phase === "waiting",
              "proxy returns after idle");
            changes.disconnect();
          }
          document.getElementById(id).remove();
          await runtime.api.tick();
          check(document.getElementById(id)?.textContent.length > 0, `${kind} reacquires rebuilt DOM`);
          rebuilds++;
          check(document.querySelectorAll(`#${id}`).length === 1, `${kind} has one status node`);
          runtime.stop();
          await runtime.api.tick();
          check(!document.getElementById(id), `${kind} removes status node on disable`);
          check(!document.querySelector(`style[data-codex-plus-ext="${owner}"]`), `${kind} removes style on disable`);
          check(runtime.timers.size === 0 && !runtime.api.state.observer && runtime.subscriptions.size === 0,
            `${kind} releases timers, observer and subscriptions`);
          toggles++;
        }
        const runtime = mount(kind, true);
        const request = runtime.api.tick();
        runtime.stop();
        runtime.resolve();
        await request;
        await Promise.resolve();
        check(!document.getElementById(id) && runtime.timers.size === 0, `${kind} discards response after disable`);
        lateResponses++;
      }
      return { toggles, rebuilds, lateResponses, fixtureOnly: true, scheduling: "deterministic timers", dom: "real browser" };
    }, sources);
    await page.setContent(`<style>[data-app-shell-active-page="false"]{display:none}</style>
      ${["A", "B", "C"].map((letter, index) => `<section id="${letter}" data-app-shell-active-page="${index === 0}">
        <div data-content-search-turn-key="${letter}"><div class="turn-action-controls">
          <span data-assistant-message-sent-time>12:00</span>
        </div></div>
      </section>`).join("")}`);
    const turnBadges = await page.evaluate(script => {
      const { render, state } = new Function(`${script}
        return {render: codexPlusUsageRenderTurnUsage, state: codexPlusUsageState};
      `)();
      for (const [name, total] of [["A", 120], ["B", 240], ["C", 360]]) {
        state.turnUsage.set(name, { byTurn: new Map([[name, { usage: { total } }]]) });
      }
      const buttonRow = name => document.querySelector(`#${name} .turn-action-controls`);
      const observer = new MutationObserver(() => {});
      observer.observe(document.body, { childList: true, characterData: true, attributes: true, subtree: true });
      const badge = name => buttonRow(name).querySelector("[data-codex-plus-turn-usage]");
      render("A");
      const first = badge("A");
      observer.takeRecords();
      for (let i = 0; i < 40; i++) render("A");
      const steadyWrites = observer.takeRecords().length;
      document.getElementById("A").dataset.appShellActivePage = "false";
      document.getElementById("B").dataset.appShellActivePage = "true";
      render("B");
      const second = badge("B");
      document.getElementById("B").dataset.appShellActivePage = "false";
      document.getElementById("C").dataset.appShellActivePage = "true";
      render("C");
      const third = badge("C");
      document.getElementById("C").dataset.appShellActivePage = "false";
      document.getElementById("A").dataset.appShellActivePage = "true";
      render("A");
      observer.disconnect();
      return { steadyWrites, firstReused: badge("A") === first, secondReused: badge("B") === second,
        amounts: [first.textContent, second.textContent, third.textContent].map(value => value.match(/\d+/)?.[0]) };
    }, fs.readFileSync(path.join(root, "assets/extensions/usage-statusline/statusline.js"), "utf8"));
    assert.deepEqual(turnBadges, { steadyWrites: 0, firstReused: true, secondReused: true, amounts: ["120", "240", "360"] });
    await page.setContent(`<html lang="zh"><body><main data-app-shell-active-page="true">
      ${Array.from({ length: 600 }, (_, i) => `<section data-content-search-turn-key="turn-${i}">
        <div class="turn-action-controls"><span data-assistant-message-sent-time>12:00</span></div>
      </section>`).join("")}
      <div data-codex-composer-root data-composer-placement="thread">
        <div data-above-composer-conversation-id="12345678-1234-1234-1234-123456789abc"></div>
        <div data-composer-surface-variant="default"><textarea></textarea></div>
      </div>
    </main></body></html>`);
    const usagePolling = await page.evaluate(script => {
      const source = new Function("window", "clearTimeout", `${script}
        return { tick: codexPlusUsageTick, host: codexPlusUsageHost, state: codexPlusUsageState,
          observe: codexPlusUsageObserve, complete: codexPlusUsageNoteTurnCompleted };
      `);
      const { tick, host, state, observe, complete } = source({ setTimeout: () => 1 }, () => {});
      const id = "12345678-1234-1234-1234-123456789abc";
      const events = [{ t: new Date().toISOString(), turn_id: "turn-599", input_tokens: 80, output_tokens: 20 }];
      let timingScope;
      host.call = async (route, payload) => {
        if (route === "/thread-usage-live") return { status: "ok", events };
        if (route === "/request-log/recent") timingScope = payload;
        return { status: "ok", entries: [] };
      };
      state.threadId = id;
      state.running = true;
      const main = document.querySelector("main");
      const query = main.querySelectorAll.bind(main);
      let scans = 0;
      main.querySelectorAll = selector => {
        if (selector === ".turn-action-controls") scans++;
        return query(selector);
      };
      const badge = () => main.querySelector('[data-content-search-turn-key="turn-599"] [data-codex-plus-turn-usage]');
      return (async () => {
        const background = document.createElement("section");
        background.dataset.appShellActivePage = "false";
        document.body.append(background);
        observe();
        await tick();
        if (timingScope?.timingThreadId !== id || timingScope.limit !== 100) {
          throw new Error("status line must request only this thread's timing fields");
        }
        const first = badge();
        const saved = state.turnUsage.get(id);
        scans = 0;
        const original = Element.prototype.getBoundingClientRect;
        let backgroundReads = 0;
        Element.prototype.getBoundingClientRect = function () { backgroundReads++; return original.call(this); };
        for (let i = 0; i < 100; i++) {
          complete("background-" + i);
          background.insertAdjacentHTML("beforeend", '<div class="turn-action-controls"></div>');
        }
        await Promise.resolve();
        Element.prototype.getBoundingClientRect = original;
        for (let i = 0; i < 8; i++) await tick();
        const unchanged = { scans, backgroundReads, reusedCache: state.turnUsage.get(id) === saved };
        events[0].output_tokens = 40;
        await tick();
        const updatedLabel = badge().textContent;
        const host = first.parentElement;
        const rebuilt = host.cloneNode(false);
        rebuilt.innerHTML = "<span data-assistant-message-sent-time>12:00</span>";
        host.replaceWith(rebuilt);
        await Promise.resolve();
        await tick();
        state.observer.disconnect();
        cancelAnimationFrame(state.placementFrame);
        return { ...unchanged, updatedLabel, rebuiltLabel: badge().textContent, attached: rebuilt.contains(badge()) };
      })();
    }, fs.readFileSync(path.join(root, "assets/extensions/usage-statusline/statusline.js"), "utf8"));
    assert.deepEqual(usagePolling, { scans: 0, backgroundReads: 0, reusedCache: true, updatedLabel: "120 tokens", rebuiltLabel: "120 tokens", attached: true });
    assert.deepEqual(pageErrors, []);
    fs.writeFileSync(path.join(root, "target/temp/v220-status-extensions-browser-result.json"),
      JSON.stringify({ ...result, turnBadges, usagePolling, browser: browser.version(), pageErrors }, null, 2) + "\n");
    console.log(JSON.stringify({ ...result, turnBadges, usagePolling }));
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
