import fs from "node:fs";
import path from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, describe, expect, it } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { MotionTrackingPanel } from "../features/tracking/MotionTrackingPanel";
import {
  PlanarCornerPinDisclosure,
  PlanarCornerPinPanel,
} from "../features/tracking/PlanarCornerPinPanel";
import {
  buildPerspectiveGridLines,
  buildScopeKey,
  CORNER_KEYS,
  type CornerPinQuad,
  computeUnitSquareToQuadHomography,
  createDefaultPlanarState,
  escapeMarkdownCell,
  evaluatePlanarStateAtTime,
  exportAfterEffectsCornerPinText,
  exportPlanarCsv,
  exportPlanarMarkdown,
  exportPlanarPackJson,
  exportPlanarSvg,
  formatMarkdownNumber,
  homographyToCssMatrix3d,
  MAX_PACK_NODES,
  MAX_PACK_UTF8_BYTES,
  MAX_PLANAR_HISTORY_STEPS,
  MAX_PLANAR_KEYFRAMES,
  MAX_STORAGE_NODES,
  MAX_STORAGE_UTF8_BYTES,
  PACK_JSON_LIMITS,
  PLANAR_BUILTIN_PRESETS,
  PLANAR_PACK_FORMAT,
  PLANAR_STORAGE_KEY,
  parsePlanarPackJson,
  projectPoint,
  STORAGE_JSON_LIMITS,
  sanitizeCsvCell,
  scanRawJsonSafety,
  scanStorageEnvelopeSafety,
  scrubLocalPathsForExport,
  unprojectPoint,
  validateQuadGeometry,
} from "../features/tracking/planarCornerPinEngine";
import {
  __resetPlanarCornerPinStoreForTests,
  getPlanarCornerPinSnapshot,
  planarCornerPinActions,
} from "../features/tracking/planarCornerPinStore";

interface MockStorageOptions {
  failWriteAfter?: number | null;
  corruptReadBack?: boolean;
  throwOnRollback?: boolean;
}

function createMockStorage(options?: MockStorageOptions) {
  const data = new Map<string, string>();
  let writes = 0;
  let removals = 0;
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
        throw new Error("rollback write failed");
      }
      writes += 1;
      if (failWriteAfter !== null && writes > failWriteAfter) {
        inRollback = true;
        throw new Error("quota exceeded");
      }
      data.set(key, String(value));
    },
    removeItem(key: string) {
      removals += 1;
      if (inRollback && throwOnRollback) {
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
    setFailWriteAfter: (n: number | null) => {
      failWriteAfter = n;
      inRollback = false;
    },
    setCorruptReadBack: (flag: boolean) => {
      corruptReadBack = flag;
      inRollback = false;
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
      const idx = this.parentNode.childNodes.indexOf(this);
      return this.parentNode.childNodes[idx + 1] ?? null;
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

    insertBefore<T extends MiniNode>(node: T, ref: MiniNode | null): T {
      if (node.parentNode) node.parentNode.removeChild(node);
      if (!ref) return this.appendChild(node);
      const idx = this.childNodes.indexOf(ref);
      if (idx < 0) return this.appendChild(node);
      node.parentNode = this;
      this.childNodes.splice(idx, 0, node);
      return node;
    }

    removeChild<T extends MiniNode>(child: T): T {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    remove() {
      this.parentNode?.removeChild(this);
    }

    contains(node: MiniNode | null): boolean {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    addEventListener(type: string, fn: (ev: Record<string, unknown>) => void, opts?: unknown) {
      const capture =
        typeof opts === "boolean" ? opts : Boolean((opts as { capture?: boolean })?.capture);
      const list = this.listeners.get(type) ?? [];
      list.push({ fn, capture });
      this.listeners.set(type, list);
    }

    removeEventListener(type: string, fn: (ev: Record<string, unknown>) => void, opts?: unknown) {
      const capture =
        typeof opts === "boolean" ? opts : Boolean((opts as { capture?: boolean })?.capture);
      const list = this.listeners.get(type) ?? [];
      const next = list.filter((l) => !(l.fn === fn && l.capture === capture));
      this.listeners.set(type, next);
    }

    dispatchEvent(ev: Record<string, unknown>): boolean {
      const type = String(ev.type);
      ev.target ??= this;
      if (typeof ev.preventDefault !== "function") {
        ev.defaultPrevented = false;
        ev.preventDefault = () => {
          ev.defaultPrevented = true;
        };
      }
      if (typeof ev.stopPropagation !== "function") {
        ev._stopped = false;
        ev.stopPropagation = () => {
          ev._stopped = true;
        };
      }

      const pathNodes: MiniNode[] = [];
      let cur: MiniNode | null = this;
      while (cur) {
        pathNodes.push(cur);
        cur = cur.parentNode;
      }
      const doc = this.ownerDocument;
      if (doc && pathNodes[pathNodes.length - 1] !== (doc as unknown as MiniNode)) {
        pathNodes.push(doc as unknown as MiniNode);
      }

      // Capture phase (root -> target)
      for (let i = pathNodes.length - 1; i >= 0; i -= 1) {
        const node = pathNodes[i];
        ev.currentTarget = node;
        for (const l of [...(node.listeners.get(type) ?? [])]) {
          if (l.capture) l.fn(ev);
        }
        if (ev._stopped) return !ev.defaultPrevented;
      }

      // Target + bubble phase (target -> root); target listeners always fire even if bubbles === false
      for (let i = 0; i < pathNodes.length; i += 1) {
        const node = pathNodes[i];
        if (i > 0 && ev.bubbles === false) break;
        ev.currentTarget = node;
        for (const l of [...(node.listeners.get(type) ?? [])]) {
          if (!l.capture) l.fn(ev);
        }
        if (ev._stopped) return !ev.defaultPrevented;
      }
      return !ev.defaultPrevented;
    }
  }

  class MiniText extends MiniNode {
    data: string;
    constructor(text: string, doc: MiniDoc | null) {
      super(3, "#text", doc);
      this.data = text;
    }
    override get textContent() {
      return this.data;
    }
    override set textContent(v: string) {
      this.data = v;
    }
    get nodeValue() {
      return this.data;
    }
    set nodeValue(v: string) {
      this.data = v;
    }
  }

  class MiniComment extends MiniNode {
    data: string;
    constructor(text: string, doc: MiniDoc | null) {
      super(8, "#comment", doc);
      this.data = text;
    }
  }

  class MiniElement extends MiniNode {
    tagName: string;
    attrs = new Map<string, string>();
    style: Record<string, string> = {};
    value = "";
    disabled = false;
    checked = false;
    selected = false;
    defaultSelected = false;
    files: File[] | null = null;
    onclickHook: (() => void) | null = null;

    get options(): MiniElement[] {
      return this.queryAll((e) => e !== this && e.tagName === "OPTION");
    }

    get selectedOptions(): MiniElement[] {
      return this.options.filter((o) => o.selected);
    }

    constructor(tag: string, doc: MiniDoc) {
      super(1, tag.toUpperCase(), doc);
      this.tagName = tag.toUpperCase();
    }

    get nodeTypeRef() {
      return this.nodeType;
    }

    setAttribute(name: string, val: string) {
      this.attrs.set(name, String(val));
      if (name === "value") this.value = String(val);
      if (name === "disabled") this.disabled = true;
    }

    setAttributeNS(_ns: string | null, name: string, val: string) {
      this.setAttribute(name, val);
    }

    getAttribute(name: string): string | null {
      return this.attrs.get(name) ?? null;
    }

    removeAttribute(name: string) {
      this.attrs.delete(name);
      if (name === "disabled") this.disabled = false;
    }

    hasAttribute(name: string): boolean {
      return this.attrs.has(name);
    }

    getBoundingClientRect() {
      return { left: 0, top: 0, right: 240, bottom: 135, width: 240, height: 135 };
    }

    setPointerCapture(_id: number) {}
    releasePointerCapture(_id: number) {}

    click() {
      if (this.disabled) return;
      this.onclickHook?.();
      this.dispatchEvent({ type: "click", bubbles: true, cancelable: true });
    }

    focus() {
      if (this.ownerDocument) this.ownerDocument.activeElement = this;
      this.dispatchEvent({ type: "focus", bubbles: false });
    }

    blur() {
      this.dispatchEvent({ type: "blur", bubbles: false });
    }

    queryAll(pred: (el: MiniElement) => boolean, acc: MiniElement[] = []): MiniElement[] {
      if (pred(this)) acc.push(this);
      for (const c of this.childNodes) {
        if (c instanceof MiniElement) c.queryAll(pred, acc);
      }
      return acc;
    }

    findByTestId(id: string): MiniElement | null {
      return this.queryAll((e) => e.getAttribute("data-testid") === id)[0] ?? null;
    }

    findAllByRole(role: string): MiniElement[] {
      return this.queryAll((e) => e.getAttribute("role") === role);
    }
  }

  class MiniDoc extends MiniNode {
    activeElement: MiniElement | null = null;
    hidden = false;
    body: MiniElement;
    documentElement: MiniElement;
    defaultView: Record<string, unknown> | null = null;

    constructor() {
      super(9, "#document", null);
      this.ownerDocument = this;
      this.documentElement = new MiniElement("html", this);
      this.body = new MiniElement("body", this);
      this.documentElement.appendChild(this.body);
      this.appendChild(this.documentElement);
    }

    createElement(tag: string) {
      return new MiniElement(tag, this);
    }
    createElementNS(_ns: string, tag: string) {
      return new MiniElement(tag, this);
    }
    createTextNode(text: string) {
      return new MiniText(text, this);
    }
    createComment(text: string) {
      return new MiniComment(text, this);
    }
  }

  const doc = new MiniDoc();
  const winListeners = new Map<string, Listener[]>();
  const win = {
    document: doc,
    addEventListener(type: string, fn: (ev: Record<string, unknown>) => void, opts?: unknown) {
      const capture =
        typeof opts === "boolean" ? opts : Boolean((opts as { capture?: boolean })?.capture);
      const list = winListeners.get(type) ?? [];
      list.push({ fn, capture });
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: Record<string, unknown>) => void, opts?: unknown) {
      const capture =
        typeof opts === "boolean" ? opts : Boolean((opts as { capture?: boolean })?.capture);
      const list = winListeners.get(type) ?? [];
      winListeners.set(
        type,
        list.filter((l) => !(l.fn === fn && l.capture === capture)),
      );
    },
    dispatchEvent(ev: Record<string, unknown>) {
      const list = [...(winListeners.get(String(ev.type)) ?? [])];
      for (const l of list) l.fn(ev);
    },
    HTMLInputElement: MiniElement,
    HTMLIFrameElement: class {},
    HTMLElement: MiniElement,
    SVGElement: MiniElement,
    Node: MiniNode,
    Element: MiniElement,
    Event: class {},
  };
  doc.defaultView = win;

  const prevGlobals = {
    document: (globalThis as Record<string, unknown>).document,
    window: (globalThis as Record<string, unknown>).window,
    HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
    HTMLInputElement: (globalThis as Record<string, unknown>).HTMLInputElement,
    SVGElement: (globalThis as Record<string, unknown>).SVGElement,
    Element: (globalThis as Record<string, unknown>).Element,
    Node: (globalThis as Record<string, unknown>).Node,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
  };

  Object.assign(globalThis, {
    document: doc,
    window: win,
    HTMLElement: MiniElement,
    HTMLInputElement: MiniElement,
    SVGElement: MiniElement,
    Element: MiniElement,
    Node: MiniNode,
    IS_REACT_ACT_ENVIRONMENT: true,
  });

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  let root: Root | null = createRoot(container as unknown as HTMLElement);

  const setInputValue = async (el: MiniElement, value: string) => {
    const propsKey = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
    const props = propsKey
      ? (el as unknown as Record<string, { onChange?: (ev: Record<string, unknown>) => void }>)[
          propsKey
        ]
      : undefined;
    el.value = value;
    await act(async () => {
      if (props?.onChange) {
        props.onChange({
          target: el,
          currentTarget: el,
          preventDefault: () => {},
          stopPropagation: () => {},
        });
      } else {
        el.dispatchEvent({ type: "input", bubbles: true });
        el.dispatchEvent({ type: "change", bubbles: true });
      }
    });
  };

  const dispatchReactEvent = async (
    el: MiniElement,
    propName: "onKeyDown" | "onChange" | "onClick",
    ev: Record<string, unknown>,
  ) => {
    const propsKey = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
    const props = propsKey
      ? (
          el as unknown as Record<
            string,
            Record<string, ((e: Record<string, unknown>) => void) | undefined>
          >
        )[propsKey]
      : undefined;
    ev.target ??= el;
    ev.currentTarget ??= el;
    ev.defaultPrevented = false;
    ev.preventDefault ??= () => {
      ev.defaultPrevented = true;
    };
    ev.stopPropagation ??= () => {};
    ev.nativeEvent ??= ev;
    await act(async () => {
      props?.[propName]?.(ev);
    });
  };

  return {
    doc,
    win,
    container,
    setInputValue,
    dispatchReactEvent,
    render: async (node: ReturnType<typeof createElement>, strict = true) => {
      await act(async () => {
        root?.render(strict ? createElement(StrictMode, null, node) : node);
      });
    },
    unmount: async () => {
      await act(async () => {
        root?.unmount();
      });
      root = null;
      container.remove();
      Object.assign(globalThis, prevGlobals);
    },
  };
}

describe("Issue #1281: プラナー 4 点コーナートラッキング＆スクリーン／看板差し替え合成スタジオ", () => {
  beforeEach(() => {
    __resetPlanarCornerPinStoreForTests();
  });

  it("シナリオ 1: 4隅ジオメトリの固定評価順と厳密ホモグラフィ・逆変換・CSS matrix3d・遠近グリッド", () => {
    // 1. Fixed priority order of geometry validation errors
    const nonFinite: CornerPinQuad = {
      tl: { x: Number.NaN, y: 0.1 },
      tr: { x: 0.9, y: 0.1 },
      br: { x: 0.9, y: 0.9 },
      bl: { x: 0.1, y: 0.9 },
    };
    expect(validateQuadGeometry(nonFinite).kind).toBe("non_finite");

    const outOfRange: CornerPinQuad = {
      tl: { x: -0.05, y: 0.1 },
      tr: { x: 0.9, y: 0.1 },
      br: { x: 0.9, y: 0.9 },
      bl: { x: 0.1, y: 0.9 },
    };
    expect(validateQuadGeometry(outOfRange).kind).toBe("out_of_range");

    // Bow-tie (self-intersecting) with small/zero area must report self_intersecting, NOT area_too_small
    const bowTie: CornerPinQuad = {
      tl: { x: 0.2, y: 0.2 },
      tr: { x: 0.8, y: 0.8 },
      br: { x: 0.8, y: 0.2 },
      bl: { x: 0.2, y: 0.8 },
    };
    expect(validateQuadGeometry(bowTie).kind).toBe("self_intersecting");
    expect(computeUnitSquareToQuadHomography(bowTie)).toBeNull();

    // 3-point collinear
    const collinear: CornerPinQuad = {
      tl: { x: 0.1, y: 0.1 },
      tr: { x: 0.5, y: 0.1 },
      br: { x: 0.9, y: 0.1 },
      bl: { x: 0.5, y: 0.8 },
    };
    expect(validateQuadGeometry(collinear).kind).toBe("collinear");

    // Duplicate vertex
    const dupVertex: CornerPinQuad = {
      tl: { x: 0.2, y: 0.2 },
      tr: { x: 0.2, y: 0.2 },
      br: { x: 0.8, y: 0.8 },
      bl: { x: 0.2, y: 0.8 },
    };
    expect(validateQuadGeometry(dupVertex).kind).toBe("collinear");

    // Inverted winding (CCW in screen coordinates)
    const inverted: CornerPinQuad = {
      tl: { x: 0.2, y: 0.2 },
      tr: { x: 0.2, y: 0.8 },
      br: { x: 0.8, y: 0.8 },
      bl: { x: 0.8, y: 0.2 },
    };
    expect(validateQuadGeometry(inverted).kind).toBe("inverted_winding");

    // Concave quad
    const concave: CornerPinQuad = {
      tl: { x: 0.1, y: 0.1 },
      tr: { x: 0.9, y: 0.1 },
      br: { x: 0.4, y: 0.4 },
      bl: { x: 0.1, y: 0.9 },
    };
    expect(validateQuadGeometry(concave).kind).toBe("concave");

    // Area too small (valid convex CW tiny square)
    const tiny: CornerPinQuad = {
      tl: { x: 0.48, y: 0.48 },
      tr: { x: 0.51, y: 0.48 },
      br: { x: 0.51, y: 0.51 },
      bl: { x: 0.48, y: 0.51 },
    };
    expect(validateQuadGeometry(tiny).kind).toBe("area_too_small");

    // 2. All 5 built-in presets produce distinct valid quads & exact round-trip homographies
    const seenSigs = new Set<string>();
    const testPoints: readonly [number, number][] = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0.5, 0.5],
      [0.25, 0.75],
      [0.8, 0.2],
    ];
    for (const preset of PLANAR_BUILTIN_PRESETS) {
      seenSigs.add(JSON.stringify(preset.quad));
      expect(validateQuadGeometry(preset.quad).valid).toBe(true);
      const hom = computeUnitSquareToQuadHomography(preset.quad);
      expect(hom).not.toBeNull();
      if (!hom) continue;

      for (const [u, v] of testPoints) {
        const fwd = projectPoint(hom.h, u, v);
        expect(fwd).not.toBeNull();
        if (!fwd) continue;
        const back = unprojectPoint(hom.inverseH, fwd.x, fwd.y);
        expect(back).not.toBeNull();
        if (!back) continue;
        expect(Math.abs(back.x - u)).toBeLessThan(1e-5);
        expect(Math.abs(back.y - v)).toBeLessThan(1e-5);
      }

      const matrix = homographyToCssMatrix3d(hom.h, 1920, 1080);
      expect(matrix).toMatch(
        /^matrix3d\((?:-?\d+(?:\.\d+)?(?:e[+-]?\d+)?,\s*){15}-?\d+(?:\.\d+)?(?:e[+-]?\d+)?\)$/,
      );
      expect(homographyToCssMatrix3d(hom.h, 0, 1080)).toBeNull();
      expect(homographyToCssMatrix3d(hom.h, Number.NaN, 1080)).toBeNull();

      const lines = buildPerspectiveGridLines(hom.h, 4);
      expect(lines).toHaveLength(10); // 5 horizontal + 5 vertical
      const clampedLines = buildPerspectiveGridLines(hom.h, 999);
      expect(clampedLines).toHaveLength(26); // clamped to 12 => 13 + 13
    }
    expect(seenSigs.size).toBe(5);
  });

  it("シナリオ 2: 複数時刻キーフレーム（最大64点）・同一時刻 Hold/非Hold 解決・seq保持・最終1点削除＆短縮拒否", () => {
    const store = createMockStorage();
    const actions = planarCornerPinActions(store.storage);
    const scope = buildScopeKey("proj::a", "clip::1");

    const qA = PLANAR_BUILTIN_PRESETS[0].quad;
    const qB = PLANAR_BUILTIN_PRESETS[1].quad;
    const qC = PLANAR_BUILTIN_PRESETS[2].quad;

    // Cannot delete the final remaining keyframe
    expect(actions.deleteKeyframe(scope, "kf-0").ok).toBe(false);

    // Same-timestamp group: Hold BEFORE non-Hold => non-Hold wins (interpolates forward)
    expect(
      actions.addKeyframe(scope, { id: "kf-h1", timeMs: 2000, quad: qA, easing: "hold" }).ok,
    ).toBe(true);
    expect(
      actions.addKeyframe(scope, { id: "kf-l1", timeMs: 2000, quad: qB, easing: "linear" }).ok,
    ).toBe(true);
    expect(
      actions.addKeyframe(scope, { id: "kf-end", timeMs: 4000, quad: qC, easing: "linear" }).ok,
    ).toBe(true);

    // Duplicate ID rejected
    expect(actions.addKeyframe(scope, { id: "kf-l1", timeMs: 2500, quad: qA }).ok).toBe(false);

    // Cannot shrink duration below max existing keyframe timeMs (4000)
    expect(actions.setDurationMs(scope, 3000).ok).toBe(false);

    const snap1 = getPlanarCornerPinSnapshot(scope, store.storage);
    const midLinear = evaluatePlanarStateAtTime(snap1.state, 3000);
    expect(midLinear.held).toBe(false);
    expect(midLinear.prevKeyframeId).toBe("kf-l1");
    expect(midLinear.quad.tl.x).toBeCloseTo((qB.tl.x + qC.tl.x) / 2, 5);

    // Updating kf-h1 in-place keeps its seq < kf-l1.seq (does NOT flip tie-break!)
    expect(actions.updateKeyframe(scope, "kf-h1", { easing: "ease_in" }).ok).toBe(true);
    const snap2 = getPlanarCornerPinSnapshot(scope, store.storage);
    expect(evaluatePlanarStateAtTime(snap2.state, 3000).prevKeyframeId).toBe("kf-l1");

    // Flipping kf-l1 to hold makes it hold qB strictly until 4000ms
    expect(actions.updateKeyframe(scope, "kf-l1", { easing: "hold" }).ok).toBe(true);
    const snap3 = getPlanarCornerPinSnapshot(scope, store.storage);
    const heldAt3500 = evaluatePlanarStateAtTime(snap3.state, 3500);
    expect(heldAt3500.held).toBe(true);
    expect(heldAt3500.quad.tl.x).toBeCloseTo(qB.tl.x, 6);
    const at4000 = evaluatePlanarStateAtTime(snap3.state, 4000);
    expect(at4000.quad.tl.x).toBeCloseTo(qC.tl.x, 6);

    // Non-finite query time safely resolves to first frame
    const nanFrame = evaluatePlanarStateAtTime(snap3.state, Number.NaN);
    expect(Number.isFinite(nanFrame.quad.tl.x)).toBe(true);
    expect(nanFrame.timeMs).toBe(0);

    // Fill up to exactly 64 keyframes and verify 65th is rejected
    const curCount = getPlanarCornerPinSnapshot(scope, store.storage).state.keyframes.length;
    for (let i = curCount; i < MAX_PLANAR_KEYFRAMES; i += 1) {
      expect(actions.addKeyframe(scope, { timeMs: 10 + i, quad: qA, easing: "linear" }).ok).toBe(
        true,
      );
    }
    expect(actions.addKeyframe(scope, { timeMs: 500, quad: qA }).ok).toBe(false);
  });

  it("シナリオ 3: JSON 厳格検証（1 MiB/ノード/深さ16 off-by-one/重複復号キー/孤立サロゲート/汚染キー）と上限分離", () => {
    const base = createDefaultPlanarState();
    const validJson = exportPlanarPackJson(base);
    expect(parsePlanarPackJson(validJson).ok).toBe(true);

    // Exact 1 MiB boundary vs 1 MiB + 1
    const baseCompact = JSON.stringify({ format: PLANAR_PACK_FORMAT, version: 1, pad: "" });
    const exactPad = MAX_PACK_UTF8_BYTES - baseCompact.length;
    const exactJson = JSON.stringify({
      format: PLANAR_PACK_FORMAT,
      version: 1,
      pad: "a".repeat(exactPad),
    });
    expect(scanRawJsonSafety(exactJson, PACK_JSON_LIMITS).ok).toBe(true);
    expect(scanRawJsonSafety(`${exactJson} `, PACK_JSON_LIMITS).ok).toBe(false);

    // Depth 16 allowed, depth 17 rejected (no off-by-one!)
    const nestObj = (d: number): string => (d <= 1 ? "{}" : `{"a":${nestObj(d - 1)}}`);
    expect(scanRawJsonSafety(nestObj(16), PACK_JSON_LIMITS).ok).toBe(true);
    expect(scanRawJsonSafety(nestObj(17), PACK_JSON_LIMITS).ok).toBe(false);

    // Pack node count 10,000 allowed / 10,001 rejected (root obj + array + N-2 items)
    const packExactNodes = `{"a":[${Array.from({ length: MAX_PACK_NODES - 2 }, () => "0").join(",")}]}`;
    const packOverNodes = `{"a":[${Array.from({ length: MAX_PACK_NODES - 1 }, () => "0").join(",")}]}`;
    expect(scanRawJsonSafety(packExactNodes, PACK_JSON_LIMITS).ok).toBe(true);
    expect(scanRawJsonSafety(packOverNodes, PACK_JSON_LIMITS).ok).toBe(false);

    // B1 regression: truncated envelope with trailing comma or unclosed scopes must fail
    expect(scanStorageEnvelopeSafety('{"version":1,"scopes":{},', STORAGE_JSON_LIMITS).ok).toBe(
      false,
    );
    expect(scanStorageEnvelopeSafety('{"version":1,"scopes":{"a":{}', STORAGE_JSON_LIMITS).ok).toBe(
      false,
    );
    expect(
      scanStorageEnvelopeSafety('{"version":1,"scopes":{"a":{},', STORAGE_JSON_LIMITS).ok,
    ).toBe(false);

    // Storage envelope depth 16 allowed / 17 rejected
    const envDepth = (d: number): string => `{"version":1,"scopes":{"a":${nestObj(d - 2)}}}`;
    expect(scanStorageEnvelopeSafety(envDepth(16), STORAGE_JSON_LIMITS).ok).toBe(true);
    expect(scanStorageEnvelopeSafety(envDepth(17), STORAGE_JSON_LIMITS).ok).toBe(false);

    // Storage envelope exact 4 MiB boundary vs 4 MiB + 1
    const envBase = JSON.stringify({ version: 1, scopes: { a: { pad: "" } } });
    const envPad = MAX_STORAGE_UTF8_BYTES - envBase.length;
    const envExact = JSON.stringify({ version: 1, scopes: { a: { pad: "x".repeat(envPad) } } });
    expect(scanStorageEnvelopeSafety(envExact, STORAGE_JSON_LIMITS).ok).toBe(true);
    expect(scanStorageEnvelopeSafety(`${envExact} `, STORAGE_JSON_LIMITS).ok).toBe(false);

    // Storage envelope node count 100,000 allowed / 100,001 rejected
    // Nodes: root(1) + version(1) + scopes(1) + arr(1) + items
    const stExactNodes = `{"version":1,"scopes":{"a":[${Array.from({ length: MAX_STORAGE_NODES - 4 }, () => "0").join(",")}]}}`;
    const stOverNodes = `{"version":1,"scopes":{"a":[${Array.from({ length: MAX_STORAGE_NODES - 3 }, () => "0").join(",")}]}}`;
    expect(scanStorageEnvelopeSafety(stExactNodes, STORAGE_JSON_LIMITS).ok).toBe(true);
    expect(scanStorageEnvelopeSafety(stOverNodes, STORAGE_JSON_LIMITS).ok).toBe(false);

    // Trailing garbage, prototype pollution, external __quarantined, duplicate decoded key, control char, surrogates, overflow
    expect(scanRawJsonSafety('{"a":1} junk', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanRawJsonSafety('{"__proto__":{}}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanRawJsonSafety('{"__quarantined":true}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanRawJsonSafety('{"A":1,"\\u0041":2}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanRawJsonSafety('{"a":"hi\\u0007"}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanRawJsonSafety('{"a":"\\u007f"}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanRawJsonSafety('{"a":"\\uD800"}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanRawJsonSafety(`{"a":"${String.fromCharCode(0xd800)}"}`, PACK_JSON_LIMITS).ok).toBe(
      false,
    );
    expect(scanRawJsonSafety('{"a":1e309}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanRawJsonSafety('{"a":[1,2,]}', PACK_JSON_LIMITS).ok).toBe(false);

    // Aggregate storage envelope limit is strictly separated (4 MiB > 1 MiB)
    const bigCleanPayload = JSON.stringify({
      version: 1,
      scopes: {
        a: { note: "x".repeat(1_200_000) },
      },
    });
    expect(scanRawJsonSafety(bigCleanPayload, PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanStorageEnvelopeSafety(bigCleanPayload, STORAGE_JSON_LIMITS).ok).toBe(true);
  });

  it("シナリオ 4: 5形式書き出し（AE Corner Pin / CSV 単一BOM・数式・パス防御 / Markdown / SVG HEX・XMLエスケープ）", () => {
    const state = {
      ...createDefaultPlanarState(),
      settings: {
        ...createDefaultPlanarState().settings,
        surfaceLabel: '=SUM(1,2) <script> & "x" End of Keyframe Data',
      },
    };

    const ae = exportAfterEffectsCornerPinText(state);
    expect(ae).toContain("Adobe After Effects 8.0 Keyframe Data");
    expect(ae).toContain("Effects\tCorner Pin\tUpper Left");
    expect(ae).toContain("Effects\tCorner Pin\tLower Right");
    expect(ae).toContain("[REDACTED_MARKER]");
    expect(ae.trimEnd().endsWith("End of Keyframe Data")).toBe(true);

    // CSV: single BOM, formula injection neutralized past whitespace/NBSP/fullwidth/ZWSP/BOM, local path scrubbed without eating "v1.0" or "1/2"
    const csv = exportPlanarCsv(state);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1).includes("\uFEFF")).toBe(false);
    expect(sanitizeCsvCell("\u00A0\u3000\u200B\uFEFF=CMD()")).toBe(
      `"'\u00A0\u3000\u200B\uFEFF=CMD()"`,
    );
    // B2 regression: leading \t and \r (with or without leading NBSP) must be neutralized
    expect(sanitizeCsvCell("\tfoo")).toBe(`"'\tfoo"`);
    expect(sanitizeCsvCell("\rfoo")).toBe(`"'\rfoo"`);
    expect(sanitizeCsvCell("\u00A0\tfoo")).toBe(`"'\u00A0\tfoo"`);
    expect(sanitizeCsvCell("-12.5")).toBe('"-12.5"');
    // N1 regression: local paths scrubbed BEFORE Markdown escaping
    expect(escapeMarkdownCell("\\\\srv\\share\\a.png")).toBe("\\[local-path\\]");
    expect(scrubLocalPathsForExport("file:///Users/alice/secret.png v1.0 1/2")).toBe(
      "[local-path] v1.0 1/2",
    );
    expect(scrubLocalPathsForExport("\\\\srv\\share\\a.png /home/bob/b.png /tmp/c.txt")).toBe(
      "[local-path] [local-path] [local-path]",
    );

    // Markdown: single-pass escape & non-finite "—"
    const md = exportPlanarMarkdown(state, 0);
    expect(md).toContain("\\<script\\>");
    expect(md).not.toContain("NaN");
    expect(formatMarkdownNumber(Number.NaN)).toBe("—");
    expect(formatMarkdownNumber(Number.POSITIVE_INFINITY)).toBe("—");

    // SVG: deterministic HEX resolution (no var(), full XML escape, no invalid control chars)
    const svg = exportPlanarSvg(state, 0);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).not.toContain("var(");
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).toContain("&amp;");
    expect(svg).toContain("&quot;x&quot;");

    // B3 regression: exportPlanarSvg with non-finite coordinates never emits NaN
    const nanState = {
      ...state,
      keyframes: [
        {
          ...state.keyframes[0],
          quad: {
            tl: { x: Number.NaN, y: 0.1 },
            tr: { x: Number.POSITIVE_INFINITY, y: 0.1 },
            br: { x: 0.8, y: Number.NaN },
            bl: { x: 0.2, y: 0.8 },
          },
        },
      ],
    };
    const nanSvg = exportPlanarSvg(nanState, 0);
    expect(nanSvg).not.toContain("NaN");
    expect(nanSvg).not.toContain("Infinity");
  });

  it("シナリオ 5: スコープ分離（::衝突ゼロ）・未ハイドレート保護・__quarantined隔離保持・globalCorrupted保護・4状態ロールバック・50段Undo", () => {
    const store = createMockStorage();
    const actions = planarCornerPinActions(store.storage);

    const k1 = buildScopeKey("a::b", "c");
    const k2 = buildScopeKey("a", "b::c");
    expect(k1).not.toBe(k2);

    // Pre-seed storage with k1 valid + k2 corrupted scope schema
    const validState = createDefaultPlanarState();
    store.storage.setItem(
      PLANAR_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        scopes: {
          [k1]: validState,
          [k2]: { version: 1, broken: true },
        },
      }),
    );

    // Repeated non-destructive reads keep loadCorrupted true for k2 and clean for k1
    expect(getPlanarCornerPinSnapshot(k2, store.storage).loadCorrupted).toBe(true);
    expect(getPlanarCornerPinSnapshot(k2, store.storage).loadCorrupted).toBe(true);
    expect(getPlanarCornerPinSnapshot(k1, store.storage).loadCorrupted).toBe(false);

    // Mutating k1 MUST preserve k2's quarantine marker without polluting k1
    expect(actions.applyPreset(k1, "billboard").ok).toBe(true);
    const saved = JSON.parse(store.storage.getItem(PLANAR_STORAGE_KEY) ?? "{}") as {
      scopes: Record<string, unknown>;
    };
    expect(saved.scopes[k2]).toEqual({ __quarantined: true });
    expect(getPlanarCornerPinSnapshot(k2, store.storage).loadCorrupted).toBe(true);

    // N2 regression: saving default-equivalent "smartphone" preset onto quarantined k2 MUST clear quarantine
    expect(actions.applyPreset(k2, "smartphone").ok).toBe(true);
    expect(getPlanarCornerPinSnapshot(k2, store.storage).loadCorrupted).toBe(false);
    const savedAfterHeal = JSON.parse(store.storage.getItem(PLANAR_STORAGE_KEY) ?? "{}") as {
      scopes: Record<string, unknown>;
    };
    expect(savedAfterHeal.scopes[k2]).not.toEqual({ __quarantined: true });

    // Unhydrated SSR safety (null storage)
    __resetPlanarCornerPinStoreForTests();
    const ssrSnap = getPlanarCornerPinSnapshot("ssr", null);
    expect(ssrSnap.loadCorrupted).toBe(false);

    // Global corrupted envelope refuses silent overwrite
    __resetPlanarCornerPinStoreForTests();
    const badStore = createMockStorage();
    badStore.storage.setItem(PLANAR_STORAGE_KEY, "{not-valid-json");
    const badActions = planarCornerPinActions(badStore.storage);
    expect(getPlanarCornerPinSnapshot("p1", badStore.storage).globalCorrupted).toBe(true);
    expect(badActions.applyPreset("p1", "laptop").ok).toBe(false);
    expect(badStore.storage.getItem(PLANAR_STORAGE_KEY)).toBe("{not-valid-json");

    // 4-state rollback on quota failure AND readback mismatch
    __resetPlanarCornerPinStoreForTests();
    const rbStore = createMockStorage();
    const rbActions = planarCornerPinActions(rbStore.storage);
    expect(rbActions.applyPreset("s1", "poster").ok).toBe(true);
    const beforeFailRaw = rbStore.storage.getItem(PLANAR_STORAGE_KEY);
    rbStore.setFailWriteAfter(rbStore.getWrites());
    expect(rbActions.applyPreset("s1", "book_cover").ok).toBe(false);
    expect(rbStore.storage.getItem(PLANAR_STORAGE_KEY)).toBe(beforeFailRaw);
    expect(getPlanarCornerPinSnapshot("s1", rbStore.storage).state.activePresetId).toBe("poster");

    rbStore.setFailWriteAfter(null);
    rbStore.setCorruptReadBack(true);
    expect(rbActions.applyPreset("s1", "smartphone").ok).toBe(false);
    rbStore.setCorruptReadBack(false);
    expect(getPlanarCornerPinSnapshot("s1", rbStore.storage).state.activePresetId).toBe("poster");

    // 50-step Undo/Redo cap
    __resetPlanarCornerPinStoreForTests();
    const hStore = createMockStorage();
    const hActions = planarCornerPinActions(hStore.storage);
    for (let i = 1; i <= 55; i += 1) {
      expect(hActions.updateSettings("hist", { featherPx: (i % 32) + 0.5 }, true).ok).toBe(true);
    }
    expect(getPlanarCornerPinSnapshot("hist", hStore.storage).undoStack.length).toBe(
      MAX_PLANAR_HISTORY_STEPS,
    );
    expect(hActions.undo("hist").ok).toBe(true);
    expect(getPlanarCornerPinSnapshot("hist", hStore.storage).redoStack.length).toBe(1);
    expect(hActions.redo("hist").ok).toBe(true);
  });

  it("シナリオ 6: 実 DOM + React 19 StrictMode（テーマ禁止トークンゼロ・単一alert・LIFO Escape・rAF・FileReader・Blob回収・IME）", async () => {
    // 1. Static prohibited token audit on PlanarCornerPinPanel.tsx
    const repoRoot = path.resolve(__dirname, "../..");
    const panelSrc = fs.readFileSync(
      path.join(repoRoot, "src/features/tracking/PlanarCornerPinPanel.tsx"),
      "utf8",
    );
    expect(panelSrc).not.toMatch(/text-\[[0-9](\.[0-9]+)?px\]/);
    expect(panelSrc).not.toContain("text-white");
    expect(panelSrc).not.toContain("rgba(");
    expect(panelSrc).not.toContain("#111317");
    expect(panelSrc).not.toContain("#14161a");
    expect(panelSrc).not.toContain("#1b1e24");
    expect(panelSrc).not.toContain("#f08c5a");
    expect(panelSrc).not.toContain("#5eb3f6");
    expect(panelSrc).not.toContain("meter-well-bg");
    expect(panelSrc).not.toContain("text-[var(--text-muted)]");
    expect(panelSrc).not.toContain("opacity-50");
    expect(panelSrc).not.toContain("opacity-80");
    expect(panelSrc).not.toContain("maxLength");
    expect(panelSrc).not.toMatch(/(?<!enabled:)hover:brightness-\d+/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);

    // 2. Real DOM harness with StrictMode
    const harness = createFakeDomHarness();
    const store = createMockStorage();

    // Stub rAF / cAF
    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCaf = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    };
    globalThis.cancelAnimationFrame = (id: number) => {
      rafQueue.delete(id);
    };

    // Stub URL create/revoke + FileReader
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = () => {
      const u = `blob:planar-test-${createdUrls.length + 1}`;
      createdUrls.push(u);
      return u;
    };
    URL.revokeObjectURL = (u: string) => {
      revokedUrls.push(u);
    };

    const abortedReaders: number[] = [];
    const activeReaders: FakeReader[] = [];
    class FakeReader {
      result: string | ArrayBuffer | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      aborted = false;
      id = activeReaders.length + 1;
      readAsText(_file: Blob) {
        activeReaders.push(this);
      }
      abort() {
        this.aborted = true;
        abortedReaders.push(this.id);
      }
    }
    const prevFileReader = (globalThis as Record<string, unknown>).FileReader;
    (globalThis as Record<string, unknown>).FileReader = FakeReader;

    try {
      // Mount full MotionTrackingPanel to confirm disclosure starts collapsed & doesn't break existing tabs
      await harness.render(
        createElement(MotionTrackingPanel, { tab: "tracking", projectId: "p1", clipId: "c1" }),
      );
      expect(harness.container.findByTestId("planar-corner-pin-disclosure")).not.toBeNull();
      expect(harness.container.findByTestId("planar-corner-pin-panel")).toBeNull();

      // Mount PlanarCornerPinDisclosure, expand it, verify StrictMode clean rendering
      await harness.render(
        createElement(PlanarCornerPinDisclosure, {
          projectId: "p1",
          clipId: "c1",
          storageOverride: store.storage,
        }),
        true,
      );
      const toggleBtn = harness.container.findByTestId("planar-corner-pin-toggle");
      expect(toggleBtn).not.toBeNull();
      await act(async () => {
        toggleBtn?.click();
      });
      const panel = harness.container.findByTestId("planar-corner-pin-panel");
      expect(panel).not.toBeNull();

      // Preset application & Undo
      const bbBtn = harness.container.findByTestId("planar-preset-billboard");
      await act(async () => {
        bbBtn?.click();
      });
      expect(harness.container.findByTestId("planar-matrix3d-output")?.textContent).toContain(
        "matrix3d(",
      );

      // Temporary empty numeric input keeps valid state & shows single role="alert" + aria-invalid
      const tlxInput = harness.container.findByTestId("planar-coord-tl-x");
      expect(tlxInput).not.toBeNull();
      if (tlxInput) {
        await harness.setInputValue(tlxInput, "");
        expect(tlxInput.getAttribute("aria-invalid")).toBe("true");
        expect(harness.container.findAllByRole("alert").length).toBe(1);
        // Escape reverts draft cleanly without leaking modal handlers
        await harness.dispatchReactEvent(tlxInput, "onKeyDown", { key: "Escape" });
        expect(tlxInput.getAttribute("aria-invalid")).toBeNull();
      }

      // rAF playback & visibilitychange auto-stop
      const playBtn = harness.container.findByTestId("planar-play-toggle");
      await act(async () => {
        playBtn?.click();
      });
      expect(rafQueue.size).toBeGreaterThan(0);
      await act(async () => {
        harness.doc.hidden = true;
        harness.doc.dispatchEvent({ type: "visibilitychange", bubbles: false });
      });
      expect(rafQueue.size).toBe(0);
      harness.doc.hidden = false;

      // Export triggers blob download & revokes even if anchor.click throws
      const origCreate = harness.doc.createElement.bind(harness.doc);
      harness.doc.createElement = (tag: string) => {
        const el = origCreate(tag);
        if (tag === "a") {
          el.click = () => {
            throw new Error("download blocked");
          };
        }
        return el;
      };
      const exportJsonBtn = harness.container.findByTestId("planar-export-json");
      await act(async () => {
        exportJsonBtn?.click();
      });
      expect(createdUrls.length).toBe(1);
      expect(revokedUrls).toEqual(createdUrls);
      expect(harness.container.findAllByRole("alert").length).toBe(1);
      harness.doc.createElement = origCreate;

      // FileReader: 1,048,577 rejected, 0 rejected, concurrent abort & stale ignore, confirm modal Cancel & Confirm
      const fileInput = harness.container.findByTestId("planar-import-file-input");
      expect(fileInput).not.toBeNull();
      if (fileInput) {
        fileInput.files = [{ name: "huge.json", size: MAX_PACK_UTF8_BYTES + 1 } as File];
        await harness.dispatchReactEvent(fileInput, "onChange", {});
        expect(activeReaders.length).toBe(0);
        expect(harness.container.findAllByRole("alert").length).toBe(1);

        // Empty file rejected without spawning FileReader
        fileInput.files = [{ name: "empty.json", size: 0 } as File];
        await harness.dispatchReactEvent(fileInput, "onChange", {});
        expect(activeReaders.length).toBe(0);
        expect(harness.container.findAllByRole("alert").length).toBe(1);

        // Two overlapping valid reads -> first is aborted and stale onload ignored
        const validPack = exportPlanarPackJson({
          ...createDefaultPlanarState(),
          activePresetId: "poster",
        });
        fileInput.files = [{ name: "first.json", size: 120 } as File];
        await harness.dispatchReactEvent(fileInput, "onChange", {});
        fileInput.files = [{ name: "second.json", size: 120 } as File];
        await harness.dispatchReactEvent(fileInput, "onChange", {});
        expect(abortedReaders.length).toBe(1);
        const r1 = activeReaders[0];
        const r2 = activeReaders[1];
        r1.result = validPack;
        await act(async () => {
          r1.onload?.();
        });
        expect(harness.container.findByTestId("planar-import-confirm-modal")).toBeNull();

        r2.result = validPack;
        await act(async () => {
          r2.onload?.();
        });
        expect(harness.container.findByTestId("planar-import-confirm-modal")).not.toBeNull();
        expect(hasActiveModalEscapeHandler()).toBe(true);

        // Escape closes confirm modal cleanly (no leak)
        await act(async () => {
          expect(invokeTopModalEscapeHandler()).toBe(true);
        });
        expect(harness.container.findByTestId("planar-import-confirm-modal")).toBeNull();
        expect(hasActiveModalEscapeHandler()).toBe(false);
        expect(
          getPlanarCornerPinSnapshot(buildScopeKey("p1", "c1"), store.storage).state.activePresetId,
        ).toBe("billboard");

        // Confirm applies imported state
        fileInput.files = [{ name: "second.json", size: 120 } as File];
        await harness.dispatchReactEvent(fileInput, "onChange", {});
        const r3 = activeReaders[2];
        r3.result = validPack;
        await act(async () => {
          r3.onload?.();
        });
        const confirmBtn = harness.container.findByTestId("planar-import-confirm");
        await act(async () => {
          confirmBtn?.click();
        });
        expect(
          getPlanarCornerPinSnapshot(buildScopeKey("p1", "c1"), store.storage).state.activePresetId,
        ).toBe("poster");

        // Exact 1,048,576 byte file IS permitted to start reading, and onerror exits cleanly
        fileInput.files = [{ name: "exact.json", size: MAX_PACK_UTF8_BYTES } as File];
        await harness.dispatchReactEvent(fileInput, "onChange", {});
        expect(activeReaders.length).toBe(4);
        await act(async () => {
          activeReaders[3].onerror?.();
        });
        expect(harness.container.findAllByRole("alert").length).toBe(1);

        // Confirm modal auto-closes when scope switches
        fileInput.files = [{ name: "switch.json", size: 120 } as File];
        await harness.dispatchReactEvent(fileInput, "onChange", {});
        activeReaders[4].result = validPack;
        await act(async () => {
          activeReaders[4].onload?.();
        });
        expect(harness.container.findByTestId("planar-import-confirm-modal")).not.toBeNull();
        await harness.render(
          createElement(PlanarCornerPinPanel, {
            projectId: "p2",
            clipId: "c2",
            storageOverride: store.storage,
          }),
          true,
        );
        expect(harness.container.findByTestId("planar-import-confirm-modal")).toBeNull();
        expect(hasActiveModalEscapeHandler()).toBe(false);
      }

      // Keyboard safety: Ctrl+S / Alt+1 / IME / repeat must not be blocked on button
      const addBtn = harness.container.findByTestId("planar-kf-add");
      expect(addBtn).not.toBeNull();
      if (addBtn) {
        const ctrlEv: Record<string, unknown> = { key: "s", ctrlKey: true };
        await harness.dispatchReactEvent(addBtn, "onKeyDown", ctrlEv);
        expect(ctrlEv.defaultPrevented).toBe(false);
        const altEv: Record<string, unknown> = { key: "1", altKey: true };
        await harness.dispatchReactEvent(addBtn, "onKeyDown", altEv);
        expect(altEv.defaultPrevented).toBe(false);
      }

      // Collapse disclosure -> unmounts panel, zero Escape/rAF leak
      // Re-mount disclosure to test collapse cleanup directly
      await harness.render(
        createElement(PlanarCornerPinDisclosure, {
          projectId: "p1",
          clipId: "c1",
          storageOverride: store.storage,
        }),
        true,
      );
      expect(hasActiveModalEscapeHandler()).toBe(false);
      expect(rafQueue.size).toBe(0);

      // Corrupted scope renders single role="alert" under StrictMode
      const corruptStore = createMockStorage();
      corruptStore.storage.setItem(PLANAR_STORAGE_KEY, "{broken");
      await harness.render(
        createElement(PlanarCornerPinPanel, {
          projectId: "px",
          clipId: "cx",
          storageOverride: corruptStore.storage,
        }),
        true,
      );
      expect(harness.container.findAllByRole("alert").length).toBe(1);
    } finally {
      await harness.unmount();
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCaf;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      (globalThis as Record<string, unknown>).FileReader = prevFileReader;
    }
    expect(CORNER_KEYS).toHaveLength(4);
  });

  it("シナリオ 7: B4 深掘り DOM 検証（ドラッグ確定/中断・親ドロワーEscape非二重閉鎖・rAF実フレーム・FileReader/Blob全異常・IME）", async () => {
    const harness = createFakeDomHarness();
    const store = createMockStorage();

    // Stub rAF / cAF
    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCaf = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    };
    globalThis.cancelAnimationFrame = (id: number) => {
      rafQueue.delete(id);
    };

    const runNextRaf = async (ts: number) => {
      const entry = rafQueue.entries().next();
      if (entry.done) return;
      const [id, cb] = entry.value;
      rafQueue.delete(id);
      await act(async () => {
        cb(ts);
      });
    };

    const prevCreateUrl = URL.createObjectURL;
    const prevRevokeUrl = URL.revokeObjectURL;

    const activeReaders: FakeReader[] = [];
    class FakeReader {
      result: string | ArrayBuffer | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      readAsText(_file: Blob) {
        activeReaders.push(this);
      }
      abort() {}
    }
    const prevFileReader = (globalThis as Record<string, unknown>).FileReader;
    (globalThis as Record<string, unknown>).FileReader = FakeReader;

    try {
      // B4(a): MotionTrackingPanel with share + recipes open + PlanarCornerPinDisclosure expanded
      await harness.render(
        createElement(MotionTrackingPanel, {
          tab: "tracking",
          projectId: "nest-p",
          clipId: "nest-c",
        }),
        true,
      );
      await act(async () => {
        harness.container.findByTestId("tracking-recipes-toggle")?.click();
        harness.container.findByTestId("tracking-share-toggle")?.click();
        harness.container.findByTestId("planar-corner-pin-toggle")?.click();
      });
      expect(harness.container.findByTestId("tracking-share-section")).not.toBeNull();
      expect(harness.container.findByTestId("tracking-recipes-section")).not.toBeNull();
      expect(harness.container.findByTestId("planar-corner-pin-panel")).not.toBeNull();

      // Numeric input Escape stops propagation so parent share/recipes drawers stay open!
      const tlx = harness.container.findByTestId("planar-coord-tl-x");
      expect(tlx).not.toBeNull();
      if (tlx) {
        await harness.setInputValue(tlx, "");
        await harness.dispatchReactEvent(tlx, "onKeyDown", { key: "Escape" });
        expect(harness.container.findByTestId("tracking-share-section")).not.toBeNull();
        expect(harness.container.findByTestId("tracking-recipes-section")).not.toBeNull();
      }

      // Dedicated panel tests for drag, rAF, FileReader, Blob createObjectURL throw, and IME
      await harness.render(
        createElement(PlanarCornerPinPanel, {
          projectId: "b4-p",
          clipId: "b4-c",
          storageOverride: store.storage,
        }),
        true,
      );
      const scope = buildScopeKey("b4-p", "b4-c");
      const getProps = (el: unknown) => {
        const k = Object.keys(el as object).find((key) => key.startsWith("__reactProps$"));
        return k ? (el as Record<string, Record<string, (e: unknown) => void>>)[k] : undefined;
      };

      // B4(b): Handle drag commit (pointerdown -> pointermove -> pointerup in same tick via ref!)
      const handleTl = harness.container.findByTestId("planar-handle-tl");
      const svg = harness.container.findByTestId("planar-preview-svg");
      expect(handleTl).not.toBeNull();
      expect(svg).not.toBeNull();
      if (handleTl && svg) {
        const beforeX = getPlanarCornerPinSnapshot(scope, store.storage).state.keyframes[0].quad.tl
          .x;
        await act(async () => {
          getProps(handleTl)?.onPointerDown?.({
            pointerId: 1,
            currentTarget: handleTl,
            stopPropagation: () => {},
          });
          getProps(svg)?.onPointerMove?.({ clientX: 60, clientY: 20 }); // x=0.25, y=0.1481
          getProps(svg)?.onPointerUp?.({});
        });
        const afterDragX = getPlanarCornerPinSnapshot(scope, store.storage).state.keyframes[0].quad
          .tl.x;
        expect(afterDragX).toBeCloseTo(0.25, 2);
        expect(afterDragX).not.toBe(beforeX);
        const undoBeforeCancel = getPlanarCornerPinSnapshot(scope, store.storage).undoStack.length;

        // Drag cancel via Escape, pointercancel, lostpointercapture, blur leaves quad & undo unchanged
        for (const cancelKind of [
          "escape",
          "pointercancel",
          "lostpointercapture",
          "blur",
        ] as const) {
          await act(async () => {
            getProps(handleTl)?.onPointerDown?.({
              pointerId: 2,
              currentTarget: handleTl,
              stopPropagation: () => {},
            });
            getProps(svg)?.onPointerMove?.({ clientX: 10, clientY: 10 });
          });
          await act(async () => {
            if (cancelKind === "escape") invokeTopModalEscapeHandler();
            else if (cancelKind === "pointercancel") getProps(svg)?.onPointerCancel?.({});
            else if (cancelKind === "lostpointercapture") getProps(svg)?.onLostPointerCapture?.({});
            else harness.win.dispatchEvent({ type: "blur" });
          });
          expect(getPlanarCornerPinSnapshot(scope, store.storage).undoStack.length).toBe(
            undoBeforeCancel,
          );
          expect(hasActiveModalEscapeHandler()).toBe(false);
        }
      }

      // B4(d): rAF playback dt clamp (<= 100ms), document.hidden block, end stop, restart from 0ms
      const playBtn = harness.container.findByTestId("planar-play-toggle");
      expect(playBtn).not.toBeNull();
      harness.doc.hidden = true;
      await act(async () => {
        playBtn?.click();
      });
      expect(rafQueue.size).toBe(0);
      expect(harness.container.findAllByRole("alert").length).toBe(1);
      harness.doc.hidden = false;

      await act(async () => {
        playBtn?.click();
      });
      await runNextRaf(1000); // first frame initializes lastFrameTs
      expect(harness.container.findByTestId("planar-time-input")?.value).toBe("0");
      await runNextRaf(5000); // huge delta 4000ms must clamp to 100ms!
      expect(harness.container.findByTestId("planar-time-input")?.value).toBe("100");
      // Advance to end (5000ms) -> auto stop
      for (let i = 0; i < 60 && rafQueue.size > 0; i += 1) {
        await runNextRaf(5000 + (i + 1) * 100);
      }
      expect(rafQueue.size).toBe(0);
      expect(harness.container.findByTestId("planar-time-input")?.value).toBe("5000");
      // Restart from end resets to 0ms
      await act(async () => {
        playBtn?.click();
      });
      expect(harness.container.findByTestId("planar-time-input")?.value).toBe("0");
      await act(async () => {
        playBtn?.click();
      });

      // B4(e): FileReader onabort, non-string result, whitespace-only result, input.value reset, disabled auto-close, Undo after confirm
      const fileInput = harness.container.findByTestId("planar-import-file-input");
      expect(fileInput).not.toBeNull();
      if (fileInput) {
        fileInput.value = "C:\\fake\\a.json";
        fileInput.files = [{ name: "abort.json", size: 50 } as File];
        await harness.dispatchReactEvent(fileInput, "onChange", {});
        expect(fileInput.value).toBe("");
        await act(async () => {
          activeReaders[0].onabort?.();
        });
        expect(harness.container.findAllByRole("alert").length).toBe(1);

        fileInput.files = [{ name: "bin.json", size: 50 } as File];
        await harness.dispatchReactEvent(fileInput, "onChange", {});
        activeReaders[1].result = new ArrayBuffer(8);
        await act(async () => {
          activeReaders[1].onload?.();
        });
        expect(harness.container.findAllByRole("alert").length).toBe(1);

        fileInput.files = [{ name: "ws.json", size: 50 } as File];
        await harness.dispatchReactEvent(fileInput, "onChange", {});
        activeReaders[2].result = "   \n  ";
        await act(async () => {
          activeReaders[2].onload?.();
        });
        expect(harness.container.findAllByRole("alert").length).toBe(1);

        // Disabled auto-closes pending confirm modal
        const packJson = exportPlanarPackJson({
          ...createDefaultPlanarState(),
          activePresetId: "book_cover",
        });
        fileInput.files = [{ name: "ok.json", size: 120 } as File];
        await harness.dispatchReactEvent(fileInput, "onChange", {});
        activeReaders[3].result = packJson;
        await act(async () => {
          activeReaders[3].onload?.();
        });
        expect(harness.container.findByTestId("planar-import-confirm-modal")).not.toBeNull();
        await harness.render(
          createElement(PlanarCornerPinPanel, {
            projectId: "b4-p",
            clipId: "b4-c",
            disabled: true,
            storageOverride: store.storage,
          }),
          true,
        );
        expect(harness.container.findByTestId("planar-import-confirm-modal")).toBeNull();
        expect(hasActiveModalEscapeHandler()).toBe(false);

        // Re-enable, confirm import, then verify Undo restores prior state
        await harness.render(
          createElement(PlanarCornerPinPanel, {
            projectId: "b4-p",
            clipId: "b4-c",
            disabled: false,
            storageOverride: store.storage,
          }),
          true,
        );
        const beforeImportPreset = getPlanarCornerPinSnapshot(scope, store.storage).state
          .activePresetId;
        fileInput.files = [{ name: "ok2.json", size: 120 } as File];
        await harness.dispatchReactEvent(fileInput, "onChange", {});
        activeReaders[4].result = packJson;
        await act(async () => {
          activeReaders[4].onload?.();
        });
        await act(async () => {
          harness.container.findByTestId("planar-import-confirm")?.click();
        });
        expect(getPlanarCornerPinSnapshot(scope, store.storage).state.activePresetId).toBe(
          "book_cover",
        );
        await act(async () => {
          harness.container.findByTestId("planar-undo-btn")?.click();
        });
        expect(getPlanarCornerPinSnapshot(scope, store.storage).state.activePresetId).toBe(
          beforeImportPreset,
        );
      }

      // URL.createObjectURL exception handling
      URL.createObjectURL = () => {
        throw new Error("blob allocation failed");
      };
      await act(async () => {
        harness.container.findByTestId("planar-export-svg")?.click();
      });
      expect(harness.container.findAllByRole("alert").length).toBe(1);

      // IME / repeat / alt / ctrl guard on Enter / Space for buttons
      const presetBtn = harness.container.findByTestId("planar-preset-laptop");
      if (presetBtn) {
        const imeEv: Record<string, unknown> = {
          key: "Enter",
          nativeEvent: { isComposing: true },
        };
        await harness.dispatchReactEvent(presetBtn, "onKeyDown", imeEv);
        expect(imeEv.defaultPrevented).toBe(true);
        const ime229Ev: Record<string, unknown> = {
          key: " ",
          nativeEvent: { keyCode: 229 },
        };
        await harness.dispatchReactEvent(presetBtn, "onKeyDown", ime229Ev);
        expect(ime229Ev.defaultPrevented).toBe(true);
        const repEv: Record<string, unknown> = { key: "Enter", repeat: true };
        await harness.dispatchReactEvent(presetBtn, "onKeyDown", repEv);
        expect(repEv.defaultPrevented).toBe(true);
      }
    } finally {
      await harness.unmount();
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCaf;
      URL.createObjectURL = prevCreateUrl;
      URL.revokeObjectURL = prevRevokeUrl;
      (globalThis as Record<string, unknown>).FileReader = prevFileReader;
    }
  });
});
