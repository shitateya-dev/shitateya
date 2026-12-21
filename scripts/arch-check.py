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
7. MCP tool definitions (`default_mcp_tools()`), headless dispatcher
   (`src-tauri/src/headless.rs`), `docs/agent-guide.md`, and `README.md`
   stay 100% in sync.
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


def strip_rust_comments_only(source: str) -> str:
    """Strip Rust line/block comments while preserving string literals."""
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
                out.append(source[i : i + 2])
                i += 2
            elif ch == '"':
                in_string = False
                out.append(ch)
                i += 1
            else:
                out.append(ch)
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
            out.append(ch)
            i += 1
            continue

        out.append(ch)
        i += 1

    return "".join(out)


def extract_brace_block(source: str, open_brace_index: int) -> str | None:
    """Extract a `{ ... }` block starting at open_brace_index, ignoring braces inside strings."""
    if open_brace_index < 0 or open_brace_index >= len(source) or source[open_brace_index] != "{":
        return None
    depth = 0
    in_string = False
    i = open_brace_index
    n = len(source)
    while i < n:
        ch = source[i]
        if in_string:
            if ch == "\\" and i + 1 < n:
                i += 2
                continue
            if ch == '"':
                in_string = False
            i += 1
            continue
        if ch == '"':
            in_string = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return source[open_brace_index : i + 1]
        i += 1
    return None


def find_duplicates(items: list[str]) -> list[str]:
    seen: set[str] = set()
    dups: list[str] = []
    for item in items:
        if item in seen and item not in dups:
            dups.append(item)
        seen.add(item)
    return sorted(dups)


def check_mcp_docs_sync(violations: list[str]) -> int:
    domain_file = CORE_SRC / "features" / "agent_bridge" / "domain" / "mod.rs"
    headless_file = REPO_ROOT / "src-tauri" / "src" / "headless.rs"
    guide_file = REPO_ROOT / "docs" / "agent-guide.md"
    readme_file = REPO_ROOT / "README.md"

    for required in (domain_file, headless_file, guide_file, readme_file):
        if not required.is_file():
            violations.append(f"[mcp-docs-sync] Missing required file: {rel(required)}")
            return 0

    domain_src = strip_rust_comments_only(domain_file.read_text(encoding="utf-8"))
    domain_sig = re.search(r"pub fn default_mcp_tools\(\)\s*->\s*Vec<McpToolDescriptor>\s*\{", domain_src)
    if not domain_sig:
        violations.append(
            f"[mcp-docs-sync] Could not find default_mcp_tools() in {rel(domain_file)}"
        )
        return 0
    domain_body = extract_brace_block(domain_src, domain_sig.end() - 1)
    if domain_body is None:
        violations.append(
            f"[mcp-docs-sync] Failed to parse default_mcp_tools() body in {rel(domain_file)}"
        )
        return 0
    domain_tools = re.findall(r'\btool\(\s*"([a-z0-9_]+)"', domain_body)

    headless_src = strip_rust_comments_only(headless_file.read_text(encoding="utf-8"))
    exec_sig = re.search(
        r"fn execute_tool\(&self,\s*tool_name:\s*&str,\s*arguments:\s*&Value\)\s*->\s*Result<Value,\s*AgentBridgeError>\s*\{",
        headless_src,
    )
    if not exec_sig:
        violations.append(
            f"[mcp-docs-sync] Could not find execute_tool() in {rel(headless_file)}"
        )
        return 0
    exec_body = extract_brace_block(headless_src, exec_sig.end() - 1)
    if exec_body is None:
        violations.append(
            f"[mcp-docs-sync] Failed to parse execute_tool() body in {rel(headless_file)}"
        )
        return 0
    headless_tools = re.findall(r'"([a-z0-9_]+)"\s*=>', exec_body)

    if not domain_tools:
        violations.append(f"[mcp-docs-sync] Extracted 0 MCP tools from {rel(domain_file)}")
        return 0

    for label, path_ref, tool_list in (
        ("default_mcp_tools()", domain_file, domain_tools),
        ("execute_tool()", headless_file, headless_tools),
    ):
        dups = find_duplicates(tool_list)
        if dups:
            violations.append(
                f"[mcp-docs-sync] Duplicate MCP tools in {label} ({rel(path_ref)}): {', '.join(dups)}"
            )

    domain_set = set(domain_tools)
    headless_set = set(headless_tools)
    missing_in_headless = sorted(domain_set - headless_set)
    extra_in_headless = sorted(headless_set - domain_set)
    if missing_in_headless:
        violations.append(
            f"[mcp-docs-sync] Tools in default_mcp_tools() missing from {rel(headless_file)} execute_tool(): "
            f"{', '.join(missing_in_headless)}"
        )
    if extra_in_headless:
        violations.append(
            f"[mcp-docs-sync] Tools in {rel(headless_file)} execute_tool() missing from default_mcp_tools(): "
            f"{', '.join(extra_in_headless)}"
        )

    guide_text = guide_file.read_text(encoding="utf-8")
    sec5_match = re.search(
        r"^## 5\. MCP ツール一覧（全 (\d+) ツール）\s*$(.*?)(?=^---|\n## 6\.|\Z)",
        guide_text,
        re.M | re.S,
    )
    if not sec5_match:
        violations.append(
            f"[mcp-docs-sync] Could not find '## 5. MCP ツール一覧（全 N ツール）' section in {rel(guide_file)}"
        )
        return len(domain_set)

    declared_guide_count = int(sec5_match.group(1))
    sec5_body = sec5_match.group(2)
    guide_tools: list[str] = []
    for line in sec5_body.splitlines():
        stripped = line.strip()
        if not stripped.startswith("|") or stripped.startswith("| カテゴリ") or stripped.startswith("| :---"):
            continue
        cols = [col.strip() for col in stripped.strip("|").split("|")]
        if len(cols) >= 2:
            guide_tools.extend(re.findall(r"`([a-z0-9_]+)`", cols[1]))

    guide_dups = find_duplicates(guide_tools)
    if guide_dups:
        violations.append(
            f"[mcp-docs-sync] Duplicate MCP tools listed in {rel(guide_file)}: {', '.join(guide_dups)}"
        )

    guide_set = set(guide_tools)
    missing_in_guide = sorted(domain_set - guide_set)
    stale_in_guide = sorted(guide_set - domain_set)
    if missing_in_guide:
        violations.append(
            f"[mcp-docs-sync] Missing {len(missing_in_guide)} MCP tool(s) in {rel(guide_file)}: "
            f"{', '.join(missing_in_guide)}"
        )
    if stale_in_guide:
        violations.append(
            f"[mcp-docs-sync] Stale/unknown {len(stale_in_guide)} MCP tool(s) in {rel(guide_file)}: "
            f"{', '.join(stale_in_guide)}"
        )
    if declared_guide_count != len(domain_set):
        violations.append(
            f"[mcp-docs-sync] Tool count mismatch in {rel(guide_file)} heading: "
            f"declared {declared_guide_count}, actual registered {len(domain_set)}"
        )

    readme_text = readme_file.read_text(encoding="utf-8")
    readme_match = re.search(r"shitateya mcp[^\n]*全 (\d+) ツール対応", readme_text)
    if not readme_match:
        violations.append(
            f"[mcp-docs-sync] Could not find 'shitateya mcp ... 全 N ツール対応' in {rel(readme_file)}"
        )
    else:
        readme_count = int(readme_match.group(1))
        if readme_count != len(domain_set):
            violations.append(
                f"[mcp-docs-sync] Tool count mismatch in {rel(readme_file)}: "
                f"declared {readme_count}, actual registered {len(domain_set)}"
            )

    return len(domain_set)


def main() -> int:
    violations: list[str] = []
    check_trash_names(violations)
    feature_names = check_features(violations)
    check_external_steps_access(violations)
    mcp_tool_count = check_mcp_docs_sync(violations)

    if violations:
        print("Architecture check FAILED with the following violations:", file=sys.stderr)
        for item in violations:
            print(f"  - {item}", file=sys.stderr)
        return 1

    print(
        f"Architecture check PASSED ({len(feature_names)} features verified: "
        f"{', '.join(feature_names)}; {mcp_tool_count} MCP tools synced with docs)."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
