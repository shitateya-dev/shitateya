# 利用者シナリオ：共有素材ライブラリーと作品素材リンク管理の境界安全・決定性・後方互換 QA（Issue #1187）

## 対象者と目的
- **対象者**：複数の静止画・動画・3D 作品を横断して素材資産を管理する制作者および AI エージェント
- **状況**：共有素材ライブラリーへの登録・更新・検索・評価・造形スペック保存・利用作品記録を行う場面、および作品内の素材リンク参照の相対化・復元・付随ファイル抽出・一括収集・複数案無劣化バンドル・再リンクを行う場面。
- **目的**：前後空白・制御文字・行区切り文字（`\u{2028}`/`\u{2029}`）・次行文字（`\u{0085}`）・垂直タブ/改頁（`\x0b`/`\x0c`）・BOM（`\u{feff}`）・非 ASCII 空白・マルチバイト UTF-8 名・不正パス・不正 UTF-8 を含むパーセントエンコード迂回・重複候補・極端な容量／評価値・非有限数値が混入しても、検索漏れ・誤判定・重複汚染・データ破損・パニックや異常終了を起こさず、既存の正常データや複数行レシピ・Issue #739/#795/#819/#973 契約の後方互換を保って作業を続けられること。

## ボーイスカウト整理判断
- **結論**：局所対応（対象 2 ドメインファイルに閉じた修正のみ。先行別 Issue の切り出し・構造変更は行わない）。
- **根拠**：共有素材ライブラリードメインと作品素材リンク管理ドメインの間には Wavefront `.obj`/`.mtl` および glTF URI 解析ロジックの重複（非有限判定やスキーム検証の差異を含む）が変更前から存在する。しかし両機能スライスを跨ぐ `shared/` への統合は今回許可された変更範囲（4 ファイル）を超える構造整理であるため、本丸変更には混ぜず将来の別 Issue で整理すべき既存構造負債として切り分ける。本 PR では両ドメインの境界防御・文字列／パス／数値衛生・決定性修正とシナリオ検証に集中する。

## 範囲外の呼び出し側リスク（別 Issue 整理候補・本 PR では 4 ファイル制約のため非変更）
- `crates/shitateya-core/src/app/project_assets.rs`（`is_relative_reference` 後に `!is_safe_portable_relative_path` を見る経路）：ドメイン単体で禁止文字を `false` 化した際、呼び出し側の二重判定が素通り（fail-open）になりうるため、呼び出し側での禁止文字明示拒否は別 Issue 課題として記録する。
- `crates/shitateya-core/src/app/project_assets.rs`（`is_path_inside_or_equal` の重なり検査経路）：禁止文字で `false` を返した場合に重なり検査を素通りしないよう、呼び出し側の事前パス検証は別 Issue 課題として記録する。
- `crates/shitateya-core/src/features/asset_library/application/flows/mod.rs`（`save_asset` / `update_entry`）：`validate()` 前にアプリ層で `.trim()` する経路があるため、アプリ層での生文字列検証統一は別 Issue 課題として記録する。

## 共通文字境界定義
- **単一行禁止文字**：`char::is_control()`（`\n`, `\r`, `\t`, `\0`, `\x0b`, `\x0c`, `\x1f`, `\x7f`..`\x9f` を含むすべて）および `\u{2028}`・`\u{2029}`・`\u{feff}`。
- **複数行禁止文字**：`\n`・`\r`・`\t` を除く `char::is_control()`（`\0`, `\x0b`, `\x0c`, `\x1f`, `\x7f`..`\x9f` を含む）および `\u{2028}`・`\u{2029}`・`\u{feff}`。改行（`\n`, `\r\n`）およびタブ（`\t`）は後方互換のため許可する（単独 `\r` は `recipe` テキスト互換上、改行系として許容する）。
- **通常水平空白トリム**：`ch.is_whitespace()` かつ単一行禁止文字ではない文字（半角スペース・全角スペース `\u{3000}` 等）のみを両端から除去する。`\n`・`\r`・`\t`・`\x0b`・`\x0c`・`\u{0085}`・`\u{2028}`・`\u{2029}`・`\u{feff}` は絶対に除去して隠蔽しない。

## 検証シナリオ

### シナリオ 1：共有素材ライブラリーの文字列衛生・複数行後方互換・評価値／造形スペック検証
1. **識別子検証（`validate_entry_id`）**：1〜80 文字の ASCII 英数字・`-`・`_` を受理し、空文字・前後空白・81 文字・区切り文字（`/`, `\`）・`..`・非 ASCII・単一行禁止文字を拒否すること。
2. **単一行項目の生文字列衛生**：`title`・`original_filename`・`language`・`style_summary`・`tags`・`used_in_projects`・`created_at_iso`・`updated_at_iso`・`geometry.format` について、`trim()` 前の生文字列に単一行禁止文字が含まれる場合を拒否すること。
   - `original_filename` はさらに「`/` または `\` を含む、あるいは全体が `.` または `..` である」場合を拒否する（`speaker.glb` のような通常のドット含有ファイル名は受理する）。
   - `created_at_iso` / `updated_at_iso` は既存テストや手組み構造体の後方互換のため空文字は許可し、単一行禁止文字のみ拒否する。
   - `AssetCreationRecipe::validate()` 単体呼び出しでも `language`・`style_summary`・`tags` の単一行禁止文字（および `tags` の空白のみ要素）を検証する。
   - `AssetCreationRecipe::normalized()` と `normalize_tags()` は単一行項目に「通常水平空白トリム」のみを適用し、単一行禁止文字を隠蔽せず後段の `validate()` で確実に拒否させること。
3. **複数行項目の後方互換と隠蔽防止**：`script`・`prompt`・`quality_notes` は既存の改行（`\n`, `\r\n`, 単独 `\r`）およびタブ（`\t`）を含む正常データをそのまま保持・受理しつつ、複数行禁止文字（`\0`, `\x0b`, `\x0c`, `\x1f`, `\x7f`, `\u{0085}`, `\u{2028}`, `\u{2029}`, `\u{feff}` 等）を拒否すること。`AssetCreationRecipe::normalized()` は複数行項目においても `\u{2028}`・`\u{2029}`・`\u{0085}`・`\x0b`・`\x0c`・`\u{feff}` を `.trim()` や空判定で除去・消去せず、`validate()` で確実に検知させること（`prompt: Some("\u{2028}ok")`, `quality_notes: "\u{2029}ok"`, `script: Some("\u{2028}")` を拒否すること）。
4. **評価値境界（`rating`）**：`1..=5` を受理し、`validate()` 直接呼び出しでは `0`・`6`・`255` を拒否すること。`normalized()` 経由では `0` のみ既定値 `5` へ補正し、`6`・`255` は補正せず `validate()` で拒否すること。
5. **造形スペック検証（`AssetGeometrySpecs`）と `file_size_bytes`**：`geometry: Some(...)` を持つエントリ検証で、`format` が空・通常水平空白のみ（`"   "`, `"\u{3000}"`）・単一行禁止文字含有の場合を拒否し、`bounds_size` の **全 3 軸（`[0]`, `[1]`, `[2]`）** で非有限値（`NaN`, `INFINITY`, `NEG_INFINITY`）と負値（`-0.001` 等）を拒否し、`0.0`・`-0.0`・正の有限値を受理すること。`file_size_bytes == 0` は下書き保存で正当なため拒否しないこと。
6. **利用履歴記録（`record_project_usage`）**：単一行禁止文字を含む `project_label` を追加せず `false` を返し、通常の水平空白除去後の重複ラベルを二重登録せず、単一行禁止文字を含む `now_iso` で `updated_at_iso` を上書きしないこと。
7. **検索フィルタ衛生（`matches_query`）**：`query.tags` に単一行禁止文字が含まれる場合（`"\u{feff}"` のみ・`"\tspeaker\n"` 等）、および `query.text` に複数行禁止文字が含まれる場合（`"\u{2028}"` のみ・`"\u{feff}"` のみ・`"lamp\0"` 等）は誤一致させず `false` を返すこと。通常キーワード・全角スペース区切り・大文字小文字無視・複数タグ AND・`min_rating` 境界（`Some(0)`, `Some(1)`, `Some(5)`, `Some(6)`）は既存互換を維持すること。
8. **種別判定・ファイル名抽出・タグ重複排除**：`AssetLibraryKind::from_filename` / `from_str_loose` / `extract_filename` / `extract_extension_lower` が生文字列の単一行禁止文字、ドライブ指定のみまたはスラッシュなしドライブ相対（`"C:"`, `"C:foo.obj"`, `"C:.png"`）、`.`・`..`・末尾セパレータを拒否し、`#`・連続空白・日本語（先頭マルチバイト名を含む）・大文字拡張子付き正常名を維持すること。`normalize_tags` は大文字小文字無視で先勝ち重複排除し、順序を決定的に保つこと。

### シナリオ 2：共有素材ライブラリーのパス衛生・付随参照解析・重複拒否・serde 互換
1. **相対パス検証（`validate_safe_rel_path` / `join_safe_rel_dir`）**：`trim()` 前の生文字列に単一行禁止文字を含む入力、絶対パス（`/`, `\`）、Windows ドライブ指定（`"C:/..."`, `"C:foo"`, `"C:.png"`）、親脱出（`..` — 本契約では `sub/../ok.png` も拒否する）、`data:`（大小無視）、`://`（`file://`, `ftp://`, `http://`, `https://`）、空・`.` のみを拒否すること。先頭がマルチバイト文字かつ 5 バイト以上の正常相対パス（例：`"背景.png"`, `"日本語モデル.bin"`）はパニックせず受理すること。`join_safe_rel_dir` は `base_rel_file` も同様に検証し、`"/foo.mtl"`, `"C:foo.mtl"`, `""`, `"."`, `".."` からの結合をすべて拒否すること。
2. **付随パス重複拒否**：`AssetLibraryEntry::validate` で `companion_rel_paths` 内の正規化後重複（例：`"asset/a.mtl"` と `"asset/./a.mtl"`）を拒否すること（なお `stored_rel_path` が `companion_rel_paths` に混在する検査は本 PR 非対象とする）。
3. **Wavefront / glTF 解析の堅牢化**：
   - `extract_obj_companion_refs`・`extract_mtl_texture_refs`・`extract_gltf_companion_refs` は文書先頭の **UTF-8 BOM 1 個のみ** を除去して先頭行や JSON を正しく解析し、2 行目以降に出現する BOM（例：`"v 0 0 0\n\u{feff}mtllib bad.mtl"`）や、行内・URI 内の `\u{2028}`・`\u{2029}`・`\u{0085}`・`\x0b`・`\x0c` を `.trim()` / `.trim_start()` で隠蔽せず拒否すること（`"mtllib \u{2028}safe.mtl"`, `"map_Kd safe.png\u{2029}"`, `"map_Kd \x0bsafe.png"`, URI `"\u{2028}safe.bin"` をすべて拒否）。
   - `skip_mtl_map_options` は `NaN`・`inf`・`-inf`・`1e999` 等の非有限数値を `-o`/`-s`/`-t` の数値引数として誤消費しないこと。
   - `extract_gltf_companion_refs` はパーセントデコードで **不正 UTF-8 を生じる `%XX` 列**（例：`"a%0a%ff.bin"`, `"data%3aimage/png%ff"`, `"C%3a/Windows/%ff.png"`, `"%ef%bb%bf%ff.png"`, `"file%3a%2f%2f/etc/%ff"`）を `raw` フォールバックさせず即拒否すること（リテラル `%` や正規 UTF-8 日本語・`%20`・`%23`・`"背景.bin"` は受理する）。またデコード前後双方で単一行禁止文字・`data:`・`://`・絶対パス・ドライブ指定・`..` を遮断すること。
   - Issue #795 の `#`・連続空白・大文字拡張子・末尾コメント付き正常参照をそのまま保持すること。
4. **serde ラウンドトリップ互換**：任意項目が欠落した旧 JSON を既定値（`rating = 5` 等）付きで復元でき、全項目を含む `AssetLibraryEntry` が往復一致すること。

### シナリオ 3：作品素材リンク管理のパス衛生・デコード後バイパス遮断・命名安全
1. **相対判定・解決・相対化（`is_relative_reference` / `resolve_reference` / `portable_reference` / `is_safe_portable_relative_path`）**：
   - 生文字列に単一行禁止文字を含む入力（特に `"\u{feff}/etc/passwd"`, `"\u{feff}C:\\Windows\\win.ini"`, `"a\nb.png"`, `"a\0b.png"`, `"\u{2028}a.png"`）について `is_relative_reference` が `false` を返すこと。
   - `resolve_reference` は `stored` と `base_dir` の **双方** を、`portable_reference` は `absolute_path` と `project_dir` の **双方** を検査し、どちらかに単一行禁止文字が含まれる場合は結合・相対化を行わず入力をそのまま返してフェイルクローズすること。
   - `safe_relative_companion_subpath` は先頭がマルチバイト文字かつ 5 バイト以上の正常ファイル名（例：`"背景.png"`, `"日本語モデル.gltf"`）で UTF-8 境界パニックを起こさず受理すること。
   - `safe_relative_companion_subpath` は不正 UTF-8 を生じる `%XX` 列をフォールバックせず即拒否し、パーセントデコード前後双方（先頭エンコード空白 `%20` のトリム後を含む）で単一行禁止文字・`data:`・`://`・絶対パス・Windows ドライブ指定・親脱出を拒否すること（`C%3A/Windows/win.ini`, `C%3Afoo.png`, `%20data%3aimage/png;base64,AA==`, `%20/etc/passwd`, `%20C%3a/a.png`, `%c2%85a.png`, `file%3A%2F%2F/etc/passwd`, `a%0Ab.png`, `a%0a%ff.png`, `a%E2%80%A8b.png`, `%EF%BB%BFa.png`, `../secret.mtl` を全拒否）。一方、親フォルダ内に収まる `sub/../ok.png` や `textures/wood  #2.png` は既存契約差（シナリオ 2.1 では拒否、本シナリオ 3.1 では受理）を保って受理すること。
2. **命名ヘルパー安全化**：
   - `assets_folder_name`・`bundle_settings_manifest_filename` は `/`・`\` を `_` へ置換し、単一行禁止文字を除去したうえで通常水平空白を前後から除去する。結果が空・`.`・`..` の場合は `"project"` へフォールバックすること（通常の日本語・スペース・ハイフン・ドット入りステムは一字一句変えないこと）。
   - `candidate_file_names`・`candidate_model_subdir_names`・`candidate_project_file_names` は `Path::file_stem()` / `extension()` 抽出前に `/`・`\` を `_` へ置換して単一行禁止文字を除去する（これにより `"a/b.png"` は単一セグメント `"a_b.png"` になり、`"photo.png\n"`・`"photo.p\x00ng"`・`"photo.png\u{feff}"` 等は `stem`・`extension` 双方に禁止文字を残さない）。さらに、得られた `stem` を通常水平空白トリムし、空・`.`・`..` の場合（`""`・`"   "`・`"."`・`".."`・`"..."`・`" .png"`・`"\n"`・`"\u{feff}"` 等）は規定フォールバック（`"asset"` / `"model"` / `"project"`）を返すこと。
3. **包含判定（`is_path_inside_or_equal`）**：`candidate` と `root` の **双方** で、UTF-8 パス文字列に単一行禁止文字が含まれる場合は `false` を返し、`/proj_2/a.png` が `/proj` 配下と誤判定されないこと、`/proj/a/../b.png` が正規化判定されること。

### シナリオ 4：作品素材リンク管理の照合決定性・重複排除・数値境界・BOM 対応・serde 互換
1. **再リンク照合（`match_relink_candidate`）**：
   - `missing_path` **全体**（末尾だけでなく親フォルダ部含む）に単一行禁止文字が含まれる場合、または末尾が `""`・`"/"`・`"\\"`・`"."`・`".."` の場合は `RelinkMatch::NotFound` を返すこと。
   - `candidates` 側のパスに単一行禁止文字が含まれる候補は照合対象から除外すること。
   - 同一 `(path, size)` の重複候補を誤って `Ambiguous` にせず `Unique`（またはサイズ不一致時 `SizeMismatch`）と判定すること。
   - 複数候補の `Ambiguous` 結果が入力順に関わらず辞書順で決定的であること。同一パスでサイズが異なる矛盾候補は隠蔽せず、矛盾する各エントリが `Ambiguous` に含まれる（2 件の矛盾候補なら要素数 2）こと。
   - `expected_size = Some(0)` は未記録扱い、`Some(u64::MAX)` はオーバーフローなく安全比較すること。
2. **参照集約・付け替え件数**：`group_asset_references` は空・通常空白のみ・BOM のみ（`"\u{feff}"` または `"\u{feff}   "`）のパスを除外し、`"\u{feff}a.png"` のような非空パスは黙殺せず保持したうえで初回出現順を維持して利用箇所を集約すること。`ProjectDocument::remap_asset_paths` は実際に変化した箇所のみを数えること。
3. **重複排除容量計算（`compute_dedup_savings`）**：`(0, 0)`, `(0, 100)`, `(100, 100)`, `(100, 200)`, `(u64::MAX, 0)`, `(u64::MAX, 1)`, `(u64::MAX, u64::MAX)`, `(1, u64::MAX)` の全境界でアンダーフロー・ゼロ除算・`NaN`・`Inf`・`100.0` 超が発生しないこと。
4. **BOM 付き付随解析・serde ラウンドトリップ**：`extract_obj_mtllib_uris`・`extract_mtl_texture_uris`・`extract_gltf_companion_uris` は文書先頭の **UTF-8 BOM 1 個のみ** を除去して正しく解析し、2 行目以降の BOM や行内の `\u{2028}`・`\u{2029}`・`\u{0085}`・`\x0b`・`\x0c` を `.trim()` / `.trim_start()` で隠蔽せず拒否し、Issue #739/#819 互換と非有限引数非消費を維持すること。主要公開型（`AssetReference`, `MultiProjectBundleReport`, `PortableSettingsManifest`, `AssetRelinkReport`）の serde 往復が一致し、Issue #973 複数案無劣化バンドル回帰テストが全 PASS すること。

## 観測可能な完了条件
- 新規シナリオテスト（`crates/shitateya-core/tests/assetlib_links_qa_1187_scenarios.rs`）が本正本の全シナリオと 1 対 1 対応し、全境界経路を事前アサート込みで実際に通って全 PASS すること。
- 関連既存回帰テスト（`asset_library_362_scenarios`, `asset_library_atomic_tmp_895_scenarios`, `asset_library_hash_filenames_795_scenarios`, `asset_links_hash_filenames_739_scenarios`, `collect_assets_480_scenarios`, `collect_assets_pbr_mtl_819_scenarios`, `multi_project_bundle_dedup_973_scenarios`, `project_integrity_qa_618_scenarios`, `presets_library_qa_615_scenarios`, `avif_and_export_compare_973_scenarios`）がすべて退行せず PASS すること。
- `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`python3 scripts/arch-check.py` が全 PASS すること。
- 変更前後の実 Terminal.app 実行出力キャプチャ（個人情報隠蔽・赤枠・吹き出し付き）が Issue #1187 コメントおよび PR 本文に添付されていること。
