  function installCodexPlusMeasuredTurns() {
    window.__codexPlusMeasuredTurnsCleanup?.();
    if (!codexPlusIsWindowsPlatform || typeof ResizeObserver !== "function"
        || !window.CSS?.supports?.("contain-intrinsic-block-size", "attr(data-height px)")) return;
    const measured = "data-codex-plus-text-measured";
    const heightAttr = "data-codex-plus-text-height";
    const states = new WeakMap();
    let generation = 0;
    let hasMeasuredTurns = false;
    const reset = (turn) => {
      const state = states.get(turn);
      if (!state) return;
      state.changes.disconnect();
      state.rows.disconnect();
      sizes.unobserve(turn);
      states.delete(turn);
      turn.removeAttribute(measured);
      turn.querySelectorAll(`[${heightAttr}]`).forEach((p) => p.removeAttribute(heightAttr));
    };
    const sizes = new ResizeObserver((entries) => {
      for (const { target, contentRect: { width, height } } of entries) {
        const state = states.get(target);
        // 切到后台时 display:none 会报告 0，保留原宽度供下次打开时核对。
        if (!state) continue;
        if (state.generation !== generation) {
          reset(target);
          continue;
        }
        if (!width || !height) {
          // 首次展示时改变段落的布局边界会让浏览器重排两遍。等缓存页隐藏后再切换。
          if (state.width && state.hasRows && !target.hasAttribute(measured)) {
            target.setAttribute(measured, "");
            hasMeasuredTurns = true;
          }
          continue;
        }
        // CSS 缩放可以只改变字形宽度，容器报告的逻辑宽高仍与上次相同。
        const zoom = target.currentCSSZoom;
        if (state.width && (width !== state.width || height !== state.height || state.zoom !== zoom)) {
          reset(target);
          continue;
        }
        state.width = width;
        state.height = height;
        state.zoom = zoom;
      }
    });
    const onVisibility = ({ target: turn, skipped }) => {
      if (skipped || !turn.hasAttribute?.("data-virtualized-turn") || states.has(turn)
          || !turn.closest(".thread-scroll-container") || turn.style.contain !== "size"
          || !turn.style.height.endsWith("px") || turn.style.overflowY !== "clip") return;
      // 浏览器通知此轮进入绘制范围后才检查。只处理由大量行内文本组成的段落，避开控件、图片和代码块。
      const texts = turn.querySelectorAll("[data-local-conversation-item-target-ids] p:has(> span:nth-child(12))"
        + ":not(:has(:not(span), [tabindex], [role], [contenteditable]), [contenteditable])");
      if (texts.length < 2) return;
      const changes = new MutationObserver(() => reset(turn));
      const rows = new ResizeObserver((entries) => {
        const state = states.get(turn);
        if (state?.rows !== rows) return;
        // 小数行高单独合成后会改变文字取整位置。保留整轮原样排版，避免切页时字形抖动。
        if (entries.some(({ contentRect }) => !Number.isInteger(contentRect.height))) {
          reset(turn);
          return;
        }
        for (const { target, contentRect: { height, width } } of entries) {
          if (!height) continue;
          const previous = state.boxes.get(target);
          if (previous) {
            if (previous.width !== width || previous.height !== height) {
              reset(turn);
              return;
            }
            continue;
          }
          state.boxes.set(target, { width, height });
          target.setAttribute(heightAttr, String(height));
          state.hasRows = true;
        }
      });
      states.set(turn, { changes, rows, boxes: new WeakMap(), generation });
      sizes.observe(turn);
      changes.observe(turn, {
        childList: true, characterData: true, subtree: true,
        attributes: true, attributeFilter: ["style", "class", "hidden", "contenteditable", "data-live-response-surface"],
      });
      texts.forEach((p) => rows.observe(p));
    };
    const invalidate = () => {
      generation++;
      if (!hasMeasuredTurns) return;
      hasMeasuredTurns = false;
      document.querySelectorAll(`[${measured}]`).forEach(reset);
    };
    // 只观察全局样式入口。根字号、主题或系统缩放变化会影响隐藏页的换行。
    const appearance = new MutationObserver(invalidate);
    for (const root of [document.documentElement, document.body]) {
      if (root) appearance.observe(root, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });
    }
    document.fonts?.addEventListener("loadingdone", invalidate);
    let pixelRatio = window.devicePixelRatio;
    const onResize = () => {
      if (pixelRatio === window.devicePixelRatio) return;
      pixelRatio = window.devicePixelRatio;
      invalidate();
    };
    window.addEventListener("resize", onResize);
    document.addEventListener("contentvisibilityautostatechange", onVisibility, true);
    window.__codexPlusMeasuredTurnsCleanup = () => {
      document.removeEventListener("contentvisibilityautostatechange", onVisibility, true);
      document.fonts?.removeEventListener("loadingdone", invalidate);
      window.removeEventListener("resize", onResize);
      appearance.disconnect();
      sizes.disconnect();
      document.querySelectorAll("[data-virtualized-turn]").forEach(reset);
    };
  }
