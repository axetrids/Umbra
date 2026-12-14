// Lyrics: full-panel view over the blurred cover art. Synced lyrics follow
// the song word by word: each word fills with white as it's sung.
import { api } from "./api.js";
import { icon } from "./icons.js";
import { player } from "./player.js";
import { h } from "./ui.js";
import { artistLinks } from "./components.js";

const cache = new Map(); // video id -> Promise<lyrics | null>

function loadLyrics(t) {
  if (!cache.has(t.id)) {
    const p = api.lyrics(t).catch((err) => {
      if (err.status === 404) return null;
      cache.delete(t.id); // network trouble: try again next time
      throw err;
    });
    cache.set(t.id, p);
  }
  return cache.get(t.id);
}

/** Give every line words with start times. Lines without word timing get
 *  their words spread across the line, weighted by length. */
function prepare(lines) {
  return lines.map((ln, i) => {
    const next = lines[i + 1]?.t;
    const end = ln.end ?? (next != null ? Math.min(next, ln.t + 8000) : ln.t + 5000);
    let words = ln.words?.length ? ln.words.map((w) => ({ ...w })) : null;
    if (!words) {
      const parts = ln.text.match(/\S+\s*/g) || [];
      const chars = parts.reduce((n, p) => n + p.trim().length + 1, 0) || 1;
      const span = Math.max(end - ln.t, 400) * 0.9; // finish a touch before the line ends
      let at = ln.t;
      words = parts.map((text) => {
        const w = { t: at, text };
        at += (span * (text.trim().length + 1)) / chars;
        return w;
      });
    }
    words.forEach((w, k) => { w.end = words[k + 1]?.t ?? end; });
    return { ...ln, end, words };
  });
}

function bg(t) {
  return h("div.lyrics-bg", t?.thumb ? h("img", { src: t.thumb.replace(/=w\d+-h\d+/, "=w544-h544"), alt: "" }) : null);
}

export function lyricsView() {
  const root = h("div.lyrics-page");
  let alive = true;
  let raf = 0;

  const show = () => {
    const t = player.current();
    cancelAnimationFrame(raf);
    if (!t) {
      root.replaceChildren(bg(null), h("div.lyrics-state", h("div.empty-icon", icon("mic")),
        h("h2", "Lyrics show up here"), h("p", "Play a song and its words will follow along."),
        h("a.btn.primary", { href: "#/search" }, "Find something to play")));
      return;
    }
    const head = h("div.lyrics-head",
      h("img.lyrics-thumb", { src: t.thumb || "", alt: "" }),
      h("div", h("div.lyrics-song", t.title), h("div.lyrics-artist", artistLinks(t))));
    const body = h("div.lyrics-scroll", h("div.lyrics-loading", h("span"), h("span"), h("span")));
    root.replaceChildren(bg(t), head, body);
    loadLyrics(t)
      .then((data) => {
        if (!alive || player.current()?.id !== t.id) return;
        if (!data || (!data.lines.length && !data.plain)) {
          body.replaceChildren(h("div.lyrics-state", h("div.empty-icon", icon("mic")),
            h("h2", data?.instrumental ? "Instrumental" : "No lyrics for this one"),
            h("p", data?.instrumental ? "Nothing to sing along to. Enjoy the music." : "We couldn't find lyrics for this song.")));
          return;
        }
        if (!data.synced) {
          body.replaceChildren(
            h("div.lyrics-lines.static", data.plain.split("\n").map((line) => h("p.lyric-line", line || " "))),
            h("div.lyrics-credit", `These lyrics aren't synced to the song · ${data.source}`));
          return;
        }
        runSynced(body, prepare(data.lines), data.source);
      })
      .catch((err) => {
        console.error("lyrics failed", err);
        if (alive) body.replaceChildren(h("div.lyrics-state", h("h2", "Couldn't load lyrics"), h("p", err.detail || "Check your connection and try again.")));
      });
  };

  function runSynced(body, lines, source) {
    const intro = lines[0].t > 2500 ? h("div.lyric-line.intro.active", h("span.dots", h("i"), h("i"), h("i"))) : null;
    const els = lines.map((ln) => {
      const el = h("p.lyric-line", {
        onclick: () => {
          player.seek(ln.t / 1000);
          if (player.paused) player.toggle();
        },
      });
      if (!ln.text) {
        el.classList.add("gap");
        el.append(h("span.dots", h("i"), h("i"), h("i")));
      }
      ln.wordEls = ln.text ? ln.words.map((w) => {
        const span = h("span.word", w.text);
        el.append(span);
        return span;
      }) : [];
      return el;
    });
    const list = h("div.lyrics-lines", intro, els);
    body.replaceChildren(list, h("div.lyrics-credit", `Lyrics from ${source}`));

    let active = -2;
    let userScrollUntil = 0;
    const pauseAuto = () => { userScrollUntil = performance.now() + 4000; };
    body.addEventListener("wheel", pauseAuto, { passive: true });
    body.addEventListener("touchmove", pauseAuto, { passive: true });

    const center = (el, smooth) => {
      if (!el || performance.now() < userScrollUntil) return;
      const target = el.offsetTop - body.clientHeight * 0.38 + el.offsetHeight / 2;
      body.scrollTo({ top: Math.max(0, target), behavior: smooth ? "smooth" : "auto" });
    };

    const tick = () => {
      if (!alive || !root.isConnected) return;
      const now = player.position() * 1000 + 120; // a hair early reads as "in time"
      let idx = -1;
      for (let i = 0; i < lines.length && lines[i].t <= now; i++) idx = i;
      if (idx !== active) {
        const first = active === -2;
        active = idx;
        intro?.classList.toggle("active", idx === -1);
        intro?.classList.toggle("past", idx !== -1);
        els.forEach((el, i) => {
          el.classList.toggle("active", i === idx);
          el.classList.toggle("past", i < idx);
          el.classList.toggle("future", i > idx);
          if (i !== idx) lines[i].wordEls.forEach((w) => w.style.removeProperty("--p"));
        });
        center(idx >= 0 ? els[idx] : intro, !first);
      }
      if (idx >= 0) {
        const ln = lines[idx];
        ln.wordEls.forEach((el, k) => {
          const w = ln.words[k];
          const p = Math.min(1, Math.max(0, (now - w.t) / Math.max(w.end - w.t, 60)));
          el.style.setProperty("--p", p.toFixed(3));
        });
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  const onTrack = () => {
    if (root.isConnected) show();
  };
  player.on("track", onTrack);
  // stop when the page is left
  const stop = new MutationObserver(() => {
    if (!root.isConnected) {
      alive = false;
      cancelAnimationFrame(raf);
      player.off("track", onTrack);
      stop.disconnect();
    }
  });
  queueMicrotask(() => root.parentNode && stop.observe(root.parentNode, { childList: true }));
  show();
  return root;
}
