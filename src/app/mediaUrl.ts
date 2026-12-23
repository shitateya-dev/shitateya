const MEDIA_PROTOCOL_PREFIX = "shitateya-media://localhost/";

let runtimeMediaBaseUrl: string | null = null;

function normalizeBaseUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{16,}$/i.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function setRuntimeMediaBaseUrl(url: string | null | undefined): void {
  runtimeMediaBaseUrl = normalizeBaseUrl(url);
}

export function getRuntimeMediaBaseUrl(): string | null {
  return runtimeMediaBaseUrl;
}

/**
 * Rewrites `shitateya-media://localhost/...` URIs to the authenticated loopback
 * HTTP/1.1 Range server URL when running inside the Tauri desktop app.
 */
export function resolveMediaUrl(uri: string, explicitBaseUrl?: string | null): string {
  const base =
    explicitBaseUrl !== undefined ? normalizeBaseUrl(explicitBaseUrl) : runtimeMediaBaseUrl;
  if (!base) {
    return uri;
  }
  if (uri.startsWith(MEDIA_PROTOCOL_PREFIX)) {
    const rest = uri.slice(MEDIA_PROTOCOL_PREFIX.length);
    return `${base}/${rest}`;
  }
  return uri;
}

/**
 * Builds the playable real-file URL for a Shared Asset Library entry.
 * Prefers the authenticated loopback HTTP URL when available; returns `null`
 * in browser-only mode where no local library server exists.
 */
export function buildLibraryMediaUrl(
  entryId: string,
  explicitBaseUrl?: string | null,
  isTauriDesktop = false,
): string | null {
  const safeId = entryId.trim();
  if (!safeId) return null;
  const encodedId = encodeURIComponent(safeId);
  const base =
    explicitBaseUrl !== undefined ? normalizeBaseUrl(explicitBaseUrl) : runtimeMediaBaseUrl;
  if (base) {
    return `${base}/library-media/${encodedId}`;
  }
  if (isTauriDesktop) {
    return `shitateya-media://localhost/library-media/${encodedId}`;
  }
  return null;
}
