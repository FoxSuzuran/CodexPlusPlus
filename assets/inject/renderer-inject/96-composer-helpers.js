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

  function codexPlusReplaceComposerText(editor, nextText) {
    if (!editor) return false;
    editor.focus();
    if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
      editor.select?.();
      if (typeof document.execCommand === "function" && document.execCommand("insertText", false, nextText)) {
        return true;
      }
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
    editor.textContent = nextText;
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }

  async function codexPlusEnhanceCurrentComposerPrompt(editor) {
    if (codexPlusEnhancePending) return;
    const original = codexPlusReadComposerText(editor);
    const draft = original.trim();
    if (!draft) {
      if (typeof showToast === "function") {
        showToast(_composerHelperL("请先在输入框中填写提示词", "Type a prompt first before enhancing"));
      }
      return;
    }
    codexPlusEnhancePending = true;
    const revision = codexPlusComposerRevision;
    const href = window.location?.href;
    const dismiss = typeof showToast === "function" && showToast(_composerHelperL("正在增强提示词…", "Enhancing prompt…"));
    try {
      const locale = (typeof codexPlusUiIsEnglish === "function" && codexPlusUiIsEnglish()) ? "en" : "zh";
      const result = await postJson("/prompt/enhance", { prompt: draft, locale });
      if (!editor.isConnected || href !== window.location?.href || revision !== codexPlusComposerRevision
          || codexPlusFindComposerEditor(document.activeElement) !== editor || codexPlusReadComposerText(editor) !== original) return;
      if (result?.status !== "ok" || !result?.enhanced) {
        throw new Error(result?.message || _composerHelperL("提示词增强失败", "Failed to enhance prompt"));
      }
      codexPlusReplaceComposerText(editor, String(result.enhanced));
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
    document.getElementById(codexPlusComposerSlashPanelId)?.remove();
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
    return { query: match[1] || "", replaceLen: (match[1] || "").length + 1 };
  }

  function codexPlusInsertSkillTrigger(editor, skillId, replaceLen) {
    codexPlusHideSlashSkillsBar();
    editor.focus();
    const selection = window.getSelection?.();
    if (selection && typeof selection.modify === "function") {
      for (let i = 0; i < replaceLen; i += 1) {
        selection.modify("extend", "backward", "character");
      }
    }
    document.execCommand?.("insertText", false, `$${skillId} `);
  }

  async function codexPlusSyncSlashSkillsBar(editor) {
    const found = codexPlusSlashQueryBeforeCaret(editor);
    if (!found || !codexPlusSlashSkillsBarEnabled()) {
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
    }
    if (rect && rect.width > 0) {
      bar.style.left = `${Math.max(12, Math.round(rect.left))}px`;
      bar.style.bottom = `${Math.max(12, Math.round(window.innerHeight - rect.top + 8))}px`;
      bar.style.maxWidth = `${Math.min(560, Math.max(260, Math.round(rect.width)))}px`;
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
      btn.style.cssText = "cursor:pointer;border:0;border-radius:6px;padding:3px 8px;background:var(--color-token-list-hover-background,rgba(255,255,255,.08));color:inherit;font:inherit";
      btn.addEventListener("mousedown", (event) => {
        event.preventDefault();
        const active = codexPlusActiveSlashEditor();
        const current = active && codexPlusSlashQueryBeforeCaret(active);
        if (!current || token !== codexPlusSlashBarSyncToken || current.query !== latestFound.query) {
          codexPlusHideSlashSkillsBar();
          return;
        }
        codexPlusInsertSkillTrigger(active, skill.id, current.replaceLen);
      });
      bar.appendChild(btn);
    }
  }

  function codexPlusSubscribeComposerEvent(event, handler) {
    if (typeof codexPlusExtensionListeners === "undefined" || !codexPlusExtensionListeners) return;
    let bucket = codexPlusExtensionListeners.get(event);
    if (!bucket) {
      bucket = new Set();
      codexPlusExtensionListeners.set(event, bucket);
    }
    bucket.add({ scriptKey: "builtin:composer-helpers", handler });
  }

  function installCodexPlusComposerHelpers() {
    window.__codexPlusComposerHelpersCleanup?.();
    const controller = new AbortController();
    const capture = { capture: true, signal: controller.signal };
    window.__codexPlusComposerHelpersCleanup = () => {
      controller.abort();
      codexPlusComposerSessionChanged();
    };
    window.__codexPlusComposerSessionChanged = codexPlusComposerSessionChanged;
    // 在 window 捕获阶段拦截 Mod+Shift+E，避免 Codex 在 document 捕获阶段截走按键。
    window.addEventListener("keydown", (event) => {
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
        if (!editor) return;
        event.preventDefault();
        event.stopPropagation();
        void codexPlusEnhanceCurrentComposerPrompt(editor);
      }
    }, capture);
    document.addEventListener("input", (event) => {
      const editor = codexPlusFindComposerEditor(event.target);
      if (!editor || event.isComposing) {
        codexPlusHideSlashSkillsBar();
        return;
      }
      void codexPlusSyncSlashSkillsBar(editor);
    }, capture);
    document.addEventListener("focusin", () => {
      if (!codexPlusActiveSlashEditor()) codexPlusHideSlashSkillsBar();
    }, capture);
    document.addEventListener("focusout", () => {
      const token = codexPlusSlashBarSyncToken;
      window.setTimeout(() => {
        if (controller.signal.aborted || token !== codexPlusSlashBarSyncToken) return;
        const editor = codexPlusActiveSlashEditor();
        if (!editor || !codexPlusSlashQueryBeforeCaret(editor)) codexPlusHideSlashSkillsBar();
      }, 150);
    }, capture);
    window.addEventListener("pointerdown", (event) => {
      const bar = document.getElementById(codexPlusComposerSlashPanelId);
      const editor = codexPlusActiveSlashEditor();
      if (!bar && !editor) return;
      const target = event.target;
      const inBar = !!(bar && target && bar.contains?.(target));
      const inEditor = !!(editor && target && editor.contains?.(target));
      if (!inBar && !inEditor) {
        codexPlusHideSlashSkillsBar();
      }
    }, capture);
    window.addEventListener("popstate", codexPlusComposerSessionChanged, capture);
    window.addEventListener("hashchange", codexPlusComposerSessionChanged, capture);
    if (window.history && !window.__codexPlusComposerHistoryPatched) {
      window.__codexPlusComposerHistoryPatched = true;
      for (const method of ["pushState", "replaceState"]) {
        const original = window.history[method];
        if (typeof original !== "function") continue;
        window.history[method] = function (...args) {
          const href = window.location?.href;
          const result = original.apply(this, args);
          if (href !== window.location?.href) window.__codexPlusComposerSessionChanged?.();
          return result;
        };
      }
    }
    codexPlusSubscribeComposerEvent("sessionContext/changed", codexPlusComposerSessionChanged);
    const syncSettings = () => {
      if (!codexPlusSlashSkillsBarEnabled()) codexPlusHideSlashSkillsBar();
    };
    codexPlusSubscribeComposerEvent("settings/changed", syncSettings);
    codexPlusSubscribeComposerEvent("settings/loaded", syncSettings);
  }
  installCodexPlusComposerHelpers();
