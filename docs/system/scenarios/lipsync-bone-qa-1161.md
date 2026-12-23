# 口パク評価画面・ボーン変形評価画面の UX 安全化・数値/入力境界・IME/Escape・非同期競合 QA シナリオ（#1161）

## 対象利用者と目的

作画・キャラクターアニメーション担当者が、口パク・まばたき評価画面および切り絵ボーン・重み付きメッシュ変形 比較評価スタジオを用いて品質検証を行う際に、狭い画面幅やライト／ダーク両表示での崩れ・視認性低下、異常入力や不正ファイル取り込み時の無言失敗、日本語入力変換中や Escape キー長押しによる誤閉鎖・誤確定、連続操作や画面離脱後の非同期競合・古い結果上書きなく、評価・共有作業を安全に完結できるようにする。

## 対象範囲（厳密 4 ファイル）

1. `docs/system/scenarios/lipsync-bone-qa-1161.md`（本シナリオ定義）
2. `src/features/storyboard/LipsyncEvalPanel.tsx`（口パク・まばたき評価パネル）
3. `src/features/photo/BoneDeformEvalStudioModal.tsx`（切り絵ボーン・重み付きメッシュ変形 比較評価スタジオ）
4. `src/scenarios/lipsync-bone-qa-1161.test.ts`（実 DOM 操作利用者シナリオ自動検証）

## 対象外

- 上記 4 ファイル以外（`src/app/useStudioShortcuts.ts`、各ストア・エンジン・`BoneDeformEvalPanel.tsx`、`package.json`、`Cargo.toml`、`Cargo.lock` 等）は一切変更しない。
- `cargo` は実行しない（Zero-Rust フロントエンド専任）。

## ボーイスカウト整理の結論

**局所対応のみ（先行別 Issue 不要）**。既存の共通ガード（`isImeComposingKeyEvent`、`blurFocusedTextEntryInModal`、`createLifoSubEditorStack`、`createDualBackdropCloseGuard`、`registerModalEscapeHandler`）および既存 CSS テーマトークン（`--bg-*`、`--text-*`、`--tone-*`、`--btn-danger-*`、`--select-*-disabled`）をそのまま再利用し、公開契約・保存形式・他ファイルへ波及させずに上記 2 コンポーネント内へ閉じる。

## 利用者シナリオと観測する業務結果

### シナリオ 1：レスポンシブ配置・ライト／ダーク両テーマ視認性・文字サイズ衛生

- **観察される課題（変更前）**：
  - `BoneDeformEvalStudioModal.tsx` に端数フォント `text-[10.5px]` が 17 要素（15 箇所）存在し、2 箇所で輝度依存ホバー `enabled:hover:brightness-110` を使用。モバイル幅（390×844）で衣装ミニ比較・評価タブの 2 列入力が窮屈になり、見出しも端に近い。
  - `LipsyncEvalPanel.tsx` に端数フォント `text-[10.5px]` が 1 箇所存在し、波形無音バーに `opacity-55`・閾値線に `opacity-75` を使用。モバイル幅（390×844）で 4 KPI カードの `grid-cols-2` により「120 → 6 コ／マ」「別人物混入 0／件」「設定削減 -10／コマ」と不自然な途中改行が発生する。チャネル見出し・再生バー・タブ列の折り返し不足やベンチマーク表の `overflow-x-auto` 欠如もある。
- **期待する業務結果（変更後）**：
  - 両ファイルの端数 px フォント（`text-[10.5px]` 等）および `10px` 未満フォントを **0 件** とする。
  - 輝度依存ホバー（`brightness-*`）および不必要な半透明表現（`opacity-55` / `opacity-75`）を排除し、テーマ連動トークン（`--tone-blue-*`、`--border-default`、`--status-warn` 等）でライト・ダーク両表示で明確に識別可能に保つ（波形無音バーは `bg-[var(--border-default)]`、発話バーは `bg-[var(--accent-focus)]`、閾値線は実色 `border-[var(--status-warn)]` として背景 `var(--bg-canvas)` と発話バー双方から識別できること）。
  - `1920×1080`（デスクトップ）・`1366×768`（ノート PC）・`390×844`（スマートフォン）の 3 サイズすべてで、`theme.css` の `html, body, #root { overflow: hidden; }` 下でも偽グリーンにならないよう、各主要コンテナ（`lipsync-eval-panel`、`bone-deform-eval-studio-modal` 内ダイアログ、`bone-share-drawer` 等）の **`scrollWidth <= clientWidth`** および主要要素（タブ・`<select>`・KPI・ボタン群）の親枠内収まり（`getBoundingClientRect`）を実測し、コンソールエラー 0 件・ページエラー 0 件・判読不能な重なり 0 件を確認する。
  - `LipsyncEvalPanel.tsx` では KPI ストリップを `grid-cols-1 sm:grid-cols-2 lg:grid-cols-4` とし、指標値・バッジに折り返し保護（`whitespace-nowrap` / `flex-wrap`）を付与して「コ／マ」「0／件」の分断を防ぐ。トップヘッダ `<select>` は `max-w-full min-w-0`、チャネルスライダーを `grid-cols-1 sm:grid-cols-3`、`character_isolation` タブ内 2 列カードも `grid-cols-1 sm:grid-cols-2`、ベンチマーク表を `overflow-x-auto` で包む。120 コマ波形・口/目ストリップは狭幅（390px）でも横はみ出しゼロかつクリック選択・現在位置確認が成立することを実画面で確認する（必要に応じて横スクロール容器内で視認幅を確保）。
  - `BoneDeformEvalStudioModal.tsx` では衣装ミニ比較・評価タブの 2 列入力を `grid-cols-1 sm:grid-cols-2`、右カラム 3 タブは狭幅時に見出しが欠けないよう `grid-cols-1 sm:grid-cols-3`（または折り返し可）とし、採否理由・ヘッダ・共有ドロワーボタン列に適切な折り返しと余白を与える。
  - **偽グリーン防止**：`docOverflow` のみに依存せず、実ブラウザ（ヘッドレス Chrome）での内部コンテナ単位の `scrollWidth <= clientWidth`・`getBoundingClientRect`・3 サイズ・両テーマ実測と、実 DOM 検査で端数／極小フォント 0 件を確認する。

### シナリオ 2：無言失敗の排除・入力境界・ファイル読込安全防御

- **観察される課題（変更前）**：
  - `LipsyncEvalPanel.tsx` の `handleCopyReport` はクリップボード API 不在時・拒否（reject）時ともに `copiedNotice = true`（「コピーしました」）を表示し、成功と誤認させる。`handleCopyShareText` も API 不在時に `tone: "success"` を出す。
  - `LipsyncEvalPanel.tsx` のステータスバナー・レシピ通知・共有通知に `role="alert"` / `role="status"` がなく、ステータスバナーは `truncate` で狭幅時にエラー全文が切れる。
  - `LipsyncEvalPanel.tsx` の JSON 取り込みに入力サイズ上限がない。
  - `BoneDeformEvalStudioModal.tsx` の `handleCopyShareExport` は API 不在時に成功通知（`shareNotice`）を出す。
  - `BoneDeformEvalStudioModal.tsx` の `handlePickImportFile` は `file.text()` 直呼びで、容量上限・拡張子／MIME 確認・`FileReader` の `onerror`/`onabort` 処理・読込中状態がない。
  - `BoneDeformEvalStudioModal.tsx` の `commitManualHandworkDraft` は上限検証がないため `1e308` などの極端な入力で `1e308 * 10 === Infinity` となり計算が破綻し、無効値復元時も無言である。
- **期待する業務結果（変更後）**：
  - **コピー結果の誠実な通知**：両画面の全コピー操作で、`navigator.clipboard?.writeText` 不在時・Promise reject 時は絶対に成功表示を出さず、`role="alert"` で失敗・手動コピー案内を表示する。
  - **ライブ通知ロールと全文表示**：`LipsyncEvalPanel.tsx` の `lipsync-status-banner`・`lipsync-recipe-feedback`・`lipsync-share-feedback`・`lipsync-copy-report-error` に適切な `role="alert"`（警告／エラー）または `role="status"`（情報／成功）と `aria-live` を付与し、`truncate` を `min-w-0 break-words leading-snug` に変更して全文読めるようにする。
  - **入力境界と下書き保持**：
    - **制御文字・C1 制御・行区切り（`\u2028`/`\u2029`）**：対象外ファイル（`lipsyncEvalExport.ts` / `boneDeformEvalExport.ts`）のサニタイザは C1（`\u0080-\u009F`）や内部の `\u2028`/`\u2029` を除去しないため、対象 2 コンポーネント内にローカル衛生ヘルパーを持ち、レシピ名・メモ・検索語・姿勢名・メモ等の入力を受け渡す前に C0/C1/DEL および `\u2028`/`\u2029` を安全に除去・通知する（既存ヘルパーの公開契約は変更しない）。
    - **UTF-8 バイト上限**：`string.length` ではなく `new TextEncoder().encode(text).byteLength` で計測する。
      - `LipsyncEvalPanel.tsx` の JSON 取り込みは **1 MB（1,000,000 bytes）** 上限を検証（ちょうど許可・+1 拒否・マルチバイト日本語で文字数＜上限かつバイト数＞上限も拒否）。超過・破損・不正スキーマ時は `role="alert"` で理由を表示しつつ `shareText` 下書きを保持する。
      - `BoneDeformEvalStudioModal.tsx` の JSON 取り込みは **2 MB（2,097,152 bytes）** 上限を検証（同様に境界ちょうど・+1・マルチバイトを検証）。超過・破損時は `role="alert"` を出して `importDraft` を保持する。
    - **ファイル読込（`BoneDeformEvalStudioModal.tsx`）**：`FileReader` を用い、次の厳密ルールで検証する。
      - MIME／拡張子：拡張子が `.json`（大小文字非依存）以外の場合は MIME に関わらず拒否する（`evil.png` + `application/json` 拒否）。非空の MIME（`;...` パラメータ除去後）が指定されている場合、許可 MIME（`application/json`、`text/json`、`text/plain`）以外（例：`image/png` 等）も拒否する。
      - サイズ：`file.size > 2,097,152` を読込前に拒否し、`onload` 後も `typeof reader.result === "string"` と UTF-8 バイト長（`<= 2,097,152`）を再検証する。
      - `onerror`・予期しない `onabort`・非文字列結果では `role="alert"` で通知し、既存 `importDraft` を上書きしない。
    - `LipsyncEvalPanel.tsx` のレシピ保存は空白のみ・制御文字・行区切り・長文・既定同名に対して `role="alert"` でエラー／安全補正を通知し、エラー時は `recipeNameDraft` / `recipeNoteDraft` を保持する。
    - `LipsyncEvalPanel.tsx` のスクラバーと 6 本のタイミングスライダーは **`e.target.value.trim() !== ""` かつ `Number.isFinite(Number(e.target.value))`** でガードし、空文字・空白（`Number("") === 0` すり抜け）・`NaN`・`Infinity` を状態へ反映しない。
    - `BoneDeformEvalStudioModal.tsx` の手作業時間（`manualHandworkMinutesPerScene`）は `<input type="number" min={1} max={10000} step={1}>` とし、`trimmed.length > 0 && Number.isFinite(parsed) && parsed >= 1 && parsed <= 10000` の判定を **`Math.round(parsed * 10) / 10` の前**に実施する（`1e308 * 10 === Infinity` および `10000.05` の繰り上がり回避）。範囲外・非有限・空欄は元の確定値へ復元して `role="alert"`（`manualInputError`）で案内し、次回の有効編集・Escape・`projectId` 切替でエラーを解除する。
  - **偽グリーン防止**：テストでは `clipboard.writeText` 不在・reject、`1e308`・`10000.05`・`10000`（許可）・`0`・空欄・空白、1 MB/2 MB 境界ちょうど/+1/マルチバイト、`evil.png` + `application/json` と `data.json` + `image/png`、`FileReader` の `onerror`/`onabort`/非文字列、`Number("")` スライダースルーを実際に実行し、`role="alert"` 表示・成功表示非表示・下書き保持・元値不変を検証する。

### シナリオ 3：日本語 IME 変換保護・Escape キー長押し抑止を含む LIFO・処理中保護・`<select>` フォーカス保護

- **観察される課題（変更前）**：
  - `LipsyncEvalPanel.tsx` には IME 変換保護（`isImeComposingKeyEvent`）と開閉ドロワー（定番レシピ／検品表共有）の LIFO `Escape` 閉じが存在しない。
  - 両画面とも、先行する `useStudioShortcuts` の capture `keydown` リスナーが `invokeTopModalEscapeHandler()` 後に `stopImmediatePropagation()` する実順序において、`Escape` の長押し（`repeat: true`）で複数階層が一気に閉じてしまうリスクがある。
  - `BoneDeformEvalStudioModal.tsx` にはファイル読込中の `Escape` / 背景クリック保護がない。
- **期待する業務結果（変更後）**：
  - **IME 変換保護**：両画面のすべてのテキスト入力欄・`<textarea>` で、`isComposing: true` / `nativeEvent.isComposing: true` / `keyCode: 229` の `Enter` / `Escape` による誤確定・誤クリア・誤閉鎖を抑止する。
  - **実順序の `Escape` 長押し抑止（`repeat: true`）**：
    - `window.addEventListener("keydown")` は追加しない（`studio-canvas-manip-qa-692.test.ts` 契約厳守）。
    - 先頭で `escapeHeldRef.current` および `window.event`（`type === "keydown" && key === "Escape" && repeat === true`）を確認し、長押し時は早期リターンして複数階層の連続閉鎖を防ぐ。`window.event` は非推奨 API だが、`useStudioShortcuts` を変更禁止とする範囲内で実ブラウザの `stopImmediatePropagation()` 後に `repeat: true` を識別するための補助参照として用いる。
    - **後方互換・保護順序**：`<select>`（`document.activeElement?.tagName?.toUpperCase() === "SELECT"`）・IME・`importReading` ガードを通過して実際に 1 階層処理する際、かつ **`window.event?.type === "keydown" && window.event.key === "Escape"` が存在する実イベント時のみ** `escapeHeldRef.current = true` を設定する（`window.event` のない既存 `photo-anim-panels-qa-815.test.ts` の連続 `invokeTopModalEscapeHandler()` 呼び出しを壊さない）。
    - `escapeHeldRef` は **`window.addEventListener("keyup", ..., true)`（capture Phase：子要素の `stopPropagation()` による固着防止）**、`window.addEventListener("blur", ...)`、`document.addEventListener("visibilitychange", ...)`（非表示時）、および開閉／アンマウント時に確実に解除する。
    - `BoneDeformEvalStudioModal.tsx` では既存正規表現契約 `registerModalEscapeHandler[\s\S]{0,220}\},\s*\[open\]\)`（`ux-v21-polish-630.test.ts` / `bone-deform-tools-942.test.ts`）を守るため、`keyup`/`blur`/`visibilitychange` の登録は別 `useEffect` に分離する。
  - **LIFO 閉鎖順序**：
    - `LipsyncEvalPanel.tsx`：レシピ／共有ドロワーが開いている間だけ `registerModalEscapeHandler` を登録する（開中 `hasActiveModalEscapeHandler()` が `true` となり `useStudioShortcuts` の背景ショートカットを抑止するのは意図どおり）。`createLifoSubEditorStack<"recipes" | "share">()` は **1 つの `useEffect` にまとめず、各トグルハンドラ（または個別の同期）で更新**し、「`share` を開いた後に `recipes` を開いた場合でも `share` が先に押し戻されない」正しい LIFO 順序を保証する。`blurFocusedTextEntryInModal(panelRef.current)` で入力欄フォーカス解除（下書き保持・`rationaleDraftJa` を含むパネル内文字入力対象）→ 最後に開いたドロワー閉鎖 → 残りのドロワー閉鎖の順に処理する。
    - `BoneDeformEvalStudioModal.tsx`：「手作業時間入力の取消＋復元 → その他文字入力フォーカス解除（値保持）→ 台帳・共有ドロワー閉鎖 → モーダル閉鎖（再生停止）」の順に処理する。
  - **処理中保護**：`BoneDeformEvalStudioModal.tsx` で `FileReader` 読込中（`importReading === true`）は、`bone-import-file-btn` と `bone-import-apply-btn` を無効化し、`handleApplyJsonImport` 内でも早期リターンする。`Escape`・背景クリック・モーダル `X` ボタン・共有ドロワー `X`/トグルボタンはいずれも誤閉鎖せず、`role="alert"` で「ファイル読み込み中です。完了するまでお待ちください。」を通知する（`createDualBackdropCloseGuard` の `isBusy: () => true` だけで無言終了しない）。
  - **`<select>` フォーカス保護**：`<select>` フォーカス時は `useStudioShortcuts` の素通しに加え、ハンドラ内でも `document.activeElement?.tagName?.toUpperCase() === "SELECT"` を確認して誤閉鎖を抑止する。
  - **偽グリーン防止**：`useStudioShortcuts` 経由で `stopImmediatePropagation()` を実際に発生させる順序で、`repeat: false` → `repeat: true` → capture `keyup` → `repeat: false` を流し、1 階層だけ閉じ・離鍵後に次階層が閉じること、`shareOpen` → `recipesOpen` の順で開いたときに `recipes` が先に閉じること、`importReading` 中の `Escape`/背景クリック/`X`/トグルが拒否され `role="alert"` が表示されること、`<select>` フォーカスと IME 229/`isComposing` が素通しされることを検証する。

### シナリオ 4：非同期競合・世代管理・閉鎖／アンマウント後抑止・URL 解放・重複 React key 排除

- **観察される課題（変更前）**：
  - `LipsyncEvalPanel.tsx` の `handleCopyReport` / `handleCopyShareText` に `mountedRef`・リクエスト世代管理・タイマー解除がなく、アンマウント後に state 更新や古いコピー結果上書きが起きる。
  - `BoneDeformEvalStudioModal.tsx` の `handleCopyShareExport` に `mountedRef`・`scopeEpochRef`・`openRef`・リクエスト世代管理がない。
  - `BoneDeformEvalStudioModal.tsx` の `handlePickImportFile` に世代管理と `abort()` がなく、連続して別ファイルを選ぶと遅れて解決した古いファイルが新しい内容を上書きする。
  - `BoneDeformEvalStudioModal.tsx` の `handleDownloadShareExport` は `URL.revokeObjectURL(url)` を `finally` で呼んでおらず、クリック例外時に一時 URL と `<a>` 要素がリークする。
  - 重複 React key リスク：`LipsyncEvalPanel.tsx` の `key={reason}` / `key={recipe.name}`、`BoneDeformEvalStudioModal.tsx` の `key={pts}`（メッシュリング退化時に重複しうる）/ `key={${defect.kind}_${defect.value}}`。
- **期待する業務結果（変更後）**：
  - 両画面のすべての非同期クリップボード書込・タイマー・ファイル読込に対し、`mountedRef` / `scopeEpochRef` / `openRef` / **用途別のリクエスト ID（レポートコピー用と共有コピー用を分離）** による世代管理を導入し、後続操作・`projectId` 切替・閉鎖・アンマウント後に解決／失敗した古い処理の状態更新を完全に抑止する。
  - `FileReader` は `onload`・`onerror`・`onabort` の**すべて**で `mountedRef && openRef && scopeEpochRef === epoch && fileReqIdRef === reqId` を照合し、閉鎖・`projectId` 切替・アンマウント・次ファイル選択による意図的な `abort()` 由来の `onabort` では `shareError` や新ファイルの `importReading` を絶対に上書きしない。
  - `BoneDeformEvalStudioModal.tsx` の `open: true -> false`・`projectId` 切替・アンマウント時に、進行中の `FileReader` を `abort()` し、`importReading` / `shareNotice` / `shareError` / `manualInputError` を安全にリセットする。また `projectId` 切替時に前案件の `importDraft` と `poseSearch` を持ち越さない。
  - `LipsyncEvalPanel.tsx` はアンマウント時にコピー完了タイマーを解除し、`getLipsyncEvalState().isPlaying === true` の場合のみ再生を停止する（不要 emit 回避）。リセット時もコピー 2 種のリクエスト ID・タイマー・エラー／成功通知・フィードバックを初期化する。
  - `handleDownloadShareExport` は `try { ... } catch { setShareNotice(null); setShareError(...); } finally { if (a.parentNode) a.parentNode.removeChild(a); if (url && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url); }` とし、最小 DOM ハーネス（`.remove()` 非実装）でも例外を起こさず正常時・例外時の双方で一時 URL と DOM 要素を確実に解放する。`URL.createObjectURL` 不在時は `role="alert"` で保存不可を通知する。
  - すべてのリスト key を出現カウンタ方式等で一意（`ring_${pts}#n`、`${defect.kind}_${defect.value}#n`、`${reason}#n`、`${recipe.builtIn ? "builtin" : "custom"}:${recipe.name.toLowerCase()}`）に統一し、実 DOM テスト全体で `console.error` / React `act` 警告 / 重複 key 警告 **0 件** を達成する。
  - **偽グリーン防止**：連続ファイル読込（遅いファイル A → 速いファイル B での意図的 `abort()` と `onabort` 遅延発火）、閉鎖後・アンマウント後のクリップボード遅延解決／拒否、レポートコピーと共有コピーの独立競合、`a.click()` 例外時の `URL.revokeObjectURL` 呼び出し（`a.remove` 未定義環境含む）、メッシュリング座標重複時の React key 警告 0 件を実際に検証する。

## 既存の維持対象契約

- `src/scenarios/lipsync-eval-500.test.ts`（`var(--bg-canvas)`・`var(--bg-panel)`・`var(--text-primary)`・`var(--tone-emerald-fg)` 保持、`text-white` 禁止）
- `src/scenarios/lipsync-eval-tools-930.test.ts`（`重複時の扱い` がファイル全体で **1 回のみ**、`lipsync-import-policy-select` から 240 文字以内に `aria-label=` 非配置、`text-[<10px]` / `disabled:opacity-*` / `hover:brightness-*` 禁止）
- `src/scenarios/bone-deform-eval-501.test.ts`
- `src/scenarios/bone-deform-tools-942.test.ts`（`disabled:opacity-` / `text-[<10px]` / 裸 `hover:brightness-*` / `hover:opacity-*` 禁止、`onCloseRef`、`registerModalEscapeHandler[\s\S]{0,220}\},\s*\[open\]\)`）
- `src/scenarios/photo-anim-panels-qa-815.test.ts`（`window.event` なしの連続 `invokeTopModalEscapeHandler()` 呼び出し、`HarnessElement` に `.remove()` なし）
- `src/scenarios/studio-canvas-manip-qa-692.test.ts`（`studioCanvasPointerGuards` 参照、raw `window.addEventListener("keydown")` 禁止）
- `src/scenarios/ux-v21-polish-630.test.ts`（`disabled:opacity-*` 禁止、`bg-[var(--accent-focus)] text-white` 禁止、`text-[var(--status-danger)]` 禁止、`enabled:border-transparent` + `hover:border-` 併用禁止、`registerModalEscapeHandler[\s\S]{0,220}\},\s*\[open\]\)`）

## 検証方法

- 実装後、`src/scenarios/lipsync-bone-qa-1161.test.ts` に実 `createRoot` + `act` による上記シナリオ 1〜4 の振る舞いテストを実装し、関連既存テストを含め全件通過・`console.error` / `act` / 重複 key 警告 0 件を確認する。
- `pnpm biome check`（対象 4 ファイル 0 error / 0 warning）、`pnpm typecheck`、`python3 scripts/arch-check.py`、`pnpm vitest run`（対象＋関連既存）、`pnpm build` を通過させる。
- ヘッドレス Chrome（Vite dev server）で変更後の実画面を 3 サイズ（1920×1080・1366×768・390×844）・ダーク／ライト両表示で撮影し、`docOverflow === 0` / `rootOverflow === 0` / 端数・極小フォント 0 件 / コンソール・ページエラー 0 件を確認し、変更前後を並べて PR 本文に添付する。
