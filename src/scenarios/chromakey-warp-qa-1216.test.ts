import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactElement, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { ChromaKeyPanel } from "../features/keying/ChromaKeyPanel";
import {
  CHROMA_KEY_PRESET_PACK_SCHEMA,
  chromaKeyPresetActions,
} from "../features/keying/chromaKeyPresetStore";
import { createDefaultKeyerConfig, type KeyerConfig } from "../features/keying/keyerMath";
import { TextWarpTelopPanel } from "../features/photo/TextWarpTelopPanel";
import {
  createDefaultTextWarpTelopConfig,
  type TextWarpTelopConfig,
} from "../features/photo/textWarpTelopEngine";
import {
  clearTelopClipboard,
  TELOP_PACK_SCHEMA,
  TELOP_PRESET_STORAGE_KEY,
} from "../features/photo/textWarpTelopPresetStore";

class TestNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: TestDocument | null;
  parentNode: TestNode | null = null;
  childNodes: TestNode[] = [];
  constructor(nodeType: number, nodeName: string, ownerDocument: TestDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  get nextSibling(): TestNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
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
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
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
  get textContent(): string {
    return this.childNodes.map((n) => n.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v && this.ownerDocument) {
      this.appendChild(new TestText(String(v), this.ownerDocument));
    }
  }
  addEventListener() {}
  removeEventListener() {}
}

class TestText extends TestNode {
  data: string;
  constructor(text: string, ownerDocument: TestDocument) {
    super(3, "#text", ownerDocument);
    this.data = text;
  }
  get textContent() {
    return this.data;
  }
  set textContent(v: string) {
    this.data = String(v);
  }
  get nodeValue() {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = String(v);
  }
}

class TestElement extends TestNode {
  tagName: string;
  namespaceURI: string;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  get children(): TestElement[] {
    return this.childNodes.filter((n): n is TestElement => n instanceof TestElement);
  }
  checked = false;
  disabled = false;
  selectionStart: number | null = 0;
  selectionEnd: number | null = 0;
  onclickCount = 0;
  get options(): TestElement[] {
    return this.findAll((el) => el.tagName === "OPTION");
  }
  get selected(): boolean {
    return this.hasAttribute("selected");
  }
  set selected(v: boolean) {
    if (v) this.setAttribute("selected", "");
    else this.removeAttribute("selected");
  }
  get multiple(): boolean {
    return this.hasAttribute("multiple");
  }
  set multiple(v: boolean) {
    if (v) this.setAttribute("multiple", "");
    else this.removeAttribute("multiple");
  }
  constructor(tag: string, ownerDocument: TestDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, tag.toUpperCase(), ownerDocument);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
  }
  setAttribute(name: string, val: string) {
    const k = name.toLowerCase();
    const s = String(val);
    this.attrs.set(k, s);
    if (k === "value") this.value = s;
    if (k === "disabled") this.disabled = true;
    if (k === "checked") this.checked = true;
  }
  setAttributeNS(_ns: string | null, name: string, val: string) {
    this.setAttribute(name, val);
  }
  getAttribute(name: string): string | null {
    const k = name.toLowerCase();
    if (k === "value" && this.attrs.has("value")) return this.attrs.get("value") ?? null;
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(name: string) {
    const k = name.toLowerCase();
    this.attrs.delete(k);
    if (k === "disabled") this.disabled = false;
    if (k === "checked") this.checked = false;
  }
  hasAttribute(name: string) {
    return this.attrs.has(name.toLowerCase());
  }
  getAttributeNames() {
    return Array.from(this.attrs.keys());
  }
  click() {
    this.onclickCount += 1;
    const props = getReactProps(this);
    if (typeof props.onClick === "function" && !this.disabled) {
      props.onClick({ preventDefault() {}, stopPropagation() {}, currentTarget: this });
    }
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
    const props = getReactProps(this);
    if (typeof props.onFocus === "function") {
      props.onFocus({ currentTarget: this, target: this });
    }
  }
  blur() {
    if (this.ownerDocument?.activeElement === this) this.ownerDocument.activeElement = null;
    const props = getReactProps(this);
    if (typeof props.onBlur === "function") {
      props.onBlur({ currentTarget: this, target: this });
    }
  }
  getContext() {
    return null;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 160, height: 96, right: 160, bottom: 96, x: 0, y: 0 };
  }
  findAll(predicate: (el: TestElement) => boolean, acc: TestElement[] = []): TestElement[] {
    if (predicate(this)) acc.push(this);
    for (const child of this.childNodes) {
      if (child instanceof TestElement) child.findAll(predicate, acc);
    }
    return acc;
  }
  findByTestId(testId: string): TestElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === testId)[0] ?? null;
  }
  findAllByTestId(testId: string): TestElement[] {
    return this.findAll((el) => el.getAttribute("data-testid") === testId);
  }
}

class TestDocument extends TestNode {
  documentElement: TestElement;
  body: TestElement;
  activeElement: TestElement | null = null;
  lastCreatedAnchor: TestElement | null = null;
  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new TestElement("html", this);
    this.body = new TestElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string) {
    const el = new TestElement(tag, this);
    if (tag.toLowerCase() === "a") this.lastCreatedAnchor = el;
    return el;
  }
  createElementNS(ns: string, tag: string) {
    return new TestElement(tag, this, ns);
  }
  createTextNode(text: string) {
    return new TestText(String(text), this);
  }
  createComment(text: string) {
    return new TestText(`<!--${text}-->`, this);
  }
}

function getReactProps(el: TestElement): Record<string, (...args: unknown[]) => unknown> {
  const rec = el as unknown as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (key.startsWith("__reactProps$")) {
      return (rec[key] as Record<string, (...args: unknown[]) => unknown>) ?? {};
    }
  }
  return {};
}

async function fireClick(el: TestElement) {
  await act(async () => {
    const props = getReactProps(el);
    if (typeof props.onClick === "function" && !el.disabled) {
      props.onClick({ preventDefault() {}, stopPropagation() {}, currentTarget: el, target: el });
    }
  });
}

async function fireChange(el: TestElement, value: string) {
  el.value = value;
  await act(async () => {
    const props = getReactProps(el);
    if (typeof props.onChange === "function") {
      props.onChange({
        target: el,
        currentTarget: el,
        preventDefault() {},
        stopPropagation() {},
      });
    }
  });
}

async function fireFocus(el: TestElement) {
  await act(async () => {
    el.focus();
  });
}

async function fireBlur(el: TestElement) {
  await act(async () => {
    el.blur();
  });
}

async function fireKeyDown(
  el: TestElement,
  key: string,
  extra?: { isComposing?: boolean; keyCode?: number; repeat?: boolean },
) {
  let defaultPrevented = false;
  let propagationStopped = false;
  const nativeEvent = {
    isComposing: Boolean(extra?.isComposing),
    keyCode: extra?.keyCode ?? 0,
  };
  await act(async () => {
    const props = getReactProps(el);
    if (typeof props.onKeyDown === "function") {
      props.onKeyDown({
        key,
        repeat: Boolean(extra?.repeat),
        isComposing: nativeEvent.isComposing,
        keyCode: nativeEvent.keyCode,
        nativeEvent,
        target: el,
        currentTarget: el,
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          propagationStopped = true;
        },
      });
    }
  });
  return { defaultPrevented, propagationStopped };
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  let throwOnSet = false;
  let silentDropSet = false;
  let corruptAfterSet: ((key: string, value: string) => void) | null = null;
  let setCount = 0;
  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      setCount += 1;
      if (throwOnSet) throw new Error("QuotaExceededError");
      if (silentDropSet) return;
      map.set(key, String(value));
      corruptAfterSet?.(key, String(value));
    },
  };
  return {
    storage,
    map,
    getSetCount: () => setCount,
    resetSetCount: () => {
      setCount = 0;
    },
    setThrowOnSet: (v: boolean) => {
      throwOnSet = v;
    },
    setSilentDropSet: (v: boolean) => {
      silentDropSet = v;
    },
    setCorruptAfterSet: (fn: ((key: string, value: string) => void) | null) => {
      corruptAfterSet = fn;
    },
  };
}

function createHarness() {
  const doc = new TestDocument();
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const mem = createMemoryStorage();
  class TestShadowRoot {}
  class TestIFrameElement extends TestElement {}
  const winObj = {
    document: doc,
    localStorage: mem.storage,
    Node: TestNode,
    Element: TestElement,
    HTMLElement: TestElement,
    HTMLIFrameElement: TestIFrameElement,
    SVGElement: TestElement,
    ShadowRoot: TestShadowRoot,
    addEventListener() {},
    removeEventListener() {},
  };
  (doc as unknown as { defaultView: unknown }).defaultView = winObj;

  const saved: Array<[string, PropertyDescriptor | undefined]> = [];
  const install = (key: string, value: unknown) => {
    saved.push([key, Object.getOwnPropertyDescriptor(globalThis, key)]);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  install("window", winObj);
  install("document", doc);
  install("localStorage", mem.storage);
  install("sessionStorage", undefined);
  install("IS_REACT_ACT_ENVIRONMENT", true);
  install("HTMLElement", TestElement);
  install("HTMLIFrameElement", TestIFrameElement);
  install("SVGElement", TestElement);
  install("Element", TestElement);
  install("Node", TestNode);
  install("ShadowRoot", TestShadowRoot);

  let root: Root | null = null;
  return {
    doc,
    container,
    mem,
    async render(node: ReactElement) {
      await act(async () => {
        if (!root) root = createRoot(container as unknown as HTMLElement);
        root.render(node);
      });
    },
    async unmount() {
      await act(async () => {
        root?.unmount();
        root = null;
      });
    },
    restore() {
      for (const [key, desc] of saved.reverse()) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    },
  };
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function makeChromaPack(presets: unknown[], extra?: Record<string, unknown>): string {
  return JSON.stringify({
    schema: CHROMA_KEY_PRESET_PACK_SCHEMA,
    version: 1,
    exportedAt: "2026-12-24T00:00:00.000Z",
    presets,
    favoriteIds: [],
    ...extra,
  });
}

function makeTelopPack(styles: unknown[], extra?: Record<string, unknown>): string {
  return JSON.stringify({
    schema: TELOP_PACK_SCHEMA,
    version: 1,
    exportedAt: "2026-12-24T00:00:00.000Z",
    styles,
    favoriteIds: [],
    ...extra,
  });
}

function makeValidTelopStyle(name: string, id = "st-1", note = "メモ") {
  return {
    id,
    name,
    note,
    updatedAt: "2026-12-24T00:00:00.000Z",
    config: createDefaultTextWarpTelopConfig(),
  };
}

function ScopeSwitchHarness() {
  const [scope, setScope] = useState("clip-1");
  const [layerName, setLayerName] = useState("元レイヤー名");
  const [cfg, setCfg] = useState<TextWarpTelopConfig>(() => createDefaultTextWarpTelopConfig());
  return createElement(
    "div",
    null,
    createElement("button", {
      type: "button",
      "data-testid": "rename-layer",
      onClick: () => setLayerName("変更後名"),
    }),
    createElement("button", {
      type: "button",
      "data-testid": "ext-update",
      onClick: () => setCfg({ ...cfg, enabled: !cfg.enabled }),
    }),
    createElement("button", {
      type: "button",
      "data-testid": "switch-scope",
      onClick: () => setScope("clip-2"),
    }),
    createElement(TextWarpTelopPanel, {
      config: cfg,
      scopeKey: scope,
      layerName,
      onChange: (next) => setCfg(next),
    }),
  );
}

describe("Issue #1216: 背景透過切り抜き＆文字ワープ・袋文字パネル 深掘り UI/UX 品質強化", () => {
  let harness: ReturnType<typeof createHarness>;

  beforeEach(() => {
    harness = createHarness();
    chromaKeyPresetActions.resetAllForTests();
    clearTelopClipboard();
  });

  afterEach(async () => {
    await harness.unmount();
    chromaKeyPresetActions.resetAllForTests();
    clearTelopClipboard();
    harness.restore();
    vi.restoreAllMocks();
  });

  it("シナリオ 1: 10px 未満フォント・truncate・maxLength・半透明 disabled・直色クラスが 0 件で、disabled 時は全操作要素が無効化される", () => {
    const chromaSrc = readFileSync(
      resolve(process.cwd(), "src/features/keying/ChromaKeyPanel.tsx"),
      "utf8",
    );
    const warpSrc = readFileSync(
      resolve(process.cwd(), "src/features/photo/TextWarpTelopPanel.tsx"),
      "utf8",
    );
    for (const [name, src] of [
      ["ChromaKeyPanel", chromaSrc],
      ["TextWarpTelopPanel", warpSrc],
    ] as const) {
      expect(src, `${name}: no truncate`).not.toContain("truncate");
      expect(src, `${name}: no HTML maxLength`).not.toMatch(/maxLength\s*=/);
      expect(src, `${name}: no sub-10px`).not.toMatch(/text-\[(?:[0-9](?:\.[0-9]+)?px)\]/);
      expect(src, `${name}: no fractional px`).not.toMatch(/text-\[[0-9]+\.[0-9]+px\]/);
      expect(src, `${name}: no translucent disabled`).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
      expect(src, `${name}: no hardcoded white/black utility`).not.toMatch(
        /(?:bg|border|text)-(?:white|black)\b/,
      );
      expect(src, `${name}: uses break-words`).toContain("break-words");
      expect(src, `${name}: uses useId`).toContain("useId()");
    }

    const chromaHtml = renderToStaticMarkup(
      createElement(ChromaKeyPanel, { disabled: true, defaultExchangeOpen: true }),
    );
    expect(chromaHtml).toContain("disabled:opacity-100");
    expect(chromaHtml).toContain("keyer-download-json-button");
    const warpHtml = renderToStaticMarkup(
      createElement(TextWarpTelopPanel, {
        config: createDefaultTextWarpTelopConfig(),
        disabled: true,
        onChange: () => {},
      }),
    );
    expect(warpHtml).toContain("disabled:opacity-100");
  });

  it("シナリオ 2: IME 変換保護・編集キー伝播遮断・e.repeat 長押し保護・capture 経路 Escape の LIFO 優先順が機能する", async () => {
    const onChange = vi.fn();
    await harness.render(
      createElement(
        "div",
        null,
        createElement(ChromaKeyPanel, { defaultExchangeOpen: true, onChange }),
        createElement(TextWarpTelopPanel, {
          config: createDefaultTextWarpTelopConfig(),
          onChange: () => {},
        }),
      ),
    );
    // テロップの共有ドロワーも開く（LIFO 最上位 = テロップ、下位 = クロマ）
    const telopShareToggle = harness.container.findByTestId("telop-share-toggle-btn");
    expect(telopShareToggle).not.toBeNull();
    await fireClick(telopShareToggle!);
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // クロマの HEX 欄へ不正値を入れて IME 変換中 Enter/Escape は無視される
    const hexInput = harness.container.findByTestId("keyer-color-hex-input")!;
    await fireFocus(hexInput);
    await fireChange(hexInput, "zzzz");
    const imeEnter = await fireKeyDown(hexInput, "Enter", { isComposing: true, keyCode: 229 });
    expect(imeEnter.defaultPrevented).toBe(false);
    expect(harness.container.findByTestId("keyer-color-hex-error")).toBeNull();
    const imeEsc = await fireKeyDown(hexInput, "Escape", { isComposing: true, keyCode: 229 });
    expect(imeEsc.defaultPrevented).toBe(false);
    expect(hexInput.value).toBe("zzzz");

    // 非変換時 Delete は親へ伝播しない
    const delRes = await fireKeyDown(hexInput, "Delete");
    expect(delRes.propagationStopped).toBe(true);

    // repeat Enter は抑止される
    const repeatEnter = await fireKeyDown(hexInput, "Enter", { repeat: true });
    expect(repeatEnter.defaultPrevented).toBe(true);
    expect(harness.container.findByTestId("keyer-color-hex-error")).toBeNull();

    // テロップの名前欄に下書き入力中に capture 経路 Escape → 1回目は下書き消去のみ、2回目でテロップのドロワー閉鎖、
    // 3回目はクロマの HEX 欄がフォーカス＋下書き保持中なので HEX 下書き復帰のみ、4回目でクロマのドロワー閉鎖
    const telopName = harness.container.findByTestId("telop-style-name-input")!;
    await fireFocus(telopName);
    await fireChange(telopName, "編集中スタイル");
    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(telopName.value).toBe("");
    expect(harness.container.findByTestId("telop-share-drawer")).not.toBeNull();

    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(harness.container.findByTestId("telop-share-drawer")).toBeNull();
    expect(harness.container.findByTestId("keyer-exchange-drawer")).not.toBeNull();

    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(hexInput.value).toBe("#00b140");
    expect(harness.container.findByTestId("keyer-exchange-drawer")).not.toBeNull();

    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(harness.container.findByTestId("keyer-exchange-drawer")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });

  it("シナリオ 3: HEX 生文字列下書き・全角正規化・不正入力の Enter/blur/Escape 表・UTF-16 上限と制御文字・同名上書き警告を検証する", async () => {
    const onCommit = vi.fn();
    await harness.render(createElement(ChromaKeyPanel, { onCommit }));

    const hexInput = harness.container.findByTestId("keyer-color-hex-input")!;
    // 全角シャープ＋3桁を正規化して確定
    await fireFocus(hexInput);
    await fireChange(hexInput, "＃Ｆ０Ａ");
    expect(hexInput.value).toBe("＃Ｆ０Ａ");
    await fireKeyDown(hexInput, "Enter");
    expect(onCommit).toHaveBeenCalled();
    expect(onCommit.mock.calls.at(-1)?.[0].keyColorHex).toBe("#ff00aa");
    expect(hexInput.value).toBe("#ff00aa");

    // 不正値 Enter → 下書き保持 + aria-invalid + role=alert + キー色不変
    const commitCountBefore = onCommit.mock.calls.length;
    await fireFocus(hexInput);
    await fireChange(hexInput, "bad-hex");
    await fireKeyDown(hexInput, "Enter");
    expect(hexInput.value).toBe("bad-hex");
    expect(hexInput.getAttribute("aria-invalid")).toBe("true");
    expect(harness.container.findByTestId("keyer-color-hex-error")?.getAttribute("role")).toBe(
      "alert",
    );
    expect(onCommit.mock.calls.length).toBe(commitCountBefore);

    // 不正値 blur → 直前有効色へ復帰（下書きクリア）＋ aria-invalid 解除 ＋ alert は残す
    await fireBlur(hexInput);
    expect(hexInput.value).toBe("#ff00aa");
    expect(hexInput.getAttribute("aria-invalid")).toBeNull();
    expect(harness.container.findByTestId("keyer-color-hex-error")).not.toBeNull();

    // UTF-16 長上限超過と制御文字拒否（名前・検索）
    const nameInput = harness.container.findByTestId("keyer-preset-name-input")!;
    await fireChange(nameInput, "あ".repeat(61));
    await fireClick(harness.container.findByTestId("keyer-preset-save-button")!);
    expect(nameInput.getAttribute("aria-invalid")).toBe("true");
    expect(harness.container.findByTestId("keyer-preset-name-error")?.getAttribute("role")).toBe(
      "alert",
    );

    await fireChange(nameInput, "正常\u0007名");
    await fireClick(harness.container.findByTestId("keyer-preset-save-button")!);
    expect(harness.container.findByTestId("keyer-preset-name-error")).not.toBeNull();

    const searchInput = harness.container.findByTestId("keyer-preset-search-input")!;
    await fireChange(searchInput, "x".repeat(121));
    expect(searchInput.getAttribute("aria-invalid")).toBe("true");
    expect(harness.container.findByTestId("keyer-preset-search-error")?.getAttribute("role")).toBe(
      "alert",
    );

    // テロップ: 同名上書き事前案内
    await harness.unmount();
    await harness.render(
      createElement(TextWarpTelopPanel, {
        config: createDefaultTextWarpTelopConfig(),
        onChange: () => {},
      }),
    );
    const tName = harness.container.findByTestId("telop-style-name-input")!;
    await fireChange(tName, "赤見出し");
    await fireClick(harness.container.findByTestId("telop-style-save-btn")!);
    await fireChange(tName, "赤見出し");
    expect(harness.container.findByTestId("telop-overwrite-warning")).not.toBeNull();
  });

  it("シナリオ 4: JSON 厳密検証（1 MiB/深さ/汚染キー/キー制御文字/1e309/重複/0件）・永続化失敗ロールバック・clipboard 未定義/DL 例外を検証する", async () => {
    await harness.render(createElement(ChromaKeyPanel, { defaultExchangeOpen: true }));
    const importArea = harness.container.findByTestId("keyer-import-json-textarea")!;
    const importBtn = harness.container.findByTestId("keyer-import-json-button")!;

    const validPreset = {
      id: "p1",
      name: "撮影A",
      note: "prototype向け調整",
      params: createDefaultKeyerConfig(),
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    };

    const rejectCases: Array<[string, string]> = [
      ["1 MiB 超過", makeChromaPack([validPreset], { pad: "あ".repeat(400_000) })],
      ["深さ 17 超過", `${'{"a":'.repeat(17)}1${"}".repeat(17)}`],
      [
        "プロトタイプ汚染キー",
        '{"schema":"shitateya.chroma-key-presets","presets":[],"__proto__":{"x":1}}',
      ],
      ["キー制御文字", '{"schema":"shitateya.chroma-key-presets","bad\u0000key":1,"presets":[]}'],
      [
        "非有限 1e309",
        '{"schema":"shitateya.chroma-key-presets","presets":[{"name":"a","params":{"similarity":1e309}}]}',
      ],
      ["0件", makeChromaPack([])],
      ["JSON 内重複名", makeChromaPack([validPreset, { ...validPreset, id: "p2" }])],
    ];
    for (const [label, json] of rejectCases) {
      await fireChange(importArea, json);
      await fireClick(importBtn);
      expect(importArea.getAttribute("aria-invalid"), label).toBe("true");
      expect(importArea.value, `${label}: draft preserved`).toBe(json);
      expect(
        harness.container.findByTestId("keyer-import-error")?.getAttribute("role"),
        label,
      ).toBe("alert");
    }

    // 値内 "prototype" 文字列は誤拒否しない
    await fireChange(importArea, makeChromaPack([validPreset]));
    await fireClick(importBtn);
    expect(importArea.getAttribute("aria-invalid")).toBeNull();
    expect(harness.container.findByTestId("keyer-exchange-feedback")?.getAttribute("role")).toBe(
      "status",
    );

    // 書き出し→clipboard 未定義で偽成功しない
    const origNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      writable: true,
      value: {},
    });
    try {
      await fireClick(harness.container.findByTestId("keyer-export-json-button")!);
      await fireClick(harness.container.findByTestId("keyer-copy-json-button")!);
      expect(harness.container.findByTestId("keyer-exchange-feedback")?.getAttribute("role")).toBe(
        "alert",
      );
    } finally {
      if (origNav) Object.defineProperty(globalThis, "navigator", origNav);
    }

    // DL: 正常開始文言（「保存しました」禁止）と URL 例外時の即時 revoke
    const origCreateUrl = URL.createObjectURL;
    const origRevokeUrl = URL.revokeObjectURL;
    const revoked: string[] = [];
    URL.createObjectURL = vi.fn(() => "blob:mock-1");
    URL.revokeObjectURL = vi.fn((u: string) => {
      revoked.push(u);
    });
    try {
      await fireClick(harness.container.findByTestId("keyer-download-json-button")!);
      const fbText = harness.container.findByTestId("keyer-exchange-feedback")?.textContent ?? "";
      expect(fbText).toContain("ダウンロードを開始しました");
      expect(fbText).not.toContain("保存しました");

      // anchor.click 例外で即時 revoke
      const origCreateEl = harness.doc.createElement.bind(harness.doc);
      harness.doc.createElement = (tag: string) => {
        const el = origCreateEl(tag);
        if (tag === "a") {
          el.click = () => {
            throw new Error("blocked");
          };
        }
        return el;
      };
      await fireClick(harness.container.findByTestId("keyer-download-json-button")!);
      expect(revoked).toContain("blob:mock-1");
      expect(harness.container.findByTestId("keyer-exchange-feedback")?.getAttribute("role")).toBe(
        "alert",
      );
    } finally {
      URL.createObjectURL = origCreateUrl;
      URL.revokeObjectURL = origRevokeUrl;
    }

    // localStorage サイレント失敗（読み返し不一致）→ ロールバック & alert
    harness.mem.setSilentDropSet(true);
    await fireChange(harness.container.findByTestId("keyer-preset-name-input")!, "失敗テスト");
    await fireClick(harness.container.findByTestId("keyer-preset-save-button")!);
    expect(harness.container.findByTestId("keyer-preset-feedback")?.getAttribute("role")).toBe(
      "alert",
    );
    expect(harness.container.findAllByTestId("keyer-custom-preset-item")).toHaveLength(1);
    harness.mem.setSilentDropSet(false);
  });

  it("シナリオ 5 & 6: コールバック例外補償ロールバック・StrictMode 1回保存・テロップ複数マウント消失更新防止・scopeKey 切替初期化と外部更新下書き保護", async () => {
    // 5-2: onCommit 例外時に onChange(prev) 補償呼び出し & role=alert
    const calls: Array<{ type: string; hex: string }> = [];
    let shouldThrowCommit = true;
    const baseCfg = createDefaultKeyerConfig();
    await harness.render(
      createElement(ChromaKeyPanel, {
        value: baseCfg,
        onChange: (next) => calls.push({ type: "change", hex: next.keyColorHex }),
        onCommit: () => {
          if (shouldThrowCommit) throw new Error("commit-boom");
        },
      }),
    );
    await fireClick(harness.container.findByTestId("keyer-invert-toggle")!);
    expect(harness.container.findByTestId("keyer-preset-feedback")?.getAttribute("role")).toBe(
      "alert",
    );
    expect(calls.at(-1)?.hex).toBe(baseCfg.keyColorHex);
    shouldThrowCommit = false;

    // 5-4 & 6-1: StrictMode 配下のテロップ 2 枚同時表示で保存 1 回 & 消失更新防止
    await harness.unmount();
    harness.mem.resetSetCount();
    const cfgA = createDefaultTextWarpTelopConfig();
    await harness.render(
      createElement(
        StrictMode,
        null,
        createElement(
          "div",
          null,
          createElement(TextWarpTelopPanel, {
            config: cfgA,
            scopeKey: "layer-A",
            layerName: "見出しA",
            onChange: () => {},
          }),
          createElement(TextWarpTelopPanel, {
            config: cfgA,
            scopeKey: "layer-B",
            layerName: "見出しB",
            onChange: () => {},
          }),
        ),
      ),
    );
    const names = harness.container.findAllByTestId("telop-style-name-input");
    const saves = harness.container.findAllByTestId("telop-style-save-btn");
    await fireChange(names[0], "Aのスタイル");
    await fireClick(saves[0]);
    expect(harness.mem.getSetCount()).toBe(1);
    await fireChange(names[1], "Bのスタイル");
    await fireClick(saves[1]);
    expect(harness.mem.getSetCount()).toBe(2);
    const stored = JSON.parse(harness.mem.map.get(TELOP_PRESET_STORAGE_KEY) ?? "{}") as {
      styles: Array<{ name: string }>;
    };
    expect(stored.styles.map((s) => s.name).sort()).toEqual(["Aのスタイル", "Bのスタイル"].sort());

    // 6-2 & 6-3: scopeKey 指定時は layerName リネームで初期化せず、scopeKey 切替で全初期化
    await harness.unmount();
    await harness.render(createElement(ScopeSwitchHarness));
    const draftInput = harness.container.findByTestId("telop-style-name-input")!;
    await fireChange(draftInput, "編集中メモ");
    await fireClick(harness.container.findByTestId("rename-layer")!);
    expect(draftInput.value).toBe("編集中メモ");
    await fireClick(harness.container.findByTestId("ext-update")!);
    expect(draftInput.value).toBe("編集中メモ");
    await fireClick(harness.container.findByTestId("switch-scope")!);
    expect(draftInput.value).toBe("");

    // 6-1: テロップ共有 JSON 厳密拒否（値内 "prototype" は通過、キー __proto__ は拒否）
    await fireClick(harness.container.findByTestId("telop-share-toggle-btn")!);
    const telopShare = harness.container.findByTestId("telop-share-textarea")!;
    await fireChange(
      telopShare,
      makeTelopPack([makeValidTelopStyle("ok", "id-1", "prototype説明")]),
    );
    await fireClick(harness.container.findByTestId("telop-import-btn")!);
    expect(telopShare.getAttribute("aria-invalid")).toBeNull();
    await fireChange(
      telopShare,
      '{"schema":"shitateya.textWarpTelopStyles.v1","styles":[],"constructor":{}}',
    );
    await fireClick(harness.container.findByTestId("telop-import-btn")!);
    expect(telopShare.getAttribute("aria-invalid")).toBe("true");
    await flushMicrotasks();
  });

  it("シナリオ 5-1: ChromaKeyPanel の同一マイクロタスク連打（同 op・同対象）を抑止し、Undo 履歴を二重積載しない", async () => {
    const onCommit = vi.fn();
    let current: KeyerConfig = createDefaultKeyerConfig();
    await harness.render(
      createElement(ChromaKeyPanel, {
        value: current,
        onChange: (next) => {
          current = next;
        },
        onCommit: (next) => onCommit(next),
      }),
    );
    const bluePreset = harness.container.findAll(
      (el) => el.getAttribute("data-keyer-preset") === "blue_screen",
    )[0]!;
    await act(async () => {
      bluePreset.click();
      bluePreset.click();
    });
    expect(onCommit).toHaveBeenCalledTimes(1);
    await flushMicrotasks();
  });

  it("監査回帰: rename 永続化失敗ロールバック・全件無効拒否・書出失敗時クリア・disabled 遷移保護・useId 一意性", async () => {
    // 1. テロップ: 全件無効要素（null/空名）を拒否
    await harness.render(
      createElement(TextWarpTelopPanel, {
        config: createDefaultTextWarpTelopConfig(),
        onChange: () => {},
      }),
    );
    await fireClick(harness.container.findByTestId("telop-share-toggle-btn")!);
    const shareArea = harness.container.findByTestId("telop-share-textarea")!;
    await fireChange(shareArea, makeTelopPack([null, { id: "x", name: "   " }]));
    await fireClick(harness.container.findByTestId("telop-import-btn")!);
    expect(shareArea.getAttribute("aria-invalid")).toBe("true");
    expect(harness.container.findByTestId("telop-share-error")?.getAttribute("role")).toBe("alert");

    // 2. テロップ: まず 1 件保存 → rename 取込の永続化サイレント失敗を検知してロールバック＆alert 1 件
    await fireChange(harness.container.findByTestId("telop-style-name-input")!, "重複対象");
    await fireClick(harness.container.findByTestId("telop-style-save-btn")!);
    // 書出成功 → 削除 → 書出失敗時に複製/ファイル保存ボタンが無効化される
    await fireClick(harness.container.findByTestId("telop-export-btn")!);
    expect(harness.container.findByTestId("telop-copy-json-btn")?.disabled).toBe(false);
    const delBtn = harness.container.findAll(
      (el) => el.getAttribute("aria-label") === "重複対象を削除",
    )[0]!;
    await fireClick(delBtn);
    await fireClick(harness.container.findByTestId("telop-export-btn")!);
    expect(harness.container.findByTestId("telop-copy-json-btn")?.disabled).toBe(true);
    expect(harness.container.findByTestId("telop-download-json-btn")?.disabled).toBe(true);

    // 再度 1 件保存して rename ポリシー + 永続化サイレント失敗
    await fireChange(harness.container.findByTestId("telop-style-name-input")!, "重複対象");
    await fireClick(harness.container.findByTestId("telop-style-save-btn")!);
    await fireClick(harness.container.findByTestId("telop-dup-policy-rename")!);
    await fireChange(shareArea, makeTelopPack([makeValidTelopStyle("重複対象", "imp-1")]));
    harness.mem.setSilentDropSet(true);
    await fireClick(harness.container.findByTestId("telop-import-btn")!);
    harness.mem.setSilentDropSet(false);
    expect(harness.container.findByTestId("telop-share-error")?.getAttribute("role")).toBe("alert");
    expect(harness.container.findByTestId("telop-feedback")).toBeNull();
    expect(harness.container.findAllByTestId("telop-style-card")).toHaveLength(1);

    // 3. クロマ: disabled 化時の blur で下書き保持 & Escape で即ドロワー閉鎖
    await harness.unmount();
    await harness.render(
      createElement(ChromaKeyPanel, { defaultExchangeOpen: true, disabled: false }),
    );
    const hexInput = harness.container.findByTestId("keyer-color-hex-input")!;
    await fireFocus(hexInput);
    await fireChange(hexInput, "#abc");
    await harness.render(
      createElement(ChromaKeyPanel, { defaultExchangeOpen: true, disabled: true }),
    );
    await fireBlur(hexInput);
    expect(hexInput.value).toBe("#abc");
    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(harness.container.findByTestId("keyer-exchange-drawer")).toBeNull();
    expect(hexInput.value).toBe("#abc");

    // 4. 2 パネル同時マウントで id 属性衝突ゼロ
    await harness.unmount();
    await harness.render(
      createElement(
        "div",
        null,
        createElement(ChromaKeyPanel, { defaultExchangeOpen: true }),
        createElement(ChromaKeyPanel, { defaultExchangeOpen: true }),
      ),
    );
    const ids = harness.container
      .findAll((el) => el.hasAttribute("id"))
      .map((el) => el.getAttribute("id") ?? "");
    expect(new Set(ids).size).toBe(ids.length);
  });
});
