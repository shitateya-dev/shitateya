# 利用者シナリオ: 多層カメラ・トラックマット・速度ランプ・シーケンス切替・再生キャッシュ診断の操作安全性・視認性・レスポンシブ保証（Issue #831）

## 対象者・利用状況

映像制作者が動画タイムライン上で、多層カメラ＆ピント調整、トラックマット、速度ランプ、シーケンス／複合クリップ切替バー、再生キャッシュ診断の 5 つのスタジオ画面を操作する場面を対象とする。Dark / Light 両テーマ、および 390×844（スマホ）・1366×768（ノート PC）・1920×1080（大画面）の各画面幅で、誤閉鎖・入力消失・操作残留・連打競合・読みづらさ・横はみ出しなく編集を完結できることを保証する。

### 対象 5 ファイル（進行中 PR #809〜#830 と完全非重複・Rust 変更ゼロ）

| 分類 | 対象ファイル |
| :--- | :--- |
| 多層カメラスタジオ | `src/features/timeline/DepthCameraStudioModal.tsx` |
| トラックマットスタジオ | `src/features/timeline/TrackMatteStudioModal.tsx` |
| 速度ランプパネル | `src/features/timeline/SpeedRampPanel.tsx` |
| シーケンス・複合クリップバー | `src/features/timeline/CompoundSequenceBar.tsx` |
| 再生キャッシュ診断パネル | `src/features/timeline/PreviewCacheDiagnosticsPanel.tsx` |

※ 共通ガード・既存ヘルパー（`src/app/studioCanvasPointerGuards.ts`、`src/app/modalFocusGuards.ts`、`src/app/pointerImeGuards.ts`、`src/app/useStudioShortcuts.ts`、`src/app/PrecisionSlider.tsx`）および Rust / Tauri 側は一切変更せず、既存公開 API を再利用する。

### 調査で確認された実不具合（`origin/main` = `7abb9b6` 時点）

1. **`DepthCameraStudioModal.tsx`**
   - 背景閉鎖ガードが `useStudioBackdropCloseGuard` のみで、`onMouseUp` および `pointercancel` / `window blur` 時の mouse フラグ無効化・案件切替時リセットを持つ `createDualBackdropCloseGuard` に未統合。
   - `registerModalEscapeHandler` が即 `onClose` を呼び、進行中スライダー中断 → モーダル内テキスト入力欄の blur → モーダル閉鎖の LIFO 順序を守っていない。
   - 再生タイマーが `[durationMs, open, playing, studio]` に依存し、毎ティックの `playheadMs` 更新で `setInterval` を再生成する（または参照非更新時に古い `playheadMs` を読み続ける）。また案件切替時に再生停止と未確定スライダードラッグ破棄が走らない。
   - タブ／選択クリップ切替時の `cancelSliderDrag()` が `suppressTrailingChanges` を有効にせず、後続 `change` が新対象へ誤反映しうる。
   - 上面奥行き図 SVG の目盛・ラベル文字が `fontSize="9"` / `"9.5"`（10px 未満）で、ラベル背景ピル高さも 13px と窮屈。
   - 外側余白 `p-4` およびリセットボタン `ml-auto` が 390px 幅で詰まりやすい。

2. **`TrackMatteStudioModal.tsx`**
   - 背景閉鎖ガードが `useStudioBackdropCloseGuard` のみで `createDualBackdropCloseGuard` 未統合（`onMouseUp`・`pointercancel`/`window blur` 両フラグ無効化・案件切替時リセットなし）。
   - `registerModalEscapeHandler` が即クローズしており、LIFO（進行中スライダー中断 → 入力欄 blur → 閉鎖）未対応。
   - 再生タイマーが毎ティック再生成／古い `playheadMs` 参照の問題を抱え、案件切替時に再生停止・ドラフト破棄がない。
   - 対象切替時の `cancelSliderDrag()` が `suppressTrailingChanges` 未指定。
   - ヘッダーおよび表示切替バーに `flex-wrap` がなく、390px 幅で横はみ出し・圧迫が生じる。
   - エラー通知（`role="alert"`）が `text-[var(--status-danger)]` / `bg-[var(--bg-surface)]` で、Dark テーマのコントラスト比が WCAG AA（4.5:1）未満。

3. **`SpeedRampPanel.tsx`**
   - 速度ポイント行の数値入力欄・イージングボタン・削除ボタン・時間ジャンプボタン、およびフリーズ行の数値入力欄・削除ボタンに `disabled={disabled}` が付いておらず、`disabled={true}` 時にもキーボードから操作・変更できる。
   - 全 3 種の数値入力欄（静止時間・速度倍率・フリーズ静止時間）に IME 変換ガード（`isImeComposingStudioKey`）および Esc 編集離脱（値保持・伝播抑止）がない。
   - グラフ操作の `clientToSpeedRamp` が非有限の座標・ゼロ幅矩形を明示的に弾かず、`onCancel` 時に `lastMoveEventRef` を初期化していない。
   - `actions.updatePoint` / `actions.updateFreeze` / `setInterpolation` が非有限値や同一値の再選択（no-op）でも `onChange` を呼ぶ。
   - SVG の速度目盛・時間目盛・フリーズ帯ラベルが `fontSize="8"` / `"7.5"`（10px 未満）で、目盛色 `#767e8e`（`#15181e` 上）が 4.5:1 未満。
   - 一部行背景が半透明（`bg-[var(--bg-canvas)]/60`, `/80`）で、狭幅時に下部バー・フリーズ追加行・速度点行・フリーズ行に `flex-wrap` が不足している。`opsStatusMessage` に `role="status"` が未付与。

4. **`CompoundSequenceBar.tsx`**
   - シーケンス名変更 `<input>` に `autoFocus`・`isImeComposingKeyEvent` ガード・`preventDefault`/`stopPropagation` がなく、日本語変換中の Enter / Esc で誤確定・誤破棄が起きるほか、Esc 時の `onBlur` による誤確定、Enter 確定直後の `onBlur` による二重発火、元名と同一時の no-op 呼び出しが発生する。
   - プリセットメニューが Esc や外側クリックで閉じず、閉鎖の LIFO 順序（メニュー閉鎖をモーダルやグローバル操作より優先）が守られていない。
   - 9px 文字（`text-[9px]`）が 7 箇所残存している。
   - 無効ボタン（ネスト・展開）に `disabled:opacity-100` が未指定。
   - 上段バーとパンくずナビに `flex-wrap` がなく、390px 幅で右側操作群が左側タブ領域を押し潰すか横はみ出しする。プリセットメニュー幅 `w-[290px]` も狭幅配慮が必要。エラー通知の `truncate` により長文理由が途中で切れる。

5. **`PreviewCacheDiagnosticsPanel.tsx`**
   - `role="dialog"` に `aria-modal="true"` がなく、`createDualBackdropCloseGuard`（背景押下・解放制御）も `registerModalEscapeHandler`（Esc 閉鎖と背景ショートカット遮断）も未接続。
   - `onReinspectCache` / `onRunBenchmark` が非同期処理・連打・閉鎖後／アンマウント後の遅延応答に対して保護されておらず、処理中の誤閉鎖防止や `role="alert"`（失敗）／`role="status"`（成功）の状態分離がない。
   - ヘッダーに `flex-wrap` がなく、390px 幅で見出し・バッジ・操作ボタンが圧迫・はみ出しを起こす。プロファイル切替ボタンに `aria-pressed` が未付与。

## 通常の入口と一連の利用経過

### シナリオ 1: 背景クリック誤閉鎖防止と LIFO Escape 順序（多層カメラ・トラックマット・キャッシュ診断）
1. 利用者が各モーダルを開く。
2. 背景を押下したままダイアログ内または外側へずらして離した場合、および副ボタン（右・中ボタン）押下、`pointercancel`、`window blur`、別 `pointerId` の解放、再オープン／案件切替を挟んだ場合、モーダルが閉じないこと。
3. 同一の主ボタン `pointerId` で背景を押下・解放した場合（またはマウスフォールバックの対となる押下・解放）にのみ **1 回だけ** 閉じること。
4. モーダル内で `Escape` を押した際、①進行中スライダードラッグがあればその取消と復元のみ（確定 0 回・モーダル開維持）、②テキスト／数値入力欄にフォーカスがあれば編集離脱（blur・値保持・モーダル開維持）、③内側メニュー／ポップオーバーが開いていればその閉鎖のみ、④いずれでもなければモーダル閉鎖、の順で動作すること。`<select>` フォーカス時の Escape はブラウザ操作へ譲ること。

### シナリオ 2: 速度ランプ SVG ドラッグ・スライダー下書き・数値入力 IME 保護・無効化完全遮断
1. 利用者が速度ランプの SVG 速度点を主ボタンでドラッグすると、ドラッグ中は下書きプレビューのみ更新され、離した時点で **1 回だけ** 確定すること。副ボタンや別 `pointerId` は無視され、`setPointerCapture` 失敗時も `window` リスナーで追従・確定／中断できること。
2. `Escape` / `window blur` / `pointercancel` / `lostpointercapture` / `disabled=true` 化 / `clipId` 切替 / アンマウント時には未確定ドラッグを破棄・復元し、確定呼び出しが **0 回** であること。非有限座標・移動なし解放・同一値再選択も余計な確定を発生させないこと。
3. `disabled=true` 時、速度点行・フリーズ行を含む全操作要素（ボタン・数値入力欄）が `disabled` 属性と不透明無効色トークン（`disabled:opacity-100`・`disabled:bg-[var(--select-bg-disabled)]`）を持ち、キーボード操作も遮断されること。
4. 静止時間・速度倍率・フリーズ静止時間の数値入力欄で、日本語 IME 変換中（`isComposing: true` / `keyCode: 229`）の Enter / Esc は誤確定・誤破棄にならず、非変換 Esc は伝播を止めて入力欄から離脱すること。

### シナリオ 3: 多層カメラ・トラックマットのスライダー下書き・再生タイマー・案件切替安全
1. スライダー操作中はプレビュー表示と数値のみが更新され、解放時に 1 回だけ確定し、中断・閉鎖・タブ／クリップ／案件切替時には `suppressTrailingChanges` 付きで破棄されて後続 `change` が新対象へ誤反映しないこと。
2. 再生 ON で時刻が滑らかに進み、毎ティックのタイマー再生成や古い `playheadMs` 停止が起きず、モーダル閉鎖・案件切替・アンマウント時に必ず停止・解除されること。
3. トラックマットのエラー表示（`role="alert"`）は Dark / Light 双方で十分なコントラスト（4.5:1 以上）を確保する。

### シナリオ 4: シーケンス名変更の IME・重複確定防止とプリセットメニュー閉鎖
1. アクティブシーケンスのダブルクリックまたは鉛筆ボタンで編集欄へ自動フォーカスが移り、日本語変換中の Enter / Esc は変換操作を妨げず確定・取消を行わないこと。
2. 非変換 Enter での確定時、直後の `onBlur` で重複発火せず、前後空白除去後に元名と同じなら `onRenameSequence` を呼ばないこと。
3. 非変換 Esc での取消時、`onBlur` で誤確定せず、イベント伝播を止めて元の名前を保つこと。アクティブシーケンス切替時には編集中ドラフトを破棄すること。
4. プリセット追加メニュー展開中に Esc またはメニュー外クリックを行うと、メニューだけが閉じ、モーダル閉鎖やグローバル操作へ漏れないこと。

### シナリオ 5: キャッシュ診断の連打防止・遅延応答保護・状態分離
1. 再点検や基準実行が進行中（非同期処理含む）に連打しても二重実行されず、進行中は背景クリック・Esc で誤閉鎖しないこと。
2. 処理完了メッセージは `role="status"`、失敗メッセージは `role="alert"` で区別表示し、画面閉鎖・アンマウント・案件切替後に遅れて解決・拒否された応答が状態を上書きしないこと。
3. プロファイル切替ボタンに `aria-pressed` が反映され、見出し・バッジ・操作ボタンが閉鎖時の後始末を含め正しく同期すること。

### シナリオ 6: Dark / Light WCAG AA 視認性と 390px〜1920px レスポンシブ保証
1. 5 コンポーネントすべての UI 文字・SVG 目盛・バッジ・ラベルが **10px 以上** であり、Dark / Light 双方で 4.5:1 以上のコントラスト比を満たすこと。
2. `disabled:opacity-<100` および半透明の行背景による可読性低下を残さず、`flex-wrap` と最小幅確保により 390×844・1366×768・1920×1080 の全サイズで横はみ出し 0px・見出し要素の重なり 0 件・コンソール／ページエラー 0 件であること。

## 外部から観測する完了条件

1. 既存の全関連テスト（`depth-camera-496`・`track-matte-497`・`speed-ramp-retime`・`speed-ramp-wire`・`timeline-compound-bar-wiring`・`timeline-compound-multi`・`cache-integrity-504`・`smart-render-cache-416`・`light-theme-contrast-533`・`studio-canvas-manip-qa-692`・`ux-v17`〜`ux-v25`）が変更なし・回帰ゼロでパスすること。
2. 新規の `createRoot` + `act` 実 DOM 行動テスト（`src/scenarios/ae-premiere-studio-qa-831.test.ts`、`dist/assets` 非依存）でシナリオ 1〜6 の各分岐・境界条件を検証しパスすること。
3. `python3 scripts/arch-check.py`・`pnpm typecheck`・`pnpm lint`・`pnpm build` がすべて成功すること。
4. ヘッドレス Chrome での修正前後スクリーンショット比較（`1920x1080`・`1366x768`・`390x844`、Dark & Light）で、横はみ出し 0px・重なり 0 件・コンソール／ページエラー 0 件・SVG 10px 以上を確認し、赤枠・吹き出し付き画像を PR 本文へ添付すること。
