# 利用者シナリオ: 写真編集スタジオ中核 4 ツール＆パネルの誤操作防止・視認性・狭幅画面対応（Issue #921）

## 対象者・利用状況

写真編集者が日々の画像レタッチやサムネイル制作で、暗い表示配色（Dark）と明るい表示配色（Light）を切り替えながら、大画面デスクトップ（1920×1080）・ノート PC（1280×720）・スマートフォン（390×844）の 3 画面サイズで以下の 4 箇所を操作する場面を対象とする。

### 対象 4 ファイル（進行中 PR #918 を含む全オープン PR と非重複）

| 分類 | 対象ファイル |
| :--- | :--- |
| 上部ツール設定欄 | `src/features/photo/PhotoOptionBar.tsx` |
| 左ツールバー | `src/features/photo/PhotoToolBar.tsx` |
| スウォッチ・配色パレット | `src/features/photo/ColorSwatchesPanel.tsx` |
| グラデーション・模様塗りつぶし | `src/features/photo/GradientPatternPanel.tsx` |

※ `src/features/photo/LiquifyPanel.tsx` は進行中 PR #918（`issue-914-20261223-liquify-presets`）との衝突回避のため本 PR の対象外とし、#918 マージ後に別途 QA を行う。共有ヘルパー（`src/app/studioCanvasPointerGuards.ts` 等）およびストア保存形式・公開契約は変更しない。

### 初期調査で確認済みの既存課題

- `PhotoOptionBar.tsx`:
  - 数値入力（矩形フェザー・なげなわフェザー・ペンフェザー・文字サイズ）が生の `Number.parseInt` を使っており、全角数字・全角符号の正規化、部分数値（`50px` / `100abc`）の拒否、Enter 確定→Blur 二重保存防止、Escape キャンセル→Blur 誤保存防止、IME 変換中（`isComposing` / `keyCode === 229`）の誤確定防止が欠けている。
  - 全レンジスライダー（マジックワンド許容値・スポット修復／コピースタンプ／ブラシ＆マスクの半径・不透明度・硬さ）が `useStudioRangeSliderDrafts()` 未接続で、ドラッグ中の Escape / `pointercancel` / `lostpointercapture` / ウィンドウ外離脱による安全復元とドラッグ終了時一括コミットが行われていない。
  - 採取色 HEX コピーの `setTimeout` が未クリアで連打・アンマウント時に競合し、クリップボード書き込み失敗時も「コピー済」と誤表示する。
  - テキストレイヤー追加時の空白のみ文字列（`"   "`）が既定タイトルへフォールバックせず、カラーピッカー値の 6 桁小文字正規化がない。
  - 削除ボタン 3 箇所が `hover:text-[var(--status-danger)]` を用いており、主要ボタンに `hover:opacity-90` が残っている。
  - **390×844 モバイル実画面で右側ボタン群が 319px を占有し、左側ツール設定が 50px に潰れて完全に切れている**（`optLeftRect.w = 50`, `scrollW = 488`）。
- `PhotoToolBar.tsx`:
  - `handlePhotoToolBarKeyDown` に `event.repeat` ガードがなく、`X`（前景色／背景色入替・マスク白黒切替）・`\`（赤表示切替）・`Shift+R`（矩形／楕円切替）・`Shift+L`（自由／多角形切替）を押し続けると高速に連続反転する。
  - 前景色／背景色の `<input type="color">` 値が小文字 6 桁 HEX に正規化されていない。
  - `handlePhotoLayerShortcutKeyDown` の複製・削除にも `event.repeat` ガードが必要。
- `ColorSwatchesPanel.tsx`:
  - `disabled={true}`（ロック済みレイヤー等）でレイヤー対象ターゲット（`text_color` 等）が選ばれたままスウォッチや「推奨文字色を適用」を押すと、実際には適用しないのに履歴へ記録し「適用」と成功通知してしまう。
  - クリップボードコピー失敗時の `ioFeedback` が `tone: "ok"` になり、`role="alert"` / `role="status"` も付与されていない。
  - ブランド色名入力欄に IME 保護付きの Enter 保存・Escape クリアがない。
  - 外部パレット取込（HEX）のエラー・成功フィードバックが `role="alert"` / `role="status"` を持たない。
  - `hover:brightness-110` が Light テーマで視認性を落とす。定番タブ等の `ブランド色(12)` 表示が 3 等分セルで溢れやすく、お気に入り星ボタンのタッチ領域が狭い。
- `GradientPatternPanel.tsx`:
  - **`text-[9px]` が 6 箇所（実 Chrome 計測で `9px` 描画ノード 5 件）**、`disabled:opacity-<100` が **15 箇所**、`hover:brightness-110` が 2 箇所残っている。
  - 全 9 本のレンジスライダー（角度・拡大率・不透明度・中心 X/Y・中継点位置・模様の細かさ・模様角度・模様不透明度）が `useStudioRangeSliderDrafts()` 未接続。
  - 中継点行の React `key` が `offset` と `color` に依存しており、ドラッグや色変更のたびに `<input>` が再マウントされてフォーカスとポインタキャプチャが途切れる。
  - カスタムプリセット削除・JSON 読込等の `disabled` 制御漏れ（削除ボタンに `disabled` がない）、クリップボードコピー失敗時の `tone: "ok"` 誤表示、`customFeedback` の `role="alert"` / `role="status"` 未設定、名前入力欄の IME 保護付き Enter/Escape 未対応がある。

## 通常の入口と一連の利用経過

1. **上部ツール設定欄で数値・色・スライダーを操作する**
   - 写真編集者が矩形選択・なげなわ・ペンツールでフェザー幅、テキストツールで文字サイズを入力する際、全角数字（`１２`、`０`）は半角数値へ正規化されて範囲内に収まって確定し、部分数値（`50px`、`100abc`）・指数表記（`1e2`）・負値（`-5`）・空欄・非数値は拒否されて直前の確定値へ安全に戻る。
   - 日本語変換中（`isComposing` または `keyCode === 229`）の Enter / Escape では誤確定・誤キャンセルせず、変換後の Enter は 1 回だけ確定して直後の Blur で二重保存されない。Escape でキャンセルした後の Blur でも誤保存されない。
   - テキスト内容が空白のみのときに追加を押すと、空文字の不可視レイヤーにならず既定タイトル（`新規タイトルテキスト`）で追加される。
   - ブラシ／マスク／スポット修復／コピースタンプ／マジックワンドの各レンジスライダーをドラッグ中に Escape・`pointercancel`・`lostpointercapture`・ウィンドウ外離脱・レイヤー切替が起きると、途中値をストアへ確定せず元の値へ復元する。通常リリース時のみ変更があれば 1 回だけ確定する。
   - スポイト採取色の HEX コピーを連打しても前のタイマーが新しい表示を早消しせず、アンマウント時もタイマーを破棄する。クリップボード書き込み失敗時は「コピー済」と表示せず、`role="alert"` の失敗案内を出す。

2. **左ツールバーの単キーショートカットを使う**
   - 入力欄（`INPUT` / `TEXTAREA` / `SELECT` / `contentEditable`）にフォーカス中、または IME 変換中、またはモーダル表示中は単キーが誤爆しない。
   - キーを押し続けた（`event.repeat === true`）とき、`X`・`\`・`Shift+R`・`Shift+L`・`Escape` や `Cmd/Ctrl+J`・`Delete/Backspace` が連続反転／重複実行されない。
   - 前景色／背景色ピッカーには常に小文字 6 桁 HEX（`#rrggbb`）が渡される。

3. **色見本・配色パレットで色を探し・適用し・外部パレットを入出力する**
   - 対象レイヤーがロック中（`disabled={true}`）にレイヤー向けターゲットを選んだ状態では、「適用」と誤案内したり履歴を汚したりせず、無効であることを `role="alert"` で正直に伝える（前景色・背景比較は引き続き利用可能）。
   - ブランド色名入力欄で IME 変換中の Enter は保存せず、通常 Enter で 1 回保存、Escape で下書きをクリアする。
   - 外部パレット取込が不正形式・空欄で失敗した場合、既存のブランド色一覧を破壊せず保持し、`role="alert"` で理由を表示する。
   - コピーボタンでクリップボード書き込みに失敗した場合、`tone: "ok"` ではなく警告（`role="alert"`）として通知する。
   - 3 等分タブの件数付きラベル（例：`ブランド色(12)`）が狭幅で見切れず、お気に入り星ボタンが色名文字に重ならない。

4. **グラデーション・模様塗りつぶしを調整し・カスタム保存・JSON 共有する**
   - グラデーション／模様パネルの全 9 本のレンジスライダーはドラッグ中にドラフト値のみを表示し、Escape・`pointercancel`・`lostpointercapture`・無効化・タブ／レイヤー切替時に途中値を確定せず元へ戻る。
   - 色の中継点の位置スライダーや色ピッカーを操作しても、行の安定キーとドラッグ中の順序固定により `<input>` が再マウントされず、フォーカスやドラッグ状態が途切れない。
   - カスタムプリセット名入力欄で IME 変換中の Enter は保存せず、通常 Enter で保存（`disabled` 時・重複名・空欄時は拒否し既存データ保持）、Escape で入力をクリアする。
   - 無効状態（`disabled={true}`）では削除ボタン・JSON 読込等の編集系操作も実行されず、全ボタン・入力が不透明な高コントラスト無効トークン（`disabled:opacity-100`）で表示される。
   - JSON 読込失敗やコピー失敗時は既存カスタムプリセットを保持したまま `role="alert"` で通知する。

5. **明暗両テーマと 3 画面サイズで実画面を確認する**
   - 対象 4 ファイルに `10px` 未満の UI 文字（`text-[9px]` 等）が 0 件であること。
   - 対象 4 ファイルに `disabled:opacity-<100`、`hover:text-[var(--status-danger)]`、`hover:brightness-110` が 0 件であること。
   - 実 Chrome の **1920×1080・1280×720・390×844** において、上部ツール設定欄が 390px モバイルでも左側コントロールを 50px に潰さず、横はみ出しゼロで操作可能であること。Dark / Light 両テーマで無効色・警告色・テキストの視認性が保たれていること。

## 外部から観測する完了条件

1. 対象 4 ファイルに `text-[7px]`〜`text-[9.5px]`、`disabled:opacity-<100`、`hover:text-[var(--status-danger)]`、`hover:brightness-110` が 0 件であること。
2. `PhotoOptionBar` の数値入力が全角数字を正しく受け入れ、部分数値・指数表記・負値・空欄・NaN を拒否し、Enter→Blur 二重確定・Esc→Blur 誤保存・IME 変換中誤確定を起こさないこと。
3. `PhotoOptionBar`・`GradientPatternPanel` のレンジスライダーが `useStudioRangeSliderDrafts` を通じ、ドラッグ中断時に途中値を確定せず復元でき、グラデーション中継点行の `key` が `offset` / `color` 変化で変わらないこと。
4. `PhotoToolBar` が `event.repeat` 中の切替・反転・削除・複製と、入力フォーカス中／IME 変換中／モーダル中の単キー誤爆を防ぐこと。
5. `ColorSwatchesPanel`・`GradientPatternPanel`・`PhotoOptionBar` がコピー失敗・取込失敗・ロック中誤適用で成功表示せず、`role="alert"` とデータ保持で正直に通知すること。
6. 実 Chrome 3 サイズ（1920×1080 / 1280×720 / 390×844）および Dark / Light 両テーマでコンソールエラー・ページエラー 0 件、390px で上部ツール設定欄の左側設定が潰れず横溢れゼロ、`9px` 描画ノード 0 件であること。
7. 既存回帰テスト群を含む `pnpm test`、`pnpm exec tsc --noEmit`、`pnpm exec biome check`（対象ファイル）、`pnpm build`、`python3 scripts/arch-check.py` が全通過すること（CI 互換のためテストは `dist/` の事前存在に依存しないこと）。
