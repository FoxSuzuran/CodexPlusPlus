(() => {
  if (window.top !== window || window.self !== window || !window.electronBridge || !/^app:\/\/\-\//i.test(window.location.href)) return;
  if (window.__codexPlusUserScriptsBootstrap) return;
  window.__codexPlusUserScriptsBootstrap = true;
  const rendererReady = "codex-plus:renderer-ready";
  const load = () => {
    if (document.readyState === "loading" || !document.head || !document.body
      || typeof window.codexPlus?.extension !== "function"
      || typeof window.__codexSessionDeleteBridge !== "function") return;
    document.removeEventListener("DOMContentLoaded", load);
    window.removeEventListener(rendererReady, load);
    window.dispatchEvent(new Event("codex-plus-load-user-scripts"));
  };
  window.addEventListener(rendererReady, load);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", load, { once: true });
  load();
})();
