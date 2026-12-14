// Desktop app only: Umbra's top bar doubles as the window's title bar.
// The Python side (winchrome.py) removed the native caption; this adds the
// window buttons. In a normal browser tab window.pywebview never appears and
// nothing here runs.
const GLYPHS = { min: "\uE921", max: "\uE922", restore: "\uE923", close: "\uE8BB" }; // Segoe Fluent Icons / MDL2

function setup(api) {
  document.body.classList.add("desktop");
  const nav = document.querySelector(".topnav");

  // ---- window buttons
  const btn = (cls, label, glyph, onClick) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `win-btn ${cls}`;
    b.title = label;
    b.setAttribute("aria-label", label);
    b.textContent = glyph;
    b.addEventListener("click", onClick);
    return b;
  };
  const maxBtn = btn("win-max", "Maximize", GLYPHS.max, () => api.toggle_maximize().then(paintMax));
  const controls = document.createElement("div");
  controls.className = "win-controls";
  controls.append(
    btn("win-min", "Minimize", GLYPHS.min, () => api.minimize()),
    maxBtn,
    btn("win-close", "Close", GLYPHS.close, () => api.close()),
  );
  nav.append(controls);

  function paintMax(maximized) {
    document.body.classList.toggle("maximized", !!maximized);
    maxBtn.textContent = maximized ? GLYPHS.restore : GLYPHS.max;
    maxBtn.title = maximized ? "Restore" : "Maximize";
    maxBtn.setAttribute("aria-label", maxBtn.title);
  }
  let resizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => api.is_maximized().then(paintMax), 60);
  });
  api.is_maximized().then(paintMax);

  // Dragging, double-click to maximize and resizing from the top edge are
  // native: the top bar is an `app-region: drag` area (see app.css).
}

function ready() {
  const api = window.pywebview?.api;
  if (api?.toggle_maximize) setup(api);
}

if (window.pywebview?.api?.toggle_maximize) ready();
else window.addEventListener("pywebviewready", ready, { once: true });
