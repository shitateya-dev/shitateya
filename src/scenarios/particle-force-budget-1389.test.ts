import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import { ParticleForceBudgetStudioPanel } from "../features/timeline/ParticleForceBudgetStudioPanel";
import { ParticleLayerPanel } from "../features/timeline/ParticleLayerPanel";
import {
  classifyParticleBudgetThresholds,
  createDefaultParticleForceConfig,
  EMITTER_SHAPES,
  evaluateParticleForceBudget,
  exportParticleForceCsv,
  exportParticleForceMarkdown,
  exportParticleForcePackJson,
  getParticleVfxSample,
  PARTICLE_FORCE_MAX_PACK_BYTES,
  PARTICLE_FORCE_MAX_STORAGE_BYTES,
  PARTICLE_FORCE_MAX_STORAGE_NODES,
  PARTICLE_VFX_SAMPLES,
  type ParticleForceBudgetConfig,
  POLLUTED_OBJECT_KEYS,
  parseParticleForcePackJson,
  redactLocalPaths,
  renderParticleBudgetCurveSvg,
  renderParticleFieldSvg,
  sanitizeCsvCell,
  sanitizeMarkdownText,
  scanStrictParticleJson,
  validateParticleForceBudgetConfig,
} from "../features/timeline/particleForceBudgetEngine";
import {
  PARTICLE_FORCE_MAX_HISTORY,
  PARTICLE_FORCE_QUARANTINE_KEY,
  PARTICLE_FORCE_STORAGE_KEY,
  particleForceBudgetActions,
  resolveParticleForceProjectKey,
  useParticleForceBudgetStore,
} from "../features/timeline/particleForceBudgetStore";

// ---------------------------------------------------------------------------
// Minimal deterministic in-memory Storage & DOM harness (zero external deps)
// ---------------------------------------------------------------------------

function createMemoryStorage(initial?: Record<string, string>): Storage & {
  setItemCalls: number;
  removeItemCalls: number;
  rawMap: Map<string, string>;
} {
  const rawMap = new Map<string, string>(Object.entries(initial ?? {}));
  const store = {
    setItemCalls: 0,
    removeItemCalls: 0,
    rawMap,
    get length() {
      return rawMap.size;
    },
    clear() {
      rawMap.clear();
    },
    getItem(key: string) {
      return rawMap.has(key) ? (rawMap.get(key) ?? null) : null;
    },
    key(idx: number) {
      return Array.from(rawMap.keys())[idx] ?? null;
    },
    removeItem(key: string) {
      store.removeItemCalls += 1;
      rawMap.delete(key);
    },
    setItem(key: string, value: string) {
      store.setItemCalls += 1;
      rawMap.set(key, String(value));
    },
  };
  return store;
}

class MiniNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: MiniDoc | null;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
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
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx === -1) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
    return child;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(val: string) {
    this.childNodes = [];
    if (val) this.appendChild(new MiniText(val, this.ownerDocument));
  }
  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() {
    return true;
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(text: string, doc: MiniDoc | null) {
    super(3, "#text", doc);
    this.data = text;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = v;
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(v: string) {
    this.data = v;
  }
}

function findReactProps(el: MiniElement): Record<string, unknown> | null {
  for (const key of Object.keys(el)) {
    if (key.startsWith("__reactProps$")) {
      return (el as unknown as Record<string, Record<string, unknown>>)[key] ?? null;
    }
  }
  return null;
}

class MiniElement extends MiniNode {
  tagName: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  innerHTML = "";
  value = "";
  disabled = false;
  selected = false;
  files: File[] | null = null;
  get options(): MiniElement[] {
    return this.querySelectorAll("option");
  }
  constructor(tag: string, doc: MiniDoc) {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
  }
  get namespaceURI() {
    return "http://www.w3.org/1999/xhtml";
  }
  setAttribute(k: string, v: string) {
    const val = String(v);
    this.attributes.set(k, val);
    if (k === "value") this.value = val;
    if (k === "disabled") this.disabled = true;
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string) {
    this.attributes.delete(k);
    if (k === "disabled") this.disabled = false;
  }
  hasAttribute(k: string) {
    return this.attributes.has(k);
  }
  focus() {}
  blur() {}
  click(extraEvent?: Record<string, unknown>) {
    const props = findReactProps(this);
    if (typeof props?.onClick === "function") {
      (props.onClick as (ev: unknown) => void)({
        target: this,
        currentTarget: this,
        preventDefault() {},
        stopPropagation() {},
        ...extraEvent,
      });
    }
  }
  triggerEvent(name: string, payload: Record<string, unknown> = {}) {
    const props = findReactProps(this);
    const fn = props?.[name];
    if (typeof fn === "function") {
      (fn as (ev: unknown) => void)({
        target: this,
        currentTarget: this,
        nativeEvent: payload.nativeEvent ?? payload,
        preventDefault() {
          if (payload) payload.__prevented = true;
        },
        stopPropagation() {},
        ...payload,
      });
    }
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const m = /^([a-z]+)?(?:\[([a-z0-9-]+)(?:="([^"]*)")?\])?$/i.exec(selector);
    if (!m) return out;
    const [, tag, attr, val] = m;
    const walk = (n: MiniNode) => {
      for (const c of n.childNodes) {
        if (c instanceof MiniElement) {
          let ok = true;
          if (tag && c.tagName.toLowerCase() !== tag.toLowerCase()) ok = false;
          if (ok && attr) {
            if (!c.hasAttribute(attr)) ok = false;
            if (ok && val !== undefined && c.getAttribute(attr) !== val) ok = false;
          }
          if (ok) out.push(c);
          walk(c);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class MiniDoc extends MiniNode {
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: unknown = null;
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
}

function installDomEnv() {
  const doc = new MiniDoc();
  const winListeners = new Map<string, Set<unknown>>();
  const win = {
    document: doc,
    location: { origin: "https://shitateya.local" },
    HTMLIFrameElement: class MiniIFrameElement {},
    addEventListener(type: string, fn: unknown) {
      let s = winListeners.get(type);
      if (!s) {
        s = new Set();
        winListeners.set(type, s);
      }
      s.add(fn);
    },
    removeEventListener(type: string, fn: unknown) {
      winListeners.get(type)?.delete(fn);
    },
    getListenerCount(type: string) {
      return winListeners.get(type)?.size ?? 0;
    },
  };
  doc.defaultView = win;

  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  let root: Root | null = null;

  return {
    doc,
    win,
    container,
    async render(el: ReturnType<typeof createElement>) {
      await act(async () => {
        if (!root) root = createRoot(container as unknown as Element);
        root.render(createElement(StrictMode, null, el));
      });
    },
    async unmount() {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevAct;
    },
  };
}

function assertWellFormedSvg(svg: string) {
  expect(svg.startsWith("<svg ")).toBe(true);
  expect(svg.endsWith("</svg>")).toBe(true);
  // Check forbidden tokens case-insensitively
  const lower = svg.toLowerCase();
  for (const bad of [
    "var(",
    "url(",
    "<clippath",
    "<script",
    "<foreignobject",
    "<animate",
    "<set",
    "<use",
    "<image",
    "xlink:href=",
    "href=",
    "src=",
    "style=",
    "data:",
    "javascript:",
    "vbscript:",
  ]) {
    expect(lower, `SVG must not contain ${bad}`).not.toContain(bad);
  }
  expect(svg).not.toMatch(/\bon[a-z]+\s*=/i);
  // Ensure no illegal XML control characters or 0xFFFE / 0xFFFF
  for (let i = 0; i < svg.length; i++) {
    const c = svg.charCodeAt(i);
    expect(c === 0xfffe || c === 0xffff).toBe(false);
    expect((c >= 0x00 && c <= 0x08) || c === 0x0b || c === 0x0c || (c >= 0x0e && c <= 0x1f)).toBe(
      false,
    );
  }
  // Simple balanced tag check (fallback when DOMParser is absent)
  const tagStack: string[] = [];
  const tagRe = /<\/?([a-zA-Z0-9:_-]+)(?:\s[^<>]*?)?(\/?)>/g;
  let m: RegExpExecArray | null;
  while (true) {
    m = tagRe.exec(svg);
    if (!m) break;
    const isClose = m[0].startsWith("</");
    const isSelf = m[2] === "/";
    const name = m[1];
    if (isClose) {
      expect(tagStack.pop()).toBe(name);
    } else if (!isSelf) {
      tagStack.push(name);
    }
  }
  expect(tagStack).toEqual([]);
}

function SsrSnapshotProbe(props: { projectId: string; onRead: (snap: unknown) => void }) {
  props.onRead(useParticleForceBudgetStore(props.projectId));
  return null;
}

describe("Issue #1389: 物理パーティクル力場・同時描画負荷・60fps 描画予算検証スタジオ", () => {
  afterEach(() => {
    particleForceBudgetActions.resetForTesting(true);
    vi.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // S1: Strict physics, monotonicity, force effects, determinism, 6 samples, thresholds
  // -------------------------------------------------------------------------
  it("S1: 6種見本判定・厳密単調性・力場/形状効果・決定論・閾値境界・バリデーション", () => {
    // 6 VFX samples match required verdicts (including non-escalation for dense_smoke_overdraw_warn)
    expect(
      evaluateParticleForceBudget(getParticleVfxSample("snowfall_gentle_pass").config).verdict,
    ).toBe("pass");
    expect(
      evaluateParticleForceBudget(getParticleVfxSample("sparks_welding_pass").config).verdict,
    ).toBe("pass");
    expect(
      evaluateParticleForceBudget(getParticleVfxSample("sakura_petals_wind_pass").config).verdict,
    ).toBe("pass");
    expect(
      evaluateParticleForceBudget(getParticleVfxSample("magic_aura_ring_pass").config).verdict,
    ).toBe("pass");

    const smokeEval = evaluateParticleForceBudget(
      getParticleVfxSample("dense_smoke_overdraw_warn").config,
    );
    expect(smokeEval.verdict).toBe("warn");
    expect(smokeEval.overdrawRatio).toBeGreaterThan(4.0);
    expect(smokeEval.overdrawRatio).toBeLessThanOrEqual(10.0);
    expect(smokeEval.steadyActiveParticles).toBeLessThanOrEqual(30_000);
    expect(smokeEval.offscreenEscapePct).toBeLessThanOrEqual(85);

    const stormEval = evaluateParticleForceBudget(
      getParticleVfxSample("particle_storm_budget_fail").config,
    );
    expect(stormEval.verdict).toBe("fail");
    expect(stormEval.steadyActiveParticles).toBeGreaterThan(30_000);
    expect(stormEval.overdrawRatio).toBeGreaterThan(10.0);

    // Strict monotonicity
    const base = createDefaultParticleForceConfig();
    const evBase = evaluateParticleForceBudget(base);
    const evMoreRate = evaluateParticleForceBudget({
      ...base,
      emitRatePerSec: base.emitRatePerSec + 50,
    });
    expect(evMoreRate.steadyActiveParticles).toBeGreaterThan(evBase.steadyActiveParticles);
    expect(evMoreRate.overdrawRatio).toBeGreaterThan(evBase.overdrawRatio);

    const evMoreLife = evaluateParticleForceBudget({
      ...base,
      lifetimeSec: base.lifetimeSec + 1.5,
    });
    expect(evMoreLife.steadyActiveParticles).toBeGreaterThan(evBase.steadyActiveParticles);
    expect(evMoreLife.overdrawRatio).toBeGreaterThan(evBase.overdrawRatio);

    const evBigger = evaluateParticleForceBudget({
      ...base,
      particleSizePx: base.particleSizePx + 5,
    });
    expect(evBigger.overdrawRatio).toBeGreaterThan(evBase.overdrawRatio);

    const evEndScale = evaluateParticleForceBudget({
      ...base,
      endSizeScale: base.endSizeScale + 0.5,
    });
    expect(evEndScale.avgAreaPx).toBeGreaterThan(evBase.avgAreaPx);
    expect(evEndScale.overdrawRatio).toBeGreaterThan(evBase.overdrawRatio);

    // Emitter shapes produce distinct initial distributions
    const meanPosByShape = EMITTER_SHAPES.map((shape) => {
      const ev = evaluateParticleForceBudget({
        ...base,
        emitterShape: shape,
        previewTimeSec: 0,
      });
      expect(ev.activeAtPreviewTime).toBe(0);
      expect(ev.offscreenEscapePct).toBe(0);
      return `${ev.meanX.toFixed(1)},${ev.meanY.toFixed(1)}`;
    });
    expect(new Set(meanPosByShape).size).toBe(4);

    // Initial speed & cone spread change dispersion
    const evZeroSpd = evaluateParticleForceBudget({
      ...base,
      emitterShape: "point",
      initialSpeedPxPerSec: 0,
      gravityYPxPerSec2: 0,
      windXPxPerSec2: 0,
      turbulenceAmp: 0,
      previewTimeSec: 1.0,
    });
    const evHighSpd = evaluateParticleForceBudget({
      ...base,
      emitterShape: "point",
      initialSpeedPxPerSec: 400,
      coneSpreadDeg: 10,
      gravityYPxPerSec2: 0,
      windXPxPerSec2: 0,
      turbulenceAmp: 0,
      previewTimeSec: 1.0,
    });
    expect(evHighSpd.avgSpeedPxPerSec).toBeGreaterThan(evZeroSpd.avgSpeedPxPerSec);

    const evNarrow = evaluateParticleForceBudget({
      ...base,
      emitterShape: "point",
      initialSpeedPxPerSec: 300,
      coneSpreadDeg: 0,
      gravityYPxPerSec2: 0,
      windXPxPerSec2: 0,
      turbulenceAmp: 0,
      previewTimeSec: 1.0,
    });
    const evWide = evaluateParticleForceBudget({
      ...base,
      emitterShape: "point",
      initialSpeedPxPerSec: 300,
      coneSpreadDeg: 180,
      gravityYPxPerSec2: 0,
      windXPxPerSec2: 0,
      turbulenceAmp: 0,
      previewTimeSec: 1.0,
    });
    const xSpread = (ev: ReturnType<typeof evaluateParticleForceBudget>) =>
      Math.max(...ev.particles.map((p) => p.x)) - Math.min(...ev.particles.map((p) => p.x));
    expect(xSpread(evWide)).toBeGreaterThan(xSpread(evNarrow));

    // Gravity sign flips meanY
    const evGravPos = evaluateParticleForceBudget({
      ...base,
      emitterShape: "point",
      initialSpeedPxPerSec: 0,
      gravityYPxPerSec2: 500,
      windXPxPerSec2: 0,
      turbulenceAmp: 0,
      previewTimeSec: 1.0,
    });
    const evGravNeg = evaluateParticleForceBudget({
      ...base,
      emitterShape: "point",
      initialSpeedPxPerSec: 0,
      gravityYPxPerSec2: -500,
      windXPxPerSec2: 0,
      turbulenceAmp: 0,
      previewTimeSec: 1.0,
    });
    expect(evGravPos.meanY).toBeGreaterThan(760);
    expect(evGravNeg.meanY).toBeLessThan(760);

    // Wind sign flips meanX
    const evWindPos = evaluateParticleForceBudget({
      ...base,
      emitterShape: "point",
      initialSpeedPxPerSec: 0,
      gravityYPxPerSec2: 0,
      windXPxPerSec2: 500,
      turbulenceAmp: 0,
      previewTimeSec: 1.0,
    });
    const evWindNeg = evaluateParticleForceBudget({
      ...base,
      emitterShape: "point",
      initialSpeedPxPerSec: 0,
      gravityYPxPerSec2: 0,
      windXPxPerSec2: -500,
      turbulenceAmp: 0,
      previewTimeSec: 1.0,
    });
    expect(evWindPos.meanX).toBeGreaterThan(960);
    expect(evWindNeg.meanX).toBeLessThan(960);

    // Air drag decelerates & terminal velocity formula
    const evDragLow = evaluateParticleForceBudget({
      ...base,
      gravityYPxPerSec2: 400,
      windXPxPerSec2: 300,
      airDrag: 0.2,
      previewTimeSec: 2.0,
    });
    const evDragHigh = evaluateParticleForceBudget({
      ...base,
      gravityYPxPerSec2: 400,
      windXPxPerSec2: 300,
      airDrag: 4.0,
      previewTimeSec: 2.0,
    });
    expect(evDragHigh.avgSpeedPxPerSec).toBeLessThan(evDragLow.avgSpeedPxPerSec);
    expect(evDragHigh.terminalVelocityPxPerSec).toBeCloseTo(500 / 4.0, 6);
    const evDragZero = evaluateParticleForceBudget({ ...base, airDrag: 0 });
    expect(evDragZero.terminalVelocityPxPerSec).toBeNull();

    // Turbulence produces non-zero trajectory deviation
    const evNoTurb = evaluateParticleForceBudget({
      ...base,
      turbulenceAmp: 0,
      previewTimeSec: 2.0,
    });
    const evTurb = evaluateParticleForceBudget({
      ...base,
      turbulenceAmp: 250,
      previewTimeSec: 2.0,
    });
    expect(evTurb.particles[10].x).not.toBe(evNoTurb.particles[10].x);

    // Bit-identical determinism for same seed, difference for other seed
    const det1 = evaluateParticleForceBudget({ ...base, seed: 12345 });
    const det2 = evaluateParticleForceBudget({ ...base, seed: 12345 });
    const det3 = evaluateParticleForceBudget({ ...base, seed: 12346 });
    expect(det2).toEqual(det1);
    expect(det3.particles[0].x).not.toBe(det1.particles[0].x);

    // previewTimeSec === 0 still audits steady load!
    const zeroPreviewStorm = evaluateParticleForceBudget({
      ...getParticleVfxSample("particle_storm_budget_fail").config,
      previewTimeSec: 0,
    });
    expect(zeroPreviewStorm.activeAtPreviewTime).toBe(0);
    expect(zeroPreviewStorm.offscreenEscapePct).toBe(0);
    expect(zeroPreviewStorm.verdict).toBe("fail");

    // Exact audit threshold unit boundaries
    expect(classifyParticleBudgetThresholds(12000, 4.0, 65).verdict).toBe("pass");
    expect(classifyParticleBudgetThresholds(12000.01, 4.0, 65).verdict).toBe("warn");
    expect(classifyParticleBudgetThresholds(12000, 4.001, 65).verdict).toBe("warn");
    expect(classifyParticleBudgetThresholds(12000, 4.0, 65.01).verdict).toBe("warn");
    expect(classifyParticleBudgetThresholds(30000, 10.0, 85).verdict).toBe("warn");
    expect(classifyParticleBudgetThresholds(30000.01, 10.0, 85).verdict).toBe("fail");
    expect(classifyParticleBudgetThresholds(30000, 10.001, 85).verdict).toBe("fail");
    expect(classifyParticleBudgetThresholds(30000, 10.0, 85.01).verdict).toBe("fail");

    // Real simulation offscreen escape > 65 (warn) and > 85 (fail)
    const evEscapeWarn = evaluateParticleForceBudget({
      ...base,
      emitterShape: "point",
      initialSpeedPxPerSec: 1200,
      coneSpreadDeg: 180,
      gravityYPxPerSec2: 600,
      windXPxPerSec2: 400,
      airDrag: 0.2,
      turbulenceAmp: 0,
      lifetimeSec: 10,
      emitRatePerSec: 100,
      particleSizePx: 2,
      previewTimeSec: 4.5,
    });
    expect(evEscapeWarn.offscreenEscapePct).toBeGreaterThan(65);
    expect(evEscapeWarn.offscreenEscapePct).toBeLessThanOrEqual(85);
    expect(evEscapeWarn.verdict).toBe("warn");

    const evEscapeFail = evaluateParticleForceBudget({
      ...base,
      emitterShape: "point",
      initialSpeedPxPerSec: 1800,
      coneSpreadDeg: 60,
      windXPxPerSec2: 2000,
      gravityYPxPerSec2: 2000,
      airDrag: 0,
      lifetimeSec: 10,
      emitRatePerSec: 100,
      particleSizePx: 2,
      previewTimeSec: 10,
    });
    expect(evEscapeFail.offscreenEscapePct).toBeGreaterThan(85);
    expect(evEscapeFail.verdict).toBe("fail");

    // Negative zero normalization & strict validation
    const negZeroRes = validateParticleForceBudgetConfig({ ...base, windXPxPerSec2: -0 });
    expect(negZeroRes.ok).toBe(true);
    if (negZeroRes.ok) expect(Object.is(negZeroRes.value.windXPxPerSec2, -0)).toBe(false);
    expect(validateParticleForceBudgetConfig({ ...base, seed: 12.5 }).ok).toBe(false);
    expect(validateParticleForceBudgetConfig({ ...base, emitRatePerSec: 0 }).ok).toBe(false);
    expect(validateParticleForceBudgetConfig({ ...base, emitRatePerSec: 10001 }).ok).toBe(false);
    expect(validateParticleForceBudgetConfig({ ...base, airDrag: Number.NaN }).ok).toBe(false);
    expect(validateParticleForceBudgetConfig({ ...base, label: "x".repeat(81) }).ok).toBe(false);
    expect(PARTICLE_VFX_SAMPLES).toHaveLength(6);
  });

  // -------------------------------------------------------------------------
  // S2: UI individual controls update SVGs/metrics/verdict; collapsed = 0 writes
  // -------------------------------------------------------------------------
  it("S2: UI 初期折りたたみゼロ書込と個別操作による SVG/数値/判定連動", async () => {
    const env = installDomEnv();
    const mem = createMemoryStorage();
    try {
      await env.render(
        createElement(ParticleForceBudgetStudioPanel, {
          projectId: "proj-s2",
          storage: mem,
        }),
      );
      expect(mem.setItemCalls).toBe(0);
      expect(mem.removeItemCalls).toBe(0);
      expect(env.container.querySelector('[data-testid="particle-force-budget-panel"]')).toBeNull();

      // Switch projectId while collapsed -> still 0 writes
      await env.render(
        createElement(ParticleForceBudgetStudioPanel, {
          projectId: "proj-s2-b",
          storage: mem,
        }),
      );
      expect(mem.setItemCalls).toBe(0);
      expect(mem.removeItemCalls).toBe(0);

      // Expand
      const toggle = env.container.querySelector('[data-testid="particle-force-budget-toggle"]');
      expect(toggle).not.toBeNull();
      await act(async () => {
        toggle?.click();
      });
      // Still 0 writes just opening/closing unedited
      expect(mem.setItemCalls).toBe(0);
      expect(mem.removeItemCalls).toBe(0);

      const getFieldSvg = () =>
        env.container.querySelector('[data-testid="pfb-svg-field"]')?.innerHTML ?? "";
      const getCurveSvg = () =>
        env.container.querySelector('[data-testid="pfb-svg-curve"]')?.innerHTML ?? "";
      const initialField = getFieldSvg();
      const initialCurve = getCurveSvg();

      // Change sample -> fail preset
      const sampleSel = env.container.querySelector('[data-testid="pfb-sample-select"]');
      await act(async () => {
        sampleSel?.triggerEvent("onChange", {
          target: { value: "particle_storm_budget_fail" },
        });
      });
      expect(env.container.querySelector('[data-testid="pfb-header-verdict"]')?.textContent).toBe(
        "不合格",
      );
      expect(getFieldSvg()).not.toBe(initialField);
      expect(getCurveSvg()).not.toBe(initialCurve);

      // Change label, emitterShape, blendMode, numeric inputs
      const labelEl = env.container.querySelector('[data-testid="pfb-label-input"]');
      const emitterEl = env.container.querySelector('[data-testid="pfb-emitter-select"]');
      const blendEl = env.container.querySelector('[data-testid="pfb-blend-select"]');
      await act(async () => {
        labelEl?.triggerEvent("onChange", { target: { value: "検証火花" } });
        emitterEl?.triggerEvent("onChange", { target: { value: "circle_ring" } });
        blendEl?.triggerEvent("onChange", { target: { value: "screen" } });
      });
      expect(getFieldSvg()).toContain("検証火花");

      for (const [key, val] of [
        ["emitRatePerSec", "120"],
        ["lifetimeSec", "2"],
        ["initialSpeedPxPerSec", "300"],
        ["coneSpreadDeg", "120"],
        ["particleSizePx", "12"],
        ["endSizeScale", "0.5"],
        ["gravityYPxPerSec2", "-80"],
        ["windXPxPerSec2", "150"],
        ["airDrag", "2.0"],
        ["turbulenceAmp", "95"],
        ["previewTimeSec", "1.5"],
        ["seed", "777"],
      ] as const) {
        const inp = env.container.querySelector(`[data-testid="pfb-input-${key}"]`);
        expect(inp, `Missing input ${key}`).not.toBeNull();
        await act(async () => {
          inp?.triggerEvent("onChange", { target: { value: val } });
        });
      }
      expect(env.container.querySelector('[data-testid="pfb-header-verdict"]')?.textContent).toBe(
        "合格",
      );
    } finally {
      await env.unmount();
    }
  });

  // -------------------------------------------------------------------------
  // S3: SVG 2x + 4 exports + XSS / Formula / Local path sanitization
  // -------------------------------------------------------------------------
  it("S3: SVG 安全性・JSON 往復・CSV 数式/パス防御・Markdown 反復参照復号", () => {
    // Untruncated <=80-char evil labels covering ALL forbidden SVG tokens & illegal XML chars
    const evilPayloads = [
      "<script>alert(1)</script> &lt;script&gt; <clipPath id=x>",
      "<foreignObject><animate><set><use><image>",
      "onError=alert(1) src=x href=y xlink:href=z style=a:b",
      "var(--bg) url(http://x) javascript:alert(1) vbscript:x data:text/html",
      "bad\uFFFE\uFFFFfile:///Users/alice/secret.png",
    ];
    for (const payload of evilPayloads) {
      expect(payload.length).toBeLessThanOrEqual(80);
      const cfg = { ...createDefaultParticleForceConfig(), label: payload, airDrag: 0 };
      const ev = evaluateParticleForceBudget(cfg);
      assertWellFormedSvg(renderParticleFieldSvg(cfg, ev, "dark"));
      assertWellFormedSvg(renderParticleBudgetCurveSvg(cfg, ev, "light"));
    }

    const evilLabel =
      "<script>alert(1)</script> var(--x) javascript:alert(1) file:///Users/a/b.png";
    const evilCfg: ParticleForceBudgetConfig = {
      ...createDefaultParticleForceConfig(),
      label: evilLabel,
      airDrag: 0,
    };
    expect(evilLabel.length).toBeLessThanOrEqual(80);
    const evilEval = evaluateParticleForceBudget(evilCfg);

    const svgField = renderParticleFieldSvg(evilCfg, evilEval, "dark");
    const svgCurve = renderParticleBudgetCurveSvg(evilCfg, evilEval, "light");
    assertWellFormedSvg(svgField);
    assertWellFormedSvg(svgCurve);

    // JSON round-trip with label & terminalVelocity null
    const exportedJson = exportParticleForcePackJson(evilCfg);
    expect(exportedJson.ok).toBe(true);
    if (exportedJson.ok) {
      const parsed = parseParticleForcePackJson(exportedJson.value);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(parsed.value).toEqual(evilCfg);
    }

    // Invalid JSON pack imports rejected without modifying store
    const mem = createMemoryStorage();
    particleForceBudgetActions.loadSample("p-s3", "sparks_welding_pass", mem);
    const beforeSnap = particleForceBudgetActions.getSnapshot("p-s3", mem);
    const beforeRaw = mem.getItem(PARTICLE_FORCE_STORAGE_KEY);
    expect(
      particleForceBudgetActions.importPackJson(
        "p-s3",
        JSON.stringify({
          format: "shitateya.particle-force-budget",
          schemaVersion: 2,
          config: evilCfg,
        }),
        mem,
      ).ok,
    ).toBe(false);
    expect(
      particleForceBudgetActions.importPackJson(
        "p-s3",
        JSON.stringify({
          format: "shitateya.particle-force-budget",
          schemaVersion: 1,
          extra: 1,
          config: evilCfg,
        }),
        mem,
      ).ok,
    ).toBe(false);
    expect(particleForceBudgetActions.importPackJson("p-s3", "[]", mem).ok).toBe(false);
    expect(
      particleForceBudgetActions.importPackJson(
        "p-s3",
        JSON.stringify({
          format: "shitateya.particle-force-budget",
          schemaVersion: 1,
          config: { ...evilCfg, __quarantined: true },
        }),
        mem,
      ).ok,
    ).toBe(false);
    expect(particleForceBudgetActions.getSnapshot("p-s3", mem).config).toEqual(beforeSnap.config);
    expect(mem.getItem(PARTICLE_FORCE_STORAGE_KEY)).toBe(beforeRaw);

    // CSV formula injection & path redaction
    const csv = exportParticleForceCsv(evilCfg, evilEval);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.startsWith("\uFEFF\uFEFF")).toBe(false);
    expect(sanitizeCsvCell("-42.5")).toBe("-42.5"); // pure negative exempted
    expect(sanitizeCsvCell(" -42.5")).toBe("' -42.5"); // leading space NOT exempted
    expect(sanitizeCsvCell("\u00A0=1+1")).toBe("'\u00A0=1+1");
    expect(sanitizeCsvCell("\u2060=1+1")).toBe("'\u2060=1+1");
    expect(sanitizeCsvCell("\t=1+1")).toBe("'\t=1+1");
    expect(sanitizeCsvCell("\r=1+1")).toBe(`"'\r=1+1"`);
    expect(sanitizeCsvCell("\n=1+1")).toBe(`"'\n=1+1"`);
    expect(sanitizeCsvCell("https://example.com/home/page v1.0 1/2")).toBe(
      "https://example.com/home/page v1.0 1/2",
    );
    expect(redactLocalPaths("file:///Users/bob/a.png \\\\srv\\share\\f.txt")).toBe(
      "[local-path] [local-path]",
    );

    // Markdown iterative decode, fail-closed, schemes, fences, non-finite "—"
    const md = exportParticleForceMarkdown(evilCfg, evilEval);
    expect(md).toContain("—"); // airDrag === 0 -> terminal velocity "—"
    expect(sanitizeMarkdownText("ja&#x09;vascript&#58;alert(1)")).toContain("_blocked:");
    expect(sanitizeMarkdownText("file&#x3a;///Users/bob/a.png")).toContain("[local-path]");
    expect(sanitizeMarkdownText("```js\n~~~sh\n`x`")).not.toContain("```");
    expect(sanitizeMarkdownText("~~~sh")).not.toContain("~~~");
    expect(sanitizeMarkdownText("`code`")).not.toContain("`");
    // Unconverged 8-pass nested entity decoding fails closed to "[sanitized]"
    const deepAmp = `${"&".repeat(10)}${"amp;".repeat(10)}lt;`;
    expect(sanitizeMarkdownText(deepAmp)).toBe("[sanitized]");
  });

  // -------------------------------------------------------------------------
  // S4: Strict iterative JSON scanner boundaries
  // -------------------------------------------------------------------------
  it("S4: 厳格 JSON スキャナ境界（BOM/深さ/ノード/制御文字/サロゲート/汚染キー/非有限）", () => {
    // BOM handling
    expect(scanStrictParticleJson('\uFEFF{"a":1}').ok).toBe(true);
    expect(scanStrictParticleJson("\uFEFF").ok).toBe(false);
    expect(scanStrictParticleJson('\uFEFF\uFEFF{"a":1}').ok).toBe(false);
    expect(scanStrictParticleJson('{"a":"\uFEFF"}').ok).toBe(false);
    expect(scanStrictParticleJson('{"a":"\\uFEFF"}').ok).toBe(false);

    // UTF-8 byte cap BEFORE BOM strip
    const over1M = `\uFEFF${" ".repeat(PARTICLE_FORCE_MAX_PACK_BYTES)}`;
    expect(scanStrictParticleJson(over1M).ok).toBe(false);

    // Depth 16 accepted (with leaf), 17 rejected, very deep unclosed non-SO
    const d16 = `${"[".repeat(16)}1${"]".repeat(16)}`;
    const d17 = `${"[".repeat(17)}1${"]".repeat(17)}`;
    expect(scanStrictParticleJson(d16).ok).toBe(true);
    expect(scanStrictParticleJson(d17).ok).toBe(false);
    expect(scanStrictParticleJson("[".repeat(5000)).ok).toBe(false);

    // Node cap boundary (10,000 ok vs 10,001 rejected)
    const n10k = `[${Array(9999).fill("1").join(",")}]`; // 1 array + 9999 items = 10,000
    const n10k1 = `[${Array(10000).fill("1").join(",")}]`; // 10,001
    expect(scanStrictParticleJson(n10k).ok).toBe(true);
    expect(scanStrictParticleJson(n10k1).ok).toBe(false);

    // Key short escapes forbidden, value \b/\f forbidden, value \n/\r/\t allowed
    for (const kEsc of ["\\b", "\\f", "\\n", "\\r", "\\t"]) {
      expect(scanStrictParticleJson(`{"a${kEsc}b":1}`).ok).toBe(false);
    }
    expect(scanStrictParticleJson('{"a":"\\b"}').ok).toBe(false);
    expect(scanStrictParticleJson('{"a":"\\f"}').ok).toBe(false);
    expect(scanStrictParticleJson('{"a":"line1\\nline2\\r\\t!"}').ok).toBe(true);

    // DEL (\u007F), C1 (\u0080-\u009F), lone surrogates rejected; valid surrogate pair accepted
    expect(scanStrictParticleJson('{"a":"\\u007F"}').ok).toBe(false);
    expect(scanStrictParticleJson('{"a":"\\u0085"}').ok).toBe(false);
    expect(scanStrictParticleJson('{"a":"\\uD83D"}').ok).toBe(false);
    expect(scanStrictParticleJson('{"a":"\\uDE00"}').ok).toBe(false);
    expect(scanStrictParticleJson('{"a":"\\uD83D\\uDE00"}').ok).toBe(true);

    // Duplicate decoded key, polluted keys (raw + \uXXXX), trailing garbage, __quarantined, 1e309 / -1e309
    expect(scanStrictParticleJson('{"a":1,"\\u0061":2}').ok).toBe(false);
    for (const pk of POLLUTED_OBJECT_KEYS) {
      expect(scanStrictParticleJson(`{"${pk}":1}`).ok).toBe(false);
    }
    expect(scanStrictParticleJson('{"\\u005f\\u005fproto\\u005f\\u005f":1}').ok).toBe(false);
    expect(scanStrictParticleJson('{"a":1} trailing').ok).toBe(false);
    expect(scanStrictParticleJson('{"__quarantined":true}').ok).toBe(false);
    expect(scanStrictParticleJson('{"a":1e309}').ok).toBe(false);
    expect(scanStrictParticleJson('{"a":-1e309}').ok).toBe(false);
  });

  // -------------------------------------------------------------------------
  // S5: Isolated store, 3-pattern corruption recovery, both-key 3-point rollback, 50 Undo/Redo
  // -------------------------------------------------------------------------
  it("S5: 作品分離・50段Undo/Redo・破損3パターン・両キー3点ロールバック・SSR不変参照", () => {
    // Polluted keys & "__default__" safe & collision-free as projectId
    const keyDefault = resolveParticleForceProjectKey(null);
    const keyBlank = resolveParticleForceProjectKey("   ");
    const keyLiteralDefault = resolveParticleForceProjectKey("__default__");
    expect(keyDefault).toBe(keyBlank);
    expect(keyLiteralDefault).not.toBe(keyDefault);
    for (const pk of POLLUTED_OBJECT_KEYS) {
      expect(resolveParticleForceProjectKey(pk)).not.toBe(keyDefault);
    }

    // 50-step Undo/Redo cap & project separation
    const mem = createMemoryStorage();
    for (let i = 1; i <= PARTICLE_FORCE_MAX_HISTORY + 5; i++) {
      expect(particleForceBudgetActions.updateConfig("proj-A", { seed: i + 1 }, mem).ok).toBe(true);
    }
    expect(particleForceBudgetActions.getSnapshot("proj-A", mem).undoCount).toBe(
      PARTICLE_FORCE_MAX_HISTORY,
    );
    expect(particleForceBudgetActions.getSnapshot("proj-B", mem).undoCount).toBe(0);
    expect(particleForceBudgetActions.undo("proj-A", mem).ok).toBe(true);
    expect(particleForceBudgetActions.getSnapshot("proj-A", mem).redoCount).toBe(1);
    expect(particleForceBudgetActions.redo("proj-A", mem).ok).toBe(true);

    // Pattern 1: Normal-only corruption -> clearScopeQuarantine 0 writes, clearTopLevelCorruption recovers
    particleForceBudgetActions.resetForTesting(true, mem);
    mem.rawMap.set(PARTICLE_FORCE_STORAGE_KEY, "{broken");
    mem.setItemCalls = 0;
    mem.removeItemCalls = 0;
    expect(particleForceBudgetActions.getSnapshot("proj-A", mem).topLevelCorrupted).toBe(true);
    expect(mem.setItemCalls).toBe(0);
    expect(mem.removeItemCalls).toBe(0);
    expect(particleForceBudgetActions.clearScopeQuarantine("proj-A", mem).ok).toBe(false);
    expect(mem.setItemCalls).toBe(0);
    expect(particleForceBudgetActions.clearTopLevelCorruption(mem).ok).toBe(true);
    expect(particleForceBudgetActions.getSnapshot("proj-A", mem).topLevelCorrupted).toBe(false);

    // Pattern 2: Quarantine-only corruption -> BOTH clearQuarantineCorruption AND clearTopLevelCorruption preserve normal projects!
    particleForceBudgetActions.resetForTesting(true, mem);
    particleForceBudgetActions.updateConfig("proj-keep", { label: "保持作品" }, mem);
    particleForceBudgetActions.resetForTesting(false, mem);
    mem.rawMap.set(PARTICLE_FORCE_QUARANTINE_KEY, "{bad-q");
    const snapQ = particleForceBudgetActions.getSnapshot("proj-keep", mem);
    expect(snapQ.topLevelCorrupted).toBe(false);
    expect(snapQ.quarantineCorrupted).toBe(true);
    expect(snapQ.config.label).toBe("保持作品");
    // B1 regression: clearTopLevelCorruption() must NOT wipe normal projects when only quarantine key is corrupted
    expect(particleForceBudgetActions.clearTopLevelCorruption(mem).ok).toBe(true);
    const afterTopCall = particleForceBudgetActions.getSnapshot("proj-keep", mem);
    expect(afterTopCall.quarantineCorrupted).toBe(false); // already cleared!
    expect(afterTopCall.config.label).toBe("保持作品");

    // Pattern 3: Both keys simultaneously corrupted -> clearScopeQuarantine blocked, clearTopLevelCorruption recovers both
    particleForceBudgetActions.resetForTesting(true, mem);
    mem.rawMap.set(PARTICLE_FORCE_STORAGE_KEY, "{bad-n");
    mem.rawMap.set(PARTICLE_FORCE_QUARANTINE_KEY, "{bad-q");
    expect(particleForceBudgetActions.getSnapshot("p", mem).topLevelCorrupted).toBe(true);
    expect(particleForceBudgetActions.getSnapshot("p", mem).quarantineCorrupted).toBe(true);
    expect(particleForceBudgetActions.clearScopeQuarantine("p", mem).ok).toBe(false);
    expect(particleForceBudgetActions.clearTopLevelCorruption(mem).ok).toBe(true);
    expect(particleForceBudgetActions.getSnapshot("p", mem).topLevelCorrupted).toBe(false);
    expect(particleForceBudgetActions.getSnapshot("p", mem).quarantineCorrupted).toBe(false);

    // Silent read-back mismatch -> full 3-point rollback + unconditional lastError restore (even null)
    const flakyStorage = createMemoryStorage();
    particleForceBudgetActions.resetForTesting(true, flakyStorage);
    particleForceBudgetActions.updateConfig("p-rb", { seed: 42 }, flakyStorage);
    const prevRaw = flakyStorage.getItem(PARTICLE_FORCE_STORAGE_KEY);
    const origSet = flakyStorage.setItem.bind(flakyStorage);
    let corruptOnce = true;
    flakyStorage.setItem = (k: string, v: string) => {
      if (corruptOnce) {
        corruptOnce = false;
        origSet(k, "CORRUPTED_SILENT");
        return;
      }
      origSet(k, v);
    };
    const failRes = particleForceBudgetActions.updateConfig("p-rb", { seed: 99 }, flakyStorage);
    expect(failRes.ok).toBe(false);
    expect(failRes.error).toBeTruthy();
    expect(flakyStorage.getItem(PARTICLE_FORCE_STORAGE_KEY)).toBe(prevRaw);
    expect(particleForceBudgetActions.getSnapshot("p-rb", flakyStorage).config.seed).toBe(42);
    expect(particleForceBudgetActions.getSnapshot("p-rb", flakyStorage).lastError).toBeNull();

    // Combined 4 MiB / 100,000 nodes constants & REAL pre-write 4 MiB rejection
    expect(PARTICLE_FORCE_MAX_STORAGE_BYTES).toBe(4_194_304);
    expect(PARTICLE_FORCE_MAX_STORAGE_NODES).toBe(100_000);
    const hugeQMem = createMemoryStorage({
      [PARTICLE_FORCE_QUARANTINE_KEY]: JSON.stringify({
        version: 1,
        entries: [{ projectKey: 'id:"huge-q"', raw: "A".repeat(4_194_200), reason: "size-test" }],
      }),
    });
    particleForceBudgetActions.resetForTesting(false, hugeQMem);
    hugeQMem.setItemCalls = 0;
    const overRes = particleForceBudgetActions.updateConfig("proj-over", { seed: 7 }, hugeQMem);
    expect(overRes.ok).toBe(false);
    expect(overRes.error).toContain("4 MiB");
    expect(hugeQMem.setItemCalls).toBe(0);

    // B2 regression: inline quarantined entry inside normal key is migrated to quarantine key & preserved across another project's edit/undo/redo
    const inlineMem = createMemoryStorage({
      [PARTICLE_FORCE_STORAGE_KEY]: JSON.stringify({
        version: 1,
        entries: [
          {
            projectKey: 'id:"good"',
            config: createDefaultParticleForceConfig(),
            updatedAt: "2026-12-24T00:00:00.000Z",
          },
          {
            projectKey: 'id:"bad"',
            config: { broken: true },
            updatedAt: "2026-12-24T00:00:00.000Z",
          },
        ],
      }),
    });
    particleForceBudgetActions.resetForTesting(false, inlineMem);
    expect(particleForceBudgetActions.getSnapshot("bad", inlineMem).quarantined).toBe(true);
    expect(particleForceBudgetActions.updateConfig("good", { seed: 321 }, inlineMem).ok).toBe(true);
    expect(particleForceBudgetActions.undo("good", inlineMem).ok).toBe(true);
    expect(particleForceBudgetActions.redo("good", inlineMem).ok).toBe(true);
    // Simulate reload from storage -> "bad" MUST STILL be quarantined!
    particleForceBudgetActions.resetForTesting(false, inlineMem);
    expect(particleForceBudgetActions.getSnapshot("bad", inlineMem).quarantined).toBe(true);
    expect(particleForceBudgetActions.getSnapshot("good", inlineMem).config.seed).toBe(321);

    // Both-key 3-point rollback: normal write succeeds, quarantine write throws, absent quarantine key removed & rollback throw absorbed
    const dualMem = createMemoryStorage({
      [PARTICLE_FORCE_STORAGE_KEY]: JSON.stringify({
        version: 1,
        entries: [
          { projectKey: 'id:"bad2"', config: { broken: 1 }, updatedAt: "2026-12-24T00:00:00.000Z" },
        ],
      }),
    });
    particleForceBudgetActions.resetForTesting(false, dualMem);
    const origDualNormal = dualMem.getItem(PARTICLE_FORCE_STORAGE_KEY);
    const origDualSet = dualMem.setItem.bind(dualMem);
    const origDualRemove = dualMem.removeItem.bind(dualMem);
    let qFailed = false;
    dualMem.setItem = (k: string, v: string) => {
      if (k === PARTICLE_FORCE_QUARANTINE_KEY && !qFailed) {
        qFailed = true;
        throw new Error("QuotaExceeded");
      }
      origDualSet(k, v);
    };
    dualMem.removeItem = (k: string) => {
      origDualRemove(k);
    };
    const dualRes = particleForceBudgetActions.updateConfig("ok2", { seed: 88 }, dualMem);
    expect(dualRes.ok).toBe(false);
    expect(dualMem.getItem(PARTICLE_FORCE_STORAGE_KEY)).toBe(origDualNormal);
    expect(dualMem.getItem(PARTICLE_FORCE_QUARANTINE_KEY)).toBeNull();
    expect(particleForceBudgetActions.getSnapshot("ok2", dualMem).config.seed).toBe(101);

    // prevRead failure early reject (0 writes)
    const unReadMem = createMemoryStorage();
    particleForceBudgetActions.resetForTesting(true, unReadMem);
    particleForceBudgetActions.getSnapshot("p-pr", unReadMem); // hydrate cleanly first
    unReadMem.getItem = () => {
      throw new Error("SecurityError");
    };
    unReadMem.setItemCalls = 0;
    expect(particleForceBudgetActions.updateConfig("p-pr", { seed: 55 }, unReadMem).ok).toBe(false);
    expect(unReadMem.setItemCalls).toBe(0);

    // SSR / SecurityError getter / cached immutable getServerSnapshot
    const origLs = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    try {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        get() {
          throw new Error("SecurityError");
        },
      });
      particleForceBudgetActions.resetForTesting(false);
      let s1: unknown;
      let s2: unknown;
      renderToStaticMarkup(
        createElement(SsrSnapshotProbe, {
          projectId: "ssr-proj",
          onRead: (snap) => {
            s1 = snap;
          },
        }),
      );
      renderToStaticMarkup(
        createElement(SsrSnapshotProbe, {
          projectId: "ssr-proj",
          onRead: (snap) => {
            s2 = snap;
          },
        }),
      );
      expect(s1).toBe(s2); // cached immutable getServerSnapshot!
      expect(Object.isFrozen(s1)).toBe(true);
      expect(useSyncExternalStore).toBeTypeOf("function");
    } finally {
      if (origLs) Object.defineProperty(globalThis, "localStorage", origLs);
    }
  });

  // -------------------------------------------------------------------------
  // S6: Always-visible banner under disabled=true, modal double-fire, LIFO Escape,
  //     FileReader generation/self-abort, Blob 3-point validation, key guards
  // -------------------------------------------------------------------------
  it("S6: 保護バナー常時可視・モーダル2連打防止・LIFO Escape・FileReader/Blob・キー保護", async () => {
    const env = installDomEnv();
    const mem = createMemoryStorage({
      [PARTICLE_FORCE_STORAGE_KEY]: "{broken",
    });
    const origFileReader = (globalThis as Record<string, unknown>).FileReader;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;

    try {
      // Mount collapsed & disabled=true -> protection banner MUST remain visible & modal opens, confirm disabled
      await env.render(
        createElement(ParticleForceBudgetStudioPanel, {
          projectId: "proj-s6",
          disabled: true,
          storage: mem,
        }),
      );
      expect(env.container.querySelector('[data-testid="pfb-protection-banner"]')).not.toBeNull();
      const openBtn = env.container.querySelector('[data-testid="pfb-open-clear-top-btn"]');
      await act(async () => {
        openBtn?.click();
      });
      const confirmBtn = env.container.querySelector('[data-testid="pfb-recovery-confirm-btn"]');
      expect(confirmBtn?.disabled).toBe(true);
      expect(hasActiveModalEscapeHandler()).toBe(true);

      // LIFO Escape ordering
      const upperClosed = vi.fn();
      const offUpper = registerModalEscapeHandler(upperClosed);
      expect(invokeTopModalEscapeHandler()).toBe(true);
      expect(upperClosed).toHaveBeenCalledTimes(1);
      offUpper();
      await act(async () => {
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(env.container.querySelector('[data-testid="pfb-recovery-modal-backdrop"]')).toBeNull();

      // Zero raw window.addEventListener("keydown")
      expect(env.win.getListenerCount("keydown")).toBe(0);

      // Enable & confirm recovery FAILING while COLLAPSED -> B3: single role="alert" MUST render visibly!
      const origSetItem = mem.setItem.bind(mem);
      let failOnce = true;
      mem.setItem = (k: string, v: string) => {
        if (failOnce) {
          failOnce = false;
          throw new Error("Quota");
        }
        origSetItem(k, v);
      };
      await env.render(
        createElement(ParticleForceBudgetStudioPanel, {
          projectId: "proj-s6",
          disabled: false,
          storage: mem,
        }),
      );
      const openFailBtn = env.container.querySelector('[data-testid="pfb-open-clear-top-btn"]');
      await act(async () => {
        openFailBtn?.click();
      });
      // Modal backdrop inner click MUST keep modal open, outer click closes
      const backdrop = env.container.querySelector('[data-testid="pfb-recovery-modal-backdrop"]');
      const innerCard = backdrop?.childNodes[0] as MiniElement | undefined;
      await act(async () => {
        backdrop?.triggerEvent("onMouseDown", { target: innerCard, currentTarget: backdrop });
      });
      expect(
        env.container.querySelector('[data-testid="pfb-recovery-modal-backdrop"]'),
      ).not.toBeNull();
      const failConfirmBtn = env.container.querySelector(
        '[data-testid="pfb-recovery-confirm-btn"]',
      );
      await act(async () => {
        failConfirmBtn?.click();
        failConfirmBtn?.click(); // WeakSet blocks 2nd click in same open modal
      });
      expect(env.container.querySelector('[data-testid="pfb-alert"]')).not.toBeNull();
      await act(async () => {
        backdrop?.triggerEvent("onMouseDown", { target: backdrop, currentTarget: backdrop });
      });
      expect(env.container.querySelector('[data-testid="pfb-recovery-modal-backdrop"]')).toBeNull();

      // Re-open & confirm recovery twice in same batch (WeakSet lock prevents 2nd write)
      const openBtn2 = env.container.querySelector('[data-testid="pfb-open-clear-top-btn"]');
      await act(async () => {
        openBtn2?.click();
      });
      const confirmBtn2 = env.container.querySelector('[data-testid="pfb-recovery-confirm-btn"]');
      mem.setItemCalls = 0;
      await act(async () => {
        confirmBtn2?.click();
        confirmBtn2?.click();
      });
      expect(mem.setItemCalls).toBe(1);

      // Expand & test invalid Blob URL (must NOT call revokeObjectURL)
      const toggle = env.container.querySelector('[data-testid="particle-force-budget-toggle"]');
      await act(async () => {
        toggle?.click();
      });
      const revokeSpy = vi.fn();
      URL.createObjectURL = vi.fn(() => "blob:https://evil.example/123");
      URL.revokeObjectURL = revokeSpy;
      const exportBtn = env.container.querySelector('[data-testid="pfb-export-json-btn"]');
      await act(async () => {
        exportBtn?.click();
      });
      expect(revokeSpy).not.toHaveBeenCalled();
      const firstAlertText = env.container.querySelector('[data-testid="pfb-alert"]')?.textContent;
      expect(firstAlertText).toBeTruthy();

      // Existing alert MUST NOT be overwritten by a subsequent export failure
      await act(async () => {
        exportBtn?.click();
      });
      expect(env.container.querySelector('[data-testid="pfb-alert"]')?.textContent).toBe(
        firstAlertText,
      );

      // origin === "null" accepts ONLY blob:null/ and rejects blob:https://evil.example/, plus a.click() throw revokes in finally
      const prevOrigin = env.win.location.origin;
      env.win.location.origin = "null";
      try {
        URL.createObjectURL = vi.fn(() => "blob:https://evil.example/999");
        await act(async () => {
          exportBtn?.click();
        });
        expect(revokeSpy).not.toHaveBeenCalled();

        const validNullUrl = "blob:null/abc-123";
        URL.createObjectURL = vi.fn(() => validNullUrl);
        const origCreateEl = env.doc.createElement.bind(env.doc);
        env.doc.createElement = (tag: string) => {
          const el = origCreateEl(tag);
          if (tag === "a") {
            el.click = () => {
              throw new Error("ClickBlocked");
            };
          }
          return el;
        };
        await act(async () => {
          exportBtn?.click();
        });
        expect(revokeSpy).toHaveBeenCalledWith(validNullUrl);
        env.doc.createElement = origCreateEl;
      } finally {
        env.win.location.origin = prevOrigin;
      }

      // Close previous alert so FileReader error assertions observe fresh messages
      const closeAlertBtn = env.container.querySelector('button[aria-label="エラーを閉じる"]');
      await act(async () => {
        closeAlertBtn?.click();
      });

      // FileReader 1 MiB early reject + readAsText throw + stale onerror/onabort ignored
      const readers: Array<{
        onload: (() => void) | null;
        onerror: (() => void) | null;
        onabort: (() => void) | null;
        result: unknown;
        aborted: boolean;
        abort: () => void;
      }> = [];
      const readSpy = vi.fn();
      let throwOnRead = false;
      (globalThis as Record<string, unknown>).FileReader = class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        result: unknown = null;
        aborted = false;
        constructor() {
          readers.push(this);
        }
        abort() {
          this.aborted = true;
        }
        readAsText(file: File) {
          readSpy(file);
          if (throwOnRead) throw new Error("ReadSyncFail");
        }
      };
      const fileInput = env.container.querySelector('[data-testid="pfb-import-file-input"]');
      await act(async () => {
        fileInput?.triggerEvent("onChange", {
          target: {
            files: [{ size: PARTICLE_FORCE_MAX_PACK_BYTES + 1, name: "huge.json" }],
            value: "huge.json",
          },
        });
      });
      expect(readSpy).not.toHaveBeenCalled();

      // Superseding reader + late onerror from aborted old reader ignored + non-string result rejected
      await act(async () => {
        fileInput?.triggerEvent("onChange", {
          target: { files: [{ size: 12, name: "r1.json" }], value: "r1.json" },
        });
      });
      const r1 = readers[readers.length - 1];
      await act(async () => {
        fileInput?.triggerEvent("onChange", {
          target: { files: [{ size: 12, name: "r2.json" }], value: "r2.json" },
        });
      });
      const r2 = readers[readers.length - 1];
      expect(r1.aborted).toBe(true);
      await act(async () => {
        r1.onerror?.();
        r2.result = new ArrayBuffer(4);
        r2.onload?.();
      });
      expect(env.container.querySelector('[data-testid="pfb-alert"]')?.textContent).toContain(
        "テキスト形式",
      );

      // Synchronous readAsText throw handled cleanly
      throwOnRead = true;
      await act(async () => {
        fileInput?.triggerEvent("onChange", {
          target: { files: [{ size: 12, name: "r3.json" }], value: "r3.json" },
        });
      });
      expect(env.container.querySelector('[data-testid="pfb-alert"]')?.textContent).toContain(
        "読み込み開始に失敗",
      );

      // Protected keyboard event on <select> does NOT call preventDefault and blocks subsequent onChange
      const sampleSel = env.container.querySelector('[data-testid="pfb-sample-select"]');
      const guardPayload: Record<string, unknown> = {
        key: "Enter",
        repeat: true,
        nativeEvent: { isComposing: false },
      };
      const beforeSeed = particleForceBudgetActions.getSnapshot("proj-s6", mem).config.seed;
      await act(async () => {
        sampleSel?.triggerEvent("onKeyDown", guardPayload);
        sampleSel?.triggerEvent("onChange", { target: { value: "particle_storm_budget_fail" } });
      });
      expect(guardPayload.__prevented).toBeUndefined();
      expect(particleForceBudgetActions.getSnapshot("proj-s6", mem).config.seed).toBe(beforeSeed);

      // Button-side protected key guard + blur release
      const undoBtn = env.container.querySelector('[data-testid="pfb-undo-btn"]');
      const btnGuard: Record<string, unknown> = {
        key: "Enter",
        ctrlKey: true,
        nativeEvent: { isComposing: false },
      };
      await act(async () => {
        undoBtn?.triggerEvent("onKeyDown", btnGuard);
        undoBtn?.triggerEvent("onBlur", {});
      });
      expect(btnGuard.__prevented).toBeUndefined();
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      (globalThis as Record<string, unknown>).FileReader = origFileReader;
      await env.unmount();
    }
  });

  // -------------------------------------------------------------------------
  // S7: ParticleLayerPanel integration, SSR safety, theme.css & static checks
  // -------------------------------------------------------------------------
  it("S7: ParticleLayerPanel 外側配置・SSR 安全・theme.css 準拠・禁止表現ゼロ", () => {
    const studioStub = {
      playheadMs: 0,
      timeline: {
        projectId: "proj-7",
        width: 1920,
        height: 1080,
        fps: 30,
        totalDurationMs: 5000,
        activeMixPreset: "full_mix",
        audibleTrackIds: [],
        tracks: [],
        duckingRules: [],
        revision: 1,
      },
    } as unknown as StudioStateController;

    const html = renderToStaticMarkup(createElement(ParticleLayerPanel, { studio: studioStub }));
    expect(html).toContain('data-testid="particle-force-budget-root"');
    expect(html).toContain('data-testid="particle-force-budget-toggle"');
    expect(html).not.toContain("proj-7"); // raw projectId not exposed in UI
    expect(html).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);

    // Static CSS token & banned class audit
    const root = resolve(__dirname, "../..");
    const themeCss = readFileSync(resolve(root, "src/styles/theme.css"), "utf8");
    const definedVars = new Set([...themeCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map((m) => m[1]));
    const panelSrc = readFileSync(
      resolve(root, "src/features/timeline/ParticleForceBudgetStudioPanel.tsx"),
      "utf8",
    );
    const panelCodeOnly = panelSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    const refs = [...panelCodeOnly.matchAll(/var\((--[a-zA-Z0-9_-]+)\)/g)].map((m) => m[1]);
    expect(refs.filter((name) => !definedVars.has(name))).toEqual([]);
    expect(panelCodeOnly).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelCodeOnly).not.toMatch(/rgba?\(/);
    expect(panelCodeOnly).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(panelCodeOnly).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(panelCodeOnly).not.toMatch(/window\.addEventListener\(\s*["']keydown["']/);
  });
});
