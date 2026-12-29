  /**
   * 输入框上方的请求状态条：直接显示当前代理请求走到了哪一步。
   *
   * 状态由代理侧 `/proxy-status` 路由提供（POST），阶段包括：
   *   requesting（正在请求）、waiting（等待上游返回）、
   *   retrying（「请求避震」退避中，正在重试 ×N）、generating（正在生成，可带输出 token 估算）。
   *
   * 节点放进公开插槽 composer.above 给的容器（输入框上方）；没有插槽容器时挂在输入框之前，
   * 空闲时 display:none，不占位；带 data-codex-plus-ext 让扫描调度器排除自喂循环。
   * 本会话的请求结束后先只隐去内容、保留占位几秒，期间又有请求就原地接着显示：一轮里工具调用之间
   * 常有一两秒没有请求，立刻收起会让输入框高度反复变、对话区跟着上下跳（#3236）。
   *
   * 这是官方拓展包「请求状态条」的引擎：只用公开接口，后端调用由 main.js 经 codexPlusProxyStatusHost 传进来（ctx.call）。
   */
  const codexPlusProxyStatusOwner = "proxy-request-status";
  /** main.js 在拓展装上时填好：调清单里声明的 /proxy-status。 */
  const codexPlusProxyStatusHost = {
    call: () => Promise.reject(new Error("请求状态条还没装上")),
  };

  const codexPlusProxyStatusId = "codex-plus-proxy-request-status";
  const codexPlusProxyStatusStyleId = "codex-plus-proxy-request-status-style";
  const codexPlusProxyStatusPollMs = 1200;
  const codexPlusProxyStatusTickMs = 500;
  /** 本会话的请求结束后保留占位多久：盖住工具调用之间的空档（轮询本身就有 1.2 秒的粒度）。 */
  const codexPlusProxyStatusIdleHoldMs = 4000;

  const codexPlusProxyStatusState = {
    /** 拓展装着时为 true：轮询只在这期间跑。 */
    running: false,
    pollTimer: 0,
    pollJob: null,
    tickTimer: 0,
    identityObserver: null,
    clock: null,
    lastFingerprint: "",
    requests: [],
    nowMs: Date.now(),
    inFlight: false,
    failures: 0,
    /** composer.above 插槽给的容器（每个输入框一个），由 main.js 增删。 */
    slotHosts: new Set(),
    /** 状态条上一次显示的是哪个会话的请求、显示在什么时候（nowMs）：只对同一会话保留占位。 */
    shownThreadId: "",
    lastShownAtMs: 0,
  };

  function codexPlusProxyStatusVisibleElement(element) {
    if (!element?.isConnected) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function codexPlusProxyStatusComposerCard(scope) {
    const cards = scope.querySelectorAll("[data-composer-surface-variant]");
    let fallback = null;
    for (const card of cards) {
      if (card.closest('[data-app-shell-active-page="false"], [data-codex-plus-ext]') || !codexPlusProxyStatusVisibleElement(card)) continue;
      fallback = card;
      if (card.querySelector('.ProseMirror[contenteditable="true"], textarea:not(:disabled):not([readonly]), [role="textbox"][contenteditable="true"]')) {
        return card;
      }
    }
    return fallback;
  }

  /** 当前输入框所属会话 id，用于只显示本会话的请求。 */
  function codexPlusProxyStatusThreadId(card) {
    const composerRoot = card?.closest("[data-codex-composer-root]");
    const placement = composerRoot?.getAttribute("data-composer-placement");
    // 首页/新会话的输入框也是 composer，但没有会话归属；必须返回空让状态条隐藏，
    // 不能退化成“显示所有运行中的请求”，否则别的会话的请求会串到这里。
    if (placement && placement !== "thread") return "";
    const fromComposer = composerRoot
      ?.querySelector("[data-above-composer-conversation-id]")
      ?.getAttribute("data-above-composer-conversation-id");
    const fromSidebar = !fromComposer && placement === "thread"
      ? document
        .querySelector('[data-app-action-sidebar-thread-selected="true"][data-app-action-sidebar-thread-id]')
        ?.getAttribute("data-app-action-sidebar-thread-id")
      : null;
    return String(fromComposer || fromSidebar || "").replace(/^local:/, "").trim();
  }

  function codexPlusProxyStatusNormalizeThreadId(value) {
    return String(value || "").replace(/^local:/, "").trim();
  }

  function codexPlusProxyStatusMask(value) {
    const mask = (name) => {
      const chars = Array.from(name);
      return chars.length > 4 ? chars.slice(0, 2).join("") + "****" + chars.slice(-2).join("") : chars[0] + "****";
    };
    // 错误提示里也可能引用上一次尝试的账号，保留引号和后面的失败原因。
    return value.replace(/([^\s/@·<>「」,，:：()]+)@[^\s/@·<>「」,，:：()]+/gu, (_, local) => mask(local))
      .replace(/((?:ChatGPT|Copilot|SuperGrok|GitHub Copilot)[^·/「」\n]*·\s*)([^/·「」,，:：\n]+)/gu,
        (_, prefix, name) => prefix + (name.includes("****") ? name : mask(name)));
  }

  function codexPlusProxyStatusRoute(request) {
    const relay = String(request.relayName || "").trim();
    const model = String(request.model || "").trim();
    const bare = relay && model.startsWith(relay + "/") ? model.slice(relay.length + 1) : model;
    const name = relay === "Codex++ 本地服务" ? "" : codexPlusProxyStatusMask(relay);
    const tag = /^[a-f\d]{6}$/i.test(request.accountTag || "") ? "#" + request.accountTag : "";
    return [[name, tag].filter(Boolean).join(" "), codexPlusProxyStatusMask(bare)].filter(Boolean);
  }

  function codexPlusProxyStatusText() {
    const language = (document.documentElement?.lang || navigator.language || "").toLowerCase();
    const zh = language.startsWith("zh");
    return zh
      ? {
          requesting: "正在请求",
          waiting: "等待上游返回",
          retrying: (count) => `正在重试 ×${count}`,
          generating: "正在生成",
          attempt: (count) => `第 ${count} 次`,
          fallback: "请求进行中",
          lastError: "上次",
          aria: "请求状态",
        }
      : {
          requesting: "Requesting",
          waiting: "Waiting for upstream",
          retrying: (count) => `Retrying ×${count}`,
          generating: "Generating",
          attempt: (count) => `attempt ${count}`,
          fallback: "Request in progress",
          lastError: "Last",
          aria: "Request status",
        };
  }

  function codexPlusProxyStatusInstallStyle() {
    if (document.getElementById(codexPlusProxyStatusStyleId)) return;
    const style = document.createElement("style");
    style.id = codexPlusProxyStatusStyleId;
    style.dataset.codexPlusExt = codexPlusProxyStatusOwner;
    style.textContent = `
      #${codexPlusProxyStatusId}{display:flex;align-items:center;justify-content:flex-end;flex-wrap:nowrap;gap:8px;box-sizing:border-box;width:100%;height:17px;margin:0 0 6px;padding:0 12px;overflow:hidden;font-size:12px;line-height:17px;color:var(--color-token-text-secondary,rgba(205,205,215,.95));color:color-mix(in srgb,var(--color-token-text-primary,#dfdfdf) 82%,transparent);user-select:none;cursor:default}
      #${codexPlusProxyStatusId}[data-hidden="true"]{display:none}
      #${codexPlusProxyStatusId}[data-idle="true"]{visibility:hidden}
      #${codexPlusProxyStatusId} .codex-plus-proxy-dot{width:7px;height:7px;border-radius:50%;flex:0 0 auto;background:#f59e0b;will-change:opacity;animation:codex-plus-proxy-pulse 1.4s ease-out infinite}
      #${codexPlusProxyStatusId}[data-phase="retrying"] .codex-plus-proxy-dot{background:#f97316}
      #${codexPlusProxyStatusId}[data-phase="generating"] .codex-plus-proxy-dot{background:#22c55e}
      #${codexPlusProxyStatusId}[data-phase="waiting"] .codex-plus-proxy-dot{background:#60a5fa}
      #${codexPlusProxyStatusId} .codex-plus-proxy-phase{flex:0 0 auto;font-weight:500;white-space:nowrap}
      #${codexPlusProxyStatusId} .codex-plus-proxy-meta{min-width:0;overflow:hidden;text-overflow:ellipsis;opacity:.65;white-space:nowrap;font-variant-numeric:tabular-nums}
      #${codexPlusProxyStatusId} .codex-plus-proxy-error{flex:0 1 auto;max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#f87171;opacity:.85}
      #${codexPlusProxyStatusId} [hidden]{display:none}
      @keyframes codex-plus-proxy-pulse{0%,100%{opacity:.5}50%{opacity:1}}
    `;
    document.head?.appendChild(style);
  }

  function codexPlusProxyStatusEnsureNode(card) {
    // 挂在 composer root 之前，而不是输入卡片之前：切会话时卡片会被 React
    // 放进只包住输入框的 relative 容器里，插在卡片前会跑到输入框内部。
    const anchor = card?.closest("[data-codex-composer-root]") || card;
    if (!anchor?.parentElement) return null;
    // main.js 经公开的 composer.above 插槽登记了容器：放进紧挨着这个输入框的那个。
    const slotHost = [...codexPlusProxyStatusState.slotHosts]
      .find((container) => container.isConnected && container.closest("[data-codex-plus-ui-slot]")?.nextElementSibling === anchor);
    let node = document.getElementById(codexPlusProxyStatusId);
    if (!node) {
      node = document.createElement("div");
      node.id = codexPlusProxyStatusId;
      node.setAttribute("data-codex-plus-ext", codexPlusProxyStatusOwner);
      node.setAttribute("role", "status");
      for (const part of ["dot", "phase", "meta", "error"]) {
        const child = document.createElement("span");
        child.className = `codex-plus-proxy-${part}`;
        child.appendChild(document.createTextNode(""));
        node.appendChild(child);
      }
      codexPlusProxyStatusState.lastFingerprint = "";
    }
    if (slotHost) {
      if (node.parentElement !== slotHost) slotHost.appendChild(node);
    } else if (!node.isConnected || node.nextElementSibling !== anchor) {
      anchor.insertAdjacentElement("beforebegin", node);
      codexPlusProxyStatusState.lastFingerprint = "";
    }
    return node;
  }

  function codexPlusProxyStatusHide() {
    const node = document.getElementById(codexPlusProxyStatusId);
    if (node && node.dataset.hidden !== "true") node.dataset.hidden = "true";
    if (node && node.dataset.idle) delete node.dataset.idle;
    codexPlusProxyStatusState.lastFingerprint = "";
    codexPlusProxyStatusState.shownThreadId = "";
    codexPlusProxyStatusState.clock = null;
    codexPlusProxyStatusStopTick();
  }

  /**
   * 这会儿没有要显示的请求：刚才还在显示（同一会话、保留期内）就只隐去内容、留着占位，
   * 下一次请求很快接上时输入框高度不变；过了保留期仍没有请求再收起（#3236）。
   * 判断只用记下的状态，不找输入框、不读布局（#2883 跟进）。
   */
  function codexPlusProxyStatusIdle(threadId) {
    const state = codexPlusProxyStatusState;
    const node = document.getElementById(codexPlusProxyStatusId);
    const holding = node?.isConnected
      && node.dataset.hidden === "false"
      && state.shownThreadId
      && (threadId === undefined || threadId === state.shownThreadId)
      && state.nowMs - state.lastShownAtMs < codexPlusProxyStatusIdleHoldMs;
    if (!holding) {
      codexPlusProxyStatusHide();
      return;
    }
    if (node.dataset.idle !== "true") node.dataset.idle = "true";
    state.clock = null;
  }

  function codexPlusProxyStatusFormatDuration(ms) {
    const totalSeconds = Math.max(0, Math.floor(ms / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return minutes > 0 ? `${minutes}m${String(seconds).padStart(2, "0")}s` : `${seconds}s`;
  }

  function codexPlusProxyStatusStopTick() {
    const state = codexPlusProxyStatusState;
    if (!state.tickTimer) return;
    window.clearInterval(state.tickTimer);
    state.tickTimer = 0;
  }

  function codexPlusProxyStatusTick() {
    const state = codexPlusProxyStatusState;
    if (!state.running || document.hidden) return;
    state.nowMs = Date.now();
    if (!state.requests.length) return codexPlusProxyStatusIdle();
    // 只改正在显示的秒数。重新获取当前挂载点，切换会话、原生重建或旧布局都走完整校验。
    const node = document.getElementById(codexPlusProxyStatusId);
    const anchor = (node?.closest("[data-codex-plus-ui-slot]") || node)?.nextElementSibling;
    if (!state.clock || !node?.isConnected || node.dataset.hidden !== "false" || node.dataset.idle ||
        !anchor?.matches('[data-codex-composer-root][data-composer-placement="thread"]') ||
        !anchor.closest('[data-app-shell-active-page="true"]') ||
        codexPlusProxyStatusThreadId(anchor) !== state.shownThreadId) {
      return codexPlusProxyStatusRender();
    }
    state.lastShownAtMs = state.nowMs;
    const clock = state.clock;
    const value = codexPlusProxyStatusFormatDuration(state.nowMs - clock.start);
    if (value === clock.parts[clock.index]) return;
    const label = node.querySelector(".codex-plus-proxy-meta")?.firstChild;
    if (!label) return codexPlusProxyStatusRender();
    clock.parts[clock.index] = value;
    label.data = clock.parts.join(" · ");
    state.lastFingerprint = "";
  }

  function codexPlusProxyStatusRender() {
    if (document.hidden || !codexPlusProxyStatusState.running) return;
    // 没有任何进行中的请求（绝大多数时间）：先返回，不去找输入框。找输入框要对每张卡片读一次布局，
    // 原先空闲时也每 500ms 读一轮（#2883 跟进：实测约 2.9 次/秒的强制布局全来自这里）。
    // 这里不知道当前是哪个会话：要不要保留占位只看上一次显示的那个（#3236）。
    if (!codexPlusProxyStatusState.requests.length) {
      codexPlusProxyStatusIdle();
      return;
    }
    const activePage = document.querySelector('[data-app-shell-active-page="true"]');
    const markers = activePage?.querySelectorAll("[data-above-composer-conversation-id]");
    // 单一原生会话可以先按身份排除其他并行请求，避免读取输入框几何。
    if (markers?.length === 1) {
      const activeId = codexPlusProxyStatusNormalizeThreadId(markers[0].getAttribute("data-above-composer-conversation-id"));
      if (activeId && !codexPlusProxyStatusState.requests.some(
        (item) => codexPlusProxyStatusNormalizeThreadId(item?.threadId) === activeId,
      )) {
        codexPlusProxyStatusHide();
        return;
      }
    }
    const card = codexPlusProxyStatusComposerCard(activePage || document);
    const threadId = card ? codexPlusProxyStatusThreadId(card) : "";
    // 首页/新会话没有当前会话 id：不能把“没有会话”当成“不过滤”，
    // 否则会把别的会话里正在运行的请求显示到首页（串会话）。
    // 保留占位时只隐去内容、不显示任何请求，所以一时找不到输入框或会话 id 也不会串会话。
    if (!card || !threadId) {
      codexPlusProxyStatusIdle();
      return;
    }
    const visibleRequests = codexPlusProxyStatusState.requests.filter(
      (item) => codexPlusProxyStatusNormalizeThreadId(item?.threadId) === threadId,
    );
    const request = visibleRequests[0];
    if (!request) {
      // 切到了别的会话就立刻收起：占位只留给刚才那个会话的下一次请求。
      codexPlusProxyStatusIdle(threadId);
      return;
    }
    const node = codexPlusProxyStatusEnsureNode(card);
    if (!node) return;
    codexPlusProxyStatusState.shownThreadId = threadId;
    codexPlusProxyStatusState.lastShownAtMs = codexPlusProxyStatusState.nowMs;
    if ((codexPlusProxyStatusState.pollJob || codexPlusProxyStatusState.pollTimer) && !codexPlusProxyStatusState.tickTimer) {
      codexPlusProxyStatusState.tickTimer = window.setInterval(codexPlusProxyStatusTick, codexPlusProxyStatusTickMs);
    }
    const text = codexPlusProxyStatusText();
    const phase = String(request.phase || "");
    // 「请求避震」退避重试的次数（默认关闭，开着才会大于 0）。换了聚合成员、或改写请求后重发
    // （#2777 / #2917）时 attempts 也会大于 1，但不算重试。
    const retries = Number(request.autoRetries) || 0;
    const attempts = Number(request.attempts) || 0;
    let label = text.fallback;
    if (phase === "requesting") label = text.requesting;
    else if (phase === "waiting") label = text.waiting;
    else if (phase === "retrying") label = text.retrying(Math.max(1, retries));
    else if (phase === "generating") label = text.generating;
    else if (retries > 0) label = text.retrying(retries);

    const attemptDetails = Array.isArray(request.attemptDetails) ? request.attemptDetails : [];
    const lastAttempt = attemptDetails.length ? attemptDetails[attemptDetails.length - 1] : null;
    const lastErrorCode = codexPlusProxyStatusMask(String(lastAttempt?.code || "").trim());
    const lastErrorMessage = codexPlusProxyStatusMask(String(lastAttempt?.message || "").trim());
    const lastError = lastErrorCode || lastErrorMessage.slice(0, 80);

    const meta = codexPlusProxyStatusRoute(request);
    const startedAtMs = Number(request.startedAtMs) || 0;
    codexPlusProxyStatusState.clock = startedAtMs > 0 ? { start: startedAtMs, index: meta.length, parts: meta } : null;
    if (startedAtMs > 0) meta.push(codexPlusProxyStatusFormatDuration(codexPlusProxyStatusState.nowMs - startedAtMs));
    const estimated = Number(request.estimatedOutputTokens) || 0;
    if (phase === "generating" && estimated > 0) meta.push(`~${estimated > 999 ? `${(estimated / 1000).toFixed(1)}k` : estimated} tok`);
    else if (attempts > 1) meta.push(text.attempt(attempts));
    if (visibleRequests.length > 1) meta.push(`+${visibleRequests.length - 1}`);

    const fingerprint = JSON.stringify([phase, label, meta, lastError, lastErrorMessage, text.lastError, text.aria]);
    if (fingerprint === codexPlusProxyStatusState.lastFingerprint && node.dataset.hidden === "false" && !node.dataset.idle && node.isConnected) return;
    codexPlusProxyStatusState.lastFingerprint = fingerprint;
    if (node.dataset.idle) delete node.dataset.idle;
    if (node.dataset.hidden !== "false") node.dataset.hidden = "false";
    if (node.dataset.phase !== (phase || "requesting")) node.dataset.phase = phase || "requesting";
    if (node.getAttribute("aria-label") !== text.aria) node.setAttribute("aria-label", text.aria);
    // 更新已有文本，避免每秒重建节点触发祖先 :has() 的整片样式失效。
    for (const [part, value] of [
      ["phase", label],
      ["meta", meta.join(" · ")],
      ["error", lastError ? `${text.lastError} ${lastError}` : ""],
    ]) {
      const child = node.querySelector(`.codex-plus-proxy-${part}`);
      if (child.firstChild.data !== value) child.firstChild.data = value;
      if (child.hidden !== !value) child.hidden = !value;
    }
    const errorNode = node.querySelector(".codex-plus-proxy-error");
    const errorTitle = lastError ? lastErrorMessage || lastErrorCode : "";
    if (errorNode.title !== errorTitle) errorNode.title = errorTitle;
  }

  /**
   * 问一次 Codex++：返回最近的代理请求，出错或超时时 reject。
   * 桥接挂死时请求的 Promise 可能永远不 settle；ctx.call 的超时让 inFlight 不会永久为 true（否则状态条从此不再刷新）。
   */
  async function codexPlusProxyStatusFetch() {
    const result = await codexPlusProxyStatusHost.call("/proxy-status", {}, { timeout: 2500 });
    if (result?.status !== "ok" || !Array.isArray(result.requests)) throw new Error(String(result?.message || "proxy-status 返回无效"));
    return result.requests;
  }

  async function codexPlusProxyStatusRefresh() {
    if (!codexPlusProxyStatusState.running || codexPlusProxyStatusState.inFlight) return;
    if (document.hidden) return;
    codexPlusProxyStatusState.inFlight = true;
    try {
      const requests = await codexPlusProxyStatusFetch();
      if (!codexPlusProxyStatusState.running) return;
      codexPlusProxyStatusState.requests = requests;
      codexPlusProxyStatusState.failures = 0;
    } catch {
      // 超时或失败沿用上一次的结果；桥接自己的看门狗负责判定失效与重注入。
      codexPlusProxyStatusState.failures += 1;
    } finally {
      codexPlusProxyStatusState.inFlight = false;
    }
    if (codexPlusProxyStatusState.running) {
      codexPlusProxyStatusState.nowMs = Date.now();
      codexPlusProxyStatusRender();
    }
  }

  function syncCodexPlusProxyStatusTimers() {
    if (!codexPlusProxyStatusState.running || document.hidden) {
      window.clearInterval(codexPlusProxyStatusState.pollTimer);
      codexPlusProxyStatusStopTick();
      codexPlusProxyStatusState.pollTimer = 0;
      codexPlusProxyStatusState.identityObserver?.disconnect();
      codexPlusProxyStatusState.identityObserver = null;
      return;
    }
    if (codexPlusProxyStatusState.pollTimer || codexPlusProxyStatusState.identityObserver) return;
    codexPlusProxyStatusState.nowMs = Date.now();
    if (!codexPlusProxyStatusState.pollJob) {
      codexPlusProxyStatusState.pollTimer = window.setInterval(
        () => void codexPlusProxyStatusRefresh(),
        codexPlusProxyStatusPollMs,
      );
      void codexPlusProxyStatusRefresh();
    }
    // 其他会话仍在回复时无需运行秒表，原生切页标记变化后立即重判归属。
    if (document.body && typeof MutationObserver === "function") {
      const state = codexPlusProxyStatusState;
      state.identityObserver = new MutationObserver(() => {
        if (!state.running || document.hidden || !state.requests.length) return;
        state.nowMs = Date.now();
        codexPlusProxyStatusRender();
      });
      state.identityObserver.observe(document.body, {
        subtree: true, attributes: true,
        attributeFilter: ["data-app-shell-active-page", "data-above-composer-conversation-id", "data-composer-placement"],
      });
    }
  }

  /** 轮询与倒计时随拓展装卸和窗口可见性启停。 */
  function startCodexPlusProxyStatus() {
    if (codexPlusProxyStatusState.running) return;
    codexPlusProxyStatusState.running = true;
    codexPlusProxyStatusInstallStyle();
    codexPlusProxyStatusRender();
    const state = codexPlusProxyStatusState;
    const scheduler = window.__codexPlusReadScheduler;
    if (scheduler) {
      state.pollJob = scheduler.watch(async (active) => {
        state.nowMs = Date.now();
        await codexPlusProxyStatusRefresh();
        if (state.failures) return { retryMs: Math.min(30000, 2500 * 2 ** Math.min(state.failures - 1, 4)) };
        if (active || state.requests.length) return codexPlusProxyStatusPollMs;
        return state.slotHosts.size ? 12000 : 20000;
      }, { onTurn: true });
    }
    document.addEventListener?.("visibilitychange", syncCodexPlusProxyStatusTimers);
    syncCodexPlusProxyStatusTimers();
  }

  /** 停用 / 热重载：停掉轮询，摘掉状态条与样式（留一个隐藏节点等于每次重载多挂一个）。 */
  function stopCodexPlusProxyStatus() {
    codexPlusProxyStatusState.running = false;
    codexPlusProxyStatusState.pollJob?.stop();
    codexPlusProxyStatusState.pollJob = null;
    document.removeEventListener?.("visibilitychange", syncCodexPlusProxyStatusTimers);
    syncCodexPlusProxyStatusTimers();
    codexPlusProxyStatusState.requests = [];
    codexPlusProxyStatusState.clock = null;
    codexPlusProxyStatusState.shownThreadId = "";
    document.getElementById(codexPlusProxyStatusId)?.remove();
    codexPlusProxyStatusState.lastFingerprint = "";
    document.getElementById(codexPlusProxyStatusStyleId)?.remove();
  }
