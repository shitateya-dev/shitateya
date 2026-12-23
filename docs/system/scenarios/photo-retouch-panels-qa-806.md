# 利用者シナリオ：写真レタッチ・部位塗り・文字装飾・接地影・質感調整 6 パネルの操作安全性と視認性（Issue #806）

## 対象となる利用者と状況
写真やサムネイルの仕上げ作業を行う制作者が、Photo ワークスペースの右インスペクタに配置された以下の 6 パネルを、デスクトップ（1920×1080）・ノートPC（1366×768）・スマートフォン幅（390×844）の各画面幅、およびダーク・ライト両テーマで操作する。

1. 覆い焼き・焼き込み・スポンジ（`DodgeBurnPanel`）
2. スポット修復・コピースタンプ（`RetouchHealPanel`）
3. 部位別色見本・隙間閉じ塗り（`SemanticPaintPanel`）
4. ワープ文字・多重縁取り装飾（`TextWarpTelopPanel`）
5. 接地影・床面リフレクション（`GroundReflectionPanel`）
6. 明瞭度・かすみ除去・シャープ・ノイズ低減（`PhotoDetailDehazePanel`）

---

## 対象範囲の明示とボーイスカウト整理判断
- **対象外**: `MagicWandRefinePanel`（オープン中の別 PR #804 と対象が重なるため本 Issue / PR では触らない）。
- **ボーイスカウト整理の結論**: **局所対応**。既存の共通部品（`useStudioRangeSliderDrafts`［`src/app/studioCanvasPointerGuards.ts`］および `isImeComposingKeyEvent`［`src/app/pointerImeGuards.ts`］）をそのまま再利用し、各パネル内の直接操作・入力保護・無効状態・表示崩れのみを最小範囲で整えるため、別 Issue への構造分割は不要。

---

## シナリオ 1：全 6 パネルの調整つまみ直接操作・途中取消・追従復帰・誤操作拒否
**目的と流れ**
1. 制作者が 6 パネルそれぞれの調整つまみを左主ボタンで押下してドラッグし、途中の表示値（数値バッジ・ゲージ塗り・文字装飾では `bendPercent` のヘッダー符号付き表示とラベル表示の **両方** およびグラデーション見本）を確認する。
2. ドラッグ途中で以下の操作を試みる。
   - 取消キー（`Escape`）押下（直後に遅れた `change` 追従イベントが飛ぶ状況を含む）
   - ウィンドウ切り替え（`blur`）
   - ポインター中断（`pointercancel` / `lostpointercapture`）
   - 右ボタン押下や別ポインター（異なる `pointerId`）での移動・解放
   - 無効状態（`disabled` またはパネル内一時無効・個別機能オフ・`warp.kind === "none"` 等）での操作
3. 取消キーで中断した直後に、新しいキーボード操作または次のポインタードラッグで値を動かす。
4. 正常なドラッグ完了（左主ボタンで動かし解放）および元値と同じ位置での解放を行う。
5. `PhotoDetailDehazePanel` で `enabled: false` または `showBeforeOriginal: true` の状態からスライダーを動かし、「異なる値で解放」と「元値のまま解放」の両方を試す。
6. `GroundReflectionPanel` の数値バッジボタンおよびスライダー `<input>` の両方を、「非初期値からダブルクリック」「初期値のままダブルクリック」「プリセット適用中（例: `studio_product`）で当該項目が偶然初期値と一致している場合（`groundOffsetPx === 0`）のダブルクリック」の 3 パターンで試す。
7. ドラッグ途中に以下を起こす。
   - `disabled` への遷移
   - `RetouchHealPanel` のスポット修復⇄コピースタンプ切替による「なじませ強さ」スライダーのアンマウント
   - `TextWarpTelopPanel` の `warp.kind === "none"`・縁取り／影／グラデーション無効化
   - `SemanticPaintPanel` の `projectId` / `layerId` 切替
   - `TextWarpTelopPanel` / `GroundReflectionPanel` の `layerName` が同じ別レイヤーへの切替（対象スライダーのコミット済み `value` が外部変更されたケースを含む）

**外から観測できる成功条件**
- ドラッグ中は対応する全表示箇所（数値バッジ・ゲージ塗り・`bendPercent` のヘッダーとラベル双方・グラデーション見本）が下書きへ滑らかに追従しつつ、外部への確定コールバックは **0 回** であること。
- 左主ボタン解放で元値と異なる値に変わった場合のみ、確定コールバックが **1 回だけ** 発火すること。
- `Escape`・`window blur`・`pointercancel`・`lostpointercapture` のいずれでも表示値が元の値へ戻り、確定コールバックは **0 回** であること。
- `Escape` 中断直後の追従 `change` イベントは無視され、その後のキーボード操作または再ドラッグでは固着せず正常に値を変更・確定できること。
- 右ボタン押下・別 `pointerId`・`disabled` 状態・元値での解放・非有限値入力では値が変わらず、確定コールバックが **0 回** であること。
- `PhotoDetailDehazePanel` の `enabled: false` / `showBeforeOriginal: true` 時、異なる値で解放した場合は従来契約（`photo-detail-dehaze-404`）どおり自動有効化・比較解除され、元値のまま解放した場合は **0 回** 確定（誤って `showBeforeOriginal` や `presetId` を消さない）であること。
- `GroundReflectionPanel` のダブルクリック初期値戻しは、数値バッジ・`<input>` いずれも非初期値のときのみ 1 回確定し、初期値のとき（プリセット適用中で偶発的に初期値と一致している場合を含む）は **0 回** で `presetId` を失わないこと。
- ドラッグ中の `disabled` 遷移・モード切替（`retouch-blend-strength-slider` アンマウント含む）・作品／レイヤー切替（同名別レイヤーで値が外部変化した場合を含む）時には進行中の下書きが破棄され、古い確定コールバックや `window` リスナーが漏れないこと。

---

## シナリオ 2：無変更の再選択抑止と「無効／比較中からの再有効化」の区別
**目的と流れ**
1. `DodgeBurnPanel` で選択中のブラシ種別・対象階調・同じ保護チェック値を再操作する（パネル側抑止によりストア更新・永続化が走らないことも確認する）。
2. `RetouchHealPanel` で選択中のレタッチ種別・同じ連動チェック値を再操作する（同上）。
3. `TextWarpTelopPanel` で、有効かつ選択中のプリセット・ワープ形状・同じ各縁取り／影／グラデーション設定を再選択する。その後、無効（`enabled: false`）または個別の `stroke.enabled === false` / `shadow.enabled === false` / `gradientFill.enabled === false` 状態から、同じプリセット・ワープ形状・色変更（自動有効化を伴う操作）を実行する。
4. `GroundReflectionPanel` で、有効かつ比較中でない状態で選択中のスタジオプリセット・同じ影色を再クリック／再指定する。その後、無効（`enabled: false`）または比較中（`bypassed: true`）の状態から同じプリセットをクリックする。
5. `PhotoDetailDehazePanel` で、有効かつ比較中でない状態で選択中のワンクリックプリセットを再クリックする。その後、無効（`enabled: false`）または比較中（`showBeforeOriginal: true`）の状態から同じプリセットをクリックし、無効／比較中のバッジ・`aria-pressed` 表示も確認する。
6. `SemanticPaintPanel` で、選択中の色見本・絞り込みグループ・同じ Hex 色・同じ線画保持チェック・同じ隙間閉じ／拡張値・同一カット個別色（用途名と Hex の双方一致）・既に同一の設定資料／採用版ラベルを再操作する。

**外から観測できる成功条件**
- すでに有効かつ同一状態での再選択では、不要な更新コールバック・履歴記録・永続化・状態メッセージ更新が **0 回** であること。
- `PhotoDetailDehazePanel` では、`enabled: false` または `showBeforeOriginal: true` の間にプリセットが `aria-pressed="true"` や「選択中」バッジのまま残らないこと（`active-preset` 表示も状態と矛盾しないこと）。
- 一方、一時無効・比較中・個別オフからのプリセット／形状／色選択など「有効化や比較解除が伴う状態」の操作は意図した操作として受け付け、正しく更新・再有効化されること。

---

## シナリオ 3：`SemanticPaintPanel` の日本語入力保護・取消キー離脱・状態同期・エラー区別
**前提状態（条件付き UI を確実に到達させる）**
- 検証では、`<details data-testid="semantic-setting-protection-details">` を展開し、検査候補が **2 件以上**、`excludedRegions` が **1 件以上**、かつ選択中の色見本にカット個別色（`activeCutOverride`）と設定資料リンク（`settingDocTitle`）がある状態も含める。

**目的と流れ**
1. 部位追加のグループ名・部位名、カット個別色の用途名、設定資料名、採用版ラベルの 5 つの文字入力欄すべてに実際のフォーカス（`document.activeElement === input`）を置き、親要素へ `Enter` / `Escape` 監視リスナーを置いたうえで、日本語変換中（`isComposing` または `keyCode === 229`）に確定キー・取消キーを押す。
2. 非変換状態で取消キー（`Escape`）を押す。
3. 作品（`projectId`）・対象レイヤー（`layerId`）・選択中の色見本（`activeColorId`）を切り替える。色見本の `activeCutOverride` が存在しない／存在する両状態で「用途名」「色」「設定」ボタンの表示と保存値の一致を確認する。
4. 塗り残し検査で「レイヤー未選択」または「画像取得不可」を発生させた直後に、通常の追加・着色・除外成功操作を行う。
5. 設定資料名を空欄（または空白のみ）にしたまま既存リンクありの状態で「採用版を紐づけ」ボタンを押す。さらに、`settingDocTitle` は一致しつつ `settingRevision` が空白の場合の扱いも確認する。
6. `bucketPaintActive` が有効な状態でのパネル無効化・作品／レイヤー切替時の挙動（描画ボタンの無効化と誤操作抑止）を確認する。

**外から観測できる成功条件**
- 日本語変換中の確定キー・取消キーで、入力離脱・親の `Enter` / `Escape` 監視発火（親モーダル／ショートカット誤作動）・意図しない登録／更新が一切発火しないこと。
- 非変換状態の取消キーで、入力文字をそのまま保ったままフォーカスが解除（`document.activeElement` から離脱）され、親の `Escape` 監視リスナーへ伝播しないこと。
- 作品・レイヤー・選択色見本を切り替えた際、前の案内メッセージやエラー表示が残らず、設定資料リンク欄・カット個別色欄の下書き（色ピッカーの表示値と「設定」押下時の保存値双方）が表示対象の実状態と一致すること（同じ作品内の通常入力中は勝手に上書きされない）。
- 失敗メッセージは `role="alert"`、その直後の通常成功・案内メッセージは `role="status"` に正しく切り替わること。
- 空（または空白のみ）の設定資料名で「採用版を紐づけ」を押しても既存リンクを誤って解除せず、偽の成功通知も出さず、`role="alert"` の入力案内を表示すること（明示的な「解除」ボタンでのみ解除）。`settingDocTitle` 一致かつ `settingRevision` 空白のときは空欄の扱い（既定版ラベルへ正規化または無変更抑止）が一貫していること。

---

## シナリオ 4：無効状態での全操作遮断と明暗テーマ・3 画面幅での視認性
**前提状態**
- `SemanticPaintPanel` の無効検証は、`semantic-setting-protection-details` 展開・検査候補 2 件以上・`excludedRegions` 1 件以上・`activeCutOverride` あり・`settingDocTitle` ありの状態で行い、すべての条件付き補助ボタンを DOM 上に露出させる。

**目的と流れ**
1. 6 パネルそれぞれを `disabled={true}` で描画・操作する（`SemanticPaintPanel` の `semantic-group-filter-*`・`semantic-swatch-select-*`・`semantic-inspect-close-btn`・`semantic-inspect-prev-btn`・`semantic-inspect-next-btn`・`semantic-cut-override-clear-btn` を含む全操作要素、および無効→有効への復帰を確認する）。
2. 明暗テーマ（Dark → Light → Dark 往復）と、`disabled:border-*` のベース `border` 予約、親要素の `opacity-30..95` 不使用、`bg-[var(--accent-focus)]/20` + `text-[var(--accent-focus)]` および `hover:bg-[var(--accent-focus)]/25` 不使用、無効時ラベル色（`preserve-lines` やスライダーラベル等）、Tailwind v4 コンパイル済み CSS カスケード順を確認する。
3. 実ブラウザで **全 6 パネルの `<details>` を展開した状態**（かつ有効・無効状態）でダーク・ライト両テーマ、`1920×1080`・`1366×768`・`390×844` の 3 画面幅を開き目視・計測確認する。

**外から観測できる成功条件**
- 無効状態では、主要ボタン・スライダーだけでなく上記の補助ボタン 6 箇所・入力欄も含めすべて操作不可であり、押下しても更新が一切起きないこと。再有効化後は再び正常に操作できること。
- 全パネルで 10px 未満の文字・低コントラストな `disabled:opacity-*`（100 未満）・親の透過ラッパー（`opacity-30..95`）・`disabled:border-*` のベース `border` 欠落・併用禁止配色（`accent-tint`＋`accent-focus`、`bg-[var(--accent-focus)]/20`、`hover:bg-[var(--accent-focus)]/25` 等）がなく、無効状態の文字・枠・背景・ラベル・スライダーが明暗双方の配色（Dark→Light→Dark 往復後も）で判読できること。
- `1920×1080`・`1366×768`・`390×844` かつダーク・ライト両テーマで、全 6 パネルを展開した実ブラウザ上にてコンソールエラー・ページエラーが 0 件、ルートおよび対象パネルの横はみ出しが 0px、狭幅でもボタンや行の重なり・切れがないこと。

---

## 維持する既存契約
- `photo-dodge-burn-397.test.ts`（純日本語ラベル・描画排他・ビット同一復元・初期折りたたみ）
- `retouch-heal-clone-366.test.ts`（純日本語ラベル・英語専門略語ゼロ・基準点マーカー・永続化）
- `semantic-paint-palette-495.test.ts`（部位別色連動・隙間閉じ・塗り残し検査・承認済み／個別色保護）
- `photo-warp-telop-335.test.ts`（6 プリセット・7 ワープ・3 重縁取り・単一「リセット」ボタン・初期折りたたみ）
- `photo-ground-reflection-460.test.ts`（5 プリセット・接地影／床反射・初期折りたたみ）
- `photo-detail-dehaze-404.test.ts`（5 プリセット・無効時スライダー変更での自動有効化・初期折りたたみ）
- `ux-v23-polish-641.test.ts`（10px 以上・不透明無効トークン・ベース `border` 予約・明暗コントラスト）
- `ux-v25-polish-649.test.ts`（`GroundReflectionPanel` / `PhotoDetailDehazePanel` の無効トークン・`bg-[var(--select-fg-disabled)]` と Tailwind v4 CSS カスケード順）
