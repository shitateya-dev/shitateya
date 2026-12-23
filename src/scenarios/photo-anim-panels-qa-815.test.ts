import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  handleStudioPriorityShortcutKeyDown,
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import { BoneDeformEvalPanel } from "../features/photo/BoneDeformEvalPanel";
import { BoneDeformEvalStudioModal } from "../features/photo/BoneDeformEvalStudioModal";
import {
  boneDeformEvalActions,
  getBoneDeformEvalState,
  resolveProjectBoneDeformEval,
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

    // 有効ドラフト中にモーダル LIFO Escape → 下書き破棄＆元値復元、onBlur 誤確定しない、ストア不変
    act(() => {
      callHandler(manualInput, "onChange", { target: { value: "99" } });
    });
    expect(manualInput.value).toBe("99");
    act(() => {
      invokeTopModalEscapeHandler();
    });
    expect(manualInput.value).toBe(origVal);
    expect(
      resolveProjectBoneDeformEval(getBoneDeformEvalState(), "proj-815-esc")
        .manualHandworkMinutesPerScene,
    ).toBe(Number(origVal));
    expect(h.document.activeElement).not.toBe(manualInput);
    expect(onClose).toHaveBeenCalledTimes(0);

    // 無効値(0)のまま blur → 元値へ復元
    act(() => {
      manualInput.focus();
      callHandler(manualInput, "onChange", { target: { value: "0" } });
      manualInput.blur();
    });
    expect(manualInput.value).toBe(origVal);

    // 有効値(25)を入力して Enter → blur 確定でストア更新
    act(() => {
      manualInput.focus();
      callHandler(manualInput, "onChange", { target: { value: "25" } });
    });
    act(() => {
      callHandler(manualInput, "onKeyDown", { key: "Enter", isComposing: false });
    });
    expect(
      resolveProjectBoneDeformEval(getBoneDeformEvalState(), "proj-815-esc")
        .manualHandworkMinutesPerScene,
    ).toBe(25);

    // IME 変換中(isComposing / keyCode: 229)の Enter / Escape は素通りし、モーダルを閉じない
    act(() => {
      manualInput.focus();
      callHandler(manualInput, "onChange", { target: { value: "40" } });
      callHandler(manualInput, "onKeyDown", { key: "Enter", isComposing: true });
      callHandler(manualInput, "onKeyDown", { key: "Escape", keyCode: 229 });
    });
    expect(manualInput.value).toBe("40");
    expect(onClose).toHaveBeenCalledTimes(0);

    // <select> フォーカス時は handleStudioPriorityShortcutKeyDown が Escape を素通りさせる
    const selectEl = h.container.findAll((el) => el.tagName === "SELECT")[0];
    expect(selectEl).toBeDefined();
    const mockStudio = { exportModalOpen: false } as unknown as StudioStateController;
    const selectEscHandled = handleStudioPriorityShortcutKeyDown(
      {
        key: "Escape",
        code: "Escape",
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        target: selectEl as unknown as EventTarget,
        preventDefault: vi.fn(),
      },
      mockStudio,
    );
    expect(selectEscHandled).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(0);

    // 警告通知は role="alert"、情報通知は role="status"、モーダル内動作プリセット再押下は抑止
    const activePresetBtn = h.container.byTestId("bone-motion-preset-bend");
    const emits: number[] = [];
    const unsub = subscribeBoneDeformEvalState(() => emits.push(1));
    act(() => {
      activePresetBtn?.click();
    });
    expect(emits.length).toBe(0);
    unsub();

    act(() => {
      boneDeformEvalActions.attemptOverwriteSavedPose(
        resolveProjectBoneDeformEval(getBoneDeformEvalState(), "proj-815-esc").savedPoses[0].poseId,
        "proj-815-esc",
      );
    });
    expect(h.container.byTestId("bone-studio-notice")?.getAttribute("role")).toBe("alert");

    act(() => {
      h.container.byTestId("bone-motion-preset-extend")?.click();
    });
    expect(h.container.byTestId("bone-studio-notice")?.getAttribute("role")).toBe("status");

    // activeElement = null 時も例外なく Escape で閉じる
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
  it("5 本のレンジスライダーがドラフト仮表示・解放時 1 回確定・Escape/blur/cancel/lostcapture/タブ/案件切替/disabled 復元・後続 change 抑止と復帰を満たす", () => {
    onionSkinActions.resetAllForTest(true);
    onionSkinActions.loadTurnaroundSample("proj-onion");
    const emits: number[] = [];
    const unsub = subscribeOnionSkinState(() => emits.push(1));

    const h = mountWithHarness(
      createElement(OnionSkinPanel, { projectId: "proj-onion", disabled: false }),
    );
    const getLabelText = (slider: HarnessElement) => slider.parentElement?.textContent ?? "";

    const sliders: ReadonlyArray<{
      id: string;
      dragVal: string;
      readout: string;
      trailingVal: string;
    }> = [
      { id: "onion-skin-before-count-slider", dragVal: "1", readout: "1枚", trailingVal: "3" },
      { id: "onion-skin-after-count-slider", dragVal: "1", readout: "1枚", trailingVal: "3" },
      { id: "onion-skin-opacity-slider", dragVal: "70", readout: "70%", trailingVal: "80" },
      { id: "onion-skin-pen-width-slider", dragVal: "12", readout: "12px", trailingVal: "18" },
      { id: "onion-skin-stabilization-slider", dragVal: "80", readout: "80%", trailingVal: "90" },
    ];

    // 全 5 スライダーで仮表示(数値ラベル含む)→Escape 復元 0 コミット→後続 change 抑止を確認
    for (let i = 0; i < sliders.length; i += 1) {
      const spec = sliders[i];
      const el = h.container.byTestId(spec.id);
      expect(el).not.toBeNull();
      if (!el) continue;
      const origVal = el.value;
      act(() => {
        callHandler(el, "onPointerDown", { pointerId: 100 + i, button: 0 });
        callHandler(el, "onChange", { target: { value: spec.dragVal } });
      });
      expect(el.value).toBe(spec.dragVal);
      expect(getLabelText(el)).toContain(spec.readout);
      expect(emits.length).toBe(0);
      act(() => {
        invokeTopModalEscapeHandler();
        callHandler(el, "onChange", { target: { value: spec.trailingVal } });
      });
      expect(el.value).toBe(origVal);
      expect(emits.length).toBe(0);
    }

    // 復帰確認: 次回ドラッグ→解放で 1 回だけ確定
    const beforeSlider = h.container.byTestId("onion-skin-before-count-slider") as HarnessElement;
    act(() => {
      callHandler(beforeSlider, "onPointerDown", { pointerId: 110, button: 0 });
      callHandler(beforeSlider, "onChange", { target: { value: "1" } });
      callHandler(beforeSlider, "onPointerUp", { pointerId: 110, button: 0 });
    });
    expect(resolveProjectOnionSkin(getOnionSkinState(), "proj-onion").config.beforeCount).toBe(1);
    expect(emits.length).toBe(1);

    // blur / pointercancel / lostpointercapture / タブ切替 / projectId 切替 / disabled 遷移で確定 0 回
    const afterSlider = h.container.byTestId("onion-skin-after-count-slider") as HarnessElement;
    act(() => {
      callHandler(afterSlider, "onPointerDown", { pointerId: 111, button: 0 });
      callHandler(afterSlider, "onChange", { target: { value: "1" } });
      h.window.dispatchEvent({ type: "blur" });
      callHandler(afterSlider, "onPointerUp", { pointerId: 111, button: 0 });
    });
    expect(emits.length).toBe(1);

    act(() => {
      callHandler(afterSlider, "onPointerDown", { pointerId: 112, button: 0 });
      callHandler(afterSlider, "onChange", { target: { value: "1" } });
      callHandler(afterSlider, "onPointerCancel", { pointerId: 112 });
    });
    expect(emits.length).toBe(1);

    act(() => {
      callHandler(afterSlider, "onPointerDown", { pointerId: 113, button: 0 });
      callHandler(afterSlider, "onChange", { target: { value: "1" } });
      callHandler(afterSlider, "onLostPointerCapture", { pointerId: 113 });
    });
    expect(emits.length).toBe(1);

    // タブ切替 cancel
    act(() => {
      callHandler(afterSlider, "onPointerDown", { pointerId: 114, button: 0 });
      callHandler(afterSlider, "onChange", { target: { value: "1" } });
      h.container.byTestId("onion-skin-tab-inbetween")?.click();
    });
    expect(emits.length).toBe(1);
    act(() => {
      h.container.byTestId("onion-skin-tab-onion")?.click();
    });

    // projectId 切替 cancel
    const afterRe = h.container.byTestId("onion-skin-after-count-slider") as HarnessElement;
    act(() => {
      callHandler(afterRe, "onPointerDown", { pointerId: 115, button: 0 });
      callHandler(afterRe, "onChange", { target: { value: "1" } });
    });
    h.rerender(createElement(OnionSkinPanel, { projectId: "proj-onion-2", disabled: false }));
    expect(emits.length).toBe(1);

    // disabled 遷移で進行中ドラッグ破棄（確定 0 回）
    const penSlider = h.container.byTestId("onion-skin-pen-width-slider") as HarnessElement;
    act(() => {
      callHandler(penSlider, "onPointerDown", { pointerId: 116, button: 0 });
      callHandler(penSlider, "onChange", { target: { value: "20" } });
    });
    h.rerender(createElement(OnionSkinPanel, { projectId: "proj-onion-2", disabled: true }));
    expect(emits.length).toBe(1);
    unsub();
  });

  it("自動フリップ確認が disabled / inbetween タブ切替 / 未接触 projectId 切替 / アンマウントで確実に停止・元コマ復元する", () => {
    vi.useFakeTimers();
    onionSkinActions.resetAllForTest(true);
    onionSkinActions.loadTurnaroundSample("proj-flip-a");
    const baseIdx = resolveProjectOnionSkin(getOnionSkinState(), "proj-flip-a").currentFrameIndex;

    const h = mountWithHarness(
      createElement(OnionSkinPanel, { projectId: "proj-flip-a", disabled: false }),
    );
    act(() => {
      h.container.byTestId("onion-skin-flip-loop-btn")?.click();
    });
    act(() => {
      vi.advanceTimersByTime(680);
    });
    expect(getOnionSkinState().flipLoopActive).toBe(true);
    expect(resolveProjectOnionSkin(getOnionSkinState(), "proj-flip-a").currentFrameIndex).not.toBe(
      baseIdx,
    );

    // disabled 遷移で flipLoopActive が false に落ち、baseIdx へ復元し、再有効化しても勝手に再開しない
    h.rerender(createElement(OnionSkinPanel, { projectId: "proj-flip-a", disabled: true }));
    expect(getOnionSkinState().flipLoopActive).toBe(false);
    expect(resolveProjectOnionSkin(getOnionSkinState(), "proj-flip-a").currentFrameIndex).toBe(
      baseIdx,
    );
    h.rerender(createElement(OnionSkinPanel, { projectId: "proj-flip-a", disabled: false }));
    expect(getOnionSkinState().flipLoopActive).toBe(false);

    // タブ切替でも確実に停止＋baseIdx 復元
    act(() => {
      h.container.byTestId("onion-skin-flip-loop-btn")?.click();
      vi.advanceTimersByTime(360);
    });
    expect(getOnionSkinState().flipLoopActive).toBe(true);
    act(() => {
      h.container.byTestId("onion-skin-tab-inbetween")?.click();
    });
    expect(getOnionSkinState().flipLoopActive).toBe(false);
    expect(resolveProjectOnionSkin(getOnionSkinState(), "proj-flip-a").currentFrameIndex).toBe(
      baseIdx,
    );

    // 未接触プロジェクト proj-flip-c への切替時: 停止＋旧プロジェクト復元＋proj-flip-c へ誤書込 0 件
    act(() => {
      h.container.byTestId("onion-skin-tab-onion")?.click();
    });
    act(() => {
      h.container.byTestId("onion-skin-flip-loop-btn")?.click();
      vi.advanceTimersByTime(360);
    });
    expect(getOnionSkinState().flipLoopActive).toBe(true);
    h.rerender(createElement(OnionSkinPanel, { projectId: "proj-flip-c", disabled: false }));
    expect(getOnionSkinState().flipLoopActive).toBe(false);
    expect(resolveProjectOnionSkin(getOnionSkinState(), "proj-flip-a").currentFrameIndex).toBe(
      baseIdx,
    );
    expect(getOnionSkinState().byProject["proj-flip-c"]).toBeUndefined();

    // アンマウントでも停止＋baseIdx 復元
    act(() => {
      onionSkinActions.loadTurnaroundSample("proj-flip-unmount");
    });
    const uBaseIdx = resolveProjectOnionSkin(
      getOnionSkinState(),
      "proj-flip-unmount",
    ).currentFrameIndex;
    h.rerender(createElement(OnionSkinPanel, { projectId: "proj-flip-unmount", disabled: false }));
    act(() => {
      h.container.byTestId("onion-skin-flip-loop-btn")?.click();
    });
    act(() => {
      vi.advanceTimersByTime(680);
    });
    expect(getOnionSkinState().flipLoopActive).toBe(true);
    expect(
      resolveProjectOnionSkin(getOnionSkinState(), "proj-flip-unmount").currentFrameIndex,
    ).not.toBe(uBaseIdx);
    h.unmount();
    expect(getOnionSkinState().flipLoopActive).toBe(false);
    expect(
      resolveProjectOnionSkin(getOnionSkinState(), "proj-flip-unmount").currentFrameIndex,
    ).toBe(uBaseIdx);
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
  it("5 スライダー仮表示(数値＆バー)・解放 1 回確定・Escape/blur/cancel/bypass/disabled 復元・0 ダブルクリック無変更抑止を確認する", () => {
    const onChange = vi.fn<(next: LensPerspectiveConfig) => void>();
    const h = mountWithHarness(createElement(LensTestWrapper, { onCommit: onChange }));
    const caDetails = h.container.byTestId("lens-chromatic-aberration-details");
    if (caDetails) caDetails.setAttribute("open", "true");

    const sliderIds = [
      "lens-barrel-distortion-slider",
      "lens-vertical-keystone-slider",
      "lens-horizontal-keystone-slider",
      "lens-ca-red-cyan-slider",
      "lens-ca-blue-yellow-slider",
    ];
    for (let i = 0; i < sliderIds.length; i += 1) {
      const id = sliderIds[i];
      const slider = h.container.byTestId(id) as HarnessElement;
      const valBtn = h.container.byTestId(`${id}-value`) as HarnessElement;
      const fillBar = slider.parentElement?.childNodes[0]?.childNodes[1] as
        | HarnessElement
        | undefined;
      expect(slider).not.toBeNull();
      expect(valBtn).not.toBeNull();

      // 既に 0 のダブルクリックは無変更 0 回
      act(() => {
        callHandler(valBtn, "onDoubleClick");
      });
      expect(onChange).toHaveBeenCalledTimes(0);

      // ドラッグ中は値ボタンと双方向バーの両方がドラフト追従し、onChange は 0 回
      act(() => {
        callHandler(slider, "onPointerDown", { pointerId: 20 + i, button: 0 });
        callHandler(slider, "onChange", { target: { value: "35" } });
      });
      expect(valBtn.textContent).toBe("+35");
      expect(fillBar?.style.width).not.toBe("0%");
      expect(onChange).toHaveBeenCalledTimes(0);

      // Escape で復元 0 回＆後続 change 抑止
      act(() => {
        invokeTopModalEscapeHandler();
        callHandler(slider, "onChange", { target: { value: "50" } });
      });
      expect(valBtn.textContent).toBe("0");
      expect(onChange).toHaveBeenCalledTimes(0);
    }

    // 次回ドラッグ→解放で 1 回だけ確定
    const barrel = h.container.byTestId("lens-barrel-distortion-slider") as HarnessElement;
    act(() => {
      callHandler(barrel, "onPointerDown", { pointerId: 30, button: 0 });
      callHandler(barrel, "onChange", { target: { value: "-25" } });
      callHandler(barrel, "onPointerUp", { pointerId: 30, button: 0 });
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].barrelDistortion).toBe(-25);

    // バイパス切替・disabled 遷移中のドラッグ破棄（確定増分 0）
    const baseCfg = { ...createDefaultLensPerspectiveConfig(), enabled: true };
    const bypassOnChange = vi.fn<(next: LensPerspectiveConfig) => void>();
    h.rerender(
      createElement(LensPerspectivePanel, {
        canvasWidth: 1200,
        canvasHeight: 800,
        config: baseCfg,
        onChange: bypassOnChange,
      }),
    );
    const bSlider = h.container.byTestId("lens-barrel-distortion-slider") as HarnessElement;
    act(() => {
      callHandler(bSlider, "onPointerDown", { pointerId: 31, button: 0 });
      callHandler(bSlider, "onChange", { target: { value: "20" } });
    });
    h.rerender(
      createElement(LensPerspectivePanel, {
        canvasWidth: 1200,
        canvasHeight: 800,
        config: { ...baseCfg, enabled: false },
        onChange: bypassOnChange,
      }),
    );
    expect(bypassOnChange).toHaveBeenCalledTimes(0);

    h.rerender(
      createElement(LensPerspectivePanel, {
        canvasWidth: 1200,
        canvasHeight: 800,
        config: baseCfg,
        disabled: true,
        onChange: bypassOnChange,
      }),
    );
    act(() => {
      callHandler(bSlider, "onPointerDown", { pointerId: 32, button: 0 });
      callHandler(bSlider, "onChange", { target: { value: "10" } });
      callHandler(bSlider, "onPointerUp", { pointerId: 32, button: 0 });
    });
    expect(bypassOnChange).toHaveBeenCalledTimes(0);
  });

  it("四隅 SVG ドラッグ: キャプチャ失敗フォールバック・領域外負/過大座標クランプ・非有限/0サイズ・cancel/blur/disabled 取消を確認する", () => {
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
    const brHandle = h.container.byTestId("lens-corner-handle-br");
    expect(svg).not.toBeNull();
    expect(tlHandle).not.toBeNull();
    expect(brHandle).not.toBeNull();
    if (!svg || !tlHandle || !brHandle) return;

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

    // Escape / blur / pointercancel / lostpointercapture → 0 コミット
    act(() => {
      callHandler(tlHandle, "onPointerDown", { pointerId: 31, button: 0 });
      h.window.dispatchEvent({ type: "pointermove", pointerId: 31, clientX: 80, clientY: 50 });
      invokeTopModalEscapeHandler();
      h.window.dispatchEvent({ type: "pointerup", pointerId: 31, button: 0 });
    });
    act(() => {
      callHandler(tlHandle, "onPointerDown", { pointerId: 32, button: 0 });
      h.window.dispatchEvent({ type: "pointermove", pointerId: 32, clientX: 80, clientY: 50 });
      h.window.dispatchEvent({ type: "blur" });
      h.window.dispatchEvent({ type: "pointerup", pointerId: 32, button: 0 });
    });
    act(() => {
      callHandler(tlHandle, "onPointerDown", { pointerId: 33, button: 0 });
      h.window.dispatchEvent({ type: "pointermove", pointerId: 33, clientX: 80, clientY: 50 });
      callHandler(tlHandle, "onPointerCancel", { pointerId: 33 });
    });
    act(() => {
      callHandler(tlHandle, "onPointerDown", { pointerId: 34, button: 0 });
      h.window.dispatchEvent({ type: "pointermove", pointerId: 34, clientX: 80, clientY: 50 });
      callHandler(tlHandle, "onLostPointerCapture", { pointerId: 34 });
    });
    expect(onChange).toHaveBeenCalledTimes(0);

    // 領域外(負座標)移動 → [0,1] の下限 0 クランプ + 非有限値無視 + 別 pointerId 無視 + 1 回確定
    act(() => {
      callHandler(tlHandle, "onPointerDown", { pointerId: 35, button: 0 });
      h.window.dispatchEvent({ type: "pointermove", pointerId: 35, clientX: 90, clientY: 45 });
      h.window.dispatchEvent({ type: "pointermove", pointerId: 35, clientX: -50, clientY: -40 });
      h.window.dispatchEvent({
        type: "pointermove",
        pointerId: 35,
        clientX: Number.NaN,
        clientY: Number.POSITIVE_INFINITY,
      });
      h.window.dispatchEvent({ type: "pointermove", pointerId: 99, clientX: 200, clientY: 110 });
      h.window.dispatchEvent({ type: "pointerup", pointerId: 99, button: 0 });
    });
    expect(onChange).toHaveBeenCalledTimes(0);
    // 左上を (0,0) に戻して解放 → 変更なし 0 コミット
    act(() => {
      h.window.dispatchEvent({ type: "pointerup", pointerId: 35, button: 0 });
    });
    expect(onChange).toHaveBeenCalledTimes(0);

    // 左上を明確に移動(過大 X)して解放 → 1 回確定
    act(() => {
      callHandler(tlHandle, "onPointerDown", { pointerId: 36, button: 0 });
      h.window.dispatchEvent({ type: "pointermove", pointerId: 36, clientX: 85, clientY: 45 });
      h.window.dispatchEvent({ type: "pointerup", pointerId: 36, button: 0 });
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].corners.tl.x).toBeGreaterThan(0);
    expect(onChange.mock.calls[0][0].corners.tl.x).toBeLessThanOrEqual(1);

    // cornerPinEnabled -> false 遷移中のドラッグ破棄
    act(() => {
      callHandler(tlHandle, "onPointerDown", { pointerId: 37, button: 0 });
      h.window.dispatchEvent({ type: "pointermove", pointerId: 37, clientX: 80, clientY: 45 });
    });
    h.rerender(
      createElement(LensPerspectivePanel, {
        canvasWidth: 1000,
        canvasHeight: 600,
        config: { ...initial, cornerPinEnabled: false },
        onChange,
      }),
    );
    expect(onChange).toHaveBeenCalledTimes(1);

    // サイズ 0 の SVG では移動を無視
    h.rerender(
      createElement(LensPerspectivePanel, {
        canvasWidth: 1000,
        canvasHeight: 600,
        config: initial,
        onChange,
      }),
    );
    svg.mockRect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
    act(() => {
      callHandler(tlHandle, "onPointerDown", { pointerId: 38, button: 0 });
      h.window.dispatchEvent({ type: "pointermove", pointerId: 38, clientX: 50, clientY: 50 });
      h.window.dispatchEvent({ type: "pointerup", pointerId: 38, button: 0 });
    });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("四隅座標数値入力: 打ち直し下書き・IME 保護・Escape 破棄(blur 誤確定防止)・[0,1] クランプ・同値抑止を確認する", () => {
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
    const tlX = h.container.byTestId("lens-corner-tl-x") as HarnessElement;
    expect(tlX).not.toBeNull();

    // 打ち直し途中の空欄・小数点を保持
    act(() => {
      tlX.focus();
      callHandler(tlX, "onChange", { target: { value: "" } });
    });
    expect(tlX.value).toBe("");
    act(() => {
      callHandler(tlX, "onChange", { target: { value: "0." } });
    });
    expect(tlX.value).toBe("0.");

    // IME 変換中の Enter / Escape は素通り
    act(() => {
      callHandler(tlX, "onKeyDown", { key: "Enter", isComposing: true });
      callHandler(tlX, "onKeyDown", { key: "Escape", keyCode: 229 });
    });
    expect(tlX.value).toBe("0.");
    expect(onChange).toHaveBeenCalledTimes(0);

    // 非変換 Escape: 下書き破棄＋onBlur 誤確定スキップ＋フォーカス解除
    act(() => {
      callHandler(tlX, "onChange", { target: { value: "0.25" } });
      callHandler(tlX, "onKeyDown", { key: "Escape", isComposing: false });
    });
    expect(tlX.value).toBe("0");
    expect(onChange).toHaveBeenCalledTimes(0);

    // 同値(0)再入力→blur は 0 コミット
    act(() => {
      tlX.focus();
      callHandler(tlX, "onChange", { target: { value: "0" } });
      tlX.blur();
    });
    expect(onChange).toHaveBeenCalledTimes(0);

    // 有効値(0.2)→Enter は 1 回確定
    act(() => {
      tlX.focus();
      callHandler(tlX, "onChange", { target: { value: "0.2" } });
    });
    act(() => {
      callHandler(tlX, "onKeyDown", { key: "Enter", isComposing: false });
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].corners.tl.x).toBeCloseTo(0.2, 4);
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
