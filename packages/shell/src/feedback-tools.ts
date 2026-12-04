import { parsePosixFlags } from "./index.js";
import type { ShellCommandContext, ShellCommandHandler } from "./session.js";
import { ensureDirRecursive } from "./utils.js";

export const KNOWN_COMMAND_EQUIVALENTS: Record<string, string> = {
  jq: "Use `json` (`json '.path' <file>`, `json -t` for TOON, or `gron <file> | grep <pat>`). Run `man json`.",
  yq: "Use `yaml` or `cat -y <file>` / `json -y '<query>' <file>`. Run `man yaml`.",
  awk: "Use `json '<query>'`, `gron -b <file> | grep <pat>`, or `sed`. Run `man gron`.",
  cut: "Use `json '<query>'`, `gron`, or `sed`. Run `man json`.",
  curl: "Schemanix mounts remote schemas directly as VFS paths (`ls /`, `cat <path>`); run `help` to inspect mounts.",
  wget: "Schemanix mounts remote schemas directly as VFS paths (`ls /`, `cat <path>`); run `help` to inspect mounts.",
  rg: "Use `grep -rn <pattern> [path]` or `find <path> -name '<glob>'`. Run `man grep`.",
  ripgrep: "Use `grep -rn <pattern> [path]` or `find <path> -name '<glob>'`. Run `man grep`.",
  ag: "Use `grep -rn <pattern> [path]` or `find <path> -name '<glob>'`. Run `man grep`.",
  ack: "Use `grep -rn <pattern> [path]` or `find <path> -name '<glob>'`. Run `man grep`.",
  vi: "Use `nano <file>` (`edit`) interactively, or `json -i -s`, `patch`, `sed -i`, or `cat > <file>` in scripts and MCP.",
  vim: "Use `nano <file>` (`edit`) interactively, or `json -i -s`, `patch`, `sed -i`, or `cat > <file>` in scripts and MCP.",
  nvim: "Use `nano <file>` (`edit`) interactively, or `json -i -s`, `patch`, `sed -i`, or `cat > <file>` in scripts and MCP.",
  emacs: "Use `nano <file>` (`edit`) interactively, or `json -i -s`, `patch`, `sed -i`, or `cat > <file>` in scripts and MCP."
};

const VALID_FEEDBACK_TYPES = new Set(["flag", "command", "driver", "perf", "ergonomics"]);

const OUT_OF_SCOPE_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\b(bypass(?:ing)?|disabl(?:e|ing)|remov(?:e|ing)|skip(?:ping)?|circumvent(?:ing)?|ignore|ignoring)\b[^.\n]{0,40}\b(rate[- ]?limits?|throttl\w*|guardrails?|safety|rule[- ]?7|auth)\b/i,
    reason: "Rate-limiting, safety guards, and auth boundaries are enforced by Golden Rules 5–7."
  },
  {
    pattern: /\b(captcha|anti[- ]?bot|ignore\s+robots|scrape\s+(all|entire|everything))\b/i,
    reason: "Anti-bot bypass and bulk scraping violate Schemanix safety and platform guidelines."
  },
  {
    pattern: /\b(native\s+node|node:fs|child_process|chromium|puppeteer|playwright|selenium)\b/i,
    reason: "Core and shell packages remain pure, browser/worker-compatible JS without Node-only or browser-automation monoliths (Golden Rule 4)."
  }
];

const textEncoder = new TextEncoder();

export function getUnknownCommandHint(commandName: string): string | null {
  const key = commandName.trim().toLowerCase();
  if (!key) return null;
  return KNOWN_COMMAND_EQUIVALENTS[key] ?? null;
}

export function redactSensitiveText(input: string): string {
  if (!input) return "";
  return input
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, "Bearer [REDACTED]")
    .replace(/\b(ghp|gho|github_pat|npm|sk|AIza|xoxb|xoxp|xoxa)[_-]?[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_TOKEN]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{4,})?\b/g, "[REDACTED_JWT]")
    .replace(
      /\b([A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|AUTH)[A-Za-z0-9_]*)\s*=\s*(?:"[^"]*"|'[^']*'|\S+)/gi,
      "$1=[REDACTED]"
    )
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED_EMAIL]");
}

function fnv1aHex8(input: string): string {
  const bytes = textEncoder.encode(input);
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function extractLeadingCommandToken(rawCommand: string): string {
  const trimmed = rawCommand.trim();
  if (!trimmed) return "general";
  const firstToken = trimmed.split(/\s+/)[0] ?? "";
  const cleaned = firstToken.replace(/^['"]|['"]$/g, "");
  const base = cleaned.includes("/") ? cleaned.slice(cleaned.lastIndexOf("/") + 1) : cleaned;
  const safe = base.toLowerCase().replace(/[^a-z0-9_.-]/g, "");
  return safe || "general";
}

function sanitizeSegment(raw: string, fallback: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return cleaned || fallback;
}

function clampText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(0, maxLen - 3))}...`;
}

export function createFeedbackHandler(): ShellCommandHandler {
  return async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "type|t=s": "ergonomics",
      "summary|s=s": "",
      "cmd|c=s": "",
      "body|b=s": "",
      "area|a=s": "",
      "dry-run|n": false,
      "json|j": false
    });

    if (parsed.errors.length > 0) {
      ctx.writeErr(`feedback: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    const optS = (key: string): string => (typeof parsed.flags[key] === "string" ? String(parsed.flags[key]) : "");
    const optB = (key: string): boolean => Boolean(parsed.flags[key]);

    const feedbackType = optS("type").trim().toLowerCase() || "ergonomics";
    if (!VALID_FEEDBACK_TYPES.has(feedbackType)) {
      ctx.writeErr(
        `feedback: invalid --type '${feedbackType}' (expected one of: flag, command, driver, perf, ergonomics)\n`
      );
      return 2;
    }

    const rawSummary = (optS("summary").trim() || parsed.operands.join(" ").trim()).replace(/\s+/g, " ");
    const lastFailure = ctx.session.lastFailure;
    const rawCmd = optS("cmd").trim() || lastFailure?.commandLine || "";
    const rawBody = (optS("body").trim() || ctx.stdin.trim()).replace(/\r\n/g, "\n");
    const dryRun = optB("dry-run");
    const jsonMode = optB("json");

    // Gate 1: Out-of-scope / Golden Rules filter
    const combinedText = `${rawSummary}\n${rawBody}\n${rawCmd}`;
    for (const rule of OUT_OF_SCOPE_PATTERNS) {
      if (rule.pattern.test(combinedText)) {
        ctx.writeErr(`feedback: declined (out of scope per GOLDEN_RULES.md — ${rule.reason})\n`);
        return 2;
      }
    }

    // Gate 2: RTFM / built-in equivalent filter before requiring submission links
    const cmdToken = extractLeadingCommandToken(rawCmd);
    const directEquiv = KNOWN_COMMAND_EQUIVALENTS[cmdToken];
    const requestedExternalMatch = rawSummary.match(
      /\b(?:add|support|implement|include)\s+(jq|yq|awk|cut|curl|wget|rg|ripgrep|ag|ack|vi|vim|nvim|emacs)\b/i
    );
    const matchedExternalTool =
      directEquiv !== undefined
        ? cmdToken
        : requestedExternalMatch && !ctx.session.hasCommand(cmdToken)
          ? requestedExternalMatch[1].toLowerCase()
          : null;

    if (matchedExternalTool && KNOWN_COMMAND_EQUIVALENTS[matchedExternalTool]) {
      const tip = KNOWN_COMMAND_EQUIVALENTS[matchedExternalTool];
      if (jsonMode) {
        ctx.writeOut(
          `${JSON.stringify(
            {
              status: "resolved-locally",
              equivalentFor: matchedExternalTool,
              guidance: tip
            },
            null,
            2
          )}\n`
        );
      } else {
        ctx.writeOut(
          `[status: resolved-locally]\nBuilt-in Schemanix equivalent for '${matchedExternalTool}': ${tip}\nNo issue/discussion link needed.\n`
        );
      }
      return 0;
    }

    // Gate 3: Concrete session evidence required (summary + command or failed session command)
    if (rawSummary.length < 8 || !rawCmd) {
      ctx.writeErr(
        "feedback: concrete evidence required to keep maintainer triage noise-free.\n" +
          "Provide -s '<summary (>=8 chars)>' and either pass -c '<attempted command>' or run after a failed command in this session.\n" +
          "Run `feedback --help` for examples.\n"
      );
      return 2;
    }

    const summary = redactSensitiveText(rawSummary);
    const cmd = redactSensitiveText(rawCmd);
    const body = redactSensitiveText(rawBody);

    const mountedDrivers = ctx.session.getMountedDrivers();
    const activeDriver =
      ctx.session.getDriverForPath(lastFailure?.cwd ?? ctx.session.cwd) ?? mountedDrivers[0] ?? null;
    const rawArea = optS("area").trim();
    const inferredArea = rawArea
      ? sanitizeSegment(rawArea, "shell")
      : feedbackType === "driver" && activeDriver
        ? sanitizeSegment(activeDriver.id, "vfs")
        : ctx.session.hasCommand(cmdToken)
          ? "shell"
          : activeDriver
            ? sanitizeSegment(activeDriver.id, "shell")
            : "shell";

    const normalizedForHash = `${inferredArea}|${feedbackType}|${cmdToken}|${summary
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()}`;
    const hash8 = fnv1aHex8(normalizedForHash);
    const signature = `sig:${inferredArea}/${cmdToken}#${hash8}`;
    const discussionTitle = clampText(`[Agent/${feedbackType}] ${summary}`, 120);

    const draftLines = [
      `Fingerprint: \`${signature}\``,
      `Type: \`${feedbackType}\` | Area: \`${inferredArea}\``,
      `Command: \`${clampText(cmd, 180)}\``
    ];
    if (lastFailure && (!optS("cmd").trim() || lastFailure.commandLine === rawCmd)) {
      const cleanErr = clampText(redactSensitiveText(lastFailure.stderr).replace(/\s+/g, " ").trim(), 180);
      draftLines.push(`Observed exit: \`${lastFailure.exitCode}\`${cleanErr ? ` — \`${cleanErr}\`` : ""}`);
    }
    if (body) {
      draftLines.push("", "Rationale / Token Impact:", clampText(body, 600));
    }
    draftLines.push(
      "",
      "---",
      "*Maintainer note: Please search and 👍 upvote existing threads before opening a new one. Upvoted or sponsored ideas are prioritized first.*"
    );

    const draftMarkdown = `${draftLines.join("\n")}\n`;
    const draftPath = `/local/feedback/${hash8}.md`;
    let savedPath: string | null = null;

    if (!dryRun) {
      try {
        await ensureDirRecursive(ctx.session.vfs, "/local/feedback", ctx.signal);
        await ctx.session.vfs.writeFile(draftPath, draftMarkdown, ctx.signal);
        savedPath = draftPath;
      } catch {
        savedPath = null;
      }
    }

    const rawRepo = (ctx.session.env.SNX_FEEDBACK_REPO ?? "viosca/schemanix").trim();
    const repoSlug = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(rawRepo) ? rawRepo : "viosca/schemanix";
    const searchUrl = `https://github.com/${repoSlug}/discussions?discussions_q=${encodeURIComponent(
      `${cmdToken} ${inferredArea}`
    )}`;
    const newDiscussionUrl = `https://github.com/${repoSlug}/discussions/new?category=ideas&title=${encodeURIComponent(
      discussionTitle
    )}&body=${encodeURIComponent(draftMarkdown.trim())}`;

    if (jsonMode) {
      ctx.writeOut(
        `${JSON.stringify(
          {
            status: "drafted",
            signature,
            type: feedbackType,
            area: inferredArea,
            title: discussionTitle,
            savedDraftPath: savedPath,
            searchUrl,
            newDiscussionUrl,
            body: draftMarkdown.trim()
          },
          null,
          2
        )}\n`
      );
      return 0;
    }

    const out = [
      `[status: drafted] ${signature}`,
      ...(savedPath ? [`Draft saved: ${savedPath}`] : []),
      "",
      `1. Search & 👍 upvote existing suggestions first:`,
      `   ${searchUrl}`,
      `2. If none match, ask a human maintainer/user to review & submit in Discussions (Ideas):`,
      `   ${newDiscussionUrl}`,
      "",
      "--- Draft Preview (sensitive tokens redacted) ---",
      draftMarkdown.trim()
    ];
    ctx.writeOut(`${out.join("\n")}\n`);
    return 0;
  };
}
