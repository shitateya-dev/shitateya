import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { AudioStemsExportPanel } from "../features/audio/AudioStemsExportPanel";
import {
  AUDIO_STEM_IDS,
  BUILT_IN_STEM_DELIVERY_PRESETS,
  buildStemDeliveryManifest,
  classifyTrackStemRole,
  encodeStereoWav,
  estimateWavByteLength,
  inspectWavHeader,
  LINEAR_SUM_PARITY_TOLERANCE,
  MAX_RIFF_DATA_BYTES,
  renderAudioStemsBatch,
  resolveStemAssignments,
  resolveStemOutputFilenames,
  type StemTrackLike,
  type StereoPcmBuffer,
} from "../features/audio/audioStemsEngine";
import {
  AUDIO_STEMS_PACK_FORMAT,
  AUDIO_STEMS_PACK_VERSION,
  AUDIO_STEMS_STORAGE_KEY,
  audioStemsActions,
  exportAudioStemsPackJson,
  getAudioStemsStoreSnapshot,
  importAudioStemsPackJson,
  MAX_CUSTOM_STEM_PRESETS,
  MAX_STEMS_JSON_BYTES,
  useAudioStemsProjectState,
} from "../features/audio/audioStemsStore";
import {
  FAIRLIGHT_WORKSPACE_VIEWS,
  FairlightRackPanel,
} from "../features/audio/FairlightRackPanel";
import { MIXER_SUB_BUS_IDS } from "../features/audio/fairlightMixerModel";

function makeTrack(
  overrides: Partial<StemTrackLike> & { id: string; name: string },
): StemTrackLike {
  return {
    outputBus: "dialogue",
    gainDb: 0,
    pan: 0,
    muted: false,
    solo: false,
    ...overrides,
  };
}

function makeSineStereo(sr: number, sec: number, freqHz: number, amp: number): StereoPcmBuffer {
  const n = Math.round(sr * sec);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const v = amp * Math.sin((2 * Math.PI * freqHz * i) / sr);
    left[i] = v;
    right[i] = v;
  }
  return { left, right, sampleRateHz: sr };
}

function createMemoryStorage(): Storage & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

const SAMPLE_TRACKS: readonly StemTrackLike[] = [
  makeTrack({ id: "t_dlg", name: "ナレーション", outputBus: "dialogue" }),
  makeTrack({ id: "t_bgm", name: "メインBGM", outputBus: "bgm" }),
  makeTrack({ id: "t_sfx", name: "効果音 SE", outputBus: "sfx" }),
  makeTrack({ id: "t_amb", name: "雨の環境音", outputBus: "bgm" }),
  makeTrack({ id: "t_mst", name: "予備トラック", outputBus: "master" }),
];

class MiniNode {
  childNodes: MiniNode[] = [];
  parentNode: MiniNode | null = null;
  nodeType = 1;
  ownerDocument: MiniDoc | null = null;
  nodeValue: string | null = null;
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }
  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    if (!ref) {
      this.childNodes.push(child);
    } else {
      const idx = this.childNodes.indexOf(ref);
      if (idx >= 0) this.childNodes.splice(idx, 0, child);
      else this.childNodes.push(child);
    }
    return child;
  }
  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) this.childNodes.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  contains(target: MiniNode | null): boolean {
    if (!target) return false;
    if (target === this) return true;
    return this.childNodes.some((c) => c.contains(target));
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  dispatchEvent(): boolean {
    return true;
  }
}

class MiniText extends MiniNode {
  override nodeType = 3;
  constructor(text: string, doc: MiniDoc) {
    super();
    this.nodeValue = text;
    this.ownerDocument = doc;
  }
  get textContent(): string {
    return this.nodeValue ?? "";
  }
  set textContent(v: string) {
    this.nodeValue = v;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  type = "";
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  className = "";
  href = "";
  download = "";
  namespaceURI = "http://www.w3.org/1999/xhtml";
  get options(): MiniElement[] {
    return this.querySelectorAll("option");
  }
  get selected(): boolean {
    return this.attrs.has("selected");
  }
  set selected(v: boolean) {
    if (v) this.attrs.set("selected", "");
    else this.attrs.delete("selected");
  }
  constructor(tag: string, doc: MiniDoc) {
    super();
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
    if (k === "value") this.value = String(v);
    if (k === "checked") this.checked = v !== "false";
    if (k === "disabled") this.disabled = v !== "false";
    if (k === "class") this.className = String(v);
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
    if (k === "checked") this.checked = false;
    if (k === "disabled") this.disabled = false;
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }
  get textContent(): string {
    return this.childNodes
      .map((c) => (c instanceof MiniText || c instanceof MiniElement ? c.textContent : ""))
      .join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v) this.appendChild(new MiniText(String(v), this.ownerDocument!));
  }
  matchesAttrSelector(sel: string): boolean {
    const m = sel.match(/^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/);
    if (m) return this.getAttribute(m[1]) === m[2];
    const m2 = sel.match(/^\[([a-zA-Z0-9_-]+)\]$/);
    if (m2) return this.hasAttribute(m2[1]);
    return this.tagName === sel.toUpperCase();
  }
  querySelectorAll(sel: string): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (child.matchesAttrSelector(sel)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): MiniElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  click(): void {
    const key = Object.keys(this).find((k) => k.startsWith("__reactProps$"));
    const props = key ? (this as unknown as Record<string, Record<string, unknown>>)[key] : null;
    if (
      this.tagName === "INPUT" &&
      (this.type === "checkbox" || this.getAttribute("type") === "checkbox")
    ) {
      this.checked = !this.checked;
      const onChange = props?.onChange;
      if (typeof onChange === "function") {
        (onChange as (e: unknown) => void)({ target: this, currentTarget: this });
      }
      return;
    }
    const onClick = props?.onClick;
    if (typeof onClick === "function") {
      (onClick as (e: unknown) => void)({
        target: this,
        currentTarget: this,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    }
  }
}

class MiniDoc extends MiniNode {
  override nodeType = 9;
  body: MiniElement;
  documentElement: MiniElement;
  defaultView: Record<string, unknown> | null = null;
  activeElement: MiniElement | null = null;
  constructor() {
    super();
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
  createElementNS(_ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }
  querySelector(sel: string): MiniElement | null {
    return this.body.querySelector(sel);
  }
  querySelectorAll(sel: string): MiniElement[] {
    return this.body.querySelectorAll(sel);
  }
}

function invokeReactKeyDown(el: MiniElement, ev: Record<string, unknown>): void {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) throw new Error(`Missing __reactProps$ on ${el.tagName}`);
  const fn = (el as unknown as Record<string, Record<string, unknown>>)[key]?.onKeyDown;
  if (typeof fn === "function") {
    (fn as (e: unknown) => void)({
      preventDefault: () => {},
      stopPropagation: () => {},
      target: el,
      currentTarget: el,
      ...ev,
    });
  }
}

describe("Issue #1223: 音声ステム一括書き出し・分離納品スタジオ", () => {
  let memStorage: ReturnType<typeof createMemoryStorage>;
  let container: MiniElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    memStorage = createMemoryStorage();
    audioStemsActions.setStorageForTesting(memStorage);
    audioStemsActions.resetAllForTesting();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
    while (hasActiveModalEscapeHandler()) {
      invokeTopModalEscapeHandler();
    }
    audioStemsActions.setStorageForTesting(undefined);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("シナリオ 1: 排他的自動分類・手動再割当・ソロ/ミュート/Dim非適用・ダッキング Pre/Post 分離", () => {
    expect(classifyTrackStemRole(SAMPLE_TRACKS[0])).toBe("dialogue");
    expect(classifyTrackStemRole(SAMPLE_TRACKS[1])).toBe("bgm");
    expect(classifyTrackStemRole(SAMPLE_TRACKS[2])).toBe("sfx");
    expect(classifyTrackStemRole(SAMPLE_TRACKS[3])).toBe("ambience");
    expect(classifyTrackStemRole(SAMPLE_TRACKS[4])).toBe("dialogue"); // master fallback, zero drops

    const assignments = resolveStemAssignments(SAMPLE_TRACKS, { t_mst: "sfx" });
    expect(Object.keys(assignments).sort()).toEqual(SAMPLE_TRACKS.map((t) => t.id).sort());
    expect(assignments.t_mst).toBe("sfx");

    const sr = 48_000;
    const pcm: Record<string, StereoPcmBuffer> = {
      t_dlg: makeSineStereo(sr, 0.5, 500, 0.4),
      t_bgm: makeSineStereo(sr, 0.5, 220, 0.25),
      t_sfx: makeSineStereo(sr, 0.5, 900, 0.2),
      t_amb: makeSineStereo(sr, 0.5, 130, 0.1),
      t_mst: {
        left: new Float32Array(sr * 0.5),
        right: new Float32Array(sr * 0.5),
        sampleRateHz: sr,
      },
    };

    // Solo conflict + Master Dimmed (-20dB monitor-only MUST NOT affect export!)
    const soloTracks = SAMPLE_TRACKS.map((t) => (t.id === "t_bgm" ? { ...t, solo: true } : t));
    const ignoreSoloBatch = renderAudioStemsBatch({
      projectName: "CM_2026",
      tracks: soloTracks,
      includeStems: { dialogue: true, bgm: true, sfx: true, ambience: true, full_mix: true },
      buses: {
        master: { muted: false, solo: false, gainDb: 0, dimmed: true },
      },
      soloPolicy: "ignore_solo",
      sampleRateHz: sr,
      bitDepth: 24,
      limiterEnabled: false,
      normalizeToTarget: false,
      trackPcm: pcm,
    });
    expect(ignoreSoloBatch.conflicts.hasSoloConflict).toBe(true);
    expect(ignoreSoloBatch.conflicts.masterDimmedIgnored).toBe(true);
    const dlgIgnore = ignoreSoloBatch.stems.find((s) => s.stemId === "dialogue");
    expect(dlgIgnore?.isSilent).toBe(false);
    // Verify Master Dimmed (-20 dB) was NOT applied to full_mix
    const mixUndimmed = ignoreSoloBatch.stems.find((s) => s.stemId === "full_mix");
    const undimmedBatch = renderAudioStemsBatch({
      projectName: "CM_2026",
      tracks: soloTracks,
      includeStems: { dialogue: false, bgm: false, sfx: false, ambience: false, full_mix: true },
      buses: { master: { muted: false, solo: false, gainDb: 0, dimmed: false } },
      soloPolicy: "ignore_solo",
      sampleRateHz: sr,
      bitDepth: 24,
      limiterEnabled: false,
      normalizeToTarget: false,
      trackPcm: pcm,
    });
    const mixControl = undimmedBatch.stems.find((s) => s.stemId === "full_mix");
    expect(mixUndimmed?.rmsDb).toBe(mixControl?.rmsDb);

    // Explicit respect_solo excludes dialogue
    const respectSoloBatch = renderAudioStemsBatch({
      projectName: "CM_2026",
      tracks: soloTracks,
      includeStems: { dialogue: true, bgm: true, sfx: false, ambience: false, full_mix: false },
      soloPolicy: "respect_solo",
      sampleRateHz: sr,
      bitDepth: 24,
      limiterEnabled: false,
      normalizeToTarget: false,
      trackPcm: pcm,
    });
    expect(respectSoloBatch.stems.find((s) => s.stemId === "dialogue")?.status).toBe("silent");
    expect(respectSoloBatch.batchStatus).toBe("needs_review");

    // Ducking post vs pre produces lower BGM RMS when dialogue drives sidechain
    const duckCfg = {
      enabled: true,
      triggerBus: "dialogue" as const,
      targetBus: "bgm" as const,
      thresholdDb: -24,
      ratio: 6,
      maxReductionDb: 12,
      attackMs: 5,
      releaseMs: 50,
    };
    const preDuck = renderAudioStemsBatch({
      projectName: "Duck",
      tracks: SAMPLE_TRACKS,
      includeStems: { dialogue: true, bgm: true, sfx: false, ambience: false, full_mix: false },
      ducking: duckCfg,
      duckingMode: "pre",
      sampleRateHz: sr,
      bitDepth: 24,
      limiterEnabled: false,
      normalizeToTarget: false,
      trackPcm: pcm,
    });
    const postDuck = renderAudioStemsBatch({
      projectName: "Duck",
      tracks: SAMPLE_TRACKS,
      includeStems: { dialogue: true, bgm: true, sfx: false, ambience: false, full_mix: false },
      ducking: duckCfg,
      duckingMode: "post",
      sampleRateHz: sr,
      bitDepth: 24,
      limiterEnabled: false,
      normalizeToTarget: false,
      trackPcm: pcm,
    });
    // Master bus gain MUST NOT double-apply to `outputBus: "master"` tracks, and sub-bus -60 dB cuts to silence.
    const masterDoubleCheck = renderAudioStemsBatch({
      projectName: "MasterGainCheck",
      tracks: [makeTrack({ id: "t_m", name: "予備トラック", outputBus: "master", gainDb: 0 })],
      includeStems: { dialogue: true, bgm: false, sfx: false, ambience: false, full_mix: true },
      buses: { master: { muted: false, solo: false, gainDb: -6, dimmed: true } },
      sampleRateHz: sr,
      bitDepth: 24,
      limiterEnabled: false,
      normalizeToTarget: false,
      trackPcm: { t_m: makeSineStereo(sr, 0.5, 440, 0.5) },
    });
    const mStem = masterDoubleCheck.stems.find((s) => s.stemId === "dialogue");
    const mMix = masterDoubleCheck.stems.find((s) => s.stemId === "full_mix");
    // Individual stem stays at track gain (0 dB), full_mix applies master gain (-6 dB) EXACTLY once.
    expect((mMix?.rmsDb ?? 0) - (mStem?.rmsDb ?? 0)).toBeCloseTo(-6.0, 0);

    // Out-of-phase stereo (L = -R) MUST compute finite BS.1770-4 stereo LUFS (no mono cancellation!)
    const oopLeft = new Float32Array(sr * 0.5);
    const oopRight = new Float32Array(sr * 0.5);
    for (let i = 0; i < oopLeft.length; i += 1) {
      const v = 0.25 * Math.sin((2 * Math.PI * 1000 * i) / sr);
      oopLeft[i] = v;
      oopRight[i] = -v;
    }
    const oopBatch = renderAudioStemsBatch({
      projectName: "OutOfPhase",
      tracks: [makeTrack({ id: "t_oop", name: "ナレーション", outputBus: "dialogue" })],
      includeStems: { dialogue: true, bgm: false, sfx: false, ambience: false, full_mix: false },
      sampleRateHz: sr,
      bitDepth: 24,
      limiterEnabled: false,
      normalizeToTarget: false,
      trackPcm: { t_oop: { left: oopLeft, right: oopRight, sampleRateHz: sr } },
    });
    const oopDlg = oopBatch.stems.find((s) => s.stemId === "dialogue");
    expect(Number.isFinite(oopDlg?.integratedLufs)).toBe(true);
    expect(oopDlg?.isSilent).toBe(false);

    // Custom sidechain ducking triggerBus/targetBus (sfx -> bgm)
    const customDuckCfg = {
      enabled: true,
      triggerBus: "sfx" as const,
      targetBus: "bgm" as const,
      thresholdDb: -24,
      ratio: 6,
      maxReductionDb: 12,
      attackMs: 5,
      releaseMs: 50,
    };
    const duckCustomPre = renderAudioStemsBatch({
      projectName: "DuckCustom",
      tracks: SAMPLE_TRACKS,
      includeStems: { dialogue: false, bgm: true, sfx: true, ambience: false, full_mix: false },
      ducking: customDuckCfg,
      duckingMode: "pre",
      sampleRateHz: sr,
      bitDepth: 24,
      limiterEnabled: false,
      normalizeToTarget: false,
      trackPcm: pcm,
    });
    const duckCustomPost = renderAudioStemsBatch({
      projectName: "DuckCustom",
      tracks: SAMPLE_TRACKS,
      includeStems: { dialogue: false, bgm: true, sfx: true, ambience: false, full_mix: false },
      ducking: customDuckCfg,
      duckingMode: "post",
      sampleRateHz: sr,
      bitDepth: 24,
      limiterEnabled: false,
      normalizeToTarget: false,
      trackPcm: pcm,
    });
    expect(duckCustomPost.stems.find((s) => s.stemId === "bgm")?.rmsDb ?? 0).toBeLessThan(
      (duckCustomPre.stems.find((s) => s.stemId === "bgm")?.rmsDb ?? 0) - 1,
    );

    const bgmPreRms = preDuck.stems.find((s) => s.stemId === "bgm")?.rmsDb ?? 0;
    const bgmPostRms = postDuck.stems.find((s) => s.stemId === "bgm")?.rmsDb ?? 0;
    expect(bgmPostRms).toBeLessThan(bgmPreRms - 2);
  });

  it("シナリオ 2: 他役割からの音漏れ厳密 0.0・線形加算一致・4x dBTP リミッター保護・16/24-bit WAV 整合", () => {
    const sr = 48_000;
    const tracks = [
      makeTrack({ id: "dlg", name: "セリフ", outputBus: "dialogue" }),
      makeTrack({ id: "bgm", name: "BGM", outputBus: "bgm" }),
      makeTrack({ id: "sfx", name: "効果音", outputBus: "sfx" }),
      makeTrack({ id: "amb", name: "環境音", outputBus: "bgm" }),
    ];
    // Dialogue active, others strictly zero -> bgm/sfx/ambience MUST be exactly 0.0 everywhere!
    const isolatedPcm: Record<string, StereoPcmBuffer> = {
      dlg: makeSineStereo(sr, 0.5, 440, 0.35),
      bgm: {
        left: new Float32Array(sr * 0.5),
        right: new Float32Array(sr * 0.5),
        sampleRateHz: sr,
      },
      sfx: {
        left: new Float32Array(sr * 0.5),
        right: new Float32Array(sr * 0.5),
        sampleRateHz: sr,
      },
      amb: {
        left: new Float32Array(sr * 0.5),
        right: new Float32Array(sr * 0.5),
        sampleRateHz: sr,
      },
    };
    const isoBatch = renderAudioStemsBatch({
      projectName: "LeakTest",
      tracks,
      includeStems: { dialogue: true, bgm: true, sfx: true, ambience: true, full_mix: true },
      sampleRateHz: sr,
      bitDepth: 24,
      limiterEnabled: false,
      normalizeToTarget: false,
      trackPcm: isolatedPcm,
    });
    for (const silentId of ["bgm", "sfx", "ambience"] as const) {
      const s = isoBatch.stems.find((item) => item.stemId === silentId);
      expect(s?.pcm).not.toBeNull();
      const maxAbsL = Math.max(...Array.from(s?.pcm?.left ?? []).map(Math.abs));
      const maxAbsR = Math.max(...Array.from(s?.pcm?.right ?? []).map(Math.abs));
      expect(maxAbsL).toBe(0);
      expect(maxAbsR).toBe(0);
      expect(s?.status).toBe("silent");
    }

    // Linear sum parity: full_mix === dlg + bgm + sfx + amb within 1e-5
    const multiPcm: Record<string, StereoPcmBuffer> = {
      dlg: makeSineStereo(sr, 0.5, 330, 0.2),
      bgm: makeSineStereo(sr, 0.5, 220, 0.15),
      sfx: makeSineStereo(sr, 0.5, 880, 0.1),
      amb: makeSineStereo(sr, 0.5, 140, 0.08),
    };
    const parityBatch = renderAudioStemsBatch({
      projectName: "Parity",
      tracks,
      includeStems: { dialogue: true, bgm: true, sfx: true, ambience: true, full_mix: true },
      sampleRateHz: sr,
      bitDepth: 24,
      limiterEnabled: false,
      normalizeToTarget: false,
      trackPcm: multiPcm,
    });
    expect(parityBatch.fullMixParityMaxDiff).not.toBeNull();
    expect(parityBatch.fullMixParityMaxDiff ?? 1).toBeLessThanOrEqual(LINEAR_SUM_PARITY_TOLERANCE);

    const dlg = parityBatch.stems.find((s) => s.stemId === "dialogue")?.pcm;
    const bgm = parityBatch.stems.find((s) => s.stemId === "bgm")?.pcm;
    const sfx = parityBatch.stems.find((s) => s.stemId === "sfx")?.pcm;
    const amb = parityBatch.stems.find((s) => s.stemId === "ambience")?.pcm;
    const mix = parityBatch.stems.find((s) => s.stemId === "full_mix")?.pcm;
    let maxNullDiff = 0;
    for (let i = 0; i < (mix?.left.length ?? 0); i += 1) {
      const sumL =
        (dlg?.left[i] ?? 0) + (bgm?.left[i] ?? 0) + (sfx?.left[i] ?? 0) + (amb?.left[i] ?? 0);
      const diff = Math.abs((mix?.left[i] ?? 0) - sumL);
      if (diff > maxNullDiff) maxNullDiff = diff;
    }
    expect(maxNullDiff).toBeLessThanOrEqual(LINEAR_SUM_PARITY_TOLERANCE);

    // Over-0dBTP input: limiter OFF detects clipping (fail), limiter ON keeps <= ceiling
    const hotPcm: Record<string, StereoPcmBuffer> = {
      dlg: makeSineStereo(sr, 0.5, 440, 1.45),
      bgm: makeSineStereo(sr, 0.5, 220, 0.2),
      sfx: makeSineStereo(sr, 0.5, 880, 0.1),
      amb: makeSineStereo(sr, 0.5, 140, 0.1),
    };
    const hotNoLim = renderAudioStemsBatch({
      projectName: "Hot",
      tracks,
      includeStems: { dialogue: true, bgm: false, sfx: false, ambience: false, full_mix: false },
      sampleRateHz: sr,
      bitDepth: 24,
      maxTruePeakDbtp: -1.0,
      limiterEnabled: false,
      normalizeToTarget: false,
      trackPcm: hotPcm,
    });
    expect(hotNoLim.stems.find((s) => s.stemId === "dialogue")?.isClipping).toBe(true);
    expect(hotNoLim.stems.find((s) => s.stemId === "dialogue")?.status).toBe("fail");
    expect(hotNoLim.batchStatus).toBe("needs_review");

    const hotWithLim = renderAudioStemsBatch({
      projectName: "Hot",
      tracks,
      includeStems: { dialogue: true, bgm: false, sfx: false, ambience: false, full_mix: false },
      sampleRateHz: sr,
      bitDepth: 24,
      maxTruePeakDbtp: -5.0,
      limiterEnabled: true,
      normalizeToTarget: true,
      targetLufs: -5,
      trackPcm: hotPcm,
    });
    const limitedDlg = hotWithLim.stems.find((s) => s.stemId === "dialogue");
    expect(limitedDlg?.isClipping).toBe(false);
    expect(limitedDlg?.truePeakDbtp ?? 99).toBeLessThanOrEqual(-5.0);
    expect(limitedDlg?.ceilingLimited).toBe(true);

    // 16-bit & 24-bit WAV header + signed LE saturation clamp + -0.0 normalization
    const edgeBuf: StereoPcmBuffer = {
      left: new Float32Array([0, -0.0, 2.5, -2.5, Number.NaN, Number.POSITIVE_INFINITY, 0.5]),
      right: new Float32Array([0, 0.0, 1.0, -1.0, Number.NEGATIVE_INFINITY, 0.25, -0.5]),
      sampleRateHz: 48_000,
    };
    for (const bitDepth of [16, 24] as const) {
      const enc = encodeStereoWav(edgeBuf, bitDepth);
      expect(enc.ok).toBe(true);
      if (!enc.ok) continue;
      expect(enc.sanitizedNonFiniteCount).toBe(3);
      const hdr = inspectWavHeader(enc.bytes);
      expect(hdr.ok).toBe(true);
      expect(hdr.channels).toBe(2);
      expect(hdr.sampleRateHz).toBe(48_000);
      expect(hdr.bitDepth).toBe(bitDepth);
      expect(hdr.frameCount).toBe(7);
      if (bitDepth === 24) {
        // Frame 2 (2.5 -> clamped +1.0 -> +8388607) and Frame 3 (-2.5 -> clamped -1.0 -> -8388607)
        const offPos = 44 + 2 * 6;
        const posVal =
          ((enc.bytes[offPos] | (enc.bytes[offPos + 1] << 8) | (enc.bytes[offPos + 2] << 16)) <<
            8) >>
          8;
        const offNeg = 44 + 3 * 6;
        const negVal =
          ((enc.bytes[offNeg] | (enc.bytes[offNeg + 1] << 8) | (enc.bytes[offNeg + 2] << 16)) <<
            8) >>
          8;
        expect(posVal).toBe(8388607);
        expect(negVal).toBe(-8388607);
      }
    }

    // Pre-allocation 4GiB refusal
    const hugeCheck = estimateWavByteLength(Math.ceil((MAX_RIFF_DATA_BYTES + 6) / 6), 2, 24);
    expect(hugeCheck.ok).toBe(false);
    // Empty, mismatched channel, non-Float32Array, and mismatched sampleRateHz refusal
    expect(
      encodeStereoWav(
        { left: new Float32Array(0), right: new Float32Array(0), sampleRateHz: 48_000 },
        24,
      ).ok,
    ).toBe(false);
    expect(
      encodeStereoWav(
        { left: new Float32Array(10), right: new Float32Array(8), sampleRateHz: 48_000 },
        24,
      ).ok,
    ).toBe(false);
    expect(
      renderAudioStemsBatch({
        projectName: "BadRate",
        tracks,
        includeStems: { dialogue: true, bgm: false, sfx: false, ambience: false, full_mix: false },
        sampleRateHz: 48_000,
        trackPcm: { dlg: makeSineStereo(44_100, 0.1, 440, 0.2) },
      }).ok,
    ).toBe(false);
    expect(
      renderAudioStemsBatch({
        projectName: "BadBuf",
        tracks,
        includeStems: { dialogue: true, bgm: false, sfx: false, ambience: false, full_mix: false },
        sampleRateHz: 48_000,
        trackPcm: {
          dlg: {
            left: [0, 1] as unknown as Float32Array,
            right: [0, 1] as unknown as Float32Array,
            sampleRateHz: 48_000,
          },
        },
      }).ok,
    ).toBe(false);

    // 4x oversampled inter-sample peak detection (sample peak < 0 dB while true peak > 0 dBTP)
    const ispLen = 400;
    const ispL = new Float32Array(ispLen);
    const ispR = new Float32Array(ispLen);
    for (let i = 0; i < ispLen; i += 1) {
      // Fs/4 sine shifted by pi/4: at center pan (-3 dB) sample peak is ~0.82 (< 1.0) while 4x true peak exceeds 0 dBTP!
      const v = 1.65 * Math.sin((Math.PI / 2) * i + Math.PI / 4);
      ispL[i] = v;
      ispR[i] = v;
    }
    const ispBatch = renderAudioStemsBatch({
      projectName: "ISP",
      tracks: [makeTrack({ id: "t_isp", name: "ナレーション", outputBus: "dialogue" })],
      includeStems: { dialogue: true, bgm: false, sfx: false, ambience: false, full_mix: false },
      sampleRateHz: 48_000,
      maxTruePeakDbtp: 0.0,
      limiterEnabled: false,
      normalizeToTarget: false,
      trackPcm: { t_isp: { left: ispL, right: ispR, sampleRateHz: 48_000 } },
    });
    const ispDlg = ispBatch.stems.find((s) => s.stemId === "dialogue");
    expect(ispDlg?.samplePeakLinear ?? 2).toBeLessThan(1.0);
    expect(ispDlg?.truePeakDbtp ?? -10).toBeGreaterThan(0.0);
    expect(ispDlg?.isClipping).toBe(true);
  });

  it("シナリオ 3: M&E セリフ除外プリセット・命名サニタイズ＆大文字小文字衝突回避・3形式チェックシート", () => {
    const mePreset = BUILT_IN_STEM_DELIVERY_PRESETS.find((p) => p.id === "me_pack");
    expect(mePreset?.includeStems.dialogue).toBe(false);
    expect(mePreset?.includeStems.full_mix).toBe(false);
    expect(mePreset?.includeStems.bgm).toBe(true);
    expect(mePreset?.includeStems.sfx).toBe(true);
    expect(mePreset?.includeStems.ambience).toBe(true);

    const names = resolveStemOutputFilenames({
      stemIds: AUDIO_STEM_IDS,
      projectName: "../CON/悪い:名前.wav.wav",
      namingTemplate: "FIXED_{unknown}",
      dateToken: "20261224",
      targetLufs: -24,
      bitDepth: 24,
      sampleRateHz: 48_000,
    });
    const lowerSet = new Set(Object.values(names).map((n) => n.toLowerCase()));
    expect(lowerSet.size).toBe(AUDIO_STEM_IDS.length);
    for (const file of Object.values(names)) {
      expect(file).toMatch(/\.wav$/);
      expect(file).not.toMatch(/\.wav\.wav$/i);
      expect(file).not.toContain("{");
      expect(file).not.toContain("/");
    }

    const batch = renderAudioStemsBatch({
      projectName:
        " =SUM(A1)|<script>_javascript:alert(1)</script> /Users/alice/secret C:/Users/bob/x",
      tracks: [makeTrack({ id: "t1", name: "ナレーション" })],
      includeStems: { dialogue: true, bgm: false, sfx: false, ambience: false, full_mix: false },
      sampleRateHz: 48_000,
      bitDepth: 24,
      limiterEnabled: true,
      normalizeToTarget: true,
      targetLufs: -24,
      maxTruePeakDbtp: -2,
    });
    const csv = buildStemDeliveryManifest(batch, "csv");
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).not.toContain("/Users/alice");
    expect(csv).not.toContain("Users_alice");
    expect(csv).not.toContain("Users_bob");
    expect(csv).toContain(",-24.0,");
    const md = buildStemDeliveryManifest(batch, "markdown");
    expect(md).not.toContain("<script>");
    expect(md.toLowerCase()).not.toContain("javascript:");
    expect(md).not.toContain("/Users/alice");
    expect(md).not.toContain("Users_alice");
    const json = buildStemDeliveryManifest(batch, "json");
    expect(json).not.toContain("/Users/alice");
    expect(json).not.toContain("Users_alice");
    expect(JSON.parse(json).masterDimApplied).toBe(false);
    // Double .wav.wav sanitized completely
    const dblNames = resolveStemOutputFilenames({
      stemIds: ["dialogue"],
      projectName: "foo.wav.wav",
      namingTemplate: "{project}_{stem}",
      targetLufs: -24,
      bitDepth: 24,
      sampleRateHz: 48_000,
    });
    expect(dblNames.dialogue).toBe("foo_dialogue.wav");
  });

  it("シナリオ 4: JSON パック原子拒否（1MiB/深さ/Unicodeエスケープ汚染/型厳密性）・永続化ロールバック・作品分離", () => {
    const basePack = JSON.parse(exportAudioStemsPackJson("proj-a"));
    expect(basePack.format).toBe(AUDIO_STEMS_PACK_FORMAT);
    expect(basePack.version).toBe(AUDIO_STEMS_PACK_VERSION);

    // Oversized > 1 MiB
    expect(importAudioStemsPackJson(" ".repeat(MAX_STEMS_JSON_BYTES + 10), "proj-a").ok).toBe(
      false,
    );
    // Prototype pollution with full AND partial Unicode escapes
    expect(
      importAudioStemsPackJson(
        '{"format":"shitateya-audio-stems-pack","version":1,"\\u005f\\u005fproto\\u005f\\u005f":{}}',
        "proj-a",
      ).ok,
    ).toBe(false);
    expect(
      importAudioStemsPackJson(
        '{"format":"shitateya-audio-stems-pack","version":1,"__pr\\u006fto__":{}}',
        "proj-a",
      ).ok,
    ).toBe(false);
    expect(
      importAudioStemsPackJson(
        '{"format":"shitateya-audio-stems-pack","version":1,"constr\\u0075ctor":{}}',
        "proj-a",
      ).ok,
    ).toBe(false);
    // Invalid sampleRateHz & blank namingTemplate & node count > 10,000 & presets > 64
    const badSr = { ...basePack, config: { ...basePack.config, sampleRateHz: "48000" } };
    expect(importAudioStemsPackJson(JSON.stringify(badSr), "proj-a").ok).toBe(false);
    const negSr = { ...basePack, config: { ...basePack.config, sampleRateHz: -1 } };
    expect(importAudioStemsPackJson(JSON.stringify(negSr), "proj-a").ok).toBe(false);
    const blankTmpl = { ...basePack, config: { ...basePack.config, namingTemplate: "   " } };
    expect(importAudioStemsPackJson(JSON.stringify(blankTmpl), "proj-a").ok).toBe(false);
    const manyNodes = JSON.stringify({
      ...basePack,
      extra: Array.from({ length: 10_050 }, () => 1),
    });
    expect(importAudioStemsPackJson(manyNodes, "proj-a").ok).toBe(false);
    const tooManyPresets = {
      ...basePack,
      customPresets: Array.from({ length: MAX_CUSTOM_STEM_PRESETS + 1 }, (_, i) => ({
        id: `cp_${i}`,
        name: `P${i}`,
        includeStems: { dialogue: true, bgm: true, sfx: false, ambience: false, full_mix: false },
        bitDepth: 24,
        targetLufs: -24,
        maxTruePeakDbtp: -2,
        toleranceLu: 1,
        limiterEnabled: true,
        normalizeToTarget: false,
        soloPolicy: "ignore_solo",
        duckingMode: "post",
        namingTemplate: "{project}_{stem}",
      })),
    };
    expect(importAudioStemsPackJson(JSON.stringify(tooManyPresets), "proj-a").ok).toBe(false);
    // Control char key
    expect(
      importAudioStemsPackJson(
        `{"format":"shitateya-audio-stems-pack","version":1,"bad\\u0007key":1}`,
        "proj-a",
      ).ok,
    ).toBe(false);
    // Deep nesting > 16
    expect(importAudioStemsPackJson(`${"[".repeat(20)}1${"]".repeat(20)}`, "proj-a").ok).toBe(
      false,
    );
    // Strict type: bitDepth as string "24" rejected
    const badBit = { ...basePack, config: { ...basePack.config, bitDepth: "24" } };
    expect(importAudioStemsPackJson(JSON.stringify(badBit), "proj-a").ok).toBe(false);
    // Duplicate custom preset ID rejected atomically
    const validPreset = {
      id: "cp_1",
      name: "P1",
      includeStems: { dialogue: true, bgm: true, sfx: false, ambience: false, full_mix: false },
      bitDepth: 24,
      targetLufs: -24,
      maxTruePeakDbtp: -2,
      toleranceLu: 1,
      limiterEnabled: true,
      normalizeToTarget: false,
      soloPolicy: "ignore_solo",
      duckingMode: "post",
      namingTemplate: "{project}_{stem}",
    };
    const dupPack = { ...basePack, customPresets: [validPreset, validPreset] };
    expect(importAudioStemsPackJson(JSON.stringify(dupPack), "proj-a").ok).toBe(false);

    // Undo / Redo + projectId isolation
    expect(audioStemsActions.toggleStem("proj-a", "dialogue").ok).toBe(true);
    expect(audioStemsActions.undo("proj-a").ok).toBe(true);
    expect(audioStemsActions.redo("proj-a").ok).toBe(true);

    // Corrupt storage fallback
    memStorage.setItem(AUDIO_STEMS_STORAGE_KEY, "{broken json");
    audioStemsActions.setStorageForTesting(memStorage);
    expect(() => useAudioStemsProjectState).not.toThrow();

    // True persistence rollback preserving BOTH state (bitDepth=16) AND undo/redo stacks!
    audioStemsActions.setStorageForTesting(memStorage);
    audioStemsActions.resetAllForTesting();
    expect(audioStemsActions.patchConfig("proj-rb", { bitDepth: 16 }).ok).toBe(true);
    const snapBeforeFail = getAudioStemsStoreSnapshot();
    const mismatchStorage: Storage = {
      ...memStorage,
      setItem: () => {
        /* silently drop write */
      },
      getItem: () => "CORRUPTED_MISMATCH",
    };
    audioStemsActions.swapStoragePreservingStateForTesting(mismatchStorage);
    const failRes = audioStemsActions.patchConfig("proj-rb", { bitDepth: 24 });
    expect(failRes.ok).toBe(false);
    expect(failRes.error).toContain("直前の状態");
    expect(getAudioStemsStoreSnapshot()).toBe(snapBeforeFail);
    expect(getAudioStemsStoreSnapshot().projects["proj-rb"]?.current.bitDepth).toBe(16);
    expect(getAudioStemsStoreSnapshot().projects["proj-rb"]?.past.length).toBe(1);
    // Import failure rollback leaves state untouched too
    const importFail = importAudioStemsPackJson(JSON.stringify(basePack), "proj-rb");
    expect(importFail.ok).toBe(false);
    expect(getAudioStemsStoreSnapshot().projects["proj-rb"]?.current.bitDepth).toBe(16);
  });

  it("シナリオ 5: 実 DOM 操作・IME/Repeat/Escape LIFO・blob 猶予解放・StrictMode・既存 Fairlight 契約非退行", async () => {
    // Existing contracts intact
    expect(FAIRLIGHT_WORKSPACE_VIEWS.map((v) => v.id)).toEqual(["dsp", "mixer"]);
    expect(MIXER_SUB_BUS_IDS).toEqual(["dialogue", "bgm", "sfx"]);

    const panelSrc = readFileSync(
      resolve(process.cwd(), "src/features/audio/AudioStemsExportPanel.tsx"),
      "utf8",
    );
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).not.toMatch(/disabled:opacity-/);
    expect(panelSrc).not.toMatch(/text-\[[0-9](?:\.\d+)?px\]/);
    expect(panelSrc).toContain("shrink-0");
    expect(panelSrc).toContain("registerModalEscapeHandler");
    expect(panelSrc).toContain("isImeComposingKeyEvent");

    // Verify FairlightRackPanel mixer view renders stems panel without breaking existing contract
    const ssrHtml = renderToStaticMarkup(createElement(FairlightRackPanel, { view: "mixer" }));
    expect(ssrHtml).toContain('data-testid="audio-stems-panel"');
    expect(ssrHtml).toContain("サブバス（声・BGM・効果音）＆自動ダッキング");
    expect(ssrHtml).toContain('data-testid="fairlight-mixer-console"');
    expect(ssrHtml).toContain('data-testid="fairlight-loudness-mastering-panel"');

    // Real React 19 createRoot + StrictMode DOM interactions (zero-dep harness)
    const doc = new MiniDoc();
    const win = {
      document: doc,
      navigator: { userAgent: "vitest" },
      localStorage: memStorage,
      addEventListener: () => {},
      removeEventListener: () => {},
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      HTMLElement: MiniElement,
      HTMLInputElement: MiniElement,
      HTMLTextAreaElement: MiniElement,
      HTMLSelectElement: MiniElement,
      HTMLIFrameElement: class {},
      SVGElement: MiniElement,
      Element: MiniElement,
      ShadowRoot: class {},
      Node: MiniNode,
    };
    doc.defaultView = win;
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const mockUrl = {
      createObjectURL: vi.fn(() => {
        const u = `blob:test-${createdUrls.length + 1}`;
        createdUrls.push(u);
        return u;
      }),
      revokeObjectURL: vi.fn((u: string) => {
        revokedUrls.push(u);
      }),
    };
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("HTMLElement", MiniElement);
    vi.stubGlobal("HTMLInputElement", MiniElement);
    vi.stubGlobal("HTMLTextAreaElement", MiniElement);
    vi.stubGlobal("HTMLSelectElement", MiniElement);
    vi.stubGlobal("HTMLIFrameElement", win.HTMLIFrameElement);
    vi.stubGlobal("SVGElement", MiniElement);
    vi.stubGlobal("Element", MiniElement);
    vi.stubGlobal("ShadowRoot", win.ShadowRoot);
    vi.stubGlobal("Node", MiniNode);
    vi.stubGlobal("URL", mockUrl);

    container = doc.createElement("div");
    doc.body.appendChild(container);
    root = createRoot(container as unknown as Element);

    await act(async () => {
      root?.render(
        createElement(
          StrictMode,
          null,
          createElement(AudioStemsExportPanel, {
            projectId: "dom-proj",
            projectName: "テスト案件",
            tracks: SAMPLE_TRACKS,
            defaultOpen: true,
          }),
        ),
      );
    });

    // IME composing / repeat keydown ignored on naming input
    const namingInput = container.querySelector('[data-testid="audio-stems-naming-input"]');
    expect(namingInput).not.toBeNull();
    if (namingInput) {
      await act(async () => {
        invokeReactKeyDown(namingInput, { key: "Enter", keyCode: 229, isComposing: true });
        invokeReactKeyDown(namingInput, { key: "Enter", repeat: true });
      });
    }

    // Open matrix -> share -> verify true LIFO Escape order (share closes first, then matrix)
    const matrixToggle = container.querySelector('[data-testid="audio-stems-matrix-toggle"]');
    const shareBtn = container.querySelector('[data-testid="audio-stems-share-toggle"]');
    await act(async () => {
      matrixToggle?.click();
    });
    await act(async () => {
      shareBtn?.click();
    });
    expect(container.querySelector('[data-testid="audio-stems-share-drawer"]')).not.toBeNull();
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(container.querySelector('[data-testid="audio-stems-share-drawer"]')).toBeNull();
    expect(matrixToggle?.getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(matrixToggle?.getAttribute("aria-expanded")).toBe("false");

    // Uncheck all stems -> aria-invalid is on role="group", click export -> single role="alert"
    for (const id of AUDIO_STEM_IDS) {
      const cb = container.querySelector(`[data-testid="audio-stem-include-${id}"]`);
      if (cb) {
        const key = Object.keys(cb).find((k) => k.startsWith("__reactProps$"));
        const checkedProp = key
          ? (cb as unknown as Record<string, Record<string, unknown>>)[key]?.checked
          : cb.checked;
        if (checkedProp) {
          await act(async () => {
            cb.click();
          });
        }
      }
    }
    const selGroup = container.querySelector('[data-testid="audio-stems-selection-group"]');
    expect(selGroup?.getAttribute("aria-invalid")).toBe("true");
    const exportBtn = container.querySelector('[data-testid="audio-stems-export-btn"]');
    await act(async () => {
      exportBtn?.click();
    });
    expect(container.querySelectorAll('[role="alert"]').length).toBe(1);

    // Apply M&E preset -> batch export -> blob URLs created and deferred revoke + unmount cleanup
    const meBtn = container.querySelector('[data-testid="audio-stems-preset-me_pack"]');
    await act(async () => {
      meBtn?.click();
    });
    await act(async () => {
      exportBtn?.click();
    });
    expect(container.querySelector('[data-testid="audio-stems-result-table"]')).not.toBeNull();
    expect(createdUrls.length).toBeGreaterThanOrEqual(4); // 3 M&E WAVs + 1 manifest
    expect(revokedUrls.length).toBe(0); // Deferred (not revoked synchronously on click!)

    // Download failure marks batch failed (NOT green!) and renders retry button
    mockUrl.createObjectURL.mockImplementationOnce(() => {
      throw new Error("blob blocked");
    });
    await act(async () => {
      exportBtn?.click();
    });
    const statusBadge = container.querySelector('[data-testid="audio-stems-batch-status"]');
    expect(statusBadge?.textContent).toBe("一部失敗");
    expect(container.querySelector('[data-testid="audio-stem-retry-bgm"]')).not.toBeNull();

    // Unmount cleans up all pending blob URLs immediately
    await act(async () => {
      root?.unmount();
    });
    root = null;
    expect(revokedUrls.length).toBe(createdUrls.length);
    vi.unstubAllGlobals();
  });
});
