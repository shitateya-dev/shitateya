# 利用者シナリオ: 写真補正・塗り・クリップ管理・動き調整・音声調整パネルの視認性と無効状態の明確化（Issue #641）

## 対象者・利用状況

静止画の補正・合成と動画編集の両方を 1 つの作業画面で仕上げる制作者が、暗めの表示配色（Dark）と明るめの表示配色（Light）を切り替えながら、ノート画面幅（1366×768）および大画面（1920×1080）で以下の対象パネルを操作する場面を対象とする。

### 対象 16 ファイル（PR #632・#636 と完全非重複）

| 分類 | 対象パネル / ファイル |
| :--- | :--- |
| 動画・クリップ管理 | `src/features/timeline/ClipAttributesTagsPanel.tsx`（比較対象・色定義参照元: `src/features/timeline/clipAttributesTagsEngine.ts` は読取検証対象。必要時のみ最小修正） |
| 動画・動き調整 | `src/features/timeline/KeyframeGraphEditor.tsx` |
| 動画・追従設定 | `src/features/tracking/MotionTrackingPanel.tsx` |
| 動画・比較モニター | `src/features/timeline/SourceMonitorPanel.tsx`（※ `ProgramMonitor.tsx` / `CutReviewComparePanel.tsx` は本 PR 対象外） |
| 動画・複数カメラ切替 | `src/features/timeline/MulticamSwitcherPanel.tsx` |
| 静止画・インスペクタ | `src/features/inspector/PhotoInspector.tsx`（初期折りたたみ `<details>` 見出しバッジを含む） |
| 静止画・スポット修復 | `src/features/photo/RetouchHealPanel.tsx` |
| 静止画・覆い焼き／焼き込み | `src/features/photo/DodgeBurnPanel.tsx` |
| 静止画・領域塗り | `src/features/photo/SemanticPaintPanel.tsx` |
| 静止画・色見本 | `src/features/photo/ColorSwatchesPanel.tsx` |
| 静止画・切り抜き／角度 | `src/features/photo/CropStraightenPanel.tsx` |
| 静止画・型抜き | `src/features/photo/PenCutoutPanel.tsx` |
| 静止画・境界合成 | `src/features/photo/BlendIfPanel.tsx` |
| 静止画・文字変形／テロップ | `src/features/photo/TextWarpTelopPanel.tsx` |
| 自動操作手順（マクロ） | `src/features/presets/ActionsMacroPanel.tsx` |
| 音声ノイズ除去 | `src/features/audio/VoiceCleanupPanel.tsx` |

※ 調査確認済みの前提：
- 対象 16 ファイルに `fixed inset-0` / `role="dialog"` モーダルは該当なし。
- `RetouchHealPanel.tsx` / `DodgeBurnPanel.tsx` 自体に親 `opacity-40` ラッパーはなく、個別ボタンの `disabled:opacity-40` による減衰が実因。一方、親要素の `opacity-60` 減衰は `MotionTrackingPanel.tsx:603`・`MulticamSwitcherPanel.tsx:418`（＋`BlendIfPanel.tsx:97` SVG 要素 `opacity-45`）に実在するため、これらもあわせて是正する。

## 通常の入口と一連の利用経過

1. **クリップ属性と色タグを確認・操作する（条件付き表示を含む）**
   - 制作者がタイムラインでクリップ未選択の状態と選択済みの状態の双方から、属性コピー・選択ペースト・色タグ割り当て・同色一覧表示（`showSameColorList && sameColorMatches.length > 0`）・ステータス通知（`statusNote` 表示時）・空きギャップ詰めを開く。
   - 通常表示だけでなく条件付き表示（同色一覧の時刻 `8px`、通知文 `9px`、属性項目 `9.5px` など）も含め、非幾何 UI 文字がすべて **10px 以上** で読めること。
   - 未選択や対象なしのため押せないボタンおよびチェックボックス・入力欄が、半透明の減衰で消えかかることなく、不透明な無効色（`--select-bg-disabled` / `--select-fg-disabled` / `--select-border-disabled`）で「いま押せない」と判断できること。
   - 暗め・明るめ両方の配色で、色タグの選択輪郭（非テキスト UI 3:1 以上）、チェックアイコン（`none` スウォッチ `#64748b` 上を含む 3:1 以上）、強調表示、ギャップ警告バッジ（α 合成後の実背景で 4.5:1 以上）、全 8 タグの `tintRgba` 背景上の文字（4.5:1 以上）が見分けられること。

2. **写真のスポット修復・覆い焼き・領域塗り・各種補正パネルを使う（初期折りたたみ `<details>` を含む）**
   - 制作者が写真ワークスペースのインスペクタを開き、初期折りたたみ `<details>` の見出しバッジと展開後の中身（スポット修復・コピースタンプ、覆い焼き・焼き込み・スポンジ、領域塗り、切り抜き・角度補正、型抜き、境界合成、文字変形・テロップ、色見本）を順に開く。
   - 対象レイヤー未選択または一時無効の状態でも、ボタン・`<input disabled>`・`<input type="range" disabled>`・`<select disabled>`・`<textarea disabled>`・隣接ラベル・数値バッジが半透明減衰で背景に溶け込まず（特に明るめ配色で背景とほぼ同じ明るさにならず）、不透明な無効状態で明瞭に読めること。
   - 描画中・選択中・注意表示・基準点指定中・削除警告の強調が、暗め・明るめ双方の配色で親背景まで畳み込んだ α 合成後の実背景色に対して、本文・小見出し・ボタン文字 **4.5:1 以上（WCAG AA）**、非テキスト UI・選択輪郭・状態アイコン **3.0:1 以上（WCAG 1.4.11）** を保つこと。
   - 無効状態への切り替えで枠線が消えたり太さが変わったりして（`borderWidth` や座標がずれて）、ボタンや行の位置が動かないこと。

3. **動きの緩急調整・追従設定・比較モニター・複数カメラ切替・自動操作手順・音声ノイズ除去を確認する**
   - 制作者が各パネルを暗め・明るめ両方の配色で開き、ラベル・状態バッジ・一覧行・操作ボタンの文字が 10px 以上かつ明瞭な明暗差で読めること。
   - `disabled:opacity-*` に加え、親要素の条件付き `opacity-60`（`MotionTrackingPanel.tsx` / `MulticamSwitcherPanel.tsx`）や不要な減衰を削除し、無効時は不透明な無効トークンで表現すること。
   - 固定色（`text-white`、`text-cyan-200` / `text-cyan-300`、`bg-[#...]` / `text-[#...]` / `border-white` 等）がテーマ配色と衝突して読みづらくなる箇所をテーマトークン（または高コントラスト固定色＋暗背景コンテナ）へ統一すること。

4. **Dark → Light → Dark の往復切替と、無効 → 有効への復帰を確かめる**
   - 暗め → 明るめ → 暗めの順に表示配色を切り替えたとき、インライン色・SVG 配色・固定色クラスが残存せず、すべての意味合い（注目・選択中・警告・危険・無効）が各配色で一貫して読み取れること。
   - 対象未選択 → 選択、および一時無効 ON → OFF の復帰操作で、無効色トークン（`--select-*-disabled`）が残らず通常色・選択中強調色へ正しく戻ること。同時に「選択中」と「無効」が明確に見分けられること。

5. **表示幅を変えて狭幅サイドバー内部のはみ出しゼロを確認する**
   - ノート画面幅（1366×768）および大画面（1920×1080）の両方で、ウィンドウ全体だけでなく **各パネル・`<details>` 内部コンテナ** の `scrollWidth <= clientWidth` を満たし、`whitespace-nowrap` 多用による文字切れ・隠れ横スクロール・致命的な重なりを起こさないこと。
   - パネルの開閉・切替・操作時にブラウザのコンソールエラーおよび未処理ページエラーが 0 件であること。

## 外部から観測する完了条件

1. **最小文字サイズ**：対象 16 ファイルに、幾何要素（SVG 図形内の微小目盛り等の非 UI コントロール）以外の 10px 未満の UI 文字が残っていないこと（条件付き表示の `showSameColorList`・`statusNote`・初期折りたたみ `<details>` 展開時を含む）。
2. **減衰廃止と不透明無効表現**：対象 16 ファイルに、`disabled:opacity-*` および無効表現のための親要素 `opacity-*` 減衰ラッパーが残っていないこと。ボタン・`<input>`・`<select>`・`<textarea>`・レンジスライダー・隣接ラベル・数値バッジが無効状態でも不透明で判別可能であること。
3. **コンパイル済み Tailwind v4 CSS カスケードと枠線予約**：
   - `vite build` で生成された実 CSS において、枠線・背景・文字・不透明度の宣言順が `.border-transparent` < `.hover:border-*` < `.enabled:border-transparent` < `.disabled:border-*` < `.disabled:bg-*` / `.disabled:text-*` / `.disabled:opacity-100` の整合性を保ち、無効時の色が有効・ホバー時スタイルに上書きされないこと。
   - `disabled:border-*` を持つ全要素にベース `border` 予約があり、有効／無効切替で `borderWidth` とレイアウト位置が不変であること。
   - `enabled:border-transparent` と `hover:border-*` の併用が 0 件であること。
4. **α 合成後コントラスト（Dark / Light）**：
   - 親背景まで畳み込んだ α 合成後の実背景色に対し、テキスト **4.5:1 以上（WCAG AA）**、非テキスト UI（選択輪郭・チェックアイコン・フォーカス枠）**3.0:1 以上（WCAG 1.4.11）** を満たすこと。
   - `clipAttributesTagsEngine.ts` の全 8 色タグ `tintRgba` 背景上の文字コントラストを Dark / Light 両方で実計算して 4.5:1 以上を確認すること。
5. **実ブラウザ検証と条件付き分岐の担保**：
   - 1366×768 および 1920×1080、Dark / Light（＋ Dark → Light → Dark 往復）の実 Chromium 描画で、ウィンドウ全体および各パネル内部の `scrollWidth <= clientWidth`、コンソールエラー 0 件、ページエラー 0 件を確認すること。
   - 実ブラウザで直接到達しづらい条件付き分岐（`statusNote`・`showSameColorList`・特定エラー表示等）は、自動回帰テスト（`renderToStaticMarkup` 実描画）で漏れなく担保し、PR には未到達範囲があれば正直に記載すること。
6. **変更前後比較と回帰テスト**：
   - 自動回帰テストで **実装前 FAIL → 実装後 PASS** を確認すること。
   - 変更前後の同じ場面を並べた実 Chromium スクリーンショット（赤枠・日本語吹き出し付き）を PR 本文へ添付すること。

## 対象外（本 Issue で変更しない範囲）

- 進行中の他 PR（#632、#636 等）が編集しているファイル
- バックエンド処理（Rust / Tauri / 配布パッケージ）
- 各編集機能の計算ロジックやデータ保存形式の変更
- 今回の対象 16 ファイルに含まれない別ワークスペースの既存画面
