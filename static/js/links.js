// Umbra links: umbra://song/ID, umbra://album/ID, umbra://playlist/ID, umbra://artist/ID.
// Paste one (or a YouTube / YouTube Music link) into search, or anywhere in the
// app, to open it. The desktop app also opens them from the browser or Win+R.
import { toast } from "./ui.js";

const YT = {
  song: (id) => `https://music.youtube.com/watch?v=${id}`,
  album: (id) => `https://music.youtube.com/browse/${id}`,
  playlist: (id) => `https://music.youtube.com/playlist?list=${id}`,
  artist: (id) => `https://music.youtube.com/channel/${id}`,
};

export const umbraLink = (kind, id) => `umbra://${kind}/${id}`;

export function copyText(text, message = "Link copied") {
  return navigator.clipboard.writeText(text)
    .then(() => toast(message, { duration: 2200 }))
    .catch((err) => {
      console.error("clipboard write failed", err);
      toast("Couldn't copy the link");
    });
}

/** "Copy Umbra link" and "Copy YouTube link" menu items. */
export function linkItems(kind, id) {
  return [
    { label: "Copy Umbra link", icon: "share", onClick: () => copyText(umbraLink(kind, id), "Umbra link copied. Paste it in Umbra's search to open it.") },
    { label: "Copy YouTube link", icon: "link", onClick: () => copyText(YT[kind](id)) },
  ];
}

/** Turn an Umbra or YouTube link into an app route, or null. */
export function linkToHash(text) {
  const s = (text || "").trim();
  if (!s || /\s/.test(s)) return null;
  let m = s.match(/^umbra:\/*(song|album|playlist|artist)\/([\w-]+)\/?$/i);
  if (m) {
    const [, kind, id] = m;
    return {
      song: `#/radio/${id}?play=1`, album: `#/album/${id}`, playlist: `#/ytplaylist/${id}`, artist: `#/artist/${id}`,
    }[kind.toLowerCase()];
  }
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m|music)\./, "");
  if (host === "youtu.be") {
    m = url.pathname.match(/^\/([\w-]{11})/);
    return m ? `#/radio/${m[1]}?play=1` : null;
  }
  if (host !== "youtube.com") return null;
  const v = url.searchParams.get("v");
  if (v && /^[\w-]{11}$/.test(v)) return `#/radio/${v}?play=1`;
  m = url.pathname.match(/^\/shorts\/([\w-]{11})/);
  if (m) return `#/radio/${m[1]}?play=1`;
  const list = url.searchParams.get("list");
  if (url.pathname === "/playlist" && list) return `#/ytplaylist/${list}`;
  m = url.pathname.match(/^\/browse\/(MPRE[\w-]+)/);
  if (m) return `#/album/${m[1]}`;
  m = url.pathname.match(/^\/(?:channel|browse)\/(UC[\w-]{22})/);
  if (m) return `#/artist/${m[1]}`;
  return null;
}

/** Open a link if it is one. Returns true when it navigated. */
export function openLink(text) {
  const hash = linkToHash(text);
  if (!hash) return false;
  if (location.hash === hash) window.dispatchEvent(new HashChangeEvent("hashchange"));
  else location.hash = hash;
  return true;
}

// Paste a link anywhere (not into a text box) to open it.
document.addEventListener("paste", (e) => {
  const el = e.target;
  if (el.closest?.("input, textarea, [contenteditable]")) return;
  const text = e.clipboardData?.getData("text");
  if (text && openLink(text)) e.preventDefault();
});

// Links sent from the desktop app (a second launch, or umbra:// from Windows).
window.umbraOpen = (url) => openLink(url) || toast("That link isn't something Umbra can open.");
