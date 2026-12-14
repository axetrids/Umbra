// Playback engine: queue, shuffle/repeat, resolution, failure handling,
// autoplay of similar songs, Media Session and session restore.
import { api, warm } from "./api.js";
import { store, slim } from "./store.js";
import { toast } from "./ui.js";

const SKIP_DELAY_MS = 3000;
const LOAD_TIMEOUT_MS = 30000;
const SESSION_SAVE_MS = 5000;

const audio = new Audio();
audio.preload = "auto";

const events = new EventTarget();
const emit = (type) => events.dispatchEvent(new Event(type));

let nextQid = 1;
const item = (track, extra = {}) => ({ ...slim(track), qid: nextQid++, ...extra });

const s = {
  queue: [],        // [{...track, qid, manual?}]
  index: -1,
  context: null,    // {label, href}
  order: null,      // original (unshuffled) qids for restoring order
  loading: false,
  token: 0,
  skipTimer: null,
  loadTimer: null,
  abort: null,
  retried: false,   // one automatic reload per track after a mid-stream error
  recorded: false,  // history entry written for the current track
  pendingSeek: 0,   // restore position once metadata is available
  needsLoad: false, // restored session: src not set until the user presses play
};

function current() {
  return s.queue[s.index] || null;
}

function shuffleArray(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function clearTimers() {
  clearTimeout(s.skipTimer);
  clearTimeout(s.loadTimer);
  s.skipTimer = s.loadTimer = null;
}

function setLoading(v) {
  if (s.loading === v) return;
  s.loading = v;
  emit("state");
}

const REASONS = {
  age_restricted: "is age-restricted",
  unavailable: "is unavailable",
  cookies_error: "couldn't use your YouTube cookies",
  bot_check: "was blocked by YouTube's bot check",
  network: "couldn't load (network error)",
};

// ------------------------------------------------------------------ loading

async function load(index, { autoplay = true, startAt = 0 } = {}) {
  if (index < 0 || index >= s.queue.length) return;
  clearTimers();
  s.abort?.abort();
  s.index = index;
  s.retried = false;
  s.recorded = false;
  s.needsLoad = false;
  s.pendingSeek = startAt;
  const t = current();
  const token = ++s.token;

  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  emit("track");
  emit("queue");
  setLoading(true);
  updateMediaSession();

  const ctrl = new AbortController();
  s.abort = ctrl;
  s.loadTimer = setTimeout(() => {
    if (token === s.token && s.loading) {
      ctrl.abort();
      fail(token, "timed out while loading");
    }
  }, LOAD_TIMEOUT_MS);

  let info;
  try {
    info = await api.resolve(t.id, ctrl.signal);
  } catch (err) {
    if (err.name === "AbortError" || token !== s.token) return;
    console.error("resolve failed", t.id, err.reason, err.detail);
    const why = REASONS[err.reason] || `couldn't be played (${err.detail || err.reason})`;
    fail(token, why, err.reason);
    return;
  }
  if (token !== s.token) return;
  if (info.substitute) {
    toast(`Age-restricted: playing another upload, “${info.substitute.title}”`, { duration: 5000 });
  }
  audio.src = api.streamUrl(t.id);
  if (autoplay) {
    audio.play().catch((err) => {
      if (err.name === "AbortError") return; // superseded by another track
      console.warn("play() rejected", t.id, err);
      if (token === s.token) setLoading(false);
    });
  } else {
    setLoading(false);
  }
}

function fail(token, why, reason) {
  if (token !== s.token) return;
  const t = current();
  clearTimers();
  setLoading(false);
  audio.removeAttribute("src");
  audio.load();
  emit("state");
  const nextIdx = upcomingIndex();
  const action = reason === "age_restricted" || reason === "cookies_error"
    ? { label: "Settings", onClick: () => (location.hash = "#/settings") }
    : undefined;
  toast(`“${t.title}” ${why}.${nextIdx !== null ? " Skipping in 3s…" : ""}`, { action, duration: 5000 });
  if (nextIdx !== null) {
    warm(s.queue[nextIdx].id); // resolve during the countdown
    s.skipTimer = setTimeout(() => {
      if (token === s.token) load(nextIdx);
    }, SKIP_DELAY_MS);
  }
}

/** Index that "next" would play, honoring repeat-all; null at the end. */
function upcomingIndex() {
  if (s.index + 1 < s.queue.length) return s.index + 1;
  if (store.prefs.repeat === "all" && s.queue.length) return 0;
  return null;
}

// ------------------------------------------------------------------ audio events

audio.addEventListener("loadedmetadata", () => {
  if (s.pendingSeek) {
    audio.currentTime = Math.min(s.pendingSeek, audio.duration || s.pendingSeek);
    s.pendingSeek = 0;
  }
  emit("time");
});

audio.addEventListener("playing", () => {
  clearTimeout(s.loadTimer);
  setLoading(false);
  emit("state");
  const t = current();
  if (t && !s.recorded) {
    s.recorded = true;
    store.recordPlay(t);
  }
  const n = upcomingIndex();
  if (n !== null) warm(s.queue[n].id); // make Next / autoplay instant
});
audio.addEventListener("waiting", () => setLoading(true));
audio.addEventListener("canplay", () => {
  if (audio.paused) setLoading(false);
});
audio.addEventListener("pause", () => emit("state"));
audio.addEventListener("play", () => emit("state"));
audio.addEventListener("timeupdate", () => emit("time"));
audio.addEventListener("durationchange", () => emit("time"));
audio.addEventListener("volumechange", () => emit("volume"));

audio.addEventListener("ended", () => {
  if (store.prefs.repeat === "one") {
    audio.currentTime = 0;
    audio.play().catch((err) => console.warn("repeat play failed", err));
    return;
  }
  next({ auto: true });
});

audio.addEventListener("error", () => {
  if (!audio.getAttribute("src")) return; // we cleared it ourselves
  const t = current();
  const code = audio.error?.code;
  console.error("audio error", t?.id, code, audio.error?.message);
  // A network hiccup mid-track (e.g. a transient upstream 403): reload once
  // from the same position before giving up on the track.
  if (!s.retried && t && audio.currentTime > 0) {
    s.retried = true;
    const pos = audio.currentTime;
    const token = s.token;
    console.warn("retrying stream at", pos.toFixed(1), "s");
    audio.src = api.streamUrl(t.id);
    s.pendingSeek = pos;
    audio.play().catch((err) => {
      if (err.name !== "AbortError" && token === s.token) fail(token, "stopped playing (stream error)");
    });
    return;
  }
  const why = { 2: "couldn't load (network error)", 3: "couldn't be decoded", 4: "is unavailable" }[code] || "couldn't be played";
  fail(s.token, why);
});

// ------------------------------------------------------------------ queue ops

/** Play `tracks[start]` and queue the rest of the list (like clicking a row). */
function playTracks(tracks, start = 0, context = null) {
  if (!tracks.length) return;
  const items = tracks.map((t) => item(t));
  s.context = context;
  s.order = items.map((i) => i.qid);
  if (store.prefs.shuffle) {
    const first = items[start];
    const rest = items.filter((_, i) => i !== start);
    s.queue = [first, ...shuffleArray(rest)];
    load(0);
  } else {
    s.queue = items;
    load(start);
  }
}

function playNext(tracks) {
  const items = tracks.map((t) => item(t, { manual: true }));
  if (!current()) return playTracks(tracks, 0, { label: "Your queue" });
  s.queue.splice(s.index + 1, 0, ...items);
  emit("queue");
  toast(items.length === 1 ? `Playing “${items[0].title}” next` : `${items.length} songs will play next`);
}

function addToQueue(tracks) {
  const items = tracks.map((t) => item(t, { manual: true }));
  if (!current()) return playTracks(tracks, 0, { label: "Your queue" });
  // Manually queued songs stack in order, right after the current track.
  let at = s.index + 1;
  while (at < s.queue.length && s.queue[at].manual) at++;
  s.queue.splice(at, 0, ...items);
  emit("queue");
  toast(items.length === 1 ? "Added to queue" : `${items.length} songs added to queue`);
}

function removeAt(index) {
  if (index === s.index || index < 0 || index >= s.queue.length) return;
  s.queue.splice(index, 1);
  if (index < s.index) s.index--;
  emit("queue");
}

function clearUpcoming({ manualOnly = false } = {}) {
  const head = s.queue.slice(0, s.index + 1);
  const tail = manualOnly ? s.queue.slice(s.index + 1).filter((i) => !i.manual) : [];
  s.queue = [...head, ...tail];
  emit("queue");
}

function jump(index) {
  load(index);
}

function next({ auto = false } = {}) {
  const n = upcomingIndex();
  if (n !== null) return load(n);
  if (auto && store.prefs.autoplay && current()) return autoplaySimilar();
  if (auto) emit("state");
}

function prev() {
  if (audio.currentTime > 3 || s.index <= 0) {
    audio.currentTime = 0;
    return;
  }
  load(s.index - 1);
}

async function autoplaySimilar() {
  const seed = current();
  const token = s.token;
  let tracks;
  try {
    tracks = await api.radio(seed.id);
  } catch (err) {
    console.error("autoplay radio failed", err);
    return;
  }
  if (token !== s.token) return; // user started something else meanwhile
  const recent = new Set(s.queue.slice(-100).map((i) => i.id));
  const fresh = tracks.filter((t) => !recent.has(t.id)).slice(0, 20);
  if (!fresh.length) return;
  s.queue.push(...fresh.map((t) => item(t, { auto: true })));
  s.context = { label: `Similar to ${seed.title}`, href: null };
  toast(`Autoplaying songs similar to “${seed.title}”`);
  load(s.index + 1);
}

// ------------------------------------------------------------------ controls

function toggle() {
  const t = current();
  if (!t) return;
  if (s.needsLoad || !audio.getAttribute("src")) {
    load(s.index, { startAt: s.needsLoad ? s.pendingSeek : 0 });
    return;
  }
  if (audio.paused) audio.play().catch((err) => console.warn("resume failed", err));
  else audio.pause();
}

function seek(t) {
  if (!current()) return;
  if (s.needsLoad) {
    s.pendingSeek = t;
    emit("time");
    return;
  }
  audio.currentTime = Math.max(0, Math.min(t, duration() || t));
}

function seekBy(d) {
  seek(position() + d);
}

function duration() {
  const d = audio.duration;
  return Number.isFinite(d) && d > 0 ? d : current()?.duration_seconds || 0;
}

function position() {
  return s.needsLoad ? s.pendingSeek : audio.currentTime;
}

function setVolume(v) {
  v = Math.max(0, Math.min(1, v));
  audio.volume = v;
  audio.muted = v === 0 ? audio.muted : false;
  store.setPref("volume", v);
  store.setPref("muted", audio.muted);
}

function toggleMute() {
  audio.muted = !audio.muted;
  store.setPref("muted", audio.muted);
}

function toggleShuffle() {
  const on = !store.prefs.shuffle;
  store.setPref("shuffle", on);
  if (current()) {
    const head = s.queue.slice(0, s.index + 1);
    const upcoming = s.queue.slice(s.index + 1);
    if (on) {
      const manual = upcoming.filter((i) => i.manual);
      s.queue = [...head, ...manual, ...shuffleArray(upcoming.filter((i) => !i.manual))];
    } else if (s.order) {
      const rank = new Map(s.order.map((qid, i) => [qid, i]));
      const known = upcoming.filter((i) => rank.has(i.qid) && !i.manual).sort((a, b) => rank.get(a.qid) - rank.get(b.qid));
      const curRank = rank.get(current().qid) ?? -1;
      // Unshuffle: continue in list order after the current song, then wrap.
      const after = known.filter((i) => rank.get(i.qid) > curRank);
      const before = known.filter((i) => rank.get(i.qid) < curRank);
      const extra = upcoming.filter((i) => !rank.has(i.qid) || i.manual);
      s.queue = [...head, ...extra.filter((i) => i.manual), ...after, ...before, ...extra.filter((i) => !i.manual)];
    }
    emit("queue");
  }
  emit("state");
}

function cycleRepeat() {
  const order = ["off", "all", "one"];
  store.setPref("repeat", order[(order.indexOf(store.prefs.repeat) + 1) % order.length]);
  emit("state");
}

// ------------------------------------------------------------------ media session

function updateMediaSession() {
  if (!("mediaSession" in navigator)) return;
  const t = current();
  if (!t) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: t.title,
    artist: t.artist,
    album: t.album,
    artwork: t.thumb ? [{ src: t.thumb, sizes: "226x226" }] : [],
  });
}

if ("mediaSession" in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler("play", toggle);
  ms.setActionHandler("pause", toggle);
  ms.setActionHandler("nexttrack", () => next());
  ms.setActionHandler("previoustrack", prev);
  ms.setActionHandler("seekto", (d) => seek(d.seekTime));
}

// ------------------------------------------------------------------ session restore

let lastSave = 0;
function saveSession(force = false) {
  if (!force && Date.now() - lastSave < SESSION_SAVE_MS) return;
  lastSave = Date.now();
  if (!current()) return;
  const from = Math.max(0, s.index - 50);
  store.saveSession({
    queue: s.queue.slice(from, from + 250).map(({ qid, ...t }) => t),
    index: s.index - from,
    time: position(),
    context: s.context,
  });
}
audio.addEventListener("timeupdate", () => saveSession());
audio.addEventListener("pause", () => saveSession(true));
window.addEventListener("pagehide", () => saveSession(true));

function restoreSession() {
  const saved = store.loadSession();
  if (!saved?.queue?.length) return;
  s.queue = saved.queue.map((t) => item(t, { manual: !!t.manual }));
  s.order = s.queue.map((i) => i.qid);
  s.index = Math.min(Math.max(0, saved.index), s.queue.length - 1);
  s.context = saved.context;
  s.pendingSeek = saved.time || 0;
  s.needsLoad = true;
  updateMediaSession();
  emit("track");
  emit("queue");
  emit("time");
}

audio.volume = store.prefs.volume;
audio.muted = store.prefs.muted;

export const player = {
  audio,
  on: (type, fn) => events.addEventListener(type, fn),
  off: (type, fn) => events.removeEventListener(type, fn),
  get queue() { return s.queue; },
  get index() { return s.index; },
  get context() { return s.context; },
  get loading() { return s.loading; },
  get playing() { return !audio.paused && !s.loading; },
  get paused() { return audio.paused; },
  current,
  duration,
  position,
  playTracks,
  playNext,
  addToQueue,
  removeAt,
  clearUpcoming,
  jump,
  next,
  prev,
  toggle,
  seek,
  seekBy,
  setVolume,
  toggleMute,
  toggleShuffle,
  cycleRepeat,
  restoreSession,
  saveSession,
};
