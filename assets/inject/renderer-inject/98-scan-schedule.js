  window.__codexPlusScanScheduleCleanup?.();
  clearTimeout(window.__codexSessionDeleteScanTimer);
  cancelAnimationFrame(window.__codexSessionDeleteDeferredRaf);
  window.__codexSessionDeleteScanTimer = null;
  window.__codexSessionDeleteDeferredRaf = 0;
  window.__codexSessionDeleteScanPending = false;
  window.__codexSessionDeleteDeferredPending = false;

  /**
   * 这个节点是不是 Codex++ 自己（或拓展）的 UI。
   *
   * 内置选择器写在这里；拓展通过注册中心登记的选择器走 isCodexPlusExtensionNode，
   * 那边已把选择器合并成一个串并在 Set 变化时重建缓存，所以这里每次调用只多一次
   * closest()，不会因为拓展数量增长而线性变慢。
   */
  function isExtensionUiNode(node) {
    if (!node?.closest) return false;
    if (node.closest(`[data-codex-plus-ext], .codex-delete-toast, .codex-delete-confirm-overlay, .codex-plus-modal-overlay, .${codexPlusPageClass}, #${codexPlusSidebarNavId}, #${codexPlusRailNavId}, #${codexPlusRailExtensionsId}, #${codexPlusRailProviderId}, #${codexPlusRailRemoteId}, #${codexPlusRailWeixinId}, #${codexPlusRailTasksId}, #${codexPlusRailNavId} > button, #${codexPlusRailExtensionsId} > button, #${codexPlusRailProviderId} > button, #${codexPlusRailRemoteId} > button, #${codexPlusRailWeixinId} > button, #${codexPlusRailTasksId} > button, .${codexServiceTierBadgeClass}, .${sessionShareButtonClass}, .codex-zed-remote-button, .codex-zed-remote-toast, #codex-plus-menu, #${capacityAutoRetryChipId}, #${quotaAutoContinueChipId}`)) {
      return true;
    }
    return isCodexPlusExtensionNode(node);
  }

  const scanRelevantBaseSelector = [
      selectors.sidebarThread,
      ...(typeof codexPlusIsWindowsPlatform !== "undefined" && codexPlusIsWindowsPlatform ? ['[role="dialog"] input[aria-label]', '[role="dialog"][data-codex-plus-project-form]'] : []),
      '[data-app-action-sidebar-section-heading="Chats"]',
      '[data-app-action-sidebar-section-heading="Projects"]',
      '[data-codex-archive-page-row="true"]',
      "[data-codex-archive-delete-all]",
      '[data-message-author-role]',
      '[data-testid="conversation-turn"]',
      '[data-content-search-turn-key]',
      '[data-tab-id^="sidechat:"]',
      '[class*="user-message"]',
      '[class*="UserMessage"]',
      ".composer-footer",
      "[data-codex-intelligence-trigger]",
      "[data-composer-navigation-target='reasoning']",
      "[data-ds-part='composer-toolbar']",
      "[data-composer-footer-responsive]",
      '.thread-composer-column aside',
      selectors.appHeader,
      selectors.archiveNav,
      selectors.pluginNavButton,
      'aside.app-shell-left-panel nav',
      'nav[aria-label="聊天历史记录"]',
      'nav[aria-label="Chat history"]',
      '.sidebar-navigation[style*="--sidebar-customization-row-count"]',
      '[role="menuitem"][data-sidebar-destination]',
      'nav[data-app-navigation-rail]',
      // 审批卡片出现时补上拓展的 approval 插槽。
      "[data-codex-approval-surface]",
      // Codex 设置页导航出现时补上 settings.nav 插槽。
      "[data-settings-panel-slug]",
      // 虚拟账号下「聊天 / 工作」切换、「临时聊天」按钮一出现就收起。
      ".bg-background-mode-toggle-track",
      "[data-app-shell-floating-page-actions]",
  ].join(", ");

  function scanRelevantSelector() {
    return codexPluginMarketplacePatchEnabled()
      ? `${scanRelevantBaseSelector}, ${selectors.disabledInstallButton}`
      : scanRelevantBaseSelector;
  }

  function nodeSelfOrAncestorMatchesScanRelevance(node, relevantSelector) {
    return !!node.closest?.(relevantSelector) ||
      nodeOrAncestorLooksLikeCodexUserBubble(node);
  }

  function isScanRelevantNode(node, relevantSelector) {
    if (node.nodeType !== 1) return false;
    if (isExtensionUiNode(node)) return false;
    // 输入区只跟踪根节点的挂载和移除，里面的普通控件更新无需全页扫描。
    return node.hasAttribute?.("data-codex-composer-root") || nodeSelfOrAncestorMatchesScanRelevance(node, relevantSelector) ||
      !!node.querySelector?.(`${relevantSelector}, [data-codex-composer-root]`) || nodeLooksLikeCodexUserBubble(node);
  }

  function isChatContentMutation(mutation, relevantSelector) {
    const target = mutation.target;
    if (!target?.closest?.('[data-message-author-role], [data-testid="conversation-turn"], [data-content-search-turn-key], main .prose')) return false;
    // A streamed child inherits its turn's relevance; only new scan targets need a full pass.
    const structural = `${relevantSelector}, [data-codex-composer-root]`;
    return ![...mutation.addedNodes, ...mutation.removedNodes].some((node) =>
      node.nodeType === 1 && !isExtensionUiNode(node) &&
      (node.matches?.(structural) || node.querySelector?.(structural) || nodeLooksLikeCodexUserBubble(node)));
  }

  function isVirtualizedTurnMutation({ type, target, addedNodes, removedNodes, attributeName }, scope) {
    const turn = "[data-measured-turn], [data-virtualized-turn], [data-turn-key]";
    const controls = "[data-codex-approval-surface], [data-codex-composer-root], .composer-footer, [data-above-composer-conversation-id]";
    // 同批高亮分片常写入同一个 code 元素。只在本次同步扫描中复用祖先判断。
    if (scope.target !== target) {
      scope.target = target;
      scope.inScroller = !!target.closest?.(".thread-scroll-container");
      scope.inTurn = scope.inScroller && !!target.closest(turn);
      scope.inControl = undefined;
    }
    if (!scope.inScroller) return false;
    if (type !== "childList") return scope.inTurn && attributeName !== "data-above-composer-conversation-id";
    scope.inControl ??= !!target.closest(controls);
    if (scope.inControl) return false;
    // 即使父节点相同，后续记录仍可能插入审批按钮或移除嵌入式输入框。
    let sawElement = false;
    for (const nodes of [addedNodes, removedNodes]) {
      for (const node of nodes) {
        if (node.nodeType !== 1) continue;
        sawElement = true;
        if (!scope.inTurn && !node.matches(turn)) return false;
        if (node.matches(controls) || (node.childElementCount !== 0 && node.querySelector(controls))) return false;
      }
    }
    return scope.inTurn || sawElement;
  }

  function shouldScheduleScan(mutations) {
    if (!mutations) return true;
    const relevantSelector = scanRelevantSelector();
    const scope = {};
    return mutations.some((mutation) => {
      if (mutation.attributeName === "data-app-shell-active-page" || mutation.attributeName === "data-codex-composer-root") return true;
      // 挂卸原生回合和展开其输出不需要再扫侧栏；消息插槽有自己的对话区观察器。
      if (isVirtualizedTurnMutation(mutation, scope)) return false;
      if (isChatContentMutation(mutation, relevantSelector)) return false;
      const target = mutation.target;
      if (isExtensionUiNode(target)) return false;
      // 新版工具栏同时包住编辑器。输入由命令监听处理，不为每次按键重扫全部布局。
      if ((target?.nodeType === 1 ? target : target?.parentElement)?.closest?.("[contenteditable='true'], textarea")) return false;
      const changedNodes = [...Array.from(mutation.addedNodes), ...Array.from(mutation.removedNodes)];
      const changedElements = changedNodes.filter((node) => node.nodeType === 1);
      // 我们自己插入的节点挂在 Codex 的容器里，而容器本身是 scan-relevant，
      // 于是「写入 → 观察到自己的写入 → 200ms 后再 scan → 再写入」形成自喂循环，
      // 空闲时也每秒全量扫描五次，macOS 上足以吃满一个核（issue #1960）。
      // 一次变更如果只动了我们自己的 UI，就不该再排一次 scan。
      if (changedElements.length && changedElements.every(isExtensionUiNode)) return false;
      if (target?.nodeType === 1 && nodeSelfOrAncestorMatchesScanRelevance(target, relevantSelector)) return true;
      return changedElements.some((node) => isScanRelevantNode(node, relevantSelector));
    });
  }

  function runScheduledScan() {
    clearTimeout(window.__codexSessionDeleteScanTimer);
    window.__codexSessionDeleteScanTimer = null;
    if (document.hidden) {
      window.__codexSessionDeleteScanPending = true;
      return;
    }
    // 只合并滚动期间现有会话行内的悬停 / 标题变化。持续滚动也有上限，保留拓展的完整扫描。
    if (sidebarScanDeadline) {
      const remaining = Math.min(sidebarScanDeadline, lastSidebarScrollAt + 120) - Date.now();
      if (remaining > 0) {
        window.__codexSessionDeleteScanTimer = setTimeout(runScheduledScan, remaining);
        return;
      }
      sidebarScanDeadline = 0;
    }
    window.__codexSessionDeleteScanPending = false;
    scan();
    if (typeof codexPlusRefreshInjectedLocale === "function" && codexPlusUiWantsTranslation()) {
      codexPlusRefreshInjectedLocale();
    }
  }

  function scheduleDeferredScan() {
    window.__codexSessionDeleteDeferredPending = true;
    if (document.hidden || window.__codexSessionDeleteDeferredRaf) return;
    window.__codexSessionDeleteDeferredRaf = requestAnimationFrame(() => {
      window.__codexSessionDeleteDeferredRaf = 0;
      if (document.hidden) return;
      window.__codexSessionDeleteDeferredPending = false;
      runScanStep(scanDeferred);
    });
  }

  function scheduleScan(mutations) {
    // 隐藏页面和已排队的扫描也要回收已脱离的菜单、插槽，不能等下次可见扫描。
    const sessionActionsNeedScan = pruneRemovedSessionActions(mutations);
    const slotsNeedScan = pruneRemovedCodexPlusUiSlots(mutations);
    window.__codexSessionDeleteLastMutations = mutations;
    if (window.__codexSessionDeleteScanPending) {
      // 新行、身份变化、审批、弹窗及宿主按钮补挂仍按原有时序运行。
      if (sidebarScanDeadline && (sessionActionsNeedScan || slotsNeedScan || !sidebarRowContentOnly(mutations))) {
        sidebarScanDeadline = 0;
      }
      return;
    }
    // 原生页面可能只移除带归属标记的按钮组或插槽；宿主仍在时需要补回。
    if (!sessionActionsNeedScan && !slotsNeedScan && !shouldScheduleScan(mutations)) return;
    window.__codexSessionDeleteScanPending = true;
    if (document.hidden) return;
    const now = Date.now();
    if (!sessionActionsNeedScan && !slotsNeedScan && now - lastSidebarScrollAt < 120 && sidebarRowContentOnly(mutations)) {
      sidebarScanDeadline = now + 800;
    }
    window.__codexSessionDeleteScanTimer = setTimeout(runScheduledScan, 200);
  }

  let lastSidebarScrollAt = -Infinity;
  let sidebarScanDeadline = 0;
  // 独立于只读轮询开关，供同一构建在不同 GPU 上采集侧栏对照。
  const optimizeSidebarScroll = window.__CODEX_PLUS_SIDEBAR_SCROLL_OPTIMIZATION__ !== false;
  function sidebarRowContentOnly(mutations) {
    return optimizeSidebarScroll && mutations?.length > 0 && mutations.every(({ type, target }) =>
      type === "childList" && target?.closest?.(selectors.sidebarThread));
  }
  function onSidebarScroll(event) {
    if (!document.hidden && event.target?.closest?.(selectors.sidebarScrollRoot)) lastSidebarScrollAt = Date.now();
  }

  const onScanVisibilityChange = () => {
    sidebarScanDeadline = 0;
    lastSidebarScrollAt = -Infinity;
    if (document.hidden) {
      clearTimeout(window.__codexSessionDeleteScanTimer);
      window.__codexSessionDeleteScanTimer = null;
      cancelAnimationFrame(window.__codexSessionDeleteDeferredRaf);
      window.__codexSessionDeleteDeferredRaf = 0;
      return;
    }
    // 后台错过的多轮拓展补刷只需针对当前页面执行一次。
    if (typeof codexPlusCatchUpOnResume !== "undefined" && codexPlusCatchUpOnResume) {
      codexPlusCatchUpOnResume = false;
      codexPlusRefreshExtensionHostsNow();
    }
    // Hidden mutations describe one current DOM, not a history to replay.
    if (window.__codexSessionDeleteScanPending) {
      clearTimeout(window.__codexSessionDeleteScanTimer);
      window.__codexSessionDeleteScanTimer = setTimeout(runScheduledScan, 0);
    } else if (window.__codexSessionDeleteDeferredPending) scheduleDeferredScan();
  };
  document.addEventListener("visibilitychange", onScanVisibilityChange);
  if (optimizeSidebarScroll) document.addEventListener("scroll", onSidebarScroll, { capture: true, passive: true });
  window.__codexPlusScanScheduleCleanup = () => {
    document.removeEventListener("visibilitychange", onScanVisibilityChange);
    document.removeEventListener("scroll", onSidebarScroll, true);
    clearTimeout(window.__codexSessionDeleteScanTimer);
    cancelAnimationFrame(window.__codexSessionDeleteDeferredRaf);
    window.__codexSessionDeleteScanPending = false;
    window.__codexSessionDeleteDeferredPending = false;
  };

  /**
   * 侧边栏入口的启动补扫。
   *
   * 注入永远早于 Codex 把左侧面板渲染出来：注入那一刻 readyState 已是 complete，
   * 但 aside.app-shell-left-panel 还不存在（实测 anyNav: 0），所以首次 scan 里的
   * installCodexPlusSidebarNavigation 必然走 `if (!navigation) return`。
   *
   * 之后全靠 MutationObserver 观察到侧边栏挂载再补一次，实测要 2.6~3.1 秒。
   * 但那把入口的出现押在了单次 DOM 变更上——那次变更若被 shouldScheduleScan
   * 过滤掉，就没有下一次触发，入口会一直缺失到用户手动操作产生新的变更为止。
   *
   * 这里加一个不依赖 DOM 事件的有界重试作为兜底：插上就停，超时就放弃，
   * 不留常驻定时器，也不影响 observer 那条正常路径。
   */
  function scheduleSidebarNavStartupRetry() {
    clearInterval(window.__codexPlusSidebarNavRetryTimer);
    let attempts = 0;
    window.__codexPlusSidebarNavRetryTimer = setInterval(() => {
      attempts += 1;
      const installed = document.getElementById(codexPlusSidebarNavId)
        || document.getElementById(codexPlusRailNavId);
      if (installed || attempts > 20) {
        clearInterval(window.__codexPlusSidebarNavRetryTimer);
        window.__codexPlusSidebarNavRetryTimer = null;
        return;
      }
      try {
        installCodexPlusNavigationEntries();
      if (typeof codexPlusRefreshInjectedLocale === "function" && codexPlusUiWantsTranslation()) {
          codexPlusRefreshInjectedLocale();
        }
      } catch {}
    }, 300);
  }

  void loadBackendSettingsForStartup();
  scan();
  syncOfficialUsagePolicy();
  scheduleSidebarNavStartupRetry();
  window.removeEventListener("resize", window.__codexPlusResizeHandler);
