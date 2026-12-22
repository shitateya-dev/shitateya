#!/usr/bin/env bash
set -euo pipefail

# Fetches (or stages from SHITATEYA_FFMPEG_BUNDLE_DIR) static macOS arm64
# `ffmpeg` and `ffprobe` sidecar binaries into `src-tauri/binaries/` for
# bundling inside `Shitateya.app/Contents/MacOS/`.
#
# Default upstream archive:
#   kiimelon/FFmpeg-arm-silicon v0.5.0 (FFmpeg 8.1, GPLv3 static build, zero
#   non-system dylib dependencies, includes libx264, aac, png, drawtext, xfade).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
OUT_DIR="${REPO_ROOT}/src-tauri/binaries"
TARGET_TRIPLE="${SHITATEYA_TARGET_TRIPLE:-aarch64-apple-darwin}"

FFMPEG_RELEASE_URL="${SHITATEYA_MACOS_FFMPEG_URL:-https://github.com/kiimelon/FFmpeg-arm-silicon/releases/download/0.5.0/FFmpeg-arm-silicon-Tools-20260424.zip}"
FFMPEG_RELEASE_SHA256="${SHITATEYA_MACOS_FFMPEG_SHA256:-7262b3ff400c0e88235647d99ab79067010694f059c4aa8af0bb0c43a951b2fc}"

mkdir -p "${OUT_DIR}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

FFMPEG_DEST="${OUT_DIR}/ffmpeg-${TARGET_TRIPLE}"
FFPROBE_DEST="${OUT_DIR}/ffprobe-${TARGET_TRIPLE}"

if [[ -n "${SHITATEYA_FFMPEG_BUNDLE_DIR:-}" ]]; then
  echo "Staging bundled FFmpeg/FFprobe from ${SHITATEYA_FFMPEG_BUNDLE_DIR}..."
  if [[ ! -f "${SHITATEYA_FFMPEG_BUNDLE_DIR}/ffmpeg" || ! -f "${SHITATEYA_FFMPEG_BUNDLE_DIR}/ffprobe" ]]; then
    echo "Error: SHITATEYA_FFMPEG_BUNDLE_DIR must contain both 'ffmpeg' and 'ffprobe'." >&2
    exit 1
  fi
  cp "${SHITATEYA_FFMPEG_BUNDLE_DIR}/ffmpeg" "${FFMPEG_DEST}"
  cp "${SHITATEYA_FFMPEG_BUNDLE_DIR}/ffprobe" "${FFPROBE_DEST}"
else
  ARCHIVE_PATH="${TMP_DIR}/ffmpeg-macos-arm64.zip"
  echo "Downloading static macOS arm64 FFmpeg/FFprobe archive..."
  curl -fsSL --retry 3 --retry-delay 5 -o "${ARCHIVE_PATH}" "${FFMPEG_RELEASE_URL}"

  if [[ -n "${FFMPEG_RELEASE_SHA256}" ]]; then
    ACTUAL_SHA256="$(shasum -a 256 "${ARCHIVE_PATH}" | awk '{print $1}')"
    if [[ "${ACTUAL_SHA256}" != "${FFMPEG_RELEASE_SHA256}" ]]; then
      echo "Error: SHA-256 mismatch for ${ARCHIVE_PATH}" >&2
      echo "  expected: ${FFMPEG_RELEASE_SHA256}" >&2
      echo "  actual:   ${ACTUAL_SHA256}" >&2
      exit 1
    fi
    echo "Verified SHA-256: ${ACTUAL_SHA256}"
  fi

  unzip -q "${ARCHIVE_PATH}" -d "${TMP_DIR}/extracted"
  FFMPEG_SRC="$(find "${TMP_DIR}/extracted" -type f -name ffmpeg | head -n 1 || true)"
  FFPROBE_SRC="$(find "${TMP_DIR}/extracted" -type f -name ffprobe | head -n 1 || true)"
  if [[ -z "${FFMPEG_SRC}" || -z "${FFPROBE_SRC}" ]]; then
    echo "Error: Extracted archive did not contain both ffmpeg and ffprobe binaries." >&2
    exit 1
  fi

  cp "${FFMPEG_SRC}" "${FFMPEG_DEST}"
  cp "${FFPROBE_SRC}" "${FFPROBE_DEST}"
fi

chmod 0755 "${FFMPEG_DEST}" "${FFPROBE_DEST}"
xattr -d com.apple.quarantine "${FFMPEG_DEST}" "${FFPROBE_DEST}" 2>/dev/null || true

# Ensure binaries have no non-system dynamic library dependencies (e.g. Homebrew)
for bin in "${FFMPEG_DEST}" "${FFPROBE_DEST}"; do
  if command -v otool >/dev/null 2>&1; then
    non_system_deps="$(otool -L "${bin}" | tail -n +2 | awk '{print $1}' | grep -vE '^(/usr/lib/|/System/Library/)' || true)"
    if [[ -n "${non_system_deps}" ]]; then
      echo "Error: Bundled binary ${bin} links to non-system libraries:" >&2
      echo "${non_system_deps}" >&2
      exit 1
    fi
  fi
done

echo "Verifying bundled binaries execution..."
ffmpeg_version="$(PATH="" "${FFMPEG_DEST}" -version)"
sed -n '1,2p' <<< "${ffmpeg_version}"
ffprobe_version="$(PATH="" "${FFPROBE_DEST}" -version)"
sed -n '1,2p' <<< "${ffprobe_version}"

encoders="$(PATH="" "${FFMPEG_DEST}" -hide_banner -encoders)"
for req_encoder in libx264 aac png; do
  if ! grep -E "[[:space:]]${req_encoder}[[:space:]]" <<< "${encoders}" >/dev/null; then
    echo "Error: Bundled ffmpeg is missing required encoder '${req_encoder}'." >&2
    exit 1
  fi
done

# Filters the video export finishing stage relies on (color conversion, frame
# blending, loudness measurement/normalization).
filters="$(PATH="" "${FFMPEG_DEST}" -hide_banner -filters)"
for req_filter in scale setparams framerate loudnorm ebur128 nullsink aresample; do
  if ! grep -E "[[:space:]]${req_filter}[[:space:]]" <<< "${filters}" >/dev/null; then
    echo "Error: Bundled ffmpeg is missing required filter '${req_filter}'." >&2
    exit 1
  fi
done

ls -lh "${FFMPEG_DEST}" "${FFPROBE_DEST}"
echo "Successfully staged and verified bundled macOS FFmpeg/FFprobe sidecars."
