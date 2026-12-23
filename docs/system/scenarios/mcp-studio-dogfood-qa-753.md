# 実運用 AI エージェント向け 3 作品通し制作（138 MCP ツール）利用者シナリオ（Issue #753）

## 目的と利用者

- **利用者**: 画面を開かずに Shitateya のヘッドレス入口（`shitateya mcp` の JSON-RPC 2.0 および `shitateya cli`）だけで作品を組み上げる外部 AI エージェント、ならびにその `.sht` 作品ファイル・書き出し動画・連番画像・PSD を受け取る映像制作者・写真加工担当者。
- **背景と困りごと**:
  - 個別機能単位の受け入れテストは存在するが、複数のスタジオ機能（タイムライン・合成・キーヤー・追尾・手ぶれ補正・高度な色調補正・音声処理・強調字幕・2.5D 奥行きカメラ・モーショングラフィックス・3D 配置・作画セルタイムシート・縦長リフレーム・多層写真レタッチ）を 1 本の作品制作として組み合わせ、保存・別プロセス再読込・Undo/Redo・最終書き出しまで通しで検証するシナリオが不足している。
  - そのため、単体では成功するツール同士を組み合わせた際に起こる無反応、設定の欠落、取り消し不整合、確認フレーム（`render_timeline_frame`）と最終書き出し（`export_video` / `export_image` / `export_psd`）の食い違いを見逃す恐れがある。
- **達成したい状態**:
  - 3 本の代表的な作品制作を、すべて実ユーザーの個人ファイルに触れない合成素材（一時ディレクトリ内で FFmpeg または Rust 画像生成で作成）と正規の `shitateya mcp` / `shitateya cli` 呼び出しだけで完走する。
  - すべての視覚・音声操作で「成功応答が返った」だけでなく、実画素変化・音声帯域および区間エネルギー変化・解像度・長さ・複数時刻での確認フレームと書き出し動画の一致・`.sht` 再読込後の一致・取り消し／やり直し後の復元を定量的に実証する。
  - 通し検証の過程で実在の不具合が見つかった場合は、既存の進行中 PR と競合しない範囲で修正し、同じシナリオの回帰検証で解消を証明する。

## 共通制約・到達範囲の明記

- テスト実行時の FFmpeg 呼び出しには `-fps_mode passthrough` を用い、`-vsync` は一切使用しない（Ubuntu CI FFmpeg 6 / macOS Homebrew FFmpeg 9.1 の双方で通すため）。
- 合成素材・作品ファイル・書き出し成果物はすべてテストごとに独立した一時ディレクトリへ置き、終了時に破棄する。
- **実行入口**: 本検証は実 `shitateya mcp` サブプロセス（stdio JSON-RPC 2.0）による別プロセス再読込・永続化検証と、同一バイナリの `McpSession` / `shitateya cli` を併用する。CI 上での総実行時間が過大にならないよう、合成素材の解像度・尺は軽量に抑える（例: 作品 1 は 640×360・2.0 秒前後、作品 2 は 16:9 入力から 1080×1920 へ変換・1.0 秒前後、作品 3 は 320×240 等）。
- **作画セルタイムシート（`cel_timesheet`）の到達範囲**: 現行エンジンでは `render_timeline_frame` / `export_video` に未接続である。したがって作品 2 では `get_cel_timesheet`（`include_xdts: true`・`evaluate_frame`）による XDTS v5 往復と、ドメイン合成関数 `composite_cel_timesheet_frame_rgba` の実画素一致で検証する。
- **PSD v1 往復の到達範囲**: 現行 PSD 書き出し／再取り込みでは、マスターの `tone_curve` および `color_wheels`（`compose_document_tone_curve` 経由で合成）は `flattened_rgba8`（統合プレビュー）のみに適用され、個別 `psd_layers` には焼き込まれない。また再取り込み時は個別レイヤーが `LayerKind::Image` として復元される。したがって PSD 往復では、①保持すべき仕様（キャンバス寸法・レイヤー枚数・順序・名前・不透明度・描画モード・非表示フラグ極性・各層ラスタ画素）を厳密検証し、②仕様境界として落ちる要素（マスター `tone_curve`/`color_wheels`、再編集可能な文字・図形・効果メタデータ）を明記して誤判定を防ぐ。
- **Unix 限定 FIFO 合成の注記**: トリムパス・粒子レイヤー・2.5D 奥行き合成の動画書き出しストリーム連携は現行実装では `cfg!(unix)` 限定（macOS / Ubuntu CI は対応）。
- **対象外**: 進行中の他 PR が編集している領域（複合クリップ／トリムパス／プレビューキャッシュのドメイン本体、FFmpeg エクスポーター・フレームレンダラ・トリムパスレンダラの本体、3D ドメイン本体、アセットリンク本体、フロントエンド `src/*`）には変更を加えない。これらの領域に起因する不具合が万一見つかった場合は、本 PR では再現・根拠の記録と別 Issue 化に留める。

---

## 利用者シナリオ

### シナリオ 1: 16:9 広告・音楽映像スポット通し制作（キーヤー + 追尾 + 手ぶれ解析 + LUT/高度色調 + 音声処理 + カラオケ字幕）

1. **準備**:
   - 一時ディレクトリに 16:9（640×360, 24fps, 2.0 秒）の合成動画を生成する:
     - 背景動画: 位置揺れ（フレームごとに平行移動する特徴的パターン）を含み、手ぶれ解析・補正の効果が明確に観測できる映像。
     - 前景動画: グリーンスクリーン背景（`#00b140` 等）＋横方向に明確に移動する赤系被写体。
     - 追尾アタッチメント用オーバーレイ PNG（鮮やかなマゼンタ枠／マーカー等）。
   - **2 トラック音声素材（WAV）**を生成する:
     - 音声トラック A（BGM／雑音床）: **50Hz ハム波**＋定常の中域トーン（例: 440Hz）。
     - 音声トラック B（トリガー音声）: 特定区間（例: 0.6s〜1.4s）だけ鳴る 1kHz トーン（前後区間は無音）。
   - `create_project` で `.sht` を作成し、`add_media_assets` で素材を取り込む。
2. **一括冪等トランザクション組み立て（対応操作のみに限定）**:
   - `execute_idempotent_transaction`（`idempotency_key` 指定）で、`EditTransactionStep` が対応する既存トラック上のクリップ配置・基本編集（背景・前景・音声 A・音声 B）を 1 つのトランザクションとして実行する。※字幕トラック／キュー追加は `EditTransactionStep` 対象外のため Step 5 へ分離する。
   - 同じ `idempotency_key` で再実行したときに重複作成されない（`deduplicated: true`）ことと、`list_edit_transactions` に記録が残ることを確認する。
3. **クロマキー・被写体追尾・手ぶれ解析（保存だけでなく実描画効果を確認）**:
   - 基準状態の `render_timeline_frame` を取得する。
   - `set_clip_keyer` で前景グリーンスクリーンクリップにクロマキーを適用し、緑領域が抜けて背面が見える画素変化を確認する。
   - `analyze_clip_motion_track` を実行して実フレームから非空・非ゼロの追尾キーフレームが生成されることを確認し、`set_clip_motion_tracking` で追尾アタッチメント（`sticker_image` 等）と `manual_override` を設定する。追尾アタッチメント有無・`manual_override` 変更前後・2 つの異なる時刻のそれぞれで、`render_timeline_frame` の描画位置（重心／画素差分）が実際に変化することを確認する。
   - `analyze_clip_stabilization` を実行して手ぶれ解析サンプルと補正設定が保存されることを確認し、揺れピーク時刻で**手ぶれ補正 OFF vs ON** の `render_timeline_frame` を比較して明確な画素差分（位置補正効果）が出ることを確認する。
4. **カスタム LUT + 高度な色調補正**:
   - `upsert_custom_lut` で色調を明確に変化させる自作 `.cube` LUT を登録する。
   - `set_clip_advanced_color` で `film_look`（有効・モノクロまたは暖色／ビネット等）、`power_window`（楕円＋露出差分）、`lut`（登録した自作 LUT）を適用し、`get_clip_advanced_color` で `lut_exists: true` と全設定の反映を確認する。
   - 適用前後の `render_timeline_frame` を比較し、キーヤー・高度色調のそれぞれで独立に定量的な画素変化（平均絶対差・変化画素数）が出ることを確認する。
5. **音声仕上げ（雑音除去＋ダッキング）とカラオケ強調字幕**:
   - 比較用のベースライン MP4（音声雑音除去 OFF・ダッキングなし）を 1 回書き出す（またはダッキング・整音の前後で書き出して比較する）。
   - `set_track_voice_cleanup` で音声トラック A に雑音除去・ハム除去（`hum_removal_mode: "50hz_east_jp"`）を有効化する。
   - `upsert_ducking_rule` で音声トラック B をトリガーに音声トラック A を下げるダッキングルールを追加する。
   - `upsert_subtitle_cue` で複数単語からなる日本語／英語混在の字幕キューを追加し、`set_subtitle_karaoke`（`karaoke_mode: "word"`, `active_pill_color`, `passed_color`, `active_scale`）を設定する。
   - 字幕表示時刻の前半・後半で `render_timeline_frame` を取得し、字幕描画およびカラオケ進行による実画素変化を確認する。
6. **書き出しとプレビュー一致・実音声帯域／ダッキング効果検証**:
   - `export_video` で最終 MP4 を書き出す。
   - `ffprobe` で映像ストリーム（640×360、尺がタイムライン長と許容誤差 ±0.25s 以内）と音声ストリームの存在を検証する。
   - FFmpeg（`-fps_mode passthrough`）で最終 MP4 とベースライン MP4 の PCM 音声をデコードし、①非無音であること、②雑音除去 OFF vs ON で **50Hz ハム帯域エネルギーが明確に減衰していること**（離散フーリエ成分または Goertzel 法等で計測）、③ダッキング発動区間（0.6s〜1.4s）と非発動区間（およびベースライン同時区間）で **440Hz 帯域の BGM 振幅が明確に低下していること**を定量検証する。
   - FFmpeg（`-fps_mode passthrough`）で **2〜3 つの代表時刻**（例: 字幕前半・字幕後半・手ぶれピーク／追尾移動時刻）のフレームを PNG 抽出し、それぞれ同時刻の `render_timeline_frame` PNG と比較して平均画素差が許容しきい値以内に収まることを検証する（追尾・手ぶれ補正・カラオケ進行の停止や FPS ずれも検出する）。
7. **別プロセス `.sht` 再読込とトランザクション取り消し契約の検証**:
   - 独立した `shitateya mcp` サブプロセスを起動して `inspect_project` / `get_clip_keyer_tracking_state` / `get_clip_advanced_color` / `list_edit_transactions` を呼び出し、キーヤー・追尾（手動上書き含む）・手ぶれ補正・高度色調・LUT 参照・音声雑音除去・ダッキング・カラオケ字幕が欠落せず残っていることを検証する。
   - トランザクション取り消しの契約を 3 段階で検証する:
     - (a) Step 3・4 の後続クリップ編集が残った状態で Step 2 トランザクションを `undo_edit_transaction(force: false)` すると、競合（ハッシュ不一致）として**安全に拒否されること**。
     - (b) `undo_edit_transaction(force: true)`（および別途クリーンな小トランザクションの `force: false` 取り消し）により、`target_ids` 対象のクリップ配置・`clip_scene_settings` 等が確実にロールバックされること。
     - (c) `restore_targets_into` の対象外である作品／トラック／字幕設定（`custom_luts`・`ducking_rules`・`track_voice_cleanup`・`subtitle_cues`）が残存しても参照破損せず、`preflight_project`（`ok: true`）および別プロセス再読込が正常に通ること。

---

### シナリオ 2: 16:9 → 9:16 縦長リール変換 + MoGraph + 2.5D + 3D + 作画タイムシート

1. **準備**:
   - 16:9（1280×720 または 1920×1080 タイムライン）の作品を作成し、以下を用意する:
     - 左右・上下で色がはっきり異なる 16:9 合成シーン画像／動画（ぼかし埋め領域が純黒にならないよう鮮やかな配色）。
     - 前景 PNG（親子連動の親・子テスト用、および奥行面配置用）。
     - 3D 素材（有効な合成 GLB/glTF または既存 3D テストと同等の最小モデル）。
     - 複数色のセル PNG（作画タイムシート検証用）。
     - **横幅を超過する長文日本語字幕キュー**（`upsert_subtitle_cue` で追加し、`subtitle_safe_reflow: true` による実際の折り返し変化を非空で検証する）。
2. **2.5D・親子連動・トリムパス・粒子・3D クリップ（全演出で実画素変化を必須化）**:
   - `set_depth_camera` と `set_clip_depth_plane` で 2.5D カメラと奥行面を設定し、適用前後またはフォーカス変更前後で `render_timeline_frame` の実画素が変化することを確認する。
   - `set_clip_parent_anchor` で子クリップを親クリップへ親子連動させ、親クリップを移動したときに子クリップの描画位置も追従して `render_timeline_frame` の画素が変化することを確認する。
   - `upsert_trim_path` で線描きトリムパスを追加し、進行度が異なる 2 時刻で `render_timeline_frame` の画素が変化することを確認する。
   - `upsert_particle_layer` で雨または紙吹雪の粒子レイヤーを追加し、異なる 2 時刻（または適用前後）で `render_timeline_frame` の画素が変化することを確認する。
   - `add_3d_timeline_clip` で 3D クリップを配置し、`update_3d_clip_motion` でモーション（位置／回転等）を更新して、配置前後およびモーション前後の 2 時刻で `render_timeline_frame` の画素が変化することを確認する。
   - `get_compositing_state` および `get_mograph_state` で全設定が意図通り記録されていることもあわせて確認する。
3. **作画セルタイムシート（東映 XDTS v5 往復）**:
   - `set_cel_timesheet` で `fps: 24, total_frames: 12`、背景・セルレイヤー、露出区間、空白区間（`cell_key: null`）、止め指定（`hold: true`）を設定する。
   - `get_cel_timesheet`（`include_xdts: true, evaluate_frame: 0`）で XDTS v5 テキスト（`exchangeDigitalTimeSheet Save Data` ヘッダと `SYMBOL_NULL_CELL`）を取得し、`clear: true` 後に同じ `xdts_text` を再取り込みして、設定構造と `composite_cel_timesheet_frame_rgba` の出力画素が一致することを確認する。
4. **9:16 `blur_fill` 自動リフレーム（下見 → 適用 → 冪等再適用）**:
   - まず `apply_aspect_reframe`（`preset: "9:16", reframe_mode: "blur_fill", subtitle_safe_reflow: true, dry_run: true`）で下見を行い、計画解像度 `1080×1920`・ぼかし背景追加予定・**長文字幕の折り返し予定テキスト**が返る一方、`.sht` ファイルのバイト列・現在解像度・Undo 状態が変化しないことを確認する。
   - 続けて `dry_run: false` で本適用し、タイムライン解像度が `1080×1920` になり、ぼかし背景トラック（`__reframe_blur_bg`）がミュート状態で追加され、Step 1 の長文字幕が実際に安全マージン内へ折り返される（改行が増え元テキストと一致しない）ことを確認する。
   - 同じ条件で再適用したとき、`changed: false` かつ `__reframe_blur_bg` が消失・二重化せず、`.sht` バイト列が不変であることを確認する。
5. **1080×1920 実描画・書き出し・連番 PNG 一致・事前検査・素材収集・再読込**:
   - `render_timeline_frame` を `1080×1920` で描画し、出力 PNG の寸法が `1080×1920` であり、上下のぼかし余白領域が純黒ではなく背景由来の非黒色（かつ中央前景領域とも区別できる）で描画されていることを確認する。
   - `export_video` で MP4 を書き出し、`ffprobe` で `1080×1920` と尺を検証し、FFmpeg（`-fps_mode passthrough`）で **2〜3 つの代表時刻**のコマを抽出して同時刻の `render_timeline_frame` と画素一致することを確認する。
   - `export_timeline_png_sequence` で連番 PNG を書き出し、出力枚数・ファイル連番・画像寸法（`1080×1920`）に加え、**代表 2 コマ以上が同時刻の `render_timeline_frame` PNG と画素一致する**ことを検証する。
   - `preflight_project` がエラー 0（`ok: true`）で通過し、`collect_project_assets` が別ディレクトリへ欠落なく素材を収集して `.sht` が開けることを検証する。
   - 独立した `shitateya mcp` サブプロセスで `.sht` を再読込し、2.5D・親子連動・トリムパス・粒子・3D クリップとモーション・タイムシート・`1080×1920` リフレームが保持されていることを確認する。

---

### シナリオ 3: Photoshop 相当の多層ポスター制作・レタッチ・PSD 往復

1. **準備**:
   - 一時ディレクトリに合成背景写真 PNG（グラデーションや色ブロックを含む 320×240 等）を用意し、`create_project` で写真プロジェクトを作成する。
2. **多層構成の組み立て（非表示レイヤー 1 枚を含む）**:
   - `add_layer` で通常レイヤーおよび PSD 往復確認用の**非表示レイヤー（`visible: false`）**を追加する。
   - `add_text_layer` でポスター見出しテキストレイヤーを追加する。
   - `add_shape_layer` でアクセント図形レイヤーを追加する。
   - `set_layer_transform` で位置・拡大縮小・回転を適用する。
   - 各追加・変形ステップ後に `export_image`（PNG）または `sample_photo_pixel` で基準状態から実際に画素が変化することを確認する。
3. **部分マスク作成と 3 状態反転・レイヤー効果・トーンカーブ・カラーホイール・選択範囲ブラシ**:
   - まず対象レイヤーに `append_layer_brush_stroke`（`mode: "mask_hide"`）等で**部分マスクを作成**してから、`set_layer_mask_options` で ①通常（有効・非反転）、②マスク無効（`mask_disabled: true`）、③マスク反転（`mask_disabled: false, mask_inverted: true`）の **3 状態すべて**を切り替え、マスク内・マスク外の個別画素が期待通りに反転・復元することを検証する（マスク未作成で `mask_inverted` が無反応になる状態を避ける）。
   - `add_layer_effect` でドロップシャドウまたはカラーオーバーレイ等のレイヤー効果を追加し、画素変化を検証する。
   - `set_tone_curve` で非線形なカーブ（ミッドトーン持ち上げ等）を適用し、`get_photo_histogram` の輝度分布および出力画素が変わることを検証する。
   - `set_color_wheels` で暖色／寒色などのシフトを適用し（`compose_document_tone_curve` 経由で合成描画される）、出力画素および `sample_photo_pixel` の RGB が変化することを検証する。
   - `set_selection` で矩形等の選択範囲を設定したうえで `append_layer_brush_stroke` で選択範囲の内外をまたぐストロークを描き、選択範囲内は着色されて選択範囲外は保護されることを `sample_photo_pixel` と画像差分で検証する。
4. **マルチフォーマット書き出しと PSD 往復（仕様境界を明示検証）**:
   - `export_image` で PNG / JPEG / WebP の 3 形式すべてに書き出し、各ファイルが正常な画像としてデコード可能・寸法一致・非空であることを検証する。
   - `export_psd` で多層 `.psd` を書き出し、新しいプロジェクトへ `import_psd` で再取り込みする。
   - **保持されるべき項目を厳密検証**: キャンバス寸法、レイヤー枚数、レイヤー順序、レイヤー名、不透明度、描画モード、非表示レイヤーの `visible: false` 極性、および再取り込み後の出力画素（マスター `tone_curve`/`color_wheels` を除外した基準構成の PNG との比較）が一致することを確認する。
   - **仕様境界の明記**: 現行 PSD v1 ではマスター `tone_curve`/`color_wheels` が個別レイヤーに焼かれないこと、および文字／図形／効果の再編集メタデータが `LayerKind::Image` へラスタ化されることは既存仕様であり、シナリオ上でも混同せず区別して記録する。
5. **Undo/Redo（実画素復帰＋別プロセス再読込）**:
   - `undo_project` を段階的に実行し、各編集ステップ（ブラシ／カラーホイール／トーンカーブ等）が実際に元へ戻り、出力 PNG 画素が直前スナップショットと一致することを検証し、Undo 後の状態を別プロセスの `shitateya mcp` で再読込しても巻き戻りが保持されていることを確認する。
   - さらに `redo_project` で再び復元され、画素が元へ戻ることを確認する。

---

## 「目的を果たせていなくても成功に見える」を防ぐ検証要点

- `isError: false` やファイル存在だけを見て成功扱いしない。すべての視覚操作でベースラインとの画素差分（平均絶対差・変化画素数・領域別平均 RGB）を検証する。
- `export_video` の MP4 はファイルサイズ > 0 だけで済ませず、`ffprobe` で映像・音声ストリーム構成・解像度・尺を確認し、さらに **複数時刻（2〜3 コマ）**の抽出フレームと `render_timeline_frame` PNG の画素一致を検証する。
- 音声検証は単一トーンの「非無音」で済ませず、**2 トラック音声（50Hz ハム＋定常音と区間トリガー音）**で雑音除去の 50Hz 減衰とダッキング発動区間の BGM 低下を実 PCM 計測で実証する。
- `undo_edit_transaction` は `force: false` での後続編集競合拒否、対象範囲の確実なロールバック、対象外設定の無破損残存を明確に分けて検証する。
- `apply_aspect_reframe`（`9:16 blur_fill`）では出力寸法 `1080×1920` だけでなく、上下余白が純黒でないこと、長文字幕が実際に折り返されたこと、再適用後に `__reframe_blur_bg` が消えたり二重化したりしていないこと、および連番 PNG も `render_timeline_frame` と複数コマ一致することを確認する。
- `.sht` の再読込検証は同一 `ShitateyaApp` のメモリキャッシュを使わず、必ず別プロセスの `shitateya mcp`（stdio JSON-RPC 2.0）で新規読み込みして永続化の漏れを検出する。
- マスク反転は部分マスク作成後の 3 状態（有効／無効／反転）、選択範囲ブラシは内外画素、PSD 往復は非表示極性・レイヤー構成・ラスタ画素と仕様境界、Undo/Redo は各段階の実画素復帰まで確認する。
