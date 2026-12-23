import fs from "node:fs";
import path from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { ScreentoneOverlay } from "../features/photo/ScreentoneOverlay";
import { ScreentonePanel } from "../features/photo/ScreentonePanel";
import {
  buildDuplicateLayerName,
  buildHalftonePatternDescriptor,
  buildHalftoneShapeSvgMarkup,
  computeSpeedlineGeometry,
  createDefaultHalftoneParams,
  createDefaultLayer,
  createDefaultProjectData,
  createDefaultSpeedlineParams,
  exportCompositeSvg,
  exportCssSnippet,
  exportSharePackJson,
  HALFTONE_SHAPE_OPTIONS,
  MAX_HISTORY_STEPS,
  MAX_LAYER_NAME_LEN,
  MAX_LAYERS_PER_PROJECT,
  MAX_PACK_UTF8_BYTES,
  MAX_STORAGE_UTF8_BYTES,
  PACK_JSON_LIMITS,
  parseSharePackJson,
  SCREENTONE_BUILTIN_PRESETS,
  SCREENTONE_PACK_FORMAT,
  SCREENTONE_STORAGE_KEY,
  STORAGE_JSON_LIMITS,
  scanRawJsonSafety,
  scanStorageEnvelopeSafety,
  validateLayerName,
} from "../features/photo/screentoneEngine";
import { getScreentoneSnapshot, screentoneActions } from "../features/photo/screentoneStore";

interface MockStorageOptions {
  failWriteAfter?: number | null;
  corruptReadBack?: boolean;
  throwOnRollback?: boolean;
}

function createMockStorage(options?: MockStorageOptions) {
  const data = new Map<string, string>();
  let writes = 0;
  let removals = 0;
  let rollbackThrows = false;
  let failWriteAfter = options?.failWriteAfter ?? null;
  let corruptReadBack = options?.corruptReadBack ?? false;
  const throwOnRollback = options?.throwOnRollback ?? false;
  let inRollback = false;

  const storage: Storage = {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    getItem(key: string) {
      const val = data.get(key) ?? null;
      if (corruptReadBack && val !== null && !inRollback) {
        return `${val}CORRUPT`;
      }
      return val;
    },
    setItem(key: string, value: string) {
      if (inRollback && throwOnRollback) {
        rollbackThrows = true;
        throw new Error("rollback write failed");
      }
      writes += 1;
      if (failWriteAfter !== null && writes > failWriteAfter) {
        inRollback = true;
        try {
          throw new Error("quota exceeded");
        } finally {
          // keep flag true only for immediate rollback call
        }
      }
      data.set(key, String(value));
    },
    removeItem(key: string) {
      removals += 1;
      if (inRollback && throwOnRollback) {
        rollbackThrows = true;
        throw new Error("rollback remove failed");
      }
      data.delete(key);
    },
  };

  return {
    storage,
    data,
    getWrites: () => writes,
    getRemovals: () => removals,
    didRollbackThrow: () => rollbackThrows,
    setFailWriteAfter: (n: number | null) => {
      failWriteAfter = n;
      inRollback = false;
    },
    setCorruptReadBack: (flag: boolean) => {
      corruptReadBack = flag;
      inRollback = false;
    },
    resetWriteCount: () => {
      writes = 0;
      removals = 0;
      inRollback = false;
    },
    markRollbackPhase: (flag: boolean) => {
      inRollback = flag;
    },
  };
}

function createFakeDomHarness() {
  type Listener = { fn: (ev: Record<string, unknown>) => void; capture: boolean };
  class MiniNode {
    nodeType: number;
    nodeName: string;
    ownerDocument: MiniDoc | null;
    parentNode: MiniNode | null = null;
    childNodes: MiniNode[] = [];
    listeners = new Map<string, Listener[]>();
    constructor(nodeType: number, nodeName: string, doc: MiniDoc | null) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.ownerDocument = doc;
    }
    get firstChild() {
      return this.childNodes[0] ?? null;
    }
    get nextSibling(): MiniNode | null {
      if (!this.parentNode) return null;
      const i = this.parentNode.childNodes.indexOf(this);
      return this.parentNode.childNodes[i + 1] ?? null;
    }
    get textContent(): string {
      return this.childNodes.map((c) => c.textContent).join("");
    }
    set textContent(v: string) {
      this.childNodes = v ? [new MiniText(v, this.ownerDocument)] : [];
      if (this.childNodes[0]) this.childNodes[0].parentNode = this;
    }
    appendChild<T extends MiniNode>(child: T): T {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const i = ref ? this.childNodes.indexOf(ref) : -1;
      if (i < 0) this.childNodes.push(child);
      else this.childNodes.splice(i, 0, child);
      return child;
    }
    removeChild<T extends MiniNode>(child: T): T {
      const i = this.childNodes.indexOf(child);
      if (i >= 0) {
        this.childNodes.splice(i, 1);
        child.parentNode = null;
      }
      return child;
    }
    remove() {
      this.parentNode?.removeChild(this);
    }
    addEventListener(type: string, fn: (ev: Record<string, unknown>) => void, opt?: unknown) {
      const capture =
        typeof opt === "boolean" ? opt : Boolean((opt as { capture?: boolean })?.capture);
      const list = this.listeners.get(type) ?? [];
      list.push({ fn, capture });
      this.listeners.set(type, list);
    }
    removeEventListener(type: string, fn: (ev: Record<string, unknown>) => void, opt?: unknown) {
      const capture =
        typeof opt === "boolean" ? opt : Boolean((opt as { capture?: boolean })?.capture);
      const list = this.listeners.get(type) ?? [];
      this.listeners.set(
        type,
        list.filter((l) => !(l.fn === fn && l.capture === capture)),
      );
    }
  }
  class MiniText extends MiniNode {
    nodeValue: string;
    constructor(t: string, doc: MiniDoc | null) {
      super(3, "#text", doc);
      this.nodeValue = t;
    }
    override get textContent() {
      return this.nodeValue;
    }
    override set textContent(v: string) {
      this.nodeValue = v;
    }
  }
  const getProps = (el: MiniEl): Record<string, unknown> => {
    const k = Object.keys(el).find((n) => n.startsWith("__reactProps$"));
    return k ? ((el as unknown as Record<string, Record<string, unknown>>)[k] ?? {}) : {};
  };
  class MiniEl extends MiniNode {
    tagName: string;
    namespaceURI: string | null;
    attrs = new Map<string, string>();
    style: Record<string, string> = {};
    value = "";
    disabled = false;
    checked = false;
    href = "";
    download = "";
    rel = "";
    files: Array<{ size: number; name: string; content?: string }> | null = null;
    capturedIds = new Set<number>();
    constructor(tag: string, doc: MiniDoc | null, ns: string | null = null) {
      super(1, tag.toUpperCase(), doc);
      this.tagName = tag.toUpperCase();
      this.namespaceURI = ns;
    }
    setAttribute(k: string, v: string) {
      const s = String(v);
      this.attrs.set(k, s);
      if (k === "value") this.value = s;
      if (k === "disabled") this.disabled = true;
    }
    setAttributeNS(_ns: string | null, k: string, v: string) {
      this.setAttribute(k, v);
    }
    getAttribute(k: string) {
      return this.attrs.get(k) ?? null;
    }
    hasAttribute(k: string) {
      return this.attrs.has(k);
    }
    removeAttribute(k: string) {
      this.attrs.delete(k);
      if (k === "disabled") this.disabled = false;
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 1000, height: 500, right: 1000, bottom: 500 };
    }
    get options(): MiniEl[] {
      return this.queryAll((e) => e.tagName === "OPTION");
    }
    setPointerCapture(id: number) {
      this.capturedIds.add(id);
    }
    releasePointerCapture(id: number) {
      this.capturedIds.delete(id);
      const props = getProps(this);
      if (typeof props.onLostPointerCapture === "function") {
        props.onLostPointerCapture({ pointerId: id, currentTarget: this, target: this });
      }
    }
    hasPointerCapture(id: number) {
      return this.capturedIds.has(id);
    }
    click() {
      if (this.disabled) return;
      const fn = getProps(this).onClick;
      if (typeof fn === "function") {
        fn({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} });
      }
    }
    change(nextValue: string) {
      this.value = nextValue;
      const fn = getProps(this).onChange;
      if (typeof fn === "function") {
        fn({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} });
      }
    }
    keyDown(ev: Record<string, unknown>) {
      let defaultPrevented = false;
      const fn = getProps(this).onKeyDown;
      if (typeof fn === "function") {
        fn({
          target: this,
          currentTarget: this,
          preventDefault() {
            defaultPrevented = true;
          },
          stopPropagation() {},
          ...ev,
        });
      }
      return defaultPrevented;
    }
    queryAll(pred: (el: MiniEl) => boolean, out: MiniEl[] = []): MiniEl[] {
      for (const c of this.childNodes) {
        if (c instanceof MiniEl) {
          if (pred(c)) out.push(c);
          c.queryAll(pred, out);
        }
      }
      return out;
    }
    findTestId(id: string): MiniEl | null {
      return this.queryAll((e) => e.getAttribute("data-testid") === id)[0] ?? null;
    }
    getProps() {
      return getProps(this);
    }
  }
  class MiniDoc extends MiniNode {
    body: MiniEl;
    documentElement: MiniEl;
    activeElement: MiniEl | null = null;
    constructor() {
      super(9, "#document", null);
      this.documentElement = new MiniEl("html", this);
      this.body = new MiniEl("body", this);
      this.documentElement.appendChild(this.body);
      this.appendChild(this.documentElement);
    }
    createElement(tag: string) {
      return new MiniEl(tag, this);
    }
    createElementNS(ns: string, tag: string) {
      return new MiniEl(tag, this, ns);
    }
    createTextNode(t: string) {
      return new MiniText(t, this);
    }
  }

  const doc = new MiniDoc();
  const winListeners = new Map<string, Listener[]>();
  const fakeWin = {
    document: doc,
    HTMLIFrameElement: class {},
    addEventListener(type: string, fn: (ev: Record<string, unknown>) => void, opt?: unknown) {
      const capture =
        typeof opt === "boolean" ? opt : Boolean((opt as { capture?: boolean })?.capture);
      const list = winListeners.get(type) ?? [];
      list.push({ fn, capture });
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: Record<string, unknown>) => void, opt?: unknown) {
      const capture =
        typeof opt === "boolean" ? opt : Boolean((opt as { capture?: boolean })?.capture);
      const list = winListeners.get(type) ?? [];
      winListeners.set(
        type,
        list.filter((l) => !(l.fn === fn && l.capture === capture)),
      );
    },
    dispatch(type: string, ev: Record<string, unknown>) {
      const list = [...(winListeners.get(type) ?? [])];
      for (const l of list) l.fn({ type, preventDefault() {}, stopPropagation() {}, ...ev });
    },
  };

  return { doc, fakeWin, MiniEl, MiniNode };
}

describe("Issue #1261 漫画スクリーントーン＆集中線・流線スタジオ", () => {
  beforeEach(() => {
    screentoneActions.resetMemoryCacheForTests();
  });

  it("S1: 網点全7形状・グラデ・反転・集中線/流線/フラッシュ・シード決定論・6プリセット・SVG/CSS書出", () => {
    // 1. All 7 halftone shapes generate mutually distinct valid SVG markup (including deterministic noise)
    const markups = new Set<string>();
    for (const shapeOpt of HALFTONE_SHAPE_OPTIONS) {
      const desc = buildHalftonePatternDescriptor(
        {
          ...createDefaultHalftoneParams(),
          shape: shapeOpt.id,
          density: 0.45,
          lpi: 60,
        },
        1920,
      );
      expect(Number.isFinite(desc.tilePx)).toBe(true);
      expect(Number.isFinite(desc.dotRadiusPx)).toBe(true);
      const markup = buildHalftoneShapeSvgMarkup(desc, "#111111");
      expect(markup.length).toBeGreaterThan(10);
      expect(markup).not.toContain("NaN");
      expect(markup).not.toContain("Infinity");
      markups.add(markup);
    }
    expect(markups.size).toBe(7);

    // Deterministic noise
    const n1 = buildHalftonePatternDescriptor(
      { ...createDefaultHalftoneParams(), shape: "noise" },
      1920,
    );
    const n2 = buildHalftonePatternDescriptor(
      { ...createDefaultHalftoneParams(), shape: "noise" },
      1920,
    );
    expect(n1.noiseDots).toEqual(n2.noiseDots);

    // Invert swaps gradient endpoints (and inverts effective density for none)
    const gradNormal = buildHalftonePatternDescriptor(
      {
        ...createDefaultHalftoneParams(),
        gradientType: "linear",
        gradientStart: 0.9,
        gradientEnd: 0.1,
        invert: false,
      },
      1200,
    );
    const gradInvert = buildHalftonePatternDescriptor(
      {
        ...createDefaultHalftoneParams(),
        gradientType: "linear",
        gradientStart: 0.9,
        gradientEnd: 0.1,
        invert: true,
      },
      1200,
    );
    expect(gradInvert.startOpacity).toBeCloseTo(gradNormal.endOpacity, 5);
    expect(gradInvert.endOpacity).toBeCloseTo(gradNormal.startOpacity, 5);

    const noneNormal = buildHalftonePatternDescriptor(
      { ...createDefaultHalftoneParams(), gradientType: "none", density: 0.25, invert: false },
      1200,
    );
    const noneInvert = buildHalftonePatternDescriptor(
      { ...createDefaultHalftoneParams(), gradientType: "none", density: 0.25, invert: true },
      1200,
    );
    expect(noneInvert.effectiveDensity).toBeCloseTo(0.75, 5);
    expect(noneInvert.dotRadiusPx).toBeGreaterThan(noneNormal.dotRadiusPx);

    // 2. Speedlines: radial, parallel (angleDeg), flash — exact lineCount & deterministic seed
    for (const mode of ["radial", "parallel", "flash"] as const) {
      const params = {
        ...createDefaultSpeedlineParams(),
        mode,
        lineCount: 72,
        seed: 777,
        angleDeg: 33,
      };
      const g1 = computeSpeedlineGeometry(params, 1920, 1080);
      const g2 = computeSpeedlineGeometry(params, 1920, 1080);
      const gDiffSeed = computeSpeedlineGeometry({ ...params, seed: 778 }, 1920, 1080);
      expect(g1.lines).toHaveLength(72);
      expect(g1.lines).toEqual(g2.lines);
      expect(g1.lines[0].svgPoints).not.toBe(gDiffSeed.lines[0].svgPoints);
      for (const poly of g1.lines) {
        expect(poly.svgPoints).not.toContain("NaN");
        expect(poly.svgPoints).not.toContain("Infinity");
      }
    }

    // Parallel angleDeg changes orientation
    const parA = computeSpeedlineGeometry(
      { ...createDefaultSpeedlineParams(), mode: "parallel", angleDeg: 0, jitter: 0 },
      1000,
      500,
    );
    const parB = computeSpeedlineGeometry(
      { ...createDefaultSpeedlineParams(), mode: "parallel", angleDeg: 90, jitter: 0 },
      1000,
      500,
    );
    expect(parA.lines[0].svgPoints).not.toBe(parB.lines[0].svgPoints);

    // Off-canvas center clamps display chip to [0.04, 0.96] while keeping actual [-1.0, 2.0]
    const offGeo = computeSpeedlineGeometry(
      { ...createDefaultSpeedlineParams(), center: { x: -0.6, y: 1.4 } },
      1000,
      500,
    );
    expect(offGeo.offCanvas).toBe(true);
    expect(offGeo.centerActual).toEqual({ x: -0.6, y: 1.4 });
    expect(offGeo.centerDisplay).toEqual({ x: 0.04, y: 0.96 });

    // Non-finite center/seed/lineCount safe fallback
    const nanGeo = computeSpeedlineGeometry(
      {
        ...createDefaultSpeedlineParams(),
        center: { x: Number.NaN, y: Number.POSITIVE_INFINITY },
        seed: Number.NaN,
        lineCount: 9999,
      },
      1000,
      500,
    );
    expect(nanGeo.centerActual).toEqual({ x: 0.5, y: 0.5 });
    expect(nanGeo.lines).toHaveLength(240);

    // 3. All 6 builtin presets are valid & unique
    expect(SCREENTONE_BUILTIN_PRESETS).toHaveLength(6);
    const mock = createMockStorage();
    for (const preset of SCREENTONE_BUILTIN_PRESETS) {
      const res = screentoneActions.applyPreset("proj-presets", preset.id, mock.storage);
      expect(res.ok).toBe(true);
      const snap = getScreentoneSnapshot("proj-presets", mock.storage);
      expect(snap.data.enabled).toBe(true);
      expect(snap.data.layers.length).toBeGreaterThan(0);
    }

    // 4. SVG XML escape, back-to-front ordering & CSS export comment sanitization
    const svgData = {
      ...createDefaultProjectData(),
      enabled: true,
      layers: [
        createDefaultLayer("halftone", {
          id: "back-1",
          name: '<背景>&"1"*/alert(1)',
          halftone: { ...createDefaultHalftoneParams(), gradientType: "linear", shape: "diamond" },
        }),
        createDefaultLayer("speedline", {
          id: "front-2",
          name: "前面<集中線>",
          speedline: { ...createDefaultSpeedlineParams(), mode: "flash", lineCount: 24 },
        }),
      ],
    };
    const svg = exportCompositeSvg(svgData, 800, 600);
    expect(svg).toContain("&lt;背景&gt;&amp;&quot;1&quot;*/alert(1)");
    expect(svg).not.toContain("<背景>");
    expect(svg.indexOf('data-layer-id="back-1"')).toBeLessThan(
      svg.indexOf('data-layer-id="front-2"'),
    );

    const css = exportCssSnippet(svgData);
    expect(css).toContain("background-image:");
    expect(css).toContain("mix-blend-mode:");
    expect(css).not.toContain("*/alert(1)");
    expect(css).toContain("* /alert(1)");
  });

  it("S2: 16件上限・48文字複製切り詰め・no-op移動・Undo 50段境界・ロック制限・作品分離・合算復元上限・ロールバック", () => {
    const mock = createMockStorage();

    // 48-char duplication truncation
    const longName = "あ".repeat(MAX_LAYER_NAME_LEN);
    expect(validateLayerName(longName).ok).toBe(true);
    expect(validateLayerName("あ".repeat(MAX_LAYER_NAME_LEN + 1)).ok).toBe(false);
    expect(validateLayerName("bad\u0000name").ok).toBe(false);
    const dupName = buildDuplicateLayerName(longName);
    expect(Array.from(dupName).length).toBeLessThanOrEqual(MAX_LAYER_NAME_LEN);
    expect(dupName.endsWith(" コピー")).toBe(true);

    // Add up to MAX_LAYERS_PER_PROJECT (16), reject 17th add & duplicate, allow after deleting 1
    for (let i = 0; i < MAX_LAYERS_PER_PROJECT; i += 1) {
      expect(
        screentoneActions.addLayer(
          "proj-limit",
          i % 2 === 0 ? "halftone" : "speedline",
          mock.storage,
        ).ok,
      ).toBe(true);
    }
    const snap16 = getScreentoneSnapshot("proj-limit", mock.storage);
    expect(snap16.data.layers).toHaveLength(16);
    expect(screentoneActions.addLayer("proj-limit", "halftone", mock.storage).ok).toBe(false);
    expect(
      screentoneActions.duplicateLayer("proj-limit", snap16.data.layers[0].id, mock.storage).ok,
    ).toBe(false);

    // Top/bottom move no-op does not push Undo
    const undoBeforeMove = getScreentoneSnapshot("proj-limit", mock.storage).undoStack.length;
    expect(
      screentoneActions.moveLayer("proj-limit", snap16.data.layers[15].id, "up", mock.storage).ok,
    ).toBe(true);
    expect(
      screentoneActions.moveLayer("proj-limit", snap16.data.layers[0].id, "down", mock.storage).ok,
    ).toBe(true);
    expect(getScreentoneSnapshot("proj-limit", mock.storage).undoStack.length).toBe(undoBeforeMove);

    // Remove 1, then re-add succeeds
    expect(
      screentoneActions.removeLayer("proj-limit", snap16.data.layers[0].id, mock.storage).ok,
    ).toBe(true);
    expect(screentoneActions.addLayer("proj-limit", "halftone", mock.storage).ok).toBe(true);

    // Locked layer blocks edit/rename/delete while allowing visibility toggle
    const targetId = getScreentoneSnapshot("proj-limit", mock.storage).data.layers[0].id;
    expect(
      screentoneActions.updateLayer("proj-limit", targetId, (l) => ({ ...l, locked: true }), {
        allowWhenLocked: true,
        storage: mock.storage,
      }).ok,
    ).toBe(true);
    expect(screentoneActions.renameLayer("proj-limit", targetId, "変更不可", mock.storage).ok).toBe(
      false,
    );
    expect(screentoneActions.removeLayer("proj-limit", targetId, mock.storage).ok).toBe(false);
    expect(
      screentoneActions.updateLayer("proj-limit", targetId, (l) => ({ ...l, visible: false }), {
        allowWhenLocked: true,
        storage: mock.storage,
      }).ok,
    ).toBe(true);

    // Undo 50-step boundary: 55 changes -> 50 undos matches change #5, new edit clears redo
    const histMock = createMockStorage();
    expect(screentoneActions.addLayer("proj-hist", "halftone", histMock.storage).ok).toBe(true);
    const lId = getScreentoneSnapshot("proj-hist", histMock.storage).data.layers[0].id;
    let densityAt5 = 0;
    for (let i = 1; i <= 54; i += 1) {
      const lpi = 10 + i;
      const density = Number((0.1 + i * 0.01).toFixed(2));
      screentoneActions.updateLayer(
        "proj-hist",
        lId,
        (prev) => ({ ...prev, halftone: { ...prev.halftone, lpi, density } }),
        { storage: histMock.storage },
      );
      if (i === 4) densityAt5 = density;
    }
    expect(getScreentoneSnapshot("proj-hist", histMock.storage).undoStack).toHaveLength(
      MAX_HISTORY_STEPS,
    );
    for (let i = 0; i < MAX_HISTORY_STEPS; i += 1) {
      expect(screentoneActions.undo("proj-hist", histMock.storage).ok).toBe(true);
    }
    expect(
      getScreentoneSnapshot("proj-hist", histMock.storage).data.layers[0].halftone.density,
    ).toBeCloseTo(densityAt5, 5);
    expect(getScreentoneSnapshot("proj-hist", histMock.storage).redoStack).toHaveLength(
      MAX_HISTORY_STEPS,
    );
    // New mutation clears redo stack
    screentoneActions.updateLayer(
      "proj-hist",
      lId,
      (prev) => ({ ...prev, halftone: { ...prev.halftone, lpi: 99 } }),
      { storage: histMock.storage },
    );
    expect(getScreentoneSnapshot("proj-hist", histMock.storage).redoStack).toHaveLength(0);

    // Unhydrated write isolation + non-destructive read
    const isoMock = createMockStorage();
    screentoneActions.applyPreset("proj-A", "action_impact", isoMock.storage);
    const savedABefore = isoMock.data.get(SCREENTONE_STORAGE_KEY);
    screentoneActions.resetMemoryCacheForTests();
    // Non-destructive read of proj-A does not write storage
    const writesBeforeRead = isoMock.getWrites();
    const readA = getScreentoneSnapshot("proj-A", isoMock.storage);
    expect(readA.data.layers.length).toBe(2);
    expect(isoMock.getWrites()).toBe(writesBeforeRead);
    // Mutating proj-B after cache reset hydrates proj-A first and preserves proj-A!
    screentoneActions.applyPreset("proj-B", "speed_dash", isoMock.storage);
    screentoneActions.resetMemoryCacheForTests();
    expect(savedABefore).toBeTruthy();
    expect(getScreentoneSnapshot("proj-A", isoMock.storage).data.layers.length).toBe(2);
    expect(getScreentoneSnapshot("proj-B", isoMock.storage).data.layers.length).toBe(1);

    // Aggregate storage limit (> 10,000 nodes / > 1 MiB pack cap, <= 4 MiB storage cap) + per-project quarantine
    // 140 projects × 16 layers = ~2,240 layers (~1.1 MiB, > 10,000 JSON nodes)
    const bigProjects: Record<string, unknown> = {};
    for (let p = 0; p < 140; p += 1) {
      const layers = [];
      for (let i = 0; i < 16; i += 1) {
        layers.push(
          createDefaultLayer(i % 2 === 0 ? "halftone" : "speedline", {
            id: `p${p}-l${i}`,
            name: `層${i}`,
          }),
        );
      }
      bigProjects[`big-${p}`] = {
        version: 1,
        enabled: true,
        locked: false,
        selectedLayerId: `p${p}-l0`,
        layers,
      };
    }
    const bigRaw = JSON.stringify({ version: 1, projects: bigProjects });
    expect(Buffer.byteLength(bigRaw, "utf-8")).toBeGreaterThan(MAX_PACK_UTF8_BYTES);
    expect(Buffer.byteLength(bigRaw, "utf-8")).toBeLessThanOrEqual(MAX_STORAGE_UTF8_BYTES);
    expect(scanRawJsonSafety(bigRaw, PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanStorageEnvelopeSafety(bigRaw, STORAGE_JSON_LIMITS).ok).toBe(true);

    // Over 4 MiB envelope rejected cleanly
    const tooBigEnvelope = `{"version":1,"projects":{},"pad":"${"x".repeat(MAX_STORAGE_UTF8_BYTES)}"}`;
    expect(scanStorageEnvelopeSafety(tooBigEnvelope, STORAGE_JSON_LIMITS).ok).toBe(false);

    // Poison ONLY ONE project with schema error AND another with escaped __proto__ pollution key
    const poisonEnvelope = JSON.stringify({
      version: 1,
      projects: {
        "healthy-A": {
          version: 1,
          enabled: true,
          locked: false,
          selectedLayerId: "ha-1",
          layers: [createDefaultLayer("halftone", { id: "ha-1", name: "正常層" })],
        },
        "corrupt-schema": { version: 99, enabled: "bad" },
      },
    }).replace(
      '"corrupt-schema":{"version":99,"enabled":"bad"}',
      '"corrupt-schema":{"version":99,"enabled":"bad"},"corrupt-proto":{"\\u005f_proto__":{}}',
    );
    const qMock = createMockStorage();
    qMock.data.set(SCREENTONE_STORAGE_KEY, poisonEnvelope);
    screentoneActions.resetMemoryCacheForTests();
    // Healthy sibling preserved, poisoned projects quarantined, unrelated proj-C NOT tainted!
    expect(getScreentoneSnapshot("healthy-A", qMock.storage).data.layers).toHaveLength(1);
    expect(getScreentoneSnapshot("healthy-A", qMock.storage).loadCorrupted).toBe(false);
    expect(getScreentoneSnapshot("corrupt-schema", qMock.storage).loadCorrupted).toBe(true);
    expect(getScreentoneSnapshot("corrupt-proto", qMock.storage).loadCorrupted).toBe(true);
    expect(getScreentoneSnapshot("unrelated-C", qMock.storage).loadCorrupted).toBe(false);

    // Failed write on another project keeps healthy-A recoverable in storage via clean knownGoodRaw!
    qMock.setFailWriteAfter(0);
    const failPartialRes = screentoneActions.addLayer("corrupt-schema", "halftone", qMock.storage);
    expect(failPartialRes.ok).toBe(false);
    const savedAfterRollback = qMock.data.get(SCREENTONE_STORAGE_KEY);
    expect(savedAfterRollback).toBeTruthy();
    expect(savedAfterRollback).toContain("healthy-A");
    expect(getScreentoneSnapshot("unrelated-C", qMock.storage).loadCorrupted).toBe(false);

    // Rollback verification: write exception & read-back mismatch & initial corrupted removeItem & secondary exception
    const rbMock = createMockStorage();
    screentoneActions.applyPreset("proj-rb", "classic_60lpi", rbMock.storage);
    const goodRaw = rbMock.data.get(SCREENTONE_STORAGE_KEY);
    if (!goodRaw) throw new Error("expected saved raw envelope");
    rbMock.setCorruptReadBack(true);
    const rbRes = screentoneActions.addLayer("proj-rb", "speedline", rbMock.storage);
    expect(rbRes.ok).toBe(false);
    rbMock.setCorruptReadBack(false);
    expect(rbMock.data.get(SCREENTONE_STORAGE_KEY)).toBe(goodRaw);
    expect(getScreentoneSnapshot("proj-rb", rbMock.storage).data.layers).toHaveLength(1);

    // HIGH-1: consecutive unhydrated reads on corrupted envelope stay loadCorrupted: true BOTH times!
    const initBadMock = createMockStorage();
    initBadMock.data.set(SCREENTONE_STORAGE_KEY, "{bad-json");
    screentoneActions.resetMemoryCacheForTests();
    expect(getScreentoneSnapshot("proj-x", initBadMock.storage).loadCorrupted).toBe(true);
    expect(getScreentoneSnapshot("proj-x", initBadMock.storage).loadCorrupted).toBe(true);
    initBadMock.setFailWriteAfter(0);
    const badSaveRes = screentoneActions.addLayer("proj-x", "halftone", initBadMock.storage);
    expect(badSaveRes.ok).toBe(false);
    expect(initBadMock.getRemovals()).toBeGreaterThanOrEqual(1);
    expect(initBadMock.data.get(SCREENTONE_STORAGE_KEY)).toBeUndefined();

    // Secondary exception during rollback is absorbed cleanly and in-memory state stays intact
    const throwRbMock = createMockStorage({ throwOnRollback: true });
    screentoneActions.applyPreset("proj-t", "speed_dash", throwRbMock.storage);
    throwRbMock.resetWriteCount();
    throwRbMock.setFailWriteAfter(0);
    const throwRes = screentoneActions.addLayer("proj-t", "halftone", throwRbMock.storage);
    expect(throwRes.ok).toBe(false);
    expect(throwRbMock.didRollbackThrow()).toBe(true);
    expect(getScreentoneSnapshot("proj-t", throwRbMock.storage).data.layers).toHaveLength(1);
  });

  it("S3: 単一パック JSON 厳格セキュリティ検証（UTF-8 1 MiB・ノード・深さ・重複キー・汚染・制御文字・サロゲート・非有限数・値内許可）", () => {
    const validData = {
      ...createDefaultProjectData(),
      enabled: true,
      layers: [createDefaultLayer("halftone", { id: "l-1", name: '値内 "__proto__" は許可' })],
    };
    const validJson = exportSharePackJson(validData);
    expect(parseSharePackJson(validJson).ok).toBe(true);

    // UTF-8 multibyte > 1 MiB even if .length < 1 MiB
    const multiByteStr = "あ".repeat(360_000); // ~1.08 MiB UTF-8, length 360k < 1M
    expect(multiByteStr.length).toBeLessThan(MAX_PACK_UTF8_BYTES);
    expect(
      parseSharePackJson(`{"format":"${SCREENTONE_PACK_FORMAT}","note":"${multiByteStr}"}`).ok,
    ).toBe(false);

    // Depth 17 rejected
    const deep = `${"{".repeat(17)}"a":1${"}".repeat(17)}`;
    expect(scanRawJsonSafety(deep, PACK_JSON_LIMITS).ok).toBe(false);

    // Node count 10,001 rejected
    const manyNodes = `{"a":[${new Array(10_001).fill("0").join(",")}]}`;
    expect(scanRawJsonSafety(manyNodes, PACK_JSON_LIMITS).ok).toBe(false);

    // Duplicate key rejected
    expect(scanRawJsonSafety(`{"version":1,"version":1}`, PACK_JSON_LIMITS).ok).toBe(false);

    // Escaped prototype pollution key rejected
    expect(scanRawJsonSafety(`{"\\u005f_proto__":{}}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanRawJsonSafety(`{"constructor":{}}`, PACK_JSON_LIMITS).ok).toBe(false);

    // Control chars / lone surrogate / trailing tokens / non-finite numbers rejected
    expect(scanRawJsonSafety(`{"a":"hi\u0007"}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanRawJsonSafety(`{"a":"\\u0000"}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanRawJsonSafety(`{"a":"\\uD800"}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanRawJsonSafety(`{"a":"${String.fromCharCode(0xd800)}"}`, PACK_JSON_LIMITS).ok).toBe(
      false,
    );
    expect(scanRawJsonSafety(`{"a":1}{}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanRawJsonSafety(`{"a":NaN}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanRawJsonSafety(`{"a":Infinity}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanRawJsonSafety(`{"a":1e999}`, PACK_JSON_LIMITS).ok).toBe(false);
  });

  it("S4: 実DOM + React 19 createRoot + <StrictMode>（LIFO Escape・単一alert・FileReader境界/abort/空エラー・blob3点・ドラッグ中断・IME/repeat/altKey・テーマ変数）", async () => {
    vi.useFakeTimers();
    const { doc, fakeWin, MiniEl, MiniNode } = createFakeDomHarness();
    const g = globalThis as Record<string, unknown>;
    const saved = {
      document: g.document,
      window: g.window,
      Element: g.Element,
      HTMLElement: g.HTMLElement,
      SVGElement: g.SVGElement,
      Node: g.Node,
      ShadowRoot: g.ShadowRoot,
      HTMLIFrameElement: g.HTMLIFrameElement,
      FileReader: g.FileReader,
      IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
      createObjectURL: URL.createObjectURL,
      revokeObjectURL: URL.revokeObjectURL,
    };

    const readers: FakeFileReader[] = [];
    class FakeFileReader {
      result: string | null = null;
      error: { message?: string } | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      aborted = false;
      readCalled = false;
      constructor() {
        readers.push(this);
      }
      readAsText(_file: unknown) {
        this.readCalled = true;
      }
      abort() {
        this.aborted = true;
      }
    }

    const revoked: string[] = [];
    let urlSeq = 0;
    g.document = doc;
    g.window = fakeWin;
    g.Element = MiniEl;
    g.HTMLElement = MiniEl;
    g.SVGElement = MiniEl;
    g.Node = MiniNode;
    g.ShadowRoot = class {};
    g.HTMLIFrameElement = class {};
    g.FileReader = FakeFileReader;
    g.IS_REACT_ACT_ENVIRONMENT = true;
    URL.createObjectURL = () => `blob:screentone-${++urlSeq}`;
    URL.revokeObjectURL = (u: string) => {
      revoked.push(u);
    };

    const host = doc.createElement("div");
    doc.body.appendChild(host);
    const root: Root = createRoot(host as unknown as Element);

    try {
      const mock = createMockStorage();

      // (A) Panel under StrictMode: 1 action = 1 write, LIFO Escape, single role="alert",
      //     FileReader pre-reject / abort / empty error, blob 3-point lifecycle, IME/repeat/altKey
      await act(async () => {
        root.render(
          createElement(
            StrictMode,
            null,
            createElement(ScreentonePanel, {
              projectId: "dom-proj-1",
              canvasWidth: 1000,
              canvasHeight: 500,
              defaultShareOpen: true,
              storage: mock.storage,
              blobRevokeGraceMs: 2500,
            }),
          ),
        );
      });

      const mustFind = (id: string) => {
        const el = host.findTestId(id);
        if (!el) throw new Error(`missing testid: ${id}`);
        return el;
      };
      mock.resetWriteCount();
      const applyImpactBtn = mustFind("screentone-preset-btn-action_impact");
      await act(async () => {
        applyImpactBtn.click();
      });
      // Under StrictMode, exactly 1 storage write occurs for 1 user action
      expect(mock.getWrites()).toBe(1);

      // No role="alert" on normal/ok state
      expect(host.queryAll((e) => e.getAttribute("role") === "alert")).toHaveLength(0);

      // IME / repeat / altKey guards on button
      expect(applyImpactBtn.keyDown({ key: "Enter", isComposing: true })).toBe(true);
      expect(applyImpactBtn.keyDown({ key: "Enter", keyCode: 229 })).toBe(true);
      expect(applyImpactBtn.keyDown({ key: "Enter", repeat: true })).toBe(true);
      expect(applyImpactBtn.keyDown({ key: "Enter", altKey: true })).toBe(true);

      // Invalid rename -> aria-invalid="true" & single role="alert" (no role="status")
      const nameInput = mustFind("screentone-layer-name-input");
      const nameApply = mustFind("screentone-layer-name-apply-btn");
      await act(async () => {
        nameInput.change("   ");
      });
      await act(async () => {
        nameApply.click();
      });
      expect(nameInput.getAttribute("aria-invalid")).toBe("true");
      expect(host.queryAll((e) => e.getAttribute("role") === "alert")).toHaveLength(1);
      expect(host.queryAll((e) => e.getAttribute("role") === "status")).toHaveLength(0);

      // LIFO Escape: share drawer open + delete confirm modal open -> 1st Escape closes modal, 2nd closes share drawer
      await act(async () => {
        mustFind("screentone-layer-delete-btn").click();
      });
      expect(host.findTestId("screentone-delete-confirm-modal")).not.toBeNull();
      expect(host.findTestId("screentone-share-drawer")).not.toBeNull();
      await act(async () => {
        invokeTopModalEscapeHandler();
      });
      expect(host.findTestId("screentone-delete-confirm-modal")).toBeNull();
      expect(host.findTestId("screentone-share-drawer")).not.toBeNull();
      await act(async () => {
        invokeTopModalEscapeHandler();
      });
      expect(host.findTestId("screentone-share-drawer")).toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // Re-open share drawer for FileReader & blob URL checks
      await act(async () => {
        mustFind("screentone-share-toggle").click();
      });
      const fileInput = mustFind("screentone-import-file-input");

      // FileReader pre-reject > 1 MiB without instantiating FileReader / readAsText
      const countBeforeOversize = readers.length;
      await act(async () => {
        fileInput.files = [{ size: MAX_PACK_UTF8_BYTES + 1, name: "big.json" }];
        fileInput.change("");
      });
      expect(readers.length).toBe(countBeforeOversize);
      expect(host.queryAll((e) => e.getAttribute("role") === "alert")).toHaveLength(1);

      // Concurrent FileReader: 2nd file aborts 1st and late onload of 1st is ignored
      await act(async () => {
        fileInput.files = [{ size: 100, name: "first.json" }];
        fileInput.change("");
      });
      const r1 = readers[readers.length - 1];
      expect(r1.readCalled).toBe(true);
      await act(async () => {
        fileInput.files = [{ size: 120, name: "second.json" }];
        fileInput.change("");
      });
      const r2 = readers[readers.length - 1];
      expect(r1.aborted).toBe(true);
      await act(async () => {
        r1.result = "STALE";
        r1.onload?.();
      });
      expect(mustFind("screentone-import-textarea").value).not.toBe("STALE");

      // Empty error fallback produces non-empty Japanese alert
      await act(async () => {
        r2.error = {};
        r2.onerror?.();
      });
      const alertEl = host.queryAll((e) => e.getAttribute("role") === "alert");
      expect(alertEl).toHaveLength(1);
      expect(alertEl[0].textContent.trim().length).toBeGreaterThan(0);

      // Blob 3-point lifecycle: (1) NOT revoked synchronously, (2) revoked after grace timer, (3) pending revoked on unmount
      await act(async () => {
        mustFind("screentone-export-json-btn").click();
      });
      expect(revoked).toHaveLength(0);
      await act(async () => {
        vi.advanceTimersByTime(2500);
      });
      expect(revoked).toEqual(["blob:screentone-1"]);

      await act(async () => {
        mustFind("screentone-export-svg-btn").click();
      });
      expect(revoked).toEqual(["blob:screentone-1"]);

      // Switching to projectId=null disables controls and clears alerts/drawers
      await act(async () => {
        root.render(
          createElement(ScreentonePanel, {
            projectId: null,
            canvasWidth: 1000,
            canvasHeight: 500,
            defaultShareOpen: true,
            storage: mock.storage,
          }),
        );
      });
      // Unmount previous blob URL happens on component unmount; verify full unmount revokes pending URL
      await act(async () => {
        root.render(createElement("div", null));
      });
      expect(revoked).toContain("blob:screentone-2");

      // (B) Overlay drag commit + Escape / blur / lostpointercapture cancel
      const commits: Array<{ layerId: string; center: { x: number; y: number } }> = [];
      let cancels = 0;
      const overlayData = {
        ...createDefaultProjectData(),
        enabled: true,
        selectedLayerId: "sl-drag",
        layers: [createDefaultLayer("speedline", { id: "sl-drag", name: "集中線" })],
      };
      await act(async () => {
        root.render(
          createElement(ScreentoneOverlay, {
            projectId: "dom-proj-drag",
            data: overlayData,
            canvasWidth: 1000,
            canvasHeight: 500,
            onCommitCenter: (layerId, center) => commits.push({ layerId, center }),
            onCancelDrag: () => {
              cancels += 1;
            },
          }),
        );
      });
      const handle = mustFind("screentone-speedline-center-handle");

      // Escape cancels drag without committing
      await act(async () => {
        (handle.getProps().onPointerDown as (e: Record<string, unknown>) => void)({
          button: 0,
          pointerId: 1,
          currentTarget: handle,
          target: handle,
          preventDefault() {},
          stopPropagation() {},
        });
        fakeWin.dispatch("pointermove", { pointerId: 1, clientX: 700, clientY: 300 });
        invokeTopModalEscapeHandler();
      });
      expect(commits).toHaveLength(0);
      expect(cancels).toBe(1);

      // Normal release commits even if synchronous lostpointercapture fires
      await act(async () => {
        (handle.getProps().onPointerDown as (e: Record<string, unknown>) => void)({
          button: 0,
          pointerId: 2,
          currentTarget: handle,
          target: handle,
          preventDefault() {},
          stopPropagation() {},
        });
        fakeWin.dispatch("pointermove", { pointerId: 2, clientX: 800, clientY: 250 });
        (handle.getProps().onPointerUp as (e: Record<string, unknown>) => void)({
          pointerId: 2,
          currentTarget: handle,
          target: handle,
        });
      });
      expect(commits).toHaveLength(1);
      expect(commits[0].center.x).toBeCloseTo(0.8, 3);
      expect(commits[0].center.y).toBeCloseTo(0.5, 3);
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // Drag cancelled on window blur (0 additional commits)
      await act(async () => {
        (handle.getProps().onPointerDown as (e: Record<string, unknown>) => void)({
          button: 0,
          pointerId: 3,
          currentTarget: handle,
          target: handle,
          preventDefault() {},
          stopPropagation() {},
        });
        fakeWin.dispatch("pointermove", { pointerId: 3, clientX: 200, clientY: 100 });
        fakeWin.dispatch("blur", {});
      });
      expect(commits).toHaveLength(1);
      expect(cancels).toBe(2);

      // Drag cancelled on unexpected lostpointercapture without pointerup
      await act(async () => {
        (handle.getProps().onPointerDown as (e: Record<string, unknown>) => void)({
          button: 0,
          pointerId: 4,
          currentTarget: handle,
          target: handle,
          preventDefault() {},
          stopPropagation() {},
        });
        fakeWin.dispatch("pointermove", { pointerId: 4, clientX: 150, clientY: 120 });
        (handle.getProps().onLostPointerCapture as (e: Record<string, unknown>) => void)({
          pointerId: 4,
          currentTarget: handle,
          target: handle,
        });
      });
      expect(commits).toHaveLength(1);
      expect(cancels).toBe(3);
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // MEDIUM-1: rename draft resets on project switch even when both projects have identical default layer names
      await act(async () => {
        screentoneActions.resetMemoryCacheForTests();
      });
      const draftMock = createMockStorage();
      screentoneActions.addLayer("same-A", "halftone", draftMock.storage);
      screentoneActions.addLayer("same-B", "halftone", draftMock.storage);
      await act(async () => {
        root.render(
          createElement(
            StrictMode,
            null,
            createElement(ScreentonePanel, {
              projectId: "same-A",
              canvasWidth: 1000,
              canvasHeight: 500,
              defaultShareOpen: true,
              storage: draftMock.storage,
            }),
          ),
        );
      });
      await act(async () => {
        mustFind("screentone-layer-name-input").change("未確定下書きA");
      });
      expect(mustFind("screentone-layer-name-input").value).toBe("未確定下書きA");

      // Exact boundary file.size === 1_048_576 allowed + abort on project switch (A -> B)
      const draftFileInput = mustFind("screentone-import-file-input");
      await act(async () => {
        draftFileInput.files = [{ size: MAX_PACK_UTF8_BYTES, name: "exact.json" }];
        draftFileInput.change("");
      });
      const rExact = readers[readers.length - 1];
      expect(rExact.readCalled).toBe(true);

      // Switch to same-B -> draft resets AND in-flight reader aborts & ignores late onload
      await act(async () => {
        root.render(
          createElement(
            StrictMode,
            null,
            createElement(ScreentonePanel, {
              projectId: "same-B",
              canvasWidth: 1000,
              canvasHeight: 500,
              defaultShareOpen: true,
              storage: draftMock.storage,
            }),
          ),
        );
      });
      expect(rExact.aborted).toBe(true);
      await act(async () => {
        rExact.result = "LATE_SWITCH";
        rExact.onload?.();
      });
      expect(mustFind("screentone-import-textarea").value).not.toBe("LATE_SWITCH");
      expect(mustFind("screentone-layer-name-input").value).toBe("網点トーン 1");

      // Whitespace-only file triggers non-empty Japanese role="alert"
      await act(async () => {
        mustFind("screentone-import-file-input").files = [{ size: 12, name: "ws.json" }];
        mustFind("screentone-import-file-input").change("");
      });
      const rWs = readers[readers.length - 1];
      await act(async () => {
        rWs.result = "   \n  ";
        rWs.onload?.();
      });
      const wsAlert = host.queryAll((e) => e.getAttribute("role") === "alert");
      expect(wsAlert).toHaveLength(1);
      expect(wsAlert[0].textContent.trim().length).toBeGreaterThan(0);

      // Disabled transition & unmount abort active FileReader
      await act(async () => {
        mustFind("screentone-import-file-input").files = [{ size: 20, name: "dis.json" }];
        mustFind("screentone-import-file-input").change("");
      });
      const rDis = readers[readers.length - 1];
      await act(async () => {
        root.render(
          createElement(ScreentonePanel, {
            projectId: "same-B",
            canvasWidth: 1000,
            canvasHeight: 500,
            disabled: true,
            defaultShareOpen: true,
            storage: draftMock.storage,
          }),
        );
      });
      expect(rDis.aborted).toBe(true);
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // HIGH-1 UI check: corrupted storage renders single role="alert" under <StrictMode>
      const corruptUiMock = createMockStorage();
      corruptUiMock.data.set(SCREENTONE_STORAGE_KEY, "{broken");
      await act(async () => {
        screentoneActions.resetMemoryCacheForTests();
        root.render(
          createElement(
            StrictMode,
            null,
            createElement(ScreentonePanel, {
              projectId: "corrupt-ui",
              canvasWidth: 1000,
              canvasHeight: 500,
              storage: corruptUiMock.storage,
            }),
          ),
        );
      });
      expect(host.queryAll((e) => e.getAttribute("role") === "alert")).toHaveLength(1);

      // LOW-1: delete confirm modal Escape handler clears when target layer disappears via Undo
      const undoModalMock = createMockStorage();
      await act(async () => {
        screentoneActions.resetMemoryCacheForTests();
        screentoneActions.addLayer("undo-modal", "halftone", undoModalMock.storage);
        root.render(
          createElement(ScreentonePanel, {
            projectId: "undo-modal",
            canvasWidth: 1000,
            canvasHeight: 500,
            storage: undoModalMock.storage,
          }),
        );
      });
      await act(async () => {
        mustFind("screentone-layer-delete-btn").click();
      });
      expect(hasActiveModalEscapeHandler()).toBe(true);
      await act(async () => {
        screentoneActions.undo("undo-modal", undoModalMock.storage);
      });
      expect(host.findTestId("screentone-delete-confirm-modal")).toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(false);
    } finally {
      await act(async () => {
        root.unmount();
      });
      vi.useRealTimers();
      g.document = saved.document;
      g.window = saved.window;
      g.Element = saved.Element;
      g.HTMLElement = saved.HTMLElement;
      g.SVGElement = saved.SVGElement;
      g.Node = saved.Node;
      g.ShadowRoot = saved.ShadowRoot;
      g.HTMLIFrameElement = saved.HTMLIFrameElement;
      g.FileReader = saved.FileReader;
      g.IS_REACT_ACT_ENVIRONMENT = saved.IS_REACT_ACT_ENVIRONMENT;
      URL.createObjectURL = saved.createObjectURL;
      URL.revokeObjectURL = saved.revokeObjectURL;
    }

    // Static theme compliance check on TSX files (no hardcoded hex, rgba(, <10px, disabled:opacity-)
    const repoRoot = path.resolve(import.meta.dirname, "../..");
    for (const relPath of [
      "src/features/photo/ScreentoneOverlay.tsx",
      "src/features/photo/ScreentonePanel.tsx",
    ]) {
      const src = fs.readFileSync(path.join(repoRoot, relPath), "utf-8");
      expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(src).not.toContain("rgba(");
      expect(src).not.toMatch(/text-\[[0-9]px\]/);
      expect(src).not.toContain("disabled:opacity-");
    }

    // Verify PhotoInspector strictly gates <ScreentonePanel /> by frameScopes/allSectionsMode (not screentoneOpen)
    const inspectorSrc = fs.readFileSync(
      path.join(repoRoot, "src/features/inspector/PhotoInspector.tsx"),
      "utf-8",
    );
    expect(inspectorSrc).toContain(
      'const screentoneVisible = activeCategory === "frameScopes" || allSectionsMode;',
    );
    expect(inspectorSrc).toMatch(/\{screentoneVisible\s*&&\s*\(\s*<ScreentonePanel/);
  });
});
