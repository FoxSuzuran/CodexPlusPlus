// 只回放三个外置脚本的读取逻辑，用宿主公开路由和合成数据验证异步调用。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = file => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
const dir = path.join(process.env.APPDATA, "Codex++/user_scripts");
const slice = (source, from, to) => {
  const i = source.indexOf(from), j = source.indexOf(to, i);
  assert.ok(i >= 0 && j > i, from);
  return source.slice(i, j);
};

async function test() {
  const api = read(path.resolve(__dirname, "../assets/inject/renderer-inject/91-extension-api.js"));
  const routes = new Function(slice(api, "const codexPlusExtensionRoutes", "  /** 单次调用") +
    "return codexPlusExtensionRoutes;")();
  const requests = [];
  let profile = { relayMode: "pureApi" };
  const context = {
    async call(route, body) {
      assert.equal(this, context);
      assert.ok(routes.has(route), route);
      requests.push(route);
      if (route === "/settings/public") return { activeProfile: profile, codexAppUsageStatusLine: false };
      if (route === "/thread-usage-history") {
        assert.deepEqual(body, { session_id: "fixture", daily: true });
        return { status: "pending", bytesRead: 1, session_id: "fixture" };
      }
      throw Error(route);
    },
  };
  const window = { setTimeout, clearTimeout, codexPlus: { extension: () => context } };
  const bennett = read(process.env.BENNETT_SCRIPT || path.join(dir, "market-bennett-ui-improvements.js"));
  const detect = new Function("window", `
    ${slice(bennett, "const reader = window.codexPlus", "function reportLifecycle")}
    ${slice(bennett, "let accountMode =", "const log = (...a) => api.log.info")}
    let disposed = false, snapshot, directUsageAvailable, directUsageLastAttemptAt, mounts = 0;
    const ensureMounted = () => mounts++, log = () => {};
    ${slice(bennett, "const bridgePostJson =", "const remainingPercent =")}
    return { refreshAccountMode, mounts: () => mounts };`)(window);
  assert.equal(await detect.refreshAccountMode(), "api");
  profile = { relayMode: "official", officialMixApiKey: true };
  assert.equal(await detect.refreshAccountMode(true), "api");
  profile = { relayMode: "official", officialMixApiKey: false };
  assert.equal(await detect.refreshAccountMode(true), "api");
  assert.equal(await detect.refreshAccountMode(true), "official");
  assert.equal(detect.mounts(), 2);
  const lens = read(process.env.TOKENLENS_SCRIPT || path.join(dir, "market-tokenlens-for-codex.js"));
  const enabled = new Function("window", "codexPlusUsageExtensionContext", `
    ${slice(lens, "let codexPlusUsageStatusLineEnabled", "// 内置栏要继续活着")}
    codexPlusRefreshUsageStatusLineSetting();
    return () => codexPlusUsageStatusLineEnabled;`)(window, context);
  await Promise.resolve();
  assert.equal(enabled(), false);
  const daily = read(process.env.DAILY_SCRIPT || path.join(dir, "market-codex-daily-token-usage.js"));
  const readUsage = new Function("hostContext", `
    const hostRecent = new Map(), HOST_CACHE_MS = 3000, destroyed = false, sourceMode = "host";
    const hostThreadId = String, hostPartial = "partial";
    ${slice(daily, "async function readHostThread(", "\n  }")}
    }
    return readHostThread;`)(context);
  assert.equal(await readUsage({ id: "fixture" }), "partial");
  assert.deepEqual(requests, [...Array(5).fill("/settings/public"), "/thread-usage-history"]);
  console.log("PASS Bennett modes, TokenLens switch, Daily history, public routes only");
}
test().catch(error => { console.error(error); process.exitCode = 1; });
