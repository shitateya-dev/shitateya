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
   - 作品 `P` にシリーズ共有設定 `entry_aoi` を持つ。
   - `v1` は「未公開・制限（`Restricted`）」で第 1 話 `ep_1` に承認済み固定（`pinned: true`, `approved: true`）されている。
   - `v2`（現在版）は「公開可（`Public`）」に更新されている。
   - 別設定 `entry_note` は `v1` が「内部メモ（`Internal`）」、`v2` が「公開可（`Public`）」で、第 1 話が `v1` を参照している。
   - 別作品専用の非公開設定 `entry_foreign` が存在する。
2. **操作と観測（非公開保護）**:
   - `ep_1` の有効コンテキストを取得（`include_internal: false`）したとき、`entry_aoi` の `v1`（`Restricted`）と `entry_note` の `v1`（`Internal`）は除外され、除外理由にそれぞれ `restricted_unreleased` と `internal_excluded` が計上される。
   - `entry_aoi` と `entry_note` を明示指定して外部送信プレビュー（`include_internal_notes: false`）を実行しても、両方の `v1` は `outgoing_entries` に入らず `excluded_items` に入り、`allow_external_send` は `false` になる。
   - 一方、`v2` を参照する `ep_2` では両方とも「公開可」として取得・送信プレビュー可能であり、正当な利用は妨げられない。
   - `include_internal_notes: true` でも `Restricted`（`entry_aoi` `v1`）は常に除外される。
   - 別作品専用の `entry_foreign` を `target_entry_id` に指定した `AddCastingOverride` 提案は拒否される。
   - 提案後にスコープが変わって別作品扱いになった設定への `UpdateEntry` / `SetAdoption` の `Apply` も適用時点で拒否される。
3. **操作と観測（採用版番号・保存範囲の正確さ）**:
   - `SetAdoption` で `adopted_version_number: 0` や存在しない `adopted_version_number: 99` を提案するとエラーで拒否される。
   - `target_scope_kind: Project`, `target_scope_id: None` で `SetAdoption` を提案・適用すると、現在の `episode_id` ではなく `project_id` に対して保存され、作品全体の有効コンテキストに反映される。
   - `target_scope_kind: Episode`, `target_scope_id: None` で `AddCastingOverride` を提案・適用すると、現在の `episode_id` に対して保存され、当該話の有効コンテキストに反映される。
4. **操作と観測（取り消しの安全保護）**:
   - `UpdateEntry` の提案 A（`v2 → v3`）を採用した後、続けて提案 B（`v3 → v4`）を採用する。ここで古い提案 A を `Undo` すると、B の `v4` 編集を消してはいけないためエラーで拒否され、`entry` は `v4` のまま維持される。最新の提案 B を先に `Undo` して `v3` に戻した後に提案 A を `Undo` すれば、順番通りに `v2` へ戻る。
   - `SetAdoption` を適用して `ep_2` の採用版を変更した後、その採用版が承認済み固定（`pinned: true`）された状態で `allow_unpin: false` の `Undo` を要求するとエラーで拒否され、固定状態と採用版は保たれる。

### シナリオ B: 保護（ロック）済みレイヤーへの更新ガード

1. 制作者が画像レイヤーを作成し、保護（`locked: true`）する。
2. `update_layer` で名前・可視・不透明度・ブレンドモード・色調補正のいずれかを変更しようとするとエラーで拒否され、リビジョン番号も内容も変わらない。
3. `update_layer` で `locked: Some(false)` のみを指定してロック解除した場合は成功し、その後の編集が通る。
4. （境界ケース）`locked: Some(false)` と同時に他の変更項目を指定した場合も、保護中は変更を混在させず拒否される。

### シナリオ C: PSD 取り込みの奇数長メタデータ・末尾 NUL・寸法上限

1. **奇数長の追加情報ブロックを含むグループ区切り PSD**:
   - 非表示の背景レイヤー、グループ開閉区切り（直前に奇数長 `block_len` を持つ `8BIM` ブロックを含む）、表示中の前景レイヤーを持つ PSD Version 1 を取り込む。
   - 奇数長ブロックの 1 バイト偶数パディングを正しく読み飛ばしてグループ区切りを認識し、前景レイヤー・背景レイヤーそれぞれの表示/非表示フラグと積層順が正確に保たれる。
2. **末尾 `\0` を含む日本語 UTF-16 `luni` レイヤー名**:
   - 名前が `"背景レイヤー\0"` のように末尾 NUL を含む PSD を取り込んでも、Shitateya 上のレイヤー名に `\0` が残らず `"背景レイヤー"` になる。
3. **極端な寸法の PSD**:
   - ヘッダー寸法が Adobe PSD 上限（30,000px）を超える PSD は、メモリ確保やオーバーフローを起こす前に明確なエラーで拒否される。

### シナリオ D: 保存失敗時の一時ファイル後始末と保存先パス検証

1. **保存失敗時の一時ファイル残骸なし**:
   - 書き込みが途中で失敗するような状況（または不正な保存先）でも、保存先ディレクトリに `.shitateya-tmp-*` ファイルが一切残らない。
   - 既存の `.sht` ファイルやハブ設定ファイルがある場合、保存失敗で既存内容が壊れない。
2. **保存先パス検証**:
   - 末尾が `/` や `\` のディレクトリ指定（例: `"/tmp/proj/"`）、拡張子のみの空ファイル名（`".sht"`, `".json"`）、`"."` / `".."`、NUL 文字（`'\0'`）を含む保存先指定は拒否される。
3. **破損・空の `.sht` 読込エラー**:
   - 途中切れ JSON や空ファイルを `ProjectFlows::open_project_from_path` で開いたとき、ファイル名と破損・復元手順が分かる日本語エラーが返る。

### シナリオ E: 素材収集の重複排除・付随 URI の NUL 遮断・探索上限ちょうど境界

1. **同一バッチ内の別表記パスおよび同一内容ファイルの重複回避**:
   - 同一ファイルを異なる表記パス（例: `/dir/logo.png` と `/dir/./logo.png`）や、別フォルダの同一バイトファイル（`/dir_a/logo.png` と `/dir_b/logo.png`）から参照して `collect_assets` を実行すると、まとめ先フォルダには `logo.png` が 1 ファイルだけ置かれ、`logo_2.png` は作られない。片方は `copied`、もう片方は `reused` に記録される。
   - 逆に同じファイル名でも中身が異なるファイルは、従来どおり `bg.png` と `bg_2.png` に分けて両方保持される。
2. **付随素材 URI の `%00` 遮断**:
   - `safe_relative_companion_subpath("textures/a%00b.png")` のようにパーセントデコード後に NUL 文字が現れる URI は `None` として拒否される。
3. **再リンク探索上限ちょうど件数の許容**:
   - フォルダ内のファイル件数がちょうど上限値 `limit`（例: `limit = 3` でファイル 3 個）のとき、`list_files` はエラーにせず 3 件すべてを返す。`limit + 1` 件（4 個）のときだけ超過エラーを返す。

## 3. 維持すべき既存動作（回帰確認）

- `psd_export_scenarios`（18 種ブレンドモード・表示/非表示・グループ外書き出し・再取込の往復）
- `collect_assets_480_scenarios`（本編＋複合クリップ収集・衝突隔離・不足特定・再リンク・循環参照防御）
- `bible_cli_mcp_sync_510_scenarios`（複数話スコープ解決・冪等重複排除・競合検出・再確認・永続化・後方互換）
- `project_retouch_state_scenarios` / `photoshop_layers_scenarios` / `project_hub_421_scenarios`
