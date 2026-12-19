import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";
import type { Config } from "./config.js";

/**
 * The language model used by the triage step.
 * The Chat Completions endpoint is also what Azure OpenAI and Ollama's OpenAI-compatible API speak,
 * so switching providers is a config change (LLM_BASE_URL), not a code change.
 */
export function createModel(cfg: Config): LanguageModel {
  const provider = createOpenAI({ apiKey: cfg.LLM_API_KEY, baseURL: cfg.LLM_BASE_URL });
  return provider.chat(cfg.LLM_MODEL);
}
