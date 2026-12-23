import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AnimaticCameraOverlay } from "../features/storyboard/AnimaticCameraOverlay";
import { AnimaticCameraPanel } from "../features/storyboard/AnimaticCameraPanel";
import {
  ANIMATIC_CAMERA_ZOOM_MAX,
  type AnimaticCameraMotion,
  type AnimaticCameraPreset,
  BUILTIN_ANIMATIC_CAMERA_PRESETS,
  buildTimelineCameraKeyframes,
  computeFrameBoxNorm,
  computeViewportTransformCss,
  createDefaultAnimaticCameraMotion,
  evaluateAnimaticCameraAtProgress,
  evaluateAnimaticCameraAtTime,
  evaluateCubicBezier,
  validateAnimaticCameraMotion,
  validateHoldRatios,
} from "../features/storyboard/animaticCameraEngine";
import {
  ANIMATIC_CAMERA_PACK_SCHEMA,
  ANIMATIC_CAMERA_PACK_VERSION,
  createCameraHistory,
  createCustomCameraPreset,
  deleteCustomCameraPreset,
  exportAnimaticCameraCsv,
  exportAnimaticCameraMarkdown,
  exportAnimaticCameraPackJson,
  filterAndSortCameraPresets,
  getAllCameraPresets,
  importAnimaticCameraPackJson,
  loadAnimaticCameraProject,
  MAX_CAMERA_HISTORY,
  MAX_CAMERA_JSON_BYTES,
  MAX_CAMERA_JSON_DEPTH,
  MAX_CAMERA_JSON_NODES,
  MAX_CUSTOM_CAMERA_PRESETS,
  persistAnimaticCameraProject,
  pushCameraHistory,
  redoCameraHistory,
  resolveAnimaticCameraStorageKey,
  sanitizeCsvFormulaCell,
  sanitizeLocalAbsolutePaths,
  scanRawJsonSecurity,
  toggleCustomCameraPresetFavorite,
  undoCameraHistory,
  utf8ByteLength,
} from "../features/storyboard/animaticCameraStore";
import { StoryboardAnimaticMonitor } from "../features/storyboard/StoryboardAnimaticMonitor";
import { createDefaultStoryboardCuts } from "../features/storyboard/storyboardEngine";

function createMemoryStorage(options?: {
  throwOnSet?: boolean;
  corruptReadBack?: boolean;
}): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      const val = map.get(key) ?? null;
      if (options?.corruptReadBack && val !== null) {
        return `${val}CORRUPTED`;
      }
      return val;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      if (options?.throwOnSet) {
        throw new Error("QuotaExceededError");
      }
      map.set(key, value);
    },
  };
}

function assertNoNegativeZero(obj: unknown): void {
  if (typeof obj === "number") {
    expect(Number.isFinite(obj)).toBe(true);
    expect(Object.is(obj, -0)).toBe(false);
    return;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) assertNoNegativeZero(item);
    return;
  }
  if (obj && typeof obj === "object") {
    for (const val of Object.values(obj as Record<string, unknown>)) {
      assertNoNegativeZero(val);
    }
  }
}

describe("Issue #1252: 絵コンテ・アニマティック カメラワークスタジオ", () => {
  it("シナリオ1: 定番6プリセットの方向性・前後タメ厳格検証・決定論的補間・異常入力拒否", () => {
    expect(BUILTIN_ANIMATIC_CAMERA_PRESETS).toHaveLength(6);
    const byId = new Map(BUILTIN_ANIMATIC_CAMERA_PRESETS.map((p) => [p.id, p]));

    const fix = byId.get("cam-builtin-fix");
    const pan = byId.get("cam-builtin-pan-lr");
    const tilt = byId.get("cam-builtin-tilt-bu");
    const tu = byId.get("cam-builtin-tu");
    const tb = byId.get("cam-builtin-tb");
    const dutch = byId.get("cam-builtin-dutch");
    if (!fix || !pan || !tilt || !tu || !tb || !dutch) {
      throw new Error("Missing built-in camera preset");
    }
    expect(fix.motion.start).toEqual(fix.motion.end);
    expect(pan.motion.start.cx).toBeLessThan(pan.motion.end.cx);
    expect(pan.motion.start.cy).toBe(pan.motion.end.cy);
    expect(pan.motion.start.zoom).toBe(pan.motion.end.zoom);
    expect(pan.motion.start.rotationDeg).toBe(pan.motion.end.rotationDeg);
    expect(tilt.motion.start.cy).toBeGreaterThan(tilt.motion.end.cy);
    expect(tilt.motion.start.cx).toBe(tilt.motion.end.cx);
    expect(tu.motion.start.zoom).toBeLessThan(tu.motion.end.zoom);
    expect(tb.motion.start.zoom).toBeGreaterThan(tb.motion.end.zoom);
    expect(dutch.motion.start.cx).not.toBe(dutch.motion.end.cx);
    expect(dutch.motion.start.cy).not.toBe(dutch.motion.end.cy);
    expect(dutch.motion.start.zoom).toBeLessThan(dutch.motion.end.zoom);
    expect(dutch.motion.start.rotationDeg).not.toBe(dutch.motion.end.rotationDeg);

    // Exact holdIn / move / holdOut determinism & zero -0
    const sample = {
      ...dutch.motion,
      holdInRatio: 0.2,
      holdOutRatio: 0.25,
    };
    const atHoldInStart = evaluateAnimaticCameraAtProgress(sample, 0);
    const atHoldInEnd = evaluateAnimaticCameraAtProgress(sample, 0.2);
    expect(atHoldInStart.phase).toBe("holdIn");
    expect(atHoldInStart.keyframe).toEqual(sample.start);
    expect(atHoldInEnd.phase).toBe("holdIn");
    expect(atHoldInEnd.keyframe).toEqual(sample.start);

    const atMidA = evaluateAnimaticCameraAtProgress(sample, 0.475);
    const atMidB = evaluateAnimaticCameraAtProgress(sample, 0.475);
    expect(atMidA.phase).toBe("move");
    expect(atMidA).toEqual(atMidB);
    assertNoNegativeZero(atMidA);

    const atHoldOutStart = evaluateAnimaticCameraAtProgress(sample, 0.75);
    const atHoldOutEnd = evaluateAnimaticCameraAtProgress(sample, 1);
    expect(atHoldOutStart.phase).toBe("holdOut");
    expect(atHoldOutStart.keyframe).toEqual(sample.end);
    expect(atHoldOutEnd.keyframe).toEqual(sample.end);

    // -0 normalization & NaN/Infinity clamping
    const negZero = evaluateAnimaticCameraAtProgress(
      {
        start: { cx: -0, cy: -0, zoom: 1, rotationDeg: -0 },
        end: { cx: 0, cy: 0, zoom: 1, rotationDeg: 0 },
        holdInRatio: 0,
        holdOutRatio: 0,
        easing: "cubicBezier",
        cubicBezier: { x1: 0.25, y1: 0.1, x2: 0.25, y2: 1 },
      },
      Number.NaN,
    );
    assertNoNegativeZero(negZero);
    expect(evaluateCubicBezier(0.5, { x1: 0.42, y1: 0, x2: 0.58, y2: 1 })).toBeCloseTo(0.5, 4);

    // Strict hold ratio validation including floating-point 0.3 + 0.7 = 1.0
    expect(validateHoldRatios(0.3, 0.7).ok).toBe(false);
    expect(validateHoldRatios(0.5, 0.5).ok).toBe(false);
    expect(validateHoldRatios(0.6, 0.5).ok).toBe(false);
    expect(validateHoldRatios(-0.01, 0.2).ok).toBe(false);
    expect(validateHoldRatios(Number.NaN, 0.1).ok).toBe(false);
    expect(validateHoldRatios(Number.POSITIVE_INFINITY, 0.1).ok).toBe(false);
    expect(validateHoldRatios(0.49, 0.5).ok).toBe(true);

    // Invalid keyframes / bezier rejection
    expect(
      validateAnimaticCameraMotion({
        ...createDefaultAnimaticCameraMotion(),
        start: { cx: 0.5, cy: 0.5, zoom: 0, rotationDeg: 0 },
      }).ok,
    ).toBe(false);
    expect(
      validateAnimaticCameraMotion({
        ...createDefaultAnimaticCameraMotion(),
        start: { cx: 0.5, cy: 0.5, zoom: ANIMATIC_CAMERA_ZOOM_MAX + 1, rotationDeg: 0 },
      }).ok,
    ).toBe(false);
    expect(
      validateAnimaticCameraMotion({
        ...createDefaultAnimaticCameraMotion(),
        easing: "cubicBezier",
        cubicBezier: { x1: 1.5, y1: 0, x2: 0.5, y2: 1 },
      }).ok,
    ).toBe(false);
    expect(
      validateAnimaticCameraMotion({
        ...createDefaultAnimaticCameraMotion(),
        easing: "cubicBezier",
        cubicBezier: { x1: 0.2, y1: Number.NaN, x2: 0.5, y2: 1 },
      }).ok,
    ).toBe(false);
  });

  it("シナリオ2: 2モード幾何一致（中心・1/zoomサイズ・回転符号）・ロック保護・オーバーレイ描画契約", () => {
    const motion: AnimaticCameraMotion = {
      start: { cx: 0.4, cy: 0.6, zoom: 1.25, rotationDeg: -4 },
      end: { cx: 0.7, cy: 0.3, zoom: 2.0, rotationDeg: 10 },
      holdInRatio: 0.1,
      holdOutRatio: 0.1,
      easing: "easeInOut",
      cubicBezier: { x1: 0.42, y1: 0, x2: 0.58, y2: 1 },
      locked: false,
      presetId: null,
    };

    const evaluated = evaluateAnimaticCameraAtTime(motion, 2000, 4000, 30);
    const box = computeFrameBoxNorm(evaluated.keyframe);
    expect(box.cx).toBe(evaluated.keyframe.cx);
    expect(box.cy).toBe(evaluated.keyframe.cy);
    expect(box.width).toBeCloseTo(1 / evaluated.keyframe.zoom, 3);
    expect(box.height).toBeCloseTo(1 / evaluated.keyframe.zoom, 3);
    expect(box.rotationDeg).toBe(evaluated.keyframe.rotationDeg);

    // Camera clockwise +rot maps to image counter-clockwise -rot and exact (0.5 - cx)*100% translate
    const css = computeViewportTransformCss(evaluated.keyframe);
    expect(css).toContain(`scale(${evaluated.keyframe.zoom})`);
    expect(css).toContain(`rotate(${-evaluated.keyframe.rotationDeg}deg)`);
    expect(evaluated.viewportTransformCss).toBe(css);

    const stageHtml = renderToStaticMarkup(
      createElement(AnimaticCameraOverlay, {
        displayMode: "stage",
        motion,
        evaluation: evaluated,
        cutCode: "C-001",
        onDragCommit: () => {},
      }),
    );
    expect(stageHtml).toContain('data-camera-mode="stage"');
    expect(stageHtml).toContain("animatic-cam-frame-start");
    expect(stageHtml).toContain("animatic-cam-frame-end");
    expect(stageHtml).toContain("animatic-cam-frame-current");
    expect(stageHtml).toContain("animatic-cam-trajectory-line");
    expect(stageHtml).toContain("animatic-cam-handle-start");
    expect(stageHtml).toContain("animatic-cam-handle-end");

    const lockedHtml = renderToStaticMarkup(
      createElement(AnimaticCameraOverlay, {
        displayMode: "stage",
        motion: { ...motion, locked: true },
        evaluation: evaluated,
        cutCode: "C-001",
        onDragCommit: () => {},
      }),
    );
    expect(lockedHtml).toContain('aria-disabled="true"');
    expect(lockedHtml).toContain("cursor-not-allowed");

    const cameraHtml = renderToStaticMarkup(
      createElement(AnimaticCameraOverlay, {
        displayMode: "camera",
        motion,
        evaluation: evaluated,
        cutCode: "C-001",
        onDragCommit: () => {},
      }),
    );
    expect(cameraHtml).toContain('data-camera-mode="camera"');
    expect(cameraHtml).toContain("animatic-camera-hud");

    const overlaySrc = readFileSync(
      resolve(process.cwd(), "src/features/storyboard/AnimaticCameraOverlay.tsx"),
      "utf8",
    );
    expect(overlaySrc).toContain("matchesActivePointerId");
    expect(overlaySrc).toContain("trySetPointerCapture");
    expect(overlaySrc).toContain("releasePointerCaptureSafely");
    expect(overlaySrc).toContain("onLostPointerCapture");
    expect(overlaySrc).toContain("pointercancel");
    expect(overlaySrc).toContain("attachActiveDragAbortListeners");
  });

  it("シナリオ3: 50段Undo/Redo・Redo破棄・独自64件上限/重複拒否/★先頭固定/検索・作品分離・障害時完全ロールバック・破損復旧", () => {
    // 50-step Undo/Redo cap + Redo discard on new edit
    let hist = createCameraHistory({});
    for (let i = 1; i <= 55; i += 1) {
      hist = pushCameraHistory(hist, {
        "cut-1": {
          ...createDefaultAnimaticCameraMotion(),
          start: { cx: 0.5, cy: 0.5, zoom: 1 + i * 0.01, rotationDeg: 0 },
        },
      });
    }
    expect(hist.past).toHaveLength(MAX_CAMERA_HISTORY);
    const undone = undoCameraHistory(hist);
    expect(undone.future).toHaveLength(1);
    expect(undone.present["cut-1"]?.start.zoom).toBeCloseTo(1.54, 4);
    const redone = redoCameraHistory(undone);
    expect(redone.present["cut-1"]?.start.zoom).toBeCloseTo(1.55, 4);
    const branched = pushCameraHistory(undone, {
      "cut-1": {
        ...createDefaultAnimaticCameraMotion(),
        start: { cx: 0.5, cy: 0.5, zoom: 2.0, rotationDeg: 0 },
      },
    });
    expect(branched.future).toHaveLength(0);

    // Custom presets: built-in protection, empty & duplicate rejection, max 64, favorite sort, search
    expect(deleteCustomCameraPreset([], BUILTIN_ANIMATIC_CAMERA_PRESETS[0].id).ok).toBe(false);
    expect(
      createCustomCameraPreset([], {
        name: "   ",
        motion: createDefaultAnimaticCameraMotion(),
      }).ok,
    ).toBe(false);
    expect(
      createCustomCameraPreset([], {
        name: "FIX（固定）",
        motion: createDefaultAnimaticCameraMotion(),
      }).ok,
    ).toBe(false);

    let customs: AnimaticCameraPreset[] = [];
    for (let i = 1; i <= MAX_CUSTOM_CAMERA_PRESETS; i += 1) {
      const res = createCustomCameraPreset(customs, {
        name: `独自ワーク ${i}`,
        memo: i === 5 ? "クライマックス用" : "",
        motion: createDefaultAnimaticCameraMotion(),
      });
      expect(res.ok).toBe(true);
      if (res.ok) customs = res.customPresets;
    }
    expect(customs).toHaveLength(MAX_CUSTOM_CAMERA_PRESETS);
    // Duplicate rejected
    expect(
      createCustomCameraPreset(customs, {
        name: "独自ワーク 1",
        motion: createDefaultAnimaticCameraMotion(),
      }).ok,
    ).toBe(false);
    // 65th rejected
    expect(
      createCustomCameraPreset(customs, {
        name: "独自ワーク 65",
        motion: createDefaultAnimaticCameraMotion(),
      }).ok,
    ).toBe(false);

    // Favorite pins to top & search filters name/memo
    const favTarget = customs[4];
    const toggled = toggleCustomCameraPresetFavorite(customs, favTarget.id);
    const sorted = filterAndSortCameraPresets(getAllCameraPresets(toggled), "");
    expect(sorted[0].id).toBe(favTarget.id);
    const searched = filterAndSortCameraPresets(getAllCameraPresets(toggled), "クライマックス");
    expect(searched).toHaveLength(1);
    expect(searched[0].id).toBe(favTarget.id);

    // Project isolation (same cutId under different projectIds)
    const storage = createMemoryStorage();
    const motionA = {
      ...createDefaultAnimaticCameraMotion(),
      start: { cx: 0.25, cy: 0.5, zoom: 1.4, rotationDeg: 0 },
    };
    const motionB = {
      ...createDefaultAnimaticCameraMotion(),
      start: { cx: 0.75, cy: 0.5, zoom: 2.1, rotationDeg: 5 },
    };
    expect(resolveAnimaticCameraStorageKey("proj-A")).not.toBe(
      resolveAnimaticCameraStorageKey("proj-B"),
    );
    expect(
      persistAnimaticCameraProject(
        "proj-A",
        { cutsById: { c1: motionA }, customPresets: [] },
        storage,
      ).ok,
    ).toBe(true);
    expect(
      persistAnimaticCameraProject(
        "proj-B",
        { cutsById: { c1: motionB }, customPresets: [] },
        storage,
      ).ok,
    ).toBe(true);
    expect(loadAnimaticCameraProject("proj-A", storage).data.cutsById.c1?.start.cx).toBe(0.25);
    expect(loadAnimaticCameraProject("proj-B", storage).data.cutsById.c1?.start.cx).toBe(0.75);

    // Storage failure rollback (setItem throw)
    const throwingStorage = createMemoryStorage({ throwOnSet: true });
    expect(
      persistAnimaticCameraProject(
        "proj-throw",
        { cutsById: { c1: motionA }, customPresets: [] },
        throwingStorage,
      ).ok,
    ).toBe(false);
    expect(throwingStorage.getItem(resolveAnimaticCameraStorageKey("proj-throw"))).toBeNull();

    // Read-back mismatch rollback restores previous value
    const mismatchBacking = new Map<string, string>();
    const keyM = resolveAnimaticCameraStorageKey("proj-mismatch");
    const initialRaw = JSON.stringify({
      schema: ANIMATIC_CAMERA_PACK_SCHEMA,
      version: ANIMATIC_CAMERA_PACK_VERSION,
      updatedAt: "2026-01-01T00:00:00.000Z",
      cuts: { c1: motionA },
      customPresets: [],
    });
    mismatchBacking.set(keyM, initialRaw);
    let readCount = 0;
    const mismatchStorage: Storage = {
      get length() {
        return mismatchBacking.size;
      },
      clear() {
        mismatchBacking.clear();
      },
      key(i: number) {
        return Array.from(mismatchBacking.keys())[i] ?? null;
      },
      removeItem(k: string) {
        mismatchBacking.delete(k);
      },
      getItem(k: string) {
        readCount += 1;
        // 1st read: snapshot previous; 2nd read: read-back mismatch triggers rollback
        if (readCount === 2) return '{"tampered":true}';
        return mismatchBacking.get(k) ?? null;
      },
      setItem(k: string, v: string) {
        mismatchBacking.set(k, v);
      },
    };
    const resMismatch = persistAnimaticCameraProject(
      "proj-mismatch",
      { cutsById: { c1: motionB }, customPresets: [] },
      mismatchStorage,
    );
    expect(resMismatch.ok).toBe(false);
    expect(mismatchBacking.get(keyM)).toBe(initialRaw);

    // Corruption recovery + healthy re-save
    const corruptStorage = createMemoryStorage();
    corruptStorage.setItem(resolveAnimaticCameraStorageKey("proj-corrupt"), "{broken-json");
    const recovered = loadAnimaticCameraProject("proj-corrupt", corruptStorage);
    expect(recovered.warning).toBeTruthy();
    expect(recovered.data.cutsById).toEqual({});
    expect(
      persistAnimaticCameraProject(
        "proj-corrupt",
        { cutsById: { c1: motionA }, customPresets: [] },
        corruptStorage,
      ).ok,
    ).toBe(true);
    expect(loadAnimaticCameraProject("proj-corrupt", corruptStorage).warning).toBeNull();
  });

  it("シナリオ4: キーフレーム整合・CSV単一BOM/数式防御/パス除去・JSONセキュリティ境界（UTF-8/深さ/ノード/汚染キー/重複キー）", () => {
    const cuts = createDefaultStoryboardCuts();
    const dutch = BUILTIN_ANIMATIC_CAMERA_PRESETS.find((p) => p.id === "cam-builtin-dutch");
    if (!dutch) throw new Error("Missing dutch preset");
    const motion: AnimaticCameraMotion = { ...dutch.motion, locked: false, presetId: dutch.id };
    const cutsById = { [cuts[0].cutId]: motion };

    // Timeline keyframes match evaluateAnimaticCameraAtTime
    const kfSpec = buildTimelineCameraKeyframes(cuts[0].cutCode, cuts[0].durationMs, 30, motion);
    const firstScale = kfSpec.keyframes.find((k) => k.channel === "scale" && k.timeMs === 0);
    const lastScale = kfSpec.keyframes.find(
      (k) => k.channel === "scale" && k.timeMs === cuts[0].durationMs,
    );
    expect(firstScale?.value).toBeCloseTo(motion.start.zoom * 100, 1);
    expect(lastScale?.value).toBeCloseTo(motion.end.zoom * 100, 1);
    const midEval = evaluateAnimaticCameraAtTime(
      motion,
      cuts[0].durationMs * 0.5,
      cuts[0].durationMs,
      30,
    );
    const midScale = kfSpec.keyframes.find(
      (k) => k.channel === "scale" && Math.abs(k.timeMs - cuts[0].durationMs * 0.5) < 1,
    );
    expect(midScale?.value).toBeCloseTo(midEval.keyframe.zoom * 100, 1);

    // CSV: exact single BOM, formula defense (incl leading whitespace), local absolute paths stripped
    const leakyCuts = cuts.map((c, idx) =>
      idx === 0
        ? {
            ...c,
            directionNotes:
              "=SUM(1,2) /Users/alice/secret.png /home/bob/a.mp4 C:\\work\\b.mov file:///tmp/c.json",
          }
        : c,
    );
    const csv = exportAnimaticCameraCsv(leakyCuts, cutsById, 30);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.startsWith("\uFEFF\uFEFF")).toBe(false);
    expect(csv.split("\uFEFF").length).toBe(2);
    expect(csv).not.toContain("/Users/alice");
    expect(csv).not.toContain("/home/bob");
    expect(csv).not.toContain("C:\\work");
    expect(csv).not.toContain("file:///tmp");
    expect(sanitizeCsvFormulaCell("   =1+1")).toBe("'   =1+1");
    expect(sanitizeLocalAbsolutePaths("file:///etc/passwd /Users/dev/x.png")).not.toContain(
      "/Users/dev",
    );

    const md = exportAnimaticCameraMarkdown(leakyCuts, cutsById, 30);
    expect(md).not.toContain("/Users/alice");
    expect(md).not.toContain("/home/bob");
    expect(md).not.toContain("C:\\work");
    expect(md).not.toContain("file:///tmp");

    // Pre-JSON.parse security scanner boundary checks
    // 1. UTF-8 1 MiB exact pass & +1 byte reject (multibyte Japanese!)
    const prefix = '{"s":"';
    const suffix = '"}';
    const padBytes = MAX_CAMERA_JSON_BYTES - utf8ByteLength(prefix) - utf8ByteLength(suffix);
    const okMb = `${prefix}${"あ".repeat(Math.floor(padBytes / 3))}${"a".repeat(padBytes % 3)}${suffix}`;
    expect(utf8ByteLength(okMb)).toBe(MAX_CAMERA_JSON_BYTES);
    expect(scanRawJsonSecurity(okMb).ok).toBe(true);
    const overMb = `${prefix}${"a".repeat(padBytes + 1)}${suffix}`;
    expect(utf8ByteLength(overMb)).toBe(MAX_CAMERA_JSON_BYTES + 1);
    expect(scanRawJsonSecurity(overMb).ok).toBe(false);

    // 2. Depth 16 pass / 17 reject
    const depth16 = `${"[".repeat(MAX_CAMERA_JSON_DEPTH)}${"]".repeat(MAX_CAMERA_JSON_DEPTH)}`;
    const depth17 = `${"[".repeat(MAX_CAMERA_JSON_DEPTH + 1)}${"]".repeat(MAX_CAMERA_JSON_DEPTH + 1)}`;
    expect(scanRawJsonSecurity(depth16).ok).toBe(true);
    expect(scanRawJsonSecurity(depth17).ok).toBe(false);

    // 3. Nodes 10,000 pass / 10,001 reject (root array is 1 node + N elements)
    const nodes10000 = `[${Array(MAX_CAMERA_JSON_NODES - 1)
      .fill("0")
      .join(",")}]`;
    const nodes10001 = `[${Array(MAX_CAMERA_JSON_NODES).fill("0").join(",")}]`;
    expect(scanRawJsonSecurity(nodes10000).ok).toBe(true);
    expect(scanRawJsonSecurity(nodes10001).ok).toBe(false);

    // 4. Raw & \uXXXX-escaped pollution keys, control char key, duplicate key vs separate objects
    expect(scanRawJsonSecurity('{"__proto__":{}}').ok).toBe(false);
    expect(scanRawJsonSecurity('{"\\u005f\\u005fproto\\u005f\\u005f":{}}').ok).toBe(false);
    expect(scanRawJsonSecurity('{"constructor":{}}').ok).toBe(false);
    expect(scanRawJsonSecurity('{"\\u0070rototype":{}}').ok).toBe(false);
    expect(scanRawJsonSecurity('{"a\\u0000b":1}').ok).toBe(false);
    expect(scanRawJsonSecurity('{"a":1,"a":2}').ok).toBe(false);
    expect(scanRawJsonSecurity('{"a":1,"\\u0061":2}').ok).toBe(false);
    // Same key in DIFFERENT objects MUST be allowed!
    expect(scanRawJsonSecurity('{"start":{"cx":0.5},"end":{"cx":0.6}}').ok).toBe(true);

    // Roundtrip JSON pack export & import + atomic failure non-destructive
    const packJson = exportAnimaticCameraPackJson(cutsById, []);
    const imported = importAnimaticCameraPackJson(packJson, {}, [], "skip");
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.cutsById[cuts[0].cutId]).toEqual(motion);
    }
    const existing = { "keep-me": motion };
    const badImport = importAnimaticCameraPackJson(
      '{"schema":"shitateya.storyboard-animatic-camera-pack","version":1,"cuts":{"c":{"start":{"cx":0.5,"cy":0.5,"zoom":1,"rotationDeg":0},"end":{"cx":0.5,"cy":0.5,"zoom":1,"rotationDeg":0},"holdInRatio":0.5,"holdOutRatio":0.5,"easing":"linear"}}}',
      existing,
      [],
      "skip",
    );
    expect(badImport.ok).toBe(false);
    expect(existing["keep-me"]).toEqual(motion);
  });

  it("シナリオ5: テーマ規約・10px未満ゼロ・disabled:opacityゼロ・単一role=alert・IME/LIFO Esc/blob猶予解放・#1129非退行", () => {
    const themeCss = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
    const definedVars = new Set(
      Array.from(themeCss.matchAll(/(--[a-z0-9-]+)\s*:/g)).map((m) => m[1]),
    );

    const files = [
      "src/features/storyboard/animaticCameraEngine.ts",
      "src/features/storyboard/animaticCameraStore.ts",
      "src/features/storyboard/AnimaticCameraOverlay.tsx",
      "src/features/storyboard/AnimaticCameraPanel.tsx",
      "src/features/storyboard/StoryboardAnimaticMonitor.tsx",
    ];

    for (const rel of files) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8");
      if (rel.endsWith(".tsx")) {
        expect(src, `${rel} no hex colors`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(src, `${rel} no rgba(`).not.toContain("rgba(");
        expect(src, `${rel} no text-white`).not.toContain("text-white");
        expect(src, `${rel} no --text-muted`).not.toContain("--text-muted");
        expect(src, `${rel} no --tone-red-`).not.toContain("--tone-red-");
        expect(src, `${rel} no <10px text`).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
        expect(src, `${rel} no disabled:opacity-*`).not.toMatch(/disabled:opacity-\d+/);
        for (const match of src.matchAll(/var\((--[a-z0-9-]+)\)/g)) {
          expect(definedVars.has(match[1]), `${rel} undefined CSS var ${match[1]}`).toBe(true);
        }
      }
    }

    const panelSrc = readFileSync(
      resolve(process.cwd(), "src/features/storyboard/AnimaticCameraPanel.tsx"),
      "utf8",
    );
    expect(panelSrc).toContain("isImeComposingKeyEvent");
    expect(panelSrc).toContain("ev.repeat");
    expect(panelSrc).toContain("registerModalEscapeHandler");
    expect(panelSrc).toContain("clearTimeout");
    expect(panelSrc).toContain("revokeObjectURL");
    expect(panelSrc).not.toContain('role="alert"'); // unified single role="alert" lives in StoryboardAnimaticMonitor

    const monitorSrc = readFileSync(
      resolve(process.cwd(), "src/features/storyboard/StoryboardAnimaticMonitor.tsx"),
      "utf8",
    );
    expect((monitorSrc.match(/重複時の扱い/g) ?? []).length).toBe(1);

    const cuts = createDefaultStoryboardCuts();
    const html = renderToStaticMarkup(
      createElement(StoryboardAnimaticMonitor, {
        projectId: "proj-1252",
        cuts,
        fps: 30,
        playheadMs: 0,
        isPlaying: false,
        loopPlayback: false,
        onSetPlayheadMs: () => {},
        onTogglePlayback: () => {},
        onSetIsPlaying: () => {},
        onStepCut: () => {},
        onSetLoopPlayback: () => {},
        onSelectCut: () => {},
      }),
    );
    expect(html).toContain("animatic-stage-viewport");
    expect(html).toContain("animatic-history-badge");
    expect(html).toContain("animatic-camera-panel-toggle-btn");
    expect(html).toContain("animatic-camera-overlay");
    expect(html).not.toContain("重複時の扱い");

    const panelHtml = renderToStaticMarkup(
      createElement(AnimaticCameraPanel, {
        open: true,
        cuts,
        activeCut: cuts[0],
        cutsById: {},
        motion: createDefaultAnimaticCameraMotion(),
        customPresets: [],
        fps: 30,
        displayMode: "stage",
        canUndo: false,
        canRedo: false,
        undoCount: 0,
        storageWarning: null,
        onClose: () => {},
        onChangeDisplayMode: () => {},
        onUpdateMotion: () => true,
        onToggleLock: () => {},
        onResetCut: () => {},
        onApplyPreset: () => {},
        onSaveCustomPreset: () => true,
        onDeleteCustomPreset: () => {},
        onToggleFavoritePreset: () => {},
        onUndo: () => {},
        onRedo: () => {},
        onImportPackJson: () => true,
        onNotify: () => {},
      }),
    );
    expect(panelHtml).toContain("animatic-camera-panel");
    expect(panelHtml).toContain("animatic-cam-preset-cam-builtin-dutch");
  });
});
