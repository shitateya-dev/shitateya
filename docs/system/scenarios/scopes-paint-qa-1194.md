# 映像計器パネル・部位別色指定・隙間閉じ塗りパネル UX・安全性・操作競合 QA シナリオ（Issue #1194）

## 対象範囲と変更境界

- **変更対象（許可 4 ファイル内）**:
  - 映像計器パネル（`src/features/scopes/VideoScopesPanel.tsx`）
  - 部位別色指定・隙間閉じ塗りパネル（`src/features/photo/SemanticPaintPanel.tsx`）
  - 本シナリオ定義（`docs/system/scenarios/scopes-paint-qa-1194.md`）
  - 利用者シナリオ自動テスト（`src/scenarios/scopes-paint-qa-1194.test.ts`）
- **変更許可外（別 Issue 境界として切り分け）**:
  - `src/features/scopes/videoScopesPresetsStore.ts` および `src/features/scopes/scopeMath.ts` は変更許可外のため、パネル入口で厳密な前処理検証・永続化失敗検知・非再帰 JSON 安全性検査・`useId()` 一意化・操作ロック・ダウンロード解放・例外可視化を行う。
  - `src/features/photo/semanticPaintPresetStore.ts`・`src/features/photo/semanticPaintStore.ts`・`src/features/photo/semanticPaintEngine.ts` は変更許可外のため、パネル入口で厳密な前処理検証・数値／色コード下書き検証・非再帰 JSON 安全性検査・ファイル読込中断・操作ロック・例外可視化を行う。
  - `src/features/inspector/PhotoInspector.tsx` の外側レイアウト（モバイル幅時のキャンバス側カード折返しや外側セクション見出し色等）は本 PR の対象外とし、別 Issue 切り出し境界とする。
- **保護する既存契約**:
  - `video-scopes.test.ts`・`video-scopes-presets-1013.test.ts`・`responsive-studio-qa-754.test.ts`・`color-grading-ops-584.test.ts` の契約（全 4 計器 SVG 描画、テーマ連動トークン、固定暗色クラス禁止、10px 未満フォント禁止、不透明無効トークン、`gain={displayGain}` 6 箇所維持、`重複時の扱い` 文言 1 箇所維持、`useStudioRangeSliderDrafts`・`isImeComposingStudioKey`・タブ roving focus・ゲイン取消抑止）を壊さない。
  - `semantic-paint-palette-495.test.ts`・`semantic-paint-presets-1027.test.ts`・`photo-retouch-panels-qa-806.test.ts`・`ux-v23-polish-641.test.ts` の契約（全 5 既存テキスト入力欄の IME/Escape 保護、初回個別色下書き同期、空資料名での誤解除防止と `role="alert"` 復帰、色見本切替時の通知復帰、`disabled` 時の補助 6 ボタン完全遮断、10px 以上・ベース `border` 予約・`disabled:opacity-100`・透過ラッパー禁止・既定閉状態の「重複時」非出力）を壊さない。

## ボーイスカウト整理の結論

構造整理（ファイル分割や下位ストア層の改修）は**不要（局所対応のみ）**。既存回帰テストが両パネルを直接参照していること、および本 Issue の変更許可範囲が厳密に 4 ファイル限定であることから、両パネル内の局所的な品質強化に留める。下位ストア（`videoScopesPresetsStore.ts` / `semanticPaintPresetStore.ts`）内部の検証統一や `PhotoInspector.tsx` の狭幅レイアウト改善は変更許可外のため別 Issue 切り出し境界とする。

## 利用者シナリオ

### S1: 3 画面幅・明暗両配色での視認性・折返し・はみ出しゼロ

- **状況**: 色調整・検品担当者や彩色担当者が、大画面デスクトップ（1920×1080）・ノートPC（1280×800）・スマートフォン（390×844）の各画面幅で、ダーク／ライト両配色を切り替えて映像計器パネルおよび部位別色指定・隙間閉じ塗りパネルを操作する。
- **操作と期待結果**:
  1. 3 画面幅すべてで両パネルおよび展開中ドロワーの `scrollWidth <= clientWidth` が成立し、ボタン・数値欄・見本一覧の重なりや右端切れがない。
  2. 部位別色指定ヘッダー（「人物・部位ごとの色見本」と「色変更で同一部位を一括更新」）が狭幅でも語の途中で不自然に折れず `flex-wrap` で整う。
  3. 10px 未満フォント・端数 px フォント・ハードコード直色（テーマ非連動クラス）・半透明無効表現（`disabled:opacity-<100`）が 0 件である。
  4. すべてのエラー通知・警告表示（`scopes-preset-feedback`・`scopes-share-feedback`・`semantic-paint-status-notice`・`semantic-paint-store-warning`・`semantic-paint-share-notice`・入力検証エラー）が狭幅でも `truncate` で切れず `break-words` 等で全文確認できる。
  5. ライト／ダーク両配色で、波形・パレード・ベクトルスコープ・ヒストグラム・色見本・入力欄・無効ボタンのコントラストが保たれる。

### S2: IME 変換中・長押し（`e.repeat`）・キーボード伝播保護

- **状況**: 担当者が日本語入力変換中、またはキー長押し状態でパネル内のテキスト欄・数値欄・色コード欄・JSON 欄・モード切替タブを操作する。
- **操作と期待結果**:
  1. IME 変換中（`isComposing: true` または `keyCode === 229`）の `Enter` / `Escape` / `Delete` / `Backspace` では、確定・blur・削除・親ショートカット発火が一切起きず `stopPropagation()` で保護される。
  2. 非変換時の `Delete` / `Backspace` / `Enter` は入力欄内で `stopPropagation()` され、背後キャンバス／タイムラインの削除や再生操作を誤発火させない。
  3. 非変換時の `Escape` は入力欄を安全に blur して直前の有効値へ復帰（または検索/下書き保護）し、親モーダルや画面全体へ伝播させない。
  4. `e.repeat === true` の長押しでは、タブ切替・保存・削除・Undo/Redo などの操作が連続暴発して 50 段階履歴を埋めたり多重実行されたりしない。

### S3: 数値・色コード・テキスト入力の下書き保持・全角正規化・異常値検証と復帰

- **状況**: 担当者が映像計器のゲイン入力、部位別彩色の隙間閉じ幅・縁の拡張幅・HEX 色コード・監視基準名・設定資料名・検索欄へ全角文字や異常値を入力する。
- **操作と期待結果**:
  1. **全角正規化**: 全角数字・全角ピリオド・全角記号（例: `１．８`、`６`、`＃０ｆａ`）を半角へ正規化して処理する。
  2. **数値境界検証（下書き保持＋`aria-invalid`＋`role="alert"`＋直前有効値復帰）**:
     - 映像計器ゲイン（`0.5`〜`3.0`）: 範囲外（`0.1`、`9.9`）、`NaN`、`Infinity`、空文字、非数値、制御文字を入力すると下書きを保持したまま `aria-invalid="true"` と `role="alert"` で理由を表示し、`Escape` または blur で直前有効値へ復帰する。
     - 部位別彩色の隙間閉じ幅（`0`〜`12` の整数）および縁の拡張幅（`0`〜`4` の整数）: 小数（`2.5`）、負数（`-1`）、範囲外（`99`）、`NaN`、`Infinity`、非数値、制御文字は同様に `aria-invalid="true"` + `role="alert"` で拒否し、直前有効値へ復帰する。
  3. **HEX 色コード検証**: 追加色・カット個別色の HEX テキスト欄で `#RRGGBB` / `#RGB`（全角含む）を受け付け、不正文字列（`#GGGGGG`、`red`、制御文字等）は `aria-invalid="true"` + `role="alert"` で拒否し、カラーピッカーを壊さず `Escape` / blur で直前有効色へ復帰する。
  4. **テキスト・検索境界耐性**: 制御文字や空白のみ・上限超過・既定同名保存では `aria-invalid="true"` と `role="alert"` で拒否し下書きを保持する。検索欄は制御文字・正規表現メタ文字（`.*+?^${}()|[]\`）・長文入力でも例外を出さず安全に絞り込み・クリアできる。

### S4: JSON 読み込み・書き出しの厳密検証とリソース解放

- **状況**: 担当者が共有ドロワーで監視基準パックまたは色指定レシピパックの JSON を読み込み（貼付またはファイル選択）、または Markdown / CSV / JSON のコピー・書き出しを行う。
- **操作と期待結果**:
  1. **1 MiB 上限**: UTF-8 バイト長が 1,048,576 バイトを超える JSON 文字列、および `file.size` が上限を超えるファイルは読込前・解析前に拒否し、`aria-invalid="true"` + `role="alert"` を表示して既存下書きを保持する。
  2. **非再帰の深さ・ノード数・安全性検査**: 再帰を使わない明示スタック走査で、過度な入れ子深さ（上限 16）・ノード数（上限 10,000）・プロトタイプ汚染キー（`__proto__` / `constructor` / `prototype`）・キー内制御文字（C0/DEL）・非有限数値を検出し、拒否時に `role="alert"` で理由を表示して下書きを保持する。
  3. **重複 ID・0 件時下書き保持・形式検証**: スキーマ/バージョン不一致・重複 ID・配列 0 件の取り込みは拒否し、`shareText` / `importText` 下書きを消さず保持する。
  4. **永続化失敗の可視化**: 映像計器の `saveScopePresets` が `false` を返した場合、無言で成功扱いにせず `role="alert"` で保存失敗を通知する。
  5. **コピー・ダウンロード例外と URL 解放**: クリップボード非対応／同期例外／Promise 拒否時は `role="alert"` で失敗理由を通知する。`URL.createObjectURL`・`anchor.click()`・`removeChild` が例外を投げても `try/finally` で一時アンカーを除去し生成済み URL を即時解放する。アンマウント時にも未解放 URL と実行中 `FileReader` をすべて回収・中断する。

### S5: 同期／非同期連打ロック（Undo 二重積載防止）とコールバック例外可視化

- **状況**: 担当者が保存・追加・削除・適用・記録・取込・書出・コピー・Undo/Redo ボタンを同一 tick で連打し、または外部コールバック（`onModeChange` / `onCaptureLayerBaseRgba`）が例外を投げる。
- **操作と期待結果**:
  1. 操作別マイクロタスクロック（同期操作は `try/finally` で `queueMicrotask` 解除、非同期コピーは完了/失敗まで保持）により、同一操作の連打による Undo 二重積載・重複登録・多重ダウンロードが発生しない。
  2. 異なる操作を同一 tick 内で連続実行しても互いに誤ブロックしない。
  3. 外部コールバックやストア操作が例外を投げても画面をクラッシュさせず、`role="alert"` でエラー理由を明示する。
  4. 映像計器の `handleUndo` / `handleRedo` は React 19 の state updater 内で副作用（`onModeChange`・他 state 更新）を呼ばず、StrictMode 二重実行でも二重反映を起こさない。

### S6: 対象切替時の文脈維持・`useId()` 一意化・重複耐性 key・閉じたドロワーの `Escape` 非消費

- **状況**: 同一画面にパネルが複数配置される場合、対象プロジェクト／レイヤー／監視対象ラベルが切り替わる場合、同一対象が外部から再更新される場合、およびドロワー開閉時に `Escape` を押す場合。
- **操作と期待結果**:
  1. 両パネルのラベル／入力／エラー連携 ID（`htmlFor` / `id` / `aria-describedby` / `aria-controls`）は `useId()` ベースで一意化され、複数インスタンス同時マウントでも ID 衝突がない。
  2. グループ・色見本・除外領域・レシピ・監視基準の一覧 React key は重複 ID や同名データが混在しても衝突しない一意形式を用いる。
  3. 対象（`projectId` / `layerId` / `targetLabel`）切替時にドラッグ下書き・一時エラー・不正下書きを安全にクリアし、同一対象の再レンダー／外部更新時には編集中の入力下書きを勝手に上書き消去しない。
  4. ドロワー（比較・監視基準・共有／レシピ・共有）が**開いているときのみ** `registerModalEscapeHandler` で `Escape` を受けて該当ドロワーを閉じ、**閉じているときは一切登録せず `Escape` を消費しない**。

## 検証方法

- Chrome ヘッドレス（Vite dev server）による 3 画面幅（1920×1080 / 1280×800 / 390×844）および明暗両配色の実画面スクリーンショット撮影・注釈確認、`scrollWidth <= clientWidth` 実測。
- 利用者シナリオ自動テスト（`src/scenarios/scopes-paint-qa-1194.test.ts`）による React 19 `createRoot` + `act` 実 DOM 検証（S1〜S6 の全観点）。
- 既存回帰テスト、`biome check`、`tsc --noEmit`、`python3 scripts/arch-check.py`、`vite build` の全通過（Rust コマンド不使用）。
