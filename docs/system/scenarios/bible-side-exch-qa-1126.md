# 利用者シナリオ：設定資料の一覧検索サイドバーと入出力モーダルの安全性・操作性・視認性 QA（Issue #1126）

## 対象者と目的
- **対象者**：映像・物語作品の制作者（監督・設定担当・制作進行）
- **状況**：設定資料ワークスペースの「一覧」画面で多数の人物・組織・場所・小物・商品・画風・ブランドを絞り込み・選択・一括タグ整理する場面、および「入出力」モーダルで設定資料を Markdown / CSV / JSON へ書き出し・コピー・保存したり、JSON パックを貼り付け・ファイル読込で取り込んだりする場面。
- **目的**：デスクトップ（1920px）・ノート（1280px）・スマートフォン（390px）の画面幅とダーク／ライト両テーマのいずれでも、文字・ボタン・背景幕が明瞭で、空白・制御文字・容量超過・破損 JSON・日本語変換中のキー操作・Escape 競合・連打・クリップボード不可・ファイル保存失敗に遭遇しても、無言失敗や誤閉鎖・誤取り込み・ショートカット封鎖なく作業を続けられること。

## ボーイスカウト整理判断と並行 PR との整合
- **局所対応**：変更対象は一覧検索サイドバーと入出力モーダルの 2 ファイル（および本シナリオと対応テスト）に閉じる。ストア・エンジン・共通ヘルパー・全体ワークスペース・Rust 側には触れない。構造変更を伴わないため先行の別 Issue 切り出しは不要とする。
- **Open PR #1110（`WorldBibleWorkspace.tsx` / `WorldBibleEditor.tsx`）との整合前提**：
  - **Escape 登録の正本**：現行 `main` では `WorldBibleWorkspace.tsx` に `exchangeOpen` 用の Escape 登録はないが、Open PR #1110 が親側に無条件の `registerModalEscapeHandler(() => setExchangeOpen(false))` を追加している。両 PR がマージされると React の `useEffect` 実行順（子→親）により親の無条件クローズが LIFO 最上位となり、モーダル側の busy ガードを貫通してしまう。したがって **入出力モーダル自身を Escape 登録の唯一の正本** とし、PR #1110 側の `WorldBibleWorkspace.tsx` における `exchangeOpen` 用 Escape 登録は統合時に除去する前提を PR 本文および完了報告へ明記する。
  - **390px レイアウト前提**：現行 `main` の `WorldBibleWorkspace.tsx` は横並び `flex`、PR #1110 は `flex-col md:flex-row [&>aside]:w-full ... md:[&>aside]:w-[320px] xl:[&>aside]:w-[360px]` で上書きする。一覧サイドバー単体では `main` 上でも右編集欄を極端に圧迫せず、かつ PR #1110 統合後にも `[&>aside]` 上書きと衝突しない幅・内部折り返し構成にする。

## 検証シナリオ

### シナリオ 1：一覧サイドバーの検索入力防御・IME/Escape・一括タグ操作と排他通知
1. **検索入力の境界と防御**：
   - 貼り付けや長文入力が無言で切り詰められず警告通知が確実に発火するよう、検索欄には HTML の `maxLength` 属性を設定せず、変更ハンドラ内で検証する。
   - **判定順序**：先に制御文字（`0x00`〜`0x1f`、`0x7f`）を検出・除去し、次に除去後テキストの文字数上限（`MAX_SEARCH_LENGTH = 200`）を判定する（`200` 文字は受理、`201` 文字は 200 文字へ切り詰めて拒否通知）。制御文字と上限超過が同時に起きた場合は両方の理由を含む単一の `role="alert"` 通知を表示する。
   - 空白文字のみ（例：`"   "`）が入力された場合は、有効な検索語がないことを `role="status"` で控えめに案内する（`aria-invalid` は付けず、クリアボタンは利用可能とする）。
   - 通常の有効検索語を入力したときは検索由来の通知を消去する。外部からの `searchText` 変更や Backspace で `""` になったときも、検索由来の古い通知（エラー・空白案内）を自動消去する（一括タグ操作の通知は消さない）。
   - 検索クリアボタン（`aria-label="検索語をクリア"`）を押すと検索語と検索由来の通知を消去する。
2. **検索欄・タグ欄の `Escape` / `Enter` とイベントフェーズ契約**：
   - 検索欄・タグ欄にフォーカスがあり下書きが空でないときだけ、`preventDefault()` / `stopPropagation()` / ネイティブ `stopImmediatePropagation()` で下書きをクリアして上位ハンドラへ伝播させない **`window` capture phase リスナー**（`document.activeElement` 判定・`isImeComposingKeyEvent` ガード・`event.repeat` ガード付き）を用いる。
   - 検索欄または一括タグ欄がすでに空（`length === 0`）の状態で `Escape` を押したときはイベントを遮断せず、上位ハンドラへ委譲する。
   - 日本語変換中（`isComposing` または `keyCode === 229`）やキー長押し（`event.repeat`）の `Escape` / `Enter` ではクリア・追加を実行しない。
   - 非モーダル時は `useStudioShortcuts` が編集欄の `Escape` をスキップするため、実 `window` 経由の `KeyboardEvent` で検索語クリア優先（親のバブル／後続 capture ハンドラ非発火）を検証する。モーダル共存時はフォーカスがモーダル内に移る前提とし、もし非モーダル時に本コンポーネント側が先に登録された場合も capture 抑止が機能することを確認する。
3. **一括タグ入力・無効ボタン・通知スコープと排他**：
   - 貼り付けによる無言切り詰めを防ぐため、一括タグ欄にも HTML の `maxLength` 属性を設定しない（既存 `maxLength={24}` は撤去しハンドラで上限 24 文字を検証する）。
   - 「タグ名」欄が空・空白のみ・制御文字を含む・25 文字以上の状態で「+ タグ」「- タグ」クリックまたは `Enter`（非変換中・非長押し）を押した場合、無言無視や切り詰めをせず `role="alert"` で明確な理由を表示し、入力中の下書きを保持したままコールバックを呼ばない。
   - 正常な一括タグ操作時はタグ由来の通知を消去（または成功時のみ `role="status"` を表示）して下書きをクリアする。
   - 選択件数 `selectedEntryIds.length` が `0` に変化したとき（複数選択解除・削除後）は、一括タグ操作由来の古い通知（`source: "bulkTag"`）を自動消去する（検索由来の通知は消さない）。
   - 単発作品でシリーズ共通への一括切替ボタンが無効なときは、`disabled`・通常時予約 `border`・不透明無効トークン・理由が分かる `title` を備え、クリックしてもコールバックが呼ばれない。
   - サイドバー内の通知は単一状態（`notice: { source: "search" | "bulkTag"; tone: "alert" | "status"; text: string } | null`）で管理し、同一時点で `[role="alert"]` と `[role="status"]` が同時に DOM へ存在しないこと。閉じるボタン（`shrink-0 whitespace-nowrap`）で消去できること。
4. **重複キー防御・見本未検出チップの視覚区別**：
   - 呼び出し元から重複した `entryId` を含む一覧や重複したタグ名を含む `availableTags` が渡されても、React 重複キー警告 0 件で描画する。ただし一意な項目には既存どおりそのままのキー（`entry.entryId` / `item.tag`）を用い、2 件目以降の重複出現のみサフィックスを付与して再マウントを起こさないこと。
   - 「見本未検出のある設定のみ表示」ボタンがオン（`aria-pressed="true"`）とオフで、**ホバーに依存しない基底クラス**（背景・枠線・リング等）により明確に区別できること。

### シナリオ 2：入出力モーダルの Escape LIFO・常時マウント閉鎖清掃・背景クリック誤閉鎖防止
1. `role="dialog"`・`aria-modal="true"`・`aria-labelledby`（見出し `h2` への参照）を備えること。
2. **Escape LIFO 登録と busy 貫通防止**：
   - モーダルが `open === true` の間だけ `registerModalEscapeHandler` へ 1 件登録する。
   - コピー中またはファイル読込中（busy）でも **Escape ハンドラを解除せず登録したまま早期 return** し、下位の Escape ハンドラへの貫通による誤閉鎖を防ぐ。
   - 他のオーバーレイと重なった状態で `Escape` を押すと LIFO 順で最前面の 1 枚のみ閉じること。
   - `open === false` 遷移またはアンマウント後は `hasActiveModalEscapeHandler()` が `false` に戻り、スタジオ全体のショートカットを封鎖しないこと。
   - 日本語変換中（`isComposing` または `keyCode === 229`）の `Escape` では閉じないこと。`<textarea>` フォーカス中でも非変換中・非 busy なら閉じること（`<select>` フォーカス中はネイティブのドロップダウン解除を優先）。
   - `useStudioShortcuts.ts` は `event.repeat` を弾かないため、スタンドアロン検証は `handleStudioPriorityShortcutKeyDown` / `invokeTopModalEscapeHandler` を経由して実 LIFO 動作を検証する（モーダル内に重複 `window` `keydown` リスナーは置かない）。
3. **背景クリック閉じの厳密ガード**：
   - 左ボタン（`button === 0`）で背景そのもの（`target === currentTarget`）を押下し、同じ背景上で離したときのみ閉じること。
   - `mousedown` 時・`mouseup` 時の双方で `!isBusy` を判定すること。
   - モーダル本体から背景へのドラッグ離し、右クリック、`pointercancel`、`window` の `blur`（押下フラグのみリセットし入力値は保持）、`open` 変化のいずれでも押下フラグを解除して誤閉鎖しないこと。
4. **常時マウント（`open: true -> false`）とアンマウントの清掃分離**：
   - 親ワークスペースはモーダルを常時マウントし `open` 切り替えのみで開閉する。
   - `open: true -> false` 遷移時：非同期世代トークンを進め、busy ロック（copy/fileRead）を解除し、コピー完了リセットタイマーを解除し、古い通知・`aria-invalid`・背景押下フラグを清掃する。**一方、保留中の Blob URL 遅延解放タイマーはここでは解除せず維持する**（保存直後にすぐモーダルを閉じてもダウンロードを壊さないため）。また再オープン時に古い範囲・内容の誤保存を防ぐため `exportText` をクリアし、未保存の `importText` の下書きは保持する（または閉鎖時に破棄せず維持）。
   - アンマウント時：非同期世代トークンを進め、コピー完了リセットタイマーおよび保留中の全 Blob URL 遅延解放タイマーを解除し、未解放の URL を 1 回限り即時 `URL.revokeObjectURL` する。
5. `window` の `blur` イベントでは入力中の `importText`・`exportText` を消去しないこと。

### シナリオ 3：書き出し範囲整合・クリップボード失敗・遅延 URL 解放と連打防御
1. **範囲切り替え時の古いプレビュー消去**：
   - 選択中の現在範囲とは **異なる** 範囲ボタン（「表示中」⇄「全件」）へ切り替えたときのみ、プレビューを消去し `role="status"` で再生成が必要な旨を案内する。選択中の同一範囲ボタンを押したときは既存プレビューを消さない。
   - 書き出し対象が 0 件の状態で各形式ボタンを押した場合は、プレビューを空にし `role="alert"` で「書き出せる設定資料がありません」を表示する。
2. **クリップボードコピーの安全化**：
   - プレビュー未生成時は `role="alert"` で生成を促すこと。
   - `navigator.clipboard` が `undefined` の場合、`navigator.clipboard.writeText` が関数でない場合、`writeText` が reject した場合のすべてで、成功色（`role="status"`）で隠さず必ず `role="alert"` の失敗通知を表示すること。
   - コピー処理中は ref ロックとボタン無効化（予約 `border`＋不透明無効トークン）で連打による多重呼び出しを防ぐこと。
   - コピー成功後の表示リセット用タイマーは、再コピー実行時・`open: false` 遷移時・アンマウント時に `clearTimeout` で必ず清掃すること。
   - モーダル閉鎖後またはアンマウント後に遅延 resolve / reject したコピー結果が、状態更新・通知汚染・タイマーリークを起こさないこと。
3. **ファイル保存の安全化と遅延解放**：
   - プレビュー未生成時や保存処理中の多重クリックでは重複保存しないこと（生成し直した別形式の保存は通常どおり可能）。
   - `Blob` または `URL.createObjectURL` が未定義または例外を投げた場合は、作成済み URL があれば即時解放し `role="alert"` で失敗を通知すること。
   - アンカー要素は `document.body` へ追加してクリックし、`finally` 内で必ず除去すること。
   - `URL.revokeObjectURL` は遅延タイマー（`1000ms`）で実行し、アンマウント時に未解放分のみを 1 回限り即時解放すること（二重解放なし）。

### シナリオ 4：JSON 取り込みの 5 MB UTF-8 上限・FileReader フォールバック・破損防御・排他通知
1. **テキスト直接取り込みの検証**：
   - 空文字・空白のみ・改行（`\n`, `\r`）およびタブ（`\t`）以外の制御文字（`0x00`〜`0x08`, `0x0b`, `0x0c`, `0x0e`〜`0x1f`, `0x7f`）を含む入力を `role="alert"` で拒否し `aria-invalid="true"` を付与すること。
   - UTF-8 実バイト長を `TextEncoder` で計測し、上限 `5,242,880` バイトちょうどは通過させ、`5,242,881` バイト以上（日本語・絵文字等のマルチバイト文字のみで 5 MB 超になるケース含む）は `role="alert"` で拒否し `aria-invalid="true"` を付与すること。
   - 事前 JSON 構文チェックおよびルート構造チェック（配列または `entries` 配列を持つオブジェクト）、ならびに `onImportJson` が例外を投げた場合・`result.ok === false` を返した場合は、`role="alert"` を表示し `aria-invalid="true"` を付与すること。
   - 正常取り込みで `result.ok === true` かつ追加または更新が 1 件以上あれば `role="status"`・`aria-invalid` 解除。`result.ok === true` だが全件スキップ／無効（追加 0・更新 0）のときは `role="alert"` で結果件数を通知し、構文上の不正ではないため `aria-invalid` は解除すること。
   - 同一時点でモーダル内の `[role="alert"]` と `[role="status"]` が同時に DOM へ存在しないこと。閉じるボタン（`shrink-0 whitespace-nowrap`）で消去できること。
2. **ファイル選択取り込み**：
   - `<input type="file" accept=".json,application/json" />` とトリガーボタンを備え、`event.currentTarget` を同期捕捉して `value` をリセットし、同一ファイルの再選択を許可すること。
   - ファイル未選択キャンセル（`files.length === 0`）時は無操作とし、直前の `importText` と通知を維持すること。
   - 0 バイトファイルまたは `file.size > 5,242,880` バイトのファイルは読込前に拒否し、直前の `importText` を消去して `role="alert"`・`aria-invalid="true"` を表示すること。
   - `file.text()` 未定義環境では `FileReader.readAsText(file, "utf-8")` へフォールバックし、`onerror`・`onabort`・非文字列 `result` をすべて失敗として `role="alert"` で通知し直前の `importText` を消去すること。
   - 読込後にも UTF-8 実バイト長を再検証し、制御文字・破損 JSON・不正ルート構造の場合も直前の `importText` を消去して `role="alert"`・`aria-invalid="true"` を表示すること。
   - 正常ファイル読込時は `importText` へ反映し、`aria-invalid` を解除し、`role="status"` で「取り込みボタンを押してください」と案内すること（自動取り込みはしない）。
   - 読込処理中はファイル選択ボタン・取り込み実行ボタン・`importText` 編集欄を無効化／読取専用でロックし、モーダル閉鎖・アンマウント後の遅延完了・失敗による状態汚染を防ぐこと。

### シナリオ 5：明暗テーマ・静的スタイル検査・390px/1280px/1920px 実画面検証
1. 両ファイルのソースに以下が存在しないこと：
   - `10px` 未満および小数 `px`（`10.5px`・`11.5px` 等）のフォントサイズ
   - `bg-black` / `bg-white` / `text-black` / `text-white`（透過付き含む）・固定 hex（`#...`）・`rgba(...)`・Tailwind 固定カラーパレット（`bg-amber-500` 等）
   - `hover:brightness-*`（`enabled:` 付き含む）
   - `disabled:opacity-<100`（`disabled:opacity-100` のみ許可）
   - `var(--...)/<alpha>`
   - `disabled` スタイル（共通定数経由含む）を持つボタンでの通常時 `border` 未予約
2. 変更後の実 Chrome 画面確認（1920px ダーク・1280px ダーク/ライト・390px ダーク）において：
   - サイドバーは単体・ワークスペース統合の双方で、サンプル設定・警告／成功／無効状態を含め、**ドキュメント全体だけでなく `aside` 内部・スコープタブ・一括操作バー・モーダルカード内部の `scrollWidth <= clientWidth`** を満たし、コンソールエラー 0 件・ページエラー 0 件であること。
   - 390px 幅の現行 `main` 統合表示において、サイドバー幅が 220px 以下（変更前 320px）に収まり、右側の編集欄が 170px 以上確保されること（PR #1110 統合時は上段全幅で重なり・切れがないこと）。
   - ライト表示のサイドバーおよび入出力モーダル（背景幕は `--canvas-hud-bg` の濃色半透明オーバーレイ）で、文字・モーダル本体・警告・成功・無効ボタンが明瞭に視認できること。
   - 実 Chrome で入出力モーダルの `Escape` 閉じと背景クリック閉じが動作すること。

## 観測可能な完了条件
- **実 DOM シナリオテスト**（`src/scenarios/bible-side-exch-qa-1126.test.ts`、React 19 `createRoot` + `act`、偽グリーンなし）：シナリオ 1〜4 の全実イベント操作、境界値（200/201 文字・5,242,880/5,242,881 UTF-8 バイト・CRLF 許可・マルチバイト超過・0 バイト・キャンセル）・`FileReader` 各異常系・遅延 URL 解放と `open: false`/アンマウント分離清掃・世代トークン遮断・busy 中 Escape 貫通防止・LIFO Escape・背景クリック・`role="alert"` / `role="status"` 排他・重複キー非再マウント防御・シナリオ 5 の静的スタイル検証を全件 PASS し、`act` 警告 0 件であること。
- **既存回帰・品質検査**：`pnpm exec biome check`（対象 3 ファイル）、`pnpm typecheck`、`python3 scripts/arch-check.py`、`ux-cleanup-534.test.ts`・`ux-v24-polish-645.test.ts`・`bible-exchange-bulk-ops-688.test.ts` を含む関連テスト全件、`pnpm build` が全 PASS すること（Zero-Rust: `cargo` は実行しない）。
- **実 Chrome 検証**：1920 ダーク / 1280 ダーク・ライト（サイドバー＋モーダル、サンプル設定読み込み済み状態含む）/ 390 ダークの実画面で横はみ出し 0px・コンソールエラー 0 件・Escape 閉じ＆背景クリック閉じ成功を確認し、赤枠・吹き出し付きの変更後スクリーンショットを PR 本文へ添付すること。
