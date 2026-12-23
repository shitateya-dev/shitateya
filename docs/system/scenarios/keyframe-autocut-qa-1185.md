# 利用者シナリオ：キーフレームグラフ編集画面と自動シーン分割パネルの安全性・操作性・視認性 QA（Issue #1185）

## 対象者と目的
- **対象者**：映像・モーショングラフィックス担当者
- **状況**：タイムラインのインスペクタでキーフレームグラフ編集画面を開き、値カーブやベジェ制御点の精密調整・一括移動・独自動きレシピ管理・指示表の共有と JSON 取込を行う場面、および自動シーン分割パネルを開き、無音解析・一括カット・シーン切替解析・一括分割・独自検出レシピ管理・共有と JSON 取込を行う場面。
- **目的**：デスクトップ・ノート・スマートフォンの各画面幅とライト・ダーク両表示で崩れや視認性低下なく操作でき、空白・制御文字・全角・非有限・範囲外の数値入力や不正ファイル・異常応答でも無言失敗せず明確な案内を受け取り、日本語入力変換中・キー長押し・Escape キー操作・ドラッグ操作・連続操作・クリップやプロジェクト切替でも意図しない閉鎖や下書き消失・古い結果の上書きなく安全に作業を完結できること。

## ボーイスカウト整理判断
- **判断**：局所対応（先行別 Issue 切り出し不要）
- **根拠**：修正は対象 2 画面（キーフレームグラフ編集画面・自動シーン分割パネル）の内側に閉じており、ストア・エンジン・永続化形式・他画面・Rust 側・既存公開契約への波及はない。本丸の取り消しに巻き込まれても他機能へ支障しないため、別 Issue 切り出しや先行構造整理は不要と判断した。
- **変更許可外の前提・制約**：
  - 既存ストア（`keyframeGraphPresetStore.ts` / `autoCutScenePresetStore.ts` / `keyframeCurveMath.ts`）は編集対象外のため、無言切り詰め・無言制御文字除去・全件スキップ／除外時の `ok: true` 返却という既存ストア直呼び契約（`auto-cut-scene-presets-1042` 等）を維持し、**UI 層でストア呼び出し前に厳密検証・0 件取込エラー判定**を行う。
  - `KeyframeGraphEditorProps` には `projectId` prop がなく親コンポーネント編集も許可外のため、別プロジェクト間で偶然同一 `clip.id` が渡された場合の切替は単体では検知できない（既知の境界制約）。一方、`clip.id` 切替・`property` 切替時はすべての下書き・履歴・比較案・ドラッグをリセットする。`AutoCutScenePanel` は `studio.project?.id` と `selectedClip?.id` の双方を監視してリセットする。
- **既存回帰契約との対照（逆方向禁止の明示）**：
  - キーフレームグラフ編集画面（`keyframe-graph-presets-1069`）：プロット背景は `bg-[var(--bg-canvas)]` / `fill: "var(--bg-panel)"` を使用し、`bg-[var(--meter-well-bg)]`・`--tone-red-*`・`text-[var(--text-muted)]`・`hover:brightness-*` は使用禁止。ドラッグ中の `window.addEventListener("keydown", handleDragEscapeKeyDown, true)` および `blur` 監視（`direct-manip-qa-655`）は維持しつつ IME・長押し・`visibilitychange(hidden)` ガードを補強する。
  - 自動シーン分割パネル（`auto-cut-scene-presets-1042` / `responsive-studio-qa-754` / `timeline-edit-panels-qa-874`）：波形・スコア推移の **SVG 本体のみ** `bg-[var(--meter-well-bg)]`（暗背景ウェル）を維持し、プレースホルダは `bg-[var(--bg-canvas)]` を維持する。`theme.css` に `--tone-rose-*` / `--tone-red-*` は存在しないため、エラー・危険表示には `--btn-danger-*` / `--status-danger`、正常・強調には `--tone-emerald-*` / `--tone-amber-*` / `--status-ok` / `--status-warn` を使用する。

## 検証シナリオ

### シナリオ 1：レスポンシブ配置（1920 / 1366 / 390px）とライト・ダーク両テーマ視認性
1. 実 Chrome（Vite dev server）で実メディアからクリップをタイムラインへ追加し、以下の**展開・データあり状態**をデスクトップ（1920×1080 ダーク・ライト）、ノート（1366×768 ダーク・ライト）、スマートフォン（390×844 ダーク・ライト）で表示・計測する（閉状態・空プレースホルダのみでは不可）。
   - キーフレームグラフ編集画面：キーフレーム 2 点以上・独自レシピドロワー展開・共有ドロワー展開・ベジェ入力欄表示・通知表示あり。
   - 自動シーン分割パネル：展開状態・独自レシピドロワー展開・共有ドロワー展開・操作バー（5 列 A/B 比較バー含む）表示・通知表示あり（可能なら解析結果あり）。
2. すべてのサイズ・テーマで以下を外部から観測できること。
   - 文書ルートおよび対象 2 画面の主要内部コンテナで横はみ出しがないこと（`scrollWidth <= clientWidth`）。
   - 主要ボタン・タブ・入力欄・`<select>` の矩形（`getBoundingClientRect`）が対象パネルの左右境界から飛び出さないこと。
   - 画面上の実描画フォントサイズ（`getComputedStyle`）に 10px 未満および端数 px（`10.5px` 等）が 0 件であること。
   - コンソールエラーおよび未処理例外が 0 件であること。
3. 対象 2 画面のソースにおいて、以下が 0 件であること。
   - 端数 px フォント・10px 未満フォント（`text-[10.5px]`、`text-[9px]`、`fontSize="8"` 等）。
   - UI 本体のハードコード固定色（`text-[#0b1310]`・`text-[#171104]`・`accent-[#f59e0b]`・`bg-[#f43f5e]`・`text-[#f43f5e]`・`hover:border-[#f43f5e]/60` 等。暗背景ウェル SVG 内の波形／スコア線色は除く）。
   - 半透明背景（`bg-[var(--bg-canvas)]/60` 等）および輝度・不透明度依存ホバー（`hover:brightness-*`・`enabled:hover:brightness-*`・`hover:opacity-90`・`enabled:hover:opacity-90`）。
   - 半透明無効表現（`disabled:opacity-<100`）。無効状態は `disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100` へ統一する。
   - `<select>` への生色上書き（`theme.css` の共通 `select` スタイルと `--select-*` トークンのみ使用）。
   - 未定義 CSS 変数参照。

### シナリオ 2：入力・ファイル読込境界と無言失敗の排除
1. **単行テキスト入力（UI 層でストア呼び出し前に事前検証）**：
   - `maxLength` 属性は付けず、無言切り詰めを禁止する。制御文字は **C0（`0x00–0x1f`）・C1（`0x80–0x9f`）・DEL（`0x7f`）・`\u2028`・`\u2029`・`\ufeff`** をすべて拒否する。
   - 確定上限（文字数は JS 文字列長、バイト長は `new TextEncoder().encode(trimmed).length` 基準）：
     - キーフレームグラフ「独自動きレシピ名」（必須）：1〜60 文字・180 UTF-8 バイト以下。
     - キーフレームグラフ「用途メモ」（任意）：0〜200 文字・600 UTF-8 バイト以下。
     - キーフレームグラフ「カスタム緩急プリセット名」（必須）：1〜40 文字・120 UTF-8 バイト以下。
     - 自動シーン分割「レシピ名」（必須）：1〜40 文字・120 UTF-8 バイト以下。
     - 自動シーン分割「メモ」（任意）：0〜120 文字・360 UTF-8 バイト以下。
   - 違反時はストア保存／コールバックを呼ばず、入力欄へ `aria-invalid="true"` と有効なエラー要素 ID を指す `aria-describedby`（エラー非表示時は未付与で dangling ID ゼロ）を設定し、`role="alert"` + `aria-live="assertive"` で具体的な理由を表示する。
2. **数値入力（ベジェ制御点 X1/Y1/X2/Y2・一括移動量）**：
   - ブラウザによる `"-"`・`"."`・全角数字の自動消去を防ぐため `type="text"` + `inputMode="decimal"`（一括移動量は `inputMode="numeric"` または `decimal` で厳密整数検証）へ変更し、文字列ドラフトを保持する。
   - 全角数字（`０-９`）・全角小数点（`．`）・全角符号（`＋`/`－`/`ー`）を半角へ正規化した後、厳密正規表現でパースする（`parseFloat`/`parseInt` の部分一致は禁止。`"1.2abc"`・`"1e3"`・整数項目への `"250.5"` を拒否）。
   - **丸め前**に有限数（`Number.isFinite`）および定義範囲を判定する：
     - `X1` / `X2`：`MIN_HANDLE_X`（`0.0`）〜 `MAX_HANDLE_X`（`1.0`）。例：`1.004`・`-0.004` は丸め前に範囲外拒否。
     - `Y1` / `Y2`：`MIN_HANDLE_Y`（`-2.5`）〜 `MAX_HANDLE_Y`（`3.5`）。標準プリセット `overshoot`（`y1=1.56`）は正当値として受理し、`3.504`・`-2.504` は丸め前に範囲外拒否。
     - 一括移動量（`ms`・整数）：`-KEYFRAME_GRAPH_MAX_TIME_MS`（`-600000`）〜 `+KEYFRAME_GRAPH_MAX_TIME_MS`（`+600000`）。例：`600000.4`・`600001`・`250.5` は拒否。
   - 空文字・非数値・非有限値・範囲外値は無言クランプせず、`aria-invalid="true"` + `aria-describedby` + `role="alert"`（`aria-live="assertive"`）で案内し、無効値のコミット・一括移動送信を阻止する。
   - 入力訂正後の確定・Enter 確定・Escape 取消時にはエラー表示と `aria-invalid` を解除する。
3. **JSON 取込テキスト（複数行）**：
   - UTF-8 バイト長上限（`1_048_576` バイト = 1MB）超過を拒否する。
   - 整形済み正規 JSON（改行・インデント含む）を誤警告しないよう、`JSON.parse` **後**に**明示スタックによる非再帰走査**（深さ上限 64・訪問ノード上限 10,000）を行い、オブジェクトキーおよび文字列値に含まれる不正制御文字（C0/C1/DEL/`\u2028`/`\u2029`/`\ufeff`。ただし単行項目以外の自由文字列でも改行 `\n`/`\r`/`\t` は明示許可せず既存仕様に合わせて不正扱いしないか区別し、**キーおよび値に混入する `\u0000`・C1・DEL・`\u2028`・`\u2029`・`\ufeff` と単行フィールド `label`/`name`/`memo` の制御文字を確実に拒否**）を検査する。
   - バイト長超過・JSON 構文破損・深さ／ノード上限超過・不正制御文字・非対応スキーマ・**0 件取込（`added + overwritten + renamed === 0`）** のいずれの場合も、UI 層でエラー扱いとして**入力中の下書きテキストを保持**し、`save*` を呼ばず、`aria-invalid="true"` + `aria-describedby` + `role="alert"`（`aria-live="assertive"`）で案内する（ストア直呼びの `ok: true` 契約は維持）。
   - 1 件以上の実取込（追加・上書き・別名保存のいずれか）が成功した場合のみ下書きをクリアし、`role="status"`（`aria-live="polite"`）で結果を通知する。
4. **JSON ファイル読込（`FileReader`）**：
   - ファイル選択キャンセル（`files.length === 0`）時は既存の下書き・エラー表示を保持する。
   - 拡張子 `.json`（大文字小文字不問）以外を拒否する。MIME は空文字 `""`（OS/ブラウザ差）および `application/json`・`text/json`・`text/plain` を許可し、明らかな非 JSON MIME（`image/*`・`video/*`・`audio/*`・`application/pdf` 等）を拒否する。
   - 0 バイト空ファイル・サイズ上限（`1_048_576` バイト = 1MB）超過を拒否する。
   - 拒否時は既存下書きテキストを上書きせず、`event.target.value = ""` で同一ファイルの再選択を可能にし、`role="alert"`（`aria-live="assertive"`）を表示する。
   - 読込世代トークンと進行中リーダー参照を保持し、新規ファイル選択・**手動テキスト編集・手動取込実行**・クリップ／プロジェクト切替・アンマウント時に旧リーダーを `abort()` し世代を更新して、古い `onload` / `onerror` / `onabort` の結果を完全に破棄する。
   - 読込失敗（`onerror`）および想定外の中断（`onabort`）時も無言にせず `role="alert"`（`aria-live="assertive"`）を表示する。
5. **通知の `role` / `aria-live` 切替**：
   - キーフレームグラフ編集画面（レシピエラー・共有通知・カスタム緩急通知・ベジェ／一括移動エラー）および自動シーン分割パネル（フィードバック通知・レシピ／JSON エラー）のすべてで、エラー時は `role="alert"` + `aria-live="assertive"`、成功・案内時は `role="status"` + `aria-live="polite"` を動的に切り替える。

### シナリオ 3：日本語入力変換（IME）・キー長押し・Escape・ドラッグ・フォーカス保護
1. **IME 変換保護**：単行入力 Enter・検索欄・数値入力 Enter/Escape・JSON 取込・ノード／ベジェハンドル矢印キー・ドラッグ中 Escape 監視のすべてで、`isComposing: true` / `nativeEvent.isComposing: true` / `keyCode === 229` 中は確定・保存・取消・閉鎖・移動を誤発火させない。
2. **ドラッグ継続と中断保護**：
   - 同一クリップ内での再レンダーやドラッグ中の `pointermove` で `draftNodePos` / `draftHandles` の参照・状態が誤リセットされず、滑らかにプレビュー反映されること。
   - 既存 `window.addEventListener("keydown", handleDragEscapeKeyDown, true)`（`direct-manip-qa-655` 契約）を維持したまま `isImeComposingKeyEvent`・`ev.repeat` ガードを追加し、さらに `document` の `visibilitychange`（`hidden`）・`window` `blur`・`pointercancel`・`lostpointercapture` でドラフト破棄＆ポインターキャプチャ解放する。
   - Escape 取消後に後追いの `pointermove` / `pointerup` が届いても誤コミットが **0 回**であること。
3. **数値入力 Escape 取消時の誤 `onBlur` 抑止**：
   - ベジェ制御点入力欄や一括移動量入力欄で不正値または編集途中値を入れたまま Escape を押した場合、抑止フラグで直後の `onBlur` をスキップし、元の有効値へ復帰してエラーも消去する。
   - 抑止フラグは直後の `onBlur`・次の `onChange`・クリップ／プロパティ切替で確実にリセットされ、次回以降の正当な `onBlur` 確定を妨げない。
4. **パネル内 Escape 優先順位・`<select>` 保護・処理中保護・長押し保護**：
   - 新規の `window.addEventListener("keydown")` は増やさず、パネルの `onKeyDown` で処理する。
   - `isTextEntryFocusTarget` は `<select>` に `false` を返すため、明示的に `tagName === "SELECT"` を判定して Escape を素通りさせ、ネイティブ選択肢閉じを妨げない。
   - 非同期処理中（`isBusy`）の Escape は処理状態・進行中ロックを壊さず、エラー以外の閉鎖を阻止する。
   - キー長押し（`event.repeat: true`）では通知消去やドロワー閉鎖を消費・抑止する（既存 `timeline-edit-panels-qa-874` 契約維持）。ノード／ハンドルの矢印キー微調整は長押しを妨げない。
   - **キーフレームグラフ編集画面の Escape 順序**（ドラッグ中／テキスト・数値入力欄／`<select>` 以外）：通知・エラー表示中 → 通知消去（1 回目）、ドロワー開中（`shareDrawerOpen` → `recipesDrawerOpen` の LIFO 順）→ ドロワー閉鎖、両方閉・通知なし → 上位へ伝播。
   - **自動シーン分割パネルの Escape 順序**（既存 `timeline-edit-panels-qa-874` 契約と完全両立）：`feedbackNote` 表示中 → 1 回目 Escape で消去して `stopPropagation`、2 回目 Escape で上位へ伝播（`propagationStopped === false`）。ドロワーが開いている状態では通知消去を優先し、通知なし時は開中ドロワー（`shareOpen` → `recipesOpen`）を閉じ、両方閉時は上位へ伝播する。

### シナリオ 4：同期連打ガード・非同期排他・コピー失敗・Blob URL 解放・一意キー・状態リセット
1. **同期連打ガード vs 非同期継続ロック**：
   - 同期操作（レシピ保存・削除・固定切替・適用、Undo/Redo、A/B 記録・適用、マーカー追加、ファイル書出、JSON 取込、一括移動適用、カスタム緩急保存・削除）は**操作種別ごと**のマイクロタスク解放ロックで連打による二重実行を抑止する。
   - 別種別の操作を誤ブロックしないこと、例外発生時にも `finally` 等で恒久ロックしないこと、マイクロタスク完了後の 2 回目正当操作が通ることを検証する。
   - 非同期解析・一括カット・一括分割は既存の継続ロック（`silenceBusyRef` / `sceneBusyRef`）と世代トークンを維持し、完了・失敗・切替まで再入を遮断し古い応答を破棄する。
2. **クリップボードコピーの失敗通知と成功タイマー管理**：
   - `navigator.clipboard?.writeText` 不在環境および reject 時に成功と誤表示せず、既存の成功タイマーと成功表示を即座にクリアしたうえで `role="alert"`（`aria-live="assertive"`）を表示する。
   - 1 回目の成功タイマーが後から発生した 2 回目の失敗 `role="alert"` を上書き消去しないこと（世代トークン＋タイマークリア）。クリップ切替・タブ切替・アンマウント時に世代無効化＆タイマークリアを行う。
3. **ファイル書出 Blob URL の遅延解放**：
   - `URL.revokeObjectURL` を同期実行せず、`.remove()` に依存しない遅延タイマーで解放する。連続書出でも各 URL とタイマーを `Set` / `Map` で個別追跡して漏れなく解放し、アンマウント時に未解放分をすべて `clearTimeout` ＋ `URL.revokeObjectURL` する。
4. **出現カウンタ付き一意 React key**：
   - グラフ目盛 ticks（`v_${tick.svgY.toFixed(1)}` 丸め衝突や `t_${tick.timeMs}` 重複）・波形バー・区間／カット一覧・レシピ一覧・カスタムプリセット一覧に出現カウンタ付き一意キーを適用し、丸め衝突や重複 ID モック下でも重複 key 警告（`console.error`）が 0 件であること。
5. **クリップ・プロジェクト切替時の全下書きリセット**：
   - **キーフレームグラフ編集画面**：`clip.id` 切替時に、ドラッグ状態・ベジェ数値ドラフト／エラー・一括移動量ドラフト／エラー・レシピ入力下書き／エラー・カスタム緩急入力下書き／エラー・`importText`・`shareNotice`・進行中 `FileReader` の `abort()` と世代更新・コピータイマー・`snapshotA`/`snapshotB`・`history`（`pendingUndoRedoRef` と同期して直後の `useEffect([currentSnapshot])` による「履歴 2/50」混入を防ぐ）をすべてリセットする。`property` 切替時はドラッグ状態・数値ドラフト／エラー・`history` をリセットする。
   - **自動シーン分割パネル**：`selectedClip?.id` 切替および **`studio.project?.id` 切替**時に、進行中非同期解析・適用および `FileReader` の世代更新・`abort()`・busy 解除、`silenceCache`・`sceneCache`・`cutOverridesState`・`feedbackState`・レシピ入力下書き／エラー・`importJsonText`／エラー・コピータイマーをすべてリセットする。
   - 同一クリップ・同一プロジェクト内での再レンダーやドラッグ操作中に下書きやドラッグ状態が誤リセットされないこと。

## 観測可能な完了条件
- **実 DOM シナリオテスト（`src/scenarios/keyframe-autocut-qa-1185.test.ts`）**：React 19 `createRoot` + `act` による実 DOM イベントでシナリオ 1（静的規約＋端数・10px 未満 0 件）〜シナリオ 4 を網羅し、全件 PASS・`console.error` / `act` / 重複 key 警告 0 件であること。
- **既存回帰テスト（13 ファイル）**：`timeline-edit-panels-qa-874`、`keyframe-graph-presets-1069`、`auto-cut-scene-presets-1042`、`direct-manip-qa-655`、`responsive-studio-qa-754`、`keyframe-graph-editor`、`auto-cut-scene-324`、`mograph-graph-ops-592`、`ux-v23-polish-641`、`ux-v16-polish-553-554`、`ux-cleanup-534`、`hold-keyframe-483`、`blur-keyframes-484` がすべて PASS であること。
- **静的検査・ビルド**：対象ファイルの `pnpm biome check`（0 error / 0 warning）、`pnpm typecheck`、`python3 scripts/arch-check.py`、`pnpm build` が全件 PASS であること（Zero-Rust のため `cargo` は実行しない）。
- **実画面検証（Chrome ヘッドレス・3 サイズ × ライト・ダーク・展開／データあり状態）**：変更前後で `scrollWidth <= clientWidth`、主要コントロール非はみ出し、実描画フォントの端数・10px 未満 0 件、コンソールエラー 0 件を確認し、赤枠・吹き出し付き画像を Issue #1185 および PR 本文へ添付すること。
