
  function bridgeCall(path, payload) {
    if (typeof codexPlusHostBridge !== "function" || !isCurrentInstance()) {
      return Promise.resolve({ error: "page bridge is not installed", items: [] });
    }
    let timer = 0;
    const timeout = new Promise((resolve) => {
      timer = window.setTimeout(() => resolve({ error: "page bridge timed out", items: [] }), BRIDGE_TIMEOUT_MS);
    });
    const request = Promise.resolve().then(() => codexPlusHostBridge(path, payload || {}))
      .catch(error => ({ error: String(error?.message || error), items: [] }));
    return Promise.race([request, timeout]).finally(() => window.clearTimeout(timer));
  }
