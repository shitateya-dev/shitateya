# Fairlight 音響 DSP スタジオラック レスポンシブ・直接操作・IME・非同期・配色品質シナリオ (Issue #787)

## 対象と目的

映像・音声の制作者が Fairlight 音響 DSP スタジオラック（`FairlightRackPanel`）を使い、画面幅（1920px / 1366px / 390px）や配色（ダーク / ライト）にかかわらず、すべての操作を重なりや見切れなく読めて押せて、周波数グラフの直接操作中断・日本語入力・対象切り替え・外部ファイル書き出し／計測・試聴開始の失敗時にも安全に調整を完了できることを検証する。

## スコープ境界（対象外）

- Rust / `crates/` / `src-tauri/` は変更しない。
- PR #770 が所有する `src/features/audio/` 配下の他 6 パネル（`AudioAutomationEnvelopePanel` / `AudioSpatialPitchPanel` / `AudioSpectrumPhasePanel` / `FairlightMixerConsole` / `LoudnessMasteringPanel` / `VoiceCleanupPanel`）は変更しない。
- 共有ガード（`src/app/pointerImeGuards.ts` / `src/app/PrecisionSlider.tsx` 等）は変更せず再利用する。
- 自動テストは `dist/assets` の存在に依存しない（ビルド前 CI 環境で単独完結させる）。

## 既存の回帰契約（維持すべき前提）

- `fairlight-audio-rack.test.ts`: 対数周波数座標変換・6 バンド EQ 応答・コンプレッサー伝達曲線・リミッター天井保護・プリセット適用。
- `fairlight-ux-polish-194.test.ts`: 実タイムライン連動、タブ状態保持、2 段見出し（`fairlight-header-row-1` / `fairlight-header-row-2`）。
- `fairlight-audio-ops-583.test.ts`: 音声スタジオ専用 Undo/Redo・DSP コピー／貼付・カスタムプリセット管理・`stopPropagation` 二重 Undo 防止。
- `fairlight-3d-ipc-wire.test.ts`: FFmpeg DSP 書き出し・FFT スペクトラム実測 IPC 契約。
- `theme-contrast-552.test.ts` / `ux-v19-polish-617.test.ts`: ハードコード暗色背景排除、`!chainBypassed && eqBypassed ? "opacity-80" : ""` 契約、低透過無効禁止、`disabled:border ` レイアウト揺れ禁止、10px 以上（狭幅 GR メーター数値の `font-timecode text-[8px]` のみ既存除外）。

## 利用者シナリオ

### シナリオ 1: 狭い画面（390px）から大画面（1920px）まで上部操作帯と調整欄が重ならず見切れない

1. 制作者が Audio ワークスペースを開き、幅 1920px・1366px・390px のそれぞれでダーク配色・ライト配色の両方を表示する。
2. 通常表示（DSP ラック）に加え、390px 幅では次の状態も確認する。
   - `activeView === "mixer"`（ミキサーコンソール）表示時
   - `chainBypassed === true`（`fairlight-bypass-badge` 表示＋ボタン文言「バイパス中」へ伸長）時
   - 長い `targetOptions` ラベルおよび長い `boundClipSyncStatus.clipName` ラベル表示時
   - 外部出力ドロワー（`fairlight-rust-ipc-bar`）展開時、および結果／エラー文（長いファイルパス含む）表示時
3. 上部 2 段見出し（`fairlight-header-row-1` / `fairlight-header-row-2`）、試聴バー（`fairlight-preview-bar`）、操作バー（`fairlight-audio-ops-bar`）、EQ ラック見出し、ノイズゲート／コンプレッサー／リミッター調整列、EQ フィルタ種別／リバーブ室サイズボタン列を確認する。
4. **期待結果**:
   - どの幅・配色・状態でも `fairlight-rack-panel` および上部 2 段見出し・試聴バー・操作バー・EQ ラック・ダイナミクス欄に横方向はみ出し（`scrollWidth > clientWidth`）が発生しない。
   - `overflow-hidden` 内側での左右端見切れや負方向スクロール閉じ込めを見落とさないよう、各実操作要素・バッジの `getBoundingClientRect()` が親コンテナの `left >= parent.left - 1.5` / `right <= parent.right + 1.5` に収まり、かつ実操作要素同士の重なり面積がゼロである。
   - 390px 幅でビュー切替（DSP ラック / ミキサーコンソール）、全体バイパス、リセット、外部出力、ラック表示タブ 5 種（全体 / EQ / ダイナミクス / 空間・ノイズ / ピッチ・オート）をすべて操作できる。
   - 既存の `fairlight-header-row-1` / `fairlight-header-row-2` の 2 段構造は維持され、デスクトップ幅（1366px / 1920px）ではコンパクトな表示を保つ。

### シナリオ 2: 6 バンド EQ バンドノブの単一コミットドラッグ・中断復元・フォールバック監視・不要更新抑止

1. 制作者が 6 バンド EQ グラフ上でバンドノブ（例: バンド 4）を左ボタン・主ポインターでドラッグし、周波数・ゲインを変更する。
2. `setPointerCapture` が例外を投げる環境でも、`window` フォールバックの `pointermove` / `pointerup` / `pointercancel` 監視によりドラッグ追従と終了解放が完遂する。
3. **ドラッグ中の確定と復元**:
   - ドラッグ中の `pointermove` では下書き表示のみ更新し、履歴確定（`onChange`）を呼ばない。
   - 正常な `pointerup`（一致する `pointerId`）で変化がある場合のみ `{ immediate: true }` で 1 回だけ確定する。
   - 変化のないクリックや、通常有効時に開始位置と同一値へ戻した `pointerup` では `onChange` を呼ばない。EQ バイパス中にドラッグ操作して開始位置へ戻した場合も、ドラッグ後の最終 `eq.enabled` / 値を含め `haveEqBandsChanged(startChain, latestChain)` の結果に従って判定する（ただし、位置を動かさずクリックのみで離した場合は 0 コミット）。
   - `pointerup` での通常の捕捉解放に伴う `lostpointercapture` は、先に進行中参照を解除しているため二重処理や誤キャンセルを起こさない。
   - 右クリック／補助ボタン、または `isPrimary === false` の副ポインターではドラッグを開始しない。
   - 異なる `pointerId` の `pointermove` / `pointerup` / `pointercancel` は無視する。
   - 非有限座標（`NaN` / `Infinity`）や幅・高さ 0 以下の描画領域での `pointermove` は無視して値を壊さない。
4. **中断パスと復帰後操作**:
   - `Escape`（非 IME）、`window blur`、`pointercancel`、`lostpointercapture`、全体バイパス化（`chain.enabled` が `false` へ変化）、対象切り替え（`selectedTargetId` / `projectId` 変更）、ビュー／セクション切り替え（`dsp` → `mixer`、または `eq` 非表示）、外部からの `chain` 参照更新（カスタムプリセット適用・DSP 貼付・ストア Undo/Redo・自動正規化等）、アンマウントのいずれが起きても、進行中のドラッグを即座に破棄し、`draftEqChain` を解除し、ポインター捕捉と監視リスナーを解放し、`onChange` を 0 回で終える。
   - キャンセル後に再度バンドノブをドラッグして離すと正常に 1 回だけ確定する。
   - ドラッグ中に `Ctrl+Z` / `Cmd+Z` または `Redo`（`Ctrl+Shift+Z` / `Ctrl+Y`）を押したとき、進行中のドラッグを先に破棄し、後続の `pointerup` が Undo/Redo 結果を上書きしない。
5. **バイパス解除と無変化操作の区別**:
   - EQ 全体バイパス中またはバンド個別無効中に、フィルタ種別ボタン・バンド操作・矢印キー・ホイール・ダブルクリックで有効化を伴う操作を行った場合は必ず確定する。
   - HPF / LPF バンドはゲイン非対応のため、矢印上下キー（`ArrowUp` / `ArrowDown`）およびダブルクリックで `gainDb` を変更しない（有効化や周波数調整は許可し、すでに有効かつ変化がない場合は 0 コミット）。
   - すでに有効かつ同値のフィルタ種別ボタン再クリック、すでに有効かつ 0 dB のピーキング／シェルフバンドのダブルクリック、上限／下限到達済みの矢印キー／ホイール、すでに有効かつ同一室サイズのリバーブプリセット再クリックでは不要な `onChange` を発火させない。
   - `deltaY === 0` や非有限値のホイール入力は無視する。
   - 全体リセット・フラット初期化・EQ バイパス切替・マスタリングプリセット適用・A/B 切替の実行時は、進行中の EQ ドラッグを先に破棄する。
   - 連続調整の可能性がある全 15 個の未 `onCommit` `PrecisionSlider`（コンプのニー、リミッター 2、ノイズゲート 3、リバーブ 3、ディレイ 3、音程・再生速度 3）は、`onChange` に `{ immediate: false }`、`onCommit` に `{ immediate: true }` を渡して履歴氾濫を防ぎつつドラッグ終了時に確定する。

### シナリオ 3: IME 変換保護と LIFO Escape 順序・Q 値直接入力の下書き管理

1. 制作者がカスタムプリセット名入力欄、入出力音声ファイルパス入力欄、Q 値直接入力欄で日本語変換を行う。
2. **期待結果**:
   - `isComposing: true` または `keyCode === 229` の `Enter` / `Escape` では、確定・保存・フォーカス解除・親画面への伝播遮断を行わず IME に委ねる（特にカスタムプリセット名入力欄で IME 確定 `Enter` による誤保存が起きない）。
   - 変換確定後の非 IME `Escape` は、背後モーダルがある状況でも次の LIFO 順序で 1 段ずつ消費する。
     1. 進行中の EQ ドラッグがあれば破棄（0 コミット、親モーダルは閉じない）。
     2. テキスト／数値入力欄にフォーカスがあれば、テキスト入力欄は内容を保持してフォーカス解除（Q 値直接入力欄は未確定下書きを破棄して元値へ戻しフォーカス解除）。`stopPropagation` で親モーダル・ショートカットへ伝播させない。
     3. 外部出力ドロワー（`fairlight-rust-ipc-bar`）が開いていて実行中でない場合、結果／エラー表示が残っていればそれもクリアしつつドロワーを閉じる（ただし Space 再生等のグローバルショートカットはブロックしないため、グローバルモーダルスタックへは登録せずパネル内ハンドラで処理する）。
     4. 上記すべてが非アクティブな場合のみ親モーダルへ委譲する。
   - Q 値直接入力欄の振る舞い:
     - 入力中は下書き文字列を保持し、途中入力（`1.` や空文字、範囲外数値の入力途中）で即座に上書きスナップバックしない。
     - 全角数値（例: `１．５`）も `normalizeNumericDraftText` で正規化して解釈する。
     - 非 IME `Enter` または `blur` で有限値・範囲内へクランプし、変化がある場合（またはバイパス解除を伴う場合）のみ確定する。
     - 非数値文字列（例: `abc`）での `Enter` / `blur` は 1.0 や NaN にせず元の値へ 0 コミットで戻す。
     - 入力途中にバンド切替・対象／プロジェクト切替・外部 `chain` 更新・全体バイパス化が起きた場合、古い下書きを破棄し、別バンドや新対象へ `blur` 確定させない。
   - カスタムプリセット名入力欄は非 IME `Enter` で保存を実行し親へ伝播させない（空欄時はエラー表示）。IPC 入出力パス入力欄は非 IME `Escape` で内容を保持したままフォーカス解除し親へ伝播させない。

### シナリオ 4: 非同期 IPC・試聴開始・連打・対象切り替え・エラー表示の安全性

1. 制作者が外部出力ドロワーを開き、単独ファイル参照（入力／出力）・実音声 DSP 書き出し・実音声スペクトラム計測・リアルタイム試聴を実行する。
2. **期待結果**:
   - 同期ロック（`ipcBusyRef`）をファイル選択ダイアログ起動**前**から取得するため、書き出し・計測・単独ファイル参照ボタンの連打やダイアログ表示中の再クリックでも二重起動しない。
   - ファイル選択ダイアログがキャンセルされたときは同期ロックを確実に解放し、既存の結果・エラーを壊さず即座に再実行できる。
   - ファイル選択待機中に DSP 設定が変更された場合、書き出しとスペクトラム計測の**両方**で最新の DSP チェーン（`chainRef`）が使われる。
   - 待機中に別対象（`selectedTargetId`）または別プロジェクト（`projectId`）へ切り替えた場合、あるいはアンマウントした場合、遅れて返ってきた成功・失敗結果で新しい対象の状態（スペクトラム・実測メトリクス・結果サマリー・エラー表示・パス入力）を上書きしない。
   - 試聴開始の競合（「開始1 → 停止 → 開始2 → 開始1 の遅れた失敗」）で世代番号を照合し、古い失敗が新しい再生状態やエラー表示を汚染しない。また試聴音源切替（`setPreviewSource`）の失敗も握りつぶさず警告表示する。
   - 試聴開始／切替失敗（`fairlight-preview-status` 内のエラー要素自体）・プリセット保存失敗（空名など）・DSP 貼付失敗（同一対象 / 空クリップボード）・IPC 失敗は、成功色（緑）ではなく警告色（赤）かつ `role="alert"` で通知する。成功メッセージは `role="status"` で表示する。
   - 対象やプロジェクトを切り替えたとき、前の対象向けの操作結果メッセージ（トーン含む）・IPC 結果サマリー・`ipcMeasuredMetrics`・IPC エラー・計測由来 `liveSpectrumBars`・`liveLoudness`（累積器含む）・`previewError` をクリアする。
   - 削除等で存在しなくなった `selectedCustomPresetId` は空文字へ戻す。

### シナリオ 5: ダーク配色・ライト配色双方の WCAG AA 視認性と無効状態の統一

1. 制作者がダーク配色およびライト配色で Fairlight ラックパネル全体を表示する。
2. **期待結果**:
   - 6 バンド EQ グラフの周波数軸ラベル・dB 軸ラベルは暗面プロット枠（`#13161b`）外側の `--bg-subbar` 上に配置される前提で、ハードコード暗色／薄灰色ではなくセマンティックトークン（`var(--text-muted)` / 0 dB は `var(--text-primary)`）を使い、ダーク・ライト双方の背景（`--bg-subbar`）に対してコントラスト比 4.5:1 以上を満たす。
   - EQ グラフの軸ラベルおよびバンド番号テキストは `fontSize="10"` 以上とし、バンド番号が丸内に見切れず収まるよう円半径（選択時 `8.5` / 非選択時 `7.5` 等）を確保する。全 6 バンド色に対する番号文字コントラスト（有効時 `#101216`、無効時 `opacity={0.55}` の丸上の `#9aa0ad` 合成背景含む）が 4.5:1 以上であることを確認する。
   - 上部テレメトリーバーの VU メーター溝および GR メーター溝は `bg-[var(--meter-track-bg)]` を使い、ライト配色で白／薄青背景に埋もれない（1.10:1 の低コントラストを解消）。
   - 全体バイパス時に無効化される全ボタン・入力（バンド有効切替、フィルタ種別、Q 値直接入力、ノイズ除去モード、リバーブ室サイズ、Ping-Pong 切替、ピッチ維持切替）は `disabled:opacity-100` とセマンティック無効トークン（`disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:border-[var(--select-border-disabled)]`）＋基底 `border border-transparent`（既存枠線あり要素はそのまま）を使い、レイアウト揺れなく十分な明暗差を保つ。
   - `theme-contrast-552.test.ts` および `ux-v19-polish-617.test.ts` の全契約（`!chainBypassed && eqBypassed ? "opacity-80" : ""`、`disabled:border ` 禁止、狭幅 GR メーターの `font-timecode text-[8px]` のみ既存除外）を引き続き満たす。
