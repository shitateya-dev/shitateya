# 利用者シナリオ: 背景透過切り抜きパネルと文字ワープ・袋文字パネルの深掘り UI/UX 品質強化（Issue #1216）

本書は Issue #1216 の利用者体験・境界条件・外部観測結果を定義し、自動化シナリオテスト（`src/scenarios/chromakey-warp-qa-1216.test.ts`）および実装前後の独立レビューの正本とする。

> 既存の契約検証（`chroma-key-presets-ab-715.test.ts`・`chroma-luma-keyer.test.ts`・`scopes-keyer-wiring.test.ts`・`telop-presets-ab-833.test.ts`・`photo-warp-telop-335.test.ts`・`ux-v23-polish-641.test.ts`・`ux-v24-polish-645.test.ts`・`ux-v25-polish-649.test.ts`・`photo-retouch-panels-qa-806.test.ts`）が守る正常動作・テーマ変数・文字下限・`data-testid`・`aria-*` 契約は維持したうえで、今回の深掘り監査で特定した実不具合と境界欠陥を検証する。

---

## 登場人物と目的

- **合成担当者（`EffectsInspectorTab` の `ChromaKeyPanel` 利用者）**: グリーンバック・ブルーバック・輝度で背景を透過させ、案 A/B を比べ、自作設定を保存・共有する。
- **文字デザイナー（`PhotoInspector` の `TextWarpTelopPanel` 利用者）**: テロップのワープ変形・三重袋文字・影・グラデーションを作り、自作スタイルを保存・共有する。
- **目的**:
  1. 大画面デスクトップ（1920x1080）・ノートPC（1280x800）・スマートフォン（390x844）およびダーク／ライト両配色で、文字・ボタン・入力欄・見本一覧・ドロワーが重なったり横はみ出ししたり、一覧名が省略記号で読めなくなったりしないこと。
  2. 日本語 IME 変換中・キー長押し・連続クリックで、誤確定・誤削除・誤閉じ・二重実行・取り消し履歴の二重積載が起きないこと。
  3. 入力欄（クロマの HEX 色コード・両パネルの名前・メモ・検索・共有 JSON）の途中状態を壊さず、不正入力は理由を示し、Enter／blur／Escape ごとに決まった結果になること。
  4. 共有 JSON の読み込み・書き出し、永続保存、クリップボード複製、ファイル保存、親コールバックが失敗・拒否・例外を起こしても、下書き・既存データ・専用取り消し履歴を壊さず `role="alert"` で明示すること。
  5. 同一画面での複数パネル同時表示、対象（クリップ／レイヤー）切替時の完全初期化、同一対象への外部更新時の編集中下書き保護、閉鎖中ドロワーでの `Escape` 非消費と複数ドロワーの 1 枚ずつ閉鎖が破綻しないこと。

---

## スコープと残存リスク

本変更は厳密に次の 4 ファイルに閉じる。

- `docs/system/scenarios/chromakey-warp-qa-1216.md`
- `src/features/keying/ChromaKeyPanel.tsx`
- `src/features/photo/TextWarpTelopPanel.tsx`
- `src/scenarios/chromakey-warp-qa-1216.test.ts`

編集スコープ外のため残存リスクとして明記する。

- `chromaKeyPresetStore.ts`（`writePersistedState`）と `textWarpTelopPresetStore.ts`（`persistTelopPresets`）は書き込み例外を握りつぶし、成功／失敗を返さない。また取込関数に UTF-8 1 MiB／深さ・ノード数上限／プロトタイプ汚染／キー制御文字／`1e309` 等の厳密検証が無い。→ パネル側で取込前の**事前厳密検証ゲート**と保存前後の**読み返し全体照合**を行う。
- `chromaKeyPresetStore.ts` は `localStorage` → `sessionStorage` の順で解決し、記憶域に読めたものだけを残す `reloadFromStorage()` を公開している。記憶域が使えない環境（両方 null／アクセス不可）では永続化確認自体が不可能なため、パネル側では「記憶域が取得できる場合のみ照合し、取得できない環境（SSR・テストの未定義環境）では既存契約互換のためメモリ更新のみ成功として扱う。一方、記憶域は取得できたのに書き込み例外や読み返し不一致が起きた場合は失敗扱いとする」と定義する。
- `PrecisionSlider`（共有部品）内部の数値直接入力欄の IME／長押し挙動は共有部品の責務であり、本変更では改めない（パネル側で `gestureBaseRef` と確定・中断・対象切替時の整合を守る）。
- 呼び出し元（`EffectsInspectorTab`・`PhotoInspector`）が `clipScopeKey` / `scopeKey` を接続しているかは本変更の編集範囲外のため、`prop` 切替契約をパネル側で実装・自動検証し、呼び出し元配線は残存リスクとする。
- Tauri WebView での `<a download>` の実動作はアプリ同梱バイナリ外（Vite＋実 Chrome）での確認となるため、実 Chrome ではダウンロード開始経路の正常動作を確認し、成功文言は「ダウンロードを開始しました」とする（「保存しました」とは表示しない）。

---

## シナリオ 1: 狭幅（390px / 1280px / 1920px）とダーク／ライト両テーマの視認性・はみ出しゼロ

1. **フォント・直色・無効状態**:
   - 両パネルで `10px` 未満および端数 px のフォントサイズを使用しない。
   - **直色の禁止範囲と例外**: Tailwind クラス文字列・インライン style におけるテーマ非依存色（`bg-white/...`・`border-white/...`・`border-black/...`・`shadow-[...rgba(...)]` 等）を禁止し、`var(--...)` のテーマ変数へ置き換える（例: ワイプ境界線は `var(--canvas-hud-fg)`）。例外は **データ定数としての見本色**（クロマの `BACKDROP_OPTIONS` の背景実色、`KEY_COLOR_SWATCHES`・自作設定のキー色／スウォッチ、`TextWarpTelopPanel` のグラデーション初期停止点フォールバック色 `#fff7b2` / `#ffbe1a` / `#c96a00` や色ピッカー・見本帯）に限る。
   - 無効状態は各ファイル既存契約を維持する。`ChromaKeyPanel` は `disabled:opacity-100` と `--select-*-disabled` 変数、`TextWarpTelopPanel` は `DISABLED_BTN_CLASS` を、全ボタン・入力欄・テキストエリア・タブ・選択欄（共有ドロワー内の重複時選択・新規の複製／ファイル保存ボタンを含む）へ漏れなく適用し、半透明無効表現（`disabled:opacity-<1-99>`）を使わない。
2. **折り返しと省略記号の撤廃**:
   - 自作設定名・スタイル名・レイヤー名・メモ・フィードバック・ヘッダー・プリセット名・ワープ種別名に `truncate` を使わず、`break-words`（`min-w-0` 併用）で折り返して全文を判読できること。ボタン・バッジの文字は `whitespace-nowrap` のまま、親行を `flex-wrap` にして 390px 幅でも重ならず横はみ出ししないこと。
   - 自動テストはクラス契約（`truncate` なし・`break-words` / `flex-wrap` / `min-w-0` あり・`10px` 未満なし・`disabled:opacity-<100` なし）を検証し、実寸の重なり・横はみ出しゼロは実ブラウザ 3 サイズ×両テーマの撮影で確認する。
3. **操作途中の `disabled` 化**:
   - 下書き入力中・共有ドロワー開放中・スポイト待機中・スライダードラッグ中に `disabled` が `true` へ変わった場合、全操作要素が無効化されて以降の操作が通らず、進行中のスポイト待機やドラッグは解除され、入力中の下書き自体は失われないこと（既存ドロワーは `Escape` で閉じられる）。

---

## シナリオ 2: IME 変換保護・長押し（`e.repeat`）保護・ドロワー `Escape` LIFO 制御

1. **IME 変換中の保護**: `isComposing === true` または `keyCode === 229` の `Enter` / `Escape` / `Delete` / `Backspace` は、HEX 欄（クロマ）・名前欄・メモ欄・検索欄・共有 JSON テキストエリアで確定・復帰・削除・ドロワー閉鎖・保存のいずれも起こさず、`preventDefault` もしない。
2. **非変換時の編集キー伝播遮断**: 入力欄・テキストエリア上の `Delete` / `Backspace` / `Escape` / `Enter` は、変換中でなければ親（`useStudioShortcuts` 等のウィンドウ全体ショートカット）へ伝播させない（`stopPropagation`）。名前欄の `Enter` は変換確定後のみ保存する。
3. **長押し `e.repeat === true` 保護**: 全ボタン・タブ・トグル・入力欄の `Enter` 確定において、`repeat` の `keydown` は `preventDefault` して二重実行（ボタン連打相当の `click` 連続発火・取り消し履歴の連続積載・保存の重複・ドロワー連続開閉）を防ぐ。マウス連続クリックによる二重実行はシナリオ 5-1 の操作別ロックで防ぐ。
4. **ドロワー `Escape` LIFO 制御**: 共有ドロワー開放中は `registerModalEscapeHandler` に登録し、ウィンドウ `capture` 経路（`invokeTopModalEscapeHandler`）でも次を満たす。
   - **優先順**: 編集中入力欄（クロマ: HEX・名前・メモ・検索／テロップ: 名前・メモ・検索）に下書き・未適用変更がある状態の `Escape` は、ドロワーを閉じる前に**その欄の下書き復帰（直前有効値へ）＋該当エラー消去**だけを行い、ドロワーは開いたままにする（最新状態を読む毎レンダー更新 ref で stale closure を排除し、同期 `blur` による誤コミットを `revertingRef` で抑止する）。
   - ドロワー内にフォーカス中の未保存入力が無い状態（または復帰後 2 回目の `Escape`）で、最上位（最後に開いた）ドロワーを **1 枚だけ** 閉じる。
   - ドロワーが閉鎖中、かつ編集中の復帰対象入力が無い状態（不可視・一過性のフィードバックだけが出ている状態を含む）では、`Escape` を消費しない（`hasActiveModalEscapeHandler()` が `false`、または登録したハンドラが下位へ譲る）。
   - 2 パネル同時にドロワーを開いた場合、後に開いた側 → 先に開いた側の順で 1 枚ずつ閉じる。
   - 共有ドロワー閉鎖中・アンマウント時は登録を必ず解除し、`hasActiveModalEscapeHandler()` を残留させない。

---

## シナリオ 3: 入力欄の下書き保持・全角正規化・不正入力・個別エラー表示

> **パネル構成の差**: HEX 色コード入力欄は `ChromaKeyPanel` のみ（`TextWarpTelopPanel` の色選択は `<input type="color">` で、不正色コードは取込 JSON・クリップボード経由でのみ発生する）。

1. **クロマ HEX 欄の生文字列下書き保持と全角正規化**:
   - 入力途中（`#`・`#0`・`00b1`・全角 `＃００ｂ１４０` 等）の生文字列を壊さず保持する。
   - 確定時（`Enter` / `blur`）に全角英数・全角 `＃` を半角へ正規化し、`#RGB` / `RGB` 3 桁は `#RRGGBB` へ展開して受理する。有効確定時のみ取り消し履歴へ 1 手積み、HEX 下書きと HEX エラーを消す。
2. **クロマ HEX 不正入力の挙動（Enter / blur / Escape の表）**:

   | 操作 | 入力欄の `value` | `aria-invalid` | `role="alert"` エラー | キー色（`config.keyColorHex`） | 取り消し履歴 |
   | --- | --- | --- | --- | --- | --- |
   | 不正値のまま `Enter` | **不正下書きを保持** | `"true"` | `aria-describedby` で理由表示 | **変更しない（直前有効値維持）** | 積まない |
   | 不正値のまま `blur` | **直前の有効キー色へ復帰（下書きクリア）** | 未設定へ戻す | 消去しない（理由を残す）※ | **変更しない（直前有効値維持）** | 積まない |
   | 下書き入力中に `Escape` | **直前の有効キー色へ復帰（下書きクリア）** | 未設定へ戻す | 消去 | **変更しない（直前有効値維持）** | 積まない |

   ※ `blur` で誤入力を黙って別色へ置換していた既存バグ（`normalizeHexColor` のサイレントフォールバック）を改め、利用者が「無効だったため直前の有効色へ戻した」と `role="alert"` で分かるようにする。
3. **テロップの不正色入力**:
   - 取込 JSON に不正色（例: `"not-a-color"`）や範囲外数値が含まれる場合、事前検証で拒否または既存サニタイズ互換の補正を行い、結果（拒否理由または補正件数の警告）を画面に明示する。
4. **`maxLength` 撤廃と UTF-16 `.length` 検証・制御文字の扱い**:
   - 両パネルのすべての `<input>` / `<textarea>` から HTML `maxLength` を撤廃する。
   - 上限（UTF-16 `.length`）: クロマ 名前 60／メモ 200／検索 120、テロップ 名前 48／メモ 120／検索 120。超過時は無言切り詰めせず、該当欄のみ `aria-invalid="true"` + `aria-describedby` + `role="alert"` を出して保存を遮断する（検索欄は直前の有効検索条件を維持）。
   - **制御文字・不可視文字の扱い**: 制御文字（`0x00–0x08`, `0x0B–0x0C`, `0x0E–0x1F`, `0x7F`）および不可視改行・BOM（`\u2028`, `\u2029`, `\uFEFF`）を名前・メモ・検索欄で拒否し、該当欄のみ `aria-invalid="true"` + `role="alert"` を出す。貼り付け時に混入しやすい `\t` / `\n` / `\r` は、既存ストアのサニタイズ互換どおり空白として扱って受理するか、改行なしの単一行入力へ正規化したうえで保存する。
5. **同名保存の扱い**:
   - `ChromaKeyPanel`: 既存どおり同名を拒否し、`role="alert"` で理由を表示する。
   - `TextWarpTelopPanel`: 既存の `updatedExisting` 上書き契約（`#833`）を維持するが、入力中の名前が既存スタイルと一致するときは事前に「同名の既存スタイルを上書きします」の案内を表示し、無言上書きの誤操作を防ぐ。
6. **有効コミット時の下書きクリア**:
   - 有効コミット成功時は該当欄の下書きのみクリアし、他の欄で編集中の下書きを覆い隠さない。

---

## シナリオ 4: JSON 入出力の厳密検証・保存失敗ロールバック・複製／ファイル保存の異常系

> **パネル構成の差**:
> - `ChromaKeyPanel`: 書出専用 textarea（`readOnly`）と取込用 textarea が別、「書き出し」「複製」「ファイル保存」「設定を取り込む」ボタン、重複時は `<select>`（`skip` / `overwrite` / `rename`）。
> - `TextWarpTelopPanel`: 書出・取込兼用 textarea が 1 つ、「書出」「複製（新設）」「ファイル保存（新設）」「取込」ボタン、重複時はトグルボタン 3 種（`skip` / `overwrite` / `rename`）。

1. **取込の事前厳密検証ゲート（既存互換維持）**:
   - UTF-8 バイト長 1 MiB 境界（`1,048,576` バイト許可／`1,048,577` 拒否、マルチバイト日本語で確認）。
   - 非再帰走査での深さ上限（**16 段許可／17 段拒否**）と総ノード数上限（**10,000 超拒否**）。ノードはオブジェクト・配列のコンテナ要素を含む全ノードを非再帰スタックで計数する（両パネルの既存保存形式の上限件数を正規書き出し→再取込できることを併せて検証する）。
   - プロトタイプ汚染キー（`__proto__`・`constructor`・`prototype`）は **JSON キー位置での出現のみ** 拒否（raw 走査とパース後非再帰走査の両方）。値内文字列（例: メモ内の `"prototype向け調整"`）は誤拒否しない。
   - オブジェクトの**キー**内の制御文字・`\u2028`・`\u2029`・`\uFEFF` を拒否する。**値**内の制御文字除去や有限範囲外値の補正は既存ストア互換を維持する。
   - 非有限数値（`1e309` による `Infinity` / `-Infinity` / `NaN`）を拒否する。
   - 0 件配列・検証で全件除外・**取込 JSON 内の重複名／重複 ID** を拒否する。既存保存済みとの重複は、`skip` / `overwrite` / `rename` の各ポリシーの既存契約どおり受理する（`skip` の全件スキップは成功扱い＋件数表示）。警告（サニタイズ・スキップ・既定名衝突）は全件連結して表示する。
   - 拒否時は **取込 textarea の下書きを残し**、`aria-invalid="true"` + `aria-describedby` + `role="alert"` で理由を示し、既存データを変更しない。
2. **永続化失敗の検知（読み返し全体照合）と巻き戻し**:
   - 検知手段は **保存後の読み返し全体照合** のみとする（記憶域解決順は `localStorage` → `sessionStorage`）。照合対象は保存データ全フィールド（ID・名前・メモ・お気に入り・設定パラメータ全体）。
   - 記憶域が取得できたのに、読み返し例外・内容不一致が起きた場合は失敗とし、メモリ反映（受付）だけを成功扱いしない。
   - **クロマ側**: `chromaKeyPresetActions.reloadFromStorage()` で記憶域と再同期し、`role="alert"` で保存失敗を通知する（お気に入り・削除・保存・取込のすべて）。なお、記憶域に読めなかった過去メモリ限定項目がある場合は、再同期前に警告する旨を通知文に含める。
   - **テロップ側**: 直前状態へ `setPresetStore(prev)` と `persistTelopPresets(prev)` で復元し、`role="alert"` で失敗を通知する（保存・お気に入り・削除・取込のすべて。テロップの既存無通知のお気に入り切替・削除にも失敗時 alert を追加する）。
   - 記憶域が取得できない環境（`resolveStorage`/`getSafeStorage` が null）は既存契約互換のため失敗扱いしない。
3. **クリップボード・ファイル保存の異常系**:
   - `ChromaKeyPanel` の現行 `navigator.clipboard?.writeText(...)` が未定義で成功表示してしまう実不具合を修正し、未対応・同期例外・Promise 拒否のいずれも偽の成功表示をせず `role="alert"` で失敗理由を表示する。`TextWarpTelopPanel` の新設「複製」ボタンも同じ。
   - 両パネルに「ファイル保存」ボタンを新設し、書き出し文字列（空または `disabled` 時は抑止／`role="alert"`）を `Blob` + `URL.createObjectURL` + `<a download>` で開始する。成功文言は **「ダウンロードを開始しました」** とする（「保存しました」は禁止）。`URL.createObjectURL` / 要素生成 / `click()` で例外が起きても生成済み URL を `finally` で即時 `revokeObjectURL`（DOM 追加済みなら即時 `remove()`）し、アンマウント時には保留中 URL・タイマーを回収する。

---

## シナリオ 5: 操作別ロック・スライダー中断・コールバック例外ロールバック・`<StrictMode>` 耐性

1. **`(op, targetId)` 操作別マイクロタスクロック**:
   - 同一マイクロタスク内で同じ `(op, targetId)`（例: 同一自作設定の適用・お気に入り・削除、保存・取込・書き出し・複製・DL・Undo/Redo）が連続発火したとき、2 回目以降を抑止し、履歴二重積載や重複保存を防ぐ。
   - 別操作種別または別ターゲットは互いにブロックしない。処理が例外を投げてもロックは解放され、次回操作が詰まらない。
2. **コールバック例外時の完全ロールバックと可視通知**:
   - `ChromaKeyPanel`: `onChange` / `onCommit` が例外を投げた場合、`undoPast` / `undoFuture` / `slotA` / `slotB` / `activeSlot` / `gestureBaseRef` / `lastEmittedRef` / `internalConfig` を操作前へ戻す。`onChange` 成功後に `onCommit` が例外を投げた場合は、`onChange(prev)` を **補償呼び出し** する（補償自体の例外は握りつぶして再帰・無限ループを防ぎ、画面通知に「親への復旧通知も失敗した」旨を添える）。成功通知は出さず `role="alert"` で表示する。
   - `TextWarpTelopPanel`: `onChange` / `onReset` が例外を投げた場合、`undoStack` / `redoStack` / `slotA` / `slotB` / `activeSlot` / `lastEmittedRef` を操作前へ戻し（`handleReset` が `onReset` 前に積んだ履歴と `lastEmittedRef` を含む）、成功通知は出さず `role="alert"` で表示する。
   - 通知（`feedback`）のエラー表示は両パネルとも `role="alert"` を用いる（テロップの `<output>` から `role="alert"` / `role="status"` の切替は既存テスト互換を確認する）。
3. **スライダードラッグ中の中断**:
   - `ChromaKeyPanel`: ドラッグ途中（`onChange` 済み・`onCommit` 未了）に `disabled` 化・対象切替・Undo/Redo・プリセット適用・リセットが発生したら、`gestureBaseRef` を適切に破棄し、次回確定で誤った基準スナップショットを履歴に積まない。
   - `TextWarpTelopPanel`: 既存の `sliderDrafts.cancelActive` 契約（`photo-retouch-panels-qa-806`）を維持し、対象切替・`disabled` 化・Undo/Redo・リセットで進行中下書きを中断する。
4. **`<StrictMode>` 耐性**:
   - React `<StrictMode>` 配下で編集 → Undo → Redo、お気に入り切替、削除を繰り返しても、履歴の二重積載・通知重複・`localStorage.setItem` の二重呼び出し（1 操作＝1 回）が起きない。

---

## シナリオ 6: `useId()` 一意化・複数マウント同期・対象切替初期化と外部更新保護

1. **複数マウント時の ID 一意性・重複耐性 key・テロップの消失更新防止**:
   - 同一画面に各パネルを 2 つ描画しても、`id` と `aria-describedby` が衝突しない（`useId()` 使用）。一覧に同名・同 ID が混入しても React の key 警告が出ない（出現順併用 key）。
   - `TextWarpTelopPanel` を 2 枚同時表示した際、各パネルが独立の `useState(loadTelopPresets())` を持つと片方の保存がもう片方の保存を消す（消失更新）ため、保存・お気に入り・削除・取込の直前に最新ストアを読み合わせてマージ／再読込し、他パネルの保存を黙って上書きしないこと。
2. **対象切替時の全初期化（`layerName` リネーム誤爆の防止）**:
   - `ChromaKeyPanel`: `clipScopeKey` 変更時に、履歴・案 A/B・HEX／名前／メモ／検索の下書きとエラー・共有ドロワー JSON 下書きとエラー・一時通知・スポイト待機・`gestureBaseRef` を全初期化する。
   - `TextWarpTelopPanel`: `scopeKey` が渡されている場合は **`scopeKey` の変更時のみ** 全初期化する（`layerName` のリネームだけでは履歴・下書きを消さない）。`scopeKey` 未指定時は後方互換として `layerName` 変更時に全初期化する。
3. **同一対象への外部更新**:
   - 同じ対象のまま親から設定が外部更新されたとき、**編集中の下書き（HEX・名前・メモ・検索・共有 JSON）を上書き破壊しない**。
   - 取り消し履歴・案 A/B は、既存契約（`chroma-key-presets-ab-715`・`telop-presets-ab-833`）との整合どおり、外部から別設定が届いた場合のみリセットする。
