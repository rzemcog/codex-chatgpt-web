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
  requireChatGptWebModelRoute,
} from "../src/chatgpt-web-models";
import { defaultConfig } from "../src/config";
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

    const compactResume = compileChatGptWebPrompt(makeRequest(), capabilities, requestId, {
      manualControl: true,
      promptProfile: COMPACT_PROMPT_PROFILE,
      isRetainedResume: true,
    });
    expect(compactResume.text.length).toBeLessThan(compactFull.text.length);
    expect(compactResume.text).toContain("<codex_zero_risk_request_json>");
    expect(compactResume.text).toContain("<codex_context_json>");
    expect(compactResume.text).toContain("<codex_transport_resume>");
    expect(compactResume.text).not.toContain("Act as the model backend");
    expect(compactResume.text).not.toContain("Return only the answer");

    const compactCompaction = compileChatGptWebPrompt(makeRequest("chatgpt-web-zero-risk", true), capabilities, requestId, {
      manualControl: true,
      promptProfile: COMPACT_PROMPT_PROFILE,
    });
    expect(compactCompaction.text).not.toContain("Codex Zero Risk");
    expect(compactCompaction.text).not.toContain("widget");
    expect(compactCompaction.text).toContain("history-compaction checkpoint");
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
});
