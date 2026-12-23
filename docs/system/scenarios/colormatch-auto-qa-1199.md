# 利用者シナリオ: 色合わせ比較パネルと音量オートメーション調整パネルの深掘り UI/UX 品質強化（Issue #1199）

本書は Issue #1199 の利用者体験・境界条件・外部観測結果を定義し、自動化シナリオテスト（`src/scenarios/colormatch-auto-qa-1199.test.ts`）および実装前後の独立レビューの正本とする。

> 既存の契約検証（`color-match-wipe.test.ts`・`color-match-presets-801.test.ts`・`color-match-live-wire.test.ts`・`audio-automation-presets-979.test.ts`・`audio-ducking-curve-286.test.ts`・`fairlight-audio-panels-qa-768.test.ts`・`ux-v17-polish-604.test.ts`・`ux-v25-polish-649.test.ts`）が守る正常動作・テーマ変数・文字下限・白点 3 桁表示・HUD 互換は維持したうえで、今回の深掘り監査で特定した実不具合と境界欠陥を検証する。

---

## 登場人物と目的

- **色調補正担当者（静止画 `PhotoInspector` / 動画タイムライン `ColorWheelsPanel` の `ColorMatchWipePanel` 利用者）** および **音声仕上げ担当者（`FairlightRackPanel` の `AudioAutomationEnvelopePanel` 利用者）**。
- **目的**:
  1. 大画面デスクトップ（1920x1080）・ノートPC（1280x800）・スマートフォン（390x844）およびダーク／ライト両配色で、文字・数値欄・ボタン・分割比較表示・曲線エディタ・ドロワーが重なったり横はみ出ししたりせず明瞭に判読できること。
  2. 日本語 IME 変換中やキー長押し中・連続クリック時に、誤確定・誤削除・誤閉じ・二重実行・取り消し履歴の二重積載が起きないこと。
  3. 数値入力の途中状態や全角数字、UTF-16 長超過、範囲外／非有限／非整数／制御文字混入に対して入力中の下書きを破壊せず理由を示し、`Escape` / `blur` で直前有効値へ復帰できること。
  4. 共有 JSON パックの読み込み・書き出し、永続保存、クリップボード複製、ダウンロード、基準画像読み込み、および親コールバックが失敗・拒否・例外を起こした際に、下書き・既存データ・専用取り消し履歴を壊さず画面上に `role="alert"` で明示すること。
  5. 同一画面での複数パネル同時表示、対象切替時の完全初期化、同一対象への外部更新時の編集中下書き保護、閉鎖中ドロワーでの `Escape` 非消費と複数ドロワー LIFO 1 枚閉鎖が破綻しないこと。

---

## スコープと既存ストア層に関する残存リスク

本変更は厳密に次の 4 ファイルに閉じる:

- `docs/system/scenarios/colormatch-auto-qa-1199.md`
- `src/features/color/ColorMatchWipePanel.tsx`
- `src/features/audio/AudioAutomationEnvelopePanel.tsx`
- `src/scenarios/colormatch-auto-qa-1199.test.ts`

以下の既存ストア層内部の挙動は編集スコープ外のため、パネル境界での防御・検知・ロールバックで吸収し、構造整理自体は残存リスクとして記録する:

- `colorMatchPresetStore.ts` の `persistColorMatchPresets` が書き込み例外を握りつぶす挙動 → パネル側で永続化検証と失敗時の状態ロールバック・`role="alert"` 通知を行う。
- `audioAutomationPresetsStore.ts` の `saveCustomAudioRecipes` が書き込み例外を握りつぶす挙動 → パネル側で永続化検証と失敗時の状態ロールバック・`role="alert"` 通知を行う。
- 両ストアの JSON 取込関数が UTF-8 1 MiB 上限・深さ/ノード数上限・プロトタイプ汚染・キー制御文字・重複識別子・`1e309` 等の非有限数値・0 件失敗時の詳細分類を持たない点 → パネル側の事前厳密検証ゲートで遮断し、既存ストアのサニタイズ互換契約（値の制御文字除去・有限範囲外値のクランプ補正）は維持する。

---

## シナリオ 1: 狭幅（390px / 1280px）とダーク／ライト両テーマの視認性・はみ出しゼロ

1. **フォント・直色・無効状態の徹底**:
   - 両パネルで `10px` 未満および端数 px のフォントサイズを使用しない。
   - `ColorMatchWipePanel` の分割ワイプ境界線・つまみにハードコード直色（`rgba(...)` / `#...`）を使わず、テーマ対応変数（`var(--canvas-hud-fg)` / `var(--canvas-hud-bg)` / `var(--canvas-hud-border)`）で描画する。
   - 両パネルとも全ボタン・入力欄・テキストエリアの無効状態に `disabled:opacity-100` と `var(--select-bg-disabled)` / `var(--select-border-disabled)` / `var(--select-fg-disabled)` を用い、半透明無効表現（`disabled:opacity-<1-99>`）を使わない。
   - `AudioAutomationEnvelopePanel` の既存 `#979` 契約（SVG 固定暗色ゼロ・`text-[var(--text-muted)]` ゼロ・`enabled:hover:brightness-`・`重複時の扱い` 単一ラベル・`automation-import-policy-select` に余分な `aria-label` なし・ルート `shrink-0` 維持）を破らない。
   - `ColorMatchWipePanel` の既存 `#801` 契約（白点 3 桁 `255` 全文表示・`[appearance:textfield]`・`bg-[var(--canvas-hud-bg)]`・`bg-[var(--select-bg-disabled)]`・`data-testid="color-match-ops-bar"` / `color-match-custom-presets-section`）を破らない。
2. **狭幅（390px・1280px・1920px）の実画面レイアウト**:
   - `ColorMatchWipePanel` のヘッダー・白点 RGB 欄・自動 WB ボタン群・ゲイン表示・基準カット操作・共有ドロワー・自作設定欄、および `AudioAutomationEnvelopePanel` のヘッダー・操作バー・レシピ検索／保存入力（`w-full min-w-0 sm:w-[...]`）・共有ドロワー・選択点編集・自動ダッキング設定が、横はみ出しゼロかつ折り返し可能であること。
   - `AudioAutomationEnvelopePanel` が `disabled` のとき、レシピ名・メモ・検索・共有テキストエリア・保存／★固定／削除／書出／読込／コピーもすべて無効化され誤操作できないこと。

---

## シナリオ 2: IME 変換保護・長押し（`e.repeat`）保護・ドロワー `Escape` LIFO 制御

1. **日本語 IME 変換中保護**:
   - 両パネルのすべての数値入力欄・テキスト入力欄・検索欄・共有 JSON テキストエリア・タブ・ボタンで、`isComposing === true` / `nativeEvent.isComposing === true` / `keyCode === 229` 中の `Enter`・`Escape`・`Delete`・`Backspace` に対して、確定・クリア・値復帰・ドロワー閉鎖・削除を一切発火させずイベントを素通りさせること。
2. **キー長押し（`e.repeat === true`）保護**:
   - すべての入力欄・テキストエリア・タブ・ボタンで `e.repeat === true` の `keydown` に対して、重複確定・重複削除・連続復帰・連続切替を抑止すること。
3. **ドロワー `Escape` 非消費と LIFO 1 枚閉鎖**:
   - ドロワーがすべて閉じている状態で `Escape` を押した場合、パネルは `Escape` を消費せず背後ショートカット／上位モーダルへ伝播させること。
   - `AudioAutomationEnvelopePanel` で「レシピ」と「共有」の両ドロワーを開いているとき、`Escape` 1 回で最後に開いた 1 枚だけを閉じ、もう 1 枚は開いたまま維持する。2 回目の `Escape` で残りの 1 枚を閉じること。
   - `ColorMatchWipePanel` で共有ドロワーを開き、かつスポイト待機中に `Escape` を押したときは、スポイト解除を優先して共有ドロワーは閉じず、次の `Escape` で共有ドロワーを閉じること。
   - 数値入力欄またはエラー付きテキスト入力欄の非変換中 `Escape` は、その入力欄の下書き復帰／フォーカス解除を優先し、背後のドロワーを同時に閉じないこと。

---

## シナリオ 3: 生文字列下書き保持・全角正規化・`maxLength` 撤廃・個別 `aria-invalid` と復帰

1. **数値欄の生文字列下書き保持と全角正規化**:
   - `ColorMatchWipePanel` の白点 R/G/B 入力欄（`type="text" inputMode="numeric"` + `[appearance:textfield]`、初期表示 `value="255"` 維持）で、小数点途中入力 `"1."` や全角数字 `"１２８"` を入力中に強制破壊せず下書き保持すること。
   - 範囲外（`-1`・`256`）、非整数（`12.5`）、`NaN`・`Infinity`・非数値（`abc`・空文字）、制御文字を含む入力では、**該当入力欄のみ** `aria-invalid="true"` を付け、個別の `role="alert"` で理由を表示し、`onChange` を誤発火させず、`Escape` または `blur` で直前の有効値へ復帰すること。
   - `AudioAutomationEnvelopePanel` の選択点「時刻 (秒)」「音量 (dB)」入力欄でも同様に、小数途中入力 `"1."` や符号途中 `"-"` や全角 `"－６．５"` を入力中に破壊せず保持し、範囲外・非有限・空・制御文字時は該当欄のみ `aria-invalid="true"` + `role="alert"` を表示し、有効確定時のみ履歴積載＋コールバック通知し、`Escape` / `blur` で直前の有効値へ復帰すること。
2. **テキスト・検索欄の `maxLength` 撤廃と UTF-16 `.length` 検証**:
   - 両パネルのすべての `<input>` / `<textarea>` に HTML `maxLength` 属性を持たないこと。
   - 名前・メモ・検索欄が UTF-16 `.length` 上限（色合わせ: 名前 48 / メモ 120 / 検索 120、音量オートメーション: 名前 48 / メモ 160 / 検索 120）を超えた場合、または制御文字・不可視文字（`0x00–0x1F`, `0x7F`, `\u2028`, `\u2029`, `\uFEFF`）を含む場合、無言切り詰めせず該当入力欄のみ `aria-invalid="true"` + `role="alert"` を出し、保存操作を遮断すること。

---

## シナリオ 4: 設定・レシピ JSON 入出力の厳密検証・永続化失敗ロールバック・クリップボード／DL 異常系

1. **JSON 取り込みの厳密検証ゲート（既存互換維持）**:
   - UTF-8 バイト長が 1 MiB（`1,048,576` バイト）を超える JSON を `JSON.parse` 前に拒否すること（マルチバイト日本語を含む境界 `1,048,576` 許可・`1,048,577` 拒否）。
   - 非再帰スタック走査でネスト深さ上限（32 段超）および総ノード数上限（10,000 超）を拒否すること。
   - プロトタイプ汚染キー（`__proto__`・`constructor`・`prototype`）を raw JSON テキスト段階およびパース後走査の両方で拒否すること。
   - オブジェクトの**キー**に含まれる制御文字・`\u2028`・`\u2029`・`\uFEFF` を拒否すること。一方、**値**に含まれる制御文字や有限範囲外数値は既存 `#801` / `#979` 契約どおりサニタイズ互換で取り込めること。
   - パース結果が非有限数値（例: `1e309` による `Infinity`）になる項目を拒否すること。
   - パック内の重複 `name`（トリム・小文字化後）および重複 `id`（文字列存在時）を拒否すること。
   - 0 件配列（`presets: []` / `recipes: []`）や上記のいずれかの拒否時、**共有 JSON テキストエリアの下書きを消さず保持**し、テキストエリアへ `aria-invalid="true"` を設定して `role="alert"` で理由を表示し、既存保存データ・表示一覧を変更しないこと。
2. **永続化失敗の検知とロールバック**:
   - `localStorage.setItem` が例外を投げる、または書き込み結果が反映されない場合、保存・お気に入り・削除・JSON 取込のすべてでメモリ上の状態（`presetStore` / `customRecipes`）を直前スナップショットへロールバックし、`role="alert"` で保存失敗を通知すること（成功扱い・入力クリアをしない）。
3. **クリップボード・ダウンロード・基準画像読込の異常系**:
   - `navigator.clipboard.writeText` が未定義・同期例外・Promise 拒否のいずれであっても、「コピーしました」と偽の成功表示をせず `role="alert"` で失敗理由を表示すること（`AudioAutomationEnvelopePanel` の既存偽成功バグを解消）。
   - JSON ダウンロード時に `URL.createObjectURL` / リンククリックで例外が発生しても生成済み Object URL を `finally` で即時 `revokeObjectURL` し、アンマウント時には保留中の Object URL およびタイマーを漏れなく回収すること。
   - `ColorMatchWipePanel` の基準画像読み込みでは `bitmap.close()` を `finally` で確実に呼び、アンマウント後または `scopeKey` 切替後に解決された古い非同期読込結果を破棄すること。

---

## シナリオ 5: `(op, targetId)` 操作別マイクロタスクロック・コールバック例外ロールバック・`<StrictMode>` Undo/Redo 耐性

1. **`(op, targetId)` 操作別マイクロタスクロック**:
   - 同一マイクロタスク内で同じ `(op, targetId)` を連打・二重発火したとき、2 回目以降を抑止し Undo 履歴の二重積載や重複保存を防ぐこと。
   - 同一マイクロタスク内でも**別の操作種別または別ターゲット**（例: `toggleFavorite` の `id-A` と `id-B`、または `copy` と `export`）は互いにブロックせず並列実行できること。
   - 操作処理が例外を投げても、ロックは必ず解放され次回操作が永久に詰まらないこと。
2. **コールバック例外時の完全ロールバックと可視通知**:
   - `ColorMatchWipePanel` で `onChange` / `onRunAutoWb` / `onCaptureReference` / `onReset` が例外を投げた場合、`undoStack` / `redoStack` / `slotA` / `slotB` / `activeSlot` / `lastEmittedCoreRef` を操作前の状態へ完全ロールバックし、`role="alert"` でエラーを表示すること。
   - `AudioAutomationEnvelopePanel` で `onVolumeChange` / `onPanLaneChange` / `onDuckingOptionsChange` が例外を投げた場合、`historyPast` / `historyFuture` / `abSlot` / `slotA` / `slotB` / `internalDuckingOptions` / `selectedPointId` / `draftVolumePoints` を操作前の状態へ完全ロールバックし、`role="alert"` でエラーを表示すること。
   - `AudioAutomationEnvelopePanel` のドラッグ確定・パン切替／プリセット・レーン有効切替も履歴整合を保ち、Undo で 1 手前へ戻せること。
3. **`<StrictMode>` での Undo / Redo 耐性**:
   - React `<StrictMode>` 配下で編集 → Undo → Redo を繰り返しても、履歴の二重積載・重複ポップ・通知件数ズレが起きないこと（state updater 内に副作用を持たない純粋設計）。

---

## シナリオ 6: `useId()` 一意化・重複耐性 key・対象切替時の全初期化と同一対象外部更新時の下書き保護

1. **複数マウント時の ID 一意性と重複耐性 React key**:
   - 同一画面に `ColorMatchWipePanel` または `AudioAutomationEnvelopePanel` を 2 つ同時描画した際、`id` 属性および `aria-describedby` / `aria-errormessage` 参照先が互いに衝突しないこと（`useId()` 使用）。
   - プリセット／レシピ一覧に同名や同 ID が万一混入しても、React key 警告が発生しない出現順併用キーを用いること。
2. **対象切替（`scopeKey` 変更）時の完全初期化**:
   - `ColorMatchWipePanel` で `scopeKey` が切り替わったとき、進行中ドラッグ／スポイト待機／アップロードエラー／白点下書きとエラー／プリセット入力・検索・お気に入り絞り込み／共有ドロワー・JSON 下書き・エラー／Undo・Redo／案 A・B／フィードバックを全初期化すること。
   - `AudioAutomationEnvelopePanel` で `scopeKey`（省略可・後方互換）または `durationMs` が切り替わったとき、`scopeKey` 変更時は全下書き・エラー・ドロワー・履歴・案 A・B・選択点・通知・進行中ドラッグを全初期化し、`durationMs` 変更時は進行中ドラッグを中断して安全に再計算すること。
3. **同一対象への外部更新時の編集中下書き保護**:
   - `scopeKey` が同じまま親から `config`（または `volumePoints` / `duckingOptions`）が外部更新されたとき、ユーザーがフォーカス中・編集中の下書き（例: 白点 `"1."`、選択点時刻 `"1."`、プリセット／レシピ名・メモ、共有 JSON テキストエリア）を上書き破壊しないこと。
