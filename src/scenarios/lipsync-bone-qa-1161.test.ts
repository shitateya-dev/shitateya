import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  handleStudioPriorityShortcutKeyDown,
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import {
  BoneDeformArmCanvasSvg,
  BoneDeformEvalStudioModal,
} from "../features/photo/BoneDeformEvalStudioModal";
import {
  createDefaultBoneDeformProjectState,
  evaluateBoneDeformation,
} from "../features/photo/boneDeformEvalEngine";
import { BONE_EVAL_SHARE_SCHEMA } from "../features/photo/boneDeformEvalExport";
import {
  boneDeformEvalActions,
  getBoneDeformEvalState,
  resolveProjectBoneDeformEval,
} from "../features/photo/boneDeformEvalStore";
import { LipsyncEvalPanel } from "../features/storyboard/LipsyncEvalPanel";
import {
  LIPSYNC_EXPORT_SCHEMA,
  LIPSYNC_EXPORT_VERSION,
} from "../features/storyboard/lipsyncEvalExport";
import {
  getLipsyncEvalState,
  lipsyncEvalActions,
  subscribeLipsyncEval,
} from "../features/storyboard/lipsyncEvalStore";

// ---------------------------------------------------------------------------
// Minimal real DOM harness compatible with React 19 createRoot() (no .remove())
// ---------------------------------------------------------------------------

type AnyListener = (ev: Record<string, unknown>) => void;

class TestNode {
  nodeType: number;
  nodeName: string;
  parentNode: TestNode | null = null;
  childNodes: TestNode[] = [];
  ownerDocument: TestDocument | null;
  protected listeners = new Map<string, Array<{ fn: AnyListener; capture: boolean }>>();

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
  get parentElement(): TestElement | null {
    return this.parentNode instanceof TestElement ? this.parentNode : null;
  }

  appendChild<T extends TestNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends TestNode>(child: T, ref: TestNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    if (!ref) {
      this.childNodes.push(child);
      return child;
    }
    const idx = this.childNodes.indexOf(ref);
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

  contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.childNodes) {
      if (c.contains(target)) return true;
    }
    return false;
  }

  addEventListener(type: string, fn: AnyListener, opt?: boolean | AddEventListenerOptions): void {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type) ?? [];
    if (!list.some((item) => item.fn === fn && item.capture === capture)) {
      list.push({ fn, capture });
      this.listeners.set(type, list);
    }
  }

  removeEventListener(
    type: string,
    fn: AnyListener,
    opt?: boolean | AddEventListenerOptions,
  ): void {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }

  getListeners(type: string): Array<{ fn: AnyListener; capture: boolean }> {
    return [...(this.listeners.get(type) ?? [])];
  }

  dispatchEvent(raw: Record<string, unknown>): boolean {
    const type = String(raw.type);
    const target = (raw.target ?? this) as TestNode;
    const bubbles = Boolean(raw.bubbles);
    let defaultPrevented = false;
    let propagationStopped = false;
    let immediateStopped = false;
    const ev: Record<string, unknown> = {
      ...raw,
      type,
      target,
      currentTarget: target,
      get defaultPrevented() {
        return defaultPrevented;
      },
      preventDefault: () => {
        defaultPrevented = true;
      },
      stopPropagation: () => {
        propagationStopped = true;
      },
      stopImmediatePropagation: () => {
        immediateStopped = true;
        propagationStopped = true;
      },
    };
    const path: TestNode[] = [];
    let cur: TestNode | null = target;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    for (let i = path.length - 1; i >= 0; i -= 1) {
      if (propagationStopped || immediateStopped) break;
      ev.currentTarget = path[i];
      for (const entry of path[i].getListeners(type).filter((x) => x.capture)) {
        if (immediateStopped) break;
        entry.fn(ev);
      }
    }
    for (let i = 0; i < path.length; i += 1) {
      if (propagationStopped || immediateStopped) break;
      if (i > 0 && !bubbles) break;
      ev.currentTarget = path[i];
      for (const entry of path[i].getListeners(type).filter((x) => !x.capture)) {
        if (immediateStopped) break;
        entry.fn(ev);
      }
    }
    return !defaultPrevented;
  }
}

class TestText extends TestNode {
  data: string;
  constructor(text: string, doc: TestDocument) {
    super(3, "#text", doc);
    this.data = text;
  }
  get textContent(): string {
    return this.data;
  }
  set textContent(v: string) {
    this.data = v;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = v;
  }
}

class TestComment extends TestNode {
  data: string;
  constructor(text: string, doc: TestDocument) {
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
  disabled = false;
  isContentEditable = false;
  href = "";
  download = "";
  onClickThrow: Error | null = null;
  files: File[] | null = null;

  constructor(tag: string, doc: TestDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, ns === "http://www.w3.org/1999/xhtml" ? tag.toUpperCase() : tag, doc);
    this.tagName = ns === "http://www.w3.org/1999/xhtml" ? tag.toUpperCase() : tag;
    this.namespaceURI = ns;
  }

  get type(): string {
    return this.attrs.get("type") ?? "";
  }
  set type(v: string) {
    this.attrs.set("type", v);
  }
  get className(): string {
    return this.attrs.get("class") ?? "";
  }
  set className(v: string) {
    this.attrs.set("class", v);
  }
  get options(): TestElement[] {
    return this.findAll((el) => el.tagName === "OPTION");
  }
  get textContent(): string {
    let out = "";
    for (const c of this.childNodes) {
      if (c instanceof TestText || c instanceof TestElement) out += c.textContent;
    }
    return out;
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v) this.appendChild(new TestText(v, this.ownerDocument as TestDocument));
  }
  setAttribute(name: string, val: string): void {
    this.attrs.set(name, String(val));
    if (name === "value") this.value = String(val);
    if (name === "disabled") this.disabled = true;
  }
  setAttributeNS(_ns: string | null, name: string, val: string): void {
    this.setAttribute(name, val);
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === "disabled") this.disabled = false;
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
    callReactHandler(this, "onBlur", { target: this, currentTarget: this });
  }
  click(): void {
    if (this.disabled) return;
    if (this.onClickThrow) throw this.onClickThrow;
    callReactHandler(this, "onClick", {
      target: this,
      currentTarget: this,
      button: 0,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
  }
  findAll(pred: (el: TestElement) => boolean, out: TestElement[] = []): TestElement[] {
    if (pred(this)) out.push(this);
    for (const c of this.childNodes) {
      if (c instanceof TestElement) c.findAll(pred, out);
    }
    return out;
  }
  byTestId(id: string): TestElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
}

class TestDocument extends TestNode {
  defaultView: unknown = null;
  documentElement: TestElement;
  head: TestElement;
  body: TestElement;
  activeElement: TestElement | null = null;
  visibilityState = "visible";

  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new TestElement("html", this);
    this.head = new TestElement("head", this);
    this.body = new TestElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
  }
  createElement(tag: string): TestElement {
    return new TestElement(tag, this);
  }
  createElementNS(ns: string, tag: string): TestElement {
    return new TestElement(tag, this, ns);
  }
  createTextNode(text: string): TestText {
    return new TestText(text, this);
  }
  createComment(text: string): TestComment {
    return new TestComment(text, this);
  }
}

function getReactProps(el: TestElement): Record<string, unknown> | null {
  const rec = el as unknown as Record<string, unknown>;
  for (const k of Object.keys(rec)) {
    if (k.startsWith("__reactProps$")) {
      return rec[k] as Record<string, unknown>;
    }
  }
  return null;
}

function callReactHandler(el: TestElement, name: string, event: Record<string, unknown>): void {
  const props = getReactProps(el);
  const fn = props?.[name];
  if (typeof fn === "function") {
    (fn as (ev: Record<string, unknown>) => void)({
      preventDefault: () => {},
      stopPropagation: () => {},
      currentTarget: el,
      target: el,
      ...event,
    });
  }
}

class TestWindow {
  document: TestDocument;
  HTMLIFrameElement = class HTMLIFrameElement {};
  HTMLElement = TestElement;
  Element = TestElement;
  Node = TestNode;
  event: Record<string, unknown> | undefined = undefined;
  private listeners = new Map<string, Array<{ fn: AnyListener; capture: boolean }>>();

  constructor(doc: TestDocument) {
    this.document = doc;
    doc.defaultView = this;
  }
  addEventListener(type: string, fn: AnyListener, opt?: boolean | AddEventListenerOptions): void {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type) ?? [];
    if (!list.some((item) => item.fn === fn && item.capture === capture)) {
      list.push({ fn, capture });
      this.listeners.set(type, list);
    }
  }
  removeEventListener(
    type: string,
    fn: AnyListener,
    opt?: boolean | AddEventListenerOptions,
  ): void {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(raw: Record<string, unknown>): boolean {
    const type = String(raw.type);
    let stopped = false;
    let prevented = false;
    const ev: Record<string, unknown> = {
      ...raw,
      type,
      target: raw.target ?? this.document.activeElement ?? this.document.body,
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {
        stopped = true;
      },
      stopImmediatePropagation: () => {
        stopped = true;
      },
    };
    const prevEvent = this.event;
    this.event = ev;
    try {
      const list = [...(this.listeners.get(type) ?? [])];
      for (const entry of list.filter((x) => x.capture)) {
        if (stopped) break;
        entry.fn(ev);
      }
      if (!stopped) {
        for (const entry of list.filter((x) => !x.capture)) {
          if (stopped) break;
          entry.fn(ev);
        }
      }
    } finally {
      this.event = prevEvent;
    }
    return !prevented;
  }
  getComputedStyle(): Record<string, string> {
    return {};
  }
  setTimeout(fn: () => void, ms?: number): ReturnType<typeof setTimeout> {
    return setTimeout(fn, ms);
  }
  clearTimeout(id: ReturnType<typeof setTimeout>): void {
    clearTimeout(id);
  }
  setInterval(fn: () => void, ms?: number): ReturnType<typeof setInterval> {
    return setInterval(fn, ms);
  }
  clearInterval(id: ReturnType<typeof setInterval>): void {
    clearInterval(id);
  }
}

interface FakeFileReaderInstance {
  result: string | ArrayBuffer | null;
  onload: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onabort: ((ev: unknown) => void) | null;
  aborted: boolean;
  readAsText(file: File, encoding?: string): void;
  abort(): void;
}

let createdReaders: FakeFileReaderInstance[] = [];

class FakeFileReader implements FakeFileReaderInstance {
  result: string | ArrayBuffer | null = null;
  onload: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onabort: ((ev: unknown) => void) | null = null;
  aborted = false;
  constructor() {
    createdReaders.push(this);
  }
  readAsText(_file: File, _encoding?: string): void {
    // Controlled manually by tests
  }
  abort(): void {
    this.aborted = true;
    // Note: in real browsers abort() fires onabort asynchronously; tests trigger it explicitly too
  }
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

interface MountedHarness {
  doc: TestDocument;
  win: TestWindow;
  container: TestElement;
  root: Root;
  rerender: (node: React.ReactElement) => void;
  unmount: () => void;
}

function mount(node: React.ReactElement): MountedHarness {
  const doc = new TestDocument();
  const win = new TestWindow(doc);
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", win);
  vi.stubGlobal("HTMLElement", TestElement);
  vi.stubGlobal("Element", TestElement);
  vi.stubGlobal("Node", TestNode);
  vi.stubGlobal("ShadowRoot", class ShadowRoot {});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  const root = createRoot(container as unknown as HTMLElement);
  act(() => {
    root.render(node);
  });

  return {
    doc,
    win,
    container,
    root,
    rerender(next) {
      act(() => {
        root.render(next);
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
    },
  };
}

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setInputValue(el: TestElement | null, val: string): void {
  if (!el) return;
  el.value = val;
  callReactHandler(el, "onChange", { target: el, currentTarget: el });
}

function makeFakeFile(name: string, size: number, type: string): File {
  return { name, size, type } as unknown as File;
}

describe("Issue #1161: 口パク評価画面・ボーン変形評価画面 QA シナリオ", () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
  let consoleErrors: string[];
  let activeHarnesses: MountedHarness[];

  beforeEach(() => {
    consoleErrors = [];
    createdReaders = [];
    activeHarnesses = [];
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation((...args) => {
      consoleErrors.push(args.map((a) => String(a)).join(" "));
    });
    vi.stubGlobal("localStorage", createMemoryStorage());
    vi.stubGlobal("FileReader", FakeFileReader);
    lipsyncEvalActions.resetStore();
    boneDeformEvalActions.resetAllForTest(true);
  });

  afterEach(() => {
    for (const h of activeHarnesses) {
      h.unmount();
    }
    activeHarnesses = [];
    consoleErrorSpy.mockRestore();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    expect(
      consoleErrors,
      `Unexpected console.error/act/key warnings: ${consoleErrors.join(" | ")}`,
    ).toEqual([]);
  });

  it("シナリオ 1: 端数/10px未満フォント・輝度ホバー・半透明表現・重複 React key がゼロであること", () => {
    const lipsyncSrc = readFileSync(
      resolve(process.cwd(), "src/features/storyboard/LipsyncEvalPanel.tsx"),
      "utf8",
    );
    const boneSrc = readFileSync(
      resolve(process.cwd(), "src/features/photo/BoneDeformEvalStudioModal.tsx"),
      "utf8",
    );

    for (const [name, src] of [
      ["LipsyncEvalPanel.tsx", lipsyncSrc],
      ["BoneDeformEvalStudioModal.tsx", boneSrc],
    ] as const) {
      expect(src, `${name} must not have fractional px fonts`).not.toMatch(/text-\[\d+\.\d+px\]/);
      expect(src, `${name} must not have <10px fonts`).not.toMatch(/text-\[[0-9](?:\.\d+)?px\]/);
      expect(src, `${name} must not use brightness hover`).not.toMatch(/brightness-/);
      expect(src, `${name} must not use opacity-55 or opacity-75`).not.toMatch(
        /opacity-(?:55|75)\b/,
      );
      expect(src, `${name} must not use raw window keydown listener`).not.toMatch(
        /window\.addEventListener\(\s*["']keydown["']/,
      );
    }

    // LipsyncEvalPanel responsive classes
    expect(lipsyncSrc).toContain(
      "grid-cols-1 gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2 sm:grid-cols-2 lg:grid-cols-4",
    );
    expect(lipsyncSrc).toContain("overflow-x-auto");

    // Duplicate meshRings & duplicate defects must NOT trigger React duplicate key warnings
    const baseState = createDefaultBoneDeformProjectState();
    const costume = baseState.costumeCatalog.standard_jacket;
    const geom = evaluateBoneDeformation("parent_child", costume, {
      shoulderDeg: -48,
      elbowDeg: -108,
      wristDeg: -24,
    });
    const dupRing = geom.meshRings[0];
    const dupDefect = geom.defects[0];
    expect(dupDefect).toBeDefined();
    const stressGeom = {
      ...geom,
      meshRings: [dupRing, dupRing, dupRing],
      defects: [dupDefect, dupDefect],
    };
    const h = mount(
      createElement(BoneDeformArmCanvasSvg, {
        geometry: stressGeom,
        costume,
        baseTorsoContour: baseState.baseArtwork.baseTorsoContour,
        labelJa: "重複キー耐性確認",
        showBoneOverlay: true,
        showMeshGrid: true,
        showDefectOverlay: true,
      }),
    );
    activeHarnesses.push(h);
    expect(h.container.findAll((el) => el.tagName === "polyline")).toHaveLength(6); // 3 rings + 3 cols
  });

  it("シナリオ 2: LipsyncEvalPanel の無言失敗排除・コピー障害・1MB UTF-8境界・スライダー非有限ガード・レシピ下書き保持", async () => {
    const h = mount(createElement(LipsyncEvalPanel, {}));
    activeHarnesses.push(h);

    // 1) スライダー & スクラバーに空文字 / 空白 / NaN / Infinity を流しても 0 へ飛ばない
    act(() => {
      lipsyncEvalActions.setCurrentFrameIndex(42);
    });
    const scrubber = h.container.byTestId("lipsync-frame-scrubber");
    const silenceSlider = h.container.byTestId("lipsync-silence-gate-slider");
    expect(scrubber).not.toBeNull();
    expect(silenceSlider).not.toBeNull();
    const prevGate = getLipsyncEvalState().document.mouthParams.silenceGateThreshold;
    act(() => {
      for (const bad of ["", "   ", "NaN", "Infinity", "-Infinity"]) {
        if (scrubber) callReactHandler(scrubber, "onChange", { target: { value: bad } });
        if (silenceSlider) callReactHandler(silenceSlider, "onChange", { target: { value: bad } });
      }
    });
    expect(getLipsyncEvalState().currentFrameIndex).toBe(42);
    expect(getLipsyncEvalState().document.mouthParams.silenceGateThreshold).toBe(prevGate);

    // 2) レシピドロワー: 空白のみ保存は role="alert" で拒否・下書き保持 / 制御文字・U+2028/U+2029 は除去し警告通知
    act(() => {
      h.container.byTestId("lipsync-recipes-toggle-btn")?.click();
    });
    const nameInput = h.container.byTestId("lipsync-recipe-name-input");
    const noteInput = h.container.byTestId("lipsync-recipe-note-input");
    expect(nameInput && noteInput).toBeTruthy();
    act(() => {
      setInputValue(nameInput, "   ");
    });
    act(() => {
      h.container.byTestId("lipsync-recipe-save-btn")?.click();
    });
    const errFeedback = h.container.byTestId("lipsync-recipe-feedback");
    expect(errFeedback?.getAttribute("role")).toBe("alert");
    expect(nameInput?.value).toBe("   ");

    act(() => {
      setInputValue(nameInput, "朝\u2028会話\u0085");
      setInputValue(noteInput, "メモ\u2029テスト");
    });
    act(() => {
      h.container.byTestId("lipsync-recipe-save-btn")?.click();
    });
    const warnFeedback = h.container.byTestId("lipsync-recipe-feedback");
    expect(warnFeedback?.getAttribute("role")).toBe("alert");
    expect(warnFeedback?.textContent).toContain("制御文字・行区切りを除去しました");

    // 3) 共有ドロワー: コピー API 不在時に success を出さず role="alert"
    vi.stubGlobal("navigator", {});
    act(() => {
      h.container.byTestId("lipsync-share-toggle-btn")?.click();
    });
    act(() => {
      h.container.byTestId("lipsync-export-generate-btn")?.click();
    });
    await act(async () => {
      h.container.byTestId("lipsync-export-copy-btn")?.click();
      await Promise.resolve();
    });
    const shareNoApi = h.container.byTestId("lipsync-share-feedback");
    expect(shareNoApi?.getAttribute("role")).toBe("alert");
    expect(shareNoApi?.textContent).not.toContain("コピーしました");

    // 4) UTF-8 1 MB 境界（ちょうど許可 / +1 拒否 / マルチバイト拒否＆下書き保持）
    const shareArea = h.container.byTestId("lipsync-share-textarea");
    const overMultibyte = "あ".repeat(340_000); // 1,020,000 UTF-8 bytes
    expect(overMultibyte.length).toBeLessThan(1_000_000);
    act(() => {
      setInputValue(shareArea, overMultibyte);
    });
    act(() => {
      h.container.byTestId("lipsync-import-json-btn")?.click();
    });
    const overFeedback = h.container.byTestId("lipsync-share-feedback");
    expect(overFeedback?.getAttribute("role")).toBe("alert");
    expect(overFeedback?.textContent).toContain("1 MB");
    expect(shareArea?.value).toBe(overMultibyte);

    // ちょうど 1,000,000 バイト（サイズ上限で拒否されないこと：JSON構文エラーまで進む）
    const exact1Mb = " ".repeat(1_000_000);
    act(() => {
      setInputValue(shareArea, exact1Mb);
    });
    act(() => {
      h.container.byTestId("lipsync-import-json-btn")?.click();
    });
    expect(h.container.byTestId("lipsync-share-feedback")?.textContent).not.toContain("1 MB");

    // 1,000,001 バイトは拒否される
    act(() => {
      setInputValue(shareArea, `${exact1Mb} `);
    });
    act(() => {
      h.container.byTestId("lipsync-import-json-btn")?.click();
    });
    expect(h.container.byTestId("lipsync-share-feedback")?.textContent).toContain("1 MB");

    // 整形済み正規 JSON ラウンドトリップ（誤警告なし・success）＋ JSONエスケープ済み U+2028/U+2029/U+0085 除去・警告通知
    const prettyValidJson = JSON.stringify(
      {
        schema: LIPSYNC_EXPORT_SCHEMA,
        version: LIPSYNC_EXPORT_VERSION,
        recipes: [
          {
            name: "整形ラウンドトリップ",
            note: "正常なメモ",
            favorite: false,
            params: {
              silenceGateThreshold: 0.08,
              vowelSensitivity: 1.0,
              minHoldFrames: 2,
              minPauseFrames: 10,
              blinkCadenceFrames: 36,
              blinkSensitivity: 1.0,
            },
          },
        ],
      },
      null,
      2,
    );
    act(() => {
      setInputValue(shareArea, prettyValidJson);
    });
    act(() => {
      h.container.byTestId("lipsync-import-json-btn")?.click();
    });
    const prettyFb = h.container.byTestId("lipsync-share-feedback");
    expect(prettyFb?.getAttribute("role")).toBe("status");
    expect(prettyFb?.textContent).not.toContain("制御文字・行区切りを除去しました");

    const escapedUnsafeJson = JSON.stringify(
      {
        schema: LIPSYNC_EXPORT_SCHEMA,
        version: LIPSYNC_EXPORT_VERSION,
        recipes: [
          {
            name: "エスケープ検証",
            note: "テスト\u2028行\u2029区切\u0085",
            favorite: false,
            params: {
              silenceGateThreshold: 0.08,
              vowelSensitivity: 1.0,
              minHoldFrames: 2,
              minPauseFrames: 10,
              blinkCadenceFrames: 36,
              blinkSensitivity: 1.0,
            },
          },
        ],
      },
      null,
      2,
    );
    act(() => {
      setInputValue(shareArea, escapedUnsafeJson);
    });
    act(() => {
      h.container.byTestId("lipsync-import-json-btn")?.click();
    });
    const escFb = h.container.byTestId("lipsync-share-feedback");
    expect(escFb?.getAttribute("role")).toBe("alert");
    expect(escFb?.textContent).toContain("制御文字・行区切りを除去しました");

    // 5) レポートタブ: クリップボード API 不在 & reject 時に「コピーしました」を出さず role="alert"
    act(() => {
      h.container.byTestId("lipsync-section-tab-metrics_report")?.click();
    });
    await act(async () => {
      h.container.byTestId("lipsync-copy-report-btn")?.click();
      await Promise.resolve();
    });
    expect(h.container.byTestId("lipsync-copy-report-error")?.getAttribute("role")).toBe("alert");
    expect(h.container.byTestId("lipsync-copy-report-status")).toBeNull();
    expect(h.container.byTestId("lipsync-copy-report-btn")?.textContent).not.toContain(
      "コピーしました",
    );

    // まず成功させてから後続 reject で成功表示・タイマーが解除されることも確認
    const d1 = deferred<void>();
    const writeText = vi
      .fn()
      .mockReturnValueOnce(d1.promise)
      .mockRejectedValueOnce(new Error("denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await act(async () => {
      h.container.byTestId("lipsync-copy-report-btn")?.click();
      d1.resolve();
      await d1.promise;
    });
    expect(h.container.byTestId("lipsync-copy-report-status")).not.toBeNull();
    await act(async () => {
      h.container.byTestId("lipsync-copy-report-btn")?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(h.container.byTestId("lipsync-copy-report-status")).toBeNull();
    expect(h.container.byTestId("lipsync-copy-report-error")?.getAttribute("role")).toBe("alert");
    expect(h.container.byTestId("lipsync-copy-report-btn")?.textContent).not.toContain(
      "コピーしました",
    );

    // 6) レポートコピーと共有コピーの独立 reqId（共有コピー拒否がレポートコピー成功通知を潰さない）
    const dReport = deferred<void>();
    const dShare = deferred<void>();
    const writeTextDual = vi
      .fn()
      .mockReturnValueOnce(dReport.promise)
      .mockReturnValueOnce(dShare.promise);
    vi.stubGlobal("navigator", { clipboard: { writeText: writeTextDual } });
    act(() => {
      h.container.byTestId("lipsync-copy-report-btn")?.click();
      h.container.byTestId("lipsync-export-copy-btn")?.click();
    });
    await act(async () => {
      dShare.reject(new Error("share failed"));
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      dReport.resolve();
      await dReport.promise;
    });
    expect(h.container.byTestId("lipsync-copy-report-status")).not.toBeNull();
    expect(h.container.byTestId("lipsync-share-feedback")?.getAttribute("role")).toBe("alert");

    // 7) アンマウント後の遅延解決で console.error や例外が出ないこと
    const dLate = deferred<void>();
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn().mockReturnValue(dLate.promise) },
    });
    act(() => {
      h.container.byTestId("lipsync-copy-report-btn")?.click();
    });
    h.unmount();
    activeHarnesses = [];
    await act(async () => {
      dLate.resolve();
      await dLate.promise;
    });
  });

  it("シナリオ 3: LipsyncEvalPanel の IME 保護・個別同期 LIFO・実順序 Escape repeat:true 抑止・アンマウント時不要 emit なし", () => {
    const h = mount(createElement(LipsyncEvalPanel, {}));
    activeHarnesses.push(h);

    // 再生していない状態でのアンマウントは不要な setIsPlaying(false) emit を起こさない
    let emits = 0;
    const unsub = subscribeLipsyncEval(() => {
      emits += 1;
    });

    // share を先に開き、次に recipes を開く → LIFO では recipes が先に閉じるべき
    act(() => {
      h.container.byTestId("lipsync-share-toggle-btn")?.click();
      h.container.byTestId("lipsync-recipes-toggle-btn")?.click();
    });
    expect(h.container.byTestId("lipsync-share-drawer")).not.toBeNull();
    expect(h.container.byTestId("lipsync-recipes-drawer")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // useStudioShortcuts capture リスナーを実順序どおり window に登録
    const mockStudio = { exportModalOpen: false } as unknown as StudioStateController;
    const onCapture = (ev: Record<string, unknown>) => {
      handleStudioPriorityShortcutKeyDown(
        ev as unknown as Parameters<typeof handleStudioPriorityShortcutKeyDown>[0],
        mockStudio,
      );
    };
    h.win.addEventListener("keydown", onCapture, true);

    // 入力欄フォーカス中: IME 変換中 Escape (isComposing / keyCode 229) は何もしない
    const recipeInput = h.container.byTestId("lipsync-recipe-name-input");
    act(() => {
      recipeInput?.focus();
      h.win.dispatchEvent({ type: "keydown", key: "Escape", code: "Escape", isComposing: true });
      h.win.dispatchEvent({ type: "keydown", key: "Escape", code: "Escape", keyCode: 229 });
    });
    expect(h.doc.activeElement).toBe(recipeInput);
    expect(h.container.byTestId("lipsync-recipes-drawer")).not.toBeNull();

    // 非変換 Escape (repeat: false) → 1回目でフォーカス解除のみ
    act(() => {
      h.win.dispatchEvent({ type: "keydown", key: "Escape", code: "Escape", repeat: false });
    });
    expect(h.doc.activeElement).not.toBe(recipeInput);
    expect(h.container.byTestId("lipsync-recipes-drawer")).not.toBeNull();

    // 長押し repeat: true → 抑止され recipes は閉じない！
    act(() => {
      h.win.dispatchEvent({ type: "keydown", key: "Escape", code: "Escape", repeat: true });
    });
    expect(h.container.byTestId("lipsync-recipes-drawer")).not.toBeNull();

    // keyup (capture) で抑止解除 → 次の repeat: false で recipes のみ閉じる（share は維持）
    act(() => {
      h.win.dispatchEvent({ type: "keyup", key: "Escape", code: "Escape" });
      h.win.dispatchEvent({ type: "keydown", key: "Escape", code: "Escape", repeat: false });
    });
    expect(h.container.byTestId("lipsync-recipes-drawer")).toBeNull();
    expect(h.container.byTestId("lipsync-share-drawer")).not.toBeNull();

    // 再び長押し repeat: true → share は閉じない！
    act(() => {
      h.win.dispatchEvent({ type: "keydown", key: "Escape", code: "Escape", repeat: true });
    });
    expect(h.container.byTestId("lipsync-share-drawer")).not.toBeNull();

    // <select> フォーカス中は Escape 素通し
    const policySelect = h.container.byTestId("lipsync-import-policy-select");
    act(() => {
      h.win.dispatchEvent({ type: "keyup", key: "Escape", code: "Escape" });
      policySelect?.focus();
      h.win.dispatchEvent({
        type: "keydown",
        key: "Escape",
        code: "Escape",
        repeat: false,
        target: policySelect,
      });
    });
    expect(h.container.byTestId("lipsync-share-drawer")).not.toBeNull();

    // 離焦後の Escape で share が閉じる
    act(() => {
      h.doc.body.focus();
      h.win.dispatchEvent({ type: "keydown", key: "Escape", code: "Escape", repeat: false });
    });
    expect(h.container.byTestId("lipsync-share-drawer")).toBeNull();

    // 停止中アンマウントで不要 emit 0
    emits = 0;
    h.unmount();
    activeHarnesses = [];
    unsub();
    expect(emits).toBe(0);
  });

  it("シナリオ 4: BoneDeformEvalStudioModal の数値上限・FileReader 異常系/処理中保護・競合世代管理・Escape repeat 抑止・URL 解放", async () => {
    const onClose = vi.fn();
    const h = mount(
      createElement(BoneDeformEvalStudioModal, {
        open: true,
        projectId: "proj-1161",
        onClose,
      }),
    );
    activeHarnesses.push(h);

    // 1) 手作業時間境界: 1e308 / 10000.05 / 0 / 空欄 → role="alert" で元値復元、10000 は許可
    const scope = h.doc.body;
    act(() => {
      scope.byTestId("bone-studio-tab-evaluation")?.click();
    });
    const manualInput = scope.byTestId("bone-manual-handwork-input");
    expect(manualInput).not.toBeNull();
    const initialVal = resolveProjectBoneDeformEval(
      getBoneDeformEvalState(),
      "proj-1161",
    ).manualHandworkMinutesPerScene;
    for (const bad of ["1e308", "10000.05", "0", "-5", "", "   "]) {
      act(() => {
        if (manualInput) {
          manualInput.focus();
          setInputValue(manualInput, bad);
        }
      });
      act(() => {
        manualInput?.blur();
      });
      expect(scope.byTestId("bone-manual-handwork-error")?.getAttribute("role")).toBe("alert");
      expect(
        resolveProjectBoneDeformEval(getBoneDeformEvalState(), "proj-1161")
          .manualHandworkMinutesPerScene,
      ).toBe(initialVal);
    }
    act(() => {
      if (manualInput) {
        manualInput.focus();
        setInputValue(manualInput, "10000");
      }
    });
    act(() => {
      manualInput?.blur();
    });
    expect(scope.byTestId("bone-manual-handwork-error")).toBeNull();
    expect(
      resolveProjectBoneDeformEval(getBoneDeformEvalState(), "proj-1161")
        .manualHandworkMinutesPerScene,
    ).toBe(10000);

    // 2) 共有ドロワー: コピー API 不在は role="alert"
    vi.stubGlobal("navigator", {});
    act(() => {
      scope.byTestId("bone-share-toggle-btn")?.click();
    });
    await act(async () => {
      scope.byTestId("bone-export-copy-btn")?.click();
      await Promise.resolve();
    });
    expect(scope.byTestId("bone-share-error")?.getAttribute("role")).toBe("alert");
    expect(scope.byTestId("bone-share-notice")).toBeNull();

    // 3) 既存下書きを入れた状態で不正 MIME / 2MB 超 / FileReader error / abort / 非文字列を検証
    const textarea = scope.byTestId("bone-import-textarea");
    const fileInput = scope.findAll((el) => el.tagName === "INPUT" && el.type === "file")[0];
    expect(textarea && fileInput).toBeTruthy();
    act(() => {
      setInputValue(textarea, '{"keep":true}');
    });

    // 不正 MIME (data.json + image/png)
    act(() => {
      if (fileInput) {
        callReactHandler(fileInput, "onChange", {
          target: { files: [makeFakeFile("data.json", 100, "image/png")], value: "x" },
        });
      }
    });
    expect(scope.byTestId("bone-share-error")?.getAttribute("role")).toBe("alert");
    expect(textarea?.value).toBe('{"keep":true}');
    expect(createdReaders).toHaveLength(0);

    // 拡張子 .txt + text/plain も拒否
    act(() => {
      if (fileInput) {
        callReactHandler(fileInput, "onChange", {
          target: { files: [makeFakeFile("readme.txt", 100, "text/plain")], value: "x" },
        });
      }
    });
    expect(scope.byTestId("bone-share-error")?.getAttribute("role")).toBe("alert");
    expect(textarea?.value).toBe('{"keep":true}');
    expect(createdReaders).toHaveLength(0);

    // 拡張子 .png + application/json (MIME 偽装) も拒否
    act(() => {
      if (fileInput) {
        callReactHandler(fileInput, "onChange", {
          target: { files: [makeFakeFile("evil.png", 100, "application/json")], value: "x" },
        });
      }
    });
    expect(scope.byTestId("bone-share-error")?.getAttribute("role")).toBe("alert");
    expect(textarea?.value).toBe('{"keep":true}');
    expect(createdReaders).toHaveLength(0);

    // 2MB 超サイズ
    act(() => {
      if (fileInput) {
        callReactHandler(fileInput, "onChange", {
          target: {
            files: [makeFakeFile("big.json", 2 * 1024 * 1024 + 1, "application/json")],
            value: "x",
          },
        });
      }
    });
    expect(scope.byTestId("bone-share-error")?.textContent).toContain("2 MB");
    expect(textarea?.value).toBe('{"keep":true}');
    expect(createdReaders).toHaveLength(0);

    // 貼付テキストの UTF-8 2MB 境界（マルチバイト日本語拒否 & 下書き保持）
    const overBoneMultibyte = "い".repeat(700_000); // 2,100,000 UTF-8 bytes
    expect(overBoneMultibyte.length).toBeLessThan(2_097_152);
    act(() => {
      setInputValue(textarea, overBoneMultibyte);
    });
    act(() => {
      scope.byTestId("bone-import-apply-btn")?.click();
    });
    expect(scope.byTestId("bone-share-error")?.getAttribute("role")).toBe("alert");
    expect(scope.byTestId("bone-share-error")?.textContent).toContain("2 MB");
    expect(textarea?.value).toBe(overBoneMultibyte);
    act(() => {
      setInputValue(textarea, '{"keep":true}');
    });

    // 整形済み正規 JSON ラウンドトリップ（誤補正なし）＋ エスケープ済み U+2028/U+2029/U+0085 除去・補正計上
    const prettyBoneJson = JSON.stringify(
      {
        schema: BONE_EVAL_SHARE_SCHEMA,
        version: 1,
        poses: [
          {
            nameJa: "整形姿勢",
            noteJa: "正常メモ",
            angles: { shoulderDeg: -20, elbowDeg: -35, wristDeg: 0 },
            favorite: false,
          },
        ],
      },
      null,
      2,
    );
    act(() => {
      setInputValue(textarea, prettyBoneJson);
    });
    act(() => {
      scope.byTestId("bone-import-apply-btn")?.click();
    });
    expect(scope.byTestId("bone-share-notice")?.textContent).not.toContain("補正");
    expect(scope.byTestId("bone-share-error")).toBeNull();

    const escapedBoneJson = JSON.stringify(
      {
        schema: BONE_EVAL_SHARE_SCHEMA,
        version: 1,
        poses: [
          {
            nameJa: "制御姿勢\u2028",
            noteJa: "メモ\u2029\u0085",
            angles: { shoulderDeg: -20, elbowDeg: -35, wristDeg: 0 },
            favorite: false,
          },
        ],
      },
      null,
      2,
    );
    act(() => {
      setInputValue(textarea, escapedBoneJson);
    });
    act(() => {
      scope.byTestId("bone-import-apply-btn")?.click();
    });
    expect(scope.byTestId("bone-share-notice")?.textContent).toContain("補正");
    act(() => {
      setInputValue(textarea, '{"keep":true}');
    });

    // FileReader 読込中保護（valid.json + text/plain を許可し、読込中はボタン無効・Escape・背景・ドロワーXを抑止・内側クリックは誤エラーなし）
    act(() => {
      if (fileInput) {
        callReactHandler(fileInput, "onChange", {
          target: { files: [makeFakeFile("a.json", 100, "text/plain;charset=utf-8")], value: "x" },
        });
      }
    });
    const readerA = createdReaders[0];
    expect(readerA).toBeDefined();
    expect(scope.byTestId("bone-import-file-btn")?.disabled).toBe(true);
    expect(scope.byTestId("bone-import-apply-btn")?.disabled).toBe(true);

    // ダイアログ内側クリックでは「読み込み中」エラーを誤点灯しない
    const modalBackdrop = scope.byTestId("bone-deform-eval-studio-modal");
    const modalInner = scope.byTestId("bone-share-drawer");
    act(() => {
      if (modalBackdrop && modalInner) {
        callReactHandler(modalBackdrop, "onMouseDown", { button: 0, target: modalInner });
      }
    });
    expect(scope.byTestId("bone-share-error")).toBeNull();
    expect(scope.byTestId("bone-share-notice")?.textContent).toContain("読み込み中です");

    // 背景クリック・Escape・モーダル X・ドロワー X は拒否し role="alert" を表示
    act(() => {
      if (modalBackdrop) {
        callReactHandler(modalBackdrop, "onMouseDown", { button: 0, target: modalBackdrop });
      }
    });
    expect(onClose).toHaveBeenCalledTimes(0);
    expect(scope.byTestId("bone-share-error")?.textContent).toContain("読み込み中");

    act(() => {
      invokeTopModalEscapeHandler();
      scope.byTestId("bone-studio-close-btn")?.click();
    });
    expect(onClose).toHaveBeenCalledTimes(0);
    expect(scope.byTestId("bone-share-error")?.textContent).toContain("読み込み中");

    // 連続ファイル選択（valid.json + 空 MIME → ファイル A は abort され遅延 onabort/onload は無視）
    act(() => {
      if (fileInput) {
        callReactHandler(fileInput, "onChange", {
          target: { files: [makeFakeFile("b.json", 100, "")], value: "x" },
        });
      }
    });
    const readerB = createdReaders[1];
    expect(readerA.aborted).toBe(true);
    expect(readerB).toBeDefined();
    act(() => {
      readerB.result = '{"from":"B"}';
      readerB.onload?.({});
    });
    // 古い readerA の遅延 onabort / onload が後から発火しても B と通知を壊さない
    act(() => {
      readerA.onabort?.({});
      readerA.result = '{"from":"A"}';
      readerA.onload?.({});
    });
    expect(textarea?.value).toBe('{"from":"B"}');
    expect(scope.byTestId("bone-share-error")).toBeNull();

    // FileReader onerror は role="alert"・既存下書き保持
    act(() => {
      if (fileInput) {
        callReactHandler(fileInput, "onChange", {
          target: { files: [makeFakeFile("err.json", 100, "application/json")], value: "x" },
        });
      }
    });
    const readerErr = createdReaders[2];
    act(() => {
      readerErr.onerror?.({});
    });
    expect(scope.byTestId("bone-share-error")?.getAttribute("role")).toBe("alert");
    expect(textarea?.value).toBe('{"from":"B"}');

    // FileReader 非文字列結果 + 予期しない（非 stale）onabort + 読込後 2MB 超も role="alert" で下書き保持
    act(() => {
      if (fileInput) {
        callReactHandler(fileInput, "onChange", {
          target: { files: [makeFakeFile("bin.json", 100, "application/json")], value: "x" },
        });
      }
    });
    act(() => {
      const r = createdReaders[3];
      r.result = new ArrayBuffer(8);
      r.onload?.({});
    });
    expect(scope.byTestId("bone-share-error")?.getAttribute("role")).toBe("alert");
    expect(textarea?.value).toBe('{"from":"B"}');

    act(() => {
      if (fileInput) {
        callReactHandler(fileInput, "onChange", {
          target: { files: [makeFakeFile("abort.json", 100, "application/json")], value: "x" },
        });
      }
    });
    act(() => {
      createdReaders[4].onabort?.({});
    });
    expect(scope.byTestId("bone-share-error")?.getAttribute("role")).toBe("alert");
    expect(scope.byTestId("bone-share-error")?.textContent).toContain("中断");
    expect(textarea?.value).toBe('{"from":"B"}');

    act(() => {
      if (fileInput) {
        callReactHandler(fileInput, "onChange", {
          target: { files: [makeFakeFile("huge-text.json", 100, "application/json")], value: "x" },
        });
      }
    });
    act(() => {
      const r = createdReaders[5];
      r.result = "う".repeat(700_000);
      r.onload?.({});
    });
    expect(scope.byTestId("bone-share-error")?.textContent).toContain("2 MB");
    expect(textarea?.value).toBe('{"from":"B"}');

    // 4) URL.createObjectURL: a.click() 例外時も URL.revokeObjectURL が必ず呼ばれ <a> が除去される
    const createObjectURL = vi.fn().mockReturnValue("blob:mock-1161");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    const origCreateElement = h.doc.createElement.bind(h.doc);
    vi.spyOn(h.doc, "createElement").mockImplementation((tag: string) => {
      const el = origCreateElement(tag);
      if (tag === "a") el.onClickThrow = new Error("download blocked");
      return el;
    });
    act(() => {
      scope.byTestId("bone-export-download-btn")?.click();
    });
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-1161");
    expect(scope.findAll((el) => el.tagName === "A")).toHaveLength(0);
    expect(scope.byTestId("bone-share-error")?.getAttribute("role")).toBe("alert");
    expect(scope.byTestId("bone-share-notice")).toBeNull();

    // 5) Escape repeat:true 抑止（先行 useStudioShortcuts capture 経由）
    const mockStudio = { exportModalOpen: false } as unknown as StudioStateController;
    h.win.addEventListener(
      "keydown",
      (ev) => {
        handleStudioPriorityShortcutKeyDown(
          ev as unknown as Parameters<typeof handleStudioPriorityShortcutKeyDown>[0],
          mockStudio,
        );
      },
      true,
    );
    // <select> フォーカス中は Escape 素通し（share drawer を開いたまま閉じない）
    const policySelect = scope.byTestId("bone-import-policy");
    act(() => {
      policySelect?.focus();
      h.win.dispatchEvent({
        type: "keydown",
        key: "Escape",
        code: "Escape",
        repeat: false,
        target: policySelect,
      });
    });
    expect(scope.byTestId("bone-share-drawer")).not.toBeNull();
    expect(onClose).toHaveBeenCalledTimes(0);

    act(() => {
      h.doc.body.focus();
      h.win.dispatchEvent({ type: "keydown", key: "Escape", code: "Escape", repeat: false });
    });
    expect(scope.byTestId("bone-share-drawer")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(0);

    // 長押し repeat: true ではモーダルが閉じない
    act(() => {
      h.win.dispatchEvent({ type: "keydown", key: "Escape", code: "Escape", repeat: true });
    });
    expect(onClose).toHaveBeenCalledTimes(0);

    // keyup 後に repeat: false でモーダルが閉じる
    act(() => {
      h.win.dispatchEvent({ type: "keyup", key: "Escape", code: "Escape" });
      h.win.dispatchEvent({ type: "keydown", key: "Escape", code: "Escape", repeat: false });
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // 6) projectId 切替時に遅延コピー結果が漏れないこと
    const dCopy = deferred<void>();
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn().mockReturnValue(dCopy.promise) },
    });
    act(() => {
      scope.byTestId("bone-share-toggle-btn")?.click();
    });
    act(() => {
      scope.byTestId("bone-export-copy-btn")?.click();
    });
    h.rerender(
      createElement(BoneDeformEvalStudioModal, {
        open: true,
        projectId: "proj-1161-next",
        onClose,
      }),
    );
    await act(async () => {
      dCopy.resolve();
      await dCopy.promise;
    });
    expect(scope.byTestId("bone-share-notice")).toBeNull();
  });
});
