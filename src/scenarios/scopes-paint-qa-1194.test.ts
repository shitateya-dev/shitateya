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
import { SemanticPaintPanel } from "../features/photo/SemanticPaintPanel";
import {
  SEMANTIC_PAINT_PACK_FORMAT,
  SEMANTIC_PAINT_PACK_VERSION,
  SEMANTIC_PAINT_PRESETS_STORAGE_KEY,
} from "../features/photo/semanticPaintPresetStore";
import { semanticPaintActions } from "../features/photo/semanticPaintStore";
import { VideoScopesPanel } from "../features/scopes/VideoScopesPanel";
import {
  SCOPE_PACK_SCHEMA,
  SCOPE_PACK_VERSION,
  VIDEO_SCOPES_PRESETS_STORAGE_KEY,
} from "../features/scopes/videoScopesPresetsStore";

const REPO_ROOT = process.cwd();
const SCOPES_SRC_PATH = resolve(REPO_ROOT, "src/features/scopes/VideoScopesPanel.tsx");
const PAINT_SRC_PATH = resolve(REPO_ROOT, "src/features/photo/SemanticPaintPanel.tsx");

// ---------------------------------------------------------------------------
// Minimal React 19 createRoot + act DOM harness (zero external deps)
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
    const path: TestNode[] = [];
    let cur: TestNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    ev.target = ev.target ?? this;
    for (let i = path.length - 1; i >= 0; i -= 1) {
      ev.currentTarget = path[i];
      for (const e of [...(path[i].listeners.get(type) ?? [])]) {
        if (e.capture) e.fn(ev);
      }
      if (ev.cancelBubble) return !ev.defaultPrevented;
    }
    for (let i = 0; i < path.length; i += 1) {
      ev.currentTarget = path[i];
      for (const e of [...(path[i].listeners.get(type) ?? [])]) {
        if (!e.capture) e.fn(ev);
      }
      if (ev.cancelBubble) return !ev.defaultPrevented;
    }
    return !ev.defaultPrevented;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v) this.appendChild(new TestTextNode(v, this.ownerDocument));
  }
}

class TestTextNode extends TestNode {
  nodeValue: string;
  constructor(text: string, doc: TestDocument | null) {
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

class TestElement extends TestNode {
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
  open = false;
  get options(): TestElement[] {
    return this.childNodes.filter(
      (c): c is TestElement => c instanceof TestElement && c.tagName === "OPTION",
    );
  }
  get selected(): boolean {
    return this.hasAttribute("selected");
  }
  set selected(v: boolean) {
    if (v) this.setAttribute("selected", "");
    else this.removeAttribute("selected");
  }
  click = () => {};
  setPointerCapture = () => {};
  releasePointerCapture = () => {};
  hasPointerCapture = () => false;

  constructor(tag: string, doc: TestDocument | null, ns: string | null = null) {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
    this.click = () => {
      const props = getReactProps(this);
      if (this.disabled) return;
      if (typeof props.onClick === "function") {
        props.onClick({
          target: this,
          currentTarget: this,
          preventDefault: () => {},
          stopPropagation: () => {},
        });
      }
    };
  }
  setAttribute(name: string, val: string) {
    const s = String(val);
    this.attributes.set(name, s);
    if (name === "value") this.value = s;
    if (name === "type") this.type = s;
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
    if (name === "open") this.open = true;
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
    if (name === "open") this.open = false;
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
    const props = getReactProps(this);
    if (typeof props.onBlur === "function") {
      props.onBlur({ target: this, currentTarget: this });
    }
  }
  queryAll(pred: (el: TestElement) => boolean, acc: TestElement[] = []): TestElement[] {
    for (const child of this.childNodes) {
      if (child instanceof TestElement) {
        if (pred(child)) acc.push(child);
        child.queryAll(pred, acc);
      }
    }
    return acc;
  }
  findByTestId(tid: string): TestElement | null {
    return this.queryAll((el) => el.getAttribute("data-testid") === tid)[0] ?? null;
  }
  findAllByTestId(tid: string): TestElement[] {
    return this.queryAll((el) => el.getAttribute("data-testid") === tid);
  }
}

class TestDocument extends TestNode {
  documentElement: TestElement;
  body: TestElement;
  head: TestElement;
  activeElement: TestElement | null = null;
  defaultView: unknown = null;
  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new TestElement("html", this);
    this.head = new TestElement("head", this);
    this.body = new TestElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string): TestElement {
    return new TestElement(tag, this);
  }
  createElementNS(ns: string, tag: string): TestElement {
    return new TestElement(tag, this, ns);
  }
  createTextNode(text: string): TestTextNode {
    return new TestTextNode(text, this);
  }
  createComment(text: string): TestTextNode {
    return new TestTextNode(text, this);
  }
}

function getReactProps(el: TestElement): Record<string, (...args: unknown[]) => unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) return {};
  return (el as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key];
}

function createMemoryStorage(): Storage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => Array.from(map.keys())[i] ?? null,
    removeItem: (k) => {
      map.delete(k);
    },
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

interface Harness {
  document: TestDocument;
  container: TestElement;
  render: (el: React.ReactElement) => Promise<void>;
  unmount: () => Promise<void>;
  dispatchWindow: (type: string, ev: Record<string, unknown>) => void;
}

function createDomHarness(): Harness {
  const doc = new TestDocument();
  const winListeners = new Map<string, ListenerEntry[]>();
  const win = {
    document: doc,
    HTMLElement: TestElement,
    HTMLIFrameElement: class {},
    Event: class {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    },
    addEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opts?: boolean | { capture?: boolean },
    ) {
      const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
      const list = winListeners.get(type) ?? [];
      list.push({ fn, capture });
      winListeners.set(type, list);
    },
    removeEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opts?: boolean | { capture?: boolean },
    ) {
      const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
      const list = winListeners.get(type);
      if (!list) return;
      winListeners.set(
        type,
        list.filter((e) => !(e.fn === fn && e.capture === capture)),
      );
    },
    dispatchEvent(ev: Record<string, unknown>) {
      const type = String(ev.type ?? "");
      for (const e of [...(winListeners.get(type) ?? [])]) e.fn(ev);
      return !ev.defaultPrevented;
    },
  };
  doc.defaultView = win;
  const container = doc.createElement("div");
  doc.body.appendChild(container);

  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "HTMLElement", {
    value: TestElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "Node", {
    value: TestNode,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    value: true,
    configurable: true,
    writable: true,
  });

  let root: Root | null = null;
  return {
    document: doc,
    container,
    render: async (el) => {
      await act(async () => {
        if (!root) root = createRoot(container as unknown as HTMLElement);
        root.render(el);
      });
    },
    unmount: async () => {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
    },
    dispatchWindow: (type, ev) => {
      win.dispatchEvent({ type, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...ev });
    },
  };
}

function changeInput(el: TestElement, value: string | boolean) {
  const props = getReactProps(el);
  if (typeof value === "boolean") el.checked = value;
  else el.value = value;
  props.onChange?.({ target: el, currentTarget: el });
}

function keyEv(
  el: TestElement,
  key: string,
  extra: { isComposing?: boolean; keyCode?: number; repeat?: boolean } = {},
) {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  return {
    key,
    repeat: Boolean(extra.repeat),
    isComposing: Boolean(extra.isComposing),
    keyCode: extra.keyCode ?? 0,
    nativeEvent: {
      isComposing: Boolean(extra.isComposing),
      keyCode: extra.keyCode ?? 0,
    },
    target: el,
    currentTarget: el,
    preventDefault,
    stopPropagation,
  };
}

function clickEl(el: TestElement) {
  if (el.disabled) return;
  el.click();
}

describe("Issue #1194: 映像計器パネル・部位別色指定/隙間閉じ塗りパネル 深掘り UI/UX QA", () => {
  let harness: Harness;
  let storage: ReturnType<typeof createMemoryStorage>;
  let origLocalStorage: PropertyDescriptor | undefined;
  let origClipboard: PropertyDescriptor | undefined;
  let origCreateObjectURL: PropertyDescriptor | undefined;
  let origRevokeObjectURL: PropertyDescriptor | undefined;
  let origFileReader: PropertyDescriptor | undefined;

  beforeEach(() => {
    origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    origClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator ?? {}, "clipboard");
    origCreateObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    origRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
    origFileReader = Object.getOwnPropertyDescriptor(globalThis, "FileReader");
    storage = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: storage,
      configurable: true,
      writable: true,
    });
    harness = createDomHarness();
  });

  afterEach(async () => {
    await harness.unmount();
    if (origLocalStorage) Object.defineProperty(globalThis, "localStorage", origLocalStorage);
    if (origClipboard) Object.defineProperty(globalThis.navigator, "clipboard", origClipboard);
    if (origCreateObjectURL) Object.defineProperty(URL, "createObjectURL", origCreateObjectURL);
    if (origRevokeObjectURL) Object.defineProperty(URL, "revokeObjectURL", origRevokeObjectURL);
    if (origFileReader) Object.defineProperty(globalThis, "FileReader", origFileReader);
    vi.restoreAllMocks();
  });

  it("S1: 両パネルの契約維持・10px未満/端数pxゼロ・不透明無効・truncate撤廃・maxLength撤廃", () => {
    const scopesSrc = readFileSync(SCOPES_SRC_PATH, "utf8");
    const paintSrc = readFileSync(PAINT_SRC_PATH, "utf8");

    expect((scopesSrc.match(/gain=\{displayGain\}/g) ?? []).length).toBe(6);
    expect((scopesSrc.match(/重複時の扱い/g) ?? []).length).toBe(1);
    expect(scopesSrc).not.toMatch(/text-\[(?:[0-9](?:\.\d+)?|10\.5)px\]/);
    expect(scopesSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(scopesSrc).toContain("disabled:opacity-100");
    expect(scopesSrc).toContain("useId()");

    expect(paintSrc).not.toMatch(/text-\[(?:[0-9](?:\.\d+)?|10\.5)px\]/);
    expect(paintSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(paintSrc).not.toContain("maxLength={40}");
    expect(paintSrc).not.toContain("maxLength={120}");
    expect(paintSrc).toContain("flex-wrap items-center justify-between");
    expect(paintSrc).toContain("useId()");
    expect(paintSrc).not.toContain('id="semantic-paint-import-policy"');

    const scopesHtml = renderToStaticMarkup(createElement(VideoScopesPanel, { compact: true }));
    expect(scopesHtml).toContain('data-testid="scope-gain-input"');
    expect(scopesHtml).not.toContain("重複時の扱い");

    const paintHtml = renderToStaticMarkup(
      createElement(SemanticPaintPanel, {
        projectId: "s1-proj",
        layerId: "s1-layer",
        disabled: true,
      }),
    );
    expect(paintHtml).toContain('data-testid="semantic-paint-gap-input"');
    expect(paintHtml).toContain('data-testid="semantic-paint-expand-input"');
    expect(paintHtml).not.toContain("重複時");
  });

  it("S2: 全既存＋新規入力欄の IME 変換中保護・Delete/Backspace/Enter 伝播遮断・e.repeat 長押し保護", async () => {
    const parentKeySpy = vi.fn();
    await harness.render(
      createElement(
        "div",
        { onKeyDown: parentKeySpy },
        createElement(VideoScopesPanel, { initialMode: "quad" }),
      ),
    );
    await act(async () => {
      const pToggle = harness.container.findByTestId("scopes-presets-toggle");
      if (pToggle) clickEl(pToggle);
    });
    const scopeInputs = [
      "scope-gain-input",
      "scopes-preset-name-input",
      "scopes-preset-memo-input",
      "scopes-preset-search-input",
    ];
    for (const tid of scopeInputs) {
      const el = harness.container.findByTestId(tid);
      expect(el, `missing ${tid}`).not.toBeNull();
      if (!el) continue;
      el.focus();
      const imeEnter = keyEv(el, "Enter", { isComposing: true });
      const imeEsc = keyEv(el, "Escape", { keyCode: 229 });
      const imeDel = keyEv(el, "Delete", { isComposing: true });
      const imeBs = keyEv(el, "Backspace", { keyCode: 229 });
      await act(async () => {
        getReactProps(el).onKeyDown?.(imeEnter);
        getReactProps(el).onKeyDown?.(imeEsc);
        getReactProps(el).onKeyDown?.(imeDel);
        getReactProps(el).onKeyDown?.(imeBs);
      });
      expect(harness.document.activeElement).toBe(el);
      expect(imeEnter.stopPropagation).toHaveBeenCalled();
      expect(imeEsc.stopPropagation).toHaveBeenCalled();
      expect(imeDel.stopPropagation).toHaveBeenCalled();
      expect(imeBs.stopPropagation).toHaveBeenCalled();
      expect(parentKeySpy).toHaveBeenCalledTimes(0);

      const plainDel = keyEv(el, "Delete");
      const plainBs = keyEv(el, "Backspace");
      const plainEsc = keyEv(el, "Escape");
      await act(async () => {
        getReactProps(el).onKeyDown?.(plainDel);
        getReactProps(el).onKeyDown?.(plainBs);
        getReactProps(el).onKeyDown?.(plainEsc);
      });
      expect(plainDel.stopPropagation).toHaveBeenCalled();
      expect(plainBs.stopPropagation).toHaveBeenCalled();
      expect(plainEsc.stopPropagation).toHaveBeenCalled();
      expect(harness.document.activeElement).not.toBe(el);
    }

    // e.repeat on VideoScopes mode tab & button does not flood history
    const tab = harness.container.queryAll(
      (el) => el.getAttribute("data-scope-mode") === "quad",
    )[0];
    expect(tab).toBeDefined();
    const repeatArrow = keyEv(tab, "ArrowRight", { repeat: true });
    await act(async () => {
      getReactProps(tab).onKeyDown?.(repeatArrow);
    });
    expect(repeatArrow.preventDefault).toHaveBeenCalled();
    expect(harness.container.findByTestId("scopes-history-count")?.textContent).toBe("0/50");

    // Share textarea IME guard
    await act(async () => {
      const sToggle = harness.container.findByTestId("scopes-share-toggle");
      if (sToggle) clickEl(sToggle);
    });
    const shareTa = harness.container.findByTestId("scopes-share-textarea");
    expect(shareTa).not.toBeNull();
    if (shareTa) {
      shareTa.focus();
      const imeEsc = keyEv(shareTa, "Escape", { keyCode: 229 });
      await act(async () => {
        getReactProps(shareTa).onKeyDown?.(imeEsc);
      });
      expect(harness.document.activeElement).toBe(shareTa);
    }

    // Button Enter/Space repeat guard
    const saveBtn = harness.container.findByTestId("scopes-capture-a-btn");
    if (saveBtn) {
      const repEnter = keyEv(saveBtn, "Enter", { repeat: true });
      const repSpace = keyEv(saveBtn, " ", { repeat: true });
      await act(async () => {
        getReactProps(saveBtn).onKeyDown?.(repEnter);
        getReactProps(saveBtn).onKeyDown?.(repSpace);
      });
      expect(repEnter.preventDefault).toHaveBeenCalled();
      expect(repSpace.preventDefault).toHaveBeenCalled();
    }

    // SemanticPaintPanel: all 9 existing + 4 new inputs protected
    await harness.render(
      createElement(SemanticPaintPanel, {
        projectId: "ime-p1",
        layerId: "ime-l1",
        layerName: "原画",
      }),
    );
    await act(async () => {
      const rt = harness.container.findByTestId("semantic-paint-recipes-toggle-btn");
      const st = harness.container.findByTestId("semantic-paint-share-toggle-btn");
      if (rt) clickEl(rt);
      if (st) clickEl(st);
    });
    const paintInputs = [
      "semantic-paint-gap-input",
      "semantic-paint-expand-input",
      "semantic-add-group-input",
      "semantic-add-part-input",
      "semantic-add-hex-text",
      "semantic-cut-override-label",
      "semantic-cut-override-hex-text",
      "semantic-setting-doc-input",
      "semantic-setting-rev-input",
      "semantic-paint-recipe-search-input",
      "semantic-paint-recipe-name-input",
      "semantic-paint-recipe-memo-input",
      "semantic-paint-import-textarea",
    ];
    for (const tid of paintInputs) {
      const el = harness.container.findByTestId(tid);
      expect(el, `missing paint ${tid}`).not.toBeNull();
      if (!el) continue;
      el.focus();
      const imeDel = keyEv(el, "Delete", { isComposing: true });
      const imeEsc = keyEv(el, "Escape", { keyCode: 229 });
      await act(async () => {
        getReactProps(el).onKeyDown?.(imeDel);
        getReactProps(el).onKeyDown?.(imeEsc);
      });
      expect(imeDel.stopPropagation).toHaveBeenCalled();
      expect(imeEsc.stopPropagation).toHaveBeenCalled();
      expect(harness.document.activeElement).toBe(el);
    }
  });

  it("S3: 全角正規化・範囲外/小数/NaN/非有限/制御文字/不正HEX の aria-invalid + role=alert + 下書き保持 + Escape/blur復帰", async () => {
    await harness.render(createElement(VideoScopesPanel, { initialGain: 1.5 }));
    const gainInput = harness.container.findByTestId("scope-gain-input");
    expect(gainInput?.value).toBe("1.5");
    if (!gainInput) return;

    // Natural decimal typing without premature toFixed(1) overwrite: "1." -> "1.8", "2" -> "2." -> "2.5"
    await act(async () => {
      changeInput(gainInput, "1.");
    });
    expect(gainInput.value).toBe("1.");
    expect(gainInput.getAttribute("aria-invalid")).toBe("false");
    await act(async () => {
      changeInput(gainInput, "1.8");
    });
    expect(gainInput.value).toBe("1.8");
    await act(async () => {
      changeInput(gainInput, "2");
    });
    expect(gainInput.value).toBe("2");
    await act(async () => {
      changeInput(gainInput, "2.");
    });
    expect(gainInput.value).toBe("2.");
    await act(async () => {
      changeInput(gainInput, "2.5");
    });
    expect(harness.container.findByTestId("scope-gain-value")?.textContent).toBe("2.5x");
    await act(async () => {
      gainInput.blur();
    });
    expect(gainInput.value).toBe("2.5");

    // Fullwidth valid normalization: １．８ -> 1.8
    await act(async () => {
      changeInput(gainInput, "１．８");
    });
    expect(gainInput.getAttribute("aria-invalid")).toBe("false");
    expect(harness.container.findByTestId("scope-gain-value")?.textContent).toBe("1.8x");

    // Preset memo validation sets aria-invalid on memo (not name)
    await act(async () => {
      const pt = harness.container.findByTestId("scopes-presets-toggle");
      if (pt) clickEl(pt);
    });
    const pmName = harness.container.findByTestId("scopes-preset-name-input");
    const pmMemo = harness.container.findByTestId("scopes-preset-memo-input");
    const pmSave = harness.container.findByTestId("scopes-preset-save-btn");
    if (pmName && pmMemo && pmSave) {
      await act(async () => {
        changeInput(pmName, "正常基準名");
        changeInput(pmMemo, "メ".repeat(121));
      });
      await act(async () => {
        clickEl(pmSave);
      });
      expect(pmMemo.getAttribute("aria-invalid")).toBe("true");
      expect(pmName.getAttribute("aria-invalid")).toBe("false");
      expect(harness.container.findByTestId("scopes-preset-feedback")?.getAttribute("role")).toBe(
        "alert",
      );
      await act(async () => {
        changeInput(pmMemo, "修正メモ");
      });
      expect(pmMemo.getAttribute("aria-invalid")).toBe("false");
    }

    // Out-of-range / NaN / Infinity / control chars
    for (const bad of ["9.9", "0.1", "NaN", "Infinity", "abc", "1.5\u0007"]) {
      await act(async () => {
        changeInput(gainInput, bad);
      });
      expect(gainInput.value, `draft kept for ${bad}`).toBe(bad);
      expect(gainInput.getAttribute("aria-invalid")).toBe("true");
      expect(harness.container.findByTestId("scope-gain-error")?.getAttribute("role")).toBe(
        "alert",
      );
    }
    // Escape reverts to last valid 1.8
    await act(async () => {
      getReactProps(gainInput).onKeyDown?.(keyEv(gainInput, "Escape"));
    });
    expect(gainInput.value).toBe("1.8");
    expect(gainInput.getAttribute("aria-invalid")).toBe("false");

    // SemanticPaintPanel: gapClosePx (0..12), expandPx (0..2!), HEX fullwidth & invalid, recipe length > 40
    await harness.render(
      createElement(SemanticPaintPanel, {
        projectId: "s3-proj",
        layerId: "s3-layer",
      }),
    );
    const gapInput = harness.container.findByTestId("semantic-paint-gap-input");
    const expandInput = harness.container.findByTestId("semantic-paint-expand-input");
    const addHexText = harness.container.findByTestId("semantic-add-hex-text");
    expect(gapInput && expandInput && addHexText).toBeTruthy();
    if (!gapInput || !expandInput || !addHexText) return;

    await act(async () => {
      changeInput(gapInput, "６");
      changeInput(expandInput, "２");
    });
    expect(harness.container.findByTestId("semantic-paint-gap-value")?.textContent).toBe("6px");
    expect(harness.container.findByTestId("semantic-paint-expand-value")?.textContent).toBe("2px");

    // expandPx = 3 exceeds SEMANTIC_EXPAND_PX_MAX = 2!
    for (const bad of ["3", "-1", "1.5", "NaN", "9\u0000"]) {
      await act(async () => {
        changeInput(expandInput, bad);
      });
      expect(expandInput.value).toBe(bad);
      expect(expandInput.getAttribute("aria-invalid")).toBe("true");
      expect(
        harness.container.findByTestId("semantic-paint-expand-error")?.getAttribute("role"),
      ).toBe("alert");
    }
    await act(async () => {
      expandInput.blur();
    });
    expect(expandInput.value).toBe("2");
    expect(expandInput.getAttribute("aria-invalid")).toBe("false");

    // Fullwidth HEX -> normalized #00FFAA
    await act(async () => {
      changeInput(addHexText, "＃０ｆａ");
    });
    expect(addHexText.getAttribute("aria-invalid")).toBe("false");
    expect(harness.container.findByTestId("semantic-add-hex-input")?.value).toBe("#00FFAA");

    await act(async () => {
      changeInput(addHexText, "#GGGGGG");
    });
    expect(addHexText.getAttribute("aria-invalid")).toBe("true");
    expect(harness.container.findByTestId("semantic-add-hex-error")?.getAttribute("role")).toBe(
      "alert",
    );
    await act(async () => {
      getReactProps(addHexText).onKeyDown?.(keyEv(addHexText, "Escape"));
    });
    expect(addHexText.value).toBe("#00FFAA");

    // Recipe name > 40 chars rejected (no maxLength silent truncation!) + regex search resilient
    await act(async () => {
      const rt = harness.container.findByTestId("semantic-paint-recipes-toggle-btn");
      if (rt) clickEl(rt);
    });
    const rName = harness.container.findByTestId("semantic-paint-recipe-name-input");
    const rSave = harness.container.findByTestId("semantic-paint-recipe-save-btn");
    const rSearch = harness.container.findByTestId("semantic-paint-recipe-search-input");
    if (rName && rSave && rSearch) {
      const over40 = "あ".repeat(41);
      await act(async () => {
        changeInput(rName, over40);
      });
      await act(async () => {
        clickEl(rSave);
      });
      expect(rName.value).toBe(over40);
      expect(rName.getAttribute("aria-invalid")).toBe("true");
      expect(
        harness.container.findByTestId("semantic-paint-status-notice")?.getAttribute("role"),
      ).toBe("alert");

      // Recipe memo > 120 chars marks memo invalid (not name)
      const rMemo = harness.container.findByTestId("semantic-paint-recipe-memo-input");
      if (rMemo) {
        await act(async () => {
          changeInput(rName, "正常レシピ");
          changeInput(rMemo, "い".repeat(121));
        });
        await act(async () => {
          clickEl(rSave);
        });
        expect(rMemo.getAttribute("aria-invalid")).toBe("true");
        expect(rName.getAttribute("aria-invalid")).toBe("false");
        await act(async () => {
          changeInput(rMemo, "");
        });
        expect(rMemo.getAttribute("aria-invalid")).toBe("false");
      }

      // Add group/part > 32 chars & cut-override-label & setting-rev control chars mark their own field invalid
      const gIn = harness.container.findByTestId("semantic-add-group-input");
      const pIn = harness.container.findByTestId("semantic-add-part-input");
      const addSwBtn = harness.container.findByTestId("semantic-add-swatch-btn");
      if (gIn && pIn && addSwBtn) {
        await act(async () => {
          changeInput(gIn, "G".repeat(33));
          changeInput(pIn, "正常");
        });
        await act(async () => {
          clickEl(addSwBtn);
        });
        expect(gIn.getAttribute("aria-invalid")).toBe("true");
        expect(pIn.getAttribute("aria-invalid")).toBe("false");
        await act(async () => {
          changeInput(gIn, "正常");
          changeInput(pIn, "部\u0007位");
        });
        await act(async () => {
          clickEl(addSwBtn);
        });
        expect(gIn.getAttribute("aria-invalid")).toBe("false");
        expect(pIn.getAttribute("aria-invalid")).toBe("true");
      }
      const cutLabel = harness.container.findByTestId("semantic-cut-override-label");
      const cutApply = harness.container.findByTestId("semantic-cut-override-apply-btn");
      if (cutLabel && cutApply) {
        await act(async () => {
          changeInput(cutLabel, "夕景\u0007");
        });
        await act(async () => {
          clickEl(cutApply);
        });
        expect(cutLabel.getAttribute("aria-invalid")).toBe("true");
      }
      const sDoc = harness.container.findByTestId("semantic-setting-doc-input");
      const sRev = harness.container.findByTestId("semantic-setting-rev-input");
      const sLink = harness.container.findByTestId("semantic-setting-link-btn");
      if (sDoc && sRev && sLink) {
        await act(async () => {
          changeInput(sDoc, "資料A");
          changeInput(sRev, "v1\u0007");
        });
        await act(async () => {
          clickEl(sLink);
        });
        expect(sDoc.getAttribute("aria-invalid")).toBe("false");
        expect(sRev.getAttribute("aria-invalid")).toBe("true");
      }

      // Regex metacharacters in search never throw
      await act(async () => {
        changeInput(rSearch, `${".*+?^$"}{}()|[]\\\u0007`);
      });
      expect(harness.container.findByTestId("semantic-paint-recipe-count")?.textContent).toContain(
        "0 /",
      );
    }
  });

  it("S4: JSON 1 MiB上限・非再帰深さ/ノード・プロトタイプ汚染・キー制御文字/値許容・重複ID/name・0件・永続化ロールバック・URL解放・FileReader競合", async () => {
    await harness.render(createElement(VideoScopesPanel, { initialMode: "quad" }));
    await act(async () => {
      const st = harness.container.findByTestId("scopes-share-toggle");
      if (st) clickEl(st);
    });
    const ta = harness.container.findByTestId("scopes-share-textarea");
    const impBtn = harness.container.findByTestId("scopes-share-import-btn");
    expect(ta && impBtn).toBeTruthy();
    if (!ta || !impBtn) return;

    const tryImport = async (text: string) => {
      await act(async () => {
        changeInput(ta, text);
      });
      await act(async () => {
        clickEl(impBtn);
      });
      return harness.container.findByTestId("scopes-share-feedback");
    };

    // 1 MiB exact boundary accepted, 1 MiB + 1 byte rejected preserving draft
    const basePack = JSON.stringify({
      schema: SCOPE_PACK_SCHEMA,
      version: SCOPE_PACK_VERSION,
      presets: [{ name: "境界テスト", memo: "", settings: { mode: "quad", gain: 1.5 } }],
    });
    const exact1MiB = `${basePack}${" ".repeat(1_048_576 - new TextEncoder().encode(basePack).length)}`;
    const over1MiB = `${exact1MiB} `;
    let fb = await tryImport(over1MiB);
    expect(fb?.getAttribute("role")).toBe("alert");
    expect(ta.getAttribute("aria-invalid")).toBe("true");
    expect(ta.value.length).toBe(over1MiB.length);
    fb = await tryImport(exact1MiB);
    expect(fb?.getAttribute("role")).toBe("status");
    expect(ta.getAttribute("aria-invalid")).toBe("false");

    // Duplicate optional id rejected
    const dupId = JSON.stringify({
      schema: SCOPE_PACK_SCHEMA,
      version: SCOPE_PACK_VERSION,
      presets: [
        { id: "dup-1", name: "基準A", memo: "", settings: { mode: "quad", gain: 1.5 } },
        { id: "dup-1", name: "基準B", memo: "", settings: { mode: "parade", gain: 2.0 } },
      ],
    });
    fb = await tryImport(dupId);
    expect(fb?.getAttribute("role")).toBe("alert");
    expect(ta.getAttribute("aria-invalid")).toBe("true");

    // Prototype pollution key rejected
    fb = await tryImport(
      '{"schema":"shitateya.video-scopes-pack","version":1,"__proto__":{"x":1},"presets":[{"name":"a"}]}',
    );
    expect(fb?.getAttribute("role")).toBe("alert");
    expect(ta.getAttribute("aria-invalid")).toBe("true");

    // Control char in key rejected
    fb = await tryImport(
      '{"schema":"shitateya.video-scopes-pack","version":1,"bad\\u0007key":1,"presets":[{"name":"a"}]}',
    );
    expect(fb?.getAttribute("role")).toBe("alert");
    expect(ta.getAttribute("aria-invalid")).toBe("true");

    // Depth 17 rejected
    let deep = '{"a":1}';
    for (let i = 0; i < 18; i += 1) deep = `{"d":${deep}}`;
    fb = await tryImport(deep);
    expect(fb?.getAttribute("role")).toBe("alert");

    // 10,001 nodes rejected
    const manyNodes = JSON.stringify({
      schema: SCOPE_PACK_SCHEMA,
      version: SCOPE_PACK_VERSION,
      presets: Array.from({ length: 10_002 }, (_, i) => i),
    });
    fb = await tryImport(manyNodes);
    expect(fb?.getAttribute("role")).toBe("alert");

    // 0 items rejected keeping draft
    const zeroItems = JSON.stringify({
      schema: SCOPE_PACK_SCHEMA,
      version: SCOPE_PACK_VERSION,
      presets: [],
    });
    fb = await tryImport(zeroItems);
    expect(fb?.getAttribute("role")).toBe("alert");
    expect(ta.value).toBe(zeroItems);

    // Duplicate name rejected
    const dupName = JSON.stringify({
      schema: SCOPE_PACK_SCHEMA,
      version: SCOPE_PACK_VERSION,
      presets: [
        { name: "重複基準", memo: "", settings: { mode: "quad", gain: 1.5 } },
        { name: "重複基準", memo: "", settings: { mode: "parade", gain: 2.0 } },
      ],
    });
    fb = await tryImport(dupName);
    expect(fb?.getAttribute("role")).toBe("alert");

    // Value \u0007 + out-of-range gain sanitized & ACCEPTED (existing contract!)
    const sanitizeOk = JSON.stringify({
      schema: SCOPE_PACK_SCHEMA,
      version: SCOPE_PACK_VERSION,
      presets: [
        { name: "値サニタイズ\u0007基準", memo: "ok", settings: { mode: "parade", gain: 99 } },
      ],
    });
    fb = await tryImport(sanitizeOk);
    expect(fb?.getAttribute("role")).toBe("status");
    expect(ta.getAttribute("aria-invalid")).toBe("false");

    // VideoScopesPanel saveScopePresets failure rollback!
    vi.spyOn(storage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceeded");
    });
    const prevPresetsJson = storage.getItem(VIDEO_SCOPES_PRESETS_STORAGE_KEY);
    await act(async () => {
      const pt = harness.container.findByTestId("scopes-presets-toggle");
      if (pt) clickEl(pt);
    });
    const pName = harness.container.findByTestId("scopes-preset-name-input");
    const pSave = harness.container.findByTestId("scopes-preset-save-btn");
    if (pName && pSave) {
      await act(async () => {
        changeInput(pName, "失敗する基準");
      });
      await act(async () => {
        clickEl(pSave);
      });
      expect(harness.container.findByTestId("scopes-preset-feedback")?.getAttribute("role")).toBe(
        "alert",
      );
      expect(storage.getItem(VIDEO_SCOPES_PRESETS_STORAGE_KEY)).toBe(prevPresetsJson);
      expect(harness.container.findByTestId("scopes-presets-toggle")?.textContent).toContain(
        "基準(2)",
      );
    }

    // Download exception removes anchor & revokes URL immediately
    vi.restoreAllMocks();
    const revokeSpy = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn(() => "blob:test-url-1"),
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeSpy,
      configurable: true,
      writable: true,
    });
    const origCreate = harness.document.createElement.bind(harness.document);
    vi.spyOn(harness.document, "createElement").mockImplementation((tag: string) => {
      const el = origCreate(tag);
      if (tag === "a") {
        el.click = () => {
          throw new Error("blocked");
        };
      }
      return el;
    });
    await act(async () => {
      const st = harness.container.findByTestId("scopes-share-toggle");
      if (st) clickEl(st);
    });
    await act(async () => {
      const expBtn = harness.container.findByTestId("scopes-share-export-btn");
      if (expBtn) clickEl(expBtn);
    });
    expect(revokeSpy).toHaveBeenCalledWith("blob:test-url-1");
    expect(harness.container.findByTestId("scopes-share-feedback")?.getAttribute("role")).toBe(
      "alert",
    );

    // Clipboard reject -> alert
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText: vi.fn(() => Promise.reject(new Error("denied"))) },
      configurable: true,
      writable: true,
    });
    await act(async () => {
      const copyBtn = harness.container.findByTestId("scopes-share-copy-btn");
      if (copyBtn) clickEl(copyBtn);
      await Promise.resolve();
    });
    expect(harness.container.findByTestId("scopes-share-feedback")?.getAttribute("role")).toBe(
      "alert",
    );

    // SemanticPaintPanel: FileReader generation guard + localStorage readback rollback
    vi.restoreAllMocks();
    const createdReaders: FakeReader[] = [];
    class FakeReader {
      result: unknown = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      abort = vi.fn(() => {
        this.onabort?.();
      });
      readAsText = vi.fn(() => {
        createdReaders.push(this);
      });
    }
    Object.defineProperty(globalThis, "FileReader", {
      value: FakeReader,
      configurable: true,
      writable: true,
    });

    await harness.render(
      createElement(SemanticPaintPanel, {
        projectId: "s4-paint",
        layerId: "s4-layer",
      }),
    );
    await act(async () => {
      const st = harness.container.findByTestId("semantic-paint-share-toggle-btn");
      if (st) clickEl(st);
    });
    const fileInput = harness.container.queryAll(
      (el) => el.tagName === "INPUT" && (el.type === "file" || el.getAttribute("type") === "file"),
    )[0];
    expect(fileInput).toBeDefined();

    // First select -> second select aborts first, stale onload ignored
    await act(async () => {
      getReactProps(fileInput).onChange?.({
        target: { files: [{ size: 100 }], value: "a.json" },
      });
      getReactProps(fileInput).onChange?.({
        target: { files: [{ size: 100 }], value: "b.json" },
      });
    });
    expect(createdReaders.length).toBe(2);
    expect(createdReaders[0].abort).toHaveBeenCalledTimes(1);
    await act(async () => {
      createdReaders[1].result = '{"fresh":true}';
      createdReaders[1].onload?.();
      createdReaders[0].result = '{"stale":true}';
      createdReaders[0].onload?.();
    });
    expect(harness.container.findByTestId("semantic-paint-import-textarea")?.value).toBe(
      '{"fresh":true}',
    );

    // Oversized file rejected before FileReader created
    await act(async () => {
      getReactProps(fileInput).onChange?.({
        target: { files: [{ size: 1_048_577 }], value: "big.json" },
      });
    });
    expect(createdReaders.length).toBe(2);
    expect(
      harness.container.findByTestId("semantic-paint-share-notice")?.getAttribute("role"),
    ).toBe("alert");

    // SemanticPaintPanel persistence readback failure rollback
    vi.spyOn(storage, "setItem").mockImplementation(() => {
      throw new Error("Quota");
    });
    await act(async () => {
      const rt = harness.container.findByTestId("semantic-paint-recipes-toggle-btn");
      if (rt) clickEl(rt);
    });
    const prName = harness.container.findByTestId("semantic-paint-recipe-name-input");
    const prSave = harness.container.findByTestId("semantic-paint-recipe-save-btn");
    if (prName && prSave) {
      await act(async () => {
        changeInput(prName, "書込失敗レシピ");
      });
      await act(async () => {
        clickEl(prSave);
      });
      expect(
        harness.container.findByTestId("semantic-paint-status-notice")?.getAttribute("role"),
      ).toBe("alert");
      expect(storage.getItem(SEMANTIC_PAINT_PRESETS_STORAGE_KEY)).toBeNull();
    }

    // Valid import schema sanity for SemanticPaintPanel
    vi.restoreAllMocks();
    const semImpTa = harness.container.findByTestId("semantic-paint-import-textarea");
    const semImpBtn = harness.container.findByTestId("semantic-paint-import-apply-btn");
    if (semImpTa && semImpBtn) {
      const emptyPack = JSON.stringify({
        format: SEMANTIC_PAINT_PACK_FORMAT,
        version: SEMANTIC_PAINT_PACK_VERSION,
        recipes: [],
      });
      await act(async () => {
        changeInput(semImpTa, emptyPack);
      });
      await act(async () => {
        clickEl(semImpBtn);
      });
      expect(semImpTa.getAttribute("aria-invalid")).toBe("true");
      expect(semImpTa.value).toBe(emptyPack);
    }
  });

  it("S5: 操作別マイクロタスクロック・onModeChange/onCapture例外ロールバック・StrictMode Undo/Redo整合", async () => {
    const modeSpy = vi.fn();
    await harness.render(
      createElement(
        StrictMode,
        null,
        createElement(VideoScopesPanel, { initialMode: "quad", onModeChange: modeSpy }),
      ),
    );
    const paradeTab = harness.container.queryAll(
      (el) => el.getAttribute("data-scope-mode") === "parade",
    )[0];
    const wfmTab = harness.container.queryAll(
      (el) => el.getAttribute("data-scope-mode") === "waveform",
    )[0];
    await act(async () => {
      clickEl(paradeTab);
      clickEl(paradeTab); // same tick double-click locked!
    });
    expect(modeSpy).toHaveBeenCalledTimes(1);
    expect(harness.container.findByTestId("scopes-history-count")?.textContent).toBe("1/50");

    await act(async () => {
      clickEl(wfmTab);
    });
    expect(modeSpy).toHaveBeenCalledTimes(2);
    modeSpy.mockClear();

    // StrictMode Undo double click -> runs ONCE (not doubled!)
    const undoBtn = harness.container.findByTestId("scopes-undo-btn");
    if (undoBtn) {
      await act(async () => {
        clickEl(undoBtn);
        clickEl(undoBtn);
      });
    }
    expect(modeSpy).toHaveBeenCalledTimes(1);
    expect(modeSpy).toHaveBeenCalledWith("parade");

    // onModeChange exception rolls back & shows role="alert"
    const throwingMode = vi.fn(() => {
      throw new Error("boom");
    });
    await harness.render(
      createElement(VideoScopesPanel, {
        initialMode: "quad",
        onModeChange: throwingMode,
      }),
    );
    const vecTab = harness.container.queryAll(
      (el) => el.getAttribute("data-scope-mode") === "vectorscope",
    )[0];
    await act(async () => {
      clickEl(vecTab);
    });
    expect(harness.container.findByTestId("scopes-panel-alert")?.getAttribute("role")).toBe(
      "alert",
    );
    expect(
      harness.container.findByTestId("video-scopes-panel")?.getAttribute("data-scope-active-mode"),
    ).toBe("quad");

    // SemanticPaintPanel: onCaptureLayerBaseRgba exception shows role="alert" + StrictMode Undo
    await harness.render(
      createElement(
        StrictMode,
        null,
        createElement(SemanticPaintPanel, {
          projectId: "s5-paint",
          layerId: "s5-layer",
          onCaptureLayerBaseRgba: () => {
            throw new Error("canvas lost");
          },
        }),
      ),
    );
    await act(async () => {
      const runBtn = harness.container.findByTestId("semantic-inspect-run-btn");
      if (runBtn) clickEl(runBtn);
    });
    expect(
      harness.container.findByTestId("semantic-paint-status-notice")?.getAttribute("role"),
    ).toBe("alert");
    expect(harness.container.findByTestId("semantic-paint-status-notice")?.textContent).toContain(
      "canvas lost",
    );

    // Same-tick double addSwatch creates only 1 swatch
    const beforeCount =
      semanticPaintActions.exportProjectSnapshot("s5-paint").palette.swatches.length;
    const addBtn = harness.container.findByTestId("semantic-add-swatch-btn");
    if (addBtn) {
      await act(async () => {
        clickEl(addBtn);
        clickEl(addBtn);
      });
    }
    expect(semanticPaintActions.exportProjectSnapshot("s5-paint").palette.swatches.length).toBe(
      beforeCount + 1,
    );
  });

  it("S6: useId() 一意化・重複耐性 React key・対象切替と同一対象更新保護・閉じたドロワーEscape非消費 & 複数ドロワーLIFO閉鎖", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    // Two instances simultaneously -> ZERO duplicate DOM id values
    await harness.render(
      createElement(
        "div",
        null,
        createElement(VideoScopesPanel, { targetLabel: "A" }),
        createElement(VideoScopesPanel, { targetLabel: "B" }),
        createElement(SemanticPaintPanel, { projectId: "p-a", layerId: "l-a" }),
        createElement(SemanticPaintPanel, { projectId: "p-b", layerId: "l-b" }),
      ),
    );
    // Open drawers on all 4 instances
    await act(async () => {
      for (const btn of harness.container.findAllByTestId("scopes-share-toggle")) clickEl(btn);
      for (const btn of harness.container.findAllByTestId("semantic-paint-share-toggle-btn")) {
        clickEl(btn);
      }
    });
    const allIds = harness.container
      .queryAll((el) => el.hasAttribute("id"))
      .map((el) => el.getAttribute("id") ?? "")
      .filter(Boolean);
    expect(new Set(allIds).size).toBe(allIds.length);
    const dupKeyWarnings = errorSpy.mock.calls.filter((args) =>
      String(args[0] ?? "").includes("same key"),
    );
    expect(dupKeyWarnings).toHaveLength(0);

    // Closed drawers do NOT register modal escape handler
    await harness.render(createElement(VideoScopesPanel, { targetLabel: "T1" }));
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Multiple drawers open simultaneously (compare + share) -> LIFO closes share FIRST, then compare!
    await act(async () => {
      const cmp = harness.container.findByTestId("scopes-compare-toggle");
      const share = harness.container.findByTestId("scopes-share-toggle");
      if (cmp) clickEl(cmp);
      if (share) clickEl(share);
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(harness.container.findByTestId("video-scopes-share-drawer")).toBeNull();
    expect(harness.container.findByTestId("video-scopes-compare-panel")).not.toBeNull();
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(harness.container.findByTestId("video-scopes-compare-panel")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // SemanticPaintPanel: multi-drawer LIFO Escape (share -> recipes -> none)
    await harness.render(
      createElement(SemanticPaintPanel, { projectId: "p-esc", layerId: "l-esc" }),
    );
    expect(hasActiveModalEscapeHandler()).toBe(false);
    await act(async () => {
      const rt = harness.container.findByTestId("semantic-paint-recipes-toggle-btn");
      const st = harness.container.findByTestId("semantic-paint-share-toggle-btn");
      if (rt) clickEl(rt);
      if (st) clickEl(st);
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(harness.container.findByTestId("semantic-paint-share-drawer")).toBeNull();
    expect(harness.container.findByTestId("semantic-paint-recipe-drawer")).not.toBeNull();
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(harness.container.findByTestId("semantic-paint-recipe-drawer")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Same-target external update preserves user draft; target switch resets transient error
    await harness.render(createElement(VideoScopesPanel, { targetLabel: "T1" }));
    await act(async () => {
      const pt = harness.container.findByTestId("scopes-presets-toggle");
      if (pt) clickEl(pt);
    });
    const nameEl = harness.container.findByTestId("scopes-preset-name-input");
    if (nameEl) {
      await act(async () => {
        changeInput(nameEl, "入力中ドラフト");
      });
    }
    await harness.render(createElement(VideoScopesPanel, { targetLabel: "T1", mode: "parade" }));
    expect(harness.container.findByTestId("scopes-preset-name-input")?.value).toBe(
      "入力中ドラフト",
    );

    const gainEl = harness.container.findByTestId("scope-gain-input");
    if (gainEl) {
      await act(async () => {
        changeInput(gainEl, "99");
      });
      expect(harness.container.findByTestId("scope-gain-error")).not.toBeNull();
    }
    await harness.render(createElement(VideoScopesPanel, { targetLabel: "T2", mode: "parade" }));
    expect(harness.container.findByTestId("scope-gain-error")).toBeNull();

    // SemanticPaintPanel: invalid semantic-add-hex-text draft cleared on projectId/layerId switch
    await harness.render(
      createElement(SemanticPaintPanel, { projectId: "sw-p1", layerId: "sw-l1" }),
    );
    const hexTxt = harness.container.findByTestId("semantic-add-hex-text");
    expect(hexTxt).not.toBeNull();
    if (hexTxt) {
      await act(async () => {
        changeInput(hexTxt, "#GGGGGG");
      });
      expect(hexTxt.getAttribute("aria-invalid")).toBe("true");
      expect(hexTxt.value).toBe("#GGGGGG");
    }
    await harness.render(
      createElement(SemanticPaintPanel, { projectId: "sw-p2", layerId: "sw-l2" }),
    );
    expect(harness.container.findByTestId("semantic-add-hex-text")?.value).toBe("#10B981");
    expect(
      harness.container.findByTestId("semantic-add-hex-text")?.getAttribute("aria-invalid"),
    ).toBe("false");
  });
});
