# 利用者シナリオ：舞台地図画面と設定資料・版管理画面の UX・安全性・視認性 QA（Issue #1149）

## 対象者と目的
- **対象者**：物語・映像作品の制作者（監督・設定担当・ディレクター）
- **状況**：
  - 舞台地図画面（`WorldStageMapPanel`）で地図タイトル・プリセット切替・背景地図画像読込・地点ピン配置／移動／色変更／地理移動メモ編集・検索と絞り込み・Undo/Redo・一覧書出（Markdown / CSV / JSON）・クリップボード複製・JSON 配置取込を操作する場面。
  - 設定資料の版管理画面（`BibleVersionPanel`）で資料と版の検索／4 状態絞り込み・新版作成・変更前後比較・影響する作品／話／カット一覧の確認・承認済み固定／解除・選択的反映・巻き戻し・削除保護確認・専用 Undo/Redo・版台帳共有（Markdown / CSV / JSON 書出・JSON 取込）を操作する場面。
- **目的**：スマートフォン幅（390px）からノート（1280px）・デスクトップ（1920px）までダーク・ライト両テーマで横はみ出し・圧縮崩れ・見切れなく操作でき、空白・制御文字・極端な長文・破損または 5 MB 超の取込データ・背景画像読込異常・保存失敗・日本語変換中の操作・Escape 階層閉じ・連続クリック・作品／項目／ピン切替が発生しても、無言失敗・偽成功・下書き消失・意図しない画面閉じなく安全に編集を続けられること。

## ボーイスカウト整理判断とスコープ境界
- **結論**：局所対応（先行別 Issue の切り出し不要）
- **変更対象（厳密 4 ファイル）**：`docs/system/scenarios/bible-map-ver-qa-1149.md`、`src/features/bible/WorldStageMapPanel.tsx`、`src/features/bible/BibleVersionPanel.tsx`、`src/scenarios/bible-map-ver-qa-1149.test.ts`（Zero-Rust、`cargo` 非実行）。
- **スコープ外・明示的残存リスク**（他ファイル非変更のため本 PR で「解消済み」とは主張しない）：
  1. `src/app/useStudioShortcuts.ts` の `handleStudioPriorityShortcutKeyDown` は `event.repeat` を遮断しないため、すでにスタジオ側 capture listener が登録済みでかつオーバーレイが開いている際の `event.repeat: true` な Escape は `useStudioShortcuts.ts` 経由で `invokeTopModalEscapeHandler()` を呼び得る。パネル側 `onKeyDown` およびパネル側 capture listener では `event.repeat` を必ず遮断し、`useStudioShortcuts.ts` 本体の改善は対象外として記録する。
  2. `worldGraphMapStore.ts` / `bibleVersionStore.ts` の内部 `writePersistedDocument` による `localStorage.setItem` 例外の握りつぶし、`worldGraphMapStore.ts` の `sameContext` が `episodeId` を比較しない点、および舞台地図 JSON 取込ループがピンごとに Undo 段を積む点はストア層仕様として対象外とする（一方、`BibleVersionPanel.tsx` 内部の `applyDocViaStorage` による専用 Undo / Redo / JSON 取込の保存失敗握りつぶしは本 PR で確実に解消する）。
  3. 舞台地図単体描画時に `syncContext` を呼ぶ責務は親（`WorldBibleWorkspace.tsx`）にある。テストでは親と同様に `worldGraphMapActions.syncContext` を呼んで検証する。

## 検証シナリオ

### シナリオ 1：レスポンシブ配置（1920 / 1280 / 390px）とダーク／ライト両テーマ視認性
1. 実 Chrome でデスクトップ（1920×1080 ダーク）、ノート（1280×720 ダーク・ライト）、スマートフォン（390×844 ダーク）の 4 条件で、**初期／一覧状態だけでなく展開状態**（舞台地図：書き出し共有欄展開・地点ピン選択・`role="alert"` / `role="status"` 表示・無効ボタン表示／版管理：新版作成フォーム・作品／話登録フォーム・版台帳共有欄・v1/v2 差分あり・承認済み固定バッジ・`role="alert"` / `role="status"` 表示・無効ボタン表示）を検証する。
2. すべての条件で以下を外部から観測できること。
   - 文書ルート・各パネル・上部操作バー・検索／絞り込みバー・比較カード・影響カード・反映バーのすべてで横はみ出し `0px`（`scrollWidth <= clientWidth`）。
   - 舞台地図画面（390px）：地図領域と右詳細欄が縦積み配置になり、`inspector.top >= canvasViewport.bottom`、かつ両方とも高さが潰れず可視高さ（各 `>= 180px`、または親領域内でスクロール到達可能）を確保し、詳細欄幅が画面幅相当を確保する。上部操作バーは折り返し可能でボタンが右端へはみ出さない。地図キャンバスのスクロール領域は CSS Flex 中央揃えによる左上見切れを起こさず、`m-auto` で 0,0 原点まで到達できる。
   - **舞台地図の空状態／絞り込み 0 件オーバーレイ**：`780×480` のスクロール中ボード内側ではなく、スクロール外枠ビューポート基準で描画し、390px 幅でも `overlayCard.left >= viewport.left && overlayCard.right <= viewport.right` を満たすこと。
   - 版管理画面（390px）：左一覧／版スタックと右本文が縦積み配置になり、`main.top >= sidebar.bottom`、かつ両方とも可視高さ（各 `>= 180px`）と右本文の全幅を確保して縦 1 文字崩れが解消されること。
   - コンソールエラーおよび未処理例外が `0` 件であること。
   - ライト表示で通常文字・見出し・差分（追加／削除／変更）・保護バッジ・`role="alert"`・`role="status"`・無効ボタンの計算色コントラストが WCAG AA 基準（通常文字 `>= 4.5:1`、UI／大文字 `>= 3.0:1`）を満たすことを実 Chrome で実測確認する。
3. 変更対象 2 画面ファイル（`WorldStageMapPanel.tsx` / `BibleVersionPanel.tsx`）の静的スタイル衛生において以下が存在しないこと。
   - 端数・微小フォントサイズ（`10px` 未満・`10.5px`・`11.5px` 等）
   - `brightness-*` 等の輝度依存ホバー（`enabled:hover:brightness-110` も含む全廃）
   - 固定色（`bg-black` / `bg-white` / `text-white` / `text-black`・ソース直書き hex・`rgba(...)`・Tailwind パレット色直書き）。※ `WORLD_MAP_PIN_COLOR_META` 由来のランタイム `style` 色（地点ピン凡例データ駆動）および装飾 SVG 輪郭線の `opacity` は許容する。
   - 半透明無効表現（`disabled:opacity-<100`）
4. すべての `disabled` 属性を持つボタン／チェックボックスが通常時から `border` を予約し、`disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]` の統一無効スタイルを持つこと（`BibleVersionPanel.tsx` は `disabled:opacity-100` を併記。`WorldStageMapPanel.tsx` は既存回帰テスト `world-stage-map-tools-824.test.ts:257` が `/disabled:opacity-\d+/` を禁止するためクラス表記を省き、CSS 既定の `opacity: 1` を維持する）。また両画面のネイティブ `<select>`（舞台地図の重複方針選択欄を含む）は `--select-bg` / `--select-fg` / `--select-border` トークンを使用すること。
5. **画像異常系の 1 回限りフォールバックと復帰**：
   - 舞台地図の**背景地図画像 `<img>`** の読込失敗（`error` イベント）時は、壊れた画像表示を残さず内蔵グリッドへ安全に復帰し、`role="alert"` で通知する（無限ループなし）。
   - 両画面の**見本サムネイル `<img>`** の読込失敗時は、`buildAssetThumbnailDataUri(asset)` へ 1 回限りで切り替え、さらにそれが空または失敗した場合もプレースホルダー表示へ落として無限ループしない。また失敗した素材 A から有効な素材 B へ切り替えた際にフォールバック状態が残留しないこと（`assetId` / `src` 連動リセット）。

### シナリオ 2：入力検証（空白・制御文字・5 MB UTF-8 境界・`maxLength` 非設定）と下書き保持
1. **舞台地図画面**の各入力欄を UI 層で検証し、不正値はストア更新へ流さず拒否し、`role="alert"`（単一フィードバック領域）と `aria-invalid="true"`・`aria-describedby` を付与し、入力欄の下書きは消さず保持すること（全入力欄で `maxLength` 属性非設定、無言切り詰め禁止）。
   - **地図タイトル**（必須）：空白のみ・単一行制御文字（改行・タブ含む `\u0000-\u001f`, `\u007f`）・100 文字超を拒否。空白へ消去した際も入力欄には空白下書きを残し、ストアの既存タイトルは勝手に `"舞台地図"` へ上書きしない。`onBlur` でも警告と下書きを維持する。
   - **ピン検索欄**（`type="text"` に統一し Chromium ネイティブ二重クリアを回避、任意）：空文字可。単一行制御文字・160 文字超を拒否し、文字があるときはクリアボタンを表示する。
   - **地理・移動メモ**（任意）：空文字可。単一行制御文字・200 文字超を拒否。1 文字ごとの Undo 履歴汚染とスペース消失を防ぐためローカル下書きで保持し、明示保存操作または Enter（非変換中・非長押し）、および `blur`（有効値かつ変更あり時のみ反映、不正時は警告と下書き保持）で確定する。
   - **共有 JSON 取込欄**（整形用の改行 `\n`/`\r` とタブ `\t` は許可）：空／空白・UTF-8 バイト長 `> 5 * 1024 * 1024`（**`5242880` バイトちょうどは境界として超過拒否せず通過させ、`5242881` バイトおよび UTF-16 `.length < 5242880` でも UTF-8 超過する日本語文字列は `JSON.parse` 前に拒否**）・破損 JSON・スキーマ／バージョン不一致を `role="alert"` で拒否する。さらに形式が正しくても**有効取込件数が 0 件（`pins: []`・全件無効・全件スキップ・全件未登録）**の場合は緑の成功扱いせず、`role="alert"` の警告で明示し既存ピンと下書きを保持する。
2. **版管理画面**の各入力欄を UI 層で検証し、不正値はストア更新や無言フォールバックへ流さず拒否し、`role="alert"` と `aria-invalid="true"`・`aria-describedby` を付与し、フォームを閉じず下書きを保持すること（全入力欄で `maxLength` 非設定）。
   - **資料・版検索欄**（`type="text"`、任意）：空文字可。単一行制御文字・160 文字超を拒否し、文字があるときはクリアボタンを表示する。
   - **新版作成フォーム**：
     - 変更理由（任意）：単一行制御文字・160 文字超を拒否。
     - 改訂後の名称（必須）：空白のみ・単一行制御文字・160 文字超を拒否（既存名称への無言フォールバック禁止）。
     - 区別メモ（任意）：単一行制御文字・120 文字超を拒否。
     - 要点（任意）：改行・タブ以外の制御文字・1000 文字超を拒否。
     - 守るべき決まり（任意）：改行・タブ以外の制御文字・全体 4000 文字超・1 行 400 文字超を拒否。
     - 詳細説明（任意）：改行・タブ以外の制御文字・4000 文字超を拒否。
   - **作品・話登録フォーム**：
     - 対象名（必須）：空白のみ・単一行制御文字・100 文字超を拒否（無言 `return` を解消）。
     - 採用理由（任意）：単一行制御文字・160 文字超を拒否。
     - 初期採用版（必須）：版が存在しない／不一致の場合は `role="alert"` で拒否。
   - **反映理由メモ**（任意）：単一行制御文字・160 文字超を拒否し、不正時は反映を実行せず下書きを保持する。
   - **版台帳共有／JSON 取込欄**（整形用の改行 `\n`/`\r` とタブ `\t` は許可）：空／空白・UTF-8 バイト長 `> 5 * 1024 * 1024`（`5242880` バイト通過、`5242881` バイトおよび日本語マルチバイト超過を `JSON.parse` 前に拒否）・破損 JSON・形式不一致・**有効取込件数 0 件（版・採用追加・更新がいずれも 0 件）**を `role="alert"` で拒否し、既存版と下書きを保持する。
3. 不正入力を訂正した際または正常操作が成功した際は、該当欄の `aria-invalid` と以前のエラー表示を解除すること。

### シナリオ 3：日本語変換（IME）・キー長押し・`window` capture phase Escape LIFO
1. 両画面の検索欄および入力欄において、日本語変換中（`isComposing: true` または `keyCode === 229`）やキー長押し（`event.repeat: true`）の Enter / Escape では確定・クリア・オーバーレイ閉じが誤発火しないこと（パネル側 capture listener と `onKeyDown` の両方で保護。ただしスコープ外 `useStudioShortcuts.ts` の `event.repeat` 非遮断は上記境界のとおり記録）。
2. **`window` capture phase 経由での検索クリア優先 Escape 境界**：
   - オーバーレイを開いた**後**に検索欄へフォーカスし直した場合でも、検索語が入っている状態で非変換中・非長押しの Escape を押すと、**検索語クリアのみ**実行してオーバーレイは開いたまま維持すること。
   - 検索語が入っていても**検索欄にフォーカスがない**場合は、検索語は消さず、最も新しく開いたオーバーレイ 1 枚のみを LIFO 順で閉じること。
   - 通常入力欄（地図タイトル・地理移動メモ・新版作成下書き・範囲登録下書き等）にフォーカスしてオーバーレイが開いている状態で Escape を押した場合は、最も新しく開いたオーバーレイ 1 枚のみを LIFO 順で閉じること。
3. 複数オーバーレイ同時オープン時：
   - 舞台地図画面：書き出し共有欄（`exchangeOpen`）と配置モード（`placingLocationId`）を LIFO 順で 1 枚ずつ閉じること。
   - 版管理画面：新版作成欄（`composerOpen`）・作品／話登録欄（`addScopeOpen`）・版台帳共有欄（`shareOpen`）を LIFO 順で 1 枚ずつ閉じること。
4. オーバーレイをすべて閉じた後（検索語あり・フォーカスあり／なし両方）、対象項目切替後、対象が 0 件（空画面）になった直後、作品文脈切替後、およびアンマウント後に `hasActiveModalEscapeHandler()` が `false` になり、スタジオ全体のショートカットを封鎖しないこと。オーバーレイが全閉じ状態で検索欄にフォーカスがあり検索語があるときの Escape は `onKeyDown` で検索語クリアを行うこと。
5. `window` の `blur` イベントが発生しても、入力中の下書き（地図タイトル・地理移動メモ・検索語・新版作成下書き・範囲登録下書き・共有テキスト・反映理由）が勝手に消去されないこと。

### シナリオ 4：文脈／項目／ピン切替・非同期世代遮断・連続操作排他・保存失敗保護
1. 両画面とも `projectId` / `seriesId` / `episodeId` に加え、`sharedScopeId` の `undefined`・`null`・文字列（空文字含む）を厳密に区別する `contextKey` を用いること。
2. **舞台地図画面**：
   - 作品文脈が切り替わった際、進行中の `FileReader` を `abort()` し、世代トークンを進め、複製中ロックと一時タイマーを即解除し、配置モード・ドラッグ状態・通知・不正下書きを清掃し、地図タイトル下書きを新文脈の値へ同期すること。
   - **ピン切替（`selectedPinId` A→B）**時は「地理・移動メモ」の下書きと入力エラーを清掃して新ピンの値へ同期すること。また Undo / Redo / JSON 取込等でストアの `mapTitle` / `regionNote` が外部更新された際はローカル下書きを再同期すること。
   - **背景地図画像読込（`FileReader`）**は**最新優先方針**：待機中の再アップロード時は旧 `FileReader` を `abort()` し世代トークンを進めて新しい読込を開始する。画像以外の種別・`> 5 * 1024 * 1024` バイト・`reader.onerror`・**現行世代の予期せぬ `reader.onabort`**・非文字列／空／非 `data:image/` 結果・同期例外のすべてで無言失敗せず `role="alert"` を表示する。**自前 `abort()` 後の旧世代 `onabort` および再アップロード／切替／アンマウント／A→B→A 復帰後の旧 `onload` / `onerror` / `onabort`** は無言遮断し、新文脈の地図画像や通知を絶対に汚染しないこと。
   - **クリップボード複製**：`navigator.clipboard` が未定義、または `typeof navigator.clipboard.writeText !== "function"`、または `writeText` が reject した場合は `"複製しました"` と偽成功させず `role="alert"` を表示する。待機中は排他ロックで多重起動を抑止し、切替／アンマウント／A→B→A 後の遅延 resolve / reject は世代トークンで遮断し、一時表示タイマーは再複製・切替・アンマウント時に `clearTimeout` で解放すること。
   - ドラッグ中（`draggingPinId`）の `pointercancel` イベントでドラッグ状態が確実に解除されること。
3. **版管理画面**：
   - 作品文脈または `activeEntry.entryId` が外部プロップ変更で切り替わった際、`compareFromId` / `compareToId` / `selectionOverrides` / `expandedHistoryIds` / `composerOpen` / `addScopeOpen` / `applyReason` / `shareText`（前項目の共有 JSON を別項目へ誤取込する事故を防止）/ 通知 / 下書きエラーを清掃し、文脈切替時は `shareOpen` と専用 Undo/Redo スタックも初期化すること。
   - **`recordUndoBefore` / `selfMutationRef` の厳密順序**：`registerAdoption`・`applyRevisionToSelected`・`rollbackScope`・`deleteRevision`・`setScopePinned`・`handleImportPack` では**成否確認・実変更確認後**（`handleImportPack` では `localStorage.setItem` 保存成功後）にのみ Undo スタックへ前ドキュメントを積み `selfMutationRef` を更新し、失敗・無変更時は偽 Undo 段を作らず `selfMutationRef` も残留させないこと。
   - **`applyDocViaStorage` の保存失敗保護**：専用 Undo / Redo / JSON 取込で `localStorage.setItem` が例外を投げた場合は、無言で `reloadFromStorage()` を呼んで成功表示（偽成功）せず、Undo スタックと既存ドキュメントを破壊せずに `role="alert"` で保存失敗を通知すること。また `handleImportPack` で `setToolFeedback({ tone: "ok" })` を保存成功前に呼ばないこと。
4. **同一 tick 連続クリック防止**：
   - 複製・画像読込に加え、新版作成・範囲登録・選択反映・巻き戻し・JSON 取込の同一 tick 連続クリックで二重版作成・二重登録・二重 Undo 積みが発生しないよう同期 ref 排他で保護すること。

### シナリオ 5：通知排他・無言失敗ゼロ・重複 React key ゼロ
1. **通知排他（`role="alert"` / `role="status"`）と優先順位**：
   - 舞台地図画面：書き出し共有欄の開閉にかかわらず可視の単一フィードバック領域をパネル上部に配置し、`data-testid="world-map-exchange-feedback"` 互換を維持しつつエラー時は `role="alert"` のみ、成功時は `role="status"` のみを表示すること（両方同時描画しない）。
   - 版管理画面：パネル内通知（`toolFeedback`）とストア通知（`versionState.lastAlert`）の**どちらの発生源であっても**、エラー／警告が存在するときは `role="alert"` のみを優先表示し `role="status"`（および `<output>`）を非描画にすること。特に破損 JSON・5 MB 超過・0 件取込・保存失敗・削除保護拒否時は必ず `role="alert"` を表示すること。
2. **無言失敗ゼロ**：
   - 両画面ともパネルから呼び出すストア操作が例外または `null` 失敗を返した際、握りつぶさず `role="alert"` で明示通知すること（ストア内部 `writePersistedDocument` の例外捕捉はスコープ外残存リスクとして区別）。
3. **重複 React key ゼロ**：
   - 同一文言の「守るべき決まり」、同一 `assetId` を含む `linkedSamples`、さらに破損データ由来の重複 `cut.castMembers` / `relatedCuts` / `relatedScenes` / `changeSummaryItems` / `adoptionHistory` でも、両画面の描画で React duplicate key 警告が `0` 件であること。
4. **偽グリーン防止（テスト共通検査）**：
   - `src/scenarios/bible-map-ver-qa-1149.test.ts` では `afterEach` で全テスト共通の `console.error` / `console.warn` 監視（React `act` 警告・duplicate key 警告・予期せぬエラー 0 件）、`hasActiveModalEscapeHandler() === false`、DOM クリーンアップを強制する。

## 観測可能な完了条件
- **実 DOM シナリオテスト（`src/scenarios/bible-map-ver-qa-1149.test.ts`）**：React 19 `createRoot` + `act` による実 DOM 操作でシナリオ 1（静的スタイル／トークン検査）〜シナリオ 5 を網羅し、全件 PASS・警告 0 件であること。
- **既存回帰テスト**：`world-stage-map-tools-824`、`world-graph-map-511`、`bible-version-tools-940`、`bible-versions-509`、`world-bible-core-qa-1104`、`world-bible-507` を含む関連 bible テスト全件が退行せず PASS すること。
- **実 Chrome 検証（1920 ダーク / 1280 ダーク・ライト / 390 ダーク）**：両画面・全 4 条件（初期状態および展開・アラート状態）で横はみ出し `0px`、390px 縦積み配置（可視高さ確保・オーバーレイ非見切れ・縦 1 文字崩れなし）、ライト表示での WCAG AA コントラスト実測値（通常文字 `>= 4.5:1` / UI `>= 3.0:1`）、コンソールエラー `0` 件を確認し、変更後の赤枠・吹き出し付き実画面を PR 本文へ添付すること。
- **静的／ビルド検査**：対象 3 ファイルの Biome check、`pnpm typecheck`、`python3 scripts/arch-check.py`、`pnpm build` が全 PASS すること（Zero-Rust のため `cargo` は実行しない）。
