import { applyXdtsEdits, parseXdts, type XdtsDocument, type XdtsSwitchEdit } from "./xdtsEngine";

export const XDTS_SESSION_STORAGE_KEY = "shitateya.timesheet.xdtsSession.v1";

export interface XdtsSession {
  readonly rawText: string;
  readonly edits: readonly XdtsSwitchEdit[];
  readonly availableByLabel: Readonly<Record<string, string>>;
}

export interface XdtsSessionStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function resolveStorage(storage?: XdtsSessionStorageLike | null): XdtsSessionStorageLike | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage;
    }
  } catch {
    // Storage may be unavailable in restricted environments.
  }
  return null;
}

export function saveXdtsSession(
  session: XdtsSession,
  storage?: XdtsSessionStorageLike | null,
): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(XDTS_SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore quota errors.
  }
}

export function clearXdtsSession(storage?: XdtsSessionStorageLike | null): void {
  const target = resolveStorage(storage);
  try {
    target?.removeItem?.(XDTS_SESSION_STORAGE_KEY);
  } catch {
    // Ignore.
  }
}

export interface RestoredXdtsSession {
  readonly rawText: string;
  readonly original: XdtsDocument;
  readonly current: XdtsDocument;
  readonly edits: XdtsSwitchEdit[];
  readonly availableByLabel: Record<string, string>;
}

/** Restores a saved session. Corrupted or unparsable data safely yields `null`. */
export function loadXdtsSession(
  storage?: XdtsSessionStorageLike | null,
): RestoredXdtsSession | null {
  const target = resolveStorage(storage);
  if (!target) return null;
  try {
    const raw = target.getItem(XDTS_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return null;
    const rec = data as Record<string, unknown>;
    if (typeof rec.rawText !== "string") return null;
    const parsed = parseXdts(rec.rawText);
    if (!parsed.ok) return null;
    const edits: XdtsSwitchEdit[] = Array.isArray(rec.edits)
      ? rec.edits.filter(
          (e): e is XdtsSwitchEdit =>
            typeof e === "object" &&
            e !== null &&
            typeof (e as XdtsSwitchEdit).tableIndex === "number" &&
            typeof (e as XdtsSwitchEdit).trackNo === "number" &&
            typeof (e as XdtsSwitchEdit).segmentIndex === "number" &&
            typeof (e as XdtsSwitchEdit).newStartFrame === "number",
        )
      : [];
    const available: Record<string, string> = {};
    if (typeof rec.availableByLabel === "object" && rec.availableByLabel !== null) {
      for (const [k, v] of Object.entries(rec.availableByLabel as Record<string, unknown>)) {
        if (typeof v === "string") available[k] = v;
      }
    }
    const { doc, applied } = applyXdtsEdits(parsed.doc, edits);
    return {
      rawText: rec.rawText,
      original: parsed.doc,
      current: doc,
      edits: applied,
      availableByLabel: available,
    };
  } catch {
    return null;
  }
}
