  /**
   * 输入框下方用量状态栏：解码速度 / 首 token 延迟 / 缓存命中率 / 上下文占用，
   * 以及已完成消息的末次模型调用 token 用量。
   *
   * 缓存和上下文来自 Codex 自己写的 rollout 记录（`event_msg.token_count`），解码速度
   * 来自 Codex++ 的请求日志。首 token 延迟也来自同一份请求日志，按输出 token 加权。
   * 缓存命中取最近一次调用的 cached_input_tokens / input_tokens，上下文占用 =
   * last_token_usage.total_tokens / model_context_window。这里的 model_context_window
   * 正是 Codex++ 注入 model_catalog_json 后 Codex 认到的每模型窗口，所以按模型配置
   * 窗口的功能会直接反映在这一项上。
   *
   * 状态栏的实时数字走 `/thread-usage-live`，宿主只读文件尾部。消息 token 用量需要
   * 完整 turn 记录，只在进入会话和收到 `turn/completed` 时读取一次 `/thread-usage-history`，
   * 不参与秒级轮询。
   *
   * 节点放进公开插槽 composer.below 给的容器（输入框下方、卡片外）；插槽就绪前挂在同一输入框根节点。
   * 旧版 Codex 没有 [data-composer-surface-variant]，退回旧类名或输入框所在的 form，
   * 会话 id 退回 Codex++ 认的当前会话，挂不上时写诊断日志（issue #2753）。
   * 节点带 data-codex-plus-ext，扫描调度器会把它排除在
   * 自喂循环之外（issue #1960）。
   *
   * 这是官方拓展包「用量状态栏」的引擎：只用公开接口，后端调用、诊断、当前会话都由 main.js 经
   * codexPlusUsageHost 传进来（ctx.call / codexPlus.currentSession）。
   */
  const codexPlusUsageOwner = "usage-statusline";
  /** main.js 在拓展装上时填好：调清单里声明的路由、写诊断日志、取 Codex++ 认的当前会话 id。 */
  const codexPlusUsageHost = {
    call: () => Promise.reject(new Error("用量状态栏还没装上")),
    diagnose: () => {},
    legacySessionId: () => "",
  };

  const codexPlusUsageStatusLineId = "codex-plus-usage-statusline";
  const codexPlusUsageStyleId = "codex-plus-usage-statusline-style";
  /** 空闲轮询间隔；最近有 token 事件时切到活跃间隔。 */
  const codexPlusUsageIdleIntervalMs = 5000;
  /** 本轮在跑（最近有事件）时的间隔。 */
  const codexPlusUsageActiveIntervalMs = 1200;
  /** 已经拿到会话、但还没写出第一条 token 事件时的间隔。 */
  const codexPlusUsageWarmupIntervalMs = 2500;
  /** 最近一条 token 事件超过这个时间就认为本轮已经结束，速度值转为淡化显示。 */
  const codexPlusUsageStaleMs = 120000;
  /** 解码速度取最近多少次已完成请求的加权平均，避免单次短回答放大速度。 */
  const codexPlusUsageDecodeSampleLimit = 10;
  /** 首 token 延迟与解码速度共用最近成功请求窗口。 */
  const codexPlusUsageFirstTokenSampleLimit = codexPlusUsageDecodeSampleLimit;
  /** 低于这个窗口的样本无法区分真实解码与上游整块/压缩下发，不能拿来算速度。 */
  const codexPlusUsageMinTimingWindowMs = 50;
  /** 单路模型流不可能达到这个量级；超过时按整块回放等异常遥测丢弃。 */
  const codexPlusUsageMaxPlausibleTps = 5000;
  /** 完整 turn 用量只在进入会话和完成后刷新；短时间内虚拟滚动重挂载不必整读 rollout。 */
  const codexPlusUsageTurnUsageCacheMs = 300000;
  /** 连续失败到这个次数后停掉轮询，避免桥接不可用时每秒写诊断日志。 */
  const codexPlusUsageFailureLimit = 5;

  const codexPlusUsageState = {
    sidebarScrollOptimization: true,
    /** 拓展装着时为 true：观察与轮询只在这期间跑。 */
    running: false,
    generation: 0,
    timer: 0,
    pollJob: null,
    emptyRounds: 0,
    threadId: "",
    failures: 0,
    inFlight: new Set(),
    badgesDirty: true,
    paintedThread: "",
    waitingHistory: "",
    lastFingerprint: "",
    cache: new Map(),
    turnUsage: new Map(),
    turnUsageInFlight: new Map(),
    turnUsageLiveInFlight: new Map(),
    observer: null,
    placementFrame: null,
    /** 页面里出现过新版 composer 标记后就不再走旧版兜底。 */
    modernDom: false,
    /** 已经写过的诊断原因，每个页面生命周期一条只记一次。 */
    diagnosed: new Set(),
    /** composer.below 插槽给的容器（每个输入框一个），由 main.js 增删。 */
    slotHosts: new Set(),
  };

  function codexPlusUsageVisible(node) {
    if (!node || typeof node.getBoundingClientRect !== "function") return false;
    const rect = node.getBoundingClientRect?.();
    return !!rect && rect.width > 0 && rect.height > 0;
  }

  const codexPlusUsageSvgNs = "http://www.w3.org/2000/svg";

  /** 速度数字旁标出轮内吞吐估算，悬停可查看样本来源和用量分子、分母。 */
  function codexPlusUsageText() {
    const language = (document.documentElement?.lang || navigator.language || "").toLowerCase();
    return language.startsWith("zh")
      ? {
        speed: (value, source) => source === "none" ? "速度 —" : `${source === "throughput" ? "约 " : ""}${value} tok/s`,
        ttft: (value) => `首 token ${value}`,
        cache: (value) => `缓存命中 ${value}`,
        context: (value) => `上下文 ${value}`,
        turnUsage: (value) => `${value} tokens`,
        aria: "用量状态栏",
        separator: "：",
        comma: "，",
        speedTitle: (value) => `流式速度估算（decode_tps）${value} tok/s · 本轮同模型最多 10 次，输出 token（含推理）÷ 首段输出到响应完成的时长（排除低于 50ms 或高于 5000 tok/s 的样本）`,
        ttftTitle: (value) => `首 token 延迟 ${value}s（最近最多 10 次成功请求的加权平均，按输出 token 加权，包含排队与提示词处理）`,
        callTitle: (value) => `模型调用吞吐（call_tps）${value} tok/s（最近最多 10 次成功请求，输出 token ÷ 完整请求耗时；含首 token 等待，不含工具执行）`,
        throughputTitle: (value) => `轮内近似吞吐 ${value} tok/s · 相邻调用之间的输出 ÷ 耗时，含等待和工具执行`,
        cacheTitle: (value, counts) => `最近调用缓存命中 ${value}${counts ? `（${counts} 输入 token）` : ""}`,
        contextTitle: (value, counts) => `最近上报上下文 ${value}${counts ? `（${counts} tokens）` : ""}`,
        turnUsageTitle: (usage) => [
          `本条消息 ${codexPlusUsageFormatNumber(usage.total)} tokens`,
          `输入 ${codexPlusUsageFormatNumber(usage.input)}`,
          `缓存输入 ${codexPlusUsageFormatNumber(usage.cached)}`,
          `输出 ${codexPlusUsageFormatNumber(usage.output)}`,
          usage.reasoning > 0 ? `推理 ${codexPlusUsageFormatNumber(usage.reasoning)}` : "",
          usage.contextLimit > 0 ? `上下文 ${codexPlusUsageFormatNumber(usage.total)} / ${codexPlusUsageFormatNumber(usage.contextLimit)}` : "",
        ].filter(Boolean).join(" · "),
      }
      : {
        speed: (value, source) => source === "none" ? "Speed —" : `${source === "throughput" ? "≈ " : ""}${value} tok/s`,
        ttft: (value) => `first token ${value}`,
        cache: (value) => `cache hit ${value}`,
        context: (value) => `Context ${value}`,
        turnUsage: (value) => `${value} tokens`,
        aria: "Usage status line",
        separator: ": ",
        comma: ", ",
        speedTitle: (value) => `Estimated streaming rate (decode_tps) ${value} tok/s · up to 10 same-model calls in this turn, output tokens (including reasoning) ÷ time from first streamed output to completion (excludes samples below 50ms or above 5000 tok/s)`,
        ttftTitle: (value) => `First-token latency ${value}s (token-weighted average of up to 10 successful requests, including queueing and prompt processing)`,
        callTitle: (value) => `Model-call throughput (call_tps) ${value} tok/s (up to 10 successful requests, output tokens ÷ full request time; includes first-token wait and excludes tool runs)`,
        throughputTitle: (value) => `Approximate in-turn throughput ${value} tok/s · output between consecutive calls ÷ elapsed time, including waits and tools`,
        cacheTitle: (value, counts) => `Last call cache hit ${value}${counts ? ` (${counts} input tokens)` : ""}`,
        contextTitle: (value, counts) => `Last reported context ${value}${counts ? ` (${counts} tokens)` : ""}`,
        turnUsageTitle: (usage) => [
          `This message used ${codexPlusUsageFormatNumber(usage.total)} tokens`,
          `input ${codexPlusUsageFormatNumber(usage.input)}`,
          `cached input ${codexPlusUsageFormatNumber(usage.cached)}`,
          `output ${codexPlusUsageFormatNumber(usage.output)}`,
          usage.reasoning > 0 ? `reasoning ${codexPlusUsageFormatNumber(usage.reasoning)}` : "",
          usage.contextLimit > 0 ? `context ${codexPlusUsageFormatNumber(usage.total)} / ${codexPlusUsageFormatNumber(usage.contextLimit)}` : "",
        ].filter(Boolean).join(" · "),
      };
  }

  function codexPlusUsageFormatNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0
      ? Math.round(number).toLocaleString(document.documentElement?.lang || navigator.language || undefined)
      : "--";
  }

  function codexPlusUsageInstallStyle() {
    if (document.getElementById(codexPlusUsageStyleId)) return;
    const style = document.createElement("style");
    style.id = codexPlusUsageStyleId;
    style.dataset.codexPlusExt = codexPlusUsageOwner;
    style.textContent = `
      /* 文字使用主题前景色，壁纸和半透明输入区上也保留对比度。 */
      #${codexPlusUsageStatusLineId}{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:5px 14px;box-sizing:border-box;width:100%;margin:6px 0 0;padding:0 10px;font:inherit;font-size:12px;line-height:18px;color:var(--color-token-text-primary,CanvasText);user-select:none;cursor:default}
      /* 插槽已经提供上间距，迁入时不能再叠一份，否则输入框会向上跳 6px。 */
      [data-codex-plus-ui-slot="composer.below"] #${codexPlusUsageStatusLineId}{margin-top:0}
      #${codexPlusUsageStatusLineId}[data-hidden="true"]{display:none}
      #${codexPlusUsageStatusLineId} .codex-plus-usage-item{display:inline-flex;align-items:center;gap:5px;white-space:nowrap;font-variant-numeric:tabular-nums}
      #${codexPlusUsageStatusLineId} .codex-plus-usage-value{font-weight:500}
      #${codexPlusUsageStatusLineId} .codex-plus-usage-item svg{flex:0 0 auto;opacity:.8}
      .turn-action-controls>[data-codex-plus-turn-usage]{display:inline-flex;align-items:center;min-height:20px;margin-left:6px;color:var(--color-token-text-tertiary,rgba(180,180,190,.86));font-size:12px;line-height:17px;font-variant-numeric:tabular-nums;white-space:nowrap;user-select:none}
      #${codexPlusUsageStatusLineId}[data-stale="true"] .codex-plus-usage-item[data-usage="speed"] svg{opacity:.55}
    `;
    document.head?.appendChild(style);
  }

  /** 描边图标，尺寸与颜色都跟随文字，避免在浅色主题下露白。 */
  function codexPlusUsageIcon(shapes) {
    const svg = document.createElementNS(codexPlusUsageSvgNs, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "13");
    svg.setAttribute("height", "13");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.4");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const created = shapes.map((shape) => {
      const node = document.createElementNS(codexPlusUsageSvgNs, shape.tag);
      Object.entries(shape.attrs).forEach(([key, value]) => node.setAttribute(key, value));
      svg.appendChild(node);
      return node;
    });
    return { svg, created };
  }

  /** 上下文用进度环，环长 2πr；r=6 时周长约 37.7。 */
  const codexPlusUsageRingCircumference = 37.7;

  function codexPlusUsageRingIcon() {
    const icon = codexPlusUsageIcon([
      { tag: "circle", attrs: { cx: "8", cy: "8", r: "6", "stroke-opacity": ".3" } },
      { tag: "circle", attrs: { cx: "8", cy: "8", r: "6", "stroke-dasharray": `0 ${codexPlusUsageRingCircumference}`, transform: "rotate(-90 8 8)" } },
    ]);
    return { svg: icon.svg, ring: icon.created[1] };
  }

  function codexPlusUsageItem(node, key, label, icon) {
    const item = document.createElement("span");
    item.className = "codex-plus-usage-item";
    item.dataset.usage = key;
    item.appendChild(icon);
    const value = document.createElement("span");
    value.className = "codex-plus-usage-value";
    value.textContent = "--";
    item.appendChild(value);
    node.appendChild(item);
    return { item, value, label };
  }

  /** DOM 只建一次；之后每轮只改文本与环长，避免每秒重建节点触发扫描。 */
  function codexPlusUsageBuild(node) {
    node.textContent = "";
    const ring = codexPlusUsageRingIcon();
    const parts = {
      speed: codexPlusUsageItem(node, "speed", "speed", codexPlusUsageIcon([
        { tag: "path", attrs: { d: "M2 12.5a6 6 0 0 1 12 0" } },
        { tag: "path", attrs: { d: "M8 12.5 10.8 8.6" } },
      ]).svg),
      ttft: codexPlusUsageItem(node, "ttft", "ttft", codexPlusUsageIcon([
        { tag: "circle", attrs: { cx: "8", cy: "8", r: "5.8" } },
        { tag: "path", attrs: { d: "M8 4.5V8l2.4 1.6" } },
      ]).svg),
      cache: codexPlusUsageItem(node, "cache", "cache", codexPlusUsageIcon([
        { tag: "path", attrs: { d: "M8 2.2c2.5 0 4.5.8 4.5 1.8S10.5 5.8 8 5.8 3.5 5 3.5 4 5.5 2.2 8 2.2Z" } },
        { tag: "path", attrs: { d: "M3.5 4v8c0 1 2 1.8 4.5 1.8s4.5-.8 4.5-1.8V4" } },
        { tag: "path", attrs: { d: "M3.5 8c0 1 2 1.8 4.5 1.8S12.5 9 12.5 8" } },
      ]).svg),
      context: codexPlusUsageItem(node, "context", "context", ring.svg),
      ring: ring.ring,
    };
    return parts;
  }

  /** 当前版本 Codex（26.825 起）的输入卡片。 */
  const codexPlusUsageCardSelector = "[data-composer-surface-variant]";
  /**
   * 旧版 Codex 的输入卡片（issue #2753）：26.825 之前没有 data-composer-surface-variant，
   * 卡片是 `.composer-surface-chrome`，或带 CSS Modules 类名 `_ComposerLayoutRoot_` 的容器，
   * 和 Dream Skin 选择器契约里 composer-chrome 的几代写法一致。Intel Mac 拿不到新版
   * Codex（新版只发 arm64），只能停在旧版，所以这条兜底在 macOS 上最常用到。
   */
  const codexPlusUsageLegacyCardSelector = '.composer-surface-chrome, [class*="_ComposerLayoutRoot_"]';
  const codexPlusUsageEditorSelector = '.ProseMirror[contenteditable="true"], textarea:not(:disabled):not([readonly]), [role="textbox"][contenteditable="true"]';
  /** 同一页面生命周期内诊断事件的上限，避免 DOM 反复变化时刷屏。 */
  const codexPlusUsageDiagnosticLimit = 8;

  /**
   * 找输入卡片，返回 `{ card, source }`；source 记录走的是哪条路径，写进诊断日志。
   *
   * 旧版兜底只在页面从没出现过新版输入卡片标记时启用：新版 Codex 停在设置页等没有 composer 的
   * 页面时，不能把别处的 form 当成输入框。
   *
   * 「新版」只认 data-composer-surface-variant：部分旧版 Codex 已经有 data-codex-composer-root，
   * 却还没有新版卡片标记（#2753 的 Intel Mac 日志：composerRoot=1、surfaceVariant=0），
   * 把根标记也算作新版会让旧版永远走不到兜底。
   */
  function codexPlusUsageComposerCard() {
    const scope = document.querySelector('[data-app-shell-active-page="true"]') || document;
    let fallback = null;
    for (const card of scope.querySelectorAll(codexPlusUsageCardSelector)) {
      if (card.closest('[data-codex-plus-ext], [data-app-shell-active-page="false"]') || !codexPlusUsageVisible(card)) continue;
      fallback = card;
      // 首页可能同时挂着多个 composer 外壳；带真实输入框的那个才是当前会话。
      if (card.querySelector(codexPlusUsageEditorSelector)) return { card, source: "surface-variant" };
    }
    if (fallback) return { card: fallback, source: "surface-variant" };
    if (!codexPlusUsageState.modernDom && document.querySelector(codexPlusUsageCardSelector)) {
      codexPlusUsageState.modernDom = true;
    }
    if (codexPlusUsageState.modernDom) return null;
    for (const card of scope.querySelectorAll(codexPlusUsageLegacyCardSelector)) {
      if (!codexPlusUsageVisible(card) || card.closest('[data-codex-plus-ext]')) continue;
      // 旧版类名也可能挂在装饰容器上，必须真的包着输入框才算。
      if (card.querySelector(codexPlusUsageEditorSelector)) return { card, source: "legacy-chrome" };
    }
    // 有 composer 根标记、没有旧类名的过渡版本：根节点包着输入框时就挂在根上。
    for (const card of scope.querySelectorAll("[data-codex-composer-root]")) {
      if (!codexPlusUsageVisible(card) || card.closest('[data-codex-plus-ext]')) continue;
      if (card.querySelector(codexPlusUsageEditorSelector)) return { card, source: "composer-root" };
    }
    // 类名也对不上时按输入框本身找：取 ProseMirror 所在的 form。
    for (const editor of scope.querySelectorAll('.ProseMirror[contenteditable="true"]')) {
      if (!codexPlusUsageVisible(editor) || editor.closest('[data-codex-plus-ext], [role="dialog"]')) continue;
      const form = editor.closest("form");
      if (form && codexPlusUsageVisible(form)) return { card: form, source: "editor-form" };
    }
    return null;
  }

  function codexPlusUsageValidThreadId(value) {
    const id = String(value || "").replace(/^local:/, "").trim();
    if (!id || id === "__proto__" || id === "prototype" || id === "constructor") return "";
    return /^[A-Za-z0-9_.-]{8,128}$/.test(id) ? id : "";
  }

  /**
   * 新版 Codex 的侧边栏当前行可能晚一拍更新，Codex++ 的当前会话也可能短暂保留旧值。
   * 可见 assistant 自己的 conversation id 是当前对话最直接的标识。
   */
  function codexPlusUsageVisibleConversationId() {
    const nodes = document.querySelectorAll?.("[data-response-annotation-conversation]") || [];
    // 只需最新可见的有效会话。不要为回退查找测量缓存页和所有历史消息。
    for (let index = nodes.length - 1; index >= 0; index--) {
      const node = nodes[index];
      const id = codexPlusUsageValidThreadId(node.getAttribute("data-response-annotation-conversation"));
      if (id && !node.closest?.('[data-app-shell-active-page="false"]') && codexPlusUsageVisible(node)) return id;
    }
    return "";
  }

  /**
   * 旧版 Codex 的当前会话：Codex++ 认的当前会话（侧边栏当前行 + 地址栏，删除 / 导出也靠它），
   * 由 main.js 经 codexPlus.currentSession() 提供。
   */
  function codexPlusUsageLegacyThreadId() {
    try {
      return String(codexPlusUsageHost.legacySessionId() || "");
    } catch (_) {
      return "";
    }
  }

  /**
   * 当前会话，返回 `{ id, source, reason, placement }`；拿不到 id 时 reason 说明原因。
   *
   * `[data-above-composer-conversation-id]` 是 Codex 自己挂在 composer 上的会话标识，
   * 比侧边栏选中行更贴近「这个输入框属于哪个会话」。侧边栏只作兜底，而且**只在
   * placement=thread 时用**：首页/新会话草稿的 composer 是 placement=home，此时侧边栏
   * 仍选中着上一个 thread，兜底会把上一个会话的读数挂到新会话上。
   * 新会话草稿的 id 形如 `local:client-new-thread:<uuid>`，还没有 rollout，直接当作无会话。
   *
   * 旧版 Codex 的 composer 上既没有 data-codex-composer-root / data-composer-placement，
   * 也没有会话标识（issue #2753），这时 placement 为空，退回侧边栏当前行 + 地址栏。
   */
  function codexPlusUsageResolveThread(card) {
    const none = (reason, placement = "") => ({ id: "", source: "", reason, placement });
    if (!card) return none("no-card");
    const composerRoot = card.closest?.("[data-codex-composer-root]") || null;
    const placement = String(composerRoot?.getAttribute("data-composer-placement") || "");
    const fromComposer = composerRoot
      ?.querySelector("[data-above-composer-conversation-id]")
      ?.getAttribute("data-above-composer-conversation-id");
    if (fromComposer) {
      const id = codexPlusUsageValidThreadId(fromComposer);
      if (id) return { id, source: "composer", reason: "", placement };
      return none(/client-new-thread:/i.test(fromComposer) ? "draft" : "invalid-id", placement);
    }
    if (!placement || placement === "thread") {
      const fromVisibleAssistant = codexPlusUsageVisibleConversationId();
      if (fromVisibleAssistant) {
        return { id: fromVisibleAssistant, source: "visible-assistant", reason: "", placement };
      }
    }
    if (placement === "home") return none("home", placement);
    if (placement === "thread") {
      const fromSidebar = codexPlusUsageValidThreadId(document
        .querySelector('[data-app-action-sidebar-thread-selected="true"][data-app-action-sidebar-thread-id]')
        ?.getAttribute("data-app-action-sidebar-thread-id"));
      if (fromSidebar) return { id: fromSidebar, source: "sidebar", reason: "", placement };
    } else if (placement) {
      // 其它显式 placement（侧边对话等）不认侧边栏，和原来的行为一致。
      return none("other-placement", placement.slice(0, 32));
    }
    const legacy = codexPlusUsageValidThreadId(codexPlusUsageLegacyThreadId());
    if (legacy) return { id: legacy, source: "legacy", reason: "", placement };
    return none("no-thread-id", placement);
  }

  function codexPlusUsageThreadId(card) {
    return codexPlusUsageResolveThread(card).id;
  }

  /** 同一原因每个页面生命周期只记一次。 */
  function codexPlusUsageDiagnoseOnce(event, key, detail) {
    const seen = codexPlusUsageState.diagnosed;
    const fullKey = `${event}:${key}`;
    if (seen.has(fullKey) || seen.size >= codexPlusUsageDiagnosticLimit) return;
    seen.add(fullKey);
    try {
      const payload = typeof detail === "function" ? detail() : detail;
      Promise.resolve(codexPlusUsageHost.diagnose(event, payload)).catch(() => {});
    } catch (_) {
      // 诊断失败不能影响状态栏本身。
    }
  }

  /** 挂载失败时的 DOM 快照：只记数量和布尔值，不记会话 id 与内容。 */
  function codexPlusUsageDomProbe() {
    const count = (selector) => {
      try {
        return document.querySelectorAll(selector).length;
      } catch (_) {
        return -1;
      }
    };
    return {
      surfaceVariant: count(codexPlusUsageCardSelector),
      composerRoot: count("[data-codex-composer-root]"),
      conversationMarker: count("[data-above-composer-conversation-id]"),
      legacyChrome: count(".composer-surface-chrome"),
      layoutRoot: count('[class*="_ComposerLayoutRoot_"]'),
      editors: count('.ProseMirror[contenteditable="true"]'),
      sidebarRows: count("[data-app-action-sidebar-thread-id]"),
      sidebarSelected: count('[data-app-action-sidebar-thread-selected="true"]'),
      currentSessionKnown: !!codexPlusUsageLegacyThreadId(),
    };
  }

  function codexPlusUsageVisibleEditor() {
    return [...document.querySelectorAll('.ProseMirror[contenteditable="true"]')]
      .some((editor) => codexPlusUsageVisible(editor) && !editor.closest("[data-codex-plus-ext]"));
  }

  /**
   * 把挂载结果写进诊断日志（issue #2753：同样设置 Windows 有、Mac 没有，用户侧无从排查）。
   *   - 页面上有输入框却找不到卡片、或找到卡片却认不出会话 → usage_statusline_mount_missing；
   *   - 走了旧版兜底才挂上 → usage_statusline_fallback_mount，方便确认用户是旧版 Codex。
   * 首页、新会话草稿、没有输入框的页面本来就不显示，不记。
   */
  function codexPlusUsageReportPlacement(found, thread) {
    let event = "";
    let detail = null;
    if (!found) {
      if (!codexPlusUsageVisibleEditor()) return;
      event = "usage_statusline_mount_missing";
      detail = { reason: "no-composer-card" };
    } else if (!thread?.id) {
      const reason = thread?.reason || "no-thread-id";
      if (reason === "home" || reason === "draft") return;
      event = "usage_statusline_mount_missing";
      detail = { reason, card: found.source, placement: thread?.placement || "" };
    } else if (found.source !== "surface-variant" || thread.source === "legacy") {
      event = "usage_statusline_fallback_mount";
      detail = { card: found.source, thread: thread.source };
    } else {
      return;
    }
    // 旧布局下每次轮询都会经过这里，只在真正上报时统计页面节点。
    codexPlusUsageDiagnoseOnce(event, Object.values(detail).join("|"), () => ({ ...detail, dom: codexPlusUsageDomProbe() }));
  }

  /** 旧版 Codex 的 rollout 可能缺窗口或轮 id：照样显示（对应项为 --），只记一次缺了什么。 */
  function codexPlusUsageNoteDataGaps(events) {
    if (!Array.isArray(events) || !events.length) return;
    const latest = events[events.length - 1] || {};
    const missing = [];
    if (!(Number(latest.context_window) > 0)) missing.push("context_window");
    if (!events.some((item) => typeof item?.turn_id === "string" && item.turn_id)) missing.push("turn_id");
    if (!events.some((item) => Number.isFinite(Date.parse(item?.t)))) missing.push("t");
    if (!missing.length) return;
    codexPlusUsageDiagnoseOnce("usage_statusline_data_partial", missing.join(","), { missing, events: events.length });
  }

  /**
   * 状态栏放在哪：main.js 经公开的 composer.below 插槽登记了容器时放进卡片所在输入框的那个容器，
   * 插槽尚未挂载时也留在其父层，避免临时撑高原生输入卡片、触发消息区重新测量。
   */
  function codexPlusUsageSlotHost(card) {
    const root = card?.closest?.("[data-codex-composer-root]");
    if (!root) return null;
    for (const container of codexPlusUsageState.slotHosts || []) {
      if (container.isConnected && root.contains(container)) return container;
    }
    return root;
  }

  function codexPlusUsageNodePlaced(node, card) {
    if (!node?.isConnected) return false;
    const host = codexPlusUsageSlotHost(card);
    return host ? node.parentElement === host : node.previousElementSibling === card;
  }

  function codexPlusUsageEnsureNode(card) {
    const host = card?.parentElement;
    if (!host) return null;
    let node = document.getElementById(codexPlusUsageStatusLineId);
    if (codexPlusUsageNodePlaced(node, card)) return node;
    if (!node) {
      node = document.createElement("div");
      node.id = codexPlusUsageStatusLineId;
      node.setAttribute("data-codex-plus-ext", codexPlusUsageOwner);
      node.setAttribute("role", "status");
    }
    const slotHost = codexPlusUsageSlotHost(card);
    if (slotHost) slotHost.appendChild(node);
    else card.insertAdjacentElement("afterend", node);
    codexPlusUsageState.lastFingerprint = "";
    return node;
  }

  function codexPlusUsageHide() {
    const node = document.getElementById(codexPlusUsageStatusLineId);
    if (node) {
      // 只切属性、不摘节点：新会话在第一条 token 事件写出前会反复走空数据路径，
      // 每秒增删一次节点既浪费又会让 Codex 的 MutationObserver 空转。
      if (node.dataset.hidden !== "true") node.dataset.hidden = "true";
    }
    codexPlusUsageState.lastFingerprint = "";
  }

  function codexPlusUsageShow(node) {
    if (node.dataset.hidden !== "true") return;
    node.dataset.hidden = "false";
    codexPlusUsageState.lastFingerprint = "";
  }

  function codexPlusUsagePercent(numerator, denominator) {
    if (!Number.isFinite(denominator) || denominator <= 0 || !Number.isFinite(numerator) || numerator < 0) return null;
    return numerator / denominator * 100;
  }

  function codexPlusUsageCount(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }

  function codexPlusUsageTimingSampleIsPlausible(outputTokens, elapsedMs) {
    if (!(outputTokens > 0) || !Number.isFinite(elapsedMs)
      || elapsedMs < codexPlusUsageMinTimingWindowMs) return false;
    return outputTokens / (elapsedMs / 1000) <= codexPlusUsageMaxPlausibleTps;
  }

  /**
   * 只取真实 turn_id 对应的最近一轮。total_token_usage 是会话累计，不会在换轮时
   * 清零；旧记录或尾部截断缺少轮边界时只用最后一次调用，避免把前几轮混进来。
   */
  function codexPlusUsageLatestTurn(events) {
    if (!Array.isArray(events) || !events.length) return [];
    let start = events.length - 1;
    const turnId = events[start].turn_id;
    if (typeof turnId === "string" && turnId) {
      while (start > 0 && events[start - 1].turn_id === turnId) start -= 1;
    }
    return events.slice(start);
  }

  /** 同一会话的旧请求可能来自另一个模型或直连前的代理，不能给本轮补速度。 */
  function codexPlusUsageTimedRequests(requests, threadId, segment) {
    if (!threadId || !Array.isArray(requests) || !segment.length) return [];
    const first = segment[0];
    const startedAt = Date.parse(first.turn_started_at);
    const firstObservation = Date.parse(first.t);
    const lastObservation = Date.parse(segment.at(-1).t);
    if (!Number.isFinite(firstObservation) || !Number.isFinite(lastObservation)) return [];
    const eligible = requests.filter((request) => {
      if (request?.threadId !== threadId || request.success !== true || request.stream !== true
        || request.state === "running" || request.attempts > 1 || !Number.isFinite(request.timestampMs)
        || request.timestampMs > lastObservation + 2000) return false;
      if (Number.isFinite(startedAt)) return request.startedAtMs >= startedAt;
      // 旧记录或截断的尾部没有轮开始时间；只匹配第一条已知事件附近及之后的请求。
      return request.timestampMs >= firstObservation - 2000;
    }).sort((left, right) => right.timestampMs - left.timestampMs);
    const model = eligible[0]?.upstreamModel || eligible[0]?.model;
    return eligible.filter((request) => (request.upstreamModel || request.model) === model);
  }

  /**
   * 解码速度：请求日志里 `duration_ms - first_token_ms` 是首 token 后的生成时间。
   * 对最近最多 10 次成功请求做 token 加权，避免很短的请求把平均值放大。缺少首 token
   * 时间、输出为空或线程不匹配的记录不进入样本；没有合格样本时返回 null。
   */
  function codexPlusUsageDecodeRate(requests, threadId) {
    if (!Array.isArray(requests)) return null;
    let tokens = 0;
    let seconds = 0;
    let samples = 0;
    for (const request of requests) {
      if (samples >= codexPlusUsageDecodeSampleLimit) break;
      const requestThreadId = String(request?.threadId || "");
      if (threadId && requestThreadId !== threadId) continue;
      if (request?.success !== true) continue;
      const outputTokens = Number(request?.usage?.outputTokens) || 0;
      const durationMs = Number(request?.durationMs) || 0;
      const firstTokenMs = request?.firstTokenMs == null
        ? Number.NaN
        : Number(request.firstTokenMs);
      const decodeWindowMs = durationMs - firstTokenMs;
      if (!Number.isFinite(firstTokenMs) || firstTokenMs < 0
        || !codexPlusUsageTimingSampleIsPlausible(outputTokens, decodeWindowMs)) continue;
      tokens += outputTokens;
      seconds += decodeWindowMs / 1000;
      samples += 1;
    }
    return seconds > 0 ? tokens / seconds : null;
  }

  /**
   * 模型调用吞吐（call_tps）：输出 token 除以完整请求耗时，包含首 token 等待，
   * 不包含工具执行。与 decode_tps 分开聚合，不能拿解码速度冒充接口调用速度。
   */
  function codexPlusUsageCallRate(requests, threadId) {
    if (!Array.isArray(requests)) return null;
    let tokens = 0;
    let seconds = 0;
    let samples = 0;
    for (const request of requests) {
      if (samples >= codexPlusUsageDecodeSampleLimit) break;
      const requestThreadId = String(request?.threadId || "");
      if (threadId && requestThreadId !== threadId) continue;
      if (request?.success !== true) continue;
      const outputTokens = Number(request?.usage?.outputTokens) || 0;
      const durationMs = Number(request?.durationMs) || 0;
      if (!codexPlusUsageTimingSampleIsPlausible(outputTokens, durationMs)) continue;
      tokens += outputTokens;
      seconds += durationMs / 1000;
      samples += 1;
    }
    return seconds > 0 ? tokens / seconds : null;
  }

  /**
   * 首 token 延迟：与解码速度共用最近 10 次成功请求，按输出 token 加权。
   * 短请求不应和长回答等权，否则一个很小的请求会把真实等待感冲淡。
   */
  function codexPlusUsageFirstTokenMs(requests, threadId) {
    if (!Array.isArray(requests)) return null;
    let weightedMs = 0;
    let tokens = 0;
    let samples = 0;
    for (const request of requests) {
      if (samples >= codexPlusUsageFirstTokenSampleLimit) break;
      const requestThreadId = String(request?.threadId || "");
      if (threadId && requestThreadId !== threadId) continue;
      if (request?.success !== true) continue;
      const outputTokens = Number(request?.usage?.outputTokens) || 0;
      const firstTokenMs = request?.firstTokenMs == null
        ? Number.NaN
        : Number(request.firstTokenMs);
      if (outputTokens <= 0 || !Number.isFinite(firstTokenMs) || firstTokenMs < 0) continue;
      weightedMs += firstTokenMs * outputTokens;
      tokens += outputTokens;
      samples += 1;
    }
    return tokens > 0 ? weightedMs / tokens : null;
  }

  /** 同一轮取最新的观测值，时间相同或都缺失时，优先保留尾读结果。 */
  function codexPlusUsagePutTurnUsage(byTurn, turnId, value) {
    const previous = byTurn.get(turnId);
    const before = Number.isFinite(previous?.observedAt) ? previous.observedAt : -Infinity;
    const after = Number.isFinite(value.observedAt) ? value.observedAt : -Infinity;
    if (before > after || (before === after && previous?.live && !value.live)) return false;
    byTurn.set(turnId, value);
    return true;
  }

  /**
   * `/thread-usage-history` 会保留同一轮里的每次模型调用。消息角标只使用该 turn 的
   * 最后一条 usage，不能把工具步骤累加成整轮总量。turn_id 缺失的旧记录直接忽略。
   */
  function codexPlusUsageFinalTurnUsage(history, current) {
    const result = new Map(current);
    if (!Array.isArray(history)) return result;
    history.forEach((entry) => {
      const turnId = String(entry?.turn_id || "").trim();
      if (!turnId) return;
      const usage = codexPlusUsageMessageUsage(entry?.usage);
      if (!usage || usage.total <= 0) return;
      const observedAt = Date.parse(entry?.observed_at);
      codexPlusUsagePutTurnUsage(result, turnId, { usage, observedAt });
    });
    return result;
  }

  /** 从既有的轻量尾部事件提取每轮最后一次模型调用，供新消息角标增量更新。 */
  function codexPlusUsageLiveTurnUsage(events) {
    const result = new Map();
    if (!Array.isArray(events)) return result;
    events.forEach((event) => {
      const turnId = String(event?.turn_id || "").trim();
      if (!turnId) return;
      const usage = codexPlusUsageMessageUsage({
        inputTokens: event?.input_tokens,
        cachedTokens: event?.cached_input_tokens,
        outputTokens: event?.output_tokens,
        reasoningTokens: event?.reasoning_output_tokens,
        totalTokens: event?.total_tokens,
        contextLimit: event?.context_window,
      });
      if (!usage || usage.total <= 0) return;
      codexPlusUsagePutTurnUsage(result, turnId, { usage, observedAt: Date.parse(event?.t), live: true });
    });
    return result;
  }

  function codexPlusUsageMessageUsage(value) {
    if (!value || typeof value !== "object") return null;
    const input = Math.max(0, Number(value.inputTokens) || 0);
    const cached = Math.max(0, Number(value.cachedTokens) || 0);
    const output = Math.max(0, Number(value.outputTokens) || 0);
    const reasoning = Math.max(0, Number(value.reasoningTokens) || 0);
    const reportedTotal = Math.max(0, Number(value.totalTokens) || 0);
    const total = reportedTotal || input + output;
    if (total <= 0 && input <= 0 && cached <= 0 && output <= 0) return null;
    return {
      total,
      input,
      cached,
      output,
      reasoning,
      contextLimit: Math.max(0, Number(value.contextLimit) || 0),
    };
  }

  function codexPlusUsageLatestCache(event) {
    const input = codexPlusUsageCount(event?.input_tokens);
    const cached = codexPlusUsageCount(event?.cached_input_tokens);
    return input > 0 && cached != null && cached <= input ? { input, cached } : null;
  }

  /** 单个区间超过这个时长就当作长停顿（等审批、挂起、断线重连），不计入吞吐。 */
  const codexPlusUsageMaxIntervalSeconds = 120;

  /**
   * 输出吞吐（token/s），issue #2636。
   *
   * Codex 只在每次模型调用结束时写一条 token_count，拿不到首个 token 的时间，事件
   * 间隔里同时包含首 token 等待、解码和工具执行，所以这里只能给「吞吐」，不能叫
   * 生成速度 / 解码速度，界面上也按这个口径命名。
   *
   * 口径：本轮各区间的输出 token 求和 ÷ 对应时长求和。不能对各区间速率等权平均：
   * 工具步骤输出少、耗时长，最终回答输出多、耗时短，等权平均会让几十 token 的工具
   * 步骤和上千 token 的回答同样有分量（issue 的算例：10.46 / 14.11 / 109.83 等权得
   * 44.8，按总量是 1781 / 54.293 ≈ 32.8）。
   *
   * 不合格的区间整段剔除（分子分母一起剔）：累计输出没增长（重复记录 / 非单调）、
   * 间隔过短（同一批写入）、间隔过长（中间停了很久）。没有合格区间时返回 null，
   * 界面显示 `--`。turn_output_tokens 是历史字段名，实际为会话累计输出，需用真实
   * 轮 id 切段。
   */
  function codexPlusUsageRate(events) {
    const segment = codexPlusUsageLatestTurn(events);
    let tokens = 0;
    let seconds = 0;
    let previousOutput = null;
    let previousTime = NaN;
    for (const current of segment) {
      const output = codexPlusUsageCount(current.turn_output_tokens);
      const time = Date.parse(current.t);
      if (output == null || !Number.isFinite(time)) continue;
      // 重复的完成事件可能晚到，不能缩短下一次调用的测量区间。
      if (output === previousOutput) continue;
      const delta = previousOutput == null ? 0 : output - previousOutput;
      const interval = (time - previousTime) / 1000;
      previousOutput = output;
      previousTime = time;
      if (delta < 0) {
        tokens = 0;
        seconds = 0;
        continue;
      }
      if (!(interval >= 0.5 && interval <= codexPlusUsageMaxIntervalSeconds)
        || !codexPlusUsageTimingSampleIsPlausible(delta, interval * 1000)) continue;
      tokens += delta;
      seconds += interval;
    }
    return seconds > 0 ? tokens / seconds : null;
  }

  function codexPlusUsageSnapshot(source) {
    const bundle = Array.isArray(source) ? { events: source } : source && typeof source === "object" ? source : {};
    const events = Array.isArray(bundle.events) ? bundle.events : [];
    if (!Array.isArray(events) || !events.length) return null;
    const latest = events[events.length - 1];
    const observedAt = Date.parse(latest.t);
    const requests = codexPlusUsageTimedRequests(bundle.requests, bundle.threadId, codexPlusUsageLatestTurn(events));
    const cacheCounts = codexPlusUsageLatestCache(latest);
    const modelContextWindow = codexPlusUsageCount(latest.context_window);
    const input = codexPlusUsageCount(latest.input_tokens);
    const output = codexPlusUsageCount(latest.output_tokens);
    const contextTokens = codexPlusUsageCount(latest.total_tokens) ?? (input != null && output != null ? input + output : null);
    const outputThroughput = codexPlusUsageRate(events);
    return {
      speed: outputThroughput,
      decodeSpeed: codexPlusUsageDecodeRate(requests, bundle.threadId),
      firstTokenMs: codexPlusUsageFirstTokenMs(requests, bundle.threadId),
      callTps: codexPlusUsageCallRate(requests, bundle.threadId),
      outputThroughput,
      cache: codexPlusUsagePercent(cacheCounts?.cached, cacheCounts?.input),
      cacheCounts,
      context: codexPlusUsagePercent(contextTokens, modelContextWindow),
      contextTokens,
      get stale() {
        return Number.isFinite(observedAt) && Date.now() - observedAt > codexPlusUsageStaleMs;
      },
      modelContextWindow: modelContextWindow || 0,
    };
  }

  /**
   * 主速度位的取值：优先 decode_tps；请求日志没有样本时（直连上游、不走本地代理的 profile）
   * 退回 rollout 推算的整轮近似吞吐，不能比改版前更差地永久显示 `--`。
   * `source` 决定悬停文案用哪种口径，避免把近似吞吐标成 decode_tps。
   */
  function codexPlusUsageSpeedDisplay(snapshot) {
    const usable = (value) => value !== null && value !== undefined && Number.isFinite(Number(value));
    const round = (value) => String(Math.max(0, Math.round(Number(value))));
    if (usable(snapshot?.decodeSpeed)) return { value: round(snapshot.decodeSpeed), source: "decode" };
    if (usable(snapshot?.outputThroughput)) return { value: round(snapshot.outputThroughput), source: "throughput" };
    return { value: "--", source: "none" };
  }

  /** `snapshot` 为 null 时渲染占位符：会话已确定但还没有第一条 token 事件。 */
  function codexPlusUsageRender(snapshot) {
    const node = document.getElementById(codexPlusUsageStatusLineId);
    if (!node?.isConnected) return;
    if (!node.querySelector('[data-usage="speed"] .codex-plus-usage-value')) {
      codexPlusUsageBuild(node);
      codexPlusUsageState.lastFingerprint = "";
    }
    const text = codexPlusUsageText();
    const format = (value) => (value === null || value === undefined || Number.isNaN(value) ? "--" : value);
    const speedDisplay = codexPlusUsageSpeedDisplay(snapshot);
    const speed = speedDisplay.value;
    // 悬停提示共用速度栏的来源和读数。
    const speedFromThroughput = speedDisplay.source === "throughput";
    const speedTitle = speedFromThroughput ? text.throughputTitle(speed) : text.speedTitle(format(speed));
    const firstToken = snapshot?.firstTokenMs == null
      ? "--"
      : `${(Math.max(0, snapshot.firstTokenMs) / 1000).toFixed(1)}s`;
    const callTps = snapshot?.callTps == null
      ? null
      : String(Math.max(0, Math.round(snapshot.callTps)));
    const outputThroughput = snapshot?.outputThroughput == null
      ? null
      : String(Math.max(0, Math.round(snapshot.outputThroughput)));
    const cache = snapshot?.cache == null ? "—" : `${snapshot.cache.toFixed(1)}%`;
    const context = snapshot?.context == null ? "—" : `${snapshot.context.toFixed(1)}%`;
    const stale = snapshot?.stale === true;
    const contextWindow = snapshot?.modelContextWindow || 0;
    const formatCounts = (used, limit) => `${codexPlusUsageFormatNumber(used)} / ${codexPlusUsageFormatNumber(limit)}`;
    const cacheCounts = snapshot?.cacheCounts ? formatCounts(snapshot.cacheCounts.cached, snapshot.cacheCounts.input) : "";
    const contextCounts = snapshot?.contextTokens != null && contextWindow > 0 ? formatCounts(snapshot.contextTokens, contextWindow) : "";
    // 指纹一样就不写 DOM：每秒一次无意义赋值会让 Codex 的 MutationObserver 空转。
    const fingerprint = [text.aria, speed, speedDisplay.source, firstToken, callTps, outputThroughput, cache, context, stale, cacheCounts, contextCounts].join("|");
    if (fingerprint === codexPlusUsageState.lastFingerprint) return;
    codexPlusUsageState.lastFingerprint = fingerprint;

    for (const [part, value] of [
      ["speed", text.speed(speed, speedDisplay.source)], ["ttft", text.ttft(firstToken === "--" ? "—" : firstToken)],
      ["cache", text.cache(cache)], ["context", text.context(context)],
    ]) {
      const label = node.querySelector(`[data-usage="${part}"] .codex-plus-usage-value`);
      if (label.textContent !== value) label.textContent = value;
    }
    const ring = node.querySelector('[data-usage="context"] circle:last-child');
    if (ring) {
      const filled = snapshot?.context == null ? 0 : Math.min(1, snapshot.context / 100) * codexPlusUsageRingCircumference;
      ring.setAttribute("stroke-dasharray", `${filled.toFixed(2)} ${codexPlusUsageRingCircumference}`);
    }
    node.dataset.stale = String(stale);
    node.setAttribute("title", [
      speedDisplay.source === "none" ? "" : speedTitle,
      firstToken === "--" ? "" : text.ttftTitle(firstToken.replace(/s$/, "")),
      callTps == null ? "" : text.callTitle(format(callTps)),
      outputThroughput == null || speedFromThroughput ? "" : text.throughputTitle(format(outputThroughput)),
      text.cacheTitle(cache, cacheCounts),
      text.contextTitle(context, contextCounts),
    ].filter(Boolean).join(" · "));
    node.setAttribute("aria-label", `${text.aria}${text.separator}${[text.speed(speed, speedDisplay.source), text.ttft(firstToken), text.cache(cache), text.context(context)].join(text.comma)}`);
  }

  /** 把 token 角标放到本轮最后一个已完成 assistant 动作栏，和原生时间提示同一行。 */
  function codexPlusUsageRenderTurnUsage(threadId) {
    if (!threadId) return;
    if (codexPlusUsageState.observer && !codexPlusUsageState.badgesDirty
      && codexPlusUsageState.paintedThread === threadId) return;
    const scope = document.querySelector?.('[data-app-shell-active-page="true"]') || document;
    const mounted = scope.querySelector?.('[data-composer-placement="thread"] [data-above-composer-conversation-id]')
      ?.getAttribute?.("data-above-composer-conversation-id");
    if (mounted && mounted.replace(/^local:/, "") !== threadId) return;
    codexPlusUsageState.paintedThread = threadId;
    codexPlusUsageState.badgesDirty = false;
    const bundle = codexPlusUsageState.turnUsage.get(threadId);
    const byTurn = bundle?.byTurn instanceof Map ? bundle.byTurn : new Map();
    const rows = [];
    const latestByTurn = new Map();
    for (const row of scope.querySelectorAll(".turn-action-controls")) {
      const time = row.querySelector("[data-assistant-message-sent-time]");
      if (!time && !row.closest("[data-local-conversation-final-assistant]")) continue;
      const turnId = row.closest("[data-content-search-turn-key]")
        ?.getAttribute("data-content-search-turn-key")
        || row.closest("[data-response-update-turn]")
          ?.getAttribute("data-response-update-turn")
        || "";
      rows.push({ row, time, turnId });
      if (turnId) latestByTurn.set(turnId, row);
    }
    const text = codexPlusUsageText();
    for (const { row, time, turnId } of rows) {
      const isLatestRow = turnId ? latestByTurn.get(turnId) === row : false;
      const usage = isLatestRow ? byTurn.get(turnId)?.usage : null;
      const badges = [...row.querySelectorAll("[data-codex-plus-turn-usage]")];
      if (!usage) {
        badges.forEach((badge) => badge.remove());
        continue;
      }
      let badge = badges.shift() || null;
      badges.forEach((extra) => extra.remove());
      if (!badge) {
        badge = document.createElement("span");
        badge.dataset.codexPlusExt = codexPlusUsageOwner;
        badge.dataset.codexPlusTurnUsage = turnId;
        badge.setAttribute("role", "note");
      }
      if (badge.parentElement !== row || badge.nextElementSibling !== time) {
        row.insertBefore(badge, time || null);
      }
      const total = text.turnUsage(codexPlusUsageFormatNumber(usage.total));
      if (badge.textContent !== total) badge.textContent = total;
      if (badge.getAttribute("aria-label") !== total) badge.setAttribute("aria-label", total);
      const title = text.turnUsageTitle(usage);
      if (badge.getAttribute("title") !== title) badge.setAttribute("title", title);
    }
  }

  function codexPlusUsageTurnUsageCurrent(threadId) {
    const bundle = codexPlusUsageState.turnUsage.get(threadId);
    return bundle && Date.now() - Number(bundle.loadedAt || 0) < codexPlusUsageTurnUsageCacheMs
      ? bundle
      : null;
  }

  function codexPlusUsageRememberTurnUsage(threadId, bundle) {
    if (threadId === codexPlusUsageState.threadId) codexPlusUsageState.badgesDirty = true;
    codexPlusUsageState.turnUsage.delete(threadId);
    codexPlusUsageState.turnUsage.set(threadId, bundle);
    if (codexPlusUsageState.turnUsage.size > 32) {
      codexPlusUsageState.turnUsage.delete(codexPlusUsageState.turnUsage.keys().next().value);
    }
  }

  /** 用尾部事件补齐或覆盖当前轮，不整读 rollout，也不延长完整历史的缓存期限。 */
  function codexPlusUsageMergeLiveTurnUsage(threadId, events) {
    const id = codexPlusUsageValidThreadId(threadId);
    if (!id) return null;
    const current = codexPlusUsageState.turnUsage.get(id);
    let byTurn = null;
    for (const [turnId, value] of codexPlusUsageLiveTurnUsage(events)) {
      const prior = current?.byTurn.get(turnId);
      if (Number.isFinite(prior?.observedAt) && (!Number.isFinite(value.observedAt) || prior.observedAt > value.observedAt)) continue;
      if (prior && Object.is(prior.observedAt, value.observedAt)
          && Object.keys(value.usage).every((key) => value.usage[key] === prior.usage[key])) continue;
      byTurn ??= new Map(current?.byTurn);
      byTurn.set(turnId, value);
    }
    if (!byTurn) return current || null;
    const bundle = {
      byTurn,
      loadedAt: Number(current?.loadedAt || 0),
      liveUpdatedAt: Date.now(),
      failed: false,
    };
    codexPlusUsageRememberTurnUsage(id, bundle);
    if (codexPlusUsageState.threadId === id && !document.hidden) codexPlusUsageRenderTurnUsage(id);
    return bundle;
  }

  /** 轮次完成时只补一次轻量尾部；秒级轮询本身也会增量更新同一份角标缓存。 */
  function codexPlusUsageRefreshLiveTurnUsage(threadId) {
    const id = codexPlusUsageValidThreadId(threadId);
    if (!id || !codexPlusUsageState.running) return Promise.resolve(null);
    const pending = codexPlusUsageState.turnUsageLiveInFlight.get(id);
    if (pending) return pending;
    const generation = codexPlusUsageState.generation;
    const task = (async () => {
      try {
        const result = await codexPlusUsageHost.call("/thread-usage-live", { session_id: id });
        if (!codexPlusUsageState.running || generation !== codexPlusUsageState.generation
          || result?.status !== "ok" || !Array.isArray(result.events)) {
          return null;
        }
        return codexPlusUsageMergeLiveTurnUsage(id, result.events);
      } catch {
        // 常规轮询会继续补数；完成事件上的尾读失败不单独刷诊断日志。
        return null;
      }
    })().finally(() => {
      if (codexPlusUsageState.turnUsageLiveInFlight.get(id) === task) codexPlusUsageState.turnUsageLiveInFlight.delete(id);
    });
    codexPlusUsageState.turnUsageLiveInFlight.set(id, task);
    return task;
  }

  /**
   * 完整历史只在进入会话或缓存缺失时取。并发请求按 thread id 去重；
   * 新完成的轮次由 `codexPlusUsageMergeLiveTurnUsage` 从轻量尾部增量补齐。
   */
  function codexPlusUsageRefreshTurnUsage(threadId) {
    const id = codexPlusUsageValidThreadId(threadId);
    if (!id || !codexPlusUsageState.running) return Promise.resolve(null);
    const cached = codexPlusUsageState.turnUsage.get(id);
    if (cached && Date.now() - Number(cached.loadedAt || 0) < codexPlusUsageTurnUsageCacheMs) {
      if (codexPlusUsageState.threadId === id) codexPlusUsageRenderTurnUsage(id);
      return Promise.resolve(cached);
    }
    const pending = codexPlusUsageState.turnUsageInFlight.get(id);
    if (pending) return pending;
    // 连续切换只保留最后一个等待中的前台会话，给实时用量留出处理能力。
    if (codexPlusUsageState.turnUsageInFlight.size >= 2) {
      if (codexPlusUsageState.threadId === id) codexPlusUsageState.waitingHistory = id;
      return Promise.resolve(null);
    }
    const generation = codexPlusUsageState.generation;
    const current = () => codexPlusUsageState.running && generation === codexPlusUsageState.generation;
    const rememberFailure = () => {
      // 发请求后可能刚收到实时用量，失败时仍保留这份数据。
      if (codexPlusUsageState.turnUsage.has(id)) return;
      codexPlusUsageRememberTurnUsage(id, {
        byTurn: new Map(),
        loadedAt: Date.now(),
        failed: true,
      });
    };
    const task = (async () => {
      try {
        const result = await codexPlusUsageHost.call("/thread-usage-history", { session_id: id, finalPerTurn: true });
        if (!current()) return null;
        if (result?.status !== "ok" || !Array.isArray(result.history)) {
          const status = String(result?.status || "invalid").slice(0, 32);
          codexPlusUsageDiagnoseOnce("usage_statusline_turn_usage_unavailable", status, {
            status,
            message: String(result?.message || "").slice(0, 200),
          });
          rememberFailure();
          return null;
        }
        const latest = codexPlusUsageState.turnUsage.get(id);
        const bundle = {
          ...latest,
          byTurn: codexPlusUsageFinalTurnUsage(result.history, latest?.byTurn),
          loadedAt: Date.now(),
          failed: false,
        };
        codexPlusUsageRememberTurnUsage(id, bundle);
        if (codexPlusUsageState.threadId === id && !globalThis.document?.hidden) codexPlusUsageRenderTurnUsage(id);
        return bundle;
      } catch (error) {
        if (current()) {
          codexPlusUsageHost.diagnose("usage_statusline_turn_usage_failed", {
            errorName: error?.name || "",
            errorMessage: error?.message || String(error),
          });
          rememberFailure();
        }
        return null;
      }
    })().finally(() => {
      if (codexPlusUsageState.turnUsageInFlight.get(id) !== task) return;
      codexPlusUsageState.turnUsageInFlight.delete(id);
      const next = codexPlusUsageState.waitingHistory;
      codexPlusUsageState.waitingHistory = "";
      if (next && next === codexPlusUsageState.threadId && !globalThis.document?.hidden) {
        void codexPlusUsageRefreshTurnUsage(next);
      }
    });
    codexPlusUsageState.turnUsageInFlight.set(id, task);
    return task;
  }

  function codexPlusUsageSchedule(delay) {
    if (!codexPlusUsageState.running || document.hidden) return;
    if (codexPlusUsageState.pollJob) {
      codexPlusUsageState.pollJob.schedule(delay);
      return;
    }
    clearTimeout(codexPlusUsageState.timer);
    codexPlusUsageState.timer = window.setTimeout(codexPlusUsageTick, delay);
  }

  /** 开关就是拓展本身：拓展启用（装上）时显示，停用 / 卸下时撤掉。 */
  function codexPlusUsageEnabled() {
    return codexPlusUsageState.running;
  }

  /** 挂载与取数分开：切换时先恢复栏位，网络请求只更新数值。 */
  function codexPlusUsageSyncPlacement(renderTurnUsage = true) {
    if (document.hidden) return null;
    const enabled = codexPlusUsageEnabled();
    const found = enabled ? codexPlusUsageComposerCard() : null;
    const card = found?.card || null;
    const thread = codexPlusUsageResolveThread(card);
    if (enabled) codexPlusUsageReportPlacement(found, thread);
    const threadId = thread.id;
    if (!card || !threadId) {
      codexPlusUsageHide();
      codexPlusUsageState.threadId = "";
      return null;
    }
    const changed = codexPlusUsageState.threadId !== threadId;
    const node = codexPlusUsageEnsureNode(card);
    if (!node) return null;
    if (changed) {
      codexPlusUsageState.threadId = threadId;
      codexPlusUsageState.failures = 0;
      codexPlusUsageState.emptyRounds = 0;
      codexPlusUsageState.lastFingerprint = "";
    }
    codexPlusUsageShow(node);
    const snapshot = codexPlusUsageState.cache.get(threadId)?.snapshot ?? null;
    codexPlusUsageRender(snapshot);
    if (changed) codexPlusUsageState.badgesDirty = true;
    if (changed || renderTurnUsage) codexPlusUsageRenderTurnUsage(threadId);
    if (changed) void codexPlusUsageRefreshTurnUsage(threadId);
    return { card, threadId, changed, snapshot };
  }

  /**
   * Codex 会随滚动重建消息节点。这里只同步轻量 DOM 并复用历史缓存；公开的
   * ctx.onScan 调它，不能把整份 `/thread-usage-history` 带进高频扫描。
   */
  function codexPlusUsageSyncDom() {
    if (!codexPlusUsageState.running) return null;
    const placement = codexPlusUsageSyncPlacement();
    if (placement?.changed) codexPlusUsageSchedule(0);
    if (placement && !placement.changed && !codexPlusUsageTurnUsageCurrent(placement.threadId)) {
      void codexPlusUsageRefreshTurnUsage(placement.threadId);
    }
    return placement;
  }

  /** 轮次结束后只补轻量尾部；当前会话仍以 composer / 可见 assistant 为准。 */
  function codexPlusUsageNoteTurnCompleted(threadId) {
    if (!codexPlusUsageState.running) return;
    const completed = codexPlusUsageValidThreadId(threadId);
    // 后台完成通知不需要重新测量前台输入框，也不应读取前台历史。
    if (document.hidden || (completed && codexPlusUsageState.threadId && completed !== codexPlusUsageState.threadId)) {
      const cached = codexPlusUsageState.turnUsage.get(completed || codexPlusUsageState.threadId);
      if (cached) cached.loadedAt = 0;
      return;
    }
    const current = codexPlusUsageSyncPlacement(false)?.threadId;
    if (!current) return;
    if (completed && completed !== current) return;
    void codexPlusUsageRefreshLiveTurnUsage(current);
  }

  function codexPlusUsageRemember(threadId, update) {
    const bundle = Array.isArray(update) ? { events: update } : update;
    if (!Array.isArray(bundle?.events)) return;
    const previous = codexPlusUsageState.cache.get(threadId);
    const incomingRequests = Array.isArray(bundle.requests)
      ? bundle.requests.filter((request) => String(request?.threadId || "") === threadId)
      : [];
    // 请求完成事件和 request-log 落盘不是同一时刻。临时空结果或读取失败时保留
    // 本会话最近一组可计算的速度样本，避免轮次刚结束时 TPS 跳成 `--`。
    const requests = !incomingRequests.length
      && Array.isArray(previous?.requests)
      ? previous.requests
      : incomingRequests;
    const snapshot = codexPlusUsageSnapshot({ threadId, requests, events: bundle.events });
    codexPlusUsageState.cache.delete(threadId);
    codexPlusUsageState.cache.set(threadId, { requests, snapshot, latestAt: Date.parse(bundle.events.at(-1)?.t) });
    if (codexPlusUsageState.cache.size > 32) {
      codexPlusUsageState.cache.delete(codexPlusUsageState.cache.keys().next().value);
    }
  }

  /** 只观察输入框结构和会话标识，忽略状态栏自身的写入，避免自喂循环。 */
  function codexPlusUsageObserve() {
    if (!document.body || typeof MutationObserver !== "function") return;
    // 旧版 Codex 没有前三个标记，输入框结构变化只能靠旧类名感知（issue #2753）。
    const selector = `[data-codex-composer-root], ${codexPlusUsageCardSelector}, [data-above-composer-conversation-id], ${codexPlusUsageLegacyCardSelector}`;
    const optimize = codexPlusUsageState.sidebarScrollOptimization;
    const selected = '[data-app-action-sidebar-thread-selected="true"], [data-app-action-sidebar-thread-active="true"], [aria-current="page"], [aria-current="true"]';
    const sync = () => {
      codexPlusUsageState.placementFrame = null;
      if (!codexPlusUsageState.running) return;
      const placement = codexPlusUsageSyncPlacement();
      if (placement?.changed) codexPlusUsageSchedule(0);
    };
    const badgeTargets = ".turn-action-controls, [data-assistant-message-sent-time], [data-codex-plus-turn-usage]";
    codexPlusUsageState.observer = new MutationObserver((records) => {
      if (document.hidden) {
        codexPlusUsageState.badgesDirty = true;
        return;
      }
      let relevant = false;
      for (const record of records) {
        if (relevant && codexPlusUsageState.badgesDirty) break;
        // 高频文字增量与操作栏、输入框无关，跳过沿祖先查找。
        if (record.type === "childList" && record.addedNodes.length + record.removedNodes.length === 1
            && (record.addedNodes[0] || record.removedNodes[0]).nodeType === 3) continue;
        if (record.target?.closest?.("[data-codex-plus-ext]")) continue;
        if (record.attributeName === "data-app-shell-active-page") {
          relevant = codexPlusUsageState.badgesDirty = true;
          continue;
        }
        if (record.target?.closest?.('[data-app-shell-active-page="false"]')) continue;
        if (record.type === "attributes") {
          if (optimize && record.attributeName === "data-app-action-sidebar-thread-id"
              && !record.target.matches(selected)) continue;
          if (["data-content-search-turn-key", "data-response-update-turn", "data-local-conversation-final-assistant",
            "data-assistant-message-sent-time"].includes(record.attributeName)) codexPlusUsageState.badgesDirty = true;
          relevant = true;
          continue;
        }
        for (const node of [...record.addedNodes, ...record.removedNodes]) {
          if (node.nodeType !== 1) continue;
          if (node.matches?.("[data-codex-plus-ext]")) {
            if (node.matches("[data-codex-plus-turn-usage]") && !node.isConnected) {
              relevant = codexPlusUsageState.badgesDirty = true;
            }
            continue;
          }
          if (node.matches?.(badgeTargets) || (node.childElementCount && node.querySelector?.(badgeTargets))) {
            relevant = codexPlusUsageState.badgesDirty = true;
          }
          if (!relevant && (node.matches?.(selector) || (node.childElementCount && node.querySelector?.(selector)))) relevant = true;
        }
      }
      if (!relevant || document.hidden) return;
      if (codexPlusUsageState.placementFrame !== null) return;
      if (optimize && typeof window.requestAnimationFrame === "function") {
        codexPlusUsageState.placementFrame = window.requestAnimationFrame(sync);
      } else {
        sync();
      }
    });
    codexPlusUsageState.observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        "data-app-shell-active-page", "data-content-search-turn-key", "data-response-update-turn",
        "data-local-conversation-final-assistant", "data-assistant-message-sent-time",
        "data-above-composer-conversation-id", "data-composer-placement",
        "data-app-action-sidebar-thread-selected", "data-app-action-sidebar-thread-id",
        // 旧版侧边栏用 active / aria-current 标当前行。
        "data-app-action-sidebar-thread-active", "aria-current",
      ],
    });
  }

  async function codexPlusUsageRefresh(threadId) {
    const generation = codexPlusUsageState.generation;
    const pending = codexPlusUsageState.inFlight;
    if (!codexPlusUsageState.running || pending.has(threadId)) return null;
    pending.add(threadId);
    try {
      // ctx.call 遇到 status: "failed" 会 reject，和桥接出错一样按失败计数。
      const [result, requestLog] = await Promise.all([
        codexPlusUsageHost.call("/thread-usage-live", { session_id: threadId }),
        // 先取最近 100 条再按会话筛选。旧宿主忽略 timingThreadId，仍由本地过滤。
        codexPlusUsageHost.call("/request-log/recent", { limit: 100, timingThreadId: threadId }).catch(() => null),
      ]);
      if (!codexPlusUsageState.running || generation !== codexPlusUsageState.generation) return null;
      if (result?.status !== "ok" || !Array.isArray(result.events)) {
        // 栏位照样显示占位符；诊断只记一次，失败仍走轮询退避。
        const status = String(result?.status || "invalid").slice(0, 32);
        codexPlusUsageDiagnoseOnce("usage_statusline_data_unavailable", status, {
          status,
          message: String(result?.message || "").slice(0, 200),
        });
        throw new Error(result?.message || "Usage bridge returned an invalid response");
      }
      if (codexPlusUsageState.threadId === threadId) codexPlusUsageState.failures = 0;
      const requests = requestLog?.status === "ok" && Array.isArray(requestLog.entries)
        ? requestLog.entries
        : [];
      codexPlusUsageNoteDataGaps(result.events);
      codexPlusUsageMergeLiveTurnUsage(threadId, result.events);
      return { threadId, events: result.events, requests };
    } finally {
      if (generation === codexPlusUsageState.generation) pending.delete(threadId);
    }
  }

  async function codexPlusUsageTick(active = false) {
    if (!codexPlusUsageState.running) return;
    const generation = codexPlusUsageState.generation;
    if (!codexPlusUsageEnabled()) {
      codexPlusUsageHide();
      codexPlusUsageSchedule(codexPlusUsageIdleIntervalMs);
      return;
    }
    // 恢复前台由 visibilitychange 立即定位并重新拉取。
    if (document.hidden) return;
    // 同一会话的消息角标在轮询返回后补挂，避免一次读数前后各遍历一次消息。
    const placement = codexPlusUsageSyncPlacement(false);
    if (!placement) {
      codexPlusUsageSchedule(codexPlusUsageIdleIntervalMs);
      return;
    }
    const { threadId } = placement;
    if (codexPlusUsageState.inFlight.has(threadId)) return;
    if (codexPlusUsageState.inFlight.size >= 4) {
      codexPlusUsageSchedule(250);
      return;
    }
    let update = null;
    try {
      update = await codexPlusUsageRefresh(threadId);
    } catch (error) {
      if (!codexPlusUsageState.running || generation !== codexPlusUsageState.generation) return;
      if (codexPlusUsageState.threadId === threadId) codexPlusUsageState.failures += 1;
      if (codexPlusUsageState.failures === codexPlusUsageFailureLimit) {
        codexPlusUsageHost.diagnose("usage_statusline_bridge_failed", {
          errorName: error?.name || "",
          errorMessage: error?.message || String(error),
        });
      }
    }
    if (!codexPlusUsageState.running || generation !== codexPlusUsageState.generation) return;
    if (document.hidden) return;
    codexPlusUsageRemember(threadId, update);
    if (codexPlusUsageState.threadId !== threadId) return;
    const current = codexPlusUsageSyncPlacement();
    if (!current || current.threadId !== threadId) {
      codexPlusUsageSchedule(current ? 0 : codexPlusUsageIdleIntervalMs);
      return;
    }
    const { snapshot } = current;
    if (codexPlusUsageState.failures >= codexPlusUsageFailureLimit) {
      // 保留栏位和已有读数，等桥接恢复，避免网络异常时反复闪烁。
      codexPlusUsageSchedule(30000);
      return;
    }
    if (snapshot) {
      // 速度文字的淡化阈值是两分钟，不能据此让已结束的轮次继续每秒取数。
      const scheduled = Boolean(codexPlusUsageState.pollJob);
      const latestAt = codexPlusUsageState.cache.get(threadId)?.latestAt;
      const quiet = scheduled && !active && !(Date.now() - latestAt < 15000);
      codexPlusUsageState.emptyRounds = 0;
      if (quiet) codexPlusUsageSchedule(15000);
      else codexPlusUsageSchedule(snapshot.stale && !scheduled ? codexPlusUsageIdleIntervalMs : codexPlusUsageActiveIntervalMs);
      return;
    }
    // 会话已经确定、只是还没写出 token 事件（新会话第一轮）：先显示占位符，
    // 用较慢的间隔等第一条数据，避免空转。
    codexPlusUsageState.emptyRounds += 1;
    const idle = codexPlusUsageState.pollJob && !active && codexPlusUsageState.emptyRounds > 3;
    codexPlusUsageSchedule(idle ? 15000 : codexPlusUsageWarmupIntervalMs);
  }

  /**
   * 观察与轮询随拓展装卸（main.js 的 ctx.effect）：装上时开始，停用 / 热重载时停下并摘掉状态栏与样式，
   * 没装着时什么也不跑。热重载会重新执行本文件，旧实例的状态随旧作用域丢掉。
   */
  function startCodexPlusUsageStatusLine() {
    if (codexPlusUsageState.running) return;
    codexPlusUsageState.running = true;
    codexPlusUsageInstallStyle();
    if (!codexPlusUsageState.observer) codexPlusUsageObserve();
    document.addEventListener?.("visibilitychange", codexPlusUsageVisibilityChanged);
    codexPlusUsageSyncDom();
    const scheduler = window.__codexPlusReadScheduler;
    if (scheduler) codexPlusUsageState.pollJob = scheduler.watch(codexPlusUsageTick, { initialMs: 600 });
    else codexPlusUsageSchedule(600);
  }

  /** 立即重新挂载、取一次数（插槽容器变了时由 main.js 调）。 */
  function syncCodexPlusUsageStatusLine() {
    codexPlusUsageSyncDom();
    codexPlusUsageSchedule(0);
  }

  function codexPlusUsageVisibilityChanged() {
    if (!codexPlusUsageState.running) return;
    if (!document.hidden) {
      syncCodexPlusUsageStatusLine();
      return;
    }
    if (codexPlusUsageState.placementFrame !== null) {
      window.cancelAnimationFrame(codexPlusUsageState.placementFrame);
      codexPlusUsageState.placementFrame = null;
    }
    clearTimeout(codexPlusUsageState.timer);
    codexPlusUsageState.timer = 0;
  }

  function stopCodexPlusUsageStatusLine() {
    codexPlusUsageState.running = false;
    document.removeEventListener?.("visibilitychange", codexPlusUsageVisibilityChanged);
    codexPlusUsageState.generation += 1;
    codexPlusUsageState.pollJob?.stop();
    codexPlusUsageState.pollJob = null;
    clearTimeout(codexPlusUsageState.timer);
    codexPlusUsageState.timer = 0;
    codexPlusUsageState.observer?.disconnect();
    codexPlusUsageState.observer = null;
    if (codexPlusUsageState.placementFrame !== null) {
      window.cancelAnimationFrame(codexPlusUsageState.placementFrame);
      codexPlusUsageState.placementFrame = null;
    }
    codexPlusUsageState.badgesDirty = true;
    codexPlusUsageState.paintedThread = "";
    codexPlusUsageState.waitingHistory = "";
    codexPlusUsageState.threadId = "";
    codexPlusUsageState.inFlight.clear();
    // 把节点整个摘掉：留一个隐藏节点等于每次重载多挂一个。
    document.getElementById(codexPlusUsageStatusLineId)?.remove();
    codexPlusUsageState.lastFingerprint = "";
    codexPlusUsageState.cache.clear();
    codexPlusUsageState.turnUsage.clear();
    codexPlusUsageState.turnUsageInFlight.clear();
    codexPlusUsageState.turnUsageLiveInFlight.clear();
    document.querySelectorAll("[data-codex-plus-turn-usage]").forEach((node) => node.remove());
    document.getElementById(codexPlusUsageStyleId)?.remove();
  }
