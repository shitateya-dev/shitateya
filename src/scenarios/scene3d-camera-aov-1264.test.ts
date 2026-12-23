import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { Scene3DCameraAovPanel } from "../features/scene3d/Scene3DCameraAovPanel";
import {
  AOV_PASS_SPECS,
  applyChoreoEasing,
  buildCameraAovCsv,
  buildCameraAovJsonPack,
  buildCameraAovMarkdown,
  CAMERA_CHOREO_PRESETS,
  composeAovSplitWipe,
  computeAovInspectionReport,
  computeCameraTrajectorySvgPaths,
  createDefaultAovConfig,
  createDefaultCameraAovState,
  evaluateAovPassBuffers,
  evaluateCameraChoreographyAtTime,
  generateCameraChoreoPreset,
  MAX_WAYPOINTS,
  measureUtf8Bytes,
  normalizeAovConfig,
  PACK_JSON_LIMITS,
  parseCameraAovJsonPack,
  reorderWaypoint,
  STORAGE_JSON_LIMITS,
  sanitizeCsvCell,
  unwrapYawSequence,
  validateStrictJsonText,
  validateWaypointLabel,
  validateWaypointMemo,
} from "../features/scene3d/scene3dCameraChoreographyEngine";
import {
  CAMERA_AOV_STORAGE_KEY,
  createCameraAovStore,
  defaultCameraAovStore,
  MAX_CHOREO_HISTORY_STEPS,
} from "../features/scene3d/scene3dCameraChoreographyStore";
import { DEFAULT_CAMERA_3D, DEFAULT_LIGHTING_RIG_3D } from "../features/scene3d/scene3dMath";

// ---------------------------------------------------------------------------
// Zero-dependency MiniDoc / MiniElement harness for real React 19 createRoot
// ---------------------------------------------------------------------------
interface ListenerEntry {
  fn: (ev: unknown) => void;
  capture: boolean;
}

class MiniNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: MiniDoc | null;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  private listeners = new Map<string, ListenerEntry[]>();

  constructor(nodeType: number, nodeName: string, doc: MiniDoc | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = doc;
  }
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
  }
  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i > 0 ? (this.parentNode.childNodes[i - 1] ?? null) : null;
  }
  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  insertBefore<T extends MiniNode>(node: T, before: MiniNode | null): T {
    if (!before) return this.appendChild(node);
    if (node.parentNode) node.parentNode.removeChild(node);
    const idx = this.childNodes.indexOf(before);
    if (idx < 0) return this.appendChild(node);
    node.parentNode = this;
    this.childNodes.splice(idx, 0, node);
    return node;
  }
  contains(other: MiniNode | null): boolean {
    let cur: MiniNode | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opts?: boolean | { capture?: boolean },
  ) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }
  removeEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opts?: boolean | { capture?: boolean },
  ) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((e) => !(e.fn === fn && e.capture === capture)),
    );
  }
  listenerCount(type: string): number {
    return (this.listeners.get(type) ?? []).length;
  }
  dispatchEvent(ev: Record<string, unknown>): boolean {
    const type = String(ev.type ?? "");
    ev.target = ev.target ?? this;
    ev.currentTarget = this;
    for (const e of [...(this.listeners.get(type) ?? [])]) {
      e.fn(ev);
    }
    return !ev.defaultPrevented;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v) this.appendChild(new MiniTextNode(v, this.ownerDocument));
  }
}

class MiniTextNode extends MiniNode {
  nodeValue: string;
  constructor(text: string, doc: MiniDoc | null) {
    super(3, "#text", doc);
    this.nodeValue = text;
  }
  override get textContent(): string {
    return this.nodeValue;
  }
  override set textContent(v: string) {
    this.nodeValue = v;
  }
}

function getReactProps(el: MiniElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  return key ? ((el as unknown as Record<string, Record<string, unknown>>)[key] ?? {}) : {};
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string | null;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  href = "";
  download = "";
  rel = "";
  type = "";
  files: Array<{ name: string; size: number }> | null = null;
  clickSpy?: () => void;

  get options(): MiniElement[] {
    return this.childNodes.filter(
      (c): c is MiniElement => c instanceof MiniElement && c.tagName === "OPTION",
    );
  }
  get selected(): boolean {
    return this.hasAttribute("selected");
  }
  set selected(v: boolean) {
    if (v) this.setAttribute("selected", "");
    else this.removeAttribute("selected");
  }

  constructor(tag: string, doc: MiniDoc | null, ns: string | null = null) {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
  }
  getContext(): null {
    return null;
  }
  setAttribute(name: string, val: string) {
    const s = String(val);
    this.attributes.set(name, s);
    if (name === "value") this.value = s;
    if (name === "type") this.type = s;
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
  }
  setAttributeNS(_ns: string | null, name: string, val: string) {
    this.setAttribute(name, val);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
  }
  focus() {}
  blur() {}
  click() {
    if (this.clickSpy) {
      this.clickSpy();
      return;
    }
    if (this.disabled) return;
    const props = getReactProps(this);
    if (typeof props.onClick === "function") {
      props.onClick({
        target: this,
        currentTarget: this,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    }
  }
  querySelectorAll(match: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      if (node instanceof MiniElement && match(node)) out.push(node);
      for (const child of node.childNodes) walk(child);
    };
    walk(this);
    return out;
  }
  byTestId(id: string): MiniElement | null {
    return this.querySelectorAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
  byRole(role: string): MiniElement[] {
    return this.querySelectorAll((el) => el.getAttribute("role") === role);
  }
}

class MiniDoc extends MiniNode {
  body: MiniElement;
  documentElement: MiniElement;
  hidden = false;
  defaultView: Record<string, unknown> | null = null;
  activeElement: MiniElement | null = null;

  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
  createElementNS(ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this, ns);
  }
  createTextNode(text: string): MiniTextNode {
    return new MiniTextNode(text, this);
  }
  createDocumentFragment(): MiniNode {
    return new MiniNode(11, "#document-fragment", this);
  }
}

function createMemoryStorage(initial?: Record<string, string>): Storage & {
  data: Map<string, string>;
} {
  const data = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    data,
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(k: string) {
      return data.get(k) ?? null;
    },
    key(idx: number) {
      return Array.from(data.keys())[idx] ?? null;
    },
    removeItem(k: string) {
      data.delete(k);
    },
    setItem(k: string, v: string) {
      data.set(k, v);
    },
  };
}

class MiniIFrameElement extends MiniElement {}

function installDomHarness() {
  const doc = new MiniDoc();
  const win = {
    document: doc,
    navigator: { userAgent: "MiniDoc" },
    addEventListener: () => {},
    removeEventListener: () => {},
    HTMLElement: MiniElement,
    HTMLIFrameElement: MiniIFrameElement,
    SVGElement: MiniElement,
    Element: MiniElement,
    Node: MiniNode,
    Text: MiniTextNode,
  };
  doc.defaultView = win;
  const g = globalThis as Record<string, unknown>;
  const saved = {
    window: g.window,
    document: g.document,
    HTMLElement: g.HTMLElement,
    HTMLIFrameElement: g.HTMLIFrameElement,
    SVGElement: g.SVGElement,
    Element: g.Element,
    Node: g.Node,
    Text: g.Text,
    IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
    requestAnimationFrame: g.requestAnimationFrame,
    cancelAnimationFrame: g.cancelAnimationFrame,
    FileReader: g.FileReader,
    URL: g.URL,
  };
  g.window = win;
  g.document = doc;
  g.HTMLElement = MiniElement;
  g.HTMLIFrameElement = MiniIFrameElement;
  g.SVGElement = MiniElement;
  g.Element = MiniElement;
  g.Node = MiniNode;
  g.Text = MiniTextNode;
  g.IS_REACT_ACT_ENVIRONMENT = true;

  const restore = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete g[k];
      else g[k] = v;
    }
  };
  return { doc, win, restore };
}

function setInputValue(el: MiniElement, next: string) {
  const props = getReactProps(el);
  el.value = next;
  if (typeof props.onChange === "function") {
    props.onChange({
      target: el,
      currentTarget: el,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
  }
}

function fireKeyDown(
  el: MiniElement,
  opts: {
    key: string;
    isComposing?: boolean;
    keyCode?: number;
    repeat?: boolean;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
  },
) {
  const props = getReactProps(el);
  const stopped = { value: false, prevented: false };
  if (typeof props.onKeyDown === "function") {
    props.onKeyDown({
      key: opts.key,
      keyCode: opts.keyCode ?? 0,
      isComposing: Boolean(opts.isComposing),
      repeat: Boolean(opts.repeat),
      altKey: Boolean(opts.altKey),
      ctrlKey: Boolean(opts.ctrlKey),
      metaKey: Boolean(opts.metaKey),
      nativeEvent: {
        isComposing: Boolean(opts.isComposing),
        keyCode: opts.keyCode ?? 0,
      },
      target: el,
      currentTarget: el,
      stopPropagation: () => {
        stopped.value = true;
      },
      preventDefault: () => {
        stopped.prevented = true;
      },
    });
  }
  return stopped;
}

describe("Issue #1264: 3D 多点カメラ軌道演出＆AOV レンダーパス分割検品スタジオ", () => {
  const roots: Root[] = [];
  const cleanupFns: Array<() => void> = [];

  afterEach(() => {
    while (roots.length > 0) {
      const r = roots.pop();
      act(() => {
        r?.unmount();
      });
    }
    while (cleanupFns.length > 0) {
      cleanupFns.pop()?.();
    }
    vi.restoreAllMocks();
    defaultCameraAovStore.resetMemoryForTests();
  });

  it("S1: 全6プリセット・Catmull-Rom/線形・5種イージング・角度連続アンラップ・並び替え・SVG俯瞰図", () => {
    // 6 presets >= 3 waypoints, strictly increasing timeSec, finite values
    for (const spec of CAMERA_CHOREO_PRESETS) {
      const preset = generateCameraChoreoPreset(spec.id, 6);
      expect(preset.waypoints.length).toBeGreaterThanOrEqual(3);
      expect(preset.waypoints[0].timeSec).toBe(0);
      expect(preset.waypoints[preset.waypoints.length - 1].timeSec).toBe(6);
      for (let i = 1; i < preset.waypoints.length; i += 1) {
        expect(preset.waypoints[i].timeSec).toBeGreaterThan(preset.waypoints[i - 1].timeSec);
      }
      if (spec.id === "dolly-in") {
        expect(preset.waypoints[2].distance).toBeLessThan(preset.waypoints[0].distance);
        expect(preset.waypoints[2].fovDeg).toBeLessThan(preset.waypoints[0].fovDeg);
      }
      if (spec.id === "topdown-orbit") {
        for (const wp of preset.waypoints) expect(wp.pitchDeg).toBeGreaterThanOrEqual(55);
      }
    }

    // 5 easings
    expect(applyChoreoEasing(0.5, "linear")).toBe(0.5);
    expect(applyChoreoEasing(0.5, "ease-in")).toBe(0.25);
    expect(applyChoreoEasing(0.5, "ease-out")).toBe(0.75);
    expect(applyChoreoEasing(0.5, "ease-in-out")).toBe(0.5);
    expect(applyChoreoEasing(0.99, "hold")).toBe(0);
    expect(applyChoreoEasing(1, "hold")).toBe(1);
    expect(applyChoreoEasing(Number.NaN, "linear")).toBe(0);

    // Angle unwrapping preserves explicit 360/720 orbit AND wraps short 170 -> -170
    expect(unwrapYawSequence([0, 90, 180, 270, 360])).toEqual([0, 90, 180, 270, 360]);
    expect(unwrapYawSequence([0, 360, 720])).toEqual([0, 360, 720]);
    expect(unwrapYawSequence([170, -170])).toEqual([170, 190]);
    expect(unwrapYawSequence([0, -180])).toEqual([0, -180]);

    // Catmull-Rom vs linear produce distinct intermediate poses
    const tt = generateCameraChoreoPreset("turntable-360", 6).waypoints;
    const baseState = {
      ...createDefaultCameraAovState(),
      waypoints: [
        { ...tt[0], distance: 4 },
        { ...tt[1], distance: 10 },
        { ...tt[2], distance: 5 },
        { ...tt[3], distance: 11 },
      ],
      durationSec: 6,
      interpolation: "catmull-rom" as const,
    };
    const catPose = evaluateCameraChoreographyAtTime(baseState, 1.875).camera;
    const linPose = evaluateCameraChoreographyAtTime(
      { ...baseState, interpolation: "linear" },
      1.875,
    ).camera;
    expect(Math.abs(catPose.distance - linPose.distance)).toBeGreaterThan(0.05);

    // Same-time waypoints (head, middle, tail) with hold / non-hold never produce NaN and follow spec
    const sameHead = {
      ...baseState,
      waypoints: [
        { ...tt[0], id: "h1", timeSec: 1, distance: 4, easing: "linear" as const },
        { ...tt[1], id: "h2", timeSec: 1, distance: 9, easing: "linear" as const },
      ],
    };
    expect(evaluateCameraChoreographyAtTime(sameHead, 1).camera.distance).toBe(9);
    const sameHeadHold = {
      ...baseState,
      waypoints: [
        { ...tt[0], id: "hh1", timeSec: 1, distance: 4, easing: "hold" as const },
        { ...tt[1], id: "hh2", timeSec: 1, distance: 9, easing: "linear" as const },
      ],
    };
    expect(evaluateCameraChoreographyAtTime(sameHeadHold, 1).camera.distance).toBe(4);
    const sameMidHold = {
      ...baseState,
      waypoints: [
        { ...tt[0], id: "m0", timeSec: 0, distance: 2, easing: "linear" as const },
        { ...tt[1], id: "m1", timeSec: 2, distance: 4, easing: "hold" as const },
        { ...tt[2], id: "m2", timeSec: 2, distance: 9, easing: "linear" as const },
        { ...tt[3], id: "m3", timeSec: 4, distance: 12, easing: "linear" as const },
      ],
    };
    expect(evaluateCameraChoreographyAtTime(sameMidHold, 2).camera.distance).toBe(4);
    const sameMidLinear = {
      ...sameMidHold,
      waypoints: sameMidHold.waypoints.map((w) => ({ ...w, easing: "linear" as const })),
    };
    expect(evaluateCameraChoreographyAtTime(sameMidLinear, 2).camera.distance).toBe(9);
    const sameTailHold = {
      ...baseState,
      waypoints: [
        { ...tt[0], id: "t0", timeSec: 0, distance: 3, easing: "linear" as const },
        { ...tt[1], id: "t1", timeSec: 5, distance: 4, easing: "hold" as const },
        { ...tt[2], id: "t2", timeSec: 5, distance: 9, easing: "linear" as const },
      ],
    };
    expect(evaluateCameraChoreographyAtTime(sameTailHold, 5).camera.distance).toBe(4);

    // Reorder keeps time slots for distinct times & swaps order for equal times
    const reordered = reorderWaypoint(
      [
        { ...tt[0], id: "a", timeSec: 0, label: "A" },
        { ...tt[1], id: "b", timeSec: 2, label: "B" },
      ],
      "a",
      "down",
    );
    expect(reordered[0].label).toBe("B");
    expect(reordered[0].timeSec).toBe(0);
    expect(reordered[1].label).toBe("A");
    expect(reordered[1].timeSec).toBe(2);

    const sameTimeReordered = reorderWaypoint(
      [
        { ...tt[0], id: "x", timeSec: 1, label: "X" },
        { ...tt[1], id: "y", timeSec: 1, label: "Y" },
      ],
      "x",
      "down",
    );
    expect(sameTimeReordered.map((w) => w.id)).toEqual(["y", "x"]);

    // Label / memo validation
    expect(validateWaypointLabel("")).not.toBeNull();
    expect(validateWaypointLabel("a".repeat(65))).not.toBeNull();
    expect(validateWaypointLabel("ok\nng")).not.toBeNull();
    expect(validateWaypointMemo("x".repeat(241))).not.toBeNull();
    expect(validateWaypointMemo("line1\nline2")).not.toBeNull();
    expect(validateWaypointMemo("単一行メモ")).toBeNull();

    // SVG trajectory handles 0 points and co-located points cleanly without NaN
    const svgEmpty = computeCameraTrajectorySvgPaths(createDefaultCameraAovState(), 220, 110);
    expect(svgEmpty.pathD).toBe("");
    expect(Number.isFinite(svgEmpty.targetPoint.x)).toBe(true);
    const svgFull = computeCameraTrajectorySvgPaths(baseState, 220, 110);
    expect(svgFull.pathD.startsWith("M ")).toBe(true);
    expect(svgFull.waypoints.length).toBe(4);
    for (const p of svgFull.waypoints) {
      expect(p.x).toBeGreaterThanOrEqual(16);
      expect(p.x).toBeLessThanOrEqual(204);
      expect(p.y).toBeGreaterThanOrEqual(16);
      expect(p.y).toBeLessThanOrEqual(94);
    }
  });

  it("S2: AOV 6パス評価（実シーン反映）・分割比較ビット一致・Depth逆転防止・品質判定", () => {
    expect(AOV_PASS_SPECS.length).toBe(6);

    const normalized = normalizeAovConfig({ depthNear: 12, depthFar: 4, splitPercent: 120 });
    expect(normalized.depthFar).toBeGreaterThanOrEqual(normalized.depthNear + 0.5);
    expect(normalized.splitPercent).toBe(100);

    const resA = evaluateAovPassBuffers({
      width: 64,
      height: 36,
      camera: DEFAULT_CAMERA_3D,
      lighting: DEFAULT_LIGHTING_RIG_3D,
      aov: createDefaultAovConfig(),
    });
    const resB = evaluateAovPassBuffers({
      width: 64,
      height: 36,
      camera: { ...DEFAULT_CAMERA_3D, yawDeg: 110, distance: 4.5 },
      lighting: {
        ...DEFAULT_LIGHTING_RIG_3D,
        directional: {
          ...DEFAULT_LIGHTING_RIG_3D.directional,
          direction: { x: -1, y: 0.3, z: -0.4 },
        },
      },
      aov: createDefaultAovConfig(),
    });
    expect(resA.buffers.beauty.length).toBe(64 * 36 * 4);
    // Changing real camera/light changes buffer pixels
    let diffs = 0;
    for (let i = 0; i < resA.buffers.beauty.length; i += 4) {
      if (resA.buffers.beauty[i] !== resB.buffers.beauty[i]) diffs += 1;
    }
    expect(diffs).toBeGreaterThan(100);

    // Split wipe exact left/right bit equality + error on length mismatch
    const wipe = composeAovSplitWipe({
      leftBuffer: resA.buffers.beauty,
      rightBuffer: resA.buffers.normal,
      width: 64,
      height: 36,
      splitPercent: 50,
    });
    expect(wipe.ok).toBe(true);
    if (wipe.ok) {
      expect(wipe.leftCoveragePct + wipe.rightCoveragePct).toBeCloseTo(100, 2);
      expect(wipe.buffer[0]).toBe(resA.buffers.beauty[0]);
      const rightIdx = (0 * 64 + 40) * 4;
      expect(wipe.buffer[rightIdx]).toBe(resA.buffers.normal[rightIdx]);
    }
    const badWipe = composeAovSplitWipe({
      leftBuffer: new Uint8ClampedArray(8),
      rightBuffer: resA.buffers.normal,
      width: 64,
      height: 36,
      splitPercent: 50,
    });
    expect(badWipe.ok).toBe(false);

    // Inspection report severity reacts to waypoints & thresholds
    const repDanger = computeAovInspectionReport(createDefaultCameraAovState(), {
      shadowCoveragePct: 20,
      shadowSoftness: 0.1,
      specularClippedPct: 20,
      depthClippedPct: 30,
    });
    expect(repDanger.overall).toBe("danger");

    const repOk = computeAovInspectionReport(
      {
        ...createDefaultCameraAovState(),
        waypoints: generateCameraChoreoPreset("dolly-in", 6).waypoints,
        aov: normalizeAovConfig({ shadowSoftnessThreshold: 0.2 }),
      },
      { shadowCoveragePct: 12, shadowSoftness: 0.8, specularClippedPct: 1, depthClippedPct: 2 },
    );
    expect(repOk.overall).toBe("ok");
  });

  it("S3: 作品間分離・未ハイドレート保護・合算復元上限分離・破損隔離・3点ロールバック(二次例外)・50段Undo", () => {
    const storage = createMemoryStorage();
    const storeA = createCameraAovStore(storage);

    const snap1 = storeA.getSnapshot("proj-a");
    const snap2 = storeA.getSnapshot("proj-a");
    expect(snap1).toBe(snap2); // useSyncExternalStore referential stability

    expect(
      storeA.commitMutation("proj-a", (prev) => ({
        ...prev,
        presetLabel: "作品A軌道",
        waypoints: generateCameraChoreoPreset("dolly-in", 6).waypoints,
      })).ok,
    ).toBe(true);

    // Unhydrated second store mutates proj-b -> MUST NOT wipe proj-a!
    const storeB = createCameraAovStore(storage);
    expect(
      storeB.commitMutation("proj-b", (prev) => ({
        ...prev,
        presetLabel: "作品B軌道",
        waypoints: generateCameraChoreoPreset("crane-rise", 6).waypoints,
      })).ok,
    ).toBe(true);
    const verifyStore = createCameraAovStore(storage);
    expect(verifyStore.getSnapshot("proj-a").state.presetLabel).toBe("作品A軌道");
    expect(verifyStore.getSnapshot("proj-b").state.presetLabel).toBe("作品B軌道");

    // 55 mutations -> exactly 50 undo steps
    for (let i = 1; i <= 55; i += 1) {
      storeA.commitMutation("proj-a", (prev) => ({ ...prev, presetLabel: `step-${i}` }));
    }
    let undos = 0;
    while (undos < 60 && storeA.undo("proj-a").ok) undos += 1;
    expect(undos).toBe(MAX_CHOREO_HISTORY_STEPS);

    // Aggregate storage > 1 MiB (but < 4 MiB) still restores cleanly!
    const bigStoreStorage = createMemoryStorage();
    const bigProjects: Record<string, unknown> = {};
    const validSample = createDefaultCameraAovState();
    for (let p = 0; p < 120; p += 1) {
      bigProjects[`p${p}`] = {
        ...validSample,
        waypoints: Array.from({ length: 40 }, (_, i) => ({
          id: `w_${i}`,
          label: "テスト経由点".repeat(3),
          timeSec: i * 0.1,
          target: { x: 0, y: 0, z: 0 },
          distance: 5,
          yawDeg: i,
          pitchDeg: 10,
          fovDeg: 45,
          easing: "linear",
          memo: "あ".repeat(60),
        })),
      };
    }
    const bigRaw = JSON.stringify({ version: 1, projects: bigProjects });
    expect(measureUtf8Bytes(bigRaw)).toBeGreaterThan(PACK_JSON_LIMITS.maxBytes);
    expect(measureUtf8Bytes(bigRaw)).toBeLessThan(STORAGE_JSON_LIMITS.maxBytes);
    bigStoreStorage.setItem(CAMERA_AOV_STORAGE_KEY, bigRaw);
    const bigRestored = createCameraAovStore(bigStoreStorage);
    expect(bigRestored.getSnapshot("p0").loadCorrupted).toBe(false);
    expect(bigRestored.getSnapshot("p0").state.waypoints.length).toBe(40);

    // Single corrupted project is isolated without wiping healthy projects
    const isoStorage = createMemoryStorage({
      [CAMERA_AOV_STORAGE_KEY]: JSON.stringify({
        version: 1,
        projects: {
          healthy: { ...createDefaultCameraAovState(), presetLabel: "正常作品" },
          broken: { version: 999 },
        },
      }),
    });
    const isoStore = createCameraAovStore(isoStorage);
    expect(isoStore.getSnapshot("healthy").state.presetLabel).toBe("正常作品");
    expect(isoStore.getSnapshot("healthy").loadCorrupted).toBe(false);
    expect(isoStore.getSnapshot("broken").loadCorrupted).toBe(true);

    // Three-point rollback on read-back mismatch + secondary exception resilience
    let mode: "ok" | "corrupt" | "throw-on-restore" = "ok";
    const faultyStorage = createMemoryStorage();
    const origSet = faultyStorage.setItem.bind(faultyStorage);
    const origGet = faultyStorage.getItem.bind(faultyStorage);
    let writeCount = 0;
    faultyStorage.setItem = (k, v) => {
      writeCount += 1;
      if (mode === "throw-on-restore" && writeCount >= 2) throw new Error("disk full on restore");
      origSet(
        k,
        (mode === "corrupt" || mode === "throw-on-restore") && writeCount === 1 ? "CORRUPTED" : v,
      );
    };
    faultyStorage.getItem = (k) => origGet(k);

    const rbStore = createCameraAovStore(faultyStorage);
    rbStore.commitMutation("p", (prev) => ({ ...prev, presetLabel: "初期正常" }));
    const goodRaw = origGet(CAMERA_AOV_STORAGE_KEY);
    mode = "corrupt";
    writeCount = 0;
    const failRes = rbStore.commitMutation("p", (prev) => ({ ...prev, presetLabel: "失敗更新" }));
    expect(failRes.ok).toBe(false);
    expect(rbStore.getSnapshot("p").state.presetLabel).toBe("初期正常");
    expect(origGet(CAMERA_AOV_STORAGE_KEY)).toBe(goodRaw);

    mode = "throw-on-restore";
    writeCount = 0;
    const failRes2 = rbStore.commitMutation("p", (prev) => ({ ...prev, presetLabel: "二次例外" }));
    expect(failRes2.ok).toBe(false);
    expect(rbStore.getSnapshot("p").state.presetLabel).toBe("初期正常");

    // Root-corrupted storage exposes loadCorrupted: true even for named projects
    const rootBadStore = createCameraAovStore(
      createMemoryStorage({ [CAMERA_AOV_STORAGE_KEY]: "{broken-root" }),
    );
    expect(rootBadStore.getSnapshot("named-project").loadCorrupted).toBe(true);

    // prevRaw === null -> removeItem on rollback
    const nullStorage = createMemoryStorage();
    const origNullSet = nullStorage.setItem.bind(nullStorage);
    const removeSpy = vi.spyOn(nullStorage, "removeItem");
    nullStorage.setItem = (k, v) => origNullSet(k, `${v}!bad`);
    const nullStore = createCameraAovStore(nullStorage);
    expect(
      nullStore.commitMutation("fresh", (prev) => ({ ...prev, presetLabel: "初回失敗" })).ok,
    ).toBe(false);
    expect(removeSpy).toHaveBeenCalledWith(CAMERA_AOV_STORAGE_KEY);
  });

  it("S4-A: 厳格 JSON 検証（上限・サロゲート・汚染/重複/制御文字）と CSV/Markdown 防御", () => {
    const valid = {
      ...createDefaultCameraAovState(),
      presetLabel: "🎬 映画テスト",
      waypoints: generateCameraChoreoPreset("hero-orbit", 6).waypoints,
    };
    const pack = buildCameraAovJsonPack(valid);
    const parsed = parseCameraAovJsonPack(pack);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.state.presetLabel).toBe("🎬 映画テスト");

    // Valid escaped surrogate pair accepted
    expect(validateStrictJsonText('{"emoji":"\\uD83C\\uDFAC"}').ok).toBe(true);

    // Invalid payloads rejected
    expect(validateStrictJsonText("[]").ok).toBe(false);
    expect(validateStrictJsonText('{"a":1} trailing').ok).toBe(false);
    expect(validateStrictJsonText('{"a":1,"\\u0061":2}').ok).toBe(false);
    expect(validateStrictJsonText('{"\\u005f_proto__":{}}').ok).toBe(false);
    expect(validateStrictJsonText('{"constructor":{}}').ok).toBe(false);
    expect(validateStrictJsonText('{"prototype":{}}').ok).toBe(false);
    expect(validateStrictJsonText('{"a":"bad\\nval"}').ok).toBe(false);
    expect(validateStrictJsonText('{"a\\u0007":1}').ok).toBe(false);
    expect(validateStrictJsonText('{"a":"\\uD800"}').ok).toBe(false);
    expect(validateStrictJsonText(`{"a":"${String.fromCharCode(0xd800)}"}`).ok).toBe(false);
    expect(validateStrictJsonText('{"n":1e309}').ok).toBe(false);
    expect(validateStrictJsonText('{"n":-1e309}').ok).toBe(false);
    expect(validateStrictJsonText(`{"s":"${"あ".repeat(350_000)}"}`, PACK_JSON_LIMITS).ok).toBe(
      false,
    );

    // Depth 16 OK, 17 rejected
    const mkDepth = (d: number) => `${'{"a":'.repeat(d)}1${"}".repeat(d)}`;
    expect(validateStrictJsonText(mkDepth(16), PACK_JSON_LIMITS).ok).toBe(true);
    expect(validateStrictJsonText(mkDepth(17), PACK_JSON_LIMITS).ok).toBe(false);

    // Exact UTF-8 byte boundaries: 1,048,576 allowed / 1,048,577 rejected
    const overhead = measureUtf8Bytes('{"s":""}');
    const exactOk = `{"s":"${"a".repeat(PACK_JSON_LIMITS.maxBytes - overhead)}"}`;
    const exactOver = `{"s":"${"a".repeat(PACK_JSON_LIMITS.maxBytes - overhead + 1)}"}`;
    expect(measureUtf8Bytes(exactOk)).toBe(PACK_JSON_LIMITS.maxBytes);
    expect(validateStrictJsonText(exactOk, PACK_JSON_LIMITS).ok).toBe(true);
    expect(measureUtf8Bytes(exactOver)).toBe(PACK_JSON_LIMITS.maxBytes + 1);
    expect(validateStrictJsonText(exactOver, PACK_JSON_LIMITS).ok).toBe(false);

    // Exact node boundaries: 10,000 nodes allowed (root obj + array + 9,998 elems) / 10,001 rejected
    const exactNodesOk = `{"a":[${Array.from({ length: 9_998 }, () => "1").join(",")}]}`;
    const exactNodesOver = `{"a":[${Array.from({ length: 9_999 }, () => "1").join(",")}]}`;
    expect(validateStrictJsonText(exactNodesOk, PACK_JSON_LIMITS).ok).toBe(true);
    expect(validateStrictJsonText(exactNodesOver, PACK_JSON_LIMITS).ok).toBe(false);

    // Schema reject > MAX_WAYPOINTS
    const overWp = buildCameraAovJsonPack({
      ...valid,
      waypoints: Array.from({ length: MAX_WAYPOINTS + 1 }, (_, i) => ({
        ...valid.waypoints[0],
        id: `over_${i}`,
        timeSec: i * 0.05,
      })),
    });
    expect(parseCameraAovJsonPack(overWp).ok).toBe(false);

    // CSV single BOM, formula injection with whitespace/CR/LF/BOM, path stripping
    const csv = buildCameraAovCsv(
      {
        ...valid,
        presetLabel: "  =1+1",
        waypoints: [
          {
            ...valid.waypoints[0],
            label: "file:///Users/alice/my scene.json",
            memo: "\uFEFF+CMD|' /C calc'!A0 \\\\srv\\share\\secret /Users/bob/x.png 1/2",
          },
        ],
      },
      computeAovInspectionReport(valid, {
        shadowCoveragePct: 10,
        shadowSoftness: 0.6,
        specularClippedPct: 2,
        depthClippedPct: 1,
      }),
    );
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.startsWith("\uFEFF\uFEFF")).toBe(false);
    expect(csv).toContain("'  =1+1");
    expect(csv).not.toContain("/Users/alice");
    expect(csv).not.toContain("\\\\srv\\share");
    expect(csv).toContain("1/2");
    expect(sanitizeCsvCell("file://localhost/tmp/test.png")).toBe("[local-path-removed]");
    expect(sanitizeCsvCell("file://localhost/Users/alice/my scene.json")).toBe(
      "[local-path-removed]",
    );
    expect(sanitizeCsvCell("file:///Users/alice/scene.json 正面/引き 1/2")).toBe(
      "[local-path-removed] 正面/引き 1/2",
    );
    expect(sanitizeCsvCell("0.5/1.0")).toBe("0.5/1.0");
    expect(sanitizeCsvCell("\u00A0=1+1").startsWith("'")).toBe(true);
    expect(sanitizeCsvCell("C:\\Users\\alice\\scene.json")).toBe("[local-path-removed]");
    expect(sanitizeCsvCell("c:/Users/alice/scene.json")).toBe("[local-path-removed]");

    // Markdown single-pass escape & path stripping & non-finite guard
    const mdReport = computeAovInspectionReport(valid, {
      shadowCoveragePct: Number.NaN,
      shadowSoftness: Number.NaN,
      specularClippedPct: Number.NaN,
      depthClippedPct: Number.NaN,
    });
    const md = buildCameraAovMarkdown(
      {
        ...valid,
        presetLabel: "a|b <script> & \\ /home/user/doc.md",
      },
      mdReport,
    );
    expect(md).toContain("a\\|b &lt;script&gt; &amp; \\\\ [local-path-removed]");
    expect(md).not.toContain("&amp;lt;");
    expect(md).not.toContain("/home/user");
    expect(md).not.toContain("NaN");
    expect(md).toContain("影被覆 —%");
  });

  it("S4-B: 本物の React 19 createRoot + <StrictMode> DOM検証（LIFO Escape・単一alert・rAF+visibilitychange・FileReader・Blob・確認モーダル・IMEガード）", async () => {
    const harness = installDomHarness();
    cleanupFns.push(harness.restore);

    const storage = createMemoryStorage();
    const appliedPoses: number[] = [];
    const appliedShading: string[] = [];

    vi.useFakeTimers();
    cleanupFns.push(() => vi.useRealTimers());

    // Mock rAF + cAF (after vi.useFakeTimers so fake timers don't overwrite them)
    let nextRafId = 1;
    const rafCallbacks = new Map<number, (ts: number) => void>();
    const cancelSpy = vi.fn((id: number) => {
      rafCallbacks.delete(id);
    });
    (globalThis as Record<string, unknown>).requestAnimationFrame = (cb: (ts: number) => void) => {
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    };
    (globalThis as Record<string, unknown>).cancelAnimationFrame = cancelSpy;

    // Mock Blob URL tracking
    const revoked: string[] = [];
    let urlCounter = 1;
    (globalThis as Record<string, unknown>).URL = {
      createObjectURL: () => `blob:test/${urlCounter++}`,
      revokeObjectURL: (u: string) => revoked.push(u),
    };

    // Mock FileReader with abort tracking
    const abortedReaders: number[] = [];
    const createdReaders: Array<{
      id: number;
      result: string | null;
      onload: (() => void) | null;
      onerror: (() => void) | null;
      onabort: (() => void) | null;
      readAsText: () => void;
      abort: () => void;
    }> = [];
    class MockFileReader {
      id = createdReaders.length + 1;
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      constructor() {
        createdReaders.push(this);
      }
      readAsText() {}
      abort() {
        abortedReaders.push(this.id);
        this.onabort?.();
      }
    }
    (globalThis as Record<string, unknown>).FileReader = MockFileReader;

    const container = harness.doc.createElement("div");
    harness.doc.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    roots.push(root);

    const mount = async (mode: "camera" | "inspect", projectId = "p1") => {
      await act(async () => {
        root.render(
          createElement(
            StrictMode,
            null,
            createElement(Scene3DCameraAovPanel, {
              mode,
              projectId,
              storage,
              defaultExpanded: true,
              currentCamera: DEFAULT_CAMERA_3D,
              lighting: DEFAULT_LIGHTING_RIG_3D,
              objects: [],
              onApplyCameraPose: (cam) => appliedPoses.push(cam.yawDeg),
              onSelectViewportShading: (m) => appliedShading.push(m),
            }),
          ),
        );
      });
    };

    await mount("camera", "p1");
    expect(container.byTestId("scene3d-choreo-section")).not.toBeNull();

    // Apply preset directly (0 waypoints -> no confirm)
    await act(async () => {
      container.byTestId("scene3d-choreo-preset-turntable-360")?.click();
    });
    expect(container.byTestId("scene3d-choreo-svg")).not.toBeNull();
    expect(container.byTestId("scene3d-choreo-item-0")).not.toBeNull();

    // Applying preset again with existing waypoints -> opens confirm dialog; backdrop click does NOT dismiss/execute; Escape closes it!
    await act(async () => {
      container.byTestId("scene3d-choreo-preset-dolly-in")?.click();
    });
    expect(container.byTestId("scene3d-camera-confirm-dialog")).not.toBeNull();
    await act(async () => {
      container.byTestId("scene3d-camera-confirm-backdrop")?.click();
    });
    expect(container.byTestId("scene3d-camera-confirm-dialog")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(container.byTestId("scene3d-camera-confirm-dialog")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Edit invalid label -> single role="alert", IME/repeat/altKey/ctrlKey Enter ignored; collapsing clears Escape handler!
    await act(async () => {
      container.byTestId("scene3d-choreo-edit-0")?.click();
    });
    const labelInput = container.byTestId("scene3d-choreo-draft-label");
    expect(labelInput).not.toBeNull();
    if (labelInput) {
      await act(async () => {
        setInputValue(labelInput, "");
      });
      expect(fireKeyDown(labelInput, { key: "Enter", isComposing: true, keyCode: 229 }).value).toBe(
        true,
      );
      expect(fireKeyDown(labelInput, { key: "Enter", repeat: true }).value).toBe(true);
      expect(fireKeyDown(labelInput, { key: "Enter", altKey: true }).value).toBe(true);
      expect(fireKeyDown(labelInput, { key: "Enter", ctrlKey: true }).value).toBe(true);
      expect(container.byRole("alert").length).toBe(0);
      // Collapsing section with editor open must NOT leave Escape handler active
      await act(async () => {
        container.byTestId("scene3d-choreo-toggle")?.click();
      });
      expect(hasActiveModalEscapeHandler()).toBe(false);
      await act(async () => {
        container.byTestId("scene3d-choreo-toggle")?.click();
      });
      // Re-open editor and trigger single role="alert"
      await act(async () => {
        container.byTestId("scene3d-choreo-edit-0")?.click();
      });
      const labelInput2 = container.byTestId("scene3d-choreo-draft-label");
      if (labelInput2) {
        await act(async () => {
          setInputValue(labelInput2, "");
        });
      }
      await act(async () => {
        container.byTestId("scene3d-choreo-draft-save")?.click();
      });
      expect(container.byRole("alert").length).toBe(1);
    }

    // projectId switch clears transient editor & alert state
    await mount("camera", "p2");
    expect(container.byTestId("scene3d-choreo-editor")).toBeNull();
    expect(container.byRole("alert").length).toBe(0);
    await mount("camera", "p1");

    // Play -> advances via rAF -> visibilitychange hidden stops it (no auto-resume!)
    await act(async () => {
      container.byTestId("scene3d-choreo-play-btn")?.click();
    });
    expect(rafCallbacks.size).toBe(1);
    await act(async () => {
      const [id1, cb1] = Array.from(rafCallbacks.entries())[0] ?? [];
      if (id1 !== undefined && cb1) {
        rafCallbacks.delete(id1);
        cb1(1000);
      }
      const [id2, cb2] = Array.from(rafCallbacks.entries())[0] ?? [];
      if (id2 !== undefined && cb2) {
        rafCallbacks.delete(id2);
        cb2(1050);
      }
    });
    expect(appliedPoses.length).toBeGreaterThan(0);

    await act(async () => {
      harness.doc.hidden = true;
      harness.doc.dispatchEvent({ type: "visibilitychange" });
    });
    expect(rafCallbacks.size).toBe(0);
    await act(async () => {
      harness.doc.hidden = false;
      harness.doc.dispatchEvent({ type: "visibilitychange" });
    });
    expect(rafCallbacks.size).toBe(0);

    // Switch to inspect tab -> LIFO Escape cleared, AOV shading wired
    await mount("inspect", "p1");
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(container.byTestId("scene3d-aov-section")).not.toBeNull();

    await act(async () => {
      container.byTestId("scene3d-aov-pass-normal")?.click();
    });
    expect(appliedShading).toContain("normals");

    // Open share drawer -> Blob export grace timer + FileReader 1 MiB reject & abort race
    await act(async () => {
      container.byTestId("scene3d-aov-share-toggle")?.click();
    });
    await act(async () => {
      container.byTestId("scene3d-aov-export-csv")?.click();
    });
    expect(revoked.length).toBe(0); // NOT synchronously revoked
    await act(async () => {
      vi.advanceTimersByTime(1600);
    });
    expect(revoked.length).toBe(1);

    const fileInput = container.byTestId("scene3d-aov-file-input");
    expect(fileInput).not.toBeNull();
    if (fileInput) {
      const props = getReactProps(fileInput);
      const onChange = props.onChange as (ev: unknown) => void;
      // > 1 MiB rejected before FileReader created
      fileInput.files = [{ name: "huge.json", size: PACK_JSON_LIMITS.maxBytes + 1 }];
      await act(async () => {
        onChange({ currentTarget: fileInput });
      });
      expect(createdReaders.length).toBe(0);
      expect(container.byRole("alert").length).toBe(1);

      // Two overlapping reads -> first aborted, empty second errors
      fileInput.files = [{ name: "a.json", size: 10 }];
      await act(async () => {
        onChange({ currentTarget: fileInput });
      });
      fileInput.files = [{ name: "b.json", size: 10 }];
      await act(async () => {
        onChange({ currentTarget: fileInput });
      });
      expect(abortedReaders).toContain(1);
      const latest = createdReaders[createdReaders.length - 1];
      latest.result = "   ";
      await act(async () => {
        latest.onload?.();
      });
      expect(container.byRole("alert").length).toBe(1);
      expect(fileInput.value).toBe("");

      // FileReader onerror unlocks and surfaces single alert
      fileInput.files = [{ name: "err.json", size: 10 }];
      await act(async () => {
        onChange({ currentTarget: fileInput });
      });
      const errReader = createdReaders[createdReaders.length - 1];
      await act(async () => {
        errReader.onerror?.();
      });
      expect(container.byRole("alert").length).toBe(1);

      // Multi-layer LIFO Escape: share drawer + import confirm dialog
      const validPackJson = buildCameraAovJsonPack({
        ...createDefaultCameraAovState(),
        presetLabel: "上書き確認テスト",
        waypoints: generateCameraChoreoPreset("dolly-in", 6).waypoints,
      });
      const ta = container.byTestId("scene3d-aov-share-textarea");
      if (ta) {
        await act(async () => {
          setInputValue(ta, validPackJson);
        });
        await act(async () => {
          container.byTestId("scene3d-aov-import-json-btn")?.click();
        });
        expect(container.byTestId("scene3d-inspect-confirm-dialog")).not.toBeNull();
        await act(async () => {
          expect(invokeTopModalEscapeHandler()).toBe(true);
        });
        expect(container.byTestId("scene3d-inspect-confirm-dialog")).toBeNull();
        expect(container.byTestId("scene3d-aov-share-drawer")).not.toBeNull();
        await act(async () => {
          expect(invokeTopModalEscapeHandler()).toBe(true);
        });
        expect(container.byTestId("scene3d-aov-share-drawer")).toBeNull();
        expect(hasActiveModalEscapeHandler()).toBe(false);
        // Re-open share drawer for final blob URL test
        await act(async () => {
          container.byTestId("scene3d-aov-share-toggle")?.click();
        });
      }

      // Start an in-flight read and verify unmount calls abort()
      fileInput.files = [{ name: "hang.json", size: 10 }];
      await act(async () => {
        onChange({ currentTarget: fileInput });
      });
    }

    // Export again and unmount before timer expires -> immediate revoke & FileReader abort & no double revoke
    const readersBeforeUnmount = createdReaders.length;
    await act(async () => {
      container.byTestId("scene3d-aov-export-md")?.click();
    });
    expect(revoked.length).toBe(1);
    await act(async () => {
      root.unmount();
    });
    roots.pop();
    expect(revoked.length).toBe(2);
    expect(abortedReaders).toContain(readersBeforeUnmount);
    expect(hasActiveModalEscapeHandler()).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(revoked.length).toBe(2); // no double revoke!
  });

  it("静的テーマ規約検査: 直色・rgba・10px未満フォント・disabled:opacity-(!=100) ゼロ", () => {
    const files = [
      "src/features/scene3d/scene3dCameraChoreographyEngine.ts",
      "src/features/scene3d/scene3dCameraChoreographyStore.ts",
      "src/features/scene3d/Scene3DCameraAovPanel.tsx",
    ];
    for (const rel of files) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8");
      if (rel.endsWith(".tsx")) {
        expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(src).not.toContain("rgba(");
        expect(src).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
        expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
      }
    }
  });
});
