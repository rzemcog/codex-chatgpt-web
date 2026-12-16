import { createHash } from "node:crypto";
import { basename } from "node:path";
import { isReadableCompactionSummaryText, SUMMARY_PREFIX } from "../../responses/compaction";
import type { CodexContentPart, CodexParsedRequest } from "../../types";
import { extractChatGptTurnIdentity } from "./environment";

function messageText(item: Record<string, unknown>): string | undefined {
  const content = item.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  return content.flatMap(block => {
    if (!block || typeof block !== "object" || Array.isArray(block)) return [];
    const text = (block as { text?: unknown }).text;
    return typeof text === "string" ? [text] : [];
  }).join("\n");
}

/** Native compaction remains part of the exact identity of a replayed Codex turn. */
function compactionEpoch(input: unknown[] | undefined): unknown {
  return input?.findLast(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const record = item as Record<string, unknown>;
    return record.type === "compaction"
      || record.type === "compaction_summary"
      || record.type === "context_compaction"
      || (record.role === "user" && messageText(record)?.startsWith(`${SUMMARY_PREFIX}\n`));
  }) ?? null;
}

export function chatGptConversationKey(
  parsed: CodexParsedRequest,
  namespace: string,
): string | undefined {
  const identity = extractChatGptTurnIdentity(parsed);
  if (!identity.threadId) return undefined;
  const raw = parsed._rawBody as { input?: unknown[] } | undefined;
  return createHash("sha256").update(JSON.stringify({
    namespace,
    threadId: identity.threadId,
    modelId: parsed.modelId,
    reasoning: parsed.options.reasoning,
    ...(parsed._chatgptModelFamily ? { modelFamily: parsed._chatgptModelFamily } : {}),
    compaction: compactionEpoch(raw?.input),
  })).digest("hex");
}

export function hasCompactionEpoch(parsed: CodexParsedRequest): boolean {
  const raw = parsed._rawBody as { input?: unknown[] } | undefined;
  if (compactionEpoch(raw?.input) !== null) return true;
  return parsed.context.messages.some(
    message => message.role === "user" && isReadableCompactionSummaryText(message.content),
  );
}

export function chatGptThreadKey(
  parsed: CodexParsedRequest,
  namespace: string,
): string | undefined {
  const identity = extractChatGptTurnIdentity(parsed);
  if (identity.threadId) {
    return createHash("sha256").update(JSON.stringify({
      namespace,
      threadId: identity.threadId,
    })).digest("hex");
  }
  if (identity.promptCacheKey) {
    return createHash("sha256").update(JSON.stringify({
      namespace,
      promptCacheKey: identity.promptCacheKey,
    })).digest("hex");
  }
  const firstNonCompactionUser = parsed.context.messages.find(
    message => message.role === "user" && !isReadableCompactionSummaryText(message.content),
  );
  if (firstNonCompactionUser || parsed.context.systemPrompt?.length) {
    return createHash("sha256").update(JSON.stringify({
      namespace,
      systemPrompt: parsed.context.systemPrompt ?? null,
      rootUser: firstNonCompactionUser?.content ?? null,
    })).digest("hex");
  }
  return undefined;
}

function codexContentText(content: string | CodexContentPart[]): string {
  if (typeof content === "string") return content;
  return content.filter(part => part.type === "text").map(part => part.text).join("\n");
}

function cleanUserPromptSnippet(raw: string): string {
  let text = raw;
  for (let i = 0; i < 6; i += 1) {
    const next = text.replace(/<([a-zA-Z_][\w:-]*)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g, " ");
    if (next === text) break;
    text = next;
  }
  text = text.replace(/<\/?[a-zA-Z_][\w:-]*(?:\s[^>]*)?>/g, " ");
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  return collapsed.length > 40 ? `${collapsed.slice(0, 39).trimEnd()}…` : collapsed;
}

const CODEX_BOILERPLATE_XML_TAGS = [
  "INSTRUCTIONS",
  "environment_context",
  "codex_internal_context",
  "goal_context",
] as const;

function stripCodexBoilerplate(raw: string): string {
  let text = raw.trimStart();
  let changed = true;
  while (changed && text) {
    changed = false;
    if (text.startsWith("# AGENTS.md instructions")) {
      const closeIdx = text.indexOf("</INSTRUCTIONS>");
      if (closeIdx < 0) return "";
      text = text.slice(closeIdx + "</INSTRUCTIONS>".length).trimStart();
      changed = true;
      continue;
    }
    for (const tag of CODEX_BOILERPLATE_XML_TAGS) {
      const openRe = new RegExp(`^<${tag}(?:\\s[^>]*)?>`);
      if (openRe.test(text)) {
        const closeTag = `</${tag}>`;
        const closeIdx = text.indexOf(closeTag);
        if (closeIdx < 0) return "";
        text = text.slice(closeIdx + closeTag.length).trimStart();
        changed = true;
        break;
      }
    }
  }
  return text;
}

export function extractAutoTitleMeta(
  parsed: CodexParsedRequest,
  cwd?: string,
): { project?: string; prompt?: string } | undefined {
  const project = typeof cwd === "string" && cwd.trim() ? (basename(cwd.trim()) || undefined) : undefined;
  let prompt: string | undefined;
  for (const message of parsed.context.messages) {
    if (message.role !== "user" || isReadableCompactionSummaryText(message.content)) continue;
    const stripped = stripCodexBoilerplate(codexContentText(message.content));
    if (!stripped) continue;
    const cleaned = cleanUserPromptSnippet(stripped);
    if (cleaned) {
      prompt = cleaned;
      break;
    }
  }
  if (!project && !prompt) return undefined;
  return {
    ...(project ? { project } : {}),
    ...(prompt ? { prompt } : {}),
  };
}

/** Full history remains canonical; a retained epoch receives only the suffix after its last assistant reply. */
export function retainedConversationResumeRequest(
  parsed: CodexParsedRequest,
): CodexParsedRequest | undefined {
  const lastAssistant = parsed.context.messages.findLastIndex(message => message.role === "assistant");
  if (lastAssistant < 0 || lastAssistant === parsed.context.messages.length - 1) return undefined;
  return {
    ...parsed,
    context: {
      ...parsed.context,
      messages: parsed.context.messages.slice(lastAssistant + 1),
    },
  };
}
