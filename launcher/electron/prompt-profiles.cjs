const fs = require("node:fs");
const path = require("node:path");
const { writePrivateFileAtomic } = require("./atomic-file.cjs");

const PROMPT_PROFILE_ID_PATTERN = /^[a-z0-9-]+$/;
const PROMPT_PROFILE_ID_MAX_LENGTH = 64;

const STANDARD_PROFILE = Object.freeze({
  id: "standard",
  name: "Standard",
  baseProfile: "standard",
  exposeAsModel: false,
  slimResumePrompt: false,
  slimCompactionPrompt: false,
  builtIn: true,
});

const COMPACT_PROFILE = Object.freeze({
  id: "compact",
  name: "Compact",
  baseProfile: "compact",
  exposeAsModel: true,
  slimResumePrompt: true,
  slimCompactionPrompt: true,
  builtIn: true,
});

const BUILT_IN_PROFILES = Object.freeze([STANDARD_PROFILE, COMPACT_PROFILE]);

function isBuiltInProfileId(id) {
  return id === "standard" || id === "compact";
}

function getPromptProfilesFilePath(coreHome) {
  return path.join(coreHome, "prompt-profiles.json");
}

function optionalNonEmptyString(value) {
  if (typeof value !== "string") return undefined;
  return value.trim().length > 0 ? value : undefined;
}

function normalizeCustomProfile(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  if (typeof raw.id !== "string" || !PROMPT_PROFILE_ID_PATTERN.test(raw.id) || raw.id.length > PROMPT_PROFILE_ID_MAX_LENGTH) {
    return undefined;
  }
  if (isBuiltInProfileId(raw.id)) return undefined;
  const baseProfile = raw.baseProfile === "compact" ? "compact" : "standard";
  const name = typeof raw.name === "string" && raw.name.trim().length > 0 ? raw.name.trim() : raw.id;
  const normalized = {
    id: raw.id,
    name,
    baseProfile,
    exposeAsModel: raw.exposeAsModel !== false,
    slimResumePrompt: typeof raw.slimResumePrompt === "boolean" ? raw.slimResumePrompt : baseProfile === "compact",
    slimCompactionPrompt: typeof raw.slimCompactionPrompt === "boolean" ? raw.slimCompactionPrompt : baseProfile === "compact",
  };
  for (const field of ["sharedContract", "transportContract", "answerContract", "compactPrompt", "mcpInstructions"]) {
    const val = optionalNonEmptyString(raw[field]);
    if (val !== undefined) normalized[field] = val;
  }
  return normalized;
}

function readStoredConfig(filePath) {
  if (!fs.existsSync(filePath)) {
    return { version: 1, defaultProfileId: "standard", profiles: [] };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { version: 1, defaultProfileId: "standard", profiles: [] };
    }
    const seen = new Set();
    const profiles = [];
    if (Array.isArray(raw.profiles)) {
      for (const item of raw.profiles) {
        const normalized = normalizeCustomProfile(item);
        if (!normalized || seen.has(normalized.id)) continue;
        seen.add(normalized.id);
        profiles.push(normalized);
      }
    }
    const rawDefault = typeof raw.defaultProfileId === "string" ? raw.defaultProfileId.trim() : "standard";
    const defaultProfileId = isBuiltInProfileId(rawDefault) || seen.has(rawDefault) ? rawDefault : "standard";
    return { version: 1, defaultProfileId, profiles };
  } catch {
    return { version: 1, defaultProfileId: "standard", profiles: [] };
  }
}

function toSnapshot(filePath, stored) {
  return {
    filePath,
    defaultProfileId: stored.defaultProfileId,
    profiles: [...BUILT_IN_PROFILES, ...stored.profiles],
  };
}

function loadPromptProfilesSnapshot(coreHome) {
  const filePath = getPromptProfilesFilePath(coreHome);
  return toSnapshot(filePath, readStoredConfig(filePath));
}

function validateCustomProfileInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Prompt profile payload must be an object");
  }
  const id = typeof input.id === "string" ? input.id.trim() : "";
  if (!id || id.length > PROMPT_PROFILE_ID_MAX_LENGTH || !PROMPT_PROFILE_ID_PATTERN.test(id)) {
    throw new Error("Prompt profile id must match [a-z0-9-]+ (1-64 characters)");
  }
  if (isBuiltInProfileId(id)) {
    throw new Error(`Built-in profile "${id}" cannot be overwritten`);
  }
  const baseProfile = input.baseProfile === "compact" ? "compact" : "standard";
  const name = typeof input.name === "string" && input.name.trim().length > 0 ? input.name.trim() : id;
  const profile = {
    id,
    name,
    baseProfile,
    exposeAsModel: input.exposeAsModel !== false,
    slimResumePrompt: typeof input.slimResumePrompt === "boolean" ? input.slimResumePrompt : baseProfile === "compact",
    slimCompactionPrompt: typeof input.slimCompactionPrompt === "boolean" ? input.slimCompactionPrompt : baseProfile === "compact",
  };
  for (const field of ["sharedContract", "transportContract", "answerContract", "compactPrompt", "mcpInstructions"]) {
    const val = optionalNonEmptyString(input[field]);
    if (val !== undefined) profile[field] = val;
  }
  return profile;
}

function saveCustomPromptProfile(coreHome, input) {
  const filePath = getPromptProfilesFilePath(coreHome);
  const stored = readStoredConfig(filePath);
  const nextProfile = validateCustomProfileInput(input);
  const existingIndex = stored.profiles.findIndex(item => item.id === nextProfile.id);
  const existing = existingIndex >= 0 ? stored.profiles[existingIndex] : undefined;
  const catalogChanged = existing
    ? existing.exposeAsModel !== nextProfile.exposeAsModel
      || (nextProfile.exposeAsModel && existing.name !== nextProfile.name)
    : nextProfile.exposeAsModel;
  const nextProfiles = [...stored.profiles];
  if (existingIndex >= 0) nextProfiles[existingIndex] = nextProfile;
  else nextProfiles.push(nextProfile);
  const nextConfig = {
    version: 1,
    defaultProfileId: stored.defaultProfileId,
    profiles: nextProfiles,
  };
  writePrivateFileAtomic(filePath, `${JSON.stringify(nextConfig, null, 2)}\n`);
  return { snapshot: toSnapshot(filePath, nextConfig), catalogChanged };
}

function deleteCustomPromptProfile(coreHome, rawId) {
  const id = typeof rawId === "string" ? rawId.trim() : "";
  if (!id || isBuiltInProfileId(id)) {
    throw new Error("Built-in prompt profiles cannot be deleted");
  }
  const filePath = getPromptProfilesFilePath(coreHome);
  const stored = readStoredConfig(filePath);
  const existing = stored.profiles.find(item => item.id === id);
  if (!existing) {
    return { snapshot: toSnapshot(filePath, stored), catalogChanged: false };
  }
  const nextConfig = {
    version: 1,
    defaultProfileId: stored.defaultProfileId === id ? "standard" : stored.defaultProfileId,
    profiles: stored.profiles.filter(item => item.id !== id),
  };
  writePrivateFileAtomic(filePath, `${JSON.stringify(nextConfig, null, 2)}\n`);
  return { snapshot: toSnapshot(filePath, nextConfig), catalogChanged: existing.exposeAsModel === true };
}

function setDefaultPromptProfile(coreHome, rawId) {
  const id = typeof rawId === "string" ? rawId.trim() : "";
  const filePath = getPromptProfilesFilePath(coreHome);
  const stored = readStoredConfig(filePath);
  if (!isBuiltInProfileId(id) && !stored.profiles.some(item => item.id === id)) {
    throw new Error(`Unknown prompt profile: ${id}`);
  }
  const nextConfig = {
    version: 1,
    defaultProfileId: id,
    profiles: stored.profiles,
  };
  writePrivateFileAtomic(filePath, `${JSON.stringify(nextConfig, null, 2)}\n`);
  return toSnapshot(filePath, nextConfig);
}

module.exports = {
  BUILT_IN_PROFILES,
  COMPACT_PROFILE,
  STANDARD_PROFILE,
  deleteCustomPromptProfile,
  getPromptProfilesFilePath,
  loadPromptProfilesSnapshot,
  saveCustomPromptProfile,
  setDefaultPromptProfile,
};
