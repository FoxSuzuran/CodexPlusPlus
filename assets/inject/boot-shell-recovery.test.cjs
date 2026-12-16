const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "renderer-inject/82-boot-shell-recovery.js"), "utf8");

function boot(storage = new Map(), search = "") {
  let now = 100000;
  const timers = new Set();
  const root = { innerText: "" };
  const document = { readyState: "complete", hidden: false, getElementById: () => root, querySelector: () => null };
  const window = {
    location: { search, reload: () => window.reloads++ },
    reloads: 0,
    setInterval: fn => { timers.add(fn); return fn; },
    clearInterval: fn => timers.delete(fn),
    sessionStorage: {
      getItem: key => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
  };
  const inject = () => vm.runInNewContext(source, { window, document, Date: { now: () => now } });
  const tick = (ms = 1000) => { now += ms; for (const fn of timers) fn(); };
  inject();
  return { window, document, root, timers, inject, tick };
}

test("a blocked first frame, duplicate injection or a hidden window cannot force a reload", () => {
  const page = boot();
  page.inject();
  assert.equal(page.timers.size, 1);
  page.tick(24000);
  page.document.hidden = true;
  page.tick();
  page.tick();
  page.document.hidden = false;
  page.tick();
  page.root.innerText = "新聊天";
  page.tick();
  assert.equal(page.window.reloads, 0);
  assert.equal(page.timers.size, 0);
  assert.equal(boot(new Map(), "?initialRoute=/quick-chat").timers.size, 0);
});

test("a persistently empty shell gets one recovery until the page actually renders", () => {
  const storage = new Map();
  function stalled() {
    const page = boot(storage);
    page.tick(20000);
    page.tick();
    page.tick();
    return page.window.reloads;
  }
  assert.equal(stalled(), 1);
  storage.set("codexPlus.bootShellRecoveryAt", "1");
  assert.equal(stalled(), 0);
  const healthy = boot(storage);
  healthy.root.innerText = "新聊天";
  healthy.tick();
  assert.equal(stalled(), 1);
});

test("unavailable storage and windows that never reach a visible document stop polling", () => {
  for (const hidden of [false, true]) {
    const page = boot();
    page.document.hidden = hidden;
    page.window.sessionStorage.setItem = () => {};
    page.tick(20000);
    page.tick();
    page.tick();
    page.tick(60000);
    assert.equal(page.window.reloads, 0);
    assert.equal(page.timers.size, 0);
  }
});
