# 利用者シナリオ：ソースモニター・レイヤースタイル・ゆがみ補正の実務品質と操作安全化（Issue #955）

## 対象と前提
- 対象画面：`SourceMonitorPanel`（ソースモニター）、`LayerStylesPanel`（レイヤースタイル）、`LiquifyPanel`（ゆがみ補正）
- 変更範囲：上記 3 パネルのみに限定し、共有ヘルパー（`studioCanvasPointerGuards.ts`・`pointerImeGuards.ts` 等）および各ストア／エンジン・他画面は変更しない。
- ボーイスカウト整理判断：各パネルは 1,400〜1,650 行規模だが、構造分割は本丸の不具合修正と独立した既存構造負債であるため本 PR へ混ぜず、局所対応で完結させる。
- 既存契約保護：`ux-v23-polish-641`（`source-monitor-audio-stage` の常時暗ステージ内 `--canvas-hud-*` 継続・`disabled:border-*` の通常時 `border` 予約・`text-[var(--status-danger)]` 禁止）、`ux-v25-polish-649`、`source-monitor-logging-903`（`重複時の扱い` 単一・`enabled:` 無し `hover:brightness-*` 禁止）、`liquify-presets-914`（`リセット` 単一・`liq_|custom_|preset_` 非露出）、`layer-styles-presets-ops-690`（`lstyle_` 非露出・既定文言・ストア側クランプ契約維持）、`responsive-studio-qa-754`、`source-monitor-3pt-313` の全契約を維持する。

## シナリオ 1：ソースモニターの 3 点編集多重実行防止・リサイズ追従・素材切替隔離・正直な通知
1. **3 点編集の連打保護（ボタン／F9・F10 キー共通）**：`executeSourceThreePointEdit` 自体にモジュール共有の実行中ロックを持たせる（`ProgramMonitor` からの `F9`/`F10` 直接呼び出しとパネル内ボタン押下の併用を排他）。処理完了まで 2 回目以降を安全に抑止し、抑止時は成功トーストを出さず `null` を返す。同期例外・非同期失敗を問わず `finally` で必ずロックを解放し、連続呼び出しテストや次回操作にロックを残留させない。
2. **シークバー／音声波形ドラッグ中のリサイズ追従**：ドラッグ開始時に実際に押下された要素（`source-monitor-scrub-bar` または `source-monitor-audio-stage`）の参照を保持し、`pointermove` / `window` `pointermove` のたびに当該要素の `getBoundingClientRect()` を再取得して再生位置を追従させる。`rect.width <= 0` やドラッグ中の `durationMs <= 0` 変化時は更新を安全にスキップ／中断し、Escape・`pointercancel`・`lostpointercapture`・`blur`・アンマウント・素材切替時に押下前位置復元と要素参照破棄を行う。
3. **素材切替時の下書き・開閉状態の隔離**：素材 A から素材 B へ切り替えた際、素材 A の区間名・メモ・検索語・共有テキスト・案内メッセージを破棄し、誤って素材 A の共有データを素材 B へ取り込まないようにする。素材が未選択（`null`）になった際は、区間控え・ロギング共有ドロワーを閉じて無効状態と一致させる。
4. **区間控え操作の履歴・通知の正確さ**：存在しない控えの削除や、追加・上書きが 0 件だった JSON 取り込みでは不要な Undo 履歴記録や保存を行わない（ただしスキップ・無効件数を含む結果通知は必ず返す）。エラー通知（`tone: "error"`）は `role="alert"` で通知し、成功／警告通知は `role="status"` を維持する。
5. **クリップボードコピーの正直な通知と競合防止**：共有テキストのコピーで `navigator.clipboard.writeText` が未定義または失敗した際、成功を装わず `role="alert"` で失敗と手動コピー案内を返す。世代番号と対象 `assetId` を照合し、素材切替や同一素材での連打を跨いだ古いコピー完了／失敗通知で最新表示を上書きしない。
6. **入力欄の IME／repeat／LIFO Escape 保護（グローバルショートカット遮断防止）**：区間控えの入力欄（名前・メモ）で Enter 確定する際は IME 変換中（`isComposing` / `keyCode === 229`）とキー長押しリピート（`repeat`）を無視する。`isStudioBlockingModalOpen()` による全体ショートカット（`Space`・`Cmd+Z` 等）の誤遮断を避けるため、LIFO Escape 登録は「入力欄にフォーカス中（`onFocus`〜`onBlur`）」のみに限定する。React 19 で `onFocus` 後に `e.currentTarget` が `null` 化しても同期キャプチャした要素参照で安全に解除し、素材変更・`null` 化・アンマウント時は登録を即時解除する。
7. **表示品質**：390px 相当の狭い幅でも長い区間名・メモが折り返し崩れや横はみ出しを起こさない。

## シナリオ 2：レイヤースタイルの厳密数値入力・コピー／読込失敗通知・色正規化・編集不可制御
1. **厳密な数値下書きと確定／復元**：「グローバル光源（角度・高度）」および「効果の一括拡大縮小（%）」の各入力欄で、全角数字・全角符号・全角小数点（例：`１２０`、`－４５`、`１５０．５`）および符号付き有限小数（`+45`、`.5`）を正規化して受け付ける一方、部分数値（例：`50px`、`100abc`）、指数表記（例：`1e5`）、16 進表記（`0x10`）、末尾ドットのみ（`120.`）、空欄、`NaN`・`Infinity` は黙って既定値へ置き換えず `role="alert"` で拒否し、変更前の値を壊さない。
   - 範囲外の有限数値（例：`500%`・`999°`）は既存ストア契約（`layer-styles-presets-ops-690`）と揃えて有効範囲へクランプして反映し、入力欄にも実適用値を表示する。
   - プリセット倍率ボタン（`50%`・`150%`・`200%`）押下時は、残っている不正な下書きを上書きして解消する。
   - `globalLightLinked === false` でも数値検証自体は厳密に行い、不正値には `role="alert"` を返す。
2. **Enter／Escape／Blur 境界保護**：上記数値欄で `Enter` 確定直後の `blur` で二重確定しない。`Escape` 押下時は編集前の値へ復元し、直後の `blur` で誤確定しない。IME 変換中（`isComposing` / `keyCode === 229`）および `event.repeat` の誤確定を防ぐ。フォーカス中のみ LIFO Escape を登録し、同期キャプチャした `e.currentTarget` で安全に解除する。
3. **レイヤー切替・無効遷移時の同期・隔離**：`layerName` が切り替わった際（および `disabled` が `true` へ遷移した際）に、前のレイヤーの通知（`opNotice`）と未確定の光源角度・拡大縮小下書きを破棄して最新設定へ同期する。自己更新（`統一`・`拡大縮小`・`選択項目のみ貼付`・プリセット適用）に伴う `config` 変更では成功通知を消さない。スタイルコピー控え（`localCopied`）はレイヤー間貼付のため保持する。※ 現行 `LayerStylesPanel` には `layerId` プロップがなく `layerName` ベースで識別する前提（同名別レイヤー切替は本 PR 範囲外）。
4. **コピー・ダウンロード・ファイル読込の正直な失敗通知と競合破棄**：JSON コピーでクリップボード API が未定義または拒否された場合、`role="alert"` でエラーを通知する（世代番号と `layerName`・`disabled`・アンマウント照合で遅延応答を破棄）。JSON ダウンロードで例外が起きた場合も正直に `role="alert"` で通知する。`FileReader` に `onerror`・`onabort` と `readAsText` 同期例外の `try/catch`（`role="alert"`）を備え、読込開始時点の世代・`disabled`・アンマウント状態で陳腐化応答を破棄する。`disabled` 中の早期 return を含む全経路でファイル入力値を空（`""`）へ戻し、同ファイル再選択を可能にする。
5. **カラーピッカーの 6 桁小文字正規化**：`<input type="color">` へ渡す値・隣に表示する 16 進ラベル・`onChange` で返す色をすべて `#rrggbb` 小文字 6 桁へ正規化する（3 桁 `#fff` や大文字 `#FFAA00`、不正文字列にも安全なフォールバック値 `#000000` で一貫対応）。
6. **ライブプレビューのコントラスト確保**：プレビュー文字 `Aa 立体` が暗い背景色でも読めるよう、カラーオーバーレイだけでなくグラデーションオーバーレイ有効時の中間色や不透明度（チェック柄背景透過との合成）も考慮して明暗文字色（`#141518` / `#f8fafc`）を自動選択する。
7. **編集不可（`disabled`）保護と狭幅折り返し**：`disabled` 時は hidden file input・数値入力・セレクト・テキストエリア・チェックボックスのすべてで操作不可と明確な不透明 disabled 配色（通常時 `border` 予約付き）を維持する。光源行・一括拡大縮小行は狭幅でも折り返して見切れや横溢れを起こさない。

## シナリオ 3：ゆがみ補正の切替・無効化中断保護・入力欄保護・通知区分と狭幅折り返し
1. **レイヤー切替・無効化時の進行中操作中断とドラフト破棄**：対象レイヤー（`layerName`）が切り替わった際、進行中の直接ドラッグセッションと全体強度スライダードラフトを同期キャンセル（`cancelIntensityDrag(undefined, true)` による後続 `onChange` 抑止付き）して下書き・カーソル表示・直前の案内メッセージを破棄する。直接ドラッグの `onCommit` および全体強度スライダーの `onCommit` の双方で、開始時レイヤーと現在レイヤーの一致確認（ref 照合）を行い、不一致時は反映を中止する。進行中の `window` `pointermove` でも `controlsDisabledRef.current` を確認して無効化後の下書き更新を抑止する。`controlsDisabled` 遷移時も `cancelIntensityDrag(undefined, true)` で後続変化を抑止する。
2. **無変更 `onReset` のフラグ残留防止**：`onReset` 呼び出し時に既に初期状態かつ有効な場合（`isIdentityLiquifyConfig(safeConfig) && safeConfig.enabled`）は `selfMutationPendingRef` を立てず、次の外部 `config` 更新の履歴リセットを誤って飲み込まない（親側が非初期状態でリセットを拒否するケースは既存契約上の前提制約とする）。
3. **通知ロールの正確な分離**：レシピ保存失敗や不正 JSON 読込などの警告・エラー（`tone: "warn"`）は `role="alert"`、成功通知（`tone: "ok"`）は `role="status"` で通知する。
4. **レシピ入力欄の確定／中止／IME／repeat 保護と `disabled` 境界**：レシピ名・用途メモ入力欄で Enter 保存する際は IME 変換中・`event.repeat` を抑止する。フォーカス中のみ LIFO Escape を登録し、React 19 `e.currentTarget` 同期キャプチャにより安全にフォーカス解除する（アンマウント・`disabled` 遷移時は解除）。`disabled` 時はレイヤー更新系に加えて共有 JSON 取込・テキストエリアにも操作不可と不透明 disabled 配色（`disabled:opacity-100` 等）を適用する（検索・お気に入り絞込・書出は閲覧操作として許可）。
5. **スクリーンリーダー用ラベルと狭幅レイアウト**：自作レシピ一覧のお気に入りボタンにレシピ名（内部 ID `liq_`・`custom_`・`preset_` を含まない）入りの一意な `aria-label` を付与する。`2案比較` 行・パッド下キャプション行・共有 JSON ドロワーの見出し／重複方針行に折り返しを許可し、390px 幅でも見切れや横溢れを起こさない。初期ロード時の `loadLiquifyPresetsFromStorage()` 二重呼び出しも解消する。

## シナリオ 4：3 サイズ × 明暗両テーマ実画面検証と非回帰
1. 実 Chrome（`1920×1080`・`1280×800`・`390×844`）および Dark／Light 両テーマにおいて、3 パネルに横はみ出し・`<10px` の極小文字・コンソールエラーがないことを確認する。
2. 既存テストスイート（`ux-v23-polish-641`・`ux-v25-polish-649`・`source-monitor-logging-903`・`liquify-presets-914`・`layer-styles-presets-ops-690`・`responsive-studio-qa-754`・`source-monitor-3pt-313`）がすべて PASS し、型検査・Lint・アーキテクチャ検査・フロントビルドが成功することを確認する。
