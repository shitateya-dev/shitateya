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
# 全 150 カタログ操作を一覧・検索（MCP コンテキスト消費ゼロ）
shitateya cli list-ops
shitateya cli list-ops --category keying_tracking
shitateya cli list-ops --query "背景透過" --json

# 1 操作の詳細スキーマ・必須キー・受理キーを確認（camelCase の inputSchema）
shitateya cli describe-op set_clip_keyer
shitateya cli describe-op set_clip_keyer --json

# 旧来の全件ダンプ（後方互換・snake_case の input_schema）
shitateya cli tools
```

---

## 2. エージェント別の `shitateya mcp` 登録設定

`shitateya mcp` は標準入出力（stdio）上の JSON-RPC 2.0 MCP サーバーとして動作します。GUI ウィンドウやディスプレイサーバーを一切初期化しないため、ローカル端末・SSH・ヘッドレス環境のいずれでも動作します。

### 段階的発見（Progressive Discovery）— 既定 `compact` モード（10 ツール）

コンテキストウィンドウの圧迫やツール数上限（例: 128 ツール）を避けるため、既定の `shitateya mcp` は `tools/list` に **常駐 10 ツールのみ（12,000 バイト以下）** を公開します。

- **発見・実行用メタツール 3 件**: `search_tools`（14 カテゴリ・日英キーワード検索）／ `describe_tool`（1〜10 件の厳密 `inputSchema` と `accepted_keys` 取得）／ `call_tool`（全 150 カタログ操作を同一検証・Undo/Redo・`.sht` 保存で実行。メタツールの再帰呼び出しは拒否）
- **高頻度コア 7 件**: `create_project`, `inspect_project`, `batch_edit`, `render_timeline_frame`, `export_video`, `export_image`, `get_editing_recipes`
- **後方互換**: `compact` モードのままでも、全 150 カタログツールを `tools/call` で直接呼び出せば従来どおり動作します（`batch_edit` も常に全 150 カタログを検証対象とします）。

起動オプションで公開範囲を切り替えられます（環境変数 `SHITATEYA_MCP_TOOL_EXPOSURE=compact|full` はフォールバックで、CLI 引数が優先されます）:

```bash
shitateya mcp                              # 既定: compact（10 ツール）
shitateya mcp --tool-exposure full         # 全 150 カタログ + メタ 3 件 = 153 ツール
shitateya mcp --toolset core,color         # メタ 3 件 + 指定分野（core / video / 14 カテゴリ）
```

> **注意**: `--tool-exposure full` と `--toolset` の同時指定は矛盾として終了コード `2` で拒否されます。シェル操作が可能なエージェントは、`shitateya cli list-ops` / `shitateya cli describe-op` を使うと MCP トークンを一切使わずに仕様を調べられます。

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
   - 複数の編集ステップ（最大 64 ステップ）を 1 回の MCP 呼び出しでまとめて検証・原子的実行します。
   - トップレベルに `"project_path"` を指定すれば、各ステップ側の `"project_path"` を省略しても自動引き継ぎされます。
   - `stop_on_error: true`（既定）では、実行途中のステップが失敗すると対象 `.sht` ファイルとメモリ状態をバッチ実行前のスナップショットへ自動ロールバックし（`rolled_back: true`）、プロジェクトを中途半端に壊しません。
   - 長手順の連続編集では `"response_mode": "compact"` を指定すると、各手順の重複した作品全体 JSON を省き要点サマリーだけを返すためコンテキスト消費を抑えられます。
3. **書き出し前に `preflight_project` とプレビュー画像で点検・目視確認する**
   - `preflight_project` で素材欠損・切り出し尺超過・重なり合う字幕・無音トラック／全消音・非表示／画面外クリップを一括点検し、`ok: true` を確認してから書き出します。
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
shitateya cli apply ./poster.sht add_shape_layer '{"name": "Badge", "kind": "rounded_rect", "fill_hex": "#182030", "corner_radius": 16.0, "width_px": 600, "height_px": 200, "x": 150, "y": 100}'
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

### 4.4 動画の音だけを消す手順と、映像ごと隠す手順の違い

動画クリップの現場音だけを消したいのに、誤って映像トラックを消音して映像まで真っ暗にしてしまうミスを防ぐため、目的別に使う道具を明確に使い分けます。

| やりたいこと | 使う道具と主な引数 | 映像への影響 | 音への影響 |
| :--- | :--- | :--- | :--- |
| **動画クリップ 1 本の音だけを消す**（映像はそのまま見せる） | `set_clip_audio_mix` に `clip_id` と `muted: true`（配置時なら `add_timeline_clip` の `muted: true`） | **残る**（プレビュー・モニター・書き出しすべてに映る） | **消える**（J/L カットや `detached` の分離音声も含めて消音） |
| **分離した音声だけ個別に止める** | `set_audio_split_edit` に `clip_id` と `muted: true` | **残る** | その分離音声だけ消える |
| **音声トラック全体の音だけを消す**（例: BGM や声トラック） | `set_track_state` に音声トラック（`a_bgm`, `a_ambient`, `a_sfx` 等）と `muted: true` | **影響なし** | その音声トラック全体が消える |
| **映像トラックごと隠す**（そのトラックの映像も音もまとめて止める） | `set_track_state` に映像トラック（`v1`, `v2` 等）と `visible: false` または `muted: true` | **消える**（トラック上の映像が描かれなくなる） | **消える** |
| **特定の 1 クリップだけ映像を隠す**（同じトラックの他クリップは残す） | `update_clip_transform` に `opacity: 0`（不要なら `remove_timeline_clip` で削除） | **そのクリップだけ見えなくなる** | `opacity: 0` だけでは音は残るため、音も消すなら `set_clip_audio_mix` で `muted: true` を併用 |

#### 例 1：最初の動画（`clip_scene_01`）の映像は残したまま、音だけを消す

```bash
# 音だけを消す（既存の音量・フェード設定は省略すればそのまま保たれる）
shitateya cli apply ./reel.sht set_clip_audio_mix '{
  "clip_id": "clip_scene_01",
  "muted": true
}'

# 消音を解除して音を戻す（既存の音量・フェード設定はそのまま）
shitateya cli apply ./reel.sht set_clip_audio_mix '{
  "clip_id": "clip_scene_01",
  "muted": false
}'
```

#### 例 2：上位の映像トラック（`v2`）を映像ごと隠す／特定クリップだけ映像を隠す

```bash
# トラック v2 の映像ごと非表示にする（映像トラックへの muted: true も同様に映像が消える）
shitateya cli apply ./reel.sht set_track_state '{
  "track_id": "v2",
  "visible": false
}'

# トラックは生かしたまま、単一クリップだけ映像を隠す
shitateya cli apply ./reel.sht update_clip_transform '{
  "track_id": "v2",
  "clip_id": "clip_pip",
  "opacity": 0.0
}'
```

> **注意**：映像トラック（`v1` / `v2` 等）に対して `set_track_state` で `muted: true` を指定すると、音声だけでなく **そのトラック上の映像も描かれなくなります**。「この動画の音だけ消したい」という依頼では、必ずクリップ単位の `set_clip_audio_mix`（`muted: true`）を使ってください。

### 4.5 動画クリップの現場音・ミックス切替（`full_mix` / `voice_only` / `music_only`）と旧作品からの変更点

映像トラック（`v1` / `v2` 等）へ動画クリップを置くだけで、動画に含まれる声や現場の音は **J/L カット（`set_audio_split_edit`）を付けなくても** 確認再生と書き出しの両方へ自動で含まれます。音声ストリームを持たない無音の画面録画や生成動画はエラーにせず自動で無音扱いとしてスキップします。

- クリップ単位の操作（トリム `source_in_ms` / `duration_ms`、再生速度 `speed` / `speed_ramp`、音量 `audio_gain_db`、フェード `fade_in_ms` / `fade_out_ms`、音だけ消音 `muted: true`）およびトラック単位の操作（`volume_db` / `muted` / `solo` / `visible`）がそのまま動画内の音にも効きます。
- 同じクリップへ `set_audio_split_edit`（J/L カット・分離音声）を設定した場合は、その設定が既定の現場音に置き換わるため、音が二重に鳴ることはありません。

ミックス切替（`set_audio_mix_preset` / `export_video` の `mix_preset`）で動画内の音がどちらに含まれるかは次のとおりです。

| ミックス切替（`mix_preset`） | BGM（`a_bgm`） | 声・環境音（`a_ambient`） | 効果音（`a_sfx`） | **動画クリップの現場音**（＋J/L 分離音） |
| :--- | :---: | :---: | :---: | :---: |
| **`full_mix`**（本編・既定） | 含める | 含める | 含める | **含める** |
| **`voice_only`**（声・現場音のみ） | 除く | 含める | 除く | **含める** |
| **`music_only`**（BGM のみ別版） | 含める | 除く | 除く | **除く** |

> **以前に作成した作品（`.sht`）を開いて書き出す際の注意点**：以前の版では、映像トラック上の動画クリップに `set_audio_split_edit` を付けていない場合、動画内の音は無音扱いとなっていました。本変更以降は、既存の `.sht` を開いて確認再生・書き出しすると、音声ストリームを含む動画クリップの現場音が自動でミックスへ入ります。以前と同じ無音仕上げを維持したいクリップには `set_clip_audio_mix` で `muted: true` を設定してください（BGM だけの別版を出す場合は `mix_preset: "music_only"` でも動画の音をまとめて除けます）。

---

## 5. MCP ツール一覧（全 150 ツール）

`default_mcp_tools()`（および `shitateya cli tools` / `--tool-exposure full`）に含まれる全 150 カタログツールの一覧です。既定の `shitateya mcp`（`compact`）では、発見メタツール 3 件（`search_tools` / `describe_tool` / `call_tool`）＋コア 7 件の計 10 ツールのみを `tools/list` に公開し、残りは `search_tools` → `describe_tool` → `call_tool`（または直接 `tools/call`）で利用できます。この一覧と実装の同期は CI（`scripts/arch-check.py` および `src/scenarios/mcp-docs-sync.test.ts`）で自動検証されます。

| カテゴリ | ツール名 | 主な用途 |
| :--- | :--- | :--- |
| **エージェント支援・バッチ・事前点検** | `get_editing_recipes`, `batch_edit`, `preflight_project`, `execute_idempotent_transaction`, `list_edit_transactions`, `undo_edit_transaction` | 5 つの標準レシピ JSON 取得、複数ステップの一括事前検証（`dry_run`）＆原子的実行（途中失敗時の自動ロールバック・`response_mode: "compact"` 対応）、やり直し重複防止・同名場面誤編集防止・競合検出・一括取り消し付き自動編集トランザクション、書き出し前の総合不備点検（素材欠損・トリム超過・重複字幕・無音・不可視クリップ） |
| **プロジェクト・履歴・メディアプール** | `create_project`, `inspect_project`, `add_media_assets`, `remove_media_asset`, `undo_project`, `redo_project` | `.sht` 作成・検査（欠損素材一覧含む）、実ファイルプローブ（寸法・尺・FPS・波形ピーク）と登録／削除、Undo / Redo |
| **素材の持ち運び・再リンク** | `list_missing_assets`, `collect_project_assets`, `bundle_projects`, `extract_bundle_project`, `relink_missing_assets` | 見つからない素材と使用箇所の一覧、単作品の素材収集、複数案の共有素材重複排除一式納品（再配布不可原本保護・無劣化削減レポート・原子的保存）、一式からの単体取り出し、同名探索／明示指定での再リンク |
| **Photo レイヤー・合成** | `add_layer`, `add_text_layer`, `add_shape_layer`, `update_text_layer`, `update_shape_layer`, `duplicate_layer`, `remove_layer`, `rename_layer`, `set_layer_locked`, `update_layer`, `import_psd` | 画像・調整・単色塗りつぶし（`fill_hex` 必須）・テキスト（`text` 必須）・ベクターシェイプ追加（`width_px`/`height_px`・左上座標 `x`/`y` 指定対応）、既存テキスト／図形の非破壊そのまま編集（寸法・位置・変形・効果を維持）、複製・削除・改名・ロック・ブレンドモード／可視／不透明度変更、PSD 非破壊読込 |
| **Photo 変形・効果・色補正・レタッチ** | `set_layer_transform`, `add_layer_effect`, `remove_layer_effect`, `apply_adjustment`, `apply_crop`, `set_tone_curve`, `set_color_wheels`, `set_selection`, `clear_selection`, `append_layer_brush_stroke`, `clear_layer_brush_strokes`, `get_photo_histogram`, `sample_photo_pixel`, `content_aware_fill_image`, `shitateya_restore_photo`, `photo_alpha_matting` | 自由変形、ブラー／ドロップシャドウ／枠線／角丸マスク、マスター色調補正、クロップ、RGB／チャネル別トーンカーブ、3 ウェイカラーホイール（Lift/Gamma/Gain）、矩形／楕円選択範囲、非破壊ブラシ／マスク描画、256 階調ヒストグラム、任意座標のスポイト色取得、除外マスク／矩形対応コンテンツに応じた塗りつぶし・不要物除去（原子的 PNG 出力）、純 Rust NLM 輝度・色差ノイズ除去／かすみ除去／明瞭度／輪郭強調（6 プリセット・PNG/JPEG/WebP/AVIF・原子的出力）、純 Rust カラーガイド付きアルファマッティング＆前景境界色かぶり除去（PNG/JPEG/WebP/AVIF 入力＋トライマップ・透過 RGBA8 PNG＆任意 L8 マット 2 ファイル原子的出力） |
| **タイムライン・トラック・クリップ配置** | `add_timeline_track`, `set_track_state`, `add_timeline_clip`, `append_media_clips`, `move_timeline_clip`, `trim_timeline_clip`, `split_timeline_clip`, `remove_timeline_clip`, `set_clip_fit_mode`, `export_timeline_interchange`, `import_timeline_interchange` | トラック追加・状態切替（ミュート／ソロ／表示／音量／既定フィット方式）、`append`/`overlay`/`exact` 衝突防止配置、移動・トリム・分割・削除、クリップ単位のフレーム収まり指定（`cover`/`contain`/`auto`）、CMX 3600 EDL・FCPXML 1.11 往復書き出し＆読み込み |
| **クリップ演出・トランジション・速度・調整クリップ** | `update_clip_transform`, `update_clip_adjustment`, `set_clip_blend_mode`, `set_clip_transition`, `set_styled_transition`, `remove_styled_transition`, `upsert_clip_keyframe`, `update_clip_keyframe`, `remove_clip_keyframe`, `add_clip_effect`, `remove_clip_effect`, `set_clip_speed_ramp`, `remove_clip_speed_ramp`, `upsert_adjustment_clip`, `remove_adjustment_clip` | クロップ・ズーム・パン・回転・不透明度、クリップ色調補正、重ね合成モード（`normal`/`screen`/`add`/`multiply`/`overlay`/`darken`/`lighten`）、標準／11 種スタイル付きトランジション、汎用キーフレーム補間（`cubic_bezier` 加減速・その場更新対応）、スタック可能なエフェクト（`gaussian_blur`, `glow`, `drop_shadow`, `border`, `vignette`, `speed`, `chroma_key`）、可変速度ランプ、カット跨ぎ調整クリップ |
| **マーカー・ビート検出** | `add_timeline_marker`, `remove_timeline_marker`, `snap_to_nearest_marker`, `detect_audio_beats_to_markers` | 手動／ビート／セクションマーカーの追加・削除、最寄りマーカーへのスナップ時刻取得、音声の BPM 推定とビートマーカー自動配置 |
| **マルチトラック音声・ダッキング・J/L カット** | `set_track_audio_mix`, `set_clip_audio_mix`, `set_audio_split_edit`, `remove_audio_split_edit`, `upsert_ducking_rule`, `set_audio_mix_preset`, `export_audio_stems`, `restore_voice_audio`, `audio_pitch_time_stretch` | トラック単位のゲイン／ステレオパン、クリップ単位の音量・フェード・音だけ消音（`muted: true` は映像を残す。詳細は 4.4 節）・音量オートメーションキーフレーム（`volume_keyframes`）・3バンド EQ（`eq`）・コンプレッサー＆リミッター（`compressor`）・雑音低減（`noise_reduction`）・ステレオ残響リバーブ（`reverb`：`room`/`hall`/`plate`/`ambient`）・ステレオ／ピンポンエコー（`echo`）・時間変化する定電力パンオートメーション（`pan_keyframes`）・尺維持ピッチシフト（`pitch_semitones`：`-12..+12` 半音）・等電力クロスフェード（`crossfade_in_ms` / `crossfade_out_ms` / `crossfade_ms`）、J/L カット・分離音声配置、声連動の BGM 自動ダッキング、`full_mix` / `music_only` / `voice_only` 非破壊切替、`.sht` からの役割別 16/24-bit WAV ステム一括書き出し＋納品チェックシート（JSON/MD/CSV）生成、純 Rust スペクトルノイズ除去・50/60Hz 電源ハム除去・デプロッシブ・ディエッサー音声修復（1〜8ch・16/24-bit PCM／32-bit float・原子的 WAV 出力）、純 Rust 音程独立タイムストレッチ＆速度維持ピッチシフト（モノラル／ステレオ・WSOLA／位相ボコーダ／自動選択・原子的 WAV 出力） |
| **汎用字幕・SRT** | `upsert_subtitle_cue`, `remove_subtitle_cue`, `import_subtitles_srt`, `export_subtitles_srt` | スタイル＆アニメーション付き日本語字幕キュー管理、標準 `.srt` 双方向入出力 |
| **プリセット・独自マクロ** | `list_presets`, `apply_preset_to_clip`, `tune_preset`, `save_custom_macro`, `duplicate_preset`, `delete_preset`, `export_preset_json`, `import_preset_json` | 組み込み／独自プリセット検索、クリップへの 1 ステップ一括適用、パラメータ微調整、独自マクロ保存・複製・削除、ポータブル JSON 入出力 |
| **汎用シーン構成プリセット・既定字幕** | `list_scene_composition_presets`, `save_scene_composition_preset`, `capture_timeline_range_as_scene_preset`, `apply_scene_composition_preset`, `apply_subtitle_default_preset` | 任意 N スロット（画像・動画・3D 混在）の配置・重なり順・時間差ベジェ軌道・映画フィルム枠／シネマ黒帯／分割線オーバーレイ・全体色調・字幕既定をまとめたシーン構成プリセットの一覧／自由作成／既存タイムライン区間からの逆変換保存／素材差し替え一発展開、および字幕トラック既定スタイルの設定と既存キュー一括反映 |
| **3D モデル合成・モーション** | `add_3d_layer`, `add_3d_timeline_clip`, `update_3d_clip_motion` | `.glb`/`.obj` 3D モデルを Photo の非破壊レイヤーとして配置（回転・拡大縮小・位置・カメラ・照明・質感指定、PNG/JPEG/WebP/PSD 書き出し対応）、タイムライン上への透過 3D オーバーレイ配置とキーフレーム回転・カメラワーク設定、既存 3D クリップの回転・正面停止・照明のその場更新（確認再生・MP4 書き出し一致） |
| **共有素材ライブラリー** | `save_to_asset_library`, `search_asset_library`, `get_asset_library_recipe`, `import_from_asset_library` | 作品を横断して再利用できる共有素材ライブラリーへ 3D モデル（`.glb`/`.gltf`/`.obj`/`.stl`・付随 `.mtl`/テクスチャ同梱）・画像・動画・音声を自動サムネイル・造形スペック・制作レシピ（生成スクリプト／AI プロンプト／品質メモ／タグ）付きで保管、横断検索、完全なレシピカード取得、別作品への 1 ステップ取り込みと使用プロジェクト記録 |
| **設定資料・外部連携** | `get_bible_context`, `propose_bible_change`, `list_bible_proposals`, `decide_bible_proposal`, `preview_bible_external_send` | 作品・話・場面・カットで有効な設定・採用版・例外・意図的除外の同一取得（別作品・未公開情報の自動除外）、差分プレビュー・重複防止・競合検出付きの変更提案キュー、明示的な採用・却下・取り消し・競合再確認、既定オフ・対象選択式の外部送信プレビュー |
| **奥行き演出・型抜き合成・粒子演出** | `get_compositing_state`, `set_depth_camera`, `set_clip_depth_plane`, `set_clip_track_matte`, `upsert_particle_layer`, `remove_particle_layer` | 2.5D 奥行きカメラ＆被写界深度・キーフレームとクリップ別奥行き面（`#496`）、アルファ／輝度トラックマット型抜き（`#497`）、決定論的な雨／紙吹雪パーティクル演出と途中区間密度上書き（`#499`）の設定・部分更新・一覧確認・解除 |
| **親子連動・描き進む線・連番画像** | `get_mograph_state`, `set_clip_parent_anchor`, `upsert_trim_path`, `remove_trim_path`, `import_image_sequence`, `update_image_sequence`, `export_timeline_png_sequence` | クリップの支点・親子連動と姿勢維持の連動解除（`#486`）、曲線・破線・先端追従印付きの描き進む線（`#485`）、透過連番 PNG の自然順読込・欠番処理・単一コマ差替・透過連番書き出し（`#489`） |
| **複合クリップ・マスク切替・独自 LUT・声の整音** | `create_compound_clip`, `place_compound_clip_reference`, `update_compound_nested_clip`, `manage_compound_clip`, `set_layer_mask_options`, `upsert_custom_lut`, `delete_custom_lut`, `set_track_voice_cleanup` | 1 階層複合クリップの作成・共有配置・内部編集・使用箇所確認・独立化・展開（`#477`）、Photo レイヤーマスクの有効／無効・反転（`#627`・ロック拒否・冪等）、カスタム `.cube` 3D/1D LUT 登録・適用・削除、音声／映像トラックおよび `master` 向け声の整音（プリセット・個別調整・解除） |
| **背景透過・被写体追尾・手動補正・手ぶれ補正** | `get_clip_keyer_tracking_state`, `set_clip_keyer`, `set_clip_motion_tracking`, `analyze_clip_motion_track`, `analyze_clip_stabilization` | クロマ／ルマキーヤー（`#445`・漏れ色低減・境界調整・反転・厳密 `#RRGGBB` 検証）、被写体追尾・追尾モザイク・ピン追従・部分手動補正（`#450`, `#487`・自動サンプル維持）、実フレーム解析による自動追尾＆手ぶれ補正曲線生成・状態確認・個別／一括解除（冪等） |
| **高度色調補正・作画タイムシート・強調字幕・複数画角変換** | `get_clip_advanced_color`, `set_clip_advanced_color`, `shitateya_color_transfer_lut`, `get_cel_timesheet`, `set_cel_timesheet`, `set_subtitle_karaoke`, `apply_aspect_reframe` | 6 要素の高度色調補正（フィルムルック・ノードグラフ・HSL クオリファイア・色カーブ・パワーウィンドウ・LUT 参照・厳密検証＆冪等）、純 Rust CIELAB 最適輸送カラーマッチ転写＆`.cube` 3D LUT 自動蒸留・四面体補間適用（PNG/JPEG/WebP/AVIF・前後 ΔE 実測・2 ファイル原子的出力）、作画セルタイムシート（東映 XDTS v5 互換入出力・`SYMBOL_NULL_CELL`/`NULL` 空白・コマステップ評価）、強調字幕／カラオケスイープ（個別キュー／作品既定・厳密 `#rrggbb` 正規化）、複数画角自動リフレーム（`16:9`/`9:16`/`1:1`/`4:5`/`custom`・`dry_run` 下見・複合保護・ぼかし背景二重生成防止） |
| **プレビュー・書き出し** | `render_timeline_frame`, `export_image`, `compare_image_export_candidates`, `export_psd`, `export_video` | 任意時刻のタイムライン PNG プレビュー、PNG/JPEG/WebP/AVIF 静止画書き出し（品質・速度指定）、複数形式・品質候補の容量・PSNR・SSIM・透過保持・推奨比較、Photoshop 互換マルチレイヤー `.psd` 書き出し、FFmpeg MP4 動画書き出し |

---

## 6. CLI サブコマンド早見表

| コマンド | 説明 |
| :--- | :--- |
| `shitateya [project.sht]` | デスクトップ GUI を起動（`.sht` 指定時はそのまま開いてライブ同期） |
| `shitateya --version` | バージョン出力（導入・スモーク確認） |
| `shitateya mcp [--tool-exposure compact\|full] [--toolset <csv>]` | stdio JSON-RPC 2.0 MCP サーバーを起動（既定 `compact`: 10 ツール／`full`: 153 ツール／`--toolset`: メタ 3 件＋指定分野） |
| `shitateya cli info` | エンジン機能・`ffmpeg` / `ffprobe` 有無を JSON 出力 |
| `shitateya cli list-ops [--category <c>] [--query <q>] [--json]` | 全 150 カタログ操作を日英キーワード・カテゴリで一覧／検索（0 MCP トークン） |
| `shitateya cli describe-op <name> [--json]` | 1 操作の完全な `inputSchema`（camelCase）・`accepted_keys`・必須キー・補足を出力 |
| `shitateya cli tools` | 利用可能な全 MCP ツール定義を JSON 出力（後方互換・`input_schema` snake_case） |
| `shitateya cli init <project.sht> [--name <name>] [--width <w>] [--height <h>] [--fps <fps>]` | 新規 `.sht` プロジェクトを作成 |
| `shitateya cli inspect <project.sht>` | プロジェクトのキャンバス・レイヤー・MediaPool・タイムラインを JSON 出力 |
| `shitateya cli apply <project.sht> <operation> ['{...}' \| -]` | 任意の編集操作を実行して `.sht` へ保存（`-` で標準入力から JSON 読込） |
| `shitateya cli render-frame <project.sht> <time_ms> <output.png> [--max-width <px>]` | 指定時刻の合成フレーム PNG を書き出し |
| `shitateya cli export-image <project.sht> <output> [--format png\|jpeg\|webp\|avif] [--quality <1-100>] [--speed <1-10>]` | Photo 合成結果を静止画書き出し（WebP は可逆、AVIF は品質・速度対応、拡張子 `.avif` 自動推論） |
| `shitateya cli compare-export-candidates <project.sht> [--max-bytes <N>] [--crop <x,y,w,h>] [--require-alpha <true\|false>] [--out-dir <dir>] [--no-preview-base64] [--json]` | 複数形式・品質候補（PNG/WebP 可逆/JPEG/AVIF）の容量・PSNR・局所 SSIM・透過喪失警告・推奨候補を一括比較 |
| `shitateya [cli] export-audio-stems --project <project.sht> --output-dir <dir> [--preset broadcast\|program\|web\|me_international] [--stems <csv>] [--bit-depth 16\|24] [--sample-rate <hz>] [--solo-policy ignore\|respect] [--ducking-mode post\|pre] [--target-lufs <db>] [--ceiling-dbtp <db>] [--no-normalize] [--no-limiter] [--role-override <track_id=role>] [--json]` | `.sht` 作品から役割別 16/24-bit ステレオ WAV ステム一式と納品チェックシート（JSON/MD/CSV）を一括書き出し（`.sht` 非変更） |
| `shitateya [cli] restore-voice --input <in.wav> --output <out.wav> [--bit-depth pcm16\|pcm24\|float32\|16\|24\|32] [--noise-start <sec> --noise-end <sec>] [--no-denoise] [--hum-removal --hum-hz 50\|60] [--de-plosive] [--de-esser] [--overwrite] [--json]` | 純 Rust 音声修復エンジンでノイズ・電源ハム・吹かれ音・歯擦音を除去し、元チャンネル数・ビット深度を保って原子的 WAV 出力 |
| `shitateya [cli] pitch-time-stretch --input <in.wav> --output <out.wav> [--mode auto\|speech_wsola\|wsola\|music_phase_vocoder\|phase_vocoder_locked] [--time-ratio <0.25..4.0>] [--pitch-semitones <-24..24>] [--fft-size 1024\|2048\|4096] [--no-preserve-transients] [--transient-sensitivity <0.5..5.0>] [--dry-wet-mix <0..1>] [--limiter-ceiling-linear <0<v<=1>] [--bit-depth pcm16\|pcm24\|float32\|16\|24\|32] [--overwrite] [--json]` | 純 Rust 伸縮・ピッチ変更エンジンで音程保持の尺伸縮／速度保持のキー変更を適用し、定量レポート付きで原子的 WAV 出力 |
| `shitateya [cli] content-aware-fill --input <in.png> --output <out.png> [--fill-mask <mask.png>] [--exclusion-mask <ex.png>] [--fill-rect x,y,w,h]... [--exclude-rect x,y,w,h]... [--patch-radius <2-15>] [--search-radius <8-256>] [--color-adaptation <0-1>] [--feather <0-8>] [--seed <u64>] [--max-iterations <n>] [--overwrite] [--json]` | 純 Rust 補完エンジンで赤マスク除去・緑除外マスク隔離を適用して原子的 PNG 出力（同一／既存ファイル無断上書き拒否） |
| `shitateya [cli] photo-restore --input <in.img> --output <out.img> [--preset night_iso\|portrait_skin\|haze_backlight\|arch_sharp\|product_macro\|film_clean] [--luma-denoise <0..1>] [--chroma-denoise <0..1>] [--dehaze <0..1>] [--clarity <-1..1>] [--sharpen-amount <0..2>] [--strength <0..1>] [--format png\|jpeg\|webp\|avif] [--quality <1..100>] [--speed <1..10>] [--overwrite] [--json]` | 純 Rust NLM 輝度・色差ノイズ除去・かすみ除去・明瞭度・輪郭強調を 6 プリセットまたは手動指定で適用し、前後実測指標付きで原子的出力 |
| `shitateya [cli] alpha-matting --input <in.img> --trimap <trimap.img> --output <out.png> [--output-matte <matte.png>] [--radius <1..32>] [--epsilon <1e-8..1.0>] [--iterations <1..8>] [--edge-shift <-1.0..1.0>] [--feather-radius <0..16>] [--contrast-boost <0.0..1.0>] [--decontaminate-strength <0.0..1.0>] [--overwrite] [--json]` | 純 Rust カラーガイド付きアルファマッティング＆前景境界色かぶり除去を適用し、透過 RGBA8 PNG・任意のグレースケール L8 マット PNG をスピル実測指標付きで 2 ファイル原子的出力 |
| `shitateya [cli] color-transfer --source <in.img> (--reference <ref.img> \| --apply-cube <in.cube>) --output <out.img> [--method optimal_transport\|reinhard_diagonal] [--strength <0..1>] [--preserve-luminance] [--max-gain <1..16>] [--covariance-eps <1e-12..100>] [--lut-grid-size <2..65>] [--output-cube <out.cube>] [--lut-title <title>] [--format png\|jpeg\|webp\|avif] [--quality <1..100>] [--speed <1..10>] [--overwrite] [--json]` | 純 Rust CIELAB 最適輸送カラーマッチ転写＆`.cube` 3D LUT 自動蒸留書き出し（または既存 `.cube` の四面体補間適用）を前後 ΔE 実測指標付きで原子的出力 |
| `shitateya cli export-psd <project.sht> <output.psd>` | Photo レイヤー構成を Photoshop 互換マルチレイヤー `.psd` で書き出し |
| `shitateya cli export-video <project.sht> <output.mp4> [--preset full_mix\|music_only\|voice_only] [--width <w>] [--height <h>] [--fps <fps>] [--no-subtitles] [--quality social_high\|balanced\|draft\|master] [--crf <0-51>] [--encoder-preset <x264 preset>] [--video-bitrate <kbps>] [--frame-rate-mode project\|match_source\|blend] [--loudness off\|social] [--loudness-target <LUFS>] [--true-peak <dBTP>]` | タイムライン動画を MP4 書き出し（仕上げの指定は MCP `export_video` の同名項目と同じ） |
| `shitateya cli bundle-projects --output <dir> --projects <a.sht> [...] [--exclude-non-redistributable <path> ...]` | 複数案を内容一致の共有素材フォルダ付き一式へまとめ、無劣化重複削減レポートを JSON 出力 |
| `shitateya cli extract-bundle-project --project <bundled.sht> --output <dir>` | 共有素材一式から 1 案と必要素材・設定マニフェストのみを単独フォルダへ取り出す |

---

## 7. トラブルシューティング・実践ヒント

- **9:16 動画に横長素材を置いたとき黒帯が出ないか？**: 既定（`auto`）では縦型キャンバスの下段 `v1` ベース映像が自動でカバーフィットされ、黒帯は出ません。全体を見せる（黒帯あり）へ変えたい場合や上位トラックでも全面表示したい場合は、`set_clip_fit_mode`（`cover` / `contain` / `auto`）または映像トラックの `set_track_state`（`default_fit_mode`）で明示できます。顔の位置を微調整したい場合は `update_clip_transform` の `pan_x` / `pan_y` を使います。
- **動画の音だけを消したいのに映像まで消えてしまった**: 映像トラックへ `set_track_state` の `muted: true` を使うと映像も非表示になります。映像を残して音だけを消すには `set_clip_audio_mix` に `muted: true` を渡してください（詳細は 4.4 節）。
- **確認用静止画と書き出しで字幕は同じか？**: 字幕はアプリに組み込んだ描画で 1 通りに画素化され、`render_timeline_frame` の静止画と書き出した MP4 のコマに同じ書体・大きさ・位置・折り返しで入ります（`rsvg-convert` や FFmpeg の `drawtext` には頼りません）。大きさは画面の短い辺 1080px を基準にするため、縦長と横長で同じ見た目になります。焼き込みのみで、文字だけの字幕トラックは MP4 に入れません（必要なら `export_subtitles_srt`）。指定した書体が無い端末では日本語を持つ標準の書体で描き、描けないときはエラーになります。
- **同じトラック上でクリップが重なって壊れないか？**: `append_media_clips` や `add_timeline_clip` で `placement_mode: "append"`（直列連結）または `"overlay"`（空き上位トラックへ自動割り当て）を使えば、重複のないタイムラインを安全に構築できます。
- **書き出しの画質・色・コマ数・音の大きさは？**: 既定は SNS 投稿向けの高画質（x264 `slow`・CRF 17）で、色は常に BT.709・通常レンジ（`tv`）として変換・記録します。急ぎの確認は `quality: "draft"`、投稿先の上限があるときは `video_bitrate_kbps`（映像の平均がこの値を超えない）を使います。20fps 前後の素材は既定（`frame_rate_mode: "project"`）では同じコマを繰り返して作品のフレームレートにするため、`match_source`（素材のフレームレートで書き出す）か `blend`（前後のコマを混ぜる）を選べます。`loudness: "social"` か `loudness_target_lufs` / `true_peak_dbtp` を付けると、完成ミックスを 1 回測ってから 2 回目でそろえ、書き出したファイルを測り直した値と目標に届いたかを結果の `encoding.loudness` に返します（真のピーク優先）。指定はその回の書き出しだけに効き、`.sht` には残りません。
- **既定の書き出しが遅い・ファイルが大きい**: 既定の `social_high` は画質を優先するため、以前の固定設定（`veryfast`・CRF 20）より CPU 時間が数倍かかり、ファイルも大きくなります（粒状感の強い素材では 20 秒で 100MB を超えることもあります）。何度も確かめる途中は `quality: "draft"` を使い、投稿先にファイルの大きさの上限があるときは `video_bitrate_kbps` で映像の平均を抑えてください。`loudness` を付けると、書き出しの前に音を測るための処理が 1 回増えます。
- **書き出し先に `.<名前>.shitateya-partial-…` という隠しファイルがある**: 書き出しは出力先と同じフォルダの一時ファイルへ行い、完成したときだけ置き換えます。書き出し中にアプリを強制終了したときだけ、この一時ファイルが残ります。不要なら削除してかまいません（出力先の元のファイルは変わっていません）。
- **GUI で開きながら MCP / CLI で編集できるか？**: `.sht` ファイルは原子的書き込み＋更新検知に対応しているため、エージェントが `shitateya mcp` / `shitateya cli` で保存した内容は開いている GUI へ自動で反映されます。
