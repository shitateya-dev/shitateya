import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function stripRustCommentsOnly(source: string): string {
  const out: string[] = [];
  let i = 0;
  const n = source.length;
  let blockDepth = 0;
  let inString = false;

  while (i < n) {
    const ch = source[i];
    const nxt = i + 1 < n ? source[i + 1] : "";

    if (blockDepth > 0) {
      if (ch === "/" && nxt === "*") {
        blockDepth += 1;
        out.push("  ");
        i += 2;
      } else if (ch === "*" && nxt === "/") {
        blockDepth -= 1;
        out.push("  ");
        i += 2;
      } else if (ch === "\n") {
        out.push("\n");
        i += 1;
      } else {
        out.push(" ");
        i += 1;
      }
      continue;
    }

    if (inString) {
      if (ch === "\\" && i + 1 < n) {
        out.push(source.slice(i, i + 2));
        i += 2;
      } else if (ch === '"') {
        inString = false;
        out.push(ch);
        i += 1;
      } else {
        out.push(ch);
        i += 1;
      }
      continue;
    }

    if (ch === "/" && nxt === "/") {
      while (i < n && source[i] !== "\n") {
        out.push(" ");
        i += 1;
      }
      continue;
    }

    if (ch === "/" && nxt === "*") {
      blockDepth = 1;
      out.push("  ");
      i += 2;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out.push(ch);
      i += 1;
      continue;
    }

    out.push(ch);
    i += 1;
  }

  return out.join("");
}

function extractBraceBlock(source: string, openBraceIndex: number): string | null {
  if (openBraceIndex < 0 || openBraceIndex >= source.length || source[openBraceIndex] !== "{") {
    return null;
  }
  let depth = 0;
  let inString = false;
  for (let i = openBraceIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (ch === "\\" && i + 1 < source.length) {
        i += 1;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return source.slice(openBraceIndex, i + 1);
      }
    }
  }
  return null;
}

function findDuplicates(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const item of items) {
    if (seen.has(item)) {
      duplicates.add(item);
    }
    seen.add(item);
  }
  return [...duplicates].sort();
}

function extractDefaultMcpTools(domainSource: string): string[] {
  const cleaned = stripRustCommentsOnly(domainSource);
  const sig = /pub fn default_mcp_tools\(\)\s*->\s*Vec<McpToolDescriptor>\s*\{/.exec(cleaned);
  if (!sig) {
    throw new Error("default_mcp_tools() not found in agent_bridge/domain/mod.rs");
  }
  const body = extractBraceBlock(cleaned, sig.index + sig[0].length - 1);
  if (!body) {
    throw new Error("Failed to parse default_mcp_tools() body");
  }
  return [...body.matchAll(/\btool\(\s*"([a-z0-9_]+)"/g)].map((match) => match[1]);
}

function extractHeadlessDispatchTools(headlessDir: string): string[] {
  const modPath = path.join(headlessDir, "mod.rs");
  const cleaned = stripRustCommentsOnly(readFileSync(modPath, "utf-8"));
  const sig =
    /fn execute_tool\(&self,\s*tool_name:\s*&str,\s*arguments:\s*&Value\)\s*->\s*Result<Value,\s*AgentBridgeError>\s*\{/.exec(
      cleaned,
    );
  if (!sig) {
    throw new Error("execute_tool() not found in src-tauri/src/headless/mod.rs");
  }
  const body = extractBraceBlock(cleaned, sig.index + sig[0].length - 1);
  if (!body) {
    throw new Error("Failed to parse execute_tool() body");
  }

  const tools = [...body.matchAll(/"([a-z0-9_]+)"\s*=>/g)].map((match) => match[1]);
  const seenTargets = new Set<string>();

  for (const call of body.matchAll(/\b([a-z0-9_]+)::(try_execute(?:_stateless)?)\s*\(/g)) {
    const [, moduleName, fnName] = call;
    const key = `${moduleName}::${fnName}`;
    if (seenTargets.has(key)) {
      continue;
    }
    seenTargets.add(key);

    const subPath = path.join(headlessDir, `${moduleName}.rs`);
    const subCleaned = stripRustCommentsOnly(readFileSync(subPath, "utf-8"));
    const subSig = new RegExp(
      `fn\\s+${fnName}\\s*\\([^)]*\\)\\s*->\\s*Option<Result<Value,\\s*AgentBridgeError>>\\s*\\{`,
    ).exec(subCleaned);
    if (!subSig) {
      throw new Error(`${fnName}() not found in src-tauri/src/headless/${moduleName}.rs`);
    }
    const subBody = extractBraceBlock(subCleaned, subSig.index + subSig[0].length - 1);
    if (!subBody) {
      throw new Error(`Failed to parse ${fnName}() body in ${moduleName}.rs`);
    }
    for (const match of subBody.matchAll(/"([a-z0-9_]+)"\s*=>/g)) {
      tools.push(match[1]);
    }
  }

  // Guard against orphaned try_execute* dispatchers in headless/ that mod.rs forgot to wire
  for (const entry of readdirSync(headlessDir)) {
    if (!entry.endsWith(".rs") || entry === "mod.rs" || entry === "tests.rs") {
      continue;
    }
    const moduleName = entry.slice(0, -3);
    const subCleaned = stripRustCommentsOnly(readFileSync(path.join(headlessDir, entry), "utf-8"));
    for (const def of subCleaned.matchAll(
      /fn\s+(try_execute(?:_stateless)?)\s*\([^)]*\)\s*->\s*Option<Result<Value,\s*AgentBridgeError>>\s*\{/g,
    )) {
      const key = `${moduleName}::${def[1]}`;
      if (!seenTargets.has(key)) {
        throw new Error(
          `Unwired headless dispatcher ${key}() in src-tauri/src/headless/${entry} is not called from execute_tool()`,
        );
      }
    }
  }

  return tools;
}

interface ParsedGuideTools {
  declaredCount: number;
  tools: string[];
}

function extractMarkdownSection(
  markdown: string,
  headingPattern: RegExp,
): { match: RegExpExecArray; body: string } | null {
  const match = headingPattern.exec(markdown);
  if (!match) {
    return null;
  }
  const bodyStart = match.index + match[0].length;
  const rest = markdown.slice(bodyStart);
  const nextBoundary = /\r?\n(?:---|##\s)/.exec(rest);
  const body = nextBoundary ? rest.slice(0, nextBoundary.index) : rest;
  return { match, body };
}

function extractAgentGuideTools(guideMarkdown: string): ParsedGuideTools {
  const extracted = extractMarkdownSection(
    guideMarkdown,
    /^## 5\. MCP ツール一覧（全 (\d+) ツール）\s*$/m,
  );
  if (!extracted) {
    throw new Error(
      "Section '## 5. MCP ツール一覧（全 N ツール）' not found in docs/agent-guide.md",
    );
  }
  const declaredCount = Number.parseInt(extracted.match[1], 10);
  const tools: string[] = [];
  for (const rawLine of extracted.body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("|") || line.startsWith("| カテゴリ") || line.startsWith("| :---")) {
      continue;
    }
    const cols = line
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((col) => col.trim());
    if (cols.length >= 2) {
      for (const match of cols[1].matchAll(/`([a-z0-9_]+)`/g)) {
        tools.push(match[1]);
      }
    }
  }
  return { declaredCount, tools };
}

interface SyncEvaluation {
  ok: boolean;
  errors: string[];
}

function evaluateMcpDocsSync(
  registeredTools: readonly string[],
  dispatchedTools: readonly string[],
  guide: ParsedGuideTools,
  readmeDeclaredCount: number | null,
): SyncEvaluation {
  const errors: string[] = [];

  const regDups = findDuplicates(registeredTools);
  if (regDups.length > 0) {
    errors.push(`default_mcp_tools() に重複があります: ${regDups.join(", ")}`);
  }
  const dispDups = findDuplicates(dispatchedTools);
  if (dispDups.length > 0) {
    errors.push(`headless execute_tool() に重複があります: ${dispDups.join(", ")}`);
  }

  const regSet = new Set(registeredTools);
  const dispSet = new Set(dispatchedTools);
  const missingInHeadless = [...regSet].filter((t) => !dispSet.has(t)).sort();
  const extraInHeadless = [...dispSet].filter((t) => !regSet.has(t)).sort();
  if (missingInHeadless.length > 0) {
    errors.push(
      `default_mcp_tools() にあるが headless ディスパッチャに未実装の道具: ${missingInHeadless.join(", ")}`,
    );
  }
  if (extraInHeadless.length > 0) {
    errors.push(
      `headless ディスパッチャにあるが default_mcp_tools() に未登録の道具: ${extraInHeadless.join(", ")}`,
    );
  }

  const guideDups = findDuplicates(guide.tools);
  if (guideDups.length > 0) {
    errors.push(`docs/agent-guide.md に重複記載された道具があります: ${guideDups.join(", ")}`);
  }

  const guideSet = new Set(guide.tools);
  const missingInGuide = [...regSet].filter((t) => !guideSet.has(t)).sort();
  const staleInGuide = [...guideSet].filter((t) => !regSet.has(t)).sort();
  if (missingInGuide.length > 0) {
    errors.push(
      `docs/agent-guide.md に不足している道具 (${missingInGuide.length} 件): ${missingInGuide.join(", ")}`,
    );
  }
  if (staleInGuide.length > 0) {
    errors.push(
      `docs/agent-guide.md に残った古い／未実装の道具 (${staleInGuide.length} 件): ${staleInGuide.join(", ")}`,
    );
  }
  if (guide.declaredCount !== regSet.size) {
    errors.push(
      `docs/agent-guide.md 見出しの件数表記が不一致: 記載 ${guide.declaredCount} 件 != 実装 ${regSet.size} 件`,
    );
  }
  if (readmeDeclaredCount === null) {
    errors.push("README.md に 'shitateya mcp ... 全 N ツール対応' の記載が見つかりません");
  } else if (readmeDeclaredCount !== regSet.size) {
    errors.push(
      `README.md のツール件数表記が不一致: 記載 ${readmeDeclaredCount} 件 != 実装 ${regSet.size} 件`,
    );
  }

  return { ok: errors.length === 0, errors };
}

describe("AI エージェント導入案内書と MCP 道具一覧の自動同期シナリオ (Issue #80)", () => {
  const domainSource = readFileSync(
    path.join(REPO_ROOT, "crates/shitateya-core/src/features/agent_bridge/domain/mod.rs"),
    "utf-8",
  );
  const headlessDir = path.join(REPO_ROOT, "src-tauri/src/headless");
  const guideMarkdown = readFileSync(path.join(REPO_ROOT, "docs/agent-guide.md"), "utf-8");
  const readmeMarkdown = readFileSync(path.join(REPO_ROOT, "README.md"), "utf-8");

  it("案内書（docs/agent-guide.md と README.md）の道具一覧・総数が実装（tools/list と headless/）と 100% 一致する", () => {
    const registeredTools = extractDefaultMcpTools(domainSource);
    const dispatchedTools = extractHeadlessDispatchTools(headlessDir);
    const guide = extractAgentGuideTools(guideMarkdown);
    const readmeMatch = /shitateya mcp[^\n]*全 (\d+) ツール対応/.exec(readmeMarkdown);
    const readmeCount = readmeMatch ? Number.parseInt(readmeMatch[1], 10) : null;

    expect(registeredTools.length).toBeGreaterThan(0);

    const result = evaluateMcpDocsSync(registeredTools, dispatchedTools, guide, readmeCount);
    expect(result.errors, result.errors.join("\n")).toEqual([]);
    expect(result.ok).toBe(true);
    expect(guide.declaredCount).toBe(registeredTools.length);
    expect(guide.tools.length).toBe(registeredTools.length);
    expect(readmeCount).toBe(registeredTools.length);
  });

  it("道具が追加・削除されたのに案内書が追随していない場合、差分付きの失敗メッセージで検知できる", () => {
    const registeredTools = extractDefaultMcpTools(domainSource);
    const dispatchedTools = extractHeadlessDispatchTools(headlessDir);
    const guide = extractAgentGuideTools(guideMarkdown);

    // 新しい道具が追加されたのに案内書を更新し忘れたケース
    const afterAddition = evaluateMcpDocsSync(
      [...registeredTools, "hypothetical_new_tool"],
      [...dispatchedTools, "hypothetical_new_tool"],
      guide,
      registeredTools.length,
    );
    expect(afterAddition.ok).toBe(false);
    expect(afterAddition.errors.some((e) => e.includes("hypothetical_new_tool"))).toBe(true);
    expect(afterAddition.errors.some((e) => e.includes("見出しの件数表記が不一致"))).toBe(true);

    // 道具が削除されたのに案内書に古い名前が残っているケース
    const removedName = registeredTools[0];
    const afterRemoval = evaluateMcpDocsSync(
      registeredTools.slice(1),
      dispatchedTools.filter((t) => t !== removedName),
      guide,
      registeredTools.length - 1,
    );
    expect(afterRemoval.ok).toBe(false);
    expect(afterRemoval.errors.some((e) => e.includes(removedName))).toBe(true);
  });

  it("案内書だけを読んだ利用者が、動画の音だけを消す手順と映像ごと隠す手順の違いを見分けられる", () => {
    const muteSection = extractMarkdownSection(
      guideMarkdown,
      /^### 4\.4 動画の音だけを消す手順と、映像ごと隠す手順の違い\s*$/m,
    );
    expect(muteSection).not.toBeNull();
    const section = muteSection?.body ?? "";

    // 動画の音だけを消して映像を残す手順が明示されている
    expect(section).toContain("set_clip_audio_mix");
    expect(section).toContain("muted");
    expect(section).toMatch(/映像.*残/);

    // 映像ごと隠す手順（映像トラックの set_track_state や単一クリップの opacity / remove_timeline_clip）との違いが明示されている
    expect(section).toContain("set_track_state");
    expect(section).toContain("visible: false");
    expect(section).toContain("update_clip_transform");
    expect(section).toContain("opacity");
    expect(section).toContain("remove_timeline_clip");
  });
});
