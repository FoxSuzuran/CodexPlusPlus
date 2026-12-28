import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const read = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
const polling = ["window-visibility.ts", "use-polling.ts"].map(name =>
  read(name).replace(/^import .*;$/gm, "").replace(/^export /gm, "")).join("\n");
const log = read("RequestLogScreen.tsx");
const logStart = log.indexOf("  const latestLoad = useRef(0);");
const logCode = log.slice(logStart, log.indexOf("\n  const clearLogs =", logStart));
const hub = read("hub-shared.tsx");
const usageStart = hub.indexOf("export function useTodayUsage");
const usageCode = hub.slice(usageStart, hub.indexOf("\n/**", usageStart)).replace(/^export /, "") + "\nuseTodayUsage();";
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function harness(code: string) {
  const effects: Array<() => (() => void) | void> = [];
  const listeners = new Map<string, () => void>();
  const requests: Array<{ args: unknown; resolve: (result: unknown) => void; reject: (error: Error) => void }> = [];
  const updates: Array<[string, unknown]> = [];
  const document = {
    visibilityState: "visible",
    addEventListener: (event: string, callback: () => void) => listeners.set(event, callback),
    removeEventListener: (event: string) => listeners.delete(event),
  };
  let timer: (() => Promise<void>) | undefined;
  const filterRef = { current: { model: "first" } };
  const context = {
    pendingLogClear: null, expanded: null, setExpanded() {}, loading: false, clearing: false, loadError: "", refreshRequestCapture: () => {},
    document, filterRef, filterArgs: filterRef.current, range: "all", agentScope: "all", modelFilter: "", autoRefresh: true,
    sinceMs: null, usageRangeBounds: () => ({ sinceMs: null, untilMs: null }),
    USAGE_REFRESH_MS: 30_000, REQUEST_LOG_POLL_MS: 2000, REQUEST_LOG_LIMIT: 100, entries: [],
    t: (text: string) => text, errorText: String,
    isTauri: () => false,
    useCallback: (callback: unknown) => callback,
    reuseRequestLogEntries: (_previous: unknown, next: unknown) => next,
    useRef: (current: unknown) => ({ current }),
    useState: (initial: unknown) => [initial, (next: (previous: unknown) => unknown) => updates.push(["state", typeof next === "function" ? next(initial) : next])],
    useEffect: (effect: () => (() => void) | void) => effects.push(effect),
    invoke: (_command: string, args: unknown) => new Promise((resolve, reject) => requests.push({ args, resolve, reject })),
    ...Object.fromEntries(["setEntries", "setMore", "setOldestMs", "setError", "setLoadError", "setLoading"].map(name => [name, (value: unknown) => updates.push([name, value])])),
    window: { setTimeout: (callback: () => Promise<void>) => { timer = callback; return 1; }, clearTimeout: () => { timer = undefined; } },
  };
  const compiled = ts.transpileModule(`${polling}\n${code}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const api = vm.runInNewContext(compiled + "\n({ load: typeof load === 'function' ? load : undefined });", context) as { load: (silent?: boolean) => Promise<void> };
  const cleanups = effects.map(effect => effect());
  return { ...api, document, filterRef, requests, updates, listeners,
    tick: () => { const next = timer; timer = undefined; return next?.(); },
    visible: () => listeners.get("visibilitychange")?.(),
    unmount: () => cleanups.forEach(cleanup => cleanup?.()),
  };
}

test("request log polling pauses while hidden and coalesces a slow foreground refresh", async () => {
  const page = harness(logCode);
  assert.equal(page.requests.length, 1);
  page.requests[0].resolve({ status: "ok", entries: [] });
  await flush();
  page.document.visibilityState = "hidden";
  page.visible();
  for (let i = 0; i < 20; i++) await page.tick();
  assert.equal(page.requests.length, 1);
  page.document.visibilityState = "visible";
  page.visible();
  page.visible();
  void page.tick();
  assert.equal(page.requests.length, 2);
  page.unmount();
  const updates = page.updates.length;
  page.requests[1].resolve({ status: "ok", entries: ["late"] });
  await flush();
  assert.equal(page.updates.length, updates);
  page.document.visibilityState = "hidden";
  page.visible();
  page.document.visibilityState = "visible";
  page.visible();
  assert.equal(page.requests.length, 2, "unmounted page does not resume polling");
});

test("request log filter changes supersede an older read and its error", async () => {
  const page = harness(logCode);
  page.filterRef.current = { model: "second" };
  const next = page.load();
  assert.equal(page.requests.length, 2);
  assert.deepEqual({ ...(page.requests[1].args as object) }, { model: "second", sinceMs: null, untilMs: null });
  page.requests[1].resolve({ status: "ok", entries: ["new"], more: true, oldestMs: 1 });
  await next;
  const updates = page.updates.length;
  page.requests[0].reject(new Error("stale failure"));
  await flush();
  assert.equal(page.updates.length, updates);
  assert.ok(page.updates.some(([name, value]) => name === "setMore" && value === true));
  page.unmount();
});

test("today usage polling pauses while hidden and ignores responses after unmount", async () => {
  const page = harness(usageCode);
  page.document.visibilityState = "hidden";
  page.visible();
  assert.equal(page.requests.length, 1);
  page.requests[0].resolve({ status: "ok", totals: {} });
  await flush();
  await page.tick();
  assert.equal(page.requests.length, 1);
  page.document.visibilityState = "visible";
  page.visible();
  page.visible();
  assert.equal(page.requests.length, 2);
  page.unmount();
  const updates = page.updates.length;
  page.requests[1].resolve({ status: "ok", totals: {} });
  await flush();
  assert.equal(page.updates.length, updates);
  page.document.visibilityState = "hidden";
  page.visible();
  page.document.visibilityState = "visible";
  page.visible();
  assert.equal(page.requests.length, 2, "unmounted page does not resume polling");
});
