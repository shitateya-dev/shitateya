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
  - 輝度依存ホバー（`brightness-*`）および不必要な半透明表現（`opacity-55` / `opacity-75`）を排除し、テーマ連動トークン（`--tone-blue-*`、`--border-default` 等）でライト・ダーク両表示で高コントラストに保つ。
  - `1920×1080`（デスクトップ）・`1366×768`（ノート PC）・`390×844`（スマートフォン）の 3 サイズすべてで、`docOverflow === 0` / `rootOverflow === 0`・コンソールエラー 0 件・ページエラー 0 件・要素重なりによる判読不能なしを実現する。
  - `LipsyncEvalPanel.tsx` では KPI ストリップを `grid-cols-1 sm:grid-cols-2 lg:grid-cols-4` とし、指標値・バッジに折り返し保護（`whitespace-nowrap` / `flex-wrap`）を付与して「コ／マ」「0／件」の分断を防ぐ。チャネルスライダーを `grid-cols-1 sm:grid-cols-3`、ベンチマーク表を `overflow-x-auto` で包む。
  - `BoneDeformEvalStudioModal.tsx` では衣装ミニ比較・評価タブの 2 列入力を `grid-cols-1 sm:grid-cols-2` とし、採否理由・ヘッダ・共有ドロワーボタン列に適切な折り返しと余白を与える。
  - **偽グリーン防止**：SSR 文字列検査だけでなく、実ブラウザ（ヘッドレス Chrome）での 3 サイズ・両テーマ実測と、実 DOM 検査で端数／極小フォント 0 件を確認する。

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
    - `LipsyncEvalPanel.tsx` の JSON 取り込みは UTF-8 バイト長 **1 MB（1,000,000 bytes）** 上限を検証し、超過・破損・不正スキーマ時は `role="alert"` で理由を表示しつつ `shareText` 下書きを保持する。
    - `LipsyncEvalPanel.tsx` のレシピ保存は空白のみ・制御文字・長文・既定同名に対して `role="alert"` でエラー／安全補正を通知し、エラー時は `recipeNameDraft` / `recipeNoteDraft` を保持する。
    - `LipsyncEvalPanel.tsx` のスクラバーと 6 本のタイミングスライダーは `Number.isFinite` ガードを通し、非有限値を状態へ反映しない。
    - `BoneDeformEvalStudioModal.tsx` の JSON 取り込みは UTF-8 バイト長 **2 MB（2,097,152 bytes）** 上限を検証し、超過・破損時は `role="alert"` を出して `importDraft` を保持する。
    - `BoneDeformEvalStudioModal.tsx` のファイル取込は `FileReader` を用い、拡張子／MIME 検証（`.json` 拡張子または `application/json` / `text/json`、明らかな画像・バイナリ MIME 拒否）、サイズ上限（2 MB）、`onerror`・`onabort` ハンドラによる `role="alert"` 通知を備え、失敗時に既存 `importDraft` を上書きしない。
    - `BoneDeformEvalStudioModal.tsx` の手作業時間（`manualHandworkMinutesPerScene`）は有効範囲を **`1`〜`10000` 分**（有限値のみ）とし、空欄・非有限値・`0`・負数・`1e308` 等の範囲外は元の確定値へ復元して `role="alert"` で案内を出す。
  - **偽グリーン防止**：テストでは `clipboard.writeText` 不在・reject、`1e308`・`0`・空欄・空白、1 MB/2 MB 超ペイロード、`.png` 不正ファイル、`FileReader` の `onerror`/`onabort` 発火を実際に実行し、`role="alert"` 表示・成功表示非表示・下書き保持・元値不変を検証する。

### シナリオ 3：日本語 IME 変換保護・Escape キー長押し抑止を含む LIFO・処理中保護・`<select>` フォーカス保護

- **観察される課題（変更前）**：
  - `LipsyncEvalPanel.tsx` には IME 変換保護（`isImeComposingKeyEvent`）と開閉ドロワー（定番レシピ／検品表共有）の LIFO `Escape` 閉じが存在しない。
  - 両画面とも、先行する `useStudioShortcuts` の capture `keydown` リスナーが `invokeTopModalEscapeHandler()` 後に `stopImmediatePropagation()` する実順序において、`Escape` の長押し（`repeat: true`）で複数階層が一気に閉じてしまうリスクがある。
  - `BoneDeformEvalStudioModal.tsx` にはファイル読込中の `Escape` / 背景クリック保護がない。
- **期待する業務結果（変更後）**：
  - **IME 変換保護**：両画面のすべてのテキスト入力欄・`<textarea>` で、`isComposing: true` / `nativeEvent.isComposing: true` / `keyCode: 229` の `Enter` / `Escape` による誤確定・誤クリア・誤閉鎖を抑止する。
  - **実順序の `Escape` 長押し抑止（`repeat: true`）**：
    - `window.addEventListener("keydown")` は追加しない（`studio-canvas-manip-qa-692.test.ts` 契約厳守）。
    - `escapeHeldRef` と `window.event` 参照（`type === "keydown" && key === "Escape" && repeat === true`）を組み合わせ、`useStudioShortcuts` capture リスナーが `stopImmediatePropagation()` する実順序でも、1 回の押下で複数階層が連続閉鎖しないことを保証する。
    - `escapeHeldRef` は `window` の `keyup`（`Escape`）・`blur`、`document` の `visibilitychange`（非表示時）、および開閉／アンマウント時に確実に解除する。
    - `window.event` が存在しない既存の直接呼び出しテスト（`photo-anim-panels-qa-815.test.ts`）とも完全互換を維持する。
  - **LIFO 閉鎖順序**：
    - `LipsyncEvalPanel.tsx`：レシピ／共有ドロワーが開いている間だけ `registerModalEscapeHandler` を登録し、`createLifoSubEditorStack<"recipes" | "share">()` で「入力欄フォーカス解除（下書き保持）→ 最後に開いたドロワーを閉じる → 残りのドロワーを閉じる」の順に処理する。
    - `BoneDeformEvalStudioModal.tsx`：既存の `registerModalEscapeHandler ... }, [open])` 契約（`ux-v21-polish-630.test.ts`）を維持し、「手作業時間入力の取消＋復元 → その他文字入力フォーカス解除（値保持）→ 台帳・共有ドロワー閉鎖 → モーダル閉鎖（再生停止）」の順に処理する。
  - **処理中保護**：`BoneDeformEvalStudioModal.tsx` で `FileReader` 読込中（`importReading === true`）は、ファイル選択・読込ボタンを無効化し、`Escape` および背景クリックによる誤閉鎖をブロックして「ファイル読み込み中です」と案内する。
  - **`<select>` フォーカス保護**：`<select>` フォーカス時は `useStudioShortcuts` の素通しに加え、ハンドラ内でも `document.activeElement?.tagName === "SELECT"` を確認して誤閉鎖を抑止する。
  - **偽グリーン防止**：`useStudioShortcuts` 経由で `stopImmediatePropagation()` を実際に発生させる順序で、`repeat: false` → `repeat: true` → `keyup` → `repeat: false` を流し、1 階層だけ閉じ・離鍵後に次階層が閉じること、`importReading` 中の `Escape`/背景閉じが拒否されること、`<select>` フォーカスと IME 229/`isComposing` が素通しされることを検証する。

### シナリオ 4：非同期競合・世代管理・閉鎖／アンマウント後抑止・URL 解放・重複 React key 排除

- **観察される課題（変更前）**：
  - `LipsyncEvalPanel.tsx` の `handleCopyReport` / `handleCopyShareText` に `mountedRef`・リクエスト世代管理・タイマー解除がなく、アンマウント後に state 更新や古いコピー結果上書きが起きる。
  - `BoneDeformEvalStudioModal.tsx` の `handleCopyShareExport` に `mountedRef`・`scopeEpochRef`・`openRef`・リクエスト世代管理がない。
  - `BoneDeformEvalStudioModal.tsx` の `handlePickImportFile` に世代管理と `abort()` がなく、連続して別ファイルを選ぶと遅れて解決した古いファイルが新しい内容を上書きする。
  - `BoneDeformEvalStudioModal.tsx` の `handleDownloadShareExport` は `URL.revokeObjectURL(url)` を `finally` で呼んでおらず、クリック例外時に一時 URL と `<a>` 要素がリークする。
  - 重複 React key リスク：`LipsyncEvalPanel.tsx` の `key={reason}` / `key={recipe.name}`、`BoneDeformEvalStudioModal.tsx` の `key={pts}`（メッシュリング退化時に重複しうる）/ `key={${defect.kind}_${defect.value}}`。
- **期待する業務結果（変更後）**：
  - 両画面のすべての非同期クリップボード書込・タイマー・ファイル読込に対し、`mountedRef` / `scopeEpochRef` / `openRef` / リクエスト ID による世代管理を導入し、後続操作・`projectId` 切替・閉鎖・アンマウント後に解決／失敗した古い処理の状態更新を完全に抑止する。
  - `BoneDeformEvalStudioModal.tsx` の `open: true -> false`・`projectId` 切替・アンマウント時に、進行中の `FileReader` を `abort()` し、`importReading` / `shareNotice` / `shareError` を安全にリセットする。また `projectId` 切替時に前案件の `importDraft` と `poseSearch` を持ち越さない。
  - `LipsyncEvalPanel.tsx` はアンマウント時にコピー完了タイマーを解除し、再生中（`isPlaying`）であれば再生を停止する。リセット時もタイマー・コピーエラー／成功通知・フィードバックを初期化する。
  - `handleDownloadShareExport` は `try { ... } finally { a.remove(); if (url) URL.revokeObjectURL(url); }` で、正常時・例外時の双方で一時 URL と DOM 要素を確実に解放する。`URL.createObjectURL` 不在時は `role="alert"` で保存不可を通知する。
  - すべてのリスト key を一意（`ring_${ringIdx}`、`${defect.kind}_${defectIdx}`、`${idx}-${reason}`、`${recipe.builtIn ? "builtin" : "custom"}:${recipe.name.toLowerCase()}`）に統一し、実 DOM テスト全体で `console.error` / React `act` 警告 / 重複 key 警告 **0 件** を達成する。
  - **偽グリーン防止**：連続ファイル読込（遅いファイル A → 速いファイル B）、閉鎖後・アンマウント後のクリップボード遅延解決／拒否、`a.click()` 例外時の `URL.revokeObjectURL` 呼び出し、メッシュリング座標重複時の React key 警告 0 件を実際に検証する。

## 既存の維持対象契約

- `src/scenarios/lipsync-eval-500.test.ts`（`var(--bg-canvas)`・`var(--bg-panel)`・`var(--text-primary)`・`var(--tone-emerald-fg)` 保持、`text-white` 禁止）
- `src/scenarios/lipsync-eval-tools-930.test.ts`（`重複時の扱い` 単一ラベル、`lipsync-import-policy-select` の `aria-label` 非重複、`text-[<10px]` / `disabled:opacity-*` / `hover:brightness-*` 禁止）
- `src/scenarios/bone-deform-eval-501.test.ts`
- `src/scenarios/bone-deform-tools-942.test.ts`（`disabled:opacity-` / `text-[<10px]` / 裸 `hover:brightness-*` / `hover:opacity-*` 禁止、`onCloseRef`、`registerModalEscapeHandler ... }, [open])`）
- `src/scenarios/photo-anim-panels-qa-815.test.ts`
- `src/scenarios/studio-canvas-manip-qa-692.test.ts`（`studioCanvasPointerGuards` 参照、raw `window.addEventListener("keydown")` 禁止）
- `src/scenarios/ux-v21-polish-630.test.ts`（`disabled:opacity-*` 禁止、`bg-[var(--accent-focus)] text-white` 禁止、`text-[var(--status-danger)]` 禁止、`enabled:border-transparent` + `hover:border-` 併用禁止）

## 検証方法

- 実装後、`src/scenarios/lipsync-bone-qa-1161.test.ts` に実 `createRoot` + `act` による上記シナリオ 1〜4 の振る舞いテストを実装し、関連既存テストを含め全件通過・`console.error` / `act` / 重複 key 警告 0 件を確認する。
- `pnpm biome check`（対象 4 ファイル 0 error / 0 warning）、`pnpm typecheck`、`python3 scripts/arch-check.py`、`pnpm vitest run`（対象＋関連既存）、`pnpm build` を通過させる。
- ヘッドレス Chrome（Vite dev server）で変更後の実画面を 3 サイズ（1920×1080・1366×768・390×844）・ダーク／ライト両表示で撮影し、`docOverflow === 0` / `rootOverflow === 0` / 端数・極小フォント 0 件 / コンソール・ページエラー 0 件を確認し、変更前後を並べて PR 本文に添付する。
