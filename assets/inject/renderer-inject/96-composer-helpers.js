  /**
   * 提示词增强快捷键（Mod+Shift+E，#3381）与斜杠命令触发 Skills（#3232）。
   * 全部 UI 节点带 data-codex-plus-ext 归属标记，避免触发自喂扫描循环（#1960）。
   */
  const codexPlusComposerSlashPanelId = "codex-plus-slash-skills-bar";
  let codexPlusQuickSkillsCache = { loadedAt: 0, items: [] };
  let codexPlusQuickSkillsLoad = null;
  let codexPlusEnhancePending = false;
  let codexPlusComposerRevision = 0;
  let codexPlusSlashBarSyncToken = 0;
  let codexPlusSlashLayoutFrame = null;
  const codexPlusSlashEditorTokens = new WeakMap();

  const _composerHelperL = (zh, en) => (typeof codexPlusL === "function" ? codexPlusL(zh, en) : zh);

  function codexPlusSlashSkillsBarEnabled() {
    if (typeof codexPlusBackendSettings === "object" && codexPlusBackendSettings) {
      if (codexPlusBackendSettings.enhancementsEnabled === false) return false;
      if (codexPlusBackendSettings.codexAppSlashSkillsBar === false) return false;
    }
    if (typeof codexPlusSettings === "function") {
      try {
        if (codexPlusSettings().slashSkillsBar === false) return false;
      } catch (_) {}
    }
    return true;
  }

  function codexPlusFindComposerEditor(target) {
    const el = target && target.nodeType === 1 ? target : target?.parentElement;
    if (!el) return null;
    const editable = el.closest?.('[contenteditable="true"], textarea');
    if (!editable) return null;
    if (editable.closest?.("[data-codex-plus-ext], #codex-plus-settings-overlay")) return null;
    return editable;
  }

  function codexPlusReadComposerText(editor) {
    if (!editor) return "";
    if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") return String(editor.value || "");
    return String(editor.innerText || editor.textContent || "");
  }

  function codexPlusReplaceComposerText(editor, nextText, { allowFallback = true } = {}) {
    if (!editor) return false;
    editor.focus();
    if (document.activeElement !== editor && !editor.contains?.(document.activeElement)) return false;
    if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
      editor.select?.();
      if (typeof document.execCommand === "function" && document.execCommand("insertText", false, nextText)) {
        return true;
      }
      if (!allowFallback) return false;
      editor.value = nextText;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    }
    const selection = window.getSelection?.();
    if (selection && typeof document.createRange === "function") {
      const range = document.createRange();
      range.selectNodeContents(editor);
      selection.removeAllRanges();
      selection.addRange(range);
      if (typeof document.execCommand === "function" && document.execCommand("insertText", false, nextText)) {
        return true;
      }
    }
    if (!allowFallback) return false;
    editor.textContent = nextText;
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }

  function codexPlusPromptComposerTarget(editor) {
    if (!editor?.isConnected || (document.activeElement !== editor && !editor.contains?.(document.activeElement))
        || !visibleElement(editor) || typeof codexPlusComposerTarget !== "function") return null;
    const target = codexPlusComposerTarget(editor);
    if (!target || (target.threadId && !target.hostId)) return null;
    if (typeof codexPlusDictationEditor === "function" && codexPlusDictationEditor(target.root) !== editor) return null;
    return target;
  }

  async function codexPlusEnhanceCurrentComposerPrompt(editor) {
    if (codexPlusEnhancePending) return;
    const target = codexPlusPromptComposerTarget(editor);
    if (!target) return;
    const original = codexPlusReadComposerText(editor);
    const draft = original.trim();
    if (!draft) {
      if (typeof showToast === "function") {
        showToast(_composerHelperL("请先在输入框中填写提示词", "Type a prompt first before enhancing"));
      }
      return;
    }
    const owner = window.__codexPlusComposerHelpersCleanup;
    codexPlusEnhancePending = true;
    const revision = codexPlusComposerRevision;
    const href = window.location?.href;
    const dismiss = typeof showToast === "function" && showToast(_composerHelperL("正在增强提示词…", "Enhancing prompt…"));
    try {
      const locale = (typeof codexPlusUiIsEnglish === "function" && codexPlusUiIsEnglish()) ? "en" : "zh";
      const result = await postJson("/prompt/enhance", { prompt: draft, locale });
      if (result?.status !== "ok" || !result?.enhanced) {
        throw new Error(result?.message || _composerHelperL("提示词增强失败", "Failed to enhance prompt"));
      }
      if (owner !== window.__codexPlusComposerHelpersCleanup) return;
      const enhanced = String(result.enhanced);
      const current = codexPlusPromptComposerTarget(editor);
      if (revision !== codexPlusComposerRevision || !current || current.root !== target.root || current.threadId !== target.threadId
        || current.hostId !== target.hostId || window.location.href !== href
        || codexPlusReadComposerText(editor) !== original) {
        showToast(_composerHelperL("输入框已变化，可复制增强后的提示词", "The composer changed. Copy the enhanced prompt instead."), {
          actionLabel: _composerHelperL("复制", "Copy"),
          durationMs: 15000,
          onAction: () => navigator.clipboard.writeText(enhanced),
        });
        return;
      }
      codexPlusReplaceComposerText(editor, enhanced);
      if (typeof showToast === "function") {
        showToast(_composerHelperL("提示词已增强（可按撤销键恢复原文）", "Prompt enhanced (Undo restores original)"));
      }
    } catch (error) {
      if (typeof showToast === "function") {
        showToast(String(error?.message || error || _composerHelperL("提示词增强失败", "Failed to enhance prompt")), { type: "error" });
      }
    } finally {
      codexPlusEnhancePending = false;
      if (typeof dismiss === "function") dismiss();
    }
  }

  async function codexPlusLoadQuickSkills() {
    const now = Date.now();
    if (codexPlusQuickSkillsCache.loadedAt && now - codexPlusQuickSkillsCache.loadedAt < 60_000) {
      return codexPlusQuickSkillsCache.items;
    }
    if (!codexPlusQuickSkillsLoad) {
      codexPlusQuickSkillsLoad = (async () => {
        try {
          const result = await postJson("/skills/quick-list", {});
          if (result?.status === "ok" && Array.isArray(result.skills)) {
            codexPlusQuickSkillsCache = { loadedAt: Date.now(), items: result.skills };
          }
        } catch (_) {}
        return codexPlusQuickSkillsCache.items;
      })().finally(() => { codexPlusQuickSkillsLoad = null; });
    }
    return codexPlusQuickSkillsLoad;
  }

  function codexPlusHideSlashSkillsBar() {
    codexPlusSlashBarSyncToken += 1;
    window.removeEventListener?.("resize", codexPlusScheduleSlashLayout);
    window.removeEventListener?.("scroll", codexPlusScheduleSlashLayout, true);
    if (codexPlusSlashLayoutFrame !== null) window.cancelAnimationFrame?.(codexPlusSlashLayoutFrame);
    codexPlusSlashLayoutFrame = null;
    document.getElementById(codexPlusComposerSlashPanelId)?.remove();
  }

  function codexPlusScheduleSlashLayout(event) {
    if (codexPlusSlashLayoutFrame !== null || event?.target?.id === codexPlusComposerSlashPanelId) return;
    codexPlusSlashLayoutFrame = window.requestAnimationFrame(() => {
      codexPlusSlashLayoutFrame = null;
      const bar = document.getElementById(codexPlusComposerSlashPanelId);
      const rect = codexPlusActiveSlashEditor()?.getBoundingClientRect?.();
      if (!bar || !rect?.width) return codexPlusHideSlashSkillsBar();
      codexPlusPositionSlashBar(bar, rect);
    });
  }

  function codexPlusPositionSlashBar(bar, rect) {
    const gap = 8, margin = 12;
    const width = window.innerWidth || document.documentElement?.clientWidth || 1024;
    const height = window.innerHeight;
    const maxWidth = Math.max(0, Math.min(width - 2 * margin, 560, Math.max(260, Math.round(rect.width))));
    const above = Math.round(rect.top) - gap - margin;
    const below = height - Math.round(rect.top + rect.height) - gap - margin;
    const flip = above < 140 && below > above;
    bar.style.left = `${Math.max(margin, Math.min(Math.round(rect.left), width - margin - maxWidth))}px`;
    bar.style.maxWidth = `${maxWidth}px`;
    bar.style.top = flip ? `${Math.max(margin, height - below - margin)}px` : "auto";
    bar.style.bottom = flip ? "auto" : `${Math.max(margin, height - above - margin)}px`;
    bar.style.maxHeight = `${Math.max(0, Math.min(height - 2 * margin, flip ? below : above))}px`;
  }

  function codexPlusComposerSessionChanged() {
    codexPlusComposerRevision += 1;
    codexPlusHideSlashSkillsBar();
  }

  function codexPlusActiveSlashEditor() {
    const editor = codexPlusFindComposerEditor(document.activeElement);
    return editor?.isConnected && codexPlusSlashEditorTokens.get(editor) === codexPlusSlashBarSyncToken ? editor : null;
  }

  function codexPlusSlashQueryBeforeCaret(editor) {
    const selection = window.getSelection?.();
    if (!selection || !selection.rangeCount || !selection.isCollapsed) return null;
    const node = selection.anchorNode;
    if (!node || !editor.contains(node) || node.nodeType !== 3) return null;
    const before = String(node.textContent || "").slice(0, selection.anchorOffset);
    const match = before.match(/(?:^|\s)\/([a-zA-Z0-9._-]{0,48})$/);
    if (!match) return null;
    return { query: match[1], node, from: selection.anchorOffset - match[1].length - 1, to: selection.anchorOffset };
  }

  function codexPlusInsertSkillTrigger(editor, skillId, expected, token, startHref) {
    if (token !== codexPlusSlashBarSyncToken) return;
    const active = codexPlusFindComposerEditor(document.activeElement);
    const current = active === editor && editor.isConnected && codexPlusSlashSkillsBarEnabled()
      && String(window.location?.href || "") === startHref && codexPlusSlashQueryBeforeCaret(editor);
    codexPlusHideSlashSkillsBar();
    if (!current || current.node !== expected.node || current.from !== expected.from
        || current.to !== expected.to || current.query !== expected.query) return;
    const selection = window.getSelection?.();
    if (typeof selection?.setBaseAndExtent !== "function") return;
    selection.setBaseAndExtent(current.node, current.from, current.node, current.to);
    if (!document.execCommand?.("insertText", false, `$${skillId} `)) {
      selection.collapse(current.node, current.to);
    }
  }

  async function codexPlusSyncSlashSkillsBar(editor) {
    const found = codexPlusSlashSkillsBarEnabled() && codexPlusSlashQueryBeforeCaret(editor);
    if (!found) {
      codexPlusHideSlashSkillsBar();
      return;
    }
    const token = ++codexPlusSlashBarSyncToken;
    codexPlusSlashEditorTokens.set(editor, token);
    const startHref = String(window.location?.href || "");
    const skills = await codexPlusLoadQuickSkills();
    if (token !== codexPlusSlashBarSyncToken) {
      return;
    }
    if (!codexPlusSlashSkillsBarEnabled() || !editor?.isConnected || String(window.location?.href || "") !== startHref) {
      codexPlusHideSlashSkillsBar();
      return;
    }
    if (codexPlusActiveSlashEditor() !== editor) {
      codexPlusHideSlashSkillsBar();
      return;
    }
    const latestFound = codexPlusSlashQueryBeforeCaret(editor);
    if (!latestFound || !skills.length) {
      codexPlusHideSlashSkillsBar();
      return;
    }
    const q = latestFound.query.toLowerCase();
    const matches = skills
      .filter((s) => !q || String(s.id || "").toLowerCase().includes(q) || String(s.name || "").toLowerCase().includes(q))
      .slice(0, 6);
    if (!matches.length) {
      codexPlusHideSlashSkillsBar();
      return;
    }
    const rect = editor.getBoundingClientRect?.();
    let bar = document.getElementById(codexPlusComposerSlashPanelId);
    if (!bar) {
      bar = document.createElement("div");
      bar.id = codexPlusComposerSlashPanelId;
      bar.setAttribute("data-codex-plus-ext", "composer-slash-skills");
      bar.style.cssText = [
        "position:fixed",
        "box-sizing:border-box",
        "overflow:auto",
        "z-index:2147483590",
        "display:flex",
        "align-items:center",
        "flex-wrap:wrap",
        "gap:6px",
        "padding:6px 10px",
        "border-radius:10px",
        "background:var(--color-surface-elevated-secondary,#242428)",
        "box-shadow:var(--shadow-dropdown-overlay,0 8px 24px rgba(0,0,0,.35))",
        "color:var(--color-text-primary,#f2f2f2)",
        "font:12px/16px ui-sans-serif,system-ui,-apple-system,sans-serif",
      ].join(";");
      document.body.appendChild(bar);
      window.addEventListener("resize", codexPlusScheduleSlashLayout);
      window.addEventListener("scroll", codexPlusScheduleSlashLayout, true);
    }
    if (rect && rect.width > 0) {
      codexPlusPositionSlashBar(bar, rect);
    }
    bar.textContent = "";
    const tag = document.createElement("span");
    tag.style.cssText = "color:var(--color-text-tertiary,#9aa0a6);font-size:11px;margin-right:2px";
    tag.textContent = _composerHelperL("Skills：", "Skills:");
    bar.appendChild(tag);
    for (const skill of matches) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = `$${skill.id}`;
      btn.title = skill.description || skill.name || skill.id;
      btn.style.cssText = "cursor:pointer;border:0;border-radius:6px;padding:3px 8px;background:var(--color-token-list-hover-background,rgba(255,255,255,.08));color:inherit;font:inherit;max-width:100%;overflow-wrap:anywhere;white-space:normal";
      btn.addEventListener("mousedown", (event) => {
        event.preventDefault();
        codexPlusInsertSkillTrigger(editor, skill.id, latestFound, token, startHref);
      });
      bar.appendChild(btn);
    }
  }

  function codexPlusSubscribeComposerEvent(event, handler) {
    if (typeof codexPlusExtensionListeners === "undefined" || !codexPlusExtensionListeners) return () => {};
    let bucket = codexPlusExtensionListeners.get(event);
    if (!bucket) {
      bucket = new Set();
      codexPlusExtensionListeners.set(event, bucket);
    }
    const entry = { scriptKey: "builtin:composer-helpers", handler };
    bucket.add(entry);
    return () => {
      bucket.delete(entry);
      if (!bucket.size) codexPlusExtensionListeners.delete(event);
    };
  }

  function installCodexPlusComposerHelpers() {
    try {
      window.__codexPlusComposerHelpersCleanup?.();
    } catch {}
    let focusOutTimer = null;
    // 在 window 捕获阶段拦截 Mod+Shift+E，避免 Codex 在 document 捕获阶段截走按键。
    const onKeyDown = (event) => {
      if (event.isComposing) return;
      if (event.key === "Escape" || (event.key === "Enter" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey)) {
        codexPlusHideSlashSkillsBar();
        if (event.key === "Escape") return;
      }
      const mod = (typeof codexPlusIsMacPlatform !== "undefined" && codexPlusIsMacPlatform)
        ? (event.metaKey && !event.ctrlKey)
        : (event.ctrlKey && !event.metaKey);
      if (mod && event.shiftKey && !event.altKey && String(event.key || "").toLowerCase() === "e") {
        const editor = codexPlusFindComposerEditor(event.target || document.activeElement);
        if (!codexPlusPromptComposerTarget(editor)) return;
        event.preventDefault();
        event.stopPropagation();
        void codexPlusEnhanceCurrentComposerPrompt(editor);
      }
    };
    const onInput = (event) => {
      if (!codexPlusSlashSkillsBarEnabled()) {
        codexPlusHideSlashSkillsBar();
        return;
      }
      const editor = codexPlusFindComposerEditor(event.target);
      if (!editor || event.isComposing) {
        codexPlusHideSlashSkillsBar();
        return;
      }
      void codexPlusSyncSlashSkillsBar(editor);
    };
    const onFocusIn = () => {
      if (!codexPlusActiveSlashEditor()) codexPlusHideSlashSkillsBar();
    };
    const onFocusOut = () => {
      if (focusOutTimer !== null) window.clearTimeout(focusOutTimer);
      const token = codexPlusSlashBarSyncToken;
      focusOutTimer = window.setTimeout(() => {
        focusOutTimer = null;
        if (token !== codexPlusSlashBarSyncToken) return;
        const editor = codexPlusActiveSlashEditor();
        if (!editor || !codexPlusSlashQueryBeforeCaret(editor)) codexPlusHideSlashSkillsBar();
      }, 150);
    };
    const onPointerDown = (event) => {
      const bar = document.getElementById(codexPlusComposerSlashPanelId);
      const editor = codexPlusActiveSlashEditor();
      if (!bar && !editor) return;
      const target = event.target;
      const inBar = !!(bar && target && bar.contains?.(target));
      const inEditor = !!(editor && target && editor.contains?.(target));
      if (!inBar && !inEditor) {
        codexPlusHideSlashSkillsBar();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("input", onInput, true);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("popstate", codexPlusComposerSessionChanged);
    window.addEventListener("hashchange", codexPlusComposerSessionChanged);

    const historyPatches = [];
    window.__codexPlusComposerHistoryCallback = codexPlusComposerSessionChanged;
    if (window.history && !window.__codexPlusComposerHistoryPatched) {
      window.__codexPlusComposerHistoryPatched = true;
      for (const method of ["pushState", "replaceState"]) {
        const original = window.history[method];
        if (typeof original !== "function") continue;
        const wrapper = function (...args) {
          const href = window.location?.href;
          const result = original.apply(this, args);
          try {
            if (href !== window.location?.href) window.__codexPlusComposerHistoryCallback?.();
          } catch {}
          return result;
        };
        window.history[method] = wrapper;
        historyPatches.push({ method, original, wrapper });
      }
    }

    const syncSettings = () => {
      if (!codexPlusSlashSkillsBarEnabled()) codexPlusHideSlashSkillsBar();
    };
    const unsubscribers = [
      codexPlusSubscribeComposerEvent("sessionContext/changed", codexPlusComposerSessionChanged),
      codexPlusSubscribeComposerEvent("settings/changed", syncSettings),
      codexPlusSubscribeComposerEvent("settings/loaded", syncSettings),
    ];

    const cleanup = () => {
      if (focusOutTimer !== null) {
        window.clearTimeout(focusOutTimer);
        focusOutTimer = null;
      }
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("input", onInput, true);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("popstate", codexPlusComposerSessionChanged);
      window.removeEventListener("hashchange", codexPlusComposerSessionChanged);
      for (const unsubscribe of unsubscribers.splice(0)) {
        try { unsubscribe(); } catch {}
      }
      if (window.__codexPlusComposerHistoryCallback === codexPlusComposerSessionChanged) {
        window.__codexPlusComposerHistoryCallback = null;
      }
      if (historyPatches.length) {
        let allRestored = true;
        for (const { method, original, wrapper } of historyPatches) {
          if (window.history && window.history[method] === wrapper) {
            window.history[method] = original;
          } else {
            allRestored = false;
          }
        }
        if (allRestored) {
          window.__codexPlusComposerHistoryPatched = false;
        }
      }
      codexPlusHideSlashSkillsBar();
      if (window.__codexPlusComposerHelpersCleanup === cleanup) {
        window.__codexPlusComposerHelpersCleanup = null;
      }
    };
    window.__codexPlusComposerHelpersCleanup = cleanup;
  }
  installCodexPlusComposerHelpers();
