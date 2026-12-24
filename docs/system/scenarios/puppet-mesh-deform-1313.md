# 利用者シナリオ：パペット・メッシュ変形スタジオ（2Dピン変形・剛性ウェイト・重なり深度・時間軸補間）

関連 Issue: #1313

## 0. 担当境界と既存機能との独立性（ZERO-RUST）

- 本課題はフロントエンドのみ（ZERO-RUST）で完結し、Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` および並行作業中の他機能領域（`PhotoInspector.tsx` を含む）には一切触れない。
- 既存のゆがみ補正パネル（`LiquifyPanel.tsx`）の末尾に、初期折りたたみの専用 `<details>` として最小限の配線（数行のみ）で統合する。既存のゆがみブラシ操作・プリセット・単一リセット契約（`data-testid="[^"]*\breset\b[^"]*"` が `liquify-reset-button` の 1 件のみ、`>リセット<` が 1 件のみ、`/liq_|custom_|preset_/` 非含有、生の英語ラベル `Liquify|Push|Bloat|Pucker|Twirl|Reconstruct|Pin Edges|Reset|Bypass` 非露出）・1手戻す・`LIQUIFY_PRESETS_STORAGE_KEY` の初期読取 1 回契約・初期描画時の `localStorage.setItem` 0 回契約を一切破壊しない。
- 専用スタジオ内の保存名前空間・履歴・通知は既存 `LiquifyPanel` から完全に独立させる。
- **`projectId` 供給境界の明示**：並行作業中の `PhotoInspector.tsx` には触れないため、現状の `PhotoInspector` → `LiquifyPanel` 経路からは `layerName` のみが渡され `projectId` は未接続である。`PuppetMeshDeformStudioPanel` およびストアは任意 props `projectId?: string` を受け付け、`scopeKey` は `projectId`（省略時は `"default"`）＋`layerName`（省略時は `"default"`）を正規化した複合キーで分離する。将来の `PhotoInspector` 配線前でも、パネル単体／ストア経由の `projectId`＋`layerName` 分離と `LiquifyPanel` 経由の `layerName` 切替分離がともに機能する。
- ボーイスカウト整理（事前構造調査）の結論：**不要**。既存の `LiquifyPanel.tsx` は単一コンポーネントとして既に安定稼働し多数の回帰テストで契約が保護されており、今回は末尾への最小配線のみで完結し、構造変更を伴う分割・層移動は不要なため（新規エンジン・ストア・パネルはそれぞれ責務別に新規ファイルとして分離する）。

## 1. 利用者と目的

イラストレーター・2Dアニメ制作者・写真レタッチ担当者が、キャラクターの腕・髪・布・立ち絵やロゴに対して、押し出しブラシだけでは崩れやすい関節・硬質部の形状を守り、前後関係（重なり深度）や時間変化ポーズを付けながら、三角メッシュ網目の歪み・反転や剛性保護範囲をリアルタイムに確認して設定を保存・共有・書き出しできることを目的とする。

## 2. 通常の流れと外部から観測できる結果

### S1. スタジオの表示・折りたたみ・既存パネル非退行・スコープ分離
1. 写真編集画面で「効果・変形」カテゴリを開き、「ゆがみ補正」を展開すると、末尾に初期折りたたみ状態の「パペット・メッシュ変形スタジオ」見出しが表示される。
2. 初期描画（折りたたみ状態）では `localStorage.setItem` を 0 回・既存 `LIQUIFY_PRESETS_STORAGE_KEY` への干渉 0 回・新スタジオ固有ストレージの不要な初期書込 0 回を保つ。折りたたみ状態を含む `LiquifyPanel` の SSR 出力全体で、①`data-testid="[^"]*\breset\b[^"]*"` が `liquify-reset-button` の 1 件のみ（新スタジオの初期化ボタンには `reset` 語を含めず「初期状態へ戻す」等を使用）、②`>リセット<` が 1 件のみ、③`/liq_|custom_|preset_/` 非含有、④生の専門英語ラベル（`Liquify|Push|Bloat|Pucker|Twirl|Reconstruct|Pin Edges|Reset|Bypass`）非露出を維持する。
3. 見出しをクリックして展開すると、6 種の用途別見本、メッシュ分割密度（列・行）、キーフレーム時刻とイージング、元網目オーバーレイ／剛性ヒートマップ表示切替、ピン追加・編集・ロック・削除、リアルタイム SVG メッシュ変形比較図、歪み／面積保存／反転警告指標カード、Undo/Redo、4 形式書き出し・JSON 読込・隔離解除操作が表示される。
4. 対象範囲は `scopeKey`（正規化 `projectId`［省略時 `"default"`］＋正規化 `layerName`［省略時 `"default"`］）で完全分離する。作品またはレイヤーを切り替えると、別スコープの設定・履歴・確認モーダル・エラー表示・進行中ファイル読込を混在させず、モーダル閉鎖・Escape 解除・`FileReader` 中断を行う（`PhotoInspector` からのライブ接続時は現状 `layerName` 切替分離が有効、`projectId` 接続時は作品×レイヤー分離が有効）。

### S2. 6 種用途別見本と三角分割メッシュ＆キーフレーム補間
1. 6 種の用途別見本は互いに一意なピン構成・メッシュ密度・時間軸設定を持つ：
   - 立ち絵の姿勢微調整（`character_pose`）
   - 髪の風揺れ（`hair_wind`）
   - 腕のおじぎ（`arm_bow`）
   - 布のはためき（`cloth_flutter`）
   - ロゴ弾性カーブ（`logo_elastic`）
   - 遠近しなり（`perspective_bend`；Issue 記載の「ロゴ遠近しなり」に相当する見本）
2. いずれかの見本を適用すると、メッシュ・ピン・イージング・品質指標・SVG 比較図が即座に更新され、選択中見本表示が一致する。手動で任意パラメータを変更すると見本選択表示はカスタム状態へ解除される（古い見本名の残留防止）。
3. 三角分割格子メッシュは列数 `gridCols: 4..16`、行数 `gridRows: 4..16` の整数範囲で、各セルを 2 三角形へ決定論的に分割し、頂点座標は `0..1` 正規化で生成する（頂点数 = `(cols + 1) * (rows + 1)`、三角形数 = `cols * rows * 2`）。
4. キーフレーム時刻 `timelineProgressPct: 0..100` と 4 種のイージング（`linear` / `ease_in_out` / `ease_out_back` / `spring_wave`）を切り替えると、レスト座標（`restX`, `restY`）から目標座標（`targetX`, `targetY`）・回転・スケールへの補間係数が決定論的に変化し、`timelineProgressPct = 0` では全頂点が無変形（レスト状態）と一致する。`ease_out_back` は途中時刻で補間係数が `> 1.0` となるオーバーシュートを示し、`spring_wave` は `t=0` で `0`・`t=1` で `1` かつ途中で非単調な揺れ変化を示す。また `position` ピンだけでなく、`bend_rotate` ピンの `rotationDeg` / `scaleFactor` 変更が実際に周辺頂点座標へ反映される。

### S3. パペットピン操作・剛性ウェイト（Starch）・重なり深度（Z-Overlap）・変形品質指標
1. ピンは最大 24 点まで追加でき、種別は位置（`position`）・回転/曲げ（`bend_rotate`）・剛性保護（`starch`）・重なり深度（`overlap`）の 4 種とする。25 点目の追加は明示的に拒否して上限超過を防ぐ。
2. 各ピンは `label`（1〜48文字、`trim()` 前検証）、`restX` / `restY` / `targetX` / `targetY`（`0..1`）、`rotationDeg`（`-180..180`）、`scaleFactor`（`0.25..2.5`）、`starchStrengthPct`（`0..100`）、`overlapDepth`（`-100..100`）、`influenceRadius`（`0.05..0.8`）、`locked` を持つ。`locked: true` のピンは単体編集・削除・座標移動・回転/スケール/剛性/重なり深度/影響半径/種別/ラベル変更から保護され、ロック解除後のみ編集できる（見本適用・JSON 読込・初期化は設計一式の切替として確認または Undo 可能に置き換える）。
3. 剛性重み付き MLS / Inverse-Distance Rigid-Blend 2D ソルバにより、位置変位・局所回転・スケールを合成しつつ、`starch` ピンの影響範囲内では変位を減衰させ剛性ヒートマップ強度を高める。
4. 重なり深度（`overlap`）ピンの `overlapDepth` に応じて、各三角形の描画 Z 順が決定論的にソートされ、奥の面と手前の面の前後関係が SVG 比較図の描画順と着色に反映される。
5. 品質指標カードは実メッシュ計算結果から同一ソルバ出力として以下を算出する（SVG 描画座標と指標カード数値が常に連動更新する）：
   - 頂点数・三角形数
   - 最大変位率（%：レスト座標からの最大ユークリッド距離 × 100）
   - 平均歪み（%：全三角形の `|変形後面績 / レスト面積 - 1| * 100` 平均、無変形時 `0%`）および面積保存率（%：`max(0, 100 - 平均歪み)`、無変形時 `100%`）
   - ヤコビアン反転三角形数（`invertedTriangles`：SVG Y 軸下向き座標系でレスト時の符号付き面積と変形後の符号付き面積の符号が反転、または面積が退化閾値以下で符号反転した三角形数；1 以上で警告表示）
   - 剛性保護率（%：全頂点における剛性重み `>= 0.25` の割合；`starch` 0 件時でもゼロ除算せず `0%`）
   - 重なり深度範囲（最小〜最大；`overlap` 0 件時は `0〜0`）
6. 全数値パラメータは `Number.isFinite` 検査・範囲クランプ・`-0` 正規化を通し、`NaN` / `±Infinity` / `-0` を内部状態・表示・書き出しのいずれにも漏洩させない。ラベル入力は `trim()` 前に制御文字（`0x00..0x1F`, `0x7F`）・孤立サロゲートを拒否し、空文字・空白のみ・48 文字超過も拒否する。
7. 無効・範囲外の数値入力は直前の正常値を破壊せず、対象入力欄の `aria-invalid="true"` とスタジオ内単一 `role="alert"` で日本語案内を表示し、正常値へ戻すと解除する。

### S4. SVG メッシュ変形比較図（元網目・剛性ヒートマップ・Z-Overlap・ピンマーカー）
1. SVG 比較図は元網目オーバーレイ（ON/OFF）、剛性ヒートマップ（ON/OFF）、Z-Overlap 順着色、ピン種別ごとの識別マーカーをリアルタイム描画する。
2. `viewBox` は有限正数とし、すべての座標は有限値で出力する。
3. 書き出し用 SVG では `var(--...)` の未解決残留をゼロとし、HEX 色へ解決したうえで外部参照ゼロ・XML 5 文字エスケープを保証する。

### S5. スコープ分離永続化・50 段 Undo/Redo・隔離・3 点ロールバック・上限分離
1. ストアは `useSyncExternalStore` で購読し、内部辞書は `Map` と `Object.create(null)` および `Object.hasOwn` のみを使用して、汚染キー（`toString` / `__proto__` / `constructor` / `prototype` / `hasOwnProperty` / `valueOf` および Unicode エスケープ復号後同値）を安全に扱う。
2. Undo / Redo は最大 50 段とし、55 回連続変更後に 50 回 Undo で 5 回目の状態へ一致し、Undo 後の新規変更で Redo 履歴が破棄され、同値 no-op 変更は履歴へ積まない。`<StrictMode>` 下で 1 操作 = 1 コミット = 1 永続化書込を維持する。
3. JSON 厳格スキャナは `JSON.parse` 前に単一ルート・末尾余分文字・未閉鎖・末尾カンマ・制御文字/`0x7F`・生および `\uXXXX` 孤立サロゲート・非有限数・復号後重複キー・Unicode エスケープ復号後を含むプロトタイプ汚染キーを拒否する。ただし文字列値の中身としての `"__proto__"` は誤拒否しない。
4. 上限は単一パック JSON 読込（UTF-8 `1,048,576` B / `10,000` nodes / 深さ `16`）と合算ストレージ復元（UTF-8 `4,194,304` B / `100,000` nodes / 深さ `16`）を厳密に分離する。深さは `{` / `[` 突入時に `depth + 1 > 16`（`16` 許可 / `17` 拒否）とする。25 点以上のピンを含む JSON 読込はクランプではなく厳格拒否する。
5. 単一スコープの破損時は他スコープの正常データを維持したまま当該スコープのみ無汚染 `__quarantined` マーカーで隔離し、再マウント／再読込後も隔離マーカーを維持して初期値で上書きしない（単一パック JSON 読込入口では `__quarantined` を拒否する）。破損時の連続 2 回読取および `<StrictMode>` 下でもスタジオ内単一 `role="alert"` を維持する。
6. 隔離中のスコープに対する通常書込・Undo・Redo はすべてブロックし、破損生データを上書きしない。確認モーダル経由の明示的な隔離解除操作でのみ通常状態へ復帰する。
7. 未ハイドレート状態での変更・Undo・Redo は先頭で必ずハイドレートを完了させる。永続化書込失敗時およびトップレベル破損解除失敗時（既知正常値なしの初回破損時は生データを復元・保持し、`removeItem` / `setItem` 失敗ケースも捕捉）は 3 点ロールバック（ストレージ［既知正常値／初期破損生データ優先保持］＋メモリ状態＋Undo/Redo 履歴）を行い、二次例外も捕捉して整合性を守る。

### S6. 4 形式書き出し（JSON / CSV / Markdown / SVG）と厳格 `FileReader` 読込
1. JSON 書き出しはフォーマット識別子・スキーマ版・設定・品質指標・メタデータを含み（`__quarantined` 非出力）、再読込で完全往復できる。
2. CSV 書き出しは単一 UTF-8 BOM を先頭に付与し、セル内 `\uFEFF` を除去し、不可視先頭空白（NBSP `\u00A0`・全角空白 `\u3000`・ゼロ幅 `\u200B-\u200D`・改行・制御文字・混入 BOM・`\t`・`\r` 非スキップ）を考慮した数式インジェクション防御（純負数例 `-12.5` は保持し、`-1+2` / `=-1` / `=SUM(...)` 等は `'` で無害化）、および単一パス正規表現によるローカルパス除去（先頭 `https?://...` 保護、`file://(?:localhost)?/...`・`/Users/`・`/home/`・`[A-Za-z]:[\\/]` 除去、後続の `v1.0` / `1/2` 保持）を行う。
3. Markdown 書き出しは先パス除去 → 不可視文字・名前付き HTML 文字参照（`&colon;` / `&tab;` / `&newline;` / `&nbsp;`）混入危険スキーム（`javascript:` / `data:` / `vbscript:` / `file:`）遮断 → 単一パスでの `\`, `|`, `<`, `>`, `[`, `]`, `(`, `)`, `` ` ``, `*`, `_` エスケープ（内部マーカー非二重エスケープ）・改行無害化・非有限値 `"—"` 表示を行う。
4. `blob:` URL 書き出しは ①`typeof === "string"`・`startsWith("blob:")`・空白なし非空・`new URL(url).protocol === "blob:"` の 3 点検証、②`anchor` の取り外しを含む `try/finally` 後始末、③`createObjectURL` や `anchor.click()` 例外失敗時の成功通知抑止と単一 `role="alert"` 表示、④同期生成直後未 `revoke`・猶予後 `revoke`・アンマウント時回収を満たす。
5. JSON ファイル読込（`FileReader`）は 0B・上限超過検査**より前**に進行中リーダーを `abortActiveReader()` で中断したうえで、0B / BOM のみ / 非文字列 / UTF-8 `1,048,576` B 境界（`1,048,576` B 許可 / `1,048,577` B 拒否、マルチバイト含む）および復号後 UTF-8 バイト長を再検査する。競合・スコープ切替・閉鎖・`disabled` 遷移・アンマウント時は `abort()` し、自己中断（無通知）と外部 `onabort`（エラー通知）を分離し、遅着コールバックを無視する。

### S7. 確認モーダル・LIFO Escape・キーボード防御・表示品質
1. スタジオ初期化・隔離解除・JSON 読込適用など破壊的・全体置換操作は確認モーダル経由でのみ実行する（単体ピンの追加・編集・削除・ロック切替・見本適用は Undo で即復旧可能なため即時適用とする）。
2. `window.addEventListener("keydown")` は使用せず、確認モーダル表示中のみ `registerModalEscapeHandler` を LIFO 登録する。通常時・閉鎖時・スコープ切替時・アンマウント時は `hasActiveModalEscapeHandler() === false` を維持する。
3. キャンセルで状態不変かつ再オープン・再確定が正常に機能し、別 `nativeEvent` での確定 2 連打は `WeakSet<ConfirmAction>` 等で単回実行に制限する。
4. ボタン上キーボード操作は `Enter` / `" "` かつ IME 変換中（`isComposing` / `keyCode === 229`）・`repeat`・`altKey`・`ctrlKey`・`metaKey` で `preventDefault()` を抑止し、`Ctrl+S` / `Alt+1` / `Cmd+S` 等を遮断しない。`disabled` 時は `onClick` / `onKeyDown` の双方をガードする。
5. スタジオ内の `role="alert"` はエラー時最大 1 個（正常時 0 個）とし、`info` 通知時は `role="status"` へ排他切替する。
6. テーマ規約として `src/styles/theme.css` 定義済み CSS 変数のみを使用し、ハードコード色・`rgba(`・`bg|border|text-(white|black)`・10px 未満／小数 px・`disabled:opacity-(!=100)`・`opacity-(30|40|45|50|60|70|80|95)`・`enabled:hover:brightness-`（`hover:brightness-` 非限定含む）・`truncate`・`maxLength=` をゼロとし、ボタン状態切替でレイアウトが揺れないよう通常時 `border` を予約する。HTML ID は `useId()` で生成し、長文は `break-words` で折り返す。
7. 実ブラウザ確認（展開状態・ダーク 3 サイズ `1920x1080` / `1280x800` / `390x844` ＋ライト 3 サイズ `1920x1080` / `1280x800` / `390x844`）で `docOverflow: false`、`panelOverflow: false`、`smallFonts: 0` を満たす。

## 3. 検証の観点（受入チェックとテスト規約）

- 自動シナリオテストは `if (typeof document === "undefined") return;` などの偽陽性スキップを禁止し、ゼロ依存 `MiniDoc` / `MiniElement` ハーネス＋本物の React 19 `createRoot` + `<StrictMode>` で実行する。
- 目的を果たせていなくても成功に見えるケース（`timelineProgressPct=0` 時の非無変形、Starch ピン付近の未減衰、Z-Overlap の描画順未反映、反転三角形の未検出、ロックピンの誤移動、隔離中の Undo/Redo による生データ上書き、トップレベル破損解除失敗時の片側ロールバック、Unicode 汚染キーのすり抜け、文字列値 `"__proto__"` の誤拒否、マルチバイト 1 MiB 超すり抜け、CSV `\t`/`\r`/全角空白/NBSP/混入 BOM 数式すり抜け、Markdown 名前付き HTML 文字参照危険スキームすり抜け、SVG `var(--...)` 残留、`FileReader` 自己中断の誤エラー表示・遅着上書き、確認モーダル連打二重実行、Escape リーク、ボタン上 `Ctrl+S` 誤遮断、`blob:` 検証漏れ／未解放、既存 `LiquifyPanel` 契約破壊・初期描画 `localStorage.setItem` 誤発生）をすべて検証する。
- 既存非退行確認として `LiquifyPanel` を参照する全 5 テスト（`liquify-warp-studio-247.test.ts`・`liquify-presets-914.test.ts`・`source-styles-liquify-qa-955.test.ts`・`studio-canvas-manip-qa-692.test.ts`・`ux-v25-polish-649.test.ts`）を同時に実行し全件通過を確認する。
