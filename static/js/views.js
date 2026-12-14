// Page views. Each returns a DOM node (or a promise of one) for the main panel.
import { api } from "./api.js";
import { icon } from "./icons.js";
import { player } from "./player.js";
import { store } from "./store.js";
import {
  h, cover, likedCover, playlistCover, imageToCover, modal, fmtTotal, greeting, timeAgo, showMenu, toast,
  promptModal, confirmModal, downloadJson, pickFile, iconButton,
} from "./ui.js";
import {
  trackList, card, shelf, playCircle, addToPlaylistFlow, trackMenu, makeDropTarget,
  artistLinks, artistCard, releaseCard, followButton, collectionMenu, artistMenu,
} from "./components.js";
import { linkItems } from "./links.js";

// ------------------------------------------------------------------ shared bits

function skeletonShelf() {
  return h("section.shelf",
    h("div.shelf-head", h("div.skel.skel-title")),
    h("div.shelf-row", Array.from({ length: 6 }, () => h("div.card.skel-card", h("div.skel.skel-art"), h("div.skel.skel-line"), h("div.skel.skel-line.short")))));
}

/** Friendly empty / error state: ringed icon, title, line of help, up to two actions.
 *  action: {href, label} or {onClick, label}; pass an array for two. */
function emptyState(iconName, title, text, action) {
  const actions = [action].flat().filter(Boolean).map((a, i) => a.href
    ? h(`a.btn${i === 0 ? ".primary" : ""}`, { href: a.href }, a.label)
    : h(`button.btn${i === 0 ? ".primary" : ""}`, { type: "button", onclick: a.onClick }, a.label));
  return h("div.empty",
    h("div.empty-rings", h("span"), h("span"), h("div.empty-icon", icon(iconName))),
    h("h2", title),
    text ? h("p", text) : null,
    actions.length ? h("div.empty-actions", actions) : null);
}

function errorState(err) {
  console.error(err);
  const offline = !navigator.onLine;
  return emptyState(offline ? "radio" : "close",
    offline ? "You're offline" : "Something went wrong",
    offline ? "Check your internet connection, then try again." : (err.detail || err.message || "Please try again."),
    { label: "Try again", onClick: () => window.dispatchEvent(new HashChangeEvent("hashchange")) });
}

/** Big header used by playlists, albums, Liked Songs, history and radio. */
function collectionHeader({ coverEl, kind, title, meta, description, onTitleClick, onCoverClick }) {
  const titleEl = h("h1.coll-title", { class: title.length > 28 ? "long" : "" }, title);
  if (onTitleClick) {
    titleEl.classList.add("editable");
    titleEl.title = "Edit details";
    titleEl.addEventListener("click", onTitleClick);
  }
  if (onCoverClick) {
    coverEl = h("button.cover-edit", { type: "button", title: "Choose photo", "aria-label": "Edit details", onclick: onCoverClick },
      coverEl, h("span.cover-edit-hint", icon("edit"), "Choose photo"));
  }
  return h("header.coll-header", coverEl, h("div.coll-info", h("div.coll-kind", kind), titleEl,
    description ? h("p.coll-desc", description) : null, h("div.coll-meta", meta)));
}

function actionBar({ tracks, context, extra = [] }) {
  const playKey = context?.href;
  return h("div.action-bar",
    tracks.length ? playCircle(() => player.playTracks(tracks, 0, context), { size: "lg", key: playKey }) : null,
    tracks.length ? h("button.icon-btn.big", {
      type: "button", title: "Shuffle play", "aria-label": "Shuffle play",
      onclick: () => {
        if (!store.prefs.shuffle) player.toggleShuffle();
        player.playTracks(tracks, Math.floor(Math.random() * tracks.length), context);
      },
    }, icon("shuffle")) : null,
    ...extra);
}

const pageTitle = (t) => (document.title = t ? `${t} · Umbra` : "Umbra");

// ------------------------------------------------------------------ home

const mixCache = new Map(); // artist (lowercase) -> Promise<mix>

function loadMix(artist) {
  const key = artist.toLowerCase();
  if (!mixCache.has(key)) {
    const p = api.mix(artist);
    p.catch(() => mixCache.delete(key)); // let a failed mix be retried later
    mixCache.set(key, p);
  }
  return mixCache.get(key);
}

const mixHref = (artist) => `#/mix/${encodeURIComponent(artist)}`;

let discoverPromise = null;
function loadDiscover() {
  if (!discoverPromise) {
    discoverPromise = api.discover();
    discoverPromise.catch(() => (discoverPromise = null));
  }
  return discoverPromise;
}

const HOT_SONGS = 8;

/** The playlist to feature for a genre: prefer "today's"/this year's hits. */
function featuredPlaylist(genre) {
  const year = String(new Date().getFullYear());
  const lists = genre.playlists;
  return lists.find((p) => /today|hotlist|new|current/i.test(p.title))
    || lists.find((p) => p.title.includes(year))
    || lists.find((p) => /hits/i.test(p.title))
    || lists[0];
}

function hotSkeleton() {
  return h("section.hot.hot-skel",
    h("div.hot-feature", h("div.skel", { style: "aspect-ratio:1;width:100%" }), h("div.skel.skel-title")),
    h("div.hot-list", Array.from({ length: HOT_SONGS }, () => h("div.skel", { style: "height:52px;margin:3px 0" }))));
}

/** Big "hot right now" card: cover + title on the left, 8 songs on the right. */
function hotCard({ title, sub, href, tracks, label }) {
  const context = { label: title, href };
  return h("section.hot",
    h("div.hot-feature",
      cover(tracks.slice(0, 4).map((t) => t.thumb)),
      h("div",
        h("div.eyebrow", label),
        h("div.hot-title", href ? h("a", { href }, title) : title),
        h("div.hot-sub", sub)),
      h("div.hot-actions",
        playCircle(() => player.playTracks(tracks, 0, context), { size: "md", key: href }),
        h("button.btn.sm", { type: "button", onclick: () => {
          if (!store.prefs.shuffle) player.toggleShuffle();
          player.playTracks(tracks, Math.floor(Math.random() * tracks.length), context);
        } }, icon("shuffle"), "Shuffle"))),
    h("div.hot-list",
      h("div.hot-head", h("h2", "Top songs"), href ? h("a.shelf-more", { href }, `All ${tracks.length} →`) : null),
      trackList(tracks.slice(0, HOT_SONGS), { context, compact: true, showAlbum: false, queue: tracks })));
}

function playlistItemCard(p) {
  const href = `#/ytplaylist/${p.id}`;
  return card({
    coverEl: cover([p.thumb]), title: p.title, subtitle: p.subtitle, href, playKey: href,
    menu: (e) => collectionMenu({ kind: "playlist", id: p.id, title: p.title }, e),
    onPlay: async () => {
      try {
        const data = await api.playlist(p.id);
        player.playTracks(data.tracks, 0, { label: data.title, href });
      } catch (err) {
        console.error(err);
        toast(`Couldn't load “${p.title}”`);
      }
    },
  });
}

/** "Because you play X": an artist mix from what you actually listen to. */
function forYouShelf() {
  const artist = store.topArtists(1)[0];
  const seed = store.recentTracks(1)[0];
  if (!artist && !seed) return null;
  const slot = skeletonShelf();
  const load = artist
    ? loadMix(artist).then((m) => ({ title: `Because you play ${m.artist}`, href: mixHref(m.artist), tracks: m.tracks }))
    : api.radio(seed.id).then((tracks) => ({ title: `More like ${seed.title}`, href: `#/radio/${seed.id}`, tracks: tracks.filter((t) => t.id !== seed.id) }));
  load
    .then(({ title, href, tracks }) => {
      const picks = tracks.slice(0, 12);
      const ctx = { label: title, href };
      slot.replaceWith(shelf(title, picks.map((t, i) => card({
        coverEl: cover([t.thumb]), title: t.title, subtitle: t.artist,
        onPlay: () => player.playTracks(tracks, i, ctx),
      })), { href, more: "See all →" }) || "");
    })
    .catch((err) => {
      console.error("for-you shelf failed", err);
      slot.remove();
    });
  return slot;
}

export function homeView() {
  pageTitle("Home");
  const root = h("div.page.home");
  const genreKey = store.prefs.homeGenre || "all";

  const pills = h("div.genre-pills", { role: "tablist" });
  const hotSlot = hotSkeleton();
  const genreSlot = skeletonShelf();
  root.append(
    h("section.home-hero", h("div", h("div.eyebrow", greeting()), h("h1", "What are we playing?"))),
    pills, hotSlot);
  const forYou = forYouShelf();
  if (forYou) root.append(forYou);
  root.append(genreSlot);

  if (store.following.length) {
    const followed = store.following.slice(0, 12);
    const newSlot = skeletonShelf();
    root.append(newSlot);
    api.latestReleases(followed.map((a) => a.id))
      .then((releases) => newSlot.replaceWith(shelf("New from artists you follow", releases.map((r) => releaseCard(r, { showArtist: true }))) || ""))
      .catch((err) => {
        console.error("latest releases failed", err);
        newSlot.remove();
      });
    root.append(shelf("Your artists", followed.map((a) => artistCard(a)), { href: "#/library", more: "Library →" }));
  }

  const recent = store.recentTracks(6);
  if (recent.length) {
    const ctx = { label: "Recently played", href: "#/recent" };
    root.append(
      h("div.section-head", h("h2", "Jump back in"), h("a.shelf-more", { href: "#/recent" }, "History →")),
      h("div.jump-list", recent.map((t, i) => {
        const playedAt = store.history.find((x) => x.track.id === t.id)?.playedAt;
        return h("div.jump-item", {
          onclick: () => player.playTracks(recent, i, ctx),
          oncontextmenu: (e) => {
            e.preventDefault();
            trackMenu(t, e);
          },
        },
          h("img.thumb", { src: t.thumb || "", alt: "", loading: "lazy" }),
          h("div.jt", h("div.title", t.title), h("div.sub", artistLinks(t))),
          playedAt ? h("span.when", timeAgo(playedAt)) : null);
      })));
  }
  const playlists = [...store.playlists].sort((a, b) => b.updatedAt - a.updatedAt);
  if (playlists.length) {
    root.append(shelf("Your playlists", playlists.slice(0, 8).map(playlistCard), { href: "#/library", more: "Library →" }));
  }
  root.append(h("a.explore-cta", { href: "#/explore" },
    h("div", h("strong", "Explore more"), "New releases, moods and every genre"),
    h("span.arrow", "→")));

  loadDiscover()
    .then((d) => {
      const genres = d.genres || [];
      const selected = genres.find((g) => g.key === genreKey);
      pills.replaceChildren(
        ...[{ key: "all", label: "All" }, ...genres].map((g) => h("button.genre-pill", {
          type: "button", role: "tab",
          class: g.key === (selected ? selected.key : "all") ? "on" : "",
          "aria-selected": String(g.key === (selected ? selected.key : "all")),
          onclick: () => {
            if (g.key === (store.prefs.homeGenre || "all")) return;
            store.setPref("homeGenre", g.key);
            const top = document.getElementById("main-scroll").scrollTop;
            const fresh = homeView();
            root.replaceWith(fresh);
            document.getElementById("main-scroll").scrollTop = top;
          },
        }, g.label)));

      // Hot card: global hits for "All", otherwise the genre's featured playlist.
      if (!selected && d.hits) {
        hotSlot.replaceWith(hotCard({ title: d.hits.title, sub: "The biggest songs right now", href: `#/ytplaylist/${d.hits.id}`, tracks: d.hits.tracks, label: "Hot right now" }));
      } else if (selected) {
        const fp = featuredPlaylist(selected);
        api.playlist(fp.id)
          .then((pl) => hotSlot.replaceWith(hotCard({ title: pl.title, sub: `${selected.label} · ${pl.tracks.length} songs`, href: `#/ytplaylist/${fp.id}`, tracks: pl.tracks, label: `Top in ${selected.label}` })))
          .catch((err) => {
            console.error("featured playlist failed", err);
            hotSlot.remove();
          });
      } else {
        hotSlot.remove();
      }

      // One genre shelf: the selected genre, or a rotating pick for "All".
      const shelfGenres = selected ? [selected] : genres.slice(0, 2);
      const nodes = shelfGenres.map((g) => shelf(selected ? `${g.label} playlists` : `${g.label} picks`, g.playlists.slice(0, 10).map(playlistItemCard))).filter(Boolean);
      genreSlot.replaceWith(...nodes);
    })
    .catch((err) => {
      console.error("discover failed", err);
      pills.remove();
      hotSlot.replaceWith(errorState(err));
      genreSlot.remove();
    });
  return root;
}

export function mixView({ artist }) {
  pageTitle(`${artist} Mix`);
  const root = h("div.page.collection");
  root.append(h("header.coll-header", h("div.cover.xl.skel"), h("div.coll-info", h("div.skel.skel-line.short"), h("div.skel.skel-title.big"), h("div.skel.skel-line"))));
  loadMix(artist)
    .then((mix) => {
      const href = mixHref(artist);
      const context = { label: `${mix.artist} Mix`, href };
      root.replaceChildren(
        collectionHeader({ coverEl: cover(mix.tracks.map((t) => t.thumb), { cls: "xl" }), kind: "Mix", title: `${mix.artist} Mix`,
          meta: `${mix.artist} and similar artists · ${fmtTotal(mix.tracks)}` }),
        actionBar({ tracks: mix.tracks, context, extra: [
          h("button.btn", { type: "button", onclick: () => {
            const p = store.createPlaylist(`${mix.artist} Mix`, mix.tracks);
            toast(`Saved “${p.name}”`, { action: { label: "Open", onClick: () => (location.hash = `#/playlist/${p.id}`) } });
          } }, icon("libraryAdd"), "Save as playlist"),
        ] }),
        trackList(mix.tracks, { context }),
      );
    })
    .catch((err) => root.replaceChildren(errorState(err)));
  return root;
}

export function exploreView() {
  pageTitle("Explore");
  const root = h("div.page");
  root.append(h("div.page-head", h("div", h("div.eyebrow", "Browse"), h("h1", "Explore"))));
  const genreSlot = skeletonShelf();
  const slots = [skeletonShelf(), skeletonShelf()];
  root.append(genreSlot, ...slots);

  loadDiscover()
    .then((d) => genreSlot.replaceWith(...(d.genres || []).map((g) => shelf(g.label, g.playlists.map(playlistItemCard))).filter(Boolean)))
    .catch((err) => {
      console.error("discover failed", err);
      genreSlot.remove();
    });
  api.home()
    .then((shelves) => {
      const nodes = shelves.map((s) => shelf(s.title, s.items.map(homeItemCard))).filter(Boolean);
      slots[0].replaceWith(...nodes);
      slots[1].remove();
    })
    .catch((err) => {
      slots[1].remove();
      slots[0].replaceWith(errorState(err));
    });
  return root;
}

function homeItemCard(item) {
  if (item.type === "song") {
    return card({ coverEl: cover([item.thumb]), title: item.title, subtitle: item.subtitle,
      onPlay: () => player.playTracks([item.track], 0, { label: item.title, href: null }),
      menu: (e) => trackMenu(item.track, e) });
  }
  const href = item.type === "album" ? `#/album/${item.id}` : `#/ytplaylist/${item.id}`;
  return card({
    coverEl: cover([item.thumb]),
    title: item.title,
    subtitle: item.subtitle || (item.type === "album" ? "Album" : "Playlist"),
    href,
    playKey: href,
    menu: (e) => collectionMenu({ kind: item.type === "album" ? "album" : "playlist", id: item.id, title: item.title }, e),
    onPlay: async () => {
      try {
        const data = item.type === "album" ? await api.album(item.id) : await api.playlist(item.id);
        player.playTracks(data.tracks, 0, { label: data.title, href });
      } catch (err) {
        console.error(err);
        toast(`Couldn't load “${item.title}”`);
      }
    },
  });
}

function playlistCard(p) {
  const href = `#/playlist/${p.id}`;
  return card({
    coverEl: playlistCover(p),
    title: p.name,
    subtitle: `Playlist • ${p.tracks.length} song${p.tracks.length === 1 ? "" : "s"}`,
    href,
    playKey: href,
    menu: (e) => playlistMenu(p, e),
    onPlay: p.tracks.length ? () => player.playTracks(p.tracks, 0, { label: p.name, href }) : null,
  });
}

// ------------------------------------------------------------------ search

let searchAbort = null;

export function searchView({ q = "" }) {
  pageTitle(q ? `Search: ${q}` : "Search");
  const root = h("div.page.search-page");
  const results = h("div.search-results");
  root.append(results);

  if (!q.trim()) {
    const recents = store.searches;
    results.append(
      recents.length
        ? h("section",
          h("div.shelf-head", h("h2", "Recent searches")),
          h("div.chips", recents.map((s) => h("span.chip",
            h("a", { href: `#/search?q=${encodeURIComponent(s)}` }, s),
            h("button", { type: "button", title: "Remove", "aria-label": `Remove ${s}`, onclick: (e) => {
              e.currentTarget.parentElement.remove();
              store.removeSearch(s);
            } }, icon("close"))))))
        : emptyState("search", "Search for anything", "Songs, artists, albums or playlists. You can also paste an Umbra or YouTube link here.", { href: "#/explore", label: "Explore instead" }),
    );
    return root;
  }

  results.append(h("div.loading-row", h("span.spinner.lg"), "Searching…"));
  searchAbort?.abort();
  const ctrl = new AbortController();
  searchAbort = ctrl;
  const artistsP = api.searchArtists(q, ctrl.signal).catch((err) => {
    if (err.name !== "AbortError") console.error("artist search failed", err);
    return [];
  });
  Promise.all([api.search(q, ctrl.signal), artistsP])
    .then(([tracks, artists]) => {
      results.replaceChildren();
      if (!tracks.length) {
        results.append(emptyState("search", `Couldn't find “${q}”`, "Check the spelling, or try fewer or different keywords.", { href: "#/explore", label: "Browse Explore" }));
        return;
      }
      const ctx = { label: `Search: ${q}`, href: `#/search?q=${encodeURIComponent(q)}` };
      const norm = (x) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
      // The artist wins the top spot when the query is (nearly) their name.
      const topArtist = artists.find((a) => norm(a.name) === norm(q)) || (artists[0] && norm(artists[0].name).startsWith(norm(q)) && norm(q).length >= 4 ? artists[0] : null);
      let topCard;
      if (topArtist) {
        const href = `#/artist/${topArtist.id}`;
        topCard = h("a.top-result", { href },
          cover([topArtist.thumb], { cls: "lg.round", iconName: "user" }),
          h("div.top-title", topArtist.name),
          h("div.top-sub", h("span.pill", "Artist")),
          playCircle(async () => {
            try {
              const data = await api.artist(topArtist.id);
              player.playTracks(data.top_songs, 0, { label: data.name, href });
            } catch (err) {
              console.error(err);
              toast(`Couldn't play ${topArtist.name}`);
            }
          }, { size: "md", key: href }));
      } else {
        const top = tracks[0];
        topCard = h("div.top-result", {
          onclick: (e) => {
            if (!e.target.closest("a, button")) player.playTracks(tracks, 0, ctx);
          },
        },
          cover([top.thumb], { cls: "lg" }),
          h("div.top-title", top.title),
          h("div.top-sub", top.explicit ? h("span.explicit", "E") : null, h("span.pill", "Song"), artistLinks(top)),
          playCircle(() => player.playTracks(tracks, 0, ctx), { size: "md" }));
      }
      const others = artists.filter((a) => a !== topArtist);
      results.append(
        h("div.search-top",
          h("section", h("h2.section-title", "Top result"), topCard),
          h("section.top-songs", h("h2.section-title", "Songs"), trackList(tracks.slice(0, 4), { context: ctx, compact: true, showAlbum: false }))),
        others.length ? shelf("Artists", others.map((a) => artistCard(a))) : null,
        h("section", h("h2.section-title", "All songs"), trackList(tracks, { context: ctx })),
      );
    })
    .catch((err) => {
      if (err.name === "AbortError") return;
      results.replaceChildren(errorState(err));
    });
  return root;
}

// ------------------------------------------------------------------ library

export function libraryView() {
  pageTitle("Your Library");
  const root = h("div.page");
  root.append(
    h("div.page-head",
      h("div", h("div.eyebrow", "Saved in this browser"), h("h1", "Your Library")),
      h("div.head-actions",
        h("button.btn", { type: "button", onclick: importLibrary }, icon("upload"), "Import"),
        h("button.btn", { type: "button", onclick: () => downloadJson(`umbra-library-${new Date().toISOString().slice(0, 10)}.json`, store.exportAll()) }, icon("download"), "Export"),
        h("button.btn.primary", { type: "button", onclick: createPlaylistFlow }, icon("plus"), "New playlist"))),
  );
  const grid = h("div.card-grid");
  const liked = card({ coverEl: likedCover(), title: "Liked Songs", subtitle: `${store.liked.length} song${store.liked.length === 1 ? "" : "s"}`, href: "#/liked", playKey: "#/liked",
    onPlay: store.liked.length ? () => player.playTracks(store.liked, 0, { label: "Liked Songs", href: "#/liked" }) : null });
  makeDropTarget(liked, "liked");
  grid.append(
    liked,
    card({ coverEl: h("div.cover.placeholder.history-cover", icon("history")), title: "Recently played", subtitle: `${store.history.length} plays`, href: "#/recent" }),
    ...[...store.playlists].sort((a, b) => b.updatedAt - a.updatedAt).map((p) => {
      const c = playlistCard(p);
      makeDropTarget(c, p.id);
      return c;
    }),
  );
  root.append(grid);
  if (store.following.length) {
    root.append(h("h2.section-title", { style: "margin-top:40px" }, "Artists"),
      h("div.card-grid", store.following.map((a) => artistCard(a))));
  }
  if (!store.playlists.length) {
    root.append(h("div.empty-banner",
      h("div.empty-rings.sm", h("span"), h("span"), h("div.empty-icon", icon("libraryAdd"))),
      h("div", h("h3", "Make your first playlist"), h("p", "Create one here, or save any album, mix or radio with “Save to library”. Drag songs onto a playlist to add them.")),
      h("button.btn.primary", { type: "button", onclick: createPlaylistFlow }, icon("plus"), "New playlist")));
  }
  return root;
}

export async function createPlaylistFlow() {
  const name = await promptModal("New playlist", { placeholder: `My Playlist #${store.playlists.length + 1}`, confirm: "Create" });
  if (name === null) return;
  const p = store.createPlaylist(name);
  location.hash = `#/playlist/${p.id}`;
}

async function importLibrary() {
  const file = await pickFile("application/json,.json");
  if (!file) return;
  try {
    const { likedAdded, playlistsAdded } = store.importAll(JSON.parse(await file.text()));
    toast(`Imported ${playlistsAdded} playlist${playlistsAdded === 1 ? "" : "s"} and ${likedAdded} liked song${likedAdded === 1 ? "" : "s"}`);
  } catch (err) {
    console.error("import failed", err);
    toast(err instanceof SyntaxError ? "That file isn't valid JSON." : err.message);
  }
}

// ------------------------------------------------------------------ local playlist

export function playlistView({ id }) {
  const p = store.playlist(id);
  if (!p) return notFoundView();
  pageTitle(p.name);
  const href = `#/playlist/${p.id}`;
  const context = { label: p.name, href };
  const edit = () => editPlaylistFlow(p.id);
  const root = h("div.page.collection");
  root.append(
    collectionHeader({
      coverEl: playlistCover(p, "xl"),
      kind: "Playlist",
      title: p.name,
      description: p.description,
      meta: fmtTotal(p.tracks),
      onTitleClick: edit,
      onCoverClick: edit,
    }),
    actionBar({
      tracks: p.tracks,
      context,
      extra: [iconButton("more", "More options", (e) => playlistMenu(p, e.currentTarget, { here: true }), { cls: "big" })],
    }),
  );
  root.append(p.tracks.length
    ? trackList(p.tracks, { context, playlistId: p.id, dateCol: "added" })
    : emptyState("note", "Let's find something for this playlist",
      "Use ⋯ → Add to playlist on any song, or drag songs onto this playlist in the sidebar.",
      { href: "#/search", label: "Find songs" }));
  return root;
}

/** Menu for one of your playlists (⋯ button and right-click). */
export function playlistMenu(p, at, { here = false } = {}) {
  const href = `#/playlist/${p.id}`;
  showMenu([
    p.tracks.length && { label: "Play", icon: "play", onClick: () => player.playTracks(p.tracks, 0, { label: p.name, href }) },
    p.tracks.length && { label: "Add to queue", icon: "queue", onClick: () => {
      player.addToQueue(p.tracks);
      toast(`Added ${p.tracks.length} song${p.tracks.length === 1 ? "" : "s"} to the queue`);
    } },
    !here && { label: "Open", icon: "library", onClick: () => { location.hash = href; } },
    p.tracks.length && "divider",
    { label: "Edit details", icon: "edit", onClick: () => editPlaylistFlow(p.id) },
    { label: "Export playlist", icon: "download", onClick: () => downloadJson(`${p.name}.json`, { app: "umbra", version: 1, playlists: [p], liked: [] }) },
    "divider",
    { label: "Delete playlist", icon: "trash", danger: true, onClick: async () => {
      if (await confirmModal("Delete playlist?", `“${p.name}” will be removed from your library. This can't be undone.`, { confirm: "Delete", danger: true })) {
        store.deletePlaylist(p.id);
        if (location.hash === href) location.hash = "#/library";
        toast(`Deleted “${p.name}”`);
      }
    } },
  ], at);
}

/** Spotify-style "Edit details": photo, name and description in one dialog. */
export async function editPlaylistFlow(id) {
  const p = store.playlist(id);
  if (!p) return;
  let newCover; // undefined = unchanged, null = removed, string = new photo
  const result = await modal((box, done) => {
    const art = h("div.edit-art");
    const paintArt = () => {
      const fake = { ...p, cover: newCover === undefined ? p.cover : newCover };
      art.replaceChildren(playlistCover(fake, "xl"), h("span.cover-edit-hint", icon("image"), "Choose photo"));
      removeBtn.hidden = !fake.cover;
    };
    const choose = async () => {
      const file = await pickFile("image/*");
      if (!file) return;
      try {
        newCover = await imageToCover(file);
        paintArt();
      } catch (err) {
        console.error("cover failed", err);
        toast(err.message);
      }
    };
    const removeBtn = h("button.link-btn", { type: "button", onclick: () => { newCover = null; paintArt(); } }, "Remove photo");
    const name = h("input.text-input", { value: p.name, maxlength: 100, placeholder: "Add a name", autofocus: true });
    const desc = h("textarea.text-input.textarea", { maxlength: 300, placeholder: "Add an optional description", rows: 4 }, p.description || "");
    art.addEventListener("click", choose);
    paintArt();
    box.classList.add("wide");
    box.append(h("form", {
      onsubmit: (e) => {
        e.preventDefault();
        if (!name.value.trim()) { name.focus(); return; }
        done({ name: name.value, description: desc.value });
      },
    },
      h("h2.modal-title", "Edit details"),
      h("div.edit-grid",
        h("div.edit-art-col", art, removeBtn),
        h("div.edit-fields", name, desc)),
      h("p.modal-fine", "Photos stay on this computer, saved with your library."),
      h("div.modal-actions",
        h("button.btn.ghost", { type: "button", onclick: () => done(null) }, "Cancel"),
        h("button.btn.primary", { type: "submit" }, "Save"))));
  });
  if (!result) return;
  store.updatePlaylist(id, { ...result, ...(newCover !== undefined ? { cover: newCover } : {}) });
}

// ------------------------------------------------------------------ liked songs

export function likedView() {
  pageTitle("Liked Songs");
  const tracks = store.liked;
  const context = { label: "Liked Songs", href: "#/liked" };
  const root = h("div.page.collection");
  root.append(
    collectionHeader({ coverEl: likedCover("xl"), kind: "Playlist", title: "Liked Songs", meta: fmtTotal(tracks) }),
    actionBar({ tracks, context }),
    tracks.length
      ? trackList(tracks, { context, dateCol: "added" })
      : emptyState("heart", "Songs you like will appear here", "Tap the heart on any song, or press L while it plays.", { href: "#/explore", label: "Find songs" }),
  );
  return root;
}

// ------------------------------------------------------------------ recently played

export function recentView() {
  pageTitle("Recently played");
  const hist = store.history;
  const context = { label: "Recently played", href: "#/recent" };
  const root = h("div.page.collection");
  root.append(
    collectionHeader({
      coverEl: h("div.cover.xl.placeholder.history-cover", icon("history")),
      kind: "History",
      title: "Recently played",
      meta: `${hist.length} play${hist.length === 1 ? "" : "s"}${hist.length ? `, last ${timeAgo(hist[0].playedAt)}` : ""}`,
    }),
  );
  if (!hist.length) {
    root.append(emptyState("history", "Nothing played yet", "Everything you listen to shows up here, grouped by day.", { href: "#/explore", label: "Start listening" }));
    return root;
  }
  const tracks = hist.map((x) => ({ ...x.track, playedAt: x.playedAt }));
  root.append(actionBar({
    tracks,
    context,
    extra: [h("button.btn", {
      type: "button",
      onclick: async () => {
        if (await confirmModal("Clear listening history?", "Your recently played list and home recommendations will be reset.", { confirm: "Clear", danger: true })) {
          store.clearHistory();
        }
      },
    }, icon("trash"), "Clear history")],
  }));

  // Group by day: Today / Yesterday / date.
  const groups = new Map();
  const dayLabel = (ts) => {
    const d = new Date(ts).toDateString();
    if (d === new Date().toDateString()) return "Today";
    if (d === new Date(Date.now() - 86400000).toDateString()) return "Yesterday";
    return new Date(ts).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  };
  for (const t of tracks) {
    const k = dayLabel(t.playedAt);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  for (const [label, list] of groups) {
    root.append(h("h2.day-label", label), trackList(list, { context, dateCol: "played" }));
  }
  return root;
}

// ------------------------------------------------------------------ artists

const artistCache = new Map(); // id -> Promise<artist>
function loadArtist(id) {
  if (!artistCache.has(id)) {
    const p = api.artist(id);
    p.catch(() => artistCache.delete(id));
    artistCache.set(id, p);
  }
  return artistCache.get(id);
}

export function artistView({ id }) {
  const root = h("div.page.artist-page");
  root.append(h("header.artist-hero.skel"), h("div.loading-row", h("span.spinner.lg"), "Loading artist…"));
  loadArtist(id)
    .then((a) => {
      pageTitle(a.name);
      const href = `#/artist/${a.id}`;
      const context = { label: a.name, href };
      const follow = { id: a.id, name: a.name, thumb: a.thumb };
      const hero = h("header.artist-hero",
        { style: a.banner ? `--banner: url("${a.banner.replace(/"/g, "%22")}")` : "" },
        h("div.artist-hero-text",
          h("div.coll-kind", "Artist"),
          h("h1.artist-name", { class: a.name.length > 18 ? "long" : "" }, a.name),
          h("div.artist-stats", [a.monthly_listeners && `${a.monthly_listeners} monthly listeners`, a.subscribers && `${a.subscribers} subscribers`].filter(Boolean).join(" · "))));
      const songs = a.top_songs;
      const popular = h("section.artist-section",
        h("div.section-head", h("h2", "Popular")),
        trackList(songs.slice(0, 5), { context, compact: true, showAlbum: false, queue: songs }));
      if (a.songs_playlist) popular.append(h("a.link-btn.show-more", { href: `#/ytplaylist/${a.songs_playlist}` }, "See all songs →"));

      // Discography with Albums / Singles tabs
      const disco = h("section.artist-section");
      const tabs = [
        a.albums.length && { key: "albums", label: "Albums", items: a.albums, more: a.albums_more || a.albums.length > 6 },
        a.singles.length && { key: "singles", label: "Singles & EPs", items: a.singles, more: a.singles_more || a.singles.length > 6 },
      ].filter(Boolean);
      const showTab = (key) => {
        const tab = tabs.find((t) => t.key === key);
        disco.replaceChildren(
          h("div.section-head", h("h2", "Discography"),
            h("a.shelf-more", { href: `#/artist/${a.id}/discography/${tab.key}` }, "Show all →")),
          h("div.genre-pills.small", tabs.map((t) => h("button.genre-pill", { type: "button", class: t.key === key ? "on" : "", onclick: () => showTab(t.key) }, t.label))),
          h("div.shelf-row", tab.items.slice(0, 12).map((r) => releaseCard(r))));
      };
      if (tabs.length) showTab(tabs[0].key);

      root.replaceChildren(
        hero,
        actionBar({ tracks: songs, context, extra: [
          followButton(follow),
          iconButton("more", "More options", (e) => showMenu([
            songs[0] && { label: "Go to artist radio", icon: "radio", onClick: () => (location.hash = `#/radio/${songs[0].id}`) },
            songs.length && { label: "Add top songs to queue", icon: "queue", onClick: () => player.addToQueue(songs) },
            "divider",
            ...linkItems("artist", a.id),
          ], e.currentTarget), { cls: "big" }),
        ] }),
        songs.length ? popular : null,
        tabs.length ? disco : null,
        a.related.length ? shelf("Fans also like", a.related.map((r) => artistCard(r))) : null,
        a.description ? h("section.artist-section",
          h("div.section-head", h("h2", "About")),
          h("div.about-card",
            a.thumb ? h("img.about-avatar", { src: a.thumb, alt: "" }) : null,
            h("div",
              h("div.about-stats", a.monthly_listeners ? `${a.monthly_listeners} monthly listeners` : a.subscribers ? `${a.subscribers} subscribers` : ""),
              h("p.about-text", a.description)))) : null,
      );
    })
    .catch((err) => root.replaceChildren(errorState(err)));
  return root;
}

export function discographyView({ id, kind }) {
  const root = h("div.page");
  root.append(h("div.loading-row", h("span.spinner.lg"), "Loading discography…"));
  api.artistReleases(id, kind)
    .then((d) => {
      pageTitle(`${d.artist} · ${kind === "albums" ? "Albums" : "Singles & EPs"}`);
      root.replaceChildren(
        h("div.page-head", h("div",
          h("a.eyebrow.artist-link", { href: `#/artist/${id}` }, `← ${d.artist}`),
          h("h1", kind === "albums" ? "Albums" : "Singles & EPs")),
          h("div.genre-pills.small",
            h("a.genre-pill", { href: `#/artist/${id}/discography/albums`, class: kind === "albums" ? "on" : "" }, "Albums"),
            h("a.genre-pill", { href: `#/artist/${id}/discography/singles`, class: kind === "singles" ? "on" : "" }, "Singles & EPs"))),
        d.releases.length
          ? h("div.card-grid", d.releases.map((r) => releaseCard(r)))
          : emptyState("disc", "Nothing here yet", "This artist has no releases of this kind.", { href: `#/artist/${id}`, label: "Back to artist" }),
      );
    })
    .catch((err) => root.replaceChildren(errorState(err)));
  return root;
}

// ------------------------------------------------------------------ remote collections

function remoteCollection(kind, loader, id) {
  const root = h("div.page.collection");
  root.append(
    h("header.coll-header", h("div.cover.xl.skel"), h("div.coll-info", h("div.skel.skel-line.short"), h("div.skel.skel-title.big"), h("div.skel.skel-line"))),
  );
  const href = `#/${kind === "album" ? "album" : "ytplaylist"}/${id}`;
  loader(id)
    .then((data) => {
      pageTitle(data.title);
      const context = { label: data.title, href };
      const save = h("button.btn", {
        type: "button",
        onclick: () => {
          const p = store.createPlaylist(data.title, data.tracks);
          toast(`Saved “${p.name}” to your library`, { action: { label: "Open", onClick: () => (location.hash = `#/playlist/${p.id}`) } });
        },
      }, icon("libraryAdd"), "Save to library");
      const header = collectionHeader({
        coverEl: cover([data.thumb], { cls: "xl" }),
        kind: kind === "album" ? (data.kind || "Album") : "Playlist",
        title: data.title,
        meta: kind === "album" && data.artists?.length
          ? h("span", artistLinks({ artists: data.artists }), [data.year, fmtTotal(data.tracks)].filter(Boolean).map((x) => ` • ${x}`).join(""))
          : [data.subtitle, fmtTotal(data.tracks)].filter(Boolean).join(" • "),
      });
      root.replaceChildren(
        header,
        actionBar({ tracks: data.tracks, context, extra: [save,
          iconButton("more", "More options", (e) => showMenu([
            data.tracks.length && { label: "Add to queue", icon: "queue", onClick: () => player.addToQueue(data.tracks) },
            data.tracks.length && "divider",
            ...linkItems(kind === "album" ? "album" : "playlist", id),
          ], e.currentTarget), { cls: "big" })] }),
        data.tracks.length ? trackList(data.tracks, { context, showAlbum: kind !== "album" }) : emptyState("note", "No playable songs", "Everything in here is unavailable right now."),
      );
    })
    .catch((err) => root.replaceChildren(errorState(err)));
  return root;
}

export const albumView = ({ id }) => remoteCollection("album", api.album, id);
export const ytPlaylistView = ({ id }) => remoteCollection("playlist", api.playlist, id);

export function radioView({ id, autoplay = false }) {
  const root = h("div.page.collection");
  root.append(h("div.loading-row", h("span.spinner.lg"), "Tuning in…"));
  api.radio(id)
    .then((tracks) => {
      if (!tracks.length) {
        root.replaceChildren(emptyState("radio", "No radio for this song", "YouTube Music has no station for it. Try another song.", { href: "#/explore", label: "Explore" }));
        return;
      }
      const seed = tracks.find((t) => t.id === id) || tracks[0];
      pageTitle(`${seed.title} Radio`);
      const context = { label: `${seed.title} Radio`, href: `#/radio/${id}` };
      if (autoplay && player.current()?.id !== seed.id) player.playTracks(tracks, tracks.indexOf(seed), context);
      root.replaceChildren(
        collectionHeader({ coverEl: cover(tracks.map((t) => t.thumb), { cls: "xl" }), kind: "Radio", title: `${seed.title} Radio`, meta: `Based on ${seed.title} by ${seed.artist} • ${fmtTotal(tracks)}` }),
        actionBar({ tracks, context, extra: [h("button.btn", { type: "button", onclick: () => {
          const p = store.createPlaylist(`${seed.title} Radio`, tracks);
          toast(`Saved “${p.name}”`, { action: { label: "Open", onClick: () => (location.hash = `#/playlist/${p.id}`) } });
        } }, icon("libraryAdd"), "Save as playlist")] }),
        trackList(tracks, { context }),
      );
    })
    .catch((err) => root.replaceChildren(errorState(err)));
  return root;
}

// ------------------------------------------------------------------ settings

function toggleRow(label, desc, checked, onChange) {
  const input = h("input", { type: "checkbox", checked, onchange: (e) => onChange(e.target.checked, e.target) });
  return h("label.setting-row", h("div.setting-text", h("div.setting-label", label), desc ? h("div.setting-desc", desc) : null), h("span.switch", input, h("span.slider")));
}

const APP_VERSION = "1.0.1";

function settingsSection(id, iconName, title, sub, ...body) {
  return h("section.settings-section", { id: `set-${id}` },
    h("div.settings-section-head",
      h("div.settings-icon", icon(iconName)),
      h("div", h("h2", title), sub ? h("p.settings-sub", sub) : null)),
    h("div.settings-body", ...body));
}

export function settingsView() {
  pageTitle("Settings");
  const root = h("div.page.settings");
  const sections = [["playback", "Playback"], ["discord", "Discord"], ["data", "Your library"], ["advanced", "Advanced"], ["keys", "Shortcuts"], ["about", "About"]];
  root.append(
    h("h1", "Settings"),
    h("nav.settings-nav", sections.map(([id, label]) => h("button.genre-pill", { type: "button",
      onclick: () => root.querySelector(`#set-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" }) }, label))));

  root.append(settingsSection("playback", "play", "Playback", "How music keeps going.",
    h("div.option-card",
      toggleRow("Autoplay", "When your queue ends, keep playing similar songs.", store.prefs.autoplay, (v) => store.setPref("autoplay", v)),
      toggleRow("Reduce motion", "Turn off page animations and the moving lyrics background.", !!store.prefs.reduceMotion, (v) => {
        store.setPref("reduceMotion", v);
        document.body.classList.toggle("reduce-motion", v);
      }))));

  const discordSlot = h("div.loading-row", h("span.spinner"), "Loading…");
  root.append(settingsSection("discord", "share", "Discord", "Show the song you're playing on your Discord profile. Needs the Discord app running on this PC.", discordSlot));

  const stat = (n, label) => h("div.data-stat", h("strong", String(n)), h("span", label));
  root.append(settingsSection("data", "library", "Your library", "Playlists, likes, follows and history are saved on this computer only. Export them to move to another PC or share with a friend.",
    h("div.data-stats",
      stat(store.playlists.length, store.playlists.length === 1 ? "playlist" : "playlists"),
      stat(store.liked.length, "liked songs"),
      stat(store.following.length, store.following.length === 1 ? "artist" : "artists"),
      stat(store.history.length, "plays")),
    h("div.btn-row",
      h("button.btn", { type: "button", onclick: () => downloadJson(`umbra-library-${new Date().toISOString().slice(0, 10)}.json`, store.exportAll()) }, icon("download"), "Export library"),
      h("button.btn", { type: "button", onclick: importLibrary }, icon("upload"), "Import library"),
      h("button.btn", { type: "button", onclick: async () => {
        if (await confirmModal("Clear listening history?", "Recently played and recommendations will be reset.", { confirm: "Clear", danger: true })) {
          store.clearHistory();
          toast("History cleared");
        }
      } }, icon("history"), "Clear history")),
    h("div.danger-zone",
      h("div", h("div.setting-label", "Reset everything"), h("div.setting-desc", "Deletes all playlists, liked songs, follows, history and preferences. Export first if you want a backup.")),
      h("button.btn.ghost.danger", { type: "button", onclick: async () => {
        if (await confirmModal("Reset everything?", "This deletes all playlists, liked songs, history and preferences stored on this computer. Export first if you want a backup.", { confirm: "Delete everything", danger: true })) {
          store.resetAll();
        }
      } }, icon("trash"), "Reset"))));

  const ageSlot = h("div.loading-row", h("span.spinner"), "Loading…");
  root.append(settingsSection("advanced", "shield", "Advanced", null,
    h("details.adv",
      h("summary", h("span", h("span.setting-label", "Age-restricted songs"), h("span.setting-desc", "Workarounds for songs YouTube only plays to signed-in adults.")), icon("forward")),
      h("p.settings-intro", "YouTube only plays age-restricted songs to signed-in, age-verified accounts. There is no anonymous way around that, so there are two optional workarounds:"),
      ageSlot)));

  api.settings()
    .then((cfg) => {
      ageSlot.replaceWith(ageControls(cfg));
      discordSlot.replaceWith(discordControls(cfg));
    })
    .catch((err) => {
      for (const slot of [ageSlot, discordSlot]) slot.replaceWith(h("p.setting-error", `Couldn't load settings: ${err.detail}`));
    });

  const keys = [
    ["Space", "Play / pause"], ["← / →", "Seek 5 seconds"], ["Shift + ← / →", "Previous / next song"],
    ["↑ / ↓", "Volume"], ["M", "Mute"], ["L", "Like current song"], ["S", "Shuffle"], ["R", "Repeat"],
    ["Q", "Show queue"], ["Y", "Show lyrics"], ["/", "Search"], ["Ctrl + V", "Open a pasted Umbra or YouTube link"],
  ];
  root.append(settingsSection("keys", "settings", "Keyboard shortcuts", null,
    h("div.shortcuts", keys.map(([k, d]) => h("div.shortcut", h("span", d), h("kbd", k))))));

  root.append(settingsSection("about", "note", "About", null,
    h("div.about-umbra",
      h("img", { src: "/static/img/umbra.svg?v=2", alt: "" }),
      h("div",
        h("div.about-name", "Umbra ", h("span", `v${APP_VERSION}`)),
        h("div.setting-desc", "Music from YouTube Music. Synced lyrics from LRCLIB and YouTube Music.")))));
  return root;
}

const DISCORD_STATUS = {
  connected: ["ok", "Connected to Discord"],
  connecting: ["", "Connecting…"],
  no_discord: ["", "Discord isn't running"],
  error: ["bad", "Not working"],
  off: ["", "Off"],
};

function discordControls(cfg) {
  const wrap = h("div");
  const apply = async (patch, okMsg) => {
    try {
      const next = await api.saveSettings(patch);
      const fresh = discordControls(next);
      wrap.replaceWith(fresh);
      if (okMsg) toast(okMsg);
      // Discord connects in the background: show the outcome a moment later
      setTimeout(() => {
        if (!fresh.isConnected) return;
        api.settings()
          .then((c) => fresh.isConnected && fresh.replaceWith(discordControls(c)))
          .catch((err) => console.error("settings refresh failed", err));
      }, 1500);
    } catch (err) {
      console.error("settings save failed", err);
      toast(`Couldn't save: ${err.detail}`);
    }
  };
  const [cls, label] = DISCORD_STATUS[cfg.discord_status] || DISCORD_STATUS.off;
  wrap.append(h("div.option-card",
    toggleRow("Show what I'm listening to", "Your status shows the song while it plays and clears when you pause.",
      cfg.discord_presence,
      (v) => apply({ discord_presence: v }, v ? "Discord status on" : "Discord status off")),
    cfg.discord_presence ? h("div.discord-status", h(`span.status-pill${cls ? "." + cls : ""}`, cls === "ok" ? icon("check") : null, label),
      cfg.discord_status === "error" && cfg.discord_error ? h("span.setting-desc", cfg.discord_error) : null,
      cfg.discord_status === "connected" ? h("span.setting-desc", cfg.discord_showing ? `On Discord: ${cfg.discord_showing}` : "Nothing playing, so your status is clear") : null) : null),
    cfg.discord_presence ? h("p.setting-desc.discord-hint", "Not showing on your profile? In Discord, open User Settings → Activity Privacy and turn on “Share my activity”.") : null);
  return wrap;
}

function ageControls(cfg) {
  const wrap = h("div.age-controls");
  const apply = async (patch, okMsg) => {
    try {
      const next = await api.saveSettings(patch);
      wrap.replaceWith(ageControls(next));
      if (okMsg) toast(okMsg);
    } catch (err) {
      console.error("settings save failed", err);
      toast(`Couldn't save: ${err.detail}`);
      wrap.replaceWith(ageControls(cfg));
    }
  };

  // Option 1: alternate uploads
  wrap.append(h("div.option-card",
    toggleRow("Play another upload (no login)",
      "If a song is age-restricted, find a different upload of it (a clean release, lyric video or official video) and play that instead. Works without an account, but the audio may differ slightly from the original.",
      cfg.age_fallback,
      (v) => apply({ age_fallback: v }, v ? "Alternate uploads enabled" : "Alternate uploads disabled"))));

  // Option 2: cookies
  const mode = cfg.age_cookies;
  const browserSelect = h("select.select", {
    onchange: (e) => apply({ age_cookies: "browser", age_browser: e.target.value }, `Using ${e.target.value} cookies`),
  }, cfg.browsers.map((b) => h("option", { value: b, selected: b === cfg.age_browser }, b[0].toUpperCase() + b.slice(1))));
  const radio = (value, label, extra) => h("label.radio-row",
    h("input", { type: "radio", name: "age-cookies", value, checked: mode === value, onchange: () => {
      if (value === "file" && !cfg.cookies_file_present) {
        uploadCookies(apply);
        return;
      }
      apply({ age_cookies: value }, value === "off" ? "Cookie login disabled" : null);
    } }),
    h("span.radio-label", label),
    extra);

  const fileStatus = cfg.cookies_file_present
    ? h("span.status-pill.ok", icon("check"), "cookies.txt loaded")
    : h("span.status-pill", "no file");

  wrap.append(h("div.option-card",
    h("div.setting-text",
      h("div.setting-label", "Use your YouTube login (cookies)"),
      h("div.setting-desc", "Reliable: age-restricted songs play exactly as on YouTube. Only used when a song is age-restricted. Your account must be age-verified.")),
    h("div.radio-group",
      radio("off", "Off"),
      radio("browser", "Read cookies from my browser", mode === "browser" ? browserSelect : null),
      radio("file", "Use a cookies.txt file", h("span.inline-actions", fileStatus,
        h("button.btn.ghost.sm", { type: "button", onclick: () => uploadCookies(apply) }, icon("upload"), cfg.cookies_file_present ? "Replace" : "Upload"),
        cfg.cookies_file_present ? h("button.btn.ghost.sm", { type: "button", onclick: async () => {
          try {
            const next = await api.deleteCookies();
            wrap.replaceWith(ageControls(next));
            toast("cookies.txt removed");
          } catch (err) {
            console.error(err);
            toast(`Couldn't remove: ${err.detail}`);
          }
        } }, icon("trash"), "Remove") : null))),
    h("ul.fine-print",
      h("li", "Firefox works best for “from my browser”. Chrome, Edge and Brave on Windows encrypt cookies in a way yt-dlp often can't read; if you see a cookie error, export a cookies.txt instead (yt-dlp's wiki explains how: sign in from a private window, export, then close that window)."),
      h("li", "Using your account with yt-dlp is against YouTube's terms and could get the account flagged. Consider a secondary account."),
      h("li", "Cookies stay on this computer (in the app's data folder) and are only sent to YouTube."),
      cfg.js_runtime ? null : h("li.warn", "No JavaScript runtime (Deno or Node.js) was found. Signed-in playback needs one; install Deno or Node.js and restart the server.")),
  ));
  return wrap;
}

async function uploadCookies(apply) {
  const file = await pickFile(".txt,text/plain");
  if (!file) return;
  try {
    await api.uploadCookies(await file.text());
    await apply({ age_cookies: "file" }, "cookies.txt uploaded and enabled");
  } catch (err) {
    console.error("cookie upload failed", err);
    toast(err.detail || "Upload failed");
  }
}

// ------------------------------------------------------------------ 404

export function notFoundView() {
  pageTitle("Not found");
  return h("div.page", emptyState("search", "This page wandered off", "That playlist or page doesn't exist anymore.", { href: "#/", label: "Go home" }));
}

export { addToPlaylistFlow };
