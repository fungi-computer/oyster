/**
 * Classic script that runs before the page module. The page's CSP allows only
 * same-origin scripts, so the load-failure handler is a served asset rather
 * than an inline `onerror`. When the page module cannot load (a Wi-Fi switch,
 * VPN or wake aborts it), it retries once, then shows one styled message with
 * a Reload button instead of leaving a blank document.
 */
export const bootGuardScript = `(() => {
  const own = document.currentScript;
  const pageUrl = own && own.dataset.page;
  if (!pageUrl) return;
  let shown = false;
  const show = () => {
    if (shown) return;
    shown = true;
    const cause = navigator.onLine
      ? "the connection was interrupted while the page was loading."
      : "this device is offline.";
    const style = document.createElement("style");
    style.textContent =
      "html{color-scheme:light dark}body{background:#eff1f5;color:#4c4f69}" +
      "@media(prefers-color-scheme:dark){body{background:#1e1e2e;color:#cdd6f4}}" +
      "#oyster-boot-failure{box-sizing:border-box;position:fixed;inset:0;display:grid;place-content:center;gap:12px;justify-items:center;padding:24px;text-align:center;font:14px/1.5 var(--font-sans,system-ui,sans-serif)}" +
      "#oyster-boot-failure h1{margin:0;font-size:16px;font-weight:600}" +
      "#oyster-boot-failure p{margin:0;max-width:36ch;opacity:.8}" +
      "#oyster-boot-failure button{font:inherit;height:32px;padding:0 16px;border:0;border-radius:8px;background:#8839ef;color:#fff;cursor:pointer}" +
      "@media(prefers-color-scheme:dark){#oyster-boot-failure button{background:#cba6f7;color:#1e1e2e}}";
    const box = document.createElement("div");
    box.id = "oyster-boot-failure";
    box.setAttribute("role", "alert");
    const title = document.createElement("h1");
    title.textContent = "Couldn't load Oyster";
    const detail = document.createElement("p");
    detail.textContent = "Reload to try again: " + cause;
    const reload = document.createElement("button");
    reload.type = "button";
    reload.textContent = "Reload";
    reload.addEventListener("click", () => location.reload());
    box.append(title, detail, reload);
    document.head.append(style);
    document.body.append(box);
  };
  let retried = false;
  window.addEventListener(
    "error",
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLScriptElement) || target.src !== new URL(pageUrl, location.href).href) return;
      if (retried) return show();
      retried = true;
      import(pageUrl + "?retry=1").catch(show);
    },
    true,
  );
})();`;
