# 映像・作画エンジンの異常値防御・承認整合・FFmpeg 互換（Issue #643）

## 対象とする利用者と状況

- **利用者**: 映像・アニメ制作者（タイムシート編集、絵コンテ版比較・承認、切り絵ボーン変形、口パク・まばたき下準備、中割り比較、動体追尾モザイクを扱う担当者）。
- **環境**: Ubuntu CI（FFmpeg 6 系）および macOS（Homebrew FFmpeg 9.1 系）の双方で同じ検証・書き出し品質を保つ必要がある。
- **前提**: 既存の正常フロー・既存シナリオ（`cel_timesheet_490_scenarios`、`motion_tracking_stab_450_scenarios`、`xdts-roundtrip-491`、`cut-review-compare-493`、`bone-deform-eval-501`、`lipsync-eval-500`、`inbetween-eval-502`）の期待結果は一切壊さない。
- **対象範囲**: ドメイン純粋関数および既存テストの映像確認処理に限定する（UI 文言やストアの通知挙動は変更対象外）。

## 既存の受け入れ例との関係

- 既存の `docs/system/scenarios/cross-feature-parity-603.md` 95 行目で `crates/` と `src-tauri/` 全体から非推奨 `-vsync` を 0 件と定めているが、`cel_timesheet_490_scenarios` のフレーム抽出に `-vsync 0` が残っていた。
- 以下の各エンジンは既存シナリオで正常系と一部負例を確認済みだが、異常な数値（非有限値）・過大な尺・重複列番号・存在しない版や複数承認・破損フレーム枠に対する境界条件が未検証のまま残っていた。

## シナリオ 1: セル作画表の映像確認が FFmpeg 6 / 9.1 の双方で完了する

1. 制作者が 24fps・120 コマのセル作画表（背景・体・目・口）を書き出し、確認用フレームを抽出してプレビューと突き合わせる。
2. 抽出処理に非推奨オプション `-vsync` を使わず `-fps_mode passthrough` を使うことで、FFmpeg 9.1（macOS）でもエラー停止せず全フレーム抽出が完了し、FFmpeg 6（Ubuntu CI）でも従来どおり一致する。
3. 確認項目:
   - `crates/` および `src-tauri/` 全体で `-vsync` の出現が 0 件であること。
   - `cel_timesheet_490_scenarios` が macOS FFmpeg 9.1 上で全件成功すること。
   - FFmpeg 6（Ubuntu CI）の成否は PR 作成後の CI 実行結果で確認し、未完了の時点では未確認と明記する。

## シナリオ 2: 追尾モザイク・動き解析が不正な時刻や破損映像枠で露出・停止しない

1. 制作者が動いている対象に追尾モザイクを設定し、一部区間に手動上書き補正（相対・絶対・フェザー付き）を載せている。
2. **不正な時刻入力からの保護**:
   - `MotionTrackManualOverrideSpec::evaluate_at` は非有限の時刻（`NaN`、`Infinity`、`-Infinity`）を受け取ったとき必ず `None` を返す。
   - `interpolate_track_point` および `evaluate_tracked_position_with_overrides` は非有限の時刻を受け取ったとき先頭点や末尾点へ飛び付かず `None` を返し、モザイク座標を汚染・誤移動させない。
   - `evaluate_stabilization_transform` は非有限の時刻を受け取ったとき `base` をそのまま返す。
   - `evaluate_track_pin_offset` は非有限の時刻を受け取ったとき `(0.0, 0.0)` を返す（先頭点へ張り付かない）。
   - `apply_tracked_mosaic_blur_rgba` は `local_time_ms`、`track.region`、`track.attachment` の数値（例: `scale_multiplier = NaN`）、または評価結果座標に非有限値が含まれる場合、モザイク枠を画面左上 `(0, 0)` や最小 `2px` へ誤縮小して対象を露出させることなく処理を中断し、画像を変更しない。
3. **破損・不足映像枠と不正領域からの保護**:
   - `track_region_across_rgba_frames` は、先頭フレームの画素長が `width * height * 4` に満たない場合、または `initial_region` に非有限値や正でない寸法（`width <= 0` / `height <= 0`）が含まれる場合、左上 `(0, 0)` を黙って追尾せず空結果（`Vec::new()`）を返す。後続フレームの画素長が不足する場合はパニックせず該当フレームをスキップする。
   - `estimate_camera_motion_across_rgba_frames` は、先頭フレームの画素長が `width * height * 4` に満たない場合は空結果（`Vec::new()`）を返す。後続フレームの画素長が不足する場合はパニックせず直前の累積値 `(cum_x, cum_y)` を維持して継続し、かつ `prev_l0`/`prev_l1`/`prev_l2` を破損フレームで上書きしない（さらに後続の正常フレームでもパニックせず追尾を継続できること）。
4. **回復後の維持**: 不正時刻の呼び出し後、通常の時刻で再評価すると手動上書き区間内では補正値が適用され、区間外では元の自動追尾点がそのまま返る。

## シナリオ 3: XDTS タイムシート取り込みで過大尺と重複列番号・不正列番号を安全に弾く

1. 制作者が外部ツールから受け取った XDTS タイムシートを読み込む。
2. **過大な総コマ数（境界値）**:
   - `duration` は上限 `MAX_XDTS_DURATION = 1_000_000` コマまで許可し、`1_000_001` や `1e20` のような巨大有限整数は `parseXdts` が「総コマ数」と「上限」を含む日本語エラーで拒否し、`resolveTrackCells` の配列確保例外（`RangeError`）による強制終了を防ぐ。
   - 複数テーブルを持つ XDTS では 2 番目以降のテーブルの過大尺も拒否する。
3. **重複するセル列番号**:
   - 同一タイムテーブル内で `fieldId === 0` のセル列に同じ `trackNo` が複数存在する場合（両方とも `trackNo` 省略で既定 `0` になる場合、および複数の `fieldId: 0` ブロックに跨がる重複を含む）は、`parseXdts` が「重複」と「列」を含む日本語エラーで拒否し、編集・書き戻し・差分確認が別の列をサイレントに上書き・誤比較しない。
   - 異なるタイムテーブル間（別カット）で同じ `trackNo` を持つことは許可する。
4. **不正な `fieldId` / `trackNo` の型・値**:
   - `fieldId` が整数かつ `>= 0` の数値でない場合（`"0"`, `null`, `true`, `1.5`, `-1` 等）、`parseXdts` が日本語エラーで拒否する。
   - セル列の `trackNo` は省略（`undefined`）時のみ `0` として扱い、明示された値が非数値型（`"0"`, `null`, `true`）または非整数・負数（`1.5`, `-1`）の場合は「列番号」を含む日本語エラーで拒否する。
5. **通常データの維持**: 既存の正常な XDTS ファイル（単一列で `trackNo` 省略を含む）はこれまでどおり読み込み・編集・書き戻し・往復検証が完全に通る。

## シナリオ 4: カット版ステータス更新で単一承認と既存承認の保護を保つ

1. 制作者が 1 つのカットに `v1`（現在承認済み: `approved`）と `v2`（確認中: `in_review`）を持っている。対象は純粋ドメイン関数 `updateCutVersionStatus` とする（ストア層の通知文言は対象外）。
2. **別の既存版を承認へ切り替える**: `updateCutVersionStatus(cuts, cutId, "v2", "approved")` を実行すると、`v2` が `approved` かつ `approvedVersionId === "v2"` になり、以前承認済みだった `v1` は `in_review` へ降格される。同一カット内に `status === "approved"` の版が 2 つ以上同時に残らない。
3. **複数承認混入データからの回復**: 既に `v1` と `v2` の両方が `approved` の異常状態から `v3` を承認すると、`v3` のみが `approved` になり、`v1` と `v2` の両方が `in_review` へ降格される。
4. **存在しない版への操作**: `updateCutVersionStatus(cuts, cutId, "missing_ver", "approved")` および `updateCutVersionStatus(cuts, cutId, "missing_ver", "in_review")` のいずれを実行しても、対象カットの `versions` および `approvedVersionId` は変更されない。
5. **非承認版の変更・承認版の再承認・承認の取り消し**:
   - 非承認版（`v2: in_review`）を `draft` へ変更しても、現在の承認版（`v1`）と `approvedVersionId` は維持される。
   - 現在の承認版（`v2`）を再度 `approved` にしても、`v2` の `approved` と `approvedVersionId === "v2"` は維持される。
   - 現在の承認版を `in_review` 等へ変更すると `approvedVersionId` は `null` になり、他カットの承認状態は一切影響を受けない。

## シナリオ 5: 切り絵ボーン変形評価・姿勢保存が異常な角度や補正値で壊れない

1. 制作者が切り絵モデル（標準衣装・長袖コート・半袖シャツ）の関節角度・支点オフセット・袖補正を調整し、姿勢を保存して比較評価する。
2. **全非有限角度と一部非有限角度の分離契約**:
   - `clampJointAngles` は非有限の角度を `0°` に補正する。`evaluateBoneDeformation` は非有限の `pivotOffsetX` / `pivotOffsetY` / `sleeveCorrection` を `0` として扱う。
   - **全角度が非有限**（例: `shoulderDeg: NaN, elbowDeg: Infinity, wristDeg: -Infinity`）の場合は `(0°, 0°, 0°)` の待機姿勢へ安全に復帰し、全座標・全指標が有限かつ `restRestoreMatchPercent === 100`、`remainingDefectCount === 0` となる。
   - **曲げ姿勢の一部のみ非有限**（例: `shoulderDeg: -48, elbowDeg: -108, wristDeg: NaN`、または正常曲げ姿勢＋`sleeveCorrection: NaN` / `pivotOffsetX: NaN`）の場合は、非有限成分のみ `0` に補正され、座標・ポリゴン・指標がすべて有限かつ通常の曲げ姿勢と同じ欠陥件数（`> 0`）を検出し、欠陥見落としが起きない。
3. **場面・衣装の独立修正と姿勢保存**:
   - `saveAdoptedPose` に非有限角度が渡された場合は `clampJointAngles` により `0°` 補正された有限値で保存され、JSON シリアライズ／再読込後も `computePoseDigest` が一致し `verifyBoneDeformInvariants(state).savedPosesIntact === true` となる。
   - `editSceneIndependently` および `adjustCostumeComparisonSlot` で非有限値（`angles`、`sleeveCorrection`、`trialPivotOffsetX/Y`）が渡された場合は、**直前の有効な値を維持**する（`0` へ破壊しない）。更新後オブジェクトの各数値フィールドが有限かつ直前値と一致していることを直接検証する。
4. **回復後の維持**: 正常な曲げ角度（肩 `-48°`, ひじ `-108°`, 手首 `-24°`）を渡すと、従来の評価値と欠陥検出件数が正確に得られる。

## シナリオ 6: 口パク・まばたき評価と中割り比較が異常な設定値・コマ番号で壊れない

1. 制作者が 24fps・120 コマの会話サンプルで口パク・まばたきパラメータ調整と手動修正・手決め止めを行い、中割り比較画面でコマを切り替える。
2. **非有限の音声・まばたきパラメータ**:
   - `classifyAcousticMouthViseme` / `generateMouthProposal` に非有限（`NaN` / `Infinity` / `-Infinity`）の `silenceGateThreshold`・`vowelSensitivity`・`minHoldFrames` が渡された場合、`DEFAULT_MOUTH_PARAMS` の値へフォールバックし、**既定パラメータで生成した全 120 コマと完全一致**する（無音 48 コマの誤開口や全発話の単一口形 `"a"` 化が起きない）。
   - `generateBlinkProposal` に非有限の `minPauseFrames`・`blinkCadenceFrames`・`blinkDurationFrames`・`blinkSensitivity` が渡された場合、`DEFAULT_BLINK_PARAMS` の値へフォールバックし、**既定パラメータで生成した全 120 コマと完全一致**する。
   - `reproposeMouthChannel` / `reproposeBlinkChannel` で一部のみ非有限（例: 有効な `silenceGateThreshold`＋`vowelSensitivity: NaN`）が渡された場合は、有限項目は更新しつつ**非有限項目のみ直前の有効値（`doc.mouthParams` / `doc.blinkParams`）を維持**する。
3. **非有限・非整数・範囲外のコマ番号**:
   - `applyManualMouthEdit`、`applyManualBlinkEdit`、`toggleLockedHoldFrame` に `NaN`、`Infinity`、`-Infinity`、`1.5`、`-1`、`120` が渡された場合、何も書き込まない。
   - 検証時は `verifyCharacterMouthIsolation(doc).passed === true` だけでなく、`Object.keys(doc.manualEditedFrames.mouth)`、`Object.keys(doc.manualEditedFrames.blink)`、`Object.keys(doc.lockedHoldFrames)` の各キー集合が呼び出し前後で完全一致すること（`"NaN"` や `"1.5"` が混入していないこと）を直接検証する。
4. **中割り比較の非有限コマ番号**:
   - `resolveComparisonFrameStrokes(scene, NaN)` は `frame.frameIndex === 0`、`-Infinity` は `frame.frameIndex === 0`、`Infinity` は `frame.frameIndex === scene.frames.length - 1` を返し、`TypeError` で落ちない。

## 検証方法

- **Rust 側**: 既存 `cel_timesheet_490_scenarios` および新規 `crates/shitateya-core/tests/motion_tracking_qa_643_scenarios.rs` と `crates/shitateya-core/tests/motion_tracking_stab_450_scenarios.rs` を実行し、修正前 FAIL → 修正後 PASS を確認する。FFmpeg 6（Ubuntu CI）は PR の CI 実行結果で確認する（未完了時は未確認と明記）。
- **TypeScript 側**: 新規 `src/scenarios/r4-r6-engines-qa-643.test.ts` および関連する既存シナリオ（`xdts-roundtrip-491`, `cut-review-compare-493`, `cut-review-workflow-562`, `storyboard-pro-492`, `bone-deform-eval-501`, `lipsync-eval-500`, `inbetween-eval-502`）を実行し、修正前 FAIL → 修正後 PASS を確認する。
- **境界・静的検査**: `python3 scripts/arch-check.py`、`cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`pnpm lint`、`pnpm typecheck`、および `crates/` / `src-tauri/` の `-vsync` 0 件確認。
