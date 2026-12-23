# 映像計器パネル・部位別色指定・隙間閉じ塗りパネル UX・安全性・操作競合 QA シナリオ（Issue #1194）

## 対象範囲と変更境界

- **変更対象（許可 4 ファイル内）**:
  - 映像計器パネル（`src/features/scopes/VideoScopesPanel.tsx`）
  - 部位別色指定・隙間閉じ塗りパネル（`src/features/photo/SemanticPaintPanel.tsx`）
  - 本シナリオ定義（`docs/system/scenarios/scopes-paint-qa-1194.md`）
  - 利用者シナリオ自動テスト（`src/scenarios/scopes-paint-qa-1194.test.ts`）
- **変更許可外（別 Issue 境界として切り分け）**:
  - `src/features/scopes/videoScopesPresetsStore.ts` および `src/features/scopes/scopeMath.ts` は変更許可外のため、パネル入口で厳密な前処理検証・永続化失敗時のロールバック検知・非再帰 JSON 安全性検査・`useId()` 一意化・操作ロック・ダウンロード解放・例外可視化を行う。
  - `src/features/photo/semanticPaintPresetStore.ts`・`src/features/photo/semanticPaintStore.ts`・`src/features/photo/semanticPaintEngine.ts` は変更許可外のため、パネル入口で厳密な前処理検証・数値／色コード下書き検証・非再帰 JSON 安全性検査・永続化読み戻し確認とロールバック・ファイル読込世代管理・操作ロック・例外可視化を行う。
  - `src/features/inspector/PhotoInspector.tsx` の外側レイアウト（モバイル幅時のキャンバス側カード折返しや外側セクション見出し色等）は本 PR の対象外とし、別 Issue 切り出し境界とする。
- **保護する既存契約**:
  - `video-scopes.test.ts`・`video-scopes-presets-1013.test.ts`・`responsive-studio-qa-754.test.ts`・`color-grading-ops-584.test.ts` の契約（全 4 計器 SVG 描画、テーマ連動トークン、固定暗色クラス禁止、10px 未満フォント禁止、不透明無効トークン、`gain={displayGain}` 6 箇所維持、`重複時の扱い` 文言 1 箇所維持、`useStudioRangeSliderDrafts`・`isImeComposingStudioKey`・タブ roving focus・ゲイン取消抑止）を壊さない。
  - `semantic-paint-palette-495.test.ts`・`semantic-paint-presets-1027.test.ts`・`photo-retouch-panels-qa-806.test.ts`・`ux-v23-polish-641.test.ts` の契約（全 5 既存テキスト入力欄の IME/Escape 保護、初回個別色下書き同期、`semantic-cut-override-hex` が `<input type="color">` かつ値 `"#884422"` を維持すること、`semantic-paint-gap-value` / `semantic-paint-expand-value` が `"6px"` / `"2px"` 表記を維持すること、空資料名での誤解除防止と `role="alert"` 復帰、色見本切替時の通知復帰、`disabled` 時の補助 6 ボタン完全遮断、10px 以上・ベース `border` 予約・`disabled:opacity-100`・透過ラッパー禁止・既定閉状態の「重複時」非出力）を壊さない。

## ボーイスカウト整理の結論

構造整理（ファイル分割や下位ストア層の改修）は**不要（局所対応のみ）**。既存回帰テストが両パネルを直接参照していること、および本 Issue の変更許可範囲が厳密に 4 ファイル限定であることから、両パネル内の局所的な品質強化に留める。下位ストア（`videoScopesPresetsStore.ts` / `semanticPaintPresetStore.ts`）内部の検証統一や `PhotoInspector.tsx` の狭幅レイアウト改善は変更許可外のため別 Issue 切り出し境界とする。

## 利用者シナリオ

### S1: 3 画面幅・狭幅インスペクタ・明暗両配色での視認性・折返し・はみ出しゼロ

- **状況**: 色調整・検品担当者や彩色担当者が、大画面デスクトップ（1920×1080）・ノートPC（1280×800）・スマートフォン（390×844）の各画面幅（インスペクタ実幅 `234px`〜`292px`、`260px` 相当の狭幅境界を含む）で、ダーク／ライト両配色を切り替えて映像計器パネルおよび部位別色指定・隙間閉じ塗りパネルを操作する。
- **操作と期待結果**:
  1. 3 画面幅すべてで両パネルおよび展開中ドロワーの `scrollWidth <= clientWidth` が成立し、主要ボタン・入力欄の右端がパネル右端内（`rect.right <= panelRect.right + 1`）に収まり重なりや切れがない。
  2. 部位別色指定ヘッダー（「人物・部位ごとの色見本」と「色変更で同一部位を一括更新」）が狭幅でも語の途中で不自然に折れず `flex-wrap` で整う。
  3. 10px 未満フォント・端数 px フォント・ハードコード直色（テーマ非連動クラス）・半透明無効表現（`disabled:opacity-<100`）が 0 件である。`VideoScopesPanel` の `OPS_BTN_CLS` / `OPS_BTN_ACTIVE_CLS` にも `disabled:opacity-100` を明示する。
  4. すべてのエラー通知・警告表示（`scopes-preset-feedback`・`scopes-share-feedback`・`semantic-paint-status-notice`・`semantic-paint-store-warning`・`semantic-paint-share-notice`・入力検証エラー）が狭幅でも `truncate` で切れず `min-w-0 break-words` で全文確認できる（`SemanticPaintPanel` の `semantic-paint-status-notice` から `truncate` を撤廃する）。
  5. ライト／ダーク両配色で、波形・パレード・ベクトルスコープ・ヒストグラム・色見本・入力欄・無効ボタンのコントラストが保たれる。
  6. **無効時の操作境界**: `SemanticPaintPanel` が `disabled={true}` のとき、本体操作と補助 6 ボタンに加え、独自レシピの適用ボタン（`semantic-paint-recipe-apply-*`）も無効・不透明無効トークン表示とする。一方、ローカル閲覧・整理に留まるドロワー内の検索・クリア・★固定・削除・共有データ入出力はプロジェクト状態を変更しないため維持可能とする（適用時のみ `disabled` を厳密遮断）。

### S2: IME 変換中・長押し（`e.repeat`）・キーボード伝播保護

- **状況**: 担当者が日本語入力変換中、またはキー長押し状態でパネル内の全既存＋新規テキスト欄・数値欄・色コード欄・JSON テキストエリア・検索欄・モード切替タブ・ボタンを操作する。
- **操作と期待結果**:
  1. 対象入力欄は `VideoScopesPanel` の既存 4 欄（`scopes-preset-name-input`・`scopes-preset-memo-input`・`scopes-preset-search-input`・`scopes-share-textarea`）＋新規ゲイン数値欄、`SemanticPaintPanel` の既存 9 欄（`semantic-add-group-input`・`semantic-add-part-input`・`semantic-cut-override-label`・`semantic-setting-doc-input`・`semantic-setting-rev-input`・`semantic-paint-recipe-search-input`・`semantic-paint-recipe-name-input`・`semantic-paint-recipe-memo-input`・`semantic-paint-import-textarea` の全欄）＋新規数値・HEX 欄とする。
  2. IME 変換中（`isComposing: true` または `keyCode === 229`）の `Enter` / `Escape` / `Delete` / `Backspace` では、確定・blur・削除・親ショートカット発火が一切起きず `stopPropagation()` で保護される。
  3. 非変換時の `Delete` / `Backspace` / `Enter` は入力欄・textarea 内で `stopPropagation()` され、背後キャンバス／タイムラインの削除や再生操作を誤発火させない。
  4. 非変換時の `Escape` は入力欄を安全に blur し（数値・HEX 欄は直前有効値へ復帰、その他は下書き保持）、親モーダルや画面全体へ伝播させない。
  5. `e.repeat === true` の長押しでは、タブ切替（`ArrowLeft`/`ArrowRight`/`Home`/`End`）の連続発火による 50 段階履歴汚染、およびパネル内ボタンの `Enter` / `Space` 長押しによる多重実行を `preventDefault()` で抑止する。

### S3: 数値・色コード・テキスト入力の下書き保持・全角正規化・異常値検証と復帰

- **状況**: 担当者が映像計器のゲイン欄、部位別彩色の隙間閉じ幅・縁の拡張幅・HEX 色コード欄・監視基準名・レシピ名・メモ・グループ/部位・設定資料名・検索欄へ全角文字や異常値を入力する。
- **操作と期待結果**:
  1. **新規入力欄の型と既存 `data-testid` 保護**: 数値・色コードの直接入力欄は全角・非数値が空文字化されない **`type="text"`**（数値欄は `inputMode="decimal"` または `"numeric"`）として**別 `data-testid` で併設**し、既存 `<input type="color">`（`semantic-cut-override-hex` 等）および `semantic-paint-gap-value` / `semantic-paint-expand-value`（`"6px"` / `"2px"` 表示）、`gain={displayGain}`（6 箇所）を維持する。
  2. **全角正規化**: 全角数字・全角ピリオド・全角記号・全角英字（例: `１．８`、`６`、`＃０ｆａ`、`＋`、`－`）を半角へ正規化して検証・反映する。
  3. **数値境界検証（下書き保持＋`aria-invalid="true"`＋`role="alert"`＋直前有効値復帰）**:
     - 映像計器ゲイン（`0.5`〜`3.0`、`scope-gain-input`）: 範囲外（`0.1`、`9.9`）、`NaN`、`Infinity`、空文字、非数値、制御文字を入力すると下書きを保持したまま `aria-invalid="true"` と `role="alert"` で理由を表示し、`Escape` または blur で直前有効値へ復帰する。
     - 部位別彩色の隙間閉じ幅（`0`〜`12` の整数、`semantic-paint-gap-input`）および縁の拡張幅（`0`〜`2` の整数、`SEMANTIC_EXPAND_PX_MAX = 2`、`semantic-paint-expand-input`）: 小数（`2.5`）、負数（`-1`）、範囲外（隙間閉じ `13`/`99`・拡張 `3`/`99`）、`NaN`、`Infinity`、非数値、制御文字は同様に `aria-invalid="true"` + `role="alert"` で拒否し、下書き保持のうえ `Escape` または blur で直前有効値へ復帰する。
  4. **HEX 色コード検証**: 追加色（`semantic-add-hex-text`）・カット個別色（`semantic-cut-override-hex-text`）の HEX テキスト欄で `#RRGGBB` / `#RGB`（全角含む）を受け付け、不正文字列（`#GGGGGG`、`red`、制御文字等）は `aria-invalid="true"` + `role="alert"` で拒否し、既存カラーピッカーを壊さず下書き保持のうえ `Escape` / blur で直前有効色へ復帰する。
  5. **テキスト上限・`maxLength` 撤廃・制御文字・検索境界耐性**:
     - `SemanticPaintPanel` のレシピ名・メモ欄から無言切り詰めを生む `maxLength={40}` / `maxLength={120}` を撤廃し、UTF-16 `.length` 基準の上限検証（監視基準名・レシピ名 `40`、メモ `120`、グループ・部位 `32`）を保存・追加入口で行う。
     - 空白のみ・制御文字（C0/DEL）・上限超過・既定同名・空設定資料名では該当入力欄に `aria-invalid="true"` と `role="alert"` で理由を表示し、入力下書きを保持する。
     - 検索欄（`scopes-preset-search-input` / `semantic-paint-recipe-search-input`）は制御文字・正規表現メタ文字（`.*+?^${}()|[]\`）・長文入力でも例外を出さず安全に絞り込み・クリアできる。

### S4: JSON 読み込み・書き出しの厳密検証・永続化ロールバック・リソース解放

- **状況**: 担当者が共有ドロワーで監視基準パックまたは色指定レシピパックの JSON を読み込み（貼付またはファイル選択）、または Markdown / CSV / JSON のコピー・書き出しを行う。
- **操作と期待結果**:
  1. **UTF-8 1 MiB 上限**: `TextEncoder` 基準で **1,048,576 bytes は許容境界・1,048,577 bytes 以上は拒否**する。ファイル選択時は `file.size > 1_048_576` の事前拒否に加え、`FileReader.onload` 後にも UTF-8 バイト長を再検査する。
  2. **非再帰の深さ・ノード数・プロトタイプ汚染・キー制御文字・非有限数値検査**:
     - 再帰を使わない明示スタック走査で、**入れ子深さ（16 まで許容・17 以上拒否）**、**ノード数（10,000 まで許容・10,001 以上拒否）**、**プロトタイプ汚染キー（`__proto__` / `constructor` / `prototype`）**、**オブジェクトキー内の制御文字（C0/DEL）**、**非有限数値（`1e309` / `-1e309` 等の `!Number.isFinite(v)`）** を検出し拒否する。
     - 既存テスト互換のため、**オブジェクトキーのみ制御文字を拒否し、値内の制御文字（例: `\u0007`）や範囲外数値（例: `gain: 999/-5`）は下位ストアのサニタイズ受理契約を維持する**。
  3. **形式・重複・0 件時下書き保持と `aria-invalid`**:
     - スキーマ/バージョン不一致・任意混入 `id` の重複・入力配列内の重複 `name`（既存データとの重複は `skip|overwrite|rename` 方針を維持）・対象配列 0 件の取り込みは拒否する。なお正常出力パックには `id` フィールドを含めない契約を維持する。
     - S4.1〜S4.3 の**すべての拒否時**において、JSON テキストエリアへ `aria-invalid="true"` を付与し、`role="alert"` で理由を示し、`shareText` / `importText` 下書きを消さず保持する。
  4. **`FileReader` 競合・中断・再選択**: `FileReader` は連続ファイル選択時に世代番号で古い読込結果を破棄し、前のリーダーを `abort()` し、アンマウント時も中断する。`onerror` や例外時は `role="alert"` で通知して既存 `importText` を保持し、常に `event.target.value = ""` で同ファイル再選択を可能にする。
  5. **永続化失敗時のロールバックと可視化**:
     - `VideoScopesPanel` では `saveScopePresets` が `false` を返した場合、楽観更新した `presets` 状態を直前の有効配列へロールバックし、`role="alert"` で保存失敗を通知する。
     - `SemanticPaintPanel` では `localStorage` 利用可能環境（`typeof window !== "undefined"`）において、保存系ストア呼び出し後に永続化データの読み戻し検証を行い、書込失敗（Quota 超過や例外）を検出したら直前の `presetStore` 状態へロールバックして `role="alert"` で通知する。
  6. **コピー・ダウンロード例外と URL 解放**: クリップボード非対応／同期例外／Promise 拒否時は `role="alert"` で失敗理由を通知する。`URL.createObjectURL`・`anchor.click()`・`removeChild` が例外を投げても `try/finally` で一時アンカーを除去し、生成済み URL を即時解放する。アンマウント時にも未解放 URL をすべて回収する。

### S5: 同期／非同期連打ロック（Undo 二重積載防止）・コールバック例外可視化・StrictMode 耐性

- **状況**: 担当者が保存・追加・削除・適用・記録・取込・書出・コピー・Undo/Redo ボタンを同一 tick で連打し、または外部コールバック（`onModeChange` / `onCaptureLayerBaseRgba`）や下位ストア呼び出しが例外を投げる。
- **操作と期待結果**:
  1. 操作別マイクロタスクロック（同期操作は `try/finally` で `queueMicrotask` 解除、非同期コピーは成功・同期例外・Promise 拒否のいずれでも `finally` で解除）により、同一操作の連打による Undo 二重積載・重複登録・多重ダウンロードが発生しない。
  2. 異なる操作を同一 tick 内で連続実行しても互いに誤ブロックしない。
  3. 外部コールバックやストア操作が例外を投げても画面をクラッシュさせず、`role="alert"` でエラー理由を明示する。`VideoScopesPanel` で `onModeChange` が例外を投げた場合は表示状態・履歴を直前状態へロールバックする。`SemanticPaintPanel` の `applyRecipeParams` でループ途中に例外が起きた場合はエラーを `role="alert"` 表示し、それ以上ループを進めず多重反映を防ぐ。
  4. `<StrictMode>` 下の二重実行でも、`VideoScopesPanel` および `SemanticPaintPanel` の双方で Undo/Redo が副作用の二重実行（`onModeChange` 二重呼出し・履歴二重進行）を起こさない（`setHistory` updater 外で副作用を実行）。

### S6: 対象切替時の文脈維持・`useId()` 一意化・重複耐性 key・複数ドロワー `Escape` 順

- **状況**: 同一画面にパネルが複数配置される場合、対象（`VideoScopesPanel` は `targetLabel`、`SemanticPaintPanel` は `projectId`/`layerId`）が切り替わる場合、同一対象が外部から再更新される場合、および 1 枚または複数枚のドロワー展開時に `Escape` を押す場合。
- **操作と期待結果**:
  1. 両パネルのラベル／入力／エラー連携 ID（`htmlFor` / `id` / `aria-describedby` / `aria-controls`）は `useId()` ベースで一意化され、複数インスタンス同時マウントでも ID 衝突がない。
  2. `groups` / `swatches` / `excludedRegions` / `presets` / `recipes` の一覧 React key は `index` 単独を避け、`${id}::${出現順}` 等の重複耐性キーを用いて重複 ID や同名データが混在しても衝突しない。
  3. **対象切替と同一対象更新**:
     - `VideoScopesPanel`: `targetLabel` 切替時はドラッグ下書き・一時フィードバック・ゲイン不正下書き・エラーをクリアして直前有効ゲインへ同期する（監視基準一覧自体は保持）。同一 `targetLabel` の外部更新（`controlledMode` 変化等）時は編集中の `presetNameDraft` / `presetMemoDraft` / `shareText` を上書き消去しない。
     - `SemanticPaintPanel`: `projectId`/`layerId` 切替時はドラッグ下書き・一時ステータス・数値/HEX 不正下書き・エラー（および `projectId` 変更時は `activeSlot`）をクリアして対象データへ同期する。同一 `projectId`/`layerId` の外部再レンダー時は編集中の `settingDocDraft`・`cutOverride*Draft`・`new*Draft`・`importText` を無断上書きしない。
  4. **複数ドロワー同時展開時の `Escape` LIFO 閉鎖と非消費**:
     - ドロワーが**閉じているときは `registerModalEscapeHandler` を一切登録せず `Escape` を消費しない**。
     - 複数ドロワーが同時展開しているときは、最前面 **1 枚のみ**を優先順（`VideoScopesPanel`: `share` → `presets` → `compare`、`SemanticPaintPanel`: `share` → `recipes`）で閉じる。
     - IME 変換中・入力欄・`<select>`・アクティブスライダードラッグ中の `Escape` を奪わない。

## 検証方法

- Chrome ヘッドレス（Vite dev server）による 3 画面幅（1920×1080 / 1280×800 / 390×844）および明暗両配色の実画面スクリーンショット撮影・注釈確認、`scrollWidth <= clientWidth` および右端収まり実測。
- 利用者シナリオ自動テスト（`src/scenarios/scopes-paint-qa-1194.test.ts`）による React 19 `createRoot` + `act`（`<StrictMode>` 含む）実 DOM 検証（S1〜S6 の全観点）。
- 既存回帰テスト、`biome check`、`tsc --noEmit`、`python3 scripts/arch-check.py`、`vite build` の全通過（Rust コマンド不使用）。
