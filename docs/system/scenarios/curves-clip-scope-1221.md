# 利用者シナリオ: 動画タイムラインでクリップを切り替えたときの色相・彩度・輝度カーブ画面の状態分離（Issue #1221）

本書は Issue #1221 の利用者体験・境界条件・外部観測結果を定義し、自動化シナリオテストおよび実装前後の独立レビューの正本とする。

> 既存の契約（`wheels-curves-qa-1217.md` のシナリオ 6-2「`clipScopeKey` 切替時の全初期化」）は、カーブパネル側の受け口契約を定義済みだったが、呼び出し元の `ColorWheelsPanel` が `clipScopeKey` を配線していなかったため、実アプリではクリップ切替時に状態が持ち越されていた。本変更は呼び出し側の接続、識別子の衝突防止、およびレビューで判明した切替境界のレース窓（ドラッグ・`latest*Ref` 同期・`blur` 誤コミット・非同期複製通知）の解消を完結させる。

---

## 登場人物と目的

- **カラーリスト**: 動画タイムラインで複数のクリップ（およびプロジェクト、クリップ未選択状態）を行き来しながら、色相・彩度・輝度カーブを調整する利用者。
- **目的**: クリップ A で控えた比較用の案 A・案 B、入力途中の数値・ルック名・用途メモ・検索条件、共有入出力ドロワーの開閉と JSON 下書き、一時通知・エラー表示、進行中ドラッグ、専用の取り消し／やり直し履歴が、切り替え先のクリップ B へ持ち越されないこと。かつクリップ A 固有の確定済みカーブ設定と同一セッション内のストア管理取り消し履歴は、クリップ B の編集と混線せず保たれること。

---

## 変更範囲・ボーイスカウト整理結論・意図的仕様

- **ボーイスカウト整理結論**: 局所対応（構造整理の先行別 Issue 切り出しは不要）。
- **根拠**: `ColorWheelsPanel` → `ColorCurvesPanel` の呼び出し境界配線と、`ColorCurvesPanel` 内の `clipScopeKey` 切替レース窓の最小補正に閉じる。`ColorWheelsPanel` 内の他子パネル（`ColorMatchWipePanel`・`LutBrowserPanel`・`PowerWindowPanel`・`HslQualifierPanel`・`FilmLookPanel` は受け口 props 未配線、`ColorNodeGraphPanel` は受け口未実装、`PowerGradesGalleryPanel` は一部下書き・通知が非スコープ）にも同種の改善余地を確認したが、本丸の目的と独立した範囲外改修のため、本 PR へは含めず別課題として切り出す。
- **意図的に維持する挙動（誤貼付対象外）**:
  - パネル内の明示的な「コピー」「貼付」（`colorCurvesPresetActions.copySpec` / `pasteSpec`）は、カラーリストが別クリップへ色味を複製するための意図的なクリップ間共有クリップボードとして維持する。本 Issue が対象とする誤貼付・持ち越しは、案 A・案 B の控え、各種下書き、共有ドロワー、一時通知、進行中ドラッグ、専用履歴の残留である。
  - 4 系統タブ選択状態（`activeKind`）は、複数クリップを同じ系統（例: `hue_vs_sat`）で連続調整する作業性を保つため、クリップ切替時は維持する。
- **対象外・残存リスク**:
  - Rust バックエンド・IPC 契約（`src/generated/bindings.ts`）。
  - `colorCurvesStore.ts` の保存キー形式（`${cleanProject}::${cleanClip}`、`trackId` なし）は既存 `localStorage` 互換のため本 PR では変更しない。そのため以下を残存リスクとして明記する（別課題でキー形式移行を扱う）。
    - `project.id = "p::t"` + `clip.id = "c"` と `project.id = "p"` + `clip.id = "t::c"` のように区切り文字 `::` を含む識別子の組み合わせでは、`ColorCurvesPanel` の UI 一時状態と `ColorWheelsPanel` の通知（`currentScopeKey`）は `JSON.stringify` 形式により分離される一方、`colorCurvesStore` 上の保存カーブ設定と `historyByKey` は同一キー `"p::t::c"` として衝突する。したがって UI 初期化の成功をもってストア層の `::` 衝突解消と誤認してはならない。
    - 同一 `clip.id` が別トラックへ移動した場合、`clipScopeKey`（`trackId` 含む）の変化により UI の一時状態（A/B 控え・下書き等）は初期化されるが、`colorCurvesStore` 上の確定済みカーブ設定と同一セッション内の Undo/Redo 履歴は `clip.id` 単位の既存互換により維持される。

---

## シナリオ 1: 同一調整状態（デフォルト同士・同一プリセット同士）のクリップ切替での A/B 控え分離

1. カラーリストがクリップ A を選び、カーブプリセットを適用して「案A保存」を押し、比較用の別状態（プリセットまたは全リセットでデフォルトへ戻した状態）を「案B保存」または現在状態として保持する。
2. クリップ A と同じカーブ設定を持つクリップ B（例: 両方デフォルト状態、または両方同じプリセット）へ切り替える。
3. **期待結果**:
   - 外部仕様の比較だけでは発火しない同一設定切替であっても、クリップ B へ切り替わった瞬間に案 A・案 B の控えは破棄される。
   - クリップ B の `A/B` 切替ボタンは無効（「A/B（未保存）」）になり、差分バッジは消え、「案A保存」「案B保存」の「・済」表示および `aria-pressed` が解除され、クリップ A の控えを誤ってクリップ B へ適用できない。
   - クリップ A での操作に対する一時通知（例: 「現在のカーブを案Aに控えました。」）はクリップ B に残らない。

---

## シナリオ 2: 下書き・エラー・検索条件・共有ドロワー・`blur` 誤コミット・非同期通知・孤立 `Escape` 登録の完全初期化

1. クリップ A で以下を入力・展開した状態にする。
   - カーブ点を選択し、精密数値入力欄（位置または値）に途中文字列・不正値（`aria-invalid="true"`）**または有効な未確定下書き**を入力しフォーカス中。
   - 自作ルック名・用途メモ・お気に入り登録チェック（`favDraft`）・検索語（またはエラー状態）を入力。
   - 共有・入出力ドロワーを開き、書出 JSON（`exportJsonText`）・取込 JSON（`importJsonText`）・重複時ポリシー・`exchangeFeedback` を保持。
2. クリップ B へ切り替える（`defaultExchangeOpen={false}` 前提。`ColorWheelsPanel` 経由の既定値）。
3. **期待結果**:
   - 精密数値入力の下書き・エラー、選択点、ルック名・用途メモ・`favDraft`・検索語・お気に入り絞り込み、共有ドロワーの開閉状態（既定の閉状態へ復帰）、書出／取込 JSON 下書き・エラー、重複時ポリシー（`skip` へ復帰）、`feedback`・`exchangeFeedback` がすべて初期化される。
   - 内部の `latest*Ref`（`latestLocalPastRef` / `latestLocalFutureRef` / `latestSlotARef` / `latestSlotBRef` / `latestActiveSlotRef` / `latestSelectedIdxRef` / `latestNameDraftRef` / `latestNoteDraftRef` / `latestAppliedSearchRef` / `latestExportJsonRef` / `latestImportJsonRef`）も切替時に同期リセットされる。
   - 有効な `ptX`/`ptY` 下書きをフォーカス中にクリップ B へ切り替えて `blur` が走っても、クリップ A の下書き値がクリップ B の `onChange` へ誤コミットされない。
   - クリップ A で実行した非同期「クリップボード複製（`clipboard.writeText`）」が保留中のままクリップ B へ切り替えたあとで resolve / reject されても、クリップ B の `exchangeFeedback` に成功・失敗通知が出ない。
   - クリップ A で登録されていたフォーカス／ドロワー由来の `Escape` ハンドラーが残留せず、切替後は `hasActiveModalEscapeHandler() === false`（かつ `invokeTopModalEscapeHandler() === false`）となる。

---

## シナリオ 3: 取り消し／やり直し履歴の分離とクリップ A への復帰挙動

1. **実配線経路（`ColorWheelsPanel` 経由・親ストア管理の履歴）**:
   - クリップ A でプリセットや点編集を行い、クリップ A の Undo が有効な状態にする。
   - クリップ B へ切り替えると、クリップ B のカーブ設定は初期状態（または B 自身の設定）であり、Undo/Redo ボタンは無効となる。
   - クリップ B で別の編集・Undo を行っても、クリップ A の設定・履歴へ影響しない。
   - クリップ A へ戻すと、案 A・案 B・下書き・共有ドロワーなど一時状態は初期化されたまま、一方でクリップ A 自身の確定済みカーブ設定および**同一セッション内メモリ上の `colorCurvesStore.historyByKey`** に保持されたクリップ A 固有の Undo/Redo 履歴は維持されている（注: 永続ストレージに保存されるのは `specsByKey` のみで、`historyByKey` はリロードを跨がない既存仕様）。
2. **単体経路（`onUndo` / `onRedo` 未指定のフォールバック専用履歴）**:
   - `ColorCurvesPanel` が専用履歴を持つ構成でクリップ A の編集履歴（`localPast` / `localFuture`）を積んだあと `clipScopeKey` を B へ切り替えると、Undo/Redo が無効化され、B での誤復帰が起きない。
   - さらに B → A へ戻した際も、単体フォールバック履歴は一時 UI 状態のため空のまま初期化された状態を維持する。

---

## シナリオ 4: スコープ識別子の正規化・衝突耐性・プロジェクト切替・未選択遷移

1. 呼び出し元（`ColorWheelsPanel`）は、`colorCurvesStore.buildColorCurvesKey` と同じ正規化規則で次の 3 要素を `JSON.stringify([projectScopeId, selectedClipTrackId, selectedClipId])` 形式に結合し、`currentScopeKey` および `ColorCurvesPanel` の `clipScopeKey` として渡す。
   - `projectScopeId`: `typeof studio.project?.id === "string" && studio.project.id.trim().length > 0 ? studio.project.id.trim() : "default"`（`null`・`undefined`・空文字・空白のみを統一的に `"default"` 化）。
   - `selectedClipTrackId`: `studio.timeline?.tracks` の中で `t.clips.some((c) => c.id === selectedClip.id)` を満たすオーナートラックの ID のみ（未選択・未所属時は `""`、`activeTargetTrack` のフォールバックは流用しない）。
   - `selectedClipId`: `selectedClip.id`（未選択時は `""`）。
2. **期待結果**:
   - `project.id = "p::t"` + `clip.id = "c"` と `project.id = "p"` + `clip.id = "t::c"` のように区切り文字を含む識別子でも、`ColorCurvesPanel` の UI 一時状態と `ColorWheelsPanel` の通知（`statusNote` / `panelError`）は衝突せず別スコープとして初期化される（`colorCurvesStore` 層の `::` 衝突は上記「残存リスク」として別課題管理）。
   - クリップ A → 未選択（`selectedClip = null`）→ クリップ A の遷移でも必ず初期化が発火する。
   - 同一の `clip.id` でも `project.id` が切り替わった場合、または所属トラック ID が変わった場合に UI 一時状態は別スコープとして初期化される（ストア層は `clip.id` 単位の既存互換動作）。
   - 同一スコープ（同じプロジェクト・同じトラック・同じクリップ）のまま外部からカーブ設定だけ更新された場合は、既存の編集中下書き保護契約が維持される。

---

## シナリオ 5: ドラッグ中のクリップ切替での誤コミット防止（レース窓対策）

1. `ActiveCurveDrag` にドラッグ開始時の `clipScopeKey` を保持し、`window` の `pointermove` および `pointerup`（`finishActiveDrag`）の双方で現在の `clipScopeKeyRef.current` と照合する。
2. クリップ A のカーブ点をドラッグしている途中で、選択対象がクリップ B へ切り替わる（または未選択になる）。
3. **期待結果**:
   - `useEffect([clipScopeKey])` 実行前であっても、`pointermove` では `draftSpec` / `selectedPointIndex` を再浮上させず、進行中ドラッグを即時キャンセルする。
   - `pointerup` でも `commitSpecRef.current` を呼ばず、クリップ A のドラッグ結果がクリップ B の `onChange` へ一切コミットされない。
   - `latestSelectedIdxRef` を含めドラッグ由来の選択点・一時表示が完全にクリアされる。

---

## 外部からの観測条件（クローズ確認）

- **React 19 実 DOM テスト**: `ColorWheelsPanel` 経由でクリップ A → B → A、未選択遷移、プロジェクト切替、空白 `project.id` 正規化、区切り文字衝突時の UI 状態分離、同一スペック A/B 分離、有効 `ptX`/`ptY` 下書きフォーカス中の切替＋`blur` 非誤コミット、保留中 `clipboard.writeText` 切替後非漏洩、ドラッグ開始後切替直後の `pointermove`/`pointerup` レース窓遮断、単体専用履歴フォールバック（A→B→A で空維持）のすべてがシナリオ契約どおりであることを確認する。
- **実 Chrome 3 サイズ画面確認**: 大画面（1920x1080）・ノートPC（1280x800）・スマートフォン（390x844）で、クリップ A → B 切替時に案 A・案 B の控え・下書き・通知がクリップ B へ持ち越されないこと（ダーク配色 3 サイズ＋ライト配色確認）を赤枠・吹き出し付き実画面画像で確認する。
