import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { PortableAssetsModal } from "../features/timeline/PortableAssetsModal";
import { portableAssetsActions } from "../features/timeline/portableAssetsStore";

describe("Issue #480: 場面内素材と設定の収集・不足特定・再リンク", () => {
  beforeEach(() => {
    portableAssetsActions.resetForTest();
  });

  it("不足素材の場面名と複数使用箇所を表示し、再リンクで全使用箇所を一括復旧する", () => {
    portableAssetsActions.setSnapshot(
      [
        {
          key: "asset_key_shared_logo",
          displayName: "logo.png",
          usages: [
            { kind: "timeline_clip", name: "本編ロゴ", sceneName: null },
            { kind: "timeline_clip", name: "導入ロゴ", sceneName: "導入シーン" },
          ],
          relinkedTo: null,
        },
      ],
      {
        copiedCount: 4,
        reusedCount: 1,
        renamedCollisionCount: 1,
        missingCount: 1,
        adoptedVersions: ["ep1-trailer-v2"],
        cutOverrideLabels: ["予告専用ジャケット"],
        manifestIncluded: true,
      },
    );

    const html = renderToStaticMarkup(
      createElement(PortableAssetsModal, { open: true, onClose: () => {} }),
    );
    expect(html).toContain("素材収集・不足確認");
    expect(html).toContain("logo.png");
    expect(html).toContain("本編タイムライン");
    expect(html).toContain("場面: 導入シーン");
    expect(html).toContain("採用版 ep1-trailer-v2");
    expect(html).toContain("例外: 予告専用ジャケット");
    expect(html).not.toContain("asset_key_shared_logo");

    const res = portableAssetsActions.relinkItem(
      "asset_key_shared_logo",
      "common/logo_restored.png",
    );
    expect(res.ok).toBe(true);
    expect(res.restoredUsageCount).toBe(2);

    const afterHtml = renderToStaticMarkup(
      createElement(PortableAssetsModal, { open: true, onClose: () => {} }),
    );
    expect(afterHtml).toContain("不足 0 件");
    expect(afterHtml).toContain("2 箇所すべて復旧");
  });

  it("空指定や上位フォルダ遡りの不正な再リンク指定を拒否する", () => {
    portableAssetsActions.setSnapshot(
      [
        {
          key: "asset_key_bgm",
          displayName: "bgm.wav",
          usages: [{ kind: "audio_split_edit", name: "導入SE", sceneName: "導入シーン" }],
          relinkedTo: null,
        },
      ],
      null,
    );

    expect(portableAssetsActions.relinkItem("asset_key_bgm", "   ").ok).toBe(false);
    expect(portableAssetsActions.relinkItem("asset_key_bgm", "../../secret.wav").ok).toBe(false);
    expect(portableAssetsActions.relinkItem("missing_key", "ok.wav").ok).toBe(false);
  });

  it("不足 0 件の状態でもモーダルが崩れず正常描画される", () => {
    portableAssetsActions.setSnapshot([], {
      copiedCount: 5,
      reusedCount: 0,
      renamedCollisionCount: 1,
      missingCount: 0,
      adoptedVersions: [],
      cutOverrideLabels: [],
      manifestIncluded: false,
    });
    const html = renderToStaticMarkup(
      createElement(PortableAssetsModal, { open: true, onClose: () => {} }),
    );
    expect(html).toContain("不足 0 件");
    expect(html).toContain("同名別名");
    expect(html).toContain("不足している素材はありません");
  });
});
