# 脚本コンテ変換パネル・セル・タイムシート編集画面 UX・安全性・操作競合 QA シナリオ（Issue #1207）

## 対象範囲と変更境界

- **変更対象（許可 4 ファイル限定）**:
  - 脚本コンテ変換パネル（`src/features/storyboard/ScriptStoryboardPanel.tsx`）
  - セル・タイムシート編集画面（`src/features/cel_timesheet/CelTimesheetStudioModal.tsx`）
  - 本シナリオ定義（`docs/system/scenarios/script-cel-qa-1207.md`）
  - 利用者シナリオ実 DOM 自動テスト（`src/scenarios/script-cel-qa-1207.test.ts`）
- **変更許可外（別 Issue 境界として切り分け）**:
  - `src/features/storyboard/scriptStoryboardEngine.ts`・`src/features/storyboard/scriptStoryboardExport.ts`・`src/features/storyboard/storyboardStore.ts` は変更許可外のため、パネル入口で厳密な前処理検証・JSON 安全走査・操作ロック・例外ロールバック・`useId()` 一意化・対象切替リセットを実施する。
  - `src/features/cel_timesheet/celTimesheetExport.ts`・`src/features/cel_timesheet/celTimesheetStore.ts`・`src/features/cel_timesheet/celXdtsBridge.ts` は変更許可外のため、モーダル入口で生文字列下書き保持・全角正規化・JSON/XDTS 厳密検証・`localStorage` 読み戻し全フィールド照合ロールバック・クリップボード/Blob URL 保護・操作ロック・例外可視化を実施する。
  - `StoryboardWorkspace.tsx`・`TimelineInspector.tsx`・`App.tsx` の外側シェルレイアウトは本 PR の対象外とし、別 Issue 切り出し境界とする。
- **保護する既存契約**:
  - 脚本コンテ変換パネル（`script-storyboard-tools-868.test.ts`・`ux-cleanup-534.test.ts`・`ux-v21-polish-630.test.ts`）:
    - `#868` は**コメントを含む生ソース文字列**を正規表現走査するため、コメント内も含め次を厳守する：裸 `hover:brightness-` 禁止、`enabled:hover:brightness-110` 維持、**`disabled:opacity-*` 全面禁止**（`disabled:opacity-100` も使わず、不透明無効トークン `disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]` を使用）、`text-[<10px]` / 端数 px フォント禁止、`text-white` 禁止、`重複時:` ちょうど 1 箇所、`重複時の扱い` 0 箇所。
    - `#630` 互換：`border-[var(--status-warn)]/50 bg-[var(--status-warn)]/15` および `border-[var(--status-danger)]/50 bg-[var(--status-danger)]/15` 禁止、`enabled:border-transparent` + 近傍 `hover:border-` 禁止（120 文字以内）。さらに同テストが旧 prop 名（`scriptDoc`）でマウントするため、`scriptDocument` / `selectedCutId` / `highlightedTarget` が `undefined` でもクラッシュしないこと（`cuts` のデフォルト保護含む）。
    - 既存 `data-testid` 群と内部識別子非露出・3 形式（MD/CSV/JSON）書出・JSON 重複 3 方針（`skip`/`overwrite`/`rename`）・承認済み保護既定見送りを維持。
    - JSON 値の制御文字（例: `\u0007`・`\u001b`）は既存 `#868` 契約のとおり下位ストアでサニタイズ受理し、**オブジェクトキーの制御文字のみ拒否**する。
  - セル・タイムシート編集画面（`cel-timesheet-tools-915.test.ts`・`cel-timesheet-490.test.ts`・`cel-xdts-bridge-661.test.ts`・`ux-v18-polish-613.test.ts`・`bezier-modals-manip-qa-735.test.ts`）:
    - **`disabled:opacity-100` 必須**（`100` 以外の `disabled:opacity-*` 禁止）。
    - `hover:opacity-90` 禁止、裸 `hover:brightness-` 禁止、`text-[<10px]` / 端数 px フォント禁止、`py-0.2` 禁止、`text-white` 禁止。
    - `重複時の扱い` ちょうど 1 箇所。
    - `#490` / `#661` 互換：プレースホルダー・エラー文・`aria-label` を含むレンダリング済み HTML に内部識別子（`M_a`・`E_blink`・`SYMBOL_NULL_CELL`）が露出しないこと。
    - 4 層表示・1/2/3 コマ打ち・止め・空セル（透過）・速度倍率非補間切り下げ・XDTS 双方向変換・定番レシピ 3 種保護・既存 `data-testid` 群を維持。
    - JSON 値の制御文字（例: `\u0007`）や範囲外数値の下位ストア補正契約（`#915`）は維持し、**オブジェクトキーの制御文字のみ拒否**する。

## ボーイスカウト整理の結論

構造整理（ファイル分割や下位ストア層の改修）は**不要（局所対応のみ）**。既存回帰テストが両コンポーネントを直接参照していること、および本 Issue の変更許可範囲が厳密に 4 ファイル限定であることから、両コンポーネント内の局所的な品質強化に留める。下位モジュール内部の検証統一や外側レイアウトは別 Issue 境界とする。

## 利用者シナリオ

### S1: 3 画面幅（1920×1080 / 1280×800 / 390×844）＆ライト／ダーク両配色の視認性・はみ出し・省略ゼロ

- **状況**: 映像演出担当者・作画担当者が、大画面デスクトップ・ノートPC・スマホの 3 サイズかつダーク／ライト両配色で、脚本コンテ変換パネル（共有ドロワー展開時を含む）とセル・タイムシート編集画面（定番レシピ・進行表書出共有ドロワー展開時を含む）を操作する。
- **操作と期待結果**:
  1. `ScriptStoryboardPanel` は狭幅で左右 55/45 固定分割をやめて縦積み（`flex-col lg:flex-row`、`w-full lg:w-[55%]` / `w-full lg:w-[45%]`）とし、ツールバーおよび右ペインヘッダーは固定高 `h-[32px]` を `min-h-[32px] flex-wrap py-1` へ改める。390px 幅でもボタン切れ・`承認保護` / `出典へ戻る` 重なり・横はみ出し（`scrollWidth <= clientWidth`）が発生しない。
  2. `ScriptStoryboardPanel` の見出し・場面名・タイトル・出典バナー・ビート本文・未使用項目・連携カット欄、および `CelTimesheetStudioModal` のレシピ名・レシピメモ・セル区間絵名から `truncate` / `line-clamp-1` を撤廃し、`min-w-0 break-words` で全文を折返し表示する。
  3. 両コンポーネントで `10px` 未満フォント・端数 px フォント（`CelTimesheetStudioModal` 内の `text-[10.5px]` 全箇所を含む）・ハードコード直色（`text-white`・`#hex` 等）・UI 部品の半透明修飾（`/10`・`/12`・`/15`・`/35`・`/40`・`/45`・`/50`・`/60` 等）が 0 件となる。**例外**: `CelTimesheetStudioModal` 最外枠のモーダル暗幕 `bg-black/60` はリポジトリ共通のオーバーレイ規約として明示的に維持する。`<select>` には `var(--select-*)` トークンを明示し、ライト／ダーク両配色で高コントラストを維持する。
  4. 既存契約差（`ScriptStoryboardPanel`: `disabled:opacity-*` 全面禁止、`CelTimesheetStudioModal`: `disabled:opacity-100` 必須）を維持しつつ、操作不能なボタンへ不透明無効トークンを適用する。
  5. `CelTimesheetStudioModal` の編集 4 操作行（追加/複製/コピー/削除）・貼付位置指定行・一括更新行・まばたき移動行・XDTS ボタン行を狭幅対応（`grid-cols-2 sm:grid-cols-4` / `flex-wrap` / `min-w-0`）にし、390px 幅でコントロールがはみ出さない。

### S2: IME 変換中・長押し（`e.repeat`）・window capture 経路対応 LIFO Escape

- **状況**: 担当者が日本語入力変換中、キー長押し中、または複数ドロワー／編集欄を開いた状態で、`Enter` / `Escape` / `Delete` / `Backspace` / `Ctrl+Z` / `Space` を押す（通常の DOM キーイベントに加え、`useStudioShortcuts` の `invokeTopModalEscapeHandler()` window capture 経路を含む）。
- **操作と期待結果**:
  1. 両コンポーネントの全入力欄・テキストエリア・タブ・ボタンで、IME 変換中（`isComposing: true` または `keyCode === 229`、`nativeEvent` 側も含む）の `Enter` / `Escape` / `Delete` / `Backspace` は確定・下書き破棄・削除・親ショートカット発火を行わず、`stopPropagation()` で保護する。
  2. 非変換時の編集キー（`Enter` / `Delete` / `Backspace` / `Escape`）は入力欄・テキストエリア内で適切に `stopPropagation()` し、背後のキャンバス削除や再生誤発火を防ぐ。
  3. 全入力欄・テキストエリア・タブ・ボタンおよび `CelTimesheetStudioModal` の `Ctrl/Cmd+Z` / `Shift+Z` capture ハンドラで `e.repeat === true` を抑止し、長押しによる履歴フラッド・多重確定・多重閉鎖・多重実行を防ぐ。
  4. **window capture 経路（`invokeTopModalEscapeHandler()`）対応・stale closure ゼロ・ブロッキング防止**:
     - 両コンポーネントとも `focusedFieldRef` と毎レンダー更新の `revertActiveDraftRef.current` を保持し、`registerModalEscapeHandler` 内で最新の編集中下書き復帰処理を呼ぶ。
     - `window.event?.repeat === true` のときは `registerModalEscapeHandler` 経路でも閉鎖・復帰を実行しない（`useStudioShortcuts` は `useIsomorphicLayoutEffect` で先行登録するため、子 `useEffect` の capture フラグに依存せず `window.event?.repeat` を主ガードとする）。
     - `ScriptStoryboardPanel`: 閉じるべき層があるとき（① フォーカス中入力欄に未確定／不正下書きがある、② インラインビート編集中、③ 共有ドロワーが開いている）**のみ** Escape ハンドラを登録し、すべてクリーンな通常状態では確実に登録解除して `isStudioBlockingModalOpen()` がグローバルショートカットを塞がないようにする。**不可視の `exchangeFeedback`（ドロワー閉時）では Escape を消費しない**。順序は「① フォーカス中の未確定／不正な入力下書きを直前有効値へ復帰（エラー解除） → ② インラインビート編集の終了 → ③ 共有ドロワー閉鎖」の 1 回 1 枚 LIFO 順とする。
     - `CelTimesheetStudioModal`: `drawerStackRef` で `recipes` と `share` の開いた順序を LIFO 管理する。**不可視の `toolsFeedback` や閉じたドロワーの状態では Escape を消費しない**。順序は「① フォーカス中の未確定／不正な入力下書きを直前有効値へ復帰して blur（エラー解除） → ② 通常のテキスト入力欄を blur → ③ `drawerStackRef` 先頭のドロワー 1 枚のみ閉鎖 → ④ モーダル閉鎖」の 1 回 1 枚 LIFO 順とする。非フォーカスの不正下書き欄は利用者の修正作業を妨げないよう Escape で自動破棄せず、エラー表示を維持する。

### S3: 生文字列下書き保持・全角正規化・`maxLength` 撤廃・厳密検証と復帰

- **状況**: 担当者が入力欄へ全角数字・全角マイナス・全角スペース・小数途中入力・範囲外・`NaN`・`Infinity`・非整数・制御文字・上限超過文字列・空白のみを入力する。
- **操作と期待結果**:
  1. `maxLength` 属性を全入力欄に置かず、UTF-16 `.length` 基準で明示検証する（脚本タイトル `80`、場所/時間帯 `120`、ビート本文 `2000`、検索欄 `200`、脚本原文 `200000`、セル絵名/新ラベル/口A名 `60`、新絵番号 `40`、レシピ名 `60`、レシピメモ `200`、セル検索/レシピ検索 `200`）。
  2. **単一行欄と複数行欄の制御文字区別**:
     - 単一行入力欄（タイトル・場所・時間帯・ビート改訂・検索・絵名・新絵番号・新ラベル・口A名・レシピ名・レシピメモ）は `0x00..0x1F` および `0x7F` を全面拒否する。
     - 複数行欄（脚本原文 `draftText`・共有テキスト `exchangeText`/`shareText`・XDTS テキスト `xdtsText`）は改行（`\n`, `\r`）・タブ（`\t`）を許容し、それ以外の C0/DEL（`0x00..0x08`, `0x0B`, `0x0C`, `0x0E..0x1F`, `0x7F`）のみ拒否する（JSON 読込時の値内制御文字は既存 `#868`/`#915` サニタイズ互換のため S4.2 の方針に従う）。
  3. `CelTimesheetStudioModal` の開始コマ（`cel-edit-start`）・尺（`cel-edit-duration`）・貼付開始コマ（`cel-paste-start`）は生文字列下書きを保持できるよう `type="text" inputMode="numeric"` とし、全角数字（`０-９`）・全角マイナス（`－`/`−`）・全角スペース（`　`）を半角正規化したうえで厳密整数（`/^-?\d+$/`）および `1..totalFrames`（**尺の有効範囲は 1 始まりで `start + duration - 1 <= totalFrames`**、`start=120, duration=1` や `start=1, duration=120` を正当受理）で検証する。小数（`"2.5"`）・途中入力（`"1."`）・末尾ゴミ（`"12abc"`）・負数・`0`・`NaN`・`Infinity`・範囲外を無言 `parseInt` や無言丸めしない。
  4. 範囲外・非整数・非有限・空・制御文字・UTF-16 上限超過を検出した場合、該当入力欄個別に `aria-invalid="true"`（＋`useId()` 連携 `aria-describedby`）を付け、隣接・共有の `role="alert"` で具体的な理由を表示し、入力下書きは修正できるよう保持する。非変換 `Escape` で直前有効値へ復帰し、エラー状態を解除する。
  5. `ScriptStoryboardPanel` の場所・時間帯入力は毎打鍵で `onEditSceneMeta` へ流さず生文字列下書きとして保持し、commit（blur / Enter）時に検証して有効値のみ親へ渡す。
  6. `CelTimesheetStudioModal` の新規絵の番号（`cel-edit-new-key`）は空白のみ・制御文字・UTF-16 上限超過・プロトタイプ汚染キー（`__proto__` / `constructor` / `prototype`）を拒否し、番号が空のまま絵名（`cel-edit-new-label`）だけが入力されている場合も無言無視せず `aria-invalid="true"`＋`role="alert"` で理由を表示する。
  7. `CelTimesheetStudioModal` の「追加」ボタン（`cel-add-btn`）は不正な `editDuration` を `|| 2` で無言補正せず、厳密検証でエラー表示する。
  8. **有効コミット成功時は該当フィールドの下書き・エラー状態をクリア**し、直後の Undo/Redo や外部 props / store 更新を古い下書きで覆い隠さない。

### S4: 進行表・レシピ・脚本 JSON／XDTS 読み込み・書き出しの厳密検証と永続化・リソース保護

- **状況**: 担当者が共有ドロワーやファイル選択から JSON / XDTS / テキストを読み込み、またはコピー・ファイル保存・スタジオ引渡しを行う。
- **操作と期待結果**:
  1. **UTF-8 1 MiB 上限＆文字数上限＆常時可視エラー**:
     - `TextEncoder` 基準で `1,048,576 bytes` 以下を許容し、`1,048,577 bytes` 以上を拒否する（ファイル選択時は `file.size` 事前検査と `onload` 後 UTF-8 バイト長再検査の両方を実施）。
     - `ScriptStoryboardPanel` の `.txt`/`.md` ファイル読込では UTF-8 1 MiB に加え、脚本原文上限 **UTF-16 `200,000`** も検査する。拒否時は `draftTitle` / `draftText` / `scriptDocument` を無変更に保つ。
     - ドロワーが閉じているときのファイル読込エラーやコールバック例外を不可視の `exchangeFeedback` に閉じ込めず、**常時可視の `role="alert"`** 領域に表示する。
  2. **非再帰の深さ・ノード数・プロトタイプ汚染・キーのみ制御文字・非有限数値検査**:
     - XDTS 読込時は「生文字列の UTF-8 1 MiB 検査 → 先頭の任意ヘッダー行 `exchangeDigitalTimeSheet Save Data` を除去 → 残りの JSON 本体を検証」の順で処理し、正当 XDTS を誤拒否しない。
     - 明示スタック（非再帰）走査で、入れ子深さ上限（`24`）・ノード数上限（`10,000`）・プロトタイプ汚染キー（`__proto__` / `constructor` / `prototype`）・**オブジェクトキー内の制御文字（C0/DEL）**・非有限数値（`!Number.isFinite`、`1e309` 等）を検出・拒否する。
     - 既存契約（`#868` / `#915`）互換のため、値文字列内の制御文字や範囲外数値は事前拒否せず下位関数のサニタイズへ渡す。
  3. **重複警告全件連結・0 件時下書き保持＋`aria-invalid`＋`role="alert"`**:
     - `ScriptStoryboardPanel` の共有フィードバックは、エラー・0 件警告時は `<output>` ではなく **`role="alert"`** で描画し、`script-exchange-textarea` に `aria-invalid="true"` を付与し、下書きテキストを保持する（`planScriptBreakdownImport` が重複のみ `skip` で `shouldApply === false` を返した場合もパネル側で「変更・取込件数 0 件」として `role="alert"`＋`aria-invalid="true"`＋下書き保持にする）。
     - `CelTimesheetStudioModal` の JSON パック取込および XDTS 取込（`cel-xdts-textarea`）でも、形式エラー・0 件時は下書きテキストを保持し、対象テキストエリアへ `aria-invalid="true"` を付与して `role="alert"` で理由を示す。
     - 読込結果に複数の警告・補正・スキップ・無効・既定保護が含まれる場合、どれか 1 件で上書きせず**全件を分かりやすく連結して表示**する。
     - 脚本テキストのファイル読込・XDTS ファイル読込は**世代トークン**で古い `FileReader.onload` を破棄し、`onerror`/`onabort` を `role="alert"` で通知し、アンマウント（およびモーダル閉鎖）時に進行中の `FileReader` を `abort()` する。`event.target.value = ""` で同ファイル再選択を可能にする。
  4. **永続化失敗検知＆全フィールド照合ロールバック**（`CelTimesheetStudioModal`）:
     - レシピ保存・お気に入り切替・削除・JSON パック取込では、保存前に直前の `customRecipes` 配列と `localStorage` 生文字列（未保存なら `null`）を退避する。
     - `saveCustomCelRecipes` 呼び出し後に `localStorage.getItem` を読み戻す。`getItem` が例外を投げる場合も書込成功と見なさず失敗扱いとする。
     - 読み戻し結果が全件削除後の `"[]"`（件数 0）であれば正常一致として扱う。それ以外は件数・順序を含め、`name`・`note`・`favorite`・`fps`・`totalFrames`・`layers`（各層 `name` と各 `exposures` の順序・`startFrame`/`durationFrames`/`cellLabel`/`hold`）を全フィールド照合する。
     - 書込例外・`getItem` 例外・読み戻し不一致・JSON 取込時の後続 `importFromXdtsText` 失敗を検出した場合は、`customRecipes` と `localStorage`（退避元が `null` なら `removeItem`、文字列なら `setItem`）を直前状態へロールバックし、`role="alert"` で失敗理由を表示する。
     - `handleOpenInXdtsStudio` の `saveXdtsSession(...)` も `try/catch` で囲み、失敗時は成功表示せず `role="alert"` を表示する。
  5. **クリップボード・ダウンロード保護**:
     - `CelTimesheetStudioModal` の `handleCopyShareText` / `handleCopyXdts` は非同期で `navigator.clipboard?.writeText` の存在確認と `await` + `try/catch` を行い、非対応・同期例外・Promise 拒否のいずれでも「コピーしました」と誤表示せず `role="alert"` で失敗を通知する。
     - `triggerDownload` は `URL.createObjectURL` / `anchor.click()` / DOM 操作の例外時に即座に `URL.revokeObjectURL` とアンカー除去を行い、待機中 revoke タイマーと URL を ref で管理して**アンマウント時**に全回収する（保存直後のモーダル閉鎖でダウンロードを中断させない）。失敗時は `role="alert"` で通知する。

### S5: `(op, targetId)` 操作別マイクロタスクロック・例外ロールバック・`<StrictMode>` 耐性

- **状況**: 担当者が保存・追加・複製・削除・コピー・貼付・移動・一括更新・尺プリセット・Undo/Redo・リセット・割当・新規カット作成・承認切替・差分反映・JSON 取込・クリップボードコピーなどを同一ティック内で連打し、または外部コールバックやストア呼び出しが例外を投げる。
- **操作と期待結果**:
  1. `(op, targetId)` キーのマイクロタスクロック（`Set<string>`）により、同一ティック内の同じ操作・同じ対象への二重実行（Undo 二重積載・重複カット作成・重複複製・重複取込）を 1 回へ抑止する。
  2. 非同期操作（`handleCopyShareText` / `handleCopyXdts`）は Promise 解決・拒否までロックを維持し、`finally`（＋通常時 `queueMicrotask`）で解除する。アンマウント後の Promise 解決では state 更新を行わない（`mountedRef` ガード）。
  3. 同一ティック内で**異なる `(op, targetId)` の操作**は相互にブロックされない。
  4. 同期コールバック／ストア呼び出しが例外を投げた場合はロックを即時解放し（通常完了時は `queueMicrotask` 解放）、変更前のローカル状態（`subMode`・`editingBeatKey`・`editingBeatText`・`sceneMetaDrafts`・`selectedBeatsByScene`・`customRecipes` 等）へ完全ロールバックして `role="alert"` で可視化する。
  5. `<StrictMode>` 下の二重レンダー／二重エフェクトでも、Undo/Redo の二重発火・副作用重複・Escape ハンドラ重複登録・`FileReader`/タイマーリークが発生しない。

### S6: `useId()` 一意化・重複耐性 React key・対象切替時の全初期化＆同一対象外部更新時の下書き保護

- **状況**: 同一画面に複数インスタンスが並ぶ場合、別の脚本（`scriptId` 変化／`null` 遷移）や別の編集対象区間（`layerId`/`runId` 変化・削除・外部 XDTS 取込）へ切り替える場合、および同じ対象が外部から再更新される場合。
- **操作と期待結果**:
  1. 両コンポーネントのフォーム関連 ID（`htmlFor` / `id` / `aria-describedby`）を `useId()` で一意化し、複数同時マウントで ID 衝突がない。
  2. 場面・ビート・参照カット・話者・層・露出区間・レシピ一覧の React key を重複耐性形式（`id::index` 等）にする。
  3. `ScriptStoryboardPanel`:
     - `scriptDocument?.scriptId` が別脚本へ切り替わった場合、および `scriptDocument` が `null` へ遷移した場合は、全入力下書き（`draftTitle` / `draftText` / `sceneMetaDrafts` / `editingBeatKey` / `editingBeatText` / `beatSearchQuery` / `beatKindFilter` / `beatSpeakerFilter` / `exchangeText`）・全エラー（`aria-invalid` / `role="alert"`）・`selectedBeatsByScene`・`decisionMap`・ファイル読込世代トークンを初期化する（不正下書きの残留ゼロ）。
     - 同一 `scriptId` が外部更新された場合は、ユーザーが編集中（フォーカス中／dirty）の入力下書き（`draftTitle` / `draftText` / `sceneMetaDrafts` / `editingBeatText`）を無条件上書きせず保持し、クリーンな欄とコミット済み欄のみ最新値へ追従させる。存在しなくなった場面・ビートのエラー／選択は除去する。
  4. `CelTimesheetStudioModal`:
     - `handleDelete` 後に選択中 `runId` が消失した場合は、表示だけ `exposures[0]` にフォールバックせず、実在する `(layerId, runId)` へ `selected`・編集下書き・エラーを同期再アンカーする（別区間の誤更新防止）。
     - `handlePaste` 後は `editCellChoice` を貼付内容と同期させる。
     - `handleReset` では `editNewKey` / `editNewLabel` / `toolsFeedback` / `filterQuery` / `filterStatus` / `recipeNameDraft` / `recipeNoteDraft` / `recipeSearchQuery` / 全入力エラーも初期化する。
     - 外部 XDTS 取込やレシピ適用で `selected.layerId` / `selected.runId` / `pasteLayerId`（例: `"mouth"` 消失時）が存在しなくなった場合は、実在する先頭層／先頭区間へ再アンカーして下書き・エラーをクリアする。
     - 同一 `(layerId, runId)` が外部更新された場合は、編集中の dirty 下書きを保護しつつクリーンな欄のみ同期する。
