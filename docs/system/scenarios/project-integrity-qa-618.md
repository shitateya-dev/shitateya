# 利用者シナリオ: 作品の保存・素材整理・設定同期・デザイン取り込みにおける保護と整合性（Issue #618）

- 関連 Issue: `#618`
- 対象範囲: プロジェクト永続化（`.sht` / ハブ設定）・PSD 読み込み・素材収集／再リンク・設定資料（World Bible）同期・レイヤーロック保護
- 検証テスト（次コミット以降で追加予定）: `crates/shitateya-core/tests/project_integrity_qa_618_scenarios.rs`

## 1. 登場人物と目的

映像・画像制作者（GUI / CLI / MCP 利用者）が、ひとつの作品を保存・再読込し、素材を集約し、シリーズ共通の設定を各話で管理し、外部のデザインデータ（PSD）を取り込んで仕上げる。

このとき、次の 4 つの約束が破られてはならない。

1. **非公開情報と承認済み固定版が漏れない・壊れないこと**
2. **保護（ロック）した要素や後から行った編集が黙って書き換わらない・消えないこと**
3. **保存失敗や不正なパス・不正な外部データで残骸・崩れ・誤拒否が起きないこと**
4. **素材集約で同じ中身が二重に複製されず、安全な参照だけが残ること**

## 2. 経過シナリオ

### シナリオ A: 過去リビジョンの非公開情報保護と範囲・取り消しガード（設定資料同期）

1. **前提**:
   - 作品 `P` の `bible.scope.episode_id` は `Some("ep_1")` に設定されている（`Project` / `Episode` スコープのフォールバック取り違えを確実に観測するため）。
   - 作品 `P` にシリーズ共有設定 `entry_aoi` を持つ。
   - `v1` は「未公開・制限（`Restricted`）」で第 1 話 `ep_1` に承認済み固定（`pinned: true`, `approved: true`）されている。
   - `v2`（現在版）は「公開可（`Public`）」に更新されている。
   - 別設定 `entry_note` は `v1` が「内部メモ（`Internal`）」、`v2` が「公開可（`Public`）」で、第 1 話が `v1` を参照している。
   - `entry_aoi` と `entry_note` をそれぞれ `entry_id` として参照する `casting_overrides` を `ep_1` に登録しておく。
   - 別作品専用の非公開設定 `entry_foreign` が存在する。
2. **操作と観測（非公開保護・適用時ガード）**:
   - `ep_1` の有効コンテキストを取得（`include_internal: false`）したとき、`entry_aoi` の `v1`（`Restricted`）と `entry_note` の `v1`（`Internal`）は除外され、除外理由にそれぞれ `restricted_unreleased` と `internal_excluded` が計上される。
   - `entry_aoi` / `entry_note` を参照する `casting_overrides` も、対象設定が除外された場合は有効コンテキストの `casting` へ現れない。
   - `include_internal: true` で取得しても、`Restricted` な `entry_aoi` `v1`（およびそれを参照する `casting_overrides`）は常に除外される。
   - `entry_aoi` と `entry_note` を明示指定して外部送信プレビュー（`include_internal_notes: false`）を実行しても、両方の `v1` は `outgoing_entries` に入らず `excluded_items` に入り、`allow_external_send` は `false` になる。
   - `include_internal_notes: true` でも `Restricted`（`entry_aoi` `v1`）は常に除外される。
   - 一方、`v2` を参照する `ep_2` では両方とも「公開可」として取得・送信プレビュー可能であり、正当な利用は妨げられない。
   - 別作品専用の `entry_foreign` を `target_entry_id` に指定した `AddCastingOverride` 提案は拒否される。
   - 提案作成後に `bible.scope` や設定所有情報が変わって別作品扱いになった設定に対する `UpdateEntry` / `SetAdoption` / `AddCastingOverride` の `Apply` も適用時点で拒否される。
3. **操作と観測（採用版番号・保存範囲の正確さ）**:
   - `SetAdoption` で `adopted_version_number: 0` や存在しない `adopted_version_number: 99` を提案するとエラーで拒否される。
   - `bible.scope.episode_id = Some("ep_1")` の状態で `target_scope_kind: Project`, `target_scope_id: None` により `SetAdoption` を提案・適用すると、`ep_1` ではなく `project_id` に保存され、余分な `Episode` 採用レコードは作られず、作品全体の有効コンテキスト（未指定の話）に反映される。
   - `target_scope_kind: Episode`, `target_scope_id: None` で `AddCastingOverride` を提案・適用すると、`project_id` ではなく `ep_1` に保存され、当該話の有効コンテキストに反映される。
4. **操作と観測（取り消しの安全保護）**:
   - `UpdateEntry` の提案 A（`v2 → v3`）を採用した後、続けて提案 B（`v3 → v4`）を採用する。ここで古い提案 A を `Undo` すると、エラーで拒否され、提案 A の `status` は `Applied`（`undo_snapshot` 保持）のまま、`entry` は `v4` のまま維持される。
   - 最新の提案 B を先に `Undo` して `v3` に戻した後に提案 A を `Undo` すれば、順番通りに `current_version_number == 2` および `revisions`（`v3`・`v4` なし）まで `v2` に戻る。
   - `SetAdoption` を適用して `ep_2` の採用版を変更した後、その採用版が承認済み固定（`pinned: true`）された状態で `allow_unpin: false` の `Undo` を要求するとエラーで拒否され、固定状態と採用版・提案の `Applied` 状態が保たれる。
   - `UpdateEntry` 適用後に手動編集（`revision_hash` や `current_version_number` 変化）が入った場合や、`SetAdoption` / `AddCastingOverride` 適用後に別値で上書きされた場合も、古い提案の `Undo` は拒否され後続の変更が消えない。

### シナリオ B: 保護（ロック）済みレイヤーへの更新ガード

1. 制作者が画像レイヤーを作成し、保護（`locked: true`）する。
2. `update_layer` で名前・可視・不透明度・ブレンドモード・色調補正のいずれかを変更しようとするとエラーで拒否され、リビジョン番号・`can_undo`・内容・`locked == true` が変わらない。
3. `locked: Some(false)` と同時に他の変更項目を指定した場合や、`locked: Some(true)` と同時に他の変更項目を指定した場合も拒否され、保護状態と内容が維持される。
4. `update_layer` で `locked: Some(false)` のみを指定してロック解除した場合は成功し、その後の編集が通る。

### シナリオ C: PSD 取り込みのグループ区切り・末尾 NUL・寸法上限

1. **グループ区切り PSD（および奇数長メタデータ読み飛ばし保護）**:
   - 非表示の背景レイヤー（特定画素色）、グループ開閉区切り、表示中の中間レイヤー（別の特定画素色）、非表示の前景レイヤーを持つ PSD Version 1 を取り込む。
   - 各レイヤー名・積層順・可視フラグ・画素色の対応が完全に一致し、グループ区切りが余分なレイヤーとして混入しない。
   - （補足: 上流 `psd` クレート 0.3.5 自体が奇数長 `8BIM` ブロックの偶数パディングを読み飛ばせず parse 段で失敗する既知制限があるため、E2E 検証では偶数長ブロックを使い、`extra_data_is_group_divider` 側では奇数長ブロックの 1 バイト偶数パディング読み飛ばしを行う。）
2. **末尾 `\0` を含む日本語 UTF-16 `luni` レイヤー名**:
   - 名前が `"背景レイヤー\0"` のように末尾 NUL を含む PSD を取り込んでも、Shitateya 上のレイヤー名に `\0` が残らず `"背景レイヤー"` になる。
   - 名前が `"\0"` のみ、または `"\0 "` のみのレイヤーも `\0` が除去され空として既定名（`<stem> Layer N`）にフォールバックする。
3. **極端な寸法の PSD（境界確認）**:
   - Adobe PSD 上限（30,000px）を超える幅または高さ（`30_001`px）の PSD は、メモリ確保やオーバーフローを起こす前に寸法上限エラーとして拒否される（チャネル破損等の別エラーではないこと）。
   - `validate_psd_header` で `30_000`px は寸法上限チェックを通過し、`30_001`px は拒否される。

### シナリオ D: 保存失敗時の一時ファイル後始末と保存先パス検証

1. **保存失敗時の一時ファイル残骸なし（`fs::write` 失敗経路を含む）**:
   - `InMemoryProjectRepository::save_raw_bundle_to_path` および `FsProjectHubStore::save_config` の一時ファイル書き込みが失敗したとき、保存先ディレクトリに `.shitateya-tmp-*` ファイルが一切残らない。
   - 既存の `.sht` ファイルやハブ設定ファイルがある場合、保存失敗で既存内容が壊れず、`ProjectFlows` の `file_path` も更新されない。
2. **保存先パス検証**:
   - 拒否すべき不正パス: 末尾が `/` や `\` のディレクトリ指定（`"/tmp/proj/"`）、拡張子のみの空ファイル名（`".sht"`, `".json"`）、親ディレクトリ付きの空ファイル名（`"/dir/.sht"`, `"/dir/."`, `"/dir/.."`）、`"."` / `".."`、NUL 文字（`'\0'`）を含む保存先。
   - 受理すべき正当パス: `"/dir/my.proj"`（→ `"/dir/my.proj.sht"`）、`"/dir/.hidden_proj"`（→ `"/dir/.hidden_proj.sht"`）、`"/dir/project.json"`（→ そのまま）。
3. **破損・空の `.sht` 読込エラー**:
   - 途中切れ JSON や空ファイルを `ProjectFlows::open_project_from_path` で開いたとき、対象ファイル名と日本語の破損・復元案内文言を含むエラーが返る。

### シナリオ E: 素材収集の重複排除・付随 URI の NUL 遮断・探索上限ちょうど境界

1. **同一バッチ内の別表記パスおよび同一内容ファイルの重複回避**:
   - 同一ファイルを異なる表記パス（例: `/dir/logo.png` と `/dir/./logo.png`）や、別フォルダの同一バイトファイル（`/dir_a/logo.png` と `/dir_b/logo.png`）から参照して `collect_assets` を実行すると、まとめ先フォルダには `logo.png` が 1 ファイルだけ置かれ、`logo_2.png` は作られない。片方は `copied`、もう片方は `reused` に記録され、**`remap` の両入力パスとも同じ `.../logo.png` を指す**。
   - 既にまとめ先に同一バイトの `logo.png` が存在する場合も再利用され、二重コピーされない。
   - 逆に同じファイル名でも中身が異なるファイルは、従来どおり `bg.png` と `bg_2.png` に分けて両方保持される。
2. **付随素材 URI の NUL 遮断**:
   - `safe_relative_companion_subpath("textures/a%00b.png")`（パーセントデコード後の NUL）および `"textures/a\0b.png"`（生 NUL）はいずれも `None` として拒否される。
3. **再リンク探索上限ちょうど件数の許容**:
   - サブディレクトリ内を含めフォルダ内のファイル件数がちょうど上限値 `limit`（例: `limit = 3` でファイル 3 個）のとき、`list_files` はエラーにせず 3 件すべてを返す。`limit + 1` 件（4 個）のときだけ超過エラーを返す。

## 3. 維持すべき既存動作（回帰確認）

- `psd_export_scenarios`（18 種ブレンドモード・表示/非表示・グループ外書き出し・再取込の往復）
- `collect_assets_480_scenarios`（本編＋複合クリップ収集・衝突隔離・不足特定・再リンク・循環参照防御）
- `bible_cli_mcp_sync_510_scenarios`（複数話スコープ解決・冪等重複排除・競合検出・再確認・永続化・後方互換）
- `project_retouch_state_scenarios` / `photoshop_layers_scenarios` / `project_hub_421_scenarios`
