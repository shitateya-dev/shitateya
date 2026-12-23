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
  - 数値入力（矩形フェザー・なげなわフェザー・ペンフェザー・文字サイズ）が `<input type="number">` と生の `Number.parseInt` のため、実ブラウザでは全角数字（`１２`）や余分な文字（`50px`）が `badInput` で空文字化されやすく、アプリ側の正規化・拒否（全角正規化、部分数値・指数表記・小数・負値・空欄・NaN 拒否）、Enter 確定→Blur 二重保存防止、Escape キャンセル→Blur 誤保存防止、IME 変換中（`isComposing` / `keyCode === 229`）誤確定防止が機能しない。
  - 全レンジスライダー（マジックワンド許容値・スポット修復／コピースタンプ／ブラシ＆マスクの半径・不透明度・硬さ）が `useStudioRangeSliderDrafts()` 未接続で、ドラッグ中の Escape / `pointercancel` / `lostpointercapture` / ウィンドウ外離脱 / プロジェクト・ツール・レイヤー切替時の安全復元とドラッグ終了時一括コミットが行われていない。
  - 採取色 HEX コピーの `setTimeout` が未クリアで連打・アンマウント・採取色変更時に競合し、`navigator.clipboard` 未定義や書き込み失敗時も「コピー済」と誤表示する。
  - テキストレイヤー追加時の空白のみ文字列（`"   "`）が既定タイトルへフォールバックせず、カラーピッカー値（4 箇所）の 6 桁小文字正規化がない。
  - 削除ボタン 3 箇所が `hover:text-[var(--status-danger)]` を用いており、主要ボタン 2 箇所に `hover:opacity-90` が残っている。
  - **390×844 モバイル実画面で `h-[30px]` 固定の右側ボタン群が 319px を占有し、左側ツール設定が 50px に潰れて完全に切れている**（`optLeftRect.w = 50`, `scrollW = 488`）。
- `PhotoToolBar.tsx`:
  - `handlePhotoToolBarKeyDown` および `handlePhotoLayerShortcutKeyDown` に `event.repeat` ガードがなく、キーを押し続けると高速に連続反転・重複実行される（既存モック互換のため `repeat?: boolean` 任意属性とする）。
  - 前景色／背景色の `<input type="color">` 値（2 箇所）が小文字 6 桁 HEX に正規化されていない。
- `ColorSwatchesPanel.tsx`:
  - `disabled={true}`（ロック済みレイヤー等）でレイヤー向けターゲット（`text_color` 等）が選択されたまま、または途中で `disabled` が `true` へ反転した状態や `onApplyColorToTarget` 未指定時にスウォッチや「推奨文字色を適用」を押すと、実際には適用しないのに履歴へ記録し「適用」と成功通知してしまう。
  - クリップボードコピー失敗時の `ioFeedback` が `tone: "ok"` になり、`ioFeedback` と `color-swatches-status` に `role="alert"` / `role="status"` が付与されていない。
  - ブランド色名入力欄に IME 保護付きの Enter 保存・Escape クリアがない。
  - `hover:brightness-110` が Light テーマで視認性を落とす。3 等分タブの件数付きラベル（例：`ブランド色(12)`）が狭幅で溢れやすく、お気に入り星ボタンのタッチ領域が狭い（14×14px・ラベルと近接）。
  - カラーピッカー値（2 箇所）の小文字 6 桁 HEX 正規化を統一する。
- `GradientPatternPanel.tsx`:
  - **`text-[9px]` が 6 箇所（実 Chrome 計測で `9px` 描画ノード 5 件）**、`disabled:opacity-<100` が **15 箇所**、`hover:brightness-110` が 2 箇所残っている。
  - 全 9 本のレンジスライダー（角度・拡大率・不透明度・中心 X/Y・中継点位置・模様の細かさ・模様角度・模様不透明度）が `useStudioRangeSliderDrafts()` 未接続で、`config` 参照変更・`disabled` 化・`activeTab` 切替・`layerName` 切替・中継点増減時の中断ガードもない。
  - 中継点行の React `key` が `offset` と `color` に依存しており、ドラッグや色変更のたびに `<input>` が再マウントされ、さらに `updateGradientStop` のソートにより他の中継点を追い越すたびに行が入れ替わって操作が途切れる。
  - カスタムプリセット削除・JSON 読込等の編集系に `disabled` 制御漏れ（削除ボタンに `disabled` がない）、クリップボードコピー失敗時の `tone: "ok"` 誤表示、`customFeedback` の `role="alert"` / `role="status"` 未設定、名前入力欄の IME 保護付き Enter/Escape 未対応がある。
  - カラーピッカー値（3 箇所）の小文字 6 桁 HEX 正規化を統一する。

## 通常の入口と一連の利用経過

1. **上部ツール設定欄で数値・色・スライダーを操作する**
   - 数値入力（矩形フェザー・なげなわフェザー・ペンフェザー・文字サイズ）は `type="text" inputMode="numeric"` の下書き制御を用い、以下の規則で一貫処理する：
     - 前後空白は除去し、全角数字（`０-９`）および全角マイナス（`－`）を半角へ正規化する。
     - 整数のみを受け入れ、**有効範囲内の整数**はそのまま確定、**範囲外の正整数（例：フェザー `999` → `100`、文字サイズ `5` → `12` / `999` → `320`）**は最小・最大値へ丸めて確定する。
     - **負値（`-5` / `－５`）・小数（`12.5`）・部分数値（`50px` / `100abc`）・指数表記（`1e2`）・空欄・非数値（`NaN` / `Infinity`）**は拒否し、直前の確定値へ安全に復元する。
   - 日本語変換中（`isComposing` または `keyCode === 229`）の Enter / Escape では誤確定・誤キャンセルせず、変換後の Enter は 1 回だけ確定して直後の Blur で二重保存されない。Escape でキャンセルした後の Blur でも誤保存されない。
   - テキスト内容が空白のみのときに追加を押すと、既定タイトル（`新規タイトルテキスト`）で追加される。
   - ブラシ／マスク／スポット修復／コピースタンプ／マジックワンドの各レンジスライダーをドラッグ中に Escape・`pointercancel`・`lostpointercapture`・ウィンドウ外離脱・**プロジェクト ID 切替・ツール切替・選択レイヤー切替**が起きると、途中値をストアへ確定せず元の値へ復元する。通常リリース時のみ変更があれば 1 回だけ確定する。
   - スポイト採取色の HEX コピーを連打しても前のタイマーが新しい表示を早消しせず、採取色が変わったときやアンマウント時はタイマーを破棄し状態を初期化する。`navigator.clipboard` 未定義時および書き込み失敗時は「コピー済」と表示せず、バー内（または直下の非クリップ領域）に `role="alert"` の失敗案内を出す。

2. **左ツールバーの単キーショートカットを使う**
   - 入力欄（`INPUT` / `TEXTAREA` / `SELECT` / `contentEditable`）にフォーカス中、または IME 変換中、またはモーダル表示中は単キーが誤爆しない。
   - キーを押し続けた（`event.repeat === true`）とき、`handlePhotoToolBarKeyDown` および `handlePhotoLayerShortcutKeyDown` の先頭でガードし、ツール切替・`X`・`\`・`D`・`Shift+R`・`Shift+L`・`Escape`・`Cmd/Ctrl+J`・`Delete/Backspace` が連続反転／重複実行されない。
   - 前景色／背景色ピッカーには常に小文字 6 桁 HEX（`#rrggbb`）が渡される。

3. **色見本・配色パレットで色を探し・適用し・外部パレットを入出力する**
   - 対象レイヤーがロック中（`disabled={true}`）、途中で `disabled` が `true` へ反転した状態、または `onApplyColorToTarget` 未指定の状態でレイヤー向けターゲット（`text_color` / `text_outline` / `shape_fill` / `shape_stroke` / `solid_fill`）へ適用しようとした場合、**履歴（`recentColors`）へ記録せず、適用成功と案内せず、`role="alert"` で適用不可を正直に伝える**（`foreground` / `contrast_bg` は引き続き利用可能）。
   - ブランド色名入力欄で IME 変換中の Enter は保存せず、通常 Enter で 1 回保存、Escape で下書きをクリアする。
   - 外部パレット取込が不正形式・空欄で失敗した場合、または**重複のみ（追加 0 件）**の場合、既存のブランド色一覧を破壊せず保持し、`role="alert"`（警告トーン）で理由と件数を表示する。成功（追加 1 件以上）時は `role="status"` で通知する。
   - `color-swatches-status` もエラー・抽出失敗時は `role="alert"`、通常完了時は `role="status"` で通知する。
   - コピーボタンで `navigator.clipboard` 未定義または書き込み失敗時は `tone: "ok"` ではなく警告（`role="alert"`）として通知する。
   - 3 等分タブの件数付きラベル（例：`ブランド色(12)`）が狭幅で見切れず、お気に入り星ボタンが色名文字に重ならない。
   - カラーピッカー（比較用の文字色・背景色）には常に小文字 6 桁 HEX を渡す。

4. **グラデーション・模様塗りつぶしを調整し・カスタム保存・JSON 共有する**
   - グラデーション／模様パネルの全 9 本のレンジスライダーはドラッグ中にドラフト値のみを表示し、Escape・`pointercancel`・`lostpointercapture`・`disabled` 化・`activeTab` 切替・`layerName` 変更・**外部からの `config` 変更**・中継点数変化時に途中値を確定せず元へ戻る。
   - 色の中継点はドラッグ中に `updateGradientStop` を呼ばずドラフト値のみ更新するため、**他の中継点を追い越しても行が入れ替わらず・別中継点へジャンプせず・中断時は元の位置と順序へ完全復元する**。さらに安定 `key`（`stop-${idx}`）により色変更や通常更新でも `<input>` が不必要に再マウントされない。
   - カスタムプリセット名入力欄で IME 変換中の Enter は保存せず、通常 Enter で保存（`disabled` 時・重複名・空欄時は拒否し既存データ保持）、Escape で入力をクリアする。
   - `disabled={true}` 時の責務を明確に分ける：
     - **読取・共有系（`JSON 共有` 開閉、`書出`、`コピー`）**はロック中レイヤーの配色確認・共有のため操作可能のまま残す。
     - **編集系（プリセット適用、カスタム保存・適用・削除、`JSON を読み込む`、形状／モード／反転／透過／色／スライダー／有効切替／リセット）**は `disabled` かつ不透明な高コントラスト無効トークン（`disabled:opacity-100`）で表示し、ハンドラ側でも `if (disabled) return;` で実行を拒否する。
   - JSON 読込失敗・重複のみ（追加 0 件）・コピー失敗時は既存カスタムプリセットを保持したまま `role="alert"` で通知する。成功時は `role="status"` で通知する。
   - カラーピッカー（中継点色・模様色・背景色）には常に小文字 6 桁 HEX を渡す。

5. **明暗両テーマと 3 画面サイズで実画面を確認する**
   - `PhotoOptionBar` はデスクトップ／ノート PC（`sm:` 以上）では 1 行 `h-[30px]` を維持し、スマートフォン（`< 640px`）では `flex-wrap min-h-[30px]`（高さ可変）にして右側ボタン群と左側ツール設定が衝突・圧縮されないようにする。
   - 実 Chrome の **1920×1080・1280×720・390×844** において、**`scrollWidth <= clientWidth`・`scrollHeight <= clientHeight`（縦見切れゼロ）・390px での左側ツール設定の十分な実測幅確保（50px 潰れ解消）・右端ボタン群との非重複**を確認する。
   - 実 Chrome で **ColorSwatchesPanel を展開（長ラベル `ブランド色(12)` 表示確認）**・**GradientPatternPanel を展開（中継点・無効状態確認）**し、**Dark / Light 両テーマ**で `< 10px` の computed font-size が 0 件、無効色・削除ホバーのコントラスト・視認性が保たれていることを確認する。

## 外部から観測する完了条件

1. 対象 4 ファイルに `text-[7px]`〜`text-[9.5px]`、`disabled:opacity-<100`（`disabled:opacity-[...]` 任意値を含む）、`hover:text-[var(--status-danger)]`、`hover:brightness-110`、`hover:opacity-90` が 0 件であること。
2. `PhotoOptionBar` の数値入力が `type="text" inputMode="numeric"` で全角数字・全角マイナス・前後空白を正規化し、範囲外正整数をクランプ、負値・小数・部分数値・指数表記・空欄・NaN/Infinity を拒否し、Enter→Blur 二重確定・Esc→Blur 誤保存・IME 変換中誤確定を起こさないこと。
3. `PhotoOptionBar`・`GradientPatternPanel` のレンジスライダーが `useStudioRangeSliderDrafts` を通じ、ドラッグ中断（Escape・`pointercancel`・`lostpointercapture`・ウィンドウ外離脱・プロジェクト／ツール／レイヤー／タブ／`config` 変化）時に途中値を確定せず復元でき、グラデーション中継点は追い越しドラッグ中も行入替・別点ジャンプ・フォーカス喪失が起きず、中断時に元の順序・値へ戻ること。
4. `PhotoToolBar` が `event.repeat` 中の切替・反転・初期化・複製・削除と、入力フォーカス中／IME 変換中／モーダル中の単キー誤爆を防ぐこと。
5. `ColorSwatchesPanel`・`GradientPatternPanel`・`PhotoOptionBar` がコピー失敗・`navigator.clipboard` 未定義・取込失敗・重複のみ取込・ロック中／`onApplyColorToTarget` 未指定時のレイヤー色適用で成功表示や履歴汚染をせず、`role="alert"` とデータ保持で正直に通知すること。
6. 全 4 ファイルの `<input type="color">` 値が小文字 6 桁 HEX（`#rrggbb`）へ正規化されること。
7. 実 Chrome 3 サイズ（1920×1080 / 1280×720 / 390×844）および Dark / Light 両テーマでコンソールエラー・ページエラー 0 件、computed `font-size < 10px` の UI 要素 0 件、390px で上部ツール設定欄の左側設定が潰れず横溢れ・縦見切れ・ボタン重複ゼロであること（展開済み `ColorSwatchesPanel` と `GradientPatternPanel` を含む）。
8. 既存回帰テスト群を含む `pnpm test`、`pnpm exec tsc --noEmit`、`pnpm exec biome check`（対象ファイル）、`pnpm build`、`python3 scripts/arch-check.py` が全通過すること（CI 互換のためテストは `dist/` の事前存在に依存しないこと）。
