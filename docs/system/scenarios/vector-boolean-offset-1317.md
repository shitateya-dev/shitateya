# 2Dベクターパス・ブーリアン演算＆オフセットパス・破線・線端／角結合スタジオ（Issue #1317）

## 利用者と目的

ロゴ制作者・サムネイルデザイナー・漫画背景担当者が、ペン切り抜きパネル内から2つの図形シェイプを組み合わせて合体・型抜き・交差・中マドのパス演算を行い、オフセット拡張／縮小・破線ピッチ・線端／角結合までを画面内で完結し、プレビュー図と幾何指標を確認しながら SVG / JSON / CSV / Markdown で書き出したり再読み込みしたりできるようにする。

## 対象スコープ

- ペン切り抜きパネル末尾に初期折りたたみ状態で統合する「ベクターパス演算・線仕上げスタジオ」のフロントエンド機能（ゼロ Rust 変更）。
- `VectorBooleanOffsetStudioPanel` は任意の `projectId?: string`・`layerName?: string`・`disabled?: boolean`・`defaultOpen?: boolean` を受け取り、`PenCutoutPanel` からは現行 props の範囲で `layerName` と `disabled` を配線する（`PhotoInspector.tsx` は非接触、省略時は `projectId = "__default__"`・`layerName = "__default__"`）。
- `scopeKey` は区切り文字衝突を避ける可逆キー（`JSON.stringify([normalizedProjectId, normalizedLayerName])`）とし、`("a:b", "c")` と `("a", "b:c")` が絶対に衝突しないこと。
- 既存ペン切り抜きパネルの描画・プリセット・座標入力・無効化／バイパス・初期描画時の `localStorage.setItem` 非実行契約を維持すること。

## シナリオ一覧

### S1: 折りたたみ状態での可視性と展開・6 種見本・4 演算切替
1. 利用者がペン切り抜きパネルを開いた直後、スタジオ本体は初期折りたたみ状態（`aria-expanded="false"`）で表示され、`<StrictMode>` 初回マウント時を含め初期描画時の `localStorage.setItem` は 0 回である。
2. 折りたたみ状態でも、ストレージ破損または対象スコープの隔離が起きている場合は、外側の領域に単一の `role="alert"` バナーと解除確認モーダル起動ボタンが可視・操作可能であり、解除操作まで完結できる（`<details>` の内側に閉じ込めない）。
3. 展開ボタンでスタジオを開き、6 種の用途別見本（SNSバッジ型抜き・漫画吹き出し合体・ロゴ中マド・二重枠ステッカー・アイコン交差・破線スタンプ枠）を順に切り替えると、プレビュー図と幾何指標（元 A 面積・元 B 面積・重なり面積・演算後面積・周長・頂点数・有効輪郭数・オフセット後面積）が即座に更新される。
4. 同じ 2 シェイプ（基準・演算）に対して 4 演算（`union` / `subtract` / `intersect` / `exclude`）を切り替えたとき、2D ポリゴン・ブーリアン演算の包含排除恒等式が許容誤差 `0.01`（絶対値）以内で成立し、かつ以下の非自明条件をすべて満たす:
   - **部分重複・包含（B⊂A および A⊂B）・非重複・同一図形**の 4 配置で期待どおりの面積関係が成立する（例: 非重複なら `intersect = 0`・`union = A + B`・`subtract = A`・`exclude = A + B`、同一なら `union = intersect = A`・`subtract = exclude = 0`、B⊂A なら `intersect = B`・`union = A`・`subtract = A - B > 0`・`exclude = A - B`）。
   - `subtract(A, B)` と `subtract(B, A)` は面積が異なる非対称配置で非可換である。
   - `exclude` および内包 `subtract`（B⊂A）で穴輪郭が保持され（`contourCount >= 2`）、`nonzero` / `evenodd` の切替が SVG の `fill-rule` 属性へ一致して反映される。
   - 幾何指標と実際の書き出し SVG `<path d="...">` から再計算した輪郭・面積が一致する。
5. 基準／演算シェイプ（種別 6 種・中心 X/Y・幅・高さ・回転・角丸・辺数・内半径）を調整すると、プレビューと幾何指標が即座に追従する。

### S2: オフセットパス・破線・線端／角結合・ガイド表示切替
1. オフセット量（`-24..24`）について:
   - `offsetPx === 0` のとき `offsetArea` は演算後面積 `resultArea` と一致する（誤差 `0.01` 以内）。
   - 単純凸形状では `offsetPx > 0` で `offsetArea > resultArea`、`offsetPx < 0` で `offsetArea < resultArea` の単調性を満たす。
   - 過小縮小で輪郭が縮退して `offsetArea === 0` になった場合も、`NaN`・壊れた `d` 属性を含まずクリーンな空表示へフォールバックする。
2. 線幅（`0..24`）、破線長（`0..32`）、破線間隔（`0..32`）、破線オフセット（`-64..64`）、線端（`butt` / `round` / `square`）、角結合（`miter` / `round` / `bevel`）、マイター上限（`1..10`）について:
   - `strokeWidthPx === 0` では線ストロークを描画しない（または `stroke-width="0"`）。
   - `dashLengthPx === 0` または `dashGapPx === 0` のときは実線扱い（`stroke-dasharray` 非付与または `"none"`）とし、両方正値のとき `stroke-dasharray="${dashLengthPx} ${dashGapPx}"` を付与する。
   - プレビュー SVG と書き出し SVG の必須属性（`fill-rule` / `stroke-width` / `stroke-dasharray` / `stroke-dashoffset` / `stroke-linecap` / `stroke-linejoin` / `stroke-miterlimit`）が一致する。
3. 元シェイプ破線ガイド表示トグルを切り替えると、プレビュー内の基準／演算シェイプ破線ガイドの表示・非表示が即座に切り替わる。

### S3: 範囲外・非有限値バリデーションとキーボード防御
1. すべての数値入力において `NaN` / `±Infinity` / 空文字 / 範囲外値を入力しても、演算結果に非有限値や `-0` が混入せず、エラー通知（単一 `role="alert"`）または安全な範囲クランプで保護される。
2. ラベル入力では `trim()` 前の制御文字・孤立サロゲートを拒否する。
3. スタジオ内ボタン上の `Enter` / `" "` キーは、IME 変換中・`keyCode === 229`・`repeat`・`altKey`・`ctrlKey`・`metaKey` のいずれかでは `preventDefault()` でボタン発動を抑止し、`Ctrl+S` / `Alt+1` / `Cmd+S` は遮断しない。また `disabled`・`ev.currentTarget.disabled`・隔離中ロック時は操作を実行しない。

### S4: Undo/Redo・スコープ分離・破損隔離・確認モーダル・LIFO Escape
1. 編集操作ごとに 50 段上限の Undo/Redo スタックが `scopeKey`（`projectId` + `layerName`）単位で動作し、`("a:b", "c")` と `("a", "b:c")` を含め別プロジェクト・別レイヤーへ切り替えても状態が混ざらない。
2. `toString` / `__proto__` / `constructor` / `prototype` / `hasOwnProperty` / `valueOf` の汚染キー 6 種を `projectId` / `layerName` / JSON キーとして扱ってもプロトタイプ汚染や例外を起こさない。
3. `localStorage` に破損データや単一パック上限（1 MiB / 10,000 nodes / depth 16）または合算ストレージ上限（4 MiB / 100,000 nodes / depth 16）超過データを配置した場合:
   - 単一スコープ破損は `__quarantined` マーカーで無汚染に隔離し、他スコープの正常データは維持される（兄弟スコープ書込＋再マウント後も `__quarantined` が保持される）。
   - 隔離中および `disabled` 時の操作可否:
     - スコープ隔離中: 通常編集・見本切替・リセット・JSON 上書き取込・Undo/Redo をブロックし、明示的な「隔離を解除」のみ許可（確認モーダル経由）し、解除完了まで単一 `role="alert"` を維持する。
     - トップレベル破損中: すべての書込（通常編集・リセット・取込・Undo/Redo）をブロックし、明示的な「破損データを初期化」のみ許可（確認モーダル経由）。書込失敗時はメモリ状態・通知・エラーの 3 点すべてをロールバックし、保護モードと `role="alert"` を維持する。
     - 親 `disabled` 時: すべての編集・書込・取込・確認確定・書き出しをブロックする（折りたたみ開閉による状態閲覧のみ可）。
   - 破損状態の連続 2 回読取および React `<StrictMode>` 下でも単一 `role="alert"` が維持され、`info` 通知時は `role="status"` へ排他切替される。
4. リセット・隔離解除・JSON 上書き取込では確認モーダルを表示する。
   - キャンセル時は状態を変更せず、再度開いて確定すると正常に実行される。
   - 異なる `nativeEvent` での素早い 2 連打でも `WeakSet<ConfirmAction>` により単回のみ実行され、`setItem` 呼出は 1 回に抑えられる。
   - 確認モーダル表示中のみ `registerModalEscapeHandler` を登録し、2 重登録時は LIFO でトップから閉じる。通常時・閉鎖時・スコープ切替時・アンマウント時は `hasActiveModalEscapeHandler() === false` を保つ（`window.addEventListener("keydown")` 禁止）。

### S5: 4 形式書き出し・ラウンドトリップ・`blob:` URL 安全性・厳格 JSON・`FileReader` 境界
1. JSON 書き出し→別スコープへの再読込のラウンドトリップで、全設定パラメータおよび幾何指標が誤差なく一致復元される。ラベル文字列は 4 形式（SVG / JSON / CSV / Markdown）すべてに安全にエスケープ済みで出力される。
2. 書き出し 4 形式すべてで以下を満たす:
   - SVG: 有効 XML 宣言・`xmlns="http://www.w3.org/2000/svg"`・有限正数 `viewBox`・`NaN`/`-0` 不在・`var(--...)` 残留ゼロ・外部参照ゼロ・HEX 色解決・XML 5 文字エスケープ・制御文字除去。
   - JSON: BOM 除去前を含めて UTF-8 1 MiB 上限を検査（直接取込 API も UI 経路と一致）。厳格スキャナによりオブジェクトキー内短縮エスケープ（`\b`/`\f`/`\n`/`\r`/`\t`）、制御文字（`0x00..0x1F` / `0x7F..0x9F` / `0xFEFF`）、孤立サロゲート、重複復号キー、Unicode エスケープを含む汚染キー 6 種（例: `"\u005f\u005fproto\u005f\u005f"`）、`__quarantined`（エスケープ含む）、`1e309` を全面拒否。一方、通常文字列値としての `"__proto__"` 等は許容する。
   - CSV: 単一 BOM、先頭不可視空白（NBSP / 全角空白 `\u3000` / ゼロ幅 `\u200B-\u200D` / 改行 / 制御文字 / 混入 BOM）に続く `\t`・`\r` をスキップせずに検知（例: `"\u00A0\tCMD"`・`"\u3000\t1+1"`・`"\u200B\rfoo"`）し `'` を付与。セル内 `\uFEFF` 除去、純負数（例: `-12.5`）保持、先頭 `https?://...` を保護しつつ `file://(?:localhost)?/...`・`/Users/`・`/home/`・`[A-Za-z]:[\\/]` ローカルパスを除去し後続 `v1.0`/`1/2` を保持。
   - Markdown: 先パス除去→不可視文字・名前付き文字参照（`&colon;`/`&tab;`/`&newline;`/`&nbsp;`）・数値文字参照（`&#106;avascript:`/`&#x6a;avascript:`/`java&#115;cript:`/`d&#x61;ta:`）および任意長エンティティ連鎖（`j&newline;&newline;&newline;avascript:` 等）の危険スキームを元スパン対応で `[危険スキーム遮断]` へ無害化（置換後の再検査で残存ゼロ）→単一パスで特殊文字エスケープ（内部マーカーの二重エスケープなし）→改行無害化→非有限値は `"—"`。
3. ファイルダウンロードは `blob:` URL 3 点検証（文字列・`blob:` 接頭辞・空白なし非空かつ `new URL(url).protocol === "blob:"`）を行い、`anchor` 取り外し含む `try/finally` で確実に解放し、失敗時は成功通知を出さない。アンマウント時に未解放 URL を回収する。
4. JSON ファイル読込（`FileReader`）では以下を満たす:
   - 0 B および UTF-8 上限（1,048,576 B 許可 / 1,048,577 B 拒否）検査より先に、進行中リーダーへ `abortActiveReader()` を実行する。
   - 0 B・BOM のみ・非文字列・`file.size <= 1 MiB` かつ復号後 UTF-8 サイズ超過を拒否する。
   - 競合・スコープ切替・パネル閉鎖・`disabled`・アンマウント時に `abort()` し、自己 `abort` は無通知、外部 `onabort` はエラー通知へ分離し、遅着結果は破棄する。

### S6: 実画面レスポンシブ・両テーマ・既存回帰保護
1. 実 Chrome の大画面 PC（`1920x1080`）・ノート PC（`1280x800`）・スマホ（`390x844`）の 3 サイズ×ダーク／ライト両テーマにおいて、スタジオ展開状態で `docOverflow: false`、`panelOverflow: false`、`smallFonts: 0` を確認する。加えて、折りたたみ時の隔離／破損警告バナー表示および確認モーダル表示（特に `390x844`）も実 Chrome で崩れがないことを確認する。
2. 新規追加するスタジオファイル（`VectorBooleanOffsetStudioPanel.tsx` 等）は `src/styles/theme.css` に定義された CSS 変数のみを使用し、ハードコード色・`rgba(`・10px 未満／小数 px・`disabled:opacity-(!=100)`・`opacity-(30|40|45|50|60|70|80|95)`・`truncate`・`maxLength=`・`bg|border|text-(white|black)` を含まない。
3. 既存のペン切り抜き関連 4 テスト（`photo-pen-cutout-447` / `pen-cutout-presets-1012` / `ux-v23-polish-641` / `photo-modals-panels-qa-766`）がすべて通過し、初期閉鎖 HTML に `"重複時"`・`text-[var(--text-muted)]`・`disabled:opacity-45` を含めない既存契約を維持する。

## 成功の外部観測条件

- 上記 S1〜S5 を本物の React 19 `createRoot` + `<StrictMode>` とゼロ依存 DOM ハーネスで検証する `src/scenarios/vector-boolean-offset-1317.test.ts` がスキップなしで全件通過すること。
- 既存 4 テスト、`tsc --noEmit`、`biome check`、`python3 scripts/arch-check.py`、`npm run build` がすべて通過すること。
- 実 Chrome の 3 サイズ×2 テーマ目視確認と変更前後比較画像を PR 本文へ添付し、独立レビューで承認を得ること。
