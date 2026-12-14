// Tells the local server what's playing so it can show it on Discord
// (Settings → Discord). Only real changes are sent: a new song, play/pause,
// or a seek that moves the song's start time.
import { api } from "./api.js";
import { player } from "./player.js";

let lastKey = "";
let lastStart = 0;
let timer = 0;

function report() {
  const t = player.current();
  const playing = !!t && !player.paused;
  const position = player.position() || 0;
  const start = Date.now() / 1000 - position;
  const key = `${t?.id || ""}|${playing}`;
  if (key === lastKey && (!playing || Math.abs(start - lastStart) < 3)) return;
  lastKey = key;
  lastStart = start;
  api.presence({ track: t || null, position, playing }).catch((err) => console.error("presence update failed", err));
}

function soon() {
  clearTimeout(timer);
  timer = setTimeout(report, 600);
}

player.on("track", soon);
player.on("state", soon);
player.on("time", () => {
  if (!player.paused && Math.abs(Date.now() / 1000 - (player.position() || 0) - lastStart) >= 3) soon();
});
