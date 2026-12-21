#!/usr/bin/env python3
"""Clean Architecture & VSA structural fitness check for Shitateya.

Validates:
1. Every feature under `crates/shitateya-core/src/features/<name>/` has the
   unified 3-layer structure: `domain/`, `application/`, `adapters/`.
2. `domain/` has zero dependencies on `adapters/`, `application/`, `app/`,
   external UI/IO/runtime crates (`tauri`, `tokio`, `image`, `psd`, `ffmpeg`,
   `notify`, `reqwest`), or `std::fs` / `std::process` / `std::net` / `std::env`.
3. `application/` has zero dependencies on `adapters/`, `app/`, or external IO
   crates/std IO modules.
4. `_steps/` (when present) never depends on `flows/`, and nothing outside
   `<feature>/application/` directly references `_steps`.
5. No feature under `features/<A>/` directly imports another feature `features/<B>`.
   Cross-feature orchestration belongs exclusively in `crates/shitateya-core/src/app/`.
6. No trash filenames/directories (`helpers`, `utils`, `common`, `misc`, etc.)
   exist in Rust or TypeScript source trees.
"""

from __future__ import annotations

import pathlib
import re
import sys

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
CORE_SRC = REPO_ROOT / "crates" / "shitateya-core" / "src"
FEATURES_DIR = CORE_SRC / "features"

REQUIRED_LAYERS = ("domain", "application", "adapters")

FORBIDDEN_TRASH_NAMES = {
    "helper",
    "helpers",
    "util",
    "utils",
    "common",
    "misc",
    "shared_utils",
}

DOMAIN_FORBIDDEN_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("adapters reference", re.compile(r"\badapters\b")),
    ("application reference", re.compile(r"\bapplication\b")),
    ("app composition root reference", re.compile(r"\bcrate::app\b")),
    ("tauri crate", re.compile(r"\b(?:tauri|tauri_specta)\b")),
    ("tokio crate", re.compile(r"\btokio\b")),
    ("image crate", re.compile(r"\bimage::")),
    ("psd crate", re.compile(r"\bpsd::")),
    ("ffmpeg reference", re.compile(r"\bffmpeg(?:_next)?::")),
    ("notify crate", re.compile(r"\bnotify::")),
    ("reqwest crate", re.compile(r"\breqwest::")),
    ("std::fs I/O", re.compile(r"\bstd::fs\b")),
    ("std::process", re.compile(r"\bstd::process\b")),
    ("std::net", re.compile(r"\bstd::net\b")),
    ("std::env", re.compile(r"\bstd::env\b")),
]

APPLICATION_FORBIDDEN_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("adapters reference", re.compile(r"\badapters\b")),
    ("app composition root reference", re.compile(r"\bcrate::app\b")),
    ("tauri crate", re.compile(r"\b(?:tauri|tauri_specta)\b")),
    ("image crate", re.compile(r"\bimage::")),
    ("psd crate", re.compile(r"\bpsd::")),
    ("ffmpeg reference", re.compile(r"\bffmpeg(?:_next)?::")),
    ("notify crate", re.compile(r"\bnotify::")),
    ("reqwest crate", re.compile(r"\breqwest::")),
    ("std::fs I/O", re.compile(r"\bstd::fs\b")),
    ("std::process", re.compile(r"\bstd::process\b")),
    ("std::net", re.compile(r"\bstd::net\b")),
]

USE_FEATURE_RE = re.compile(r"\bcrate::features::([a-zA-Z0-9_]+)\b")
SUPER_FEATURE_RE = re.compile(r"\bsuper::(?:super::)+([a-zA-Z0-9_]+)\b")


def strip_rust_comments_and_strings(source: str) -> str:
    """Strip Rust line/block comments and normal string literals while preserving line count."""
    out: list[str] = []
    i = 0
    n = len(source)
    block_depth = 0
    in_string = False

    while i < n:
        ch = source[i]
        nxt = source[i + 1] if i + 1 < n else ""

        if block_depth > 0:
            if ch == "/" and nxt == "*":
                block_depth += 1
                out.append("  ")
                i += 2
            elif ch == "*" and nxt == "/":
                block_depth -= 1
                out.append("  ")
                i += 2
            elif ch == "\n":
                out.append("\n")
                i += 1
            else:
                out.append(" ")
                i += 1
            continue

        if in_string:
            if ch == "\\" and i + 1 < n:
                out.append("  ")
                i += 2
            elif ch == '"':
                in_string = False
                out.append(" ")
                i += 1
            elif ch == "\n":
                out.append("\n")
                i += 1
            else:
                out.append(" ")
                i += 1
            continue

        if ch == "/" and nxt == "/":
            while i < n and source[i] != "\n":
                out.append(" ")
                i += 1
            continue

        if ch == "/" and nxt == "*":
            block_depth = 1
            out.append("  ")
            i += 2
            continue

        if ch == '"':
            in_string = True
            out.append(" ")
            i += 1
            continue

        out.append(ch)
        i += 1

    return "".join(out)


def rel(path: pathlib.Path) -> str:
    return path.relative_to(REPO_ROOT).as_posix()


def check_trash_names(violations: list[str]) -> None:
    scan_roots = [
        REPO_ROOT / "crates" / "shitateya-core" / "src",
        REPO_ROOT / "src-tauri" / "src",
        REPO_ROOT / "src",
    ]
    for root in scan_roots:
        if not root.exists():
            continue
        for entry in sorted(root.rglob("*")):
            if "generated" in entry.parts:
                continue
            name = entry.stem.lower() if entry.is_file() else entry.name.lower()
            if name in FORBIDDEN_TRASH_NAMES:
                violations.append(
                    f"[trash-name] Forbidden ambiguous name '{entry.name}' at {rel(entry)} "
                    "(use a domain/role-specific module name instead)"
                )


def check_features(violations: list[str]) -> list[str]:
    if not FEATURES_DIR.is_dir():
        violations.append(f"[structure] Missing features directory: {rel(FEATURES_DIR)}")
        return []

    feature_dirs = sorted(p for p in FEATURES_DIR.iterdir() if p.is_dir())
    if not feature_dirs:
        violations.append(f"[structure] No feature slices found under {rel(FEATURES_DIR)}")
        return []

    feature_names = [p.name for p in feature_dirs]

    for feature_dir in feature_dirs:
        fname = feature_dir.name
        if not (feature_dir / "mod.rs").is_file():
            violations.append(f"[structure] Feature '{fname}' is missing {rel(feature_dir / 'mod.rs')}")

        for layer in REQUIRED_LAYERS:
            layer_dir = feature_dir / layer
            if not layer_dir.is_dir():
                violations.append(
                    f"[structure] Feature '{fname}' must have a '{layer}/' layer directory: {rel(layer_dir)}"
                )
            elif not (layer_dir / "mod.rs").is_file():
                violations.append(
                    f"[structure] Layer '{layer}' in feature '{fname}' is missing mod.rs: {rel(layer_dir / 'mod.rs')}"
                )

        # Validate every .rs file inside this feature
        for rs_file in sorted(feature_dir.rglob("*.rs")):
            raw = rs_file.read_text(encoding="utf-8")
            cleaned = strip_rust_comments_and_strings(raw)
            rel_inside = rs_file.relative_to(feature_dir).parts
            top_layer = rel_inside[0] if rel_inside else ""

            for line_no, line in enumerate(cleaned.splitlines(), start=1):
                # 1. Cross-feature direct import check
                for match in USE_FEATURE_RE.finditer(line):
                    target = match.group(1)
                    if target != fname:
                        violations.append(
                            f"[cross-feature] {rel(rs_file)}:{line_no} imports feature '{target}' "
                            f"directly from feature '{fname}' (orchestrate via crates/shitateya-core/src/app/)"
                        )
                for match in SUPER_FEATURE_RE.finditer(line):
                    target = match.group(1)
                    if target in feature_names and target != fname:
                        violations.append(
                            f"[cross-feature] {rel(rs_file)}:{line_no} reaches sibling feature '{target}' "
                            f"via super:: from feature '{fname}'"
                        )

                # 2. Layer dependency checks
                if top_layer == "domain":
                    for label, pattern in DOMAIN_FORBIDDEN_PATTERNS:
                        if pattern.search(line):
                            violations.append(
                                f"[domain-purity] {rel(rs_file)}:{line_no} violates domain purity ({label})"
                            )
                elif top_layer == "application":
                    for label, pattern in APPLICATION_FORBIDDEN_PATTERNS:
                        if pattern.search(line):
                            violations.append(
                                f"[application-boundary] {rel(rs_file)}:{line_no} violates application boundary ({label})"
                            )
                    if len(rel_inside) >= 2 and rel_inside[1] == "_steps":
                        if re.search(r"\bflows\b", line):
                            violations.append(
                                f"[steps-direction] {rel(rs_file)}:{line_no} _steps/ must not depend on flows/"
                            )
                elif top_layer == "adapters":
                    if re.search(r"\b_steps\b", line):
                        violations.append(
                            f"[steps-encapsulation] {rel(rs_file)}:{line_no} adapters/ must not reference _steps/"
                        )

    return feature_names


def check_external_steps_access(violations: list[str]) -> None:
    other_roots = [
        CORE_SRC / "app",
        REPO_ROOT / "src-tauri" / "src",
    ]
    for root in other_roots:
        if not root.exists():
            continue
        for rs_file in sorted(root.rglob("*.rs")):
            cleaned = strip_rust_comments_and_strings(rs_file.read_text(encoding="utf-8"))
            for line_no, line in enumerate(cleaned.splitlines(), start=1):
                if re.search(r"\b_steps\b", line):
                    violations.append(
                        f"[steps-encapsulation] {rel(rs_file)}:{line_no} must not reference private _steps/"
                    )


def main() -> int:
    violations: list[str] = []
    check_trash_names(violations)
    feature_names = check_features(violations)
    check_external_steps_access(violations)

    if violations:
        print("Architecture check FAILED with the following violations:", file=sys.stderr)
        for item in violations:
            print(f"  - {item}", file=sys.stderr)
        return 1

    print(
        f"Architecture check PASSED ({len(feature_names)} features verified: "
        f"{', '.join(feature_names)})."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
