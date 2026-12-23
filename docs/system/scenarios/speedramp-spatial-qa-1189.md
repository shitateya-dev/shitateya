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

※ ストア（`speedRampPresetStore.ts` / `audioSpatialPresetStore.ts`）、共通ガード、Rust 側、`Cargo.lock`、`package.json` は一切変更しない。

### 初期調査で確認された実不具合（`origin/main` = `5af5d0cf` 時点）

1. **`SpeedRampPanel.tsx`**
   - **数値入力の型・解析・無言丸め**: `DraftNumericInput` が `type="number"` のため全角数字・記号や不正文字列がブラウザ側で無言消失しやすく、`parseInt`/`parseFloat` が末尾ゴミ（例: `300abc`, `2.5xyz`）を黙って受理し、範囲外（例: `999999`, `-5`, `0`）や非有限値（`1e309`, `NaN`）も無言で丸めまたは破棄する。不正時の `role="alert"` + `aria-live="assertive"` 通知および `aria-invalid` 表示がない。
   - **独自見本名・メモ・検索・共有テキストの境界欠如**: 見本名・メモ・検索・共有テキスト欄に `onKeyDown`（IME 変換中保護・Escape）がなく、単一行制御文字（C0/C1/DEL/`\u2028`/`\u2029`/`\ufeff`）や複数行制御文字（`\n`/`\r`/`\t` 以外）、文字数・UTF-8 バイト長上限検査がない。入力不備をストア側の無言切り詰め・除去に依存しているため、利用者が保存内容の欠落に気づけない。共有テキスト欄 `speed-ramp-share-textarea` に `disabled` 属性・無効配色クラスが欠落している。
   - **JSON 共有データ検証と 0 件取込時の下書き保持**: `handleImportJson` が上限バイト長・制御文字・`JSON.parse` 後の非再帰反復走査（深さ・ノード数・危険キー `__proto__`/`constructor`/`prototype`・単一行フィールド制御文字）を検査せず、`presets: []` や全件スキップ・全件拒否など実質 0 件取込時でも警告と下書き保持の区別が不十分。
   - **非同期複製・ダウンロード解放・連打保護**: `handleCopyShareText` が `navigator.clipboard?.writeText` 不在時に無言で「コピーしました」と成功誤報し、多重実行ロック・アンマウント／クリップ切替の世代トークン保護がない。`handleRunExport` が `anchor.click()` 直後に同期 `URL.revokeObjectURL` を呼んでダウンロード開始前に解放してしまう恐れがあり、アンマウント時の全回収もない。各同期操作にマイクロタスク解放の操作別連打ロック・例外可視化がない。
   - **通知 `role` / Escape / 縦圧迫 / SVG ID / React key / 切替初期化**: `toolFeedback` が警告時でも `role="status" aria-live="polite"` 固定で、可視通知を消すパネルローカルの Escape 処理（IME・`<select>` 保護・ドラッグ中保護・`aria-invalid` 解除）がない。速度ポイント一覧・フリーズ一覧に `max-h` + `overflow-y-auto` がなく多件時に縦圧迫する。再生位置ストリップの `flex-wrap` と補間説明の `min-w-0` が不足。`freeze-hatch-${clipId}` が `clipId` 直埋めのため特殊文字や多重マウントで衝突し得る。グリッド目盛り・点・フリーズ・見本の React key に重複耐性（出現カウンタ）がない。`clipId` 変更時（React `key` を変えない再描画を含む）に `toolFeedback`・`invalidFields`・`slotA`/`slotB`・`selectedPointId`・`presetNameInput`/`presetMemoInput`・進行中コピー世代が初期化されない。

2. **`AudioSpatialPitchPanel.tsx`**
   - **狭幅レスポンシブ溢れ（実 Chrome 390×844 確認済み）**: 左右定位変化点行（`spatial-pan-kf-row-0`, `spatial-pan-kf-row-1`）が 390×844 で `scrollWidth=347 > clientWidth=338` となり、右端の削除ボタンが見切れて操作不能になっている。リバーブ空間プリセット 4 列グリッド、各カードヘッダー、リバーブ 2 列スライダー、各最小幅入力欄にも狭幅折返し・幅制約の強化が必要。
   - **テーマ視認性・通知属性**: `spatial-pan-toggle` が有効時に `bg-[var(--accent-tint)]` 上で `text-[var(--accent-focus)]` を使用しており低コントラスト（既存契約上の禁止組み合わせ）。お気に入りボタン有効時（`spatial-preset-draft-fav-toggle`, `spatial-custom-preset-fav-btn`）が青系ティント＋警告文字色のため視認性が低い。`spatial-preset-feedback`・`spatial-exchange-feedback` に `aria-live`（エラー時 `assertive`、通常時 `polite`）が未設定。
   - **無言切り詰め `maxLength`・制御文字・共有 JSON 境界**: `spatial-preset-name-input`・`spatial-preset-note-input` に `maxLength` が残っており貼付時に無言切り詰めが発生する。単一行／複数行の制御文字検査、確定文字数・UTF-8 バイト長上限検査、入力別 `aria-invalid` 表示がない。`spatial-import-json-textarea` 取込時にバイト上限・多行制御文字・`JSON.parse` 後の非再帰反復走査（深さ・ノード数・危険キー・単一行制御文字）がない。
   - **排他制御・世代トークン・`disabled` ガード・Escape・React key・SVG 座標検証**: `handleCopyExportJson` の `finally` が世代トークンを確認せず `copyInFlightRef` を解除し、`trackScopeKey` 切替時にフィードバック・無効状態・進行中複製ロックを整理しない。`handleApplyPanPreset`・`handleAddPanPoint`・`handleUpdatePanPoint`・`handleRemovePanPoint` に先頭 `if (disabled) return;` がなく、`handlePanSvgPointerDown` の `rect` 有限性チェックが不足。各同期操作にマイクロタスク解放の操作別連打ロック・例外可視化がない。可視通知を消すパネルローカルの Escape 処理（IME・`<select>` 保護・スライダードラッグ中保護・`aria-invalid` 解除）がない。`pan-dot-*` / `pan-kf-row-*` / `spatial-custom-preset-item` の React key および `pan-kf-*` ドラフトキーに重複耐性がない。

### 維持する既存契約（後方互換）

- `SpeedRampPanel`: `speed-ramp-presets-1004.test.ts` の `enabled:hover:brightness-110`・`fill="var(--bg-canvas)"`・`not.toContain("var(--meter-well-bg)")`・`mograph-graph-ops-592.test.ts` の固定色クラス禁止・`ae-premiere-studio-qa-831.test.ts` の途中入力非クランプ／IME 無視／Escape 直前有効値復帰／Enter 1 回確定／`input[aria-label$="の速度倍率"]`／`disabled` 全コントロール不透明無効スタイル。
- `AudioSpatialPitchPanel`: `fairlight-audio-panels-qa-768.test.ts` の暗背景ウェル `fill="var(--meter-well-bg)"`・SVG `fontSize >= 10`・IME `keyCode === 229` 保護・クリップボード非対応時 `role="alert"`・`useStudioRangeSliderDrafts` によるドラッグ中 0 コミットと Escape 復元・`audio-spatial-presets-741.test.ts` の極小文字／固定 UI 色禁止・`theme-contrast-552.test.ts` のテーマトークン契約。

## 通常の入口と一連の利用経過

### シナリオ 1: `SpeedRampPanel` の数値・テキスト・JSON 境界と無言失敗ゼロ
1. 静止時間・速度倍率・フリーズ静止時間の各入力が `type="text"` で描画され、全角数字・全角小数点・全角符号（例: `２．５`、`１５００`）を正規化して有効確定できる。
2. 入力途中の部分文字列（例: `"3"` → `"300"`）では即時クランプせず、確定（`Enter` / `blur`）時のみ丸め前範囲・有限性・末尾ゴミ・制御文字を厳密検証する。無効値（`abc`, `300abc`, `1e309`, `0`, `-1`, `999999`, `1\u0007`）は確定せず `role="alert"` + `aria-live="assertive"` 通知と該当入力の `aria-invalid="true"` を表示し、直前の有効値を維持または `Escape` で復帰する。
3. 独自見本名・メモ・検索で単一行制御文字（C0/C1/DEL/`\u2028`/`\u2029`/`\ufeff`）や文字数・UTF-8 バイト長超過を入力すると無言切り詰めせず、下書きを保持したまま `role="alert"` と入力別 `aria-invalid="true"` で拒否する。
4. 共有テキスト欄は `disabled={true}` 時も操作不可かつ不透明無効スタイルで保護される。JSON 取込では 1 MiB 超・複数行制御文字（`\n`/`\r`/`\t` 以外）・破損 JSON・非再帰走査異常（過深・過多ノード・`__proto__`/`constructor`/`prototype`・単一行制御文字）を拒否し、整形済みの正規 JSON は誤警告ゼロで取り込む。0 件取込（空配列・全件スキップ・全件拒否）時は下書きを消さず保持する。
5. `navigator.clipboard.writeText` 不在・拒否時は成功誤報せず `role="alert"` + `aria-live="assertive"` を表示し、クリップ切替・アンマウント後の遅延解決で通知が上書きされない。
6. 書き出しダウンロードは `URL.createObjectURL` を個別追跡して遅延解放し、アンマウント時に未解放のタイマーと URL を全回収する。
7. 同一ティックの連打は操作別マイクロタスクロックで二重実行を抑止し、例外発生時は `role="alert"` で可視化する。

### シナリオ 2: `SpeedRampPanel` の IME・Escape・切替リセット・縦到達性・一意キー
1. 独自見本名・メモ・検索・共有テキスト・数値入力・速度点スライダーで IME 変換中（`isComposing` / `keyCode === 229`）の `Enter` / `Escape` は変換を妨げず誤確定・誤保存・誤削除しない。
2. 新規 `window.addEventListener("keydown")` を追加せず、パネルローカルの `Escape` で可視通知の消去と `aria-invalid` 解除を行う（ドラッグ中や `<select>` フォーカス中は奪わず保護する）。
3. 速度ポイント一覧・フリーズ一覧に縦スクロール上限があり、多数件でもパネル全体が縦圧迫しない。SVG パターン ID は `useId()` ベースで衝突せず、目盛り・点・フリーズ・見本の key は重複耐性を持つ。
4. `clipId` が切り替わった際（React `key` 固定の再描画を含む）に進行中ドラッグ・選択点・通知・`aria-invalid`・A/B スロット・入力下書きが安全にリセットされ、切替直後の初回編集でも親への `onChange` が正常に記録される。

### シナリオ 3: `AudioSpatialPitchPanel` の狭幅表示・テーマ視認性・入力境界・競合防止
1. 390×844（Mobile）において左右定位変化点行の削除ボタン・リバーブ空間ボタン・各カードヘッダー・スライダー・入力欄がはみ出さず全操作要素に到達でき、1920×1080・1366×768・390×844 × Dark/Light で主要内部コンテナの `scrollWidth <= clientWidth`、フォントサイズ 10px 以上かつ整数 px を満たす。
2. `spatial-pan-toggle` 有効時は `text-[var(--text-primary)]`、お気に入りボタン有効時は `--tone-amber-*` トークンを使用し、両テーマで視認性を確保する。暗背景メーターウェル契約（`fill="var(--meter-well-bg)"`）を維持する。
3. 自作設定名・メモ欄に `maxLength` 属性を置かず無言切り詰めを廃止し、単一行制御文字・文字数上限・UTF-8 バイト長上限・空欄・重複・既定名衝突を `role="alert"` + `aria-live="assertive"` + 入力別 `aria-invalid="true"` で下書き保持のまま案内する。
4. 共有 JSON 取込で 1 MiB 超・複数行制御文字（`\n`/`\r`/`\t` 以外）・破損 JSON・非再帰走査異常（過深・過多ノード・危険キー・単一行制御文字）を拒否し、整形済み正規 JSON は誤警告ゼロで受理する。0 件取込（空配列・全件スキップ・全件拒否）時は下書きを保持する。
5. `handleCopyExportJson` は世代トークン付き非同期ロックにより、`trackScopeKey` 切替やアンマウント後の古い応答による上書き・誤ロック解除を防ぐ。同期操作の連打は操作別マイクロタスクロックで抑止し例外を可視化する。
6. パネルローカルの `Escape` で可視通知と `aria-invalid` を解除し、`<select>` フォーカス中・スライダードラッグ中・IME 変換中は操作を奪わない。`disabled={true}` 時はパン操作ハンドラを含め全変更が遮断される。
7. `trackScopeKey` 切替（または外部 `chain` 切替）時に通知・`aria-invalid`・A/B・Undo/Redo を安全に初期化し、**切替後の初回編集の Undo 履歴が保持される**こと。
8. SVG 変化点・変化点行・自作設定カード・ドラフトキーが重複耐性のある一意 key を使い、`console.error` / React `act` / 重複 key 警告ゼロで動作する。
