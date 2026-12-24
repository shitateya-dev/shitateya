import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { Scene3DLookDevPostPanel } from "../features/scene3d/Scene3DLookDevPostPanel";
import {
  applyHdrPostprocessBuffer,
  buildLookDevPostCsv,
  buildLookDevPostJsonPack,
  buildLookDevPostMarkdown,
  buildLookDevReportSvg,
  composeSplitWipeBuffer,
  computeDeterministicSsao,
  computeToneCurveSvgData,
  createDefaultLookDevPostState,
  escapeMarkdownCell,
  evaluateIblPbrPoint,
  evaluateLookDevPreview,
  extractBloomSoftKnee,
  linearToSrgb,
  measureUtf8Bytes,
  PACK_JSON_LIMITS,
  parseLookDevPostJsonPack,
  rotateEnvY,
  STORAGE_JSON_LIMITS,
  STUDIO_IBL_PRESETS,
  sanitizeCsvCell,
  stripLocalPaths,
  tonemapRgb,
  tonemapScalar,
  validateStrictJsonText,
} from "../features/scene3d/scene3dLookDevPostEngine";
import {
  createLookDevPostStore,
  defaultLookDevPostStore,
  LOOKDEV_POST_STORAGE_KEY,
  MAX_LOOKDEV_HISTORY_STEPS,
} from "../features/scene3d/scene3dLookDevPostStore";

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
  type = "";
  files: Array<{ name: string; size: number }> | null = null;
  clickSpy?: () => void;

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
  click(extraEvent?: Record<string, unknown>) {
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
        ...(extraEvent ?? {}),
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
      return data.has(k) ? (data.get(k) ?? null) : null;
    },
    key(i: number) {
      return Array.from(data.keys())[i] ?? null;
    },
    removeItem(k: string) {
      data.delete(k);
    },
    setItem(k: string, v: string) {
      data.set(k, v);
    },
  };
}

function setInputValue(el: MiniElement, value: string) {
  el.value = value;
  const props = getReactProps(el);
  if (typeof props.onChange === "function") {
    props.onChange({ target: el, currentTarget: el });
  }
}

function fireKeyDown(el: MiniElement, ev: Record<string, unknown>): boolean {
  const props = getReactProps(el);
  if (typeof props.onKeyDown !== "function") return false;
  let prevented = false;
  props.onKeyDown({
    target: el,
    currentTarget: el,
    repeat: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    isComposing: false,
    keyCode: 13,
    nativeEvent: { isComposing: false, keyCode: 13 },
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {},
    ...ev,
  });
  return prevented;
}

describe("Issue #1299: 3D 環境照明（IBL）・SSAO・HDR ブルーム／映画調トーン仕上げスタジオ", () => {
  afterEach(() => {
    defaultLookDevPostStore.resetMemoryForTests();
    vi.restoreAllMocks();
  });

  it("S1: 数理契約（rotate_y・5種IBL・SSAO power+rangeCheck・Bloom softKnee+飽和・3種ToneMap・sRGB・Straight Alpha・分割比較）", () => {
    // 1. rotateEnvY sign contract matching postprocess_ibl.rs L703-709
    const r90 = rotateEnvY([1, 0, 0], Math.PI / 2);
    expect(Math.abs(r90[0])).toBeLessThan(1e-6);
    expect(r90[1]).toBe(0);
    expect(Math.abs(r90[2] - 1)).toBeLessThan(1e-6);
    const rNeg = rotateEnvY([1, 0, 0], (-3 * Math.PI) / 2);
    expect(Math.abs(rNeg[2] - 1)).toBeLessThan(1e-6);

    // 2. 5 distinct IBL presets
    const outputs = STUDIO_IBL_PRESETS.map((p) =>
      evaluateIblPbrPoint({
        preset: p.id,
        rotationDeg: 25,
        intensity: 1.0,
        normal: [0.2, 0.7, 0.68],
        viewDir: [0, 0, 1],
        albedo: [0.9, 0.85, 0.8],
        metallic: 0.9,
        roughness: 0.2,
        ao: 1.0,
      }).join(","),
    );
    expect(new Set(outputs).size).toBe(5);

    // 3. Tone mapping monotonicity, -0 normalization, extreme HDR saturation & Neutral boundaries
    for (const mode of ["aces_filmic", "reinhard", "neutral"] as const) {
      let prev = -1;
      for (const x of [0, 0.04, 0.08, 0.2, 0.75, 0.76, 1.0, 4.0, 100.0]) {
        const y = tonemapScalar(x, mode);
        expect(Number.isFinite(y)).toBe(true);
        expect(y).toBeGreaterThanOrEqual(prev);
        prev = y;
      }
      expect(Object.is(tonemapScalar(-0, mode), 0)).toBe(true);
      expect(Object.is(tonemapScalar(-5, mode), 0)).toBe(true);
      expect(Object.is(tonemapScalar(Number.NaN, mode), 0)).toBe(true);
      expect(Object.is(tonemapScalar(Number.NEGATIVE_INFINITY, mode), 0)).toBe(true);
      expect(tonemapScalar(Number.POSITIVE_INFINITY, mode)).toBe(1);
      expect(tonemapScalar(Number("1e309"), mode)).toBe(1);
      expect(tonemapScalar(1e15, mode)).toBe(1);
    }

    // Exact ACES Filmic & Reinhard numeric parity (<= 1e-5)
    expect(Math.abs(tonemapScalar(1.0, "reinhard") - 0.5)).toBeLessThanOrEqual(1e-5);
    const aces1 = (1 * (2.51 * 1 + 0.03)) / (1 * (2.43 * 1 + 0.59) + 0.14);
    expect(Math.abs(tonemapScalar(1.0, "aces_filmic") - aces1)).toBeLessThanOrEqual(1e-5);

    // Neutral x < 0.08 & peak >= 0.76 boundaries
    const neuLow = tonemapRgb([0.04, 0.04, 0.04], "neutral");
    expect(Math.abs(neuLow[0] - (0.04 - (0.04 - 6.25 * 0.0016)))).toBeLessThanOrEqual(1e-5);
    const neuHigh = tonemapRgb([2.0, 1.0, 0.5], "neutral");
    expect(neuHigh[0]).toBeGreaterThan(0.76);
    expect(neuHigh[0]).toBeLessThan(1.0);

    // sRGB OETF boundary at 0.0031308
    expect(Math.abs(linearToSrgb(0.0031308) - 12.92 * 0.0031308)).toBeLessThanOrEqual(1e-6);
    expect(
      Math.abs(linearToSrgb(0.0031309) - (1.055 * 0.0031309 ** (1 / 2.4) - 0.055)),
    ).toBeLessThanOrEqual(1e-5);
    expect(Object.is(linearToSrgb(-0), 0)).toBe(true);

    // 4. Bloom soft knee & 1e12 overflow cap
    expect(extractBloomSoftKnee([0.3, 0.3, 0.3], 1.0, 0.0)).toEqual([0, 0, 0]);
    const kneeMid = extractBloomSoftKnee([0.9, 0.9, 0.9], 1.0, 0.5);
    expect(kneeMid[0]).toBeGreaterThan(0);
    const extremeBloom = extractBloomSoftKnee([1e30, 1e30, 1e30], 1.0, 0.5);
    expect(extremeBloom[0]).toBeLessThanOrEqual(1e12);
    expect(Number.isFinite(extremeBloom[0])).toBe(true);

    // 5. SSAO rangeCheckDepth eliminates step-edge black halo & power exponent scales AO
    const w = 8;
    const h = 8;
    const depth = new Float32Array(w * h).fill(10.0);
    const normals = new Float32Array(w * h * 3);
    for (let i = 0; i < w * h; i += 1) normals[i * 3 + 2] = 1;
    // Foreground block far closer than rangeCheckDepth=2.0
    depth[0] = 2.0;
    const aoHaloFree = computeDeterministicSsao(depth, normals, w, h, {
      enabled: true,
      radiusPx: 4,
      bias: 0.05,
      intensity: 2.0,
      sampleCount: 16,
      bilateralBlurRadius: 0,
      rangeCheckDepth: 2.0,
    });
    expect(aoHaloFree[1]).toBe(1.0); // step edge > rangeCheckDepth -> exact 0 occlusion

    // Concave crease within rangeCheckDepth verifying ao(power=2) ≈ ao(power=1)^2
    const creaseDepth = new Float32Array(w * h).fill(5.0);
    const creaseNormals = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = y * w + x;
        creaseNormals[i * 3 + 2] = 1;
        if (x >= 4) creaseDepth[i] = 4.2; // closer wall within rangeCheckDepth=2.0
      }
    }
    const aoP1 = computeDeterministicSsao(creaseDepth, creaseNormals, w, h, {
      enabled: true,
      radiusPx: 4,
      bias: 0.0,
      intensity: 1.0,
      sampleCount: 24,
      bilateralBlurRadius: 0,
      rangeCheckDepth: 2.0,
    });
    const aoP2 = computeDeterministicSsao(creaseDepth, creaseNormals, w, h, {
      enabled: true,
      radiusPx: 4,
      bias: 0.0,
      intensity: 2.0,
      sampleCount: 24,
      bilateralBlurRadius: 0,
      rangeCheckDepth: 2.0,
    });
    const creaseIdx = 4 * w + 3;
    expect(aoP1[creaseIdx]).toBeLessThan(0.99);
    expect(Math.abs(aoP2[creaseIdx] - aoP1[creaseIdx] ** 2)).toBeLessThan(1e-5);

    // 6. Straight Alpha isolation: alpha === 0 excluded from bloom & luminance metrics
    const hdr = new Float32Array(4 * 4 * 4);
    for (let i = 0; i < 16; i += 1) {
      const o = i * 4;
      if (i === 0) {
        hdr[o] = 500;
        hdr[o + 1] = 500;
        hdr[o + 2] = 500;
        hdr[o + 3] = 0; // transparent hidden bright pixel
      } else {
        hdr[o] = 0.2;
        hdr[o + 1] = 0.2;
        hdr[o + 2] = 0.2;
        hdr[o + 3] = 1;
      }
    }
    const post = applyHdrPostprocessBuffer({
      hdrRgba: hdr,
      width: 4,
      height: 4,
      aoBuffer: null,
      bloom: {
        enabled: true,
        threshold: 1.0,
        softKnee: 0.5,
        intensity: 1.0,
        radiusPx: 4,
        mipLevels: 2,
      },
      toneMapMode: "aces_filmic",
      exposureEv: 0,
    });
    expect(post.metrics.transparentPixels).toBe(1);
    expect(post.metrics.peakHdrLuminance).toBeLessThan(0.25);
    expect(post.metrics.bloomActivePct).toBe(0);
    expect(post.metrics.clippedPct).toBe(0);
    expect(Array.from(post.beautyBuffer.slice(0, 4))).toEqual([0, 0, 0, 0]);

    // 7. split_wipe bit-exactness at 0 / 50 / 100 + tone curve SVG all-finite
    const baseState = createDefaultLookDevPostState();
    const p50 = evaluateLookDevPreview(
      { ...baseState, previewMode: "split_wipe", splitPercent: 50 },
      64,
      36,
    );
    for (let y = 0; y < 36; y += 1) {
      for (let x = 0; x < 64; x += 1) {
        const o = (y * 64 + x) * 4;
        const expSrc = x < p50.splitX ? p50.beforeBuffer : p50.beautyBuffer;
        expect(p50.buffer[o]).toBe(expSrc[o]);
        expect(p50.buffer[o + 1]).toBe(expSrc[o + 1]);
        expect(p50.buffer[o + 2]).toBe(expSrc[o + 2]);
      }
    }
    const wipe0 = composeSplitWipeBuffer(p50.beforeBuffer, p50.beautyBuffer, 64, 36, 0);
    expect(wipe0.buffer).toEqual(p50.beautyBuffer);
    const wipe100 = composeSplitWipeBuffer(p50.beforeBuffer, p50.beautyBuffer, 64, 36, 100);
    expect(wipe100.buffer).toEqual(p50.beforeBuffer);

    const aoRes = evaluateLookDevPreview({ ...baseState, previewMode: "ao_pass" }, 32, 18);
    expect(aoRes.buffer).toEqual(aoRes.aoBuffer);
    const blRes = evaluateLookDevPreview({ ...baseState, previewMode: "bloom_pass" }, 32, 18);
    expect(blRes.buffer).toEqual(blRes.bloomBuffer);

    const curve = computeToneCurveSvgData("aces_filmic", Number.POSITIVE_INFINITY);
    expect(curve.acesPathD).not.toContain("NaN");
    expect(curve.activeExposedPathD).not.toContain("NaN");
  });

  it("S2: 厳格 JSON 検証・上限分離・スキーマ拒否・CSV/Markdown/SVG 防御", () => {
    const valid = createDefaultLookDevPostState();
    const pack = buildLookDevPostJsonPack(valid);
    expect(parseLookDevPostJsonPack(pack).ok).toBe(true);

    // Byte limits: 1,048,576 pass / 1,048,577 reject
    const padTarget = PACK_JSON_LIMITS.maxBytes;
    const baseLen = measureUtf8Bytes(pack);
    const exact1MiB = pack + " ".repeat(padTarget - baseLen);
    expect(measureUtf8Bytes(exact1MiB)).toBe(1_048_576);
    expect(validateStrictJsonText(exact1MiB, PACK_JSON_LIMITS).ok).toBe(true);
    expect(validateStrictJsonText(`${exact1MiB} `, PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText(`${exact1MiB} `, STORAGE_JSON_LIMITS).ok).toBe(true);

    // Node limits: 10,000 pass / 10,001 reject
    const arrOk = `{"a":[${Array(9998).fill("0").join(",")}]}`;
    expect(validateStrictJsonText(arrOk, PACK_JSON_LIMITS).ok).toBe(true);
    const arrNg = `{"a":[${Array(9999).fill("0").join(",")}]}`;
    expect(validateStrictJsonText(arrNg, PACK_JSON_LIMITS).ok).toBe(false);

    // Depth limits: 16 pass / 17 reject (plus unclosed & trailing comma)
    const depth16 = `${'{"a":'.repeat(16)}1${"}".repeat(16)}`;
    const depth17 = `${'{"a":'.repeat(17)}1${"}".repeat(17)}`;
    expect(validateStrictJsonText(depth16, PACK_JSON_LIMITS).ok).toBe(true);
    expect(validateStrictJsonText(depth17, PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText('{"a":1,}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText('{"a":[1,2,]', PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText('{"a":1}{"b":2}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText("[1,2,3]", PACK_JSON_LIMITS).ok).toBe(false);

    // Pollution keys, __quarantined (nested), duplicate decoded keys, control chars, surrogates, non-finite
    expect(validateStrictJsonText('{"__proto__":{}}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText('{"\\u005f_proto__":{}}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText('{"constructor":{}}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText('{"a":{"__quarantined":true}}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText('{"a":{"__quarantined":true}}', STORAGE_JSON_LIMITS).ok).toBe(
      true,
    );
    expect(validateStrictJsonText('{"a":1,"\\u0061":2}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText('{"a":"hello\\u0007"}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText('{"a":"hello\\u007f"}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText('{"a":"\\uD800"}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(
      validateStrictJsonText(`{"a":"${String.fromCharCode(0xd800)}"}`, PACK_JSON_LIMITS).ok,
    ).toBe(false);
    expect(validateStrictJsonText('{"a":"\\uD83C\\uDFAC"}', PACK_JSON_LIMITS).ok).toBe(true);
    expect(validateStrictJsonText('{"a":1e309}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText('{"a":-1e309}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText('{"a":NaN}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(validateStrictJsonText('{"a":Infinity}', PACK_JSON_LIMITS).ok).toBe(false);

    // Schema rejections: unknown keys (incl "toString"), unknown enums, non-int mipLevels
    expect(
      parseLookDevPostJsonPack(
        JSON.stringify({
          format: "shitateya-scene3d-lookdev-post-pack",
          version: 1,
          state: { ...valid, toString: "x" },
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseLookDevPostJsonPack(
        JSON.stringify({
          format: "shitateya-scene3d-lookdev-post-pack",
          version: 1,
          state: { ...valid, envPreset: "unknown" },
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseLookDevPostJsonPack(
        JSON.stringify({
          format: "shitateya-scene3d-lookdev-post-pack",
          version: 1,
          state: { ...valid, bloom: { ...valid.bloom, mipLevels: 2.5 } },
        }),
      ).ok,
    ).toBe(false);

    // Local path stripping preserves http(s) and trailing v1.0 / 1/2
    expect(stripLocalPaths("https://example.com/Users/doc v1.0 1/2")).toBe(
      "https://example.com/Users/doc v1.0 1/2",
    );
    expect(stripLocalPaths("file:///Users/alice/project v1.0")).toBe("[local-path-removed] v1.0");
    expect(stripLocalPaths("/Users/alice/file.png and C:\\work\\a.glb")).toBe(
      "[local-path-removed] and [local-path-removed]",
    );

    // CSV single BOM + formula guard skipping NBSP/fullwidth/zero-width/BOM, NOT skipping \t/\r
    const csv = buildLookDevPostCsv(
      { ...valid, label: "\u00A0\u3000\u200B\uFEFF=1+1" },
      {
        beforeMeanLuminance: Number.NaN,
        afterMeanLuminance: 0.5,
        peakHdrLuminance: 2.0,
        meanAo: 0.8,
        minAo: 0.4,
        bloomActivePct: 5,
        clippedPct: 0,
        highlightCompressionPct: 12,
        transparentPixels: 0,
      },
    );
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.charCodeAt(1)).not.toBe(0xfeff);
    expect(csv).toContain("'\u00A0\u3000\u200B\uFEFF=1+1");
    expect(sanitizeCsvCell("\u00A0\tCMD")).toMatch(/^'/);
    expect(sanitizeCsvCell("\u3000\rCMD")).toBe('"\'\u3000\rCMD"');
    expect(sanitizeCsvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(sanitizeCsvCell("file:///Users/alice/proj v1.0")).toBe("[local-path-removed] v1.0");
    expect(csv).not.toContain("NaN");

    // Markdown single-pass escape + BOM scheme block + non-finite "—"
    const md = buildLookDevPostMarkdown(
      { ...valid, label: "a&b <script> | j\uFEFFavascript:alert(1) /Users/a/b" },
      {
        beforeMeanLuminance: Number.NaN,
        afterMeanLuminance: Number.POSITIVE_INFINITY,
        peakHdrLuminance: 1,
        meanAo: 1,
        minAo: 1,
        bloomActivePct: 0,
        clippedPct: 0,
        highlightCompressionPct: 0,
        transparentPixels: 0,
      },
    );
    expect(md).toContain("a&amp;b");
    expect(md).not.toContain("&amp;amp;");
    expect(md).toContain("[blocked-scheme]:");
    expect(md).toContain("[local-path-removed]");
    expect(md).not.toContain("NaN");
    expect(md).not.toContain("Infinity");
    expect(escapeMarkdownCell("1/2 v1.0")).toBe("1/2 v1.0");

    // SVG export: HEX colors, XML escaped, zero NaN
    const svg = buildLookDevReportSvg(
      { ...valid, label: '<test & "quote">' },
      {
        beforeMeanLuminance: Number.NaN,
        afterMeanLuminance: 0.4,
        peakHdrLuminance: Number.NaN,
        meanAo: 0.9,
        minAo: 0.5,
        bloomActivePct: 2,
        clippedPct: 0,
        highlightCompressionPct: 1,
        transparentPixels: 0,
      },
    );
    expect(svg).toContain("&lt;test &amp; &quot;quote&quot;&gt;");
    expect(svg).toContain('fill="#141518"');
    expect(svg).not.toContain("NaN");
    expect(svg).not.toContain("var(--");
  });

  it("S3: ストア永続化・未ハイドレート保護・toString非衝突・50段履歴・隔離＆解除・3点ロールバック", () => {
    // SSR null-storage safety
    const ssrStore = createLookDevPostStore(null);
    ssrStore.hydrateFromStorage();
    expect(ssrStore.getSnapshot("p1").state.envPreset).toBe("studio_softbox");
    expect(ssrStore.commitMutation("p1", (p) => ({ ...p, envPreset: "noir_key" })).ok).toBe(true);
    expect(ssrStore.getSnapshot("p1").state.envPreset).toBe("noir_key");

    // Unhydrated write must preserve sibling project A + projectId "toString" safe
    const storage = createMemoryStorage();
    const storeA = createLookDevPostStore(storage);
    storeA.commitMutation("proj-a", (p) => ({ ...p, envPreset: "golden_hour" }));
    const freshStore = createLookDevPostStore(storage);
    expect(
      freshStore.commitMutation("toString", (p) => ({ ...p, envPreset: "cyberpunk_neon" })).ok,
    ).toBe(true);
    expect(freshStore.getSnapshot("proj-a").state.envPreset).toBe("golden_hour");
    expect(freshStore.getSnapshot("toString").state.envPreset).toBe("cyberpunk_neon");

    // 50-step Undo/Redo cap & equal-state no-op
    for (let i = 1; i <= 55; i += 1) {
      freshStore.commitMutation("hist", (p) => ({ ...p, envRotationDeg: i }));
    }
    expect(freshStore.getSnapshot("hist").undoCount).toBe(MAX_LOOKDEV_HISTORY_STEPS);
    expect(freshStore.undo("hist").ok).toBe(true);
    expect(freshStore.getSnapshot("hist").redoCount).toBe(1);
    // Equal-state no-op must NOT clear redoStack or push history
    expect(freshStore.commitMutation("hist", (p) => ({ ...p })).ok).toBe(true);
    expect(freshStore.getSnapshot("hist").redoCount).toBe(1);

    // Per-project quarantine + empty reason fallback + sibling preserved + explicit release
    const qStorage = createMemoryStorage({
      [LOOKDEV_POST_STORAGE_KEY]: JSON.stringify({
        version: 1,
        projects: {
          healthy: createDefaultLookDevPostState(),
          broken: { __quarantined: true, reason: "", rawPayload: '{"bad":1}' },
        },
      }),
    });
    const qStore = createLookDevPostStore(qStorage);
    expect(qStore.getSnapshot("broken").loadCorrupted).toBe(true);
    expect((qStore.getSnapshot("broken").quarantineReason ?? "").length).toBeGreaterThan(0);
    expect(qStore.getSnapshot("healthy").loadCorrupted).toBe(false);
    // Blocked while quarantined
    expect(qStore.commitMutation("broken", (p) => ({ ...p, exposureEv: 2 })).ok).toBe(false);
    // Healthy update must preserve quarantined sibling marker in storage
    expect(qStore.commitMutation("healthy", (p) => ({ ...p, exposureEv: 1.5 })).ok).toBe(true);
    const persistedAfterHealthy = JSON.parse(qStorage.getItem(LOOKDEV_POST_STORAGE_KEY) ?? "{}");
    expect(persistedAfterHealthy.projects.broken.__quarantined).toBe(true);
    expect(persistedAfterHealthy.projects.broken.rawPayload).toBe('{"bad":1}');

    // Release ONLY broken
    expect(qStore.releaseQuarantine("broken").ok).toBe(true);
    expect(qStore.getSnapshot("broken").loadCorrupted).toBe(false);
    expect(qStore.getSnapshot("healthy").loadCorrupted).toBe(false);
    expect(qStore.getSnapshot("healthy").state.exposureEv).toBe(1.5);

    // Readback mismatch rollback restores state, history, and exact raw storage
    const mmStorage = createMemoryStorage();
    const origMmGet = mmStorage.getItem.bind(mmStorage);
    const origMmSet = mmStorage.setItem.bind(mmStorage);
    let corruptReadback = false;
    let mmWriteCount = 0;
    mmStorage.setItem = (k, v) => {
      mmWriteCount += 1;
      origMmSet(k, corruptReadback && mmWriteCount === 1 ? `${v}!bad` : v);
    };
    mmStorage.getItem = (k) => origMmGet(k);
    const mmStore = createLookDevPostStore(mmStorage);
    expect(mmStore.commitMutation("p", (p) => ({ ...p, label: "正常状態" })).ok).toBe(true);
    const goodRaw = origMmGet(LOOKDEV_POST_STORAGE_KEY);
    corruptReadback = true;
    mmWriteCount = 0;
    expect(mmStore.commitMutation("p", (p) => ({ ...p, label: "失敗更新" })).ok).toBe(false);
    expect(mmStore.getSnapshot("p").state.label).toBe("正常状態");
    expect(mmStore.getSnapshot("p").undoCount).toBe(1);
    expect(origMmGet(LOOKDEV_POST_STORAGE_KEY)).toBe(goodRaw);

    // 3-point rollback: getItem throws (prevReadOk=false) must NOT overwrite unknown raw data
    const brokenRaw = "{not-valid-json";
    let throwGet = false;
    const rollbackStorage: Storage = {
      length: 1,
      clear() {},
      key() {
        return null;
      },
      removeItem() {
        throw new Error("should not remove");
      },
      getItem() {
        if (throwGet) throw new Error("get failed");
        return brokenRaw;
      },
      setItem() {
        throw new Error("set failed");
      },
    };
    const rStore = createLookDevPostStore(rollbackStorage);
    expect(rStore.getSnapshot("p").loadCorrupted).toBe(true);
    // Write failure after root corrupted is blocked
    expect(rStore.commitMutation("p", (p) => ({ ...p, exposureEv: 1 })).ok).toBe(false);
    // Release rollback failure keeps memory quarantined & doesn't throw secondary exception
    throwGet = true;
    expect(rStore.releaseQuarantine("p").ok).toBe(false);
    expect(rStore.getSnapshot("p").loadCorrupted).toBe(true);
  });

  it("S4: 本物の React 19 createRoot + <StrictMode> DOM検証（ARIA・LIFO Escape・単一alert・FileReader・確認モーダル・Blob・IME）", async () => {
    const doc = new MiniDoc();
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    const prevFR = globalThis.FileReader;
    const prevCreateUrl = URL.createObjectURL;
    const prevRevokeUrl = URL.revokeObjectURL;

    const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    const fakeWin = {
      document: doc,
      Element: MiniElement,
      HTMLElement: MiniElement,
      Node: MiniNode,
      ShadowRoot: class FakeShadowRoot {},
      HTMLIFrameElement: class FakeHTMLIFrameElement {},
      localStorage: createMemoryStorage(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    doc.defaultView = fakeWin;
    (globalThis as Record<string, unknown>).document = doc;
    (globalThis as Record<string, unknown>).window = fakeWin;

    // Controllable FileReader mock
    const readers: Array<{
      size?: number;
      result: string | null;
      aborted: boolean;
      onload: (() => void) | null;
      onerror: (() => void) | null;
      onabort: (() => void) | null;
      readAsText: () => void;
      abort: () => void;
    }> = [];
    class FakeFileReader {
      result: string | null = null;
      aborted = false;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      constructor() {
        readers.push(this);
      }
      readAsText() {}
      abort() {
        this.aborted = true;
        this.onabort?.();
      }
    }
    (globalThis as Record<string, unknown>).FileReader = FakeFileReader;

    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    let urlCounter = 0;
    URL.createObjectURL = vi.fn(() => {
      urlCounter += 1;
      const u = `blob:test/${urlCounter}`;
      createdUrls.push(u);
      return u;
    });
    URL.revokeObjectURL = vi.fn((u: string) => {
      revokedUrls.push(u);
    });

    const storage = createMemoryStorage();
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const root: Root = createRoot(container as unknown as Element);

    try {
      await act(async () => {
        root.render(
          createElement(
            StrictMode,
            null,
            createElement(Scene3DLookDevPostPanel, {
              projectId: "proj-a",
              storage,
              defaultExpanded: false,
            }),
          ),
        );
      });

      // Normally no modal Escape handler registered
      expect(hasActiveModalEscapeHandler()).toBe(false);
      // No window.addEventListener("keydown") regardless of 2-arg or 3-arg call
      expect(fakeWin.addEventListener.mock.calls.some((c) => c[0] === "keydown")).toBe(false);

      const mustById = (id: string): MiniElement => {
        const el = container.byTestId(id);
        if (!el) throw new Error(`Missing testid: ${id}`);
        return el;
      };

      // Expand panel & verify ARIA
      const toggleBtn = mustById("scene3d-lookdev-toggle");
      expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");
      const controlsId = toggleBtn.getAttribute("aria-controls");
      expect(controlsId).toBeTruthy();
      await act(async () => {
        toggleBtn.click();
      });
      expect(toggleBtn.getAttribute("aria-expanded")).toBe("true");
      expect(container.byTestId("scene3d-lookdev-body")?.getAttribute("id")).toBe(controlsId);

      // Temporary empty / out-of-range numeric input keeps store intact & sets aria-invalid + aria-describedby
      const evInput = mustById("scene3d-lookdev-input-exposureEv");
      await act(async () => {
        setInputValue(evInput, "");
      });
      expect(evInput.getAttribute("aria-invalid")).toBe("true");
      expect(evInput.getAttribute("aria-describedby")).toBeTruthy();
      expect(defaultLookDevPostStore.getSnapshot("proj-a", storage).state.exposureEv).toBe(0);

      // In-progress decimal draft "0." must NOT snap back to "0"
      await act(async () => {
        setInputValue(evInput, "0.");
      });
      expect(evInput.value).toBe("0.");

      // Switch IBL preset & verify aria-pressed + Undo keyboard guards
      await act(async () => {
        mustById("scene3d-lookdev-ibl-golden_hour").click();
      });
      expect(mustById("scene3d-lookdev-ibl-golden_hour").getAttribute("aria-pressed")).toBe("true");
      expect(mustById("scene3d-lookdev-ibl-studio_softbox").getAttribute("aria-pressed")).toBe(
        "false",
      );
      expect(defaultLookDevPostStore.getSnapshot("proj-a", storage).state.envPreset).toBe(
        "golden_hour",
      );
      const undoBtn = mustById("scene3d-lookdev-undo");
      expect(fireKeyDown(undoBtn, { key: "Enter", isComposing: true })).toBe(false);
      expect(
        fireKeyDown(undoBtn, { key: "Enter", keyCode: 229, nativeEvent: { keyCode: 229 } }),
      ).toBe(false);
      expect(fireKeyDown(undoBtn, { key: "Enter", repeat: true })).toBe(false);
      expect(fireKeyDown(undoBtn, { key: "Enter", ctrlKey: true })).toBe(false);
      expect(fireKeyDown(undoBtn, { key: "Enter", altKey: true })).toBe(false);
      expect(fireKeyDown(undoBtn, { key: "Enter", metaKey: true })).toBe(false);
      // App shortcuts (Ctrl+S / Alt+1 / Cmd+S) are never blocked
      expect(fireKeyDown(undoBtn, { key: "s", ctrlKey: true })).toBe(false);
      expect(fireKeyDown(undoBtn, { key: "1", altKey: true })).toBe(false);
      expect(fireKeyDown(undoBtn, { key: "s", metaKey: true })).toBe(false);
      expect(defaultLookDevPostStore.getSnapshot("proj-a", storage).state.envPreset).toBe(
        "golden_hour",
      );
      await act(async () => {
        expect(fireKeyDown(undoBtn, { key: "Enter" })).toBe(true);
      });
      expect(defaultLookDevPostStore.getSnapshot("proj-a", storage).state.envPreset).toBe(
        "studio_softbox",
      );

      // FileReader: oversize pre-reject (1,048,577) & empty file
      const fileInput = mustById("scene3d-lookdev-file-input");
      const fileProps = getReactProps(fileInput);
      const triggerFile = async (size: number) => {
        await act(async () => {
          (fileProps.onChange as (e: unknown) => void)({
            target: { files: [{ name: "pack.json", size }], value: "pack.json" },
          });
        });
      };
      await triggerFile(PACK_JSON_LIMITS.maxBytes + 1);
      expect(container.byRole("alert").length).toBe(1);
      await triggerFile(0);
      expect(container.byRole("alert").length).toBe(1);

      // FileReader: race abort (no alert on self abort) + late onload ignored + external onabort shows alert
      await triggerFile(100);
      const r1 = readers[readers.length - 1];
      await triggerFile(120);
      const r2 = readers[readers.length - 1];
      expect(r1.aborted).toBe(true);
      expect(container.byRole("alert").length).toBe(0);
      await act(async () => {
        r1.result = buildLookDevPostJsonPack({ ...createDefaultLookDevPostState(), label: "LATE" });
        r1.onload?.();
      });
      expect(container.byTestId("scene3d-lookdev-confirm-modal")).toBeNull();
      await act(async () => {
        r2.onabort?.();
      });
      expect(container.byRole("alert").length).toBe(1);

      // Confirmation modal + LIFO Escape + Cancel + Double-click single execution + projectId switch auto-cancel
      const validJson = buildLookDevPostJsonPack({
        ...createDefaultLookDevPostState(),
        label: "インポートルック",
        envPreset: "cyberpunk_neon",
      });
      await act(async () => {
        setInputValue(mustById("scene3d-lookdev-import-textarea"), validJson);
      });
      await act(async () => {
        mustById("scene3d-lookdev-import-btn").click();
      });
      const modal = mustById("scene3d-lookdev-confirm-modal");
      expect(modal.getAttribute("role")).toBe("dialog");
      expect(modal.getAttribute("aria-modal")).toBe("true");
      expect(modal.getAttribute("aria-labelledby")).toBeTruthy();
      expect(hasActiveModalEscapeHandler()).toBe(true);

      // Escape cancels without changing state
      await act(async () => {
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(hasActiveModalEscapeHandler()).toBe(false);
      expect(defaultLookDevPostStore.getSnapshot("proj-a", storage).state.envPreset).toBe(
        "studio_softbox",
      );

      // Reopen & switch projectId A -> B => modal auto-cancels
      await act(async () => {
        mustById("scene3d-lookdev-import-btn").click();
      });
      expect(hasActiveModalEscapeHandler()).toBe(true);
      await act(async () => {
        root.render(
          createElement(
            StrictMode,
            null,
            createElement(Scene3DLookDevPostPanel, {
              projectId: "proj-b",
              storage,
              defaultExpanded: true,
            }),
          ),
        );
      });
      expect(container.byTestId("scene3d-lookdev-confirm-modal")).toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // Set temporary invalid input before import confirm to verify error reset on confirm
      const evInputB = mustById("scene3d-lookdev-input-exposureEv");
      await act(async () => {
        setInputValue(evInputB, "999");
      });
      expect(evInputB.getAttribute("aria-invalid")).toBe("true");

      // Rapid double-click with DISTINCT nativeEvents executes commitMutation EXACTLY once
      await act(async () => {
        mustById("scene3d-lookdev-import-btn").click();
      });
      const commitSpy = vi.spyOn(defaultLookDevPostStore, "commitMutation");
      const okBtn = mustById("scene3d-lookdev-confirm-ok");
      await act(async () => {
        okBtn.click({ nativeEvent: {} });
        okBtn.click({ nativeEvent: {} });
      });
      expect(commitSpy).toHaveBeenCalledTimes(1);
      commitSpy.mockRestore();
      expect(defaultLookDevPostStore.getSnapshot("proj-b", storage).state.envPreset).toBe(
        "cyberpunk_neon",
      );
      expect(defaultLookDevPostStore.getSnapshot("proj-b", storage).undoCount).toBe(1);
      expect(mustById("scene3d-lookdev-input-exposureEv").getAttribute("aria-invalid")).toBeNull();

      // 1-step Undo reverts imported state back to default
      await act(async () => {
        mustById("scene3d-lookdev-undo").click();
      });
      expect(defaultLookDevPostStore.getSnapshot("proj-b", storage).state.envPreset).toBe(
        "studio_softbox",
      );

      // Blob download success + unmount revoke cleanup + failure suppresses status
      await act(async () => {
        mustById("scene3d-lookdev-export-json").click();
      });
      expect(createdUrls.length).toBe(1);
      expect(container.byTestId("scene3d-lookdev-status")).not.toBeNull();

      // Non-blob: URL must NOT be passed to revokeObjectURL
      URL.createObjectURL = vi.fn(() => "https://evil.example/not-blob");
      await act(async () => {
        mustById("scene3d-lookdev-export-csv").click();
      });
      expect(revokedUrls).not.toContain("https://evil.example/not-blob");
      expect(container.byRole("alert").length).toBe(1);
      expect(container.byTestId("scene3d-lookdev-status")).toBeNull();

      // anchor.click() throwing must remove <a>, revoke once, and suppress success status
      const anchorUrl = "blob:test/click-fail";
      createdUrls.push(anchorUrl);
      URL.createObjectURL = vi.fn(() => anchorUrl);
      const origCreateEl = doc.createElement.bind(doc);
      const createdAnchors: MiniElement[] = [];
      doc.createElement = ((tag: string) => {
        const el = origCreateEl(tag);
        if (tag === "a") {
          createdAnchors.push(el);
          el.clickSpy = () => {
            throw new Error("click failed");
          };
        }
        return el;
      }) as typeof doc.createElement;
      await act(async () => {
        mustById("scene3d-lookdev-export-md").click();
      });
      doc.createElement = origCreateEl;
      expect(createdAnchors.length).toBe(1);
      expect(createdAnchors[0].parentNode).toBeNull();
      expect(revokedUrls.filter((u) => u === anchorUrl).length).toBe(1);
      expect(container.byTestId("scene3d-lookdev-status")).toBeNull();

      // Failing createObjectURL must NOT show success status
      URL.createObjectURL = vi.fn(() => {
        throw new Error("boom");
      });
      await act(async () => {
        mustById("scene3d-lookdev-export-svg").click();
      });
      expect(container.byRole("alert").length).toBe(1);
      expect(container.byTestId("scene3d-lookdev-status")).toBeNull();

      // Single alert on consecutive corrupted reads
      const corruptStorage = createMemoryStorage({ [LOOKDEV_POST_STORAGE_KEY]: "{bad" });
      await act(async () => {
        root.render(
          createElement(
            StrictMode,
            null,
            createElement(Scene3DLookDevPostPanel, {
              projectId: "proj-c",
              storage: corruptStorage,
              defaultExpanded: true,
            }),
          ),
        );
      });
      expect(container.byRole("alert").length).toBe(1);
    } finally {
      await act(async () => {
        root.unmount();
      });
      // After unmount, blob URLs revoked & no modal escape handler left
      expect(hasActiveModalEscapeHandler()).toBe(false);
      expect([...revokedUrls].sort()).toEqual([...createdUrls].sort());
      expect(new Set(revokedUrls).size).toBe(revokedUrls.length);
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
      (globalThis as Record<string, unknown>).FileReader = prevFR;
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevAct;
      URL.createObjectURL = prevCreateUrl;
      URL.revokeObjectURL = prevRevokeUrl;
    }
  });

  it("S5: テーマ規約・禁止パターン静的検査（theme.css 定義済み変数のみ・ハードコード色・10px未満・maxLength ゼロ）", () => {
    const themeCss = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
    const definedVars = new Set<string>();
    for (const m of themeCss.matchAll(/--([a-z0-9-]+)\s*:/gi)) {
      definedVars.add(`--${m[1]}`);
    }

    const panelSrc = readFileSync(
      resolve(process.cwd(), "src/features/scene3d/Scene3DLookDevPostPanel.tsx"),
      "utf8",
    );
    const usedVars = [...panelSrc.matchAll(/var\((--[a-z0-9-]+)\)/gi)].map((m) => m[1]);
    for (const v of usedVars) {
      expect(definedVars.has(v), `Undefined CSS var: ${v}`).toBe(true);
    }
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).not.toMatch(/\brgba?\(/);
    expect(panelSrc).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)/);
    expect(panelSrc).not.toMatch(/\btruncate\b/);
    expect(panelSrc).not.toMatch(/\bmaxLength=/);
    expect(panelSrc).not.toMatch(/\b(?:bg|border|text)-(?:white|black)\b/);
    expect(panelSrc).not.toContain('window.addEventListener("keydown"');
  });
});
