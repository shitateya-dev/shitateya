# 写真編集の書き出し・選択範囲ぼかし・マスク切り替え・破損作品の案内・共有素材の保護（Issue #627）

## 対象とする利用者と場面

- **写真編集・書き出しを行う制作者**: 透過背景を含む素材を JPEG / PNG / WebP / PSD で書き出す、通常レイヤーへ選択範囲とぼかし／色調カーブを組み合わせる、レイヤーマスクを一時無効化・反転して作品を保存・再読込し、編集プレビューと各書き出しで同じ見た目を得たい。
- **作品ファイルを開き直す制作者**: 途中切れ・空・不正 UTF-8・スキーマ不正の `.sht` ファイルをアプリ本体から開いたとき、何が起きたかと次に行うべき復旧確認を日本語で把握したい。
- **共有素材ライブラリを扱う制作者**: 保管庫内に別の正規素材や内部ディレクトリを指すシンボリックリンク（壊れたリンクを含む）が紛れ込んでいても、取得・一覧・保存・削除・更新・解決・取り込みのどの操作からも正規素材が参照漏洩・上書き・誤削除されないことを保証したい。

## 前提と範囲外

- 対象は Rust コア（描画合成・画像エンコード・`.sht` 保存／読込・共有素材ファイルストア）であり、フロントエンド UI や外部連携（MCP/CLI）は本 PR では変更しない。
- 旧形式の `.sht` ファイル（`mask_disabled` / `mask_inverted` フィールドを持たない JSON）は、ともに `false` としてそのまま読み込める後方互換性を維持し、再保存→再読込でも `false` のまま維持される。
- 通常レイヤーのレイヤーマスク（`mask_disabled` / `mask_inverted`）は `MaskHide` / `MaskReveal` ブラシストローク（`spec.brush_strokes` および `LayerEffectSpec::BrushStroke`）に適用される。`Paint` ストロークはマスクではないため、`mask_disabled: true` でも描かれ続け、`mask_inverted: true` では反転後のマスクに従って表示／非表示が決まる。通常レイヤーの `LayerEffectSpec::AlphaMask` は `.sht` のレイヤーエフェクト層には公開されていない独立効果であり、調整レイヤーでは統合マスクキャンバス全体（`MaskHide` / `MaskReveal`・`AlphaMask`・`RoundedMask`）に適用する。
- マスクストローク（調整レイヤーではマスク要素）が存在しないレイヤー（`Paint` ストロークのみ存在する場合を含む）では、`mask_inverted: true` は無操作（全領域を表示維持）とする。

## シナリオ

### シナリオ 1: 透過・半透明画像の JPEG 白背景合成と PNG/WebP 透過保持

1. 制作者が以下の領域を含む RGBA 画像を、透明背景（`#00000000`）のキャンバスとして用意する（例: 64×64 以上で各領域が十分な幅を持つ矩形ブロック）。
   - 完全透過（黒隠し RGB）: `(0, 0, 0, 0)`
   - 完全透過（有色隠し RGB）: `(0, 255, 0, 0)`
   - 半透明の赤: `(255, 0, 0, 128)`
   - 不透明の青: `(0, 0, 255, 255)`
2. `ShitateyaApp::export_project_image_with_options` 経由で、JPEG（`quality: Some(95)` 等倍、および `output_width` / `output_height` で縮小リサイズした JPEG）、PNG、WebP を書き出す。
3. JPEG の 4:2:0 サブサンプリング影響を避けるため、各色領域の計測は境界から離れた矩形領域中央の平均値で行う。
4. **期待される結果**:
   - JPEG（等倍）の完全透過領域（黒隠し RGB・有色隠し RGB の双方）は白付近（各チャンネル `>= 250`）になり、黒 `(0, 0, 0)` や隠れ緑 `(0, 255, 0)` が露出しない。
   - JPEG（等倍）の半透明赤 `(255, 0, 0, 128)` 領域は白背景へストレートアルファ合成された明るいピンク（`R >= 245`, `115 <= G <= 145`, `115 <= B <= 145`）になり、黒合成（`G/B ≈ 0`）でも白塗りつぶし（`G/B ≈ 255`）でもない。
   - JPEG（等倍）の不透明青 `(0, 0, 255, 255)` 領域は青（`R <= 15, G <= 15, B >= 240`）を維持する。
   - 縮小リサイズありの JPEG では、白背景合成後にリサイズするため、完全透過（黒隠し RGB／有色隠し RGB）領域と不透明青領域の隣接境界に黒フリンジや緑色の滲みが出ない（境界の緑チャンネルが青と白の自然な中間範囲に収まり、有色隠し RGB の緑が持ち上がらない）。
   - PNG と WebP をデコードしたとき、完全透過部のアルファは `0`、半透明赤部のアルファは `128 ± 2`、不透明青部のアルファは `255` が維持される。

### シナリオ 2: 通常レイヤーにおける `GaussianBlur`・`ToneCurve` の選択範囲クリッピング

1. 制作者が高コントラストの縦縞または左右色境界（例: `x < 24` が赤/青境界、`x >= 40` が黒/白の高コントラスト境界）を持つ通常レイヤー（調整レイヤーではない）を用意する。
   - `ShitateyaApp` の `doc.selection` はマスターキャンバス全体向けの選択範囲（`to_retouch_render_request` で各レイヤーの `layer.selection` は `None`）であるため、通常レイヤー個別の `GaussianBlur` / `ToneCurve` 選択範囲クリッピングは `RetouchRenderRequest` 経路（`composite_retouch_scene`）で検証する。
2. 選択範囲の内側（例: `x in [40, 80)`）に必ず高コントラスト境界または明暗差を含め、以下のケースをそれぞれ合成して、元画像（効果なし）および選択範囲なし（全領域適用）と比較する。
   - ケース A: `feather_px == 0.0` の矩形選択＋`GaussianBlur`（境界付近を含む内側で明確に変化し、外側直近を含む非選択領域は全チャンネル完全一致＝差分 0）
   - ケース B: `feather_px == 0.0` の矩形選択＋強い `ToneCurve`（選択範囲内側は選択範囲なし時と同等に変化し、外側は全チャンネル完全一致＝差分 0）
   - ケース C: `feather_px > 0.0` の矩形選択＋`GaussianBlur`／`ToneCurve`（遠方外側は差分 0、遠方内側は全面適用と同等、フェザー境界帯は元画像と適用結果の中間値になる）
   - ケース D: `inverted: true` の矩形選択＋`GaussianBlur`／`ToneCurve`（矩形の内側は差分 0、矩形の外側が変化する）
   - ケース E: 効果の前後で `Paint` / `MaskHide` ストロークを併用（選択範囲外の画素が `GaussianBlur` / `ToneCurve` で汚染されず、`ToneCurve` の前後でもマスク状態が崩れない）
3. **期待される結果**:
   - 上記ケース A〜E すべてが期待どおりに成り立つ。
   - 選択範囲なしの既存動作（全面にぼかし／トーンカーブがかかる）は変化しない。

### シナリオ 3: レイヤーマスクの無効化・反転の `.sht` 永続化とプレビュー／各書き出し／PSD 一致

1. 制作者が背景レイヤー（青）の上に前景レイヤー（赤）を重ね、前景レイヤーの左側へ `MaskHide` ストローク（さらにその内側の一部に `MaskReveal` ストローク）を追加する。同じレイヤーに **`MaskHide` 内・`MaskReveal` 内・マスク外のすべてに跨る** 緑色の `Paint` ストロークも加える。
2. 4 つの状態（`disabled: false, inverted: false` / `disabled: true, inverted: false` / `disabled: false, inverted: true` / `disabled: true, inverted: true`）を切り替え、そのたびに `.sht` へ保存して開き直す。
3. **期待される結果**:
   - 保存→再読込のたびに `mask_disabled` と `mask_inverted` が正確に復元される。
   - **マスクなしレイヤー（`Paint` のみ・マスクストローク 0 本）＋ `mask_inverted: true`**: レイヤー全体や `Paint` が消えず、元の見た目を維持する。
   - **通常（`disabled: false, inverted: false`）**: `MaskHide`（未復元）領域は背景の青、`MaskReveal` 領域とマスク外は前景の赤が表示される。
   - **無効（`disabled: true`、`inverted` が `false` でも `true` でも）**: `MaskHide` 領域も含め前景の赤が全面表示され、`Paint` の緑も残る。
   - **反転（`disabled: false, inverted: true`）**: `MaskHide`（未復元）領域は前景の赤および `Paint` の緑が表示され、`MaskReveal` 領域とマスク外（そこを横切る `Paint` の緑を含む）は透明化して背景の青が見える。
   - **効果経路**: 通常レイヤーの `LayerEffectSpec::BrushStroke(MaskHide)` でも、また `GaussianBlur` / `DropShadow` の前後にマスクを置いて `flush_mask_phase` を跨ぐ構成でも、`mask_disabled` / `mask_inverted` が正しく効く。
   - **ロック保護**: ロック済みレイヤーに対するマスク無効化・反転の変更は拒否され、フィールド値・`revision`・描画結果がいずれも変化しない。
   - **調整レイヤー**: 調整レイヤーのマスク（`MaskHide`・`AlphaMask`・`RoundedMask`）に対しても `mask_disabled: true` で全面適用、`mask_inverted: true` でマスク反転が機能する。特に `selection`＋`MaskHide`＋`mask_inverted: true` では、(1) 選択範囲外は調整なし、(2) 選択範囲内・マスク外（反転で 0）は調整なし、(3) 選択範囲内・`MaskHide` 領域（反転で 1）は調整あり、の 3 領域すべてが期待どおりになる。
   - **後方互換性**: `mask_disabled` / `mask_inverted` を削除した旧形式 `.sht` JSON を開き直してもエラーにならず双方 `false` になり、再保存→再読込後も `false` が維持される。
   - **プレビュー／PNG／JPEG／PSD 一致**: `ShitateyaApp` 経由のプレビュー PNG、PNG 書き出し、JPEG 書き出し（`mask_disabled` / `mask_inverted` の差分が JPEG でも明確に反映されること）、PSD 書き出し（出力された `.psd` バイナリを実際にパースし、統合画像・通常レイヤー単体レコード RGBA・調整レイヤーの `adjusted.a * mask.a` のすべて）で同じマスク状態の結果が一致する。

### シナリオ 4: 破損・途中切れ・不正 UTF-8 `.sht` をアプリ本体から開いた際の日本語エラー案内

1. 制作者が以下の各異常 `.sht` ファイル（例: `corrupt_photo.sht`）を `ShitateyaApp::open_project_from_path` で開く。
   - 途中切れ／不正 JSON
   - 空ファイル
   - 有効 JSON だがスキーマ不正（`{}`）
   - 不正 UTF-8 バイト列（例: `[0xFF, 0xFE, 0x80]`）
2. 併せて `ShitateyaApp::assign_project_file_production` に上記異常ファイルを渡す経路でも確認する。
3. **期待される結果**:
   - すべてのケースで失敗（`Err`）を返し、エラー文言に **ファイル名（`corrupt_photo.sht`）**、**破損または途中切れの可能性**、**バックアップ復元確認の案内** が日本語で含まれる。
   - 生の英語文言（`Deserialize '...' failed` や `Read '...' failed: stream did not contain valid UTF-8`）が露出しない。
   - `ProjectFlows::open_project_from_path` と同一の日本語メッセージ形式に統一されている。

### シナリオ 5: 共有素材保管庫内の内部シンボリックリンク拒否・除外・正規素材保護

1. 共有素材ライブラリに正規エントリ `entry_a` を保存する。
2. 以下のシンボリックリンクを `entries/` 配下に用意する。
   - `entries/alias_internal` → `entries/entry_a`（別正規エントリを指す）
   - `entries/alias_matching_id` → 保管庫内サブディレクトリに置いた `id == "alias_matching_id"` の正規風 `metadata.json` を持つディレクトリ（`entry.id == dir_name` フィルタをすり抜けるケース）
   - `entries/alias_dangling` → 存在しない先を指す壊れたシンボリックリンク
3. 各リンクに対して `get`・`list`・`save`・`delete`・`update`・`resolve_entry_asset_path`・`resolve_entry_thumbnail_path`・`copy_entry_assets_to_dir` を実行する。
4. **期待される結果**:
   - `alias_internal`・`alias_matching_id`・`alias_dangling` のいずれに対しても `get`・`save`・`delete`・`update` が `Err(...)` で拒否される（特に `delete` は `Ok(false)` や `Ok(true)` で黙殺せず明確に `Err` を返す）。
   - `list()` の結果に `alias_internal`・`alias_matching_id`・`alias_dangling` のいずれも一切含まれない（正規の `entry_a` のみ含まれる）。
   - `resolve_entry_asset_path`・`copy_entry_assets_to_dir` はシンボリックリンクされたエントリを `Err` で拒否し、`resolve_entry_thumbnail_path` もシンボリックリンクされたサムネイル／エントリを拒否（または `None` / `Err` で非参照化）する。
   - `save` や `delete` 拒否後も、`entry_a` のディレクトリ・メタデータ・素材ファイル・サムネイル・レシピが一切書き換え／削除されず、`.shitateya-tmp-*` 一時ファイルも残らない。
   - 既存のライブラリ外へのシンボリックリンク拒否（`presets_library_qa_615_scenarios`）も維持される。

## 検証する回帰スイート

- 新規シナリオテスト: `crates/shitateya-core/tests/photo_render_parity_627_scenarios.rs`
- 既存回帰スイート:
  - `photo_compositor_psd_qa_607_scenarios`
  - `psd_export_scenarios`
  - `project_integrity_qa_618_scenarios`
  - `presets_library_qa_615_scenarios`
  - `asset_library_362_scenarios`
- 品質ゲート: `python3 scripts/arch-check.py`, `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`
