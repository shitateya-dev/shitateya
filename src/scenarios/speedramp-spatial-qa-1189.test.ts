import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudioSpatialPitchPanel } from "../features/audio/AudioSpatialPitchPanel";
import {
  applyBackendReverbPresetToChain,
  createDefaultFairlightChain,
  type FairlightAudioChain,
} from "../features/audio/audioDspTypes";
import {
  AUDIO_SPATIAL_PRESET_NAME_MAX,
  AUDIO_SPATIAL_PRESET_NOTE_MAX,
  AUDIO_SPATIAL_PRESET_PACK_SCHEMA,
  audioSpatialPresetActions,
} from "../features/audio/audioSpatialPresetStore";
import { SpeedRampPanel } from "../features/timeline/SpeedRampPanel";
import { applySpeedRampPreset, type SpeedRampConfig } from "../features/timeline/speedRampCurve";
import {
  MAX_SPEED_RAMP_MEMO_LENGTH,
  MAX_SPEED_RAMP_NAME_LENGTH,
  SPEED_RAMP_PACK_SCHEMA,
  SPEED_RAMP_STORAGE_KEY,
} from "../features/timeline/speedRampPresetStore";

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

  constructor(nodeType: number, nodeName: string, ownerDocument: TestDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
  }
  get firstChild(): TestNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): TestNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): TestNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }
  get previousSibling(): TestNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
  }
  appendChild<T extends TestNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends TestNode>(child: T, ref: TestNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    child.parentNode = this;
    if (idx < 0) this.childNodes.push(child);
    else this.childNodes.splice(idx, 0, child);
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
  addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opt?: boolean | AddEventListenerOptions,
  ) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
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
      list.filter((entry) => !(entry.fn === fn && entry.capture === capture)),
    );
  }
  private _textContent = "";
  get textContent(): string {
    return this.childNodes.length > 0
      ? this.childNodes.map((c) => c.textContent).join("")
      : this._textContent;
  }
  set textContent(val: string) {
    this.childNodes = [];
    this._textContent = String(val);
  }
  contains(other: TestNode | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
}

class TestText extends TestNode {
  data: string;
  constructor(text: string, doc: TestDocument | null) {
    super(3, "#text", doc);
    this.data = text;
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(val: string) {
    this.data = String(val);
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(val: string) {
    this.data = String(val);
  }
}

class TestComment extends TestNode {
  data: string;
  constructor(text: string, doc: TestDocument | null) {
    super(8, "#comment", doc);
    this.data = text;
  }
}

class TestElement extends TestNode {
  tagName: string;
  namespaceURI: string;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  open = false;
  disabled = false;
  href = "";
  download = "";
  rect = { left: 0, top: 0, width: 320, height: 176, right: 320, bottom: 176 };
  captureThrows = false;
  clickHook: (() => void) | null = null;
  private capturedPointers = new Set<number>();

  constructor(tag: string, doc: TestDocument | null, ns = "http://www.w3.org/1999/xhtml") {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
  }
  get className(): string {
    return this.attrs.get("class") ?? "";
  }
  set className(val: string) {
    this.attrs.set("class", val);
  }
  get type(): string {
    return this.attrs.get("type") ?? "";
  }
  set type(val: string) {
    this.attrs.set("type", val);
  }
  get id(): string {
    return this.attrs.get("id") ?? "";
  }
  set id(val: string) {
    this.attrs.set("id", val);
  }
  get options(): TestElement[] {
    return this.querySelectorAll("option");
  }
  setAttribute(k: string, v: string) {
    const str = String(v);
    this.attrs.set(k, str);
    if (k === "value") this.value = str;
    if (k === "disabled") this.disabled = true;
    if (k === "open") this.open = true;
    if (k === "href") this.href = str;
    if (k === "download") this.download = str;
  }
  setAttributeNS(_ns: string | null, k: string, v: string) {
    this.setAttribute(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }
  removeAttribute(k: string) {
    this.attrs.delete(k);
    if (k === "disabled") this.disabled = false;
    if (k === "open") this.open = false;
  }
  getBoundingClientRect() {
    return this.rect;
  }
  setPointerCapture(pointerId: number) {
    if (this.captureThrows) throw new Error("capture denied");
    this.capturedPointers.add(pointerId);
  }
  hasPointerCapture(pointerId: number) {
    return this.capturedPointers.has(pointerId);
  }
  releasePointerCapture(pointerId: number) {
    this.capturedPointers.delete(pointerId);
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }
  click() {
    this.clickHook?.();
  }
  scrollIntoView() {}
  querySelectorAll(selector: string): TestElement[] {
    const out: TestElement[] = [];
    const match = (el: TestElement): boolean => {
      const testIdMatch = selector.match(/^\[data-testid="([^"]+)"\]$/);
      if (testIdMatch) return el.getAttribute("data-testid") === testIdMatch[1];
      const ariaSuffix = selector.match(/^input\[aria-label\$="([^"]+)"\]$/);
      if (ariaSuffix) {
        return (
          el.tagName === "INPUT" && (el.getAttribute("aria-label") ?? "").endsWith(ariaSuffix[1])
        );
      }
      const ariaExact = selector.match(/^\[aria-label="([^"]+)"\]$/);
      if (ariaExact) return el.getAttribute("aria-label") === ariaExact[1];
      if (/^[a-z]+$/i.test(selector)) return el.tagName === selector.toUpperCase();
      return false;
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
  findByTestId(id: string): TestElement | null {
    return this.querySelector(`[data-testid="${id}"]`);
  }
  findAllByTestId(id: string): TestElement[] {
    return this.querySelectorAll(`[data-testid="${id}"]`);
  }
}

class TestDocument extends TestNode {
  documentElement: TestElement;
  head: TestElement;
  body: TestElement;
  activeElement: TestElement;
  onCreateElement: ((el: TestElement) => void) | null = null;
  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new TestElement("html", this);
    this.head = new TestElement("head", this);
    this.body = new TestElement("body", this);
    this.activeElement = this.body;
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string) {
    const el = new TestElement(tag, this);
    this.onCreateElement?.(el);
    return el;
  }
  createElementNS(ns: string, tag: string) {
    const el = new TestElement(tag, this, ns);
    this.onCreateElement?.(el);
    return el;
  }
  createTextNode(text: string) {
    return new TestText(text, this);
  }
  createComment(text: string) {
    return new TestComment(text, this);
  }
  get defaultView() {
    return globalThis.window;
  }
}

function must<T>(val: T | null | undefined, label: string): T {
  if (val === null || val === undefined) {
    throw new Error(`Expected element/value: ${label}`);
  }
  return val;
}

function getReactProps(el: TestElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) throw new Error(`Missing __reactProps$ on <${el.tagName}>`);
  return (el as unknown as Record<string, Record<string, unknown>>)[key];
}

function callHandler(el: TestElement, prop: string, event: unknown) {
  const fn = getReactProps(el)[prop];
  if (typeof fn !== "function") {
    throw new Error(
      `Missing handler ${prop} on <${el.tagName} data-testid="${el.getAttribute("data-testid")}">`,
    );
  }
  return fn(event);
}

function makeKeyEvent(
  target: TestElement,
  overrides: Partial<{
    key: string;
    keyCode: number;
    isComposing: boolean;
    repeat: boolean;
    shiftKey: boolean;
    nativeEvent: { isComposing?: boolean; keyCode?: number };
  }> = {},
) {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  return {
    key: overrides.key ?? "",
    keyCode: overrides.keyCode ?? 0,
    isComposing: overrides.isComposing ?? false,
    repeat: overrides.repeat ?? false,
    shiftKey: overrides.shiftKey ?? false,
    target,
    currentTarget: target,
    preventDefault,
    stopPropagation,
    nativeEvent: overrides.nativeEvent ?? {
      isComposing: overrides.isComposing ?? false,
      keyCode: overrides.keyCode ?? 0,
    },
  };
}

function makePointerEvent(
  target: TestElement,
  overrides: Partial<{ pointerId: number; button: number; clientX: number; clientY: number }> = {},
) {
  return {
    pointerId: overrides.pointerId ?? 1,
    button: overrides.button ?? 0,
    clientX: overrides.clientX ?? 0,
    clientY: overrides.clientY ?? 0,
    target,
    currentTarget: target,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    nativeEvent: {},
  };
}

function createHarness() {
  const doc = new TestDocument();
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const windowListeners = new Map<string, ListenerEntry[]>();
  const win = {
    document: doc,
    HTMLElement: TestElement,
    HTMLIFrameElement: class MockIFrame {},
    Element: TestElement,
    Node: TestNode,
    SVGElement: TestElement,
    Text: TestText,
    Event: class MockEvent {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    },
    addEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opt?: boolean | AddEventListenerOptions,
    ) {
      const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
      const list = windowListeners.get(type) ?? [];
      list.push({ fn, capture });
      windowListeners.set(type, list);
    },
    removeEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opt?: boolean | AddEventListenerOptions,
    ) {
      const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
      const list = windowListeners.get(type);
      if (!list) return;
      windowListeners.set(
        type,
        list.filter((entry) => !(entry.fn === fn && entry.capture === capture)),
      );
    },
    dispatchEvent(type: string, payload: Record<string, unknown> = {}) {
      const ev = {
        type,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        stopImmediatePropagation: vi.fn(),
        ...payload,
      };
      const list = [...(windowListeners.get(type) ?? [])];
      for (const entry of list.filter((e) => e.capture)) entry.fn(ev);
      for (const entry of list.filter((e) => !e.capture)) entry.fn(ev);
      return ev;
    },
  };

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", win);
  vi.stubGlobal("Element", TestElement);
  vi.stubGlobal("HTMLElement", TestElement);
  vi.stubGlobal("Node", TestNode);
  vi.stubGlobal("SVGElement", TestElement);

  const storageMap = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return storageMap.size;
    },
    clear: () => storageMap.clear(),
    getItem: (k: string) => storageMap.get(k) ?? null,
    key: (i: number) => [...storageMap.keys()][i] ?? null,
    removeItem: (k: string) => {
      storageMap.delete(k);
    },
    setItem: (k: string, v: string) => {
      storageMap.set(k, v);
    },
  };
  vi.stubGlobal("localStorage", mockStorage);

  let root: Root | null = null;
  return {
    doc,
    container,
    window: win,
    storage: mockStorage,
    async render(el: ReturnType<typeof createElement>) {
      if (!root) root = createRoot(container as unknown as Element);
      await act(async () => {
        root?.render(el);
      });
    },
    async unmount() {
      if (!root) return;
      const r = root;
      root = null;
      await act(async () => {
        r.unmount();
      });
    },
  };
}

function buildDeepJson(depth: number): string {
  let inner = "1";
  for (let i = 0; i < depth; i += 1) {
    inner = `{"a":${inner}}`;
  }
  return inner;
}

describe("Issue #1189: SpeedRampPanel & AudioSpatialPitchPanel 徹底 QA", () => {
  let harness: ReturnType<typeof createHarness>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    harness = createHarness();
    audioSpatialPresetActions.resetAllForTests();
    harness.storage.removeItem(SPEED_RAMP_STORAGE_KEY);
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    await harness.unmount();
    vi.useRealTimers();
    const errs = errorSpy.mock.calls.map((args: unknown[]) => args.map(String).join(" "));
    errorSpy.mockRestore();
    vi.unstubAllGlobals();
    expect(errs, `Unexpected console.error: ${errs.join(" | ")}`).toEqual([]);
  });

  it("S1: SpeedRampPanel の数値入力は type=text・全角正規化・丸め前厳密判定・無効維持・Escape復帰・IME/repeat保護を守る", async () => {
    const onChange = vi.fn();
    const cfg: SpeedRampConfig = applySpeedRampPreset("beat-freeze-hit", 5000);
    await harness.render(
      createElement(SpeedRampPanel, {
        clipId: "clip_s1",
        sourceDurationMs: 5000,
        playheadOffsetMs: 1000,
        config: cfg,
        onChange,
      }),
    );

    const holdInput = harness.container.findByTestId("speed-ramp-freeze-hold-input");
    const speedInput = harness.container.querySelector('input[aria-label$="の速度倍率"]');
    if (!holdInput || !speedInput) throw new Error("numeric inputs missing");
    expect(holdInput.getAttribute("type")).toBe("text");
    expect(speedInput.getAttribute("type")).toBe("text");

    // 途中入力はクランプされない
    await act(async () => {
      callHandler(holdInput, "onFocus", {});
      holdInput.value = "3";
      callHandler(holdInput, "onChange", { target: holdInput });
    });
    expect(holdInput.value).toBe("3");

    // 全角＋長音記号「ー」は拒否し aria-invalid="true" と role="alert" を維持
    for (const bad of [
      "abc",
      "300abc",
      "500.5",
      "1e309",
      "1e-309",
      "ー5",
      "49.6",
      "30000.4",
      "1\u0007",
      "",
    ]) {
      await act(async () => {
        holdInput.value = bad;
        callHandler(holdInput, "onChange", { target: holdInput });
        callHandler(holdInput, "onKeyDown", makeKeyEvent(holdInput, { key: "Enter" }));
      });
      expect(holdInput.getAttribute("aria-invalid"), `holdInput=${bad}`).toBe("true");
      const fb = harness.container.findByTestId("speed-ramp-tool-feedback");
      expect(fb?.getAttribute("role"), `role for ${bad}`).toBe("alert");
      expect(fb?.getAttribute("aria-live"), `live for ${bad}`).toBe("assertive");
    }

    // Escape で直前有効値へ復帰 & aria-invalid 解除 & 後続 blur 誤確定抑止
    await act(async () => {
      callHandler(holdInput, "onKeyDown", makeKeyEvent(holdInput, { key: "Escape" }));
      callHandler(holdInput, "onBlur", { target: holdInput, currentTarget: holdInput });
    });
    expect(holdInput.value).toBe("1000");
    expect(holdInput.getAttribute("aria-invalid")).toBeNull();

    // 速度倍率の丸め前範囲判定（0.049 / 16.004 は拒否）
    for (const badSpeed of ["0.049", "16.004", "1e309", "ー2", "2.5xyz"]) {
      await act(async () => {
        callHandler(speedInput, "onFocus", {});
        speedInput.value = badSpeed;
        callHandler(speedInput, "onChange", { target: speedInput });
        callHandler(speedInput, "onKeyDown", makeKeyEvent(speedInput, { key: "Enter" }));
      });
      expect(speedInput.getAttribute("aria-invalid"), `speed=${badSpeed}`).toBe("true");
      expect(onChange).toHaveBeenCalledTimes(0);
    }

    // 無効ドラフト中に再フォーカスしても下書きが保持され、パネル Escape で有効値復帰＋aria-invalid 解除
    await act(async () => {
      callHandler(speedInput, "onFocus", {});
    });
    expect(speedInput.value).toBe("2.5xyz");
    const panelEl = must(harness.container.findByTestId("speed-ramp-panel"), "panel");
    const panelEsc = makeKeyEvent(panelEl, { key: "Escape" });
    await act(async () => {
      callHandler(panelEl, "onKeyDown", panelEsc);
    });
    expect(panelEsc.preventDefault).toHaveBeenCalledTimes(1);
    expect(speedInput.getAttribute("aria-invalid")).toBeNull();
    expect(speedInput.value).toBe(String(cfg.points[0]?.speed));

    // Delete / Backspace の repeat: true 長押しでは速度点を削除しない
    const speedPointNode = must(
      harness.container
        .querySelectorAll("circle")
        .find((c) => c.getAttribute("data-speed-point-id") === cfg.points[0]?.id),
      "speed point circle",
    );
    await act(async () => {
      callHandler(
        speedPointNode,
        "onKeyDown",
        makeKeyEvent(speedPointNode, { key: "Delete", repeat: true }),
      );
      callHandler(
        speedPointNode,
        "onKeyDown",
        makeKeyEvent(speedPointNode, { key: "Backspace", repeat: true }),
      );
    });
    expect(onChange).toHaveBeenCalledTimes(0);

    // 全角数字・全角小数点は正規化して 1 回だけ確定（IME/repeat は無視）
    await act(async () => {
      speedInput.value = "２．５";
      callHandler(speedInput, "onChange", { target: speedInput });
      callHandler(
        speedInput,
        "onKeyDown",
        makeKeyEvent(speedInput, { key: "Enter", keyCode: 229 }),
      );
      callHandler(
        speedInput,
        "onKeyDown",
        makeKeyEvent(speedInput, { key: "Enter", repeat: true }),
      );
    });
    expect(onChange).toHaveBeenCalledTimes(0);
    await act(async () => {
      callHandler(speedInput, "onKeyDown", makeKeyEvent(speedInput, { key: "Enter" }));
      callHandler(speedInput, "onBlur", { target: speedInput, currentTarget: speedInput });
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]?.[0].points[0]?.speed).toBe(2.5);

    // disabled 遷移時はドラフトと aria-invalid が解除される
    await act(async () => {
      callHandler(holdInput, "onFocus", {});
      holdInput.value = "bad";
      callHandler(holdInput, "onChange", { target: holdInput });
      callHandler(holdInput, "onKeyDown", makeKeyEvent(holdInput, { key: "Enter" }));
    });
    expect(holdInput.getAttribute("aria-invalid")).toBe("true");
    await harness.render(
      createElement(SpeedRampPanel, {
        clipId: "clip_s1",
        sourceDurationMs: 5000,
        playheadOffsetMs: 1000,
        config: cfg,
        disabled: true,
        onChange,
      }),
    );
    const holdDisabled = harness.container.findByTestId("speed-ramp-freeze-hold-input");
    expect(holdDisabled?.getAttribute("aria-invalid")).toBeNull();
    expect(holdDisabled?.value).toBe("1000");
  });

  it("S2: SpeedRampPanel のテキスト/JSON境界・0件取込下書き保持・クリップボード・URL遅延解放/回収・連打保護・clipId切替リセット", async () => {
    vi.useFakeTimers();
    const cfg = applySpeedRampPreset("hero-slow-drop", 4000);
    const onChange = vi.fn();

    let resolveClip: (() => void) | null = null;
    const writeText = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolveClip = res;
        }),
    );
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    let urlSeq = 0;
    const createObjectURL = vi.fn(() => {
      const u = `blob:test-${++urlSeq}`;
      createdUrls.push(u);
      return u;
    });
    const revokeObjectURL = vi.fn((u: string) => {
      revokedUrls.push(u);
    });
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    harness.doc.onCreateElement = (el) => {
      if (el.tagName === "A") el.clickHook = () => {};
    };

    await harness.render(
      createElement(SpeedRampPanel, {
        clipId: "clip_a",
        sourceDurationMs: 4000,
        playheadOffsetMs: 500,
        config: cfg,
        onChange,
      }),
    );

    // 独自見本名・メモ: 制御文字 & 文字数超過は無言切り詰めせず下書き保持 + aria-invalid + role="alert"
    await act(async () => {
      callHandler(
        must(harness.container.findByTestId("speed-ramp-presets-drawer-toggle"), "presets toggle"),
        "onClick",
        {},
      );
    });
    const nameInput = must(harness.container.findByTestId("speed-ramp-preset-name-input"), "name");
    const memoInput = must(harness.container.findByTestId("speed-ramp-preset-memo-input"), "memo");
    const saveBtn = must(harness.container.findByTestId("speed-ramp-preset-save-btn"), "save");

    await act(async () => {
      nameInput.value = "NG\u0007名";
      callHandler(nameInput, "onChange", { target: nameInput });
    });
    await act(async () => {
      callHandler(saveBtn, "onClick", {});
    });
    expect(nameInput.getAttribute("aria-invalid")).toBe("true");
    expect(nameInput.value).toBe("NG\u0007名");
    expect(harness.container.findByTestId("speed-ramp-tool-feedback")?.getAttribute("role")).toBe(
      "alert",
    );

    await act(async () => {
      nameInput.value = "あ".repeat(MAX_SPEED_RAMP_NAME_LENGTH + 1);
      callHandler(nameInput, "onChange", { target: nameInput });
    });
    await act(async () => {
      callHandler(saveBtn, "onClick", {});
    });
    expect(nameInput.getAttribute("aria-invalid")).toBe("true");
    expect(nameInput.value.length).toBe(MAX_SPEED_RAMP_NAME_LENGTH + 1);

    await act(async () => {
      nameInput.value = "正常見本";
      callHandler(nameInput, "onChange", { target: nameInput });
      memoInput.value = "x".repeat(MAX_SPEED_RAMP_MEMO_LENGTH + 1);
      callHandler(memoInput, "onChange", { target: memoInput });
    });
    await act(async () => {
      callHandler(saveBtn, "onClick", {});
    });
    expect(memoInput.getAttribute("aria-invalid")).toBe("true");

    // 正常保存
    await act(async () => {
      memoInput.value = "検証用メモ";
      callHandler(memoInput, "onChange", { target: memoInput });
    });
    await act(async () => {
      callHandler(saveBtn, "onClick", {});
    });
    expect(harness.container.findByTestId("speed-ramp-tool-feedback")?.getAttribute("role")).toBe(
      "status",
    );

    // 共有ドロワー: 整形済み正規 JSON 誤警告ゼロ + 各種危険入力拒否 + 0件下書き保持
    await act(async () => {
      callHandler(
        must(harness.container.findByTestId("speed-ramp-share-drawer-toggle"), "share toggle"),
        "onClick",
        {},
      );
    });
    const shareArea = must(
      harness.container.findByTestId("speed-ramp-share-textarea"),
      "shareArea",
    );
    const importBtn = must(harness.container.findByTestId("speed-ramp-import-json"), "importBtn");

    const over1MiBJson = `{"schema":"${SPEED_RAMP_PACK_SCHEMA}","presets":[],"pad":"${"a".repeat(1_048_576)}"}`;
    const manyNodesJson = `{"schema":"${SPEED_RAMP_PACK_SCHEMA}","presets":[${Array.from({ length: 10_005 }, () => "0").join(",")}]}`;
    const badJsonCases: Array<{ readonly raw: string; readonly expected?: string }> = [
      { raw: buildDeepJson(30), expected: "24 階層" },
      { raw: manyNodesJson, expected: "10,000 件" },
      {
        raw: `{"schema":"${SPEED_RAMP_PACK_SCHEMA}","presets":[{"name":"a\\nb","sourceDurationMs":4000,"config":{"points":[],"freezes":[]}}]}`,
      },
      { raw: `{"__proto__":{"polluted":true},"schema":"${SPEED_RAMP_PACK_SCHEMA}","presets":[]}` },
      {
        raw: `{"schema":"${SPEED_RAMP_PACK_SCHEMA}","presets":[{"a\\u0007":1,"name":"ok"}]}`,
        expected: "キー名",
      },
      {
        raw: `{"schema":"${SPEED_RAMP_PACK_SCHEMA}","presets":[{"name":"bad","config":{"points":[{"sourceTimeMs":1e309,"speed":2}]}}]}`,
        expected: "非有限",
      },
      {
        raw: `{"schema":"${SPEED_RAMP_PACK_SCHEMA}","presets":[{"name":"bad\u0007","sourceDurationMs":4000,"config":{"points":[],"freezes":[]}}]}`,
      },
      { raw: over1MiBJson, expected: "1 MiB" },
    ];
    for (const { raw, expected } of badJsonCases) {
      await act(async () => {
        shareArea.value = raw;
        callHandler(shareArea, "onChange", { target: shareArea });
      });
      await act(async () => {
        callHandler(importBtn, "onClick", {});
      });
      expect(shareArea.getAttribute("aria-invalid"), `bad len=${raw.length}`).toBe("true");
      const fb = harness.container.findByTestId("speed-ramp-tool-feedback");
      expect(fb?.getAttribute("role")).toBe("alert");
      if (expected) {
        expect(fb?.textContent).toContain(expected);
      }
    }

    // 検索欄の制御文字拒否 + aria-invalid（見本ドロワーへ切り替えて検証）
    await act(async () => {
      callHandler(
        must(harness.container.findByTestId("speed-ramp-presets-drawer-toggle"), "reopenPresets"),
        "onClick",
        {},
      );
    });
    const searchInput = must(harness.container.findByTestId("speed-ramp-preset-search"), "search");
    await act(async () => {
      searchInput.value = "a\u0007b";
      callHandler(searchInput, "onChange", { target: searchInput });
    });
    expect(searchInput.getAttribute("aria-invalid")).toBe("true");
    await act(async () => {
      searchInput.value = "";
      callHandler(searchInput, "onChange", { target: searchInput });
    });
    expect(searchInput.getAttribute("aria-invalid")).toBeNull();
    // 共有ドロワーへ戻す（再マウントされるため参照を再取得）
    await act(async () => {
      callHandler(
        must(harness.container.findByTestId("speed-ramp-share-drawer-toggle"), "reopenShare"),
        "onClick",
        {},
      );
    });
    const shareArea2 = must(
      harness.container.findByTestId("speed-ramp-share-textarea"),
      "shareArea2",
    );
    const importBtn2 = must(harness.container.findByTestId("speed-ramp-import-json"), "importBtn2");

    // 0件取込（空配列 & 全件スキップ）→ 下書き保持 + role="alert"
    const emptyPack = JSON.stringify({ schema: SPEED_RAMP_PACK_SCHEMA, presets: [] }, null, 2);
    await act(async () => {
      shareArea2.value = emptyPack;
      callHandler(shareArea2, "onChange", { target: shareArea2 });
    });
    await act(async () => {
      callHandler(importBtn2, "onClick", {});
    });
    expect(shareArea2.value).toBe(emptyPack);
    expect(harness.container.findByTestId("speed-ramp-tool-feedback")?.getAttribute("role")).toBe(
      "alert",
    );

    // 整形済み正規 JSON 取込は誤警告ゼロ
    const validFormatted = JSON.stringify(
      {
        schema: SPEED_RAMP_PACK_SCHEMA,
        presets: [
          {
            name: "整形取込見本",
            memo: "改行整形済み",
            favorite: false,
            sourceDurationMs: 4000,
            config: cfg,
          },
        ],
      },
      null,
      2,
    );
    await act(async () => {
      shareArea2.value = validFormatted;
      callHandler(shareArea2, "onChange", { target: shareArea2 });
    });
    await act(async () => {
      callHandler(importBtn2, "onClick", {});
    });
    expect(shareArea2.getAttribute("aria-invalid")).toBeNull();
    expect(harness.container.findByTestId("speed-ramp-tool-feedback")?.getAttribute("role")).toBe(
      "status",
    );

    // ダウンロード遅延解放 & アンマウント回収
    const dlBtn = must(harness.container.findByTestId("speed-ramp-share-download"), "dlBtn");
    await act(async () => {
      callHandler(
        must(harness.container.findByTestId("speed-ramp-export-md"), "exportMd"),
        "onClick",
        {},
      );
    });
    await Promise.resolve();
    await act(async () => {
      callHandler(dlBtn, "onClick", {});
    });
    await Promise.resolve();
    expect(createdUrls).toHaveLength(1);
    expect(revokedUrls).toHaveLength(0);
    await act(async () => {
      vi.advanceTimersByTime(1600);
    });
    expect(revokedUrls).toEqual(["blob:test-1"]);

    // クリップボード非同期中に clipId 切替 → 古い応答破棄 & 新クリップ複製が永久ロックしない
    const copyBtn = must(harness.container.findByTestId("speed-ramp-share-copy"), "shareCopy");
    let pendingCopy!: Promise<void>;
    await act(async () => {
      pendingCopy = callHandler(copyBtn, "onClick", {}) as Promise<void>;
    });
    await harness.render(
      createElement(SpeedRampPanel, {
        clipId: "clip_b",
        sourceDurationMs: 6000,
        playheadOffsetMs: 0,
        config: cfg,
        onChange,
      }),
    );
    await act(async () => {
      resolveClip?.();
      await pendingCopy;
    });
    expect(harness.container.findByTestId("speed-ramp-tool-feedback")).toBeNull();
    expect(harness.container.findByTestId("speed-ramp-share-textarea")?.value).toBe("");

    // 新クリップで即コピー可能（永久ロックしていない）
    writeText.mockResolvedValueOnce(undefined);
    await act(async () => {
      callHandler(
        must(harness.container.findByTestId("speed-ramp-export-md"), "exportMdB"),
        "onClick",
        {},
      );
    });
    await Promise.resolve();
    await act(async () => {
      await callHandler(
        must(harness.container.findByTestId("speed-ramp-share-copy"), "shareCopyB"),
        "onClick",
        {},
      );
    });
    expect(harness.container.findByTestId("speed-ramp-tool-feedback")?.getAttribute("role")).toBe(
      "status",
    );

    // クリップボード非対応 & anchor.click 例外時は即時解放と role="alert"
    vi.stubGlobal("navigator", { clipboard: undefined });
    await act(async () => {
      await callHandler(
        must(harness.container.findByTestId("speed-ramp-share-copy"), "shareCopyNoApi"),
        "onClick",
        {},
      );
    });
    expect(harness.container.findByTestId("speed-ramp-tool-feedback")?.getAttribute("role")).toBe(
      "alert",
    );
    harness.doc.onCreateElement = (el) => {
      if (el.tagName === "A") {
        el.clickHook = () => {
          throw new Error("download blocked");
        };
      }
    };
    await act(async () => {
      callHandler(
        must(harness.container.findByTestId("speed-ramp-share-download"), "dlFail"),
        "onClick",
        {},
      );
    });
    await Promise.resolve();
    expect(revokedUrls).toContain("blob:test-2");
    expect(harness.container.findByTestId("speed-ramp-tool-feedback")?.getAttribute("role")).toBe(
      "alert",
    );

    // 正常ダウンロード予約中にアンマウント → 残り URL を全回収
    harness.doc.onCreateElement = (el) => {
      if (el.tagName === "A") el.clickHook = () => {};
    };
    await act(async () => {
      callHandler(
        must(harness.container.findByTestId("speed-ramp-share-download"), "dlPending"),
        "onClick",
        {},
      );
    });
    await Promise.resolve();
    expect(revokedUrls).not.toContain("blob:test-3");

    // クリップ切替後の初回編集が親 onChange へ届き、activeDrawer・検索条件は維持される
    onChange.mockClear();
    await act(async () => {
      callHandler(
        must(harness.container.findByTestId("speed-ramp-reverse-toggle"), "revToggle"),
        "onClick",
        {},
      );
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(harness.container.findByTestId("speed-ramp-share-drawer")).not.toBeNull();

    // 同期連打ロック & 例外可視化（同一ティック 2 連打は 1 回のみ実行）
    const throwingOnChange = vi.fn(() => {
      throw new Error("boom");
    });
    await harness.render(
      createElement(SpeedRampPanel, {
        clipId: "clip_b",
        sourceDurationMs: 6000,
        playheadOffsetMs: 0,
        config: cfg,
        onChange: throwingOnChange,
      }),
    );
    const revBtn = must(harness.container.findByTestId("speed-ramp-reverse-toggle"), "revBtn");
    await act(async () => {
      callHandler(revBtn, "onClick", {});
      callHandler(revBtn, "onClick", {});
    });
    expect(throwingOnChange).toHaveBeenCalledTimes(1);
    expect(harness.container.findByTestId("speed-ramp-tool-feedback")?.getAttribute("role")).toBe(
      "alert",
    );

    // 連続ダウンロード中にアンマウント → 残り URL を全回収
    await harness.unmount();
    expect(revokedUrls).toContain("blob:test-3");

    // 二重マウントの useId 一意性 & window keydown リスナーゼロ検査
    const src = readFileSync(
      resolve(process.cwd(), "src/features/timeline/SpeedRampPanel.tsx"),
      "utf8",
    );
    expect(src).not.toContain('window.addEventListener("keydown"');
    const dualHtml = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(SpeedRampPanel, {
          clipId: "same-id",
          sourceDurationMs: 4000,
          playheadOffsetMs: 0,
          config: cfg,
          onChange: () => {},
        }),
        createElement(SpeedRampPanel, {
          clipId: "same-id",
          sourceDurationMs: 4000,
          playheadOffsetMs: 0,
          config: cfg,
          onChange: () => {},
        }),
      ),
    );
    const ids = [...dualHtml.matchAll(/(?:^|\s)id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThanOrEqual(4);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("S3: AudioSpatialPitchPanel の maxLength廃止・JSON非再帰検査・0件保持・非同期世代+解除・suppressedKey解消・初回Undo保持・Escape可視制御", async () => {
    const chainA: FairlightAudioChain = createDefaultFairlightChain();
    const chainB: FairlightAudioChain = applyBackendReverbPresetToChain(
      createDefaultFairlightChain(),
      "hall",
    );
    let currentChain = chainA;
    const emitted: Array<{ chain: FairlightAudioChain; immediate?: boolean }> = [];
    const onChangeChain = (next: FairlightAudioChain, opts?: { immediate?: boolean }) => {
      currentChain = next;
      emitted.push({ chain: next, immediate: opts?.immediate });
    };

    let resolveCopyA: (() => void) | null = null;
    const writeText = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolveCopyA = res;
        }),
    );
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    await harness.render(
      createElement(AudioSpatialPitchPanel, {
        chain: chainA,
        durationMs: 10_000,
        trackScopeKey: "track-a",
        defaultOpen: true,
        defaultExchangeOpen: true,
        onChangeChain,
      }),
    );

    // maxLength 廃止確認
    const nameInput = must(harness.container.findByTestId("spatial-preset-name-input"), "name");
    const noteInput = must(harness.container.findByTestId("spatial-preset-note-input"), "note");
    expect(nameInput.getAttribute("maxlength")).toBeNull();
    expect(noteInput.getAttribute("maxlength")).toBeNull();

    // 制御文字・文字数超過・空欄で無言切り詰めなし + aria-invalid + role="alert" + aria-live="assertive"
    const saveBtn = must(harness.container.findByTestId("spatial-preset-save-btn"), "save");
    await act(async () => {
      nameInput.value = "a".repeat(AUDIO_SPATIAL_PRESET_NAME_MAX + 1);
      callHandler(nameInput, "onChange", { target: nameInput });
    });
    await act(async () => {
      callHandler(saveBtn, "onClick", {});
    });
    expect(nameInput.getAttribute("aria-invalid")).toBe("true");
    expect(nameInput.value.length).toBe(AUDIO_SPATIAL_PRESET_NAME_MAX + 1);
    const presetFb = must(harness.container.findByTestId("spatial-preset-feedback"), "presetFb");
    expect(presetFb.getAttribute("role")).toBe("alert");
    expect(presetFb.getAttribute("aria-live")).toBe("assertive");

    // 正常保存 & JSON 書き出し
    await act(async () => {
      nameInput.value = "正常空間プリセット";
      callHandler(nameInput, "onChange", { target: nameInput });
      noteInput.value = "テスト用メモ";
      callHandler(noteInput, "onChange", { target: noteInput });
    });
    await act(async () => {
      callHandler(saveBtn, "onClick", {});
    });
    await act(async () => {
      callHandler(
        must(harness.container.findByTestId("spatial-export-json-btn"), "exportJson"),
        "onClick",
        {},
      );
    });

    // 整形済み正規 JSON 誤警告ゼロ + 危険入力拒否 + 全件スキップ 0件下書き保持
    const importArea = must(
      harness.container.findByTestId("spatial-import-json-textarea"),
      "importArea",
    );
    const importBtn = must(harness.container.findByTestId("spatial-import-json-btn"), "importBtn");
    const over1MiBSpatial = `{"schema":"${AUDIO_SPATIAL_PRESET_PACK_SCHEMA}","presets":[],"pad":"${"a".repeat(1_048_576)}"}`;
    const manyNodesSpatial = `{"presets":[${Array.from({ length: 10_005 }, () => "0").join(",")}]}`;
    for (const { raw, expected } of [
      { raw: buildDeepJson(30), expected: "24 階層" },
      { raw: manyNodesSpatial, expected: "10,000 件" },
      { raw: `{"__proto__":{"x":1},"presets":[]}` },
      { raw: `{"presets":[{"a\\u0007":1,"name":"ok"}]}`, expected: "キー名" },
      { raw: `{"presets":[{"name":"x\\ny","params":{"reverb":{"enabled":true}}}]}` },
      {
        raw: `{"presets":[{"name":"x","params":{"reverb":{"decaySec":1e309}}}]}`,
        expected: "非有限",
      },
      { raw: over1MiBSpatial, expected: "1 MiB" },
    ]) {
      await act(async () => {
        importArea.value = raw;
        callHandler(importArea, "onChange", { target: importArea });
      });
      await act(async () => {
        callHandler(importBtn, "onClick", {});
      });
      expect(importArea.getAttribute("aria-invalid")).toBe("true");
      const fb = harness.container.findByTestId("spatial-exchange-feedback");
      expect(fb?.getAttribute("role")).toBe("alert");
      if (expected) {
        expect(fb?.textContent).toContain(expected);
      }
    }

    // 整形済み正規 JSON の新規取り込み成功（誤警告ゼロ）
    const validImportPack = JSON.stringify(
      {
        schema: AUDIO_SPATIAL_PRESET_PACK_SCHEMA,
        version: 1,
        presets: [
          {
            name: "整形新規プリセット",
            note: "整形済み",
            params: {
              reverb: {
                enabled: true,
                roomPreset: "small_room",
                roomSize: 0.4,
                decaySec: 1.2,
                preDelayMs: 12,
                damping: 0.5,
                wetMix: 0.3,
              },
            },
          },
        ],
      },
      null,
      2,
    );
    await act(async () => {
      importArea.value = validImportPack;
      callHandler(importArea, "onChange", { target: importArea });
    });
    await act(async () => {
      callHandler(importBtn, "onClick", {});
    });
    expect(importArea.getAttribute("aria-invalid")).toBeNull();
    expect(harness.container.findByTestId("spatial-exchange-feedback")?.getAttribute("role")).toBe(
      "status",
    );

    const dupPack = JSON.stringify(
      {
        schema: AUDIO_SPATIAL_PRESET_PACK_SCHEMA,
        version: 1,
        presets: [
          {
            name: "正常空間プリセット",
            note: "スキップ確認",
            params: {
              reverb: {
                enabled: true,
                roomPreset: "small_room",
                roomSize: 0.4,
                decaySec: 1.2,
                preDelayMs: 12,
                damping: 0.5,
                wetMix: 0.3,
              },
            },
          },
        ],
      },
      null,
      2,
    );
    await act(async () => {
      importArea.value = dupPack;
      callHandler(importArea, "onChange", { target: importArea });
    });
    await act(async () => {
      callHandler(importBtn, "onClick", {});
    });
    await Promise.resolve();
    expect(importArea.value).toBe(dupPack);
    expect(harness.container.findByTestId("spatial-exchange-feedback")?.getAttribute("role")).toBe(
      "alert",
    );

    // クリップボード複製中＋スライダードラッグ中に trackScopeKey を track-b へ切替
    let copyPromise!: Promise<void>;
    await act(async () => {
      copyPromise = callHandler(
        must(harness.container.findByTestId("spatial-copy-json-btn"), "copyJsonA"),
        "onClick",
        {},
      ) as Promise<void>;
    });
    const wetSliderA = must(harness.container.findByTestId("spatial-reverb-wet-slider"), "wetA");
    await act(async () => {
      callHandler(wetSliderA, "onPointerDown", makePointerEvent(wetSliderA, { pointerId: 10 }));
      callHandler(wetSliderA, "onChange", { target: { value: "70" } });
    });

    await harness.render(
      createElement(AudioSpatialPitchPanel, {
        chain: chainB,
        durationMs: 10_000,
        trackScopeKey: "track-b",
        defaultOpen: true,
        defaultExchangeOpen: true,
        onChangeChain,
      }),
    );

    // 旧トラックのコピー完了は破棄され、新トラックの複製ロックも解除されている
    await act(async () => {
      resolveCopyA?.();
      await copyPromise;
    });
    expect(harness.container.findByTestId("spatial-exchange-feedback")).toBeNull();
    writeText.mockResolvedValueOnce(undefined);
    await act(async () => {
      await callHandler(
        must(harness.container.findByTestId("spatial-copy-json-btn"), "copyJsonB"),
        "onClick",
        {},
      );
    });
    expect(harness.container.findByTestId("spatial-exchange-feedback")?.getAttribute("role")).toBe(
      "status",
    );

    // track-b 切替直後の同スライダー初回編集が suppressedKey で握り潰されず、Undo で chainB へ戻る
    emitted.length = 0;
    const wetSliderB = must(harness.container.findByTestId("spatial-reverb-wet-slider"), "wetB");
    await act(async () => {
      callHandler(wetSliderB, "onChange", { target: { value: "82" } });
    });
    expect(emitted).toHaveLength(1);
    expect(currentChain.spatial.reverb.wetMix).toBeCloseTo(0.82, 2);

    await harness.render(
      createElement(AudioSpatialPitchPanel, {
        chain: currentChain,
        durationMs: 10_000,
        trackScopeKey: "track-b",
        defaultOpen: true,
        defaultExchangeOpen: true,
        onChangeChain,
      }),
    );
    await act(async () => {
      callHandler(
        must(harness.container.findByTestId("spatial-undo-btn"), "undoBtn"),
        "onClick",
        {},
      );
    });
    await Promise.resolve();
    expect(currentChain.spatial.reverb.wetMix).toBeCloseTo(chainB.spatial.reverb.wetMix, 2);

    // Escape 可視制御: まず可視の presetFeedback/exchangeFeedback を消去し、
    // 再度 exchangeFeedback のみを作ってドロワーを閉じた状態では Escape を消費しないことを確認
    const rootDetails = must(
      harness.container.findByTestId("audio-spatial-pitch-panel"),
      "rootDetails",
    );
    const exchangeToggle = must(
      harness.container.findByTestId("spatial-exchange-toggle"),
      "exchangeToggle",
    );
    const clearBothEsc = makeKeyEvent(rootDetails, { key: "Escape" });
    await act(async () => {
      callHandler(rootDetails, "onKeyDown", clearBothEsc);
    });
    expect(clearBothEsc.preventDefault).toHaveBeenCalledTimes(1);
    expect(harness.container.findByTestId("spatial-preset-feedback")).toBeNull();
    expect(harness.container.findByTestId("spatial-exchange-feedback")).toBeNull();

    // exchangeFeedback のみを再作成してドロワーを閉じる
    writeText.mockResolvedValueOnce(undefined);
    await act(async () => {
      await callHandler(
        must(harness.container.findByTestId("spatial-copy-json-btn"), "copyForHiddenTest"),
        "onClick",
        {},
      );
    });
    expect(harness.container.findByTestId("spatial-exchange-feedback")).not.toBeNull();
    await act(async () => {
      callHandler(exchangeToggle, "onClick", {});
    });
    const hiddenEsc = makeKeyEvent(rootDetails, { key: "Escape" });
    await act(async () => {
      callHandler(rootDetails, "onKeyDown", hiddenEsc);
    });
    expect(hiddenEsc.preventDefault).not.toHaveBeenCalled();
    expect(hiddenEsc.stopPropagation).not.toHaveBeenCalled();

    // ドロワーを再展開すると通知が残っており、<select> 外で Escape すると消去する
    await act(async () => {
      callHandler(exchangeToggle, "onClick", {});
    });
    expect(harness.container.findByTestId("spatial-exchange-feedback")).not.toBeNull();
    // <select> フォーカス中の Escape は保護される
    const policySelect = must(
      harness.container.findByTestId("spatial-import-policy-select"),
      "policySelect",
    );
    const selectEsc = makeKeyEvent(policySelect, { key: "Escape" });
    await act(async () => {
      callHandler(rootDetails, "onKeyDown", selectEsc);
    });
    expect(selectEsc.preventDefault).not.toHaveBeenCalled();

    const escEvent = makeKeyEvent(rootDetails, { key: "Escape" });
    await act(async () => {
      callHandler(rootDetails, "onKeyDown", escEvent);
    });
    expect(escEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(harness.container.findByTestId("spatial-exchange-feedback")).toBeNull();

    // 同一ティック連打ロック（reverb / echo / pitch ボタン）& 同期例外 role="alert"
    const revToggle = must(harness.container.findByTestId("spatial-reverb-toggle"), "revToggle");
    const echoToggle = must(harness.container.findByTestId("spatial-echo-toggle"), "echoToggle");
    const pitchChip = must(harness.container.findByTestId("spatial-pitch-chip-plus7"), "pitchChip");
    const sameTickSpy = vi.fn();
    await harness.render(
      createElement(AudioSpatialPitchPanel, {
        chain: chainB,
        durationMs: 10_000,
        trackScopeKey: "track-b",
        defaultOpen: true,
        defaultExchangeOpen: true,
        onChangeChain: sameTickSpy,
      }),
    );
    await act(async () => {
      callHandler(revToggle, "onClick", {});
      callHandler(revToggle, "onClick", {});
      callHandler(echoToggle, "onClick", {});
      callHandler(echoToggle, "onClick", {});
      callHandler(pitchChip, "onClick", {});
      callHandler(pitchChip, "onClick", {});
    });
    expect(sameTickSpy).toHaveBeenCalledTimes(3);

    // 同期例外を role="alert" で可視化
    await harness.render(
      createElement(AudioSpatialPitchPanel, {
        chain: chainB,
        durationMs: 10_000,
        trackScopeKey: "track-b",
        defaultOpen: true,
        defaultExchangeOpen: true,
        onChangeChain: () => {
          throw new Error("boom");
        },
      }),
    );
    await act(async () => {
      callHandler(
        must(harness.container.findByTestId("spatial-reverb-toggle"), "revToggleErr"),
        "onClick",
        {},
      );
    });
    expect(harness.container.findByTestId("spatial-preset-feedback")?.getAttribute("role")).toBe(
      "alert",
    );

    // trackScopeKey 不変での外部 chain 変更は未解決エラー/下書きを消さない
    const nameInputErr = must(
      harness.container.findByTestId("spatial-preset-name-input"),
      "nameErr",
    );
    await act(async () => {
      nameInputErr.value = "a\u0007";
      callHandler(nameInputErr, "onChange", { target: nameInputErr });
    });
    await act(async () => {
      callHandler(
        must(harness.container.findByTestId("spatial-preset-save-btn"), "saveErr"),
        "onClick",
        {},
      );
    });
    expect(nameInputErr.getAttribute("aria-invalid")).toBe("true");
    await harness.render(
      createElement(AudioSpatialPitchPanel, {
        chain: applyBackendReverbPresetToChain(createDefaultFairlightChain(), "plate"),
        durationMs: 10_000,
        trackScopeKey: "track-b",
        defaultOpen: true,
        defaultExchangeOpen: true,
        onChangeChain: () => {},
      }),
    );
    expect(nameInputErr.getAttribute("aria-invalid")).toBe("true");
    expect(nameInputErr.value).toBe("a\u0007");

    // disabled=true 時はパンプリセット/追加/削除ハンドラも完全遮断
    const disabledSpy = vi.fn();
    await harness.render(
      createElement(AudioSpatialPitchPanel, {
        chain: chainB,
        durationMs: 10_000,
        trackScopeKey: "track-b",
        disabled: true,
        defaultOpen: true,
        defaultExchangeOpen: true,
        onChangeChain: disabledSpy,
      }),
    );
    await act(async () => {
      callHandler(
        must(harness.container.findByTestId("spatial-pan-preset-l2r"), "pL2r"),
        "onClick",
        {},
      );
      callHandler(
        must(harness.container.findByTestId("spatial-pan-add-point"), "pAdd"),
        "onClick",
        {},
      );
    });
    expect(disabledSpy).toHaveBeenCalledTimes(0);

    // pan SVG NaN rect 拒否 (disabled 復帰)
    await harness.render(
      createElement(AudioSpatialPitchPanel, {
        chain: chainB,
        durationMs: 10_000,
        trackScopeKey: "track-b",
        defaultOpen: true,
        defaultExchangeOpen: true,
        onChangeChain,
      }),
    );
    const panSvg = must(harness.container.findByTestId("spatial-pan-svg"), "panSvg");
    panSvg.rect = { left: 0, top: 0, width: Number.NaN, height: 104, right: 0, bottom: 104 };
    const beforePan = emitted.length;
    await act(async () => {
      callHandler(
        panSvg,
        "onPointerDown",
        makePointerEvent(panSvg, { button: 0, clientX: 200, clientY: 50 }),
      );
    });
    expect(emitted.length).toBe(beforePan);

    // 二重マウント ID 一意性 & テーマ/レスポンシブ契約
    const dualHtml = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(AudioSpatialPitchPanel, {
          chain: applyBackendReverbPresetToChain(
            {
              ...chainB,
              panAutomation: {
                enabled: true,
                points: [
                  { timeMs: 0, value: -1, easing: "smooth" },
                  { timeMs: 5000, value: 1, easing: "smooth" },
                ],
              },
            },
            "hall",
          ),
          durationMs: 10_000,
          defaultOpen: true,
          defaultExchangeOpen: true,
          onChangeChain: () => {},
        }),
        createElement(AudioSpatialPitchPanel, {
          chain: chainA,
          durationMs: 10_000,
          defaultOpen: true,
          defaultExchangeOpen: true,
          onChangeChain: () => {},
        }),
      ),
    );
    const ids = [...dualHtml.matchAll(/(?:^|\s)id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThanOrEqual(2);
    expect(new Set(ids).size).toBe(ids.length);
    expect(dualHtml).toContain('fill="var(--meter-well-bg)"');
    expect(dualHtml).toContain("grid-cols-2 gap-1 border-0 p-0 sm:grid-cols-4");
    expect(dualHtml).toContain("flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1");
    expect(dualHtml).not.toContain(`maxLength="${AUDIO_SPATIAL_PRESET_NOTE_MAX}"`);
    expect(dualHtml).not.toMatch(/text-\[(?:[0-9]|8\.5|9\.5)px\]/);
  });
});
