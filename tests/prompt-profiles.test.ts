import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileChatGptWebPrompt } from "../src/adapters/chatgpt-web/prompt";
import {
  COMPACT_PROMPT_PROFILE,
  getDefaultPromptProfileId,
  listExposedModelPromptProfiles,
  loadPromptProfilesConfig,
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
import { COMPACT_PROMPT, resolveCompactPrompt } from "../src/responses/compaction";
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
});
