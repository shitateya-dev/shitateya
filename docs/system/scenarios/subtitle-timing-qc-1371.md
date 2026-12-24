# 多言語字幕タイミング QC・ショットカット安全スナップ＆自動整列修復スタジオ（Issue #1371）

## 利用者と目的

動画編集者や配信向けの多言語字幕担当者が、完成前の映像へ載せる日本語・英語などの字幕キュー列と場面切り替わり（ショットカット）時刻に対し、配信規格ごとの読字速度（CPS）・1 行最大文字数・最大行数・最短／最長表示時間・最小フレームギャップ・ショットカット危険帯跨ぎ・時刻重なりを一括検査し、違反箇所を視覚確認しながら決定論的な自動整列修復・設定保存・やり直し・4 形式書き出し・安全な再読み込みを画面内で完結できるようにする。

## 対象スコープと境界

- **ZERO-RUST フロントエンド限定（6 ファイルのみ）**:
  1. `docs/system/scenarios/subtitle-timing-qc-1371.md`（本シナリオ定義）
  2. `src/features/timeline/subtitleTimingQcEngine.ts`（純粋計算・規格定義・自動整列修復・見本 6 種・SVG 2 種・4 形式書き出し・厳格 JSON スキャナ・サニタイズ）
  3. `src/features/timeline/subtitleTimingQcStore.ts`（`projectId` 分離 `localStorage` 永続化・通常/隔離キー分離・50 段 Undo/Redo・全書込経路 3 点ロールバック）
  4. `src/features/timeline/SubtitleTimingQcStudioPanel.tsx`（折りたたみ式スタジオパネル・隔離/破損解除確認モーダル・LIFO Escape・`FileReader` 世代管理・ボタン両側ガード）
  5. `src/features/timeline/SubtitleLocalizationPanel.tsx`（既存コード完全非破壊・末尾への最小配置のみ）
  6. `src/scenarios/subtitle-timing-qc-1371.test.ts`（React 19 `createRoot` + `<StrictMode>` + `act` による S1〜S7 定量実テスト）
- **非接触領域**: Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` および他 PR 領域（`photo/`・`scopes/`・`audio/`・`color/`・`cel_timesheet/`・`scene3d/`・`AudioMixerPanel.tsx`・`SpeedRampPanel.tsx`・`TopBar.tsx`・`LayersPanel.tsx`）には一切触れない。
- **ボーイスカウト確認**: 既存の `SubtitleLocalizationPanel.tsx` および `subtitleLocalizationEngine.ts` は翻訳・用語集・基本読了速度表示を担っており、ショットカット安全スナップ・時刻重なり／最小フレームギャップの決定論的自動整列修復・タイムライン違反図・CPS 棒グラフ・隔離キー付き永続化は存在しない。既存テスト（`subtitle-l10n-1258.test.ts`・`subtitle-batch-qc-582.test.ts`）との重複や構造移動は不要であり、末尾への局所追加で完結するため先行リファクタリングは不要。

## 配信規格プロファイルと検査規則

### 1. 4 種配信規格プロファイル（`SubtitleQcProfileId`）

| 項目 | `netflix_ja` | `netflix_en` | `broadcast_nhk_ja` | `youtube_fast` |
| :--- | ---: | ---: | ---: | ---: |
| 言語モード | `ja`（日本語） | `en`（英語） | `ja`（日本語） | `ja` / `en` 切替 |
| 最大 CPS（文字/秒） | `4.0` | `20.0` | `4.0` | `7.0`（日）/ `25.0`（英） |
| 1 行最大書記素数 | `13` | `42` | `15` | `20` |
| 最大行数 | `2` | `2` | `2` | `2` |
| 最短表示時間（ms） | `833` | `833` | `1000` | `600` |
| 最長表示時間（ms） | `7000` | `7000` | `6000` | `8000` |
| 最小ギャップ（frames） | `2` | `2` | `3` | `1` |
| ショット安全帯（±frames） | `2` | `2` | `3` | `2` |

- 対応フレームレート（`SupportedFps`）: `23.976 | 24 | 25 | 29.97 | 30 | 60`。
- フレーム時間変換: `frameMs = 1000 / fps`、`minGapMs = Math.ceil(profile.minGapFrames * frameMs)`（最小ギャップ違反ゼロの収束を保証するため切り上げ整数 ms を使用）。
- ショット安全帯: `shotSnapWindowMs = Math.round(snapFrames * frameMs)`（利用者がカスタム `snapFrames: 0..6` で調整可能、既定値は規格値）。`snapFrames === 0` のときは `shotSnapWindowMs = 0`（危険帯検査無効）。
- **有効文字数（`effectiveChars`）**: 行単位に `Intl.Segmenter(undefined, { granularity: "grapheme" })`（非対応環境はコードポイント列）で trim 後の行内書記素数を計数し、改行を除いた合計を `effectiveChars` とする。`line_overflow` 判定も同じ trim 後行書記素数基準を用いる。日本語（`ja`）モードでは全角・半角ともに 1 書記素 = 1.0 文字として厳密計数し、英語（`en`）モードでは行内の連続スペースも含め行単位書記素数（trim 後）を計数する。
- **CPS 算出**: `cps = durationMs > 0 ? effectiveChars / (durationMs / 1000) : Infinity`。非有限値・負のゼロ（`-0`）は正規化し、JSON パックでは**入力構成（`profileId` / `languageMode` / `fps` / `snapFrames` / `cues` / `shotCutMs`）と有限数値サマリのみ**を保存（非有限 CPS は JSON 上 `null` とし再読込時に再計算）する。SVG / Markdown では非有限値を `"—"` として安全にフォーマットする。
- **入力バリデーション**: `fps` は対応 6 種のみ、`snapFrames` は整数 `0..6`、`languageMode` は `"ja" | "en"`（`youtube_fast` 含む全規格で保持）、`cues`（最大 500 件）は各 `id` 非空・一意・`text` 文字列（空文字または最大 2000 文字、非文字列拒否）・`startMs` / `endMs` とも有限非負整数（`0..86_400_000`）かつ `startMs < endMs`、`shotCutMs`（最大 500 件）は各要素有限非負整数（`0..86_400_000`）。範囲外・`NaN`・`Infinity` は即拒否する。

### 2. 厳密検査項目（`evaluateSubtitleTimingQc`）

各キュー（`startMs < endMs`, `text`, 昇順ソート済み `id` タイブレーク）と昇順・重複排除済みショットカット時刻列 `shotCutMs[]` に対し、以下 7 種の違反をすべて定量検出する：

1. `overlap`（重大度 `fail`）: 先行する全キューのうち `activeMaxEndMs > next.startMs` を満たす重なりをすべて検出する（連続ペア `(prev, next)` のみでなく、例: `A=[0,5000]`, `B=[1000,2000]`, `C=[3000,4000]` の非隣接重なり `A↔C` も漏らさず検出）。
2. `gap_too_short`（重大度 `fail` / `warn`）: `overlap` ではない隣接ペアにおいて `0 <= next.startMs - prev.endMs < minGapMs`。ギャップが `0`（完全密着）または `minGapMs / 2` 未満なら `fail`、`minGapMs / 2 <= gap < minGapMs` なら `warn`。
3. `duration_too_short`（重大度 `fail`）: `durationMs < minDurationMs`（瞬間チカチカ）。
4. `duration_too_long`（重大度 `warn`）: `durationMs > maxDurationMs`（居座り超過）。
5. `cps_exceeded`（重大度 `warn` / `fail`）: `cps > maxCps`。`cps > maxCps * 1.25` なら `fail`、`maxCps < cps <= maxCps * 1.25` なら `warn`。
6. `line_overflow`（重大度 `fail`）: 行数 `> maxLines`、またはいずれかの行の trim 後書記素数 `> maxCharsPerLine`。
7. `shot_cross_unsafe`（重大度 `warn`）: `shotSnapWindowMs > 0` のとき、キュー開始 `startMs` または終了 `endMs` のいずれかがショットカット時刻 `cut` に対して `0 < |edge - cut| < shotSnapWindowMs` を満たす（危険帯に近接・チカチカ跨ぎ）。

- **総合判定（`verdict`）**: `failCount > 0` → `"fail"`、`failCount === 0 && warnCount > 0` → `"warn"`、違反ゼロ → `"pass"`。

### 3. 決定論的自動整列修復（`autoRepairSubtitleCues`）

`applyAutoRepair = true` 時に、各キューを時刻昇順（`id` タイブレーク）で決定論的に修復し、`repairedCues`・`changes[]`（移動量 `deltaStartMs` / `deltaEndMs`・理由タグ）・`unresolvableCount`・`reportBefore`・`reportAfter` を返す。

- **安全時刻制約（0ms 下限 & 危険帯回避）**:
  - すべての時刻は `>= 0` に下限クランプする。
  - ある時刻 `edge` は全 `cut ∈ shotCutMs` に対して `edge === cut || Math.abs(edge - cut) >= shotSnapWindowMs`（または `shotSnapWindowMs === 0`）を満たすとき「安全」と定義する。
  - 隣接キューの安全な分離間隔として、修復時はまず `minGapMs` を必須とし、終了・開始がショット危険帯へ落ちない候補のみを選ぶ（`minGapMs < shotSnapWindowMs` の場合は `cut` 直接吸着または `cut - shotSnapWindowMs` / `cut + shotSnapWindowMs` を優先し、`cut - minGapMs` が危険帯に残る位置を採用しない）。
- **決定論的スナップ↔整列の有限反復（最大 12 パス）**:
  - 各パスで昇順に以下を適用し、変更 0 件で早期収束する：
    1. **開始エッジの危険帯解消 & 最小ギャップ確保**: `startMs` を `max(0, prevEnd + minGapMs)` 以上かつ全カットに対し安全な最小時刻（危険帯に当たれば `cut` が制約内なら `cut`、さもなければ `cut + shotSnapWindowMs`）へ配置する。
    2. **終了エッジの目標尺 & 危険帯解消**: `durationMs < minDurationMs` の伸長は「次キュー開始 `- minGapMs`」と「直後のカットの安全上限（`cut - shotSnapWindowMs`、ただし `cut` ちょうどより手前で安全に収まる場合はそこ、入らなければ `cut`）」のうち小さいほうまでとし、それ以上の伸長は行わない（冪等性担保）。危険帯の終了エッジは `startMs + minSafeDur`（`minSafeDur = Math.min(origDur, minDurationMs)` または最小保護尺 `MIN_REPAIRABLE_MS = 100`）以上で、`cut - shotSnapWindowMs` → `cut` → `cut - minGapMs`（安全な場合のみ）→ `cut + shotSnapWindowMs` の順に安全配置する。
    3. **重なり／ギャップ不足解消**: 非隣接を含む先行最大終了時刻 `activeMaxEndMs` との間に `minGapMs` 以上を確保する。前キューを切り詰め可能（`prevStart + minSafeDur` 以上かつ安全位置が存在）なら前キュー終了を詰め、できなければ次キュー（`startMs` と尺維持のため `endMs`）を安全な後方時刻へシフトする。
  - **解消不能ケースの明示契約**: 密なショットカット（`0 < cut2 - cut1 < shotSnapWindowMs` で `cut1` / `cut2` のいずれも他カット危険帯内）や `0ms` 直近の極短キューで数学的に非危険帯と最小保護尺が両立しない場合は、負時刻や `startMs >= endMs` を決して生成せず、残存違反件数を `unresolvableCount` として明示報告する。解決可能入力（`shot_cross_overlap_fail` 等）では **`overlap === 0`・`gap_too_short === 0`・`shot_cross_unsafe === 0`** へ確実に収束する。
- **完全不変・冪等契約**:
  - 入力が既に昇順（かつ `overlap`・`gap_too_short`・`shot_cross_unsafe`・`duration_too_short` が 0 件）であれば、**1ms も変更せず完全不変**（`changedCount === 0`、`repairedCues` が元と全項目完全一致）。未ソート入力で修復可能な違反がない場合も各キューの `startMs`/`endMs` 自体は 1ms も変えず昇順安定性のみ保持する。
  - 修復済み配列に対して再度 `autoRepairSubtitleCues` を実行しても **変更 0 件（冪等）**。
  - テキスト内容（`text`）およびキュー `id` は自動整列で一切改変しない。

### 4. 6 種実務字幕見本

| ID | 名称 | 既定規格 / FPS | 期待判定（未修復） | 自動整列後期待 |
| :--- | :--- | :--- | :--- | :--- |
| `ja_drama_clean` | 日本語ドラマ合格見本 | `netflix_ja` / `23.976` | 必ず `pass` | 1ms も不変（変更 0 件） |
| `en_doc_clean` | 英語ドキュメンタリー合格見本 | `netflix_en` / `24` | 必ず `pass` | 1ms も不変（変更 0 件） |
| `anime_fast_dialogue_warn` | 早口アニメ台詞 CPS 警告見本 | `netflix_ja` / `24` | 必ず `warn`（`cps_exceeded`） | 重なり/ギャップ/跨ぎ 0 件 |
| `shot_cross_overlap_fail` | 時刻重なり＋ショット跨ぎ＋ギャップ不足複合違反見本 | `netflix_ja` / `24` | 必ず `fail`（`overlap`・`gap_too_short`・`shot_cross_unsafe` すべて > 0） | **`overlap === 0`・`gap_too_short === 0`・`shot_cross_unsafe === 0`** |
| `broadcast_line_overflow_fail` | 3 行・行長超過・瞬間表示テスト | `broadcast_nhk_ja` / `29.97` | 必ず `fail`（`line_overflow`・`duration_too_short`） | 行長超過は維持・瞬間表示は改善方向 |
| `bilingual_timing_stress` | 高密度 29.97fps タイムコード境界テスト | `youtube_fast` / `29.97` | 定量検出・非クラッシュ | 重なり/ギャップ/跨ぎ 0 件 |

### 5. リアルタイム SVG 2 種 & 4 形式書き出し

1. **タイムライン配置＆ショットカット図（SVG）**: 各キュー矩形（違反種別ハイライト）、ショットカット縦破線、安全帯シェーディング、修復前／修復後の 2 段比較表示（トグル連動）。
2. **キュー別 CPS 読字速度棒グラフ（SVG）**: 各キュー CPS 棒、規格 `maxCps` 上限水平破線、超過バーの強調表示。
- **SVG 安全性**: テーマ HEX 解決済み（`var(` / `url(` / `<clipPath` / `<script` / `<foreignObject` / 属性 `on*=` ゼロ）、XML 1.0 非許容制御文字（`\x00-\x08`, `\x0B`, `\x0C`, `\x0E-\x1F`）および孤立サロゲート除去、XML 5 文字（`& < > " '`）エスケープ、`DOMParser` で `parsererror` ゼロ。0 キュー・`totalDurationMs === 0`・`cps === Infinity` 時のゼロ除算を防止（非有限 CPS はラベル `"—"` とし安全描画）。
- **4 形式書き出し**:
  1. JSON 字幕 QC パック（単一パック UTF-8 1 MiB / 10,000 ノード / 深さ 16 上限、`schemaVersion: 1`、入力構成と有限値サマリ）
  2. CSV キュー検査表（単一先頭 `\uFEFF` BOM、数式注入ガードは先頭不可視文字［ASCII 半角スペース `0x0020` と `0x2060..0x2069`、`0x200B..0x200F`、`0xFEFF`］をスキップし、`\t`/`\r`/`\n` は**スキップせずそれ自体を危険開始文字 `[=+\-@\t\r\n]` として判定**して純負数 `/^-?\d+(?:\.\d+)?$/` を除き先頭に `'` を付与、単一パス `/gi` ローカルパス除去［`file://[^\s"'<>]*` 含む］かつ `https?://`・`v1.0`・`1/2` 保持）
  3. Markdown 配信字幕 QC 仕様書＆SRT プレビュー（先にローカルパス除去 → HTML 参照復号［`amp`/`colon`/`tab`/`newline`/`nbsp`/サロゲート参照/二重参照/C0-C1］＋不可視除去［`0x2060..0x2069` 含む］を最大 8 回反復・未収束 fail-closed → 復号後のローカルパス再除去（`file&#x3a;//` 等対策）＋危険スキーム中和 → `<` エスケープ・非有限 `"—"`）
  4. SVG レポート（タイムライン図または CPS グラフ、上記 SVG 安全性契約遵守）

## セキュリティ・永続化・UI 品質契約

- **厳格 JSON スキャナ**: UTF-8 1 MiB（単一パック）/ 4 MiB（合算 `localStorage`）上限を BOM 処理前に検査。単一先頭 `\uFEFF` のみ除去し、BOM のみ・二重 BOM・文中生 `\uFEFF`・`\uFEFF` エスケープを拒否。深さ 16（葉あり）受理 / 17 拒否・未閉鎖深さ超過即拒否・ノード上限（10,000 / 100,000）・キー短縮エスケープ＆値 `\b`/`\f` 拒否・制御文字/孤立サロゲート・重複復号キー・汚染キー 6 種（`__proto__` / `constructor` / `prototype` / `toString` / `hasOwnProperty` / `valueOf`、`\uXXXX` 含む）・末尾ゴミ拒否・極深入力非スタックオーバーフロー・単一パック `__quarantined` 拒否・`1e309` 等の非有限数値拒否。
- **分離ストア（`subtitleTimingQcStore.ts`）**:
  - `projectId` 可逆タグ付きキーで作品ごとに完全分離、`useSyncExternalStore` 購読、50 段 Undo/Redo。
  - 通常キー（`shitateya:subtitle-timing-qc:v1`）と隔離キー（`shitateya:subtitle-timing-qc:quarantine:v1`）を物理分離し、`hydrateFromStorage` で隔離キーも非破壊復元（`setItem`/`removeItem` 0 回）・解除時クリア＆リロード往復維持・SSR ガード（`localStorage` 不在や `SecurityError` で `hydrated` を立てない）。
  - 全書込経路＋`clearTopLevelCorruption()` でサイレントリードバック不一致を含む完全両キー 3 点ロールバック（`lastError = prevLastError` 無条件復元＋`prevRawCache` 復元、`prevRaw === null` のときは `removeItem` で復元）、未ハイドレート＆`prevRead` 失敗時早期拒否、`Map` + `Object.create(null)` + `Object.hasOwn`、汚染キー 6 種安全、合算 4 MiB & 100,000 ノード書込前検査、重複/必須キー欠落/未知エンベロープ検知。
- **スタジオパネル（`SubtitleTimingQcStudioPanel.tsx`）**:
  - 初期折りたたみ状態。折りたたみ時は `localStorage.setItem` / `removeItem` 0 回。
  - 隔離/破損バナー＆解除確認モーダルは常時可視（親 `disabled={true}` 時も表示維持し、確定・操作ボタンのみ無効化、確認モーダルのキャンセル／Escape 閉鎖は可能）。
  - 単一 `role="alert"` 排他表示＋`role="status"`。
  - 確認モーダル同一バッチ 2 連打防止（`WeakSet` / 閉鎖までロック保持）、LIFO Escape 積層（`registerModalEscapeHandler` 使用、`window.addEventListener("keydown")` ゼロ）。
  - `FileReader` 世代管理、`readAsText` 前の `file.size > 1 MiB` 早期拒否、`abortActiveReader()` 前の `selectedFile` 先行退避＆リーダー単位 `WeakSet<FileReader>` 自己中断管理、保護遷移時中断＆`onload` 最新保護状態/`isOpenRef`/`string` 再検査。
  - `blob:` 3 点検証（`createObjectURL` 結果・同一起源 `blob:` プレフィックス・アンマウント回収）＋エラー時即時 `revokeObjectURL`／成功時は猶予タイマー（`BLOB_REVOKE_GRACE_MS`）＋アンマウント回収＋不正 URL 非 `revokeObjectURL`。
  - ボタン両側ガード（`disabled` + ハンドラ内再検査）＆IME/repeat/修飾キー非遮断（`blockedKeyTargetRef` + `consumeBlockedKeyClick` + `defaultPrevented === false` + `keyup`/`blur`/`pointerdown` 解除）。
  - `src/styles/theme.css` 定義済み変数のみ使用（ハードコード色・10px 未満フォント・`disabled:opacity-(?!100)` ゼロ）。

## シナリオ一覧（S1〜S7）

- **S1（4 規格×7 種違反の定量検査と 6 見本契約）**: `ja_drama_clean` / `en_doc_clean` が必ず `pass`、`anime_fast_dialogue_warn` が必ず `warn`、`shot_cross_overlap_fail` が `overlap`・`gap_too_short`・`shot_cross_unsafe` 全件 > 0 で `fail`、`broadcast_line_overflow_fail` が `line_overflow`・`duration_too_short` で `fail`、`bilingual_timing_stress` が 29.97fps でクラッシュせず定量評価されること。非隣接重なり（`A=[0,5000]`, `B=[1000,2000]`, `C=[3000,4000]`）の検出、全数値範囲外・不正 `fps`・`startMs >= endMs`・非有限 `startMs`/`endMs`/`shotCutMs` 入力の拒否。
- **S2（決定論的自動整列修復の収束・完全不変・冪等性）**: `shot_cross_overlap_fail` に `autoRepairSubtitleCues` を適用すると再検査で `overlap === 0`・`gap_too_short === 0`・`shot_cross_unsafe === 0` へ一貫収束。`youtube_fast` / `snapFrames=6` の `minGapMs < shotSnapWindowMs` 条件や `cut=40ms` 等の `0ms` 境界でも負時刻・非収束を起こさないこと。密カット解消不能入力では `unresolvableCount > 0` を明示報告。合格見本（`ja_drama_clean` / `en_doc_clean`）は 1ms も変化しない完全不変。修復済み結果の再修復は変更 0 件（冪等）。テキスト内容・キュー ID 不変。
- **S3（SVG 2 種・4 形式書き出しと XSS／数式注入／パス漏洩防御）**: タイムライン配置図と CPS 棒グラフが修復前後で更新され、`var(` / `url(` / `<clipPath` / `<script` / `<foreignObject` / 属性 `on*=` ゼロ・XML 1.0 制御文字除去・0 キュー非クラッシュかつ `DOMParser` エラーゼロ。JSON / CSV / Markdown の BOM・数式注入（`0x0020` / `0x2060` スキップ、`\t`/`\r`/`\n` 非スキップ＋危険開始文字判定、純負数保持）・ローカルパス除去（`file://` 含む、URL・`v1.0`・`1/2` 保持）・HTML 参照反復復号＋復号後ローカルパス再除去＋`<` エスケープ・非有限 `"—"`。
- **S4（厳格 JSON スキャナ境界）**: UTF-8 1 MiB BOM 前検査・単一先頭 `\uFEFF` 受理・BOM のみ／二重 BOM／文中生・エスケープ `\uFEFF` 拒否・深さ 16 葉あり受理 / 17 拒否・未閉鎖深さ超過即拒否・10,000 ノード・キー短縮エスケープ＆値 `\b`/`\f` 拒否・制御文字/孤立サロゲート・重複復号キー・汚染キー 6 種（`\uXXXX` 含む）・末尾ゴミ・極深非 SO・`__quarantined`・`1e309` 拒否。
- **S5（永続化ストアの分離・隔離・3 点ロールバック・Undo/Redo）**: `projectId` 可逆分離、50 段 Undo/Redo、通常/隔離キー物理分離と非破壊復元、汚染キー 6 種ラウンドトリップ、合算 4 MiB / 100,000 ノード拒否、サイレントリードバック不一致を含む全書込経路＋`clearTopLevelCorruption()` の両キー 3 点ロールバック（`lastError = prevLastError` 無条件復元＋`prevRawCache` 復元）、未ハイドレート＆`prevRead` 失敗時早期拒否、SSR ガード。
- **S6（UI 実操作・React 19 `<StrictMode>`・モーダル・FileReader・Blob・キー保護）**: 初期折りたたみ（保存 I/O 0 回）、展開→見本読込→規格/FPS/スナップ幅変更→自動整列実行→Undo/Redo→エクスポート、親 `disabled={true}` 時の隔離バナー常時可視＋操作ボタン無効化、確認モーダル同一バッチ 2 連打防止、LIFO Escape 積層（`window.addEventListener("keydown")` ゼロ）、`FileReader` 世代管理・自己中断・保護遷移時中断・`onload` 再検査、`blob:` 3 点検証＆不正 URL 非 revoke、ボタン両側ガード＆IME/repeat/修飾キー非遮断。
- **S7（既存機能非破壊・静的テーマ/設計契約）**: `SubtitleLocalizationPanel` 末尾配置で既存テスト（`subtitle-l10n-1258.test.ts`・`subtitle-batch-qc-582.test.ts`）完全通過、`theme.css` 変数のみ使用、ハードコード色・10px 未満フォント・禁止クラスゼロ、ZERO-RUST 担当境界遵守。

## 成功の外部観測条件

- `npx vitest run src/scenarios/subtitle-timing-qc-1371.test.ts src/scenarios/subtitle-l10n-1258.test.ts src/scenarios/subtitle-batch-qc-582.test.ts` が全通過。
- `npx tsc --noEmit` が 0 errors、`npx biome check`（変更 5 ファイル）が 0 errors / 0 warnings、`python3 scripts/arch-check.py` が PASSED、`npm run build` が成功。
- 実 Chrome 確認（ダーク 3 サイズ＋ライト 3 サイズ）で `docOverflow: false`・`panelOverflow: false`・`smallFonts: 0` を満たし、変更前 3 枚＋変更後 3 枚の赤枠・吹き出し付き実画面を PR 本文へ添付。
- 実装前シナリオ独立レビュー（`gemini-helium-high`）および実装後独立監査（`gemini-4-neon-high`）の双方で承認（`APPROVED`）を取得し、Ready for review で提出する。
