/**
 * Model catalog - aggregates all provider model definitions
 * @module models/catalog
 */

import type { ProviderType } from "../types.js";
import { ANTHROPIC_MODEL_METADATA } from "./providers/anthropic.js";
// Provider-specific model definitions
import {
  ANTHROPIC_MODELS,
  BAICHUAN_MODELS,
  DEEPSEEK_MODELS,
  DOUBAO_MODELS,
  GOOGLE_MODELS,
  GROQ_MODELS,
  LMSTUDIO_MODELS,
  MINIMAX_MODELS,
  MISTRAL_MODELS,
  MOONSHOT_MODELS,
  OLLAMA_MODELS,
  OPENAI_MODELS,
  OPENROUTER_MODELS,
  QWEN_MODELS,
  XAI_MODELS,
  YI_MODELS,
  ZHIPU_MODELS,
} from "./providers/index.js";
import { YI_MODEL_METADATA } from "./providers/yi.js";
import { ZHIPU_MODEL_METADATA } from "./providers/zhipu.js";
import type { ModelInfo } from "./types.js";

/**
 * Model catalog organized by provider
 */
const bundledCatalog: ReadonlyArray<readonly [ProviderType, ModelInfo[]]> = [
  ["anthropic", ANTHROPIC_MODELS],
  ["openai", OPENAI_MODELS],
  ["google", GOOGLE_MODELS],
  ["deepseek", DEEPSEEK_MODELS],
  ["groq", GROQ_MODELS],
  ["xai", XAI_MODELS],
  ["qwen", QWEN_MODELS],
  ["ollama", OLLAMA_MODELS],
  ["lmstudio", LMSTUDIO_MODELS],
  ["openrouter", OPENROUTER_MODELS],
  ["zhipu", ZHIPU_MODELS],
  ["moonshot", MOONSHOT_MODELS],
  ["mistral", MISTRAL_MODELS],
  ["yi", YI_MODELS],
  ["baichuan", BAICHUAN_MODELS],
  ["doubao", DOUBAO_MODELS],
  ["minimax", MINIMAX_MODELS],
];

// Refresh replaces a provider's available view, not its bundled metadata.
export const MODEL_CATALOG = new Map<ProviderType, ModelInfo[]>(bundledCatalog);
const bundledMetadata = new Map(bundledCatalog);
bundledMetadata.set("anthropic", ANTHROPIC_MODEL_METADATA);
bundledMetadata.set("zhipu", ZHIPU_MODEL_METADATA);
bundledMetadata.set("yi", YI_MODEL_METADATA);

export function getBundledModelMetadata(provider: ProviderType): ModelInfo[] {
  return bundledMetadata.get(provider) ?? [];
}

/**
 * Flattened list of all models across all providers
 */
export const ALL_MODELS: ModelInfo[] = [...MODEL_CATALOG.values()].flat();

/**
 * Get models for a specific provider from the catalog
 */
export function getProviderModels(provider: ProviderType | string): ModelInfo[] {
  return (MODEL_CATALOG.get(provider as ProviderType) ?? []).filter((model) => !model.deprecated);
}

/** Defaults are shared by adapters, CLI configuration and onboarding. */
export const DEFAULT_MODEL_IDS: Record<ProviderType, string> = {
  anthropic: "claude-sonnet-5-5",
  openai: "gpt-6.2-sol",
  google: "gemini-3.8-flash",
  deepseek: "deepseek-flash",
  qwen: "qwen3.8-flash",
  groq: "openai/gpt-oss-120b",
  xai: "grok-4.7",
  openrouter: "openai/gpt-6.1-sol",
  ollama: "llama3.2",
  lmstudio: "local-model",
  zhipu: "glm-5.3",
  moonshot: "kimi-k3.1-pro",
  mistral: "mistral-large-4",
  yi: "yi-lightning",
  baichuan: "Baichuan4-Turbo",
  doubao: "doubao-seed-2-1-pro-260915",
  minimax: "MiniMax-M3.1-Flash",
};

export function getDefaultModelId(provider: ProviderType | string): string | undefined {
  return DEFAULT_MODEL_IDS[provider as ProviderType];
}

/** Exact vendor retirements only; custom IDs and working historical models stay untouched. */
const RETIRED_MODEL_REPLACEMENTS: Partial<Record<ProviderType, Record<string, string>>> = {
  anthropic: {
    "claude-sonnet-4-5": "claude-sonnet-5-5",
    "claude-sonnet-4-5-20250929": "claude-sonnet-5-5",
    "claude-1.0": "claude-haiku-4-5-20251001",
    "claude-1.1": "claude-haiku-4-5-20251001",
    "claude-1.2": "claude-haiku-4-5-20251001",
    "claude-1.3": "claude-haiku-4-5-20251001",
    "claude-instant-1.0": "claude-haiku-4-5-20251001",
    "claude-instant-1.1": "claude-haiku-4-5-20251001",
    "claude-instant-1.2": "claude-haiku-4-5-20251001",
    "claude-2.0": "claude-opus-4-8",
    "claude-2.1": "claude-opus-4-8",
    "claude-3-sonnet-20240229": "claude-sonnet-5-5",
    "claude-3-opus-20240229": "claude-opus-5-5",
    "claude-3-5-sonnet-20240620": "claude-sonnet-5-5",
    "claude-3-5-sonnet-20241022": "claude-sonnet-5-5",
    "claude-3-7-sonnet-20250219": "claude-sonnet-5-5",
    "claude-3-5-haiku-20241022": "claude-haiku-5-5",
    "claude-3-haiku-20240307": "claude-haiku-5-5",
    "claude-sonnet-4-20250514": "claude-sonnet-5-5",
    "claude-opus-4-20250514": "claude-opus-5-5",
    "claude-opus-4-1-20250805": "claude-opus-5-5",
  },
  openai: {
    "gpt-4": "gpt-6.1-sol",
    "gpt-4-turbo": "gpt-6.1-sol",
    "gpt-4-32k": "gpt-6.1-sol",
    "gpt-4-32k-0613": "gpt-6.1-sol",
    "gpt-3.5-turbo": "gpt-6-luna",
    "gpt-4.1-nano": "gpt-6-luna",
    o1: "gpt-6.1-sol",
    "o1-pro": "gpt-5.6-sol",
    "o1-mini": "gpt-6-luna",
    "o1-preview": "gpt-6.1-sol",
    "o3-mini": "gpt-6-luna",
    "codex-mini-latest": "gpt-6-luna",
    "gpt-5-codex": "gpt-5.6-sol",
    "gpt-5.1-codex": "gpt-5.6-sol",
    "gpt-5.1-codex-max": "gpt-5.6-sol",
    "gpt-5.1-codex-mini": "gpt-5.6-terra",
    "gpt-5.2-codex": "gpt-5.6-sol",
    "o4-mini": "gpt-5.6-terra",
    "o4-mini-2025-04-16": "gpt-5.6-terra",
    "gpt-4o-2024-05-13": "gpt-5.6-sol",
    "gpt-3.5-turbo-0125": "gpt-5.6-terra",
    "gpt-3.5-turbo-1106": "gpt-5.6-terra",
    "gpt-3.5-turbo-instruct": "gpt-5.6-terra",
    "gpt-4-0613": "gpt-5.6-sol",
    "gpt-4-0314": "gpt-5.6-sol",
    "gpt-4-1106-preview": "gpt-5.6-sol",
    "gpt-4-0125-preview": "gpt-5.6-sol",
    "gpt-4-turbo-preview": "gpt-5.6-sol",
    "gpt-4.5-preview": "gpt-5.6-sol",
    "gpt-5-chat-latest": "gpt-5.6-sol",
    "gpt-5.1-chat-latest": "gpt-5.6-sol",
    "gpt-5.2-chat-latest": "gpt-5.6-sol",
    "gpt-5.3-chat-latest": "gpt-5.6-sol",
    "chatgpt-4o-latest": "gpt-5.6-sol",
    "o3-deep-research": "gpt-5.6-sol",
    "o4-mini-deep-research": "gpt-5.6-sol",
  },
  google: {
    "gemini-2.5-pro": "gemini-3.8-flash",
    "gemini-2.5-flash": "gemini-3.5-flash-lite",
    "gemini-1.5-pro": "gemini-4-argon",
    "gemini-1.5-flash": "gemini-3.8-flash",
    "gemini-2.0-flash-exp": "gemini-3.8-flash",
    "gemini-2.0-flash": "gemini-3.8-flash",
    "gemini-2.0-flash-001": "gemini-3.8-flash",
    "gemini-2.0-flash-lite": "gemini-3.5-flash-lite",
    "gemini-2.0-flash-lite-001": "gemini-3.5-flash-lite",
    "gemini-2.0-flash-lite-preview": "gemini-3.1-flash-lite",
    "gemini-2.0-flash-lite-preview-02-05": "gemini-3.1-flash-lite",
    "gemini-2.5-computer-use-preview-10-2025": "gemini-3.8-flash",
    "gemini-2.5-pro-preview-03-25": "gemini-3.8-flash",
    "gemini-2.5-pro-preview-05-06": "gemini-3.8-flash",
    "gemini-2.5-pro-preview-06-05": "gemini-3.8-flash",
    "gemini-2.5-flash-lite-preview-09-2025": "gemini-3.1-flash-lite",
    "gemini-2.5-flash-preview-05-20": "gemini-3.6-flash",
    "gemini-2.5-flash-preview-09-2025": "gemini-3.6-flash",
    "gemini-3-pro-preview": "gemini-3.1-pro-preview",
    "gemini-3.1-flash-lite-preview": "gemini-3.1-flash-lite",
    "gemini-robotics-er-1.5-preview": "gemini-robotics-er-2-preview",
    "gemini-robotics-er-1.6-preview": "gemini-robotics-er-2-preview",
  },
  mistral: {
    "zai-glm-5-2": "zai-glm-5-3",
    "glm-5-2": "zai-glm-5-3",
    // Earlier Vellum catalogs accidentally included a redundant family number.
    "ministral-3-14b-2512": "ministral-14b-2512",
    "ministral-3-8b-2512": "ministral-8b-2512",
    "ministral-3-3b-2512": "ministral-3b-2512",
  },
  baichuan: { "Baichuan2-Turbo-192k": "Baichuan3-Turbo-128k" },
  doubao: {
    "doubao-seed-2-0-code-preview-260215": "doubao-seed-evolving",
    "glm-5-1-260428": "doubao-seed-evolving",
    "deepseek-v4-pro-260425": "deepseek-v4-1-flash-economy-261017",
    "doubao-seed-2-0-lite-260215": "doubao-seed-2-0-lite-260428",
    "doubao-seed-2-0-mini-260215": "doubao-seed-2-0-mini-260428",
  },
  deepseek: {
    "deepseek-chat": "deepseek-flash",
    "deepseek-reasoner": "deepseek-flash",
  },
  qwen: {
    "qwen4-max-preview": "qwen4-max",
    "qwen3-max": "qwen4-max",
    "qwen3-max-preview": "qwen4-max",
    "qwen3.6-max-preview": "qwen4-max",
    "qwen3-max-2026-01-23": "qwen4-max",
    "qwen3-max-2025-09-23": "qwen4-max",
    "qwen3-vl-flash": "qwen3.8-flash",
    "qwen3-vl-flash-2026-01-22": "qwen3.8-flash",
    "qwen3-vl-flash-2025-10-15": "qwen3.8-flash",
    "qwen3-coder-plus": "qwen3.7-plus",
    "qwen3-coder-plus-2025-09-23": "qwen3.7-plus",
    "qwen3-coder-plus-2025-07-22": "qwen3.7-plus",
    "qwen-turbo": "qwen3.8-flash",
  },
  zhipu: {
    "glm-z1-air": "glm-4.6",
    "glm-z1-airx": "glm-4.6",
    "glm-z1-flash": "glm-4.6",
    "glm-z1-flashx": "glm-4.6",
  },
  moonshot: {
    "moonshot-v1-8k": "kimi-k3.1-pro",
    "moonshot-v1-32k": "kimi-k3.1-pro",
    "moonshot-v1-128k": "kimi-k3.1-pro",
    "moonshot-v1-auto": "kimi-k3.1-pro",
    "moonshot-v1-8k-vision-preview": "kimi-k3.1-pro",
    "moonshot-v1-32k-vision-preview": "kimi-k3.1-pro",
    "moonshot-v1-128k-vision-preview": "kimi-k3.1-pro",
    "kimi-latest": "kimi-k3.1-pro",
    "kimi-thinking-preview": "kimi-k3.1-pro",
    "kimi-k2.5": "kimi-k3.1-pro",
    "kimi-k2-thinking": "kimi-k3.1-pro",
    "kimi-k2-thinking-turbo": "kimi-k3.1-pro",
    "kimi-k2-0905-preview": "kimi-k3.1-pro",
    "kimi-k2-0711-preview": "kimi-k3.1-pro",
    "kimi-k2-turbo-preview": "kimi-k3.1-pro",
  },
  groq: { "mixtral-8x7b-32768": "openai/gpt-oss-120b" },
};

export function getModelReplacement(
  provider: ProviderType | string,
  modelId: string
): string | undefined {
  const replacements = RETIRED_MODEL_REPLACEMENTS[provider as ProviderType];
  return (
    replacements?.[modelId] ??
    (provider === "openai" ? replacements?.[modelId.replace(/-\d{4}-\d{2}-\d{2}$/, "")] : undefined)
  );
}

/** Retired products without a compatible vendor replacement must not be rediscovered. */
export function isRetiredModel(provider: ProviderType | string, modelId: string): boolean {
  return (
    getModelReplacement(provider, modelId) !== undefined ||
    (provider === "groq" && (modelId === "groq/compound" || modelId === "groq/compound-mini"))
  );
}

/**
 * Check if a provider has any registered models
 */
export function hasModels(provider: ProviderType | string): boolean {
  const models = MODEL_CATALOG.get(provider as ProviderType);
  return models !== undefined && models.length > 0;
}
