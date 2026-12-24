# 利用者シナリオ: 波形ワープマーカー・音程非依存タイムストレッチ＆尺非依存ピッチシフトスタジオ

- 関連 Issue: #1310
- 対象画面: 音声ワークスペース（Audio / Fairlight DSP ラック「空間リバーブ・エコー・音程・左右定位」末尾「波形伸縮・音程スタジオ」）
- 今回のスコープと境界（本 PR は `Closes #1310` で解決確定させる）:
  - **本 PR の責務**: 6 種用途別見本、2 方式アルゴリズム切替（波形類似重ね合わせ WSOLA / 位相ロック周波数解析）、音程非依存タイムストレッチ（再生速度倍率 `0.25x〜4.0x`）・尺非依存ピッチシフト（`±24` 半音＋`±50` セント微調整）、フォルマント保護・トランジェント保護・ステレオ定位モード・窓サイズ・原音／処理後（Dry/Wet）ミックス、単調増加制約付きワープマーカー（最大 32 点）の追加・移動・削除・リセット、決定論的テスト波形による処理前後波形比較 SVG・倍音シフト／音程遷移グラフ SVG・算出指標カード、4 形式書き出し（JSON / CSV / Markdown / SVG）、厳格 JSON 検証・確認モーダル付き再読込、`FileReader` 安全制御、50 段 Undo/Redo、スコープ分離永続化（`projectId`＋`trackId` / `clipScopeKey`）、未ハイドレート保護、3 点ロールバック、トップレベル破損読取専用保護＋スコープ単位隔離（`__quarantined`）＋UI 明示解除、単一 `role="alert"` 排他制御、LIFO Escape 制御、テーマ規約、3 解像度（ダーク／ライト）対応。
  - **ZERO-RUST 境界とシミュレーション明示**: Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は一切変更しない。フロントエンド完結の純粋計算エンジンと決定論的テスト波形による可視化であり、UI・書き出しレポート内に **「ローカル比較シミュレーション（実音声レンダリング非接続）」** であることを明示する。
  - **既存契約の非退行**: `AudioSpatialPitchPanel.tsx` への変更は末尾への初期折りたたみ統合のみ（最小配線 2〜8 行）とし、既存の `AudioSpatialPitchPanel` 関連シナリオ（`fairlight-spatial-ui-352` / `audio-spatial-presets-741` / `speedramp-spatial-qa-1189` / `fairlight-audio-panels-qa-768` / `theme-contrast-552`）および初期折りたたみ時 `localStorage.setItem` 0 回契約を一切破壊しない。

## 用語・数値定義（一意化）

- **再生速度倍率（`timeStretchRatio`: `0.25..4.0`）**:
  - `> 1.0` は高速化（出力尺を**短縮**）。例: `1.5x` は元尺の `2/3`（約 `0.667` 倍）の尺。
  - `< 1.0` は低速化（出力尺を**延長**）。例: `0.5x` は元尺の `2.0` 倍の尺。
  - `1.0` は等速（出力尺＝元尺）。
  - 基準出力尺: `baseOutputDurationSec = sourceDurationSec / timeStretchRatio`。
- **ワープマーカー局所伸縮率（`evaluateLocalStretchRate`）**:
  - 各区間の `localSpeedRate = ΔsourceTimeSec / ΔtargetTimeSec`（`> 1.0` で局所高速・短縮、`< 1.0` で局所低速・延長）を返す。
  - マーカー順序制約: 全マーカーは `0 <= sourceTimeSec <= sourceDurationSec` かつ `0 <= targetTimeSec <= sourceDurationSec * 4.0` の有限値とし、`sourceTimeSec` 狭義単調増加（重複・逆転拒否）かつ `targetTimeSec` 狭義単調増加（重複・交差拒否）とする。ロック済み（`locked: true`）マーカーは削除・直接移動を拒否する（ロック解除後に編集可能）。
- **最終出力尺**:
  - マーカーなしの場合: `baseOutputDurationSec`。
  - マーカーありの場合: 最終マーカーの `sourceTimeSec === sourceDurationSec` なら最終マーカーの `targetTimeSec`、未満なら `last.targetTimeSec + (sourceDurationSec - last.sourceTimeSec) / timeStretchRatio`（`last.targetTimeSec` より必ず大きい単調連続終端）。
- **音程移調量**:
  - `totalCents = pitchShiftSemitones * 100 + fineCents`（`-2450..2450` セント）
  - `pitchRatio = 2 ^ (totalCents / 1200)`（440Hz 基準の移調先周波数 `440 * pitchRatio` Hz）

## シナリオ 1: 6 種用途別見本と独立パラメータ・比較可視化・算出指標

1. 音声ワークスペースの DSP ラックで「空間リバーブ・エコー・音程・左右定位」を開き、末尾に初期折りたたみで配置された「波形伸縮・音程スタジオ」を展開する。
   - **初期折りたたみ時は `localStorage.setItem` を 0 回**とし、既存ラックのレイアウトや操作契約に影響を与えない。
   - 折りたたみ状態でも、破損復旧・隔離通知がある場合はヘッダー付近で確認できる。
   - ヘッダー付近に「ローカル比較シミュレーション」の前提表示を確認できる。
2. 以下の 6 種用途別見本をワンクリックで切り替えられ、パラメータ・処理前後波形比較 SVG・音程遷移グラフ SVG・算出指標カードが即座に更新されることを確認する。手動調整後は見本表示が「カスタム」へ遷移する。
   - `narration_fit`（ナレーション尺合わせ）: WSOLA・`1.15x`・`0st`・`0c`
   - `adr_lipsync`（アフレコ微調整）: WSOLA・`0.92x`・`0st`・`0c`・マーカー連動
   - `bgm_transpose`（BGM キー変更）: 位相ロック・`1.0x`・`+3st`・`0c`
   - `slowmo_cinematic`（スローモーション演出）: 位相ロック・`0.5x`・`0st`・`0c`・高トランジェント保護
   - `fast_digest`（倍速ダイジェスト）: WSOLA・`1.5x`・`0st`・`0c`
   - `voice_character`（声質チェンジ）: 位相ロック・`1.0x`・`-5st`・`0c`・高フォルマント保護
3. 以下の独立パラメータを変更し、それぞれ算出指標と SVG 図表へ反映されることを確認する。
   - アルゴリズム: `phase_vocoder_locked`（位相ロック周波数解析） / `wsola`（波形類似重ね合わせ）
   - `timeStretchRatio`: `0.25..4.0`
   - `pitchShiftSemitones`: `-24..24`、`fineCents`: `-50..50`
   - `formantPreservePct`: `0..100`、`transientSensitivityPct`: `0..100`
   - `stereoCoherenceMode`: `linked_ms` / `phase_locked` / `independent`
   - `windowSize`: `1024 | 2048 | 4096`
   - `dryWetPct`: `0..100`
   - `sourceDurationSec`: `0.5..3600`
4. 算出指標（出力尺・音程倍率・総セント差・基準音 440Hz→移調先周波数・最小／最大局所伸縮率・トランジェント保護度・ステレオ定位保持度・クリッピング危険フラグ）は全数値 `Number.isFinite` かつ `-0` 正規化され、`NaN`/`±Infinity` を一切漏洩させない。
   - `dryWetPct === 0` のとき処理後比較波形は元波形と一致する（ゼロ条件）。
   - `timeStretchRatio === 1.0 && pitchShiftSemitones === 0 && fineCents === 0 && markers.length === 0` のとき音程倍率 `1.000`・総セント差 `0`・出力尺＝元尺となる。
5. 一時的な無効入力（空文字・`"-"`・`"NaN"`・`"Infinity"`・範囲外）は該当欄の `aria-invalid="true"` と単一 `role="alert"` で通知し、直前の正常値を維持する。正常値入力・`blur`・見本切替・Undo/Redo・読込確定・スコープ切替時には古い無効状態が残留しない。

## シナリオ 2: ワープマーカー編集と単調増加・交差防止制約

1. 最大 32 点のワープマーカー（`{ id, sourceTimeSec, targetTimeSec, label, locked }`）を追加・移動・ロック切替・削除・リセットできる。
2. 追加・移動時に以下の違反は拒否され、既存マーカー・履歴・永続データは変更されない。
   - 33 点目の追加（上限超過）
   - `sourceTimeSec` が範囲外（`< 0` または `> sourceDurationSec`）または非有限
   - `targetTimeSec` が範囲外（`< 0` または `> sourceDurationSec * 4.0`）または非有限
   - 既存マーカーと同一 `sourceTimeSec` または同一 `targetTimeSec`（重複）
   - 隣接マーカーとの順序逆転・交差（`sourceTimeSec` 昇順と `targetTimeSec` 昇順が同時に成立しない）
   - ロック済みマーカーの削除または時間移動（ロック解除後に可能）
3. 区分線形時間写像 `mapSourceToTargetTime` は単調増加かつ端点連続であり、`evaluateLocalStretchRate` は全区間で正の有限値を返す。
4. マーカー追加・移動・削除・リセットはすべて 50 段 Undo/Redo 対象となり、波形比較 SVG 上のマーカー位置・最小／最大局所伸縮率・出力尺が即座に更新される。

## シナリオ 3: 50 段 Undo/Redo・スコープ分離永続化・3 点ロールバック・隔離と明示解除

1. 50 段のメモリ内 Undo/Redo を持ち、51 段目で最古履歴を押し出す。新規編集時に Redo 履歴を破棄する。同一値 no-op・バリデーション拒否・確認モーダル Cancel は履歴を消費しない。リロード後の復元対象は各スコープの現在状態のみとする。
2. `scopeKey`（`projectId`＋`trackId` / `clipScopeKey`）ごとに `localStorage` 内で状態・Undo/Redo 履歴・通知・ドラフト・確認モーダルを完全分離する。
   - 内部マップは `Map` と `Object.create(null)` および `Object.hasOwn` を使用し、汚染キー（`__proto__` / `constructor` / `prototype` / `toString` / `hasOwnProperty` / `valueOf`）を渡してもプロトタイプ汚染や誤動作を起こさない。
3. 未ハイドレート／SSR／`localStorage` ゲッターまたは `getItem` 例外（`SecurityError` 等）時は `if (!storage) return;` で早期復帰し、`hydrated = true` へ誤遷移しない。
4. **単一パック上限（1 MiB / 10,000 nodes / depth 16）**と**合算ストレージ上限（4 MiB / 100,000 nodes / depth 16）**を厳密に分離し、合算上限は読込時と書込前の両方で検査する。
5. **トップレベル破損（`readOnlyCacheCorrupted`）**と**スコープ単位破損（`__quarantined`）**を分離する。
   - トップレベル破損時は元生データを一切破壊せず読取専用保護し、通常書込をブロックする。
   - 個別スコープ破損時は対象スコープのみを無汚染 `__quarantined` に隔離し、健全な他スコープは読み書き可能かつ他スコープ保存後も `__quarantined` を保持する。隔離中スコープへの通常書込はブロックする。
   - UI の「隔離／破損を解除」操作（確認モーダル経由）を実行したときのみ明示解除して既定状態へ復帰する。**トップレベル破損の解除失敗時（容量不足・書込例外・読み戻し不一致）は、メモリ状態・Undo/Redo 履歴・ストレージ（元破損生バイト保持）の 3 点を完全にロールバック**する。
6. 連続読取（React `<StrictMode>` 二重評価含む）でも単一 `role="alert"` が維持され、`info` 通知時は `role="status"` へ排他的に切り替わる。

## シナリオ 4: 4 形式書き出し・厳格 JSON 読込・`FileReader` 安全制御・確認モーダル

1. **JSON 書き出し＆確認モーダル付き再読込**:
   - 厳格 O(N) 事前スキャン（`JSON.parse` 前）で、UTF-8 `1,048,576` B 受理 / `1,048,577` B 拒否、depth `16` 受理 / `17` 拒否、nodes `10,000` 受理 / `10,001` 拒否、先頭 BOM・孤立サロゲート（生／`\uXXXX`）・重複復号キー・制御文字キー・汚染キー（部分エスケープ含む）・末尾カンマ・先頭ゼロ数値・オーバーフロー数値をすべて拒否する。
   - 検証通過後に確認モーダルを開き、`Cancel` で完全不変・再オープン後の再確定が正常、`Confirm` で原子反映（同一確認アクションへの別 `nativeEvent` 2 連打は `WeakSet<ConfirmAction>` で単回実行）する。
   - モーダル表示中のみ `registerModalEscapeHandler`（LIFO スタック）へ登録し、多重登録は最前面から閉じる。通常時・閉鎖時・スコープ切替時・アンマウント時は `hasActiveModalEscapeHandler() === false` とする（`window.addEventListener("keydown")` は使用しない）。
2. **`FileReader` 安全制御**:
   - 0B・上限超過（`1,048,577` B）検査**より前**に進行中の `abortActiveReader()` を実行する。
   - UTF-8 `1,048,576` B 受理 / `1,048,577` B 拒否、0B / BOM のみ / 非文字列 / 復号後 UTF-8 バイト長超過を拒否する。
   - 競合・スコープ切替・パネル閉鎖・`disabled` 化・アンマウントで進行中リーダーを `abort()` し、自己 `abort` は無通知・外部 `onabort` はエラー通知へ分離し、遅着結果は完全無視する。
3. **CSV / Markdown / SVG 書き出しと `blob:` URL 3 点検証**:
   - CSV: 先頭単一 BOM、RFC 4180 エスケープ、混入 BOM・不可視先頭空白（NBSP / 全角空白 `\u3000` / ゼロ幅 `\u200B-\u200D` / 改行 / 制御文字 / `\t` / `\r` 非スキップ）をまたぐ数式開始文字防御、純負数保持、単一パス正規表現によるローカルパス除去（先頭 `https?://...` 保護・後続 `v1.0` / `1/2` 保持）、非有限値 `"—"`。
   - Markdown: 先パス除去→不可視文字混入危険スキーム（`java\uFEFFscript:`・`javascript\u200B:`・`data:`・`vbscript:`・`file:`）遮断→単一パスでの記号エスケープ（`\` `|` `<` `>` `[` `]` `(` `)` `` ` `` `*` `_`）・内部マーカー非二重エスケープ・改行無害化・非有限値 `"—"`。
   - SVG: 全色を HEX 解決（`var(--...)` 残留ゼロ・外部参照ゼロ）、XML 無効制御文字除去＋エスケープ、有限正数 `viewBox`、処理前後波形比較・倍音遷移グラフを含む。
   - `blob:` URL は `typeof === "string"`・`startsWith("blob:")`・空白なし非空かつ `new URL(url).protocol === "blob:"` の 3 点検証を行い、`anchor` 取り外しを含む `try/finally` で回収、失敗時は成功通知を抑止、アンマウント時に全残存資源を回収する。

## シナリオ 5: キーボード防御・テーマ規約・本物 DOM 検証・3 サイズ両テーマ確認

1. ボタン上の `Enter` / `" "` は IME（`isComposing` / `keyCode === 229`）・`repeat`・`altKey`・`ctrlKey`・`metaKey` で `e.preventDefault()` 抑止し、`Ctrl+S` / `Alt+1` / `Cmd+S` を遮断しない。`disabled` 時は `onClick` / `onKeyDown` 双方をガードする。
2. テーマは `src/styles/theme.css` 定義済み CSS 変数のみ使用し、ハードコード色・`rgba(`・`10px` 未満文字・小数 px・`disabled:opacity-*`（`disabled:opacity-100` 含む）・`opacity-(30|40|45|50|60|70|80|95)`・`truncate`・`maxLength=`・`bg|border|text-(white|black)` を一切使用しない。
3. 自動テストは `if (typeof document === "undefined") return;` を禁止し、ゼロ依存 `MiniDoc` / `MiniElement` ハーネス＋本物の React 19 `createRoot` + `<StrictMode>` で全契約を実実行検証する。
4. 実 Chrome にてダーク／ライト双方の 3 サイズ（`1920×1080`・`1280×800`・`390×844`）展開状態で `docOverflow: false`・`panelOverflow: false`・`smallFonts: 0` を確認する。
