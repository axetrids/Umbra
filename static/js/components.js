// App-specific components: track lists, cards, track menus, drag & drop.
import { icon } from "./icons.js";
import { player } from "./player.js";
import { store, slim } from "./store.js";
import { api, warm } from "./api.js";
import { h, cover, likedCover, playlistCover, showMenu, toast, pickModal, promptModal, timeAgo } from "./ui.js";

import { linkItems } from "./links.js";

export const DRAG_TYPE = "application/x-umbra-tracks";

// ------------------------------------------------------------------ artist links

/** Artists of a track as [{name, id|null}] (older saved songs only have the name string). */
export function trackArtists(t) {
  if (Array.isArray(t.artists) && t.artists.length) return t.artists;
  return (t.artist || "").split(/, | & /).filter(Boolean).map((name) => ({ name, id: null }));
}

/** Open an artist page; looks the id up by name when we don't have it. */
export async function goToArtist({ name, id }) {
  if (id) {
    location.hash = `#/artist/${id}`;
    return;
  }
  try {
    const found = await api.artistId(name);
    location.hash = `#/artist/${found.id}`;
  } catch (err) {
    console.error("artist lookup failed", name, err);
    toast(`Couldn't find an artist page for ${name}`);
  }
}

/** "A, B" with each name linking to its artist page. */
export function artistLinks(t) {
  const span = h("span.artist-links");
  trackArtists(t).forEach((a, i) => {
    if (i) span.append(", ");
    span.append(h("a.artist-link", {
      href: a.id ? `#/artist/${a.id}` : "#",
      onclick: (e) => {
        e.stopPropagation();
        if (!a.id) {
          e.preventDefault();
          goToArtist(a);
        }
      },
    }, a.name));
  });
  return span;
}

// ------------------------------------------------------------------ track menu

export async function addToPlaylistFlow(tracks) {
  const options = store.playlists.map((p) => ({
    value: p.id,
    label: p.name,
    sub: `${p.tracks.length} song${p.tracks.length === 1 ? "" : "s"}`,
    cover: playlistCover(p, "sm"),
  }));
  const pick = await pickModal("Add to playlist", options, { createLabel: "New playlist" });
  if (!pick) return;
  let id = pick.value;
  if (pick.create) {
    const name = await promptModal("New playlist", { placeholder: "My playlist", confirm: "Create" });
    if (!name) return;
    const p = store.createPlaylist(name, tracks);
    toast(`Created “${p.name}”`, { action: { label: "Open", onClick: () => (location.hash = `#/playlist/${p.id}`) } });
    return;
  }
  const { added, skipped } = store.addToPlaylist(id, tracks);
  const name = store.playlist(id)?.name;
  if (added) toast(`Added ${added === 1 ? "to" : `${added} songs to`} “${name}”${skipped ? ` (${skipped} already there)` : ""}`);
  else toast(`Already in “${name}”`);
}

export function trackMenu(track, at, { playlistId, index } = {}) {
  const liked = store.isLiked(track.id);
  showMenu([
    { label: "Play next", icon: "playNext", onClick: () => player.playNext([track]) },
    { label: "Add to queue", icon: "queue", onClick: () => player.addToQueue([track]) },
    "divider",
    { label: "Add to playlist…", icon: "listAdd", onClick: () => addToPlaylistFlow([track]) },
    playlistId != null && {
      label: "Remove from this playlist", icon: "minus", danger: true,
      onClick: () => store.removeFromPlaylist(playlistId, index),
    },
    { label: liked ? "Remove from Liked Songs" : "Save to Liked Songs", icon: "heart", onClick: () => store.toggleLike(track) },
    "divider",
    ...trackArtists(track).slice(0, 3).map((a) => ({ label: `Go to ${a.name}`, icon: "user", onClick: () => goToArtist(a) })),
    track.album_id && { label: "Go to album", icon: "disc", onClick: () => (location.hash = `#/album/${track.album_id}`) },
    { label: "Go to song radio", icon: "radio", onClick: () => (location.hash = `#/radio/${track.id}`) },
    "divider",
    ...linkItems("song", track.id),
  ], at);
}

// ------------------------------------------------------------------ like button

export function likeButton(track, { cls = "" } = {}) {
  const btn = h(`button.icon-btn.like-btn${cls ? "." + cls : ""}`, {
    type: "button",
    dataset: { likeId: track.id },
    onclick: (e) => {
      e.stopPropagation();
      const now = store.toggleLike(track);
      toast(now ? "Saved to Liked Songs" : "Removed from Liked Songs", { duration: 2000 });
    },
  });
  paintLike(btn, store.isLiked(track.id));
  return btn;
}

function paintLike(btn, liked) {
  if (liked && btn.dataset.liked === "0") {
    btn.classList.remove("pop");
    void btn.offsetWidth;
    btn.classList.add("pop");
  }
  btn.dataset.liked = liked ? "1" : "0";
  btn.replaceChildren(icon("heart", { filled: liked }));
  btn.classList.toggle("on", liked);
  const label = liked ? "Remove from Liked Songs" : "Save to Liked Songs";
  btn.title = label;
  btn.setAttribute("aria-label", label);
}

store.on("liked", () => {
  for (const btn of document.querySelectorAll("[data-like-id]")) paintLike(btn, store.isLiked(btn.dataset.likeId));
});

// ------------------------------------------------------------------ track list

function explicitBadge(t) {
  return t.explicit ? h("span.explicit", { title: "Explicit" }, "E") : null;
}

function equalizer() {
  return h("span.eq", h("i"), h("i"), h("i"));
}

/**
 * tracks: track objects (may carry addedAt / playedAt)
 * opts.context: {label, href} shown in the queue as "Playing from"
 * opts.playlistId: enables remove + drag-reorder for a local playlist
 * opts.dateCol: "added" | "played" | null
 * opts.queue: the full list to queue when a row is played (defaults to `tracks`;
 *   used when only the first few songs of a longer list are shown)
 */
export function trackList(tracks, { context = null, playlistId = null, dateCol = null, showAlbum = true, compact = false, queue = tracks } = {}) {
  const list = h(`div.tracklist${compact ? ".compact" : ""}${dateCol ? ".with-date" : ""}${showAlbum ? "" : ".no-album"}`, { role: "list" });
  if (!compact) {
    list.append(
      h("div.tl-head",
        h("span.tl-num", "#"),
        h("span", "Title"),
        showAlbum ? h("span.tl-album", "Album") : null,
        dateCol ? h("span.tl-date", dateCol === "played" ? "Played" : "Date added") : null,
        h("span"),
        h("span.tl-dur", icon("clock")),
        h("span")),
    );
  }

  tracks.forEach((t, i) => {
    const row = h("div.track-row", {
      role: "listitem",
      tabindex: 0,
      style: i < 25 ? `--i:${i}` : null,
      draggable: true,
      dataset: { id: t.id, index: i },
      onclick: (e) => {
        if (e.target.closest("button, a")) return;
        player.playTracks(queue, i, context);
      },
      onkeydown: (e) => {
        if (e.key === "Enter") player.playTracks(queue, i, context);
      },
      oncontextmenu: (e) => {
        e.preventDefault();
        trackMenu(t, e, { playlistId, index: i });
      },
      onmouseenter: () => {
        clearTimeout(row._hover);
        row._hover = setTimeout(() => warm(t.id), 300); // hover intent: resolve early
      },
      onmouseleave: () => clearTimeout(row._hover),
      ondragstart: (e) => {
        e.dataTransfer.effectAllowed = "copyMove";
        e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ tracks: [slim(t)], from: playlistId, index: i }));
        e.dataTransfer.setData("text/plain", `${t.title} — ${t.artist}`);
        row.classList.add("dragging");
      },
      ondragend: () => row.classList.remove("dragging"),
    },
      h("span.tl-num",
        h("span.num", String(i + 1)),
        h("span.play-glyph", icon("play")),
        equalizer(),
        h("span.spinner")),
      h("div.tl-title",
        h("img.thumb", { src: t.thumb || "", alt: "", loading: "lazy" }),
        h("div.tl-text",
          h("div.title", t.title),
          h("div.sub", explicitBadge(t), artistLinks(t)))),
      showAlbum ? h("span.tl-album", t.album_id
        ? h("a.artist-link", { href: `#/album/${t.album_id}`, onclick: (e) => e.stopPropagation() }, t.album)
        : (t.album || "")) : null,
      dateCol ? h("span.tl-date", timeAgo(dateCol === "played" ? t.playedAt : t.addedAt)) : null,
      likeButton(t, { cls: "tl-like" }),
      h("span.tl-dur", t.duration || ""),
      h("button.icon-btn.tl-more", {
        type: "button",
        title: "More options",
        "aria-label": `More options for ${t.title}`,
        onclick: (e) => {
          e.stopPropagation();
          trackMenu(t, e.currentTarget, { playlistId, index: i });
        },
      }, icon("more")),
    );

    if (playlistId != null) enableReorder(row, playlistId, i);
    list.append(row);
  });

  paintRows(list);
  return list;
}

function enableReorder(row, playlistId, index) {
  row.addEventListener("dragover", (e) => {
    if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    const r = row.getBoundingClientRect();
    const below = e.clientY > r.top + r.height / 2;
    row.classList.toggle("drop-above", !below);
    row.classList.toggle("drop-below", below);
  });
  row.addEventListener("dragleave", () => row.classList.remove("drop-above", "drop-below"));
  row.addEventListener("drop", (e) => {
    const raw = e.dataTransfer.getData(DRAG_TYPE);
    row.classList.remove("drop-above", "drop-below");
    if (!raw) return;
    e.preventDefault();
    e.stopPropagation();
    const data = JSON.parse(raw);
    const r = row.getBoundingClientRect();
    let to = index + (e.clientY > r.top + r.height / 2 ? 1 : 0);
    if (data.from === playlistId) {
      if (data.index < to) to--;
      store.moveInPlaylist(playlistId, data.index, to);
    } else {
      const { added } = store.addToPlaylist(playlistId, data.tracks);
      if (added) store.moveInPlaylist(playlistId, store.playlist(playlistId).tracks.length - 1, to);
    }
  });
}

/** Sync playing / loading / paused classes on every visible track row. */
export function paintRows(root = document) {
  const cur = player.current();
  for (const row of root.querySelectorAll(".track-row")) {
    const isCur = !!cur && row.dataset.id === cur.id;
    row.classList.toggle("is-current", isCur);
    row.classList.toggle("is-loading", isCur && player.loading);
    row.classList.toggle("is-paused", isCur && player.paused);
  }
  for (const card of root.querySelectorAll("[data-play-key]")) {
    const playing = card.dataset.playKey === currentKey() && !player.paused;
    card.classList.toggle("is-playing", playing);
  }
}
for (const ev of ["track", "state"]) player.on(ev, () => paintRows());

// ------------------------------------------------------------------ cards

/** Identifies "what is playing" for card play buttons (a context href or a track id). */
function currentKey() {
  return player.context?.href || "";
}

export function playCircle(onClick, { size = "md", label = "Play", key = "" } = {}) {
  const btn = h(`button.play-circle.${size}`, {
    type: "button",
    title: label,
    "aria-label": label,
    dataset: key ? { playKey: key } : undefined,
    onclick: (e) => {
      e.preventDefault(); // buttons sit inside card links
      e.stopPropagation();
      if (key && key === currentKey() && player.current()) return player.toggle();
      onClick();
    },
  }, h("span.when-paused", icon("play")), h("span.when-playing", icon("pause")));
  return btn;
}

export function card({ coverEl, title, subtitle, href, onPlay, playKey, round = false, menu = null }) {
  const el = h(`a.card${round ? ".round" : ""}`, {
    href: href || "#",
    onclick: href ? null : (e) => { e.preventDefault(); onPlay?.(); },
    oncontextmenu: menu ? (e) => { e.preventDefault(); menu(e); } : null,
  },
    h("div.card-art", coverEl, onPlay ? playCircle(onPlay, { key: playKey }) : null),
    h("div.card-title", title),
    subtitle ? h("div.card-sub", subtitle) : null);
  return el;
}

/** Right-click menu for an album or YouTube playlist (loads its songs on demand). */
export function collectionMenu({ kind, id, title }, at) {
  const href = kind === "album" ? `#/album/${id}` : `#/ytplaylist/${id}`;
  const load = async () => {
    try {
      return kind === "album" ? await api.album(id) : await api.playlist(id);
    } catch (err) {
      console.error(err);
      toast(`Couldn't load “${title}”`);
      return null;
    }
  };
  showMenu([
    { label: "Play", icon: "play", onClick: async () => { const d = await load(); if (d) player.playTracks(d.tracks, 0, { label: d.title, href }); } },
    { label: "Add to queue", icon: "queue", onClick: async () => {
      const d = await load();
      if (d) { player.addToQueue(d.tracks); toast(`Added ${d.tracks.length} songs to the queue`); }
    } },
    { label: "Save as playlist", icon: "libraryAdd", onClick: async () => {
      const d = await load();
      if (d) { const p = store.createPlaylist(d.title, d.tracks); toast(`Saved “${p.name}”`, { action: { label: "Open", onClick: () => (location.hash = `#/playlist/${p.id}`) } }); }
    } },
    { label: kind === "album" ? "Go to album" : "Open playlist", icon: kind === "album" ? "disc" : "library", onClick: () => (location.hash = href) },
    "divider",
    ...linkItems(kind === "album" ? "album" : "playlist", id),
  ], at);
}

export function artistMenu(a, at) {
  const href = `#/artist/${a.id}`;
  const following = store.isFollowing(a.id);
  showMenu([
    { label: "Play top songs", icon: "play", onClick: async () => {
      try {
        const data = await api.artist(a.id);
        player.playTracks(data.top_songs, 0, { label: data.name, href });
      } catch (err) {
        console.error(err);
        toast(`Couldn't play ${a.name}`);
      }
    } },
    { label: `${a.name} mix`, icon: "radio", onClick: () => (location.hash = `#/mix/${encodeURIComponent(a.name)}`) },
    { label: following ? "Unfollow" : "Follow", icon: following ? "close" : "plus", onClick: () => {
      const now = store.toggleFollow(a);
      toast(now ? `Following ${a.name}` : `Unfollowed ${a.name}`, { duration: 2000 });
    } },
    { label: "Go to artist", icon: "user", onClick: () => (location.hash = href) },
    "divider",
    ...linkItems("artist", a.id),
  ], at);
}

/** Round card for an artist; the play button plays their top songs. */
export function artistCard(a, { subtitle = "Artist" } = {}) {
  const href = `#/artist/${a.id}`;
  return card({
    coverEl: cover([a.thumb], { iconName: "user", cls: "round" }),
    title: a.name,
    subtitle,
    href,
    round: true,
    playKey: href,
    menu: (e) => artistMenu(a, e),
    onPlay: async () => {
      try {
        const data = await api.artist(a.id);
        player.playTracks(data.top_songs, 0, { label: data.name, href });
      } catch (err) {
        console.error(err);
        toast(`Couldn't play ${a.name}`);
      }
    },
  });
}

/** Card for an album / single with "2022 · Album" underneath. */
export function releaseCard(r, { showArtist = false } = {}) {
  const href = `#/album/${r.id}`;
  return card({
    coverEl: cover([r.thumb]),
    title: r.title,
    subtitle: showArtist ? `${r.kind} · ${r.artist}` : [r.year, r.kind].filter(Boolean).join(" · "),
    href,
    playKey: href,
    menu: (e) => collectionMenu({ kind: "album", id: r.id, title: r.title }, e),
    onPlay: async () => {
      try {
        const data = await api.album(r.id);
        player.playTracks(data.tracks, 0, { label: data.title, href });
      } catch (err) {
        console.error(err);
        toast(`Couldn't load “${r.title}”`);
      }
    },
  });
}

/** Follow / Following toggle that stays in sync everywhere. */
export function followButton(artist, { cls = "" } = {}) {
  const btn = h(`button.btn.follow-btn${cls ? "." + cls : ""}`, {
    type: "button",
    dataset: { followId: artist.id },
    onclick: (e) => {
      e.preventDefault();
      e.stopPropagation();
      const now = store.toggleFollow(artist);
      toast(now ? `Following ${artist.name}` : `Unfollowed ${artist.name}`, { duration: 2000 });
    },
  });
  paintFollow(btn);
  return btn;
}

function paintFollow(btn) {
  const on = store.isFollowing(btn.dataset.followId);
  btn.textContent = on ? "Following" : "Follow";
  btn.classList.toggle("on", on);
}

store.on("following", () => document.querySelectorAll("[data-follow-id]").forEach(paintFollow));

export function trackCard(track, list, index, context) {
  return card({
    coverEl: cover([track.thumb]),
    title: track.title,
    subtitle: h("span", explicitBadge(track), track.artist),
    onPlay: () => player.playTracks(list, index, context),
    menu: (e) => trackMenu(track, e),
  });
}

export function shelf(title, cards, { href, more = "Show all" } = {}) {
  if (!cards.length) return null;
  return h("section.shelf",
    h("div.shelf-head", h("h2", title), href ? h("a.shelf-more", { href }, more) : null),
    h("div.shelf-row", cards));
}

/** Let tracks dragged from any list be dropped onto a card (Liked Songs or a playlist). */
export function makeDropTarget(el, id) {
  el.addEventListener("dragover", (e) => {
    if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    el.classList.add("drop-target");
  });
  el.addEventListener("dragleave", () => el.classList.remove("drop-target"));
  el.addEventListener("drop", (e) => {
    el.classList.remove("drop-target");
    const raw = e.dataTransfer.getData(DRAG_TYPE);
    if (!raw) return;
    e.preventDefault();
    const { tracks } = JSON.parse(raw);
    if (id === "liked") {
      const fresh = tracks.filter((t) => !store.isLiked(t.id));
      fresh.forEach((t) => store.toggleLike(t));
      toast(fresh.length ? "Saved to Liked Songs" : "Already in Liked Songs");
      return;
    }
    const { added } = store.addToPlaylist(id, tracks);
    const name = store.playlist(id)?.name;
    toast(added ? `Added to “${name}”` : `Already in “${name}”`);
  });
}
