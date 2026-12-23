export type PhotoErrorCategory =
  | "missing_font"
  | "corrupt_or_missing_asset"
  | "permission_or_io"
  | "invalid_parameters"
  | "unknown";

export type PhotoOperationKind = "preview" | "histogram" | "eyedropper" | "export";

export interface PhotoErrorDiagnostic {
  category: PhotoErrorCategory;
  operation: PhotoOperationKind;
  title: string;
  reason: string;
  remediation: string;
  canRetry: boolean;
  rawMessage: string;
  errorCode?: string | null;
  missingFontName?: string | null;
  assetPath?: string | null;
}

export interface ExtractedBackendError {
  code: string | null;
  message: string;
}

const IMAGE_FILE_PATH_RE =
  /(?:[A-Za-z]:\\|\/|local:\/\/)[^\s'""「」()（）]+?\.(?:png|jpe?g|webp|psd|gif|bmp|tiff?|avif|svgz?)/i;
const QUOTED_PATH_RE = /['"「]([^'"」]+\.(?:png|jpe?g|webp|psd|gif|bmp|tiff?|avif|svgz?))['"」]/i;
const SINGLE_QUOTED_TARGET_RE = /['"]([^'"]+)['"]/;
const SEARCHED_LOCATION_RE = /探した場所:\s*([^）)]+)/;
const FONT_FAMILY_RE =
  /(?:Noto\s+(?:Sans|Serif)(?:\s+Mono)?(?:\s+CJK)?(?:\s+JP)?|Source\s+Han\s+(?:Sans|Serif)(?:\s+JP)?|Hiragino\s+[A-Za-z\s]+|Yu\s+(?:Gothic|Mincho)|IPA(?:ex)?(?:Gothic|Mincho)|Takao(?:Gothic|Mincho)|VL\s+Gothic|Meiryo|DejaVu\s+(?:Sans|Serif)(?:\s+Mono)?|Liberation\s+(?:Sans|Serif|Mono))/i;
const FONT_NAME_AFTER_LABEL_RE =
  /(?:font(?:_family|\s+family)?|書体|フォント)\s*[:=：]?\s*['"「]?([A-Za-z0-9\u3040-\u30ff\u4e00-\u9faf][A-Za-z0-9\u3040-\u30ff\u4e00-\u9faf\s\-_]{1,48})['"」]?/i;

function parseJsonErrorPayload(raw: string): ExtractedBackendError | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (typeof parsed.message === "string" && parsed.message.trim().length > 0) {
      return {
        code: typeof parsed.code === "string" ? parsed.code : null,
        message: parsed.message.trim(),
      };
    }
    if (parsed.error && typeof parsed.error === "object") {
      const nested = parsed.error as Record<string, unknown>;
      if (typeof nested.message === "string" && nested.message.trim().length > 0) {
        return {
          code: typeof nested.code === "string" ? nested.code : null,
          message: nested.message.trim(),
        };
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Extracts `{ code, message }` from JS `Error`, Tauri Specta `AppError` plain objects
 * (`{ code, message }`), nested error wrappers, or raw strings.
 */
export function extractRawBackendError(err: unknown): ExtractedBackendError {
  if (err instanceof Error) {
    const parsed = parseJsonErrorPayload(err.message);
    if (parsed) return parsed;
    const maybeCode =
      "code" in err && typeof (err as { code?: unknown }).code === "string"
        ? (err as { code: string }).code
        : null;
    return { code: maybeCode, message: err.message.trim() };
  }

  if (typeof err === "string") {
    const parsed = parseJsonErrorPayload(err);
    if (parsed) return parsed;
    return { code: null, message: err.trim() };
  }

  if (err && typeof err === "object") {
    const record = err as Record<string, unknown>;
    if (typeof record.message === "string" && record.message.trim().length > 0) {
      const parsed = parseJsonErrorPayload(record.message);
      if (parsed) {
        return {
          code: typeof record.code === "string" ? record.code : parsed.code,
          message: parsed.message,
        };
      }
      return {
        code: typeof record.code === "string" ? record.code : null,
        message: record.message.trim(),
      };
    }
    if (record.error && typeof record.error === "object") {
      const nested = extractRawBackendError(record.error);
      if (nested.message) return nested;
    }
    if (typeof record.error === "string" && record.error.trim().length > 0) {
      return extractRawBackendError(record.error);
    }
    if (typeof record.reason === "string" && record.reason.trim().length > 0) {
      return {
        code: typeof record.code === "string" ? record.code : null,
        message: record.reason.trim(),
      };
    }
  }

  return { code: null, message: "" };
}

export function extractBackendErrorMessage(err: unknown, fallback = "操作に失敗しました"): string {
  const extracted = extractRawBackendError(err);
  return extracted.message.length > 0 ? extracted.message : fallback;
}

/**
 * Translates raw English backend/client operation errors into natural Japanese
 * without exposing internal IDs or raw English exception messages to users.
 */
export function formatUserFacingOperationError(
  rawMessage: string,
  fallback = "操作に失敗しました。対象の状態を確認してから再度お試しください。",
): string {
  const trimmed = rawMessage.trim();
  if (!trimmed) return fallback;

  if (/is not a shape layer/i.test(trimmed)) {
    return "選択中のレイヤーは図形レイヤーではないため、図形サイズを変更できませんでした。";
  }
  if (/is not a text layer/i.test(trimmed)) {
    return "選択中のレイヤーは文字レイヤーではないため、文字設定を変更できませんでした。";
  }
  if (/is locked and cannot be updated/i.test(trimmed)) {
    return "ロック中のレイヤーは変更できません。ロックを解除してから操作してください。";
  }
  if (/^Layer not found:/i.test(trimmed)) {
    return "対象のレイヤーが見つかりませんでした。レイヤー一覧から選び直してください。";
  }
  if (/Shape layer width_px must be within/i.test(trimmed)) {
    return "図形の幅は 1〜16384px の範囲で指定してください。";
  }
  if (/Shape layer height_px must be within/i.test(trimmed)) {
    return "図形の高さは 1〜16384px の範囲で指定してください。";
  }
  if (/Shape layer must specify at least fill_hex or stroke_hex/i.test(trimmed)) {
    return "図形には「塗り」または「線・縁取り」のいずれかを有効にしてください。";
  }
  if (/Text layer content must not be empty/i.test(trimmed)) {
    return "文字レイヤーの本文を 1 文字以上入力してください。";
  }
  if (/Text layer font_family must not be empty/i.test(trimmed)) {
    return "文字レイヤーの書体を指定してください。";
  }
  if (/^Project not found:/i.test(trimmed)) {
    return "プロジェクトが見つかりませんでした。プロジェクトを開き直してください。";
  }
  if (/^Track not found:/i.test(trimmed) || /^Subtitle track not found:/i.test(trimmed)) {
    return "対象のトラックが見つかりませんでした。";
  }
  if (/^Clip not found:/i.test(trimmed)) {
    return "対象のクリップが見つかりませんでした。クリップを選び直してください。";
  }
  if (/^Keyframe not found:/i.test(trimmed)) {
    return "対象のキーフレームが見つかりませんでした。";
  }
  if (/Split timestamp must fall strictly inside clip/i.test(trimmed)) {
    return "分割位置はクリップの内側に合わせてください。";
  }
  if (/Trimmed clip duration must be positive/i.test(trimmed)) {
    return "クリップの長さは 0 より大きい値を指定してください。";
  }
  if (/Cannot place media clip on subtitle track/i.test(trimmed)) {
    return "字幕トラックには映像・音声クリップを配置できません。";
  }
  if (/Incompatible track kind for clip move/i.test(trimmed)) {
    return "種類の異なるトラックへはクリップを移動できません。";
  }
  if (/Blend mode applies to video track clips only/i.test(trimmed)) {
    return "合成モードは映像トラックのクリップにのみ設定できます。";
  }

  // If the message already contains Japanese characters, preserve it as-is.
  if (/[\u3040-\u30ff\u4e00-\u9faf]/.test(trimmed)) {
    return trimmed;
  }

  return fallback;
}

function extractMissingFontName(message: string): string | null {
  const known = FONT_FAMILY_RE.exec(message);
  if (known) return known[0].trim();

  const labeled = FONT_NAME_AFTER_LABEL_RE.exec(message);
  if (labeled?.[1]) {
    const candidate = labeled[1].trim();
    if (
      candidate.length > 0 &&
      !/^(?:が見つかりません|がありません|not found|missing|file|library|cache)$/i.test(candidate)
    ) {
      return candidate;
    }
  }
  return null;
}

function extractAssetPath(message: string): string | null {
  const quotedImage = QUOTED_PATH_RE.exec(message);
  if (quotedImage?.[1]) return quotedImage[1].trim();

  const rawImagePath = IMAGE_FILE_PATH_RE.exec(message);
  if (rawImagePath?.[0]) return rawImagePath[0].trim();

  if (
    /layer image|reading|decode|open failed|psd|asset|画像|ファイル/i.test(message) &&
    SINGLE_QUOTED_TARGET_RE.test(message)
  ) {
    const quoted = SINGLE_QUOTED_TARGET_RE.exec(message);
    if (quoted?.[1]) return quoted[1].trim();
  }

  return null;
}

function operationTargetLabel(operation: PhotoOperationKind): string {
  switch (operation) {
    case "preview":
      return "確認用表示";
    case "histogram":
      return "色の分布（ヒストグラム）";
    case "eyedropper":
      return "スポイトの色取得";
    case "export":
      return "作品の書き出し";
  }
}

function isMissingFontError(lower: string, message: string): boolean {
  return (
    message.includes("書体") ||
    message.includes("フォント") ||
    lower.includes("fonts-noto-cjk") ||
    lower.includes("shitateya_font_dirs") ||
    lower.includes("font file could not be") ||
    lower.includes("font library") ||
    lower.includes("font cache") ||
    lower.includes("font not found") ||
    lower.includes("missing font") ||
    lower.includes("no font") ||
    lower.includes("glyph")
  );
}

function isCorruptOrMissingAssetError(
  code: string | null,
  lower: string,
  message: string,
  assetPath: string | null,
): boolean {
  if (
    lower.includes("failed to decode layer image") ||
    lower.includes("image decoder panicked") ||
    lower.includes("failed to decode in-memory layer image") ||
    lower.includes("format detection failed") ||
    lower.includes("open failed") ||
    lower.includes("corrupt") ||
    lower.includes("truncated") ||
    lower.includes("invalid image") ||
    lower.includes("unsupported image") ||
    lower.includes("decoding error") ||
    lower.includes("psd") ||
    message.includes("壊れた画像") ||
    message.includes("画像ファイル") ||
    message.includes("画像を読み込め") ||
    message.includes("画像が見つかりません")
  ) {
    return true;
  }

  // Only treat SVG/vector keywords as corrupt/missing asset errors when they are NOT
  // permission/I/O or unrelated coordinate/bounds errors, and when the message reflects
  // an actual SVG validation, security rejection, decode, format, size, or compression issue.
  const isSvgAssetError =
    (lower.includes("svg") || lower.includes("svgz") || message.includes("ベクター")) &&
    !isPermissionOrIoError(code, lower, message) &&
    (lower.includes("decode") ||
      lower.includes("inspect") ||
      lower.includes("parse") ||
      lower.includes("invalid") ||
      lower.includes("script") ||
      lower.includes("entity") ||
      lower.includes("dtd") ||
      lower.includes("xml") ||
      lower.includes("data:") ||
      message.includes("読み込め") ||
      message.includes("解析") ||
      message.includes("認識でき") ||
      message.includes("拡張子") ||
      message.includes("圧縮形式") ||
      message.includes("非対応") ||
      message.includes("上限") ||
      message.includes("許可されていません") ||
      message.includes("セキュリティ") ||
      message.includes("不正") ||
      message.includes("空です"));
  if (isSvgAssetError) {
    return true;
  }

  if (
    (code === "not_found" ||
      lower.includes("no such file") ||
      lower.includes("enoent") ||
      lower.includes("not found") ||
      message.includes("見つかりません")) &&
    (assetPath !== null ||
      lower.includes("image") ||
      lower.includes("asset") ||
      lower.includes("layer") ||
      message.includes("画像") ||
      message.includes("素材"))
  ) {
    return true;
  }

  return false;
}

function isPermissionOrIoError(code: string | null, lower: string, message: string): boolean {
  if (code === "io_error") return true;
  return (
    lower.includes("create dir failed") ||
    lower.includes("write image failed") ||
    lower.includes("permission denied") ||
    lower.includes("eacces") ||
    lower.includes("eperm") ||
    lower.includes("read-only file system") ||
    lower.includes("no space left") ||
    lower.includes("enospc") ||
    lower.includes("disk full") ||
    lower.includes("is a directory") ||
    message.includes("書き込み権限") ||
    message.includes("保存先") ||
    message.includes("ディスク容量")
  );
}

function isInvalidParametersError(code: string | null, lower: string, message: string): boolean {
  if (code === "invalid_input") return true;
  return (
    lower.includes("export output path must not be empty") ||
    lower.includes("outside rendered canvas") ||
    lower.includes("pixel buffer length") ||
    lower.includes("does not match") ||
    lower.includes("invalid request") ||
    lower.includes("invalid spec") ||
    message.includes("1px 以上") ||
    message.includes("範囲外")
  );
}

/**
 * Pure classifier that turns raw backend / IPC / image load errors into
 * actionable Japanese diagnostics for Photo preview, histogram, eyedropper, and export.
 */
export function classifyPhotoError(
  err: unknown,
  operation: PhotoOperationKind,
): PhotoErrorDiagnostic {
  const extracted = extractRawBackendError(err);
  const rawMessage = extracted.message;
  const code = extracted.code;
  const lower = rawMessage.toLowerCase();
  const targetLabel = operationTargetLabel(operation);

  // 1. Missing or unreadable font
  if (isMissingFontError(lower, rawMessage)) {
    const missingFontName = extractMissingFontName(rawMessage);
    const searchedLocation = SEARCHED_LOCATION_RE.exec(rawMessage)?.[1]?.trim() ?? null;

    const titleByOp: Record<PhotoOperationKind, string> = {
      preview: "書体が見つからず確認用表示を描画できません",
      histogram: "書体が見つからず色の分布（ヒストグラム）を計算できません",
      eyedropper: "書体が見つからずスポイトで色を取得できません",
      export: "書体が見つからず作品を書き出せません",
    };

    const detailParts: string[] = [];
    if (missingFontName) {
      detailParts.push(`指定された書体「${missingFontName}」を描画できませんでした。`);
    } else if (rawMessage.includes("Font file could not be")) {
      detailParts.push(`書体ファイルの読み込みまたは解析に失敗しました（${rawMessage}）。`);
    } else {
      detailParts.push("文字レイヤーを描くために必要な日本語書体が端末に見つかりません。");
    }
    if (searchedLocation) {
      detailParts.push(`探索先: ${searchedLocation}`);
    } else if (rawMessage && !missingFontName && !rawMessage.includes("Font file could not be")) {
      detailParts.push(`詳細: ${rawMessage}`);
    }

    return {
      category: "missing_font",
      operation,
      title: titleByOp[operation],
      reason: detailParts.join(" "),
      remediation:
        "Ubuntu / Linux 環境では端末で「sudo apt install fonts-noto-cjk」を実行して日本語書体を導入するか、テキストレイヤーの書体を導入済みの書体へ変更してください。導入後はアプリを再起動せずに「再読み込み」を押すとそのまま作業を続けられます。",
      canRetry: true,
      rawMessage,
      errorCode: code,
      missingFontName,
      assetPath: null,
    };
  }

  // 2. Corrupt or missing image asset
  const assetPath = extractAssetPath(rawMessage);
  if (isCorruptOrMissingAssetError(code, lower, rawMessage, assetPath)) {
    const titleByOp: Record<PhotoOperationKind, string> = {
      preview: "画像素材を読み込めず確認用表示を描画できません",
      histogram: "画像素材を読み込めず色の分布（ヒストグラム）を計算できません",
      eyedropper: "画像素材を読み込めずスポイトで色を取得できません",
      export: "画像素材を読み込めず作品を書き出せません",
    };

    const isMissingFile =
      lower.includes("no such file") ||
      lower.includes("enoent") ||
      lower.includes("not found") ||
      messageContainsMissing(rawMessage);

    const reason = assetPath
      ? isMissingFile
        ? `画像ファイル「${assetPath}」が見つかりません（移動または削除された可能性があります）。`
        : `画像ファイル「${assetPath}」の読み込みに失敗しました。ファイルが破損しているか、未対応の形式です（詳細: ${rawMessage}）。`
      : `画像素材の読み込みまたはデコードに失敗しました（詳細: ${rawMessage}）。`;

    return {
      category: "corrupt_or_missing_asset",
      operation,
      title: titleByOp[operation],
      reason,
      remediation:
        "対象の画像ファイルが存在し破損していないか確認してください。別の画像ビューアで PNG / JPEG / WebP として保存し直して再読み込みするか、該当レイヤーを非表示・削除してから「再読み込み」を押すと作業を続けられます。",
      canRetry: true,
      rawMessage,
      errorCode: code,
      missingFontName: null,
      assetPath,
    };
  }

  // 3. Permission / I/O error
  if (isPermissionOrIoError(code, lower, rawMessage)) {
    const titleByOp: Record<PhotoOperationKind, string> = {
      preview: "ファイルの読み書きに失敗し確認用表示を描画できません",
      histogram: "ファイルの読み書きに失敗し色の分布を計算できません",
      eyedropper: "ファイルの読み書きに失敗しスポイトで色を取得できません",
      export: "保存先への書き込みに失敗し作品を書き出せません",
    };

    return {
      category: "permission_or_io",
      operation,
      title: titleByOp[operation],
      reason: `ファイルのアクセスまたは書き込みが拒否されました（詳細: ${rawMessage}）。`,
      remediation:
        "保存先フォルダの書き込み権限やディスク空き容量を確認するか、ホームディレクトリ配下など別の保存先を選んでから再度実行してください。",
      canRetry: true,
      rawMessage,
      errorCode: code,
      missingFontName: null,
      assetPath,
    };
  }

  // 4. Invalid parameters / out-of-range coordinates
  if (isInvalidParametersError(code, lower, rawMessage)) {
    const isSampleOutOfBounds = lower.includes("outside rendered canvas");
    return {
      category: "invalid_parameters",
      operation,
      title: isSampleOutOfBounds
        ? "キャンバス外の位置はスポイトで色を取得できません"
        : `${targetLabel}の設定値が有効範囲外です`,
      reason: rawMessage || "指定されたパラメータまたは座標が有効範囲外です。",
      remediation: isSampleOutOfBounds
        ? "キャンバス内の画像領域をクリックして色を取得してください。"
        : "出力ファイル名・キャンバス寸法・クロップ範囲などの設定を確認してから再度実行してください。",
      canRetry: true,
      rawMessage,
      errorCode: code,
      missingFontName: null,
      assetPath: null,
    };
  }

  // 5. Fallback unknown error (never silent blank or opaque generic message without guidance)
  const titleByOp: Record<PhotoOperationKind, string> = {
    preview: "確認用表示の描画に失敗しました",
    histogram: "色の分布（ヒストグラム）の計算に失敗しました",
    eyedropper: "スポイトの色取得に失敗しました",
    export: "作品の書き出しに失敗しました",
  };

  return {
    category: "unknown",
    operation,
    title: titleByOp[operation],
    reason: rawMessage
      ? `処理中にエラーが発生しました（詳細: ${rawMessage}）。`
      : "描画エンジンから結果を取得できませんでした。書体や画像素材の状態を確認してください。",
    remediation:
      "文字レイヤーの書体や画像レイヤーのファイル状態を確認し、問題を取り除いたうえで「再読み込み」を押してください。",
    canRetry: true,
    rawMessage,
    errorCode: code,
    missingFontName: null,
    assetPath,
  };
}

function messageContainsMissing(message: string): boolean {
  return message.includes("見つかりません") || message.includes("存在しません");
}

export function photoErrorCategoryLabel(category: PhotoErrorCategory): string {
  switch (category) {
    case "missing_font":
      return "書体不足";
    case "corrupt_or_missing_asset":
      return "画像素材エラー";
    case "permission_or_io":
      return "保存・入出力エラー";
    case "invalid_parameters":
      return "設定・座標エラー";
    case "unknown":
      return "描画エラー";
  }
}

export function formatPhotoDiagnosticSummary(diagnostic: PhotoErrorDiagnostic): string {
  return `原因: ${diagnostic.reason}\n対処: ${diagnostic.remediation}`;
}
