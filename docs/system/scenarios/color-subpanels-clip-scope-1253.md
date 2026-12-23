# 利用者シナリオ: 動画タイムラインでクリップを切り替えたときの色調補助調整 7 画面の状態分離と保存キー衝突解消（Issue #1253）

本書は Issue #1253 の利用者体験・境界条件・外部観測結果を定義し、自動化シナリオテストおよび実装前後の独立レビューの正本とする。

> 先行対応の #1221（PR #1249）では、色相・彩度・輝度カーブ画面（`ColorCurvesPanel`）のクリップ切替分離を完了させた。一方、同じ `ColorWheelsPanel` 配下の補助調整 7 画面（色合わせ・比較、3D LUT、部分色補正ウィンドウ、特定色キー色補正、フィルムルック・ハレーション、カラーノードグラフ、PowerGrades ギャラリー）では、受け口 props の未配線・一部下書きや通知の非スコープ残留・非同期処理（`FileReader` / `clipboard.writeText` / `createImageBitmap`）の切替後漏洩が残っていた。さらに `colorCurvesStore` の保存キーは `::` 区切りで識別子衝突リスクが残っていた。本変更はこれらを一貫して解消する。

---

## 登場人物と目的

- **カラーリスト**: 動画タイムラインで複数のクリップ（およびプロジェクト、所属トラック、クリップ未選択状態）を行き来しながら、色合わせ・比較、3D LUT、部分色補正ウィンドウ、特定色キー色補正、フィルムルック・ハレーション、カラーノードグラフ、PowerGrades ギャラリーを調整する利用者。
- **目的**: クリップ A で控えた比較用の案 A・案 B、入力途中の下書き・検索語・絞り込み・共有ドロワー開閉と JSON 下書き・重複時ポリシー、一時通知・エラー表示、進行中の非同期ファイル読取／基準画像読込／クリップボード複製／段階適用キュー、ドラッグ操作由来の履歴基準、フォーカス／ドロワー由来の `Escape` 登録が、切り替え先のクリップ B（または未選択状態）へ一切持ち越されないこと。かつ `::` を含む識別子（`projectId` / `clipId`）でもカーブ保存キーが衝突せず、各クリップの設定と履歴が完全に分離されること。

---

## 変更範囲・ボーイスカウト整理結論・意図的仕様

- **ボーイスカウト整理結論**: 局所対応（構造整理の先行別 Issue 切り出しは不要）。
- **根拠**:
  - `ColorWheelsPanel` から補助調整 7 画面への既存スコープ識別子（`currentScopeKey`）の配線と、各パネル内部のスコープ切替リセット・非同期処理キャンセル（`AbortController` + 世代番号照合）・レース窓対策、および `colorCurvesStore.buildColorCurvesKey` の単射エンコード化に閉じる。
  - 各パネルのファイル分割や共通フック抽出などの大きな構造整理は振る舞い変更（不具合修正）と混ぜず、本丸の完了後に別課題として判断する。
  - Rust バックエンド・IPC 契約・並行作業中の他機能領域（Photo / Scene3D / Cel / Presets / Scopes / LayersPanel / MediaPool / TopBar / Fairlight / Subtitle / Storyboard）には一切触れない。
- **意図的に維持する挙動（誤貼付対象外）**:
  - 各パネルの明示的な「コピー」「貼付」機能（共有クリップボード）は、別クリップへ設定を複製するための意図的なクリップ間共有操作として維持する。
  - `PowerGradesGalleryPanel` のお気に入り（`favoriteIds`）・A/B ギャラリー全体スロット（`abState`）は、全クリップ横断のギャラリー設定として永続化される既存仕様を維持する。
  - 各ストア（`colorCurvesStore` / `colorNodeGraphStore` / `filmLookStore` / `clipLutStore` / `clipColorMatchStore` / `proEditsStore`）が保持する確定済みクリップ設定と、親ストア管理の Undo/Redo 履歴は維持する。
- **互換性維持（`colorCurvesStore` キー形式）**:
  - 既存テストと既存のクリーンな永続データ互換のため、コロン `:` を含まず、かつ `projectId` が `"v2"` ではない組み合わせは従来どおり `${cleanProject}::${cleanClip}` 形式を返す。
  - `projectId` または `clipId` のいずれかに `:` を含む場合、または `projectId === "v2"` の場合は、`v2::${JSON.stringify([cleanProject, cleanClip])}` 形式へ単射エンコードする。
  - これにより、すべての JS 文字列ペア `(cleanProject, cleanClip)` に対して衝突ゼロを数学的に保証しつつ、既存 `davinci-color-curves-399.test.ts` および `curves-clip-scope-1221.test.ts` の完全非退行を保つ。
  - 復元時（`readPersistedColorCurves`）は、`v2::` プレフィックス付きキーを個別 `try/catch` で検証し、長さ 2 の文字列配列かつ正規化再構築結果と完全一致するキーのみ復元する（破損キーは他の正常キー復元を妨げずに無視する）。既存の曖昧な v1 キー（例: `"p::t::c"`）は推測変換せずそのまま保持し、新規書込は常に `v2::` 形式で分離する。

---

## シナリオ 1: `ColorWheelsPanel` 経由の補助調整 7 画面への一括スコープ配線

1. `ColorWheelsPanel` は既に算出している衝突耐性スコープ識別子 `currentScopeKey = JSON.stringify([projectScopeId, selectedClipTrackId, selectedClipId])` を、補助調整 7 画面すべてへ渡す。
   - `ColorMatchWipePanel`: `scopeKey={currentScopeKey}`
   - `LutBrowserPanel`: `scopeKey={currentScopeKey}`
   - `PowerWindowPanel`: `clipScopeKey={currentScopeKey}`
   - `HslQualifierPanel`: `clipScopeKey={currentScopeKey}`
   - `FilmLookPanel`: `clipScopeKey={currentScopeKey}`
   - `ColorNodeGraphPanel`: `clipScopeKey={currentScopeKey}`
   - `PowerGradesGalleryPanel`: `clipScopeKey={currentScopeKey}`
2. **期待結果**:
   - クリップ A → クリップ B、クリップ A → 未選択 → クリップ A、同一 `clip.id` でのプロジェクト切替、同一 `clip.id` の別トラック移動、および `::` を含む識別子切替のすべてで、7 画面の一時 UI 状態が別スコープとして初期化される。
   - 同一スコープ（同じプロジェクト・同じトラック・同じクリップ）で外部プロパティだけが更新された場合は、既存の編集中保護契約を維持する。

---

## シナリオ 2: 補助調整 7 画面における A/B 控え・下書き・検索・絞り込み・共有ドロワー・一時通知の完全分離

クリップ A で各パネルを展開し、それぞれの一時状態を入力・保存した状態で、クリップ B（同一デフォルト設定を含む）へ切り替える。

1. **`ColorMatchWipePanel`（色合わせ・比較）**:
   - A/B 控え・専用 Undo/Redo・スポイト待機・アップロードエラー・ワイプドラッグ・ホワイトポイント下書きとエラー・プリセット名／メモ／検索／お気に入り絞り込み・共有ドロワー・JSON 下書き・重複時ポリシー（`duplicatePolicy` → `"skip"`）・`feedback` を初期化し、`Escape` 登録を解除する。
   - フォーカス中の入力欄が切替後の `blur` で別クリップへ誤コミットされないこと。
2. **`LutBrowserPanel`（3D LUT）**:
   - A/B 控え・カテゴリ絞り込み（`categoryFilter` → `"all"`）・検索語（`searchQuery` → `""`）・並び順（`sortBy` → `"default"`）・お気に入り絞り込み（`onlyFavorites` → `false`）・リネームモード／下書き・メモ下書き・コレクションドロワー開閉／タブ（`"export"`）／重複時ポリシー（`"skip"`）／JSON 下書き・`copiedCollection`・エラー／通知・`fileBusy` / `copyBusy`・`Escape` 登録を初期化する。
   - 切替前のリネーム／メモ入力にフォーカスが残っていても、切替後の `blur` で別クリップの LUT タイトル・メモへ誤確定されないこと。
3. **`PowerWindowPanel`（部分色補正ウィンドウ）**:
   - A/B 控え・専用 Undo/Redo・ドラッグ基準（`gestureBaseRef`）・プリセット名／メモ／検索語／お気に入り絞り込み・共有ドロワー開閉／JSON 下書き／重複時ポリシー（`"skip"`）・`feedback` を初期化する。
4. **`HslQualifierPanel`（特定色キー色補正）**:
   - A/B 控え・専用 Undo/Redo・`lastCoalesceRef`・プリセット名／メモ／お気に入り下書き（`favDraft`）／検索語／お気に入り絞り込み・共有ドロワー開閉（`defaultExchangeOpen` へ復帰）／書出 JSON／取込 JSON／重複時ポリシー（`"skip"`）・`feedback` / `exchangeFeedback` を初期化する。
5. **`FilmLookPanel`（フィルムルック・ハレーション）**:
   - A/B 控え・専用 Undo/Redo・ドラッグ基準（`gestureBaseRef`）・レシピ名／メモ／検索語／お気に入り絞り込み・共有ドロワー開閉／JSON 下書き／重複時ポリシー（`"skip"`）・`feedback` を初期化する。
6. **`ColorNodeGraphPanel`（カラーノードグラフ）**:
   - `pendingApplyRef` の段階適用キューを即時破棄し、クリップ A からのノード構成適用がクリップ B に対して継続実行されないこと。
   - プリセット名／メモ／検索語／お気に入り絞り込み・共有ドロワー開閉（`defaultShareOpen` へ復帰）／JSON 下書き／重複時ポリシー（`"skip"`）・`feedback` を初期化する。
7. **`PowerGradesGalleryPanel`（PowerGrades ギャラリー）**:
   - スチル名下書き・カテゴリ選択（`"custom"`）・カテゴリ絞り込み（`initialCategory` へ復帰）・検索語・共有ドロワー開閉・書出形式（`"markdown"`）・取込重複ポリシー（`"skip"`）・取込 JSON 下書き・`localFeedback` / `localError` を初期化する。
   - 意図されたグローバル保存（`favoriteIds`・`abState`）は維持する。

---

## シナリオ 3: 非同期処理（`FileReader` / 基準画像読込 / クリップボード複製 / スライダードラッグ）のレース窓遮断

1. **進行中 `FileReader` の `abort()` と遅着無視**:
   - `LutBrowserPanel`（`.cube` およびコレクション JSON 読込）、`ColorNodeGraphPanel`（JSON ファイル読込）、`PowerGradesGalleryPanel`（JSON ファイル読込）で、`FileReader` を用いたファイル読取が保留中のままクリップ A → クリップ B へ切り替えた（またはアンマウント／無効化された）場合、`AbortController` 経由で `reader.abort()` が呼ばれ、切替後に遅着 `onload` / `onerror` / `onabort` / `resolve` / `reject` が走ってもクリップ B の状態・入力欄・通知・`onChange` へ一切反映されないこと。
2. **基準画像読込の遅着無視（`ColorMatchWipePanel`）**:
   - クリップ A で `createImageBitmap` による基準画像読込が保留中のままクリップ B へ切り替えた（`useEffect` 実行前のレース窓を含む）場合、切替後に完了・失敗してもクリップ B の参照画像や `uploadError` へ反映されないこと。
3. **非同期 `clipboard.writeText` の遅着無視**:
   - `ColorMatchWipePanel`・`LutBrowserPanel`・`HslQualifierPanel`・`ColorNodeGraphPanel`・`PowerGradesGalleryPanel` で、`clipboard.writeText` が保留中のままクリップ A → クリップ B（または A → B → A）へ切り替えたあと resolve / reject されても、世代番号（`scopeEpochRef` 等）不一致により切替先クリップの通知欄へ成功・失敗メッセージが漏洩しないこと。
4. **スライダードラッグ終了時のスコープ照合**:
   - `PowerWindowPanel` および `FilmLookPanel` でクリップ A のスライダードラッグ開始後にクリップ B へ切り替えて `pointerup` / `pointercancel` が発火しても、`gestureScopeRef` 不一致によりクリップ A の基準設定がクリップ B の Undo 履歴へ積まれないこと。

---

## シナリオ 4: `colorCurvesStore` の `::` キー衝突解消と後方互換

1. `projectId = "p::t"`, `clipId = "c"` と `projectId = "p"`, `clipId = "t::c"` のように `::` を含む組み合わせでカーブを別々に保存・変更・Undo/Redo・削除する。
2. `projectId = "a:"`, `clipId = "b"` と `projectId = "a"`, `clipId = ":b"` のように単一 `:` を含む組み合わせも検証する。
3. `projectId = "v2"`, `clipId = '["p","c"]'` と `projectId = "p"`, `clipId = "c"` のように接頭辞と紛らわしい組み合わせも検証する。
4. **期待結果**:
   - すべての組み合わせで `buildColorCurvesKey` が互いに異なるキーを生成し、設定・Undo/Redo 履歴・`resetClipColorCurves`・永続化後の `hydrateFromStorage()` が完全に分離される。
   - コロンを含まず `projectId !== "v2"` である既存互換ケース（例: `("proj-A", "clip-9")`）では従来どおり `"proj-A::clip-9"` を返し、既存 `localStorage` 互換と `davinci-color-curves-399.test.ts` の契約を完全に維持する。
   - 破損した `v2::` キーが永続データに混入していても、他の正常な保存エントリの復元を妨げずに無視する。

---

## シナリオ 5: モーダル／フォーカス由来 `Escape` 解除・通知表示の安全性

1. クリップ A で `ColorMatchWipePanel` の共有ドロワー／スポイト待機、または `LutBrowserPanel` のリネーム／メモ／検索フォーカスによる `Escape` ハンドラーが登録された状態からクリップ B へ切り替える。
2. **期待結果**:
   - 切替後は孤立 `Escape` ハンドラーが残らず、`hasActiveModalEscapeHandler() === false` かつ `invokeTopModalEscapeHandler() === false` となる。
   - 新規に追加する UI やスタイルはテーマ CSS 変数に準拠し、直色・`rgba(`・`10px` 未満の文字サイズ・`disabled:opacity-*` を持ち込まない。
   - 新たな重複 `role="alert"` 要素を追加せず、既存通知契約を維持する。

---

## 外部からの観測条件（クローズ確認）

- **React 19 実マウント検証（`<StrictMode>` 下）**: ゼロ依存 `MiniDoc` / `MiniElement` ハーネス＋本物の React 19 `createRoot` + `<StrictMode>` で、`ColorWheelsPanel` 経由の補助調整 7 画面すべてに対して、クリップ A → B → A、未選択遷移、プロジェクト／トラック切替、A/B 控え・下書き・検索・絞り込み・共有ドロワー・一時通知リセット、`FileReader.abort()` と遅着無視、`clipboard.writeText` 遅着非漏洩、`pendingApplyRef` 破棄、`blur` 非誤コミット、スライダー `pointerup` 非誤履歴化、`Escape` クリーン解除、および `colorCurvesStore` の `::` / `:` / `v2` 衝突解消と復元耐性を検証し、`curves-clip-scope-1221.test.ts` を含む既存カラー関連テスト一式が全通過すること。
- **静的検査・ビルド**: `npx tsc --noEmit` 0 errors、`npx biome check` 0 errors / 0 warnings、`python3 scripts/arch-check.py` PASSED、`npm run build` 成功。
- **実 Chrome 3 サイズ画面確認**: 大画面デスクトップ（1920x1080）・ノートPC（1280x800）・スマートフォン（390x844）のダーク配色 3 サイズおよびノートPC（1280x800）ライト配色で、実際に 2 つ以上のクリップを切り替えたとき控え・下書き・通知が切り替え先へ持ち越されないこと、`docOverflow: false`、`smallHtmlFontsCount: 0` を確認し、変更前後計 6 枚の赤枠・吹き出し付き実画面画像を PR 本文に添付する。
