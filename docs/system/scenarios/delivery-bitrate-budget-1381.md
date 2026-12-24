# マルチプラットフォーム納品エンコード ビットレート・BPP・容量上限・音量適合予算スタジオ（Issue #1381）

## 目的と対象利用者

動画編集者および配信・放送向けの納品担当者が、YouTube 4K SDR / HDR・縦型ショート動画（TikTok / Reels）・テレビ放送マスター（XDCAM HD422）・ProRes 422 HQ マスター・Web 軽量配信など複数の納品先へ映像を書き出す前に、Shitateya の納品前チェック（QC）画面内で、予想ファイル容量（映像・音声・コンテナオーバーヘッド内訳）、プラットフォーム容量上限比較、実効画素あたり情報量（Effective BPP）によるブロックノイズ／過剰ビットレート判定、GOP キーフレーム間隔秒数・閉 GOP 整合、音声音量（Integrated LUFS / True Peak dBTP）・音声方式、色深度（8-bit / 10-bit）・HDR 規格（BT.709 / BT.2020 PQ・HLG）・コーデック／コンテナ・解像度／縦横比・再生尺上限の整合を一括検証し、リアルタイム SVG 可視化・50 段 Undo/Redo・作品単位の永続化と隔離・4 形式書き出し（JSON / CSV / Markdown / SVG）および設定パックの再読込まで完結できるようにする。

### 実装制約・非接触境界

- **ZERO-RUST（フロントエンド専用）**: Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は一切変更せず、`cargo` コマンドも実行しない。
- **担当 6 ファイル境界**: 変更・追加対象は以下 6 ファイルのみに限定する。
  - `docs/system/scenarios/delivery-bitrate-budget-1381.md`
  - `src/features/topbar/deliveryBitrateBudgetEngine.ts`
  - `src/features/topbar/deliveryBitrateBudgetStore.ts`
  - `src/features/topbar/DeliveryBitrateBudgetStudioPanel.tsx`
  - `src/features/topbar/DeliveryQcPanel.tsx`（末尾へ初期折りたたみで最小配線 2 行のみ）
  - `src/scenarios/delivery-bitrate-budget-1381.test.ts`
- **並行作業領域非接触**: `src/features/photo/`・`src/features/scopes/`・`src/features/audio/`・`src/features/color/`・`src/features/timeline/`・`src/features/cel_timesheet/`・`src/features/scene3d/`・`src/features/storyboard/`・`TopBar.tsx`・`LayersPanel.tsx` には一切触れない。
- **既存機能・既存テスト非退行**: 既存の納品前 QC 機能および `src/scenarios/delivery-qc-1235.test.ts`・`src/scenarios/pse-flash-qc-1319.test.ts` を完全非破壊で維持する。
- **初期折りたたみと常時可視の警報**: 外側は `<div data-testid="delivery-bitrate-budget-panel">` と `<button aria-expanded>` で構成し、ネイティブ `<details>` 内に閉じ込めない。初期折りたたみ状態では `localStorage.setItem` / `removeItem` を 0 回とし（破損・隔離検知の `getItem` 読取のみ許可）、ストレージ破損・スコープ隔離の `role="alert"` バナーおよび解除確認モーダルは折りたたみ時・親 `disabled={true}` 時でも可視を維持する（操作ボタンのみ無効化）。

### 設定入力フィールドと有効範囲契約

全項目とも未知文字列・`NaN`・`Infinity`・非整数（整数項目）・範囲外値を検証で拒否する（fail-closed、黙って丸め・フォールバックしない）。

| フィールド | 型 / 列挙 | 有効範囲 |
| :--- | :--- | :--- |
| `label` | string | 0〜80 文字、単一行（`trim()` 前に制御文字 `0x00..0x1f`/`0x7f..0x9f`/`\u2028`/`\u2029`/`\uFEFF`・孤立サロゲート拒否） |
| `profileId` | enum | `youtube_4k_sdr` \| `youtube_4k_hdr` \| `tiktok_reels_vertical` \| `broadcast_xdcam_hd422` \| `prores_422_hq_master` \| `web_lightweight_h264` |
| `sampleId` | enum | 上記 6 見本 ID \| `"custom"` |
| `width` / `height` | integer | `160..7680` / `160..4320` |
| `fps` | enum number | `23.976` \| `24` \| `25` \| `29.97` \| `30` \| `50` \| `59.94` \| `60` |
| `codec` | enum | `h264` \| `hevc` \| `av1` \| `xdcam_hd422` \| `prores_422_hq` |
| `container` | enum | `mp4` \| `mov` \| `mxf` |
| `audioCodec` | enum | `aac` \| `pcm` |
| `durationSec` | number | `1..86400` |
| `videoBitrateKbps` | number | `100..2_000_000` |
| `audioBitrateKbps` | number | `0..20_000` |
| `gopFrames` | integer | `1..600` |
| `closedGop` | boolean | `true` \| `false`（既定 `true`） |
| `bitDepth` | enum number | `8` \| `10` |
| `colorTransfer` | enum | `sdr_bt709` \| `bt2020_pq` \| `bt2020_hlg` |
| `integratedLufs` | number | `-70..0` |
| `truePeakDbtp` | number | `-30..6` |
| `customMaxFileSizeMiB` | number \| null | `null`（規格上限をそのまま使用）または `1..1_000_000`（規格上限がある場合は `Math.min(profile.maxFileSizeMiB, customMaxFileSizeMiB)` を実効上限として適用。`0` 以下・`NaN`・非有限・範囲外は検証拒否） |

### 6 種プロ納品先規格プロファイル

| 項目 | `youtube_4k_sdr` | `youtube_4k_hdr` | `tiktok_reels_vertical` | `broadcast_xdcam_hd422` | `prores_422_hq_master` | `web_lightweight_h264` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 表示名 | YouTube 4K SDR | YouTube 4K HDR | TikTok / Reels 縦型 | 放送 XDCAM HD422 | ProRes 422 HQ マスター | Web 軽量配信 H.264 |
| 想定解像度 / 縦横比 | 3840×2160（16:9 推奨） | 3840×2160（16:9 推奨） | 1080×1920（**9:16 必須**） | 1920×1080（**16:9 必須**） | 制限なし（任意） | 1920×1080（16:9 推奨） |
| 推奨 / 必須 FPS | 30 / 60（24〜60） | 30 / 60（24〜60） | 24 / 25 / 30 / 50 / 60 | **25 / 29.97 必須** | 23.976〜60 | 24 / 25 / 29.97 / 30 / 60 |
| 許可コーデック | `h264`, `hevc`, `av1` | `h264`, `hevc`, `av1` | `h264`, `hevc` | `xdcam_hd422`, `h264` | `prores_422_hq` | `h264`, `hevc`, `av1` |
| 許可コンテナ | `mp4`, `mov` | `mp4`, `mov` | `mp4`, `mov` | `mxf`, `mov` | `mov`, `mxf` | `mp4` |
| 推奨映像ビットレート | 35–68 Mbps | 44–85 Mbps | 6–25 Mbps | 45–55 Mbps（50 Mbps 基準） | 180–260 Mbps（220 Mbps@1080p30 基準） | 2–8 Mbps |
| `maxEfficientBpp` | `0.55` | `0.65` | `0.65` | `0.95` | `1.55` | `0.35` |
| 必須色深度 / 色転送 | 8-bit 以上 / SDR（`sdr_bt709` 推奨） | **10-bit 必須 / `bt2020_pq` または `bt2020_hlg` 必須** | 8-bit 以上 / SDR 推奨 | 8-bit 以上 / SDR 推奨 | **10-bit 必須** / SDR・HDR 可 | 8-bit 以上 / SDR 推奨 |
| 音声方式 | `aac` 推奨（PCM は `warn`） | `aac` 推奨（PCM は `warn`） | `aac` 推奨（PCM は `warn`） | **`pcm` 必須** | **`pcm` 必須** | `aac` 推奨（PCM は `warn`） |
| 目標ラウドネス | `-14.0 LUFS ±2.0` | `-14.0 LUFS ±2.0` | `-14.0 LUFS ±2.0` | `-24.0 LUFS ±1.0` | `-24.0 LUFS ±2.0` | `-14.0 LUFS ±2.0` |
| True Peak 上限 | `<= -1.0 dBTP` | `<= -1.0 dBTP` | `<= -1.0 dBTP` | `<= -2.0 dBTP` | `<= -1.0 dBTP` | `<= -1.0 dBTP` |
| GOP 制約 | `<= 2.0s` | `<= 2.0s` | `<= 2.0s` | **閉 GOP かつ `<= 15` フレーム** | **Intra-frame（`gopFrames === 1`）必須** | `<= 4.0s` |
| ファイル容量上限 | なし | なし | **287 MiB** | なし | なし | **50 MiB** |
| 最大尺上限 | 43200s（12h） | 43200s（12h） | **600s（10min）** | なし | なし | なし |

※ `web_lightweight_h264` の推奨映像レンジ 2–8 Mbps@1080p は配信先目安であり、H.264 1080p30 で低ビットレート（約 4.35 Mbps 未満）は `effectiveBpp < 0.07` 警告（約 2.49 Mbps 未満は `< 0.04` ブロックノイズ危険）となるため、低容量運用時は HEVC / AV1 の併用を判定詳細で案内する。

### 定量計算・適合判定契約（`evaluateDeliveryBitrateBudget`）

浮動小数比較の境界イプシロンは `EPS = 1e-6` とし、FPS 許容差は `29.97` と `30000/1001` 等も吸収する `0.02` とする。

1. **コンテナオーバーヘッドと予想ファイル容量（厳密単調増加保証）**:
   - コンテナ比率: `mp4: 0.015`（1.5%）、`mov: 0.020`（2.0%）、`mxf: 0.030`（3.0%）。
   - `payloadBitrateKbps = videoBitrateKbps + audioBitrateKbps`
   - `containerOverheadKbps = payloadBitrateKbps * containerOverheadRatio`
   - `totalBitrateKbps = payloadBitrateKbps + containerOverheadKbps`
   - `estimatedFileSizeMiB = (totalBitrateKbps * 1000 / 8) * durationSec / (1024 * 1024)`（映像・音声・コンテナ各内訳も同式、合計一致）。
   - **厳密単調性**: 丸め・クランプ前の実数を保持して返却するため、有効範囲内で `durationSec` または `videoBitrateKbps` を増やすと `estimatedFileSizeMiB` が厳密単調増加する。
2. **実効画素あたり情報量（Effective BPP）**:
   - `rawBpp = (videoBitrateKbps * 1000) / (width * height * fps)`
   - コーデック効率係数: `h264: 1.0`、`hevc: 1.55`、`av1: 1.90`、`xdcam_hd422: 0.85`、`prores_422_hq: 0.35`（イントラフレーム専用換算係数）。
   - `effectiveBpp = rawBpp * codecEfficiencyFactor`
   - `effectiveBpp < 0.04` → `fail`（`bpp_critical_fail`）
   - `0.04 <= effectiveBpp < 0.07` → `warn`（`bpp_low_warn`）
   - `effectiveBpp > profile.maxEfficientBpp && videoBitrateKbps > profile.recommendedVideoMaxKbps` → `warn`（`bitrate_excessive_warn`）
3. **全項目 issue コード・境界契約**:
   - `codec_mismatch`（`fail`）: `codec` が `profile.allowedCodecs` 外。
   - `container_mismatch`（`fail`）: `container` が `profile.allowedContainers` 外。
   - `fps_mismatch`（`fail`）: `broadcast_xdcam_hd422` で `25` / `29.97`（許容差 `0.02`）以外。
   - `aspect_ratio_mismatch`（`fail`）: 必須縦横比あり規格（`tiktok_reels_vertical`: 9:16、`broadcast_xdcam_hd422`: 16:9）で `Math.abs(width/height - targetRatio) > 0.03`。（推奨 16:9 規格は `warn`）
   - `resolution_below_target`（`warn`）: 推奨解像度未満（`width < recommendedWidth || height < recommendedHeight`、縦型は 1080×1920 基準）。
   - `bit_depth_low`（`fail`）: 必須 10-bit 規格で `bitDepth < 10`。
   - `hdr_transfer_missing`（`fail`）: 必須 HDR 規格（`youtube_4k_hdr`）で `colorTransfer !== "bt2020_pq" && colorTransfer !== "bt2020_hlg"`（許可リスト判定）。
   - `hdr_on_sdr_profile`（`warn`）: SDR 推奨規格で `colorTransfer !== "sdr_bt709"`。
   - `audio_codec_mismatch`: 必須 PCM 規格（`prores_422_hq_master`, `broadcast_xdcam_hd422`）で `audioCodec !== "pcm"` → `fail`、配信 AAC 推奨規格で `audioCodec !== "aac"` → `warn`。
   - `gop_intra_required`（`fail`）: `prores_422_hq_master` で `gopFrames !== 1`。
   - `open_gop_broadcast`（`fail`）: `broadcast_xdcam_hd422` で `closedGop === false`。
   - `gop_frames_over`（`fail`）: `broadcast_xdcam_hd422` で `gopFrames > 15`。
   - `gop_long_fail` / `gop_long_warn`: `gopIntervalSec = gopFrames / fps`。`> maxGopSec * 2 + EPS` → `fail`、`> maxGopSec + EPS` → `warn`（ちょうど `maxGopSec` は pass、ちょうど `2*maxGopSec` は warn）。
   - `loudness_out_of_range` / `loudness_drift_warn`: `lufsDelta = Math.abs(integratedLufs - targetLufs)`。`> tol * 2 + EPS` → `fail`、`> tol + EPS` → `warn`（ちょうど `tol` は pass、ちょうど `2*tol` は warn）。
   - `true_peak_over`（`fail`）: `truePeakDbtp > maxTruePeakDbtp + EPS`（ちょうど上限は pass）。
   - `file_size_over`（`fail`） / `file_size_near_limit`（`warn`）: 実効上限 `effectiveMaxFileSizeMiB` があるとき、`> limit + EPS` → `fail`、`>= limit * 0.9 - EPS` → `warn`（ちょうど `limit` は warn）。
   - `duration_over`（`fail`）: `maxDurationSec` があるとき、`durationSec > maxDurationSec + EPS`（ちょうど上限は pass）。
   - **総合合否（`overallStatus`）**: `fail` 1 件以上 → `"fail"`、`fail` 0 件かつ `warn` 1 件以上 → `"warn"`、それ以外 → `"pass"`。

### 決定論的 6 種プロ納品見本（全フィールド明示）

1. `yt_4k_master_pass`: `youtube_4k_sdr`, 3840×2160, 30fps, `h264`, `mp4`, `aac`, 45000/320 kbps, 600s, GOP 30 (closed), 8-bit, `sdr_bt709`, -14.0 LUFS, -1.5 dBTP, limit `null` → **必ず `pass`**（issues 0 件）。
2. `yt_4k_hdr_10bit_pass`: `youtube_4k_hdr`, 3840×2160, 30fps, `hevc`, `mp4`, `aac`, 55000/384 kbps, 300s, GOP 30 (closed), 10-bit, `bt2020_pq`, -14.0 LUFS, -1.5 dBTP, limit `null` → **必ず `pass`**（issues 0 件）。
3. `tiktok_short_pass`: `tiktok_reels_vertical`, 1080×1920, 30fps, `h264`, `mp4`, `aac`, 12000/192 kbps, 60s, GOP 30 (closed), 8-bit, `sdr_bt709`, -14.0 LUFS, -1.2 dBTP, limit `null` → **必ず `pass`**（issues 0 件）。
4. `broadcast_xdcam_pass`: `broadcast_xdcam_hd422`, 1920×1080, 29.97fps, `xdcam_hd422`, `mxf`, `pcm`, 50000/2304 kbps, 180s, GOP 15 (closed), 8-bit, `sdr_bt709`, -24.0 LUFS, -2.5 dBTP, limit `null` → **必ず `pass`**（issues 0 件）。
5. `low_bpp_gop_warn`: `youtube_4k_sdr`, 3840×2160, 30fps, `h264`, `mp4`, `aac`, 14000/256 kbps, 180s, GOP 90 (closed), 8-bit, `sdr_bt709`, -14.0 LUFS, -1.5 dBTP, limit `null` → **必ず `warn`**（必須 issue コード: `bpp_low_warn` と `gop_long_warn` の両方を発火、`fail` 0 件）。
6. `size_loudness_hdr_fail`: `youtube_4k_hdr`, 3840×2160, 30fps, `h264`, `mp4`, `aac`, 60000/320 kbps, 120s, GOP 30 (closed), 8-bit, `sdr_bt709`, -9.0 LUFS, +0.5 dBTP, `customMaxFileSizeMiB: 500`（予想 875.81 MiB > 500 MiB）→ **必ず `fail`**（必須 issue コード: `file_size_over`, `true_peak_over`, `bit_depth_low`, `hdr_transfer_missing`, `loudness_out_of_range` の全 5 件を発火）。

### リアルタイム SVG 可視化（2 種）

1. **容量内訳＆上限比較図**（`exportDeliveryBudgetComparisonSvg`）: 映像 / 音声 / コンテナ内訳横積み上げバーと、実効上限（プラットフォーム上限またはカスタム上限）・90% 警告ラインの視覚比較。
2. **画質密度（Effective BPP）＆ラウドネス／True Peak 適合ゲージ図**（`exportDeliveryQualityLoudnessSvg`）: 規格別 `maxEfficientBpp` に整合した Effective BPP メーター（`<0.04` 危険 / `<0.07` 警告 / 適正 / 過剰域）、LUFS 目標帯ゲージ、True Peak 上限ゲージ。

両図とも HEX 配色を直接解決し、`var(` / `url(` / `<clipPath` / `<script` / `<foreignObject` / `<image` / `<animate` / `<style` / `on*=` を一切含めず、XML 5 文字エスケープおよび不正 XML 制御文字（`0x00-0x08`/`0x0B`/`0x0C`/`0x0E-0x1F`/`0x7F-0x9F`/`0xFEFF`/`0xFFFE`/`0xFFFF`・孤立サロゲート）除去と非有限/ゼロ除算ガード（属性に `NaN`/`Infinity` を一切出力しない）により `DOMParser` で `parsererror` ゼロを保証する。

### 利用者シナリオ（S1〜S7）

- **S1（初期折りたたみ・通常操作・6 規格切替・6 見本検証）**:
  - 初期折りたたみ時は `localStorage.setItem` / `removeItem` が 0 回。
  - 展開すると 6 種のプロ納品先規格と 6 種の納品見本（全フィールド明示）を操作でき、合格 4 種が `pass`、`low_bpp_gop_warn` が `warn`（`bpp_low_warn` と `gop_long_warn` 両方）、`size_loudness_hdr_fail` が `fail`（`file_size_over`/`true_peak_over`/`bit_depth_low`/`hdr_transfer_missing`/`loudness_out_of_range` 全 5 件）となることを確認する。
- **S2（厳密単調性・BPP・GOP・閉 GOP・音量・色深度／HDR・境界値の定量連動）**:
  - `durationSec` / `videoBitrateKbps` 増加で `estimatedFileSizeMiB` が厳密単調増加し、SVG が更新されることを確認する。
  - コーデック効率係数比（`h264`/`hevc`/`av1`）、`prores_422_hq` の `gopFrames > 1` / `8-bit` / `aac` 失敗、`broadcast_xdcam_hd422` の `closedGop=false` / `gopFrames > 15` / 非対応 FPS 失敗、および各種 `=` 境界・非正/非有限拒否を確認する。
- **S3（50 段 Undo/Redo・作品単位の可逆タグ付き分離永続化）**:
  - 50 段上限超過時も直近 50 段の Undo/Redo が動作し、端状態ではボタンが disabled になることを確認する。
  - `projectId` 切替時（空文字・`"__default__"`・前後空白・汚染キー名含む）に設定と Undo/Redo 履歴が一切混線せず、リロード復元後も維持されることを確認する。
- **S4（通常/隔離 2 キー分離・破損隔離・解除デッドロック回避・3 点ロールバック）**:
  - 破損条件（JSON 構文破損・スキーマ/バージョン不一致・未知キー・必須キー欠落・型/範囲異常・未知 enum・1 MiB/4 MiB 超）を検出し、通常キーと隔離キーを分離保存する。片方・両方の破損でも他作品を巻き込まず非破壊復元し、折りたたみ時・親 `disabled={true}` 時も隔離バナー（`role="alert"`）が可視維持されることを確認する。
  - `clearTopLevelCorruption()` を含む全書込経路で、書込例外やサイレントリードバック不一致時に両キー・メモリ（`buckets` / `corruptedRawCache` / `lastError = prevLastError`）が完全ロールバックされる（不在キーは `removeItem`、再例外吸収）ことを確認する。
  - 確認モーダルによる隔離解除がリロード往復後も維持され、両キー同時破損でも解除デッドロックしないことを確認する。
- **S5（厳格 JSON 取込・4 形式書き出し・サニタイズ防御）**:
  - JSON スキャナが UTF-8 1 MiB 上限検査（BOM 除去前）、単一先頭 `\uFEFF` のみ除去、BOM のみ/二重 BOM/途中生・エスケープ `\uFEFF` 拒否、深さ 16 葉あり受理・17 拒否・未閉鎖深さ超過即拒否、10,000 ノード、キー短縮 5 種（`\b/\f/\n/\r/\t`）拒否、値 `\b/\f` 拒否（値の `\n/\r/\t` 復号許可）、孤立サロゲート・制御文字・重複復号キー・汚染キー 6 種（`\uXXXX` 含む）・末尾ゴミ・`1e309` 拒否・極深 JSON 非 StackOverflow に加え、構文通過後のスキーマ・未知キー・enum・数値範囲・必須項目検証（fail-closed）を満たすことを確認する。
  - CSV（単一 BOM、Windows/POSIX/`file://` パス先除去、`https?://`/`v1.0`/`1/2` 保持、`\t/\r/\n` 非スキップ・`0x0020`/`0x2060` スキップ、純負数のみ免除、`'` 接頭辞＋RFC4180 クオート二重化）、Markdown（HTML 参照復号＋不可視除去最大 8 回反復、危険スキーム `javascript:`/`vbscript:`/`data:`/`file:` 中和、8 回収束せず fail-closed、コードフェンス無害化、`|`/改行/`<`/括弧類エスケープ、非有限 `"—"`）、SVG（HEX 解決、禁止要素/属性ゼロ、`0xFFFE`/`0xFFFF`・C0 制御文字・孤立サロゲート除去、`NaN`/`Infinity` ゼロ、`DOMParser` `parsererror` ゼロ）を確認する。
- **S6（UI 操作安全性・IME・モーダル・FileReader・blob ダウンロード）**:
  - 確認モーダルの同一バッチ 2 連打防止、LIFO Escape 積層（親 `disabled={true}` 時は誤操作防止しつつ安全閉鎖）、`window.addEventListener("keydown")` ゼロ、単一 `role="alert"` 排他＋`role="status"` を確認する。
  - `FileReader` 世代管理・`selectedFile` 先行退避・`input.value = ""` リセット・読込前サイズ検査・`WeakSet<FileReader>` 自己中断管理・`projectId` 同期照合・保護遷移中断・`onload` 再検査を確認する。
  - `blob:` URL 3 点検証・`try/finally`・不正 URL 非 revoke・失敗時既存アラート非上書き・StrictMode アンマウント時のタイマー掃除、ボタン＆select 両側キーボードガード（IME/repeat/修飾キー非遮断・`preventDefault()` 非呼出・`blockedKeyTargetRef`＋`consumeBlockedKeyClick`）、違反時入力欄 `aria-invalid`/`aria-describedby` を確認する。
- **S7（標準 3 画面幅 × 両テーマ表示品質・既存テスト非退行）**:
  - デスクトップ（1920×1080）・ノートPC（1280×800）・スマートフォン（390×844）のダーク／ライト両テーマでパネル展開時（および 390px 幅の SVG 収まり・折りたたみ／隔離バナー表示時）に水平はみ出し（`docOverflow: false`, `panelOverflow: false`）および 10px 未満フォント（`smallFonts: 0`）がゼロであることを実 Chrome で確認する。
  - 既存 `delivery-qc-1235.test.ts`・`pse-flash-qc-1319.test.ts` および本シナリオテスト `delivery-bitrate-budget-1381.test.ts` が React 19 `createRoot` + `<StrictMode>` + `act` 警告ゼロで全通過することを確認する。
