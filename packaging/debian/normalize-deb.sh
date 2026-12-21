#!/usr/bin/env bash
set -euo pipefail

# Normalize Tauri-generated Debian package metadata so that:
#   1. `Package:` is always `shitateya` (and filename is `shitateya_<ver>_<arch>.deb`).
#   2. Runtime `Depends:` are compatible with both Ubuntu 24.04 (noble) and
#      Ubuntu 26.04 (resolute), rewriting standalone `libgtk-3-0`, `libssl3`,
#      or `libasound2` injected by tauri-bundler to `t64 | legacy` alternatives
#      and deduplicating repeated entries.
#   3. Desktop entry `/usr/share/applications/Shitateya.desktop` and AppStream
#      metadata `/usr/share/metainfo/shitateya.metainfo.xml` are present.

usage() {
  cat <<'EOF'
Normalize a Tauri-built Shitateya .deb package for Ubuntu 24.04 / 26.04 APT distribution.

Usage:
  normalize-deb.sh <input.deb> <output-dir-or-file>
EOF
}

if [[ $# -ne 2 ]]; then
  usage >&2
  exit 1
fi

INPUT_DEB="$1"
DEST="$2"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ ! -f "${INPUT_DEB}" ]]; then
  echo "Error: Input .deb not found: ${INPUT_DEB}" >&2
  exit 1
fi

if ! command -v dpkg-deb >/dev/null 2>&1; then
  echo "Error: dpkg-deb is required to normalize .deb packages." >&2
  exit 1
fi

pkg_name="$(dpkg-deb -f "${INPUT_DEB}" Package)"
pkg_ver="$(dpkg-deb -f "${INPUT_DEB}" Version)"
pkg_arch="$(dpkg-deb -f "${INPUT_DEB}" Architecture)"

if [[ -d "${DEST}" ]]; then
  OUT_DEB="${DEST%/}/shitateya_${pkg_ver}_${pkg_arch}.deb"
else
  mkdir -p "$(dirname "${DEST}")"
  OUT_DEB="${DEST}"
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

dpkg-deb -R "${INPUT_DEB}" "${TMP_DIR}/pkg"

# Ensure desktop entry and AppStream metainfo are packaged cleanly
if [[ -f "${SCRIPT_DIR}/Shitateya.desktop" ]]; then
  install -d -m 0755 "${TMP_DIR}/pkg/usr/share/applications"
  install -m 0644 "${SCRIPT_DIR}/Shitateya.desktop" "${TMP_DIR}/pkg/usr/share/applications/Shitateya.desktop"
fi
if [[ -f "${SCRIPT_DIR}/shitateya.metainfo.xml" ]]; then
  install -d -m 0755 "${TMP_DIR}/pkg/usr/share/metainfo"
  install -m 0644 "${SCRIPT_DIR}/shitateya.metainfo.xml" "${TMP_DIR}/pkg/usr/share/metainfo/shitateya.metainfo.xml"
fi
if [[ -f "${SCRIPT_DIR}/shitateya-mime.xml" ]]; then
  install -d -m 0755 "${TMP_DIR}/pkg/usr/share/mime/packages"
  install -m 0644 "${SCRIPT_DIR}/shitateya-mime.xml" "${TMP_DIR}/pkg/usr/share/mime/packages/shitateya.xml"
fi

python3 - "${TMP_DIR}/pkg/DEBIAN/control" <<'PY'
import re, sys

control_path = sys.argv[1]
orig_text = open(control_path, 'r', encoding='utf-8').read()
lines = orig_text.splitlines()
out = []

t64_fallbacks = {
    'libgtk-3-0': 'libgtk-3-0t64 | libgtk-3-0',
    'libssl3': 'libssl3t64 | libssl3',
    'libasound2': 'libasound2t64 | libasound2',
}

def normalize_dep_token(token: str) -> str:
    if '|' in token:
        return ' | '.join(part.strip() for part in token.split('|'))
    m = re.match(r'^([a-z0-9+.\-]+)(\s*\([^)]+\))?$', token.strip())
    if m and m.group(1) in t64_fallbacks:
        pkg = m.group(1)
        ver = m.group(2) or ''
        t64_pkg = t64_fallbacks[pkg].split('|')[0].strip()
        return f"{t64_pkg}{ver} | {pkg}{ver}"
    return token.strip()

for line in lines:
    if line.startswith('Package:'):
        out.append('Package: shitateya')
    elif line.startswith('Depends:'):
        deps = [x.strip() for x in line.split(':', 1)[1].split(',') if x.strip()]
        seen = []
        for dep in deps:
            norm = normalize_dep_token(dep)
            if norm not in seen:
                seen.append(norm)
        out.append('Depends: ' + ', '.join(seen))
    else:
        out.append(line)

new_text = '\n'.join(out) + '\n'
with open(control_path, 'w', encoding='utf-8') as f:
    f.write(new_text)
PY

dpkg-deb --root-owner-group -b "${TMP_DIR}/pkg" "${OUT_DEB}" >/dev/null
echo "Normalized ${INPUT_DEB} (Package: ${pkg_name}) -> ${OUT_DEB} (Package: shitateya, Ubuntu 24.04/26.04 t64 deps)"
