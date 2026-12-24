import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { CinemaCameraOpticsAovStudioPanel } from "../features/scene3d/CinemaCameraOpticsAovStudioPanel";
import {
  buildAovFogProfileSvg,
  buildCinemaCameraOpticsCsv,
  buildCinemaCameraOpticsJsonPack,
  buildCinemaCameraOpticsMarkdown,
  buildOpticsFrustumDofSvg,
  CINEMA_OPTICS_PRESETS,
  CINEMA_SENSORS,
  createDefaultCinemaCameraOpticsState,
  createStateFromPreset,
  DARK_SVG_PALETTE,
  escapeMarkdownCell,
  evaluateCinemaCameraOptics,
  LIGHT_SVG_PALETTE,
  measureUtf8Bytes,
  PACK_JSON_LIMITS,
  parseCinemaCameraOpticsJsonPack,
  STORAGE_JSON_LIMITS,
  sanitizeCsvCell,
  stripLocalPaths,
  validateCinemaCameraOpticsInput,
  validateStrictJsonText,
} from "../features/scene3d/cinemaCameraOpticsAovEngine";
import {
  createCinemaCameraOpticsAovStore,
  defaultCinemaCameraOpticsStore,
  encodeOpticsProjectTag,
  getOpticsDataKey,
  getOpticsQuarantineKey,
  MAX_OPTICS_HISTORY_STEPS,
} from "../features/scene3d/cinemaCameraOpticsAovStore";

// ---------- メモリストレージ & 軽量 DOM ハーネス ----------

function createMemoryStorage(overrides?: Partial<Storage>): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: overrides?.clear ?? (() => map.clear()),
    getItem:
      overrides?.getItem ?? ((key: string) => (map.has(key) ? (map.get(key) ?? null) : null)),
    key: overrides?.key ?? ((index: number) => Array.from(map.keys())[index] ?? null),
    removeItem: overrides?.removeItem ?? ((key: string) => map.delete(key)),
    setItem: overrides?.setItem ?? ((key: string, value: string) => map.set(key, String(value))),
  };
}

class MiniNode {
  nodeType = 3;
  parentNode: MiniElement | null = null;
  nodeValue: string;
  constructor(nodeType = 3, value = "") {
    this.nodeType = nodeType;
    this.nodeValue = value;
  }
  get textContent(): string {
    return this.nodeValue;
  }
  set textContent(v: string) {
    this.nodeValue = String(v ?? "");
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  childNodes: MiniNode[] = [];
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  type = "";
  files: Array<{ name: string; size: number }> | null = null;
  ownerDocument: MiniDocument;
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  clickCount = 0;

  constructor(tagName: string, ownerDocument: MiniDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, "");
    this.tagName = ns === "http://www.w3.org/1999/xhtml" ? tagName.toUpperCase() : tagName;
    this.namespaceURI = ns;
    this.ownerDocument = ownerDocument;
  }

  override get textContent(): string {
    return this.childNodes.map((n) => n.textContent).join("");
  }
  override set textContent(v: string) {
    this.childNodes = [];
    if (v) {
      const t = new MiniNode(3, String(v));
      t.parentNode = this;
      this.childNodes.push(t);
    }
  }
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }
  get options(): MiniElement[] {
    return this.childNodes.filter(
      (n): n is MiniElement => n instanceof MiniElement && n.tagName === "OPTION",
    );
  }
  selected = false;
  setAttribute(name: string, value: string) {
    const str = String(value);
    this.attributes.set(name, str);
    if (name === "value") this.value = str;
    if (name === "disabled") this.disabled = true;
    if (name === "type") this.type = str;
    if (name === "checked") this.checked = true;
  }
  setAttributeNS(_ns: string | null, name: string, value: string) {
    this.setAttribute(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? (this.attributes.get(name) ?? null) : null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
  }
  hasAttribute(name: string) {
    return this.attributes.has(name);
  }
  appendChild(child: MiniNode): MiniNode {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore(child: MiniNode, ref: MiniNode | null): MiniNode {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    const idx = ref ? this.childNodes.indexOf(ref) : -1;
    if (idx >= 0) this.childNodes.splice(idx, 0, child);
    else this.childNodes.push(child);
    return child;
  }
  removeChild(child: MiniNode): MiniNode {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  addEventListener(type: string, fn: (ev: unknown) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void) {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  dispatchEvent(ev: Record<string, unknown>): boolean {
    const type = String(ev.type);
    let defaultPrevented = false;
    let propagationStopped = false;
    const eventObj = {
      ...ev,
      target: ev.target ?? this,
      currentTarget: this,
      bubbles: ev.bubbles ?? true,
      cancelable: ev.cancelable ?? true,
      get defaultPrevented() {
        return defaultPrevented;
      },
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {
        propagationStopped = true;
      },
    };
    const bubbleChain: MiniElement[] = [];
    let cur: MiniElement | null = this;
    while (cur) {
      bubbleChain.push(cur);
      cur = cur.parentNode;
    }
    for (const el of bubbleChain) {
      if (propagationStopped) break;
      (eventObj as { currentTarget: MiniElement }).currentTarget = el;
      const list = el.listeners.get(type) ?? [];
      for (const fn of [...list]) {
        fn(eventObj);
      }
      if (!eventObj.bubbles) break;
    }
    return !defaultPrevented;
  }
  click() {
    this.clickCount += 1;
    if (this.disabled) return;
    const reactPropsKey = Object.keys(this).find((k) => k.startsWith("__reactProps$"));
    if (reactPropsKey) {
      const props = (this as unknown as Record<string, Record<string, unknown>>)[reactPropsKey];
      if (typeof props?.onClick === "function") {
        let dp = false;
        props.onClick({
          currentTarget: this,
          target: this,
          defaultPrevented: false,
          nativeEvent: { type: "click" },
          preventDefault() {
            dp = true;
          },
          stopPropagation() {},
          isDefaultPrevented: () => dp,
        });
        return;
      }
    }
    this.dispatchEvent({ type: "click", bubbles: true, cancelable: true });
  }
  getReactProps(): Record<string, unknown> | null {
    const k = Object.keys(this).find((key) => key.startsWith("__reactProps$"));
    return k ? ((this as unknown as Record<string, Record<string, unknown>>)[k] ?? null) : null;
  }
  byTestId(id: string): MiniElement | null {
    if (this.getAttribute("data-testid") === id) return this;
    for (const c of this.childNodes) {
      if (c instanceof MiniElement) {
        const found = c.byTestId(id);
        if (found) return found;
      }
    }
    return null;
  }
  allByRole(role: string): MiniElement[] {
    const out: MiniElement[] = [];
    if (this.getAttribute("role") === role) out.push(this);
    for (const c of this.childNodes) {
      if (c instanceof MiniElement) {
        out.push(...c.allByRole(role));
      }
    }
    return out;
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }
  contains(node: MiniNode | null): boolean {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
}

class MiniDocument {
  nodeType = 9;
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: unknown = null;
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  createdAnchors: MiniElement[] = [];

  constructor() {
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string) {
    const el = new MiniElement(tag, this);
    if (tag.toLowerCase() === "a") this.createdAnchors.push(el);
    return el;
  }
  createElementNS(ns: string, tag: string) {
    return new MiniElement(tag, this, ns);
  }
  createTextNode(text: string) {
    return new MiniNode(3, text);
  }
  createComment(text: string) {
    return new MiniNode(8, text);
  }
  addEventListener(type: string, fn: (ev: unknown) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void) {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
}

function installDomHarness() {
  const doc = new MiniDocument();
  const windowKeydownCalls: unknown[] = [];
  const win = {
    document: doc,
    addEventListener(type: string, fn: unknown) {
      if (type === "keydown") windowKeydownCalls.push(fn);
    },
    removeEventListener() {},
    navigator: { userAgent: "vitest" },
    HTMLElement: MiniElement,
    HTMLIFrameElement: class {},
    ShadowRoot: class {},
    SVGElement: MiniElement,
    Element: MiniElement,
    Node: MiniNode,
    Event: class {},
    MouseEvent: class {},
    KeyboardEvent: class {},
  };
  doc.defaultView = win;

  const g = globalThis as Record<string, unknown>;
  const savedKeys = [
    "window",
    "document",
    "Element",
    "HTMLElement",
    "HTMLIFrameElement",
    "ShadowRoot",
    "SVGElement",
    "Node",
    "IS_REACT_ACT_ENVIRONMENT",
    "URL",
    "FileReader",
    "DOMParser",
  ] as const;
  const saved = new Map<string, unknown>();
  for (const k of savedKeys) saved.set(k, g[k]);

  g.window = win;
  g.document = doc;
  g.Element = MiniElement;
  g.HTMLElement = MiniElement;
  g.HTMLIFrameElement = class {};
  g.ShadowRoot = class {};
  g.SVGElement = MiniElement;
  g.Node = MiniNode;
  g.IS_REACT_ACT_ENVIRONMENT = true;

  return {
    doc,
    win,
    windowKeydownCalls,
    restore() {
      for (const [k, v] of saved.entries()) {
        if (v === undefined) delete g[k];
        else g[k] = v;
      }
    },
  };
}

function assertWellFormedXml(svg: string): void {
  expect(svg.startsWith("<svg ")).toBe(true);
  expect(svg.endsWith("</svg>")).toBe(true);
  // 簡易 XML タグ整列検証（Node 標準環境でも parsererror 相当を厳密検出）
  const tagStack: string[] = [];
  const tagRe = /<\/?([a-zA-Z][\w:-]*)(?:\s[^<>]*?)?(\/?)>/g;
  let m: RegExpExecArray | null;
  while (true) {
    m = tagRe.exec(svg);
    if (!m) break;
    const isClose = m[0].startsWith("</");
    const isSelf = m[2] === "/";
    const name = m[1];
    if (isClose) {
      const top = tagStack.pop();
      expect(top).toBe(name);
    } else if (!isSelf) {
      tagStack.push(name);
    }
  }
  expect(tagStack).toEqual([]);
  // If browser/DOMParser exists, run it too
  if (typeof DOMParser !== "undefined") {
    const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
    expect(parsed.querySelector("parsererror")).toBeNull();
  }
}

describe("Issue #1369 シネマカメラ光学・DoF・ドリーズーム連動・AOV 合成整合スタジオ", () => {
  const roots: Root[] = [];
  const cleanups: Array<() => void> = [];

  afterEach(async () => {
    while (roots.length > 0) {
      const r = roots.pop();
      if (r) {
        await act(async () => {
          r.unmount();
        });
      }
    }
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    vi.useRealTimers();
  });

  it("S1: 5種センサー規格・画角・35mm水平換算・物理DoF・単調性・s<=fガード", () => {
    expect(CINEMA_SENSORS.map((s) => s.id)).toEqual([
      "super35",
      "full_frame",
      "mft",
      "imax_70mm",
      "super16",
    ]);

    for (const s of CINEMA_SENSORS) {
      const st = { ...createDefaultCinemaCameraOpticsState(), sensorId: s.id, focalLengthMm: 50 };
      const ev = evaluateCinemaCameraOptics(st);
      const rad = 180 / Math.PI;
      expect(ev.hfovDeg).toBeCloseTo(2 * Math.atan(s.widthMm / 100) * rad, 8);
      expect(ev.vfovDeg).toBeCloseTo(2 * Math.atan(s.heightMm / 100) * rad, 8);
      expect(ev.dfovDeg).toBeCloseTo(2 * Math.atan(s.diagonalMm / 100) * rad, 8);
      expect(ev.equiv35mmFocalMm).toBeCloseTo(50 * (36 / s.widthMm), 8);
    }

    // 焦点距離増加 → HFOV / VFOV / DFOV 厳密単調減少
    const focals = [14, 24, 35, 50, 85, 135, 200, 300];
    let prevH = Infinity;
    let prevV = Infinity;
    let prevD = Infinity;
    for (const f of focals) {
      const ev = evaluateCinemaCameraOptics({
        ...createDefaultCinemaCameraOpticsState(),
        focalLengthMm: f,
        focusDistanceM: 5,
      });
      expect(ev.hfovDeg).toBeLessThan(prevH);
      expect(ev.vfovDeg).toBeLessThan(prevV);
      expect(ev.dfovDeg).toBeLessThan(prevD);
      prevH = ev.hfovDeg;
      prevV = ev.vfovDeg;
      prevD = ev.dfovDeg;
    }

    // F値増加（絞る） → 近点単調減少・遠点/DoF 単調増加（無限遠遷移含む）
    const fStops = [1.4, 2.0, 2.8, 4.0, 5.6, 8.0, 11.0, 16.0, 22.0];
    let prevNear = Infinity;
    let prevFar = 0;
    let prevDof = 0;
    let sawInf = false;
    for (const n of fStops) {
      const ev = evaluateCinemaCameraOptics({
        ...createDefaultCinemaCameraOpticsState(),
        sensorId: "super35",
        focalLengthMm: 35,
        apertureFStop: n,
        focusDistanceM: 8.0,
        backgroundDistanceM: 40.0,
      });
      expect(ev.nearFocusM).toBeLessThan(prevNear);
      prevNear = ev.nearFocusM;
      if (ev.farFocusInfinite) {
        sawInf = true;
        expect(ev.farFocusM).toBeNull();
        expect(ev.dofWidthM).toBeNull();
      } else {
        expect(sawInf).toBe(false);
        expect(ev.farFocusM ?? 0).toBeGreaterThan(prevFar);
        expect(ev.dofWidthM ?? 0).toBeGreaterThan(prevDof);
        prevFar = ev.farFocusM ?? 0;
        prevDof = ev.dofWidthM ?? 0;
      }
    }
    expect(sawInf).toBe(true);

    // s <= f 境界（f=300mm, s=0.3m）→ 物理フォーカス不能 fail
    const impossible = evaluateCinemaCameraOptics({
      ...createDefaultCinemaCameraOpticsState(),
      focalLengthMm: 300,
      focusDistanceM: 0.3,
      backgroundDistanceM: 5.0,
    });
    expect(impossible.focusPhysicallyInvalid).toBe(true);
    expect(impossible.auditStatus).toBe("fail");
  });

  it("S2: ドリーズーム同期誤差<1e-6・背景倍率方向・AOV/フォグ厳密式・6種見本・相互検証境界", () => {
    const base = createStateFromPreset("vertigo_dolly_zoom");
    const evWide = evaluateCinemaCameraOptics({ ...base, focalLengthMm: 24 });
    const evBase = evaluateCinemaCameraOptics({ ...base, focalLengthMm: 35 });
    const evTele = evaluateCinemaCameraOptics({ ...base, focalLengthMm: 85 });

    for (const ev of [evWide, evBase, evTele]) {
      expect(ev.subjectWidthRatioError).toBeLessThan(1e-6);
    }
    expect(evWide.bgScaleRatio).toBeLessThan(1.0);
    expect(evBase.bgScaleRatio).toBeCloseTo(1.0, 12);
    expect(evTele.bgScaleRatio).toBeGreaterThan(1.0);
    expect(evTele.effectiveCameraDistanceM).toBeCloseTo(5.0 * (85 / 35), 8);

    // 6 種見本の厳密検算値＆入力境界全件通過確認
    expect(CINEMA_OPTICS_PRESETS).toHaveLength(6);
    for (const preset of CINEMA_OPTICS_PRESETS) {
      const st = createStateFromPreset(preset.id);
      const valid = validateCinemaCameraOpticsInput(st);
      expect(valid.ok).toBe(true);
      const ev = evaluateCinemaCameraOptics(st);
      expect(ev.auditStatus).toBe(preset.expectedStatus);
    }

    const ff = evaluateCinemaCameraOptics(createStateFromPreset("ff_portrait_85mm_f14"));
    expect(ff.rawWeightSum).toBeCloseTo(1.75, 10);
    expect(ff.totalCompositeEnergy).toBeCloseTo(0.7625, 10);

    const vertigo = evaluateCinemaCameraOptics(createStateFromPreset("vertigo_dolly_zoom"));
    expect(vertigo.effectiveCameraDistanceM).toBeCloseTo(5.0 * (85 / 35), 8);
    expect(vertigo.bgScaleRatio).toBeCloseTo(1.889, 2);

    const imax = evaluateCinemaCameraOptics(createStateFromPreset("imax_epic_wide"));
    expect(imax.farFocusInfinite).toBe(true);
    expect(imax.farFocusM).toBeNull();
    expect(imax.dofWidthM).toBeNull();

    // ドリーズーム極端距離 warn / fail
    const dollyWarn = evaluateCinemaCameraOptics({
      ...base,
      dollyBaseFocalMm: 20,
      dollyBaseDistanceM: 20,
      focalLengthMm: 120,
      backgroundDistanceM: 80,
    });
    expect(dollyWarn.effectiveCameraDistanceM).toBeCloseTo(120, 6);
    expect(dollyWarn.auditStatus).toBe("warn");

    const dollyFailHigh = evaluateCinemaCameraOptics({
      ...base,
      dollyBaseFocalMm: 12,
      dollyBaseDistanceM: 50,
      focalLengthMm: 200,
      backgroundDistanceM: 120,
    });
    expect(dollyFailHigh.effectiveCameraDistanceM).toBeGreaterThan(500);
    expect(dollyFailHigh.auditStatus).toBe("fail");

    const dollyFailLow = evaluateCinemaCameraOptics({
      ...base,
      dollyBaseFocalMm: 200,
      dollyBaseDistanceM: 1.0,
      focalLengthMm: 12,
      backgroundDistanceM: 20,
    });
    expect(dollyFailLow.effectiveCameraDistanceM).toBeLessThan(0.15);
    expect(dollyFailLow.auditStatus).toBe("fail");

    const s35 = evaluateCinemaCameraOptics(createStateFromPreset("s35_cinema_50mm"));
    expect(s35.rawWeightSum).toBeCloseTo(1.7, 10);
    expect(s35.totalCompositeEnergy).toBeCloseTo(0.785, 10);

    const warn = evaluateCinemaCameraOptics(createStateFromPreset("aov_overdrive_warn"));
    expect(warn.rawWeightSum).toBeCloseTo(2.1, 10);
    expect(warn.totalCompositeEnergy).toBeCloseTo(1.691, 10);

    const fail = evaluateCinemaCameraOptics(createStateFromPreset("optics_clip_fail"));
    expect(fail.rawWeightSum).toBeCloseTo(3.4, 10);
    expect(fail.totalCompositeEnergy).toBeCloseTo(3.38, 10);

    // 相互検証: parse/validate は拒否、evaluate は例外を投げず fail
    const badBg = {
      ...createDefaultCinemaCameraOpticsState(),
      focusDistanceM: 10,
      backgroundDistanceM: 5,
    };
    expect(validateCinemaCameraOpticsInput(badBg).ok).toBe(false);
    expect(parseCinemaCameraOpticsJsonPack(buildCinemaCameraOpticsJsonPack(badBg)).ok).toBe(false);
    expect(evaluateCinemaCameraOptics(badBg).auditStatus).toBe("fail");

    const badDollyBg = {
      ...base,
      dollyBaseDistanceM: 10,
      focusDistanceM: 5,
      backgroundDistanceM: 8,
    };
    expect(validateCinemaCameraOpticsInput(badDollyBg).ok).toBe(false);
    expect(evaluateCinemaCameraOptics(badDollyBg).bgGapInvalid).toBe(true);
    expect(evaluateCinemaCameraOptics(badDollyBg).auditStatus).toBe("fail");

    const badFog = { ...createDefaultCinemaCameraOpticsState(), zFogNearM: 30, zFogFarM: 20 };
    expect(validateCinemaCameraOpticsInput(badFog).ok).toBe(false);
    expect(evaluateCinemaCameraOptics(badFog).fogRangeInvalid).toBe(true);
    expect(evaluateCinemaCameraOptics(badFog).auditStatus).toBe("fail");
  });

  it("S3: 2種SVG(禁止要素/var/url/NaNゼロ)・CSV・Markdownサニタイズ", () => {
    const st = {
      ...createStateFromPreset("vertigo_dolly_zoom"),
      label: 'テスト & <script> "f/1.4" 1/48s v1.0 1/2',
    };
    const ev = evaluateCinemaCameraOptics(st);

    for (const pal of [DARK_SVG_PALETTE, LIGHT_SVG_PALETTE]) {
      for (const svg of [
        buildOpticsFrustumDofSvg(st, ev, pal),
        buildAovFogProfileSvg(st, ev, pal),
      ]) {
        expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
        expect(svg).toContain("viewBox=");
        expect(svg).not.toMatch(
          /var\(|url\(|<clipPath|<script|<foreignObject|<image|<use|href=|xlink:href=|style=|on\w+=|javascript:|data:|NaN|Infinity/i,
        );
        assertWellFormedXml(svg);
      }
    }
    const frustumSvg = buildOpticsFrustumDofSvg(st, ev, DARK_SVG_PALETTE);
    expect(frustumSvg).toContain(
      "<title>テスト &amp; &lt;script&gt; &quot;f/1.4&quot; 1/48s v1.0 1/2</title>",
    );

    // CSV: 単一 BOM・不可視スキップ (0x0020/0x2060)・\t/\r/\n 非スキップ・純負数保持（空白/制御付き負数はガード）
    const csv = buildCinemaCameraOpticsCsv(st, ev);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1)).not.toContain("\uFEFF");
    expect(sanitizeCsvCell("-1.25")).toBe("-1.25");
    expect(sanitizeCsvCell("\t-1.25")).toBe("'\t-1.25");
    expect(sanitizeCsvCell("\r-1.25")).toContain("'\r-1.25");
    expect(sanitizeCsvCell("\n-1.25")).toContain("'\n-1.25");
    expect(sanitizeCsvCell(" -1.25")).toBe("' -1.25");
    expect(sanitizeCsvCell("\uFEFF-1.25")).toBe("'\uFEFF-1.25");
    expect(sanitizeCsvCell(" \u2060=1+1")).toBe("' \u2060=1+1");
    expect(sanitizeCsvCell("\t=1+1")).toBe("'\t=1+1");
    expect(sanitizeCsvCell("\r=1+1")).toContain("'\r=1+1");
    expect(sanitizeCsvCell("\n=1+1")).toContain("'\n=1+1");
    expect(
      stripLocalPaths(
        "file:///Users/me/secret.json https://example.com f/1.4 f/2.8 1/48s v1.0 1/2",
      ),
    ).toBe("[local-path-removed] https://example.com f/1.4 f/2.8 1/48s v1.0 1/2");
    expect(stripLocalPaths("file:/Users/me")).not.toContain("fil[local-path-removed]");
    expect(validateCinemaCameraOpticsInput({ ...st, label: "a\uFEFFb" }).ok).toBe(false);
    expect(sanitizeCsvCell("file:///tmp/x.json =1+1")).toBe("[local-path-removed] =1+1");
    expect(sanitizeCsvCell("=1+1 file:///tmp/x.json")).toBe("'=1+1 [local-path-removed]");

    // Markdown: パス先除去→HTML 参照 8 回反復→fail-closed・危険スキーム遮断・< エスケープ・非有限 "—"
    const md = buildCinemaCameraOpticsMarkdown(
      { ...st, focalLengthMm: Number.NaN },
      { ...ev, hyperfocalM: Number.POSITIVE_INFINITY },
    );
    expect(md).not.toContain("NaN");
    expect(md).not.toContain("Infinity");
    expect(md).toContain("—");
    expect(escapeMarkdownCell("file:///Users/a/b.json")).toBe("[local-path-removed]");
    expect(escapeMarkdownCell("java&#x09;script&#58alert(1)")).toBe("[blocked-scheme]:alert(1)");
    expect(escapeMarkdownCell("j\u2060avascript&colon;alert(1)")).toBe("[blocked-scheme]:alert(1)");
    expect(escapeMarkdownCell("<img src=x>")).toBe("&lt;img src=x&gt;");
    const deeplyNestedEntity = `&${"amp;".repeat(12)}lt;`;
    expect(escapeMarkdownCell(deeplyNestedEntity)).toBe("[blocked-content]");
  });

  it("S4: 厳格 JSON スキャナ（BOM前1MiB・単一BOM・深さ16/17・非再帰極深・汚染6種・重複・__quarantined・1e309）", () => {
    const pack = buildCinemaCameraOpticsJsonPack(createDefaultCinemaCameraOpticsState());
    expect(parseCinemaCameraOpticsJsonPack(pack).ok).toBe(true);
    expect(parseCinemaCameraOpticsJsonPack(`\uFEFF${pack}`).ok).toBe(true);

    // 1 MiB 境界（BOM 3 bytes + '{"a":""}' 8 bytes = 11 bytes オーバーヘッド）
    const exact1M = `\uFEFF{"a":"${"x".repeat(1_048_576 - 11)}"}`;
    expect(measureUtf8Bytes(exact1M)).toBe(1_048_576);
    expect(validateStrictJsonText(exact1M, PACK_JSON_LIMITS).ok).toBe(true);
    const over1M = `\uFEFF{"a":"${"x".repeat(1_048_576 - 10)}"}`;
    expect(measureUtf8Bytes(over1M)).toBe(1_048_577);
    expect(validateStrictJsonText(over1M, PACK_JSON_LIMITS).ok).toBe(false);

    // BOM のみ / 二重 BOM / 本文生・エスケープ \uFEFF
    expect(validateStrictJsonText("\uFEFF", PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText(`\uFEFF\uFEFF${pack}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText(`{"a":"\uFEFF"}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText(`{"a":"\\uFEFF"}`, PACK_JSON_LIMITS).ok).toBe(false);

    // 深さ 16 葉あり受理 / 深さ 17 拒否 / 未閉鎖超過即拒否 / 極深非 SO
    const makeNested = (depth: number) => `${'{"a":'.repeat(depth)}1${"}".repeat(depth)}`;
    expect(validateStrictJsonText(makeNested(16), PACK_JSON_LIMITS).ok).toBe(true);
    expect(validateStrictJsonText(makeNested(17), PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText('{"a":'.repeat(20), PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText('{"a":'.repeat(50_000), PACK_JSON_LIMITS).ok).toBe(false);

    // ノード上限 10,000（ルート {} = 1, 配列 [] = 1, 要素 9,998 → 合計 10,000 受理 / 9,999 → 10,001 拒否）
    const arrExact = `{"x":[${"1,".repeat(9_997)}1]}`;
    expect(validateStrictJsonText(arrExact, PACK_JSON_LIMITS).ok).toBe(true);
    const arrOver = `{"x":[${"1,".repeat(9_998)}1]}`;
    expect(validateStrictJsonText(arrOver, PACK_JSON_LIMITS).ok).toBe(false);

    // 値では \n / \r / \t 復号許可（整形済み rawPayload 対応）、\b / \f 拒否、キー短縮 5 種すべて拒否
    expect(validateStrictJsonText(`{"a":"line1\\nline2\\r\\tend"}`, PACK_JSON_LIMITS).ok).toBe(
      true,
    );
    for (const esc of ["\\b", "\\f", "\\n", "\\r", "\\t"]) {
      expect(validateStrictJsonText(`{"a${esc}b":1}`, PACK_JSON_LIMITS).ok).toBe(false);
    }
    expect(validateStrictJsonText(`{"a":"\\b"}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText(`{"a":"\\f"}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText(`{"a":"\x00"}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText(`{"a":"\\u0000"}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText(`{"a":"\\u007f"}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText(`{"a":"\uD800"}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText(`{"a":"\\uD800"}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText(`{"a":"\\uD83D\\uDE00"}`, PACK_JSON_LIMITS).ok).toBe(true);
    expect(validateStrictJsonText(`{"a":1,"\\u0061":2}`, PACK_JSON_LIMITS).ok).toBe(false);

    // 未知キー・非 boolean・-1e309 / NaN / Infinity
    expect(validateStrictJsonText(`{"a":-1e309}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText(`{"a":NaN}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText(`{"a":Infinity}`, PACK_JSON_LIMITS).ok).toBe(false);
    const parsedPack = JSON.parse(pack) as Record<string, unknown>;
    expect(parseCinemaCameraOpticsJsonPack(JSON.stringify({ ...parsedPack, extra: 1 })).ok).toBe(
      false,
    );
    const badBool = {
      ...parsedPack,
      state: { ...(parsedPack.state as Record<string, unknown>), dollyZoomEnabled: "yes" },
    };
    expect(parseCinemaCameraOpticsJsonPack(JSON.stringify(badBool)).ok).toBe(false);

    // 汚染キー 6 種（\uXXXX 含む） & __quarantined（ネスト・エスケープ含む）
    for (const k of [
      "__proto__",
      "constructor",
      "prototype",
      "hasOwnProperty",
      "toString",
      "valueOf",
    ]) {
      const escapedFirst = `\\u00${k.charCodeAt(0).toString(16)}${k.slice(1)}`;
      expect(validateStrictJsonText(`{"${escapedFirst}":1}`, PACK_JSON_LIMITS).ok).toBe(false);
    }
    expect(validateStrictJsonText(`{"nested":{"__quarantined":true}}`, PACK_JSON_LIMITS).ok).toBe(
      false,
    );
    expect(validateStrictJsonText(`{"\\u005f\\u005fquarantined":true}`, PACK_JSON_LIMITS).ok).toBe(
      false,
    );

    // 末尾ゴミ / 不正数値 / 1e309
    expect(validateStrictJsonText(`{"a":1} trailing`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText(`{"a":01}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText(`{"a":+1}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText(`{"a":1.}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText(`{"a":1e+}`, PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText(`{"a":1e309}`, PACK_JSON_LIMITS).ok).toBe(false);
  });

  it("S5: ストア永続化（可逆タグ・50段Undo/Redo・隔離キー復元＆解除往復・両キー3点ロールバック・SSR安全）", () => {
    // 可逆タグ衝突ゼロ
    const tags = new Set([
      encodeOpticsProjectTag(null),
      encodeOpticsProjectTag(undefined),
      encodeOpticsProjectTag(""),
      encodeOpticsProjectTag("null"),
      encodeOpticsProjectTag("a:b"),
      encodeOpticsProjectTag("a_b"),
    ]);
    expect(tags.size).toBe(6);

    // SSR 安全（storage === null）
    const ssrStore = createCinemaCameraOpticsAovStore(null);
    expect(ssrStore.getSnapshot("p1").hydrated).toBe(true);
    expect(ssrStore.commitMutation("p1", () => createStateFromPreset("imax_epic_wide")).ok).toBe(
      true,
    );

    // 未ハイドレート早期拒否
    const unhydratedStore = createCinemaCameraOpticsAovStore(createMemoryStorage());
    expect(
      unhydratedStore.commitMutation("p1", () => createStateFromPreset("imax_epic_wide")).ok,
    ).toBe(false);

    // 50 段 Undo/Redo・51 件目最古破棄・同値非積載・Redo クリア
    const mem = createMemoryStorage();
    const store = createCinemaCameraOpticsAovStore(mem);
    store.hydrateFromStorage("p1");
    for (let i = 1; i <= 55; i += 1) {
      expect(store.commitMutation("p1", (prev) => ({ ...prev, focalLengthMm: 20 + i })).ok).toBe(
        true,
      );
    }
    expect(store.getSnapshot("p1").undoCount).toBe(MAX_OPTICS_HISTORY_STEPS);
    // 同値変更は履歴・Redo 非変更、新規変更で Redo クリア
    expect(store.undo("p1").ok).toBe(true);
    expect(store.getSnapshot("p1").redoCount).toBe(1);
    const sameRes = store.commitMutation("p1", (prev) => ({ ...prev }));
    expect(sameRes.ok).toBe(true);
    expect(store.getSnapshot("p1").redoCount).toBe(1);
    expect(store.commitMutation("p1", (prev) => ({ ...prev, focalLengthMm: 120 })).ok).toBe(true);
    expect(store.getSnapshot("p1").redoCount).toBe(0);

    // 不在キー (prevRaw === null) の commitMutation 失敗ロールバック → removeItem 復元（"null" 非書込）
    const absentBacking = createMemoryStorage();
    const removedKeys: string[] = [];
    let throwOnWrite = false;
    let throwOnRollback = false;
    const flakyAbsent = createMemoryStorage({
      getItem: (k: string) => absentBacking.getItem(k),
      setItem: (k: string, v: string) => {
        if (throwOnWrite) {
          throwOnWrite = false;
          absentBacking.setItem(k, "PARTIAL");
          throw new Error("quota");
        }
        absentBacking.setItem(k, v);
      },
      removeItem: (k: string) => {
        removedKeys.push(k);
        if (throwOnRollback) throw new Error("secondary-error");
        absentBacking.removeItem(k);
      },
    });
    const absStore = createCinemaCameraOpticsAovStore(flakyAbsent);
    absStore.hydrateFromStorage("p-abs");
    throwOnWrite = true;
    expect(absStore.commitMutation("p-abs", () => createStateFromPreset("imax_epic_wide")).ok).toBe(
      false,
    );
    expect(removedKeys).toContain(getOpticsDataKey("p-abs"));
    expect(absentBacking.getItem(getOpticsDataKey("p-abs"))).toBeNull();
    // 二次例外耐性（removeItem も投げるケース）
    throwOnWrite = true;
    throwOnRollback = true;
    expect(absStore.commitMutation("p-abs", () => createStateFromPreset("imax_epic_wide")).ok).toBe(
      false,
    );
    expect(absStore.getSnapshot("p-abs").state.presetId).toBe("s35_cinema_50mm");

    // 事前 getItem 失敗早期拒否
    const brokenRead = createMemoryStorage({
      getItem: () => {
        throw new Error("read-fail");
      },
    });
    expect(
      absStore.commitMutation("p-abs", () => createStateFromPreset("imax_epic_wide"), {
        storage: brokenRead,
      }).ok,
    ).toBe(false);

    // 隔離キー非破壊復元（整形済み \n 入り rawPayload 含む）＆解除後リロード往復
    const qMem = createMemoryStorage();
    const qKey = getOpticsQuarantineKey("p-q");
    const dKey = getOpticsDataKey("p-q");
    qMem.setItem(dKey, "{corrupt json");
    qMem.setItem(
      qKey,
      JSON.stringify({
        __quarantined: true,
        reason: "テスト隔離",
        rawPayload: '{\n  "broken": true\n}',
      }),
    );
    const qStore = createCinemaCameraOpticsAovStore(qMem);
    const qSnap = qStore.getSnapshot("p-q");
    expect(qSnap.isQuarantined).toBe(true);
    expect(qSnap.quarantineReason).toBe("テスト隔離");
    expect(qSnap.isTopLevelCorrupted).toBe(true);
    expect(qStore.commitMutation("p-q", () => createStateFromPreset("imax_epic_wide")).ok).toBe(
      false,
    );

    // サイレントリードバック不一致時の両キー 3 点ロールバック（clearTopLevelCorruption 含む）
    let corruptNextWrite = true;
    const flakyStorage = createMemoryStorage({
      setItem(key: string, value: string) {
        if (corruptNextWrite && key === dKey) {
          corruptNextWrite = false;
          qMem.setItem(key, "SILENT_CORRUPT");
          return;
        }
        qMem.setItem(key, value);
      },
      getItem: (key: string) => qMem.getItem(key),
      removeItem: (key: string) => qMem.removeItem(key),
    });
    const rbStore = createCinemaCameraOpticsAovStore(flakyStorage);
    const beforeRb = rbStore.getSnapshot("p-q");
    const rbRes = rbStore.clearTopLevelCorruption("p-q");
    expect(rbRes.ok).toBe(false);
    expect(qMem.getItem(dKey)).toBe("{corrupt json");
    expect(qMem.getItem(qKey)).toContain("テスト隔離");
    const afterRb = rbStore.getSnapshot("p-q");
    expect(afterRb.lastError).toBe(beforeRb.lastError);
    expect(afterRb.isQuarantined).toBe(true);
    expect(afterRb.isTopLevelCorrupted).toBe(true);

    // 正常解除 → リロード往復維持
    corruptNextWrite = false;
    expect(rbStore.clearTopLevelCorruption("p-q").ok).toBe(true);
    expect(qMem.getItem(qKey)).toBeNull();
    const reloaded = createCinemaCameraOpticsAovStore(qMem);
    expect(reloaded.getSnapshot("p-q").isQuarantined).toBe(false);
    expect(reloaded.getSnapshot("p-q").isTopLevelCorrupted).toBe(false);

    // 合算 4 MiB 書込前検査（hydrate 完了後に外部から qKey へ巨大データが書き込まれた実シナリオ）
    const bigMem = createMemoryStorage();
    const bigKeyQ = getOpticsQuarantineKey("p-big");
    const bigStore = createCinemaCameraOpticsAovStore(bigMem);
    bigStore.hydrateFromStorage("p-big");
    expect(bigStore.getSnapshot("p-big").isQuarantined).toBe(false);
    bigMem.setItem(bigKeyQ, "x".repeat(STORAGE_JSON_LIMITS.maxBytes));
    const bigRes = bigStore.commitMutation("p-big", () => createStateFromPreset("imax_epic_wide"));
    expect(bigRes.ok).toBe(false);
    expect(bigRes.error).toContain("上限");

    // 合算 100,000 ノード書込前検査（hydrate 完了後に外部から巨大ノード JSON を投入）
    const nodeMem = createMemoryStorage();
    const nodeKeyQ = getOpticsQuarantineKey("p-nodes");
    const nodeStore = createCinemaCameraOpticsAovStore(nodeMem);
    nodeStore.hydrateFromStorage("p-nodes");
    nodeMem.setItem(nodeKeyQ, `{"arr":[${"1,".repeat(100_000)}1]}`);
    const nodeRes = nodeStore.commitMutation("p-nodes", () =>
      createStateFromPreset("imax_epic_wide"),
    );
    expect(nodeRes.ok).toBe(false);
    expect(nodeRes.error).toContain("ノード");
  });

  it("S6: React 19 createRoot + <StrictMode> 実 DOM 検証（折りたたみ書込0・隔離バナー常時可視・確認モーダル2連打・LIFO Escape・FileReader・Blob・IME）", async () => {
    const harness = installDomHarness();
    cleanups.push(harness.restore);
    vi.useFakeTimers();

    const setItemCalls: string[] = [];
    const removeItemCalls: string[] = [];
    const backing = createMemoryStorage();
    const storage = createMemoryStorage({
      getItem: (k: string) => backing.getItem(k),
      setItem: (k: string, v: string) => {
        setItemCalls.push(k);
        backing.setItem(k, v);
      },
      removeItem: (k: string) => {
        removeItemCalls.push(k);
        backing.removeItem(k);
      },
    });

    // 破損データを事前投入して折りたたみ時にも隔離バナーが見える & 書込0回を確認
    const proj = "dom-proj-1369";
    backing.setItem(getOpticsDataKey(proj), "{broken");

    const revoked: string[] = [];
    let urlIdx = 1;
    let forceInvalidUrl = false;
    (globalThis as Record<string, unknown>).URL = {
      createObjectURL: () => (forceInvalidUrl ? "javascript:alert(1)" : `blob:test/${urlIdx++}`),
      revokeObjectURL: (u: string) => revoked.push(u),
    };

    const abortedIds: number[] = [];
    const readers: Array<{
      id: number;
      result: string | null;
      onload: (() => void) | null;
      onerror: (() => void) | null;
      onabort: (() => void) | null;
      readAsText: () => void;
      abort: () => void;
    }> = [];
    class MockFileReader {
      id = readers.length + 1;
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      constructor() {
        readers.push(this);
      }
      readAsText() {}
      abort() {
        abortedIds.push(this.id);
        this.onabort?.();
      }
    }
    (globalThis as Record<string, unknown>).FileReader = MockFileReader;

    const container = harness.doc.createElement("div");
    harness.doc.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    roots.push(root);

    const renderPanel = async (opts?: { disabled?: boolean; projectId?: string }) => {
      await act(async () => {
        root.render(
          createElement(
            StrictMode,
            null,
            createElement(CinemaCameraOpticsAovStudioPanel, {
              projectId: opts?.projectId ?? proj,
              storage,
              disabled: opts?.disabled ?? false,
            }),
          ),
        );
      });
    };

    await renderPanel();
    expect(setItemCalls).toHaveLength(0);
    expect(removeItemCalls).toHaveLength(0);
    expect(harness.windowKeydownCalls).toHaveLength(0);
    // 折りたたみ中でも隔離バナー可視・単一 role="alert"
    expect(container.byTestId("cinema-cam-optics-quarantine-banner")).not.toBeNull();
    expect(container.allByRole("alert")).toHaveLength(1);

    // 親 disabled={true} 下でもバナー表示維持＆ボタン disabled
    await renderPanel({ disabled: true });
    expect(container.byTestId("cinema-cam-optics-quarantine-banner")).not.toBeNull();
    expect(container.byTestId("cinema-cam-optics-quarantine-clear")?.disabled).toBe(true);

    // 有効化して隔離解除確認モーダル → LIFO Escape → 再表示 → 同一バッチ2連打
    await renderPanel({ disabled: false });
    await act(async () => {
      container.byTestId("cinema-cam-optics-quarantine-clear")?.click();
    });
    expect(container.byTestId("cinema-cam-optics-modal")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(container.byTestId("cinema-cam-optics-modal")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    await act(async () => {
      container.byTestId("cinema-cam-optics-quarantine-clear")?.click();
    });
    const confirmBtn = container.byTestId("cinema-cam-optics-modal-confirm");
    const confirmProps = confirmBtn?.getReactProps();
    await act(async () => {
      const click = confirmProps?.onClick as ((ev: unknown) => void) | undefined;
      click?.({ currentTarget: confirmBtn, defaultPrevented: false, nativeEvent: {} });
      click?.({ currentTarget: confirmBtn, defaultPrevented: false, nativeEvent: {} });
    });
    expect(setItemCalls.filter((k) => k === getOpticsDataKey(proj))).toHaveLength(1);
    expect(container.byTestId("cinema-cam-optics-quarantine-banner")).toBeNull();

    // 展開してプリセット適用＆Undo/Redo
    await act(async () => {
      container.byTestId("cinema-cam-optics-toggle")?.click();
    });
    await act(async () => {
      container.byTestId("cinema-cam-optics-preset-vertigo_dolly_zoom")?.click();
    });
    expect(defaultCinemaCameraOpticsStore.getSnapshot(proj, storage).state.dollyZoomEnabled).toBe(
      true,
    );

    // 共有ドロワー → Blob 不正 URL 非 revoke・通常 URL 単一 revoke
    await act(async () => {
      container.byTestId("cinema-cam-optics-share-toggle")?.click();
    });
    forceInvalidUrl = true;
    await act(async () => {
      container.byTestId("cinema-cam-optics-export-csv")?.click();
    });
    expect(revoked).toHaveLength(0);
    forceInvalidUrl = false;
    await act(async () => {
      container.byTestId("cinema-cam-optics-export-json")?.click();
    });
    await act(async () => {
      vi.advanceTimersByTime(1600);
    });
    expect(revoked).toEqual(["blob:test/1"]);

    // FileReader 競合中断 & 同一ファイル再選択リセット
    const fileInput = container.byTestId("cinema-cam-optics-file-input");
    const onChange = fileInput?.getReactProps()?.onChange as ((ev: unknown) => void) | undefined;
    if (fileInput && onChange) {
      fileInput.files = [{ name: "a.json", size: 20 }];
      await act(async () => {
        onChange({ currentTarget: fileInput });
      });
      expect(fileInput.value).toBe("");
      fileInput.files = [{ name: "b.json", size: 20 }];
      await act(async () => {
        onChange({ currentTarget: fileInput });
      });
      expect(abortedIds).toContain(1);
      // 古いリーダーのエラーが上書きしない
      await act(async () => {
        readers[0]?.onerror?.();
      });
      expect(container.allByRole("alert")).toHaveLength(0);
    }

    // IME / repeat / Ctrl+S 非遮断（preventDefault しない）& blockedKeyTargetRef + click 抑止 + keyup 解除
    const toggleBtn = container.byTestId("cinema-cam-optics-toggle");
    const onKeyDown = toggleBtn?.getReactProps()?.onKeyDown as ((ev: unknown) => void) | undefined;
    const onKeyUp = toggleBtn?.getReactProps()?.onKeyUp as ((ev: unknown) => void) | undefined;
    let ctrlPrevented = false;
    onKeyDown?.({
      key: " ",
      ctrlKey: true,
      altKey: false,
      metaKey: false,
      repeat: false,
      isComposing: false,
      currentTarget: toggleBtn,
      preventDefault() {
        ctrlPrevented = true;
      },
    });
    expect(ctrlPrevented).toBe(false);
    let imePrevented = false;
    onKeyDown?.({
      key: "Enter",
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      repeat: false,
      isComposing: true,
      currentTarget: toggleBtn,
      preventDefault() {
        imePrevented = true;
      },
    });
    expect(imePrevented).toBe(false);
    // 直後の click は抑止され、開閉状態が変わらない
    const expandedBefore = toggleBtn?.getAttribute("aria-expanded");
    await act(async () => {
      toggleBtn?.click();
    });
    expect(toggleBtn?.getAttribute("aria-expanded")).toBe(expandedBefore);
    // keyup で解除される
    onKeyUp?.({ currentTarget: toggleBtn });
    expect(harness.windowKeydownCalls).toHaveLength(0);

    // プリセット保存失敗時にエラーが成功通知で上書きされないことを確認
    let failPresetWrite = false;
    const origSet = storage.setItem.bind(storage);
    storage.setItem = (k: string, v: string) => {
      if (failPresetWrite) throw new Error("disk-full");
      origSet(k, v);
    };
    failPresetWrite = true;
    await act(async () => {
      container.byTestId("cinema-cam-optics-preset-imax_epic_wide")?.click();
    });
    expect(container.allByRole("alert")).toHaveLength(1);
    expect(container.byTestId("cinema-cam-optics-status")).toBeNull();
    failPresetWrite = false;
    storage.setItem = origSet;

    // 違反入力時に aria-invalid="true" & aria-describedby が付与されること
    const fogFarInput = container.byTestId("cinema-cam-optics-fog-far");
    expect(fogFarInput).not.toBeNull();
    await act(async () => {
      const onChangeFogFar = fogFarInput?.getReactProps()?.onChange as
        | ((ev: unknown) => void)
        | undefined;
      onChangeFogFar?.({ currentTarget: { value: "1" } });
    });
    expect(container.byTestId("cinema-cam-optics-fog-far")?.getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(
      container.byTestId("cinema-cam-optics-fog-far")?.getAttribute("aria-describedby"),
    ).toBeTruthy();
  });

  it("S7: 静的テーマ規約検査（直色・rgb/rgba・10px未満・disabled:opacity-(!=100)・truncate・maxLength・bg/text/border-(white|black) ゼロ）", () => {
    const panelSrc = readFileSync(
      resolve(process.cwd(), "src/features/scene3d/CinemaCameraOpticsAovStudioPanel.tsx"),
      "utf8",
    );
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).not.toMatch(/\brgba?\(/);
    expect(panelSrc).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(panelSrc).not.toMatch(/\btruncate\b/);
    expect(panelSrc).not.toMatch(/maxLength=/);
    expect(panelSrc).not.toMatch(/\b(?:bg|border|text)-(?:white|black)\b/);
    const codeOnly = panelSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(codeOnly).not.toMatch(/window\.addEventListener\(\s*["']keydown["']/);
  });
});
