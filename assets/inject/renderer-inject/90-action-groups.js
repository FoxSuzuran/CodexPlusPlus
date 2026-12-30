  function syncActionGroupsLayout(force = false) {
    syncActionGroupLayouts(sessionRows().map(row => ({
      row, group: actionGroupFromRow(row),
    })), force);
  }

  function removeActionGroups(row) {
    // 菜单在 body 下，按现有组的双向归属关系回收。脱离的组由移除观察器兜底。
    row.querySelectorAll(`.${actionGroupClass}`).forEach((group) => {
      const menu = group.__codexSessionMoreMenu;
      if (menu?.__codexSessionMoreRow === row) disposeSessionMoreMenu(menu);
      group.remove();
    });
  }

  function closeSessionMoreMenu(menu, { refocus = false } = {}) {
    menu.hidden = true;
    menu.__codexSessionMoreKeyCleanup?.();
    menu.__codexSessionMoreKeyCleanup = null;
    const row = menu.__codexSessionMoreRow || menu.closest?.("[data-codex-delete-row]");
    row?.classList?.remove("codex-session-more-open");
    const button = menu.__codexSessionMoreGroup?.querySelector?.(`.${moreButtonClass}`);
    button?.setAttribute("aria-expanded", "false");
    if (!refocus || !button?.isConnected) return;
    button.focus({ preventScroll: true });
    // 原生 Esc 处理会在下一帧又把焦点移到输入框。只纠正这一次，
    // 用户已经点击、按键、切窗或者行被重建时，不再主动切回。
    const guard = new AbortController();
    const cancel = () => guard.abort();
    const capture = { capture: true, signal: guard.signal };
    window.addEventListener("pointerdown", cancel, capture);
    window.addEventListener("keydown", cancel, capture);
    window.addEventListener("blur", cancel, { signal: guard.signal });
    window.setTimeout(() => {
      if (guard.signal.aborted) return;
      cancel();
      if (menu.hidden && menu.isConnected && button.isConnected
        && document.activeElement?.matches?.('[data-codex-composer-root] .ProseMirror[contenteditable="true"]')) {
        button.focus({ preventScroll: true });
      }
    }, 48);
  }

  function disposeSessionMoreMenu(menu, { itemsOnly = false } = {}) {
    if (!itemsOnly || !menu.hidden) closeSessionMoreMenu(menu);
    if (!itemsOnly) menu.__codexSessionMoreCleanup?.();
    // 拓展用 render 自己画的菜单项（例如 dsh 前端插件的 React 组件）：菜单拆掉时一并卸载。
    menu.querySelectorAll?.("[data-codex-plus-extension-item]").forEach((item) => {
      const cleanup = item.__codexPlusRowActionCleanup;
      item.__codexPlusRowActionCleanup = null;
      if (typeof cleanup === "function") {
        try { cleanup(); } catch {}
      }
    });
    if (itemsOnly) {
      menu.replaceChildren();
      return;
    }
    const group = menu.__codexSessionMoreGroup;
    if (group?.__codexSessionMoreMenu === menu) group.__codexSessionMoreMenu = null;
    menu.__codexSessionMoreCleanup = null;
    menu.__codexSessionMoreRow = null;
    menu.__codexSessionMoreGroup = null;
    menu.remove();
  }

  /** 按钮组记下的行内操作有没有缺（React 重建、克隆替换时可能丢）。 */
  function sessionInlineActionsMissing(group) {
    return String(group.dataset?.codexInlineActionKey || "").split("|").filter(Boolean)
      .some((id) => !group.querySelector(`[data-codex-plus-row-action="${id}"]`));
  }

  function pruneSessionMoreMenus(removedMenus = []) {
    let needsScan = false;
    // 菜单挂在 body 下，不会随 React 会话行一起卸载；复用现有观察器及时释放。
    const menus = new Set([...document.querySelectorAll(`.${moreMenuClass}`), ...removedMenus]);
    menus.forEach((menu) => {
      const row = menu.__codexSessionMoreRow;
      const group = menu.__codexSessionMoreGroup;
      if (!menu.isConnected || !row?.isConnected || !group?.isConnected || !row.contains(group)
          || !group.querySelector(`.${moreButtonClass}`)
          || sessionInlineActionsMissing(group)) {
        if (row?.isConnected) needsScan = true;
        disposeSessionMoreMenu(menu);
      }
    });
    return needsScan;
  }

  function pruneRemovedSessionActions(mutations) {
    let relevantRemoval = false;
    const removedMenus = new Set();
    const menuSelector = `.${moreMenuClass}`;
    const actionSelector = `.${actionGroupClass}, .${moreButtonClass}, [data-codex-plus-row-action], ${menuSelector}`;
    for (const mutation of mutations || []) {
      for (const node of mutation.removedNodes) {
        if (node.nodeType !== 1 || (!node.matches(actionSelector) && (node.childElementCount === 0 || !node.querySelector(actionSelector)))) continue;
        relevantRemoval = true;
        if (node.matches(menuSelector)) removedMenus.add(node);
        if (node.childElementCount !== 0) node.querySelectorAll(menuSelector).forEach((menu) => removedMenus.add(menu));
      }
    }
    // 同步移动和按钮克隆替换在观察器回调前已完成，只依据最终连接状态判断。
    return relevantRemoval && pruneSessionMoreMenus(removedMenus);
  }

  function stopActionButtonEvent(row, button, event) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    releaseDeleteFocus(row, button);
  }

  function installActionButtonEvents(row, button, onActivate) {
    ["pointerdown", "mousedown", "mouseup", "touchstart"].forEach((eventName) => {
      button.addEventListener(eventName, (event) => stopActionButtonEvent(row, button, event), true);
    });
    button.addEventListener("pointerenter", () => showActionButtonTooltip(button));
    button.addEventListener("pointerleave", hideActionButtonTooltip);
    button.addEventListener("focus", () => showActionButtonTooltip(button));
    button.addEventListener("blur", hideActionButtonTooltip);
    button.addEventListener("click", (event) => {
      hideActionButtonTooltip();
      onActivate(event);
    }, true);
  }

  function installMoreButtonEvents(row, button, onActivate) {
    let pointerActivatedAt = 0;
    ["pointerdown", "mousedown", "mouseup", "touchstart"].forEach((eventName) => {
      button.addEventListener(eventName, (event) => stopActionButtonEvent(row, button, event), true);
    });
    button.addEventListener("pointerup", (event) => {
      pointerActivatedAt = Date.now();
      onActivate(event, { keyboard: false });
    }, true);
    button.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " " && event.key !== "ArrowDown") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      onActivate(event, { keyboard: true });
    }, true);
    button.addEventListener("click", (event) => {
      hideActionButtonTooltip();
      if (Date.now() - pointerActivatedAt < 350) {
        stopActionButtonEvent(row, button, event);
        return;
      }
      onActivate(event, { keyboard: event.detail === 0 });
    }, true);
  }

  function hideActionButtonTooltip() {
    document.querySelectorAll(`.${actionTooltipClass}`).forEach((node) => node.remove());
  }

  function closeSessionMoreMenus(exceptMenu = null) {
    document.querySelectorAll(`.${moreMenuClass}`).forEach((menu) => {
      if (menu !== exceptMenu && (!menu.hidden || menu.__codexSessionMoreKeyCleanup)) {
        closeSessionMoreMenu(menu);
      }
    });
  }

  function installSessionMoreMenuKeydown(menu) {
    menu.__codexSessionMoreKeyCleanup?.();
    const onKeyDown = (event) => {
      if (menu.hidden || !menu.isConnected) {
        closeSessionMoreMenu(menu);
        return;
      }
      const items = Array.from(menu.querySelectorAll('button:not(:disabled), [role="menuitem"]:not([aria-disabled="true"])'));
      const index = items.indexOf(document.activeElement);
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeSessionMoreMenu(menu, { refocus: true });
        return;
      }
      if (event.key === "Tab") {
        closeSessionMoreMenu(menu);
        return;
      }
      if (!items.length) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
        event.preventDefault();
        event.stopPropagation();
        let next = items[0];
        if (event.key === "ArrowDown") next = items[(index + 1) % items.length];
        else if (event.key === "ArrowUp") next = items[(index - 1 + items.length) % items.length];
        else if (event.key === "End") next = items[items.length - 1];
        next?.focus({ preventScroll: true });
        return;
      }
      if ((event.key === "Enter" || event.key === " ") && index >= 0) {
        event.preventDefault();
        event.stopPropagation();
        items[index].click();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    menu.__codexSessionMoreKeyCleanup = () => window.removeEventListener("keydown", onKeyDown, true);
  }

  function toggleSessionMoreMenu(row, button, menu, { keyboard = false } = {}) {
    const nextHidden = !menu.hidden;
    closeSessionMoreMenus(menu);
    menu.hidden = nextHidden;
    row.classList.toggle("codex-session-more-open", !menu.hidden);
    button.setAttribute("aria-expanded", String(!menu.hidden));
    if (!menu.hidden) {
      installSessionMoreMenuKeydown(menu);
      if (keyboard) {
        const first = menu.querySelector('button:not(:disabled), [role="menuitem"]:not([aria-disabled="true"])');
        first?.focus({ preventScroll: true });
      }
    } else {
      menu.__codexSessionMoreKeyCleanup?.();
      menu.__codexSessionMoreKeyCleanup = null;
    }
  }

  function installSessionMoreMenuAutoClose(row, menu) {
    const group = menu.__codexSessionMoreGroup || menu.closest?.(`.${actionGroupClass}`);
    let closeTimer = null;
    const closeIfOutside = () => {
      if (menu.hidden) return;
      window.clearTimeout(closeTimer);
      closeTimer = window.setTimeout(() => {
        closeTimer = null;
        if (menu.hidden) return;
        const active = document.activeElement;
        if (group?.matches?.(":hover") || menu.matches?.(":hover") || menu.contains(active)) return;
        closeSessionMoreMenu(menu);
      }, 80);
    };
    group?.addEventListener("pointerleave", closeIfOutside, true);
    menu.addEventListener("pointerleave", closeIfOutside, true);
    menu.addEventListener("focusout", closeIfOutside, true);
    menu.__codexSessionMoreCleanup = () => {
      window.clearTimeout(closeTimer);
      closeTimer = null;
      group?.removeEventListener("pointerleave", closeIfOutside, true);
      menu.removeEventListener("pointerleave", closeIfOutside, true);
      menu.removeEventListener("focusout", closeIfOutside, true);
    };
  }

  function updateSessionMoreMenuDirection(button, menu) {
    menu.classList.remove("codex-session-more-menu-open-up");
    const buttonRect = button.getBoundingClientRect();
    const estimatedMenuHeight = Math.max(80, menu.getBoundingClientRect().height || 76);
    if (buttonRect.bottom + 30 + estimatedMenuHeight > window.innerHeight - 8) {
      menu.classList.add("codex-session-more-menu-open-up");
    }
  }

  function positionSessionMoreMenu(button, menu) {
    const rect = button.getBoundingClientRect();
    const menuWidth = Math.max(104, menu.getBoundingClientRect().width || 104);
    const left = Math.min(window.innerWidth - menuWidth - 8, Math.max(8, rect.right - menuWidth));
    menu.style.left = `${left}px`;
    menu.style.top = `${Math.max(8, rect.bottom + 4)}px`;
  }

  function createSessionMoreMenuItem(label, icon, onActivate) {
    const item = document.createElement("button");
    item.type = "button";
    item.setAttribute("role", "menuitem");
    item.className = "codex-session-more-menu-item";
    item.innerHTML = `<span class="codex-session-more-menu-icon">${sessionRowActionIconMarkup(icon)}</span><span>${escapeHtml(String(label ?? ""))}</span>`;
    item.addEventListener("click", onActivate, true);
    return item;
  }

  function showActionButtonTooltip(button) {
    const label = button.dataset.codexActionLabel || button.getAttribute("aria-label") || "";
    if (!label) return;
    hideActionButtonTooltip();
    const tooltip = document.createElement("div");
    tooltip.className = actionTooltipClass;
    tooltip.setAttribute("data-codex-plus-ext", "builtin-action-tooltip");
    tooltip.textContent = label;
    document.body.appendChild(tooltip);
    const buttonRect = button.getBoundingClientRect();
    const tooltipRect = tooltip.getBoundingClientRect();
    const gap = 8;
    const left = Math.min(
      window.innerWidth - tooltipRect.width - 8,
      Math.max(8, buttonRect.left + buttonRect.width / 2 - tooltipRect.width / 2),
    );
    const top = Math.min(
      window.innerHeight - tooltipRect.height - 8,
      buttonRect.bottom + gap,
    );
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${Math.max(8, top)}px`;
  }

  // 会话行图标按钮的线性图标统一画在 16 栅格上，线宽 1.05、圆角端点：与 Codex
  // 原生「置顶 / 归档」所用 light-16 图标的笔画粗细和墨迹范围一致。原生如果换成
  // 描边图标，syncNativeSessionActionStyle 会按它的 stroke-width 换算后覆盖。
  const sessionActionIconStrokeWidth = "1.05";

  function sessionActionStrokeIconSvg(paths) {
    return `<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="${sessionActionIconStrokeWidth}" stroke-linecap="round" stroke-linejoin="round" data-codex-session-action-icon="stroke">${paths}</svg>`;
  }

  function trashIconSvg() {
    return sessionActionStrokeIconSvg([
      '<path d="M2.5 4.5h11"></path>',
      '<path d="M6 4.5v-1a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1"></path>',
      '<path d="M3.75 4.5v8a1 1 0 0 0 1 1h6.5a1 1 0 0 0 1-1v-8"></path>',
      '<path d="M6.75 7v3.75"></path>',
      '<path d="M9.25 7v3.75"></path>',
    ].join(""));
  }

  function ellipsisIconSvg() {
    return '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="currentColor" data-codex-session-action-icon="fill"><circle cx="3.5" cy="8" r="1.1"></circle><circle cx="8" cy="8" r="1.1"></circle><circle cx="12.5" cy="8" r="1.1"></circle></svg>';
  }

  function configureSvgActionButton(button, label, svg) {
    button.setAttribute("aria-label", label);
    button.dataset.codexActionLabel = label;
    button.removeAttribute("title");
    // 原生按钮的图标包在一层 inner span 里（负责居中），这里保持同样结构，
    // 套用原生类名时 inner span 也一并换成原生的 inner 类名。
    button.innerHTML = `<span class="codex-session-action-inner">${svg}</span>`;
  }

  // Codex 原生按钮的外观由 CSS module 类名 + data-color / data-variant / data-size
  // 等属性共同决定，只抄 className 不够，这些属性要一起带上。
  const nativeSessionActionStyleAttributes = [
    "data-color", "data-variant", "data-size", "data-uniform", "data-pill",
    "data-squircle", "data-icon-size", "data-gutter-size",
  ];
  // 最近一次从原生按钮读到的样式快照；新建的按钮直接套用，不必等悬停。
  let nativeSessionActionStyle = null;

  function nativeSessionIconButtonFromRow(row) {
    for (const button of row?.querySelectorAll?.("button") || []) {
      if (button.closest(`.${actionGroupClass}, [data-codex-plus-ext]`)) continue;
      const label = `${button.getAttribute("aria-label") || ""} ${button.getAttribute("title") || ""}`;
      if (!/(pin|archive|置顶|归档)/i.test(label)) continue;
      // 只认纯图标按钮：归档二次确认的「确认」是带文字的危险色按钮，不能当样板。
      // 原生图标也可能不是内联 svg，等宽（data-uniform）的图标按钮同样可以当样板。
      if ((button.textContent || "").trim()) continue;
      if (!button.querySelector("svg") && !button.hasAttribute("data-uniform")) continue;
      if (button.getAttribute("data-color") === "danger") continue;
      return button;
    }
    return null;
  }

  function nativeSessionIconStrokeWidth(svg) {
    const stroked = svg?.matches?.("[stroke-width]") ? svg : svg?.querySelector?.("[stroke-width]");
    const width = Number.parseFloat(stroked?.getAttribute("stroke-width") || "");
    const viewBoxWidth = Number.parseFloat((svg?.getAttribute("viewBox") || "").trim().split(/[\s,]+/)[2] || "");
    if (!(width > 0) || !(viewBoxWidth > 0)) return "";
    return String(Math.round((width * 16 / viewBoxWidth) * 100) / 100);
  }

  function readNativeSessionActionStyle(button) {
    const className = typeof button?.className === "string" ? button.className.trim() : "";
    if (!className) return null;
    const attributes = {};
    nativeSessionActionStyleAttributes.forEach((name) => {
      if (button.hasAttribute(name)) attributes[name] = button.getAttribute(name);
    });
    const inner = Array.from(button.children).find((child) => child.tagName === "SPAN" && child.querySelector("svg"));
    const innerClassName = typeof inner?.className === "string" ? inner.className.trim() : "";
    const strokeWidth = nativeSessionIconStrokeWidth(button.querySelector("svg"));
    return {
      className, attributes, innerClassName, strokeWidth,
      key: JSON.stringify([className, attributes, innerClassName, strokeWidth]),
    };
  }

  function applyNativeSessionActionStyle(button, style = nativeSessionActionStyle) {
    if (!(button instanceof HTMLElement)) return;
    // 自己的类名（删除 / 更多的识别类）记在 dataset 上，换原生类名时始终保留。
    if (!button.dataset.codexActionClasses) button.dataset.codexActionClasses = button.className;
    if (!style || button.__codexNativeStyleKey === style.key) return;
    button.className = `${style.className} ${button.dataset.codexActionClasses}`;
    nativeSessionActionStyleAttributes.forEach((name) => button.removeAttribute(name));
    Object.entries(style.attributes).forEach(([name, value]) => button.setAttribute(name, value));
    const inner = button.querySelector(".codex-session-action-inner");
    if (inner) inner.className = `codex-session-action-inner ${style.innerClassName}`.trim();
    button.querySelectorAll('svg[data-codex-session-action-icon="stroke"]').forEach((svg) => {
      svg.setAttribute("stroke-width", style.strokeWidth || sessionActionIconStrokeWidth);
    });
    button.setAttribute("data-codex-native-style", "true");
    button.__codexNativeStyleKey = style.key;
  }

  function syncNativeSessionActionStyle(row, creating = false) {
    const native = nativeSessionIconButtonFromRow(row);
    const style = native ? readNativeSessionActionStyle(native) : null;
    const firstSample = !!style && !nativeSessionActionStyle;
    if (style) nativeSessionActionStyle = style;
    if (!nativeSessionActionStyle) return;
    // 置顶区和普通行的原生样式可能不同。首次采样补齐先前无样板的行，
    // 后续只处理悬停行，新建按钮直接用本行样式，避免每换一种样式就重写全侧栏。
    if (creating && !firstSample) return;
    const scope = firstSample ? document : actionGroupFromRow(row);
    scope?.querySelectorAll?.(`.${actionButtonClass}`)
      .forEach((button) => applyNativeSessionActionStyle(button));
  }

  function installNativeSessionActionStyleSync(row) {
    if (row.__codexNativeActionStyleSync) return;
    row.__codexNativeActionStyleSync = true;
    // 原生置顶 / 归档按钮多数只在悬停时挂载，当帧还没渲染出来，等下一帧再读。
    row.addEventListener("pointerenter", () => {
      window.requestAnimationFrame(() => {
        if (row.isConnected) syncNativeSessionActionStyle(row);
      });
    }, { passive: true });
  }

  /**
   * 会话行操作（ctx.registerRowAction / codexPlus.registerRowAction）：placement 为 "inline" 的画成行上常驻的图标按钮，
   * 其余进「…」菜单；surfaces 默认只在侧栏，含 "archived" 的也画在归档页的行上。内置的删除、导出也是这样注册的
   * （见 96-builtin-extensions.js），这里只是宿主。增强总开关关闭时都不显示。
   */
  function sessionRowActionItems(surface = "sidebar") {
    if (codexPlusBackendSettings.enhancementsEnabled === false) return [];
    return codexPlusExtensionItems(codexPlusRegistry.rowActions)
      .filter((item) => (Array.isArray(item.surfaces) && item.surfaces.length ? item.surfaces : ["sidebar"]).includes(surface));
  }

  /** 校验拓展传入的 SVG 图标：只允许完整单一 <svg>…</svg>，优先用 DOMParser 做 XML 白名单校验，拒绝脚本、外链、样式、动画、事件属性、实体编码协议及尾部拼接杂物。 */
  function isSafeCodexPlusSvgMarkup(raw) {
    const text = String(raw ?? "").trim();
    if (!/^<svg[\s>]/i.test(text) || !/<\/svg>$/i.test(text)) return false;
    if (text.toLowerCase().indexOf("</svg>") !== text.length - 6) return false;
    if (/<!(?:doctype|entity|\[cdata\[)/i.test(text) || /<\?/.test(text)) return false;
    const decodeEntities = (value) => String(value ?? "")
      .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
        const code = parseInt(hex, 16);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
      })
      .replace(/&#([0-9]+);?/g, (_, dec) => {
        const code = parseInt(dec, 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
      })
      .replace(/&colon;/gi, ":")
      .replace(/&tab;|&newline;/gi, "");
    const hasDangerousValue = (value) => {
      const decoded = decodeEntities(value);
      const compact = decoded.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
      if (/(?:javascript|vbscript|data|file|http|https):/.test(compact)) return true;
      for (const match of decoded.matchAll(/url\s*\(\s*([^)]*)\)/gi)) {
        const inner = match[1].trim().replace(/^['"]|['"]$/g, "");
        if (!/^#[a-zA-Z0-9_-]+$/.test(inner)) return true;
      }
      return false;
    };
    if (/<(?:script|foreignobject|iframe|object|embed|style|use|image|feimage|animate|animatemotion|animatetransform|set|a|handler|listener|link|meta|base)\b/i.test(text)) return false;
    if (/\bon[a-z]+\s*=/i.test(text)) return false;
    if (/\b(?:href|xlink:href|src|action|formaction|style)\s*=/i.test(text)) return false;
    const decodedCompact = decodeEntities(text).replace(/[\u0000-\u0020]+/g, "").toLowerCase();
    if (/(?:javascript|vbscript|data:text\/html|data:image\/svg)/.test(decodedCompact)) return false;
    if (typeof DOMParser === "function") {
      try {
        const doc = new DOMParser().parseFromString(text, "image/svg+xml");
        const root = doc?.documentElement;
        if (!root || (root.localName || root.tagName || "").toLowerCase() !== "svg") return false;
        if (doc.querySelector("parsererror")) return false;
        const allowedTags = new Set([
          "svg", "g", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon",
          "defs", "lineargradient", "radialgradient", "stop", "clippath", "mask", "title", "desc",
          "symbol", "pattern", "filter", "fegaussianblur", "feoffset", "feblend", "fecolormatrix",
          "fecomponenttransfer", "fefunca", "fefuncr", "fefuncg", "fefuncb", "fecomposite", "femerge", "femergenode",
          "text", "tspan",
        ]);
        for (const node of [root, ...root.querySelectorAll("*")]) {
          const tag = (node.localName || node.tagName || "").toLowerCase();
          if (!allowedTags.has(tag)) return false;
          for (const attr of Array.from(node.attributes || [])) {
            const name = (attr.name || "").toLowerCase();
            const val = attr.value || "";
            if (name.startsWith("on") || name === "style" || name === "href" || name === "xlink:href" || name === "src") return false;
            if (name === "xmlns" || name.startsWith("xmlns:")) {
              if (!/^https?:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink)$/i.test(val.trim())) return false;
              continue;
            }
            if (hasDangerousValue(val)) return false;
          }
        }
      } catch {
        return false;
      }
    }
    return true;
  }

  /** 行内按钮的图标：校验通过的 SVG 原样用，其余当文字字形转义。 */
  function sessionRowActionIconMarkup(icon) {
    const text = String(icon ?? "").trim();
    // 同一批侧栏行共用图标。只复用已经通过 XML 白名单的完整字符串，换图标仍重新校验。
    const reusable = typeof DOMParser === "function" && text.length <= 8192 && /^<svg[\s>]/i.test(text);
    const checked = reusable ? (sessionRowActionIconMarkup.checked ??= new Set()) : null;
    if (checked?.has(text)) return text;
    if (isSafeCodexPlusSvgMarkup(text)) {
      if (checked) {
        if (checked.size >= 16) checked.delete(checked.values().next().value);
        checked.add(text);
      }
      return text;
    }
    const glyph = (text || "◇").replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
    return `<span class="codex-session-action-glyph">${glyph}</span>`;
  }

  /** 拓展行操作的回调参数。归档页的行未必读得到会话 id，resolve() 必要时问 Codex++ 按标题找。 */
  function sessionRowActionContext(row, extra = {}) {
    const archived = extra.archived === true;
    const ref = archived ? archivedRefFromRow(row) : sessionRefFromRow(row);
    return {
      row,
      session_id: ref.session_id,
      host_id: ref.host_id,
      title: ref.title || row.getAttribute?.("data-app-action-sidebar-thread-title") || "",
      archived,
      resolve: () => (archived ? resolveArchivedThread(row) : Promise.resolve(sessionRefFromRow(row))),
      close: () => closeSessionMoreMenus(),
      ...extra,
    };
  }

  function attachButton(row, pendingLayouts) {
    const actions = sessionRowActionItems();
    if (!actions.length) {
      if (actionGroupFromRow(row)) removeActionGroups(row);
      if (row.dataset.codexDeleteRow !== "false") row.dataset.codexDeleteRow = "false";
      return;
    }
    // 只有本机限定项和自绘项需要在挂载时核对宿主。普通操作在点击时读取当前会话。
    const needsHost = actions.some((item) => item.localOnly || typeof item.render === "function");
    const ref = sessionRefFromRow(row, { idOnly: !needsHost });
    const uncreated = !ref.session_id && isClientNewThreadId(row.getAttribute("data-app-action-sidebar-thread-id"));
    const items = actions.filter((item) => (ref.session_id && (!item.localOnly || ref.host_id === "local"))
      || (uncreated && item.scriptKey === "builtin:session-delete"));
    const inlineItems = items.filter((item) => item.placement === "inline");
    // 原生侧栏会复用同一个行节点，自绘项的闭包必须随归属一起重建。
    const menuItems = items.filter((item) => item.placement !== "inline");
    const moreMenuKey = menuItems
      .map((item) => typeof item.render === "function"
        ? JSON.stringify([item.id, ref.host_id, ref.session_id]) : `ext:${item.id}`).join("|");
    const inlineKey = inlineItems.map((item) => item.id).join("|");
    const needsMoreMenu = !!moreMenuKey;
    if (!inlineItems.length && !needsMoreMenu) {
      removeActionGroups(row);
      if (row.dataset.codexDeleteRow !== "false") row.dataset.codexDeleteRow = "false";
      return;
    }
    const existingGroup = actionGroupFromRow(row);
    const existingMoreButton = existingGroup?.querySelector(`.${moreButtonClass}`);
    const groupReady = existingGroup?.dataset.codexActionGroupVersion === codexActionGroupVersion;
    // 同一 ID 的拓展热更新也会替换注册对象，旧按钮不能继续调用旧脚本。
    const unchanged = (previous, next) => !previous || (previous.length === next.length
      && next.every((item, i) => item === previous[i]));
    const inlineReady = existingGroup?.dataset.codexInlineActionKey === inlineKey
      && unchanged(existingGroup.__codexInlineActions, inlineItems) && !sessionInlineActionsMissing(existingGroup);
    const existingMenu = existingGroup?.__codexSessionMoreMenu;
    if (groupReady && inlineReady && needsMoreMenu === !!existingMoreButton) {
      if (!needsMoreMenu) return;
      if (existingMenu?.isConnected && existingMenu.__codexSessionMoreRow === row
          && existingMenu.__codexSessionMoreGroup === existingGroup) {
        if (existingGroup.dataset.codexMoreMenuKey === moreMenuKey
            && unchanged(existingGroup.__codexMenuActions, menuItems)) return;
        // 只更新挂在 body 下的菜单。行内按钮、悬停监听和已测好的标题宽度均可保留。
        existingGroup.dataset.codexMoreMenuKey = "";
        disposeSessionMoreMenu(existingMenu, { itemsOnly: true });
        appendCodexPlusExtensionRowActions(existingMenu, row, existingMoreButton, items, ref);
        existingGroup.__codexMenuActions = menuItems;
        existingGroup.dataset.codexMoreMenuKey = moreMenuKey;
        return;
      }
    }
    removeActionGroups(row);
    syncNativeSessionActionStyle(row, true);
    if (row.dataset.codexDeleteRow !== "true") row.dataset.codexDeleteRow = "true";
    const group = document.createElement("div");
    group.className = actionGroupClass;
    group.setAttribute("data-codex-plus-ext", "session-actions");
    group.dataset.codexActionGroupVersion = codexActionGroupVersion;
    group.dataset.codexMoreMenuKey = moreMenuKey;
    group.dataset.codexInlineActionKey = inlineKey;
    group.__codexInlineActions = inlineItems;
    group.__codexMenuActions = menuItems;
    if (needsMoreMenu) {
      const moreButton = document.createElement("button");
      moreButton.type = "button";
      moreButton.className = `${actionButtonClass} ${moreButtonClass}`;
      moreButton.setAttribute("aria-haspopup", "menu");
      moreButton.setAttribute("aria-expanded", "false");
      configureSvgActionButton(moreButton, "更多操作", ellipsisIconSvg());
      applyNativeSessionActionStyle(moreButton);
      const moreMenu = document.createElement("div");
      moreMenu.className = moreMenuClass;
      moreMenu.setAttribute("data-codex-plus-ext", "session-more-menu");
      moreMenu.setAttribute("role", "menu");
      moreMenu.hidden = true;
      appendCodexPlusExtensionRowActions(moreMenu, row, moreButton, items, ref);
      const openMoreMenu = (event, { keyboard = false } = {}) => {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        if (!keyboard) releaseDeleteFocus(row, moreButton);
        hideActionButtonTooltip();
        toggleSessionMoreMenu(row, moreButton, moreMenu, { keyboard });
        if (!moreMenu.hidden) {
          positionSessionMoreMenu(moreButton, moreMenu);
          updateSessionMoreMenuDirection(moreButton, moreMenu);
        }
      };
      installMoreButtonEvents(row, moreButton, openMoreMenu);
      group.appendChild(moreButton);
      moreMenu.__codexSessionMoreRow = row;
      moreMenu.__codexSessionMoreGroup = group;
      group.__codexSessionMoreMenu = moreMenu;
      document.body.appendChild(moreMenu);
      installSessionMoreMenuAutoClose(row, moreMenu);
    }
    inlineItems.forEach((item) => {
      const button = document.createElement("button");
      button.type = "button";
      // 拓展自己的类名在套原生样式之前加上，换原生类名时一并保留。
      button.className = [actionButtonClass, ...String(item.className || "").split(/\s+/).filter(Boolean)].join(" ");
      button.setAttribute("data-codex-plus-row-action", item.id);
      const label = String(item.label || item.id);
      configureSvgActionButton(button, label, sessionRowActionIconMarkup(item.icon));
      if (typeof item.onMount === "function") {
        runCodexPlusExtensionCallback(item.scriptKey, "rowAction.onMount", () => item.onMount({ button, row, session_id: ref.session_id }));
      }
      applyNativeSessionActionStyle(button);
      const activate = (event) => {
        const currentButton = event.currentTarget || button;
        stopActionButtonEvent(row, currentButton, event);
        if (typeof item.onActivate !== "function") return;
        runCodexPlusExtensionCallback(item.scriptKey, "rowAction.onActivate", () =>
          item.onActivate(sessionRowActionContext(row, { button: currentButton, event })));
      };
      // 直接保留 onMount 见到的按钮和监听。逐个定时克隆既会丢掉拓展监听，又让每次替换都清查所有菜单。
      installActionButtonEvents(row, button, activate);
      group.appendChild(button);
    });
    row.appendChild(group);
    installNativeSessionActionStyleSync(row);
    if (pendingLayouts) pendingLayouts.push({ row, group });
    else syncActionGroupLayout(row, group);
  }

  function tryAttachButton(row, pendingLayouts) {
    try {
      attachButton(row, pendingLayouts);
    } catch (error) {
      window.__codexSessionDeleteAttachButtonFailures = window.__codexSessionDeleteAttachButtonFailures || [];
      window.__codexSessionDeleteAttachButtonFailures.push(String(error?.stack || error));
    }
  }

  function reactArchivedThreadFromNode(node) {
    const reactKey = Object.keys(node).find((key) => key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$"));
    let fiber = reactKey ? node[reactKey] : null;
    for (let depth = 0; fiber && depth < 20; depth += 1, fiber = fiber.return) {
      const props = fiber.memoizedProps || fiber.pendingProps || {};
      const thread = props.archivedThread || props.children?.props?.archivedThread;
      if (thread?.id || thread?.sessionId || thread?.hostId || thread?.host_id) return thread;
    }
    return null;
  }

  function archivedThreadFromRow(row) {
    for (const node of [row, ...row.querySelectorAll("*")]) {
      const thread = reactArchivedThreadFromNode(node);
      if (thread) return thread;
    }
    return null;
  }

  function archivedRefFromRow(row) {
    const archivedThread = archivedThreadFromRow(row);
    // 归档行的测试标识和操作按钮链接都不是会话 ID。主机线索即使缺少 ID 也要保留。
    const sidebar = row.getAttribute("data-app-action-sidebar-thread-id") ? sessionRefFromRow(row) : null;
    const hosts = new Set([
      archivedThread?.hostId, archivedThread?.host_id, sidebar?.host_id,
      row.getAttribute("data-app-action-sidebar-thread-host-id"),
    ].filter(Boolean));
    const ids = [
      archivedThread?.sessionId, archivedThread?.id, sidebar?.session_id,
      row.getAttribute("data-session-id"), row.getAttribute("data-sidebar-archive-thread-id"),
    ].filter(Boolean);
    if (hosts.size > 1 || new Set(ids.map((id) => String(id).replace(/^local:/, ""))).size > 1) {
      return { session_id: "", title: "" };
    }
    const [host] = hosts;
    if (ids.length) {
      return {
        session_id: ids[0],
        title: archivedThread?.title || sidebar?.title || row.querySelector(".truncate.text-base")?.textContent?.trim() || "Untitled session",
        ...(host ? { host_id: host } : {}),
      };
    }
    const titleNode = row.querySelector(".truncate.text-base, [data-thread-title]");
    const title = (titleNode?.getAttribute("data-thread-title") || titleNode?.textContent || "").trim();
    return { session_id: "", title, host_id: host };
  }

  async function resolveArchivedThread(row) {
    const ref = archivedRefFromRow(row);
    if (ref.session_id || !ref.title || (ref.host_id && ref.host_id !== "local")) return ref;
    const resolved = await postJson("/archived-thread", { title: ref.title });
    const current = archivedRefFromRow(row);
    if (!row.isConnected || current.session_id || current.title !== ref.title || current.host_id !== ref.host_id) return ref;
    return resolved?.session_id && resolved.title === ref.title ? resolved : ref;
  }

  function stopArchivedButtonEvent(event) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
  }

  /** 归档页的行：surfaces 含 "archived" 的会话行操作画成「取消归档」旁的文字按钮。 */
  function attachArchivedPageDeleteButton(row) {
    const items = sessionRowActionItems("archived");
    row.querySelectorAll("[data-codex-archive-row-action]").forEach((button) => button.remove());
    row.dataset.codexArchiveDeleteRow = "false";
    if (!items.length) return;
    const unarchiveButton = Array.from(row.querySelectorAll("button")).find((button) => /^(?:取消归档|Unarchive)$/i.test((button.textContent || "").trim()));
    if (!unarchiveButton) return;
    row.dataset.codexArchiveDeleteRow = "true";
    row.dataset.codexArchiveRowActionsVersion = codexArchiveRowActionsVersion;
    let insertionPoint = unarchiveButton;
    items.forEach((item) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = ["codex-archive-delete-all", "codex-archive-row-button", ...String(item.className || "").split(/\s+/).filter(Boolean)].join(" ");
      button.setAttribute("data-codex-plus-ext", item.scriptKey || "builtin-archive-action");
      button.dataset.codexArchiveRowAction = item.id;
      button.textContent = String(item.label || item.id);
      ["pointerdown", "mousedown", "mouseup", "touchstart"].forEach((eventName) => {
        button.addEventListener(eventName, stopArchivedButtonEvent, true);
      });
      button.addEventListener("click", (event) => {
        stopArchivedButtonEvent(event);
        if (typeof item.onActivate !== "function") return;
        runCodexPlusExtensionCallback(item.scriptKey, "rowAction.onActivate", () =>
          item.onActivate(sessionRowActionContext(row, { archived: true, button, event })));
      }, true);
      insertionPoint.insertAdjacentElement("afterend", button);
      insertionPoint = button;
    });
  }

  function conversationRoot() {
    const scope = document.querySelector('[data-app-shell-active-page="true"]') || document;
    for (const selector of [".thread-scroll-container", "main", '[role="main"]']) {
      const root = scope.matches?.(selector) ? scope : scope.querySelector(selector);
      if (root) return root;
    }
    return null;
  }

  function nodeOrAncestorLooksLikeCodexUserBubble(node) {
    if (node.nodeType !== 1) return false;
    const className = String(node.className || "");
    if (className.includes("bg-token-foreground/5") && node.parentElement?.classList?.contains("items-end")) return true;
    const bubble = node.closest?.("[class*='bg-token-foreground/5']");
    return !!bubble?.parentElement?.classList?.contains("items-end");
  }

  function nodeLooksLikeCodexUserBubble(node) {
    if (nodeOrAncestorLooksLikeCodexUserBubble(node)) return true;
    return !!node.querySelector?.(".group.flex.w-full.flex-col.items-end.justify-end.gap-1 > [class*='bg-token-foreground/5']");
  }

  function scrollerViewportTop(scroller) {
    if (scroller === document.scrollingElement || scroller === document.documentElement || scroller === document.body) return 0;
    return scroller.getBoundingClientRect().top;
  }

  function nearestScrollableAncestor(node) {
    for (let current = node?.parentElement; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (/(auto|scroll)/.test(style.overflowY) && current.scrollHeight > current.clientHeight) return current;
    }
    const root = conversationRoot();
    return root?.matches(".thread-scroll-container") ? root : document.scrollingElement || document.documentElement;
  }

  // 旧版（26.9xx 之前）内容容器类名清单。保留它当候选之一，但**不再当唯一判据**：
  // 新版 Codex 把 `max-w-(--thread-content-max-width)` 换成了 `max-w-(--thread-body-max-width)`，
  // `pb-8` 也并入 `has-[[…]]:pb-0` 的条件组合，全等匹配必然归零（issue #2258）。
  const conversationViewContentClasses = [
    "mx-auto",
    "w-full",
    "max-w-(--thread-content-max-width)",
    "px-toolbar",
    "relative",
    "flex",
    "shrink-0",
    "flex-col",
    "pb-8",
  ];
  const conversationViewComposerClasses = [
    "relative",
    "z-10",
    "flex",
    "flex-col",
    "mx-auto",
    "w-full",
    "max-w-(--thread-content-max-width)",
    "px-toolbar",
  ];
  // Codex 把中间栏宽度的工具类写成 `max-w-(--thread-<用途>-max-width)`，用途词换过好几轮
  // （content → body、content-responsive…）。所以只钉住「结构」——`max-w-(--thread-*-max-width)`
  // 这个形状本身——而不是某个具体用途词。哈希类名（`_shell_151xi_3` 那类）一律不写死。
  const conversationViewThreadWidthTokenPattern = /^(?:[a-z-]+:)*max-w-\(--thread-[a-z-]+-max-width\)$/;
  // 内容容器的新版稳定锚点。它是虚拟列表宿主（data-mcp-app-portal-target 同节点），
  // 由 Codex 自己维护在滚动容器内部，比类名抗改。选择器统一登记在 00-prelude.js 的
  // selectors 表里，不在这里另起一份。
  const conversationViewContentAnchorSelector = selectors.conversationViewContentAnchor;
  const conversationViewScrollContainerSelector = selectors.conversationViewScrollContainer;
  // 页脚包裹层同样带 `max-w-(--thread-…-max-width)`，会被结构候选误当成内容容器。
  // 用 Codex 自己的页脚标记把它排掉。
  const conversationViewFooterSelector = selectors.conversationViewFooter;
  const conversationViewPaneBoundarySelector = "#app-shell-sidebar, .app-shell-left-panel, .sidebar-navigation, nav[data-app-navigation-rail], [data-summary-panel-variant]";
  // 两侧留白：Codex 的 `--padding-toolbar` 是 `calc(var(--spacing) * 2)`（= 8px * 2）。
  // 仅在拿不到父节点 computed style 时作为回落的单侧留白。
  const conversationViewSideInset = 8;
  const conversationViewState = {
    contentEl: null,
    composerEl: null,
    rafId: 0,
    settleFramesLeft: 0,
    composing: false,
    mo: null,
    ro: null,
    pollId: 0,
    runtimeStarted: false,
    moObserved: false,
    targetsReported: false,
    observed: new Set(),
    elements: new Set(),
  };

  function conversationViewTokenSet(el) {
    return new Set(String(el?.className || "").split(/\s+/).filter(Boolean));
  }

  function conversationViewHasAllClasses(el, classes) {
    const set = conversationViewTokenSet(el);
    return classes.every((cls) => set.has(cls));
  }

  function conversationViewFindByClasses(classes, root, accept) {
    // 两套旧版容器都带 mx-auto。先由浏览器筛选，避免逐个拆分长会话里的类名。
    return Array.from(root?.querySelectorAll(".mx-auto") || [])
      .find((el) => el.tagName === "DIV" && conversationViewHasAllClasses(el, classes) && accept(el)) || null;
  }

  // 结构性判定：居中 + 满宽 + 线程宽度工具类。不依赖任何具体用途词或哈希类名。
  function conversationViewLooksLikeThreadWidthBox(el) {
    if (el?.tagName !== "DIV") return false;
    const set = conversationViewTokenSet(el);
    if (!set.has("mx-auto") || !set.has("w-full")) return false;
    for (const token of set) {
      if (conversationViewThreadWidthTokenPattern.test(token)) return true;
    }
    return false;
  }

  // 页脚包裹层**自身**也带宽度工具类，所以这里不仅要排掉它的后代，还要排掉它本身。
  function conversationViewIsInsideFooter(el) {
    if (!el) return false;
    try {
      return el.matches?.(conversationViewFooterSelector) === true
        || el.closest?.(conversationViewFooterSelector) != null;
    } catch (_) {
      return false;
    }
  }

  function conversationViewVisible(el) {
    return !el.closest?.('[data-app-shell-active-page="false"], [data-codex-inactive-chat-pane]')
      && (typeof visibleElement !== "function" || visibleElement(el));
  }

  function conversationViewScrollContainer() {
    const scrollers = Array.from(document.querySelectorAll(conversationViewScrollContainerSelector))
      .filter(conversationViewVisible);
    // 多个可见会话没有可靠的当前目标，不把任一 pane 当成整页正文。
    return scrollers.length === 1 ? scrollers[0] : null;
  }

  function conversationViewSafeWidthTarget(el, scope) {
    if (!el || !scope || el === scope || !scope.contains?.(el)) return false;
    if (scope.matches?.(conversationViewScrollContainerSelector)
        && el.closest?.(conversationViewScrollContainerSelector) !== scope) return false;
    return conversationViewSafeWidthNode(el);
  }

  function conversationViewSafeWidthNode(el) {
    if (!el) return false;
    if (["MAIN", "ASIDE", "NAV", "HEADER", "BODY", "HTML"].includes(el.tagName)) return false;
    if (el.closest?.(`${conversationViewPaneBoundarySelector}, [data-codex-plus-ext], [data-virtualized-turn]`)) return false;
    // CSS 变量可继承给整棵布局树；包含其他 pane 的祖先不能改 width/margin/left。
    // composer 内的状态提示也会用 aside，不能仅按语义标签把它误判为侧栏。
    return !el.querySelector?.(`${conversationViewPaneBoundarySelector}, .thread-scroll-container`);
  }

  function conversationViewSamePane(scroller, el) {
    if (scroller.contains?.(el)) return el.closest?.(conversationViewScrollContainerSelector) === scroller;
    if (el.closest?.(conversationViewScrollContainerSelector)) return false;
    if (el.parentElement === scroller.parentElement && el.parentElement !== document.body) return true;
    for (let pane = scroller.parentElement; pane && pane !== document.body; pane = pane.parentElement) {
      if (!pane.contains?.(el)) continue;
      return !pane.querySelector?.(conversationViewPaneBoundarySelector);
    }
    return false;
  }

  function conversationViewFootersFor(scroller) {
    return Array.from(document.querySelectorAll(conversationViewFooterSelector)).filter((footer) => {
      if (!conversationViewVisible(footer)) return false;
      return !footer.closest?.(`${conversationViewPaneBoundarySelector}, [data-codex-plus-ext]`) && conversationViewSamePane(scroller, footer);
    });
  }

  function conversationViewFindNativeComposer(scroller) {
    const roots = Array.from(document.querySelectorAll("[data-codex-composer-root]"))
      .filter((el) => conversationViewVisible(el)
        && !el.closest?.(`${conversationViewPaneBoundarySelector}, [data-codex-plus-ext]`) && (!scroller || conversationViewSamePane(scroller, el)));
    if (roots.length !== 1) return null;
    const root = roots[0];
    const accept = (el) => conversationViewLooksLikeThreadWidthBox(el) && conversationViewSafeWidthNode(el)
      && !el.matches?.(conversationViewFooterSelector) && !el.querySelector?.(conversationViewContentAnchorSelector);
    const inside = [root, ...root.querySelectorAll(".mx-auto")].find(accept);
    if (inside) return inside;
    // 原生 composer 锚点可能在宽度宿主内部；只爬到局部宿主，不收窄含正文的布局。
    for (let host = root.parentElement; host && host !== document.body; host = host.parentElement) {
      if (accept(host)) return host;
      if (host.matches?.(conversationViewScrollContainerSelector) || host.querySelector?.(conversationViewScrollContainerSelector)) break;
    }
    return null;
  }

  function conversationViewCollectThreadWidthBoxes(root) {
    if (!root?.querySelectorAll) return [];
    return Array.from(root.querySelectorAll(".mx-auto")).filter(conversationViewLooksLikeThreadWidthBox);
  }

  /**
   * 按候选顺序找内容容器，任一候选命中即返回。
   *
   * 候选链刻意从「最精确」排到「最宽松」：
   * 所有候选都必须在唯一的会话滚动区内，并排除布局祖先：
   *   1. Codex 自己的 data-* 锚点（避免先遍历整段消息）；
   *   2. 旧版类名全等；
   *   3. 结构判定（滚动容器内、居中满宽、带 thread 宽度工具类）；
   *   4. #2085 报告里提到的兜底：两处类名都没命中时，按 CSS 变量反查宿主节点。
   *
   * 顺序不能反：结构判定会把页脚包裹层也算进来，而它和内容容器在同一棵子树里。
   */
  function conversationViewFindContentEl(scroller = conversationViewScrollContainer()) {
    if (!scroller) return null;
    const accept = (el) => conversationViewSafeWidthTarget(el, scroller) && !conversationViewIsInsideFooter(el)
      && !el.querySelector?.(conversationViewFooterSelector);
    const anchored = Array.from(scroller.querySelectorAll(conversationViewContentAnchorSelector)).find(accept);
    if (anchored) return anchored;
    const legacy = conversationViewFindByClasses(conversationViewContentClasses, scroller, accept);
    if (legacy) return legacy;
    const structural = conversationViewCollectThreadWidthBoxes(scroller)
      // 页脚包裹层（data-thread-scroll-footer）也带同样的宽度工具类，必须排掉。
      .find(accept);
    if (structural) return structural;
    return conversationViewFindByThreadWidthVariable(scroller, accept);
  }

  function conversationViewFindComposerEl(scroller = conversationViewScrollContainer()) {
    if (!scroller) {
      // 首页没有消息 scroller；只用明确的原生 composer 锚点，不能全页猜宽度变量。
      if (Array.from(document.querySelectorAll(conversationViewScrollContainerSelector))
          .some(conversationViewVisible)) return null;
      const native = conversationViewFindNativeComposer(null);
      if (native) return native;
      const legacy = Array.from(document.querySelectorAll(".mx-auto")).filter((el) =>
        el.tagName === "DIV" && conversationViewHasAllClasses(el, conversationViewComposerClasses)
        && conversationViewVisible(el) && conversationViewSafeWidthNode(el)
        && !conversationViewIsInsideFooter(el) && el.querySelector?.('textarea, [contenteditable="true"]'));
      return legacy.length === 1 ? legacy[0] : null;
    }
    // 页脚包裹层带的是和作曲器同一套工具类，会被旧清单全等命中，所以要排除它。
    const footers = conversationViewFootersFor(scroller);
    if (footers.length > 1) return null;
    const footer = footers[0];
    const accept = (el) => conversationViewSafeWidthTarget(el, footer || scroller)
      && !el.matches?.(conversationViewFooterSelector) && !conversationViewIsContentCandidate(el);
    // 新版作曲器在页脚包裹层内部——页脚自身也是 max-w 盒子，得往里再找一层。
    const insideFooter = conversationViewCollectThreadWidthBoxes(footer).find(accept);
    if (insideFooter) return insideFooter;
    if (footer) return conversationViewFindByThreadWidthVariable(footer, (el) => el !== footer && accept(el));
    const native = conversationViewFindNativeComposer(scroller);
    if (native) return native;
    // 保留同一会话内的旧类名；无 footer 的新版结构还必须包含明确编辑器。
    const legacy = conversationViewFindByClasses(conversationViewComposerClasses, scroller, (el) => accept(el) && !conversationViewIsInsideFooter(el));
    if (legacy) return legacy;
    return conversationViewCollectThreadWidthBoxes(scroller).find((el) => accept(el)
      && !conversationViewIsInsideFooter(el) && !el.querySelector?.(conversationViewContentAnchorSelector)
      && el.querySelector?.('textarea, [contenteditable="true"]')) || null;
  }

  // 内容容器的判定（锚点或全等类名），供作曲器查找排除同形节点用。
  function conversationViewIsContentCandidate(el) {
    if (!el) return false;
    if (el.matches?.(conversationViewContentAnchorSelector)) return true;
    return conversationViewHasAllClasses(el, conversationViewContentClasses);
  }

  // 兜底：类名全不对时，看计算样式里 Codex 是否在该节点上定义了线程宽度变量。
  // 变量名只按 `--thread-*-max-width` 这个形状匹配，同样不绑具体用途词。
  // accept 为 null 时默认排除页脚内部节点（内容容器的用法）；作曲器查找会传自己的判定。
  function conversationViewFindByThreadWidthVariable(root, accept = null) {
    // CSS 变量会继承，兜底只检查会话内部，不能收窄整个应用外层。
    if (!root?.querySelectorAll || root === document) return null;
    // 切换时布局锚点可能尚未挂载。消息里的卡片、代码块会继承宽度变量，
    // 不能把它们当成宿主，也不应为每个后代求一次计算样式。
    const pending = [root];
    while (pending.length) {
      const el = pending.pop();
      if (el !== root && el.matches?.("[data-virtualized-turn], [data-codex-plus-ext], .thread-scroll-container")) continue;
      for (let i = el.children.length - 1; i >= 0; i--) pending.push(el.children[i]);
      if (el === root || el.tagName !== "DIV") continue;
      if (accept ? !accept(el) : conversationViewIsInsideFooter(el)) continue;
      try {
        const style = getComputedStyle(el);
        // --thread-* 在后代继承，不代表该节点自身受 max-width 约束（#2414）。
        if (!style.maxWidth || style.maxWidth === "none") continue;
        for (const name of conversationViewThreadWidthCustomProperties(style)) {
          if (String(style.getPropertyValue(name) || "").trim()) return el;
        }
      } catch (_) {
        continue;
      }
    }
    return null;
  }

  function conversationViewThreadWidthCustomProperties(style) {
    // CSSStyleDeclaration 的索引属性在 Chromium 里可用；拿不到时退回固定候选名，
    // 保证兜底在受限环境（测试夹具）里也不会抛。
    const names = [];
    const length = Number(style?.length) || 0;
    for (let index = 0; index < length; index += 1) {
      const name = style[index];
      if (typeof name === "string" && name.startsWith("--thread-") && name.endsWith("-max-width")) names.push(name);
    }
    if (!names.length) names.push("--thread-body-max-width", "--thread-content-max-width");
    return names;
  }

  function removeLegacyCodexServiceTierBadges() {
    document.querySelectorAll(`[data-codex-service-tier-badge="true"]`).forEach((badge) => badge.remove());
  }

  function codexNativeFastMenuProps(trigger) {
    const key = Object.keys(trigger).find((name) => name.startsWith("__reactFiber$"));
    const ancestors = new Set();
    let fiber = trigger[key];
    for (let depth = 0; fiber && depth < 512; depth += 1, fiber = fiber.return) {
      ancestors.add(fiber);
      if (fiber.alternate) ancestors.add(fiber.alternate);
      if (fiber.tag === 3) break;
    }
    // DOM 的 fiber 引用可能落在旧分支；只读取 root.current 上已提交的菜单。
    let current = fiber?.stateNode?.current, props = null, budget = 1024;
    while (current && ancestors.has(current) && budget-- > 0) {
      const candidate = current.memoizedProps;
      if (Array.isArray(candidate?.serviceTierOptions)
          && Object.hasOwn(candidate, "selectedServiceTier")) props = candidate;
      if (current.stateNode === trigger) return props;
      let child = current.child;
      while (child && !ancestors.has(child) && budget-- > 0) child = child.sibling;
      current = child;
    }
    return null;
  }

  function codexNativeFastShortcutState(trigger) {
    if (!trigger?.isConnected || !trigger.matches("[data-codex-intelligence-trigger], [data-composer-navigation-target='reasoning']")
        || !trigger.closest("[data-codex-composer-root], .composer-footer, .composer-surface-chrome")
        || trigger.closest('[data-app-shell-active-page]')?.getAttribute("data-app-shell-active-page") === "false"
        || !trigger.getClientRects().length) return null;
    // shortcut: 依赖原生菜单 props；上游变更接口时隐藏入口，再更新适配。
    const props = codexNativeFastMenuProps(trigger);
    if (!props || typeof props.onSelectServiceTier !== "function") return null;
    const options = props.serviceTierOptions.filter((option) => option && option.disabled !== true
      && (option.value == null || option.iconKind === "fast" || option.iconKind === "ultrafast"));
    const index = options.findIndex((option) => option.value === props.selectedServiceTier);
    if (options.length < 2 || index < 0) return null;
    return {
      props, selected: options[index], next: options[(index + 1) % options.length],
      disabled: trigger.disabled || trigger.getAttribute("aria-busy") === "true"
        || props.disabled === true || props.serviceTierOptionsLoading === true,
    };
  }

  function activateCodexNativeFastShortcut(event) {
    event.preventDefault();
    event.stopPropagation();
    if (!codexPlusBackendSettingsLoaded || codexPlusBackendSettings.enhancementsEnabled === false) return;
    const badge = event.currentTarget;
    const state = codexNativeFastShortcutState(badge.previousElementSibling);
    if (!state || state.disabled) return;
    try {
      // 沿用原生菜单回调，由原生处理权限、乐观更新、持久化和失败回退。
      Promise.resolve(state.props.onSelectServiceTier(state.next.value)).catch(() => {
        showToast("速度切换失败，请在原生模型菜单中重试");
      }).finally(scheduleScan);
    } catch {
      showToast("速度切换失败，请在原生模型菜单中重试");
    }
  }

  function refreshCodexNativeFastShortcuts() {
    const selector = "[data-codex-native-fast-shortcut]";
    const retained = new Set();
    if (codexPlusBackendSettingsLoaded && codexPlusBackendSettings.enhancementsEnabled !== false) {
      document.querySelectorAll("[data-codex-intelligence-trigger], [data-composer-navigation-target='reasoning']").forEach((trigger) => {
        const state = codexNativeFastShortcutState(trigger);
        if (!state) return;
        let badge = trigger.nextElementSibling;
        if (!badge?.matches(selector)) {
          badge = document.createElement("button");
          badge.type = "button";
          badge.className = codexServiceTierBadgeClass;
          badge.setAttribute("data-codex-native-fast-shortcut", "");
          badge.setAttribute("data-codex-plus-ext", "native-fast-shortcut");
          badge.addEventListener("pointerdown", (event) => event.preventDefault());
          badge.addEventListener("click", activateCodexNativeFastShortcut);
          badge.addEventListener("focus", refreshCodexNativeFastShortcuts);
          trigger.after(badge);
        }
        const label = state.selected.iconKind === "ultrafast" ? "Ultrafast"
          : state.selected.iconKind === "fast" ? "Fast" : "Standard";
        const nextLabel = state.next.iconKind === "ultrafast" ? "Ultrafast"
          : state.next.iconKind === "fast" ? "Fast" : "Standard";
        const text = `⚡ ${label}`;
        const title = `当前速度：${label}；点击切换至 ${nextLabel}`;
        if (badge.textContent !== text) badge.textContent = text;
        if (badge.title !== title) {
          badge.title = title;
          badge.setAttribute("aria-label", title);
        }
        if (badge.disabled !== !!state.disabled) badge.disabled = !!state.disabled;
        retained.add(badge);
      });
    }
    document.querySelectorAll(selector).forEach((badge) => {
      if (!retained.has(badge)) badge.remove();
    });
  }

  window.__codexPlusNativeFastShortcutCleanup?.();
  const onCodexNativeFastMenuAction = (event) => {
    if (event.type === "keydown" && !["Enter", " "].includes(event.key)) return;
    if (event.target?.closest?.('[role="menuitem"], [role="menuitemradio"], [role="option"]')
        && document.querySelector("[data-codex-native-fast-shortcut]")) scheduleScan();
  };
  for (const type of ["pointerup", "click", "keydown"]) {
    document.addEventListener(type, onCodexNativeFastMenuAction, true);
  }
  window.__codexPlusNativeFastShortcutCleanup = () => {
    for (const type of ["pointerup", "click", "keydown"]) {
      document.removeEventListener(type, onCodexNativeFastMenuAction, true);
    }
    document.querySelectorAll("[data-codex-native-fast-shortcut]").forEach((badge) => badge.remove());
  };

  function conversationViewRememberOriginals(el) {
    if (!el) return;
    conversationViewState.elements.add(el);
    const original = {
      width: el.style.width || "",
      maxWidth: el.style.maxWidth || "",
      marginLeft: el.style.marginLeft || "",
      marginRight: el.style.marginRight || "",
      left: el.style.left || "",
      transform: el.style.transform || "",
      boxSizing: el.style.boxSizing || "",
    };
    if (!("codexPlusConversationViewOriginalWidth" in el.dataset)) el.dataset.codexPlusConversationViewOriginalWidth = original.width;
    if (!("codexPlusConversationViewOriginalMaxWidth" in el.dataset)) el.dataset.codexPlusConversationViewOriginalMaxWidth = original.maxWidth;
    if (!("codexPlusConversationViewOriginalMarginLeft" in el.dataset)) el.dataset.codexPlusConversationViewOriginalMarginLeft = original.marginLeft;
    if (!("codexPlusConversationViewOriginalMarginRight" in el.dataset)) el.dataset.codexPlusConversationViewOriginalMarginRight = original.marginRight;
    if (!("codexPlusConversationViewOriginalLeft" in el.dataset)) el.dataset.codexPlusConversationViewOriginalLeft = original.left;
    if (!("codexPlusConversationViewOriginalTransform" in el.dataset)) el.dataset.codexPlusConversationViewOriginalTransform = original.transform;
    if (!("codexPlusConversationViewOriginalBoxSizing" in el.dataset)) el.dataset.codexPlusConversationViewOriginalBoxSizing = original.boxSizing;
  }

  function conversationViewRestoreElement(el) {
    if (!el) return;
    if ("codexPlusConversationViewOriginalWidth" in el.dataset) {
      el.style.width = el.dataset.codexPlusConversationViewOriginalWidth;
      delete el.dataset.codexPlusConversationViewOriginalWidth;
    }
    if ("codexPlusConversationViewOriginalMaxWidth" in el.dataset) {
      el.style.maxWidth = el.dataset.codexPlusConversationViewOriginalMaxWidth;
      delete el.dataset.codexPlusConversationViewOriginalMaxWidth;
    }
    if ("codexPlusConversationViewOriginalMarginLeft" in el.dataset) {
      el.style.marginLeft = el.dataset.codexPlusConversationViewOriginalMarginLeft;
      delete el.dataset.codexPlusConversationViewOriginalMarginLeft;
    }
    if ("codexPlusConversationViewOriginalMarginRight" in el.dataset) {
      el.style.marginRight = el.dataset.codexPlusConversationViewOriginalMarginRight;
      delete el.dataset.codexPlusConversationViewOriginalMarginRight;
    }
    if ("codexPlusConversationViewOriginalLeft" in el.dataset) {
      el.style.left = el.dataset.codexPlusConversationViewOriginalLeft;
      delete el.dataset.codexPlusConversationViewOriginalLeft;
    }
    if ("codexPlusConversationViewOriginalTransform" in el.dataset) {
      el.style.transform = el.dataset.codexPlusConversationViewOriginalTransform;
      delete el.dataset.codexPlusConversationViewOriginalTransform;
    }
    if ("codexPlusConversationViewOriginalBoxSizing" in el.dataset) {
      el.style.boxSizing = el.dataset.codexPlusConversationViewOriginalBoxSizing;
      delete el.dataset.codexPlusConversationViewOriginalBoxSizing;
    }
  }

  function conversationViewResetOwnOffset(el) {
    if (!el) return;
    const originalLeft = el.dataset.codexPlusConversationViewOriginalLeft || "";
    if (el.style.left !== originalLeft) el.style.left = originalLeft;
    conversationViewResetOwnTransform(el);
  }

  function conversationViewResetOwnTransform(el) {
    const original = el.dataset.codexPlusConversationViewOriginalTransform || "";
    const transform = /^(translateX\([^)]*\)\s*)+$/i.test(original.trim()) ? "" : original;
    if (el.style.transform !== transform) el.style.transform = transform;
  }

  // #2085：设置值是**上限**，不是必须写死的宽度。容器比上限窄时按容器可用宽度
  // 收敛，否则 900px 会让内容溢出滚动容器、两侧被裁。
  // 容器宽度已由调用方在读取阶段量好，这里只做纯计算，不读几何——见 conversationViewAlignNow。
  function conversationViewEffectiveWidth(containerWidth) {
    const configured = conversationViewWidth();
    if (!Number.isFinite(containerWidth) || containerWidth <= 0) return configured;
    return Math.max(conversationViewMinWidth, Math.min(configured, Math.round(containerWidth)));
  }

  function conversationViewApplyNativeWidth(el, effectiveWidth) {
    conversationViewRememberOriginals(el);
    const width = Number.isFinite(effectiveWidth) ? effectiveWidth : conversationViewWidth();
    const maxWidth = `${width}px`;
    if (el.style.boxSizing !== "border-box") el.style.boxSizing = "border-box";
    if (el.style.width !== "100%") el.style.width = "100%";
    if (el.style.maxWidth !== maxWidth) el.style.maxWidth = maxWidth;
    if (el.style.marginLeft !== "auto") el.style.marginLeft = "auto";
    if (el.style.marginRight !== "auto") el.style.marginRight = "auto";
  }

  function conversationViewLayoutHost(el) {
    // thread-composer-column 在新版中是 display:contents，本身没有布局盒。
    let host = el?.parentElement;
    while (host && getComputedStyle(host).display === "contents") host = host.parentElement;
    return host;
  }

  function conversationViewSessionRectFor(el) {
    return conversationViewLayoutHost(el)?.getBoundingClientRect() || null;
  }

  // 容器可用宽度：取宿主节点的内容盒宽（rect.width 含内边距，减掉左右 padding 才是可用空间）。
  // 拿不到几何（离屏、display:none、父节点缺失）时返回 0，由 effectiveWidth 回落设置上限。
  function conversationViewAvailableWidth(el) {
    const host = conversationViewLayoutHost(el);
    const rect = host?.getBoundingClientRect();
    if (!host || !rect || !(rect.width > 0)) return 0;
    let inlinePadding = conversationViewSideInset * 2;
    try {
      const style = getComputedStyle(host);
      inlinePadding = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
    } catch (_) {
      inlinePadding = conversationViewSideInset * 2;
    }
    return Math.max(0, rect.width - inlinePadding);
  }

  function conversationViewHtmlCenter() {
    const rect = document.documentElement.getBoundingClientRect();
    return rect.left + rect.width / 2;
  }

  function conversationViewObserveIfNeeded(el) {
    if (!el || !conversationViewState.ro || conversationViewState.observed.has(el)) return;
    conversationViewState.observed.add(el);
    conversationViewState.ro.observe(el);
  }

  function conversationViewResolveTargets() {
    const scroller = conversationViewScrollContainer();
    for (const [key, next] of [
      ["contentEl", conversationViewFindContentEl(scroller)],
      ["composerEl", conversationViewFindComposerEl(scroller)],
    ]) {
      const previous = conversationViewState[key];
      if (previous && previous !== next) {
        conversationViewRestoreElement(previous);
        conversationViewState.elements.delete(previous);
      }
      conversationViewState[key] = next;
    }
    // 只观察布局宿主，避免观察自己改写宽度的节点形成反馈循环。
    const hosts = new Set([
      document.documentElement,
      document.body,
      scroller,
      conversationViewLayoutHost(conversationViewState.composerEl),
    ].filter((el) => el && el !== conversationViewState.contentEl && el !== conversationViewState.composerEl));
    for (const el of conversationViewState.observed) {
      if (hosts.has(el)) continue;
      conversationViewState.ro?.unobserve?.(el);
      conversationViewState.observed.delete(el);
    }
    hosts.forEach(conversationViewObserveIfNeeded);
  }

  function conversationViewAlignNow() {
    if (!codexPlusSettings().conversationView) return;
    conversationViewResolveTargets();
    const targets = [
      conversationViewState.contentEl,
      conversationViewState.composerEl,
    ].filter((el) => el?.isConnected);
    if (!targets.length) {
      conversationViewReportMissingTargets();
      return;
    }
    conversationViewState.targetsReported = false;
    // 三阶段批量对齐：
    //   ① 读：一次性量完全部目标的宿主可用宽度，算出各自的有效上限；
    //   ② 写：按算好的宽度统一写 style，保留已经正确的 left 偏移；
    //   ③ 读 + 写 left：统一读几何，决定是否需要再写 left。
    // #2085 的自适应计算落在 ①，写动作仍集中在 ②，与原有两阶段结构一致。
    const availableWidths = targets.map((el) => conversationViewAvailableWidth(el));
    const effectiveWidths = availableWidths.map((width) => conversationViewEffectiveWidth(width));
    targets.forEach((el, index) => {
      conversationViewApplyNativeWidth(el, effectiveWidths[index]);
      conversationViewResetOwnTransform(el);
    });
    const htmlCenter = conversationViewHtmlCenter();
    const composer = conversationViewState.composerEl;
    const home = composer?.closest?.('[data-composer-placement="home"]')
      || composer?.querySelector?.('[data-composer-placement="home"]');
    // 正文和输入框共用一条轴线。任一侧放不下时一起退回原生栏内居中。
    const offsets = targets.map((el) => {
      if (home) return null;
      const rect = el.getBoundingClientRect();
      if (!conversationViewHasRoomForHtmlCenterAt(rect, conversationViewSessionRectFor(el), htmlCenter)) return null;
      const delta = htmlCenter - rect.width / 2 - rect.left;
      if (Math.abs(delta) <= 0.5) return el.style.left;
      const currentLeft = Number.parseFloat(getComputedStyle(el).left) || 0;
      return `${(currentLeft + delta).toFixed(2)}px`;
    });
    if (offsets.includes(null)) {
      targets.forEach(conversationViewResetOwnOffset);
      return;
    }
    targets.forEach((el, index) => {
      if (el.style.left !== offsets[index]) el.style.left = offsets[index];
    });
  }

  /**
   * #2258 最贵的地方是「静默」：类名变化导致目标归零时，对齐整段直接 return，
   * 用户只看到居中失效，日志里什么都没有。这里每个会话只上报一次，
   * 并在下一次成功命中时重置，避免长时间运行时刷屏。
   */
  function conversationViewReportMissingTargets() {
    if (conversationViewState.targetsReported) return;
    conversationViewState.targetsReported = true;
    const scroller = conversationViewScrollContainer();
    sendCodexPlusDiagnostic("conversation_view_target_not_found", {
      hasScrollContainer: !!scroller,
      hasContentAnchor: !!document.querySelector(conversationViewContentAnchorSelector),
      hasFooter: !!document.querySelector(conversationViewFooterSelector),
      threadWidthBoxes: conversationViewCollectThreadWidthBoxes(scroller || document).length,
      configuredWidth: conversationViewWidth(),
    });
  }

  function conversationViewHasRoomForHtmlCenterAt(nativeRect, bounds, htmlCenter) {
    if (!nativeRect || !bounds) return false;
    const targetLeft = htmlCenter - nativeRect.width / 2;
    const targetRight = targetLeft + nativeRect.width;
    return targetLeft >= bounds.left - 0.5 && targetRight <= bounds.right + 0.5;
  }

  function onConversationViewCompositionStart(event) {
    if (!event.target?.closest?.("[data-codex-composer], .ProseMirror, textarea, [contenteditable='true']")) return;
    conversationViewState.composing = true;
    if (conversationViewState.rafId) cancelAnimationFrame(conversationViewState.rafId);
    conversationViewState.rafId = 0;
    conversationViewState.settleFramesLeft = 0;
  }

  function onConversationViewCompositionEnd() {
    if (!conversationViewState.composing) return;
    conversationViewState.composing = false;
    scheduleConversationViewAlign();
  }

  function scheduleConversationViewAlign(frames = 2) {
    if (conversationViewState.composing || document.hidden || !codexPlusSettings().conversationView || conversationViewState.rafId) return;
    conversationViewState.settleFramesLeft = Math.min(Math.max(frames, 1), 4);
    const tick = () => {
      if (conversationViewState.composing) {
        conversationViewState.rafId = 0;
        conversationViewState.settleFramesLeft = 0;
        return;
      }
      try {
        conversationViewAlignNow();
      } catch (error) {
        conversationViewState.settleFramesLeft = 0;
        sendCodexPlusDiagnostic("conversation_view_align_failed", { message: String(error) });
      }
      conversationViewState.settleFramesLeft -= 1;
      conversationViewState.rafId = 0;
      if (conversationViewState.settleFramesLeft > 0) {
        conversationViewState.rafId = requestAnimationFrame(tick);
      }
    };
    conversationViewState.rafId = requestAnimationFrame(tick);
  }

  function cleanupConversationView() {
    document.removeEventListener("compositionstart", onConversationViewCompositionStart, true);
    document.removeEventListener("compositionend", onConversationViewCompositionEnd, true);
    conversationViewState.composing = false;
    if (conversationViewState.rafId) cancelAnimationFrame(conversationViewState.rafId);
    if (conversationViewState.pollId) clearInterval(conversationViewState.pollId);
    conversationViewState.rafId = 0;
    conversationViewState.settleFramesLeft = 0;
    conversationViewState.pollId = 0;
    conversationViewState.mo?.disconnect();
    conversationViewState.ro?.disconnect();
    conversationViewState.mo = null;
    conversationViewState.ro = null;
    conversationViewState.moObserved = false;
    conversationViewState.runtimeStarted = false;
    conversationViewState.observed = new Set();
    if (conversationViewState.onVisibilityChange) {
      document.removeEventListener("visibilitychange", conversationViewState.onVisibilityChange);
      conversationViewState.onVisibilityChange = null;
    }
    conversationViewState.elements.forEach(conversationViewRestoreElement);
    conversationViewState.elements.clear();
    conversationViewState.contentEl = null;
    conversationViewState.composerEl = null;
  }

  window.__codexPlusConversationViewCleanup = cleanupConversationView;
