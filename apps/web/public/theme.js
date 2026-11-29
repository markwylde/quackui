// Apply the saved theme before first paint (see src/lib/theme.ts). A file of its own, because the
// Content Security Policy (headers.ts) allows no inline script.
(() => {
  try {
    const t = localStorage.getItem("quackui.theme");
    if (t === "dark" || (t !== "light" && matchMedia("(prefers-color-scheme: dark)").matches))
      document.documentElement.classList.add("dark");
  } catch {}
})();
