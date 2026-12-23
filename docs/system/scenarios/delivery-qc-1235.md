# 放送・Web広告入稿級 納品前プリフライト自動検査＆安全自動修正スタジオ 利用者シナリオ (Issue #1235)

## 目的

映像・広告の納品担当者が、書き出し前に配信媒体別の納品基準（YouTube 標準・縦型ショート・Web 広告 CM・テレビ放送基準・上映／映画祭、および独自基準）を選択してタイムライン全体を一括自動検査し、黒隙間・字幕の読了速度や UI 被り・音声の重複鳴りや音割れ・欠損素材・過度拡大・フレームレート不一致を正確に把握したうえで、該当位置へのジャンプ、安全なワンクリック自動修正（個別／一括）と完全取り消し、合否付きレポート出力、および独自基準の安全な保存・共有を行える状態にする。

## 変更許可ファイル（ZERO-RUST 厳守）

- `docs/system/scenarios/delivery-qc-1235.md`（本シナリオ定義）
- `src/features/topbar/deliveryQcEngine.ts`（純粋・決定論的 QC 検査エンジン、5 種既定基準、自動修正プランナー、レポート出力、安全 JSON 検証）
- `src/features/topbar/deliveryQcStore.ts`（`projectId` 分離、独自基準最大 64 件、`localStorage` 読み戻し検証・失敗時ロールバック、専用 Undo/Redo 50 段、自動修正スナップショット取り消し）
- `src/features/topbar/DeliveryQcPanel.tsx`（書き出しモーダル内の「納品前 QC」タブ UI）
- `src/features/topbar/ExportModal.tsx`（`"qc"` タブ追加・タブ列 `grid-cols-2 sm:grid-cols-4`・出力ファイル名欄／概要欄／フッターの `"qc"` 分岐・実行中ロック連携のみ）
- `src/scenarios/delivery-qc-1235.test.ts`（本シナリオの利用者シナリオテスト）

非接触: `Cargo.toml` / `Cargo.lock` / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `PhotoInspector.tsx` / `PhotoViewport.tsx` / `KeyframeInspectorTab.tsx` / `FairlightRackPanel.tsx` / `SubtitleInspectorTab.tsx` / `ProgramMonitor.tsx` / `useStudioState.ts` / `studioClient.ts`。

## ボーイスカウト整理判断

- **結論**: 不要（局所対応・先行別 Issue 切り出しなし）
- **根拠**: 既存 `ExportModal.tsx` は規模が大きいが、本体分割は本丸目的外の構造変更にあたる。新規機能は `src/features/topbar/` 配下に VSA 縦割り（検査エンジン・ストア・画面）で追加し、`ExportModal.tsx` への配線はタブ追加・ファイル名欄／概要表示／フッター分岐・実行中ロック連携のみに抑えることで、既存の静止画比較・複数案件バンドル・配信プリセット・事前適合チェック・レンダーキューと全既存テストを壊さずに安全に導入できる。

## 既存テストとの互換制約と `ExportModal.tsx` 配線契約

1. `export-modal-presets-961.test.ts`: `ExportModal.tsx` に裸の `hover:brightness-`、10px 未満文字、`disabled:opacity-<100` が残らないこと。
2. `deliver-presets-333.test.ts`: `deliver-presets-strip`・`grid-cols-2 gap-1.5 sm:grid-cols-3`・`export-modal-body → export-estimate-summary → export-modal-footer` の順序維持。
3. `export-compare-ui-973.test.ts`: `compare-run-btn` 実行中は `export-tab-queue` および新規 `export-tab-qc` が無効化され、Escape 閉鎖が抑止されること。
4. `export-parity-audit-411.test.ts` / `render-queue-220.test.ts` / `custom-deliver-presets-1118.test.ts`: 既存動画・静止画・キュータブの契約・表示・テスト ID を変更しないこと。
5. **`target === "qc"` 時の表示・ロック契約**:
   - `ExportModal.tsx` の出力ファイル名入力欄（`target !== "queue"` 分岐）を `target !== "queue" && target !== "qc"` にし、QC タブ表示時は誤って出力ファイル名入力や書き出し CTA（`MP4 を書き出す`・`キューへ追加`）を残さない。
   - `export-estimate-summary` では `target === "qc"` 時に検査スコア・合否バッジ（合格／要確認／不合格／対象なし）・ブロッカー／警告／通過件数を表示する。
   - `export-modal-footer` では `target === "qc"` 時に「再検査」「閉じる」「書き出し設定（動画）へ」のみを表示し、単一主 CTA を保つ。
   - QC パネル内で自動修正・一括修正・取り消し・共有読込が進行中（`qcBusy === true`）のときは `onBusyChange` 経由で `ExportModal` の `isExportRunning` へ合流させ、Escape・閉じる・背景クリック・タブ切替・書き出し開始を抑止する。
   - エラー表示は QC パネル内で**単一の `role="alert"` 領域**に統合し、既存の `export-error-diagnostic` と同一内容が重複描画されないようにする。

## 利用者シナリオ

### シナリオ 1: 配信媒体別プリセット 5 種切替とタイムライン一括 QC 検査・該当位置ジャンプ

- **状況**: 映像・広告の納品担当者が `ExportModal` の「納品前 QC」タブを開き、以下の不備を混在させたタイムラインを検査する。
  - V1 に極短黒隙間（1 コマ = 33ms @30fps）、クリップ重なり、過度拡大（`zoom: 1.8` = 180%）、リンク切れ／0 バイト素材、FPS 不一致（`24fps` 素材を `30fps` タイムラインに配置）、さらに尺逸脱（Web 広告 30 秒上限超過）。
  - S1 字幕に CPS 超過、行数超過（3 行）、1 行文字数超過、字幕同士の時間重複、短すぎ表示（`< 800ms`）、長すぎ表示（`> 7000ms`）、9:16 縦型 UI 安全域（上部 14%・下部 22%・左 6%・右 16%）被りリスク。
  - A1/A2 にナレーション重複箇所での V1 未消音現場音（`muted === false`）、クリップ過大ゲイン（`audioGainDb: +6` > 0 dB、および `track.gainDb + clipEffectiveGainDb` 合算超過）、極短カット境界のフェード未設定（`fadeInMs: 0`, `fadeOutMs: 0`）。
  - 別ケースとして、(a) 音声トラックが完全にミュート／無音のタイムライン、(b) クリップも字幕も 0 件の空タイムライン。
- **判定・識別規則（偽グリーン防止のため厳密定義）**:
  - **ナレーション識別**: `TrackKindDto` に `narration` は存在しないため、次のいずれかを満たす非ミュート音声トラック（かつ `activeMixPreset !== "music_only"` で `audibleTrackIds` または `solo` 条件を満たすもの）に配置されたクリップを「ナレーション／セリフ区間」とみなす。(1) トラック名に `ナレーション` / `セリフ` / `声` / `VO` / `narration` / `voice` / `dialog` を含む（大文字小文字無視）、(2) `duckingRules` のトリガートラック ID として参照されている、(3) `kind === "audio_ambient"` かつ名前に `環境` / `BGM` / `SE` / `SFX` / `ambience` を含まない。
  - **音声実効ゲイン・無音判定**:
    - `track.muted`、`track.solo`（いずれかのトラックが solo なら非 solo トラックは実効無音）、`activeMixPreset`（`music_only` / `voice_only` / `full_mix`）および `audibleTrackIds` を反映した実効可聴性で判定する。
    - 実効ゲインは `clipGain = clip.audioGainDb ?? clip.volumeDb ?? 0` と `trackGain = track.gainDb ?? track.volumeDb ?? 0` の合算値 `effectiveGainDb = clipGain + trackGain` と、`clipGain` 単体の両方が `profile.maxAudioGainDb` 以下であることを確認する。
    - 動画の尺 > 0 なのに実効可聴な音声クリップ／未消音映像クリップが 0 件、または全可聴トラックのゲインが `-60 dB` 以下なら `audio_track_silent` を検出する。
  - **有理数 FPS 比較**: `fpsNum` / `fpsDen` が有効な正の整数なら `fpsNum / fpsDen` を使い、未設定時は `fps` を使う。`23.976`（`24000/1001`）と `24`、`29.97`（`30000/1001`）と `30` の差（約 `0.024〜0.03`）を誤一致させないよう許容誤差は `0.01 fps` とする。
  - **日本語 CPS・行数・1 行文字数・表示長**:
    - 改行は `\r\n` / `\n` / `|` を区切りとして行分割する。
    - 1 行文字数は前後空白を除いた Unicode コードポイント数（`Array.from(line.trim()).length`）、総表示文字数は全行から改行と空白（半角／全角）を除いたコードポイント数とする。
    - `CPS = totalChars / Math.max(0.05, (endMs - startMs) / 1000)`。
    - 表示長は `< profile.minSubtitleMs`（既定 800ms）で短すぎ、`> profile.maxSubtitleMs`（既定 7000ms）で長すぎとして `subtitle_duration_bounds` を検出する。
  - **字幕 UI 安全域判定**: `style.position`（`top` / `center` / `bottom`）、`style.offsetX` / `style.offsetY`（`number | null`、`-0.5..0.5` のような正規化比率か px 値か: `Math.abs(v) <= 2` はキャンバス寸法に対する比率、`Math.abs(v) > 2` は px として安全に解釈する）、`style.fontSize` および最長行文字数から推定したテキスト矩形を `profile.safeMarginTopPct` / `BottomPct` / `LeftPct` / `RightPct` の内側矩形と比較する。
  - **素材リンク切れ／0 バイト突合**: 複合クリップ（`compoundClipId` を持つ）や空の調整クリップは除外し、通常メディアクリップのみ対象にする。(1) `sourcePath.trim() === ""`、(2) 明示 `missingAssetIds` 一致、(3) `mediaAssets` から正規化パス一致（バックスラッシュ→スラッシュ・末尾比較含む）または `name` 一致で見つかったアセットの `fileSizeBytes === 0`、(4) パスが `missing` / `offline` を示す、または `mediaAssets.length > 0` で未登録のローカル絶対パス（非 data/非 blob）である場合に `video_missing_media` を検出する。静止画クリップは `video_fps_mismatch` 対象外とする。
  - **空タイムライン／全スキップ時の偽グリーン防止**: クリップ・字幕がともに 0 件で実検査項目が成り立たない場合は、`overallStatus: "fail"`（`video_duration_out_of_range`: 尺 0 秒ブロッカー）とし、`passRatePct: 0` とする。`pass`（合格率 100%）になるのは有効なタイムラインで全検査項目を通過しブロッカー・警告・対象なし異常が 0 件の場合のみ。
- **操作**: 5 種プリセット（YouTube 標準／縦型ショート 9:16／Web 広告 CM／テレビ放送基準 ARIB・EBU／上映 DCI）を切り替えて一括検査を実行し、検出項目をクリックする。
- **期待結果**:
  - 5 種それぞれの閾値に従って `overallStatus`（`pass` / `warn` / `fail`）、ブロッカー件数、警告件数、通過項目数、合格率 % が決定論的に算出される。
  - 検出項目をクリックすると `setPlayheadMs(issue.timeMs)` が呼ばれ、該当クリップがあれば `selectClip(trackId, clipId)`、該当字幕があれば `setSelectedSubtitleCueId(cueId)` で対象位置へ移動する。
- **偽グリーン防止**:
  - 正常な動画＋音声＋字幕付きタイムラインで誤検出 0 件・合格率 100%・`pass` となること。
  - 空タイムラインや全トラックミュート時に `pass` にならないこと。
  - 単一違反を 1 つずつ注入したタイムラインで該当コードだけが増え、`23.976` vs `24` のような有理数 FPS 差・ナレーション重複（`audio_ambient` 等）・長すぎ字幕・合算ゲイン超過を検出できること。

### シナリオ 2: 安全なワンクリック自動修正（個別＆一括）・失敗検知・最新状態再検査・完全取り消し

- **状況**: シナリオ 1 の不備を含むタイムライン（正常ケース・素材尺ギリギリで延長不可のケース・オプショナル公開アクション未提供のケース・`runAction` が例外を投げず `null` / `lastError` で失敗するケース・複数案件切替ケースを含む）。
- **操作**:
  1. 対象項目の個別「自動修正」を押す。
  2. 別パターンで「安全な項目を一括修正」を実行する。
  3. 修正完了後に最新 `timeline` で自動再検査された結果を確認し、「修正を取り消す」をクリックして変更前スナップショットへ戻す。
  4. 連続操作ロック・部分失敗・未提供アクション・素材尺超過・プロジェクト切替後の取り消し抑止を確認する。
- **期待結果**:
  - 既存 `StudioStateController` の公開アクション（`trimTimelineClip`, `setClipMuted`, `setClipAudioMix`, `upsertSubtitleCue`）のみを使い、**非接触制約（`useStudioState.ts` を編集しない）を厳守**する。
  - **一括自動修正の決定論的順序**: (1) 映像クリップ重なりトリム → (2) 極短黒隙間延長（直前クリップの対応 `mediaAsset.durationMs` が判明しており `sourceInMs + nextDurationMs > mediaAsset.durationMs` の場合は延長せず「素材尺不足のため手動確認」としてスキップ） → (3) ナレーション重複の映像クリップ消音 → (4) 過大ゲインクランプ（`Math.min(0, profile.maxAudioGainDb)`） → (5) 極短境界のマイクロフェード追加（`15ms`、ただし `Math.floor(durationMs / 4)` 以下） → (6) 先頭字幕トラックの字幕重複トリム（`curr.startMs - prev.startMs < 100ms` で 100ms 下限クランプと競合する場合は無言破損させずスキップ） → (7) 先頭字幕トラックの安全域外字幕補正（`offsetX` / `offsetY` をキャンバス寸法比率として安全域内側へ戻す）。
  - **既存 DSP／フェード保護**: `setClipAudioMix` 呼び出し時は既存の `fadeInMs` / `fadeOutMs` / `audioGainDb` を無言消去せず維持したまま対象パラメータのみ変更する（`dspPatch` を空オブジェクトで上書きしない）。
  - **100ms 下限クランプ境界**: `trimTimelineClip` はフレームパッチ無し時に `durationMs` を最低 `100ms` へクランプする前提を踏まえ、修正対象の新 `durationMs < 100` になるトリムは自動適用せず手動確認へスキップする。
  - **先頭字幕トラック以外の扱い**: `upsertSubtitleCue` が先頭字幕トラックのみを対象とする制約を踏まえ、2 本目以降の字幕トラック上の字幕に対する自動修正は誤ったトラックへ書き込まず「手動確認（別字幕トラック）」としてスキップし、クリック時のジャンプは `setPlayheadMs` + `setSelectedSubtitleCueId` のみ行う。
  - **無言失敗・オプショナル未提供・部分失敗の正直な通知**:
    - `setClipAudioMix` / `setClipMuted` が `undefined` の場合は未実行（スキップ）扱いとし、成功件数に含めない。
    - `useStudioState.ts` の `runAction` は例外を投げず `lastError` 更新のみ行う場合があるため、各操作後に参照できる最新スナップショットの差分確認または `lastError` 変化チェックで実成否を検証する。部分失敗時は「修正 X 件／失敗 Y 件／スキップ Z 件」を単一 `role="alert"` で正直に表示し、失敗項目を「修正済み」と誤表示しない。
  - **最新 `timeline` での再検査**: 自動修正直後および「修正を取り消す」直後は、`studio.timeline` のレンダー時点クロージャを参照して誤判定せず、React の `useEffect` / 最新 `timeline` ref により更新反映後の実タイムラインに対して再検査を実行する。
  - **完全取り消しとプロジェクト切替保護**:
    - 「修正を取り消す」は変更前スナップショット（クリップ `startMs` / `durationMs` / `muted` / `audioGainDb` / `fadeInMs` / `fadeOutMs`、字幕オブジェクト全体）を同じ公開アクション経由で逆順に復元する。
    - プロジェクト（`projectId`）が切り替わった時点で、前プロジェクトの自動修正取り消しスナップショットと 50 段 Undo/Redo 履歴を即座にクリアし、別案件への誤ロールバックを防ぐ。
- **偽グリーン防止**:
  - モックの公開アクションが実際に `timeline` を更新する状態で、修正→再検査で対象項目が消滅すること、取り消し→再検査で元の検出項目が復活することを検証する。
  - `setClipMuted` 未提供・`runAction` 失敗模擬（`lastError` 設定・`timeline` 未変化）・素材尺不足の 3 ケースで「修正成功」にならないことを検証する。

### シナリオ 3: 独自基準（最大 64 件）・`projectId` 分離・専用 Undo/Redo 50 段・永続化検証と障害復旧

- **状況**: 納品担当者が案件 A と案件 B を切り替えながら独自の納品基準を編集・保存する。
- **操作**:
  1. 独自基準を作成・複製・お気に入り登録・検索・削除し、最大 64 件上限時の拒否を確認する。
  2. 既定 5 種プリセットの削除・同名上書きを試みて保護されることを確認する。
  3. 閾値編集を 55 回繰り返し、専用 Undo/Redo（上限 50 段）で戻り／進めることを確認する。
  4. `localStorage` の書き込み失敗（例外または読み戻し不一致、およびロールバック自体も失敗する二重障害）を模擬する。
  5. 案件 A で保存した独自基準が案件 B に混ざらないこと、また `projectId` が空文字／空白のみの場合でも共通キーへ漏れないことを確認する。
  6. 破損 JSON が保存されていた場合に初期状態へ安全に復旧し警告を表示することを確認する。
- **期待結果**:
  - `projectId` が空／未指定時は永続化キーを分離するか永続化を抑止（メモリのみ保持）し、他案件との混在を防ぐ。
  - 読み戻し検証に失敗した場合、直前の保存値へのロールバックを試みる。ロールバックまで失敗した場合は成功扱いせず「保存・復旧に失敗しました（現在画面上のメモリ状態とは一致していません）」と単一 `role="alert"` で明示する。
  - 独自基準上限 64 件・既定 5 種保護・IME（`isComposing || keyCode === 229`）・`e.repeat`・`registerModalEscapeHandler` LIFO が機能する。

### シナリオ 4: 合否付きレポート出力＆独自基準 JSON パック共有の安全性

- **状況**: 検査結果を顧客や制作チームへ提出し、独自基準 JSON パックをやり取りする。
- **操作**:
  1. レポートを JSON・Markdown・CSV で書き出す。
  2. 独自基準 JSON パックを書き出し、重複 3 方針（`skip` / `overwrite` / `rename`）で再取り込みする。
  3. 以下の悪意／異常入力を JSON 取込へ与える:
     - `TextEncoder().encode(text).byteLength` で計測した UTF-8 1 MiB 境界（ちょうど `1,048,576` バイトは容量許容、`1,048,577` バイトは日本語マルチバイト含め拒否）
     - 入れ子深さ 17 階層（上限 16 超過）
     - ノード数 10,001 件（上限 10,000 超過）
     - リテラルおよび `\uXXXX` エスケープされたプロトタイプ汚染キー（`__proto__`, `constructor`, `prototype`, `\u005f\u005fproto\u005f\u005f`）と重複キー
     - 制御文字を含むキー
     - 配列内の 1 件だけが不正値（負の CPS・NaN・範囲外値・`overwrite` での既定 5 種名衝突・`rename` を含めて 64 件上限超過）のパック
  4. `blob:` ダウンロードリンクの 1500ms 猶予解放とアンマウント時のタイマー・URL 回収（`clearTimeout` 含む、`<StrictMode>` 二重マウント／アンマウント耐性）を確認する。
- **期待結果**:
  - **`JSON.parse` 前の生テキスト事前検査**: バイト長上限・生テキスト走査による入れ子深さ／重複キー／制御文字キー／`\uXXXX` デコード後キーのプロトタイプ汚染判定を `JSON.parse` 前に実行し、異常入力を解析前に高速拒否する。
  - **原子的検証**: 1 件でも不正値・既定 5 種衝突・64 件上限超過（`rename` 結果含む）があればパック全体を拒否し、既存の独自基準を 1 件も変更しない。
  - **CSV 防御と全項目サニタイズ**: CSV は UTF-8 BOM（`\uFEFF`）付き、先頭空白・改行の後も含め `=`, `+`, `-`, `@`, `\t`, `\r` で始まる非数値セルに `'` を付与する一方、純数値（例: `-1`, `-14`, `100`）は数値のまま壊さず保持する。ローカル絶対パス（`/Users/...`, `/home/...`, `C:\...`, `\\server\...`, `file://...`）および内部識別子はユーザー入力・エラー文を含む全出力（JSON / Markdown / CSV）から自動除去する。
  - **`blob:` 回収**: アンマウント時に保留中の `clearTimeout` と未解放の `URL.revokeObjectURL` を確実に実行する。

### シナリオ 5: 3 サイズ（1920×1080 / 1280×800 / 390×844）・ダーク／ライト両対応・テーマトークン厳守

- **操作**: 実 Chrome で `ExportModal` の「納品前 QC」タブを 1920×1080・1280×800・390×844（ダーク）および 1280×800（ライト）で開き、タブ切替・プリセット切替・検査実行・基準エディタ展開・共有ドロワー展開・エラー表示時の崩れ・横はみ出し・コンソールエラーを確認する。
- **期待結果**:
  - 新規 3 ファイル（`deliveryQcEngine.ts`, `deliveryQcStore.ts`, `DeliveryQcPanel.tsx`）および `ExportModal.tsx` の追加箇所に直色（`#...`）、`rgba(`、10px 未満文字、`disabled:opacity-<100`、裸の `hover:brightness-`、`text-white`、未定義 CSS 変数がゼロ。
  - 3 サイズすべてで横スクロールはみ出しゼロ、コンソールエラー／ページエラーゼロ、ライトモードで十分なコントラストが維持される。
  - 既存 `ExportModal` の 3 タブ（静止画・動画・レンダーキュー）がすべて非退行で動作する。
