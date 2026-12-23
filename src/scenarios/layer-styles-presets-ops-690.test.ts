import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LayerStylesPanel } from "../features/photo/LayerStylesPanel";
import {
  applyLayerStylePreset,
  createDefaultLayerStyleConfig,
  LAYER_STYLE_PRESETS,
} from "../features/photo/layerStylesEngine";
import {
  applyGlobalLight,
  countActiveFavoriteLayerStyles,
  deleteCustomLayerStyle,
  exportCustomLayerStylesJson,
  importCustomLayerStylesJson,
  loadCustomLayerStyles,
  loadFavoriteLayerStyleIds,
  pasteLayerStyleSelective,
  saveCustomLayerStyle,
  scaleLayerStyles,
  toggleFavoriteLayerStyleId,
} from "../features/photo/layerStylesPresetStore";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe("シナリオ: Photo レイヤースタイルの自作保存・選択貼り付け・光源同期・拡大縮小・JSON 共有 (#690)", () => {
  it("1. 自作スタイル保存・お気に入り固定・削除・既定 5 種保護・孤立 ID 除外・破損データ復旧", () => {
    const storage = createMemoryStorage();
    storage.setItem("shitateya.photo.customLayerStyles.v1", "{bad json");
    storage.setItem("shitateya.photo.favoriteLayerStyles.v1", "{bad json");
    expect(loadCustomLayerStyles(storage)).toEqual([]);
    expect(loadFavoriteLayerStyleIds(storage)).toEqual([]);

    const config = applyLayerStylePreset("youtube-punch-title");
    // Empty name & built-in duplicate name rejected
    expect(saveCustomLayerStyle("   ", config, [], storage).ok).toBe(false);
    expect(
      saveCustomLayerStyle(`  ${LAYER_STYLE_PRESETS[0].label}  `, config, [], storage).ok,
    ).toBe(false);

    const saved = saveCustomLayerStyle("番組専用タイトル", config, [], storage);
    expect(saved.ok).toBe(true);
    expect(saved.presets).toHaveLength(1);
    const savedId = saved.preset?.id ?? "";

    // Duplicate custom name rejected
    expect(saveCustomLayerStyle("番組専用タイトル", config, saved.presets ?? [], storage).ok).toBe(
      false,
    );

    // Reload from storage matches
    expect(loadCustomLayerStyles(storage)).toHaveLength(1);

    // Favorites pin & orphan exclusion
    let favs = toggleFavoriteLayerStyleId(savedId, [], storage);
    favs = toggleFavoriteLayerStyleId(LAYER_STYLE_PRESETS[0].id, favs, storage);
    expect(countActiveFavoriteLayerStyles(saved.presets ?? [], favs)).toBe(2);

    // Built-in delete protected
    expect(deleteCustomLayerStyle(LAYER_STYLE_PRESETS[0].id, saved.presets ?? [], storage).ok).toBe(
      false,
    );

    // Deleting custom leaves orphaned favorite ID safely excluded from active count
    const deleted = deleteCustomLayerStyle(savedId, saved.presets ?? [], storage);
    expect(deleted.ok).toBe(true);
    expect(countActiveFavoriteLayerStyles(deleted.presets, favs)).toBe(1);
  });

  it("2. 項目別の選択貼り付けで非対象項目を保持し、未コピー/0 件選択を安全に拒否する", () => {
    const target = createDefaultLayerStyleConfig();
    target.stroke.enabled = true;
    target.stroke.sizePx = 9;
    target.stroke.colorHex = "#ff00aa";

    const source = applyLayerStylePreset("youtube-punch-title");
    source.stroke.sizePx = 2;
    source.stroke.colorHex = "#00ff00";
    source.dropShadow.enabled = true;
    source.dropShadow.distancePx = 14;

    // Negative guards
    expect(pasteLayerStyleSelective(target, null, ["dropShadow"]).ok).toBe(false);
    expect(pasteLayerStyleSelective(target, source, []).ok).toBe(false);

    // Paste ONLY dropShadow -> stroke stays untouched!
    const pasted = pasteLayerStyleSelective(target, source, ["dropShadow"]);
    expect(pasted.ok).toBe(true);
    expect(pasted.appliedCount).toBe(1);
    expect(pasted.config.dropShadow.enabled).toBe(true);
    expect(pasted.config.dropShadow.distancePx).toBe(14);
    expect(pasted.config.stroke.sizePx).toBe(9);
    expect(pasted.config.stroke.colorHex).toBe("#ff00aa");
  });

  it("3. グローバル光源（角度・高度）の一括同期・範囲外クランプ・連動オフ保護", () => {
    const config = applyLayerStylePreset("gold-metallic-emboss");
    config.dropShadow.enabled = true;
    config.dropShadow.angleDeg = 45;
    config.bevelEmboss.enabled = true;
    config.bevelEmboss.angleDeg = 120;

    // Linked: clamps extreme angles and updates both effects
    const synced = applyGlobalLight(config, 999, -20, true);
    expect(synced.angleDeg).toBe(180);
    expect(synced.altitudeDeg).toBe(0);
    expect(synced.config.dropShadow.angleDeg).toBe(180);
    expect(synced.config.bevelEmboss.angleDeg).toBe(180);

    // Unlinked: keeps original angles untouched
    const unlinked = applyGlobalLight(config, -60, 45, false);
    expect(unlinked.config.dropShadow.angleDeg).toBe(45);
    expect(unlinked.config.bevelEmboss.angleDeg).toBe(120);
  });

  it("4. 効果の一括拡大縮小（25%〜400%）が境界クランプされ無効項目を変更・有効化しない", () => {
    const config = createDefaultLayerStyleConfig();
    config.dropShadow.enabled = true;
    config.dropShadow.distancePx = 10;
    config.dropShadow.blurPx = 20;
    config.stroke.enabled = true;
    config.stroke.sizePx = 50;
    config.outerGlow.enabled = false;
    config.outerGlow.blurPx = 12;

    const scaled = scaleLayerStyles(config, 200);
    expect(scaled.scalePct).toBe(200);
    expect(scaled.scaledCount).toBe(2);
    expect(scaled.config.dropShadow.distancePx).toBe(20);
    expect(scaled.config.dropShadow.blurPx).toBe(40);
    // Clamped at stroke max 64
    expect(scaled.config.stroke.sizePx).toBe(64);
    // Disabled outerGlow MUST remain disabled and unchanged
    expect(scaled.config.outerGlow.enabled).toBe(false);
    expect(scaled.config.outerGlow.blurPx).toBe(12);

    // Out-of-range percentage clamped to 25%..400%
    expect(scaleLayerStyles(config, 5).scalePct).toBe(25);
    expect(scaleLayerStyles(config, 9999).scalePct).toBe(400);
  });

  it("5. JSON パック書き出し・読み込み往復一致・極端値/不正色サニタイズ・重複処理・破損保護", () => {
    expect(exportCustomLayerStylesJson([]).ok).toBe(false);

    const saved = saveCustomLayerStyle(
      "ロゴ装飾パックA",
      applyLayerStylePreset("neon-cyber-glow"),
      [],
      null,
    );
    const customList = saved.presets ?? [];
    const exp = exportCustomLayerStylesJson(customList);
    expect(exp.ok).toBe(true);
    expect(exp.count).toBe(1);

    // Round-trip into clean list
    const rt = importCustomLayerStylesJson(exp.json ?? "", []);
    expect(rt.ok).toBe(true);
    expect(rt.imported).toHaveLength(1);
    expect(rt.imported[0].name).toBe("ロゴ装飾パックA");

    // Duplicate skip mode
    const skipRes = importCustomLayerStylesJson(exp.json ?? "", customList, "skip");
    expect(skipRes.ok).toBe(false);
    expect(skipRes.skippedDuplicate).toBe(1);

    // Duplicate rename mode
    const renameRes = importCustomLayerStylesJson(exp.json ?? "", customList, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamedCount).toBe(1);
    expect(renameRes.imported[0].name).toBe("ロゴ装飾パックA（2）");

    // Sanitize dirty payload & skip invalid entries
    const dirty = JSON.stringify({
      styles: [
        {
          name: "境界テスト",
          config: {
            enabled: true,
            dropShadow: {
              enabled: true,
              colorHex: "bad",
              blurPx: 9999,
              distancePx: -5,
              opacity: 5,
            },
          },
        },
        { bad: true },
        { name: "", config: {} },
      ],
    });
    const dirtyRes = importCustomLayerStylesJson(dirty, []);
    expect(dirtyRes.ok).toBe(true);
    expect(dirtyRes.imported).toHaveLength(1);
    expect(dirtyRes.skippedInvalid).toBe(2);
    expect(dirtyRes.imported[0].config.dropShadow.blurPx).toBe(128);
    expect(dirtyRes.imported[0].config.dropShadow.distancePx).toBe(0);
    expect(dirtyRes.imported[0].config.dropShadow.opacity).toBe(1);
    expect(dirtyRes.imported[0].config.dropShadow.colorHex).toMatch(/^#[0-9a-f]{6}$/i);

    // Corrupt JSON safe fail
    expect(importCustomLayerStylesJson("{broken", customList).ok).toBe(false);
  });

  it("6. LayerStylesPanel SSR 描画で全機能が表示され、内部 ID 露出や不正クラスがない", () => {
    const html = renderToStaticMarkup(
      createElement(LayerStylesPanel, {
        config: applyLayerStylePreset("youtube-punch-title"),
        storage: createMemoryStorage(),
        onChange: () => {},
      }),
    );
    expect(html).toContain("選択項目のみ貼付");
    expect(html).toContain("グローバル光源");
    expect(html).toContain("効果の一括拡大縮小（25%〜400%）");
    expect(html).toContain("自作スタイルパック JSON 共有");
    expect(html).toContain("お気に入り");
    expect(html).not.toContain("lstyle_");
  });
});
