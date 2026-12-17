import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compileChatGptWebPrompt,
  deduplicateContextMessages,
  THIN_CONTEXT_INLINE_CHAR_BUDGET,
} from "../src/adapters/chatgpt-web/prompt";
import {
  COMPACT_PROMPT_PROFILE,
  getDefaultPromptProfileId,
  listExposedModelPromptProfiles,
  loadPromptProfilesConfig,
  PROMPT_PROFILE_COMPACT_RETAINED_USER_CHARS_MAX,
  PROMPT_PROFILE_MAX_TOOL_RESULT_CHARS_MAX,
  resolveActiveMcpInstructions,
  resolvePromptProfile,
  savePromptProfilesConfig,
  STANDARD_PROMPT_PROFILE,
  type PromptProfile,
} from "../src/adapters/chatgpt-web/prompt-profiles";
import {
  availableChatGptWebModelRoutes,
  CHATGPT_WEB_INSTANT_AUTO_COMPACT_TOKEN_LIMIT,
  CHATGPT_WEB_INSTANT_CONTEXT_WINDOW,
  CHATGPT_WEB_MEDIUM_HIGH_AUTO_COMPACT_TOKEN_LIMIT,
  CHATGPT_WEB_MEDIUM_HIGH_CONTEXT_WINDOW,
  CHATGPT_WEB_ZERO_RISK_AUTO_COMPACT_TOKEN_LIMIT,
  CHATGPT_WEB_ZERO_RISK_BACKEND_MODEL,
  CHATGPT_WEB_ZERO_RISK_CONTEXT_WINDOW,
  CHATGPT_WEB_ZERO_RISK_PRO_AUTO_COMPACT_TOKEN_LIMIT,
  CHATGPT_WEB_ZERO_RISK_PRO_CONTEXT_WINDOW,
  requireChatGptWebModelRoute,
  resolveChatGptWebContextLimits,
} from "../src/chatgpt-web-models";
import { defaultConfig } from "../src/config";
import { augmentNativeModelCatalog } from "../src/model-catalog";
import { buildCompactV1Output, COMPACT_PROMPT, resolveCompactPrompt, SUMMARY_PREFIX } from "../src/responses/compaction";
import { routeChatGptWebRequest } from "../src/server";
import type { CodexParsedRequest } from "../src/types";

const capabilities = { localToolsEnabled: true, solAvailable: false, extraHighAvailable: false, proAvailable: false };
const requestId = "request_12345678901234567890123456789012";
const tempDirs: string[] = [];
const previousHome = process.env.CODEX_CHATGPT_WEB_HOME;

function createTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "codex-prompt-profiles-"));
  tempDirs.push(dir);
  process.env.CODEX_CHATGPT_WEB_HOME = dir;
  return dir;
}

function makeRequest(modelId = "chatgpt-web-zero-risk", compaction = false): CodexParsedRequest {
  return {
    modelId,
    stream: true,
    options: {},
    context: {
      messages: [{ role: "user", content: "Inspect the repository and fix the defect.", timestamp: 1 }],
    },
    ...(compaction ? { _compactionRequest: true } : {}),
  };
}

afterEach(() => {
  if (previousHome === undefined) delete process.env.CODEX_CHATGPT_WEB_HOME;
  else process.env.CODEX_CHATGPT_WEB_HOME = previousHome;
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("prompt profiles", () => {
  test("defaults to standard when prompt-profiles.json does not exist", () => {
    createTempHome();
    const loaded = loadPromptProfilesConfig();
    expect(loaded.defaultProfileId).toBe("standard");
    expect(loaded.profiles).toEqual([]);
    expect(getDefaultPromptProfileId()).toBe("standard");
    expect(resolvePromptProfile("standard")).toEqual(STANDARD_PROMPT_PROFILE);
    expect(resolvePromptProfile("compact")).toEqual(COMPACT_PROMPT_PROFILE);
  });

  test("reads custom profiles dynamically from disk on every call", () => {
    createTempHome();
    savePromptProfilesConfig({
      version: 1,
      defaultProfileId: "my-fast",
      profiles: [{
        id: "my-fast",
        name: "My Fast",
        baseProfile: "compact",
        exposeAsModel: true,
        slimResumePrompt: true,
        slimCompactionPrompt: true,
        mcpInstructions: "Use request_id directly.",
      }],
    });
    expect(getDefaultPromptProfileId()).toBe("my-fast");
    expect(resolveActiveMcpInstructions()).toBe("Use request_id directly.");
    expect(listExposedModelPromptProfiles().map(p => p.id)).toEqual(["my-fast"]);

    savePromptProfilesConfig({
      version: 1,
      defaultProfileId: "my-fast",
      profiles: [{
        id: "my-fast",
        name: "My Fast",
        baseProfile: "compact",
        exposeAsModel: true,
        slimResumePrompt: true,
        slimCompactionPrompt: true,
        mcpInstructions: "Updated MCP instructions.",
      }],
    });
    expect(resolveActiveMcpInstructions()).toBe("Updated MCP instructions.");
  });

  test("compact profile produces shorter contracts and slims resume and compaction prompts", () => {
    const standardFull = compileChatGptWebPrompt(makeRequest(), capabilities, requestId, {
      manualControl: true,
      promptProfile: STANDARD_PROMPT_PROFILE,
    });
    const compactFull = compileChatGptWebPrompt(makeRequest(), capabilities, requestId, {
      manualControl: true,
      promptProfile: COMPACT_PROMPT_PROFILE,
    });
    expect(compactFull.text.length).toBeLessThan(standardFull.text.length);
    expect(compactFull.text).toContain(`"request_id":"${requestId}"`);
    expect(compactFull.text).toContain('Selected local Codex plugin: "Codex Zero Risk".');
    expect(compactFull.text).toContain("codex_turn_start");
    expect(compactFull.text).toContain("codex_turn_complete");

    const compactResume = compileChatGptWebPrompt(makeRequest(), capabilities, requestId, {
      manualControl: true,
      promptProfile: COMPACT_PROMPT_PROFILE,
      isRetainedResume: true,
    });
    expect(compactResume.text.length).toBeLessThan(compactFull.text.length);
    expect(compactResume.text).toContain("<codex_zero_risk_request_json>");
    expect(compactResume.text).toContain("<codex_context_json>");
    expect(compactResume.text).toContain("<codex_transport_resume>");
    expect(compactResume.text).toContain("codex_turn_start");
    expect(compactResume.text).toContain("codex_turn_complete");
    expect(compactResume.text).not.toContain("Act as the model backend");
    expect(compactResume.text).not.toContain("Return only the answer");

    const compactCompaction = compileChatGptWebPrompt(makeRequest("chatgpt-web-zero-risk", true), capabilities, requestId, {
      manualControl: true,
      promptProfile: COMPACT_PROMPT_PROFILE,
    });
    expect(compactCompaction.text).not.toContain("Codex Zero Risk");
    expect(compactCompaction.text).not.toContain("widget");
    expect(compactCompaction.text).toContain("history-compaction checkpoint");
    expect(compactCompaction.text).toContain("codex_turn_start");
    expect(compactCompaction.text).toContain("codex_turn_complete");
  });

  test("applies custom profile string overrides and compactPrompt override", () => {
    const custom: PromptProfile = {
      id: "custom-1",
      name: "Custom 1",
      baseProfile: "standard",
      exposeAsModel: true,
      slimResumePrompt: false,
      slimCompactionPrompt: false,
      sharedContract: "CUSTOM_SHARED_CONTRACT",
      transportContract: "CUSTOM_TRANSPORT_CONTRACT",
      answerContract: "CUSTOM_ANSWER_CONTRACT",
      compactPrompt: "CUSTOM_COMPACT_PROMPT",
    };
    const compiled = compileChatGptWebPrompt(makeRequest(), capabilities, requestId, {
      manualControl: true,
      promptProfile: custom,
    });
    expect(compiled.text).toContain("CUSTOM_SHARED_CONTRACT");
    expect(compiled.text).toContain("CUSTOM_TRANSPORT_CONTRACT");
    expect(compiled.text).toContain("CUSTOM_ANSWER_CONTRACT");
    expect(resolveCompactPrompt(custom.compactPrompt)).toBe("CUSTOM_COMPACT_PROMPT");
    expect(resolveCompactPrompt(undefined)).toBe(COMPACT_PROMPT);
  });

  test("exposes compact and custom profiles as Zero Risk model routes and falls back safely on deleted slugs", () => {
    createTempHome();
    savePromptProfilesConfig({
      version: 1,
      defaultProfileId: "standard",
      profiles: [{
        id: "terse",
        name: "Terse",
        baseProfile: "compact",
        exposeAsModel: true,
        slimResumePrompt: true,
        slimCompactionPrompt: true,
      }, {
        id: "hidden-profile",
        name: "Hidden",
        baseProfile: "compact",
        exposeAsModel: false,
        slimResumePrompt: true,
        slimCompactionPrompt: true,
      }],
    });
    const manualConfig = {
      ...defaultConfig(),
      browserInteractionMode: "manual" as const,
      experimentalBiggerContext: false,
    };
    const slugs = availableChatGptWebModelRoutes(manualConfig).map(r => r.slug);
    expect(slugs).toContain("chatgpt-web/zero-risk");
    expect(slugs).toContain("chatgpt-web/zero-risk/terse");
    expect(slugs).not.toContain("chatgpt-web/zero-risk/hidden-profile");

    const compactRoute = requireChatGptWebModelRoute("chatgpt-web/zero-risk/compact", manualConfig);
    expect(compactRoute.promptProfileId).toBe("compact");

    const parsedTerse = makeRequest("chatgpt-web/zero-risk/terse");
    const route = routeChatGptWebRequest(parsedTerse, manualConfig);
    expect(route.promptProfileId).toBe("terse");
    expect(parsedTerse._promptProfileId).toBe("terse");
    expect(parsedTerse.modelId).toBe("chatgpt-web-zero-risk");

    // Deleted profile slug falls back to standard without throwing
    const deletedRoute = requireChatGptWebModelRoute("chatgpt-web/zero-risk/deleted-slug", manualConfig);
    expect(deletedRoute.promptProfileId).toBe("standard");
    expect(deletedRoute.backendModel).toBe("chatgpt-web-zero-risk");
  });

  test("resolves context presets and custom limits for Zero Risk routes and /v1/models", () => {
    createTempHome();
    savePromptProfilesConfig({
      version: 1,
      defaultProfileId: "instant-default",
      profiles: [
        {
          id: "instant-default",
          name: "Instant Default",
          baseProfile: "compact",
          exposeAsModel: true,
          slimResumePrompt: true,
          slimCompactionPrompt: true,
          contextPreset: "instant",
        },
        {
          id: "thinking-route",
          name: "Thinking Route",
          baseProfile: "compact",
          exposeAsModel: true,
          slimResumePrompt: true,
          slimCompactionPrompt: true,
          contextPreset: "thinking",
        },
        {
          id: "pro-route",
          name: "Pro Route",
          baseProfile: "standard",
          exposeAsModel: true,
          slimResumePrompt: false,
          slimCompactionPrompt: false,
          contextPreset: "pro",
        },
        {
          id: "custom-route",
          name: "Custom Route",
          baseProfile: "compact",
          exposeAsModel: true,
          slimResumePrompt: true,
          slimCompactionPrompt: true,
          contextPreset: "custom",
          contextWindow: 200_000,
          autoCompactTokenLimit: 175_000,
        },
        {
          id: "custom-default-ac",
          name: "Custom Default AC",
          baseProfile: "compact",
          exposeAsModel: true,
          slimResumePrompt: true,
          slimCompactionPrompt: true,
          contextPreset: "custom",
          contextWindow: 100_000,
        },
        {
          id: "inherit-route",
          name: "Inherit Route",
          baseProfile: "compact",
          exposeAsModel: true,
          slimResumePrompt: true,
          slimCompactionPrompt: true,
        },
      ],
    });

    const manualConfig = {
      ...defaultConfig(),
      browserInteractionMode: "manual" as const,
      experimentalBiggerContext: false,
    };

    // Default chatgpt-web/zero-risk route uses active default profile's preset ("instant")
    expect(resolveChatGptWebContextLimits(CHATGPT_WEB_ZERO_RISK_BACKEND_MODEL, "low", manualConfig)).toEqual({
      contextWindow: CHATGPT_WEB_INSTANT_CONTEXT_WINDOW,
      autoCompactTokenLimit: CHATGPT_WEB_INSTANT_AUTO_COMPACT_TOKEN_LIMIT,
      effectiveContextWindowPercent: Math.round((CHATGPT_WEB_INSTANT_AUTO_COMPACT_TOKEN_LIMIT / CHATGPT_WEB_INSTANT_CONTEXT_WINDOW) * 100),
    });
    expect(resolveChatGptWebContextLimits(CHATGPT_WEB_ZERO_RISK_BACKEND_MODEL, "low", manualConfig, undefined, "thinking-route")).toEqual({
      contextWindow: CHATGPT_WEB_MEDIUM_HIGH_CONTEXT_WINDOW,
      autoCompactTokenLimit: CHATGPT_WEB_MEDIUM_HIGH_AUTO_COMPACT_TOKEN_LIMIT,
      effectiveContextWindowPercent: Math.round((CHATGPT_WEB_MEDIUM_HIGH_AUTO_COMPACT_TOKEN_LIMIT / CHATGPT_WEB_MEDIUM_HIGH_CONTEXT_WINDOW) * 100),
    });
    expect(resolveChatGptWebContextLimits(CHATGPT_WEB_ZERO_RISK_BACKEND_MODEL, "low", manualConfig, undefined, "pro-route")).toEqual({
      contextWindow: CHATGPT_WEB_ZERO_RISK_PRO_CONTEXT_WINDOW,
      autoCompactTokenLimit: CHATGPT_WEB_ZERO_RISK_PRO_AUTO_COMPACT_TOKEN_LIMIT,
      effectiveContextWindowPercent: Math.round((CHATGPT_WEB_ZERO_RISK_PRO_AUTO_COMPACT_TOKEN_LIMIT / CHATGPT_WEB_ZERO_RISK_PRO_CONTEXT_WINDOW) * 100),
    });
    expect(resolveChatGptWebContextLimits(CHATGPT_WEB_ZERO_RISK_BACKEND_MODEL, "low", manualConfig, undefined, "custom-route")).toEqual({
      contextWindow: 200_000,
      autoCompactTokenLimit: 175_000,
      effectiveContextWindowPercent: 88,
    });
    expect(resolveChatGptWebContextLimits(CHATGPT_WEB_ZERO_RISK_BACKEND_MODEL, "low", manualConfig, undefined, "custom-default-ac")).toEqual({
      contextWindow: 100_000,
      autoCompactTokenLimit: 85_000,
      effectiveContextWindowPercent: 85,
    });
    expect(resolveChatGptWebContextLimits(CHATGPT_WEB_ZERO_RISK_BACKEND_MODEL, "low", manualConfig, undefined, "inherit-route")).toEqual({
      contextWindow: CHATGPT_WEB_ZERO_RISK_CONTEXT_WINDOW,
      autoCompactTokenLimit: CHATGPT_WEB_ZERO_RISK_AUTO_COMPACT_TOKEN_LIMIT,
      effectiveContextWindowPercent: Math.round((CHATGPT_WEB_ZERO_RISK_AUTO_COMPACT_TOKEN_LIMIT / CHATGPT_WEB_ZERO_RISK_CONTEXT_WINDOW) * 100),
    });

    const catalog = augmentNativeModelCatalog({
      models: [{
        slug: "gpt-5.4",
        display_name: "GPT-5.4",
        visibility: "list",
        supported_in_api: true,
        default_reasoning_level: "medium",
        supported_reasoning_levels: [{ effort: "medium", description: "Medium" }],
        multi_agent_version: "v2",
      }],
    }, manualConfig) as { models: Array<Record<string, unknown>> };
    const bySlug = new Map(catalog.models.map(m => [m.slug as string, m]));
    expect(bySlug.get("chatgpt-web/zero-risk")?.context_window).toBe(CHATGPT_WEB_INSTANT_CONTEXT_WINDOW);
    expect(bySlug.get("chatgpt-web/zero-risk")?.auto_compact_token_limit).toBe(CHATGPT_WEB_INSTANT_AUTO_COMPACT_TOKEN_LIMIT);
    expect(bySlug.get("chatgpt-web/zero-risk/custom-route")?.context_window).toBe(200_000);
    expect(bySlug.get("chatgpt-web/zero-risk/custom-route")?.auto_compact_token_limit).toBe(175_000);
    expect(bySlug.get("chatgpt-web/zero-risk/inherit-route")?.context_window).toBe(CHATGPT_WEB_ZERO_RISK_CONTEXT_WINDOW);
  });

  test("falls back safely when custom context limits on disk are out of bounds", () => {
    createTempHome();
    savePromptProfilesConfig({
      version: 1,
      defaultProfileId: "standard",
      profiles: [{
        id: "bad-custom",
        name: "Bad Custom",
        baseProfile: "compact",
        exposeAsModel: true,
        slimResumePrompt: true,
        slimCompactionPrompt: true,
        contextPreset: "custom",
        contextWindow: 500,
        autoCompactTokenLimit: 400,
      }],
    });
    const resolved = resolvePromptProfile("bad-custom");
    expect(resolved.contextPreset).toBeUndefined();
    expect(resolved.contextWindow).toBeUndefined();
    expect(resolved.autoCompactTokenLimit).toBeUndefined();
  });

  test("validates and clamps new prompt profile optimization fields on save and load", () => {
    createTempHome();
    savePromptProfilesConfig({
      version: 1,
      defaultProfileId: "opt",
      profiles: [{
        id: "opt",
        name: "Optimized",
        baseProfile: "compact",
        exposeAsModel: true,
        slimResumePrompt: true,
        slimCompactionPrompt: true,
        deduplicateContext: true,
        compactRetainedUserChars: 999_999,
        maxToolResultChars: -50,
        thinContextRetrieval: true,
      }],
    });
    const resolved = resolvePromptProfile("opt");
    expect(resolved.deduplicateContext).toBe(true);
    expect(resolved.compactRetainedUserChars).toBe(PROMPT_PROFILE_COMPACT_RETAINED_USER_CHARS_MAX);
    expect(resolved.maxToolResultChars).toBe(0);
    expect(resolved.thinContextRetrieval).toBe(true);
    expect(PROMPT_PROFILE_MAX_TOOL_RESULT_CHARS_MAX).toBe(200_000);
  });

  test("buildCompactV1Output respects compactRetainedUserChars (0, 1000, and default 80_000)", () => {
    const userMsg = (text: string) => ({ type: "message", role: "user", content: [{ type: "input_text", text }] });
    const msgs = [userMsg("A".repeat(800)), userMsg("B".repeat(800))];

    const zeroBudget = buildCompactV1Output(msgs, "summary text", 0);
    expect(zeroBudget).toHaveLength(1);
    expect((zeroBudget[0]!.content as Array<{ text: string }>)[0]!.text).toBe(`${SUMMARY_PREFIX}\nsummary text`);

    const smallBudget = buildCompactV1Output(msgs, "summary text", 1_000);
    expect(smallBudget).toHaveLength(3);
    const smallTexts = smallBudget.slice(0, 2).map(m => (m.content as Array<{ text: string }>)[0]!.text);
    expect(smallTexts.join("").length).toBe(1_000);
    expect(smallTexts[1]).toBe("B".repeat(800));

    const defaultBudget = buildCompactV1Output(msgs, "summary text");
    expect(defaultBudget).toHaveLength(3);
    expect((defaultBudget[0]!.content as Array<{ text: string }>)[0]!.text).toBe("A".repeat(800));
  });

  test("deduplicateContextMessages removes duplicate developer, skill, and operational blocks while preserving summaries and human turns", () => {
    const summaryText = `${SUMMARY_PREFIX}\nCompacted earlier state.`;
    const input = [
      { role: "developer" as const, content: "Dev rule A", timestamp: 1 },
      { role: "developer" as const, content: "Dev rule A", timestamp: 2 },
      { role: "user" as const, origin: "codex_skill" as const, content: "Skill body", timestamp: 3 },
      { role: "user" as const, origin: "codex_skill" as const, content: "Skill body", timestamp: 4 },
      { role: "user" as const, content: summaryText, timestamp: 5 },
      {
        role: "user" as const,
        content: "<environment_context>old env</environment_context>\n# AGENTS.md instructions for /repo\n<INSTRUCTIONS>\nv1\n</INSTRUCTIONS>\n\nHuman task 1",
        timestamp: 6,
      },
      {
        role: "developer" as const,
        content: "<t3_code_instructions>old t3</t3_code_instructions>",
        timestamp: 7,
      },
      {
        role: "user" as const,
        content: "<environment_context>new env</environment_context>\n<t3_code_instructions>new t3</t3_code_instructions>\n# AGENTS.md instructions for /repo\n<INSTRUCTIONS>\nv2\n</INSTRUCTIONS>\n\nHuman task 2",
        timestamp: 8,
      },
    ];

    const deduped = deduplicateContextMessages(input);
    expect(deduped.filter(m => m.role === "developer" && m.content === "Dev rule A")).toHaveLength(1);
    expect(deduped.filter(m => m.role === "user" && "origin" in m && m.origin === "codex_skill")).toHaveLength(1);
    expect(deduped.some(m => m.role === "user" && m.content === summaryText)).toBe(true);
    // Earlier developer message with only <t3_code_instructions> becomes empty and is dropped.
    expect(deduped.some(m => m.role === "developer" && String(m.content).includes("old t3"))).toBe(false);
    // Human turn 1 is preserved without its superseded env/AGENTS blocks.
    const human1 = deduped.find(m => m.role === "user" && String(m.content).includes("Human task 1"));
    expect(human1).toBeDefined();
    expect(String(human1!.content)).toBe("Human task 1");
    // Latest turn retains the newest operational blocks.
    const human2 = deduped.find(m => m.role === "user" && String(m.content).includes("Human task 2"));
    expect(String(human2!.content)).toContain("new env");
    expect(String(human2!.content)).toContain("new t3");
    expect(String(human2!.content)).toContain("v2");

    // Standard profile keeps 100% original behavior (no deduplication, no thin retrieval).
    const standardCompiled = compileChatGptWebPrompt({
      modelId: "chatgpt-web-zero-risk",
      stream: true,
      options: {},
      context: { messages: input },
    }, capabilities, requestId, { manualControl: true, promptProfile: STANDARD_PROMPT_PROFILE });
    expect(standardCompiled.text).toContain("old env");
    expect(standardCompiled.text).toContain("old t3");
    expect(standardCompiled.deferredContextRecords).toBeUndefined();
  });

  const thinProfile: PromptProfile = {
    id: "thin-test",
    name: "Thin Test",
    baseProfile: "compact",
    exposeAsModel: true,
    slimResumePrompt: true,
    slimCompactionPrompt: true,
    thinContextRetrieval: true,
  };

  test("thinContextRetrieval keeps all context inline when total serialized size is within budget", () => {
    const systemEntry = `SYSTEM_RULES_${"S".repeat(6_000)}`;
    const developerEntry = `DEV_RULES_${"D".repeat(8_000)}`;
    const olderUser = `OLDER_USER_${"U".repeat(10_000)}`;
    const summaryText = `${SUMMARY_PREFIX}\n${"C".repeat(4_000)}`;
    const compiled = compileChatGptWebPrompt({
      modelId: "chatgpt-web-zero-risk",
      stream: true,
      options: {},
      context: {
        systemPrompt: [systemEntry],
        messages: [
          { role: "developer", content: developerEntry, timestamp: 1 },
          { role: "user", content: olderUser, timestamp: 2 },
          { role: "user", content: summaryText, timestamp: 3 },
          { role: "assistant", content: [{ type: "text", text: "Previous reply" }], timestamp: 4 },
          { role: "user", content: "Latest active user request", timestamp: 5 },
        ],
      },
    }, capabilities, requestId, { manualControl: true, promptProfile: thinProfile });

    expect(compiled.deferredContextRecords).toBeUndefined();
    expect(compiled.text).not.toContain("<codex_deferred_context_index>");
    expect(compiled.text).toContain(systemEntry);
    expect(compiled.text).toContain(developerEntry);
    expect(compiled.text).toContain(olderUser);
    expect(compiled.text).toContain("Latest active user request");
  });

  test("thinContextRetrieval offloads oldest history first over 50KB while keeping summary, last 2 messages, and developer instructions inline", () => {
    const systemEntry = `SYSTEM_ENTRY_${"S".repeat(3_500)}`;
    const activeDeveloper = `ACTIVE_DEV_RULES_${"D".repeat(3_800)}`;
    const oldestUser = `OLDEST_USER_${"A".repeat(22_000)}`;
    const oldestAssistant = `OLDEST_ASSISTANT_${"B".repeat(35_000)}`;
    const newerHistoryUser = `NEWER_HISTORY_${"N".repeat(10_000)}`;
    const summaryText = `${SUMMARY_PREFIX}\n${"C".repeat(2_000)}`;
    const compiled = compileChatGptWebPrompt({
      modelId: "chatgpt-web-zero-risk",
      stream: true,
      options: {},
      context: {
        systemPrompt: [systemEntry],
        messages: [
          { role: "developer", content: activeDeveloper, timestamp: 1 },
          { role: "user", content: oldestUser, timestamp: 2 },
          { role: "assistant", content: [{ type: "text", text: oldestAssistant }], timestamp: 3 },
          { role: "user", content: newerHistoryUser, timestamp: 4 },
          { role: "user", content: summaryText, timestamp: 5 },
          { role: "assistant", content: [{ type: "text", text: "Recent assistant reply" }], timestamp: 6 },
          { role: "user", content: "Latest active user request", timestamp: 7 },
        ],
      },
    }, capabilities, requestId, { manualControl: true, promptProfile: thinProfile });

    expect(THIN_CONTEXT_INLINE_CHAR_BUDGET).toBe(50_000);
    expect(compiled.deferredContextRecords).toBeDefined();
    expect(compiled.deferredContextRecords!.map(r => r.id)).toEqual(["ctx_0", "ctx_1"]);
    expect(compiled.deferredContextRecords!.map(r => r.role)).toEqual(["user", "assistant"]);
    expect(compiled.text).toContain("<codex_deferred_context_index>");
    expect(compiled.text).toContain("This turn continues an already-initialized session (see the compaction summary above).");
    expect(compiled.text).toContain("do not re-read them from disk");
    expect(compiled.text).toContain("codex_context_read(request_id, { ids, query })");
    expect(compiled.text).not.toContain(oldestUser);
    expect(compiled.text).not.toContain(oldestAssistant);
    expect(compiled.text).toContain(systemEntry);
    expect(compiled.text).toContain(activeDeveloper);
    expect(compiled.text).toContain(newerHistoryUser);
    expect(compiled.text).toContain("CCCCCCCCCCCCCCCC");
    expect(compiled.text).toContain("Recent assistant reply");
    expect(compiled.text).toContain("Latest active user request");
  });

  test("thinContextRetrieval uses concise deferred notice when no compaction summary is present", () => {
    const oldUser1 = `OLD_USER_1_${"U".repeat(28_000)}`;
    const oldToolResult = `OLD_TOOL_${"T".repeat(28_000)}`;
    const recentReply = `RECENT_REPLY_${"R".repeat(25_000)}`;
    const compiled = compileChatGptWebPrompt({
      modelId: "chatgpt-web-zero-risk",
      stream: true,
      options: {},
      context: {
        systemPrompt: ["small system"],
        messages: [
          { role: "user", content: oldUser1, timestamp: 1 },
          { role: "toolResult", toolCallId: "tc_1", toolName: "read_file", isError: false, content: [{ type: "text", text: oldToolResult }], timestamp: 2 },
          { role: "assistant", content: [{ type: "text", text: recentReply }], timestamp: 3 },
          { role: "user", content: "Latest active user request", timestamp: 4 },
        ],
      },
    }, capabilities, requestId, { manualControl: true, promptProfile: thinProfile });

    expect(compiled.deferredContextRecords).toBeDefined();
    expect(compiled.deferredContextRecords!.map(r => r.role)).toEqual(["user", "tool_result"]);
    expect(compiled.text).toContain("Larger or older context records were kept locally to keep this prompt compact.");
    expect(compiled.text).not.toContain("continues an already-initialized session");
  });

  test("thinContextRetrieval offloads large developer blocks in Priority 2 when history offloading alone stays over budget", () => {
    const hugeSystem = `HUGE_SYS_${"S".repeat(28_000)}`;
    const hugeOlderDev = `HUGE_OLD_DEV_${"D".repeat(28_000)}`;
    const smallNewDev = `SMALL_NEW_DEV_${"d".repeat(1_500)}`;
    const oldUser = `OLD_USER_${"U".repeat(5_000)}`;
    const recentReply = `RECENT_REPLY_${"R".repeat(24_000)}`;
    const compiled = compileChatGptWebPrompt({
      modelId: "chatgpt-web-zero-risk",
      stream: true,
      options: {},
      context: {
        systemPrompt: [hugeSystem],
        messages: [
          { role: "developer", content: hugeOlderDev, timestamp: 1 },
          { role: "developer", content: smallNewDev, timestamp: 2 },
          { role: "user", content: oldUser, timestamp: 3 },
          { role: "assistant", content: [{ type: "text", text: recentReply }], timestamp: 4 },
          { role: "user", content: "Latest active user request", timestamp: 5 },
        ],
      },
    }, capabilities, requestId, { manualControl: true, promptProfile: thinProfile });

    expect(compiled.deferredContextRecords).toBeDefined();
    expect(compiled.deferredContextRecords!.map(r => r.id)).toEqual(["sys_0", "ctx_0", "ctx_1"]);
    expect(compiled.deferredContextRecords!.map(r => r.role)).toEqual(["system", "developer", "user"]);
    expect(compiled.text).not.toContain(hugeSystem);
    expect(compiled.text).not.toContain(hugeOlderDev);
    expect(compiled.text).not.toContain(oldUser);
    expect(compiled.text).toContain(smallNewDev);
    expect(compiled.text).toContain(recentReply);
    expect(compiled.text).toContain("Latest active user request");
  });
});
