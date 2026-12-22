# 映像・作画エンジンの異常値防御・承認整合・FFmpeg 互換（Issue #643）

## 対象とする利用者と状況

- **利用者**: 映像・アニメ制作者（タイムシート編集、絵コンテ版比較・承認、切り絵ボーン変形、口パク・まばたき下準備、中割り比較、動体追尾モザイクを扱う担当者）。
- **環境**: Ubuntu CI（FFmpeg 6 系）および macOS（Homebrew FFmpeg 9.1 系）の双方で同じ検証・書き出し品質を保つ必要がある。
- **前提**: 既存の正常フロー・既存シナリオ（`cel_timesheet_490_scenarios`、`motion_tracking_stab_450_scenarios`、`xdts-roundtrip-491`、`cut-review-compare-493`、`bone-deform-eval-501`、`lipsync-eval-500`、`inbetween-eval-502`）の期待結果は一切壊さない。

## 既存の受け入れ例との関係

- 既存の `docs/system/scenarios/cross-feature-parity-603.md` 95 行目で `crates/` と `src-tauri/` 全体から非推奨 `-vsync` を 0 件と定めているが、`cel_timesheet_490_scenarios` のフレーム抽出に `-vsync 0` が残っていた。
- 以下の各エンジンは既存シナリオで正常系と一部負例を確認済みだが、異常な数値（非有限値）・過大な尺・重複列番号・存在しない版や複数承認・破損フレーム枠に対する境界条件が未検証のまま残っていた。

## シナリオ 1: セル作画表の映像確認が FFmpeg 6 / 9.1 の双方で完了する

1. 制作者が 24fps・120 コマのセル作画表（背景・体・目・口）を書き出し、確認用フレームを抽出してプレビューと突き合わせる。
2. 抽出処理に非推奨オプション `-vsync` を使わず `-fps_mode passthrough` を使うことで、FFmpeg 9.1（macOS）でもエラー停止せず全フレーム抽出が完了し、FFmpeg 6（Ubuntu CI）でも従来どおり一致する。
3. 確認項目:
   - `crates/` および `src-tauri/` 全体で `-vsync` の出現が 0 件であること。
   - `cel_timesheet_490_scenarios` が macOS FFmpeg 9.1 上で全件成功すること。

## シナリオ 2: 追尾モザイク・動き解析が不正な時刻や破損映像枠で露出・停止しない

1. 制作者が動いている対象に追尾モザイクを設定し、一部区間に手動上書き補正（相対・絶対・フェザー付き）を載せている。
2. **不正な時刻入力からの保護**: 呼び出し元から非有限の時刻（`NaN` や `Infinity`）が渡されても、手動上書き評価は区間外として扱い（`None`）、自動追尾点の座標を非有限値へ汚染しない。結果としてモザイクが画面左上 `(0, 0)` へ飛んで対象を露出させることがない。
3. **破損・不足映像枠からの保護**:
   - 領域追尾で先頭フレームや後続フレームの画素データ長が `width * height * 4` に満たない場合、パニックせず安全にスキップまたは空結果を返す。
   - 追尾初期領域の座標・寸法に `NaN` や `Infinity` が混入していても、パニックせず安全に処理を終える（または空結果を返す）。
   - 手ぶれ補正のカメら動き推定で先頭フレームや後続フレームの画素データ長が `width * height * 4` に満たない場合、パニックせず安全に空結果または直前累積値維持で継続する。
4. **回復後の維持**: 不正時刻の呼び出し後、通常の時刻で再評価すると手動上書き区間内では補正値が適用され、区間外では元の自動追尾点がそのまま返る。

## シナリオ 3: XDTS タイムシート取り込みで過大尺と重複列番号・不正列番号を安全に弾く

1. 制作者が外部ツールから受け取った XDTS タイムシートを読み込む。
2. **過大な総コマ数**: `duration` が許容上限（1,000,000 コマ）を超える破損・異常データ（例: `1_000_000_000`）は `parseXdts` が明確な日本語エラーで拒否し、後の `resolveTrackCells` で配列確保例外（`RangeError`）による強制終了が起きない。
3. **重複するセル列番号**: 同一タイムテーブル内で `fieldId === 0` のセル列に同じ `trackNo` が複数存在する場合（両方とも `trackNo` 省略で既定 `0` になる場合、および複数の `fieldId: 0` ブロックに跨がる重複を含む）は、`parseXdts` が日本語エラーで拒否し、編集・書き戻し・差分確認が別の列をサイレントに上書き・誤比較しない。
4. **不正な `fieldId` / `trackNo`**: `fieldId` が非整数または負数の場合や、セル列に指定された `trackNo` が非整数・負数（省略時は `0` として扱うが重複は拒否）の場合は、`parseXdts` が日本語エラーで拒否する。
5. **通常データの維持**: 既存の正常な XDTS ファイル（単一列で `trackNo` 省略を含む）はこれまでどおり読み込み・編集・書き戻し・往復検証が完全に通る。

## シナリオ 4: カット版ステータス更新で単一承認と既存承認の保護を保つ

1. 制作者が 1 つのカットに `v1`（現在承認済み: `approved`）と `v2`（確認中: `in_review`）を持っている。
2. **別の既存版を承認へ切り替える**: `updateCutVersionStatus(cuts, cutId, "v2", "approved")` を実行すると、`v2` が `approved` かつ `approvedVersionId === "v2"` になり、以前承認済みだった `v1` は `in_review` へ降格される。同一カット内に `status === "approved"` の版が 2 つ以上同時に残らない。
3. **存在しない版を承認しようとする**: `updateCutVersionStatus(cuts, cutId, "missing_ver", "approved")` を実行しても、対象のカットは変更されず、直前の `approvedVersionId`（`"v2"`）と各版のステータスが 100% 維持される。
4. **承認の取り消し**: 現在の承認版を `in_review` 等へ変更すると `approvedVersionId` は `null` になり、他カットの承認状態は一切影響を受けない。

## シナリオ 5: 切り絵ボーン変形評価・姿勢保存が異常な角度や補正値で壊れない

1. 制作者が切り絵モデル（標準衣装・長袖コート・半袖シャツ）の関節角度・支点オフセット・袖補正を調整し、姿勢を保存して比較評価する。
2. **異常な角度・補正値**: `evaluateBoneDeformation` や `clampJointAngles` に `NaN` / `Infinity` / `-Infinity` が渡されても、返却される関節座標・輪郭ポリゴン・メッシュ・隙間・伸び・袖つぶれ・復帰一致率がすべて有限値に保たれ、欠陥判定が見落とされて 0 件に化けない。
   - 非有限の角度は基準 `0°` として安全にクランプする。
   - 非有限の `pivotOffsetX` / `pivotOffsetY` / `sleeveCorrection` は `0` として安全に扱う。
3. **場面・衣装の独立修正と姿勢保存**: `saveAdoptedPose`、`editSceneIndependently`、`adjustCostumeComparisonSlot` に非有限値が渡されても、元の値を維持する（または安全に `0` へ補正する）ことで、`verifyBoneDeformInvariants` の不変ダイジェスト検証が破損しない。
4. **回復後の維持**: 正常な曲げ角度（例: 肩 `-48°`, ひじ `-108°`, 手首 `-24°`）に戻すと、従来の評価値と欠陥検出件数が正確に得られる。

## シナリオ 6: 口パク・まばたき評価と中割り比較が異常な設定値・コマ番号で壊れない

1. 制作者が 24fps・120 コマの会話サンプルで口パク・まばたきパラメータ調整と手動修正・手決め止めを行い、中割り比較画面でコマを切り替える。
2. **非有限の音声・まばたきパラメータ**:
   - `classifyAcousticMouthViseme` / `generateMouthProposal` に `NaN` / `Infinity` の `silenceGateThreshold`・`vowelSensitivity`・`minHoldFrames` が渡されても、既定値へフォールバックし、無音 48 コマが誤って開口（`isSilenceFalseOpen`）になったり全発話が単一口形 `"a"` へ潰れたりしない。
   - `generateBlinkProposal` に非有限の `minPauseFrames`・`blinkCadenceFrames`・`blinkDurationFrames`・`blinkSensitivity` が渡されても既定値へフォールバックし、まばたき候補が全コマ消失しない。
   - `reproposeMouthChannel` / `reproposeBlinkChannel` に非有限値が渡された場合は、直前の有効値（`doc.mouthParams` / `doc.blinkParams`）を維持する。
3. **非有限・非整数のコマ番号**:
   - `applyManualMouthEdit`、`applyManualBlinkEdit`、`toggleLockedHoldFrame` に `NaN`、`Infinity`、`1.5` などの非整数または範囲外コマ番号が渡されても何も書き込まず、`manualEditedFrames` / `lockedHoldFrames` に `"NaN"` 等の不正キーを混入させない。`verifyCharacterMouthIsolation(doc).passed` は維持される。
4. **中割り比較の非有限コマ番号**:
   - `resolveComparisonFrameStrokes(scene, NaN)` や `Infinity` を渡しても `TypeError` で落ちず、安全な先頭または末尾の有効フレーム（`NaN` は `0`）を返す。

## 検証方法

- **Rust 側**: 既存 `cel_timesheet_490_scenarios` および新規 `crates/shitateya-core/tests/motion_tracking_qa_643_scenarios.rs` と `crates/shitateya-core/tests/motion_tracking_stab_450_scenarios.rs` を実行し、修正前 FAIL → 修正後 PASS を確認する。
- **TypeScript 側**: 新規 `src/scenarios/r4-r6-engines-qa-643.test.ts` および関連する既存シナリオ（`xdts-roundtrip-491`, `cut-review-compare-493`, `cut-review-workflow-562`, `storyboard-pro-492`, `bone-deform-eval-501`, `lipsync-eval-500`, `inbetween-eval-502`）を実行し、修正前 FAIL → 修正後 PASS を確認する。
- **境界・静的検査**: `python3 scripts/arch-check.py`、`cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`pnpm lint`、`pnpm typecheck`、および `crates/` / `src-tauri/` の `-vsync` 0 件確認。
