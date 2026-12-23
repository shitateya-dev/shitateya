# 利用者シナリオ：設定資料同期と自動編集事前点検の境界・安全性・後方互換 QA（Issue #1162）

## 対象者と目的
- **対象者**：共同制作を行う作品制作者（設定担当・ディレクター）および CLI / MCP 経由で設定資料の同期・照合や書き出し前点検を実行する AI エージェント
- **状況**：作品・各話・場面・カット間で設定資料を同期・変更提案・採否・取り消し・外部送信確認する場面、および自動編集結果の書き出し前に素材・時間範囲・音声・字幕・書体を点検する場面
- **目的**：空白・全角空白・制御文字・行区切り文字・重複識別子・極端な数値（非有限値・負値・ゼロ尺・上限値）・不正参照・破損データを受け取っても、別作品設定の混入・人の編集の無言上書き・識別子衝突・誤通過・異常終了を起こさず、正常系および既存保存データの後方互換を保ったまま安全な結果と分かりやすい案内を返せること

## ボーイスカウト整理判断
- **結論**：局所対応（先行別 Issue 切り出し不要）
- **根拠**：修正対象は `crates/shitateya-core/src/features/project/domain/bible_sync.rs` と `crates/shitateya-core/src/features/agent_bridge/domain/preflight.rs` の純粋ドメイン処理内に閉じており、公開契約・保存形式・他機能・層構造への波及は発生しない。

## 変更許可ファイル（厳密 4 ファイル）
1. `docs/system/scenarios/bible-preflight-qa-1162.md`
2. `crates/shitateya-core/src/features/project/domain/bible_sync.rs`
3. `crates/shitateya-core/src/features/agent_bridge/domain/preflight.rs`
4. `crates/shitateya-core/tests/bible_preflight_qa_1162_scenarios.rs`

## 検証方針（既存回帰との関係）
- 既存テスト（`bible_cli_mcp_sync_510_scenarios.rs`、`bible_undo_refs_853_scenarios.rs`、`agent_preflight_scenarios.rs`、`preflight_solo_hidden_audio_836_scenarios.rs`、`agent_bridge_engine_qa_901_scenarios.rs`）はすべて保持して回帰検証する。
- 新規シナリオは `crates/shitateya-core/tests/bible_preflight_qa_1162_scenarios.rs` に以下の 5 シナリオとして 1 対 1 で対応実装し、各テストで事前状態アサートと修正後状態の厳密確認を行う（偽グリーン禁止）。

---

## シナリオ 1：設定資料同期の文字列衛生・空白正規化・別作品隔離
- **目的**：空白・全角空白・制御文字・行区切り文字・先頭バイト順マーク（BOM）を含む識別子や本文が混入しても、別作品設定の漏洩・無言破損・検証抜けが起きないこと。
- **検証内容**：
  1. `is_visible_to_project` が、`owner_project_id` と `active_scope.project_id` がともに空・半角空白・全角空白のみの場合に **`false`**（混入拒否）を返し、`shared_scope_id` / `owner_series_id` / `project_id` に前後半角空白・全角空白（`\u{3000}`）が付与されていても空白除去後の非空一致で一貫判定すること。
  2. `ProjectBibleDocument::validate` が以下をすべて拒否すること。
     - 前後空白違いの重複 `entry_id`（例：`"entry_1"` と `" entry_1 "`）、重複 `proposal_id`（例：`"prop_1"` と `"\u{3000}prop_1\u{3000}"`）
     - `entry.current_version_number == 0`
     - 単一行項目（`scope.project_id`、`entry_id`、`title`、`disambiguation_tag`）への制御文字（`\0`、`\x07`、`\n`、`\r`、`\t`、`\x7f`）、`\u{2028}`、`\u{2029}`、`\u{feff}` の混入
     - 複数行項目（`summary`、`details`、`rules` の各要素）への改行・タブ以外の制御文字（`\0`、`\x07`、`\x1b`、`\x7f`）および `\u{2028}`、`\u{2029}` の混入
     - 正常な改行・タブを含む複数行テキスト（`summary`、`details`、`rules`）および日本語・絵文字・極端な長文（10,000 文字超）はエラー・パニックなく通過すること
  3. `propose_bible_change` が以下を一貫して処理すること。
     - `CreateEntry` で前後空白・全角空白付き `title`（例：`"\u{3000} アオイ \u{3000}"`）を与えた際、差分表示の `after` だけでなく `decide_bible_proposal(Apply)` 後に保存される `entry.title` および初期リビジョン `title` も空白除去済みの `"アオイ"` になること。
     - `UpdateEntry` で `title: Some("")` または `title: Some("  \u{3000} ")` を与えた場合は拒否し、前後空白付き有効名称は空白除去して差分計算・保存され、既存名称を壊さないこと。
     - `CreateEntry` / `UpdateEntry` / `SetAdoption` / `AddCastingOverride` の単一行・複数行各項目に含まれる不正制御文字・`\u{2028}`・`\u{2029}`（単一行は `\u{feff}` も）を拒否すること。
     - `AddCastingOverride` で `mode == Set` かつ `casting_value` が `None` または空白のみの場合は拒否し、`mode == Exclude` の場合は `casting_value` が `None` または空でも受理すること。
     - 変更提案時に `base_revision_hash` が `Some("   ")`（空白のみ）なら無言スキップや誤競合にせずエラーで拒否すること。
     - `target_entry_id` が `Some("   ")`（空白のみ）ならエラーで拒否すること。
     - 自動生成の冪等キーが `target_entry_id`・`target_scope_id` の前後空白差を吸収し、`" entry_aoi "` と `"entry_aoi"` が同一提案として重複排除されること。
     - `idempotency_key` の前後空白差（`" key_a "` と `"key_a"`）が重複排除され、不正制御文字入り `idempotency_key` は拒否されること。
  4. `resolve_effective_bible_context` が、`query.episode_id = Some("   ")`（空白のみ）時に `bible.scope.episode_id` へ適切にフォールバックし、前後空白付きの `scene_id` / `cut_id` / `scope_id` / `entry_id` でも採用版および場面例外を正しく解決すること。

## シナリオ 2：設定資料同期のハッシュ衝突防止・採番／版番号溢れ防御・競合／権限ガード
- **目的**：人の編集が無言で上書きされず、識別子重複や版番号飽和による破損も起きず、越境変更を確実に防げること。
- **検証内容**：
  1. `compute_entry_revision_hash` が、`rules = ["a\nb"]` と `rules = ["a", "b"]`（および `["a\n", "b"]` と `["a", "\nb"]`）で **異なるハッシュ値** を返し、`["a", "b"]` を基準ハッシュとする `UpdateEntry` 提案が人手による `["a\nb"]` への変更を **確実に `Conflicted` として検出** すること。
  2. `next_entry_seq` が既存の `entries`（例：`entry_1`、`entry_2`）や既存 `revisions`（例：`entry_3_v1`）より小さい `1` に遅れた状態でも、`CreateEntry` の `Apply` が重複しない新規識別子（`entry_4`）を採番し、適用後の `ProjectBibleDocument::validate()` が通過すること。
  3. `next_proposal_seq` が既存の `proposals`（例：`prop_1`、`prop_2`）より小さい `1` に遅れた状態でも、`propose_bible_change` が重複しない新規識別子（`prop_3`）を採番し、`validate()` が通過すること。
  4. `next_entry_seq == u64::MAX`（かつ `entry_{u64::MAX}` が既存）、`next_proposal_seq == u64::MAX`（かつ `prop_{u64::MAX}` が既存）、および `entry.current_version_number == u32::MAX` での `UpdateEntry` `Apply` が、飽和による上書き・重複を起こさずエラーを返し、既存データが一切破壊されないこと。
  5. `Conflicted` 状態の `UpdateEntry` 提案に対し、対象設定の所有作品が別作品へ変わった後に `RebaseAccept` を呼ぶと拒否されること。
  6. `decide_bible_proposal` に前後空白付き `proposal_id` を渡しても正しく対象提案を解決でき、既存 `Undo` で `created_revision_id` が `"entry_1_v+2"` のような非数字接尾辞を持つ場合も不正に版番号 `2` として誤解釈しないこと。
  7. 手動構築・デシリアライズ由来で `payload.title` が空白のみまたは未トリムの `CreateEntry` / `UpdateEntry` 提案を `Apply` しようとした場合でも、空白のみは拒否し、未トリムはトリムして保存すること。

## シナリオ 3：外部送信見積もりの選択検証・未存在 ID 通知・後方互換
- **目的**：空白のみ選択や未存在識別子が黙って素通りせず、重複選択・前後空白・スコープ切替・保存データ往復で一貫した結果を返すこと。
- **検証内容**：
  1. `selected_entry_ids` が `vec!["   ", "\u{3000}"]` のように空白のみの場合はエラーで拒否すること。
  2. `selected_entry_ids` に前後空白付き・重複・未存在 ID が混在する場合、重複排除して有効項目を `outgoing_entries` へ入れ、未存在 ID は黙って捨てず `excluded_items` に `reason == "not_found"` として記録すること。
  3. `preview_bible_external_send` が `episode_id = Some("   ")` 時に `bible.scope.episode_id` へフォールバックし、別作品・未公開制限・内部メモ（既定オフ）を確実に除外し続けること。
  4. `ProjectBibleDocument` の任意フィールドを省略した旧形式 JSON からのデシリアライズ→再シリアライズ（serde 往復）および `normalize()` が成功し、`schema_version` / `current_version_number` / `next_proposal_seq` / `next_entry_seq` が既定値で復元されること。

## シナリオ 4：自動編集事前点検のパス衛生・数値境界・案内文正確性
- **目的**：不正パス・空パス・極端数値・非有限値・制御文字付き欠落グリフを受けても、誤通過・偽陰性・誤案内・異常終了が起きないこと。
- **検証内容**：
  1. `media_pool` に空または空白のみパスかつ `duration_ms: Some(1000)` の素材が含まれていても、クリップ側の `source_path: ""` / `"   "` に対して無関係な `TrimExceedsSource` を誤検出せず、`MissingAsset` のみ返すこと。
  2. `media_pool`・`layers`・`tracks.clips` のパスに制御文字（`\0`、`\n`、`\x07`、`\x7f`）や `\u{2028}`・`\u{2029}` が含まれる場合、常に `true` を返す `asset_exists` コールバックであっても **`asset_exists` を呼ばず** `MissingAsset`（Error）として報告すること。
  3. 極端な有限再生速度（極小・極大）の境界を安全に扱うこと。
     - 極小の正の有限再生速度（例：`speed = 1e-305`、`source_duration_ms = 100`、`source_in_ms = 0`、`duration_ms = u32::MAX`）で、`ceil(duration_ms * speed) = 1 <= 100` のため `TrimExceedsSource` を誤検出せずパニックしないこと（内部の上限計算でも `available_ms / speed` が無限大に溢れた場合に `0` を返さないガードを備える）。
     - 極大の有限再生速度（例：`speed = f64::MAX` / `1e20`、`source_duration_ms = 1000`、`duration_ms = 1000`）では確実に `TrimExceedsSource`（Error）を検出し、「0ms 以下」や「速度を下げる」の矛盾のない案内を返すこと。
  4. `clip.opacity` が `NaN` / `INFINITY` / `NEG_INFINITY` の場合に `InvisibleClip`（Warning）を返しつつ、案内文が「0 に近いため」ではなく非有限値であることを明示すること。また `opacity = -0.0` / `0.0` / `0.001` は `InvisibleClip`、`0.0011` / `1.0` は通過すること。
  5. `clip.speed` が `NaN` / `±Inf` / `0.0` / `-0.0` / `-1.0`、`clip.start_ms + clip.duration_ms` が `u32::MAX` を超える、`clip.duration_ms == 0` のいずれでも `InvalidTimeRange`（Error）となり、音声トラックの `NoAudibleAudio` 誤通過が起きないこと。
  6. `track.volume_db` / `clip.volume_db` が `NaN` / `±Inf` / `f64::MAX`（加算で `+Inf`） / 合成 `-59.5`（境界ちょうど）の場合は `NoAudibleAudio`（Warning）となり、合成 `-59.49` では通過すること。
  7. `missing_glyphs` に制御文字（`\0`、`\n`、`\x07`、`\x7f`）および `\u{2028}`・`\u{2029}`・絵文字（`🎬`）が混在していても、生成された `message_ja` に生の制御文字や行区切り文字が含まれず、符号表記（`U+XXXX`）と絵文字で安全かつ重複排除されて出力されること。

## シナリオ 5：事前点検の決定性・空コレクション・後方互換 serde 往復
- **目的**：空プロジェクト・逆順字幕・重複対象・旧形式 JSON でも決定的かつ後方互換な結果を返すこと。
- **検証内容**：
  1. 空の `tracks` と空の `layers` のプロジェクトでは `NoAudibleAudio`（Warning）を返し、空の `tracks` と非空の `layers`（写真のみ）では `is_clean() == true` となること。
  2. 同一の重なり字幕集合を異なる入力順（正順・逆順）で渡しても、`OverlappingSubtitles` の検出対象・件数・メッセージ順が完全に一致すること。
  3. 接している字幕（`prev.end_ms == next.start_ms`）は重複と判定せず、入れ子で重なる 3 件の字幕（`[0, 10000]`, `[1000, 2000]`, `[3000, 4000]`）では後続 2 件とも `OverlappingSubtitles` を検出すること。
  4. `PreflightProject` / `PreflightReport` の任意フィールド省略旧形式 JSON からのデシリアライズ→再シリアライズ往復が欠損なく成功し、`PreflightReport::from_issues` が `Error` を常に `Warning` より先に、同一重大度内の相対順序を維持して整列すること。
  5. `canvas_width == 0` / `canvas_height == 0`、`pan_x = -0.0`、`zoom = f64::MAX` / `NaN` / `±Inf` / `0.0` / `-0.0` の境界でもパニックせず安全に判定すること。
