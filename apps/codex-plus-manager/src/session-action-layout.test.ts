import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";

const source = await readFile(new URL("../../../assets/inject/renderer-inject.js", import.meta.url), "utf8");
const extract = (name: string) => {
  const match = source.match(new RegExp(`^  function ${name}\\([^]*?^  \\}`, "m"));
  assert.ok(match, name);
  return match[0];
};

it("keeps the single-row entry point and batches global action layout", () => {
  assert.match(extract("syncActionGroupLayout"), /syncActionGroupLayouts\(\[\{ row, group \}\]\)/);
  const all = extract("syncActionGroupsLayout");
  assert.match(all, /force = false/);
  assert.match(all, /syncActionGroupLayouts\(sessionRows\(\)\.map/);
  assert.doesNotMatch(all, /forEach|syncActionGroupLayout\(/);
});

it("separates each action layout measurement phase without copying native resting colors", () => {
  const layout = extract("syncActionGroupLayouts");
  // 外观改为直接套用原生按钮类名；布局阶段不再读计算样式、也不写颜色变量。
  assert.doesNotMatch(layout, /getComputedStyle|--codex-session-action-(?:color|hover-color|hover-background)/);
  assert.match(layout, /force \|\| group\.dataset\.codexActionLayoutStable !== "true"/);
  assert.match(layout, /layout\.group\.getBoundingClientRect\(\)\.right/);
  assert.match(layout, /layout\.group\.getBoundingClientRect\(\)\.left/);
  assert.match(layout, /group\.dataset\.codexActionLayoutStable = "true"/);
  assert.doesNotMatch(layout, /setTimeout|setInterval|requestAnimationFrame/);
});

it("forces one batched layout from the existing resize frame", async () => {
  const startup = await readFile(new URL("../../../assets/inject/renderer-inject/99-startup.js", import.meta.url), "utf8");
  assert.match(startup, /requestAnimationFrame\(/);
  assert.match(startup, /syncActionGroupsLayout\(true\)/);
  assert.doesNotMatch(startup, /sessionRows\(\)\.forEach|delete group\.dataset\.codexActionLayoutStable/);
});
it("batches changed extension rows and leaves stable groups alone on catch-up (#3686)", () => {
  const rows = Array.from({ length: 160 }, () => ({ ready: false }));
  const batches: number[] = [];
  let archived = 0;
  const refresh = new Function(
    "sessionRows", "tryAttachButton", "syncActionGroupLayouts",
    "archivedPageRows", "attachArchivedPageDeleteButton",
    `${extract("refreshExtensionSessionRows")}; return refreshExtensionSessionRows;`,
  )(
    () => rows,
    (row: typeof rows[number], layouts: unknown[]) => {
      if (!row.ready) layouts.push(row);
      row.ready = true;
    },
    (entries: unknown[]) => batches.push(entries.length),
    () => [{}],
    () => { archived++; },
  );
  refresh();
  refresh();
  rows[7].ready = rows[99].ready = false;
  refresh();
  assert.deepEqual(batches, [160, 2]);
  assert.equal(archived, 3);
});

it("refreshes the affected host immediately, combines retries and catches up once on resume", async () => {
  const calls: string[] = [];
  const timers = new Map<number, () => void>();
  const document = { hidden: false };
  let current = true, scheduled = 0;
  const hooks = {
    refreshCodexPlusPageNav: () => calls.push("page"),
    refreshCodexPlusRailNavigation: () => calls.push("rail"),
    refreshCodexPlusComposerActions: () => calls.push("composer"),
    refreshCodexPlusMessageSlots: () => calls.push("messages"),
    refreshCodexPlusSidePanels: () => calls.push("panels"),
    refreshCodexPlusUiSlots: () => calls.push("slots"),
    refreshExtensionSessionRows: () => calls.push("rows"),
    refreshCodexPlusExtensionMenu: () => calls.push("menu"),
    codexPlusInjectionStillCurrent: () => current,
    setTimeout: (callback: () => void) => {
      timers.set(++scheduled, callback);
      return scheduled;
    },
    clearTimeout: (id: number) => timers.delete(id),
    document,
    window: {} as Record<string, unknown>,
  };
  const hosts = source.slice(source.indexOf("  function codexPlusRefreshExtensionHosts("),
    source.indexOf("  function refreshCodexPlusExtensionMenu("));
  const resume = source.slice(source.indexOf("  const onScanVisibilityChange = "),
    source.indexOf('  document.addEventListener("visibilitychange", onScanVisibilityChange)'));
  const api = new Function(...Object.keys(hooks), `${hosts}\n${resume}
    return { refresh:codexPlusRefreshExtensionHosts, resume:onScanVisibilityChange };`)(...Object.values(hooks));
  const kinds = ["rowAction", "slot", "sidePanel", "composerAction", "messageAction", "messageDecoration", "menuItem"];
  for (const kind of kinds) api.refresh(kind);
  assert.deepEqual(calls, ["rows", "slots", "panels", "composer", "messages", "messages", "menu"]);
  await Promise.resolve();
  assert.equal(scheduled, 3);
  calls.length = 0;
  document.hidden = true;
  for (const run of timers.values()) run();
  assert.equal(calls.length, 0);
  document.hidden = false;
  api.resume();
  api.resume();
  assert.deepEqual(calls, ["page", "rail", "composer", "messages", "panels", "slots", "rows", "menu"]);
  api.refresh("rowAction");
  await Promise.resolve();
  assert.equal(timers.size, 3);
  current = false;
  calls.length = 0;
  for (const run of timers.values()) run();
  assert.equal(calls.length, 0);
});
