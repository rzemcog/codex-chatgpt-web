import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getConfigDir } from "../../config";

export type BuiltInPromptProfileId = "standard" | "compact";
export type PromptProfileContextPreset = "inherit" | "instant" | "thinking" | "pro" | "custom";

export const BUILT_IN_PROMPT_PROFILE_IDS: readonly BuiltInPromptProfileId[] = ["standard", "compact"];
export const PROMPT_PROFILE_CONTEXT_PRESETS: readonly PromptProfileContextPreset[] = [
  "inherit",
  "instant",
  "thinking",
  "pro",
  "custom",
];
export const PROMPT_PROFILE_CONTEXT_WINDOW_MIN = 16_000;
export const PROMPT_PROFILE_CONTEXT_WINDOW_MAX = 1_050_000;
export const PROMPT_PROFILE_AUTO_COMPACT_MIN = 8_000;
export const PROMPT_PROFILE_AUTO_COMPACT_HEADROOM = 1_000;
export const PROMPT_PROFILE_CONTEXT_PRESET_LIMITS = {
  instant: { contextWindow: 41_000, autoCompactTokenLimit: 32_000 },
  thinking: { contextWindow: 90_000, autoCompactTokenLimit: 80_000 },
  pro: { contextWindow: 336_579, autoCompactTokenLimit: 285_000 },
} as const;
export const PROMPT_PROFILE_ID_PATTERN = /^[a-z0-9-]+$/;
export const PROMPT_PROFILE_ID_MAX_LENGTH = 64;
export const PROMPT_PROFILE_COMPACT_RETAINED_USER_CHARS_MAX = 80_000;
export const PROMPT_PROFILE_MAX_TOOL_RESULT_CHARS_MAX = 200_000;

export interface PromptProfile {
  id: string;
  name: string;
  baseProfile: BuiltInPromptProfileId;
  exposeAsModel: boolean;
  slimResumePrompt: boolean;
  slimCompactionPrompt: boolean;
  deduplicateContext?: boolean;
  compactRetainedUserChars?: number;
  maxToolResultChars?: number;
  thinContextRetrieval?: boolean;
  contextPreset?: PromptProfileContextPreset;
  contextWindow?: number;
  autoCompactTokenLimit?: number;
  sharedContract?: string;
  transportContract?: string;
  answerContract?: string;
  compactPrompt?: string;
  mcpInstructions?: string;
  builtIn?: boolean;
}

export interface PromptProfilesConfigFile {
  version: 1;
  defaultProfileId: string;
  profiles: PromptProfile[];
}

export const STANDARD_PROMPT_PROFILE: PromptProfile = {
  id: "standard",
  name: "Standard",
  baseProfile: "standard",
  exposeAsModel: false,
  slimResumePrompt: false,
  slimCompactionPrompt: false,
  builtIn: true,
};

export const COMPACT_PROMPT_PROFILE: PromptProfile = {
  id: "compact",
  name: "Compact",
  baseProfile: "compact",
  exposeAsModel: false,
  slimResumePrompt: true,
  slimCompactionPrompt: true,
  deduplicateContext: true,
  builtIn: true,
};

export const BUILT_IN_PROMPT_PROFILES: readonly PromptProfile[] = [
  STANDARD_PROMPT_PROFILE,
  COMPACT_PROMPT_PROFILE,
];

export function getPromptProfilesPath(): string {
  return join(getConfigDir(), "prompt-profiles.json");
}

export function isBuiltInPromptProfileId(id: string): id is BuiltInPromptProfileId {
  return id === "standard" || id === "compact";
}

export function validatePromptProfileId(id: unknown): string {
  if (typeof id !== "string" || id.length === 0 || id.length > PROMPT_PROFILE_ID_MAX_LENGTH || !PROMPT_PROFILE_ID_PATTERN.test(id)) {
    throw new Error("Prompt profile id must be 1-64 lowercase letters, digits, or hyphens ([a-z0-9-]+)");
  }
  return id;
}

function optionalNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.trim().length > 0 ? value : undefined;
}

function clampOptionalInt(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export function defaultAutoCompactTokenLimit(contextWindow: number): number {
  return Math.max(
    PROMPT_PROFILE_AUTO_COMPACT_MIN,
    Math.min(
      contextWindow - PROMPT_PROFILE_AUTO_COMPACT_HEADROOM,
      Math.floor(contextWindow * 0.85),
    ),
  );
}

function normalizeContextFields(obj: Record<string, unknown>): {
  contextPreset?: PromptProfileContextPreset;
  contextWindow?: number;
  autoCompactTokenLimit?: number;
} {
  const rawPreset = typeof obj.contextPreset === "string" ? obj.contextPreset : undefined;
  if (
    rawPreset !== "instant"
    && rawPreset !== "thinking"
    && rawPreset !== "pro"
    && rawPreset !== "custom"
  ) {
    return {};
  }
  if (rawPreset !== "custom") {
    return { contextPreset: rawPreset };
  }
  const cw = obj.contextWindow;
  if (
    typeof cw !== "number"
    || !Number.isSafeInteger(cw)
    || cw < PROMPT_PROFILE_CONTEXT_WINDOW_MIN
    || cw > PROMPT_PROFILE_CONTEXT_WINDOW_MAX
  ) {
    return {};
  }
  const ac = obj.autoCompactTokenLimit;
  const maxAc = cw - PROMPT_PROFILE_AUTO_COMPACT_HEADROOM;
  const resolvedAc = typeof ac === "number"
    && Number.isSafeInteger(ac)
    && ac >= PROMPT_PROFILE_AUTO_COMPACT_MIN
    && ac <= maxAc
    ? ac
    : defaultAutoCompactTokenLimit(cw);
  return {
    contextPreset: "custom",
    contextWindow: cw,
    autoCompactTokenLimit: resolvedAc,
  };
}

function normalizeCustomProfile(raw: unknown): PromptProfile | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || !PROMPT_PROFILE_ID_PATTERN.test(obj.id) || obj.id.length > PROMPT_PROFILE_ID_MAX_LENGTH) {
    return undefined;
  }
  if (isBuiltInPromptProfileId(obj.id)) return undefined;
  const baseProfile: BuiltInPromptProfileId = obj.baseProfile === "compact" ? "compact" : "standard";
  const name = typeof obj.name === "string" && obj.name.trim().length > 0 ? obj.name.trim() : obj.id;
  const contextFields = normalizeContextFields(obj);
  const compactRetainedUserChars = clampOptionalInt(
    obj.compactRetainedUserChars,
    0,
    PROMPT_PROFILE_COMPACT_RETAINED_USER_CHARS_MAX,
  );
  const maxToolResultChars = clampOptionalInt(
    obj.maxToolResultChars,
    0,
    PROMPT_PROFILE_MAX_TOOL_RESULT_CHARS_MAX,
  );
  return {
    id: obj.id,
    name,
    baseProfile,
    exposeAsModel: obj.exposeAsModel !== false,
    slimResumePrompt: typeof obj.slimResumePrompt === "boolean" ? obj.slimResumePrompt : baseProfile === "compact",
    slimCompactionPrompt: typeof obj.slimCompactionPrompt === "boolean" ? obj.slimCompactionPrompt : baseProfile === "compact",
    ...(typeof obj.deduplicateContext === "boolean" ? { deduplicateContext: obj.deduplicateContext } : {}),
    ...(compactRetainedUserChars !== undefined ? { compactRetainedUserChars } : {}),
    ...(maxToolResultChars !== undefined ? { maxToolResultChars } : {}),
    ...(typeof obj.thinContextRetrieval === "boolean" ? { thinContextRetrieval: obj.thinContextRetrieval } : {}),
    ...contextFields,
    ...(optionalNonEmptyString(obj.sharedContract) !== undefined ? { sharedContract: optionalNonEmptyString(obj.sharedContract) } : {}),
    ...(optionalNonEmptyString(obj.transportContract) !== undefined ? { transportContract: optionalNonEmptyString(obj.transportContract) } : {}),
    ...(optionalNonEmptyString(obj.answerContract) !== undefined ? { answerContract: optionalNonEmptyString(obj.answerContract) } : {}),
    ...(optionalNonEmptyString(obj.compactPrompt) !== undefined ? { compactPrompt: optionalNonEmptyString(obj.compactPrompt) } : {}),
    ...(optionalNonEmptyString(obj.mcpInstructions) !== undefined ? { mcpInstructions: optionalNonEmptyString(obj.mcpInstructions) } : {}),
  };
}

/**
 * Read `~/.codex-chatgpt-web/prompt-profiles.json` dynamically on each call so
 * edits take effect on the next turn without restarting Codex.
 */
export function loadPromptProfilesConfig(filePath = getPromptProfilesPath()): PromptProfilesConfigFile {
  if (!existsSync(filePath)) {
    return { version: 1, defaultProfileId: "standard", profiles: [] };
  }
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { version: 1, defaultProfileId: "standard", profiles: [] };
    }
    const obj = raw as Record<string, unknown>;
    const seen = new Set<string>();
    const profiles: PromptProfile[] = [];
    if (Array.isArray(obj.profiles)) {
      for (const item of obj.profiles) {
        const normalized = normalizeCustomProfile(item);
        if (!normalized || seen.has(normalized.id)) continue;
        seen.add(normalized.id);
        profiles.push(normalized);
      }
    }
    const rawDefault = typeof obj.defaultProfileId === "string" ? obj.defaultProfileId.trim() : "standard";
    const defaultProfileId = isBuiltInPromptProfileId(rawDefault) || seen.has(rawDefault)
      ? rawDefault
      : "standard";
    return { version: 1, defaultProfileId, profiles };
  } catch {
    return { version: 1, defaultProfileId: "standard", profiles: [] };
  }
}

export function savePromptProfilesConfig(
  config: PromptProfilesConfigFile,
  filePath = getPromptProfilesPath(),
): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const sanitized: PromptProfilesConfigFile = {
    ...config,
    profiles: config.profiles.map(profile => {
      const compactRetainedUserChars = clampOptionalInt(
        profile.compactRetainedUserChars,
        0,
        PROMPT_PROFILE_COMPACT_RETAINED_USER_CHARS_MAX,
      );
      const maxToolResultChars = clampOptionalInt(
        profile.maxToolResultChars,
        0,
        PROMPT_PROFILE_MAX_TOOL_RESULT_CHARS_MAX,
      );
      const next: PromptProfile = { ...profile };
      if (typeof profile.deduplicateContext !== "boolean") delete next.deduplicateContext;
      if (compactRetainedUserChars !== undefined) next.compactRetainedUserChars = compactRetainedUserChars;
      else delete next.compactRetainedUserChars;
      if (maxToolResultChars !== undefined) next.maxToolResultChars = maxToolResultChars;
      else delete next.maxToolResultChars;
      if (typeof profile.thinContextRetrieval !== "boolean") delete next.thinContextRetrieval;
      return next;
    }),
  };
  const tempPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(sanitized, null, 2)}\n`, "utf8");
  renameSync(tempPath, filePath);
}

export function listAllPromptProfiles(filePath = getPromptProfilesPath()): PromptProfile[] {
  const custom = loadPromptProfilesConfig(filePath).profiles;
  return [...BUILT_IN_PROMPT_PROFILES, ...custom];
}

export function listExposedModelPromptProfiles(filePath = getPromptProfilesPath()): PromptProfile[] {
  return listAllPromptProfiles(filePath).filter(profile => profile.exposeAsModel);
}

export function getDefaultPromptProfileId(filePath = getPromptProfilesPath()): string {
  return loadPromptProfilesConfig(filePath).defaultProfileId;
}

export function resolvePromptProfile(
  profileId?: string,
  filePath = getPromptProfilesPath(),
): PromptProfile {
  const target = profileId?.trim();
  if (!target || target === "standard") return STANDARD_PROMPT_PROFILE;
  if (target === "compact") return COMPACT_PROMPT_PROFILE;
  const custom = loadPromptProfilesConfig(filePath).profiles.find(profile => profile.id === target);
  return custom ?? STANDARD_PROMPT_PROFILE;
}

export function resolveActivePromptProfile(filePath = getPromptProfilesPath()): PromptProfile {
  return resolvePromptProfile(getDefaultPromptProfileId(filePath), filePath);
}

export function resolveActiveMcpInstructions(filePath = getPromptProfilesPath()): string | undefined {
  return resolveActivePromptProfile(filePath).mcpInstructions;
}
