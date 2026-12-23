# 利用者シナリオ：被写体追従・手ブレ補正画面とミキサーコンソールの UI/UX 品質強化（Issue #1193）

## 対象と非回帰契約

- 対象画面：
  1. 被写体追従・手ブレ補正画面（`MotionTrackingPanel`）
  2. ミキサーコンソール（`FairlightMixerConsole`）
- 対象利用者：映像・音響担当者（編集者・MA 担当者）
- 維持する既存契約：
  - `MotionTrackingPanel`：高コントラスト・`text-white` ゼロ・`#111317`/`#f08c5a`/`#5eb3f6`/`text-[var(--text-muted)]`/`rgba(` ゼロ・削除ボタン `aria-label` の内部 ID（`ov_*`）非露出（#560）、18 項目自作レシピ・A/B 比較・最大 50 段専用履歴・JSON パック（値内制御文字のサニタイズ受理・重複 3 方針・内部 ID 非露出）（#890 / #887）、部分区間手動補正（#487）、`enabled:hover:brightness-*` 統一・単一「重複時の扱い」ラベル
  - `FairlightMixerConsole`：途中取消・日本語入力保護・明暗視認性・狭幅表示（#770）、10px 以上目盛・明暗統一（`#14161a`/`#1b1e24`/`meter-well-bg`/`text-[var(--text-muted)]`/`opacity-50`/`opacity-80` ゼロ、`disabled:opacity-100` 徹底、`enabled:hover:brightness-*` 統一）・独自シーン・2 案比較・3 形式共有（値内制御文字のサニタイズ受理・重複 3 方針・単一「重複時の扱い」ラベル）（#1026）、タイムラインミキサー非回帰（#1093）、フェーダー/パン direct manipulation・VU LED 消灯契約
- 対象外（非接触・API 互換維持）：`motionTrackingPresetStore.ts`、`motionTrackingMath.ts`、`fairlightMixerScenesStore.ts`、`fairlightMixerModel.ts`、`theme.css`、親パネル（`EffectsInspectorTab.tsx` / `FairlightRackPanel.tsx`）、Rust エンジン。`FairlightMixerConsole` への新規必須 prop 追加（`disabled` prop 等）は行わず、2 コンポーネント内に閉じて安全化する。

## シナリオ 1：狭幅（390px / 1280px）＆明暗両テーマの視認性・はみ出しゼロ・Escape 競合ゼロ

- **目的**：ノート PC や狭い画面・ライト／ダークどちらの配色でも、ボタンや入力欄が崩れず操作でき、背後モーダルとの `Escape` 競合やエラー見逃しを起こさない。
- **操作と期待結果**：
  1. `1920×1080`・`1280×800`・`390×844` × Dark / Light 両配色で両画面（ドロワー展開時を含む）を確認したとき、ドキュメント横はみ出しゼロ、10px 未満文字（`text-[<10px]`）ゼロ、上記禁止色／禁止トークン／裸 `hover:brightness-*` ゼロ、`disabled:opacity-100` 徹底、「重複時の扱い」が各コンポーネント厳密に 1 件、`ov_*` の `aria-label` 非露出を維持する。
  2. `MotionTrackingPanel` のエラー通知（`tone === "error"`）および `FairlightMixerConsole` のシーン／共有／操作エラー通知は `role="alert"` で通知され、通常成功・案内通知（独自シーン 0 件警告を含む）は `role="status"` で区別される。
  3. 狭幅時に追従パネルの操作ボタン群・共有操作ボタン群、およびミキサーのシーン名／メモ／検索欄が画面外へはみ出さず押下できる。`MotionTrackingPanel` の検索解除ボタン（`tracking-recipe-search-clear`）は `disabled` 時に確実に無効化される。`FairlightMixerConsole` にはシーン検索解除ボタン（`mixer-scene-search-clear`）を備える。
  4. **ドロワー／モーダル `Escape` 競合保護**：
     - ドロワーがすべて閉じている状態（かつ入力欄フォーカス外）では、エラー通知が残っていてもパネル側 `Escape` は `preventDefault()` / `stopPropagation()` を呼ばず親モーダルへ素通しする。
     - `<select>` フォーカス中やドラッグ操作中はパネル側のドロワー閉鎖 `Escape` が割り込まない。
     - 入力欄フォーカス中の `Escape` は該当入力欄の下書き復帰のみを行い、開いているドロワーは閉じない。
     - ドロワーが開いている状態で入力欄フォーカス外・非 IME・非 repeat の `Escape` を押したときは最前面の 1 枚のみ閉じる（`MotionTrackingPanel` は `shareOpen` → `recipesOpen` の順、`FairlightMixerConsole` は開いている `isShareOpen` / `isScenesOpen` / `isCompareOpen`）。常時モーダルブロッキング登録（`registerModalEscapeHandler`）は行わず、他ショートカットを阻害しない。

## シナリオ 2：IME 変換中と長押し（`e.repeat === true`）の誤操作保護

- **目的**：日本語変換の確定・取消やキー長押しによって、意図しない保存・削除・リセット・値ジャンプ・ドロワー閉鎖が走らないようにする。
- **操作と期待結果**：
  1. 両画面の全テキスト／数値入力欄（手動補正の開始・終了時刻、レシピ名・メモ・検索、シーン名・メモ・検索、共有 JSON 欄）および `PanRotaryDial`・`VerticalDbFader` で、`isComposing: true` / `nativeEvent.isComposing: true` / `keyCode: 229` / `nativeEvent.keyCode: 229` の `Enter`・`Escape`・`Delete`・`Backspace`・`0`・`Home`・`End`・`Arrow*` を送ったとき、確定保存・ドロワー閉鎖・下書きリセット・誤削除・値変更が一切発生しない。非 IME・非 repeat 時にレシピ名/メモ・シーン名/メモで `Enter` を押した場合は保存が実行される。
  2. `PanRotaryDial` で `e.repeat === true` の `0`・`Home`、`VerticalDbFader` で `e.repeat === true` の `0`・`Home`・`End` を送ったとき、リセットや最小／最大ジャンプが発火しない（`Arrow*` の repeat 微調整は継続可能）。
  3. 両画面の主要操作ボタン・削除ボタン（手動補正追加/削除/全解除、レシピ保存/削除、追跡実行/焼き付け、リセット、シーン保存/削除、Undo/Redo、Mute/Solo 解除、0dB 初期化、ピーククリア）への `keydown`（`Enter`/`Space`, `repeat: true`）で `preventDefault()` を行い、連続実行・二重保存・二重削除・連続リセットを防ぐ。また入力欄およびパネルの `Escape` でも `e.repeat === true` を抑止する。

## シナリオ 3：全数値・テキスト入力の下書き保持、`aria-invalid`＋`role="alert"`、検索境界耐性

- **目的**：誤入力を無言で丸めたり消したりせず、何が問題かを画面上で示し、直前の正しい状態を保つ。
- **操作と期待結果**：
  1. `MotionTrackingPanel` の手動補正「開始時刻 (ms)」「終了時刻 (ms)」は `type="text" inputMode="numeric"` で生文字列下書きを保持する。前後空白 trim 後、厳密非負整数（`/^\d+$/`）かつ `0 <= v <= Math.round(trackDurationMs)` のみ有効とし、空文字・`"abc"`・`"NaN"`・`"Infinity"`・`"500.5"`・`"-10"`・`"-0"`・`"+100"`・`"1e2"`・上限超過・制御文字（`"\u0007"` 等）が入力されたとき、下書きを表示したまま対象欄に `aria-invalid="true"` と `role="alert"` を出し、`onManualOverridesChange` へ不正値を送らない（`clipDurationMs` 未指定時は `trackDurationMs` を上限に使用）。
  2. 不正下書きのまま再フォーカスしても下書きおよびフォーカス前の有効値は上書きされず、`blur` で直前有効値へ、`Escape`（`blur` 非伴含む）で直前有効値へ復帰し、`aria-invalid` とエラー表示が解除され、直後の次回編集が阻害されない。
  3. 不正下書きが残っている状態、または開始時刻 > 終了時刻の状態で「この区間の手動補正を追加」を押したとき、無言で入れ替えず `role="alert"` と `aria-invalid="true"` で追加を拒否する（`start === end` の 0ms 区間は既存正規化仕様と整合し許可）。
  4. レシピ名（UTF-16 `.length` 上限 60 許可 / 61 拒否）・レシピメモ（上限 200 許可 / 201 拒否）・シーン名（上限 40 許可 / 41 拒否）・シーンメモ（上限 120 許可 / 121 拒否）で、空白のみ（保存時）・既定名衝突（保存時）・制御文字混入・上限超過時は該当欄のみに `aria-invalid="true"` と `role="alert"` を表示し、入力下書きと既存データ・`localStorage` を無変更に保つ。
  5. レシピ検索欄は制御文字混入または 120 文字超、シーン検索欄は制御文字混入または 40 文字超（既存ストア切り詰め基準に整合）で `aria-invalid="true"` と `role="alert"` を表示しつつ直前の有効フィルタ結果を維持しアプリを落とさない。ワンクリック解除ボタンで通常表示へ戻れる。

## シナリオ 4：プリセット／シーン JSON 入出力の厳密検証・保存失敗検知・出力例外保護

- **目的**：壊れた・悪意ある・過大な設定パックや保存・共有出力失敗によって、保存データやメモリ・画面操作性が壊れないようにする。
- **操作と期待結果**：
  1. 両画面の JSON 取り込みにおいて、全体が空白のみ（`raw.trim().length === 0`）の入力はサイズに関わらず「空入力」エラーとする。非空白で **UTF-8 バイト長 > 1,048,576 bytes（1 MiB）**（`1,048,576` 許可 / `1,048,577` 拒否、非空白 10B＋空白 1.5 MiB も拒否）の入力をサイズ超過理由の `role="alert"`＋`aria-invalid="true"` で確実に拒否する。
  2. JSON 構文破損、トップレベル非オブジェクト（配列・数値・文字列・`null`）、スキーマ／バージョン不一致、配列欠落、**総ノード数（オブジェクト／配列／プリミティブ合計）> 10,000**（`10,000` 許可 / `10,001` 拒否）、**ネスト深さ > 24**（`24` 許可 / `25` 拒否・反復走査でスタック溢れ `RangeError` を防止）、`Object.keys` / `Object.prototype.hasOwnProperty.call` 基準の**プロトタイプ汚染キー（`__proto__` / `constructor` / `prototype`）**、および**オブジェクトキー内の制御文字（`\u0000`–`\u001f` / `\u007f`）** をパック全体で原子的拒否し、`role="alert"`＋`aria-invalid="true"` を表示し、既存レシピ／シーンと `localStorage` を一切変更しない。なお **値（`name`/`note`/`memo`）内の制御文字**は #887 / #1026 契約どおりサニタイズ受理する。
  3. 各要素直下に非空文字列の `id` があり同一パック内で重複（trim・小文字化比較）している場合はパック全体を原子的拒否し `role="alert"` を表示する（`id` なしの正規パックは通過し #887 契約を維持）。同一パック内の重複名（trim・小文字化比較）は #887 / #1026 の `skip`/`overwrite`/`rename` 契約を維持しつつ、重複名を含む旨を `role="status"` の案内で通知する。整形済み正規 JSON パックは誤エラーなく取り込める。
  4. **保存失敗の検知**：`FairlightMixerConsole` は `saveMixerScenes` が `false` を返したとき `role="alert"` で保存失敗を表示し、React state `scenes` を変更しない。`MotionTrackingPanel` はレシピ保存・お気に入り切替・削除・JSON 取込の保存後に `localStorage` を読み戻して反映失敗（容量超過や書込例外等）を検知したとき `role="alert"` を表示し、画面上の `customRecipes` を直前状態へ維持する。
  5. **クリップボード例外保護**：両画面の共有コピーで、`navigator.clipboard.writeText` の非対応・Promise reject・同期例外すべてにおいて「コピーしました」等の成功表示を絶対に出さず、`role="alert"` で失敗理由を表示する。
  6. **ダウンロード例外保護**：`FairlightMixerConsole` の書出（Markdown / CSV / JSON）で、`Blob` / `URL.createObjectURL` 非対応または例外 / `appendChild` 例外 / `anchor.click()` 例外 / `removeChild`・`revokeObjectURL` 例外が起きても、`finally` で接続済み `<a>` の削除と生成済み URL の即時解放を行い、`role="alert"` で失敗理由を表示する。失敗時も `shareText` に生成内容を保持し手動コピー可能とする。

## シナリオ 5：同期／非同期操作別ロック（Undo 二重積載防止）とコールバック例外可視化

- **目的**：ボタン連打による二重適用・履歴重複積載や、別操作の巻き添え抑止、コールバック・非同期解析の失敗見逃しを防ぐ。
- **操作と期待結果**：
  1. 操作別ロックは `(op, targetId)` 単位のマイクロタスクロックとし、同一ティックでの同一操作連打（`MotionTrackingPanel`: タブ切替・コピー・貼付・Undo/Redo・案 A/B・ドロワー開閉・レシピ保存/適用/固定/削除・JSON 書出/取込・評価方式/サブピクセル/追従対象・手動補正追加/有効切替/削除/全解除・追跡実行/焼き付け・手ブレ補正モード/カーネル/ロック/クロップ/ON-OFF・リセット、`FairlightMixerConsole`: Undo/Redo・案 A/B 記録/呼出・ドロワー開閉・シーン保存/呼出/固定/削除・出力形式切替・JSON 取込/書出・ダッキング切替・Solo/Mute 解除・0dB 初期化・ピーククリア・トラック追加・バス選択・各ストリップの Mute/Solo/DIM/DSP バイパス）を 1 回へ抑止して Undo 履歴二重積載を防ぐ一方、**同一ティックの別操作（例：別トラック A/B の Mute、タブ切替とコピー）は両方実行される**こと。
  2. 非同期操作（`onAnalyzeRealMotionTrack` / `onAnalyzeRealStabilization` / クリップボードコピー）は操作別実行中ロックで多重発火を防ぎ、成功・失敗・アンマウント時を安全に処理し、`finally` で必ずロックを解除する。同期コールバック例外後も同一操作のロックが解除される。
  3. 同期／非同期のコールバックが例外を投げた（または Promise が reject された）場合、画面をクラッシュさせず未処理拒否も残さず、`role="alert"` で失敗理由を表示する。`FairlightMixerConsole` の非制御モードで `onChange` が例外を投げた場合は、`internalState` および `internalHistory` を変更せず直前状態へロールバックする。

## シナリオ 6：対象クリップ／状態切替時の文脈維持と専用 Undo/Redo 整合

- **目的**：編集中に外部更新が走っても下書きや専用履歴が消えず、別対象へ切り替えたときは前対象の履歴やエラーを持ち越さない。
- **操作と期待結果**：
  1. `MotionTrackingPanel` で同一 `scopeKey` のまま親から別 props 更新が届いたとき、編集中の開始／終了時刻ドラフト・レシピ名／メモ・検索語・エラー状態が勝手に消されない。
  2. `MotionTrackingPanel` で連続 Undo / Redo 後に遅延・重複・順不同な制御親の反映エコーが届いても専用 Undo/Redo 履歴が誤って空にならない一方、無関係な外部値更新が届いたときは従来どおり専用履歴がクリアされる。
  3. `MotionTrackingPanel` の `scopeKey` が別クリップへ切り替わったとき、前クリップの専用 Undo/Redo 履歴・A/B スロット・エラー表示・解析結果（`internalTrackResult`）・焼き付け件数表示（`lastBakedCount`）・開始／終了時刻の下書きとフォーカス前有効値を初期化し、新クリップの `currentLocalTimeMs` / `clipDurationMs` 文脈へ安全に同期する（`clipDurationMs` 未指定・0・負値時も安全クランプ）。
  4. `FairlightMixerConsole` のローカル Undo/Redo は `<StrictMode>` 配下でも 1 操作につき `onChange` を厳密に 1 回だけ発火させ（state updater 内副作用排除）、外部 `state` 更新時に編集中のシーン名・メモ・検索語・エラー表示を壊さない。
