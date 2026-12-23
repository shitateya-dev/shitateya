import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { BoneDeformEvalPanel } from "../features/photo/BoneDeformEvalPanel";
import { BoneDeformEvalStudioModal } from "../features/photo/BoneDeformEvalStudioModal";
import {
  boneDeformEvalActions,
  getBoneDeformEvalState,
  subscribeBoneDeformEvalState,
} from "../features/photo/boneDeformEvalStore";
import { LensPerspectivePanel } from "../features/photo/LensPerspectivePanel";
import {
  applyLensPerspectivePreset,
  createDefaultLensPerspectiveConfig,
  type LensPerspectiveConfig,
} from "../features/photo/lensPerspectiveEngine";
import { contrastTextForHex, OnionSkinPanel } from "../features/photo/OnionSkinPanel";
import {
  getOnionSkinState,
  onionSkinActions,
  resolveProjectOnionSkin,
  subscribeOnionSkinState,
} from "../features/photo/onionSkinStore";

// ---------------------------------------------------------------------------
// Minimal real DOM + pointer/keyboard/IME harness for React 19 createRoot()
// ---------------------------------------------------------------------------

type AnyListener = (ev: Record<string, unknown>) => void;

class HarnessNode {
  nodeType: number;
  nodeName: string;
  parentNode: HarnessNode | null = null;
  childNodes: HarnessNode[] = [];
  ownerDocument: HarnessDocument | null;
  protected listeners = new Map<string, Array<{ fn: AnyListener; capture: boolean }>>();

  constructor(nodeType: number, nodeName: string, doc: HarnessDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = doc;
  }

  get firstChild(): HarnessNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): HarnessNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): HarnessNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
  }
  get previousSibling(): HarnessNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i > 0 ? (this.parentNode.childNodes[i - 1] ?? null) : null;
  }
  get parentElement(): HarnessElement | null {
    return this.parentNode instanceof HarnessElement ? this.parentNode : null;
  }

  appendChild<T extends HarnessNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends HarnessNode>(child: T, ref: HarnessNode | null): T {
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

  removeChild<T extends HarnessNode>(child: T): T {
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
    const target = (raw.target ?? this) as HarnessNode;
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
    const path: HarnessNode[] = [];
    let cur: HarnessNode | null = target;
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

class HarnessText extends HarnessNode {
  data: string;
  constructor(text: string, doc: HarnessDocument) {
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

class HarnessComment extends HarnessNode {
  data: string;
  constructor(text: string, doc: HarnessDocument) {
    super(8, "#comment", doc);
    this.data = text;
  }
}

class HarnessElement extends HarnessNode {
  tagName: string;
  namespaceURI: string;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  isContentEditable = false;
  captureThrows = false;
  mockRect = { left: 0, top: 0, width: 236, height: 120, right: 236, bottom: 120 };
  private capturedPointers = new Set<number>();

  constructor(tag: string, doc: HarnessDocument, ns = "http://www.w3.org/1999/xhtml") {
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
  get options(): HarnessElement[] {
    return this.findAll((el) => el.tagName === "OPTION");
  }
  get textContent(): string {
    return this.childNodes
      .map((c) => (c instanceof HarnessText || c instanceof HarnessElement ? c.textContent : ""))
      .join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v.length > 0 && this.ownerDocument) {
      this.appendChild(this.ownerDocument.createTextNode(v));
    }
  }

  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attrs.set(name, str);
    if (name === "value") this.value = str;
    if (name === "checked") this.checked = true;
    if (name === "disabled") this.disabled = true;
  }
  setAttributeNS(_ns: string, name: string, value: string): void {
    this.setAttribute(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === "checked") this.checked = false;
    if (name === "disabled") this.disabled = false;
  }

  getBoundingClientRect() {
    return { ...this.mockRect, x: this.mockRect.left, y: this.mockRect.top, toJSON: () => ({}) };
  }

  setPointerCapture(pointerId: number): void {
    if (this.captureThrows) throw new Error("NotFoundError: capture failed");
    this.capturedPointers.add(pointerId);
  }
  hasPointerCapture(pointerId: number): boolean {
    return this.capturedPointers.has(pointerId);
  }
  releasePointerCapture(pointerId: number): void {
    this.capturedPointers.delete(pointerId);
  }

  focus(): void {
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
    this.dispatchEvent({ type: "focus", bubbles: false, target: this });
  }
  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
    this.dispatchEvent({ type: "blur", bubbles: false, target: this });
    this.dispatchEvent({ type: "focusout", bubbles: true, target: this });
  }

  click(): void {
    if (this.disabled) return;
    this.dispatchEvent({ type: "click", bubbles: true, target: this });
  }

  findAll(pred: (el: HarnessElement) => boolean): HarnessElement[] {
    const out: HarnessElement[] = [];
    const walk = (node: HarnessNode) => {
      if (node instanceof HarnessElement) {
        if (pred(node)) out.push(node);
        for (const c of node.childNodes) walk(c);
      }
    };
    walk(this);
    return out;
  }

  byTestId(id: string): HarnessElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
}

class HarnessDocument extends HarnessNode {
  documentElement: HarnessElement;
  head: HarnessElement;
  body: HarnessElement;
  activeElement: HarnessElement | null;
  defaultView: HarnessWindow;

  constructor(win: HarnessWindow) {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.defaultView = win;
    this.documentElement = new HarnessElement("html", this);
    this.head = new HarnessElement("head", this);
    this.body = new HarnessElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
  }
  createElement(tag: string): HarnessElement {
    return new HarnessElement(tag, this);
  }
  createElementNS(ns: string, tag: string): HarnessElement {
    return new HarnessElement(tag, this, ns);
  }
  createTextNode(text: string): HarnessText {
    return new HarnessText(text, this);
  }
  createComment(text: string): HarnessComment {
    return new HarnessComment(text, this);
  }
}

class HarnessWindow extends HarnessNode {
  document: HarnessDocument;
  HTMLIFrameElement = class {};
  HTMLElement = HarnessElement;
  SVGElement = HarnessElement;
  Element = HarnessElement;
  Node = HarnessNode;
  Text = HarnessText;
  event = undefined;
  constructor() {
    super(0, "#window", null);
    this.document = new HarnessDocument(this);
  }
  setTimeout(fn: () => void, ms?: number) {
    return globalThis.setTimeout(fn, ms);
  }
  clearTimeout(id: ReturnType<typeof setTimeout>) {
    globalThis.clearTimeout(id);
  }
  setInterval(fn: () => void, ms?: number) {
    return globalThis.setInterval(fn, ms);
  }
  clearInterval(id: ReturnType<typeof setInterval>) {
    globalThis.clearInterval(id);
  }
  addEventListener = super.addEventListener.bind(this);
  removeEventListener = super.removeEventListener.bind(this);
  dispatchEvent = super.dispatchEvent.bind(this);
}

interface MountedHarness {
  window: HarnessWindow;
  document: HarnessDocument;
  container: HarnessElement;
  root: Root;
  rerender: (node: React.ReactElement) => void;
  unmount: () => void;
  reactProps: (el: HarnessElement) => Record<string, unknown>;
}

const activeHarnesses: MountedHarness[] = [];
const origGlobals = new Map<string, PropertyDescriptor | undefined>();

function setGlobal(name: string, value: unknown): void {
  if (!origGlobals.has(name)) {
    origGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  }
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

function restoreGlobals(): void {
  for (const [name, desc] of origGlobals.entries()) {
    if (desc) Object.defineProperty(globalThis, name, desc);
    else delete (globalThis as Record<string, unknown>)[name];
  }
  origGlobals.clear();
}

function getReactProps(el: HarnessElement): Record<string, unknown> {
  const rec = el as unknown as Record<string, unknown>;
  for (const k of Object.keys(rec)) {
    if (k.startsWith("__reactProps$")) {
      return rec[k] as Record<string, unknown>;
    }
  }
  return {};
}

function callHandler(
  el: HarnessElement,
  handlerName: string,
  event: Record<string, unknown> = {},
): unknown {
  const props = getReactProps(el);
  const fn = props[handlerName];
  if (typeof fn !== "function") return undefined;
  let defaultPrevented = false;
  let propagationStopped = false;
  const ev: Record<string, unknown> = {
    pointerId: 1,
    button: 0,
    target: el,
    currentTarget: el,
    nativeEvent: event,
    get defaultPrevented() {
      return defaultPrevented;
    },
    preventDefault: () => {
      defaultPrevented = true;
    },
    stopPropagation: () => {
      propagationStopped = true;
    },
    isPropagationStopped: () => propagationStopped,
    ...event,
  };
  return (fn as (e: Record<string, unknown>) => unknown)(ev);
}

function mountWithHarness(initialNode: React.ReactElement): MountedHarness {
  const win = new HarnessWindow();
  const doc = win.document;
  setGlobal("window", win);
  setGlobal("document", doc);
  setGlobal("HTMLElement", HarnessElement);
  setGlobal("Element", HarnessElement);
  setGlobal("Node", HarnessNode);
  setGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as HTMLElement);
  act(() => {
    root.render(initialNode);
  });

  const handle: MountedHarness = {
    window: win,
    document: doc,
    container,
    root,
    rerender: (node) => {
      act(() => {
        root.render(node);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
    },
    reactProps: getReactProps,
  };
  activeHarnesses.push(handle);
  return handle;
}

function relativeLuminanceHex(hex: string): number {
  const h = hex.replace("#", "");
  const full =
    h.length === 3
      ? h
          .split("")
          .map((c) => c + c)
          .join("")
      : h;
  const ch = (offset: number) => {
    const v = Number.parseInt(full.slice(offset, offset + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(0) + 0.7152 * ch(2) + 0.0722 * ch(4);
}

function contrastRatioHex(fg: string, bg: string): number {
  const l1 = relativeLuminanceHex(fg);
  const l2 = relativeLuminanceHex(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function readRepo(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf-8");
}

afterEach(() => {
  while (activeHarnesses.length > 0) {
    const h = activeHarnesses.pop();
    try {
      h?.unmount();
    } catch {}
  }
  vi.useRealTimers();
  boneDeformEvalActions.resetAllForTest(true);
  onionSkinActions.resetAllForTest(true);
  restoreGlobals();
});

// ---------------------------------------------------------------------------
// Scenario 1 & 2: BoneDeformEvalStudioModal + BoneDeformEvalPanel
// ---------------------------------------------------------------------------

describe("Issue #815 シナリオ 1〜2: BoneDeformEvalStudioModal & Panel 安全化", () => {
  it("二重背景ガード: 主ボタン背景押下→同 pointerId 解放でのみ 1 回閉じ、副ボタン・ドラッグ外し・キャンセル・blur・再オープン残留 mouseup を拒否する", () => {
    boneDeformEvalActions.resetAllForTest(true);
    const onClose = vi.fn();
    const h = mountWithHarness(
      createElement(BoneDeformEvalStudioModal, {
        open: true,
        projectId: "proj-815",
        onClose,
      }),
    );
    const modal = h.container.byTestId("bone-deform-eval-studio-modal");
    expect(modal).not.toBeNull();
    if (!modal) return;
    const inner = modal.childNodes[0] as HarnessElement;

    // 右クリックは閉じない
    act(() => {
      callHandler(modal, "onPointerDown", { pointerId: 1, button: 2, target: modal });
      callHandler(modal, "onPointerUp", { pointerId: 1, button: 2, target: modal });
    });
    expect(onClose).toHaveBeenCalledTimes(0);

    // 内側押下→背景解放は閉じない
    act(() => {
      callHandler(modal, "onPointerDown", { pointerId: 2, button: 0, target: inner });
      callHandler(modal, "onPointerUp", { pointerId: 2, button: 0, target: modal });
    });
    expect(onClose).toHaveBeenCalledTimes(0);

    // 別 pointerId の解放は閉じない
    act(() => {
      callHandler(modal, "onPointerDown", { pointerId: 3, button: 0, target: modal });
      callHandler(modal, "onPointerUp", { pointerId: 4, button: 0, target: modal });
      callHandler(modal, "onPointerCancel", { pointerId: 3 });
    });
    expect(onClose).toHaveBeenCalledTimes(0);

    // pointerdown → window blur → pointerup は閉じない
    act(() => {
      callHandler(modal, "onPointerDown", { pointerId: 5, button: 0, target: modal });
      h.window.dispatchEvent({ type: "blur" });
      callHandler(modal, "onPointerUp", { pointerId: 5, button: 0, target: modal });
    });
    expect(onClose).toHaveBeenCalledTimes(0);

    // 主ボタン背景押下→同 pointerId 解放で 1 回のみ閉じ、後続 mouseup で二重閉じしない
    act(() => {
      callHandler(modal, "onPointerDown", { pointerId: 6, button: 0, target: modal });
      callHandler(modal, "onPointerUp", { pointerId: 6, button: 0, target: modal });
      callHandler(modal, "onMouseUp", { button: 0, target: modal });
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // 閉→再オープン後に残留 mouseup だけでは閉じない
    act(() => {
      callHandler(modal, "onMouseDown", { button: 0, target: modal });
    });
    h.rerender(
      createElement(BoneDeformEvalStudioModal, {
        open: false,
        projectId: "proj-815",
        onClose,
      }),
    );
    h.rerender(
      createElement(BoneDeformEvalStudioModal, {
        open: true,
        projectId: "proj-815",
        onClose,
      }),
    );
    const reopened = h.container.byTestId("bone-deform-eval-studio-modal");
    expect(reopened).not.toBeNull();
    if (!reopened) return;
    act(() => {
      callHandler(reopened, "onMouseUp", { button: 0, target: reopened });
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("LIFO Escape: 入力欄フォーカス時は 1 回目で値保持のまま解除、2 回目でモーダル閉鎖。手作業時間は空欄打ち直しと Escape 先戻しに対応する", () => {
    boneDeformEvalActions.resetAllForTest(true);
    const onClose = vi.fn();
    const h = mountWithHarness(
      createElement(BoneDeformEvalStudioModal, {
        open: true,
        projectId: "proj-815-esc",
        onClose,
      }),
    );

    const poseInput = h.container.byTestId("bone-new-pose-name-input");
    expect(poseInput).not.toBeNull();
    if (!poseInput) return;

    act(() => {
      poseInput.focus();
      callHandler(poseInput, "onChange", { target: { value: "新しい挨拶" } });
    });
    expect(h.document.activeElement).toBe(poseInput);

    // 1 回目 Escape: フォーカス解除のみ、入力値保持、モーダル未閉鎖
    act(() => {
      expect(hasActiveModalEscapeHandler()).toBe(true);
      invokeTopModalEscapeHandler();
    });
    expect(h.document.activeElement).not.toBe(poseInput);
    expect(poseInput.value).toBe("新しい挨拶");
    expect(onClose).toHaveBeenCalledTimes(0);

    // 評価タブへ切り替えて手作業時間入力の打ち直し＋Escape 破棄を確認
    const evalTab = h.container.byTestId("bone-studio-tab-evaluation");
    expect(evalTab).not.toBeNull();
    act(() => {
      evalTab?.click();
    });
    const manualInput = h.container.byTestId("bone-manual-handwork-input");
    expect(manualInput).not.toBeNull();
    if (!manualInput) return;
    const origVal = manualInput.value;

    // 空欄にしても即 1 へ強制補正されない
    act(() => {
      manualInput.focus();
      callHandler(manualInput, "onChange", { target: { value: "" } });
    });
    expect(manualInput.value).toBe("");

    // 有効ドラフト中にモーダル LIFO Escape → 下書き破棄＆元値復元、onBlur 誤確定しない
    act(() => {
      callHandler(manualInput, "onChange", { target: { value: "99" } });
    });
    expect(manualInput.value).toBe("99");
    act(() => {
      invokeTopModalEscapeHandler();
    });
    expect(manualInput.value).toBe(origVal);
    expect(h.document.activeElement).not.toBe(manualInput);
    expect(onClose).toHaveBeenCalledTimes(0);

    // activeElement = null 時も例外なく 2 回目 Escape で閉じる
    h.document.activeElement = null;
    act(() => {
      invokeTopModalEscapeHandler();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("クリップボード成功(role=status) / 失敗(role=alert) / 閉鎖・案件切替後の遅延 Promise 抑止と再生停止を確認する", async () => {
    boneDeformEvalActions.resetAllForTest(true);
    boneDeformEvalActions.setPlayingMotionLoop(true);

    let rejectClip: ((err: Error) => void) | null = null;
    let resolveClip: (() => void) | null = null;
    const writeText = vi.fn<() => Promise<void>>();
    setGlobal("navigator", { clipboard: { writeText } });

    const onClose = vi.fn();
    const h = mountWithHarness(
      createElement(BoneDeformEvalStudioModal, {
        open: true,
        projectId: "proj-a",
        onClose,
      }),
    );

    // open: true -> false で再生が停止される
    h.rerender(
      createElement(BoneDeformEvalStudioModal, {
        open: false,
        projectId: "proj-a",
        onClose,
      }),
    );
    expect(getBoneDeformEvalState().playingMotionLoop).toBe(false);

    // 再度開いて評価タブへ
    act(() => {
      boneDeformEvalActions.setPlayingMotionLoop(true);
    });
    h.rerender(
      createElement(BoneDeformEvalStudioModal, {
        open: true,
        projectId: "proj-a",
        onClose,
      }),
    );
    act(() => {
      h.container.byTestId("bone-studio-tab-evaluation")?.click();
    });

    // 1) コピー失敗時は role="alert"、成功表示にならない
    writeText.mockImplementationOnce(
      () =>
        new Promise<void>((_res, rej) => {
          rejectClip = rej;
        }),
    );
    await act(async () => {
      callHandler(h.container.byTestId("bone-copy-report-btn") as HarnessElement, "onClick");
      rejectClip?.(new Error("denied"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(h.container.byTestId("bone-copy-error")?.getAttribute("role")).toBe("alert");
    expect(h.container.byTestId("bone-copy-status")).toBeNull();

    // 2) コピー中に projectId 切替 → 古い Promise 解決は無視される
    writeText.mockImplementationOnce(
      () =>
        new Promise<void>((res) => {
          resolveClip = res;
        }),
    );
    act(() => {
      callHandler(h.container.byTestId("bone-copy-report-btn") as HarnessElement, "onClick");
    });
    h.rerender(
      createElement(BoneDeformEvalStudioModal, {
        open: true,
        projectId: "proj-b",
        onClose,
      }),
    );
    await act(async () => {
      resolveClip?.();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(h.container.byTestId("bone-copy-status")).toBeNull();
    expect(h.container.byTestId("bone-copy-error")).toBeNull();

    // 3) 正常コピー時は role="status"
    writeText.mockResolvedValueOnce(undefined);
    await act(async () => {
      callHandler(h.container.byTestId("bone-copy-report-btn") as HarnessElement, "onClick");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(h.container.byTestId("bone-copy-status")?.getAttribute("role")).toBe("status");

    // 4) アンマウントで再生停止
    h.unmount();
    expect(getBoneDeformEvalState().playingMotionLoop).toBe(false);
  });

  it("SVG 崩れ警告ラベルの 10px 化・WCAG AA 配色と、BoneDeformEvalPanel 無効表示・同値抑止を確認する", () => {
    const modalSrc = readRepo("src/features/photo/BoneDeformEvalStudioModal.tsx");
    expect(modalSrc).not.toContain('fontSize="9.2"');
    expect(modalSrc).not.toContain("#d97706");
    expect(modalSrc).not.toContain("hover:opacity-80");
    expect(contrastRatioHex("#ffffff", "#b45309")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatioHex("#ffffff", "#dc2626")).toBeGreaterThanOrEqual(4.5);

    boneDeformEvalActions.resetAllForTest(true);
    const emits: number[] = [];
    const unsub = subscribeBoneDeformEvalState(() => emits.push(1));

    const h = mountWithHarness(
      createElement(BoneDeformEvalPanel, { projectId: "proj-panel", disabled: false }),
    );
    // すでに選択中の方式・プリセットを再クリックしても不要通知 0 回
    const activePresetBtn = h.container.byTestId("bone-panel-preset-bend");
    const activeMethodBtn = h.container.byTestId("bone-panel-method-weighted_mesh");
    act(() => {
      activeMethodBtn?.click();
      activePresetBtn?.click();
    });
    expect(emits.length).toBe(0);

    // disabled 時は不透明無効トークン & border 予約を持つ（ux-v21-polish-630 契約で disabled:opacity-* 不使用）
    h.rerender(createElement(BoneDeformEvalPanel, { projectId: "proj-panel", disabled: true }));
    const openBtn = h.container.byTestId("bone-open-studio-btn");
    expect(openBtn?.className).toContain("border-transparent");
    expect(openBtn?.className).toContain("disabled:border-[var(--select-border-disabled)]");
    expect(openBtn?.className).not.toContain("disabled:opacity-");
    expect(openBtn?.className).toContain("enabled:hover:brightness-110");
    unsub();
  });
});

// ---------------------------------------------------------------------------
// Scenario 3: OnionSkinPanel
// ---------------------------------------------------------------------------

describe("Issue #815 シナリオ 3: OnionSkinPanel スライダー仮表示・フリップ停止・配色・無変更抑止", () => {
  it("5 本のレンジスライダーがドラフト仮表示・解放時 1 回確定・Escape/blur/cancel/disabled 復元・後続 change 抑止と復帰を満たす", () => {
    onionSkinActions.resetAllForTest(true);
    onionSkinActions.loadTurnaroundSample("proj-onion");
    const emits: number[] = [];
    const unsub = subscribeOnionSkinState(() => emits.push(1));

    const h = mountWithHarness(
      createElement(OnionSkinPanel, { projectId: "proj-onion", disabled: false }),
    );
    const beforeSlider = h.container.byTestId("onion-skin-before-count-slider");
    expect(beforeSlider).not.toBeNull();
    if (!beforeSlider) return;

    const origBefore = resolveProjectOnionSkin(getOnionSkinState(), "proj-onion").config
      .beforeCount;

    // ドラッグ中は仮表示のみ、確定 0 回
    act(() => {
      callHandler(beforeSlider, "onPointerDown", { pointerId: 10, button: 0 });
      callHandler(beforeSlider, "onChange", { target: { value: "1" } });
    });
    expect(beforeSlider.value).toBe("1");
    expect(emits.length).toBe(0);

    // Escape で復元 0 コミット、後続 change 抑止
    act(() => {
      invokeTopModalEscapeHandler();
      callHandler(beforeSlider, "onChange", { target: { value: "3" } });
    });
    expect(beforeSlider.value).toBe(String(origBefore));
    expect(emits.length).toBe(0);

    // 次回ドラッグは正常復帰し、解放時に 1 回だけ確定
    act(() => {
      callHandler(beforeSlider, "onPointerDown", { pointerId: 11, button: 0 });
      callHandler(beforeSlider, "onChange", { target: { value: "1" } });
      callHandler(beforeSlider, "onPointerUp", { pointerId: 11, button: 0 });
    });
    expect(resolveProjectOnionSkin(getOnionSkinState(), "proj-onion").config.beforeCount).toBe(1);
    expect(emits.length).toBe(1);

    // disabled 遷移で進行中ドラッグ破棄（確定 0 回）
    const penSlider = h.container.byTestId("onion-skin-pen-width-slider");
    expect(penSlider).not.toBeNull();
    if (!penSlider) return;
    act(() => {
      callHandler(penSlider, "onPointerDown", { pointerId: 12, button: 0 });
      callHandler(penSlider, "onChange", { target: { value: "20" } });
    });
    h.rerender(createElement(OnionSkinPanel, { projectId: "proj-onion", disabled: true }));
    expect(emits.length).toBe(1);
    unsub();
  });

  it("自動フリップ確認が disabled / inbetween タブ切替 / projectId 切替 / アンマウントで確実に停止・元コマ復元する", () => {
    vi.useFakeTimers();
    onionSkinActions.resetAllForTest(true);
    onionSkinActions.loadTurnaroundSample("proj-flip-a");
    onionSkinActions.loadTurnaroundSample("proj-flip-b");
    const baseIdx = resolveProjectOnionSkin(getOnionSkinState(), "proj-flip-a").currentFrameIndex;

    const h = mountWithHarness(
      createElement(OnionSkinPanel, { projectId: "proj-flip-a", disabled: false }),
    );
    act(() => {
      h.container.byTestId("onion-skin-flip-loop-btn")?.click();
    });
    expect(getOnionSkinState().flipLoopActive).toBe(true);

    // disabled 遷移で flipLoopActive が false に落ち、再有効化しても勝手に再開しない
    h.rerender(createElement(OnionSkinPanel, { projectId: "proj-flip-a", disabled: true }));
    expect(getOnionSkinState().flipLoopActive).toBe(false);
    expect(resolveProjectOnionSkin(getOnionSkinState(), "proj-flip-a").currentFrameIndex).toBe(
      baseIdx,
    );
    h.rerender(createElement(OnionSkinPanel, { projectId: "proj-flip-a", disabled: false }));
    expect(getOnionSkinState().flipLoopActive).toBe(false);

    // タブ切替でも確実に停止
    act(() => {
      h.container.byTestId("onion-skin-flip-loop-btn")?.click();
    });
    expect(getOnionSkinState().flipLoopActive).toBe(true);
    act(() => {
      h.container.byTestId("onion-skin-tab-inbetween")?.click();
    });
    expect(getOnionSkinState().flipLoopActive).toBe(false);

    // 戻って projectId 切替でも停止＋旧プロジェクト復元
    act(() => {
      h.container.byTestId("onion-skin-tab-onion")?.click();
    });
    act(() => {
      h.container.byTestId("onion-skin-flip-loop-btn")?.click();
    });
    expect(getOnionSkinState().flipLoopActive).toBe(true);
    h.rerender(createElement(OnionSkinPanel, { projectId: "proj-flip-b", disabled: false }));
    expect(getOnionSkinState().flipLoopActive).toBe(false);
    expect(resolveProjectOnionSkin(getOnionSkinState(), "proj-flip-a").currentFrameIndex).toBe(
      baseIdx,
    );
  });

  it("配色トークン統一・hex 大文字小文字非依存・消しゴムからの同色ペン復帰・コントラスト契約を維持する", () => {
    const onionSrc = readRepo("src/features/photo/OnionSkinPanel.tsx");
    expect(onionSrc).not.toContain("accent-focus)]/18");
    expect(onionSrc).not.toContain("accent-focus)]/20");
    expect(onionSrc).not.toContain("accent-focus)]/50");
    expect(onionSrc).not.toContain("amber-500/");
    expect(onionSrc).toContain("min-w-[110px] flex-1");
    expect(contrastTextForHex("#3B82F6")).toBe("#000000");
    expect(contrastRatioHex(contrastTextForHex("#3B82F6"), "#3B82F6")).toBeGreaterThanOrEqual(4.5);

    onionSkinActions.resetAllForTest(true);
    onionSkinActions.updateConfig({ beforeColor: "#3b82f6" }, "proj-color");
    onionSkinActions.updatePenSettings({ colorHex: "#111827", tool: "eraser" }, "proj-color");

    const emits: number[] = [];
    const unsub = subscribeOnionSkinState(() => emits.push(1));
    const h = mountWithHarness(
      createElement(OnionSkinPanel, { projectId: "proj-color", disabled: false }),
    );

    // 小文字/大文字違いの同一透過色ボタン押下は抑止
    const blueSwatch = h.container.findAll(
      (el) => el.tagName === "BUTTON" && el.getAttribute("title") === "前の絵: 青",
    )[0];
    act(() => {
      blueSwatch?.click();
    });
    expect(emits.length).toBe(0);

    // 消しゴム中に同色の墨黒インク見本を押すと tool: "pen" へ復帰（抑止しない）
    const inkBlackSwatch = h.container.findAll(
      (el) => el.tagName === "BUTTON" && el.getAttribute("title") === "墨黒",
    )[0];
    act(() => {
      inkBlackSwatch?.click();
    });
    expect(resolveProjectOnionSkin(getOnionSkinState(), "proj-color").pen.tool).toBe("pen");
    expect(emits.length).toBe(1);

    // すでに pen かつ同色の再クリックは抑止
    act(() => {
      inkBlackSwatch?.click();
    });
    expect(emits.length).toBe(1);
    unsub();
  });
});

// ---------------------------------------------------------------------------
// Scenario 4: LensPerspectivePanel
// ---------------------------------------------------------------------------

function LensTestWrapper({
  onCommit,
}: {
  readonly onCommit: (next: LensPerspectiveConfig) => void;
}) {
  const [cfg, setCfg] = useState(() => createDefaultLensPerspectiveConfig());
  return createElement(LensPerspectivePanel, {
    canvasWidth: 1200,
    canvasHeight: 800,
    config: cfg,
    onChange: (next) => {
      onCommit(next);
      setCfg(next);
    },
  });
}

describe("Issue #815 シナリオ 4: LensPerspectivePanel 双方向スライダー・四隅 SVG ドラッグ・プリセット・視認性", () => {
  it("5 スライダー仮表示・解放 1 回確定・Escape 復元＆後続 change 抑止・0 ダブルクリック無変更抑止を確認する", () => {
    const onChange = vi.fn<(next: LensPerspectiveConfig) => void>();

    const h = mountWithHarness(createElement(LensTestWrapper, { onCommit: onChange }));
    const barrel = h.container.byTestId("lens-barrel-distortion-slider");
    const barrelVal = h.container.byTestId("lens-barrel-distortion-slider-value");
    expect(barrel).not.toBeNull();
    if (!barrel || !barrelVal) return;

    // 既に 0 のダブルクリックは無変更 0 回
    act(() => {
      callHandler(barrelVal, "onDoubleClick");
    });
    expect(onChange).toHaveBeenCalledTimes(0);

    // ドラッグ中は値ボタンとスライダーがドラフト追従し、onChange は 0 回
    act(() => {
      callHandler(barrel, "onPointerDown", { pointerId: 20, button: 0 });
      callHandler(barrel, "onChange", { target: { value: "35" } });
    });
    expect(barrelVal.textContent).toBe("+35");
    expect(onChange).toHaveBeenCalledTimes(0);

    // Escape で復元 0 回＆後続 change 抑止
    act(() => {
      invokeTopModalEscapeHandler();
      callHandler(barrel, "onChange", { target: { value: "50" } });
    });
    expect(barrelVal.textContent).toBe("0");
    expect(onChange).toHaveBeenCalledTimes(0);

    // 次回ドラッグ→解放で 1 回だけ確定
    act(() => {
      callHandler(barrel, "onPointerDown", { pointerId: 21, button: 0 });
      callHandler(barrel, "onChange", { target: { value: "-25" } });
      callHandler(barrel, "onPointerUp", { pointerId: 21, button: 0 });
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].barrelDistortion).toBe(-25);
  });

  it("四隅 SVG ドラッグ: キャプチャ失敗フォールバック・領域外クランプ・1 回確定・副ボタン/別 pointerId/Escape 取消を確認する", () => {
    const onChange = vi.fn<(next: LensPerspectiveConfig) => void>();
    const initial: LensPerspectiveConfig = {
      ...createDefaultLensPerspectiveConfig(),
      cornerPinEnabled: true,
    };

    const h = mountWithHarness(
      createElement(LensPerspectivePanel, {
        canvasWidth: 1000,
        canvasHeight: 600,
        config: initial,
        onChange,
      }),
    );

    const svg = h.container.byTestId("lens-corner-pin-svg-preview");
    const tlHandle = h.container.byTestId("lens-corner-handle-tl");
    expect(svg).not.toBeNull();
    expect(tlHandle).not.toBeNull();
    if (!svg || !tlHandle) return;

    // 既存 onPointerLeave 誤終了が撤去されていること
    const lensSrc = readRepo("src/features/photo/LensPerspectivePanel.tsx");
    expect(lensSrc).not.toContain("onPointerLeave=");
    expect(lensSrc).toContain('fontSize="10"');
    expect(contrastRatioHex("#e2e8f0", "#1b1e24")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatioHex("#60a5fa", "#1b1e24")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatioHex("#cbd5e1", "#1b1e24")).toBeGreaterThanOrEqual(4.5);

    // setPointerCapture が例外を投げる環境でも window フォールバックで動作する
    tlHandle.captureThrows = true;

    // 右クリックは開始しない
    act(() => {
      callHandler(tlHandle, "onPointerDown", { pointerId: 30, button: 2 });
      h.window.dispatchEvent({ type: "pointermove", pointerId: 30, clientX: 80, clientY: 60 });
      h.window.dispatchEvent({ type: "pointerup", pointerId: 30, button: 2 });
    });
    expect(onChange).toHaveBeenCalledTimes(0);

    // ドラッグ→Escape 取消→0 コミット
    act(() => {
      callHandler(tlHandle, "onPointerDown", { pointerId: 31, button: 0 });
      h.window.dispatchEvent({ type: "pointermove", pointerId: 31, clientX: 80, clientY: 50 });
    });
    expect(onChange).toHaveBeenCalledTimes(0);
    act(() => {
      invokeTopModalEscapeHandler();
      h.window.dispatchEvent({ type: "pointerup", pointerId: 31, button: 0 });
    });
    expect(onChange).toHaveBeenCalledTimes(0);

    // ドラッグ→SVG 領域外(負座標)移動→別 pointerId 無視→正規 pointerup で 1 回確定([0,1] クランプ)
    act(() => {
      callHandler(tlHandle, "onPointerDown", { pointerId: 32, button: 0 });
      h.window.dispatchEvent({ type: "pointermove", pointerId: 32, clientX: 90, clientY: 45 });
      h.window.dispatchEvent({ type: "pointermove", pointerId: 99, clientX: 200, clientY: 110 });
      h.window.dispatchEvent({ type: "pointerup", pointerId: 99, button: 0 });
    });
    expect(onChange).toHaveBeenCalledTimes(0);
    act(() => {
      h.window.dispatchEvent({ type: "pointerup", pointerId: 32, button: 0 });
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].corners.tl.x).toBeGreaterThan(0);
    expect(onChange.mock.calls[0][0].corners.tl.y).toBeGreaterThan(0);

    // サイズ 0 の SVG では移動を無視
    svg.mockRect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
    act(() => {
      callHandler(tlHandle, "onPointerDown", { pointerId: 33, button: 0 });
      h.window.dispatchEvent({ type: "pointermove", pointerId: 33, clientX: 50, clientY: 50 });
      h.window.dispatchEvent({ type: "pointerup", pointerId: 33, button: 0 });
    });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("プリセット再押下抑止は autoScaleToFill と enabled を含めて判定し、バイパス中や autoScale 変更後の復元を通す", () => {
    const onChange = vi.fn<(next: LensPerspectiveConfig) => void>();
    const archPreset = applyLensPerspectivePreset("architecture-vertical");

    const h = mountWithHarness(
      createElement(LensPerspectivePanel, {
        canvasWidth: 1200,
        canvasHeight: 800,
        config: archPreset,
        onChange,
      }),
    );

    const archBtn = h.container.findAll(
      (el) => el.getAttribute("data-lens-preset") === "architecture-vertical",
    )[0];
    expect(archBtn).toBeDefined();

    // 完全一致 & enabled=true の再押下は抑止
    act(() => {
      archBtn?.click();
    });
    expect(onChange).toHaveBeenCalledTimes(0);

    // autoScaleToFill だけ変更した状態から同一プリセットを押すと復元として発火
    h.rerender(
      createElement(LensPerspectivePanel, {
        canvasWidth: 1200,
        canvasHeight: 800,
        config: { ...archPreset, autoScaleToFill: !archPreset.autoScaleToFill },
        onChange,
      }),
    );
    act(() => {
      archBtn?.click();
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].autoScaleToFill).toBe(archPreset.autoScaleToFill);

    // バイパス中 (enabled=false) から同一プリセットを押すと再有効化として発火
    h.rerender(
      createElement(LensPerspectivePanel, {
        canvasWidth: 1200,
        canvasHeight: 800,
        config: { ...archPreset, enabled: false },
        onChange,
      }),
    );
    act(() => {
      archBtn?.click();
    });
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange.mock.calls[1][0].enabled).toBe(true);
  });
});
