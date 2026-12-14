// App shell: top bar, library sidebar, player bar, queue panel, router, shortcuts.
import { icon } from "./icons.js";
import { player } from "./player.js";
import { store } from "./store.js";
import { h, cover, likedCover, playlistCover, fmtTime, toast, isModalOpen, closeOverlays, showMenu } from "./ui.js";
import { likeButton, paintRows, trackMenu, makeDropTarget, artistLinks, artistMenu } from "./components.js";
import * as views from "./views.js";
import "./desktop.js";
import "./presence.js";
import { lyricsView } from "./lyrics.js";
import { openLink } from "./links.js";

store.onSaveError(() => toast("Couldn't save to browser storage (it may be full)."));

const $ = (id) => document.getElementById(id);
const view = $("view");
const scroller = $("main-scroll");

// ------------------------------------------------------------------ router

const routes = [
  [/^\/?$/, () => views.homeView()],
  [/^\/search$/, (_, q) => views.searchView({ q: q.get("q") || "" })],
  [/^\/explore$/, () => views.exploreView()],
  [/^\/mix\/(.+)$/, (m) => views.mixView({ artist: decodeURIComponent(m[1]) })],
  [/^\/artist\/(UC[\w-]{22})$/, (m) => views.artistView({ id: m[1] })],
  [/^\/artist\/(UC[\w-]{22})\/discography\/(albums|singles)$/, (m) => views.discographyView({ id: m[1], kind: m[2] })],
  [/^\/library$/, () => views.libraryView()],
  [/^\/liked$/, () => views.likedView()],
  [/^\/recent$/, () => views.recentView()],
  [/^\/playlist\/([\w-]+)$/, (m) => views.playlistView({ id: m[1] })],
  [/^\/album\/([\w-]+)$/, (m) => views.albumView({ id: m[1] })],
  [/^\/ytplaylist\/([\w-]+)$/, (m) => views.ytPlaylistView({ id: m[1] })],
  [/^\/radio\/([\w-]{11})$/, (m, q) => views.radioView({ id: m[1], autoplay: q.get("play") === "1" })],
  [/^\/settings$/, () => views.settingsView()],
  [/^\/lyrics$/, () => lyricsView()],
];

function parseHash() {
  const raw = location.hash.replace(/^#/, "") || "/";
  const [path, query = ""] = raw.split("?");
  return { path, query: new URLSearchParams(query) };
}

function render({ keepScroll = false } = {}) {
  const { path, query } = parseHash();
  const top = scroller.scrollTop;
  let node = null;
  for (const [re, fn] of routes) {
    const m = path.match(re);
    if (m) {
      node = fn(m, query);
      break;
    }
  }
  document.body.dataset.route = path.split("/")[1] || "home"; // lets CSS theme a page type
  view.replaceChildren(node || views.notFoundView());
  if (!keepScroll) {
    // replay the entrance animation for a new page (not for in-place refreshes)
    view.classList.remove("page-enter", "lyrics-enter");
    void view.offsetWidth;
    view.classList.add("page-enter");
    view.classList.toggle("lyrics-enter", path === "/lyrics");
    clearTimeout(render.enterTimer);
    render.enterTimer = setTimeout(() => view.classList.remove("page-enter"), 700);
  }
  scroller.scrollTop = keepScroll ? top : 0;
  paintRows(view);
  updateNav();
  syncSearchBox(path, query);
}

window.addEventListener("hashchange", () => {
  closeOverlays();
  render();
});

// Re-render the visible page when the data it shows changes.
const dependsOn = {
  playlists: /^\/(|library|playlist\/.*)$/,
  liked: /^\/(liked|library)$/,
  history: /^\/recent$/,
  following: /^\/(|library)$/,
};
for (const [topic, re] of Object.entries(dependsOn)) {
  store.on(topic, () => {
    if (re.test(parseHash().path)) render({ keepScroll: true });
    if (topic !== "history") renderLibraryList();
  });
}
store.on("history", renderLibraryList);

// ------------------------------------------------------------------ top bar

const searchInput = $("search-input");
let searchTimer = null;

function syncSearchBox(path, query) {
  const onSearch = path === "/search";
  document.body.classList.toggle("on-search", onSearch);
  if (onSearch && document.activeElement !== searchInput) searchInput.value = query.get("q") || "";
  if (!onSearch && document.activeElement !== searchInput) searchInput.value = "";
}

searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  if (openLink(searchInput.value)) {
    searchInput.value = "";
    searchInput.blur();
    return;
  }
  searchTimer = setTimeout(() => {
    const q = searchInput.value.trim();
    const target = `#/search${q ? `?q=${encodeURIComponent(q)}` : ""}`;
    // Typing refines the same history entry instead of stacking one per keystroke.
    if (parseHash().path === "/search") {
      history.replaceState(null, "", target);
      render();
    } else {
      location.hash = target;
    }
  }, 350);
});
$("search-form").addEventListener("submit", (e) => {
  e.preventDefault();
  clearTimeout(searchTimer);
  const q = searchInput.value.trim();
  if (!q) return;
  store.addSearch(q);
  const target = `#/search?q=${encodeURIComponent(q)}`;
  if (location.hash === target) render();
  else location.hash = target;
});
searchInput.addEventListener("focus", () => {
  if (parseHash().path !== "/search" && !searchInput.value) location.hash = "#/search";
});
$("nav-back").addEventListener("click", () => history.back());
$("nav-forward").addEventListener("click", () => history.forward());

// ------------------------------------------------------------------ nav + library sidebar

// Which top-bar control a page belongs to.
const SECTIONS = [
  ["#/library", /^\/library$/],
  ["#/explore", /^\/(explore|album\/.*|ytplaylist\/.*)$/],
  ["#/settings", /^\/settings$/],
  ["#/", /^\/$/],
];

function updateNav() {
  const { path } = parseHash();
  $("btn-lyrics").classList.toggle("on", path === "/lyrics");
  const section = SECTIONS.find(([, re]) => re.test(path))?.[0];
  for (const a of document.querySelectorAll("[data-nav]")) {
    a.classList.toggle("active", a.getAttribute("href") === section);
  }
  const hash = location.hash || "#/";
  for (const a of document.querySelectorAll(".lib-item")) {
    a.classList.toggle("active", a.getAttribute("href") === hash);
    a.classList.toggle("playing", !!player.context && player.context.href === a.getAttribute("href") && !player.paused);
  }
}

const libFilter = $("lib-filter");
libFilter.addEventListener("input", () => renderLibraryList());

function libraryItem({ href, coverEl, title, sub, dropId, menu }) {
  const a = h("a.lib-item", { href, title, oncontextmenu: menu ? (e) => { e.preventDefault(); menu(e); } : null },
    coverEl, h("div.lib-text", h("div.lib-title", title), h("div.lib-sub", sub)));
  if (dropId) makeDropTarget(a, dropId);
  return a;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function renderLibraryList() {
  const list = $("library-list");
  const q = libFilter.value.trim().toLowerCase();
  const items = [
    { href: "#/liked", coverEl: likedCover("sm"), title: "Liked Songs", sub: `Playlist · ${plural(store.liked.length, "song")}`, dropId: "liked",
      menu: (e) => showMenu([
        store.liked.length && { label: "Play", icon: "play", onClick: () => player.playTracks(store.liked, 0, { label: "Liked Songs", href: "#/liked" }) },
        store.liked.length && { label: "Add to queue", icon: "queue", onClick: () => player.addToQueue(store.liked) },
        { label: "Open", icon: "library", onClick: () => (location.hash = "#/liked") },
      ], e) },
    { href: "#/recent", coverEl: h("div.cover.sm.placeholder.history-cover", icon("history")), title: "Recently played", sub: `History · ${plural(store.recentTracks(1000).length, "song")}` },
    ...[...store.playlists]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((p) => ({
        href: `#/playlist/${p.id}`,
        coverEl: playlistCover(p, "sm"),
        title: p.name,
        sub: `Playlist · ${plural(p.tracks.length, "song")}`,
        dropId: p.id,
        menu: (e) => views.playlistMenu(p, e),
      })),
    ...store.following.map((a) => ({
      href: `#/artist/${a.id}`,
      coverEl: cover([a.thumb], { cls: "sm.round", iconName: "user" }),
      title: a.name,
      sub: "Artist",
      menu: (e) => artistMenu(a, e),
    })),
  ].filter((it) => !q || it.title.toLowerCase().includes(q));
  list.replaceChildren(...items.map(libraryItem));
  if (q && !items.length) list.append(h("div.lib-empty", `Nothing in your library matches “${libFilter.value.trim()}”.`));
  if (!q && !store.playlists.length) {
    list.append(h("div.lib-hint", h("div.lib-hint-title", "Create your first playlist"), h("p", "It's easy, we'll help you."),
      h("button.btn.primary.sm", { type: "button", onclick: views.createPlaylistFlow }, "Create playlist")));
  }
  updateNav();
}
$("new-playlist").addEventListener("click", views.createPlaylistFlow);
player.on("state", updateNav);
player.on("track", updateNav);

// ------------------------------------------------------------------ player bar

const bar = {
  root: $("player"),
  thumb: $("np-thumb"),
  title: $("np-title"),
  artist: $("np-artist"),
  like: $("np-like"),
  play: $("btn-play"),
  prev: $("btn-prev"),
  next: $("btn-next"),
  shuffle: $("btn-shuffle"),
  repeat: $("btn-repeat"),
  seek: $("seek"),
  cur: $("t-cur"),
  dur: $("t-dur"),
  queueBtn: $("btn-queue"),
  muteBtn: $("btn-mute"),
  volume: $("volume"),
};

bar.play.addEventListener("click", () => player.toggle());
bar.prev.addEventListener("click", () => player.prev());
bar.next.addEventListener("click", () => player.next());
bar.shuffle.addEventListener("click", () => player.toggleShuffle());
bar.repeat.addEventListener("click", () => player.cycleRepeat());
bar.queueBtn.addEventListener("click", () => toggleQueue());
$("btn-lyrics").addEventListener("click", (e) => {
  if (parseHash().path !== "/lyrics") return; // the link opens lyrics
  e.preventDefault();
  history.length > 1 ? history.back() : (location.hash = "#/");
});
bar.muteBtn.addEventListener("click", () => player.toggleMute());

function setRangeFill(input) {
  const max = Number(input.max) || 1;
  input.style.setProperty("--pct", `${(Number(input.value) / max) * 100}%`);
}

let seeking = false;
bar.seek.addEventListener("input", () => {
  seeking = true;
  bar.cur.textContent = fmtTime(Number(bar.seek.value));
  setRangeFill(bar.seek);
});
bar.seek.addEventListener("change", () => {
  seeking = false;
  player.seek(Number(bar.seek.value));
});
bar.volume.addEventListener("input", () => {
  player.setVolume(Number(bar.volume.value));
  setRangeFill(bar.volume);
});

let paintedId = null;
function paintTrack() {
  const t = player.current();
  bar.root.classList.toggle("empty", !t);
  if (!t) return;
  if (paintedId && paintedId !== t.id) {
    for (const el of [bar.thumb, bar.title.parentElement]) {
      el.classList.remove("swap");
      void el.offsetWidth;
      el.classList.add("swap");
    }
  }
  paintedId = t.id;
  bar.thumb.src = t.thumb || "";
  bar.title.textContent = t.title;
  bar.title.href = player.context?.href || `#/radio/${t.id}`;
  bar.artist.replaceChildren(artistLinks(t));
  bar.like.replaceChildren(likeButton(t));
  bar.thumb.parentElement.oncontextmenu = (e) => {
    if (e.target.closest(".np-like")) return;
    e.preventDefault();
    trackMenu(t, e);
  };
  if (!player.paused) document.title = `${t.title} · ${t.artist}`;
}

function paintState() {
  const playing = !player.paused;
  bar.root.classList.toggle("is-playing", playing);
  bar.root.classList.toggle("is-loading", player.loading);
  bar.play.replaceChildren(player.loading ? h("span.spinner.dark") : icon(playing ? "pause" : "play"));
  bar.play.title = playing ? "Pause (Space)" : "Play (Space)";
  bar.shuffle.classList.toggle("on", store.prefs.shuffle);
  bar.shuffle.title = store.prefs.shuffle ? "Disable shuffle (S)" : "Enable shuffle (S)";
  const rep = store.prefs.repeat;
  bar.repeat.classList.toggle("on", rep !== "off");
  bar.repeat.classList.toggle("one", rep === "one");
  bar.repeat.title = { off: "Enable repeat (R)", all: "Repeat one (R)", one: "Disable repeat (R)" }[rep];
  const t = player.current();
  if (t && playing) document.title = `${t.title} · ${t.artist}`;
}

function paintTime() {
  const d = player.duration();
  bar.seek.max = d || 0;
  bar.dur.textContent = fmtTime(d);
  if (!seeking) {
    bar.seek.value = player.position();
    bar.cur.textContent = fmtTime(player.position());
    setRangeFill(bar.seek);
  }
}

function paintVolume() {
  const a = player.audio;
  const v = a.muted ? 0 : a.volume;
  bar.volume.value = v;
  setRangeFill(bar.volume);
  bar.muteBtn.replaceChildren(icon(v === 0 ? "mute" : v < 0.5 ? "volumeLow" : "volume"));
  bar.muteBtn.title = a.muted ? "Unmute (M)" : "Mute (M)";
}

player.on("track", paintTrack);
player.on("state", paintState);
player.on("time", paintTime);
player.on("volume", paintVolume);

// ------------------------------------------------------------------ queue panel

const queuePanel = $("queue-panel");

function toggleQueue(force) {
  const open = force ?? !store.prefs.queueOpen;
  store.setPref("queueOpen", open);
  document.body.classList.toggle("queue-open", open);
  bar.queueBtn.classList.toggle("on", open);
  if (open) renderQueue();
}

function queueRow(t, index, { current = false } = {}) {
  const row = h(`div.q-row${current ? ".current" : ""}`, {
    onclick: (e) => {
      if (e.target.closest("button") || current) return;
      player.jump(index);
    },
    oncontextmenu: (e) => {
      e.preventDefault();
      trackMenu(t, e);
    },
  },
    h("img.thumb", { src: t.thumb || "", alt: "", loading: "lazy" }),
    h("div.q-text", h("div.title", t.title), h("div.sub", t.artist)),
    current ? null : h("button.icon-btn.q-remove", { type: "button", title: "Remove from queue", "aria-label": "Remove from queue",
      onclick: () => player.removeAt(index) }, icon("close")));
  return row;
}

function renderQueue() {
  if (!store.prefs.queueOpen) return;
  const body = $("queue-body");
  const q = player.queue;
  const i = player.index;
  const cur = q[i];
  if (!cur) {
    body.replaceChildren(h("div.q-empty", h("div.empty-icon", icon("queue")), h("h3", "Your queue is empty"),
      h("p", "Songs you play or add with “Add to queue” line up here."), h("a.btn.sm", { href: "#/explore" }, "Find something to play")));
    return;
  }
  const upcoming = q.slice(i + 1).map((t, k) => [t, i + 1 + k]);
  const manual = upcoming.filter(([t]) => t.manual);
  const rest = upcoming.filter(([t]) => !t.manual).slice(0, 80);
  body.replaceChildren(
    h("h3.q-label", "Now playing"),
    queueRow(cur, i, { current: true }),
    manual.length ? h("div.q-section",
      h("div.q-section-head", h("h3.q-label", "Next in queue"),
        h("button.link-btn", { type: "button", onclick: () => player.clearUpcoming({ manualOnly: true }) }, "Clear")),
      manual.map(([t, idx]) => queueRow(t, idx))) : null,
    rest.length ? h("div.q-section",
      h("div.q-section-head", h("h3.q-label", `Next from: ${player.context?.label || "your list"}`),
        h("button.link-btn", { type: "button", onclick: () => player.clearUpcoming() }, "Clear")),
      rest.map(([t, idx]) => queueRow(t, idx))) : null,
  );
}
player.on("queue", renderQueue);
player.on("track", renderQueue);
$("queue-close").addEventListener("click", () => toggleQueue(false));

// No browser right-click menu (Back / Reload / Inspect) outside text fields.
document.addEventListener("contextmenu", (e) => {
  if (e.defaultPrevented) return;
  if (e.target.closest("input, textarea, [contenteditable]") || String(window.getSelection())) return;
  e.preventDefault();
});

// ------------------------------------------------------------------ keyboard

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeOverlays();
    return;
  }
  const el = e.target;
  const typing = (el.tagName === "INPUT" && !["range", "checkbox", "radio"].includes(el.type)) || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
  if (typing || e.ctrlKey || e.metaKey || e.altKey || isModalOpen()) return;

  const k = e.key;
  const handled = () => e.preventDefault();
  if (k === " ") { handled(); player.toggle(); }
  else if (k === "ArrowRight" && e.shiftKey) { handled(); player.next(); }
  else if (k === "ArrowLeft" && e.shiftKey) { handled(); player.prev(); }
  else if (k === "ArrowRight") { handled(); player.seekBy(5); }
  else if (k === "ArrowLeft") { handled(); player.seekBy(-5); }
  else if (k === "ArrowUp") { handled(); player.setVolume((player.audio.muted ? 0 : player.audio.volume) + 0.05); }
  else if (k === "ArrowDown") { handled(); player.setVolume(player.audio.volume - 0.05); }
  else if (k === "m" || k === "M") { handled(); player.toggleMute(); }
  else if (k === "s" || k === "S") { handled(); player.toggleShuffle(); }
  else if (k === "r" || k === "R") { handled(); player.cycleRepeat(); }
  else if (k === "q" || k === "Q") { handled(); toggleQueue(); }
  else if (k === "y" || k === "Y") { handled(); $("btn-lyrics").click(); }
  else if (k === "l" || k === "L") {
    handled();
    const t = player.current();
    if (t) toast(store.toggleLike(t) ? "Saved to Liked Songs" : "Removed from Liked Songs", { duration: 2000 });
  } else if (k === "/") { handled(); searchInput.focus(); }
});

// ------------------------------------------------------------------ boot

document.body.classList.toggle("reduce-motion", !!store.prefs.reduceMotion);
renderLibraryList();
render();
paintTrack();
paintState();
paintTime();
paintVolume();
player.restoreSession();
if (store.prefs.queueOpen) toggleQueue(true);

// Debug / test handle.
window.umbra = { player, store };
