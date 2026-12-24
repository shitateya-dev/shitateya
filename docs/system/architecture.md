# Shitateya システムアーキテクチャ正本

本書は Shitateya の全体構造・依存境界・IPC 契約・バイナリ転送・ヘッドレス分岐・動画パイプラインの唯一の設計正本である。構造を変更する PR は必ず本書を同一 PR で更新する。

---

## 1. 全体構成図

```mermaid
flowchart TD
    User["利用者 (GUI)"] --> WebView["Frontend (React 19 + TS + Tailwind v4)"]
    Agent["AI エージェント / 端末利用者"] --> Headless["1バイナリ起動分岐 (src-tauri/src/main.rs)"]
    Headless -->|"GUI 通常起動"| TauriHost["Tauri v2 Host (src-tauri)"]
    Headless -->|"--version / cli / mcp"| HeadlessEntry["Headless Runner (src-tauri/src/headless/)"]

    WebView -->|"型安全 JSON IPC (bindings.ts)"| Contracts["IPC 契約正本 (src-tauri/src/contracts/)"]
    WebView -->|"生バイナリ画像 (shitateya-media://)"| MediaProto["Custom Media Protocol"]

    Contracts --> AppRoot["Composition Root (shitateya-core::app::ShitateyaApp)"]
    MediaProto --> AppRoot
    HeadlessEntry --> AppRoot

    subgraph Core["crates/shitateya-core (VSA + DDD + 3層統一)"]
        AppRoot --> FProject["features/project\n(domain / application / adapters)"]
        AppRoot --> FRender["features/render\n(domain / application / adapters)"]
        AppRoot --> FTimeline["features/timeline\n(domain / application / adapters)"]
        AppRoot --> FAgent["features/agent_bridge\n(domain / application / adapters)"]
    end

    FProject -->|"JSON / PSD"| FS["ローカルファイルシステム"]
    FRender -->|"PNG / JPEG / WebP"| FS
    FRender -->|"文字の輪郭 (TextRasterizerPort)"| Fonts["システム書体 (fonts-noto-cjk 等)"]
    FTimeline -->|"フィルタグラフ / パイプ"| FFmpeg["FFmpeg プロセス"]
    FAgent -->|"stdio JSON-RPC / 監視"| Agent
```

---

## 2. VSA（縦割り）＋DDD＋クリーンアーキテクチャ 3 層統一

`crates/shitateya-core` は技術種別（`models/`, `services/`, `utils/`）で横に割らず、業務機能の単位で縦に切る。

### 2.1 機能スライス一覧

| スライス | 責務 |
| :--- | :--- |
| `features/project` | 非破壊プロジェクト集約、キャンバス仕様、レイヤー構成（表示・順序・不透明度・ブレンド・マスク）、色調補正、クロップ、Undo/Redo 履歴、JSON 永続化・PSD 読込 Port、素材の参照先（保存時の相対記録・読み込み時の復元・素材のまとめ・見つからない素材の一覧とつなぎ直し、`AssetFileStorePort`） |
| `features/render` | リニア `f32` 非破壊合成・色調補正・クロップ評価、文字・図形レイヤーの描画（図形は変形後の座標で直接描き、文字は書体を `TextRasterizerPort` 経由で輪郭化）、プレビュー用フレーム生成、静止画書き出し（PNG / JPEG / WebP） |
| `features/timeline` | 複数ビデオ／オーディオ／汎用字幕トラック、衝突防止クリップ編集、キーフレーム＆エフェクトスタック、クリップ変換（クロップ・ズーム・パン・回転）、クリップ色調補正、トランジション、ダッキング規則、音声ミックスプリセット（`FullMix` / `MusicOnly` / `VoiceOnly`）、実フレームプレビュー＆FFmpeg 動画書き出しパイプライン |
| `features/agent_bridge` | AI エージェント向け MCP ツール定義・コマンド変換、ヘッドレス CLI 応答整形、プロジェクト変更のライブ同期イベント管理 |

### 2.2 全機能共通の 3 層構造と依存方向

```text
crates/shitateya-core/src/
  app/
    mod.rs                 # Composition Root（全 feature の組み立てと変換を担う唯一の地点）
    project_assets.rs      # Photo とタイムラインの素材参照を集め、保存・読み込み・まとめ・つなぎ直しで同じ付け替えを両方へ当てる
  features/
    <feature>/
      mod.rs               # domain / application は pub、adapters は pub(crate)
      domain/
        mod.rs             # 純粋な業務の型・不変条件・状態遷移（外部依存ゼロ）
      application/
        mod.rs
        ports.rs           # 抽象契約（Port トレイト）
        flows/             # 人間が読む業務手順の入口（SLAP / Stepdown Rule）
        _steps/            # 複数 Port を跨ぐ非公開下位手続き（必要時のみ・pub(crate)）
      adapters/
        mod.rs             # ファイル I/O・PSD・画像エンコード・FFmpeg・MCP 等の外部接続
```

依存ルール（`scripts/arch-check.py` で機械強制）：

1. **`domain/` の純粋性**: `domain/` は `adapters/`・`application/`・`app/`・`tauri`・`tokio`・`image`・`psd`・`ffmpeg`・`std::fs`・`std::process`・`std::net` へ一切依存してはならない。
2. **`application/` の境界**: `application/` は自 feature の `domain/` と標準ライブラリ（I/O 除く）のみに依存し、`adapters/` や外部 I/O 実装へ直接依存してはならない。
3. **`flows/` と `_steps/` の関係**: `_steps/` を設ける場合は `application/` の内部に閉じた非公開モジュールとし、`_steps/` から `flows/` への逆依存および外部からの `_steps/` 直接参照を禁止する。
4. **機能間のカプセル化**: `features/<A>` は別の `features/<B>` の内部を直接 import してはならない。複数機能に跨る調停・型変換は **`app/`（Composition Root）** が受け持つ。
5. **ゴミ箱命名の禁止**: `helpers`・`utils`・`common`・`misc` といった役割の曖昧なファイル・ディレクトリ名は全ソースで禁止する。

---

## 3. IPC 契約正本とバイナリ画像転送

### 3.1 IPC 契約の単一正本（`tauri-specta`）

- Rust ↔ TypeScript 間のコマンド引数・戻り値・エラー型・イベントペイロードは **`src-tauri/src/contracts/`** を唯一の正本とする。
- `just gen-types`（`cargo test -p shitateya --lib export_bindings`）により `src/generated/bindings.ts` を自動生成する。生成ファイルの手編集は禁止し、`just check-bindings` で差分がないことを CI で強制する。
- TypeScript との安全な相互運用を保つため、IPC 契約型では次の表現規約を統一する：
  - 日時・タイムスタンプは ISO-8601 `String`
  - 整数・寸法・フレーム番号・時刻ミリ秒は `u32` / `i32`（または倍精度小数 `f64`）を使用し、JS `number` 精度を超える `u64` / `i64` / `usize` を契約へ露出させない
  - エラーはタグ付き共用体 `AppError`（`#[serde(tag = "code", content = "message", rename_all = "snake_case")]`）で統一する

### 3.2 ピクセル画像の生バイナリ分離

- 合成プレビュー画像や動画フレームのピクセルデータは JSON IPC（Base64 文字列等）に載せない。
- JSON IPC はメタデータと参照 URI（例：`shitateya-media://localhost/preview/<project_id>/<revision>`）のみを返し、実際の画像バイト列は Tauri のカスタムプロトコル（`shitateya-media`）または生バイナリ応答として WebView へ転送する。これによりメモリコピーと JSON パース負荷を抑え、高解像度キャンバスでも滑らかな操作感を維持する。

---

## 4. 1 バイナリのヘッドレス分岐

`src-tauri/src/main.rs` は Tauri ランタイムおよび WebView を初期化する前にコマンドライン引数を判定する。

| 起動引数 | 実行経路 | 目的 |
| :--- | :--- | :--- |
| 引数なし | `shitateya_lib::run()` | Tauri デスクトップ GUI の起動 |
| `--version` / `-V` | `headless::run_version()` | パッケージバージョン出力（APT 導入スモークテスト含む） |
| `cli <args...>` | `headless::run_cli()` | ヘッドレス CLI 実行（プロジェクト作成・検査・編集・書き出し） |
| `mcp` | `headless::run_mcp()` | AI エージェント向け stdio JSON-RPC MCP サーバー起動 |
| `--help` / `-h` | `headless::print_help()` | 利用可能な起動入口とコマンドヘルプ表示 |

ヘッドレス経路では GUI 依存（ディスプレイサーバー・WebKitGTK）を一切初期化せず、`shitateya-core` の Composition Root（`ShitateyaApp`）を直接呼び出す。

ヘッドレス実装（`src-tauri/src/headless/`）は業務単位のサブモジュールへ縦割り分割し、異なるスタジオの MCP 道具追加・修正が衝突しない構成とする。

| モジュール | 責務 |
| :--- | :--- |
| `headless/mod.rs` | 公開入口（`version_line` / `usage_text` / `McpSession` / `run_mcp` / `.sht` バンドル読み書き）と `execute_tool` のドメイン別ディスパッチ |
| `headless/args.rs` | JSON 引数の厳密な型検査・スキーマ検証・共通レスポンス整形 |
| `headless/cli.rs` | `shitateya cli <subcommand>` の引数解析と実行 |
| `headless/project.rs` | プロジェクト管理・メディア素材・素材つなぎ直し・書き出し・プリフライト・レシピ・Undo/Redo・`batch_edit` |
| `headless/photo.rs` | 写真スタジオ（レイヤー・文字・図形・変形・エフェクト・色調・カーブ・カラーホイール・選択・ブラシ・クロップ・PSD 読込） |
| `headless/timeline.rs` | 動画タイムライン（トラック・クリップ・配置・分割/トリム・変形・色調・合成・キーフレーム・エフェクト・トランジション・スピードランプ・調整クリップ・マーカー・フィットモード・フレーム描画） |
| `headless/audio.rs` | 音声ミックス・DSP・ダッキング・L/J スプリット編集・ビート検出 |
| `headless/subtitles.rs` | 字幕キュー編集・スタイル・SRT 入出力 |
| `headless/presets.rs` | プリセット・カスタムマクロ・JSON 入出力・クリップへのプリセット適用 |

---

## 5. FFmpeg 動画パイプライン

タイムライン動画書き出しは `features/timeline/` の 3 層で次のように分離する。

1. **`timeline/domain`**: 複数ビデオ／オーディオ／汎用字幕トラック、衝突防止配置・編集、キーフレーム補間、エフェクトスタック、クリップ変換、色調補正、トランジション、ダッキング規則、音声ミックスプリセット（`FullMix` / `MusicOnly` / `VoiceOnly`）、SRT 変換、および**映像クリップ表示判定の単一正本（`visibility.rs`）**を純粋なデータ構造と検証ルールで表現し、実効ゲインやミュート状態・トラック出力計画を計算する。
2. **`timeline/application`**: `VideoExporterPort` を通じて検証済みタイムラインと書き出し仕様（解像度・FPS・ミックスプリセット・出力パス）、およびその回だけの仕上げの指定（画質・書き出し速度・目標ビットレート・コマ数の扱い・音の大きさ。`domain/export_encoding.rs` の `VideoEncodingSettings` を素材のフレームレートと合わせて `ResolvedVideoEncoding` に決めたもの）を受け渡し、ビジネス手順（検証 → 出力計画確定 → 素材のフレームレートの確認（`SourceFrameRateProbePort`。コマ数の扱いが作品どおりでないときだけ）→ 書き出し要求）を `flows/` に記述する。仕上げの指定は作品（.sht）には保存しない。
3. **`timeline/adapters`・`project/adapters`・`media_binaries`**: `crates/shitateya-core/src/media_binaries.rs` が `ffmpeg` / `ffprobe` バイナリを「環境変数（`SHITATEYA_FFMPEG_BIN` / `SHITATEYA_FFPROBE_BIN`）→ 実行ファイル同梱パス（`.app/Contents/MacOS/`・Tauri sidecar・`Resources/bin/`・`/usr/lib/shitateya/bin/`）→ システム `PATH`」の順で一元解決する。各アダプタ（`HostMediaProbeAdapter`・`RealTimelineFrameRenderer`・`FfmpegVideoExporter`・`FfprobeFrameRateProbe`・`BeatDetectionAdapter`）はこの共通解決ロジック経由でプロセスを起動し、未配置時もパニックせず日本語エラーを返す。
4. **書き出しの仕上げ（`timeline/adapters/export_finishing.rs`）**: 合成の出口（`[vout]` / `[aout]`）より後ろだけを受け持ち、BT.709・通常レンジへの変換と記録、コマを混ぜる段、x264 の符号化の引数、2 パスの loudnorm による音の大きさの調整と書き出し後の測り直しを組み立てる。`FfmpegVideoExporter` は出力先を先に検査し、出力先と同じフォルダの一時ファイルへ書き出して、成功したときだけ出力先へ置き換える（失敗時は一時ファイルを消す）。

**素材の多い作品の書き出し（#1393）**　通常の作品書き出しで、映像入力と有効な字幕の合計が64以上、かつ作品と合成時の画面寸法・フレームレートが一致するときは、書き出し開始時のタイムラインから各コマの表示内容を評価する。確認再生と同じ合成処理を使い、非圧縮の画素を順番に一つのエンコーダへ渡す。同じ静止画・字幕は表示中だけ保持し、Unix では固定速の動画を順次読み、表示が終わればデコーダを閉じる。音声は全編のミックスを共有し、映像の圧縮は一度だけ行う。字幕を除外する指定、色と音量の仕上げ、進捗表示、成功時にのみ出力先を更新する手順は共通。解像度や合成レートを変更した場合は従来のフィルタグラフを使う。

### 5.1 映像クリップ表示判定の単一正本（確認画面・確認用静止画・書き出しの一致）

「ある時刻 `t` にどの映像クリップを映すか」の判断を各画面や書き出し処理へ個別実装すると、一部だけ直して確認画面と書き出しが食い違う原因になる（Issue #60 / #78）。この判断は次の正本へ集約し、他の箇所へ独自の判定式を重複記述することを禁止する。

| 役割 | 正本の置き場 | 主な関数 | 参照する経路 |
| :--- | :--- | :--- | :--- |
| **Rust ドメイン正本（唯一）** | `crates/shitateya-core/src/features/timeline/domain/visibility.rs` | `is_visual_track_renderable`, `is_visual_clip_renderable`, `is_subtitle_track_renderable`, `collect_renderable_visual_clips`, `resolve_visible_visual_clips_at`, `visual_clip_visible_end_ms` | 確認用静止画（`TimelineSequence::build_frame_spec`）、FFmpeg 動画書き出し計画（`TimelineRenderPlan::from_sequence` / `collect_video_layers` / `build_filter_graph`） |
| **TypeScript ミラー正本** | `src/features/timeline/playbackEngine.ts` | `isVisualTrackRenderable`, `isVisualClipRenderable`, `isSubtitleTrackRenderable`, `collectRenderableVisualClips`, `resolveVisibleVisualClipsAt` | 確認画面のライブ再生・スレート下描き（`ProgramMonitor.tsx`）、ブラウザ簡易キャンバス描画（`src/app/canvasRenderer.ts`）、ブラウザ版確認用静止画（`src/app/studioClient.ts`） |

正本が強制する表示規則（3 経路すべてで完全一致）：

1. **映像トラックの可視条件**: `track.kind == Video && track.visible && !track.muted`。映像トラック単位の `muted` は映像も隠す。音声トラック・字幕トラックは映像クリップ対象外。
2. **映像クリップの可視条件**: 上記の描画対象映像トラック上にあり、`duration_ms > 0` かつ `source_path` が空でないこと。**`clip.muted` は音だけを消す指定であり、映像を絶対に隠さない（Issue #60）**。
3. **時刻 `t` の表示範囲**: 半開区間 `[start_ms, end_ms)`。ただし、同一トラック上で直前クリップに重なって切り替わるトランジション（`CrossDissolve` / `Fade` / `Slide` / `BlurDissolve` / `AngledWipe` 等）の遷移区間 `[window_start_ms, window_end_ms)` 内では直前クリップも末尾フレームを延長して同時に映す。
4. **重なり順（奥→手前）**: `tracks` の出現順（`v1` → `v2` → `v3` ...）、同一トラック内は `(start_ms, id)` 昇順、同トラック重なり遷移中は必ず `[前クリップ, 次クリップ]` の順。

表示規則を変更する場合は、必ず Rust 正本（`visibility.rs`）と TypeScript ミラー正本（`playbackEngine.ts`）を同時に更新し、`crates/shitateya-core/tests/visible_clip_ssot_scenarios.rs` および `src/scenarios/monitor-media-playback.test.ts` で 3 経路一致を検証する。

---

## 6. 配布・CI/CD アーキテクチャ

```mermaid
flowchart LR
    PR["Pull Request / main"] --> CI["ci.yml\n(just check + check-bindings)"]
    Tag["v* タグ Push"] --> BuildDeb["Ubuntu 24.04 .deb Build\n(amd64 / arm64)"]
    BuildDeb --> Normalize["normalize-deb.sh\n(Package: shitateya + t64 deps)"]
    Normalize --> AptRepo["build-apt-repo.sh\n(pool / dists / optional GPG)"]
    AptRepo --> Smoke["Docker スモークテスト\n(ubuntu:24.04 & ubuntu:26.04\ninstall.sh + ldd + shitateya --version)"]
    Smoke --> GHRelease["GitHub Releases\n(.deb / apt-repo.tar.gz / install.sh)"]
    Smoke --> GHPages["GitHub Pages APT Repo\n(https://shitateya-dev.github.io/shitateya)"]
```
