#!/usr/bin/env python3
"""Static integrity check for Shitateya's dev Grafana LGTMP + Alloy stack.

Uses Python standard library ONLY so it runs reliably in Docker-less CI.

Validates:
- Explicit Compose project name and 6 split services (alloy, mimir, loki, tempo,
  pyroscope, grafana); forbids all-in-one images (e.g. grafana/otel-lgtm).
- Pinned image tags (no :latest, no omitted tags).
- Strict loopback-only port bindings (127.0.0.1) restricted to allowed host
  ports (3000, 4040, 4317, 4318, 12345); forbids IP-omitted short syntax,
  missing host_ip, 0.0.0.0 / [::], and network_mode: host.
- No dummy healthchecks (e.g. exit 0 / true / echo ok).
- Referenced config files under ops/observability/ exist and parse cleanly
  (minimal YAML structure + Alloy basic brace/block sanity + Grafana JSON).
- Grafana datasource provisioning defines exactly Mimir (default Prometheus),
  Loki, Tempo, and Pyroscope with valid cross-signal UID/type links.
- Grafana dashboard JSON references only provisioned datasource UIDs/types
  (including nested row panels and templating variables) and contains required
  Shitateya Studio Performance & Playback panels.

Out of scope in Docker-less CI (verified locally via `just obs-up` / live probes):
- Alloy River semantic parsing and startup validation.
- Presence of real CLI binaries inside container images.
- Actual OTLP / Pyroscope ingestion, correlation queries, and volume persistence.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import sys
from typing import Any

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_OBS_DIR = REPO_ROOT / "ops" / "observability"

REQUIRED_SERVICES = {"alloy", "mimir", "loki", "tempo", "pyroscope", "grafana"}
ALLOWED_HOST_PORTS: dict[str, set[int]] = {
    "grafana": {3000},
    "pyroscope": {4040},
    "alloy": {4317, 4318, 12345},
    "mimir": set(),
    "loki": set(),
    "tempo": set(),
}
ALLOWED_PORT_ENV_VARS: dict[int, str] = {
    3000: "SHITATEYA_OBS_GRAFANA_PORT",
    4040: "SHITATEYA_OBS_PYROSCOPE_PORT",
    4317: "SHITATEYA_OBS_OTLP_GRPC_PORT",
    4318: "SHITATEYA_OBS_OTLP_HTTP_PORT",
    12345: "SHITATEYA_OBS_ALLOY_UI_PORT",
}
ENV_PORT_RE = re.compile(r"^\$\{([A-Z0-9_]+):-(\d+)\}$")
FORBIDDEN_IMAGE_SUBSTRINGS = ("otel-lgtm", "all-in-one")
DUMMY_HEALTHCHECK_PATTERNS = (
    re.compile(
        r"^(?:CMD-SHELL|CMD)\s+(?:/(?:usr/)?bin/(?:sh|bash)\s+-c\s+)?(?:/(?:usr/)?bin/)?(?:exit\s+0|true|:|echo\s+\S+)\s*$",
        re.IGNORECASE,
    ),
    re.compile(r"^\s*(?:/(?:usr/)?bin/)?(?:exit\s+0|true|:|echo\s+\S+)\s*$", re.IGNORECASE),
    re.compile(r"(?:^|[;&|]\s*)exit\s+0\s*$"),
    re.compile(r"\|\|\s*(?:/(?:usr/)?bin/)?(?:true|:)\s*(?:$|[;&])"),
)
OVERBROAD_LABEL_REGEXES = {"", ".*", ".+", "^.*$", "^.+$", "^(.+)$", "(.+)"}

REQUIRED_DATASOURCES = {
    "mimir": "prometheus",
    "loki": "loki",
    "tempo": "tempo",
    "pyroscope": "grafana-pyroscope-datasource",
}

REQUIRED_DASHBOARD_TITLE = "Shitateya Studio Performance & Playback"
REQUIRED_PANEL_KEYWORDS = (
    "CPU",
    "Memory",
    "Frame Render",
    "Audio Chunk",
    "Underrun",
    "FFmpeg",
    "Cache Hit",
    "IPC",
    "Failure",
    "Error",
    "Flamegraph",
)


def strip_yaml_comment(line: str) -> str:
    in_single = False
    in_double = False
    escaped = False
    for idx, ch in enumerate(line):
        if escaped:
            escaped = False
            continue
        if ch == "\\" and in_double:
            escaped = True
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif ch == "#" and not in_single and not in_double:
            if idx == 0 or line[idx - 1].isspace():
                return line[:idx].rstrip()
    return line.rstrip()


def parse_scalar(raw: str) -> Any:
    text = raw.strip()
    if text == "" or text in ("null", "~"):
        return None
    if text == "true":
        return True
    if text == "false":
        return False
    if (text.startswith('"') and text.endswith('"')) or (
        text.startswith("'") and text.endswith("'")
    ):
        inner = text[1:-1]
        if text.startswith('"'):
            inner = inner.replace('\\"', '"').replace("\\\\", "\\").replace("\\n", "\n")
        return inner
    if text.startswith("[") and text.endswith("]"):
        inner = text[1:-1].strip()
        if not inner:
            return []
        return [parse_scalar(part) for part in split_top_level(inner, ",")]
    if text.startswith("{") and text.endswith("}"):
        inner = text[1:-1].strip()
        if not inner:
            return {}
        out: dict[str, Any] = {}
        for part in split_top_level(inner, ","):
            if ":" not in part:
                raise ValueError(f"Invalid inline mapping entry: {part!r}")
            k, v = part.split(":", 1)
            out[str(parse_scalar(k))] = parse_scalar(v)
        return out
    if re.fullmatch(r"-?\d+", text):
        return int(text)
    if re.fullmatch(r"-?\d+\.\d+", text):
        return float(text)
    return text


def split_top_level(text: str, sep: str) -> list[str]:
    items: list[str] = []
    buf: list[str] = []
    depth_sq = 0
    depth_br = 0
    in_single = False
    in_double = False
    escaped = False
    for ch in text:
        if escaped:
            buf.append(ch)
            escaped = False
            continue
        if ch == "\\" and in_double:
            buf.append(ch)
            escaped = True
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif not in_single and not in_double:
            if ch == "[":
                depth_sq += 1
            elif ch == "]":
                depth_sq -= 1
            elif ch == "{":
                depth_br += 1
            elif ch == "}":
                depth_br -= 1
            elif ch == sep and depth_sq == 0 and depth_br == 0:
                items.append("".join(buf).strip())
                buf = []
                continue
        buf.append(ch)
    tail = "".join(buf).strip()
    if tail:
        items.append(tail)
    return items


def split_key_value(content: str) -> tuple[str, str] | None:
    in_single = False
    in_double = False
    escaped = False
    for idx, ch in enumerate(content):
        if escaped:
            escaped = False
            continue
        if ch == "\\" and in_double:
            escaped = True
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif ch == ":" and not in_single and not in_double:
            if idx + 1 == len(content) or content[idx + 1].isspace():
                return content[:idx].strip(), content[idx + 1 :].strip()
    return None


def parse_yaml_subset(path: pathlib.Path) -> Any:
    """Parse indentation-based YAML subset used by Compose/Grafana/LGTMP configs."""
    raw_lines = path.read_text(encoding="utf-8").splitlines()
    tokens: list[tuple[int, str]] = []
    for line_no, raw in enumerate(raw_lines, start=1):
        if "\t" in raw[: len(raw) - len(raw.lstrip(" \t"))]:
            raise ValueError(f"{path}:{line_no}: tab indentation is not allowed in YAML")
        cleaned = strip_yaml_comment(raw)
        if not cleaned.strip():
            continue
        indent = len(cleaned) - len(cleaned.lstrip(" "))
        tokens.append((indent, cleaned.strip()))

    if not tokens:
        return {}

    pos = 0

    def parse_multiline_array(first_token: str = "") -> list[Any]:
        nonlocal pos
        buf: list[str] = [first_token] if first_token else []
        while pos < len(tokens):
            buf.append(tokens[pos][1])
            pos += 1
            joined = " ".join(buf)
            if joined.count("[") <= joined.count("]"):
                return parse_scalar(joined)
        raise ValueError(f"{path}: unterminated multiline array starting near {buf[0]!r}")

    def parse_node(expected_indent: int) -> Any:
        nonlocal pos
        if pos >= len(tokens):
            return None
        indent, content = tokens[pos]
        if indent < expected_indent:
            return None
        if content == "-" or content.startswith("- "):
            return parse_seq(indent)
        return parse_map(indent)

    def parse_seq(seq_indent: int) -> list[Any]:
        nonlocal pos
        items: list[Any] = []
        while pos < len(tokens):
            indent, content = tokens[pos]
            if indent < seq_indent:
                break
            if indent > seq_indent:
                raise ValueError(f"{path}: unexpected indent {indent} (expected {seq_indent}) at {content!r}")
            if not (content == "-" or content.startswith("- ")):
                break
            rest = content[1:].strip() if len(content) > 1 else ""
            pos += 1
            if rest == "":
                items.append(parse_node(seq_indent + 1))
                continue
            if rest.startswith("[") and rest.count("[") > rest.count("]"):
                buf = [rest]
                while pos < len(tokens):
                    buf.append(tokens[pos][1])
                    pos += 1
                    joined = " ".join(buf)
                    if joined.count("[") <= joined.count("]"):
                        items.append(parse_scalar(joined))
                        break
                continue
            kv = split_key_value(rest)
            if kv is not None:
                key, val_raw = kv
                entry: dict[str, Any] = {}
                key_str = str(parse_scalar(key))
                if val_raw == "":
                    entry[key_str] = parse_node(seq_indent + 1)
                elif val_raw.startswith("[") and val_raw.count("[") > val_raw.count("]"):
                    entry[key_str] = parse_multiline_array(val_raw)
                else:
                    entry[key_str] = parse_scalar(val_raw)
                # Parse subsequent mapping keys belonging to the same sequence item
                if pos < len(tokens) and tokens[pos][0] > seq_indent:
                    extra_indent = tokens[pos][0]
                    while pos < len(tokens) and tokens[pos][0] == extra_indent:
                        _, sub_content = tokens[pos]
                        sub_kv = split_key_value(sub_content)
                        if sub_kv is None:
                            raise ValueError(f"{path}: expected key:value in sequence item at {sub_content!r}")
                        sk, sv = sub_kv
                        pos += 1
                        sk_str = str(parse_scalar(sk))
                        if sv == "":
                            entry[sk_str] = parse_node(extra_indent + 1)
                        elif sv.startswith("[") and sv.count("[") > sv.count("]"):
                            entry[sk_str] = parse_multiline_array(sv)
                        else:
                            entry[sk_str] = parse_scalar(sv)
                items.append(entry)
            else:
                items.append(parse_scalar(rest))
        return items

    def parse_map(map_indent: int) -> dict[str, Any]:
        nonlocal pos
        mapping: dict[str, Any] = {}
        while pos < len(tokens):
            indent, content = tokens[pos]
            if indent < map_indent:
                break
            if indent > map_indent:
                raise ValueError(f"{path}: unexpected indent {indent} (expected {map_indent}) at {content!r}")
            if content == "-" or content.startswith("- "):
                break
            kv = split_key_value(content)
            if kv is None:
                raise ValueError(f"{path}: expected key: value mapping at {content!r}")
            key, val_raw = kv
            pos += 1
            key_str = str(parse_scalar(key))
            if val_raw == "":
                if pos < len(tokens) and tokens[pos][0] > map_indent:
                    mapping[key_str] = parse_node(tokens[pos][0])
                elif pos < len(tokens) and tokens[pos][0] == map_indent and (
                    tokens[pos][1] == "-" or tokens[pos][1].startswith("- ")
                ):
                    mapping[key_str] = parse_seq(map_indent)
                else:
                    mapping[key_str] = None
            elif val_raw.startswith("[") and val_raw.count("[") > val_raw.count("]"):
                mapping[key_str] = parse_multiline_array(val_raw)
            else:
                mapping[key_str] = parse_scalar(val_raw)
        return mapping

    return parse_node(tokens[0][0])


def check_compose(obs_dir: pathlib.Path, errors: list[str]) -> None:
    compose_path = obs_dir / "docker-compose.yml"
    if not compose_path.is_file():
        errors.append(f"Missing Compose file: {compose_path}")
        return

    try:
        data = parse_yaml_subset(compose_path)
    except ValueError as exc:
        errors.append(f"Compose YAML parse error: {exc}")
        return

    if not isinstance(data, dict):
        errors.append("Compose root must be a mapping")
        return

    project_name = data.get("name")
    if not isinstance(project_name, str) or not project_name.strip():
        errors.append("Compose file must declare an explicit top-level `name`")

    services = data.get("services")
    if not isinstance(services, dict):
        errors.append("Compose file must contain a `services` mapping")
        return

    service_names = set(services.keys())
    if service_names != REQUIRED_SERVICES:
        errors.append(
            f"Compose services mismatch: expected {sorted(REQUIRED_SERVICES)}, got {sorted(service_names)}"
        )

    for svc_name, svc in services.items():
        if not isinstance(svc, dict):
            errors.append(f"Service '{svc_name}' must be a mapping")
            continue

        image = svc.get("image")
        if not isinstance(image, str) or not image.strip():
            errors.append(f"Service '{svc_name}' must specify an image")
        else:
            lower_img = image.lower()
            for bad in FORBIDDEN_IMAGE_SUBSTRINGS:
                if bad in lower_img:
                    errors.append(f"Service '{svc_name}' uses forbidden all-in-one image: {image}")
            # Require pinned tag (not :latest, not missing tag)
            repo_part = image.split("@", 1)[0]
            last_seg = repo_part.rsplit("/", 1)[-1]
            if ":" not in last_seg:
                errors.append(f"Service '{svc_name}' image must pin an explicit tag: {image}")
            else:
                tag = last_seg.split(":", 1)[1]
                if not tag or tag == "latest":
                    errors.append(f"Service '{svc_name}' image tag must not be empty or 'latest': {image}")

        if svc.get("network_mode") == "host":
            errors.append(f"Service '{svc_name}' must not use network_mode: host")

        ports = svc.get("ports") or []
        if not isinstance(ports, list):
            errors.append(f"Service '{svc_name}' ports must be a list")
            ports = []

        allowed_ports = ALLOWED_HOST_PORTS.get(svc_name, set())
        if not allowed_ports and ports:
            errors.append(f"Service '{svc_name}' must not publish host ports, found: {ports}")

        def parse_host_port_expr(raw_expr: Any, label: str) -> int | None:
            raw_str = str(raw_expr).strip() if raw_expr is not None else ""
            if raw_str.isdigit():
                return int(raw_str)
            m_env = ENV_PORT_RE.fullmatch(raw_str)
            if not m_env:
                errors.append(
                    f"Service '{svc_name}' {label} has invalid host port expression '{raw_str}' "
                    "(use integer or ${SHITATEYA_OBS_*_PORT:-<default>})"
                )
                return None
            env_name, default_str = m_env.group(1), m_env.group(2)
            port_val = int(default_str)
            expected_env = ALLOWED_PORT_ENV_VARS.get(port_val)
            if expected_env != env_name:
                errors.append(
                    f"Service '{svc_name}' {label} uses unexpected env var '{env_name}' "
                    f"for default port {port_val} (expected '{expected_env}')"
                )
                return None
            return port_val

        seen_ports: set[int] = set()
        for entry in ports:
            if isinstance(entry, str):
                # Split on colons outside `${...}` so `${VAR:-3000}` stays intact.
                parts: list[str] = []
                buf: list[str] = []
                brace_depth = 0
                for ch in entry:
                    if ch == "{":
                        brace_depth += 1
                    elif ch == "}" and brace_depth > 0:
                        brace_depth -= 1
                    if ch == ":" and brace_depth == 0:
                        parts.append("".join(buf))
                        buf = []
                    else:
                        buf.append(ch)
                parts.append("".join(buf))
                if len(parts) != 3:
                    errors.append(
                        f"Service '{svc_name}' port '{entry}' must explicitly bind host IP (127.0.0.1:<host>:<container>)"
                    )
                    continue
                host_ip, host_port_raw, _container_port = parts
                if host_ip != "127.0.0.1":
                    errors.append(
                        f"Service '{svc_name}' port '{entry}' must bind strictly to 127.0.0.1, got '{host_ip}'"
                    )
                host_port = parse_host_port_expr(host_port_raw, f"port '{entry}'")
                if host_port is None:
                    continue
                if host_port not in allowed_ports:
                    errors.append(
                        f"Service '{svc_name}' publishes unexpected host port {host_port} (allowed: {sorted(allowed_ports)})"
                    )
                seen_ports.add(host_port)
            elif isinstance(entry, dict):
                host_ip = entry.get("host_ip")
                if host_ip != "127.0.0.1":
                    errors.append(
                        f"Service '{svc_name}' long-syntax port must set host_ip: '127.0.0.1', got {host_ip!r}"
                    )
                host_port = parse_host_port_expr(entry.get("published"), f"long-syntax port {entry!r}")
                if host_port is None:
                    continue
                if host_port not in allowed_ports:
                    errors.append(
                        f"Service '{svc_name}' publishes unexpected host port {host_port} (allowed: {sorted(allowed_ports)})"
                    )
                seen_ports.add(host_port)
            else:
                errors.append(f"Service '{svc_name}' has unsupported port entry: {entry!r}")

        if seen_ports != allowed_ports:
            missing_ports = sorted(allowed_ports - seen_ports)
            if missing_ports:
                errors.append(
                    f"Service '{svc_name}' is missing required loopback host port(s): {missing_ports}"
                )

        healthcheck = svc.get("healthcheck")
        if isinstance(healthcheck, dict):
            test = healthcheck.get("test")
            joined = " ".join(str(x) for x in test) if isinstance(test, list) else str(test or "")
            if not joined.strip():
                errors.append(f"Service '{svc_name}' healthcheck.test must not be empty")
            for pat in DUMMY_HEALTHCHECK_PATTERNS:
                if pat.search(joined):
                    errors.append(f"Service '{svc_name}' uses dummy healthcheck: {joined!r}")

        volumes = svc.get("volumes") or []
        if isinstance(volumes, list):
            for vol in volumes:
                if isinstance(vol, str) and vol.startswith("./"):
                    rel_host = vol.split(":", 1)[0]
                    target_path = (obs_dir / rel_host).resolve()
                    if not target_path.exists():
                        errors.append(f"Service '{svc_name}' mounts missing local path: {rel_host}")


def check_backend_configs(obs_dir: pathlib.Path, errors: list[str]) -> None:
    yaml_configs = (
        obs_dir / "mimir" / "mimir.yaml",
        obs_dir / "loki" / "loki.yaml",
        obs_dir / "tempo" / "tempo.yaml",
        obs_dir / "pyroscope" / "pyroscope.yaml",
        obs_dir / "grafana" / "provisioning" / "dashboards" / "dashboards.yaml",
    )
    for cfg in yaml_configs:
        if not cfg.is_file():
            errors.append(f"Missing config file: {cfg}")
            continue
        try:
            parsed = parse_yaml_subset(cfg)
            if not isinstance(parsed, dict) or not parsed:
                errors.append(f"Config file must be a non-empty mapping: {cfg}")
            elif cfg.name == "pyroscope.yaml":
                pdb = parsed.get("pyroscopedb")
                if isinstance(pdb, dict):
                    if "data-path" in pdb:
                        errors.append(
                            f"{cfg}: pyroscopedb uses 'data_path' (underscore), not 'data-path' in Pyroscope 1.19.x"
                        )
                    if "retention" in pdb:
                        errors.append(
                            f"{cfg}: pyroscopedb does not support 'retention' in Pyroscope 1.19.x; use limits.compactor_blocks_retention_period"
                        )
                    if not pdb.get("data_path"):
                        errors.append(f"{cfg}: pyroscopedb.data_path must be configured")
                limits = parsed.get("limits")
                if not isinstance(limits, dict) or not limits.get("compactor_blocks_retention_period"):
                    errors.append(
                        f"{cfg}: limits.compactor_blocks_retention_period must be configured"
                    )
        except ValueError as exc:
            errors.append(f"YAML parse error in {cfg}: {exc}")

    alloy_cfg = obs_dir / "alloy" / "config.alloy"
    if not alloy_cfg.is_file():
        errors.append(f"Missing Alloy config file: {alloy_cfg}")
    else:
        text = alloy_cfg.read_text(encoding="utf-8")
        if text.count("{") != text.count("}") or text.count("{") == 0:
            errors.append(f"Alloy config has unbalanced or missing braces: {alloy_cfg}")
        for required_tok in (
            'otelcol.receiver.otlp',
            'prometheus.remote_write',
            'http://mimir:9009/api/v1/push',
            'http://loki:3100/otlp',
            'http://tempo:4318',
        ):
            if required_tok not in text:
                errors.append(f"Alloy config missing required token {required_tok!r}: {alloy_cfg}")


def check_datasources(obs_dir: pathlib.Path, errors: list[str]) -> dict[str, str]:
    ds_path = obs_dir / "grafana" / "provisioning" / "datasources" / "datasources.yaml"
    if not ds_path.is_file():
        errors.append(f"Missing Grafana datasources provisioning file: {ds_path}")
        return {}

    try:
        data = parse_yaml_subset(ds_path)
    except ValueError as exc:
        errors.append(f"Datasources YAML parse error: {exc}")
        return {}

    ds_list = data.get("datasources") if isinstance(data, dict) else None
    if not isinstance(ds_list, list):
        errors.append("Datasources provisioning must define a `datasources` list")
        return {}

    by_uid: dict[str, dict[str, Any]] = {}
    defaults: list[str] = []
    for ds in ds_list:
        if not isinstance(ds, dict):
            errors.append("Each datasource entry must be a mapping")
            continue
        uid = ds.get("uid")
        ds_type = ds.get("type")
        if not isinstance(uid, str) or not isinstance(ds_type, str):
            errors.append(f"Datasource entry missing uid/type: {ds!r}")
            continue
        if uid in by_uid:
            errors.append(f"Duplicate datasource uid: {uid}")
        by_uid[uid] = ds
        if ds.get("isDefault") is True:
            defaults.append(uid)

    uid_to_type = {uid: str(ds["type"]) for uid, ds in by_uid.items()}
    for req_uid, req_type in REQUIRED_DATASOURCES.items():
        if req_uid not in by_uid:
            errors.append(f"Missing required datasource uid '{req_uid}'")
        elif uid_to_type[req_uid] != req_type:
            errors.append(
                f"Datasource '{req_uid}' must have type '{req_type}', got '{uid_to_type[req_uid]}'"
            )

    if defaults != ["mimir"]:
        errors.append(f"Exactly 'mimir' must be isDefault: true, got: {defaults}")

    # Cross-signal correlation checks
    loki = by_uid.get("loki", {})
    loki_json = loki.get("jsonData") if isinstance(loki.get("jsonData"), dict) else {}
    derived = loki_json.get("derivedFields") or []
    if not any(isinstance(f, dict) and f.get("datasourceUid") == "tempo" for f in derived):
        errors.append("Loki datasource must configure derivedFields linking to datasourceUid 'tempo'")
    for field in derived:
        if isinstance(field, dict) and field.get("matcherType") == "label":
            regex = str(field.get("matcherRegex") or "").strip()
            if regex in OVERBROAD_LABEL_REGEXES or "trace_id" not in regex:
                errors.append(
                    f"Loki derivedFields label matcherRegex '{regex}' must specifically match label key 'trace_id' (e.g. '^trace_id$')"
                )

    tempo = by_uid.get("tempo", {})
    tempo_json = tempo.get("jsonData") if isinstance(tempo.get("jsonData"), dict) else {}
    for field_name, target_uid in (
        ("tracesToLogsV2", "loki"),
        ("tracesToProfiles", "pyroscope"),
        ("tracesToMetrics", "mimir"),
    ):
        section = tempo_json.get(field_name)
        if not isinstance(section, dict) or section.get("datasourceUid") != target_uid:
            errors.append(
                f"Tempo datasource {field_name}.datasourceUid must reference '{target_uid}'"
            )

    return uid_to_type


def iter_panels(panels: list[dict[str, Any]]) -> list[dict[str, Any]]:
    collected: list[dict[str, Any]] = []
    for panel in panels:
        if not isinstance(panel, dict):
            continue
        collected.append(panel)
        nested = panel.get("panels")
        if isinstance(nested, list):
            collected.extend(iter_panels(nested))
    return collected


def check_dashboard(obs_dir: pathlib.Path, uid_to_type: dict[str, str], errors: list[str]) -> None:
    dash_path = (
        obs_dir
        / "grafana"
        / "provisioning"
        / "dashboards"
        / "shitateya-studio-performance.json"
    )
    if not dash_path.is_file():
        errors.append(f"Missing dashboard JSON: {dash_path}")
        return

    try:
        dash = json.loads(dash_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        errors.append(f"Dashboard JSON parse error: {exc}")
        return

    if dash.get("title") != REQUIRED_DASHBOARD_TITLE:
        errors.append(
            f"Dashboard title must be '{REQUIRED_DASHBOARD_TITLE}', got {dash.get('title')!r}"
        )

    panels = iter_panels(dash.get("panels") or [])
    if not panels:
        errors.append("Dashboard must define panels")
        return

    def validate_ds_ref(ds_ref: Any, context: str, allow_none: bool = False) -> None:
        if ds_ref is None:
            if not allow_none:
                errors.append(f"{context}: datasource must not be null")
            return
        if not isinstance(ds_ref, dict):
            errors.append(f"{context}: invalid datasource reference {ds_ref!r}")
            return
        uid = ds_ref.get("uid")
        ds_type = ds_ref.get("type")
        if uid in ("-- Grafana --", "grafana", "$datasource"):
            return
        if uid not in uid_to_type:
            errors.append(f"{context}: references unknown datasource uid '{uid}'")
        elif ds_type and uid_to_type[uid] != ds_type:
            errors.append(
                f"{context}: datasource '{uid}' type mismatch (expected '{uid_to_type[uid]}', got '{ds_type}')"
            )

    titles_joined = " | ".join(str(p.get("title", "")) for p in panels)
    for kw in REQUIRED_PANEL_KEYWORDS:
        if kw.lower() not in titles_joined.lower():
            errors.append(f"Dashboard is missing required panel keyword '{kw}' in titles")

    for panel in panels:
        pid = panel.get("id")
        ptype = panel.get("type")
        if ptype == "row":
            continue
        validate_ds_ref(panel.get("datasource"), f"panel[{pid}]")
        for target in panel.get("targets") or []:
            if isinstance(target, dict):
                validate_ds_ref(target.get("datasource"), f"panel[{pid}].target[{target.get('refId')}]")

    templating = (dash.get("templating") or {}).get("list") or []
    for var in templating:
        if not isinstance(var, dict):
            continue
        if var.get("type") == "query":
            validate_ds_ref(var.get("datasource"), f"variable[{var.get('name')}]")
        if var.get("allValue") == ".*":
            errors.append(
                f"variable[{var.get('name')}]: allValue '.*' is rejected by Loki 3.x LogQL; use '.+' instead"
            )


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate Shitateya LGTMP + Alloy observability stack")
    parser.add_argument("--obs-dir", type=pathlib.Path, default=DEFAULT_OBS_DIR)
    args = parser.parse_args()

    errors: list[str] = []
    check_compose(args.obs_dir, errors)
    check_backend_configs(args.obs_dir, errors)
    uid_to_type = check_datasources(args.obs_dir, errors)
    if uid_to_type:
        check_dashboard(args.obs_dir, uid_to_type, errors)

    if errors:
        print("Observability stack check FAILED:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print(
        f"Observability stack check PASSED "
        f"({len(REQUIRED_SERVICES)} split services, loopback-only ports, "
        f"{len(uid_to_type)} datasources & dashboard UIDs verified)."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
