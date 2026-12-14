// Everything the user owns lives in localStorage: liked songs, playlists,
// listening history, recent searches, player prefs and the last session.

const PREFIX = "mono.v1.";
const HISTORY_CAP = 300;
const SEARCHES_CAP = 10;

const listeners = new Map(); // topic -> Set<fn>

function emit(topic) {
  for (const fn of listeners.get(topic) || []) {
    try {
      fn();
    } catch (err) {
      console.error(`store listener for "${topic}" failed`, err);
    }
  }
}

function load(name, fallback) {
  const raw = localStorage.getItem(PREFIX + name);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw);
  } catch (err) {
    console.error(`store: "${name}" is corrupt, resetting it`, err);
    return fallback;
  }
}

let onSaveError = (err) => console.error(err);

function save(name, value, topic = name) {
  try {
    localStorage.setItem(PREFIX + name, JSON.stringify(value));
  } catch (err) {
    console.error(`store: could not save "${name}"`, err);
    onSaveError(err);
  }
  if (topic) emit(topic);
}

const state = {
  liked: load("liked", []),
  following: load("following", []),
  playlists: load("playlists", []),
  history: load("history", []),
  searches: load("searches", []),
  prefs: { volume: 0.8, muted: false, shuffle: false, repeat: "off", autoplay: true, queueOpen: false, homeGenre: "all", ...load("prefs", {}) },
};

/** Keep only the fields we render, so stored data stays small and predictable. */
export function slim(t) {
  return {
    id: t.id,
    title: t.title || "",
    artist: t.artist || "",
    artists: Array.isArray(t.artists) ? t.artists.map((a) => ({ name: a.name, id: a.id || null })) : undefined,
    album: t.album || "",
    album_id: t.album_id || null,
    duration: t.duration || "",
    duration_seconds: t.duration_seconds || null,
    thumb: t.thumb || "",
    explicit: !!t.explicit,
  };
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export const store = {
  on(topic, fn) {
    if (!listeners.has(topic)) listeners.set(topic, new Set());
    listeners.get(topic).add(fn);
    return () => listeners.get(topic).delete(fn);
  },
  onSaveError(fn) {
    onSaveError = fn;
  },

  // ---- liked songs ----
  get liked() {
    return state.liked;
  },
  isLiked(id) {
    return state.liked.some((t) => t.id === id);
  },
  toggleLike(track) {
    if (store.isLiked(track.id)) {
      state.liked = state.liked.filter((t) => t.id !== track.id);
      save("liked", state.liked);
      return false;
    }
    state.liked = [{ ...slim(track), addedAt: Date.now() }, ...state.liked];
    save("liked", state.liked);
    return true;
  },

  // ---- playlists ----
  get playlists() {
    return state.playlists;
  },
  playlist(id) {
    return state.playlists.find((p) => p.id === id) || null;
  },
  createPlaylist(name, tracks = []) {
    const now = Date.now();
    const p = {
      id: uid(),
      name: name?.trim() || `My Playlist #${state.playlists.length + 1}`,
      createdAt: now,
      updatedAt: now,
      tracks: tracks.map((t) => ({ ...slim(t), addedAt: now })),
    };
    state.playlists = [p, ...state.playlists];
    save("playlists", state.playlists);
    return p;
  },
  renamePlaylist(id, name) {
    const p = store.playlist(id);
    if (!p || !name.trim()) return;
    p.name = name.trim();
    p.updatedAt = Date.now();
    save("playlists", state.playlists);
  },
  /** Change a playlist's name, description and/or cover (a data URL, or null to remove). */
  updatePlaylist(id, { name, description, cover } = {}) {
    const p = store.playlist(id);
    if (!p) return;
    if (name !== undefined && name.trim()) p.name = name.trim().slice(0, 100);
    if (description !== undefined) p.description = description.trim().slice(0, 300);
    if (cover !== undefined) p.cover = cover || null;
    p.updatedAt = Date.now();
    save("playlists", state.playlists);
  },
  deletePlaylist(id) {
    state.playlists = state.playlists.filter((p) => p.id !== id);
    save("playlists", state.playlists);
  },
  /** Adds tracks not already in the playlist. Returns {added, skipped}. */
  addToPlaylist(id, tracks) {
    const p = store.playlist(id);
    if (!p) return { added: 0, skipped: tracks.length };
    const have = new Set(p.tracks.map((t) => t.id));
    const now = Date.now();
    const fresh = tracks.filter((t) => !have.has(t.id) && have.add(t.id));
    p.tracks.push(...fresh.map((t) => ({ ...slim(t), addedAt: now })));
    p.updatedAt = now;
    save("playlists", state.playlists);
    return { added: fresh.length, skipped: tracks.length - fresh.length };
  },
  removeFromPlaylist(id, index) {
    const p = store.playlist(id);
    if (!p) return;
    p.tracks.splice(index, 1);
    p.updatedAt = Date.now();
    save("playlists", state.playlists);
  },
  moveInPlaylist(id, from, to) {
    const p = store.playlist(id);
    if (!p || from === to) return;
    const [t] = p.tracks.splice(from, 1);
    p.tracks.splice(to, 0, t);
    p.updatedAt = Date.now();
    save("playlists", state.playlists);
  },

  // ---- history ----
  get history() {
    return state.history;
  },
  recordPlay(track) {
    const last = state.history[0];
    if (last && last.track.id === track.id && Date.now() - last.playedAt < 60_000) return;
    state.history = [{ track: slim(track), playedAt: Date.now() }, ...state.history].slice(0, HISTORY_CAP);
    save("history", state.history);
  },
  /** Most recent distinct tracks. */
  recentTracks(n = 20) {
    const seen = new Set();
    const out = [];
    for (const h of state.history) {
      if (seen.has(h.track.id)) continue;
      seen.add(h.track.id);
      out.push(h.track);
      if (out.length >= n) break;
    }
    return out;
  },
  clearHistory() {
    state.history = [];
    save("history", state.history);
  },

  /** Main artist of a track ("A, B & C" -> "A"). */
  mainArtist(t) {
    return (t.artist || "").split(/,| & | x | feat\.? | ft\.? /i)[0].trim();
  },
  /** Artists you keep coming back to (at least `minSongs` different songs),
   *  weighted towards recent plays. One stray play doesn't count. */
  topArtists(n = 4, { minSongs = 2 } = {}) {
    const score = new Map();
    const songs = new Map();
    state.history.forEach((x, i) => {
      const a = store.mainArtist(x.track);
      if (!a) return;
      score.set(a, (score.get(a) || 0) + 1 / (1 + i / 40));
      if (!songs.has(a)) songs.set(a, new Set());
      songs.get(a).add(x.track.id);
    });
    return [...score.entries()]
      .filter(([a]) => songs.get(a).size >= minSongs)
      .sort((a, b) => b[1] - a[1]).slice(0, n).map(([a]) => a);
  },

  // ---- followed artists ----
  get following() {
    return state.following;
  },
  isFollowing(id) {
    return state.following.some((a) => a.id === id);
  },
  /** Follow or unfollow an artist ({id, name, thumb}). Returns the new state. */
  toggleFollow(artist) {
    if (store.isFollowing(artist.id)) {
      state.following = state.following.filter((a) => a.id !== artist.id);
      save("following", state.following);
      return false;
    }
    state.following = [{ id: artist.id, name: artist.name, thumb: artist.thumb || "", followedAt: Date.now() }, ...state.following];
    save("following", state.following);
    return true;
  },

  // ---- searches ----
  get searches() {
    return state.searches;
  },
  addSearch(q) {
    q = q.trim();
    if (!q) return;
    state.searches = [q, ...state.searches.filter((s) => s.toLowerCase() !== q.toLowerCase())].slice(0, SEARCHES_CAP);
    save("searches", state.searches);
  },
  removeSearch(q) {
    state.searches = state.searches.filter((s) => s !== q);
    save("searches", state.searches);
  },

  // ---- prefs & session ----
  get prefs() {
    return state.prefs;
  },
  setPref(key, value) {
    state.prefs[key] = value;
    save("prefs", state.prefs);
  },
  loadSession: () => load("session", null),
  saveSession: (session) => save("session", session, null),

  // ---- import / export ----
  exportAll() {
    return {
      app: "umbra",
      version: 1,
      exportedAt: new Date().toISOString(),
      liked: state.liked,
      following: state.following,
      playlists: state.playlists,
      history: state.history,
    };
  },
  /** Merge an export into the current library. Returns a summary. */
  importAll(data) {
    if (!data || !["umbra", "mono"].includes(data.app) || !Array.isArray(data.playlists)) {
      throw new Error("This file isn't a library export from this app.");
    }
    const valid = (t) => t && typeof t.id === "string" && /^[\w-]{11}$/.test(t.id);
    let likedAdded = 0;
    for (const t of (data.liked || []).filter(valid)) {
      if (!store.isLiked(t.id)) {
        state.liked.push({ ...slim(t), addedAt: t.addedAt || Date.now() });
        likedAdded++;
      }
    }
    for (const a of data.following || []) {
      if (a && /^UC[\w-]{22}$/.test(a.id) && !store.isFollowing(a.id)) state.following.push({ id: a.id, name: String(a.name || ""), thumb: String(a.thumb || ""), followedAt: a.followedAt || Date.now() });
    }
    save("following", state.following);
    const names = new Set(state.playlists.map((p) => p.name));
    let playlistsAdded = 0;
    for (const p of data.playlists) {
      if (!p || typeof p.name !== "string") continue;
      const name = names.has(p.name) ? `${p.name} (imported)` : p.name;
      state.playlists.push({
        id: uid(),
        name,
        createdAt: p.createdAt || Date.now(),
        updatedAt: Date.now(),
        tracks: (p.tracks || []).filter(valid).map((t) => ({ ...slim(t), addedAt: t.addedAt || Date.now() })),
      });
      playlistsAdded++;
    }
    save("liked", state.liked);
    save("playlists", state.playlists);
    return { likedAdded, playlistsAdded };
  },
  resetAll() {
    for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX)) localStorage.removeItem(k);
    location.reload();
  },
};
