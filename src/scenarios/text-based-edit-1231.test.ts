import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioClient } from "../app/studioTypes";
import { DEFAULT_SUBTITLE_STYLE } from "../app/studioTypes";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import {
  executeTextBasedTimelineEditOnClient,
  type StudioStateController,
} from "../app/useStudioState";
import { SubtitleInspectorTab } from "../features/timeline/SubtitleInspectorTab";
import {
  buildTranscriptDocument,
  buildTranscriptFromSubtitleText,
  detectFillersInText,
  exportTextEditPlanToJson,
  exportTextEditPlanToMarkdown,
  MAX_TEXT_EDIT_JSON_BYTES,
  MAX_TEXT_EDIT_JSON_DEPTH,
  MAX_TEXT_EDIT_JSON_NODES,
  parseTextEditPlanJson,
  planTextBasedTimelineEdit,
} from "../features/timeline/textBasedEditingEngine";
import {
  TEXT_BASED_EDITING_STORAGE_KEY,
  textBasedEditingActions,
} from "../features/timeline/textBasedEditingStore";
import { timelineEditingStoreActions } from "../features/timeline/timelineEditingMath";
import type {
  SubtitleCueDto_Serialize,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

// ---------------------------------------------------------------------------
// Minimal zero-dep React 19 createRoot/act DOM harness
// ---------------------------------------------------------------------------
interface ListenerEntry {
  fn: (ev: unknown) => void;
  capture: boolean;
}

class TestNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: TestDocument | null;
  parentNode: TestNode | null = null;
  childNodes: TestNode[] = [];
  private listeners = new Map<string, ListenerEntry[]>();

  constructor(nodeType: number, nodeName: string, doc: TestDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = doc;
  }
  get firstChild(): TestNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): TestNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): TestNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
  }
  get previousSibling(): TestNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i > 0 ? (this.parentNode.childNodes[i - 1] ?? null) : null;
  }
  appendChild<T extends TestNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  removeChild<T extends TestNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  insertBefore<T extends TestNode>(node: T, before: TestNode | null): T {
    if (!before) return this.appendChild(node);
    if (node.parentNode) node.parentNode.removeChild(node);
    const idx = this.childNodes.indexOf(before);
    if (idx < 0) return this.appendChild(node);
    node.parentNode = this;
    this.childNodes.splice(idx, 0, node);
    return node;
  }
  contains(other: TestNode | null): boolean {
    let cur: TestNode | null = other;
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
  ) {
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
  ) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((item) => !(item.fn === fn && item.capture === capture)),
    );
  }
}

class TestText extends TestNode {
  data: string;
  constructor(text: string, doc: TestDocument) {
    super(3, "#text", doc);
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

function getReactProps(el: TestElement): Record<string, (...args: unknown[]) => unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) return {};
  return (el as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key];
}

function fireReactProp(el: TestElement, propName: string, extra: Record<string, unknown> = {}) {
  let defaultPrevented = false;
  let stopped = false;
  const ev: Record<string, unknown> = {
    type: propName.slice(2).toLowerCase(),
    target: el,
    currentTarget: el,
    isComposing: false,
    keyCode: 0,
    repeat: false,
    button: 0,
    get defaultPrevented() {
      return defaultPrevented;
    },
    preventDefault() {
      defaultPrevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
    nativeEvent: null as unknown,
    ...extra,
  };
  ev.nativeEvent = ev;
  const fn = getReactProps(el)[propName];
  if (typeof fn === "function") fn(ev);
  return { defaultPrevented, stopped, ev };
}

class TestElement extends TestNode {
  tagName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  type = "";
  id = "";
  className = "";
  tabIndex = 0;

  constructor(tag: string, doc: TestDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, ns === "http://www.w3.org/2000/svg" ? tag : tag.toUpperCase(), doc);
    this.tagName = ns === "http://www.w3.org/2000/svg" ? tag : tag.toUpperCase();
    this.namespaceURI = ns;
  }
  setAttribute(name: string, val: string) {
    const s = String(val);
    this.attributes.set(name, s);
    if (name === "id") this.id = s;
    if (name === "class") this.className = s;
    if (name === "type") this.type = s;
    if (name === "value") this.value = s;
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
  }
  setAttributeNS(_ns: string | null, name: string, val: string) {
    this.setAttribute(name, val);
  }
  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? (this.attributes.get(name) ?? null) : null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
  }
  get textContent(): string {
    return this.childNodes
      .map((c) => (c instanceof TestText ? c.data : c instanceof TestElement ? c.textContent : ""))
      .join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v && this.ownerDocument) {
      this.appendChild(new TestText(String(v), this.ownerDocument));
    }
  }
  get options(): TestElement[] {
    return this.querySelectorAll("option");
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
    fireReactProp(this, "onFocus", {});
  }
  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
    fireReactProp(this, "onBlur", {});
  }
  click() {
    if (this.disabled) return;
    fireReactProp(this, "onClick", { button: 0 });
  }
  querySelectorAll(selector: string): TestElement[] {
    const out: TestElement[] = [];
    const match = (el: TestElement): boolean => {
      const tagAttr = selector.match(
        /^([a-zA-Z0-9_-]+)?\[([a-zA-Z0-9_-]+)(?:([$^]?=)"([^"]*)")?\]$/,
      );
      if (tagAttr) {
        const [, tag, attr, op, expected] = tagAttr;
        if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
        const val = el.getAttribute(attr);
        if (val === null) return false;
        if (!op) return true;
        if (op === "=") return val === expected;
        if (op === "$=") return val.endsWith(expected);
        if (op === "^=") return val.startsWith(expected);
        return false;
      }
      if (selector.startsWith("#")) return el.id === selector.slice(1);
      return el.tagName.toLowerCase() === selector.toLowerCase();
    };
    const walk = (node: TestNode) => {
      for (const child of node.childNodes) {
        if (child instanceof TestElement) {
          if (match(child)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): TestElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class TestDocument extends TestNode {
  activeElement: TestElement | null = null;
  body: TestElement;
  documentElement: TestElement;
  defaultView: Record<string, unknown> | null = null;
  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new TestElement("html", this);
    this.body = new TestElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string) {
    return new TestElement(tag, this);
  }
  createElementNS(ns: string, tag: string) {
    return new TestElement(tag, this, ns);
  }
  createTextNode(text: string) {
    return new TestText(text, this);
  }
  createComment(text: string) {
    return new TestText(text, this);
  }
  querySelector(selector: string) {
    return this.body.querySelector(selector);
  }
  querySelectorAll(selector: string) {
    return this.body.querySelectorAll(selector);
  }
}

class TestWindow {
  private listeners = new Map<string, ListenerEntry[]>();
  addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opt?: boolean | AddEventListenerOptions,
  ) {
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
  ) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((item) => !(item.fn === fn && item.capture === capture)),
    );
  }
}

function setInputValue(el: TestElement, nextValue: string) {
  el.value = nextValue;
  fireReactProp(el, "onChange", { target: el, currentTarget: el });
}

function mustQuery(root: TestElement, selector: string): TestElement {
  const found = root.querySelector(selector);
  if (!found) throw new Error(`Element not found: ${selector}`);
  return found;
}

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  corruptReadBack = false;
  throwOnSet = false;
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    if (this.corruptReadBack && this.map.has(key)) {
      return '{"corrupted":true}';
    }
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    if (this.throwOnSet) {
      throw new Error("QuotaExceededError");
    }
    this.map.set(key, value);
  }
}

function makeCue(
  id: string,
  startMs: number,
  endMs: number,
  text: string,
): SubtitleCueDto_Serialize {
  return {
    id,
    startMs,
    endMs,
    text,
    style: { ...DEFAULT_SUBTITLE_STYLE },
  };
}

function makeClip(
  id: string,
  name: string,
  sourcePath: string,
  startMs: number,
  durationMs: number,
  sourceInMs = 0,
  extra: Partial<TimelineClipDto_Serialize> = {},
): TimelineClipDto_Serialize {
  return {
    id,
    name,
    sourcePath,
    startMs,
    durationMs,
    sourceInMs,
    transform: {
      cropX: null,
      cropY: null,
      cropWidth: null,
      cropHeight: null,
      zoom: 1,
      panX: 0,
      panY: 0,
      rotationDeg: 0,
      opacity: 1,
    },
    adjustment: {
      exposure: 0,
      contrast: 0,
      highlights: 0,
      shadows: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
    },
    transitionIn: null,
    keyframes: [],
    effects: [],
    volumeDb: 0,
    muted: false,
    ...extra,
  };
}

function makeSampleTimeline(projectId = "proj-1231", revision = 5): TimelineSnapshotDto_Serialize {
  return {
    projectId,
    width: 1920,
    height: 1080,
    fps: 30,
    totalDurationMs: 12000,
    activeMixPreset: "full_mix",
    audibleTrackIds: ["a1", "a2"],
    duckingRules: [],
    markers: [{ id: "m1", timeMs: 3000, label: "Chapter", colorHex: "#4b8df8", kind: "manual" }],
    tracks: [
      {
        id: "v1",
        name: "V1 メイン映像",
        kind: "video",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: null,
        clips: [
          makeClip("clip_v1", "A-roll", "/media/aroll.mp4", 0, 10000, 500, {
            startFrame: 0,
            durationFrames: 300,
            sourceInFrame: 15,
            keyframes: [
              { id: "kf1", property: "zoom", timeMs: 4000, value: 1.2, easing: "linear" },
              { id: "kf2", property: "zoom", timeMs: 7500, value: 1.0, easing: "linear" },
            ],
          }),
        ],
        subtitleCues: [],
      },
      {
        id: "a1",
        name: "A1 音声",
        kind: "audio_ambient",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        clips: [makeClip("clip_a1", "Mic", "/media/mic.wav", 0, 10000, 500)],
        subtitleCues: [],
      },
      {
        id: "a2",
        name: "A2 BGM",
        kind: "audio_bgm",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: -12,
        clips: [makeClip("clip_bgm", "BGM", "/media/bgm.wav", 0, 12000, 0)],
        subtitleCues: [],
      },
      {
        id: "s1",
        name: "S1 字幕",
        kind: "subtitle",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: null,
        clips: [],
        subtitleCues: [
          makeCue("c1", 0, 2000, "えーと、今日は新機能を紹介します。"),
          makeCue("c2", 3200, 6000, "あの人の意見も参考にしましょう。"),
          makeCue("c3", 6800, 9000, "文字を消すだけで同期カットできます。"),
        ],
      },
    ],
    revision,
  };
}

describe("Issue #1231: テキストベース動画編集シナリオ", () => {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

  let testDoc: TestDocument;
  let testWin: TestWindow;
  let container: TestElement;
  let root: Root | null = null;
  let storage: MemoryStorage;

  beforeEach(() => {
    testDoc = new TestDocument();
    const FakeIFrame = class extends TestElement {};
    testWin = Object.assign(new TestWindow(), {
      document: testDoc,
      location: { search: "" },
      HTMLElement: TestElement,
      HTMLIFrameElement: FakeIFrame,
      SVGElement: TestElement,
      Element: TestElement,
      Node: TestNode,
      Text: TestText,
    });
    testDoc.defaultView = testWin as unknown as Record<string, unknown>;
    vi.stubGlobal("window", testWin);
    vi.stubGlobal("document", testDoc);
    vi.stubGlobal("HTMLElement", TestElement);
    vi.stubGlobal("HTMLIFrameElement", FakeIFrame);
    vi.stubGlobal("SVGElement", TestElement);
    vi.stubGlobal("ShadowRoot", class FakeShadowRoot extends TestNode {});
    vi.stubGlobal("Element", TestElement);
    vi.stubGlobal("Node", TestNode);
    vi.stubGlobal("Text", TestText);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = testDoc.createElement("div");
    testDoc.body.appendChild(container);
    storage = new MemoryStorage();
    textBasedEditingActions.resetAll({ clearStorage: true, storage });
    timelineEditingStoreActions.resetTimelineEditingSession();
  });

  afterEach(async () => {
    if (root) {
      const toUnmount = root;
      root = null;
      await act(async () => {
        toUnmount.unmount();
      });
    }
    timelineEditingStoreActions.resetTimelineEditingSession();
    textBasedEditingActions.resetAll({ clearStorage: true, storage });
    vi.unstubAllGlobals();
    void prevDoc;
    void prevWin;
    void prevActEnv;
  });

  it("シナリオ 1: 会話ドキュメント構築・重複正規化・語句境界フィラー検出（誤爆ゼロ）・SRT/VTT安全エラー", () => {
    const cues = [
      makeCue("c1", 0, 2000, "[話者A] えーと、今日は新機能を紹介します。"),
      makeCue("c2", 1800, 3500, "あの人はまあまあ賛成していました。"),
      makeCue("c3", 4500, 6000, "Um, I really dislike unlikely albums, you know!"),
    ];

    const doc = buildTranscriptDocument(cues, {
      sourceKind: "timeline",
      subtitleTrackId: "s1",
      timelineDurationMs: 7000,
      longPauseThresholdMs: 600,
    });

    expect(doc.speechCount).toBe(3);
    expect(doc.overlapNormalizedCount).toBe(1);
    expect(doc.warnings.length).toBeGreaterThan(0);
    // Speech blocks are strictly disjoint
    const speech = doc.blocks.filter((b) => b.kind === "speech");
    expect(speech[0].speakerLabel).toBe("話者A");
    expect(speech[0].hasFiller).toBe(true);
    expect(speech[0].fillers.map((f) => f.token)).toContain("えーと");
    // Ordinary words MUST NOT trigger false positives
    expect(speech[1].startMs).toBe(2000);
    expect(speech[1].hasFiller).toBe(false);
    // English fillers match on word boundaries; "dislike"/"unlikely"/"albums" do not
    expect(speech[2].fillers.map((f) => f.token.toLowerCase())).toEqual(["um", "you know"]);
    expect(detectFillersInText("dislike unlikely album umbrella")).toEqual([]);
    // Long pause between 3500..4500 (1000ms >= 600ms) and trailing 6000..7000 (1000ms >= 600ms)
    expect(doc.longPauseCount).toBe(2);

    // Invalid / empty SRT
    expect(buildTranscriptFromSubtitleText("", {}).ok).toBe(false);
    expect(buildTranscriptFromSubtitleText("壊れた字幕", {}).ok).toBe(false);
    const parsedVtt = buildTranscriptFromSubtitleText(
      "WEBVTT\n\n00:00.000 --> 00:01.500\nあのー、テストです。",
      { longPauseThresholdMs: 600 },
    );
    expect(parsedVtt.ok).toBe(true);
    if (parsedVtt.ok) {
      expect(parsedVtt.doc.sourceKind).toBe("vtt");
      expect(parsedVtt.doc.fillerBlockCount).toBe(1);
    }
  });

  it("シナリオ 2: リップル削除＋並べ替えによる V1/A1/S1 厳密同期・sourceInMs/keyframe再計算・ロックトラック保護・全削除拒否", async () => {
    const timeline = makeSampleTimeline("proj-1231", 5);
    const subCues = timeline.tracks.find((t) => t.id === "s1")!.subtitleCues;
    const doc = buildTranscriptDocument(subCues, {
      sourceKind: "timeline",
      subtitleTrackId: "s1",
      timelineDurationMs: 10000,
      longPauseThresholdMs: 600,
    });

    // Cut c1 (0..2000) and the 1200ms silence (2000..3200), reorder c3 before c2
    const sil1 = doc.blocks.find((b) => b.kind === "silence" && b.startMs === 2000)!;
    const plan = planTextBasedTimelineEdit(timeline, doc, {
      cutBlockIds: ["sp_c1", sil1.id],
      speechOrderIds: ["sp_c3", "sp_c2", "sp_c1"],
      lockedTrackIds: ["a2"],
      targetSubtitleTrackId: "s1",
      syncSubtitles: true,
    });

    expect(plan.canApply).toBe(true);
    expect(plan.cutSpeechCount).toBe(1);
    expect(plan.cutSilenceCount).toBe(1);
    expect(plan.reorderedCount).toBe(2);

    // Check edited vs protected total duration separation
    expect(plan.beforeTargetEndMs).toBe(10000);
    expect(plan.editedTracksEndMs).toBe(6800); // c3(2200) + sil(1000) + c2(2800) + sil(800) = 6800
    expect(plan.savedMs).toBe(3200);
    expect(plan.timelineTotalDurationMs).toBe(12000); // Protected A2 BGM stays 12000ms

    // Protected BGM track A2 untouched
    const nextA2 = plan.nextTimeline.tracks.find((t) => t.id === "a2")!;
    expect(nextA2.clips).toHaveLength(1);
    expect(nextA2.clips[0].durationMs).toBe(12000);

    // Verify V1 & A1 video/audio slice parity, sourceInMs, and keyframe remapping
    const nextV1 = plan.nextTimeline.tracks.find((t) => t.id === "v1")!;
    const nextA1 = plan.nextTimeline.tracks.find((t) => t.id === "a1")!;
    const nextS1 = plan.nextTimeline.tracks.find((t) => t.id === "s1")!;
    expect(nextV1.clips.map((c) => [c.startMs, c.durationMs, c.sourceInMs])).toEqual(
      nextA1.clips.map((c) => [c.startMs, c.durationMs, c.sourceInMs]),
    );
    // First kept speech is c3 (source 6800..9000 -> dest 0..2200, clip orig sourceIn 500 => 7300)
    expect(nextV1.clips[0].startMs).toBe(0);
    expect(nextV1.clips[0].durationMs).toBe(2200);
    expect(nextV1.clips[0].sourceInMs).toBe(7300);
    // Keyframe kf2 originally at 7500ms => remapped inside c3 slice (offset 6800) to 700ms!
    expect(nextV1.clips[0].keyframes.map((k) => k.timeMs)).toEqual([700]);
    // Frame-aligned fields updated on video track
    expect(nextV1.clips[0].startFrame).toBe(0);
    expect(nextV1.clips[0].durationFrames).toBe(66);
    expect(nextV1.clips[0].sourceInFrame).toBe(219);
    // Subtitle S1 matches kept speech positions exactly
    expect(nextS1.subtitleCues.map((c) => [c.id, c.startMs, c.endMs])).toEqual([
      ["c3", 0, 2200],
      ["c2", 3200, 6000],
    ]);
    // Aux marker warning surfaced
    expect(plan.warnings.some((w) => w.includes("マーカー"))).toBe(true);
    expect(plan.warnings.some((w) => w.includes("A2 BGM"))).toBe(true);

    // Verify monotonic non-overlapping frame boundaries on 30fps non-integer slices (0..150, 150..310, 310..460)
    const nonIntTimeline = makeSampleTimeline("proj-frames", 1);
    const v1Track = nonIntTimeline.tracks.find((t) => t.id === "v1");
    const s1Track = nonIntTimeline.tracks.find((t) => t.id === "s1");
    if (v1Track && s1Track) {
      v1Track.clips = [
        makeClip("nf_v1", "A", "/m/a.mp4", 0, 1000, 0, {
          startFrame: 0,
          durationFrames: 30,
          sourceInFrame: 0,
        }),
      ];
      s1Track.subtitleCues = [
        makeCue("f1", 0, 150, "one"),
        makeCue("f2", 150, 310, "two"),
        makeCue("f3", 310, 460, "three"),
      ];
      const fDoc = buildTranscriptDocument(s1Track.subtitleCues, {
        sourceKind: "timeline",
        subtitleTrackId: "s1",
        timelineDurationMs: 460,
      });
      const fPlan = planTextBasedTimelineEdit(nonIntTimeline, fDoc, {
        cutBlockIds: [],
        speechOrderIds: ["sp_f1", "sp_f2", "sp_f3"],
        lockedTrackIds: ["a2"],
      });
      const fv1 = fPlan.nextTimeline.tracks.find((t) => t.id === "v1")?.clips ?? [];
      expect(fv1).toHaveLength(4); // 3 speech slices + 1 preserved trailing clip tail (460..1000ms)
      for (let i = 1; i < fv1.length; i += 1) {
        const prevEnd = (fv1[i - 1].startFrame ?? 0) + (fv1[i - 1].durationFrames ?? 0);
        expect(fv1[i].startFrame ?? 0).toBeGreaterThanOrEqual(prevEnd);
      }
    }

    // Real createBrowserStudioClient() bridge path + native undoStack/redoStack integration (P0)
    const browserClient = createBrowserStudioClient();
    const bProj = await browserClient.createProject({
      name: "Browser Text Edit Test",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#000000" },
    });
    const bTrack = await browserClient.getTimeline(bProj.id);
    const bSubTrack = bTrack.tracks.find((t) => t.kind === "subtitle");
    expect(bSubTrack).toBeDefined();
    if (bSubTrack) {
      await browserClient.upsertSubtitleCue({
        projectId: bProj.id,
        trackId: bSubTrack.id,
        cue: makeCue("bc1", 0, 1000, "えーと、テスト1"),
      });
      await browserClient.upsertSubtitleCue({
        projectId: bProj.id,
        trackId: bSubTrack.id,
        cue: makeCue("bc2", 1500, 3000, "テスト2"),
      });
      const beforeApply = await browserClient.getTimeline(bProj.id);
      const bDoc = buildTranscriptDocument(
        beforeApply.tracks.find((t) => t.id === bSubTrack.id)?.subtitleCues ?? [],
        { sourceKind: "timeline", subtitleTrackId: bSubTrack.id, timelineDurationMs: 3000 },
      );
      const bPlan = planTextBasedTimelineEdit(beforeApply, bDoc, {
        cutBlockIds: ["sp_bc1"],
        targetSubtitleTrackId: bSubTrack.id,
      });
      const bRes = await executeTextBasedTimelineEditOnClient({
        client: browserClient,
        projectId: bProj.id,
        input: {
          nextTimeline: bPlan.nextTimeline,
          previousTimeline: beforeApply,
          updatedTrackIds: [bSubTrack.id],
          summary: "browser cut",
        },
      });
      expect(bRes.ok).toBe(true);
      const projAfter = await browserClient.getProject(bProj.id);
      expect(projAfter.canUndo).toBe(true);
      expect(projAfter.canRedo).toBe(false);
      await browserClient.undoProject(bProj.id);
      const tlUndone = await browserClient.getTimeline(bProj.id);
      expect(tlUndone.tracks.find((t) => t.id === bSubTrack.id)?.subtitleCues).toHaveLength(2);
    }

    // 2-step consecutive Undo -> Redo revision chain (P1 #4)
    textBasedEditingActions.resetAll({ clearStorage: true, storage });
    const rev5 = makeSampleTimeline("proj-chain", 5);
    const rev6 = { ...rev5, revision: 6 };
    const rev7 = { ...rev5, revision: 7 };
    textBasedEditingActions.recordAppliedEdit(
      "proj-chain",
      {
        beforeSnapshot: rev5,
        afterSnapshot: rev6,
        appliedRevision: 6,
        summaryLabel: "step1",
        savedMs: 1000,
        cutBlockIds: ["sp_c1"],
        speechOrderIds: [],
      },
      storage,
    );
    textBasedEditingActions.recordAppliedEdit(
      "proj-chain",
      {
        beforeSnapshot: rev6,
        afterSnapshot: rev7,
        appliedRevision: 7,
        summaryLabel: "step2",
        savedMs: 500,
        cutBlockIds: ["sp_c2"],
        speechOrderIds: [],
      },
      storage,
    );
    expect(textBasedEditingActions.peekUndo("proj-chain", 7).ok).toBe(true);
    textBasedEditingActions.commitUndo("proj-chain", 8);
    expect(textBasedEditingActions.peekUndo("proj-chain", 8).ok).toBe(true);
    textBasedEditingActions.commitUndo("proj-chain", 9);
    expect(textBasedEditingActions.peekRedo("proj-chain", 9).ok).toBe(true);
    textBasedEditingActions.commitRedo("proj-chain", 10);
    expect(textBasedEditingActions.peekRedo("proj-chain", 10).ok).toBe(true);

    // Storage failure during recordAppliedEdit MUST keep undoStack in memory (P1 #5)
    storage.throwOnSet = true;
    const savedErr = textBasedEditingActions.recordAppliedEdit(
      "proj-persist-fail",
      {
        beforeSnapshot: rev5,
        afterSnapshot: rev6,
        appliedRevision: 6,
        summaryLabel: "persist fail",
        savedMs: 100,
        cutBlockIds: ["sp_c1"],
        speechOrderIds: [],
      },
      storage,
    );
    storage.throwOnSet = false;
    expect(savedErr.ok).toBe(false);
    expect(textBasedEditingActions.peekUndo("proj-persist-fail", 6).ok).toBe(true);

    // Duplicate cue IDs get unique block IDs, negative/0ms rounded cues dropped (P2)
    const edgeDoc = buildTranscriptDocument(
      [
        makeCue("dup", -20, -1, "ghost"),
        makeCue("dup", 0, 500, "first"),
        makeCue("dup", 600, 1100, "second"),
      ],
      { sourceKind: "timeline", subtitleTrackId: "s1", timelineDurationMs: 1100 },
    );
    expect(edgeDoc.blocks.filter((b) => b.kind === "speech").map((b) => b.id)).toEqual([
      "sp_dup",
      "sp_dup_2",
    ]);

    // Empty validBlockIds rejects unknown IDs (P2)
    expect(
      parseTextEditPlanJson(
        JSON.stringify({
          version: 1,
          projectId: "proj-1231",
          revision: 5,
          longPauseThresholdMs: 600,
          cutBlockIds: ["sp_ghost"],
          speechOrderIds: [],
          excludedTrackIds: [],
          syncSubtitles: true,
          summary: {
            beforeTargetEndMs: 0,
            editedTracksEndMs: 0,
            savedMs: 0,
            cutSpeechCount: 0,
            cutSilenceCount: 0,
            reorderedCount: 0,
          },
          keptSegments: [],
        }),
        { projectId: "proj-1231", revision: 5, validBlockIds: new Set<string>() },
      ).ok,
    ).toBe(false);

    // All-speech-cut guard strictly rejects
    const deleteAllPlan = planTextBasedTimelineEdit(timeline, doc, {
      cutBlockIds: ["sp_c1", "sp_c2", "sp_c3"],
    });
    expect(deleteAllPlan.canApply).toBe(false);
    expect(deleteAllPlan.rejectReason).toContain("少なくとも1件の発話");
  });

  it("シナリオ 3: 汎用コマンド経路ロールバック・ロールバック失敗検知・Undo/Redo リビジョン競合拒否・永続化検証ロールバック", async () => {
    const timeline = makeSampleTimeline("proj-1231", 5);
    const doc = buildTranscriptDocument(timeline.tracks.find((t) => t.id === "s1")!.subtitleCues, {
      sourceKind: "timeline",
      subtitleTrackId: "s1",
      timelineDurationMs: 10000,
    });
    const plan = planTextBasedTimelineEdit(timeline, doc, {
      cutBlockIds: ["sp_c1"],
      lockedTrackIds: ["a2"],
    });
    const updatedTrackIds = plan.trackDiffs
      .filter((d) => d.status === "updated")
      .map((d) => d.trackId);

    // Simulate generic/Tauri client failing midway on addTimelineClip -> must roll back!
    const stateSnap = JSON.parse(JSON.stringify(timeline)) as TimelineSnapshotDto_Serialize;
    let failAdd = true;
    const genericClient = {
      mode: "tauri" as const,
      getProjectId: () => "proj-1231",
      getTimeline: async () => JSON.parse(JSON.stringify(stateSnap)),
      removeTimelineClip: async ({ trackId, clipId }: { trackId: string; clipId: string }) => {
        const t = stateSnap.tracks.find((tr) => tr.id === trackId)!;
        t.clips = t.clips.filter((c) => c.id !== clipId);
        stateSnap.revision += 1;
        return JSON.parse(JSON.stringify(stateSnap));
      },
      addTimelineClip: async ({
        trackId,
        clip,
      }: {
        trackId: string;
        clip: TimelineClipDto_Serialize;
      }) => {
        if (failAdd) {
          failAdd = false;
          throw new Error("Simulated Tauri IPC failure");
        }
        const t = stateSnap.tracks.find((tr) => tr.id === trackId)!;
        t.clips.push(JSON.parse(JSON.stringify(clip)));
        stateSnap.revision += 1;
        return JSON.parse(JSON.stringify(stateSnap));
      },
      removeSubtitleCue: async ({ trackId, cueId }: { trackId: string; cueId: string }) => {
        const t = stateSnap.tracks.find((tr) => tr.id === trackId)!;
        t.subtitleCues = t.subtitleCues.filter((c) => c.id !== cueId);
        stateSnap.revision += 1;
        return JSON.parse(JSON.stringify(stateSnap));
      },
      upsertSubtitleCue: async ({
        trackId,
        cue,
      }: {
        trackId: string;
        cue: SubtitleCueDto_Serialize;
      }) => {
        const t = stateSnap.tracks.find((tr) => tr.id === trackId)!;
        t.subtitleCues = [...t.subtitleCues.filter((c) => c.id !== cue.id), cue];
        stateSnap.revision += 1;
        return JSON.parse(JSON.stringify(stateSnap));
      },
    } as unknown as StudioClient;

    const failed = await executeTextBasedTimelineEditOnClient({
      client: genericClient,
      projectId: "proj-1231",
      input: {
        nextTimeline: plan.nextTimeline,
        previousTimeline: timeline,
        updatedTrackIds,
        summary: "test apply",
      },
    });
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.rolledBack).toBe(true);
      expect(failed.timeline).toBeDefined();
      expect(failed.timeline?.revision).toBe(stateSnap.revision);
    }
    // Verify V1 clip was restored after rollback
    expect(stateSnap.tracks.find((t) => t.id === "v1")!.clips.map((c) => c.id)).toEqual([
      "clip_v1",
    ]);

    // Verify rollback failure reports rolledBack: false
    const brokenClient = {
      ...genericClient,
      getTimeline: async () => {
        throw new Error("Rollback read failed");
      },
      addTimelineClip: async () => {
        throw new Error("Primary apply failed");
      },
    } as unknown as StudioClient;
    const hardFail = await executeTextBasedTimelineEditOnClient({
      client: brokenClient,
      projectId: "proj-1231",
      input: {
        nextTimeline: plan.nextTimeline,
        previousTimeline: timeline,
        updatedTrackIds,
        summary: "test hard fail",
      },
    });
    expect(hardFail.ok).toBe(false);
    if (!hardFail.ok) {
      expect(hardFail.rolledBack).toBe(false);
      expect(hardFail.error).toContain("ロールバック失敗");
    }

    // Undo / Redo revision conflict guard
    textBasedEditingActions.recordAppliedEdit(
      "proj-1231",
      {
        beforeSnapshot: timeline,
        afterSnapshot: plan.nextTimeline,
        appliedRevision: 6,
        summaryLabel: "cut",
        savedMs: plan.savedMs,
        cutBlockIds: ["sp_c1"],
        speechOrderIds: [],
      },
      storage,
    );
    expect(textBasedEditingActions.peekUndo("proj-1231", 7).ok).toBe(false);
    expect(textBasedEditingActions.peekUndo("proj-1231", 6).ok).toBe(true);
    textBasedEditingActions.commitUndo("proj-1231", 7);
    expect(textBasedEditingActions.peekRedo("proj-1231", 8).ok).toBe(false);
    expect(textBasedEditingActions.peekRedo("proj-1231", 7).ok).toBe(true);

    // Storage read-back corruption triggers rollback (memory AND storage)
    textBasedEditingActions.addCustomFiller("proj-1231", "そうですね", storage);
    storage.corruptReadBack = true;
    const corruptRes = textBasedEditingActions.addCustomFiller("proj-1231", "ええとね", storage);
    expect(corruptRes.ok).toBe(false);
    storage.corruptReadBack = false;
    expect(storage.getItem(TEXT_BASED_EDITING_STORAGE_KEY)).toContain("そうですね");
    expect(storage.getItem(TEXT_BASED_EDITING_STORAGE_KEY)).not.toContain("ええとね");

    // Storage quota error triggers rollback
    storage.throwOnSet = true;
    const quotaRes = textBasedEditingActions.addCustomFiller("proj-1231", "まあその", storage);
    expect(quotaRes.ok).toBe(false);
    storage.throwOnSet = false;
  });

  it("シナリオ 4: JSON/Markdown 書き出し・安全読込（1 MiB/深さ16/ノード10,000/Unicode汚染キー/制御文字/不一致/重複ID拒否）", () => {
    const timeline = makeSampleTimeline("proj-1231", 5);
    const doc = buildTranscriptDocument(timeline.tracks.find((t) => t.id === "s1")!.subtitleCues, {
      sourceKind: "timeline",
      subtitleTrackId: "s1",
      timelineDurationMs: 10000,
    });
    const validBlockIds = new Set(doc.blocks.map((b) => b.id));
    const plan = planTextBasedTimelineEdit(timeline, doc, { cutBlockIds: ["sp_c1"] });

    const json = exportTextEditPlanToJson(plan, 600);
    const md = exportTextEditPlanToMarkdown(plan, doc);
    expect(md).toContain("テキストベース編集 カット指示書");
    expect(md).toContain("カット");

    const ok = parseTextEditPlanJson(json, { projectId: "proj-1231", revision: 5, validBlockIds });
    expect(ok.ok).toBe(true);

    // 1 MiB overflow
    expect(
      parseTextEditPlanJson(`{"pad":"${"a".repeat(MAX_TEXT_EDIT_JSON_BYTES + 1)}"}`, {
        projectId: "proj-1231",
        revision: 5,
      }).ok,
    ).toBe(false);
    // Depth > 16
    const deep = `${'{"a":'.repeat(MAX_TEXT_EDIT_JSON_DEPTH + 2)}1${"}".repeat(MAX_TEXT_EDIT_JSON_DEPTH + 2)}`;
    expect(parseTextEditPlanJson(deep, { projectId: "proj-1231", revision: 5 }).ok).toBe(false);
    // Nodes > 10,000
    const hugeArr = `[${new Array(MAX_TEXT_EDIT_JSON_NODES + 5).fill("1").join(",")}]`;
    expect(parseTextEditPlanJson(hugeArr, { projectId: "proj-1231", revision: 5 }).ok).toBe(false);
    // Unicode-escaped __proto__
    const protoEscaped = '{"\\u005f\\u005fproto\\u005f\\u005f":{}}';
    expect(parseTextEditPlanJson(protoEscaped, { projectId: "proj-1231", revision: 5 }).ok).toBe(
      false,
    );
    // Control char key
    const ctrlKey = '{"bad\\u0007key":1}';
    expect(parseTextEditPlanJson(ctrlKey, { projectId: "proj-1231", revision: 5 }).ok).toBe(false);
    // Mismatch projectId / revision / duplicate IDs / unknown block
    expect(
      parseTextEditPlanJson(json, { projectId: "other-proj", revision: 5, validBlockIds }).ok,
    ).toBe(false);
    expect(
      parseTextEditPlanJson(json, { projectId: "proj-1231", revision: 99, validBlockIds }).ok,
    ).toBe(false);
    const dupObj = JSON.parse(json) as { cutBlockIds: string[] };
    dupObj.cutBlockIds = ["sp_c1", "sp_c1"];
    expect(
      parseTextEditPlanJson(JSON.stringify(dupObj), {
        projectId: "proj-1231",
        revision: 5,
        validBlockIds,
      }).ok,
    ).toBe(false);
    const badRefObj = JSON.parse(json) as { cutBlockIds: string[] };
    badRefObj.cutBlockIds = ["sp_missing"];
    expect(
      parseTextEditPlanJson(JSON.stringify(badRefObj), {
        projectId: "proj-1231",
        revision: 5,
        validBlockIds,
      }).ok,
    ).toBe(false);
    // Negative timestamp & endMs <= startMs JSON rejection
    const negObj = JSON.parse(json) as {
      keptSegments: Array<{ sourceStartMs: number; sourceEndMs: number }>;
    };
    if (negObj.keptSegments[0]) {
      negObj.keptSegments[0].sourceStartMs = -10;
      expect(
        parseTextEditPlanJson(JSON.stringify(negObj), {
          projectId: "proj-1231",
          revision: 5,
          validBlockIds,
        }).ok,
      ).toBe(false);
      negObj.keptSegments[0].sourceStartMs = 2000;
      negObj.keptSegments[0].sourceEndMs = 2000;
      expect(
        parseTextEditPlanJson(JSON.stringify(negObj), {
          projectId: "proj-1231",
          revision: 5,
          validBlockIds,
        }).ok,
      ).toBe(false);
    }
  });

  it("シナリオ 5: 実 DOM（React 19 StrictMode）操作・ロックトラック自動連携・IME/LIFO Escape・URL解放・テーマ規約", async () => {
    let timeline = makeSampleTimeline("proj-1231", 5);
    const setPlayheadMs = vi.fn();
    const setSelectedSubtitleCueId = vi.fn();
    let rerender!: () => Promise<void>;

    // Lock A2 on the REAL timeline editing session store
    timelineEditingStoreActions.setLockedTrackIds(["a2"]);

    const makeStudio = (): StudioStateController =>
      ({
        project: { id: "proj-1231", name: "Demo", canvas: { width: 1920, height: 1080 } },
        timeline,
        playheadMs: 0,
        selectedSubtitleCueId: null,
        setPlayheadMs,
        setSelectedSubtitleCueId,
        applyTextBasedTimelineEdit: async ({
          nextTimeline,
        }: {
          nextTimeline: TimelineSnapshotDto_Serialize;
        }) => {
          timeline = JSON.parse(JSON.stringify(nextTimeline)) as TimelineSnapshotDto_Serialize;
          timeline.revision += 0;
          await rerender();
          return { ok: true as const, timeline };
        },
        upsertSubtitleCue: vi.fn(),
        removeSubtitleCue: vi.fn(),
        importSubtitlesSrt: vi.fn(),
        exportSubtitlesSrt: vi.fn(),
      }) as unknown as StudioStateController;

    root = createRoot(container as unknown as HTMLElement);
    rerender = async () => {
      await act(async () => {
        root!.render(
          createElement(
            StrictMode,
            null,
            createElement(SubtitleInspectorTab, {
              studio: makeStudio(),
              initialView: "textedit",
              textEditStorage: storage,
            }),
          ),
        );
      });
    };
    await rerender();

    // Locked track A2 warning visible
    expect(mustQuery(container, '[data-testid="textedit-warnings"]').textContent).toContain(
      "A2 BGM",
    );

    // Jump playhead
    await act(async () => {
      mustQuery(container, '[data-testid="textedit-jump-sp_c2"]').click();
    });
    expect(setPlayheadMs).toHaveBeenCalledWith(3200);
    expect(setSelectedSubtitleCueId).toHaveBeenCalledWith("c2");

    // Search highlights & count
    await act(async () => {
      setInputValue(mustQuery(container, '[data-testid="textedit-search-input"]'), "あの人");
    });
    expect(mustQuery(container, '[data-testid="textedit-search-count"]').textContent).toBe("1件");
    await act(async () => {
      setInputValue(mustQuery(container, '[data-testid="textedit-search-input"]'), "");
    });

    // Reorder c3 before c2 with locked long BGM (A2 = 12000ms) -> must NOT inject 2000ms BGM gap!
    await act(async () => {
      mustQuery(container, '[data-testid="textedit-move-up-sp_c3"]').click();
    });
    expect(mustQuery(container, '[data-testid="textedit-duration-preview"]').textContent).toContain(
      "00:10.0 → 00:10.0",
    );
    await act(async () => {
      mustQuery(container, '[data-testid="textedit-clear-selections-btn"]').click();
    });

    // Bulk select fillers ("えーと" in c1 only, NOT "あの人" in c2!) and long pauses
    await act(async () => {
      mustQuery(container, '[data-testid="textedit-select-fillers-btn"]').click();
      mustQuery(container, '[data-testid="textedit-select-pauses-btn"]').click();
    });
    expect(
      mustQuery(container, '[data-testid="textedit-block-sp_c1"]').getAttribute("data-cut"),
    ).toBe("true");
    expect(
      mustQuery(container, '[data-testid="textedit-block-sp_c2"]').getAttribute("data-cut"),
    ).toBe("false");

    // Apply edit to timeline
    await act(async () => {
      mustQuery(container, '[data-testid="textedit-apply-btn"]').click();
    });
    expect(timeline.tracks.find((t) => t.id === "a2")!.clips[0].durationMs).toBe(12000);
    expect(timeline.tracks.find((t) => t.id === "s1")!.subtitleCues.map((c) => c.id)).toEqual([
      "c2",
      "c3",
    ]);

    // Undo restores exact pre-edit timeline
    await act(async () => {
      mustQuery(container, '[data-testid="textedit-undo-btn"]').click();
    });
    expect(timeline.tracks.find((t) => t.id === "s1")!.subtitleCues.map((c) => c.id)).toEqual([
      "c1",
      "c2",
      "c3",
    ]);

    // Redo re-applies edit
    await act(async () => {
      mustQuery(container, '[data-testid="textedit-redo-btn"]').click();
    });
    expect(timeline.tracks.find((t) => t.id === "s1")!.subtitleCues.map((c) => c.id)).toEqual([
      "c2",
      "c3",
    ]);

    // Open settings drawer, test invalid pause threshold aria-invalid & LIFO Escape cleanup on tab switch
    await act(async () => {
      mustQuery(container, '[data-testid="textedit-settings-toggle-btn"]').click();
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await act(async () => {
      const pauseInput = mustQuery(container, '[data-testid="textedit-pause-threshold-input"]');
      setInputValue(pauseInput, "50");
      pauseInput.blur();
    });
    expect(
      mustQuery(container, '[data-testid="textedit-pause-threshold-input"]').getAttribute(
        "aria-invalid",
      ),
    ).toBe("true");

    // e.repeat Enter must NOT submit custom filler
    await act(async () => {
      const fillerInput = mustQuery(container, '[data-testid="textedit-custom-filler-input"]');
      setInputValue(fillerInput, "連打語");
      fireReactProp(fillerInput, "onKeyDown", { key: "Enter", repeat: true });
    });
    expect(mustQuery(container, '[data-testid="textedit-custom-filler-input"]').value).toBe(
      "連打語",
    );

    // IME Enter must NOT submit custom filler
    await act(async () => {
      const fillerInput = mustQuery(container, '[data-testid="textedit-custom-filler-input"]');
      setInputValue(fillerInput, "テスト語");
      fireReactProp(fillerInput, "onKeyDown", { key: "Enter", keyCode: 229, isComposing: true });
    });
    expect(mustQuery(container, '[data-testid="textedit-custom-filler-input"]').value).toBe(
      "テスト語",
    );

    // Escape closes drawer via LIFO handler
    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(container.querySelector('[data-testid="textedit-settings-drawer"]')).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Open share drawer, test JSON import applies excludedTrackIds atomically & URL.revokeObjectURL called on export
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const revokeSpy = vi.fn();
    URL.createObjectURL = vi.fn(() => "blob:test-plan");
    URL.revokeObjectURL = revokeSpy;
    try {
      await act(async () => {
        mustQuery(container, '[data-testid="textedit-share-toggle-btn"]').click();
      });
      await act(async () => {
        mustQuery(container, '[data-testid="textedit-export-json-btn"]').click();
      });
      expect(revokeSpy).toHaveBeenCalledWith("blob:test-plan");

      const importPayload = JSON.stringify({
        version: 1,
        projectId: "proj-1231",
        revision: timeline.revision,
        longPauseThresholdMs: 700,
        cutBlockIds: [],
        speechOrderIds: [],
        excludedTrackIds: ["a1"],
        syncSubtitles: true,
        summary: {
          beforeTargetEndMs: 10000,
          editedTracksEndMs: 10000,
          savedMs: 0,
          cutSpeechCount: 0,
          cutSilenceCount: 0,
          reorderedCount: 0,
        },
        keptSegments: [],
      });
      await act(async () => {
        setInputValue(
          mustQuery(container, '[data-testid="textedit-import-json-textarea"]'),
          importPayload,
        );
      });
      await act(async () => {
        mustQuery(container, '[data-testid="textedit-import-json-btn"]').click();
      });
      expect(mustQuery(container, '[data-testid="textedit-warnings"]').textContent).toContain(
        "A1 音声",
      );
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }

    // Switching back to editor tab leaves zero lingering Escape handlers
    await act(async () => {
      mustQuery(container, '[data-testid="subtitle-subtab-editor"]').click();
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Static theme / CSS token contract check for TextBasedEditingPanel.tsx
    const panelSrc = readFileSync(
      resolve(process.cwd(), "src/features/timeline/TextBasedEditingPanel.tsx"),
      "utf8",
    );
    expect(panelSrc).not.toContain("hover:brightness-110");
    expect(panelSrc).not.toMatch(/rgba\(/);
    expect(panelSrc).not.toMatch(/text-\[(?:[0-9]|10\.5)px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])\b/);
    expect(panelSrc).not.toMatch(/var\(--[a-z0-9-]+\)\]\/[0-9]{2,3}\b/);
  });
});
