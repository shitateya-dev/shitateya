import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TitleTemplatesPanel } from "../features/timeline/TitleTemplatesPanel";
import {
  applyTemplateStyleToSubtitleCues,
  BUILTIN_TITLE_TEMPLATES,
  buildTitleInsertionPayload,
  countActiveFavoriteTemplates,
  duplicateTitleTemplate,
  exportCustomTitleTemplatesJson,
  favoriteTitleTemplatesStore,
  filterTitleTemplates,
  importCustomTitleTemplatesJson,
  MAX_TITLE_FONT_SIZE_PX,
  restoreSubtitleCueStyles,
} from "../features/timeline/titleTemplatesEngine";
import type { SubtitleCueDto } from "../generated/bindings";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

function makeCue(
  id: string,
  text: string,
  startMs: number,
  endMs: number,
  colorHex: string,
): SubtitleCueDto {
  return {
    id,
    startMs,
    endMs,
    text,
    style: {
      fontFamily: "Noto Sans JP",
      fontSize: 32,
      fontWeight: 700,
      colorHex,
      outlineColorHex: "#000000",
      outlineWidth: 2,
      backgroundHex: "#111111",
      backgroundOpacity: 0.7,
      position: "bottom",
      offsetX: 0,
      offsetY: 0,
      letterSpacing: 0,
      animation: "none",
      typewriterRevealMs: null,
    },
    karaoke: null,
  };
}

describe("シナリオ: タイトル／テロップテンプレート管理 (#670)", () => {
  it("1. お気に入りピン留め・先頭優先表示・お気に入りのみ絞込・孤立 ID 除外・破損データ復旧", () => {
    const storage = createMemoryStorage();
    // Corrupt JSON safely falls back to []
    storage.setItem(favoriteTitleTemplatesStore.storageKey, "{corrupt json");
    expect(favoriteTitleTemplatesStore.load(storage)).toEqual([]);

    const target = BUILTIN_TITLE_TEMPLATES[2];
    const afterAdd = favoriteTitleTemplatesStore.toggle(target.id, storage);
    expect(afterAdd).toEqual([target.id]);

    // Orphaned deleted ID excluded from active count
    favoriteTitleTemplatesStore.save([target.id, "deleted_custom_999"], storage);
    expect(
      countActiveFavoriteTemplates(
        BUILTIN_TITLE_TEMPLATES,
        favoriteTitleTemplatesStore.load(storage),
      ),
    ).toBe(1);

    // Favorites appear first in filtered list
    const ordered = filterTitleTemplates(BUILTIN_TITLE_TEMPLATES, {
      favoriteIds: favoriteTitleTemplatesStore.load(storage),
    });
    expect(ordered[0].id).toBe(target.id);

    // Favorites-only returns just pinned item
    const favOnly = filterTitleTemplates(BUILTIN_TITLE_TEMPLATES, {
      favoriteOnly: true,
      favoriteIds: favoriteTitleTemplatesStore.load(storage),
    });
    expect(favOnly).toHaveLength(1);
    expect(favOnly[0].id).toBe(target.id);

    // Empty favorites + favoriteOnly returns empty array
    const none = filterTitleTemplates(BUILTIN_TITLE_TEMPLATES, {
      favoriteOnly: true,
      favoriteIds: [],
    });
    expect(none).toHaveLength(0);
  });

  it("2. ワンクリック複製で元テンプレート非破壊・一意名/ID 自動生成・既定保護", () => {
    const base = BUILTIN_TITLE_TEMPLATES[0];
    const origColor = base.defaults.accentColor;

    const dup1 = duplicateTitleTemplate(base, BUILTIN_TITLE_TEMPLATES, {
      accentColor: "#12ab34",
    });
    expect(dup1.isCustom).toBe(true);
    expect(dup1.id).not.toBe(base.id);
    expect(dup1.name).toBe(`${base.name}（コピー）`);
    expect(dup1.defaults.accentColor).toBe("#12ab34");
    expect(base.defaults.accentColor).toBe(origColor);

    const dup2 = duplicateTitleTemplate(base, [dup1, ...BUILTIN_TITLE_TEMPLATES]);
    expect(dup2.id).not.toBe(dup1.id);
    expect(dup2.name).toBe(`${base.name}（コピー 2）`);
  });

  it("3. JSON 書き出し・読み込み往復一致・極端値/不正色サニタイズ・重複回避・破損 JSON 保護", () => {
    // 0 custom templates export safely refuses
    const emptyRes = exportCustomTitleTemplatesJson([]);
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.count).toBe(0);

    const custom = duplicateTitleTemplate(BUILTIN_TITLE_TEMPLATES[1], BUILTIN_TITLE_TEMPLATES, {
      fontSizePx: 48,
      accentColor: "#33aaee",
    });
    const exp = exportCustomTitleTemplatesJson([custom]);
    expect(exp.ok).toBe(true);
    expect(exp.count).toBe(1);
    expect(exp.json).toBeTruthy();

    // Round-trip into fresh list preserves values
    const round = importCustomTitleTemplatesJson(exp.json ?? "", BUILTIN_TITLE_TEMPLATES);
    expect(round.ok).toBe(true);
    expect(round.imported).toHaveLength(1);
    expect(round.imported[0].name).toBe(custom.name);
    expect(round.imported[0].defaults.fontSizePx).toBe(48);
    expect(round.imported[0].defaults.accentColor).toBe("#33aaee");

    // Duplicate ID/name safely renamed without overwriting existing custom template
    const dupImport = importCustomTitleTemplatesJson(exp.json ?? "", [
      custom,
      ...BUILTIN_TITLE_TEMPLATES,
    ]);
    expect(dupImport.ok).toBe(true);
    expect(dupImport.renamedCount).toBe(1);
    expect(dupImport.imported[0].id).not.toBe(custom.id);
    expect(dupImport.imported[0].name).not.toBe(custom.name);

    // Extreme fontSizePx / invalid hex color are sanitized cleanly; malformed entry skipped
    const dirtyJson = JSON.stringify({
      templates: [
        {
          id: "ext_dirty",
          name: "外部共有テスト",
          category: "title_card",
          defaults: {
            primaryText: "見出し",
            accentColor: "not-a-color",
            textColor: "zzz",
            backgroundColor: "#223344",
            backgroundOpacity: 9.5,
            fontSizePx: 9999,
            durationMs: 4000,
            positionX: 0.5,
            positionY: 0.5,
            alignment: "center",
            animationIn: "none",
            animationOut: "none",
            safeAreaPaddingPct: 5,
            fontFamily: "Noto Sans JP",
            secondaryText: "",
          },
        },
        { bad: true },
        { id: "bad_cat", name: "不正", category: "unknown", defaults: {} },
      ],
    });
    const dirtyRes = importCustomTitleTemplatesJson(dirtyJson, BUILTIN_TITLE_TEMPLATES);
    expect(dirtyRes.ok).toBe(true);
    expect(dirtyRes.imported).toHaveLength(1);
    expect(dirtyRes.skippedInvalid).toBe(2);
    expect(dirtyRes.imported[0].defaults.fontSizePx).toBe(MAX_TITLE_FONT_SIZE_PX);
    expect(dirtyRes.imported[0].defaults.accentColor).toMatch(/^#[0-9a-f]{6}$/i);
    expect(dirtyRes.imported[0].defaults.textColor).toMatch(/^#[0-9a-f]{6}$/i);
    expect(dirtyRes.imported[0].defaults.backgroundOpacity).toBe(1);

    // Corrupt JSON fails safely
    expect(importCustomTitleTemplatesJson("{broken", [custom]).ok).toBe(false);
    expect(importCustomTitleTemplatesJson("   ", [custom]).ok).toBe(false);
  });

  it("4. 既存字幕への一括スタイル適用と 1 回 Undo/Redo で本文・時刻を一切壊さず復元する", () => {
    const cues: SubtitleCueDto[] = [
      makeCue("c1", "最初のセリフ", 0, 2000, "#ffffff"),
      makeCue("c2", "二番目のセリフ", 2500, 5000, "#ffeeaa"),
    ];
    const tpl = BUILTIN_TITLE_TEMPLATES[0];
    const payload = buildTitleInsertionPayload(
      tpl,
      { textColor: "#00ffaa", fontSizePx: 44 },
      1920,
      1080,
      0,
    );

    const applied = applyTemplateStyleToSubtitleCues(cues, payload);
    expect(applied.appliedCount).toBe(2);
    expect(applied.cues[0].text).toBe("最初のセリフ");
    expect(applied.cues[0].startMs).toBe(0);
    expect(applied.cues[0].endMs).toBe(2000);
    expect(applied.cues[0].style.colorHex.toLowerCase()).toBe("#00ffaa");
    expect(applied.cues[1].style.colorHex.toLowerCase()).toBe("#00ffaa");

    // 1-step Undo restores exact previous styles without touching text/times
    const undone = restoreSubtitleCueStyles(applied.cues, applied.previousStyles);
    expect(undone.restoredCount).toBe(2);
    expect(undone.cues[0].style.colorHex).toBe("#ffffff");
    expect(undone.cues[1].style.colorHex).toBe("#ffeeaa");
    expect(undone.cues[1].text).toBe("二番目のセリフ");
    expect(undone.cues[1].startMs).toBe(2500);

    // 1-step Redo reapplies
    const redone = restoreSubtitleCueStyles(undone.cues, undone.currentStyles);
    expect(redone.cues[0].style.colorHex.toLowerCase()).toBe("#00ffaa");
    expect(redone.cues[1].style.colorHex.toLowerCase()).toBe("#00ffaa");
  });

  it("5. パネル SSR 描画にお気に入り・複製・JSON共有・一括適用が表示され、内部 ID 露出なし", () => {
    const html = renderToStaticMarkup(
      createElement(TitleTemplatesPanel, {
        storage: createMemoryStorage(),
        subtitleCount: 3,
      }),
    );
    expect(html).toContain("お気に入り");
    expect(html).toContain("複製");
    expect(html).toContain("マイテンプレート JSON 共有");
    expect(html).toContain("既存字幕へスタイル一括適用（3 件）");
    expect(html).toContain("適用を元に戻す");
    expect(html).not.toContain("py-0.2");
  });
});
