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
  - `describe_tool` が返す正常系 `description` は既存互換（`src-tauri/tests/mcp_progressive_discovery_scenarios.rs`）のため無加工のまま維持する。
  - 内蔵プリセット 35 件の構成・識別子・`PresetLibraryFlows` との連携契約を完全維持する。
- 関連する既存シナリオ（回帰確認対象）:
  - `crates/shitateya-core/tests/presets_macros_scenarios.rs`
  - `crates/shitateya-core/tests/presets_scene_engine_qa_817_scenarios.rs`
  - `crates/shitateya-core/tests/presets_library_qa_615_scenarios.rs`
  - `crates/shitateya-core/tests/agent_bridge_engine_qa_901_scenarios.rs`

---

## 利用者像と目的

AI エージェントおよび映像制作者が、編集ツールの段階的探索（`search_tools` / `describe_tool` / `call_tool` / CLI `list-ops`・`describe-op`）と内蔵プリセットカタログの検索・参照・適用を行う際、空白・制御文字（C0/C1/DEL）・行/段落区切り・BOM・極端長文・極端な件数上限・重複データ・不正識別子に遭遇しても、異常終了・誤案内・生制御文字の漏出・重複出力を起こさず、決定的で互換性のある結果を得られるようにする。

---

## シナリオ 1: 編集ツール探索の検索語衛生・境界件数・重複排除・決定性（S1）

### 状況と操作の流れ
1. 141 ツールからなる標準カタログに対して、以下の検索条件で `search_catalog_tools` / `execute_search_tools` を呼び出す:
   - 空文字 `""`、ASCII 空白 `"   \t\r\n  "`、全角空白 `"\u{3000}\u{3000}"`、行・段落区切り `"\u{2028}\u{2029}"`、BOM `"\u{feff}"`、制御文字 `"\x00\x07\x1b\u{009b}"` のみで構成された検索語
   - 語中に制御文字を挟んだ混入検索語 `"\u{feff}SUBTITLE\x00SRT\u{2028}\u{2029}\u{3000}キュー"`（BOM・制御文字・行/段落区切り・全角空白・大文字小文字混在）および ANSI エスケープ混入語 `"\x1b[31msubtitle"`
   - 極端長文検索語（50,000 文字の単一語、および同一語 `"subtitle "` の 10,000 回繰り返し）
   - 件数上限境界:
     - `search_catalog_tools`: `limit = Some(0)` / `limit = Some(usize::MAX)` / `limit = None`
     - `execute_search_tools`: `limit = 0` / `limit = 142` / `limit = u64::MAX` / `limit = -1` / `limit = 1.5` / `u64` オーバーフロー整数（`99999999999999999999`）
     - 空カタログ `&[]` に対する `execute_search_tools`（`limit` 省略時の正常 0 件、および `limit = 2` 拒否）
     - 非文字列・長大な `query` / `category` / `limit` 値（例: 50,000 文字文字列や制御文字入り配列を `query` や `limit` へ渡したときのエラー文衛生化）
2. 説明文に改行・制御文字（C0/C1/DEL）・`\u{2028}`・`\u{2029}`・`\u{feff}` を多く含み、衛生化前は 120 文字超・衛生化後は 120 文字ちょうど／超となる合成ツールを探索し、`summary` の衛生状態と長さを確認する。
3. 同一ツール名が重複混入（同一名で説明文が異なる重複は先頭採用）し、さらに未分類ツール名・メタツール名（`search_tools`）を含み、順序を入れ替えたカタログ（逆順＋重複）に対して、`search_catalog_tools`（空クエリおよび同点スコアのクエリ）を実行する。
4. `format_cli_ops_text` に以下の 3 ケースを渡す:
   - `truncated = false`（通常全件表示）
   - `truncated = true` かつ `tools.len() > 0`（先頭一部表示）
   - `truncated = true` かつ `tools.is_empty()` かつ `total_matches > 0`（`limit = Some(0)` 相当）

### 期待する結果
- 空白・全角空白・`\u{2028}`・`\u{2029}`・BOM・制御文字のみの検索語は、カテゴリフィルタ無し時に 14 カテゴリ概要（`categories`）を伴う全件探索として一致する。
- 語中制御文字混入語 `"\u{feff}SUBTITLE\x00SRT\u{2028}\u{2029}\u{3000}キュー"` は区切り・大小文字正規化により字幕 SRT 関連ツールを返す（単純削除ではなくトークン分割されることを確認）。`"\x1b[31msubtitle"` は制御文字が区切りとなるため `"[31msubtitle"` トークンとなり、異常終了・生制御文字漏出・誤一致なしに 0 件と案内を返す。
- 極端長文検索語でもパニック・過大遅延せず、単一長文は `total_matches == 0` と案内文（`hint_ja`）、同一語大量繰り返しは重複トークン排除済みの決定的結果を返す。
- `summary` は制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}` を含まず、衛生化後の文字数で単一行・120 Unicode 文字以下に収まる（制御文字で事前切り詰めされない）。
- 重複・未分類・メタツール混入・逆順カタログでも、重複ツール・未分類ツール・メタツールが返らず、同一名重複時は先頭出現が採用され、`total_catalog_count == sum(categories[*].count)` および `total_matches` が重複排除・分類済みの実数と一致し、空クエリ・同点クエリ双方で入力順に依存しない決定的順序（ツール名昇順）を返す。
- `search_catalog_tools` の `limit = Some(0)` は `returned_count == 0`・`truncated == true`・`tools == []`、`limit = Some(usize::MAX)` は全件・`truncated == false` を返す。`execute_search_tools` は `0` / `142` / `u64::MAX` / `-1` / `1.5` / `u64` オーバーフロー整数、空カタログ時の `limit = 2` を `InvalidRequest` で拒否し、空カタログ・`limit` 省略時はパニックせず `total_catalog_count == 0`・`categories` 14 件（すべて `count == 0`）を返す。
- `format_cli_ops_text` は `truncated == false` で既存表示形式を維持し、`truncated == true && tools.len() > 0` では先頭件数表示である旨を含め、`truncated == true && tools.is_empty() && total_matches > 0` では「0 件一致」と誤案内せず、一致件数と上限による表示 0 件を明示する。

---

## シナリオ 2: 公開設定・分野フィルタ・メタデータ参照・委譲呼出の安全検証と 141 ツール互換（S2）

### 状況と操作の流れ
1. `McpToolExposure::parse` と `McpToolExposureConfig::from_cli_and_env` に対し、以下を入力する:
   - 正常系（`compact` / `full`、前後スペース・全角空白・大文字混在、`env_exposure = Some("full")` フォールバック、`cli_exposure = Some("compact")` が不正 `env_exposure`（例: `Some("invalid")` / `Some("\u{feff}")`）を上書きする優先順位、`env_exposure = Some("full")` と `--toolset` 併用で `compact + toolsets` になる契約、純粋空白 `"   \u{3000}\u{2028}\u{2029}\t\r\n"` の環境変数は未設定扱い）
   - 異常系（`full` と `--toolset` 同時指定、`McpToolExposure::parse` への `\t`/`\n`/`\r`/C0/C1/DEL/`\u{2028}`/`\u{2029}`/`\u{feff}`/50,000 文字入力、`env_exposure = Some("\u{feff}")` や `Some("compact\n")` 拒否）
2. `parse_toolset_csv` に対し、正常系（大文字小文字混在・重複 CSV の順序保持重複排除）、空/末尾カンマ/空要素、および**空要素と制御文字／50,000 文字を組み合わせた入力**（`"core,,..."` / `"core,\u{2028},"` / `"core,\u{feff}"` / `"core\x00"` / `"\u{009b}core"`）を入力する。
3. `search_catalog_tools` の `category_filter` に対し、正常系（`"  Subtitles\u{3000}"`）、スペース/`\u{3000}` のみ、未知 `"meta"`、制御文字・改行・タブ・C1・BOM・`\u{2028}`・`\u{2029}` 混入（`"subtitles\x00"` / `"subtitles\n"` / `"\u{feff}subtitles"` / `"\u{009b}subtitles"`）、50,000 文字不正カテゴリを入力する。
4. `exposed_tools_for_config` を `compact`・`full`・`toolsets` で実行し、標準 141 カタログでの `compact` 10 ツール・12,000 バイト以内、`full` 144 ツールユニーク、`toolsets = "video,timeline"` / `"core,project"` の重複排除、および重複混入・メタツール名衝突カタログに対する重複排除を確認する。
5. `describe_catalog_op`・`execute_describe_tool`・`validate_call_tool_arguments` に対し、以下を入力する:
   - `describe_tool`: 単一正常（`description` 無加工一致）、`names` 1〜10 件・重複排除・順序保持、**重複する有効ツール名 11 件の拒否**、`name` と `names` 同時指定拒否、メタツール説明、`unknown` 混入時の全件拒否、制御文字（`\t`/`\n`/`\r`/C0/C1/DEL）・BOM・`\u{2028}`・`\u{2029}`・50,000 文字ツール名（末尾 `"\n"` 付き `"create_project\n"` を含めすべて明示拒否）
   - `describe_catalog_op`: メタツール拒否、空・空白・制御文字（`"create_project\n"` 含む）・BOM・`\u{2028}`・`\u{2029}`・50,000 文字ツール名拒否
   - `validate_call_tool_arguments`: 正常委譲（`arguments` 省略時 `{}`）、余分キー（`args`）拒否、メタツール直接・空白付き再帰拒否、制御文字（`"call_tool\n"` / `"inspect_project\n"`）・BOM・`\u{2028}`・`\u{2029}`・50,000 文字ツール名拒否、非オブジェクト `arguments`（`null`・配列・数値・50,000 文字文字列や制御文字入り配列）拒否（**共通スキーマ検証より先に `arguments` 型を衛生化検証**し、生制御文字や長大文字列を漏出させない）

### 期待する結果
- すべての正常系・既存契約（141 ツールが 14 カテゴリへ重複・漏れなく分類、メタ 3 件非重複、コア 7 件網羅、`compact` 10 ツールかつ 12,000 バイト以下、`full` 144 ツールユニーク、`toolsets` 重複排除、`describe_tool` の正常系 `description` 無加工、`call_tool` の `arguments` 省略時 `{}`）が完全に一致する。
- 厳格識別子への制御文字（`\t`/`\n`/`\r`/C0/C1/DEL）・`\u{2028}`・`\u{2029}`・`\u{feff}`・極端長文、および `call_tool` の非オブジェクト・長大 `arguments`（`null` 含む）はすべて `Err(AgentBridgeError::InvalidRequest(_))` で拒否される。
- エラー文には生の制御文字（C0/C1/DEL）・`\u{2028}`・`\u{2029}`・`\u{feff}` が一切含まれず（エスケープ表現へ変換）、長大文字列も短縮プレビュー上限に収まり、長大不正識別子では過大な類似候補探索（Levenshtein）を実行せず高速に拒否される。
- `parse_toolset_csv` の空要素エラー（`raw` 埋め込み経路）も含め、全エラー分岐で生制御文字・長大文字列が漏出しない。
- `exposed_tools_for_config` は `compact`・`full`・`toolsets` のいずれでも重複ツール名を返さない。

---

## シナリオ 3: 内蔵プリセットカタログの整合性・数値/文字列衛生・検索境界・serde 往復互換（S3）

### 状況と操作の流れ
1. `builtin_presets()` を複数回呼び出して比較し、件数・カテゴリ内訳・識別子一意性・順序決定性・`validate()` 合格を確認する。
2. 全 35 プリセットのすべての文字列項目と数値項目を漏れなく走査検査する:
   - 文字列（`id`・`name`・`description`・`tags`・`source_preset_ids`（全件空であること）・`parameters` のキー/単位/色/テキスト・`keyframes` の `property`・`effects` の `kind`/`color_hex`/`params` 再帰・`crop_mask.aspect_ratio`・`subtitle_style` のフォント名/色/位置/アニメーション）に必須項目の空・前後空白・制御文字（C0/C1/DEL）・`\u{2028}`・`\u{2029}`・`\u{feff}` がなく、同一プリセット内タグの重複（大文字小文字無視含む）がないこと。
   - 数値（`duration_ms` が `Some(0)` でないこと、`curve` の 4 制御点、`Number`/`Range` の値・min・max・step、`keyframes` の時刻・値および `keyframe.curve` の 4 制御点、`effects` の強度・副数値・`params` 再帰、色調 7 項目、クロップ/マスク幾何、字幕オフセット/線幅/透明度/字間）に `NaN`・`±Infinity`・`-0.0`（負のゼロ符号ビット）がなく、`Range` の `min <= value <= max` が成立すること。
3. 全 35 プリセットについて `serde_json` でシリアライズ・デシリアライズ往復を行い、`PartialEq` 一致に加えて往復後の構造体にも同じ非 `-0.0`・有限性走査を再実行する（`PartialEq` が `-0.0 == 0.0` を真とみなす偽グリーンを防止）。
4. `find_builtin_preset`・`is_builtin_preset_id` に対し、全 35 件の正常 ID と、空文字・前後空白付き ID・制御文字（C0/C1/DEL）・`\u{2028}`・`\u{2029}`・`\u{feff}`・100,000 文字文字列を入力する。
5. `PresetLibraryFlows`（`InMemoryPresetStore`）を通じて、全件一覧・カテゴリ別検索・空白系（`""` / `"   "` / `"\u{3000}"` / `"\u{2028}\u{2029}"`）検索・制御文字/BOM 入りテキスト検索（`"\x00"` / `"\u{feff}"`）・存在しないタグ検索・内蔵プリセットの更新/削除保護（`BuiltinProtected`）を確認する。

### 期待する結果
- 内蔵プリセットはちょうど 35 件（Transition 11・Animation 7・Effect 3・ColorGrade 3・CropMask 5・SubtitleStyle 4・AudioMix 2・Macro 0）で、重複 ID ゼロ・全件 `is_builtin == true`・全件 `source_preset_ids.is_empty()`・全件 `validate()` 合格・複数回呼び出しで完全一致する。
- 文字列衛生・数値有限性・非 `-0.0`・タグ一意性・`serde_json` 往復一致および往復後非 `-0.0` の全不変条件を 35 件すべてが満たす。
- `find_builtin_preset` / `is_builtin_preset_id` は正常 ID で一致し、空・前後空白・制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}`・100,000 文字文字列に対してパニックせず `None` / `false` を返す。
- `PresetLibraryFlows::search` は（同フロー層は今回の変更対象外のため既存契約として）空白系（`""` / `"   "` / `"\u{3000}"` / `"\u{2028}\u{2029}"`）で全 35 件を返し、制御文字・BOM を含むテキストおよび存在しないタグでパニックせず 0 件を返す。内蔵プリセットの変更・削除は `BuiltinProtected` で拒否される。
