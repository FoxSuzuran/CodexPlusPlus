const assert = require("node:assert/strict");
const fs = require("node:fs");
const { chromium } = require("playwright");

assert.ok(process.env.RAINBOW_CONTEXT_SCRIPT, "Set RAINBOW_CONTEXT_SCRIPT to the patched renderer.js");
const source = fs.readFileSync(process.env.RAINBOW_CONTEXT_SCRIPT, "utf8");
const previous = process.env.RAINBOW_CONTEXT_BASELINE && fs.readFileSync(process.env.RAINBOW_CONTEXT_BASELINE, "utf8");

async function stream(browser, script, before) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.setContent(`<main>${"<article><span>message</span></article>".repeat(2800)}</main>
      <div data-composer-surface-overflow><span id="meter" role="img" aria-label="上下文用量 25%"><svg></svg></span></div>`);
    const stats = await page.evaluate(async script => {
      let cleanup, queries = 0;
      const all = document.querySelectorAll.bind(document);
      document.querySelectorAll = selector => { queries++; return all(selector); };
      new Function("codexPlus", script)({
        extension: install => install({config:{},effect: start => {cleanup = start();}}),
      });
      const pause = async () => { await Promise.resolve(); await Promise.resolve(); };
      await pause();
      const turn = document.querySelector("article");
      const meter = document.getElementById("meter");
      queries = 0;
      const start = performance.now();
      for (let i = 0; i < 200; i++) {
        turn.insertAdjacentHTML("beforeend", "<code><span>text</span></code>");
        await pause();
      }
      const ms = performance.now() - start;
      const streamQueries = queries;
      queries = 0;
      for (let i = 0; i < 100; i++) {
        meter.setAttribute("aria-label", `上下文用量 ${i}%`);
        await pause();
      }
      const progress = meter.querySelector('[data-rainbow-part="label"]').textContent;
      const progressQueries = queries;
      cleanup();
      return {streamQueries, progressQueries, progress, ms};
    }, script);
    assert.deepEqual(errors, []);
    assert.equal(stats.progress, "99%");
    if (before) assert.ok(stats.streamQueries >= 200 && stats.progressQueries >= 100);
    else assert.equal(stats.streamQueries + stats.progressQueries, 0);
    console.log(JSON.stringify({before,...stats}));
  } finally { await page.close(); }
}

async function main() {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    for (const before of previous ? [true, false, false, true] : [false]) {
      await stream(browser, before ? previous : source, before);
    }
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    await page.setContent(`<div data-composer-surface-overflow>
      <span id="meter" role="img" aria-label="上下文用量 25%"><svg></svg></span>
      <span id="fallback" role="img" aria-label="上下文用量 未知"><svg></svg></span>
    </div>`);
    const result = await page.evaluate(async source => {
      const check = (condition, message) => { if (!condition) throw Error(message); };
      const flag = "data-codex-plus-rainbow-context-meter";
      const next = () => new Promise(resolve => setTimeout(resolve, 0));
      let hidden = false;
      Object.defineProperty(document, "hidden", { get: () => hidden });
      let cleanup;
      new Function("codexPlus", source)({
        extension: install => install({ config: {}, effect: start => { cleanup = start(); } }),
      });
      const meter = document.getElementById("meter");
      const fallback = document.getElementById("fallback");
      check(meter.hasAttribute(flag), "marks a valid meter host");
      check(getComputedStyle(meter.querySelector("svg")).display === "none", "replaces native icon");
      check(!fallback.hasAttribute(flag) && getComputedStyle(fallback.querySelector("svg")).display !== "none",
        "keeps native fallback when usage is unknown");
      const style = document.getElementById("codex-plus-ext-rainbow-context-bar-style");
      check(!style.textContent.includes(":has("), "uses no relational context selector");
      const first = meter.querySelector('[data-rainbow-part="meter"]');
      const fill = meter.querySelector('[data-rainbow-part="fill"]');
      const label = meter.querySelector('[data-rainbow-part="label"]');
      const records = [];
      const mutations = new MutationObserver(rows => records.push(...rows));
      mutations.observe(meter, { subtree: true, childList: true });
      meter.setAttribute("aria-label", "上下文用量 42%");
      await next();
      check(fill.style.transform === "scaleX(0.42)" && label.textContent === "42%", "updates progress");
      check(getComputedStyle(fill).transitionProperty === "transform", "no layout animation");
      await Promise.all(fill.getAnimations().map(animation => animation.finished));
      const trackWidth = fill.parentElement.getBoundingClientRect().width;
      check(trackWidth === 64 && Math.abs(fill.getBoundingClientRect().width - 0.42 * trackWidth) < .1,
        "filled fraction and configured track width");
      check(meter.querySelector('[data-rainbow-part="meter"]') === first, "reuses the meter");
      records.push(...mutations.takeRecords());
      check(records.length > 0 && records.every(record => record.target === label), "does not rebuild progress structure");
      mutations.disconnect();
      const replacement = meter.cloneNode(false);
      replacement.id = "replacement";
      replacement.innerHTML = "<svg></svg>";
      replacement.removeAttribute(flag);
      meter.replaceWith(replacement);
      await next();
      check(!meter.hasAttribute(flag) && !meter.contains(first), "cleans a detached host");
      check(replacement.hasAttribute(flag) && replacement.querySelector('[data-rainbow-part="meter"]'),
        "reacquires a rebuilt host");
      replacement.setAttribute("aria-label", "another icon");
      await next();
      check(!replacement.hasAttribute(flag) && !replacement.querySelector('[data-rainbow-part="meter"]'),
        "cleans a host whose role changed");
      replacement.setAttribute("aria-label", "上下文用量 63%");
      await next();
      check(replacement.hasAttribute(flag), "supports a returning meter");
      replacement.setAttribute("aria-label", "上下文用量 未知");
      await next();
      check(!replacement.hasAttribute(flag) && getComputedStyle(replacement.querySelector("svg")).display !== "none",
        "unknown usage after a valid reading restores the native icon");
      const current = () => replacement.querySelector('[data-rainbow-part="label"]')?.textContent;
      hidden = true;
      document.dispatchEvent(new Event("visibilitychange"));
      replacement.setAttribute("aria-label", "上下文用量 42,5%");
      await next();
      check(!replacement.hasAttribute(flag), "hidden update deferred");
      hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
      await next();
      check(current() === "42.5%", "resumes with the latest percentage");
      replacement.parentElement.removeAttribute("data-composer-surface-overflow");
      await next();
      check(!current(), "detached composer marker");
      replacement.parentElement.setAttribute("data-composer-surface-overflow", "");
      await next();
      check(current() === "42.5%", "restored composer marker");
      replacement.innerHTML = "<svg></svg>";
      await next();
      check(current() === "42.5%", "recovers from a partial remount");
      replacement.removeAttribute("role");
      await next();
      check(!current(), "removed role");
      replacement.setAttribute("role","img");
      await next();
      check(current() === "42.5%", "restored role");
      cleanup();
      await next();
      check(!replacement.hasAttribute(flag) && !document.getElementById(style.id)
        && !document.querySelector('[data-rainbow-part="meter"]'), "removes host marks, content and styles on disposal");
      return { fallback: true, progress: true, rebuiltHost: true, cleanup: true, relationalSelectors: 0 };
    }, source);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setContent(`<div data-codex-composer-root>
      <div contenteditable="true"><span role="img" aria-label="上下文用量 45%"></span></div>
      <div data-codex-plus-ext="other"><span role="img" aria-label="上下文用量 80%"></span></div>
      <span id="slot" style="display:flex;justify-content:flex-end;container:composer-control-slot / inline-size;width:329px">
        <span class="w-4" style="display:flex;flex-shrink:0;width:16px;justify-content:center;margin-right:4px">
          <span id="real" style="display:flex" role="img" aria-label="上下文用量 32%"><svg width="16" height="16"></svg></span>
        </span>
        <button style="width:97px">Model</button>
      </span>
    </div>`);
    const modern = await page.evaluate(async source => {
      let cleanup;
      new Function("codexPlus", source)({
        extension: install => install({ config: {barWidth:75}, effect: start => { cleanup = start(); } }),
      });
      const host = document.getElementById("real");
      const fill = host.querySelector('[data-rainbow-part="fill"]');
      const label = host.querySelector('[data-rainbow-part="label"]');
      const result = {
        count: document.querySelectorAll('[data-rainbow-part="meter"]').length,
        width: Math.round(fill.getBoundingClientRect().width),
        transition: getComputedStyle(fill).transitionDuration,
        clear: host.getBoundingClientRect().right <= document.querySelector("button").getBoundingClientRect().left,
      };
      const slot = document.getElementById("slot");
      slot.style.width = "160px";
      result.compact = !fill.getClientRects().length && host.querySelector("svg").getClientRects().length === 1 &&
        host.getBoundingClientRect().right <= document.querySelector("button").getBoundingClientRect().left;
      slot.style.width = "329px";
      host.setAttribute("aria-label","上下文用量 100%");
      await Promise.resolve();
      result.full = label.textContent;
      host.setAttribute("aria-label","上下文用量 0%");
      await Promise.resolve();
      result.empty = fill.getBoundingClientRect().width;
      cleanup();
      return result;
    },source);
    assert.deepEqual(modern, {count:1, width:24, transition:"0s", clear:true, compact:true, full:"100%", empty:0});
    assert.deepEqual(pageErrors, []);
    console.log(JSON.stringify({ ...result, modern, browser: browser.version() }));
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
