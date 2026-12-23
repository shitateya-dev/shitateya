import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { AssetComparisonPanel } from "../features/library/AssetComparisonPanel";
import { AssetStyleBiblePanel } from "../features/library/AssetStyleBiblePanel";
import {
  AudioAssetPreviewBar,
  formatPreviewSeconds,
  isPlayableAudioUrl,
} from "../features/library/AudioAssetPreviewBar";
import {
  type AssetLibraryClient,
  createBrowserAssetLibraryClient,
  createSeedLibraryEntries,
} from "../features/library/assetLibraryClient";
import { assetLibraryActions, getAssetLibraryState } from "../features/library/assetLibraryStore";
import { SharedAssetLibraryModal } from "../features/library/SharedAssetLibraryModal";
import { RenderQueuePanel } from "../features/topbar/RenderQueuePanel";
import {
  applyBulkNamingTemplate,
  BULK_NAMING_DEFAULT_TEMPLATE,
  createPresetRenderJob,
  detectDuplicateOutputPaths,
  duplicateRenderJob,
  loadRenderQueueFromStorage,
  RENDER_QUEUE_STORAGE_KEY,
  type RenderQueueJob,
  type StorageLike,
  saveRenderQueueToStorage,
  updateRenderJobFormat,
  updateRenderJobPreset,
} from "../features/topbar/renderQueueEngine";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

function createMemoryStorage(): StorageLike & { dump: () => Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem(key) {
      return map.get(key) ?? null;
    },
    setItem(key, value) {
      map.set(key, value);
    },
    removeItem(key) {
      map.delete(key);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function parseCssBlockVars(css: string, selectorRegex: RegExp): Record<string, string> {
  const match = css.match(selectorRegex);
  if (!match) {
    throw new Error(`CSS selector block not found: ${selectorRegex}`);
  }
  const vars: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const varMatch = line.match(/^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/i);
    if (varMatch) {
      vars[varMatch[1]] = varMatch[2].trim();
    }
  }
  return vars;
}

function parseColor(raw: string): RgbaColor {
  const trimmed = raw.trim();
  if (trimmed.startsWith("#") && trimmed.length === 7) {
    return {
      r: Number.parseInt(trimmed.slice(1, 3), 16),
      g: Number.parseInt(trimmed.slice(3, 5), 16),
      b: Number.parseInt(trimmed.slice(5, 7), 16),
      a: 1,
    };
  }
  const rgbaMatch = trimmed.match(
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/i,
  );
  if (rgbaMatch) {
    return {
      r: Number(rgbaMatch[1]),
      g: Number(rgbaMatch[2]),
      b: Number(rgbaMatch[3]),
      a: rgbaMatch[4] === undefined ? 1 : Number(rgbaMatch[4]),
    };
  }
  throw new Error(`Unsupported color value: ${raw}`);
}

function compositeOver(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const a = fg.a;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function relativeLuminance(color: RgbaColor): number {
  const channel = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

function contrastRatio(fgRaw: string, bgRaw: string): number {
  const bg = parseColor(bgRaw);
  const fg = compositeOver(parseColor(fgRaw), bg);
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function findHardcodedDarkPatterns(markup: string): string[] {
  const banned = [
    "bg-[#111318]",
    "bg-[#101217]",
    "bg-[#111722]",
    "bg-[#161e2b]",
    "bg-[#162d22]",
    "bg-[#17263a]",
    "bg-[#2e2412]",
    "bg-[#2c1717]",
    "bg-[#2a2215]",
    "bg-[#27191b]",
    "bg-[#362911]",
    "text-[#fecaca]",
    "text-[#fde68a]",
    "text-[#fef3c7]",
    "text-[#f4b0b0]",
    "text-[#8bc2ff]",
    "text-[#8ce6b5]",
    "text-[#fbbf24]",
  ];
  return banned.filter((token) => markup.includes(token));
}

function findLowContrastAccentButtons(markup: string): string[] {
  const hits: string[] = [];
  const matches = markup.matchAll(/class="[^"]*bg-\[var\(--accent-focus\)\][^"]*"/g);
  for (const m of matches) {
    if (/\btext-white\b/.test(m[0])) {
      hits.push(m[0]);
    }
  }
  return hits;
}

function buildMinimalStudio(): StudioStateController {
  const client = createBrowserStudioClient();
  const project: ProjectSnapshotDto_Serialize = {
    id: "proj_deliver_577",
    name: "春の新製品ローンチ",
    width: 1920,
    height: 1080,
    fps: 30,
    backgroundColor: "#000000",
    activeWorkspace: "timeline",
    layers: [],
    selectedLayerId: null,
    selectedLayerIds: [],
    mediaPool: [],
    timeline: {
      durationMs: 30_000,
      playheadMs: 0,
      tracks: [],
      clips: [],
      selectedClipId: null,
    },
    history: { canUndo: false, canRedo: false, undoCount: 0, redoCount: 0 },
  } as unknown as ProjectSnapshotDto_Serialize;

  return {
    client,
    project,
    mediaPool: [],
    selectedLayerId: null,
    addMediaAssetsFromPaths: async () => undefined,
    syncProjectSnapshot: () => undefined,
  } as unknown as StudioStateController;
}

describe("Issue #577: 共有素材ライブラリの音声試聴・一括取込、レンダーキュー複製・仕様切替・一括命名、Light/Dark 視認性", () => {
  beforeEach(() => {
    const client = createBrowserAssetLibraryClient({
      initialEntries: createSeedLibraryEntries(),
    });
    assetLibraryActions.resetStore(client);
  });

  it("音声試聴コントロールは音声素材にのみ表示され、非音声素材・不正URLを安全に保護する", () => {
    const seeds = createSeedLibraryEntries();
    const audioEntry = seeds.find((e) => e.kind === "audio");
    const imageEntry = seeds.find((e) => e.kind === "image");
    const modelEntry = seeds.find((e) => e.kind === "model3d");
    expect(audioEntry).toBeDefined();
    expect(imageEntry).toBeDefined();
    expect(modelEntry).toBeDefined();

    if (!audioEntry || !imageEntry || !modelEntry) return;

    const audioHtml = renderToStaticMarkup(
      createElement(AudioAssetPreviewBar, { entry: audioEntry, active: true }),
    );
    expect(audioHtml).toContain('data-testid="asset-library-audio-preview"');
    expect(audioHtml).toContain('data-testid="asset-library-audio-play-btn"');
    expect(audioHtml).toContain("試聴再生");
    expect(audioHtml).toContain("--:-- / --:--");

    // 負の検証: 画像・3Dモデルには音声試聴バーを出さない
    const imageHtml = renderToStaticMarkup(
      createElement(AudioAssetPreviewBar, { entry: imageEntry, active: true }),
    );
    const modelHtml = renderToStaticMarkup(
      createElement(AudioAssetPreviewBar, { entry: modelEntry, active: true }),
    );
    expect(imageHtml).toBe("");
    expect(modelHtml).toBe("");

    // URL 判定の負の検証と正の検証
    expect(isPlayableAudioUrl(null)).toBe(false);
    expect(isPlayableAudioUrl("")).toBe(false);
    expect(isPlayableAudioUrl("library://id/bgm.wav")).toBe(false);
    expect(isPlayableAudioUrl("data:audio/wav;base64,AAAA")).toBe(true);
    expect(isPlayableAudioUrl("https://example.com/bgm.mp3")).toBe(true);
    expect(formatPreviewSeconds(-5)).toBe("0:00");
    expect(formatPreviewSeconds(73)).toBe("1:13");
  });

  it("共有素材ライブラリの複数選択一括取り込みで重複排除・0件ガード・部分失敗分離が機能し、2件以上選択時のみ一括ボタンが表示される", async () => {
    await assetLibraryActions.loadEntries();
    const seeds = getAssetLibraryState().entries;
    const idA = seeds[0].id;
    const idB = seeds[1].id;
    const studio = buildMinimalStudio();

    // 負の検証: 0件選択時は一括取り込みを実行せず状態を変えない
    const emptyBatch = await assetLibraryActions.importEntriesToProject({
      projectId: "proj_deliver_577",
      projectName: "春の新製品ローンチ",
      entryIds: [],
    });
    expect(emptyBatch.totalRequested).toBe(0);
    expect(emptyBatch.succeeded).toHaveLength(0);
    expect(emptyBatch.failed).toHaveLength(0);

    // 負の検証: 1件選択時は一括取り込みボタンを出さない
    assetLibraryActions.setPickedEntries([idA]);
    const singlePickHtml = renderToStaticMarkup(
      createElement(SharedAssetLibraryModal, {
        open: true,
        studio,
        onClose: () => undefined,
      }),
    );
    expect(singlePickHtml).not.toContain('data-testid="asset-library-batch-import-btn"');

    // 2件選択時に「選択した 2 件をまとめて取り込む」ボタンが表示される
    assetLibraryActions.setPickedEntries([idA, idB]);
    const multiPickHtml = renderToStaticMarkup(
      createElement(SharedAssetLibraryModal, {
        open: true,
        studio,
        onClose: () => undefined,
      }),
    );
    expect(multiPickHtml).toContain('data-testid="asset-library-batch-import-btn"');
    expect(multiPickHtml).toContain("選択した 2 件をまとめて取り込む");

    // 重複 ID を含めて一括取り込みしても重複排除されて 2 件だけ実行される
    const batchResult = await assetLibraryActions.importEntriesToProject({
      projectId: "proj_deliver_577",
      projectName: "春の新製品ローンチ",
      entryIds: [idA, idB, idA, "  "],
    });
    expect(batchResult.totalRequested).toBe(2);
    expect(batchResult.succeeded).toHaveLength(2);
    expect(batchResult.failed).toHaveLength(0);
    expect(getAssetLibraryState().statusBanner?.tone).toBe("success");
    expect(getAssetLibraryState().statusBanner?.message).toContain("2 件");

    // 部分失敗分離: 1件目が成功し2件目が失敗しても成功分を保持して件数を分けて通知する
    const baseClient = createBrowserAssetLibraryClient({
      initialEntries: createSeedLibraryEntries(),
    });
    const flakyClient: AssetLibraryClient = {
      ...baseClient,
      async importToProject(params) {
        if (params.entryId === "missing_asset_id") {
          throw new Error("素材ファイルが見つかりません");
        }
        return baseClient.importToProject(params);
      },
    };
    assetLibraryActions.resetStore(flakyClient);
    await assetLibraryActions.loadEntries();
    const partial = await assetLibraryActions.importEntriesToProject({
      projectId: "proj_deliver_577",
      projectName: "春の新製品ローンチ",
      entryIds: [idA, "missing_asset_id"],
    });
    expect(partial.succeeded).toHaveLength(1);
    expect(partial.failed).toHaveLength(1);
    expect(getAssetLibraryState().statusBanner?.tone).toBe("info");
    expect(getAssetLibraryState().statusBanner?.message).toContain("1 件を取り込み");
    expect(getAssetLibraryState().statusBanner?.message).toContain("1 件で失敗");
  });

  it("レンダーキューでジョブ複製・インライン仕様切替・一括命名テンプレート（禁止文字除去/空拒否/重複連番/非待機保護）と再読込復元ができる", () => {
    const storage = createMemoryStorage();
    const ytJob = createPresetRenderJob({
      presetId: "youtube_1080p",
      projectId: "proj_deliver_577",
      baseFileName: "春の新製品",
      durationMs: 60_000,
      id: "job_yt_1",
      createdAt: "2026-12-23T00:00:00.000Z",
    });
    const completedJob: RenderQueueJob = {
      ...createPresetRenderJob({
        presetId: "client_review_light",
        projectId: "proj_deliver_577",
        baseFileName: "春の新製品",
        durationMs: 60_000,
        id: "job_done_1",
        createdAt: "2026-12-23T00:01:00.000Z",
      }),
      status: "completed",
      progressPct: 100,
      outputPath: "already_done_final.mp4",
    };
    const failedJob: RenderQueueJob = {
      ...createPresetRenderJob({
        presetId: "tiktok_shorts_9x16",
        projectId: "proj_deliver_577",
        baseFileName: "春の新製品",
        durationMs: 30_000,
        id: "job_fail_1",
        createdAt: "2026-12-23T00:02:00.000Z",
      }),
      status: "failed",
      progressPct: 45,
      errorMessage: "出力先への書き込みに失敗しました",
    };

    // 1. 複製: 失敗ジョブを複製すると待機中・進捗0・エラーなしになり、連続複製でも出力名が一意になる
    let queue = duplicateRenderJob([ytJob, completedJob, failedJob], "job_fail_1", {
      id: "job_dup_1",
    });
    queue = duplicateRenderJob(queue, "job_fail_1", { id: "job_dup_2" });
    const dup1 = queue.find((j) => j.id === "job_dup_1");
    const dup2 = queue.find((j) => j.id === "job_dup_2");
    expect(dup1?.status).toBe("queued");
    expect(dup1?.progressPct).toBe(0);
    expect(dup1?.errorMessage).toBeUndefined();
    expect(dup1?.outputPath).not.toBe(failedJob.outputPath);
    expect(dup2?.outputPath).not.toBe(dup1?.outputPath);
    // 元失敗ジョブは破壊されない
    expect(queue.find((j) => j.id === "job_fail_1")?.status).toBe("failed");

    // 存在しない ID の複製は現状維持
    expect(duplicateRenderJob(queue, "unknown_id")).toHaveLength(queue.length);

    // 2. インラインプリセット/形式切替: 見積もり容量・拡張子・fps が即時再計算される
    const beforeBytes = queue.find((j) => j.id === "job_yt_1")?.estimatedBytes ?? 0;
    queue = updateRenderJobPreset(queue, "job_yt_1", "youtube_4k");
    const after4k = queue.find((j) => j.id === "job_yt_1");
    expect(after4k?.width).toBe(3840);
    expect(after4k?.fps).toBe(60);
    expect(after4k?.estimatedBytes).toBeGreaterThan(beforeBytes);

    // 無効なプリセット ID は現状維持（負の検証）
    expect(
      updateRenderJobPreset(queue, "job_yt_1", "invalid_preset" as "youtube_1080p").find(
        (j) => j.id === "job_yt_1",
      )?.presetId,
    ).toBe("youtube_4k");

    // 静止画形式への切替 → fps=0, durationMs=0, .png 拡張子
    queue = updateRenderJobFormat(queue, "job_dup_2", "png");
    const photoJob = queue.find((j) => j.id === "job_dup_2");
    expect(photoJob?.format).toBe("png");
    expect(photoJob?.fps).toBe(0);
    expect(photoJob?.durationMs).toBe(0);
    expect(photoJob?.outputPath.endsWith(".png")).toBe(true);

    // 静止画から動画へ戻すと安全な解像度・fps・durationMs が復元される
    queue = updateRenderJobFormat(queue, "job_dup_2", "webm_vp9");
    const restoredVideo = queue.find((j) => j.id === "job_dup_2");
    expect(restoredVideo?.fps).toBe(30);
    expect(restoredVideo?.durationMs).toBe(30_000);
    expect(restoredVideo?.outputPath.endsWith(".webm")).toBe(true);

    // 3. 一括命名テンプレート: 空拒否（負の検証）
    const rejected = applyBulkNamingTemplate(queue, "   ", {
      projectName: "春の新製品",
      date: "20261223",
    });
    expect(rejected.rejectedReason).toBe("empty_template");
    expect(rejected.appliedCount).toBe(0);

    // 禁止文字サニタイズ＋{index} 省略時の重複自動連番＋完了/失敗ジョブ保護
    const named = applyBulkNamingTemplate(queue, "{project}:/\\*{date}", {
      projectName: "春/新製品*2026",
      date: "20261223",
    });
    expect(named.rejectedReason).toBeNull();
    expect(named.appliedCount).toBe(3); // yt_1, dup_1, dup_2 (queued のみ)
    expect(named.jobs.find((j) => j.id === "job_done_1")?.outputPath).toBe(
      "already_done_final.mp4",
    );
    expect(named.jobs.find((j) => j.id === "job_fail_1")?.status).toBe("failed");

    const queuedPaths = named.jobs.filter((j) => j.status === "queued").map((j) => j.outputPath);
    expect(new Set(queuedPaths).size).toBe(queuedPaths.length);
    for (const p of queuedPaths) {
      expect(p).not.toMatch(/[\\/:*?"<>|]/);
      expect(p).toContain("20261223");
    }
    expect(detectDuplicateOutputPaths(named.jobs)).toHaveLength(0);

    // デフォルトテンプレート展開確認
    const defaultNamed = applyBulkNamingTemplate(named.jobs, BULK_NAMING_DEFAULT_TEMPLATE, {
      projectName: "SpringLaunch",
      date: "20261223",
    });
    expect(defaultNamed.jobs.find((j) => j.id === "job_yt_1")?.outputPath).toBe(
      "SpringLaunch_youtube_4k_20261223.mp4",
    );

    // 4. 再読込復元
    saveRenderQueueToStorage(defaultNamed.jobs, storage);
    expect(storage.dump()[RENDER_QUEUE_STORAGE_KEY]).toBeTruthy();
    const reloaded = loadRenderQueueFromStorage(storage);
    expect(reloaded).toHaveLength(defaultNamed.jobs.length);
    expect(reloaded.find((j) => j.id === "job_yt_1")?.outputPath).toBe(
      "SpringLaunch_youtube_4k_20261223.mp4",
    );
    expect(reloaded.find((j) => j.id === "job_yt_1")?.presetId).toBe("youtube_4k");
    expect(reloaded.find((j) => j.id === "job_done_1")?.outputPath).toBe("already_done_final.mp4");
  });

  it("Light/Dark 両テーマのトークンが WCAG AA を満たし、対象画面から暗色固定枠・低コントラスト白文字ボタンが排除されている（負の検証付き）", () => {
    const themeCss = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
    const darkVars = parseCssBlockVars(themeCss, /:root\s*\{([^}]*)\}/);
    const lightVars = parseCssBlockVars(themeCss, /\[data-theme="light"\]\s*\{([^}]*)\}/);

    // 負の検証: 破綻ケースを検査ヘルパーに与えたとき必ず不合格を返すこと
    expect(contrastRatio("#ffffff", darkVars["--accent-focus"])).toBeLessThan(4.5);
    expect(contrastRatio("#fecaca", lightVars["--bg-panel"])).toBeLessThan(4.5);
    expect(contrastRatio("#fde68a", lightVars["--bg-surface"])).toBeLessThan(4.5);
    expect(findHardcodedDarkPatterns('<div class="bg-[#111318] text-[#fecaca]">bad</div>')).toEqual(
      ["bg-[#111318]", "text-[#fecaca]"],
    );
    expect(
      findLowContrastAccentButtons(
        '<button class="bg-[var(--accent-focus)] text-white">x</button>',
      ),
    ).toHaveLength(1);

    // 正の検証: Dark / Light 双方の採用トークンペアが WCAG AA (>= 4.5) を満たすこと
    for (const [themeName, vars] of [
      ["dark", darkVars],
      ["light", lightVars],
    ] as const) {
      expect(
        contrastRatio(vars["--accent-on-solid"], vars["--accent-focus"]),
        `${themeName} primary button`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(vars["--btn-danger-fg"], vars["--toast-error-bg"]),
        `${themeName} error banner`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(vars["--tone-amber-fg"], vars["--bg-panel"]),
        `${themeName} amber badge`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(vars["--tone-blue-fg"], vars["--bg-panel"]),
        `${themeName} blue recipe badge`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(vars["--tone-emerald-fg"], vars["--bg-panel"]),
        `${themeName} emerald badge`,
      ).toBeGreaterThanOrEqual(4.5);
    }

    // 実装コンポーネント描画に暗色固定パターンと低コントラスト白文字ボタンが 0 件であること
    const seeds = createSeedLibraryEntries();
    assetLibraryActions.resetStore(
      createBrowserAssetLibraryClient({ initialEntries: createSeedLibraryEntries() }),
    );
    const studio = buildMinimalStudio();
    const rqJob: RenderQueueJob = {
      ...createPresetRenderJob({
        presetId: "youtube_1080p",
        projectId: "proj_deliver_577",
        baseFileName: "検証作品",
        durationMs: 30_000,
        id: "rq_fail_visual",
      }),
      status: "failed",
      errorMessage: "書き出し先フォルダーへ保存できません",
    };

    const libraryHtml = renderToStaticMarkup(
      createElement(SharedAssetLibraryModal, { open: true, studio, onClose: () => undefined }),
    );
    const compareHtml = renderToStaticMarkup(
      createElement(AssetComparisonPanel, {
        pickedEntries: [seeds[0], seeds[1]],
        candidateEntries: seeds,
        mutating: false,
        projectName: "検証作品",
        resolveThumbSrc: () => "data:image/svg+xml,<svg/>",
        onThumbError: () => undefined,
        onImportEntry: () => undefined,
        onOpenDetail: () => undefined,
        onSwapPair: () => undefined,
        onOpenStyleBible: () => undefined,
        onQuickPickTopTwo: () => undefined,
      }),
    );
    const bibleHtml = renderToStaticMarkup(
      createElement(AssetStyleBiblePanel, {
        pickedEntries: [seeds[0], seeds[1]],
        candidateEntries: seeds,
        targetTheme: "テスト",
        format: "standard",
        copied: false,
        resolveThumbSrc: () => "data:image/svg+xml,<svg/>",
        onThumbError: () => undefined,
        onChangeTargetTheme: () => undefined,
        onChangeFormat: () => undefined,
        onRemoveReference: () => undefined,
        onCopyBible: () => undefined,
        onQuickPickTopThree: () => undefined,
      }),
    );
    const rqHtml = renderToStaticMarkup(
      createElement(RenderQueuePanel, {
        jobs: [rqJob],
        projectId: "proj_deliver_577",
        baseFileName: "検証作品",
        durationMs: 30_000,
        isRunning: false,
        onChangeJobs: () => undefined,
        onStartBatch: () => undefined,
        onCancelBatch: () => undefined,
      }),
    );

    const exportModalSrc = readFileSync(
      resolve(process.cwd(), "src/features/topbar/ExportModal.tsx"),
      "utf8",
    );

    expect(findHardcodedDarkPatterns(libraryHtml)).toEqual([]);
    expect(findHardcodedDarkPatterns(compareHtml)).toEqual([]);
    expect(findHardcodedDarkPatterns(bibleHtml)).toEqual([]);
    expect(findHardcodedDarkPatterns(rqHtml)).toEqual([]);
    expect(findHardcodedDarkPatterns(exportModalSrc)).toEqual([]);

    expect(findLowContrastAccentButtons(libraryHtml)).toEqual([]);
    expect(findLowContrastAccentButtons(compareHtml)).toEqual([]);
    expect(findLowContrastAccentButtons(bibleHtml)).toEqual([]);
    expect(findLowContrastAccentButtons(rqHtml)).toEqual([]);

    // レンダーキュー新 UI の描画確認
    expect(rqHtml).toContain('data-testid="render-queue-naming-bar"');
    expect(rqHtml).toContain('data-testid="render-queue-duplicate-rq_fail_visual"');
    expect(rqHtml).toContain('data-testid="render-queue-preset-select-rq_fail_visual"');
    expect(rqHtml).toContain('data-testid="render-queue-format-select-rq_fail_visual"');
  });
});
