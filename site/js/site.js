/* ============================================================
   Codex++ 官网 · 交互脚本（首页与使用教程共用）
   - 明暗主题切换（记在 localStorage，读写失败时照常跟随系统）
   - 首屏产品导览页签；「在线体验」页签第一次打开时才加载 iframe
   - 滚动入场、截图大图预览
   - 最新动态（构建期生成的 releases.json）
   没有 JS 时页面内容照常可读：入场动画只在 html.js 下生效。
   ============================================================ */

(function () {
  "use strict";

  var root = document.documentElement;
  var EN = root.lang === "en";
  var REDUCED = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var THEME_KEY = "codexpp-theme";

  /* ---------------- 主题 ---------------- */

  function systemDark() { return window.matchMedia("(prefers-color-scheme: dark)").matches; }
  function currentDark() {
    var t = root.getAttribute("data-theme");
    return t ? t === "dark" : systemDark();
  }
  document.querySelectorAll("[data-theme-toggle]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var next = currentDark() ? "light" : "dark";
      root.setAttribute("data-theme", next);
      try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
    });
  });

  /* ---------------- 顶栏滚动态 ---------------- */

  var nav = document.getElementById("siteNav");
  if (nav && !nav.classList.contains("solid")) {
    var onScroll = function () { nav.classList.toggle("scrolled", window.scrollY > 8); };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
  }

  /* ---------------- 首屏产品导览 ---------------- */

  (function tour() {
    var tabs = Array.prototype.slice.call(document.querySelectorAll(".tour-tab"));
    if (!tabs.length) return;
    var cap = document.getElementById("tourCap");
    var bar = document.getElementById("tourTitle");

    function select(tab, focus) {
      tabs.forEach(function (t) {
        var on = t === tab;
        t.setAttribute("aria-selected", on ? "true" : "false");
        t.tabIndex = on ? 0 : -1;
        var panel = document.getElementById(t.getAttribute("aria-controls"));
        if (!panel) return;
        panel.classList.toggle("active", on);
        if (on) {
          var frame = panel.querySelector("iframe[data-src]");
          if (frame) { frame.src = frame.getAttribute("data-src"); frame.removeAttribute("data-src"); }
        }
      });
      if (cap) cap.textContent = tab.getAttribute("data-cap") || "";
      if (bar) bar.textContent = tab.getAttribute("data-title") || "";
      if (focus) tab.focus();
    }

    tabs.forEach(function (tab, i) {
      tab.addEventListener("click", function () { select(tab, false); });
      tab.addEventListener("keydown", function (ev) {
        var step = ev.key === "ArrowRight" ? 1 : ev.key === "ArrowLeft" ? -1 : 0;
        if (!step) return;
        ev.preventDefault();
        select(tabs[(i + step + tabs.length) % tabs.length], true);
      });
    });
    select(tabs.filter(function (t) { return t.getAttribute("aria-selected") === "true"; })[0] || tabs[0], false);
  })();

  /* ---------------- 滚动入场 ---------------- */

  (function reveal() {
    var items = document.querySelectorAll(".reveal");
    if (!items.length) return;
    if (REDUCED || !("IntersectionObserver" in window)) {
      items.forEach(function (el) { el.classList.add("in"); });
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("in");
        io.unobserve(entry.target);
      });
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
    items.forEach(function (el) { io.observe(el); });
  })();

  /* ---------------- 截图大图预览 ---------------- */

  (function lightbox() {
    var box = document.getElementById("lightbox");
    if (!box || typeof box.showModal !== "function") return;
    var img = box.querySelector("img");
    var text = box.querySelector("p");
    document.addEventListener("click", function (ev) {
      var trigger = ev.target.closest("[data-zoom]");
      if (!trigger) return;
      var source = trigger.tagName === "IMG" ? trigger : trigger.querySelector("img");
      if (!source) return;
      ev.preventDefault();
      img.src = source.currentSrc || source.src;
      img.alt = source.alt;
      text.textContent = source.alt;
      box.showModal();
    });
    box.addEventListener("click", function (ev) {
      if (ev.target === box || ev.target.closest(".lightbox-close")) box.close();
    });
  })();

  /* ---------------- 最新动态（构建期注入的 CHANGELOG） ---------------- */

  (function releases() {
    var list = document.getElementById("relList");
    fetch("data/releases.json", { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error(r.status)); })
      .then(function (data) {
        var all = data.releases || [];
        // 老版 releases.json 只有摘要列表，按版本后缀排除预发布。
        var latest = data.latest;
        if (latest === undefined) {
          var stable = all.find(function (rel) { return !rel.prerelease && !String(rel.version).split("+")[0].includes("-"); });
          latest = stable && stable.version;
        }
        document.querySelectorAll("[data-site-version]").forEach(function (el) {
          el.hidden = !latest;
          el.textContent = latest ? "v" + latest : "";
        });
        if (!list) return;
        var rels = all.slice(0, 3);
        if (!rels.length) return;
        list.textContent = "";
        rels.forEach(function (rel) {
          var version = String(rel && rel.version != null ? rel.version : "");
          var date = String(rel && rel.date != null ? rel.date : "");
          var isLatest = version === latest && !rel.prerelease;
          var article = document.createElement("article");
          article.className = "rel-card" + (isLatest ? " latest" : "");

          var head = document.createElement("div");
          head.className = "rel-head";

          var tag = document.createElement("span");
          tag.className = "rel-tag";
          tag.textContent = "v" + version;
          head.appendChild(tag);

          var dateEl = document.createElement("span");
          dateEl.className = "rel-date";
          dateEl.textContent = date;
          head.appendChild(dateEl);

          if (isLatest) {
            var badge = document.createElement("span");
            badge.className = "rel-new";
            badge.textContent = EN ? "Latest" : "最新";
            head.appendChild(badge);
          }
          article.appendChild(head);

          var ul = document.createElement("ul");
          (Array.isArray(rel && rel.items) ? rel.items : []).slice(0, 4).forEach(function (item) {
            var li = document.createElement("li");
            li.textContent = String(item != null ? item : "");
            ul.appendChild(li);
          });
          article.appendChild(ul);

          var more = document.createElement("a");
          more.className = "rel-more";
          more.href = "https://github.com/BigPizzaV3/CodexPlusPlus/releases/tag/v" + encodeURIComponent(version);
          more.target = "_blank";
          more.rel = "noopener noreferrer";
          more.textContent = EN ? "Release notes →" : "查看该版本 →";
          article.appendChild(more);

          list.appendChild(article);
        });
      })
      .catch(function () {
        if (!list) return;
        list.innerHTML = EN
          ? '<p class="rel-empty">Release notes could not be loaded. Check <a class="rel-more" href="https://github.com/BigPizzaV3/CodexPlusPlus/releases" target="_blank" rel="noopener">Releases</a> for the latest version.</p>'
          : '<p class="rel-empty">更新摘要暂时无法加载，到 <a class="rel-more" href="https://github.com/BigPizzaV3/CodexPlusPlus/releases" target="_blank" rel="noopener">Releases</a> 查看最新版本。</p>';
      });
  })();

})();
