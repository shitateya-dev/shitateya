# 設定集・作品管理・各種小窓・補正一覧・画面枠の視認性と操作性改善シナリオ（Issue #645）

## 対象者と目的

映像・静止画・作品設定を横断して制作する担当者が、設定集（版管理・配役・本文編集・左一覧）、シリーズ管理（所属設定・一覧ボード）、切り抜き合成、各種小窓（共有素材・サイズ変更・まとめて書き出し・作品設定・一時復旧・整列操作）、補正一覧（層効果・各種フィルタ・構図見本・発展編集）、および画面全体の枠を使って作業を進める場面を扱う。

目的は、大画面（1920×1080）とノート PC（1366×768）の両サイズ、および暗め・明るめの両表示配色において、すべての案内文・状態札・操作ボタン・無効項目・条件付き警告を実効コントラスト比 `4.5:1` 以上かつ `10px` 以上で明確に読み分けられ、対象の小窓を背景の通常クリック時のみ安全に閉じられ、状態変化でボタンの枠線や配置が揺れず、残存していた強調／危険ボタン・枠線カスケード・固定配色・親要素減衰の不具合をまとめて解消することである。

## ボーイスカウト整理の判断

- 結論：**局所対応のみ（構造変更を伴う別 Issue 切り出しは不要）**
- 根拠：対象 18 ファイル内の表示トークン・文字サイズ・無効状態スタイル・固定配色（Tailwind パレット名および生 hex）のテーマ対応・背景クリックガード・状態変化時の枠線予約の局所調整に閉じており、ファイル分割・層移動・公開契約の変更を伴わない。また、並行してオープン中の PR #636・#640・#642・#644 の変更対象ファイルおよび Rust 側・配布設定には一切触れない。

## 対象 18 ファイル

1. `src/App.tsx`
2. `src/features/bible/BibleVersionPanel.tsx`
3. `src/features/bible/ShotCastingBoard.tsx`
4. `src/features/bible/WorldBibleSidebar.tsx`
5. `src/features/bible/WorldBibleEditor.tsx`
6. `src/features/keying/ChromaKeyPanel.tsx`
7. `src/features/project/SeriesAssignmentControls.tsx`
8. `src/features/project/SeriesBoardView.tsx`
9. `src/features/library/SharedAssetLibraryModal.tsx`
10. `src/features/photo/CanvasSizeModal.tsx`
11. `src/features/photo/SnsBatchExportModal.tsx`
12. `src/features/recovery/StudioOverlays.tsx`
13. `src/features/topbar/ProjectSettingsModal.tsx`
14. `src/features/inspector/LayerTransformEffectsPanel.tsx`
15. `src/features/inspector/SmartFiltersPanel.tsx`
16. `src/features/presets/SceneCompositionPresetsPanel.tsx`
17. `src/features/timeline/ProEditsInspectorTab.tsx`
18. `src/features/photo/AlignDistributePopover.tsx`

## シナリオ 1：設定集・切り抜き合成・シリーズ所属の強調／危険ボタン・親減衰・状態札を明暗両テーマで判読する

- 通常の入口：
  - 設定集ワークスペースで版管理パネル・配役ボード・左一覧・本文編集（削除確認中 `confirmDelete` を含む）を開く。
  - 静止画または動画の切り抜き合成パネル（有効状態・無効状態の両方）を開く。
  - 作品管理でシリーズ所属設定と一覧ボードを開く。
- 経過：
  1. 濃い強調背景（`--accent-focus`）および濃い危険背景（`--status-danger`）を持つ主要ボタン・選択中切替ボタンと、薄い強調背景の選択中・通知札を暗め・明るめの両表示配色で確認する。
  2. 版管理・配役ボード・左一覧・本文編集・一覧ボードにある種別・警告・確認済み・削除・ホバー時危険文字（`hover:text-[var(--status-danger)]`）等の色付き札や補助文字を明暗両テーマで確認する。
  3. 入力未完了や処理中の無効ボタン・無効入力欄、祖先要素の半透明減衰（`ShotCastingBoard` / `WorldBibleSidebar` / `ChromaKeyPanel` 等の非 `disabled:` な `opacity-*` ラッパー）、極小文字（`10px` 未満）の状態札を確認する。
- 期待する観測結果：
  - `bg-[var(--accent-focus)]` 上の文字は `--accent-on-solid`、`bg-[var(--status-danger)]` 上の文字は `--status-danger-on-solid` を用い、固定の `text-white` を一切残さず暗め・明るめ両テーマで `4.5:1` 以上を確保する（暗めでの `3.25:1` / `3.63:1` 割れを解消）。
  - 薄い強調背景（`--accent-tint`）上の強調文字は `--tone-blue-fg` とし、暗めでのコントラスト割れ（`--bg-surface` 上 `3.74:1` / `--bg-panel` 上 `4.14:1` -> `7.46:1` 相当）を解消する。
  - 明るいテーマで背景に溶け込む固定パレット色（`amber-*` / `cyan-*` / `emerald-*` / `rose-*` 等）、生 hex 色指定（`text-[#...]` / `bg-[#...]` / `border-[#...]`）、および低コントラストな `text-[var(--status-danger)]` / `hover:text-[var(--status-danger)]`（暗め `3.54:1`〜`4.49:1`）を既存セマンティックトークン（`--tone-amber-*` / `--tone-cyan-*` / `--tone-emerald-*` / `--btn-danger-*` 等）へ統一し、暗め・明るめ両テーマで `4.5:1` 以上を確保する。
  - 通常 UI 操作文字・ラベル・状態札はすべて `10px` 以上である。
  - 無効状態は `disabled:opacity-*` および祖先要素の半透明減衰（`opacity-45` / `opacity-55` / `opacity-60` / `opacity-75` / `opacity-80` 等のテキスト減衰ラッパー）を使わず、不透明の `--select-bg-disabled` / `--select-fg-disabled` / `--select-border-disabled`＋`disabled:opacity-100`＋`disabled:cursor-not-allowed`＋ベース `border` 予約で表現する。
  - 濃い強調／危険ボタンのホバーは `enabled:hover:brightness-110`（または既存の明示的ホバー色トークン）に統一し、`hover:opacity-90` や `enabled:` のない `hover:brightness-*` を残さない。
- 維持すべき状態：
  - 設定集の版比較・採用・配役割当・削除確認、切り抜き調整、シリーズ所属・名称変更の業務ロジックや保存結果を変えない。

## シナリオ 2：共有素材・サイズ変更・まとめて書き出し・作品設定・一時復旧・整列の各小窓を安全に開閉し、枠線揺れを起こさない

- 通常の入口：
  - 共有素材ライブラリー、キャンバスサイズ変更（切り取り警告状態を含む）、まとめて書き出し（`errorMessage`・`lastResult` 表示を含む）、作品設定、一時復旧（ドラフト復元バー・未保存確認・エラートースト・ショートカット一覧）、整列・ガイド小窓をそれぞれ開く。
- 経過：
  1. 主要確定ボタン（適用・保存・復元・書き出し・追加）および閉じるボタン等のコンパイル済み CSS カスケードと、有効・無効・ホバー時の枠線を確認する。
  2. 小窓の「カード内 `mousedown` → 背景 `mouseup`/`click`」「背景 `mousedown` → カード内 `mouseup`/`click`」「右・中クリックによる背景押下」、押下から解放の間に処理中フラグが立った場合、および「背景の通常左クリック（押下開始と解放の両方が背景上）」を試す。
  3. 特に `CanvasSizeModal` は、内側でクリックを奪う余分な `fixed inset-0` 背景 `<button>` を除去または同一ガードへ統合したうえで、実際にクリックを受ける背景要素そのものに対して上記操作を試す。
  4. `StudioOverlays` の未保存確認小窓（`unsaved-guard-modal`）は背景クリックで閉じない不変条件を確認する。
  5. 整列・ガイド小窓で日本語 IME 変換中（`isComposing: true`、`keyCode === 229`）、および既に `defaultPrevented` 済みの `Esc` と、通常時の `Esc` を試す。また他モーダルが開いている状態で背後から二重閉じされないことを確認する。
  6. 共有素材ライブラリーと整列・ガイド小窓の極小文字・強調文字・危険文字・無効ボタン・祖先 `opacity-*`（`SharedAssetLibraryModal.tsx` 等）を明暗両テーマで確認する。
- 期待する観測結果：
  - `enabled:border-transparent` を全対象ファイルから撤去し、ベースの `border border-transparent`（無効時は `disabled:border-[var(--select-border-disabled)]`）で枠線幅を常時予約して、状態切替やホバーでレイアウトがずれないこと。また `disabled:bg-[var(--select-bg-disabled)]` を持つ要素（閉じるボタン等を含む）にもベース `border border-transparent` と `disabled:border-[var(--select-border-disabled)]` を揃えること。さらに `hover:brightness-*` は必ず `enabled:hover:brightness-*` に限定すること。
  - 共有素材・サイズ変更・まとめて書き出し・作品設定・ショートカット一覧の背景閉じは、`backdropMouseDownRef` を用いた `onMouseDown`＋`onMouseUp` ガード（`event.button === 0 && event.target === event.currentTarget`、条件不一致時は必ず `backdropMouseDownRef.current = false` へ戻す）で、通常左クリックで背景を押して離したときだけ閉じること。
  - 処理中フラグ（`busy` / `mutating` / `exporting`）が押下時点または解放時点で立っている間は背景クリックで閉じないこと（`onMouseUp` 側でも再判定する）。
  - `unsaved-guard-modal` は背景クリックで閉じず、明示ボタンまたは既存のグローバル `Esc` 経路でのみキャンセルできること。
  - 整列・ガイド小窓は `isComposing: true`・`keyCode === 229`・`defaultPrevented` の `Esc` および他モーダル表示中の `Esc` では閉じず、通常時の `Esc` でのみ閉じること。
  - 小窓内の通常 UI 文字が `10px` 以上、危険表示・強調表示・無効状態が明暗両テーマで `4.5:1` 以上であること。
- 維持すべき状態：
  - 各小窓の `useStudioShortcuts.ts` のグローバル `Esc` 優先順位や確定・保存・書き出し・整列処理の挙動を変えない。

## シナリオ 3：層効果・各種フィルタ・構図見本・発展編集・画面枠の極小文字・無効減衰・バイパス減衰・危険表示・固定色を解消する

- 通常の入口：
  - 静止画インスペクタの層効果パネル・各種フィルタパネル（無効状態、およびバイパス中 `stack.bypass === true` を含む）を開く。
  - 構図・配色見本パネルを開く。
  - 動画インスペクタの発展編集タブ（`aria-disabled` ボタン、警告表示、生 hex 色指定の項目を含む）を開く。
  - アプリ全体の画面枠（上部補助バー・下段ステータスバーの `lastError` 表示・撮影結果のタイムライン編集ボタン・プリセットドロワー見出し）を表示する。
- 経過：
  1. 対象未選択やロック中・無効状態の各ボタン・`<input>`・`<textarea>`・`<select>`・タブ・`aria-disabled` 要素、およびフィルタのバイパス状態（`stack.bypass`）を明暗両テーマで確認する。
  2. 層効果・各種フィルタ・構図見本・発展編集・プリセットドロワー見出しにある補助ラベル・状態札の文字サイズを確認する。
  3. 画面枠のエラー表示・撮影結果のタイムライン編集ボタン、および発展編集タブの警告・危険・固定配色（Tailwind 名および生 hex）表示を明暗両テーマで確認する。
- 期待する観測結果：
  - `disabled:opacity-*` およびバイパス時の親 `opacity-55` 減衰を全廃し、不透明の `--select-bg-disabled` / `--select-fg-disabled` / `--select-border-disabled`＋`disabled:opacity-100`＋`disabled:cursor-not-allowed`＋ベース `border` 予約へ統一する。
  - 通常 UI 操作文字・ラベル・バッジをすべて `10px` 以上にする（SVG 内の装飾テキストは除く）。
  - `App.tsx` のエラー表示および各パネルの `text-[var(--status-danger)]` / `hover:text-[var(--status-danger)]` を `--btn-danger-fg` へ、固定暗色ボタンおよび発展編集タブの生 hex 色（`#4db6ac` / `#f59e0b` / `#38bdf8` 等）を `--tone-amber-*` / `--tone-cyan-*` / `--tone-emerald-*` 等のテーマ対応トークンへ置き換え、明暗両テーマで `4.5:1` 以上を確保する。
  - 画面全体が 1366×768 および 1920×1080 で横はみ出し 0px、コンソールエラー 0 件、ページエラー 0 件である。
- 維持すべき状態：
  - 層効果・フィルタ・構図見本・発展編集の適用・解除・値変更および画面枠の切替操作を変えない。

## 全体の不変条件・回帰防止

- コンパイル済み Tailwind v4 CSS および対象 18 ファイル全体において、以下がすべて 0 件であること：
  - `enabled:border-transparent`
  - `bg-[var(--accent-focus)]` または `bg-[var(--status-danger)]` と `text-white` の併用
  - `accent-on-solid` と `hover:bg-[var(--tone-blue-bg-hover)]` の併用
  - `enabled:` 接頭辞のない `hover:brightness-*`
  - `disabled:border-*` または `disabled:bg-[var(--select-bg-disabled)]` を持つ要素のベース `border` 欠如、および `bg-[var(--accent-focus)]` ボタンのベース `border` 欠如
  - 非 `disabled:` のテキスト減衰 `opacity-*`（`opacity-45` / `opacity-50` / `opacity-55` / `opacity-60` / `opacity-70` / `opacity-75` / `opacity-80` 等）ラッパー
  - 固定 Tailwind パレット名（Light/Dark 破綻色）および UI テキスト／背景／枠線の生 hex 指定（`text-[#...]` / `bg-[#...]` / `border-[#...]`）
- 回帰テストは CI 実行順（`pnpm test` が `pnpm build` より前）に依存せず、`dist/assets/*.css` 未存在でも単体で完結させる（コンパイル済み CSS を検証する場合は一時ディレクトリへ `vite build` して削除するか、ソース＆レンダリング結果を直接検証する）。
- `renderToStaticMarkup` で主要状態だけでなく条件付き状態（`SmartFiltersPanel` bypass、`CanvasSizeModal` 切り取り警告、`SnsBatchExportModal` エラー／結果、`WorldBibleEditor` 削除確認、`StudioOverlays` ドラフト／未保存確認／エラートースト、`LayerTransformEffectsPanel` 無効 input/textarea/select、`ProEditsInspectorTab` `aria-disabled`）を明示的に描画し、`src/styles/theme.css` の実トークン値を用いた Dark/Light WCAG AA（`>= 4.5:1`）コントラスト計算とともに修正前 FAIL・修正後 PASS を確認する。
- 実 Chromium 検証（1366×768 および 1920×1080、Dark および Light）で、主要対象パネルの実効フォントサイズ・祖先 `opacity` 合成後コントラスト・無効状態・横はみ出し・コンソール/ページエラー 0 件を計測し、変更前後の赤枠・日本語吹き出し付き画像を PR 本文へ添付する。
- 対象 18 ファイル以外（PR #636・#640・#642・#644 の変更ファイル、Rust コード、`packaging/`）に一切触れないこと。
