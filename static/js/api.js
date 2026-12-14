// Thin wrappers around the backend. Errors become ApiError with a `reason`
// the UI can turn into a helpful message.

export class ApiError extends Error {
  constructor(reason, detail, status = 0) {
    super(detail || reason);
    this.reason = reason;
    this.detail = detail || "";
    this.status = status;
  }
}

const REQUEST_TIMEOUT_MS = 30_000;

async function request(path, { method = "GET", body, headers, signal, raw } = {}) {
  // Never let a request hang forever (e.g. a connection dropped by a server reload).
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(path, {
      method,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: body !== undefined && !raw ? { "Content-Type": "application/json", ...headers } : headers,
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
  } catch (err) {
    if (err.name === "AbortError") throw err;
    throw new ApiError("network", "Can't reach the server");
  }
  let data = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (err) {
      console.error("non-JSON response from", path, err);
      throw new ApiError("error", `Unexpected response from server (${res.status})`, res.status);
    }
  }
  if (!res.ok) {
    throw new ApiError(data?.reason || "error", data?.detail || data?.error || `HTTP ${res.status}`, res.status);
  }
  return data;
}

export const api = {
  search: (q, signal) => request(`/api/search?q=${encodeURIComponent(q)}`, { signal }),
  home: () => request("/api/home"),
  artist: (id) => request(`/api/artist/${encodeURIComponent(id)}`),
  artistReleases: (id, kind) => request(`/api/artist/${encodeURIComponent(id)}/releases?kind=${kind}`),
  searchArtists: (q, signal) => request(`/api/search/artists?q=${encodeURIComponent(q)}`, { signal }),
  artistId: (name) => request(`/api/artist-id?name=${encodeURIComponent(name)}`),
  latestReleases: (ids) => request(`/api/artists/latest?ids=${ids.map(encodeURIComponent).join(",")}`),
  discover: () => request("/api/discover"),
  mix: (artist) => request(`/api/mix?artist=${encodeURIComponent(artist)}`),
  radio: (id) => request(`/api/radio/${encodeURIComponent(id)}`),
  album: (id) => request(`/api/album/${encodeURIComponent(id)}`),
  playlist: (id) => request(`/api/playlist/${encodeURIComponent(id)}`),
  resolve: (id, signal) => request(`/api/resolve/${encodeURIComponent(id)}`, { signal }),
  streamUrl: (id) => `/api/stream/${encodeURIComponent(id)}`,
  settings: () => request("/api/settings"),
  lyrics: (t) => request(`/api/lyrics/${encodeURIComponent(t.id)}?${new URLSearchParams({
    title: t.title || "", artist: t.artist || "", album: t.album || "", duration: String(t.duration_seconds || 0),
  })}`),
  presence: (state) => request("/api/presence", { method: "POST", body: state }),
  saveSettings: (patch) => request("/api/settings", { method: "POST", body: patch }),
  uploadCookies: (text) => request("/api/settings/cookies", { method: "PUT", body: text, raw: true }),
  deleteCookies: () => request("/api/settings/cookies", { method: "DELETE" }),
};

// Ask the server to resolve a track ahead of time so playing it is instant.
const warmed = new Set();
export function warm(id) {
  if (!id || warmed.has(id)) return;
  warmed.add(id);
  api.resolve(id).catch((err) => {
    warmed.delete(id);
    console.warn("prefetch failed", id, err.reason, err.detail);
  });
}
