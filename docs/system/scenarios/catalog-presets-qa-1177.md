# 利用者シナリオ: 編集ツール探索および内蔵プリセットカタログの境界安全・決定性・後方互換 QA（Issue #1177）

## 対象範囲・背景

- 対象 Issue: #1177
- ボーイスカウト整理判断: 局所対応のみ（先行別 Issue による構造整理は不要。変更は編集ツール探索のドメイン処理と内蔵プリセットカタログのドメイン処理に閉じ、ファイル分割・層移動・公開契約変更を伴わない）。
- 変更対象ファイル（厳密 4 ファイル）:
  - `docs/system/scenarios/catalog-presets-qa-1177.md`
  - `crates/shitateya-core/src/features/agent_bridge/domain/catalog_discovery.rs`
  - `crates/shitateya-core/src/features/presets/domain/catalog.rs`
  - `crates/shitateya-core/tests/catalog_presets_qa_1177_scenarios.rs`
- 既存契約の維持:
  - 全 141 MCP カタログツール・14 カテゴリ・発見メタツール 3 件（`search_tools` / `describe_tool` / `call_tool`）・コア常駐 7 件・`compact` 公開サイズ上限 12,000 バイト・`scripts/arch-check.py` 同期契約を完全維持する。
  - 内蔵プリセット 35 件の構成・識別子・`PresetLibraryFlows` との連携契約を完全維持する。
- 関連する既存シナリオ（回帰確認対象）:
  - `crates/shitateya-core/tests/presets_macros_scenarios.rs`
  - `crates/shitateya-core/tests/presets_scene_engine_qa_817_scenarios.rs`
  - `crates/shitateya-core/tests/presets_library_qa_615_scenarios.rs`
  - `crates/shitateya-core/tests/agent_bridge_engine_qa_901_scenarios.rs`

---

## 利用者像と目的

AI エージェントおよび映像制作者が、編集ツールの段階的探索（`search_tools` / `describe_tool` / `call_tool` / CLI `list-ops`・`describe-op`）と内蔵プリセットカタログの検索・参照・適用を行う際、空白・制御文字・行/段落区切り・BOM・極端長文・極端な件数上限・重複データ・不正識別子に遭遇しても、異常終了・誤案内・生制御文字の漏出・重複出力を起こさず、決定的で互換性のある結果を得られるようにする。

---

## シナリオ 1: 編集ツール探索の検索語衛生・境界件数・重複排除・決定性（S1）

### 状況と操作の流れ
1. 141 ツールからなる標準カタログに対して、以下の検索条件で `search_catalog_tools` / `execute_search_tools` を呼び出す:
   - 空文字 `""`、ASCII 空白 `"   \t\r\n  "`、全角空白 `"\u{3000}\u{3000}"`、行・段落区切り `"\u{2028}\u{2029}"`、BOM `"\u{feff}"`、制御文字 `"\x00\x07\x1b"` のみで構成された検索語
   - 混入検索語 `"\u{feff}SUBTITLE\u{2028}SRT\u{2029}\u{3000}キュー\x00"`（BOM・制御文字・全角空白・大文字小文字混在）
   - 極端長文検索語（50,000 文字の単一語、および同一語 `"subtitle "` の 10,000 回繰り返し）
   - 件数上限境界: `search_catalog_tools` の `limit = Some(0)` / `limit = Some(usize::MAX)` / `limit = None`、`execute_search_tools` の `limit = 0` / `limit = 142` / `limit = u64::MAX` / `limit = -1` / `limit = 1.5`、および空カタログ `&[]` に対する `execute_search_tools`
2. 説明文に改行・制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}` および 120 文字超の日本語を含む合成ツールを探索し、`summary` の衛生状態と長さを確認する。
3. 同一ツール名が重複混入し、かつ順序を入れ替えたカタログ（逆順＋重複）に対して、`search_catalog_tools`（空クエリおよび同点スコアのクエリ）を実行する。
4. `format_cli_ops_text` に `truncated = true` と `truncated = false` の結果をそれぞれ渡す。

### 期待する結果
- 空白・全角空白・`\u{2028}`・`\u{2029}`・BOM・制御文字のみの検索語は、カテゴリフィルタ無し時に 14 カテゴリ概要（`categories`）を伴う全件探索として一致する。
- 混入検索語 `"\u{feff}SUBTITLE\u{2028}SRT\u{2029}\u{3000}キュー\x00"` は区切り・大小文字正規化により字幕 SRT 関連ツールを返す。
- 極端長文検索語でもパニックせず、`total_matches == 0` と案内文（`hint_ja`）を返す単一長文、および重複トークン排除済みの同一語大量繰り返しが安全・決定的に完了する。
- `summary` は制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}` を含まず単一行で 120 Unicode 文字以下に収まる。
- 重複混入・逆順カタログでも、重複ツールが返らず、`total_catalog_count`・`total_matches`・カテゴリ別 `count` が重複排除後の実数と一致し、空クエリ・同点クエリ双方で入力順に依存しない決定的順序（ツール名昇順）を返す。
- `search_catalog_tools` の `limit = Some(0)` は `returned_count == 0`・`truncated == true`・`tools == []`、`limit = Some(usize::MAX)` は全件・`truncated == false` を返す。`execute_search_tools` は `0` / `142` / `u64::MAX` / `-1` / `1.5` を `InvalidRequest` で拒否し、空カタログでもパニックせず `total_catalog_count == 0`・`categories` 14 件（すべて `count == 0`）を返す。
- `format_cli_ops_text` は `truncated == true` のとき先頭件数表示である旨を出力に含め、`truncated == false` では既存表示形式を維持する。

---

## シナリオ 2: 公開設定・分野フィルタ・メタデータ参照・委譲呼出の安全検証と 141 ツール互換（S2）

### 状況と操作の流れ
1. `McpToolExposure::parse` と `McpToolExposureConfig::from_cli_and_env` に対し、以下を入力する:
   - 正常系（`compact` / `full`、前後空白・大文字混在、環境変数フォールバック、CLI 優先、空白・`\u{2028}`・`\u{2029}`・`\u{3000}` のみの環境変数は未設定扱い）
   - 異常系（`full` と `--toolset` 同時指定、制御文字・BOM・50,000 文字の不正モード文字列、不正環境変数）
2. `parse_toolset_csv` に対し、正常系（大文字小文字混在・重複 CSV の順序保持重複排除）、空/末尾カンマ/空要素、および制御文字・BOM・50,000 文字の不正値を入力する。
3. `search_catalog_tools` の `category_filter` に対し、正常系（`"  Subtitles\u{3000}"`）、空白/`\u{2028}`/`\u{2029}` のみ、未知 `"meta"`、制御文字・BOM 混入 `"subtitles\x00"` / `"\u{feff}subtitles"`、50,000 文字不正カテゴリを入力する。
4. `exposed_tools_for_config` を `compact`・`full`・`toolsets` で実行し、標準 141 カタログでの `compact` バイト予算（12,000 バイト以下）と、重複混入・メタツール名衝突カタログに対する重複排除を確認する。
5. `describe_catalog_op`・`execute_describe_tool`・`validate_call_tool_arguments` に対し、以下を入力する:
   - `describe_tool`: 単一正常、`names` 1〜10 件・重複排除・順序保持、11 件拒否、`name` と `names` 同時指定拒否、メタツール説明、`unknown` 混入時の全件拒否、制御文字/BOM/50,000 文字ツール名
   - `describe_catalog_op`: メタツール拒否、空・空白・制御文字/BOM 拒否、50,000 文字ツール名
   - `validate_call_tool_arguments`: メタツール直接・空白付き再帰拒否、制御文字/BOM 付き拒否、非オブジェクト `arguments`（`null`・配列・数値・50,000 文字文字列）拒否、正常委譲

### 期待する結果
- すべての正常系・既存契約（141 ツールが 14 カテゴリへ重複・漏れなく分類、メタ 3 件非重複、コア 7 件網羅、`compact` 10 ツールかつ 12,000 バイト以下）が完全に一致する。
- 制御文字・BOM・`\u{2028}`・`\u{2029}`・極端長文を含む不正入力はすべて `Err(AgentBridgeError::InvalidRequest(_))` で拒否され、エラー文に生制御文字（`\x00`..`\x08` / `\x0b` / `\x0c` / `\x0e`..`\x1f` / `\x7f`）・生 `\u{2028}` / `\u{2029}` / `\u{feff}` が含まれず、長大文字列がそのまま返却されず短縮（プレビュー上限）される。
- `exposed_tools_for_config` は `compact`・`full`・`toolsets` のいずれでも重複ツール名を返さない。
- `call_tool` の再帰呼び出し・非オブジェクト `arguments`（`null` 含む）は確実に拒否される。

---

## シナリオ 3: 内蔵プリセットカタログの整合性・数値/文字列衛生・検索境界・serde 往復互換（S3）

### 状況と操作の流れ
1. `builtin_presets()` を複数回呼び出して比較し、件数・カテゴリ内訳・識別子一意性・順序決定性・`validate()` 合格を確認する。
2. 全 35 プリセットのすべての文字列項目と数値項目を走査検査する:
   - 文字列（ID・名前・説明・タグ・パラメータキー/単位/色/テキスト・キーフレーム名・エフェクト種別・フォント名・位置・アニメーション）に空（必須項目）・前後空白・制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}` がなく、同一プリセット内タグの重複（大文字小文字無視含む）がないこと。
   - 数値（ベジェ曲線 4 制御点、`Number`/`Range` の値・min・max・step、キーフレーム時刻・値、エフェクト強度・副数値、色調 7 項目、クロップ/マスク幾何、字幕オフセット/線幅/透明度/字間）に `NaN`・`±Infinity`・`-0.0`（負のゼロ符号ビット）がなく、`Range` の `min <= value <= max` が成立すること。
3. 全 35 プリセットについて `serde_json` でシリアライズ・デシリアライズ往復を行い、完全一致および負のゼロ符号ビット非混入を確認する。
4. `find_builtin_preset`・`is_builtin_preset_id` に対し、全 35 件の正常 ID と、空文字・前後空白付き ID・制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}`・100,000 文字文字列を入力する。
5. `PresetLibraryFlows`（`InMemoryPresetStore`）を通じて全件一覧・カテゴリ別検索・空白/制御文字/全角空白テキスト検索・存在しないタグ検索・内蔵プリセットの更新/削除保護（`BuiltinProtected`）を確認する。

### 期待する結果
- 内蔵プリセットはちょうど 35 件（Transition 11・Animation 7・Effect＋ColorGrade 6・CropMask 5・SubtitleStyle 4・AudioMix 2）で、重複 ID ゼロ・全件 `is_builtin == true`・全件 `validate()` 合格・複数回呼び出しで完全一致する。
- 文字列衛生・数値有限性・非 `-0.0`・タグ一意性・`serde_json` 往復一致の全不変条件を 35 件すべてが満たす。
- `find_builtin_preset` / `is_builtin_preset_id` は正常 ID で一致し、空・前後空白・制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}`・100,000 文字文字列に対してパニックせず `None` / `false` を返す。
- `PresetLibraryFlows` の検索・一覧・内蔵プリセット保護は既存契約どおり動作する。
