// Run before the stylesheet loads so navigation keeps the selected theme.
(() => {
  const key = "track.theme";
  const root = document.documentElement;
  const system = window.matchMedia?.("(prefers-color-scheme: dark)");
  let preference;
  try { preference = localStorage.getItem(key); } catch { /* Storage may be blocked. */ }

  function applyTheme() {
    const dark = preference === "dark" || (preference !== "light" && !!system?.matches);
    root.dataset.theme = dark ? "dark" : "light";
    document.querySelectorAll("[data-theme-toggle]").forEach(button => {
      button.setAttribute("aria-pressed", String(dark));
      button.title = dark ? "Turn off night mode" : "Turn on night mode";
    });
  }

  applyTheme();
  document.addEventListener("DOMContentLoaded", applyTheme);
  document.addEventListener("click", event => {
    if (!event.target.closest("[data-theme-toggle]")) return;
    preference = root.dataset.theme === "dark" ? "light" : "dark";
    applyTheme();
    try { localStorage.setItem(key, preference); } catch { /* Keep this page usable. */ }
  });
  system?.addEventListener?.("change", applyTheme);
  window.addEventListener("storage", event => {
    if (event.key !== key && event.key !== null) return;
    preference = event.newValue;
    applyTheme();
  });
})();
