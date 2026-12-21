import { useSyncExternalStore } from "react";

export type ProxyResolutionMode = "full" | "half" | "quarter";

export interface ProxyResolutionOption {
  readonly id: ProxyResolutionMode;
  readonly label: string;
  readonly shortLabel: string;
  readonly scaleFactor: number;
  readonly description: string;
}

export const PROXY_RESOLUTION_OPTIONS: readonly ProxyResolutionOption[] = [
  {
    id: "full",
    label: "原寸",
    shortLabel: "原寸",
    scaleFactor: 1,
    description: "プロジェクト原寸（プレビュー上限 1920px 幅）で高精細に確認再生",
  },
  {
    id: "half",
    label: "1/2",
    shortLabel: "1/2",
    scaleFactor: 0.5,
    description: "プレビュー横幅を 1/2 に軽量化して快適に確認再生（書き出し画質は不変）",
  },
  {
    id: "quarter",
    label: "1/4",
    shortLabel: "1/4",
    scaleFactor: 0.25,
    description:
      "プレビュー横幅を 1/4 の最軽量画質でコマ落ちを抑えて確認再生（書き出し画質は不変）",
  },
] as const;

export const PROXY_PLAYBACK_STORAGE_KEY = "shitateya:proxyPlayback:v1";
export const DEFAULT_PROXY_RESOLUTION_MODE: ProxyResolutionMode = "full";

export function isProxyResolutionMode(value: unknown): value is ProxyResolutionMode {
  return value === "full" || value === "half" || value === "quarter";
}

export function getProxyResolutionLabel(mode: ProxyResolutionMode): string {
  switch (mode) {
    case "full":
      return "原寸";
    case "half":
      return "1/2";
    case "quarter":
      return "1/4";
  }
}

/**
 * 確認再生（プロキシ再生）専用の最大取得幅（px）を算出する。
 * プロジェクト本体の解像度や書き出し解像度には一切影響しない。
 */
export function computeProxyPreviewMaxWidth(
  projectWidth: number,
  mode: ProxyResolutionMode,
): number {
  const safeWidth = Number.isFinite(projectWidth) && projectWidth > 0 ? projectWidth : 1920;
  switch (mode) {
    case "full":
      return Math.max(320, Math.min(Math.round(safeWidth), 1920));
    case "half":
      return Math.max(320, Math.round(safeWidth / 2));
    case "quarter":
      return Math.max(240, Math.round(safeWidth / 4));
  }
}

/**
 * ブラウザ Canvas プレビュー用の実描画解像度（幅・高さ）をプロキシ解像度に応じて算出する。
 */
export function computeProxyCanvasSize(
  projectWidth: number,
  projectHeight: number,
  mode: ProxyResolutionMode,
): { width: number; height: number } {
  const safeW = Number.isFinite(projectWidth) && projectWidth > 0 ? projectWidth : 1920;
  const safeH = Number.isFinite(projectHeight) && projectHeight > 0 ? projectHeight : 1080;
  const aspect = safeW / safeH;
  const scaleFactor = mode === "full" ? 1 : mode === "half" ? 0.5 : 0.25;
  const maxWidth = computeProxyPreviewMaxWidth(safeW, mode);
  const baseHeight = Math.max(120, Math.round(540 * scaleFactor));
  const scaledWidth = Math.max(120, Math.round(baseHeight * aspect));
  const width = Math.min(maxWidth, scaledWidth);
  const height = Math.max(90, Math.round(width / aspect));
  return { width, height };
}

// ---------------------------------------------------------------------------
// Live Playback FPS & Frame-Drop Telemetry Ring Buffer
// ---------------------------------------------------------------------------

export type PlaybackTelemetryStatus = "idle" | "smooth" | "dropping";

export interface PlaybackFpsSnapshot {
  readonly status: PlaybackTelemetryStatus;
  readonly measuredFps: number;
  readonly targetFps: number;
  readonly droppedFrames: number;
  readonly totalDroppedFrames: number;
  readonly sampleCount: number;
  readonly label: string;
}

interface TelemetryIntervalEntry {
  deltaMs: number;
  dropped: number;
}

export const DEFAULT_TELEMETRY_WINDOW_SIZE = 30;

export function formatPlaybackTelemetryLabel(
  snapshot: Pick<PlaybackFpsSnapshot, "status" | "measuredFps" | "droppedFrames">,
): string {
  if (snapshot.status === "idle") {
    return "待機中";
  }
  const fpsText = snapshot.measuredFps.toFixed(1);
  if (snapshot.status === "smooth") {
    return `実測 ${fpsText}fps · 快適`;
  }
  if (snapshot.droppedFrames > 0) {
    return `実測 ${fpsText}fps · コマ落ち ${snapshot.droppedFrames}`;
  }
  return `実測 ${fpsText}fps · 負荷高`;
}

export class PlaybackFpsTelemetry {
  private readonly capacity: number;
  private readonly buffer: TelemetryIntervalEntry[];
  private head = 0;
  private count = 0;
  private lastTimestampMs: number | null = null;
  private targetFps: number;
  private totalDroppedFrames = 0;
  private externalDroppedFrames = 0;

  constructor(options?: { readonly windowSize?: number; readonly targetFps?: number }) {
    const rawWindow = options?.windowSize ?? DEFAULT_TELEMETRY_WINDOW_SIZE;
    this.capacity = Math.max(4, Math.min(120, Math.floor(rawWindow)));
    this.buffer = new Array<TelemetryIntervalEntry>(this.capacity);
    this.targetFps = this.normalizeTargetFps(options?.targetFps ?? 30);
  }

  private normalizeTargetFps(fps: number): number {
    if (!Number.isFinite(fps) || fps <= 0) return 30;
    return Math.max(1, Math.min(240, fps));
  }

  reset(targetFps?: number): PlaybackFpsSnapshot {
    this.head = 0;
    this.count = 0;
    this.lastTimestampMs = null;
    this.totalDroppedFrames = 0;
    this.externalDroppedFrames = 0;
    if (targetFps !== undefined) {
      this.targetFps = this.normalizeTargetFps(targetFps);
    }
    return this.getSnapshot();
  }

  recordFrameTimestamp(nowMs: number, targetFps?: number): PlaybackFpsSnapshot {
    if (targetFps !== undefined) {
      this.targetFps = this.normalizeTargetFps(targetFps);
    }
    if (!Number.isFinite(nowMs)) {
      return this.getSnapshot();
    }
    if (this.lastTimestampMs === null) {
      this.lastTimestampMs = nowMs;
      return this.getSnapshot();
    }

    const deltaMs = nowMs - this.lastTimestampMs;
    if (deltaMs <= 0) {
      return this.getSnapshot();
    }
    this.lastTimestampMs = nowMs;

    const expectedFrameMs = 1000 / this.targetFps;
    const dropped =
      deltaMs > expectedFrameMs * 1.5 ? Math.max(1, Math.round(deltaMs / expectedFrameMs) - 1) : 0;

    this.buffer[this.head] = { deltaMs, dropped };
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count += 1;
    }
    this.totalDroppedFrames += dropped;

    return this.getSnapshot();
  }

  recordExternalDroppedFrames(count = 1): PlaybackFpsSnapshot {
    if (!Number.isFinite(count) || count <= 0) {
      return this.getSnapshot();
    }
    const safeCount = Math.floor(count);
    this.externalDroppedFrames += safeCount;
    this.totalDroppedFrames += safeCount;
    return this.getSnapshot();
  }

  getSnapshot(): PlaybackFpsSnapshot {
    if (this.count === 0) {
      const status: PlaybackTelemetryStatus = "idle";
      return {
        status,
        measuredFps: 0,
        targetFps: this.targetFps,
        droppedFrames: this.externalDroppedFrames,
        totalDroppedFrames: this.totalDroppedFrames,
        sampleCount: 0,
        label: formatPlaybackTelemetryLabel({
          status,
          measuredFps: 0,
          droppedFrames: this.externalDroppedFrames,
        }),
      };
    }

    let totalDeltaMs = 0;
    let windowDropped = 0;
    for (let i = 0; i < this.count; i += 1) {
      const idx = (this.head - this.count + i + this.capacity) % this.capacity;
      const entry = this.buffer[idx];
      if (!entry) continue;
      totalDeltaMs += entry.deltaMs;
      windowDropped += entry.dropped;
    }

    const rawFps = totalDeltaMs > 0 ? (this.count * 1000) / totalDeltaMs : 0;
    const measuredFps = Math.round(rawFps * 10) / 10;
    const droppedFrames = windowDropped + this.externalDroppedFrames;
    const status: PlaybackTelemetryStatus =
      droppedFrames > 0 || measuredFps < this.targetFps * 0.85 ? "dropping" : "smooth";

    return {
      status,
      measuredFps,
      targetFps: this.targetFps,
      droppedFrames,
      totalDroppedFrames: this.totalDroppedFrames,
      sampleCount: this.count,
      label: formatPlaybackTelemetryLabel({
        status,
        measuredFps,
        droppedFrames,
      }),
    };
  }
}

// ---------------------------------------------------------------------------
// Persisted Proxy Resolution Store (localStorage: shitateya:proxyPlayback:v1)
// ---------------------------------------------------------------------------

function getStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
      return null;
    }
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function readPersistedProxyPlaybackMode(): ProxyResolutionMode {
  const storage = getStorage();
  if (!storage) return DEFAULT_PROXY_RESOLUTION_MODE;
  try {
    const raw = storage.getItem(PROXY_PLAYBACK_STORAGE_KEY);
    if (!raw) return DEFAULT_PROXY_RESOLUTION_MODE;
    const trimmed = raw.trim();
    if (isProxyResolutionMode(trimmed)) {
      return trimmed;
    }
    const parsed: unknown = JSON.parse(trimmed);
    if (isProxyResolutionMode(parsed)) {
      return parsed;
    }
    if (parsed && typeof parsed === "object" && "mode" in parsed) {
      const candidate = (parsed as { mode?: unknown }).mode;
      if (isProxyResolutionMode(candidate)) {
        return candidate;
      }
    }
    return DEFAULT_PROXY_RESOLUTION_MODE;
  } catch {
    return DEFAULT_PROXY_RESOLUTION_MODE;
  }
}

function persistProxyPlaybackMode(mode: ProxyResolutionMode): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(PROXY_PLAYBACK_STORAGE_KEY, JSON.stringify({ mode }));
  } catch {
    // ストレージ容量超過や制限環境ではインメモリ状態のみを維持する
  }
}

let currentProxyMode: ProxyResolutionMode = readPersistedProxyPlaybackMode();
const listeners = new Set<() => void>();

function emitProxyModeChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function getProxyPlaybackMode(): ProxyResolutionMode {
  return currentProxyMode;
}

export function setProxyPlaybackMode(mode: ProxyResolutionMode): ProxyResolutionMode {
  if (!isProxyResolutionMode(mode)) return currentProxyMode;
  if (currentProxyMode === mode) {
    persistProxyPlaybackMode(mode);
    return currentProxyMode;
  }
  currentProxyMode = mode;
  persistProxyPlaybackMode(mode);
  emitProxyModeChange();
  return currentProxyMode;
}

export function subscribeProxyPlaybackMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useProxyPlaybackMode(): ProxyResolutionMode {
  return useSyncExternalStore(
    subscribeProxyPlaybackMode,
    getProxyPlaybackMode,
    getProxyPlaybackMode,
  );
}

export const proxyPlaybackStoreActions = {
  setMode(mode: ProxyResolutionMode): ProxyResolutionMode {
    return setProxyPlaybackMode(mode);
  },

  hydrateFromStorage(): ProxyResolutionMode {
    const hydrated = readPersistedProxyPlaybackMode();
    if (hydrated !== currentProxyMode) {
      currentProxyMode = hydrated;
      emitProxyModeChange();
    }
    return currentProxyMode;
  },

  reset(options?: { readonly clearStorage?: boolean }): ProxyResolutionMode {
    const clearStorage = options?.clearStorage ?? true;
    if (clearStorage) {
      const storage = getStorage();
      try {
        storage?.removeItem(PROXY_PLAYBACK_STORAGE_KEY);
      } catch {
        // ignore storage errors
      }
    }
    const changed = currentProxyMode !== DEFAULT_PROXY_RESOLUTION_MODE;
    currentProxyMode = DEFAULT_PROXY_RESOLUTION_MODE;
    if (changed) {
      emitProxyModeChange();
    }
    return currentProxyMode;
  },
};
