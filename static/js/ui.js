// Generic UI building blocks: DOM helper, toasts, menus, modals, formatting.
import { icon } from "./icons.js";

/**
 * h("div.card.big", {onclick, dataset:{id:1}, title:"x"}, child, [children], "text")
 * Strings become text nodes (never HTML), so user/remote data is always safe.
 */
export function h(sel, props, ...children) {
  const [tag, ...classes] = sel.split(".");
  const el = document.createElement(tag || "div");
  if (classes.length) el.className = classes.join(" ");
  if (props && (typeof props !== "object" || props instanceof Node || Array.isArray(props))) {
    children.unshift(props);
    props = null;
  }
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k === "class") el.className += (el.className ? " " : "") + v;
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function iconButton(name, label, onclick, { cls = "", filled = false } = {}) {
  return h(`button.icon-btn${cls ? "." + cls : ""}`, { type: "button", title: label, "aria-label": label, onclick }, icon(name, { filled }));
}

// ---------------------------------------------------------------- formatting

export function fmtTime(s) {
  if (!Number.isFinite(s) || s < 0) s = 0;
  s = Math.floor(s);
  const hr = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return hr ? `${hr}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export function fmtTotal(tracks) {
  const secs = tracks.reduce((a, t) => a + (t.duration_seconds || 0), 0);
  const hr = Math.floor(secs / 3600);
  const min = Math.round((secs % 3600) / 60);
  const len = hr ? `${hr} hr ${min} min` : `${min} min`;
  return `${tracks.length} song${tracks.length === 1 ? "" : "s"}${secs ? ", " + len : ""}`;
}

export function timeAgo(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} hr ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} day${s < 172800 ? "" : "s"} ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function greeting() {
  const hr = new Date().getHours();
  return hr < 5 ? "Good night" : hr < 12 ? "Good morning" : hr < 18 ? "Good afternoon" : "Good evening";
}

// ---------------------------------------------------------------- covers

/** Square cover: a single image, a 2x2 collage, or an icon placeholder. */
export function cover(images, { iconName = "note", cls = "" } = {}) {
  const imgs = [...new Set(images.filter(Boolean))];
  const box = h(`div.cover${cls ? "." + cls : ""}`);
  if (imgs.length >= 4) {
    box.classList.add("collage");
    for (const src of imgs.slice(0, 4)) box.append(h("img", { src, alt: "", loading: "lazy" }));
  } else if (imgs.length) {
    box.append(h("img", { src: imgs[0], alt: "", loading: "lazy" }));
  } else {
    box.classList.add("placeholder");
    box.append(icon(iconName));
  }
  return box;
}

/** A playlist's own cover photo if it has one, else a collage of its songs. */
export function playlistCover(p, cls = "") {
  if (p.cover) return h(`div.cover${cls ? "." + cls : ""}`, h("img", { src: p.cover, alt: "" }));
  return cover(p.tracks.map((t) => t.thumb), { cls });
}

/** Read an image file, crop it square and shrink it to a small JPEG data URL. */
export async function imageToCover(file, size = 320) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("That file isn't an image Umbra can read."));
      el.src = url;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    canvas.getContext("2d").drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
    return canvas.toDataURL("image/jpeg", 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function likedCover(cls = "") {
  return h(`div.cover.liked-cover${cls ? "." + cls : ""}`, icon("heart", { filled: true }));
}

// ---------------------------------------------------------------- toasts

const toastHost = () => document.getElementById("toasts");

export function toast(message, { action, duration = 4000 } = {}) {
  const el = h("div.toast", { role: "status" }, h("span", message));
  if (action) {
    el.append(
      h("button.toast-action", {
        type: "button",
        onclick: () => {
          action.onClick();
          el.remove();
        },
      }, action.label),
    );
  }
  toastHost().append(el);
  setTimeout(() => {
    el.classList.add("leaving");
    setTimeout(() => el.remove(), 250);
  }, duration);
  return el;
}

// ---------------------------------------------------------------- context menu

let openMenu = null;

export function closeMenu() {
  if (openMenu) {
    openMenu.remove();
    openMenu = null;
  }
}

/**
 * items: [{label, icon, onClick, danger, disabled, checked} | "divider"]
 * at: MouseEvent (opens at pointer) or Element (opens below it).
 */
export function showMenu(items, at) {
  closeMenu();
  const menu = h("div.menu", { role: "menu" });
  for (const item of items) {
    if (!item) continue;
    if (item === "divider") {
      menu.append(h("div.menu-divider"));
      continue;
    }
    menu.append(
      h(`button.menu-item${item.danger ? ".danger" : ""}`, {
        type: "button",
        role: "menuitem",
        disabled: item.disabled,
        onclick: (e) => {
          e.stopPropagation();
          closeMenu();
          item.onClick();
        },
      }, item.icon ? icon(item.icon) : h("span.menu-spacer"), h("span", item.label), item.checked ? icon("check") : null),
    );
  }
  document.body.append(menu);
  openMenu = menu;

  const { innerWidth: vw, innerHeight: vh } = window;
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  let x, y;
  if (at instanceof Element) {
    const r = at.getBoundingClientRect();
    x = r.right - mw;
    y = r.bottom + 4;
    if (y + mh > vh - 8) y = r.top - mh - 4;
  } else {
    x = at.clientX;
    y = at.clientY;
    if (y + mh > vh - 8) y = at.clientY - mh;
  }
  menu.style.left = `${Math.max(8, Math.min(x, vw - mw - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, vh - mh - 8))}px`;
  menu.querySelector(".menu-item:not([disabled])")?.focus();
}

document.addEventListener("pointerdown", (e) => {
  if (openMenu && !openMenu.contains(e.target)) closeMenu();
});
window.addEventListener("blur", closeMenu);
window.addEventListener("resize", closeMenu);
document.addEventListener("scroll", closeMenu, true);

// ---------------------------------------------------------------- modals

let modalOpen = null;

export function isModalOpen() {
  return !!modalOpen || !!openMenu;
}

export function closeOverlays() {
  closeMenu();
  modalOpen?.cancel();
}

export function modal(build) {
  return new Promise((resolve) => {
    const backdrop = h("div.modal-backdrop");
    const box = h("div.modal", { role: "dialog", "aria-modal": "true" });
    backdrop.append(box);
    const done = (value) => {
      backdrop.remove();
      modalOpen = null;
      resolve(value);
    };
    modalOpen = { cancel: () => done(null) };
    backdrop.addEventListener("pointerdown", (e) => {
      if (e.target === backdrop) done(null);
    });
    build(box, done);
    document.body.append(backdrop);
    (box.querySelector("[autofocus]") || box.querySelector("input, button.primary, button"))?.focus();
  });
}

export function promptModal(title, { value = "", placeholder = "", confirm = "Save" } = {}) {
  return modal((box, done) => {
    const input = h("input.text-input", { value, placeholder, maxlength: 100, autofocus: true });
    const submit = (e) => {
      e.preventDefault();
      done(input.value.trim() || null);
    };
    box.append(
      h("form", { onsubmit: submit },
        h("h2.modal-title", title),
        input,
        h("div.modal-actions",
          h("button.btn.ghost", { type: "button", onclick: () => done(null) }, "Cancel"),
          h("button.btn.primary", { type: "submit" }, confirm))),
    );
    setTimeout(() => input.select(), 0);
  });
}

export function confirmModal(title, message, { confirm = "Confirm", danger = false } = {}) {
  return modal((box, done) => {
    box.append(
      h("h2.modal-title", title),
      h("p.modal-text", message),
      h("div.modal-actions",
        h("button.btn.ghost", { type: "button", onclick: () => done(false) }, "Cancel"),
        h(`button.btn.primary${danger ? ".danger" : ""}`, { type: "button", autofocus: true, onclick: () => done(true) }, confirm)),
    );
  }).then((v) => !!v);
}

/** Pick one of `options` ([{label, sub, value, cover}]) or create a new entry. */
export function pickModal(title, options, { createLabel } = {}) {
  return modal((box, done) => {
    const list = h("div.pick-list");
    if (createLabel) {
      list.append(
        h("button.pick-item.create", { type: "button", onclick: () => done({ create: true }) },
          h("div.cover.placeholder.sm", icon("plus")), h("div.pick-text", h("div.pick-label", createLabel))),
      );
    }
    for (const o of options) {
      list.append(
        h("button.pick-item", { type: "button", onclick: () => done({ value: o.value }) },
          o.cover, h("div.pick-text", h("div.pick-label", o.label), o.sub ? h("div.pick-sub", o.sub) : null)),
      );
    }
    box.append(
      h("h2.modal-title", title),
      list,
      h("div.modal-actions", h("button.btn.ghost", { type: "button", onclick: () => done(null) }, "Cancel")),
    );
  });
}

// ---------------------------------------------------------------- files

export function downloadJson(filename, data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const a = h("a", { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function pickFile(accept) {
  return new Promise((resolve) => {
    const input = h("input", { type: "file", accept, style: { display: "none" } });
    input.addEventListener("change", () => {
      resolve(input.files[0] || null);
      input.remove();
    });
    document.body.append(input);
    input.click();
  });
}
