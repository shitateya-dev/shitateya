# マルチプラットフォーム納品エンコード ビットレート・BPP・容量上限・音量適合予算スタジオ（Issue #1381）

## 目的と対象利用者

動画編集者および配信・放送向けの納品担当者が、YouTube 4K SDR / HDR・縦型ショート動画（TikTok / Reels）・テレビ放送マスター（XDCAM HD422）・ProRes 422 HQ マスター・Web 軽量配信など複数の納品先へ映像を書き出す前に、Shitateya の納品前チェック（QC）画面内で、予想ファイル容量（映像・音声・コンテナオーバーヘッド内訳）、プラットフォーム容量上限比較、実効画素あたり情報量（Effective BPP）によるブロックノイズ／過剰ビットレート判定、GOP キーフレーム間隔秒数、音声音量（Integrated LUFS / True Peak dBTP）、色深度（8-bit / 10-bit）・HDR 規格（BT.709 / BT.2020 PQ・HLG）・解像度／縦横比・再生尺上限の整合を一括検証し、リアルタイム SVG 可視化・50 段 Undo/Redo・作品単位の永続化と隔離・4 形式書き出し（JSON / CSV / Markdown / SVG）および設定パックの再読込まで完結できるようにする。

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

### 6 種プロ納品先規格プロファイル

| 項目 | `youtube_4k_sdr` | `youtube_4k_hdr` | `tiktok_reels_vertical` | `broadcast_xdcam_hd422` | `prores_422_hq_master` | `web_lightweight_h264` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 表示名 | YouTube 4K SDR | YouTube 4K HDR | TikTok / Reels 縦型 | 放送 XDCAM HD422 | ProRes 422 HQ マスター | Web 軽量配信 H.264 |
| 解像度 / 縦横比 | 3840×2160（16:9） | 3840×2160（16:9） | 1080×1920（9:16 必須） | 1920×1080（16:9） | 1920×1080 等（制限なし） | 1920×1080（16:9） |
| 推奨 FPS | 30 / 60（24〜60） | 30 / 60（24〜60） | 24 / 25 / 30 / 50 / 60 | 25 / 29.97 必須 | 23.976〜60 | 24 / 25 / 29.97 / 30 / 60 |
| 許可コーデック | H.264 / HEVC / AV1 | H.264 / HEVC / AV1 | H.264 / HEVC | MPEG-2 XDCAM（`xdcam_hd422`）または H.264 | ProRes 422 HQ（`prores_422_hq`） | H.264 / HEVC / AV1 |
| 推奨映像ビットレート | 35–68 Mbps | 44–85 Mbps | 6–25 Mbps | 50 Mbps 基準（45–55 Mbps） | 220 Mbps@1080p30 基準（180–260 Mbps） | 2–8 Mbps |
| 必須色深度 / HDR | 8-bit 以上 / SDR（BT.709） | **10-bit 必須 / BT.2020 PQ・HLG 必須** | 8-bit 以上 / SDR | 8-bit 以上 / SDR（BT.709） | **10-bit 必須** / SDR or HDR | 8-bit 以上 / SDR（BT.709） |
| 音声方式・ラウドネス | AAC / -14.0 LUFS ±2.0 | AAC / -14.0 LUFS ±2.0 | AAC / -14.0 LUFS ±2.0 | PCM / -24.0 LUFS ±1.0 | **PCM 必須** / -24.0 LUFS ±2.0 | AAC / -14.0 LUFS ±2.0 |
| True Peak 上限 | `<= -1.0 dBTP` | `<= -1.0 dBTP` | `<= -1.0 dBTP` | `<= -2.0 dBTP` | `<= -1.0 dBTP` | `<= -1.0 dBTP` |
| 最大 GOP 間隔 | `<= 2.0s` | `<= 2.0s` | `<= 2.0s` | 閉 GOP `<= 15` フレーム | **Intra-frame（GOP = 1）必須** | `<= 4.0s` |
| ファイル容量上限 | なし（参考 256 GiB） | なし（参考 256 GiB） | **287 MiB** | なし（参考 100 GiB） | なし（参考 500 GiB） | **50 MiB** |
| 最大尺上限 | 43200s（12h） | 43200s（12h） | **600s（10min）** | なし（参考 14400s） | なし（参考 14400s） | なし（参考 3600s） |

### 定量計算・適合判定契約（`evaluateDeliveryBitrateBudget`）

1. **コンテナオーバーヘッドと予想ファイル容量（厳密単調増加保証）**:
   - コンテナ比率: `mp4: 0.015`（1.5%）、`mov: 0.020`（2.0%）、`mxf: 0.030`（3.0%）。
   - `payloadBitrateKbps = videoBitrateKbps + audioBitrateKbps`
   - `containerOverheadKbps = payloadBitrateKbps * containerOverheadRatio`
   - `totalBitrateKbps = payloadBitrateKbps + containerOverheadKbps`
   - `estimatedFileSizeMiB = (totalBitrateKbps * 1000 / 8) * durationSec / (1024 * 1024)`
   - 映像 / 音声 / コンテナ各内訳 MiB も同式で算出し、合計が `estimatedFileSizeMiB` と整合する。
   - **厳密単調性**: `durationSec > 0` を固定して `videoBitrateKbps` を増やすと、または `videoBitrateKbps > 0` を固定して `durationSec` を増やすと、`estimatedFileSizeMiB` が厳密単調増加する（丸め前の実数と高桁保持で同値潰れしない）。
2. **実効画素あたり情報量（Effective BPP）**:
   - `rawBpp = (videoBitrateKbps * 1000) / (width * height * fps)`
   - コーデック効率係数: `h264: 1.0`、`hevc: 1.55`、`av1: 1.90`、`xdcam_hd422: 0.85`、`prores_422_hq: 0.35`（イントラフレーム専用換算：フレーム間予測を行わないため、同係数で換算した `effectiveBpp` または基準比で判定）。
   - `effectiveBpp = rawBpp * codecEfficiencyFactor`
   - 閾値判定:
     - `effectiveBpp < 0.04`: `fail`（深刻なブロックノイズ領域）
     - `0.04 <= effectiveBpp < 0.07`: `warn`（画質密度低下・バンディング懸念）
     - 過剰ビットレート無駄判定: `effectiveBpp > maxEfficientBpp`（通常 `0.35`、ProRes は `0.85`）かつ推奨映像上限を超過 → `warn`（容量無駄警告）。
3. **GOP・音声・色深度・HDR・解像度／縦横比・容量・尺の確定閾値判定**:
   - `gopIntervalSec = gopFrames / fps`
   - ProRes で `gopFrames !== 1` → `fail`、XDCAM で `gopFrames > 15` または開放 GOP → `fail`、配信規格で `gopIntervalSec > maxGopSec` → `warn`（`> maxGopSec * 2` → `fail`）。
   - ラウドネス偏差 `lufsDelta = Math.abs(integratedLufs - targetLufs)`:
     - `lufsDelta > lufsTolerance` → `warn`、`lufsDelta > lufsTolerance * 2` → `fail`。
   - True Peak 超過 `truePeakDbtp > maxTruePeakDbtp` → `fail`。
   - ファイル容量上限超過（厳格上限あり規格）`estimatedFileSizeMiB > maxFileSizeMiB` → `fail`、`>= 90%` → `warn`。
   - 再生尺上限超過 `durationSec > maxDurationSec` → `fail`。
   - 必須 10-bit 規格で `bitDepth < 10` → `fail`、必須 HDR 規格で `colorTransfer === "sdr_bt709"` → `fail`。
   - 必須縦横比（`tiktok_reels_vertical`: 9:16 等）不整合 → `fail`、推奨解像度未満 → `warn`。
   - 必須音声方式（`prores_422_hq_master`: PCM）不一致 → `fail`。
   - 放送規格で非対応 FPS → `fail`。
   - **総合合否（`overallStatus`）**: `fail` 1 件以上 → `"fail"`、`fail` 0 件かつ `warn` 1 件以上 → `"warn"`、それ以外 → `"pass"`。

### 決定論的 6 種プロ納品見本

1. `yt_4k_master_pass`: YouTube 4K SDR（3840×2160, 30fps, H.264, 45 Mbps, AAC 320 kbps, 600s, GOP 30, 8-bit, SDR, -14.0 LUFS, -1.5 dBTP）→ **必ず `pass`**。
2. `yt_4k_hdr_10bit_pass`: YouTube 4K HDR（3840×2160, 30fps, HEVC, 55 Mbps, AAC 384 kbps, 300s, GOP 30, 10-bit, BT.2020 PQ, -14.0 LUFS, -1.5 dBTP）→ **必ず `pass`**。
3. `tiktok_short_pass`: TikTok / Reels 9:16（1080×1920, 30fps, H.264, 12 Mbps, AAC 192 kbps, 60s, GOP 30, 8-bit, SDR, -14.0 LUFS, -1.2 dBTP）→ **必ず `pass`**。
4. `broadcast_xdcam_pass`: 放送 XDCAM HD422（1920×1080, 29.97fps, XDCAM HD422, 50 Mbps, PCM 2304 kbps, MXF, 180s, 閉 GOP 15, 8-bit, SDR, -24.0 LUFS, -2.5 dBTP）→ **必ず `pass`**。
5. `low_bpp_gop_warn`: 低 BPP・長 GOP 警告テスト（YouTube 4K SDR, 3840×2160, 30fps, H.264, 14 Mbps［effectiveBpp ≈ 0.056］, AAC 256 kbps, 180s, GOP 90［3.0s > 2.0s］, 8-bit, SDR, -14.0 LUFS, -1.5 dBTP）→ **必ず `warn`**。
6. `size_loudness_hdr_fail`: 容量上限超過＋True Peak 超過＋10-bit 欠落破綻テスト（YouTube 4K HDR または Web/TikTok 複合 — `youtube_4k_hdr` では容量上限がないため、`tiktok_reels_vertical` ではなく `youtube_4k_hdr` なら 10-bit/HDR/True Peak/極低 BPP 違反になる点に注意。ここでは「容量上限超過＋True Peak 超過＋10-bit 欠落」を単一見本で確認するため、`size_loudness_hdr_fail` は `tiktok_reels_vertical` 上で容量上限超過（例: 287 MiB 超過）＋True Peak 超過（+0.5 dBTP）＋色深度 8-bit 未満は不可のため **`youtube_4k_hdr` かつ参考/任意容量上限ではなく、仕様として `size_loudness_hdr_fail` が必ず `fail` となり、かつ `file_size_over` / `true_peak_over` / `bit_depth_low` をすべて検査できるよう、ユーザー設定の任意カスタム容量上限 `customMaxFileSizeMiB`（例: 500 MiB）または `youtube_4k_hdr` の 8-bit + SDR + True Peak +0.5 dBTP + 再生尺超過/高ビットレート容量超過で 3 種すべて `fail` を同時発生させる**）→ **必ず `fail`**。

### リアルタイム SVG 可視化（2 種）

1. **容量内訳＆上限比較図**（`exportDeliveryBudgetComparisonSvg`）: 予想ファイル容量の映像 / 音声 / コンテナ内訳横積み上げバーと、プラットフォーム上限（またはカスタム上限）ライン・90% 警告ラインの視覚比較。
2. **画質密度（Effective BPP）＆ラウドネス／True Peak 適合ゲージ図**（`exportDeliveryQualityLoudnessSvg`）: Effective BPP メーター（0.04 危険域 / 0.07 警告域 / 適正域 / 過剰域）、LUFS 目標帯ゲージ、True Peak 上限ゲージを一体表示。

両図とも HEX 配色を直接解決し、`var(` / `url(` / `<clipPath` / `<script` / `on*=` を一切含めず、XML 5 文字エスケープおよび不正 XML 制御文字（`0xFFFE` / `0xFFFF` 等）除去により `DOMParser` で `parsererror` ゼロを保証する。

### 利用者シナリオ（S1〜S7）

- **S1（初期折りたたみ・通常操作・6 規格切替・6 見本検証）**:
  - 動画編集者が納品前 QC 画面を開いた直後、本パネルは初期折りたたみ状態であり `localStorage.setItem` / `removeItem` が 0 回であることを確認する。
  - パネルを展開すると 6 種のプロ納品先規格と 6 種の納品見本が操作でき、`yt_4k_master_pass`・`yt_4k_hdr_10bit_pass`・`tiktok_short_pass`・`broadcast_xdcam_pass` が `pass`、`low_bpp_gop_warn` が `warn`、`size_loudness_hdr_fail` が `fail`（容量超過・True Peak 超過・10-bit 欠落を含む）と正確に判定されることを確認する。
- **S2（厳密単調性・BPP・GOP・音量・色深度／HDR の定量連動）**:
  - `durationSec` または `videoBitrateKbps` を段階的に増加させると、`estimatedFileSizeMiB` が厳密に単調増加し、SVG 容量バーと内訳数値が即座に更新されることを確認する。
  - コーデックを `h264` → `hevc` → `av1` へ切り替えると同一ビットレートで `effectiveBpp` が効率係数比どおり上昇し、`prores_422_hq` で `gopFrames > 1` や `8-bit` / `aac` が `fail` になることを確認する。
- **S3（50 段 Undo/Redo・作品単位の可逆タグ付き分離永続化）**:
  - 複数回パラメータを変更したあと 50 段上限を超えた変更でも直近 50 段の Undo / Redo が正確に動作し、別 `projectId`（空文字・`"__default__"`・前後空白・汚染キー名含む）同士で設定と履歴が一切混線しないことを確認する。
  - 再読み込み（ハイドレーション）後に変更内容がそのまま復元されることを確認する。
- **S4（通常/隔離 2 キー分離・破損隔離・解除デッドロック回避・3 点ロールバック）**:
  - 通常キーと隔離キーを分離保存し、片方または両方が同時に破損しても他作品設定や既存データを巻き込まず起動時に安全に隔離・非破壊復元され、折りたたみ状態や親 `disabled={true}` 時でも隔離バナー（`role="alert"`）が可視維持されることを確認する。
  - `clearTopLevelCorruption()` 含む全書込経路で、書込例外やサイレントリードバック不一致が発生した際に両キー・メモリ（`buckets` / `corruptedRawCache` / `lastError = prevLastError`）が直前状態へ完全ロールバックされる（不在キーは `removeItem` 復元、再例外吸収）ことを確認する。
  - 確認モーダルによる隔離解除がリロード往復後も維持され、両キー同時破損時でも解除デッドロックを起こさないことを確認する。
- **S5（厳格 JSON 取込・4 形式書き出し・サニタイズ防御）**:
  - JSON スキャナが UTF-8 1 MiB 上限検査（BOM 除去前）、単一先頭 `\uFEFF` のみ除去、BOM のみ/二重 BOM/途中生・エスケープ `\uFEFF` 拒否、深さ 16 葉あり受理・17 拒否・未閉鎖深さ超過即拒否、10,000 ノード、キー短縮 5 種（`\b/\f/\n/\r/\t`）拒否、値 `\b/\f` 拒否（値の `\n/\r/\t` 復号許可）、孤立サロゲート・制御文字・重複復号キー・汚染キー 6 種（`\uXXXX` 含む）・末尾ゴミ・`1e309` 拒否・極深 JSON 非 StackOverflow を満たすことを確認する。
  - CSV（単一 BOM、パス先除去、`\t/\r/\n` 非スキップ・`0x0020`/`0x2060` スキップ、純負数のみ免除、`file://` 等ローカルパス単一パス除去、`https?://`/`v1.0`/`1/2` 保持）、Markdown（HTML 参照復号＋不可視除去最大 8 回反復、危険スキーム中和、コードフェンス無害化、fail-closed、`<` エスケープ、非有限 `"—"`）、SVG（HEX 解決、禁止要素/属性ゼロ、`0xFFFE`/`0xFFFF` 除去、`DOMParser` `parsererror` ゼロ）を確認する。
- **S6（UI 操作安全性・IME・モーダル・FileReader・blob ダウンロード）**:
  - 確認モーダルの同一バッチ 2 連打防止、LIFO Escape 積層、`window.addEventListener("keydown")` ゼロ、単一 `role="alert"` 排他＋`role="status"` を確認する。
  - `FileReader` 世代管理・`selectedFile` 先行退避・`WeakSet<FileReader>` 自己中断管理・`projectId` 同期照合・保護遷移中断・`onload` 再検査を確認する。
  - `blob:` URL 3 点検証・`try/finally`・不正 URL 非 revoke・失敗時既存アラート非上書き、ボタン＆select 両側キーボードガード（IME/repeat/修飾キー非遮断・`preventDefault()` 非呼出・`blockedKeyTargetRef`＋`consumeBlockedKeyClick`）、違反時入力欄 `aria-invalid`/`aria-describedby` を確認する。
- **S7（標準 3 画面幅 × 両テーマ表示品質・既存テスト非退行）**:
  - デスクトップ（1920×1080）・ノートPC（1280×800）・スマートフォン（390×844）のダーク／ライト両テーマでパネル展開時に水平はみ出し（`docOverflow: false`, `panelOverflow: false`）および 10px 未満フォント（`smallFonts: 0`）がゼロであることを実 Chrome で確認する。
  - 既存 `delivery-qc-1235.test.ts`・`pse-flash-qc-1319.test.ts` および本シナリオテスト `delivery-bitrate-budget-1381.test.ts` が React 19 `createRoot` + `<StrictMode>` + `act` 警告ゼロで全通過することを確認する。
