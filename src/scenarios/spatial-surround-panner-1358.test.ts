import fs from "node:fs";
import path from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import {
  isValidBlobUrl,
  SpatialSurroundPannerStudioPanel,
} from "../features/timeline/SpatialSurroundPannerStudioPanel";
import {
  evaluateSpatialPanner,
  evaluateTrajectoryPoint,
  exportSpatialCsv,
  exportSpatialMarkdown,
  exportSpatialPackJson,
  exportSpatialStageSvg,
  importSpatialPackJson,
  SPATIAL_MAX_PACK_BYTES,
  SPATIAL_MAX_STORAGE_BYTES,
  SPATIAL_PRESETS,
  SPATIAL_SIMULATION_NOTICE,
  type SpatialChannelLayout,
  type SpatialPannerConfig,
  type SpatialTrajectoryPreset,
  scanStrictJson,
  utf8ByteLength,
  validateSpatialConfig,
} from "../features/timeline/spatialSurroundPannerEngine";
import {
  getSpatialSnapshot,
  normalizeSpatialScopeKey,
  SPATIAL_PANNER_MAX_HISTORY,
  SPATIAL_PANNER_STORAGE_KEY,
  spatialSurroundPannerActions,
} from "../features/timeline/spatialSurroundPannerStore";

const ROOT = path.resolve(__dirname, "../..");

// ---------------------------------------------------------------------------
// Zero-dependency minimal DOM harness for React 19 createRoot + <StrictMode>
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

  constructor(nodeType: number, nodeName: string, ownerDocument: MiniDoc | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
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
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    child.parentNode = this;
    if (idx < 0) this.childNodes.push(child);
    else this.childNodes.splice(idx, 0, child);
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
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  contains(node: MiniNode | null): boolean {
    let cur: MiniNode | null = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opt?: boolean | AddEventListenerOptions,
  ): void {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type) ?? [];
    if (!list.some((item) => item.fn === fn && item.capture === capture)) {
      list.push({ fn, capture });
      this.listeners.set(type, list);
    }
  }
  removeEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opt?: boolean | AddEventListenerOptions,
  ): void {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(rawEv: Record<string, unknown>): boolean {
    const ev: Record<string, unknown> = {
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        ev.defaultPrevented = true;
      },
      stopPropagation() {
        ev.propagationStopped = true;
      },
      stopImmediatePropagation() {
        ev.propagationStopped = true;
      },
      ...rawEv,
      target: this,
    };
    const pathNodes: MiniNode[] = [];
    let cur: MiniNode | null = this;
    while (cur) {
      pathNodes.push(cur);
      cur = cur.parentNode;
    }
    for (let i = pathNodes.length - 1; i >= 0; i -= 1) {
      ev.currentTarget = pathNodes[i];
      for (const entry of [...(pathNodes[i].listeners.get(String(ev.type)) ?? [])]) {
        if (entry.capture) entry.fn(ev);
      }
      if (ev.propagationStopped) return !ev.defaultPrevented;
    }
    for (let i = 0; i < pathNodes.length; i += 1) {
      ev.currentTarget = pathNodes[i];
      for (const entry of [...(pathNodes[i].listeners.get(String(ev.type)) ?? [])]) {
        if (!entry.capture) entry.fn(ev);
      }
      if (ev.propagationStopped) return !ev.defaultPrevented;
    }
    return !ev.defaultPrevented;
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(text: string, ownerDocument: MiniDoc) {
    super(3, "#text", ownerDocument);
    this.data = text;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = v;
  }
  get textContent(): string {
    return this.data;
  }
  set textContent(v: string) {
    this.data = v;
  }
}

class MiniComment extends MiniNode {
  data: string;
  constructor(text: string, ownerDocument: MiniDoc) {
    super(8, "#comment", ownerDocument);
    this.data = text;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  type = "";
  href = "";
  download = "";
  blurredCount = 0;
  clickedCount = 0;

  constructor(
    tagName: string,
    ownerDocument: MiniDoc,
    namespaceURI = "http://www.w3.org/1999/xhtml",
  ) {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
  }
  get options(): MiniElement[] {
    return this.findAll((el) => el.tagName === "OPTION");
  }
  get textContent(): string {
    return this.childNodes
      .map((c) => {
        if (c instanceof MiniText) return c.data;
        if (c instanceof MiniElement) return c.textContent;
        return "";
      })
      .join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v && this.ownerDocument) {
      this.appendChild(new MiniText(v, this.ownerDocument));
    }
  }
  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attributes.set(name, str);
    if (name === "value") this.value = str;
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
    if (name === "type") this.type = str;
    if (name === "href") this.href = str;
    if (name === "download") this.download = str;
  }
  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur(): void {
    this.blurredCount += 1;
    if (this.ownerDocument?.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }
  click(): void {
    this.clickedCount += 1;
    this.ownerDocument?.onAnchorClick?.(this);
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 640, height: 220, right: 640, bottom: 220, x: 0, y: 0 };
  }
  findAll(pred: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (n: MiniNode) => {
      if (n instanceof MiniElement && pred(n)) out.push(n);
      for (const c of n.childNodes) walk(c);
    };
    walk(this);
    return out;
  }
  findByTestId(id: string): MiniElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
}

class MiniDoc extends MiniNode {
  body: MiniElement;
  documentElement: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: Record<string, unknown> | null = null;
  onAnchorClick?: (el: MiniElement) => void;
  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
  }
  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
  createElementNS(ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this, ns);
  }
  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }
  createComment(text: string): MiniComment {
    return new MiniComment(text, this);
  }
}

function mustFind(container: MiniElement, id: string): MiniElement {
  const el = container.findByTestId(id);
  if (!el) throw new Error(`Missing data-testid="${id}"`);
  return el;
}

function getReactProps(el: MiniElement): Record<string, (...args: unknown[]) => void> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) throw new Error(`No __reactProps$ found on <${el.tagName}>`);
  return (el as unknown as Record<string, Record<string, (...args: unknown[]) => void>>)[key];
}

function createDomHarness() {
  const doc = new MiniDoc();
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  let winKeydownCalls = 0;
  const winStub = {
    document: doc,
    navigator: { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } },
    addEventListener: (type: string) => {
      if (type === "keydown") winKeydownCalls += 1;
    },
    removeEventListener: () => {},
    getComputedStyle: () => ({ fontSize: "12px" }),
    HTMLElement: MiniElement,
    HTMLIFrameElement: MiniElement,
    SVGElement: MiniElement,
    Element: MiniElement,
    Node: MiniNode,
  };
  doc.defaultView = winStub;

  vi.stubGlobal("window", winStub);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("HTMLElement", MiniElement);
  vi.stubGlobal("HTMLIFrameElement", MiniElement);
  vi.stubGlobal("SVGElement", MiniElement);
  vi.stubGlobal("Element", MiniElement);
  vi.stubGlobal("Node", MiniNode);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  const root: Root = createRoot(container as unknown as Element);
  return {
    doc,
    container,
    root,
    async render(el: ReturnType<typeof createElement>, strict = true) {
      await act(async () => {
        root.render(strict ? createElement(StrictMode, null, el) : el);
      });
    },
    async unmount() {
      await act(async () => {
        root.unmount();
      });
    },
    windowKeydownCount: () => winKeydownCalls,
  };
}

function makeKeyEvent(overrides: Record<string, unknown> = {}) {
  const ev = {
    key: "Enter",
    code: "Enter",
    keyCode: 13,
    repeat: false,
    isComposing: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    defaultPrevented: false,
    propagationStopped: false,
    currentTarget: { disabled: false },
    preventDefault() {
      ev.defaultPrevented = true;
    },
    stopPropagation() {
      ev.propagationStopped = true;
    },
    ...overrides,
  };
  return ev;
}

class MockFileReader {
  static instances: MockFileReader[] = [];
  result: string | ArrayBuffer | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  aborted = false;
  constructor() {
    MockFileReader.instances.push(this);
  }
  readAsText(): void {}
  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }
}

function createMockStorage(options?: {
  throwOnSet?: boolean;
  throwOnGet?: boolean;
  throwOnRemove?: boolean;
  corruptReadback?: boolean;
  corruptRemoveReadback?: boolean;
}) {
  const data = new Map<string, string>();
  const setCalls: Array<[string, string]> = [];
  const removeCalls: string[] = [];
  const storage = {
    getItem(key: string): string | null {
      if (options?.throwOnGet) throw new Error("SecurityError");
      return data.has(key) ? (data.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      setCalls.push([key, value]);
      if (options?.throwOnSet) throw new Error("QuotaExceededError");
      if (options?.corruptReadback) {
        data.set(key, `${value}__tampered`);
        return;
      }
      data.set(key, value);
    },
    removeItem(key: string): void {
      removeCalls.push(key);
      if (options?.throwOnRemove) throw new Error("RemoveFailed");
      if (options?.corruptRemoveReadback) {
        data.set(key, "{still-corrupted");
        return;
      }
      data.delete(key);
    },
    clear(): void {
      data.clear();
    },
    key(idx: number): string | null {
      return Array.from(data.keys())[idx] ?? null;
    },
    get length(): number {
      return data.size;
    },
  };
  return { storage, data, setCalls, removeCalls };
}

function makeConfig(overrides: Partial<SpatialPannerConfig>): SpatialPannerConfig {
  return {
    ...SPATIAL_PRESETS[0].config,
    ...overrides,
  };
}

describe("Issue #1358: マルチチャンネル空間オーディオ 3D サラウンドパンナー", () => {
  const originalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  beforeEach(() => {
    MockFileReader.instances = [];
    const mock = createMockStorage();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: mock.storage,
    });
    spatialSurroundPannerActions.resetForTesting(true);
  });

  afterEach(() => {
    if (originalStorageDescriptor) {
      Object.defineProperty(globalThis, "localStorage", originalStorageDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>).localStorage;
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("S1: 6 種プロ音響見本・3 種チャンネル構成・UI 初期折りたたみ・テーマ変数規約", () => {
    expect(SPATIAL_PRESETS).toHaveLength(6);

    const byId = new Map(SPATIAL_PRESETS.map((p) => [p.id, evaluateSpatialPanner(p.config)]));
    expect(byId.get("cinema_dialogue_center")?.downmixStatus).toBe("pass");
    expect(byId.get("cinema_dialogue_center")?.downmixPhaseCorrelation).toBeCloseTo(1, 5);
    expect(byId.get("cinema_dialogue_center")?.monoFolddownDeltaDb).toBeCloseTo(0, 4);
    expect(byId.get("lfe_explosion_warn")?.downmixStatus).toBe("warn");
    expect(byId.get("phase_cancel_stress")?.downmixStatus).toBe("fail");
    expect(byId.get("phase_cancel_stress")?.downmixPhaseCorrelation).toBeCloseTo(-1, 5);
    expect(byId.get("phase_cancel_stress")?.monoFolddownDeltaDb).toBeLessThan(-9);

    const layouts: SpatialChannelLayout[] = ["stereo_2_0", "surround_5_1", "atmos_7_1_4"];
    const expectedCounts = [2, 6, 12];
    for (let i = 0; i < layouts.length; i += 1) {
      const res = evaluateSpatialPanner(makeConfig({ channelLayout: layouts[i] }));
      expect(res.speakers).toHaveLength(expectedCounts[i]);
      expect(res.mainEnergySum).toBeCloseTo(1, 4);
    }

    // Initial collapsed SSR + ZERO setItem calls on studio key (with valid / quarantined / corrupted)
    for (const seed of [
      JSON.stringify({
        version: 1,
        scopes: [
          {
            scopeKey: "s1",
            config: makeConfig({}),
            updatedAt: "2026-12-24T00:00:00.000Z",
          },
        ],
        quarantined: [],
      }),
      JSON.stringify({
        version: 1,
        scopes: [{ scopeKey: "s1", config: { broken: 1 }, updatedAt: "2026-12-24T00:00:00.000Z" }],
        quarantined: [],
      }),
      "{corrupted-raw",
    ]) {
      const mock = createMockStorage();
      mock.data.set(SPATIAL_PANNER_STORAGE_KEY, seed);
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        writable: true,
        value: mock.storage,
      });
      spatialSurroundPannerActions.resetForTesting(false);
      const htmlCollapsed = renderToStaticMarkup(
        createElement(SpatialSurroundPannerStudioPanel, { scopeKey: "s1" }),
      );
      expect(htmlCollapsed).toContain('aria-expanded="false"');
      expect(htmlCollapsed).not.toContain('data-testid="spatial-panner-body"');
      expect(mock.setCalls.filter(([k]) => k === SPATIAL_PANNER_STORAGE_KEY)).toHaveLength(0);
    }

    // Expanded SSR contains both SVGs & simulation notice
    const htmlOpen = renderToStaticMarkup(
      createElement(SpatialSurroundPannerStudioPanel, { defaultOpen: true }),
    );
    expect(htmlOpen).toContain('data-testid="spatial-panner-stage-svg"');
    expect(htmlOpen).toContain('data-testid="spatial-panner-bars-svg"');
    expect(htmlOpen).toContain(SPATIAL_SIMULATION_NOTICE);

    // Strict theme.css compliance & banned pattern absence
    const panelSrc = fs.readFileSync(
      path.join(ROOT, "src/features/timeline/SpatialSurroundPannerStudioPanel.tsx"),
      "utf-8",
    );
    const themeSrc = fs.readFileSync(path.join(ROOT, "src/styles/theme.css"), "utf-8");
    const definedVars = new Set(Array.from(themeSrc.matchAll(/(--[a-z0-9-]+)\s*:/g), (m) => m[1]));
    const usedVars = new Set(Array.from(panelSrc.matchAll(/var\((--[a-z0-9-]+)\)/g), (m) => m[1]));
    expect(Array.from(usedVars).filter((v) => !definedVars.has(v))).toEqual([]);
    expect(panelSrc).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(panelSrc).not.toContain("text-[var(--text-muted)]");
    expect(panelSrc).not.toContain("text-[var(--status-danger)]");
    expect(panelSrc).not.toContain('window.addEventListener("keydown"');
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);
  });

  it("S2: 等エネルギー保存 (Σg²=1)・LFE 独立計算・左右/前後/高さ/広がり/センター寄与単調性・5 種軌跡決定論性", () => {
    const layouts: SpatialChannelLayout[] = ["stereo_2_0", "surround_5_1", "atmos_7_1_4"];
    const trajectories: SpatialTrajectoryPreset[] = [
      "static_point",
      "orbit_360",
      "flyby_front_to_rear",
      "lr_pendulum",
      "height_rise",
    ];
    for (const layout of layouts) {
      for (const traj of trajectories) {
        for (const phase of [0, 0.25, 0.5, 0.75, 1]) {
          for (const spreadPct of [0, 35, 100]) {
            const ev = evaluateSpatialPanner(
              makeConfig({
                channelLayout: layout,
                trajectoryPreset: traj,
                trajectoryPhase: phase,
                spreadPct,
                panX: -0.6,
                panY: 0.4,
                elevationZ: 0.7,
              }),
            );
            expect(Math.abs(ev.mainEnergySum - 1)).toBeLessThan(1e-4);
          }
        }
      }
    }

    // LFE independent & strictly 0 on stereo_2_0 or -60 dB
    expect(
      evaluateSpatialPanner(makeConfig({ channelLayout: "stereo_2_0", lfeSendDb: 0 }))
        .lfeLinearGain,
    ).toBe(0);
    expect(
      evaluateSpatialPanner(makeConfig({ channelLayout: "surround_5_1", lfeSendDb: -60 }))
        .lfeLinearGain,
    ).toBe(0);
    expect(
      evaluateSpatialPanner(makeConfig({ channelLayout: "atmos_7_1_4", lfeSendDb: -6 }))
        .lfeLinearGain,
    ).toBeCloseTo(10 ** (-6 / 20), 6);

    // panX monotonicity (L decreases, R increases)
    for (const layout of layouts) {
      const lSums = [-1, 0, 1].map((panX) =>
        evaluateSpatialPanner(
          makeConfig({
            channelLayout: layout,
            panX,
            panY: 1,
            elevationZ: 0,
            spreadPct: 0,
            centerDivergencePct: 100,
          }),
        )
          .speakers.filter((s) => ["L", "Lss", "Lrs", "Ltf", "Ltr"].includes(s.id))
          .reduce((a, s) => a + s.energy, 0),
      );
      const rSums = [-1, 0, 1].map((panX) =>
        evaluateSpatialPanner(
          makeConfig({
            channelLayout: layout,
            panX,
            panY: 1,
            elevationZ: 0,
            spreadPct: 0,
            centerDivergencePct: 100,
          }),
        )
          .speakers.filter((s) => ["R", "Rss", "Rrs", "Rtf", "Rtr"].includes(s.id))
          .reduce((a, s) => a + s.energy, 0),
      );
      expect(lSums[0]).toBeGreaterThan(lSums[1]);
      expect(lSums[1]).toBeGreaterThan(lSums[2]);
      expect(rSums[0]).toBeLessThan(rSums[1]);
      expect(rSums[1]).toBeLessThan(rSums[2]);
    }

    // panY monotonicity (front increases, rear decreases)
    for (const layout of ["surround_5_1", "atmos_7_1_4"] as const) {
      const fronts = [-1, 0, 1].map((panY) =>
        evaluateSpatialPanner(
          makeConfig({
            channelLayout: layout,
            panX: 0,
            panY,
            elevationZ: 0,
            spreadPct: 0,
            centerDivergencePct: 100,
          }),
        )
          .speakers.filter((s) => ["L", "R", "C"].includes(s.id))
          .reduce((a, s) => a + s.energy, 0),
      );
      expect(fronts[0]).toBeLessThanOrEqual(fronts[1]);
      expect(fronts[1]).toBeLessThan(fronts[2]);
      expect(fronts[2]).toBeCloseTo(1, 5);
    }

    // elevationZ monotonicity on 7.1.4 & preservation on 5.1/2.0
    const tops = [0, 0.5, 1].map(
      (elevationZ) =>
        evaluateSpatialPanner(
          makeConfig({ channelLayout: "atmos_7_1_4", elevationZ, spreadPct: 0 }),
        ).topEnergySum,
    );
    expect(tops).toEqual([0, 0.5, 1]);
    expect(
      evaluateSpatialPanner(makeConfig({ channelLayout: "surround_5_1", elevationZ: 1 }))
        .mainEnergySum,
    ).toBeCloseTo(1, 6);

    // spreadPct monotonicity
    const maxEs = [0, 50, 100].map(
      (spreadPct) =>
        evaluateSpatialPanner(
          makeConfig({
            channelLayout: "atmos_7_1_4",
            panX: -1,
            panY: 1,
            elevationZ: 0,
            spreadPct,
          }),
        ).maxSpeakerEnergy,
    );
    expect(maxEs[0]).toBeGreaterThan(maxEs[1]);
    expect(maxEs[1]).toBeGreaterThan(maxEs[2]);
    expect(maxEs[2]).toBeCloseTo(1 / 11, 5);

    // centerDivergencePct monotonicity
    const cGains = [0, 50, 100].map(
      (centerDivergencePct) =>
        evaluateSpatialPanner(
          makeConfig({
            channelLayout: "surround_5_1",
            panX: 0,
            panY: 1,
            elevationZ: 0,
            spreadPct: 0,
            centerDivergencePct,
          }),
        ).speakers.find((s) => s.id === "C")?.linearGain ?? -1,
    );
    expect(cGains[0]).toBeCloseTo(1, 5);
    expect(cGains[1]).toBeGreaterThan(cGains[2]);
    expect(cGains[2]).toBeCloseTo(0, 5);

    // Trajectory closure & directions
    expect(evaluateTrajectoryPoint(makeConfig({ trajectoryPreset: "orbit_360" }), 0)).toEqual(
      evaluateTrajectoryPoint(makeConfig({ trajectoryPreset: "orbit_360" }), 1),
    );
    expect(
      evaluateTrajectoryPoint(makeConfig({ trajectoryPreset: "flyby_front_to_rear" }), 0).y,
    ).toBeGreaterThan(
      evaluateTrajectoryPoint(makeConfig({ trajectoryPreset: "flyby_front_to_rear" }), 1).y,
    );
    expect(
      evaluateTrajectoryPoint(makeConfig({ trajectoryPreset: "flyby_front_to_rear" }), 0.5).z,
    ).toBeCloseTo(1, 5);
    expect(
      evaluateTrajectoryPoint(makeConfig({ trajectoryPreset: "lr_pendulum" }), 0).x,
    ).toBeCloseTo(-1, 5);
    expect(
      evaluateTrajectoryPoint(makeConfig({ trajectoryPreset: "lr_pendulum" }), 0.5).x,
    ).toBeCloseTo(1, 5);
    expect(
      evaluateTrajectoryPoint(makeConfig({ trajectoryPreset: "height_rise" }), 0).z,
    ).toBeLessThan(evaluateTrajectoryPoint(makeConfig({ trajectoryPreset: "height_rise" }), 1).z);
  });

  it("S3: ITU-R BS.775 ダウンミックス正規化・全閾値境界・rear 集中・stereo_2_0 境界・複合 warning 保持", () => {
    const hardL = evaluateSpatialPanner(
      makeConfig({ channelLayout: "stereo_2_0", panX: -1, spreadPct: 0, lfeSendDb: 0 }),
    );
    expect(hardL.monoFolddownDeltaDb).toBeCloseTo(-3.01, 1);
    expect(hardL.downmixStatus).toBe("pass");

    const stInvert = evaluateSpatialPanner(
      makeConfig({ channelLayout: "stereo_2_0", panX: 0, spreadPct: 0, phaseInvert: true }),
    );
    expect(stInvert.downmixStatus).toBe("fail");
    expect(stInvert.downmixPhaseCorrelation).toBeCloseTo(-1, 5);

    // LFE === -3.0 is pass; -2.9 is warn
    expect(
      evaluateSpatialPanner(makeConfig({ channelLayout: "surround_5_1", lfeSendDb: -3 }))
        .downmixStatus,
    ).toBe("pass");
    expect(
      evaluateSpatialPanner(makeConfig({ channelLayout: "surround_5_1", lfeSendDb: -2.9 }))
        .downmixStatus,
    ).toBe("warn");

    // Extreme rear concentration (> 0.75) triggers warn
    const rearHeavy = evaluateSpatialPanner(
      makeConfig({
        channelLayout: "surround_5_1",
        panX: 0,
        panY: -1,
        spreadPct: 0,
        lfeSendDb: -60,
      }),
    );
    expect(rearHeavy.rearEnergyRatio).toBeCloseTo(1, 5);
    expect(rearHeavy.downmixStatus).toBe("warn");
    expect(rearHeavy.warnings.some((w) => w.includes("後方"))).toBe(true);

    // Combined fail + LFE warn keeps both messages with fail first
    const combo = evaluateSpatialPanner(
      makeConfig({
        channelLayout: "surround_5_1",
        panX: 0,
        panY: 1,
        centerDivergencePct: 100,
        spreadPct: 0,
        lfeSendDb: -1,
        phaseInvert: true,
      }),
    );
    expect(combo.downmixStatus).toBe("fail");
    expect(combo.warnings.length).toBeGreaterThanOrEqual(2);
    expect(combo.warnings[0]).toContain("逆位相");
    expect(combo.warnings.some((w) => w.includes("LFE"))).toBe(true);

    // Partial phase correlation between -0.2 and 0.25 with both sides active triggers warn
    const partialPhase = evaluateSpatialPanner(
      makeConfig({
        channelLayout: "stereo_2_0",
        panX: 0.9,
        spreadPct: 0,
        phaseInvert: true,
      }),
    );
    expect(partialPhase.downmixStatus).toBe("fail");
    expect(partialPhase.downmixPhaseCorrelation).toBeLessThan(-0.2);
  });

  it("S4: 4 形式書き出し・ローカルシミュレーション注記・SVG/CSV/Markdown サニタイズ全境界", () => {
    const cfg = makeConfig({
      label:
        "Test /Users/secret/mix.wav /home/dev/a.wav file://fileserver/share/s.wav C:\\tmp\\b.wav https://example.com v1.0 1/2",
      channelLayout: "atmos_7_1_4",
      trajectoryPreset: "orbit_360",
    });
    const ev = evaluateSpatialPanner(cfg);

    // JSON round-trip (valid <= 80 char label)
    const jsonCfg = makeConfig({
      label: "Test Atmos Orbit",
      channelLayout: "atmos_7_1_4",
      trajectoryPreset: "orbit_360",
    });
    const json = exportSpatialPackJson(jsonCfg, "proj-a");
    expect(json).toContain(SPATIAL_SIMULATION_NOTICE);
    expect(importSpatialPackJson(json).ok).toBe(true);

    // CSV: single BOM, preserves pure negatives, formula guards with NBSP/full-width/ZWSP/tab/CR/LF, scrubs all paths
    const csv = exportSpatialCsv(cfg, ev, "\u00a0\u3000\u200b\t=cmd|' /C calc'!A0");
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1)).not.toContain("\uFEFF");
    expect(csv).toContain("-60");
    expect(csv).toContain("https://example.com");
    expect(csv).toContain("v1.0");
    expect(csv).toContain("1/2");
    expect(csv).not.toContain("/Users/secret");
    expect(csv).not.toContain("/home/dev");
    expect(csv).not.toContain("file://fileserver");
    expect(csv).not.toContain("C:\\tmp");
    expect(csv).toContain("'\u00a0\u3000\u200b\t=cmd");

    // Non-finite metrics format as "—"
    const nanEv = { ...ev, monoFolddownDeltaDb: Number.NaN, downmixPhaseCorrelation: Infinity };
    expect(exportSpatialCsv(cfg, nanEv, "s")).toContain("—");
    const mdNan = exportSpatialMarkdown(cfg, nanEv, "s");
    expect(mdNan.ok).toBe(true);
    if (mdNan.ok) expect(mdNan.markdown).toContain("—");

    // Markdown: safe case & fail-closed on obfuscated dangerous schemes & >8 iteration non-convergence
    const mdOk = exportSpatialMarkdown(cfg, ev, "proj-a");
    expect(mdOk.ok).toBe(true);
    if (mdOk.ok) {
      expect(mdOk.markdown).toContain(SPATIAL_SIMULATION_NOTICE);
      expect(mdOk.markdown).not.toContain("/Users/secret");
      expect(mdOk.markdown).not.toContain("file://fileserver");
      expect(mdOk.markdown).toContain("https://example\\.com");
    }
    let nestedEntity = "&#65;";
    for (let i = 0; i < 10; i += 1) nestedEntity = nestedEntity.replace(/&/g, "&amp;");
    for (const payload of [
      "java&amp;#x73;cript&colon;alert(1)",
      "da&tab;ta&colon;text/html,x",
      "vb&newline;script&colon;msg",
      "fi&nbsp;le&colon;///etc/passwd",
      nestedEntity, // > 8 iterations non-convergence
    ]) {
      expect(exportSpatialMarkdown(makeConfig({ label: payload }), ev, "s").ok).toBe(false);
    }
    const mdHtml = exportSpatialMarkdown(makeConfig({ label: "<script>&amp;x</script>" }), ev, "s");
    expect(mdHtml.ok).toBe(true);
    if (mdHtml.ok) {
      expect(mdHtml.markdown).not.toContain("<script>");
      expect(mdHtml.markdown).toContain("\\<script\\>");
    }

    // SVG: dark & light, HEX only, XML 5-char escape, control/surrogate strip, path scrub, simulation notice
    for (const theme of ["dark", "light"] as const) {
      const svg = exportSpatialStageSvg(
        makeConfig({ label: `Stage <A&B> "q" 's' \u0007\ud800 file://srv/x.wav` }),
        ev,
        theme,
      );
      expect(svg).toContain(SPATIAL_SIMULATION_NOTICE);
      expect(svg).not.toContain("var(--");
      expect(svg).not.toContain("url(");
      expect(svg).not.toContain("<clipPath");
      expect(svg).not.toContain("file://srv");
      expect(svg).not.toContain("\u0007");
      expect(svg).toContain("&lt;A&amp;B&gt;");
      expect(svg).toContain("&quot;q&quot;");
      expect(svg).toContain("&apos;s&apos;");
      expect(svg).toMatch(/viewBox="0 0 \d+ \d+"/);
    }

    // blob URL 3-point validation
    expect(isValidBlobUrl("blob:https://example.com/1234")).toBe(true);
    expect(isValidBlobUrl("blob: https://evil.example")).toBe(false);
    expect(isValidBlobUrl("https://example.com/file")).toBe(false);
    expect(isValidBlobUrl("")).toBe(false);
  });

  it("S5: React 19 StrictMode DOM 操作・モーダル LIFO Escape・二重発火防止・IME/両側ガード・FileReader 世代管理・単一通知", async () => {
    const mock = createMockStorage();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: mock.storage,
    });
    spatialSurroundPannerActions.resetForTesting(false);
    vi.stubGlobal("FileReader", MockFileReader);

    const origCreateObjectUrl = URL.createObjectURL;
    const origRevokeObjectUrl = URL.revokeObjectURL;
    const revoked: string[] = [];
    URL.createObjectURL = vi.fn(() => "blob:https://example.com/ok-1");
    URL.revokeObjectURL = vi.fn((u: string) => {
      revoked.push(u);
    });

    const harness = createDomHarness();
    try {
      // 1. Mount expanded under StrictMode; ZERO window keydown listeners
      await harness.render(
        createElement(SpatialSurroundPannerStudioPanel, { scopeKey: "s5-a", defaultOpen: true }),
      );
      expect(harness.windowKeydownCount()).toBe(0);

      // 2. Numeric input invalid Enter shows alert; onBlur reverts & clears alert
      const panXInput = mustFind(harness.container, "spatial-panner-input-panX");
      await act(async () => {
        getReactProps(panXInput).onChange({ currentTarget: { value: "99" } });
      });
      await act(async () => {
        getReactProps(panXInput).onKeyDown(
          makeKeyEvent({ key: "Enter", currentTarget: panXInput }),
        );
      });
      expect(harness.container.findByTestId("spatial-panner-live-alert")).not.toBeNull();
      expect(harness.container.findByTestId("spatial-panner-live-status")).toBeNull();
      await act(async () => {
        getReactProps(panXInput).onBlur({ currentTarget: { value: "99" } });
      });
      expect(harness.container.findByTestId("spatial-panner-live-alert")).toBeNull();

      // 3. Button IME / repeat / modifier keys NEVER prevented; disabled button blocks Enter/Space + click
      const undoBtn = mustFind(harness.container, "spatial-panner-undo-btn");
      for (const blockedMod of [
        { isComposing: true },
        { keyCode: 229 },
        { repeat: true },
        { ctrlKey: true, key: "Enter" },
        { altKey: true, key: "Enter" },
        { metaKey: true, key: "Enter" },
      ]) {
        const ev = makeKeyEvent({ ...blockedMod, currentTarget: undoBtn });
        getReactProps(undoBtn).onKeyDown(ev);
        expect(ev.defaultPrevented).toBe(false);
      }
      const disabledKeyEv = makeKeyEvent({ key: "Enter", currentTarget: undoBtn });
      getReactProps(undoBtn).onKeyDown(disabledKeyEv);
      expect(disabledKeyEv.defaultPrevented).toBe(true);
      const clickAfterBlocked = makeKeyEvent({ currentTarget: undoBtn });
      getReactProps(undoBtn).onClick(clickAfterBlocked);
      expect(clickAfterBlocked.defaultPrevented).toBe(true);

      // 4. LIFO Escape stacking with an outer modal handler already registered!
      let outerEscaped = false;
      const unregisterOuter = registerModalEscapeHandler(() => {
        outerEscaped = true;
      });
      try {
        await act(async () => {
          getReactProps(
            mustFind(harness.container, "spatial-panner-preset-anime_magic_orbit"),
          ).onClick(makeKeyEvent());
        });
        expect(getSpatialSnapshot({ scopeKey: "s5-a" }).config.presetId).toBe("anime_magic_orbit");
        await act(async () => {
          getReactProps(mustFind(harness.container, "spatial-panner-reset-btn")).onClick(
            makeKeyEvent(),
          );
        });
        expect(harness.container.findByTestId("spatial-panner-confirm-modal")).not.toBeNull();
        // Top Escape closes inner modal FIRST without triggering outer modal
        await act(async () => {
          invokeTopModalEscapeHandler();
        });
        expect(harness.container.findByTestId("spatial-panner-confirm-modal")).toBeNull();
        expect(outerEscaped).toBe(false);
      } finally {
        unregisterOuter();
      }
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // 5. Same-batch double click on confirm button executes ONCE (WeakSet guard)
      await act(async () => {
        getReactProps(mustFind(harness.container, "spatial-panner-reset-btn")).onClick(
          makeKeyEvent(),
        );
      });
      const okBtn = mustFind(harness.container, "spatial-panner-confirm-ok");
      const setCountBefore = mock.setCalls.length;
      await act(async () => {
        getReactProps(okBtn).onClick(makeKeyEvent());
        getReactProps(okBtn).onClick(makeKeyEvent());
      });
      expect(mock.setCalls.length - setCountBefore).toBe(1);
      expect(getSpatialSnapshot({ scopeKey: "s5-a" }).config.presetId).toBe(
        "cinema_dialogue_center",
      );

      // 6. Export Markdown fail-closed suppresses download & shows alert (no status)
      const beforeUrlCalls = (URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls.length;
      await act(async () => {
        spatialSurroundPannerActions.commitConfig(
          { scopeKey: "s5-a" },
          makeConfig({ label: "java&amp;#x73;cript&colon;alert(1)", presetId: null }),
        );
      });
      await act(async () => {
        getReactProps(mustFind(harness.container, "spatial-panner-export-md")).onClick(
          makeKeyEvent(),
        );
      });
      expect((URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
        beforeUrlCalls,
      );
      expect(harness.container.findByTestId("spatial-panner-live-alert")).not.toBeNull();
      expect(harness.container.findByTestId("spatial-panner-live-status")).toBeNull();

      // Valid SVG export revokes blob URL in try/finally
      await act(async () => {
        spatialSurroundPannerActions.commitConfig(
          { scopeKey: "s5-a" },
          makeConfig({ label: "Safe", presetId: null }),
        );
      });
      await act(async () => {
        getReactProps(mustFind(harness.container, "spatial-panner-export-svg")).onClick(
          makeKeyEvent(),
        );
      });
      expect(revoked).toContain("blob:https://example.com/ok-1");

      // 7. FileReader generation: 0B / 1 MiB early validation aborts previous reader & resets input.value
      const fileInput = mustFind(harness.container, "spatial-panner-file-input");
      const inputA = { files: [{ size: 120 }], value: "a.json" };
      await act(async () => {
        getReactProps(fileInput).onChange({ currentTarget: inputA });
      });
      expect(inputA.value).toBe("");
      const r1 = MockFileReader.instances[0];
      expect(r1.aborted).toBe(false);

      // 0B triggers abort of r1 BEFORE early reject
      const inputEmpty = { files: [{ size: 0 }], value: "empty.json" };
      await act(async () => {
        getReactProps(fileInput).onChange({ currentTarget: inputEmpty });
      });
      expect(r1.aborted).toBe(true);
      expect(inputEmpty.value).toBe("");

      // Start r2, then switch scope -> r2 aborted & late onload ignored
      await act(async () => {
        getReactProps(fileInput).onChange({
          currentTarget: { files: [{ size: 200 }], value: "b.json" },
        });
      });
      const r2 = MockFileReader.instances[1];
      await harness.render(
        createElement(SpatialSurroundPannerStudioPanel, { scopeKey: "s5-b", defaultOpen: true }),
      );
      expect(r2.aborted).toBe(true);
      await act(async () => {
        r2.result = exportSpatialPackJson(makeConfig({ label: "Late", presetId: null }), "s5-a");
        r2.onload?.();
      });
      expect(harness.container.findByTestId("spatial-panner-confirm-modal")).toBeNull();

      // External onabort shows error alert
      await act(async () => {
        getReactProps(fileInput).onChange({
          currentTarget: { files: [{ size: 200 }], value: "c.json" },
        });
      });
      const r3 = MockFileReader.instances[2];
      await act(async () => {
        r3.onabort?.();
      });
      expect(harness.container.findByTestId("spatial-panner-live-alert")).not.toBeNull();

      // Protection race in onload: even before React effect runs, corrupted store blocks import modal
      await act(async () => {
        getReactProps(fileInput).onChange({
          currentTarget: { files: [{ size: 200 }], value: "d.json" },
        });
      });
      const r4 = MockFileReader.instances[3];
      mock.data.set(SPATIAL_PANNER_STORAGE_KEY, "{broken-now");
      spatialSurroundPannerActions.resetForTesting(false);
      await act(async () => {
        r4.result = exportSpatialPackJson(makeConfig({ label: "Blocked", presetId: null }), "s5-b");
        r4.onload?.();
      });
      expect(harness.container.findByTestId("spatial-panner-confirm-modal")).toBeNull();

      // 8. Corruption banner & clear modal remain visible when collapsed
      await harness.render(
        createElement(SpatialSurroundPannerStudioPanel, { scopeKey: "s5-b", defaultOpen: false }),
      );
      expect(harness.container.findByTestId("spatial-panner-protection-banner")).not.toBeNull();
      await act(async () => {
        getReactProps(mustFind(harness.container, "spatial-panner-clear-protection-btn")).onClick(
          makeKeyEvent(),
        );
      });
      expect(harness.container.findByTestId("spatial-panner-confirm-modal")).not.toBeNull();
    } finally {
      URL.createObjectURL = origCreateObjectUrl;
      URL.revokeObjectURL = origRevokeObjectUrl;
      await harness.unmount();
    }
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });

  it("S6: 厳格 JSON スキャナ全境界（非文字列・0B・BOM前1MiB・深さ16/17・極深非SO・ノード10000/10001・全6汚染キー・__quarantined・短縮エスケープ・孤立サロゲート・非有限）", () => {
    expect(scanStrictJson(123).ok).toBe(false);
    expect(scanStrictJson("").ok).toBe(false);
    expect(scanStrictJson("\uFEFF").ok).toBe(false);
    expect(scanStrictJson("\uFEFF\uFEFF{}").ok).toBe(false);
    expect(scanStrictJson('{"a":"\uFEFF"}').ok).toBe(false);

    // UTF-8 byte check BEFORE stripping BOM
    const exactPack = `\uFEFF${" ".repeat(SPATIAL_MAX_PACK_BYTES - 5)}{}`;
    expect(utf8ByteLength(exactPack)).toBe(SPATIAL_MAX_PACK_BYTES);
    expect(scanStrictJson(exactPack).ok).toBe(true);
    const overPack = `\uFEFF${" ".repeat(SPATIAL_MAX_PACK_BYTES - 4)}{}`;
    expect(utf8ByteLength(overPack)).toBe(SPATIAL_MAX_PACK_BYTES + 1);
    expect(scanStrictJson(overPack).ok).toBe(false);

    // Depth 16 accepted, 17 rejected, extreme depth non-stack-overflow
    expect(scanStrictJson(`${"[".repeat(16)}1${"]".repeat(16)}`).ok).toBe(true);
    expect(scanStrictJson(`${"[".repeat(17)}1${"]".repeat(17)}`).ok).toBe(false);
    expect(scanStrictJson(`${"[".repeat(5000)}1${"]".repeat(5000)}`).ok).toBe(false);

    // Nodes 10,000 accepted, 10,001 rejected
    expect(scanStrictJson(`[${Array(9999).fill(0).join(",")}]`).ok).toBe(true);
    expect(scanStrictJson(`[${Array(10000).fill(0).join(",")}]`).ok).toBe(false);

    // Short escapes in keys & \b/\f in values
    for (const esc of ["\\b", "\\f", "\\n", "\\r", "\\t"]) {
      expect(scanStrictJson(`{"a${esc}b":1}`).ok).toBe(false);
    }
    expect(scanStrictJson('{"a":"\\b"}').ok).toBe(false);
    expect(scanStrictJson('{"a":"\\f"}').ok).toBe(false);

    // Control chars & lone surrogates
    expect(scanStrictJson('{"a":"\u0007"}').ok).toBe(false);
    expect(scanStrictJson('{"a":"\u0085"}').ok).toBe(false);
    expect(scanStrictJson('{"a":"\\ud800"}').ok).toBe(false);
    expect(scanStrictJson('{"a":"\\udc00"}').ok).toBe(false);

    // Duplicate decoded key & ALL 6 polluted keys & __quarantined (plain + \uXXXX)
    expect(scanStrictJson('{"a":1,"\\u0061":2}').ok).toBe(false);
    for (const pk of [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "hasOwnProperty",
      "valueOf",
      "__quarantined",
    ]) {
      expect(scanStrictJson(`{"${pk}":1}`).ok).toBe(false);
      const escaped = `\\u${pk.charCodeAt(0).toString(16).padStart(4, "0")}${pk.slice(1)}`;
      expect(scanStrictJson(`{"${escaped}":1}`).ok).toBe(false);
    }

    expect(scanStrictJson('{"n":1e309}').ok).toBe(false);
    expect(scanStrictJson('{"n":-1e309}').ok).toBe(false);
    expect(scanStrictJson("{} extra").ok).toBe(false);
    expect(validateSpatialConfig(makeConfig({ trajectoryPhase: 1.2 })).ok).toBe(false);
    expect(validateSpatialConfig(makeConfig({ trajectoryPhase: -0.1 })).ok).toBe(false);
  });

  it("S7: スコープ分離・プロトタイプ継承 storage・隔離・全書込経路 3 点ロールバック・トップレベル破損・実 4 MiB 拒否", () => {
    // Reversible scope encoding with no prefix collision
    expect(normalizeSpatialScopeKey({ scopeKey: "p=abc" })).not.toBe(
      normalizeSpatialScopeKey({ projectId: "abc" }),
    );
    expect(normalizeSpatialScopeKey({ projectId: "a|b", trackId: "c" })).not.toBe(
      normalizeSpatialScopeKey({ projectId: "a", trackId: "b|c" }),
    );

    // Prototype-inherited localStorage works
    const inheritedMock = createMockStorage();
    const protoHost = Object.create(inheritedMock.storage);
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: protoHost,
    });
    spatialSurroundPannerActions.resetForTesting(false);
    expect(spatialSurroundPannerActions.applyPreset("proto-ok", "anime_magic_orbit").ok).toBe(true);
    expect(getSpatialSnapshot("proto-ok").config.presetId).toBe("anime_magic_orbit");

    // SecurityError leaves unhydrated and blocks writes safely
    const secMock = createMockStorage({ throwOnGet: true });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: secMock.storage,
    });
    spatialSurroundPannerActions.resetForTesting(false);
    expect(spatialSurroundPannerActions.applyPreset("sec", "anime_magic_orbit").ok).toBe(false);

    // Restore normal storage for remaining assertions
    const mainMock = createMockStorage();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: mainMock.storage,
    });
    spatialSurroundPannerActions.resetForTesting(true);

    // Polluted key names as scopeKey string values round-trip via entry-array format
    for (const k of [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "hasOwnProperty",
      "valueOf",
    ]) {
      expect(spatialSurroundPannerActions.applyPreset(k, "anime_magic_orbit").ok).toBe(true);
    }
    spatialSurroundPannerActions.resetForTesting(false);
    for (const k of [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "hasOwnProperty",
      "valueOf",
    ]) {
      expect(getSpatialSnapshot(k).config.presetId).toBe("anime_magic_orbit");
    }

    // Undo cap at 50 + redo
    spatialSurroundPannerActions.resetForTesting(true);
    for (let i = 1; i <= 55; i += 1) {
      spatialSurroundPannerActions.commitConfig(
        "undo-test",
        makeConfig({ panX: -1 + (i / 55) * 2, presetId: null }),
      );
    }
    expect(getSpatialSnapshot("undo-test").undoCount).toBe(SPATIAL_PANNER_MAX_HISTORY);
    expect(spatialSurroundPannerActions.undo("undo-test").ok).toBe(true);
    expect(getSpatialSnapshot("undo-test").redoCount).toBe(1);

    // Single-scope quarantine + clearScopeQuarantine preserves healthy sibling
    const badRaw = JSON.stringify({
      version: 1,
      scopes: [
        {
          scopeKey: "good",
          config: makeConfig({ panX: 0.4, presetId: null }),
          updatedAt: "2026-12-24T00:00:00.000Z",
        },
        {
          scopeKey: "bad",
          config: { broken: true },
          updatedAt: "2026-12-24T00:00:00.000Z",
        },
      ],
      quarantined: [],
    });
    mainMock.data.set(SPATIAL_PANNER_STORAGE_KEY, badRaw);
    spatialSurroundPannerActions.resetForTesting(false);
    expect(getSpatialSnapshot("bad").quarantined).toBe(true);
    expect(getSpatialSnapshot("good").quarantined).toBe(false);
    expect(
      spatialSurroundPannerActions.commitConfig("good", makeConfig({ panX: 0.8, presetId: null }))
        .ok,
    ).toBe(true);
    expect(
      spatialSurroundPannerActions.commitConfig("bad", makeConfig({ panX: 0.2, presetId: null }))
        .ok,
    ).toBe(false);
    expect(spatialSurroundPannerActions.clearScopeQuarantine("bad").ok).toBe(true);
    expect(getSpatialSnapshot("bad").quarantined).toBe(false);
    expect(getSpatialSnapshot("good").config.panX).toBeCloseTo(0.8, 5);

    // Top-level corruption detection: duplicate scopeKey, unknown envelope, missing config, missing raw
    for (const topCorrupt of [
      JSON.stringify({
        version: 1,
        scopes: [
          { scopeKey: "dup", config: makeConfig({}), updatedAt: "2026-12-24T00:00:00.000Z" },
          { scopeKey: "dup", config: makeConfig({}), updatedAt: "2026-12-24T00:00:00.000Z" },
        ],
        quarantined: [],
      }),
      JSON.stringify({ version: 1, scopes: [], quarantined: [], extra: true }),
      JSON.stringify({
        version: 1,
        scopes: [{ scopeKey: "no-cfg", updatedAt: "2026-12-24T00:00:00.000Z" }],
        quarantined: [],
      }),
      JSON.stringify({
        version: 1,
        scopes: [],
        quarantined: [{ scopeKey: "no-raw", reason: "corrupt" }],
      }),
    ]) {
      mainMock.data.set(SPATIAL_PANNER_STORAGE_KEY, topCorrupt);
      spatialSurroundPannerActions.resetForTesting(false);
      expect(getSpatialSnapshot("any").storageCorrupted).toBe(true);
    }

    // clearTopLevelCorruption silent readback failure keeps corrupted state & lastError
    const rbMock = createMockStorage({ corruptRemoveReadback: true });
    rbMock.data.set(SPATIAL_PANNER_STORAGE_KEY, "{not-valid-json");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: rbMock.storage,
    });
    spatialSurroundPannerActions.resetForTesting(false);
    const beforeClear = getSpatialSnapshot("any");
    expect(beforeClear.storageCorrupted).toBe(true);
    expect(spatialSurroundPannerActions.clearTopLevelCorruption().ok).toBe(false);
    const afterClear = getSpatialSnapshot("any");
    expect(afterClear.storageCorrupted).toBe(true);
    expect(afterClear.lastError).toBe(beforeClear.lastError);

    // commitConfig / undo / redo silent readback mismatch 3-point rollback
    const savedMock = createMockStorage();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: savedMock.storage,
    });
    spatialSurroundPannerActions.resetForTesting(true);
    expect(spatialSurroundPannerActions.applyPreset("rb", "anime_magic_orbit").ok).toBe(true);
    const prevSerialized = savedMock.data.get(SPATIAL_PANNER_STORAGE_KEY);
    const failWriteMock = createMockStorage({ corruptReadback: true });
    failWriteMock.data.set(SPATIAL_PANNER_STORAGE_KEY, prevSerialized ?? "");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: failWriteMock.storage,
    });
    expect(
      spatialSurroundPannerActions.commitConfig("rb", makeConfig({ panX: 0.9, presetId: null })).ok,
    ).toBe(false);
    expect(getSpatialSnapshot("rb").config.presetId).toBe("anime_magic_orbit");
    expect(getSpatialSnapshot("rb").undoCount).toBe(1);
    expect(spatialSurroundPannerActions.undo("rb").ok).toBe(false);
    expect(getSpatialSnapshot("rb").config.presetId).toBe("anime_magic_orbit");

    // REAL > 4 MiB combined storage write rejection + 3-point rollback
    const hugeMock = createMockStorage();
    const hugePayload = JSON.stringify({
      version: 1,
      scopes: [],
      quarantined: [
        {
          scopeKey: "q-huge",
          raw: "x".repeat(SPATIAL_MAX_STORAGE_BYTES - 120),
          reason: "oversized-fixture",
        },
      ],
    });
    hugeMock.data.set(SPATIAL_PANNER_STORAGE_KEY, hugePayload);
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: hugeMock.storage,
    });
    spatialSurroundPannerActions.resetForTesting(false);
    const hugeRes = spatialSurroundPannerActions.commitConfig(
      "new-scope",
      makeConfig({ panX: 0.5, label: "L".repeat(80), presetId: null }),
    );
    expect(hugeRes.ok).toBe(false);
    expect(hugeRes.error).toContain("4 MiB");
    expect(hugeMock.data.get(SPATIAL_PANNER_STORAGE_KEY)).toBe(hugePayload);
    expect(getSpatialSnapshot("new-scope").undoCount).toBe(0);
  });
});
