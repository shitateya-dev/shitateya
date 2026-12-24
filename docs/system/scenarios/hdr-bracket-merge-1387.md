# 32-bit マルチ露光ブラケット HDR 合成・Mertens 露光融合＆トーン圧縮・動体ゴースト除去スタジオ（Issue #1387）

## 利用者と目的

写真編集者・建築／風景カメラマン・背景美術担当者が、明暗差の大きいシーンの複数露光ブラケット撮影（3 枚 / 5 枚・±0.5〜±3.0 EV）から 1 枚の自然な写真を合成する場面において、ブラケット枚数・露出段差・基準センサーラチチュード・トーン圧縮方式（ACES Filmic / 拡張 Reinhard / Mertens 直接露光融合）・合成重み（コントラスト・彩度・適正露光）・局所コントラスト・シャドウ持ち上げ・ハイライトロールオフ・動体ゴースト除去強度を視覚的に調整しながら、白飛び・暗部潰れ・縁ハロ危険度・動体ゴースト残存率・段差間の情報欠落を事前に監査し、4 形式（JSON / CSV / Markdown / SVG）の仕様資料として保存・書き出し・再読み込みできるようにする。

## 対象スコープ

- `PhotoDetailDehazePanel` の末尾に初期折りたたみ状態で統合する「HDR ブラケット合成・トーン圧縮スタジオ」（`HdrBracketMergeStudioPanel`）のフロントエンド機能（ゼロ Rust 変更）。
- 編集・追加対象は以下 6 ファイルのみ:
  1. `docs/system/scenarios/hdr-bracket-merge-1387.md`
  2. `src/features/photo/hdrBracketMergeEngine.ts`
  3. `src/features/photo/hdrBracketMergeStore.ts`
  4. `src/features/photo/HdrBracketMergeStudioPanel.tsx`
  5. `src/features/photo/PhotoDetailDehazePanel.tsx`（末尾への最小追記のみ）
  6. `src/scenarios/hdr-bracket-merge-1387.test.ts`
- `PhotoInspector.tsx` や Rust / Cargo / `bindings.ts` / `package.json` / 他 PR 担当領域には一切触れない。
- `HdrBracketMergeStudioPanel` は `projectId?: string | null`・`disabled?: boolean`・`storage?: Storage | null`・`blobRevokeGraceMs?: number`・`defaultOpen?: boolean` を受け取り、`PhotoDetailDehazePanel` からは現行 props の範囲で `projectId={scopeKey ?? null}` と `disabled={disabled}` を配線する。
- **既知のスコープ境界（後続切り出し対象）**: 現行 `src/features/inspector/PhotoInspector.tsx`（本 PR 非接触）は `PhotoDetailDehazePanel` に `scopeKey` を渡していないため、`PhotoInspector` 経由での実アプリ作品切替配線（`scopeKey={project?.id}` 渡し）は本 PR の未解消範囲として別 Issue へ切り出す前提で明示する。本 PR のテストでは `PhotoDetailDehazePanel`（`scopeKey` 指定あり）および `HdrBracketMergeStudioPanel`（`projectId` 指定あり）の双方で 2 作品以上の完全分離と切替時 `FileReader` 中断を実検証し、さらに `PhotoInspector` 経由での SSR / 実画面描画崩れゼロも確認する。
- `projectId` は衝突不能な可逆タグへエンコードし、`null` / `undefined` / `""` / `"null"` / `"a:b"` / `"a_b"` および汚染キー 6 種（`__proto__` / `constructor` / `prototype` / `toString` / `valueOf` / `hasOwnProperty`）自体を `projectId` として渡しても相互に衝突・汚染しないこと。
- 既存の `photo-detail-dehaze-404.test.ts`・`detail-dehaze-presets-847.test.ts`・`photo-retouch-panels-qa-806.test.ts`・`ux-v25-polish-649.test.ts` の契約を完全に非破壊で維持する。

## シナリオ一覧

### S1: 初期折りたたみ・ゼロ保存副作用・常時可視の隔離／破損アラート・6 種見本・UI 個別操作連動
1. パネル描画直後は初期折りたたみ状態（`aria-expanded="false"`）であり、以下すべてで `localStorage.setItem` / `removeItem` 呼び出しは 0 回である:
   - `<StrictMode>` 初回マウント（正常・空ストレージ・破損/隔離データの初回ハイドレート含む）
   - 折りたたみ中の `projectId` / `disabled` 変化
   - 未編集での折りたたみ開閉
   - `localStorage` 不在（SSR `renderToStaticMarkup`）および `storage={null}` 環境（既存 404/847/806/649 互換）
2. 折りたたみ状態や親 `disabled={true}` 時でも、保存データの破損または対象作品の隔離が発生している場合は、折りたたみ領域の外側に単一の `role="alert"` バナーおよび隔離／破損解除の確認モーダル起動ボタンが常時可視のまま維持される。親 `disabled={true}` 中は既存 disabled 契約と区別して確認モーダル起動と閲覧・キャンセルのみ可能とし、**確認モーダル内の確定ボタンおよび通常編集コントロールはすべて無効化**する。
3. 展開ボタンでスタジオを開き、6 種のプロ合成見本を切り替えると、各指標・トーン圧縮カーブ SVG・監査バー SVG・合否判定（`"pass" | "warn" | "fail"`）が即座に更新される（プリセット ID のハードコードではなく閾値計算結果から判定）:
   - `arch_interior_3ev_pass`（建築内観 3 枚 ±2EV ACES Filmic）: 必ず `pass`
   - `sunset_landscape_5ev_pass`（風景逆光 5 枚 ±1.5EV Mertens 融合）: 必ず `pass`
   - `night_city_reinhard_pass`（夜景 3 枚 ±2EV Reinhard Extended）: 必ず `pass`
   - `moving_crowd_deghost_pass`（歩行者動体あり＋ゴースト除去 85%）: 必ず `pass`
   - `overcooked_halo_warn`（過剰局所コントラスト＋大段差警告テスト）: 必ず `warn`
   - `severe_ghost_clip_fail`（高動体＋ゴースト除去 0%＋極端白飛び＆ハロ破綻テスト）: 必ず `fail`
4. UI 上の個別コントロール（ブラケット枚数・露出段差・トーン圧縮方式 `<select>`・Mertens 重み 3 種・`whitePointLinear`・局所コントラスト・シャドウ持ち上げ・ハイライトロールオフ・被写体動き量・動体ゴースト除去強度）を実際に DOM 操作したとき、数値表示・SVG 2 種の `d`/バー属性・合否バッジが連動更新されることを検証する。

### S2: ブラケット露出幾何・3 種トーン圧縮方式・厳密単調性・確定判定閾値
1. ブラケット設定 `bracketCount: 3 | 5`、`evStep: 0.5..3.0`、`baseSensorStops: 8.0..14.0` に対し、露出オフセット配列は 3 枚で `[-evStep, 0, +evStep]`、5 枚で `[-2*evStep, -evStep, 0, +evStep, +2*evStep]` となる。
2. 総合成ダイナミックレンジ `mergedDynamicRangeStops = baseSensorStops + (bracketCount - 1) * evStep` は、`evStep` または `bracketCount` を増やすほど厳密に単調増加する。
3. 3 種トーン圧縮方式の応答カーブ（入力 0..16 linear → 出力 0..1）はすべて有限値・`[0, 1]` へクランプされ（`aces_filmic` の高輝度域や `reinhard_extended` の `x > L_white` を含む）、入力に対して単調非減少である:
   - `aces_filmic`: ACES Filmic 有理式 $y = \operatorname{clamp}_{[0,1]}\!\left(\frac{x(2.51x + 0.03)}{x(2.43x + 0.59) + 0.14}\right)$
   - `reinhard_extended`: 拡張 Reinhard $y = \operatorname{clamp}_{[0,1]}\!\left(\frac{x(1 + x / L_{\text{white}}^2)}{1 + x}\right)$（`whitePointLinear: 1.5..16.0` を変更すると中間〜高輝度出力が実際に変化する）
   - `mertens_fusion`: Mertens 直接露光融合重み（`contrastWeight: 0..2`, `saturationWeight: 0..2`, `wellExposedWeight: 0..2`）とガウス適正露光 $\exp(-(L-0.5)^2 / (2 \times 0.2^2))$ による重み付き融合。3 重みすべてが `0` のときも `0/0` NaN を出さず均等重みの有限値へフォールバックし、各重みを変更すると応答カーブまたは重みプロファイルが実際に変化する。
4. 局所コントラスト（`localContrastStrength: 0..1.5`）・シャドウ持ち上げ（`shadowLiftPct: 0..100`）・ハイライトロールオフ（`highlightRollOffPct: 0..100`）・被写体動き量（`sceneMotionLevelPct: 0..100`）・動体ゴースト除去強度（`deghostStrengthPct: 0..100`）に対し以下を保証する:
   - `sceneMotionLevelPct > 0` のとき、`deghostStrengthPct` を増やすほど `residualGhostPct` が厳密単調減少する。
   - `sceneMotionLevelPct === 0` のとき、`residualGhostPct === 0.0`。
   - `localContrastStrength` を増やすほど `haloRiskPct` が単調非減少であり、`0.0` と `1.5` で `haloRiskPct` が厳密に増加する。
   - `shadowLiftPct` を増やすほど暗部出力が持ち上がり（`shadowCrushPct` が単調非増加、非定数）、`highlightRollOffPct` を増やすほど高輝度白飛び率 `highlightClipPct` が単調非増加（非定数）である。
   - `evStep > 2.5` のとき `evSpanGaps > 0`（ブラケット間の情報欠落警告）が検出され、`evStep <= 2.5` のとき `evSpanGaps === 0`（非検出）となる。
5. **確定判定閾値（優先順位: `fail` > `warn` > `pass`）**:
   - `fail`: `residualGhostPct >= 25` または `haloRiskPct >= 45` または `highlightClipPct >= 15` または `shadowCrushPct >= 20`
   - `warn`: （`fail` 未該当かつ）`residualGhostPct >= 10` または `haloRiskPct >= 20` または `highlightClipPct >= 5` または `shadowCrushPct >= 8` または `evSpanGaps > 0`
   - `pass`: 上記いずれにも該当しない場合（`evSpanGaps > 0` 発生時は絶対に `"pass"` にならない）

### S3: リアルタイム SVG 2 種と数値範囲外バリデーション・アクセシビリティ
1. リアルタイム SVG 2 種が常に有効 XML かつ有限座標で描画される:
   - 図 1: 16 EV 入力 → SDR 出力トーン圧縮カーブ＆各ブラケット適正露光ガウス重み帯プロファイル図
   - 図 2: ブラケット EV 被覆幅＆ゴースト残存／ハロ／白飛び／暗部潰れ監査バー図
2. すべての数値項目について範囲外値・`NaN`・`±Infinity`・非整数（`bracketCount`）・不正列挙値を厳格拒否し、`aria-invalid`・`aria-describedby`（`useId()` で紐付け）および単一 `role="alert"`（情報通知は `role="status"` と排他）で通知する。
3. 折りたたみボタンの `aria-controls` を `useId()` で生成し、ボタンと `<select>` の両側でキーボード誤動作を防ぐ。IME 変換中・`repeat`・修飾キー（Alt/Ctrl/Meta）押下時は `preventDefault()` を呼ばずに誤作動だけを抑止し、`blockedKeyTargetRef` と `consumeBlockedKeyClick`（`select` の `onChange` 側でも消費、ボタン側 `onKeyUp` クリアは不使用）および `blur` / `pointerdown` 解除で次の正常クリック・選択を妨げない。

### S4: 作品別永続化・50 段 Undo/Redo・両キー分離・完全 3 点ロールバック
1. `useSyncExternalStore` で購読し、`getServerSnapshot` はキャッシュ済み不変スナップショットを返す。
2. 通常キーと隔離キーを `projectId` 可逆タグ付きで完全分離し、`hydrateFromStorage` では両キーを非破壊復元しつつ `snapshotCache = new Map()` をクリアする。
3. 破損 3 パターン（通常キーのみ破損・隔離キーのみ破損・両キー同時破損）のすべてで非破壊隔離され、解除デッドロックに陥らない。`clearScopeQuarantine` の冒頭では `topLevelCorrupted` をガードし（書込 0 回で拒否）、トップレベル破損は `clearTopLevelCorruption()` でのみ復旧できる。
4. ストレージ復元は `persistBothKeysWithReadback` 内の `prevRead` 1 回のみとし、古いキャッシュ（`prevRawCache`）による二重復元破壊を起こさない。
5. 全書込経路（commit / undo / redo / reset / import / clearScopeQuarantine）および `clearTopLevelCorruption()` のサイレントリードバック不一致・片側キー書込成功後の他側失敗・例外時には、通常キー・隔離キーの両キーを元の値（不在キーは `removeItem`）へ復元し、再例外を吸収したうえでメモリ状態・`snapshotCache` 破棄・`lastError = prevLastError` を無条件に 3 点ロールバックする。
6. 未ハイドレート時および `prevRead` 失敗時は早期拒否する。書込前に通常＋隔離キー合算 **UTF-8 4 MiB（4,194,304 bytes）**・100,000 ノードを検査する（UTF-16 文字数ではない）。
7. 50 段 Undo/Redo が作品別独立で動作し、51 回目で最古履歴を破棄する。同値更新は履歴を汚さず、新規編集で Redo スタックを消去する。再読込後の永続状態・履歴整合も検証する。
8. 内部構造は `Map` + `Object.create(null)` + `Object.hasOwn` を徹底し、汚染キー 6 種（`__proto__` / `constructor` / `prototype` / `toString` / `valueOf` / `hasOwnProperty`）を `projectId` 自体および JSON キーとして扱っても安全である。重複キー・必須キー欠落・未知エンベロープを検知して隔離する。

### S5: 確認モーダル二重実行防止・LIFO Escape・`FileReader` 世代管理・`blob:` 3 点検証
1. リセット・隔離解除・破損データ初期化・JSON 上書き取込では確認モーダルを表示する。
   - 同一バッチの素早い 2 連打は `WeakSet` および閉鎖までのロック保持で 1 回のみ実行する。
   - 閉鎖後やエラー後はロックが解放され、再度モーダルを開いて再実行できる。
   - Escape キーは `registerModalEscapeHandler` による LIFO 積層で最前面から閉じ、`window.addEventListener("keydown")` は使用しない。
2. JSON ファイル読込（`FileReader`）では以下を満たす:
   - `FileReader.readAsText` 実行前に 0 B / UTF-8 1 MiB 超過を事前検査し、`abortActiveReader()` の前に選択ファイルを先行退避する。
   - リーダー単位の `WeakSet<FileReader>` で自己中断と外部中断を厳密分離し、世代番号と `projectId` 同期照合で遅着結果を破棄する。中断済み旧リーダーの遅着 `onerror` / `onabort` / `onload` は最新状態や `role="alert"` を上書きしない。
   - 保護遷移（スコープ切替・パネル閉鎖・隔離・`disabled`・アンマウント）で中断し、`onload` 時にも状態を再検査する。
3. 書き出しダウンロードの `blob:` URL は 3 点検証（文字列かつ `blob:` 接頭辞・`"blob:"` 単体や大文字スキームや前後/内部空白の拒否・`new URL(url).protocol === "blob:"`）を行い、`a.click()` 例外時を含め `try/finally` で確実に解放する。不正 URL は revoke せず、既存の `role="alert"` エラーを上書きしない。

### S6: 4 形式書き出し・ラウンドトリップ＆厳格 JSON スキャナ・サニタイズ
1. **JSON HDR 合成パック**: 書き出し→別スコープへの再取込で全設定パラメータ・算出指標・合否が完全一致で往復復元され、不正パック取込時は既存状態および `localStorage` が一切変更されない。非再帰状態機械スキャナで以下を強制する:
   - UTF-8 1 MiB（1,048,576 bytes）上限を BOM 除去前に検査。
   - 単一先頭 `\uFEFF` のみ除去し、BOM のみ・二重 BOM・生／エスケープ `\uFEFF` を拒否。
   - コンテナ入場起点で深さ 16 葉ありを受理・17 を拒否、未閉鎖深さ超過も即拒否。
   - ノード数上限 10,000（10,000 受理 / 10,001 拒否）。
   - キー短縮 5 種（`\b/\f/\n/\r/\t`）拒否、値 `\b/\f` 拒否（値の `\n/\r/\t` は復号許可）。
   - 生および `\uXXXX` エスケープ済み制御文字（`0x00..0x1F` / `0x7F..0x9F` / `0xFEFF`）、孤立サロゲート、重複復号キー、`\uXXXX` を含む汚染キー 6 種、末尾ゴミ、`__quarantined`（エスケープ含む）、`1e309` / `-1e309` を拒否し、極深入力でもスタックオーバーフローしない。
2. **CSV ブラケット＆トーン計測表**: 単一先頭 BOM。RFC 4180 に従い `,` / `"` / `\r` / `\n` をクォート処理する。ローカルパス（POSIX `/Users/`・`/home/`、Windows `C:\`、`file://[^\s"'<>]*`）を先に単一パス `/gi` で除去（`https?://`・`v1.0`・`1/2` は保持）したうえで数式検査を行い、`0x0020`/`0x2060` 等の不可視文字はスキップするが `\t`/`\r`/`\n` はスキップせず検知して `'` を付与する。純負数は `str[0] === "-" && PURE_NEGATIVE_NUMBER_RE.test(str)` のみ免除する。
3. **Markdown HDR 合成仕様書**: 先にローカルパス（S6.2 と同一規則）を除去し、HTML 文字参照復号（`amp`/`colon`/`tab`/`newline`/`nbsp`/数値・サロゲート参照・二重参照・C0-C1）＋不可視除去（`0x2060..0x2069` 含む）を最大 8 回反復する。タブ・改行挟み込み危険スキームや非収束入力は fail-closed で中和し、コードフェンスを無害化、`<` をエスケープ、非有限値は `"—"` とする。
4. **SVG 図版**: ラベルを含めて禁止トークンを中和し、全色を HEX 解決する。大文字小文字を問わず `var(` / `url(` / `<clipPath` / `<foreignObject` / `<script` / `on*=` / `src=` / `href=` / `style=` / `data:` / `javascript:` はゼロ。XML 5 文字エスケープおよび `0xFFFE`/`0xFFFF` を含む不正 XML 制御文字除去を行い、`DOMParser`（利用可能な環境）での `parsererror` ゼロおよび不在時の整形式チェック＋S7 実 Chrome パース検証で整形式を担保する。

### S7: テーマ変数整合・レスポンシブ実画面・回帰ゼロ
1. `HdrBracketMergeStudioPanel.tsx` は `src/styles/theme.css` 定義済み変数のみを使用し、ハードコード色・10px 未満フォント・禁止クラスを含まない。
2. 実 Chrome の展開状態（ダーク 3 サイズ `1920x1080` / `1280x800` / `390x844` ＋ ライト 3 サイズ）で `docOverflow: false`、`panelOverflow: false`、`smallFonts: 0` を確認する。
3. 変更前 3 枚＋変更後 3 枚（計 6 枚）を赤枠・吹き出し付きで PR 本文へ添付する。

## 成功の外部観測条件

- `src/scenarios/hdr-bracket-merge-1387.test.ts` が React 19 `createRoot` + `<StrictMode>` + `act` を含め S1〜S7 の定量実テストを全通過し、偽陽性ゼロ・stderr `act(...)` 警告ゼロであること。
- 既存テスト（`photo-detail-dehaze-404.test.ts`・`detail-dehaze-presets-847.test.ts`・`photo-retouch-panels-qa-806.test.ts`・`ux-v25-polish-649.test.ts`）がすべて通過すること。
- `npx tsc --noEmit` 0 errors、`npx biome check <変更5ファイル>` 0 errors / 0 warnings、`python3 scripts/arch-check.py` PASSED、`npm run build` 成功。
- 実装前シナリオ独立レビューおよび実装後独立監査で `APPROVED` を取得し、Ready for review へ更新すること。
