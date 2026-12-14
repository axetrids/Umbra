// Hand-drawn 24x24 icon set. Stroke icons use currentColor; FILLED ones are solid.

const P = {
  home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20.5 20.5l-4.6-4.6",
  library: "M4 3v18M9 3v18M14 4l6.5 16.5",
  plus: "M12 5v14M5 12h14",
  heart: "M12 20.3s-7.6-4.6-9.4-9.3C1.5 8 3.4 4.6 6.9 4.6c2 0 3.3 1 5.1 3 1.8-2 3.1-3 5.1-3 3.5 0 5.4 3.4 4.3 6.4-1.8 4.7-9.4 9.3-9.4 9.3z",
  play: "M7.5 4.6v14.8a1 1 0 0 0 1.53.85l11.8-7.4a1 1 0 0 0 0-1.7L9.03 3.75A1 1 0 0 0 7.5 4.6z",
  pause: "M6.5 4h3.5v16H6.5zM14 4h3.5v16H14z",
  next: "M4.5 5.1v13.8a.9.9 0 0 0 1.4.75L15.5 13v6.5h3v-15h-3V11L5.9 4.35a.9.9 0 0 0-1.4.75z",
  prev: "M19.5 5.1v13.8a.9.9 0 0 1-1.4.75L8.5 13v6.5h-3v-15h3V11l9.6-6.65a.9.9 0 0 1 1.4.75z",
  shuffle: "M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5",
  repeat: "M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3",
  queue: "M3 6h13M3 12h13M3 18h8M16 15v6l5-3z",
  volume: "M11 5 6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13",
  volumeLow: "M11 5 6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7",
  mute: "M11 5 6 9H3v6h3l5 4zM22 9l-6 6M16 9l6 6",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  close: "M18 6 6 18M6 6l12 12",
  back: "M15 18l-6-6 6-6",
  forward: "M9 18l6-6-6-6",
  trash: "M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 10v6M14 10v6",
  edit: "M4 20h4L19 9l-4-4L4 16zM14 6l4 4",
  download: "M12 3v12M7 10l5 5 5-5M5 21h14",
  upload: "M12 15V3M7 8l5-5 5 5M5 21h14",
  settings: "M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1M15 5v4M9 10v4M17 15v4",
  radio: "M4.9 19.1a10 10 0 0 1 0-14.2M19.1 4.9a10 10 0 0 1 0 14.2M7.8 16.2a6 6 0 0 1 0-8.4M16.2 7.8a6 6 0 0 1 0 8.4M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2z",
  note: "M9 18V5l12-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM21 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
  check: "M5 12l5 5L20 7",
  history: "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2",
  link: "M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1",
  listAdd: "M3 6h12M3 12h12M3 18h7M18 14v8M14 18h8",
  playNext: "M3 6h12M3 12h8M3 18h8M15 13v8l6-4z",
  libraryAdd: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 8v8M8 12h8",
  mic: "M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v4M9 21h6",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9.5a1.5 1.5 0 1 0 0-.01",
  share: "M4 12v7h16v-7M12 3v12M7 8l5-5 5 5",
  user: "M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5",
  disc: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4",
  minus: "M5 12h14",
};

const FILLED = new Set(["play", "pause", "next", "prev"]);

export function iconSvg(name, { filled = false, size } = {}) {
  const d = P[name];
  if (!d) throw new Error(`unknown icon ${name}`);
  const solid = filled || FILLED.has(name);
  const sz = size ? ` width="${size}" height="${size}"` : "";
  const paint = solid
    ? 'fill="currentColor" stroke="none"'
    : `fill="none" stroke="currentColor" stroke-width="${name === "more" ? 3 : 2}" stroke-linecap="round" stroke-linejoin="round"`;
  return `<svg class="i i-${name}" viewBox="0 0 24 24"${sz} ${paint} aria-hidden="true"><path d="${d}"/></svg>`;
}

const tpl = document.createElement("template");
export function icon(name, opts) {
  tpl.innerHTML = iconSvg(name, opts);
  return tpl.content.firstElementChild;
}
