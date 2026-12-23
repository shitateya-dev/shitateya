# 利用者シナリオ: 可変速度ランプパネルと立体音響・音程調整パネルの入力安全・視認性・操作競合防止（Issue #1189）

## 対象者・利用状況

映像・音響担当者が、タイムライン編集画面の「スピードランプ」パネルと Fairlight 音声調整画面の「空間リバーブ・エコー・音程・左右定位」パネルを使い、速度変化カーブ・フリーズフレーム・逆再生・ピッチ維持・リタイム適用・独自見本・2 案比較（A/B）・指示表／共有データ入出力、ならびに空間リバーブ・ステレオエコー・音程調整・左右定位（パン）オートメーション・自作設定管理・共有 JSON 入出力を行う場面を対象とする。

Dark / Light 両テーマおよび Desktop（1920×1080）・Laptop（1366×768）・Mobile（390×844）の 3 画面幅で、はみ出し・文字潰れ・誤入力による無言失敗・日本語入力変換中や Escape 操作の誤動作・連打や非同期応答の競合・切替後の状態残留なく作業を完結できることを保証する。

### 変更対象ファイル（Zero-Rust フロントエンド専任・厳密 4 ファイル）

| 分類 | 対象ファイル |
| :--- | :--- |
| 利用者シナリオ定義 | `docs/system/scenarios/speedramp-spatial-qa-1189.md` |
| スピードランプパネル | `src/features/timeline/SpeedRampPanel.tsx` |
| 立体音響・音程調整パネル | `src/features/audio/AudioSpatialPitchPanel.tsx` |
| 実 DOM シナリオ自動検証 | `src/scenarios/speedramp-spatial-qa-1189.test.ts` |

※ ストア（`speedRampPresetStore.ts` / `audioSpatialPresetStore.ts`）、共通ガード、Rust 側、`Cargo.lock`、`package.json` は一切変更しない。既存ストアのパス無害化契約（`speed-ramp-presets-1004.test.ts` が検証する `/Users/...` 等除去）および既定名保護契約はそのまま維持する。

### 初期調査で確認された実不具合（`origin/main` = `5af5d0cf` 時点）

1. **`SpeedRampPanel.tsx`**
   - **数値入力の型・解析・丸め前検証・無効状態保持**: `DraftNumericInput` が `type="number"` のため全角数字・記号や不正文字列がブラウザ側で無言消失しやすく、`parseInt`/`parseFloat` が末尾ゴミ（`300abc`, `2.5xyz`）や小数静止時間（`500.5`）を黙って受理し、丸め後のみ範囲内に収まる値（`0.049` / `16.004` / `49.6` / `30000.4`）や極端値（`1e309`, `1e-309`, `0`, `-1`, `999999`）を無言で丸めまたは破棄する。不正時の `role="alert"` + `aria-live="assertive"` 通知および `aria-invalid="true"` がない。
   - **独自見本名・メモ・検索・共有テキストの境界欠如**: 見本名・メモ・検索・共有テキスト欄に `onKeyDown`（IME 変換中保護・Escape）がなく、制御文字・文字数上限・UTF-8 バイト長上限検査がない。共有テキスト欄 `speed-ramp-share-textarea` に `disabled` 属性・無効配色クラスが欠落している。
   - **JSON 共有データ検証と 0 件取込の誤成功**: `importSpeedRampJson` は空配列・全件スキップ・全件拒否でも `ok: true` を返すため、`!result.ok` 判定だけでは成功誤報となる。バイト上限・多行制御文字・`JSON.parse` 後の非再帰反復走査（深さ・ノード数・危険キー・キー内制御文字・単一行フィールド制御文字）が未検査。
   - **非同期複製・ダウンロード解放・`disabled` 漏れ・連打保護**: `handleCopyShareText` が `navigator.clipboard?.writeText` 不在時に無言で成功誤報し、多重実行ロック・切替／アンマウント世代保護がない。`handleRunExport` が `anchor.click()` 直後に同期 `URL.revokeObjectURL` を呼んでおり、`URL.createObjectURL` 非対応や `click()` 例外時の解放・警告およびアンマウント時全回収がない。各内部ハンドラ（保存・適用・お気に入り・削除・A/B・書出・コピー・取込）に先頭 `if (disabled) return;` とマイクロタスク解放の操作別連打ロック・例外可視化がない。
   - **通知 `role` / Escape / 縦圧迫 / 一意 ID / React key / 切替初期化**: `toolFeedback` が警告時でも `role="status" aria-live="polite"` 固定で、可視通知を消すパネルローカルの Escape 処理がない。速度ポイント一覧・フリーズ一覧に縦スクロール上限がない。再生位置ストリップの `flex-wrap` と補間説明の `min-w-0` が不足。`freeze-hatch-${clipId}` / `freeze-hold-input-${clipId}` が `clipId` 直埋めのため特殊文字や多重マウントで衝突し得る。グリッド目盛り・点・フリーズ・見本の React key に重複耐性がない。`clipId` 変更時に `toolFeedback`・`invalidFields`・`slotA`/`slotB`・`selectedPointId`・`presetNameInput`/`presetMemoInput`・`shareText`・`freezeHoldMs`・進行中コピー世代とロックが初期化されない。

2. **`AudioSpatialPitchPanel.tsx`**
   - **狭幅レスポンシブ溢れ（実 Chrome 390×844 確認済み）**: 左右定位変化点行（`spatial-pan-kf-row-0`, `spatial-pan-kf-row-1`）が 390×844 で `scrollWidth=347 > clientWidth=338` となり、右端の削除ボタンが見切れて操作不能になっている。リバーブ空間プリセット 4 列グリッド、各カードヘッダー、リバーブ 2 列スライダー、各最小幅入力欄にも狭幅折返し・幅制約の強化が必要。
   - **テーマ視認性・通知属性**: `spatial-pan-toggle` 有効時が `bg-[var(--accent-tint)]` + `text-[var(--accent-focus)]` の低コントラスト組み合わせ。お気に入りボタン有効時が青系ティント＋警告文字色。`spatial-preset-feedback`・`spatial-exchange-feedback` に `aria-live` が未設定。
   - **無言切り詰め `maxLength`・制御文字・共有 JSON 境界・0 件誤成功**: `spatial-preset-name-input`・`spatial-preset-note-input` に `maxLength` が残っており無言切り詰めが起きる。制御文字・確定文字数（UTF-16 長とコードポイント長の両整合）・UTF-8 バイト長上限・入力別 `aria-invalid` が未整備。`importAudioSpatialPresetsFromJson` も全件スキップ時に `ok: true` を返すため、実変更 0 件の誤成功を防ぐ必要がある。`spatial-import-json-textarea` 取込時のバイト上限・多行制御文字・`JSON.parse` 後非再帰反復走査がない。
   - **排他制御・切替時ロック永久固着・`suppressedKey` 残留・`disabled` 漏れ・Escape・ID・React key**: `handleCopyExportJson` の `finally` が世代照合せず `copyInFlightRef` を解除し、`trackScopeKey` 切替時は `copyScopeGenRef` のみ増えて `copyInFlightRef = false` に戻らないため、世代照合だけ追加すると次トラックで永久ロック化する。さらに `rangeDrafts.cancelActive(undefined, true)` が `suppressedKey` を残留させるため、ドラッグ中に `pointerdown` を伴わない切替が起きると次トラック同スライダーの初回編集が無言破棄される。`handleApplyPanPreset`・`handleAddPanPoint`・`handleUpdatePanPoint`・`handleRemovePanPoint` に先頭 `if (disabled) return;` がなく、`handlePanSvgPointerDown` の `rect` 有限性チェックも不足。固定 `id="spatial-import-policy-select"` は多重マウントで衝突する。非表示中の通知を Escape で誤消費しない制御と、入力フォーカス中 Escape の優先順・`e.repeat` 保護が必要。SVG 変化点・変化点行・自作設定カード・ドラフトキーに重複耐性がない。

### 入力・JSON 境界の具体仕様

| 対象 | 文字数 / バイト長上限 | 制御文字・禁止規則 |
| :--- | :--- | :--- |
| `SpeedRampPanel` 見本名 | Unicode コードポイント 48 文字・UTF-8 192 B（空欄/空白のみ拒否） | 単一行: C0（`\u0000`–`\u001f`）・DEL（`\u007f`）・C1（`\u0080`–`\u009f`）・`\u2028`・`\u2029`・`\ufeff` を拒否 |
| `SpeedRampPanel` メモ | Unicode コードポイント 160 文字・UTF-8 640 B | 同上（単一行） |
| `SpeedRampPanel` 検索 | Unicode コードポイント 48 文字・UTF-8 192 B | 同上（単一行、入力・Enter 時警告、`aria-invalid` 表示） |
| `AudioSpatialPitchPanel` 設定名 | ストア（UTF-16 `.slice()`）と整合: UTF-16 長 60・コードポイント 60・UTF-8 240 B（空欄/空白のみ拒否） | 同上（単一行） |
| `AudioSpatialPitchPanel` メモ | UTF-16 長 200・コードポイント 200・UTF-8 800 B | 同上（単一行） |
| `AudioSpatialPitchPanel` 検索 | UTF-16 長 60・コードポイント 60・UTF-8 240 B | 同上（単一行、警告＋`aria-invalid` 表示） |
| 両パネル共有 JSON テキスト | UTF-8 1,048,576 B（1 MiB） | 複数行: `\n`・`\r`・`\t` を除く C0/DEL/C1/`\u2028`/`\u2029`/`\ufeff` を拒否 |
| `JSON.parse` 後・非再帰反復走査 | 深さ上限 24・総ノード数上限 10,000 | ① 危険キー（`__proto__`, `constructor`, `prototype`）をネスト含め拒否 ② オブジェクトキー内の制御文字を拒否 ③ 単一行フィールド（`name`/`memo`/`note`）の文字列値内では `\n`/`\r`/`\t` を含む単一行制御文字すべてを拒否 ④ 非有限数値拒否 ⑤ 整形済み正規 JSON（インデント・改行・空白）では誤警告ゼロ |

※ 数値入力正規化（`SpeedRampPanel` 内 `DraftNumericInput` 専用）: 全角数字 `０`–`９`・全角小数点 `．`・全角プラス `＋`・全角マイナス `－`/`−` のみ半角化する。**カタカナ長音 `ー` はマイナスへ変換せず拒否**する。科学表記（`1e309`, `1e-309`, `1e2`）・16進（`0x10`）・末尾ゴミ（`300abc`, `2.5xyz`）・多重小数点・制御文字・非有限値は拒否する。静止時間（`freezeHoldMs` 等 `step >= 1`）は整数形式のみ受理し `500.5` のような小数は拒否する。速度倍率は丸め前の生数値で `[min, max]` を判定する（例: `0.049` / `16.004` / `49.6` / `30000.4` はすべて丸め前範囲外として拒否）。

### 維持する既存契約（後方互換）

- `speed-ramp-presets-1004.test.ts`: `enabled:hover:brightness-110`、`fill="var(--bg-canvas)"`、`fill="var(--bg-panel)"`、`fill="var(--tone-cyan-fg)"`、`not.toContain("var(--meter-well-bg)")`、ストアパス無害化・既定名保護。
- `speed-ramp-retime.test.ts`: `speed-ramp-presets` のクラス `"grid grid-cols-2 gap-1 2xl:grid-cols-3"`、`beat-freeze-hit` の `whitespace-nowrap`（非 `truncate`）、`speed-ramp-interpolation` の `flex flex-wrap` とボタン非 `h-[22px]`、ヘッダー `flex-wrap`。
- `mograph-graph-ops-592.test.ts`: `SpeedRampPanel.tsx` の固定色 Tailwind クラス禁止。
- `ae-premiere-studio-qa-831.test.ts`: 途中入力非クランプ、IME 無視、Escape 直前有効値復帰、Enter 1 回確定、`input[aria-label$="の速度倍率"]`、`disabled` 全コントロール不透明無効スタイル。
- `studio-canvas-manip-qa-692.test.ts`: `SpeedRampPanel.tsx` での `window.addEventListener("keydown")` 禁止。
- `ux-v22-polish-635.test.ts`: `accent-tint`+`accent-focus` 禁止、`accent-focus`+`text-white` 禁止、`disabled` 全 `<button|input|select>` の不透明無効トークン、`opacity-60`+`pointer-events-none` 禁止。
- `fairlight-audio-panels-qa-768.test.ts`: 暗背景ウェル `fill="var(--meter-well-bg)"`、SVG `fontSize >= 10`、IME `keyCode === 229` 保護、クリップボード非対応時 `role="alert"`、`useStudioRangeSliderDrafts` のドラッグ中 0 コミットと Escape 復元。
- `audio-spatial-presets-741.test.ts` / `theme-contrast-552.test.ts`: 極小文字・固定 UI 色・暗パネル直書き背景禁止。
- 重複耐性 React `key`（出現カウンタ）導入時も、`data-speed-point-id` / `data-freeze-zone-id` / `data-testid="spatial-pan-svg-point-*"` 等の DOM 属性には元の値を維持する。

## 通常の入口と一連の利用経過

### シナリオ 1: `SpeedRampPanel` の数値・テキスト・JSON 境界と無言失敗ゼロ
1. 静止時間・速度倍率・フリーズ静止時間の各入力が `type="text"` で描画され、全角数字・全角小数点・全角符号（`２．５`, `１５００`）を正規化して有効確定できる。
2. 入力途中の部分文字列（`"3"` → `"300"`）では即時クランプせず、確定（`Enter` / `blur`）時のみ丸め前範囲・整数制約・有限性・末尾ゴミ・長音 `ー`・制御文字を厳密検証する。無効値は確定せず `aria-invalid="true"` と `role="alert"` + `aria-live="assertive"` 通知を維持する。`Escape` 時のみ直前有効値へ復帰して `aria-invalid` を解除し、後続 `blur` での誤確定を抑止する。`disabled` 遷移時はドラフト・`aria-invalid` を解除する。
3. 独自見本名・メモ・検索で単一行制御文字や文字数・UTF-8 バイト長超過を入力すると無言切り詰めせず、下書きを保持したまま `role="alert"` + `aria-live="assertive"` と入力別 `aria-invalid="true"` で拒否する。
4. 共有テキスト欄は `disabled={true}` 時も操作不可かつ不透明無効スタイルで保護される。JSON 取込では 1 MiB 超・複数行制御文字・破損 JSON・非再帰走査異常（過深・過多ノード・危険キー・キー内制御文字・単一行フィールド制御文字）を拒否し、整形済みの正規 JSON は誤警告ゼロで取り込む。実変更 0 件（空配列・全件スキップ・全件拒否など `added + overwritten + renamed === 0`）時は `ok: true` でも成功誤報せず、`role="alert"`（警告）を表示し下書きを消さず保持する。
5. `navigator.clipboard.writeText` 不在・拒否時は成功誤報せず `role="alert"` + `aria-live="assertive"` を表示し、クリップ切替・アンマウント後の遅延解決で通知が上書きされない。
6. 書き出しダウンロードは `{ url, timerId }` を個別追跡して遅延解放し、`URL.createObjectURL` 非対応時・`anchor.click()` 例外時は即時解放＋`role="alert"` 通知を行い、アンマウント時に未解放のタイマーと URL を全回収する。
7. 全内部ハンドラに先頭 `if (disabled) return;` を置き、同一ティック連打は操作別マイクロタスクロックで二重実行を抑止し、同期例外は `role="alert"` で可視化する。

### シナリオ 2: `SpeedRampPanel` の IME・Escape・切替リセット・縦到達性・一意 ID/key
1. 見本名・メモ・検索・共有テキスト・数値入力・速度点スライダーで IME 変換中（`isComposing` / `keyCode === 229`）の `Enter` / `Escape` および `e.repeat === true` 長押しで誤確定・誤保存・誤削除しない。
2. 新規 `window.addEventListener("keydown")` を追加せず、パネルローカルの `Escape` で「入力取消／入力別 `aria-invalid` 解除 → 可視通知消去」の優先順で処理する。ドラッグ中（`dragControllerRef.isActive()`）や `<select>` フォーカス中は奪わず保護する。非表示通知（ドロワー閉鎖時等）では `preventDefault`/`stopPropagation` を呼ばない。
3. 速度ポイント一覧・フリーズ一覧に縦スクロール上限があり、多数件でもパネル全体が縦圧迫しない。`freeze-hatch-*` / `freeze-hold-input-*` は `useId()` ベースで衝突せず、目盛り・点・フリーズ・見本の key は出現カウンタで重複耐性を持ちつつ DOM 属性は元の ID を保持する。
4. `clipId` 切替時（React `key` 固定の再描画を含む）に進行中ドラッグ・選択点・`toolFeedback`・`invalidFields`・`slotA`/`slotB`・`presetNameInput`/`presetMemoInput`・`shareText`・`freezeHoldMs` を初期化し、コピー世代トークンを更新するとともに `copyInFlightRef = false` へ戻して次クリップの複製が永久ロックしないようにする。切替直後の初回編集でも親への `onChange` が正常に記録される。（`activeDrawer`・検索・お気に入り絞り込みは利用者の閲覧文脈として維持する。）
5. `toolFeedback` は `warn` 時 `role="alert" aria-live="assertive"`、`ok` 時 `role="status" aria-live="polite"` を切り替える。

### シナリオ 3: `AudioSpatialPitchPanel` の狭幅表示・テーマ視認性・入力境界・競合防止
1. 390×844（Mobile）において左右定位変化点行の削除ボタン・リバーブ空間ボタン・各カードヘッダー・スライダー・入力欄がはみ出さず全操作要素に到達できる。実画面計測（Desktop 1920×1080・Laptop 1366×768・Mobile 390×844 × Dark/Light）では、`SpeedRampPanel`（両ドロワー展開・多件ポイント/フリーズ・警告通知表示時）と `AudioSpatialPitchPanel`（`<details>` 展開・共有ドロワー展開・パン複数点・自作設定・通知表示時）の両状態で主要内部コンテナの `scrollWidth <= clientWidth`、フォントサイズ 10px 以上かつ整数 px を満たす。
2. `spatial-pan-toggle` 有効時は `text-[var(--text-primary)]`、お気に入りボタン有効時は `--tone-amber-*` トークンを使用する。暗背景メーターウェル契約（`fill="var(--meter-well-bg)"`）を維持する。
3. 自作設定名・メモ欄に `maxLength` 属性を置かず無言切り詰めを廃止し、単一行制御文字・文字数上限・UTF-8 バイト長上限・空欄・重複・既定名衝突を `role="alert"` + `aria-live="assertive"` + 入力別 `aria-invalid="true"` で下書き保持のまま案内する。
4. 共有 JSON 取込で 1 MiB 超・複数行制御文字・破損 JSON・非再帰走査異常を拒否し、整形済み正規 JSON は誤警告ゼロで受理する。実変更 0 件（`addedCount + overwrittenCount === 0`、空配列・全件スキップ・全件拒否等）時は `ok: true` でも成功誤報せず、`role="alert"`（警告）を表示し下書きを保持する。
5. `handleCopyExportJson` は世代トークン付き非同期ロックで制御し、`trackScopeKey` 切替時は世代更新に加えて `copyInFlightRef = false` へ戻すことで、旧トラックの遅延応答による上書き・誤ロック解除および新トラック複製永久ロックの双方を防ぐ。`spatial-ab-toggle` 等の同期操作連打は操作別マイクロタスクロックで抑止（Undo 二重積載防止）し、例外を `role="alert"` で可視化する。
6. パネルローカルの `Escape` は `<details open={isOpen}>` かつ対象通知が実際に可視（`exchangeFeedback` は `exchangeOpen` 時のみ）の場合にだけ「入力取消／入力別 `aria-invalid` 解除 → 可視通知消去」を行い、非表示通知では `preventDefault`/`stopPropagation` を呼ばない。`<select>` フォーカス中・スライダードラッグ中（`rangeDrafts.isAnyDragging()`）・IME 変換中・`e.repeat === true` は操作を奪わない。
7. `disabled={true}` 時は `handleApplyPanPreset`・`handleAddPanPoint`・`handleUpdatePanPoint`・`handleRemovePanPoint` を含む全変更が遮断される。`handlePanSvgPointerDown` は `rect.width` / `rect.height` の有限性・正値（`NaN`/`Infinity`/`<= 0` 拒否）を検証する。
8. `trackScopeKey` 切替時は通知・`aria-invalid`・A/B・Undo/Redo を安全に初期化し、`rangeDrafts.cancelActive(undefined, false)` により `suppressedKey` を残留させないことで、**切替直後の同スライダー初回編集が破棄されず Undo 履歴に切替後初期 `chainB` が保持される**（`chainA` に戻らない）こと。`trackScopeKey` 不変の外部 `chain` 変更時は Undo/A-B のみ整合リセットし、未解決のバリデーションエラーや入力下書きは不用意に消さない。
9. `spatial-import-policy-select` の `id` は `useId()` で一意化する。SVG 変化点・変化点行・自作設定カード・`pan-kf-*` ドラフトキーに重複耐性のある一意キーを使いつつ DOM 属性は元の値を保持し、`console.error` / React `act` / 重複 key 警告ゼロで動作する。
