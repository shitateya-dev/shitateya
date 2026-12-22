# 利用者シナリオ: 保存・書き出し・絵コンテ下段・編集詳細・透かし比較のエラー配色と操作視認性の統一（Issue #635）

## ボーイスカウト整理（事前調査結論）

- **結論**: **局所対応**（先行別 Issue 切り出し不要）
- **根拠**: 今回の変更は、既存 18 コンポーネント内に閉じたエラー・警告・強調ボタン・診断表示の配色トークン置換（`--btn-danger-*` / `--tone-*` / `--accent-on-solid` / `--tone-blue-fg` / `--tone-purple-fg` / `--tone-cyan-fg` / 動的明度テキスト）、非幾何 `< 10px` UI 文字の 10px 以上への引き上げ、低コントラストな `disabled:opacity-*` および親ラッパー `opacity-60` の除去と高コントラスト無効トークン（`disabled:opacity-100`）への置換、およびハードコード暗色背景・文字色のテーマトークン化に限定される。コンポーネント分割・層移動・公開契約変更・他 PR 対象ファイルへの波及はないため、本丸内で局所対応とする。
- **固定暗色サブパネル・別対応境界**:
  - 本丸では `PhotoViewport.tsx` のエラー診断カード（L4122-4197）および `TimelineInspector.tsx` の固定暗色サブパネル・危険/警告ボタン群（L621-669, L839-924, L1461-1510）を**すべてテーマ連動トークン（`--bg-surface` / `--bg-panel` / `--btn-danger-*` / `--tone-amber-*` / `--tone-cyan-*` / `--text-primary`）へ統一する**（暗色固定とテーマ連動の混在を残さない）。
  - 対象外とした中規模パネル群（例: キーフレームグラフ・モーション追跡・アクションマクロ・色スウォッチ・レタッチ/覆い焼きパネル・世界観設定・音声パネル等）の `< 10px` / `disabled:opacity-*` / 親 `opacity-*` 整理は、変更範囲を 18 ファイルに絞るため本 PR には押し込まず別対応とする。

## 非干渉制約

- オープン PR `#632` が編集する 19 ファイル（`PrecisionSlider.tsx`, `BoneDeformEvalPanel.tsx`, `BoneDeformEvalStudioModal.tsx`, `InbetweenEvalPanel.tsx`, `InbetweenEvalStudioModal.tsx`, `CutReviewComparePanel.tsx`, `LipsyncEvalPanel.tsx`, `ScriptStoryboardPanel.tsx`, `StoryboardAnimaticMonitor.tsx`, `StoryboardWorkspace.tsx`, `ColorCurvesPanel.tsx`, `ColorNodeGraphPanel.tsx`, `FilmLookPanel.tsx`, `HslQualifierPanel.tsx`, `MediaPool.tsx`, `PowerWindowPanel.tsx`, `TopBar.tsx`, `ux-v21-polish-630.md`, `ux-v21-polish-630.test.ts`）は編集しない。
- オープン PR `#628`（Rust 側写真描画・書き出し）・`#631`（`packaging/macos/`）・`#634`（Rust 側シナリオ）とも重複させない。
- Rust 側ファイル（`crates/`, `src-tauri/`）および `packaging/` は編集しない。

## 対象ファイル（生産コード 18 ファイル）

1. **エラー・警告帯と状態バッジの配色統一（明暗両テーマで 4.5:1 以上）**（9 ファイル）
   - `src/features/topbar/SaveProjectModal.tsx`（L413 エラー帯。既存の `enabled:border-transparent` L392/L426 は `hover:border-*` 併存なしのため維持可）
   - `src/features/topbar/OpenProjectModal.tsx`（L910 エラー帯、L1536 `bg-[var(--accent-tint)] text-[var(--accent-focus)]`。既存の `enabled:border-transparent` L847/L893/L1063/L1304 は `hover:border-*` 併存なしのため維持可）
   - `src/features/topbar/ExportModal.tsx`（L268, L1870 素の `text-[var(--status-danger)]`, L1880, L1991, L2109 危険・エラー表示とボタン。L1251 `opacity-80` の実効コントラストも確認）
   - `src/features/topbar/RenderQueuePanel.tsx`（必須: L183「書き出し中」Dark **3.74:1** → `--tone-blue-*`、L194「失敗」Dark **3.76:1** & L716「中止」→ `--btn-danger-*`。一貫性統一: L188「完了」は Dark 5.08:1 / Light 6.04:1、L200「中止」は Dark 5.50:1 / Light 5.60:1 で既に 4.5:1 以上だが同一規約で `--tone-emerald-*` / `--tone-amber-*` へ統一）
   - `src/features/presets/PresetTunerPanel.tsx`（L312 エラー帯＋L251 警告バッジ＋非幾何 `< 10px` 解消）
   - `src/features/presets/BezierCurveEditor.tsx`（`PresetTunerPanel` 内で描画される子部品の `disabled:opacity-40`/`45` 3 箇所を無効トークン化）
   - `src/features/timeline/PreviewCacheDiagnosticsPanel.tsx`（L356, L562 危険バッジ＋L450 素の `text-[var(--status-danger)]`＋L619 非幾何 `複合クリップ` `text-[9px]` 解消）
   - `src/features/timeline/ImageSequencePanel.tsx`（L292 エラー帯＋非幾何 `< 10px` 解消。L544 `opacity-90` の実効コントラスト確認）
   - `src/features/timeline/TitleTemplatesPanel.tsx`（L706 親ラッパー `opacity-60` 除去＋L1221 error 分岐 **および L1222 warning 分岐 `text-amber-300`（Light 1.34:1）**＋L1285 削除/危険ボタン＋`disabled:opacity-*`＋非幾何 `< 10px` 解消。L517 `opacity-85` の実効コントラスト確認）
2. **絵コンテ下段（カットストリップ・カット編集詳細）**（2 ファイル、`StoryboardWorkspace.tsx` は PR `#632` 対象外）
   - `src/features/storyboard/StoryboardCutStrip.tsx`（サムネ上 L254/L260/L268 を含む非幾何 `< 10px` 12 箇所＋`disabled:opacity-*` 3 箇所＋強調文字コントラスト）
   - `src/features/storyboard/StoryboardCutEditor.tsx`（非幾何 `< 10px` 3 箇所＋L681 `bg-[var(--accent-tint)] text-[var(--accent-focus)]`＋L806 `text-[#f0c975]`（Light **1.48:1**））
3. **日常編集パネル・診断カード**（7 ファイル）
   - `src/features/timeline/TimelineInspector.tsx`（L888 `text-[#fecaca]`、L897 `bg-[#f59e0b]/15 text-[#fde68a]`（Light **1.11:1**）、L621-669/L839-924/L1461-1510 の固定暗色サブパネル・文字色をテーマ連動化、L1140 `text-[#8b5cf6]` on `bg-[#8b5cf6]/15`（Dark **2.97:1** / Light **3.51:1**）→ `--tone-purple-*`、L1166-1168 循環エラー帯 `text-[#e11d48]`（Light **4.12:1**）→ `--btn-danger-*`、L1568 `bg-[var(--accent-tint)] text-[var(--accent-focus)]` → `--tone-blue-fg`＋`disabled:opacity-*` 6 箇所＋非幾何 `< 10px` 解消）
   - `src/features/timeline/SubtitleInspectorTab.tsx`（L2500 エラー帯＋L360/L1844 `bg-[var(--accent-tint)] text-[var(--accent-focus)]`＋`disabled:opacity-*` 14 箇所＋非幾何 `< 10px` 解消）
   - `src/features/timeline/KaraokeSubtitlePanel.tsx`（L313 `bg-[var(--accent-tint)] text-[var(--accent-focus)]`＋`disabled:opacity-*` 5 箇所＋非幾何 `< 10px` 解消）
   - `src/features/timeline/ParentAnchorSection.tsx`（エラー帯確認＋`disabled:opacity-*` 4 箇所＋非幾何 `< 10px` 解消）
   - `src/features/timeline/SpeedRampPanel.tsx`（L411 親ラッパー `opacity-60` 除去＋`disabled:opacity-*` 4 箇所＋非幾何 `< 10px` 解消）
   - `src/features/photo/OnionSkinPanel.tsx`（L248/L259 `text-white` on `beforeColor`/`afterColor`（既定 `#3B82F6` **3.68:1** / `#22C55E` **2.28:1**）を背景色輝度に応じた高コントラスト文字色ヘルパーへ変更＋`bg-[var(--accent-focus)] text-white` 解消＋`disabled:opacity-*` 16 箇所＋非幾何 `< 10px` 解消）
   - `src/features/photo/PhotoViewport.tsx`（L4122-4197 エラー診断カード・スポイトエラー通知を**テーマ連動トークンへ完全統一** — `bg-[#23191b]` / `bg-[#172130]/80` / `bg-black/25` / `text-[#fecaca]` / `text-[var(--accent-focus)]`（Light **2.42:1**）混在を解消。L5363 透かしペン終了ボタン `text-white` → `--accent-on-solid`。L5588/L5590/L5611 `text-cyan-100`/`text-cyan-300`（Light **1.00:1 / 1.37:1**）→ `--tone-cyan-fg`。L5826 `bg-[var(--accent-tint)] text-[var(--accent-focus)]` → `--tone-blue-fg`）

## 想定利用者と目的

動画・画像・アニメの制作者が、**明るい画面表示（Light）・暗い画面表示（Dark）**の両方、および **1366×768（ノート PC 相当）・1920×1080（大画面）** の両画面サイズにおいて、対象 18 画面でエラー・警告・無効状態・強調ボタン・診断表示・補助ラベルを迷わず識別し、誤操作なく編集を続けられるようにする。

## 利用者シナリオ

### シナリオ 1: 保存・読み込み・書き出し・各種診断でエラーや失敗の通知を明暗両テーマで即座に読み取れる

1. 制作者が暗い画面表示および明るい画面表示で「新しい作品を保存」「プロジェクトを開く」「書き出し」「レンダーキュー」「プリセット調整」「プレビューキャッシュ診断」「連番画像」「タイトルテンプレート」「字幕詳細」「タイムライン詳細」「写真ビューポートのエラー診断」を開く。
2. エラー・失敗・中止・警告・危険操作の帯やバッジ、および診断カードが表示される。
   - **期待結果**:
     - `text-[var(--status-danger)]` を半透明背景（`/10`, `/15`）や `bg-surface`/`bg-panel` 上に直接載せた低コントラスト表記（Dark 実測 **3.42:1〜4.49:1**）を、既存の `--btn-danger-bg` / `--btn-danger-border` / `--btn-danger-fg`（Dark **8.59:1〜9.45:1**、Light **6.80:1**）へ統一する（`ExportModal.tsx:L1870` 素の `text-[var(--status-danger)]` および `PreviewCacheDiagnosticsPanel.tsx:L450` も含む）。
     - `RenderQueuePanel` の「書き出し中」（L183、Dark **3.74:1**）→ `--tone-blue-*`、「失敗」（L194、Dark **3.76:1**）→ `--btn-danger-*` へ統一する。L188「完了」・L200「中止」は既に 4.5:1 以上だが同一規約で `--tone-emerald-*` / `--tone-amber-*` へ揃える。
     - `TitleTemplatesPanel.tsx:L1222`（`text-amber-300` Light **1.34:1**）および `PresetTunerPanel.tsx:L251` を `--tone-amber-*` へ統一する。
     - `StoryboardCutEditor.tsx:L806`（`text-[#f0c975]` Light **1.48:1**）を `--tone-amber-fg` へ統一する。
     - `TimelineInspector.tsx` の L888（`text-[#fecaca]`）、L897（`bg-[#f59e0b]/15 text-[#fde68a]` Light **1.11:1**）、L1140（`text-[#8b5cf6]` on `/15` Dark **2.97:1** / Light **3.51:1**）、L1166-1168（`text-[#e11d48]` Light **4.12:1**）、および L621-669/L839-924/L1461-1510 の固定暗色サブパネル群を**すべてテーマ連動トークン**（`--bg-surface` / `--bg-panel` / `--btn-danger-*` / `--tone-amber-*` / `--tone-purple-*` / `--tone-cyan-*` / `--text-primary`）へ統一する。
     - `PhotoViewport.tsx` のエラー診断カード（L4122-4197）は**テーマ連動トークンへ完全統一**する（`bg-[var(--bg-surface)]`, `bg-[var(--btn-danger-bg)]`, `border-[var(--btn-danger-border)]`, `text-[var(--btn-danger-fg)]`, `bg-[var(--tone-blue-bg)]`, `text-[var(--tone-blue-fg)]`, `text-[var(--text-primary)]`）。背景幕は暗色半透明でもカード表面は不透明な `--bg-surface` でテーマ連動させるため、明暗両テーマで混在ゼロ・**4.5:1 以上**となる。さらに L5588/L5590/L5611 の `text-cyan-100` / `text-cyan-300` を `--tone-cyan-fg` へ統一する。
     - 診断・操作の動作そのものは変更しない。

### シナリオ 2: 絵コンテ下段のカット一覧と編集詳細で、補助バッジ・順序移動・削除・脚本出典を迷わず読み操作できる

1. 制作者が絵コンテ画面下段のカットストリップ（`StoryboardCutStrip`）と右側のカット編集詳細（`StoryboardCutEditor`）を、Dark・Light 両テーマおよび `1366×768` / `1920×1080` で操作する。
2. 各カードの順序番号・本番/仮絵・版数・回想・秒数増減・サムネイル上タイムコード/指示/再生バッジ（L254/L260/L268）・音声・脚本出典・追加カード注記、および移動・削除ボタン（先頭・末尾・1カット時の無効状態）を確認する。
   - **期待結果**:
     - 非幾何のバッジ・ボタン・ラベル（L254/L260/L268 のサムネ上バッジ含む）に `< 10px` が残らず、**すべて 10px 以上**である。
     - 無効状態の移動・削除ボタンが `disabled:opacity-25` / `30` ではなく、`--select-bg-disabled` / `--select-fg-disabled` / `--select-border-disabled` と `disabled:opacity-100`（`border border-transparent` 予約）で明確に無効と分かりつつ判別できる。
     - `StoryboardCutEditor.tsx:L681` の `bg-[var(--accent-tint)] text-[var(--accent-focus)]`（Dark **3.74:1**）やカード内強調文字（L295 等）を `text-[var(--tone-blue-fg)]`（Dark **6.73:1**）等へ置き換え、L806 の `text-[#f0c975]` を `--tone-amber-fg` へ統一し、明暗両テーマで **4.5:1 以上**を満たす。
     - `StoryboardWorkspace.tsx`（PR `#632` 対象）へ触れずに既存の並べ替え・複製・削除・秒数調整・脚本ジャンプがそのまま動作する。

### シナリオ 3: タイムライン詳細・字幕・カラオケ・親子設定・速度調整・透かし比較の操作と補助ラベルを判別できる

1. 制作者が Dark・Light 両テーマで `TimelineInspector`, `SubtitleInspectorTab`, `KaraokeSubtitlePanel`, `ParentAnchorSection`, `SpeedRampPanel`, `OnionSkinPanel`, `PresetTunerPanel`, `PreviewCacheDiagnosticsPanel`, `ImageSequencePanel`, `TitleTemplatesPanel` を操作する。
   - **期待結果**:
     - 対象ファイル内の非幾何 UI ボタン・バッジ・補助ラベル（`PreviewCacheDiagnosticsPanel.tsx:L619` `複合クリップ` を含む `text-[8px]` / `text-[9px]` / `text-[9.5px]` 等）を **10px 以上**へ引き上げる。
     - 対象ファイル内の低コントラスト `disabled:opacity-*`（100 未満）をすべて解消し、`--select-bg-disabled` / `--select-fg-disabled` / `--select-border-disabled` と `disabled:opacity-100` へ統一する。
     - **親ラッパーの `opacity-60` による二重減光**（`TitleTemplatesPanel.tsx:L706`, `SpeedRampPanel.tsx:L411`）を除去し、内部の各コントロールの無効トークンだけで無効状態を明示する。
     - 枠線なし小型ボタンへ `disabled:border-*` を足す場合は素の `border-transparent` を予約し、2px のガタつきや Tailwind v4 カスケード競合（`enabled:border-transparent` と `hover:border-*` の併存）を起こさない。
     - `OnionSkinPanel.tsx:L248, L259` の `style={{ backgroundColor: beforeColor/afterColor }}` 上の `text-white` を、背景色の相対輝度に応じて `#111318` / `#ffffff` のうちコントラスト比が高い方を選ぶヘルパー関数へ置換し、既定 `#3B82F6` / `#22C55E` および任意のユーザー指定色で **4.5:1 以上**を確保する。
     - `OnionSkinPanel` と `PhotoViewport.tsx:L5363` の `bg-[var(--accent-focus)] text-white`（Dark **3.25:1**）を `text-[var(--accent-on-solid)]`（Dark **5.72:1** / Light **6.70:1**）へ統一する。
     - 対象 18 ファイル内のすべての `bg-[var(--accent-tint)]` + `text-[var(--accent-focus)]`（`OpenProjectModal.tsx:L1536`, `RenderQueuePanel.tsx:L183`, `StoryboardCutEditor.tsx:L681`, `TimelineInspector.tsx:L1568`, `SubtitleInspectorTab.tsx:L360, L1844`, `KaraokeSubtitlePanel.tsx:L313`, `PhotoViewport.tsx:L5826`）を `text-[var(--tone-blue-fg)]` へ統一する。

### シナリオ 4: 回帰検証・ビルド済み CSS カスケード・実ブラウザ確認と明確な除外境界

- **自動テスト (`src/scenarios/ux-v22-polish-635.test.ts`)**: 修正前に期待理由で失敗し、修正後に全件通過することを検証する。正規表現一致だけに頼らず、以下を具体的に検査する:
  1. **テーマトークン & インライン背景色のコントラスト実計算**（Dark・Light 両方、4.5:1 以上）: `--btn-danger-*`, `--tone-*`, `--accent-on-solid`, `OnionSkinPanel` の `beforeColor`/`afterColor` 既定値（`#3B82F6`, `#22C55E`）に対する文字色選択ヘルパーの実行結果。
  2. **コンポーネント実描画（`renderToStaticMarkup`）検証**: `StoryboardCutStrip`, `StoryboardCutEditor`, `OnionSkinPanel`（`disabled` 状態含む）、`RenderQueuePanel`（`queued`/`running`/`completed`/`failed`/`cancelled` 全状態）、`PresetTunerPanel`（エラー・警告状態）等、条件分岐を含む要素で `disabled:opacity-*`（100 未満）・非 `disabled:` 親 `opacity-60`・`<10px` 非幾何ラベル・`text-amber-300`/`text-cyan-100`/`text-cyan-300`/`text-[#fecaca]`/`text-[#fde68a]`/`text-[#f0c975]`/`text-[#8b5cf6]`/`text-[#e11d48]` が残っていないこと。
  3. **全 18 ファイルの禁止パターン検査**: `disabled:opacity-<100`, 無効ラッパー `opacity-60`, `bg-[var(--accent-focus)]` + `text-white`, `bg-[var(--accent-tint)]` + `text-[var(--accent-focus)]`, `bg-[var(--status-danger)]/<N>` + `text-[var(--status-danger)]`, 素の `text-[var(--status-danger)]`（ホバー限定を除く）, ハードコード暗色診断カード混在（`PhotoViewport` L4122-4197、`TimelineInspector` L621-669/L839-924/L1461-1510）, `enabled:border-transparent` と `hover:border-*` の併存。
  4. **ビルド済み Tailwind v4 CSS カスケード順検証**: `dist/assets/*.css` 上で `disabled:*` が `hover:*` より後に出力されること。
- **品質ゲート**: `python3 scripts/arch-check.py && pnpm typecheck && pnpm lint && pnpm test && pnpm build` が全件通過すること（`cargo` は実行しない）。
- **実ブラウザ確認**: 本番ビルド（`vite preview`）を Headless Chromium で `1366×768` および `1920×1080` × Dark / Light で開き、コンソールエラー `0`・ページエラー `0`・横はみ出し `0px` を確認する。変更前後の注釈付きスクリーンショット（`screenshot-redact` + `pr-media-attach`）を PR 本文へ添付する。
- **除外する要素（明示リスト）**:
  - `PhotoViewport.tsx:L3882` のキャンバスルーラー隅単位 `px`（`text-[8px]`・幾何ルーラー表記）。
  - `PhotoViewport.tsx` のキャンバス直上オーバーレイ（暗色背景幕 `--canvas-hud-bg` または暗色写真プレビュー上に限定された `text-white` 表示: L3971, L4006, L4825, L4839, L5038, L5188）。
  - グラフ・曲線・スライダー内の SVG 座標・目盛り補助数値。
  - PR `#632` 対象の 19 ファイル（特に `StoryboardWorkspace.tsx`）、Rust 側コード、`packaging/`。
  - 通常の起動操作だけでは遷移しにくい条件付きエラー分岐（`photo-preview-error-diagnostic`, `photo-eyedropper-error-diagnostic`, `image-sequence-error`, `SaveProjectModal`/`OpenProjectModal` の実保存失敗時）は、自動テストのソース・実計算・描画検証で担保し、PR 本文に未到達範囲を明記する。
