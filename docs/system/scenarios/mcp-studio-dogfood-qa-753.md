# 実運用 AI エージェント向け 3 作品通し制作（138 MCP ツール）利用者シナリオ（Issue #753）

## 目的と利用者

- **利用者**: 画面を開かずに Shitateya のヘッドレス入口（`shitateya mcp` の JSON-RPC 2.0 および `shitateya cli`）だけで作品を組み上げる外部 AI エージェント、ならびにその `.sht` 作品ファイル・書き出し動画・連番画像・PSD を受け取る映像制作者・写真加工担当者。
- **背景と困りごと**:
  - 個別機能単位の受け入れテストは存在するが、複数のスタジオ機能（タイムライン・合成・キーヤー・追尾・手ぶれ補正・高度な色調補正・音声処理・強調字幕・2.5D 奥行きカメラ・モーショングラフィックス・3D 配置・作画セルタイムシート・縦長リフレーム・多層写真レタッチ）を 1 本の作品制作として組み合わせ、保存・別プロセス再読込・Undo/Redo・最終書き出しまで通しで検証するシナリオが不足している。
  - そのため、単体では成功するツール同士を組み合わせた際に起こる無反応、設定の欠落、取り消し不整合、確認フレーム（`render_timeline_frame`）と最終書き出し（`export_video` / `export_image` / `export_psd`）の食い違いを見逃す恐れがある。
- **達成したい状態**:
  - 3 本の代表的な作品制作を、すべて実ユーザーの個人ファイルに触れない合成素材（一時ディレクトリ内で FFmpeg または Rust 画像生成で作成）と正規の `shitateya mcp` / `shitateya cli` 呼び出しだけで完走する。
  - すべての視覚・音声操作で「成功応答が返った」だけでなく、実画素変化・音声エネルギー・解像度・長さ・確認フレームと書き出し動画の一致・`.sht` 再読込後の一致・取り消し／やり直し後の復元を定量的に実証する。
  - 通し検証の過程で実在の不具合が見つかった場合は、既存の進行中 PR と競合しない範囲で修正し、同じシナリオの回帰検証で解消を証明する。

## 共通制約・到達範囲の明記

- テスト実行時の FFmpeg 呼び出しには `-fps_mode passthrough` を用い、`-vsync` は一切使用しない（Ubuntu CI FFmpeg 6 / macOS Homebrew FFmpeg 9.1 の双方で通すため）。
- 合成素材・作品ファイル・書き出し成果物はすべてテストごとに独立した一時ディレクトリへ置き、終了時に破棄する。
- **実行入口**: 本検証は実 `shitateya mcp` サブプロセス（stdio JSON-RPC 2.0）による別プロセス再読込・永続化検証と、同一バイナリの `McpSession` / `shitateya cli` を併用する。CI 上での総実行時間が過大にならないよう、合成素材の解像度・尺は軽量に抑える（例: 作品 1 は 640×360・2.0 秒前後、作品 2 は 16:9 入力から 1080×1920 へ変換・1.0 秒前後、作品 3 は 320×240 等）。
- **作画セルタイムシート（`cel_timesheet`）の到達範囲**: 現行エンジンでは `render_timeline_frame` / `export_video` に未接続である。したがって作品 2 では `get_cel_timesheet`（`include_xdts: true`・`evaluate_frame`）による XDTS v5 往復と、ドメイン合成関数 `composite_cel_timesheet_frame_rgba` の実画素一致で検証する。
- **手ぶれ補正・追尾**: 合成動画に意図的な平行移動・揺れを含め、解析結果（サンプル数・移動量）が空／ゼロの偽陽性になっていないことと、手動補正の上書きが保持・反映されることを確かめる。
- **音声**: 作品 1 の書き出し MP4 は `ffprobe` で映像ストリーム・音声ストリーム双方の存在、解像度、尺（許容誤差内）を確かめ、さらに FFmpeg `astats` / `volumedetect` または PCM デコードで無音でない（非ゼロの音声エネルギーがある）ことを確かめる。
- **対象外**: 進行中の他 PR が編集している領域（複合クリップ／トリムパス／プレビューキャッシュのドメイン本体、FFmpeg エクスポーター・フレームレンダラ・トリムパスレンダラの本体、3D ドメイン本体、アセットリンク本体、フロントエンド `src/*`）には変更を加えない。これらの領域に起因する不具合が万一見つかった場合は、本 PR では再現・根拠の記録と別 Issue 化に留める。

---

## 利用者シナリオ

### シナリオ 1: 16:9 広告・音楽映像スポット通し制作（キーヤー + 追尾 + 手ぶれ解析 + LUT/高度色調 + 音声処理 + カラオケ字幕）

1. **準備**:
   - 一時ディレクトリに 16:9（例: 640×360, 24fps, 2.0 秒）の合成動画（グリーンバック背景＋移動する赤系被写体＋意図的な位置揺れを含む背景／または背景映像＋前景グリーンスクリーン動画）と背景画像、音声（440Hz サイン波等の非無音 WAV）を生成する。
   - `create_project` で `.sht` を作成し、`add_media_assets` で素材を取り込む。
2. **一括トランザクション組み立て**:
   - `execute_idempotent_transaction` で映像トラック・前景トラック・音声トラック・字幕トラックへのクリップ配置と基本編集を 1 つのトランザクションとして実行する（`idempotency_key` 指定）。
   - 同じ `idempotency_key` で再実行したときに重複作成されない（`deduplicated: true`）ことと、`list_edit_transactions` に記録が残ることを確認する。
3. **クロマキー・被写体追尾・手ぶれ解析**:
   - 基準状態の `render_timeline_frame` を取得する。
   - `set_clip_keyer` で前景グリーンスクリーンクリップにクロマキーを適用し、緑領域が抜けて背面が見える画素変化を確認する。
   - `analyze_clip_motion_track` を実行して実フレームから追尾キーフレームが生成されることを確認し、`set_clip_motion_tracking` で追尾アタッチメントと手動オフセット上書き（`manual_override`）を設定する。
   - `analyze_clip_stabilization` を実行して手ぶれ解析サンプルと補正設定が保存されることを確認する。
4. **カスタム LUT + 高度な色調補正**:
   - `upsert_custom_lut` で色調を明確に変化させる自作 `.cube` LUT を登録する。
   - `set_clip_advanced_color` で `film_look`（有効・モノクロまたは暖色／ビネット等）、`power_window`（楕円＋露出差分）、`lut`（登録した自作 LUT）を適用し、`get_clip_advanced_color` で `lut_exists: true` と全設定の反映を確認する。
   - 適用前後の `render_timeline_frame` を比較し、キーヤー・高度色調のそれぞれで独立に定量的な画素変化（平均絶対差・変化画素数）が出ることを確認する。
5. **音声仕上げとカラオケ強調字幕**:
   - `set_track_voice_cleanup` で音声トラックの雑音除去・ハム除去（例: `50hz_east_jp`）を有効化する。
   - `upsert_ducking_rule` で音声トラック間のダッキングルールを追加する。
   - `upsert_subtitle_cue` で複数単語からなる日本語／英語混在の字幕キューを追加し、`set_subtitle_karaoke`（`karaoke_mode: "word"`, `active_pill_color`, `passed_color`, `active_scale`）を設定する。
   - 字幕表示時刻の前半・後半で `render_timeline_frame` を取得し、字幕描画およびカラオケ進行による実画素変化を確認する。
6. **書き出しとプレビュー一致検証**:
   - `export_video` で最終 MP4 を書き出す。
   - `ffprobe` で映像ストリーム（H.264 等、640×360、尺がタイムライン長と許容誤差 ±0.25s 以内）と音声ストリームの存在を検証する。
   - FFmpeg（`-fps_mode passthrough`）で PCM 音声エネルギーを計測し、無音（RMS/ピーク 0 または `-inf dB`）でないことを検証する。
   - FFmpeg（`-fps_mode passthrough`）で字幕表示時刻の 1 コマを PNG 抽出し、同時刻の `render_timeline_frame` PNG と比較して平均画素差が許容しきい値以内に収まることを検証する。
7. **別プロセス `.sht` 再読込とトランザクション取り消し**:
   - 独立した `shitateya mcp` サブプロセスを起動して `inspect_project` / `get_clip_keyer_tracking_state` / `get_clip_advanced_color` / `list_edit_transactions` を呼び出し、キーヤー・追尾（手動上書き含む）・手ぶれ補正・高度色調・LUT 参照・音声雑音除去・ダッキング・カラオケ字幕が欠落せず残っていることを検証する。
   - `undo_edit_transaction` でステップ 2 のトランザクションを取り消し、`list_edit_transactions` およびタイムライン状態でロールバックが反映され、関連設定が孤立・破損せず整合していることを確認する。

---

### シナリオ 2: 16:9 → 9:16 縦長リール変換 + MoGraph + 2.5D + 3D + 作画タイムシート

1. **準備**:
   - 16:9（例: 1280×720 または 1920×1080 タイムライン）の作品を作成し、左右・上下で色がはっきり異なる 16:9 合成シーン画像／動画と前景 PNG、3D 素材（最小限の有効 glTF/GLB または既存 3D テストと同等の合成 3D 定義）、複数色のセル PNG を用意する。
2. **2.5D・親子連動・トリムパス・粒子・3D クリップ**:
   - `set_depth_camera` と `set_clip_depth_plane` で 2.5D カメラと奥行面を設定する。
   - `set_clip_parent_anchor` で子クリップを親クリップへ親子連動させる。
   - `upsert_trim_path` で線描きトリムパスを追加し、進行度による描画変化を確認する。
   - `upsert_particle_layer` で雨または紙吹雪の粒子レイヤーを追加する。
   - `add_3d_timeline_clip` で 3D クリップを配置し、`update_3d_clip_motion` でモーション（位置／回転等）を更新する。
   - `get_compositing_state` および `get_mograph_state` で全設定が意図通り記録されていることを確認する。
3. **作画セルタイムシート（東映 XDTS v5 往復）**:
   - `set_cel_timesheet` で `fps: 24, total_frames: 12`、背景・セルレイヤー、露出区間、空白区間（`cell_key: null`）、止め指定（`hold: true`）を設定する。
   - `get_cel_timesheet`（`include_xdts: true, evaluate_frame: 0`）で XDTS v5 テキスト（`exchangeDigitalTimeSheet Save Data` ヘッダと `SYMBOL_NULL_CELL`）を取得し、`clear: true` 後に同じ `xdts_text` を再取り込みして、設定構造と `composite_cel_timesheet_frame_rgba` の出力画素が一致することを確認する。
4. **9:16 `blur_fill` 自動リフレーム（下見 → 適用 → 冪等再適用）**:
   - まず `apply_aspect_reframe`（`preset: "9:16", reframe_mode: "blur_fill", subtitle_safe_reflow: true, dry_run: true`）で下見を行い、計画解像度 `1080×1920` とぼかし背景追加予定が返る一方、`.sht` ファイルのバイト列・現在解像度・Undo 状態が変化しないことを確認する。
   - 続けて `dry_run: false` で本適用し、タイムライン解像度が `1080×1920` になり、ぼかし背景トラック（`__reframe_blur_bg`）がミュート状態で追加され、字幕が安全マージン内へ折り返されることを確認する。
   - 同じ条件で再適用したとき、`changed: false` かつ `__reframe_blur_bg` が消失・二重化せず、`.sht` バイト列が不変であることを確認する。
5. **1080×1920 実描画・書き出し・連番 PNG・事前検査・素材収集・再読込**:
   - `render_timeline_frame` を `1080×1920` で描画し、出力 PNG の寸法が `1080×1920` であり、上下のぼかし余白領域が純黒ではなく背景由来の非黒色（かつ中央前景領域とも区別できる）で描画されていることを確認する。
   - `export_video` で MP4 を書き出し、`ffprobe` で `1080×1920` と尺を検証し、FFmpeg（`-fps_mode passthrough`）で抽出した 1 コマが `render_timeline_frame` と一致することを確認する。
   - `export_timeline_png_sequence` で連番 PNG を書き出し、出力枚数・ファイル連番・画像寸法と非空描画を検証する。
   - `preflight_project` がエラー 0（`ok: true`）で通過し、`collect_project_assets` が別ディレクトリへ欠落なく素材を収集して `.sht` が開けることを検証する。
   - 独立した `shitateya mcp` サブプロセスで `.sht` を再読込し、2.5D・親子連動・トリムパス・粒子・3D クリップとモーション・タイムシート・`1080×1920` リフレームが保持されていることを確認する。

---

### シナリオ 3: Photoshop 相当の多層ポスター制作・レタッチ・PSD 往復

1. **準備**:
   - 一時ディレクトリに合成背景写真 PNG（グラデーションや色ブロックを含む 320×240 等）を用意し、`create_project` で写真プロジェクトを作成する。
2. **多層構成の組み立て**:
   - `add_layer` で背景・調整用レイヤーを追加する。
   - `add_text_layer` でポスター見出しテキストレイヤーを追加する。
   - `add_shape_layer` でアクセント図形レイヤーを追加する。
   - `set_layer_transform` で位置・拡大縮小・回転を適用する。
   - 各追加・変形ステップ後に `export_image`（PNG）または `sample_photo_pixel` で基準状態から実際に画素が変化することを確認する。
3. **マスク反転・レイヤー効果・トーンカーブ・カラーホイール・選択範囲ブラシ**:
   - `set_layer_mask_options` でマスクの有効／無効切り替えと反転（`invert: true` / `false`）を適用し、反転前後で出力画像の画素が変わることを検証する。
   - `add_layer_effect` でドロップシャドウまたはカラーオーバーレイ等のレイヤー効果を追加し、画素変化を検証する。
   - `set_tone_curve` で非線形なカーブ（ミッドトーン持ち上げ等）を適用し、`get_photo_histogram` の輝度分布および出力画素が変わることを検証する。
   - `set_color_wheels` で暖色／寒色などのシフトを適用し、出力画素および `sample_photo_pixel` の RGB が変化することを検証する。
   - `set_selection` で矩形等の選択範囲を設定したうえで `append_layer_brush_stroke` で選択範囲の内外をまたぐストロークを描き、選択範囲内は着色されて選択範囲外は保護されることを `sample_photo_pixel` と画像差分で検証する。
4. **マルチフォーマット書き出しと PSD 往復**:
   - `export_image` で PNG / JPEG / WebP の 3 形式すべてに書き出し、各ファイルが正常な画像としてデコード可能・寸法一致・非空であることを検証する。
   - `export_psd` で多層 `.psd` を書き出し、新しいプロジェクトへ `import_psd` で再取り込みする。取り込み後のキャンバス寸法とレイヤー数・レイヤー名構成が維持され、再書き出しした PNG に主要視覚要素が残っていることを検証する。
5. **Undo/Redo と再読込整合性**:
   - `undo_project` を複数回実行して直近の編集（ブラシ／カラーホイール／トーンカーブ等）が実際に元へ戻り、画素差分も巻き戻されることを確認し、`redo_project` で再び復元されることを確認する。
   - 独立した `shitateya mcp` サブプロセスで `.sht` を再読込し、全レイヤー・マスク設定・効果・トーンカーブ・カラーホイール・ブラシストロークが欠落せず残っていることを確認する。

---

## 「目的を果たせていなくても成功に見える」を防ぐ検証要点

- `isError: false` やファイル存在だけを見て成功扱いしない。すべての視覚操作でベースラインとの画素差分（平均絶対差・変化画素数・領域別平均 RGB）を検証する。
- `export_video` の MP4 はファイルサイズ > 0 だけで済ませず、`ffprobe` で映像・音声ストリーム構成・解像度・尺を確認し、さらに抽出した実フレームと `render_timeline_frame` PNG の画素一致、および音声エネルギーの非ゼロ性を検証する。
- `apply_aspect_reframe`（`9:16 blur_fill`）では出力寸法 `1080×1920` だけでなく、上下余白が純黒でない（実際にぼかし背景が描画されている）ことと、再適用後に `__reframe_blur_bg` が消えたり二重化したりしていないことを確認する。
- `.sht` の再読込検証は同一 `ShitateyaApp` のメモリキャッシュを使わず、必ず別プロセスの `shitateya mcp`（stdio JSON-RPC 2.0）で新規読み込みして永続化の漏れを検出する。
- マスク反転・選択範囲クリッピング・トーンカーブ・カラーホイールは、単なる設定値エコーバックではなく、選択範囲内／外の個別画素とヒストグラム変化、および PSD 再取り込み後の寸法・レイヤー構成まで確認する。
- Undo/Redo（`undo_edit_transaction` / `undo_project` / `redo_project`）はフラグ反転だけでなく、実状態・実画素の復元まで確認する。
