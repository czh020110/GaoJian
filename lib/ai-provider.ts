export const AI_PROVIDERS = ["ChatGPT", "Claude", "Gemini", "Qwen", "DeepSeek", "GLM", "MiniMax", "Kimi", "Hunyuan"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];
export function isAiProvider(value: unknown): value is AiProvider {
  return typeof value === "string" && (AI_PROVIDERS as readonly string[]).includes(value);
}
