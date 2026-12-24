# 光点滅（パカパカ／PSE）・飽和赤フラッシュ・空間縞模様 安全検査＆自動輝度軽減スタジオ（Issue #1319）

## 目的と対象利用者

アニメ制作者・テレビ番組編集者・配信動画クリエイターが、爆発・雷撃・ライブ照明・戦闘エフェクトなど明滅の激しい映像を地上波放送や配信プラットフォームへ納品する前に、Shitateya の納品前チェック（QC）画面内で、国際放送基準（ITU-R BT.1702 / Ofcom）・日本民放連基準（NAB）・キッズ／教育向け厳格基準の 3 規格による光過敏性発作（PSE / パカパカ）・飽和赤フラッシュ・空間縞模様の自動検査、違反タイムコード一覧、輝度変動＆フラッシュ密度タイムライン図、自動輝度減衰（パカパカ軽減）適用前後の合否比較、50 段 Undo/Redo、作品単位の永続化と破損隔離、および 4 形式書き出し（JSON / CSV / Markdown 納品適合証書 / SVG タイムライン図）・設定パックの再読込まで完結できるようにする。

### 実装制約・非接触境界

- **ZERO-RUST（フロントエンド専用）**: Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は一切変更せず、`cargo` コマンドも実行しない。
- **担当 6 ファイル境界**: 変更・追加対象は以下 6 ファイルのみに限定する。
  - `docs/system/scenarios/pse-flash-qc-1319.md`
  - `src/features/topbar/pseFlashQcEngine.ts`
  - `src/features/topbar/pseFlashQcStore.ts`
  - `src/features/topbar/PseFlashQcStudioPanel.tsx`
  - `src/features/topbar/DeliveryQcPanel.tsx`（末尾へ初期折りたたみで最小配線 +2〜8 行のみ）
  - `src/scenarios/pse-flash-qc-1319.test.ts`
- **並行作業領域非接触**: `Photo*` / `PenCutout*` / `VectorBoolean*` / `RetouchHeal*` / `BrushDynamics*` / `Liquify*` / `PuppetMesh*` / `TextWarp*` / `LutBrowser*` / `Scene3D*` / `Keying*` / `Audio*` / `ExportModal.tsx` / `TopBar.tsx` / `LayersPanel.tsx` には一切触れない。
- **既存機能・既存テスト非退行**: 既存の納品前 QC 機能および `src/scenarios/delivery-qc-1235.test.ts` を全件維持する。`DeliveryQcPanel.tsx` 末尾へ初期折りたたみ状態で統合し、初期折りたたみ時は `localStorage.setItem` を 0 回とする。親 `disabled={true}` 時は展開ボタンおよびスタジオ内の操作要素（隔離解除導線を含む）を無効化する。
- **折りたたみ外側の警報・確認モーダル配置**: スタジオ外側は `<div data-testid="pse-flash-qc-panel">` と `<button aria-expanded>` で構成し、ネイティブ `<details>` 要素の内側には閉じ込めない。これにより、折りたたみ状態であってもストレージ破損・スコープ隔離の `role="alert"` バナーおよび隔離解除の確認モーダルが実画面で可視かつ操作可能となる。

### 放送・配信基準プロファイル（3 規格）

- **`itu_bt1702`（国際放送 ITU-R BT.1702 / Ofcom）**:
  - 最大フラッシュ周波数上限: `3` flashes/sec（1 秒スライディング窓内の反対方向遷移対数が上限超過で違反）
  - 影響面積比閾値: `>= 25%`
  - 相対輝度変化閾値: `|ΔL| >= 0.10` かつ暗側基準 `min(L_prev, L_curr) <= 0.80`
  - 飽和赤判定: `R / (R + G + B) >= 0.80`（少なくとも片側フレームが飽和赤）かつ飽和赤遷移スコア `320 * |Δ(R - G - B)| >= 20`
  - 空間縞模様判定: `stripePairs >= 5` かつ `stripeContrastPct >= 50` かつ `affectedAreaPct >= 25`
  - 要修正（warn）判定: 違反（fail）が 0 件でも、1 秒窓内の有効遷移が上限ちょうどに達する接近警告（`warnFlashRateHz`）、または連続高密度区間（`maxConsecutiveWarnFrames` 以上）が検出された場合
- **`nab_japan`（日本民放連 NAB / アニメ・地上波パカパカ基準）**:
  - 最大フラッシュ周波数上限: `3` flashes/sec（赤フラッシュと連続輝度遷移をより厳格に監視）
  - 影響面積比閾値: `>= 20%`
  - 相対輝度変化閾値: `|ΔL| >= 0.10` かつ暗側基準 `<= 0.80`
  - 飽和赤判定: `R / (R + G + B) >= 0.75` かつ `320 * |Δ(R - G - B)| >= 18`（赤フラッシュ単独の連続監視を強化し、1 秒窓で赤遷移対 `>= 2` を要修正警告、`>= 3` 以上または輝度含め `> 3` で不合格）
  - 空間縞模様判定: `stripePairs >= 5` かつ `stripeContrastPct >= 40` かつ `affectedAreaPct >= 20`
- **`strict_kids`（キッズ・教育向け厳格基準）**:
  - 最大フラッシュ周波数上限: `2` flashes/sec
  - 影響面積比閾値: `>= 15%`
  - 相対輝度変化閾値: `|ΔL| >= 0.08` かつ暗側基準 `<= 0.85`
  - 飽和赤判定: `R / (R + G + B) >= 0.72` かつ `320 * |Δ(R - G - B)| >= 15`
  - 空間縞模様判定: `stripePairs >= 4` かつ `stripeContrastPct >= 35` かつ `affectedAreaPct >= 15`

### 決定論的シーン見本（6 種）

1. `normal_drama`（通常ドラマ）: 緩やかな輝度変化のみで全 3 基準において合格（`pass`）。
2. `anime_battle_flash`（戦闘エフェクト点滅）: 雷撃・爆発を想定した高頻度明暗反転により、軽減前は輝度フラッシュ違反（`fail`）、自動軽減適用で改善・合格可能。
3. `saturated_red_flash`（飽和赤フラッシュ）: 強い赤色点滅を含み、軽減前は飽和赤フラッシュ違反（`fail`）。
4. `concert_strobe`（ライブストロボ）: 連続的な高速明滅を含み、軽減前は連続ストロボ超過違反（`fail`）。
5. `high_contrast_stripes`（高コントラスト縞模様）: 細い高コントラスト縞模様が広い面積を占め、空間縞模様違反（`fail`）。
6. `mitigated_safe_cut`（軽減適用済み安全カット）: 軽減設定が有効で、適用前後に比べ安全基準を満たし合格（`pass`）。

### 入力上限・パラメータ仕様

- **フレームレート（`fps`）**: `23.976 | 24 | 25 | 29.97 | 30 | 50 | 59.94 | 60`（左記以外の値は拒否または安全な規定値フォールバック）。1 秒スライディング窓は `windowFrames = Math.max(1, Math.round(fps))`。
- **ラベル（`label`）**: 0〜80 文字、単一行。**`trim()` の前**に制御文字（`0x00..0x1F` / `0x7F..0x9F`）・`\u2028` / `\u2029` / `\uFEFF`・生および `\uXXXX` 孤立サロゲートを拒否する。
- **フレーム列（`frames`）**: 最大 `600` フレーム、最小 `2` フレーム（手動削除時は 2 フレーム未満への削除を拒否して安全状態維持）。各フレーム `{ frameIndex, luminance, redNorm, greenNorm, blueNorm, affectedAreaPct, stripePairs, stripeContrastPct }`:
  - `frameIndex`: 整数 `0..599`（同一フレーム列内の重複を拒否し、昇順管理）
  - `luminance`: `0..1`
  - `redNorm` / `greenNorm` / `blueNorm`: `0..1`
  - `affectedAreaPct`: `0..100`
  - `stripePairs`: 整数 `0..32`
  - `stripeContrastPct`: `0..100`
- **自動パカパカ軽減パラメータ**:
  - `mitigationEnabled`: 真偽値
  - `mitigationStrengthPct`: `0..100`（%）
  - `maxLuminanceDelta`: `0.05..0.30`
  - `redDesaturatePct`: `0..100`（%）
- **数値安全性**: すべての数値入力は `Number.isFinite` 検査・範囲検証・`-0` の `0` 正規化を行い、`NaN` / `±Infinity` を一切漏洩させない。範囲外・非数値入力時は該当入力に `aria-invalid="true"` を設定し、ストア状態・Undo 履歴・永続データを変更せず直前の正常値を維持する。

## シナリオ 1: 3 規格・6 シーン見本・フレーム編集・自動輝度軽減のリアルタイム検査

1. **スタジオ展開と初期表示**:
   - 納品前チェック画面の末尾にある折りたたみボタン「光点滅（パカパカ）安全検査スタジオ」を押して展開すると、3 規格切替・6 シーン見本切替・FPS 選択・フレーム編集・自動軽減設定・合否バッジ（合格／要修正／不合格）・違反タイムコード一覧・軽減前後比較指標カード・リアルタイム SVG タイムライン図・書き出し／読込エリアが表示される。
   - 初期折りたたみ状態では `localStorage.setItem` を呼ばず、確認モーダルおよび Escape ハンドラを登録しない。
2. **ITU-R BT.1702 準拠 PSE 検査アルゴリズム**:
   - 隣接フレーム間で相対輝度変化 `ΔL`・暗側基準 `min(L_prev, L_curr)`・飽和赤比率 `R/(R+G+B)` と飽和赤遷移スコア `320 * |Δ(R - G - B)|`・空間縞模様（対数・コントラスト・面積比）を判定する。
   - 1 秒スライディング窓内で反対方向遷移（明→暗と暗→明の反転対）を計上し、`maxFlashRateHz`・`maxRedFlashRateHz`・`maxAffectedAreaPct`・`peakRedScore`・違反区間（種別 `luminance_flash` / `red_flash` / `continuous_strobe` / `spatial_stripe`、開始／終了タイムコード `HH:MM:SS:FF`、ピーク値、影響面積、重大度 `fail` / `warn`）を厳密に算出する。
   - 6 種のシーン見本は互いに異なる判定・数値特性を持ち、`normal_drama` と `mitigated_safe_cut` は `pass`、他 4 種の違反見本は `fail` として検出される。
   - 同一フレーム列でも `itu_bt1702` / `nab_japan` / `strict_kids` の規格切替により閾値・警告件数・合否結果が即座に再計算される。
3. **フレームの追加・編集・削除**:
   - 利用者はカスタムフレームの追加・数値編集・削除ができ、すべての操作が即座に合否・違反タイムコード一覧・SVG タイムライン図へ反映される。
   - 600 フレーム上限超過・重複フレーム番号・範囲外数値・2 フレーム未満への削除は明確なエラーメッセージとともに拒否され、直前の正常状態を保つ。
4. **自動パカパカ軽減シミュレーション（Before vs After 比較）**:
   - `mitigationEnabled` を有効化し、`mitigationStrengthPct`・`maxLuminanceDelta`・`redDesaturatePct` を調整すると、違反リスクのある輝度遷移レート・飽和赤成分・高コントラスト縞模様が適応的に減衰される。
   - 比較指標カードは適用前（Before）と適用後（After）を並置し、合否遷移（例: `不合格 → 合格`）、残存違反件数、最大フラッシュ率低減（Hz）、最大飽和赤スコア低減を定量表示する。
   - `mitigationEnabled === false` または軽減強度 `0` かつ赤彩度低減 `0`（縞模様・輝度非減衰）時は After と Before が整合する。
5. **リアルタイム SVG タイムライン図**:
   - 適用前／適用後の輝度カーブ、1 秒窓フラッシュ密度バー、選択基準のフラッシュ上限ライン、および違反区間のハイライト帯を単一のレスポンシブ SVG 内に描画する。すべての座標・寸法は有限数で、外部参照を含めない。

## シナリオ 2: 作品単位永続化・50 段 Undo/Redo・3 点ロールバック・破損隔離

1. **スコープ分離と汚染キー防御・未ハイドレート保護**:
   - `projectId`（`scopeKey`、省略・空白のみは `__default__`）ごとに独立した `Map` バケットで `localStorage` に永続化する。
   - `Object.create(null)` と `Object.hasOwn` を徹底し、`toString` / `__proto__` / `constructor` / `prototype` / `hasOwnProperty` / `valueOf` の 6 種すべてを汚染せず安全に分離・読書きできる。
   - すべての変更操作（更新・見本適用・初期化・Undo・Redo・インポート・隔離解除）は先頭でハイドレート完了を確認し、未ハイドレート状態からの消失更新や誤上書きを防ぐ。
   - `useSyncExternalStore` が返すスナップショットは不変キャッシュ参照を保ち、無限再レンダーを起こさない。
   - 作品切替時はローカル下書き・確認モーダル・進行中 `FileReader`・一時フィードバックをリセットする。
2. **50 段 Undo/Redo と確認モーダル**:
   - 成功した設定変更・見本切替・フレーム編集・初期化・JSON 取込を最大 50 段まで Undo / Redo できる。51 段目で最古履歴を破棄し、Undo 後の新規操作で Redo スタックを消去する。拒否操作・失敗操作・同値適用は履歴を変更しない。
   - 「検査データを初期化」・JSON 上書き取込・隔離解除は確認モーダルを経由する。Cancel では状態・履歴・ストレージが完全不変で、再オープン後の Confirm は正常動作する。別 `nativeEvent` の 2 連打でも `WeakSet<ConfirmAction>` により単回実行（`setItem` 1 回）にとどめる。
3. **3 点ロールバックと破損データ保持**:
   - 保存前に `prevReadOk` と直前生値（`string | null`）を取得し、書き込み直後に読み戻し検証する。
   - 例外・容量超過・読み戻し不一致時は、メモリ状態・Undo/Redo 履歴・ストレージの 3 点を原子的に巻き戻し、スタジオ内の単一 `role="alert"` で通知する。
   - `prevReadOk === false` またはトップレベル破損時は、`removeItem` や無断上書き消去を行わず破損生データを保持する。
   - **トップレベル破損の明示的隔離解除が保存失敗した場合も、メモリ状態・破損フラグ・ストレージの 3 点すべてを元の破損状態へ巻き戻す**。
4. **単一パック vs 合算ストレージ上限分離・スコープ単位隔離**:
   - **単一パック JSON 上限**: UTF-8 `1,048,576` B（1 MiB・BOM 除去前に検査）／`10,000` JSON 値ノード／深さ `16`。
   - **合算ストレージ復元上限**: UTF-8 `4,194,304` B（4 MiB）／`100,000` ノード／深さ `16`。
   - トップレベル構造が健全な状態で 1 作品バケットのみ破損している場合、他作品の健全データを保護しつつ破損作品のみ無汚染 `__quarantined` マーカー（元の破損値を保持）で隔離する。
   - 隔離中の作品では折りたたみ状態でも `role="alert"` バナーが表示され、通常書込はブロックされる。他作品の保存時も隔離マーカーを無汚染のまま維持し、UI の確認モーダル経由でのみ隔離解除できる。

## シナリオ 3: 厳格 JSON スキャナ・競合安全ファイル読込・4 形式書き出し防御

1. **厳格 JSON スキャナ**:
   - BOM 除去前に UTF-8 `1,048,576` B（合算復元時は `4,194,304` B）境界を検査する。
   - オブジェクトキー内の短縮エスケープ（`\b` / `\f` / `\n` / `\r` / `\t`）、`0x00..0x1F` / `0x7F..0x9F` / `0xFEFF`、生および `\uXXXX` 孤立・逆順サロゲート（有効サロゲートペアは受理）、同一オブジェクト内重複復号キー、汚染キー 6 種、全階層 `__quarantined`（エスケープ含む）、非有限オーバーフロー数値（`1e309` 等）、末尾カンマ・末尾余剰文字を全面拒否する。
   - 一方で文字列値内の `"__proto__"` や `"__quarantined"` など通常の文字列データは誤拒否しない。
2. **`FileReader` 読込境界と中断順序**:
   - 新規ファイル選択時は、0 B・上限超過検査**より前**に進行中の `abortActiveReader()` を必ず実行する。
   - UTF-8 `1,048,576` B 境界（`1,048,577` B 以上拒否）・0 B・BOM のみ・空白のみ・復号後非文字列・復号後 UTF-8 超過を拒否する。
   - 競合読込・スコープ切替・折りたたみ閉鎖・`disabled` 化・アンマウント時は進行中 `FileReader` を `abort()` する。自己起動 `abort` は無通知、現世代の外部 `onabort` のみエラー通知し、遅着イベントは完全に無視する。
3. **4 形式書き出し防御（JSON / CSV / Markdown 納品適合証書 / SVG タイムライン図）**:
   - **JSON**: 再読込可能な正規パック（内部マーカー非混入）。
   - **CSV**: 先頭単一 BOM（`\uFEFF`）、セル内 `\uFEFF` 除去、不可視先頭空白（NBSP / 全角空白 `\u3000` / ゼロ幅 `\u200B-\u200D` / 改行 / 制御文字 / 混入 BOM・`\t` / `\r` 非スキップ）に対する数式インジェクション防御（純負数は数値として保持）、単一パス正規表現で先頭 `https?://...` を保護しつつ `file://(?:localhost)?/...`・`/Users/`・`/home/`・`[A-Za-z]:[\\/]` のローカルパスを除去（後続 `v1.0` / `1/2` 保持）。
   - **Markdown 納品適合証書**: 先にローカルパス除去 → 不可視文字・名前付き／数値 HTML 文字参照（`&#106;`・`&#x6a;`・`&colon;`・`&tab;`・`&newline;`・`&nbsp;` の任意長連鎖含む）混入の危険スキーム遮断 → 単一パスで `\` / `|` / `<` / `>` / `[` / `]` / `(` / `)` / `` ` `` / `*` / `_` をエスケープ（内部マーカー二重エスケープ回避）・改行無害化・非有限値 `"—"`。
   - **SVG タイムライン図**: すべての CSS 変数を正規 HEX 色へ解決（`var(--...)` 残留ゼロ・外部参照ゼロ）、XML 5 文字エスケープ、制御文字除去、有限正数 `viewBox`。
   - **ダウンロード `blob:` URL 3 点検証**: `typeof === "string"`・`startsWith("blob:")`・空白なし非空かつ `new URL(url).protocol === "blob:"` を満たす場合のみ実行し、`anchor` の取り外しを含む `try/finally` で `revokeObjectURL`・エラー時成功通知抑止・アンマウント時の残存回収を保証する。

## シナリオ 4: キーボード安全性・単一アラート・テーマ規約・実画面検証

1. **キーボード安全性と LIFO Escape**:
   - 確認モーダル表示中のみ `registerModalEscapeHandler` を登録し、2 重登録時は LIFO で最上位だけを閉じる。通常時・閉鎖時・スコープ切替時・アンマウント時は `hasActiveModalEscapeHandler() === false` を保証し、`window.addEventListener("keydown")` は使用しない。
   - ボタン上キーボード操作では、`Enter` / `" "` かつ IME 変換中（`isComposing` / `keyCode === 229`）・`repeat`・`altKey`・`ctrlKey`・`metaKey` で `e.preventDefault()` を抑止し、`Ctrl+S` / `Alt+1` / `Cmd+S` 等を遮断しない。`disabled`・`ev.currentTarget.disabled`・隔離ロック時はガードする。
2. **スタジオ内単一 `role="alert"` と `role="status"` 排他切替**:
   - 破損時連続 2 回読取・`<StrictMode>` 二重マウント・保存／読込失敗時を含め、スタジオ内の `role="alert"` 要素数は常に最大 1 個。通常情報通知（`info`）表示時は `role="status"` へ排他切替し、不要な警告読み上げを防ぐ。
3. **テーマ規約・レスポンシブ 3 サイズ×両テーマ・実 DOM テスト**:
   - `PseFlashQcStudioPanel.tsx` は `src/styles/theme.css` 定義済み CSS 変数のみを使用し、ハードコード色・`rgba(`・`10px` 未満文字・小数 px 文字・`disabled:opacity-(!=100)`・中間透過 `opacity-(30|40|45|50|60|70|80|95)`・`truncate`・`maxLength=`・`bg/border/text-(white|black)` をゼロに保ち、`break-words` および `useId()` を用いる。
   - ゼロ依存 `MiniDoc` / `MiniElement` ハーネス＋本物の React 19 `createRoot` + `<StrictMode>` で全主要契約を実実行検証する（`typeof document === "undefined"` スキップ禁止）。
   - 実 Chrome の展開状態でダーク 3 サイズ（`1920x1080` / `1280x800` / `390x844`）およびライト 3 サイズ（`1920x1080` / `1280x800` / `390x844`）で `docOverflow: false`・`panelOverflow: false`・`smallFonts: 0` を確認する。
