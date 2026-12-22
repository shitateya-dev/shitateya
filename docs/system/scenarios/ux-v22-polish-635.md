# 利用者シナリオ: 保存・書き出し・絵コンテ下段・編集詳細・透かし比較のエラー配色と操作視認性の統一（Issue #635）

## ボーイスカウト整理（事前調査結論）

- **結論**: **局所対応**（先行別 Issue 切り出し不要）
- **根拠**: 今回の変更は、既存 17 コンポーネント内に閉じたエラー・警告・強調ボタンの配色トークン置換（`--btn-danger-*` / `--tone-*` / `--accent-on-solid` / `--tone-blue-fg` への統一）、非幾何 `< 10px` UI 文字の 10px 以上への引き上げ、低コントラストな `disabled:opacity-*` の高コントラスト無効トークン（`disabled:opacity-100`）への置換、および一部診断カードのハードコード暗色背景・文字色のテーマトークン化に限定される。コンポーネント分割・層移動・公開契約変更・他 PR 対象ファイルへの波及はないため、本丸内で局所対応とする。
- **範囲外の構造負債メモ**: 今回の対象外とした中規模パネル群（例: キーフレームグラフ・モーション追跡・アクションマクロ・色スウォッチ・世界観設定・音声パネル等）の `< 10px` / `disabled:opacity-*` 整理は、変更範囲を 17 ファイルに絞るため本 PR には押し込まず別対応とする。

## 非干渉制約

- オープン PR `#632` が編集する 19 ファイル（`PrecisionSlider.tsx`, `BoneDeformEvalPanel.tsx`, `BoneDeformEvalStudioModal.tsx`, `InbetweenEvalPanel.tsx`, `InbetweenEvalStudioModal.tsx`, `CutReviewComparePanel.tsx`, `LipsyncEvalPanel.tsx`, `ScriptStoryboardPanel.tsx`, `StoryboardAnimaticMonitor.tsx`, `StoryboardWorkspace.tsx`, `ColorCurvesPanel.tsx`, `ColorNodeGraphPanel.tsx`, `FilmLookPanel.tsx`, `HslQualifierPanel.tsx`, `MediaPool.tsx`, `PowerWindowPanel.tsx`, `TopBar.tsx`, `ux-v21-polish-630.md`, `ux-v21-polish-630.test.ts`）は編集しない。
- オープン PR `#628`（Rust 側写真描画・書き出し）・`#631`（`packaging/macos/`）・`#634`（Rust 側シナリオ）とも重複させない。
- Rust 側ファイル（`crates/`, `src-tauri/`）および `packaging/` は編集しない。

## 対象ファイル（生産コード 17 ファイル）

1. **エラー・警告帯の配色統一（明暗両テーマで 4.5:1 以上）**（8 ファイル）
   - `src/features/topbar/SaveProjectModal.tsx`（L413 エラー帯）
   - `src/features/topbar/OpenProjectModal.tsx`（L910 エラー帯）
   - `src/features/topbar/ExportModal.tsx`（L268, L1880, L1991, L2109 危険・エラー表示とボタン）
   - `src/features/topbar/RenderQueuePanel.tsx`（L188/194/200 ステータスバッジ、L716 中止ボタン）
   - `src/features/presets/PresetTunerPanel.tsx`（L312 エラー帯＋非幾何 `< 10px` 解消）
   - `src/features/timeline/PreviewCacheDiagnosticsPanel.tsx`（L356, L562 危険バッジ＋非幾何 `< 10px` 解消）
   - `src/features/timeline/ImageSequencePanel.tsx`（L292 エラー帯＋非幾何 `< 10px` 解消）
   - `src/features/timeline/TitleTemplatesPanel.tsx`（L1221 エラー帯、L1285 削除/危険ボタン＋`disabled:opacity-*`＋非幾何 `< 10px` 解消）
2. **絵コンテ下段（カットストリップ・カット編集詳細）**（2 ファイル、`StoryboardWorkspace.tsx` は PR `#632` 対象外）
   - `src/features/storyboard/StoryboardCutStrip.tsx`（非幾何 `< 10px` 12 箇所＋`disabled:opacity-*` 3 箇所＋強調文字コントラスト）
   - `src/features/storyboard/StoryboardCutEditor.tsx`（非幾何 `< 10px` 3 箇所＋`accent-tint` 上の `accent-focus` 文字コントラスト）
3. **日常編集パネル・診断カード**（7 ファイル）
   - `src/features/timeline/TimelineInspector.tsx`（L888 ハードコード `text-[#fecaca]` 解消＋`disabled:opacity-*` 6 箇所＋非幾何 `< 10px` 解消）
   - `src/features/timeline/SubtitleInspectorTab.tsx`（L2500 エラー帯＋`disabled:opacity-*` 14 箇所＋非幾何 `< 10px` 解消）
   - `src/features/timeline/KaraokeSubtitlePanel.tsx`（`disabled:opacity-*` 5 箇所＋非幾何 `< 10px` 解消）
   - `src/features/timeline/ParentAnchorSection.tsx`（エラー帯確認＋`disabled:opacity-*` 4 箇所＋非幾何 `< 10px` 解消）
   - `src/features/timeline/SpeedRampPanel.tsx`（`disabled:opacity-*` 4 箇所＋非幾何 `< 10px` 解消）
   - `src/features/photo/OnionSkinPanel.tsx`（`bg-[var(--accent-focus)] text-white` 解消＋`disabled:opacity-*` 16 箇所＋非幾何 `< 10px` 解消）
   - `src/features/photo/PhotoViewport.tsx`（L4124/L4132/L4141/L4147/L4186/L4190 エラー診断カードのハードコード暗色背景・`#fecaca` 解消＋L5363 透かしペン終了ボタン `text-white` 解消）

## 想定利用者と目的

動画・画像・アニメの制作者が、**明るい画面表示（Light）・暗い画面表示（Dark）**の両方、および **1366×768（ノート PC 相当）・1920×1080（大画面）** の両画面サイズにおいて、保存・読み込み・書き出し・待機一覧・プリセット調整・プレビュー診断・連番・テンプレート・絵コンテ下段・タイムライン詳細・字幕・親子設定・速度調整・透かし比較・写真エラー診断の各画面で、エラー・警告・無効状態・強調ボタン・補助ラベルを迷わず識別し、誤操作なく編集を続けられるようにする。

## 利用者シナリオ

### シナリオ 1: 保存・読み込み・書き出し・各種診断でエラーや失敗の通知を明暗両テーマで即座に読み取れる

1. 制作者が暗い画面表示および明るい画面表示で「新しい作品を保存」「プロジェクトを開く」「書き出し」「レンダーキュー」「プリセット調整」「プレビューキャッシュ診断」「連番画像」「タイトルテンプレート」「字幕詳細」「タイムライン詳細」「写真ビューポートのエラー診断」を開く。
2. エラー・失敗・中止・危険操作の帯やバッジ、および診断カードが表示される。
   - **期待結果**:
     - `text-[var(--status-danger)]` を `bg-[var(--status-danger)]/10` や `/15` の上に載せた低コントラスト表記（Dark 実測 **3.42:1〜4.01:1**）を、既存の `--btn-danger-bg` / `--btn-danger-border` / `--btn-danger-fg`（Dark **8.59:1〜9.45:1**、Light **6.80:1**）へ統一する。
     - `RenderQueuePanel` の「完了」「中止」バッジおよびエラー・警告の半透明背景表記も、対応する `--tone-emerald-*` / `--tone-amber-*` へ統一し、明暗両テーマで **4.5:1 以上**を満たす。
     - `TimelineInspector` L888 のハードコード `text-[#fecaca]`（Light の白地上で **1.11:1**）を `--btn-danger-*` トークンへ統一する。
     - `PhotoViewport` のプレビューエラー診断カード（L4124/L4132/L4141/L4147）およびスポイトエラー診断（L4186/L4190）で、ハードコード暗色背景（`#23191b` / `#172130`）と `var(--text-primary)` / `#fecaca` が混在して Light テーマで読めなくなる不整合を解消し、**明暗両テーマで 4.5:1 以上**の視認性を確保する（暗色オーバーレイとして固定する場合は `--canvas-hud-*` / 高コントラスト明色テキストを徹底し、テーマ連動する場合は `--bg-surface` / `--btn-danger-*` / `--tone-blue-*` を統一して使う）。
     - 診断・操作の動作そのもの（保存エラー表示・失敗再試行・中止ボタン・診断閉じるボタン）は変更しない。

### シナリオ 2: 絵コンテ下段のカット一覧と編集詳細で、補助バッジ・順序移動・削除・脚本出典を迷わず読み操作できる

1. 制作者が絵コンテ画面下段のカットストリップ（`StoryboardCutStrip`）と右側のカット編集詳細（`StoryboardCutEditor`）を、Dark・Light 両テーマおよび `1366×768` / `1920×1080` で操作する。
2. 各カードの順序番号・本番/仮絵・版数・回想・秒数増減・タイムコード・音声・脚本出典・追加カード注記、および移動・削除ボタン（先頭・末尾・1カット時の無効状態）を確認する。
   - **期待結果**:
     - 非幾何のバッジ・ボタン・ラベルに `< 10px`（`text-[9px]` 等）が残らず、**すべて 10px 以上**である。
     - 無効状態の移動・削除ボタンが `disabled:opacity-25` / `30` ではなく、`--select-bg-disabled` / `--select-fg-disabled` / `--select-border-disabled` と `disabled:opacity-100` で明確に無効と分かりつつ判別できる。
     - `bg-[var(--accent-tint)]` 上の `text-[var(--accent-focus)]`（Dark **3.74:1**）やカード内タイムコード強調が `text-[var(--tone-blue-fg)]`（Dark **6.73:1**）等の高コントラストトークンへ置き換わり、明暗両テーマで **4.5:1 以上**を満たす。
     - `StoryboardWorkspace.tsx`（PR `#632` 対象）へ触れずに既存の並べ替え・複製・削除・秒数調整・脚本ジャンプがそのまま動作する。

### シナリオ 3: タイムライン詳細・字幕・カラオケ・親子設定・速度調整・透かし比較の操作と補助ラベルを判別できる

1. 制作者が Dark・Light 両テーマで `TimelineInspector`, `SubtitleInspectorTab`, `KaraokeSubtitlePanel`, `ParentAnchorSection`, `SpeedRampPanel`, `OnionSkinPanel`, `PresetTunerPanel`, `PreviewCacheDiagnosticsPanel`, `ImageSequencePanel`, `TitleTemplatesPanel` を操作する。
   - **期待結果**:
     - 対象ファイル内の非幾何 UI ボタン・バッジ・補助ラベル（`text-[8px]` / `text-[9px]` / `text-[9.5px]` 等）を **10px 以上**へ引き上げる。
     - 対象ファイル内の低コントラスト `disabled:opacity-*`（100 未満）をすべて解消し、`--select-bg-disabled` / `--select-fg-disabled` / `--select-border-disabled` と `disabled:opacity-100` へ統一する。
     - 枠線なし小型ボタンへ `disabled:border-*` を足す場合は `border border-transparent`（または `enabled:border-transparent` ではなく `hover:border-*` と競合しない素の `border-transparent`）を予約し、2px のガタつきや Tailwind v4 のカスケード競合による枠線消失を起こさない。
     - `OnionSkinPanel` と `PhotoViewport` 透かし HUD の `bg-[var(--accent-focus)] text-white`（Dark **3.25:1**）を `text-[var(--accent-on-solid)]`（Dark **5.72:1** / Light **6.70:1**）へ統一する。
     - 対象 17 ファイル内で `bg-[var(--accent-tint)]` 上の `text-[var(--accent-focus)]` が残る場合は `text-[var(--tone-blue-fg)]` へ統一する。
     - 既存の入力・切替・無効条件・状態遷移は変更しない。

### シナリオ 4: 回帰検証・ビルド済み CSS カスケード・実ブラウザ確認と除外事項

- **自動テスト**: `src/scenarios/ux-v22-polish-635.test.ts` にて、対象 17 ファイルの実ソース・トークンコントラスト計算・実描画・Tailwind v4 ビルド済み CSS カスケード（`border-transparent` / `hover:border-*` / `disabled:*` 優先順）を検証し、**修正前に期待理由で失敗し、修正後に全件成功**することを確認する。
- **品質ゲート**: `python3 scripts/arch-check.py && pnpm typecheck && pnpm lint && pnpm test && pnpm build` が全件通過すること（`cargo` は実行しない）。
- **実ブラウザ確認**: 本番ビルド（`vite preview`）を Headless Chromium で `1366×768` および `1920×1080` × Dark / Light で開き、コンソールエラー `0`・ページエラー `0`・横はみ出し `0px` を確認する。変更前後の注釈付きスクリーンショット（`screenshot-redact` + `pr-media-attach`）を PR 本文へ添付する。
- **除外する要素**:
  - 幾何的に狭いキャンバス内目盛り・タイムラインルーラー数値・グラフ内 SVG 補助座標ラベル。
  - PR `#632` 対象の 19 ファイル（特に `StoryboardWorkspace.tsx`）、Rust 側コード、`packaging/`。
  - 条件付き分岐で実データ投入が画面上から再現できない一部状態（プレビューエラー診断等）は自動テスト／ソース・コントラスト検証と明示注記で担保する。
