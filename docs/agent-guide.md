# Shitateya AI エージェント連携ガイド（MCP / CLI）

**「Shitateya を使って動画／写真を作って」と言われたときに、AI エージェントが迷わず最速でプロジェクトを組み立て・目視検証・書き出しし、そのまま人間の GUI へ引き継ぐための実践ガイド**です。

Shitateya は 1 バイナリでデスクトップ GUI と完全ヘッドレスの **MCP サーバー（`shitateya mcp`）** および **CLI（`shitateya cli ...`）** を提供します。編集結果はすべて非破壊 `.sht` ファイルに保存され、開いている Shitateya GUI へ自動でライブ同期されます。

---

## 1. 事前確認（バイナリと FFmpeg）

MCP や CLI を呼び出す前に、導入済み環境を確認できます。

```bash
shitateya --version
shitateya cli info
```

`shitateya cli info` は JSON で `ffmpeg_available` / `ffprobe_available` / 利用可能コマンド一覧を返します。動画書き出しや実ファイルのプローブには `ffmpeg` / `ffprobe` が利用可能であることを確認してください。

利用可能な全 MCP ツール定義（JSON Schema 付き）は以下で確認できます。

```bash
shitateya cli tools
```

---

## 2. エージェント別の `shitateya mcp` 登録設定

`shitateya mcp` は標準入出力（stdio）上の JSON-RPC 2.0 MCP サーバーとして動作します。GUI ウィンドウやディスプレイサーバーを一切初期化しないため、ローカル端末・SSH・ヘッドレス環境のいずれでも動作します。

### 2.1 Codex（`~/.codex/config.toml`）

TOML 設定へ追記する場合：

```toml
[mcp_servers.shitateya]
command = "shitateya"
args = ["mcp"]
```

CLI コマンドで登録する場合：

```bash
codex mcp add shitateya -- shitateya mcp
```

### 2.2 Antigravity（`agy` — `~/.gemini/antigravity/mcp_config.json`）

```json
{
  "mcpServers": {
    "shitateya": {
      "command": "shitateya",
      "args": ["mcp"]
    }
  }
}
```

### 2.3 Claude Code（`.mcp.json` または `~/.claude.json`）

プロジェクト直下の `.mcp.json`（または `~/.claude.json`）へ追記する場合：

```json
{
  "mcpServers": {
    "shitateya": {
      "command": "shitateya",
      "args": ["mcp"]
    }
  }
}
```

CLI コマンドで登録する場合：

```bash
claude mcp add shitateya -- shitateya mcp
```

---

## 3. AI エージェントの最短立ち上がりフロー

初回接続時に手順や引数名で迷わないよう、Shitateya は **レシピ取得ツール** と **バッチ編集ツール** を MCP に内蔵しています。

1. **`get_editing_recipes` を呼ぶ**（引数 `{}` または `{"category": "timeline"}` 等）
   - 次の 5 つの標準レシピを、そのまま実行可能なステップ配列＋引数サンプル付き JSON で返します：
     1. `photo_composite_and_psd`（Photo 合成＆PSD 非破壊レタッチ）
     2. `vertical_short_video_and_pip`（9:16 ショート動画＆PiP 重ね構成）
     3. `photo_collage_ken_burns`（写真コラージュ＆ケン・バーンズ演出）
     4. `multitrack_audio_ducking_and_variants`（マルチトラック音声ダッキング＆音楽のみ別版書き出し）
     5. `styled_japanese_subtitles`（スタイル付き日本語字幕＆SRT 往復運用）
2. **`batch_edit` を `dry_run: true` で事前検証 → `dry_run: false` で一括実行する**
   - 複数の編集ステップ（最大 64 ステップ）を 1 回の MCP 呼び出しでまとめて検証・逐次実行します。
   - トップレベルに `"project_path"` を指定すれば、各ステップ側の `"project_path"` を省略しても自動引き継ぎされます。
   - 不明ツール・必須引数欠落・enum 値誤りがある場合は **1 ステップも実行せずにエラーを返す**ため、プロジェクトを中途半端に壊しません。
3. **必ずプレビュー画像で目視確認してから本書き出しする**
   - 動画は `render_timeline_frame`（CLI: `shitateya cli render-frame`）で代表時刻の PNG を出し、顔切れ・PiP 位置・字幕の読みやすさを確認します。
   - 静止画は `get_photo_histogram` と `export_image` で階調と構図を確認します。
4. **人間が仕上げたいときは `shitateya <project.sht>` で開く**
   - `.sht` には Photo レイヤー・MediaPool・Timeline 全トラック・キーフレーム・エフェクト・ダッキング・字幕がすべて非破壊で入っています。

---

## 4. 代表ワークフローレシピ集（MCP & CLI）

### 4.1 実践エンドツーエンド：9:16 動画作成 → プローブ → 連結＆重ね → キーフレーム・字幕 → 目視確認 → 別版 MP4 書き出し

#### CLI 版（シェル・スクリプトから決定論的に実行）

```bash
# 1. 9:16 縦型ショート動画の .sht プロジェクト作成
shitateya cli init ./reel.sht --name "Weekend Highlight" --width 1080 --height 1920 --fps 30

# 2. 実素材（動画・写真・BGM・現場声）をプローブして MediaPool へ登録
shitateya cli apply ./reel.sht add_media_assets '{
  "paths": [
    "./assets/scene_01.mp4",
    "./assets/scene_02.mp4",
    "./assets/photo_pip.png",
    "./assets/bgm.wav",
    "./assets/voice.wav"
  ]
}'

# 3. メイン映像を v1 へ衝突なしで直列連結（append）
shitateya cli apply ./reel.sht append_media_clips '{
  "track_id": "v1",
  "placement_mode": "append",
  "source_paths": ["./assets/scene_01.mp4", "./assets/scene_02.mp4"]
}'

# 4. 写真 PiP を上位トラック v2 へ重ね配置（overlay）し、位置・枠線・ズームキーフレームを付与
shitateya cli apply ./reel.sht add_timeline_clip '{
  "track_id": "v2",
  "placement_mode": "overlay",
  "id": "clip_pip",
  "name": "Memory PiP",
  "source_path": "./assets/photo_pip.png",
  "start_ms": 1000,
  "duration_ms": 3500
}'
shitateya cli apply ./reel.sht update_clip_transform '{
  "track_id": "v2",
  "clip_id": "clip_pip",
  "zoom": 0.42,
  "pan_x": 0.25,
  "pan_y": -0.22,
  "opacity": 0.95
}'
shitateya cli apply ./reel.sht upsert_clip_keyframe '{
  "track_id": "v2",
  "clip_id": "clip_pip",
  "id": "kf_pip_zoom_0",
  "property": "zoom",
  "time_ms": 0,
  "value": 0.38,
  "easing": "ease_out"
}'
shitateya cli apply ./reel.sht upsert_clip_keyframe '{
  "track_id": "v2",
  "clip_id": "clip_pip",
  "id": "kf_pip_zoom_1",
  "property": "zoom",
  "time_ms": 3500,
  "value": 0.46,
  "easing": "ease_out"
}'
shitateya cli apply ./reel.sht add_clip_effect '{
  "track_id": "v2",
  "clip_id": "clip_pip",
  "id": "eff_pip_border",
  "kind": "border",
  "intensity": 4.0,
  "color_hex": "#ffffff"
}'

# 5. BGM（a_bgm）と声（a_ambient）を分離配置し、声の区間だけ BGM を -12 dB 自動ダッキング
shitateya cli apply ./reel.sht add_timeline_clip '{
  "track_id": "a_bgm",
  "id": "clip_bgm",
  "name": "Acoustic BGM",
  "source_path": "./assets/bgm.wav",
  "start_ms": 0,
  "duration_ms": 8000
}'
shitateya cli apply ./reel.sht add_timeline_clip '{
  "track_id": "a_ambient",
  "id": "clip_voice",
  "name": "Narration",
  "source_path": "./assets/voice.wav",
  "start_ms": 1500,
  "duration_ms": 3000
}'
shitateya cli apply ./reel.sht upsert_ducking_rule '{
  "id": "duck_bgm_on_voice",
  "trigger_track_id": "a_ambient",
  "target_track_id": "a_bgm",
  "attenuation_db": -12.0,
  "attack_ms": 80,
  "release_ms": 350
}'

# 6. 汎用字幕トラック sub_1 へスタイル付き日本語字幕を追加
shitateya cli apply ./reel.sht upsert_subtitle_cue '{
  "track_id": "sub_1",
  "id": "cue_jp_1",
  "start_ms": 1500,
  "end_ms": 4500,
  "text": "夕暮れの海辺を歩く",
  "style": {
    "font_size": 56,
    "color_hex": "#ffffff",
    "outline_color_hex": "#000000",
    "outline_width": 3.0,
    "background_hex": "#101218",
    "background_opacity": 0.65,
    "position": "bottom",
    "animation": "fade"
  }
}'

# 7. プレビューフレームを PNG 書き出して目視確認（2.5秒地点）
shitateya cli render-frame ./reel.sht 2500 ./preview_2500ms.png --max-width 540

# 8. 同一プロジェクトから full_mix（本編）と music_only（音楽のみ別版）を書き出し
shitateya cli export-video ./reel.sht ./out_full_mix.mp4 --preset full_mix
shitateya cli export-video ./reel.sht ./out_music_only.mp4 --preset music_only --no-subtitles

# 9. SNS 投稿用に、20fps 前後の素材のカクつきを抑え、音の大きさを -14 LUFS・真のピーク -1 dBTP にそろえて書き出し
shitateya cli export-video ./reel.sht ./out_sns.mp4 --frame-rate-mode blend --loudness social
```

#### MCP `batch_edit` 版（1 回のツール呼び出しで一括構築）

まず `"dry_run": true` で全ステップのツール名・必須引数・enum を事前検証し、問題なければ `"dry_run": false` で実行します。

```json
{
  "project_path": "/work/reel.sht",
  "dry_run": false,
  "stop_on_error": true,
  "steps": [
    {
      "label": "9:16 プロジェクト作成",
      "tool": "create_project",
      "arguments": { "name": "Weekend Highlight", "width": 1080, "height": 1920, "fps": 30 }
    },
    {
      "label": "実素材プローブ",
      "tool": "add_media_assets",
      "arguments": { "paths": ["/work/assets/scene_01.mp4", "/work/assets/bgm.wav"] }
    },
    {
      "label": "v1 へ直列連結",
      "tool": "append_media_clips",
      "arguments": {
        "track_id": "v1",
        "placement_mode": "append",
        "source_paths": ["/work/assets/scene_01.mp4"]
      }
    },
    {
      "label": "BGM 配置",
      "tool": "add_timeline_clip",
      "arguments": {
        "track_id": "a_bgm",
        "id": "clip_bgm",
        "name": "BGM",
        "source_path": "/work/assets/bgm.wav",
        "start_ms": 0,
        "duration_ms": 6000
      }
    },
    {
      "label": "日本語字幕配置",
      "tool": "upsert_subtitle_cue",
      "arguments": {
        "track_id": "sub_1",
        "id": "cue_1",
        "start_ms": 500,
        "end_ms": 3500,
        "text": "今日のハイライト！",
        "style": { "font_size": 56, "position": "bottom", "animation": "slide_up" }
      }
    },
    {
      "label": "プレビュー PNG 生成",
      "tool": "render_timeline_frame",
      "arguments": {
        "time_ms": 1500,
        "output_path": "/work/preview_1500ms.png",
        "max_width": 540
      }
    }
  ]
}
```

### 4.2 Photo 合成＆PSD 非破壊レタッチ（CLI 例）

```bash
shitateya cli init ./poster.sht --name "Event Poster" --width 1920 --height 1080
shitateya cli apply ./poster.sht import_psd '{"psd_path": "./assets/template.psd"}'
shitateya cli apply ./poster.sht add_layer '{"name": "Hero Photo", "kind": "image", "source_path": "./assets/hero.png"}'
shitateya cli apply ./poster.sht add_shape_layer '{"name": "Badge", "kind": "rounded_rect", "fill_hex": "#182030", "corner_radius": 16.0}'
shitateya cli apply ./poster.sht add_text_layer '{"name": "Title", "text": "SHITATEYA STUDIO", "font_size": 72.0, "align": "center"}'
shitateya cli apply ./poster.sht apply_adjustment '{"exposure": 0.2, "contrast": 0.12, "shadows": 0.25}'
shitateya cli apply ./poster.sht get_photo_histogram '{}'
shitateya cli export-image ./poster.sht ./poster.png --format png
```

### 4.3 作品一式を別のフォルダ・別の端末へ持ち運ぶ（CLI 例）

`.sht` は、プロジェクトのフォルダの中にある素材を相対的な場所で記録します。素材をまとめてからフォルダごと移せば、移した先でもそのまま開いて書き出せます。

```bash
shitateya cli apply ./作品/sakuhin.sht collect_project_assets      # 素材を ./作品/sakuhin_assets/ へまとめる
mv ./作品 /media/usb/作品                                          # フォルダごと移す
shitateya cli apply /media/usb/作品/sakuhin.sht list_missing_assets # 見つからない素材が 0 件か確かめる
shitateya cli export-video /media/usb/作品/sakuhin.sht ./out.mp4
```

素材フォルダを移してしまった場合は、`list_missing_assets` で欠けた素材と使っている箇所を確かめ、`relink_missing_assets` でつなぎ直します（`inspect` の `missing_assets` にも出ます）。同じ名前が複数ある素材や、記録した大きさと違う素材は自動ではつながず候補として返すので、`replacements` で明示して付け替えます。

```bash
shitateya cli apply ./sakuhin.sht relink_missing_assets '{"search_dir": "/media/usb/素材"}'
shitateya cli apply ./sakuhin.sht relink_missing_assets '{"replacements": [{"from": "/old/stills/photo.png", "to": "/media/usb/素材/stills/photo.png"}]}'
```

---

## 5. MCP ツール一覧（全 47 ツール）

| カテゴリ | ツール名 | 主な用途 |
| :--- | :--- | :--- |
| **エージェント支援・バッチ** | `get_editing_recipes`, `batch_edit` | 5 つの標準レシピ JSON 取得、複数ステップの一括事前検証（`dry_run`）＆逐次実行 |
| **プロジェクト・メディア** | `create_project`, `inspect_project`, `add_media_assets`, `remove_media_asset`, `undo_project`, `redo_project` | `.sht` 作成・検査、実ファイルプローブ（寸法・尺・FPS・波形ピーク）、Undo / Redo |
| **Photo レイヤー・合成** | `add_layer`, `add_text_layer`, `add_shape_layer`, `duplicate_layer`, `remove_layer`, `rename_layer`, `set_layer_locked`, `update_layer`, `import_psd` | 画像・調整・テキスト・ベクターシェイプ追加、複製・改名・ロック・ブレンドモード、PSD 非破壊読込 |
| **Photo 変形・効果・補正** | `set_layer_transform`, `add_layer_effect`, `remove_layer_effect`, `apply_adjustment`, `apply_crop`, `get_photo_histogram` | 自由変形、ブラー／ドロップシャドウ／枠線／角丸マスク、マスター色調補正、クロップ、256 階調 RGB/輝度ヒストグラム |
| **タイムライン・衝突防止配置** | `add_timeline_track`, `set_track_state`, `add_timeline_clip`, `append_media_clips`, `move_timeline_clip`, `trim_timeline_clip`, `split_timeline_clip`, `remove_timeline_clip` | トラック追加・ミュート／ソロ／音量・表示切替、`append`/`overlay`/`exact` 衝突防止配置、移動・トリム・分割・削除 |
| **クリップ演出・キーフレーム** | `update_clip_transform`, `update_clip_adjustment`, `set_clip_transition`, `upsert_clip_keyframe`, `remove_clip_keyframe`, `add_clip_effect`, `remove_clip_effect` | クロップ・ズーム・パン・回転・不透明度、クリップ色調補正、トランジション、汎用キーフレーム補間、スタック可能なエフェクト（`gaussian_blur`, `glow`, `drop_shadow`, `border`, `vignette`, `speed`, `chroma_key`） |
| **マルチトラック音声** | `upsert_ducking_rule`, `set_audio_mix_preset`, `set_clip_audio_mix` | 声トラックに連動した BGM 自動ダッキング、`full_mix` / `music_only` / `voice_only` 非破壊切替、クリップ単位の音量・フェード・消音（`muted: true` は音だけ消し映像は残す。映像トラックの `set_track_state` 消音は映像も消える） |
| **汎用字幕・SRT** | `upsert_subtitle_cue`, `remove_subtitle_cue`, `import_subtitles_srt`, `export_subtitles_srt` | スタイル＆アニメーション付き日本語字幕キュー管理、標準 `.srt` 双方向入出力 |
| **プレビュー・書き出し** | `render_timeline_frame`, `export_image`, `export_psd`, `export_video` | 任意時刻のタイムライン PNG プレビュー、PNG/JPEG/WebP 静止画書き出し、Photoshop 互換マルチレイヤー `.psd` 書き出し、FFmpeg MP4 動画書き出し |
| **素材の持ち運び** | `list_missing_assets`, `collect_project_assets`, `relink_missing_assets` | 見つからない素材と使っている箇所の一覧、素材を `<プロジェクト名>_assets/` へまとめて相対参照で保存、同じ名前で探す／明示指定でのつなぎ直し |

---

## 6. CLI サブコマンド早見表

| コマンド | 説明 |
| :--- | :--- |
| `shitateya [project.sht]` | デスクトップ GUI を起動（`.sht` 指定時はそのまま開いてライブ同期） |
| `shitateya --version` | バージョン出力（導入・スモーク確認） |
| `shitateya mcp` | stdio JSON-RPC 2.0 MCP サーバーを起動 |
| `shitateya cli info` | エンジン機能・`ffmpeg` / `ffprobe` 有無を JSON 出力 |
| `shitateya cli tools` | 利用可能な全 MCP ツール定義を JSON 出力 |
| `shitateya cli init <project.sht> [--name <name>] [--width <w>] [--height <h>] [--fps <fps>]` | 新規 `.sht` プロジェクトを作成 |
| `shitateya cli inspect <project.sht>` | プロジェクトのキャンバス・レイヤー・MediaPool・タイムラインを JSON 出力 |
| `shitateya cli apply <project.sht> <operation> ['{...}' \| -]` | 任意の編集操作を実行して `.sht` へ保存（`-` で標準入力から JSON 読込） |
| `shitateya cli render-frame <project.sht> <time_ms> <output.png> [--max-width <px>]` | 指定時刻の合成フレーム PNG を書き出し |
| `shitateya cli export-image <project.sht> <output> [--format png\|jpeg\|webp]` | Photo 合成結果を静止画書き出し |
| `shitateya cli export-psd <project.sht> <output.psd>` | Photo レイヤー構成を Photoshop 互換マルチレイヤー `.psd` で書き出し |
| `shitateya cli export-video <project.sht> <output.mp4> [--preset full_mix\|music_only\|voice_only] [--width <w>] [--height <h>] [--fps <fps>] [--no-subtitles] [--quality social_high\|balanced\|draft] [--crf <0-51>] [--encoder-preset <x264 preset>] [--video-bitrate <kbps>] [--frame-rate-mode project\|match_source\|blend] [--loudness off\|social] [--loudness-target <LUFS>] [--true-peak <dBTP>]` | タイムライン動画を MP4 書き出し（仕上げの指定は MCP `export_video` の同名項目と同じ） |

---

## 7. トラブルシューティング・実践ヒント

- **9:16 動画に横長素材を置いたとき黒帯が出ないか？**: `v1` ベース映像は書き出し時に自動でカバーフィット（`force_original_aspect_ratio=increase` + 中央クロップ）されるため、黒帯は出ません。顔の位置を微調整したい場合は `update_clip_transform` の `pan_x` / `pan_y` を使います。
- **確認用静止画と書き出しで字幕は同じか？**: 字幕はアプリに組み込んだ描画で 1 通りに画素化され、`render_timeline_frame` の静止画と書き出した MP4 のコマに同じ書体・大きさ・位置・折り返しで入ります（`rsvg-convert` や FFmpeg の `drawtext` には頼りません）。大きさは画面の短い辺 1080px を基準にするため、縦長と横長で同じ見た目になります。焼き込みのみで、文字だけの字幕トラックは MP4 に入れません（必要なら `export_subtitles_srt`）。指定した書体が無い端末では日本語を持つ標準の書体で描き、描けないときはエラーになります。
- **同じトラック上でクリップが重なって壊れないか？**: `append_media_clips` や `add_timeline_clip` で `placement_mode: "append"`（直列連結）または `"overlay"`（空き上位トラックへ自動割り当て）を使えば、重複のないタイムラインを安全に構築できます。
- **書き出しの画質・色・コマ数・音の大きさは？**: 既定は SNS 投稿向けの高画質（x264 `slow`・CRF 17）で、色は常に BT.709・通常レンジ（`tv`）として変換・記録します。急ぎの確認は `quality: "draft"`、投稿先の上限があるときは `video_bitrate_kbps`（映像の平均がこの値を超えない）を使います。20fps 前後の素材は既定（`frame_rate_mode: "project"`）では同じコマを繰り返して作品のフレームレートにするため、`match_source`（素材のフレームレートで書き出す）か `blend`（前後のコマを混ぜる）を選べます。`loudness: "social"` か `loudness_target_lufs` / `true_peak_dbtp` を付けると、完成ミックスを 1 回測ってから 2 回目でそろえ、書き出したファイルを測り直した値と目標に届いたかを結果の `encoding.loudness` に返します（真のピーク優先）。指定はその回の書き出しだけに効き、`.sht` には残りません。
- **既定の書き出しが遅い・ファイルが大きい**: 既定の `social_high` は画質を優先するため、以前の固定設定（`veryfast`・CRF 20）より CPU 時間が数倍かかり、ファイルも大きくなります（粒状感の強い素材では 20 秒で 100MB を超えることもあります）。何度も確かめる途中は `quality: "draft"` を使い、投稿先にファイルの大きさの上限があるときは `video_bitrate_kbps` で映像の平均を抑えてください。`loudness` を付けると、書き出しの前に音を測るための処理が 1 回増えます。
- **書き出し先に `.<名前>.shitateya-partial-…` という隠しファイルがある**: 書き出しは出力先と同じフォルダの一時ファイルへ行い、完成したときだけ置き換えます。書き出し中にアプリを強制終了したときだけ、この一時ファイルが残ります。不要なら削除してかまいません（出力先の元のファイルは変わっていません）。
- **GUI で開きながら MCP / CLI で編集できるか？**: `.sht` ファイルは原子的書き込み＋更新検知に対応しているため、エージェントが `shitateya mcp` / `shitateya cli` で保存した内容は開いている GUI へ自動で反映されます。
