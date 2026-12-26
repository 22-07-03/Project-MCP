// Which LLM Genie uses, from env (one-line switch, no code change):
//   LLM_PROVIDER=google  LLM_MODEL=gemini-3.5-flash-lite   (default; free tier)
//   LLM_PROVIDER=groq    LLM_MODEL=<groq model id>         (backup; free tier)
// Newer Gemini models are only served through the Interactions API: google.interactions(id).
import { google } from "@ai-sdk/google";
import { groq } from "@ai-sdk/groq";
import type { LanguageModel } from "ai";

export const DEFAULT_MODEL = "gemini-3.5-flash-lite";

export function genieModel(): { model: LanguageModel; id: string } {
  const provider = (process.env.LLM_PROVIDER ?? "google").toLowerCase();
  const id = process.env.LLM_MODEL || DEFAULT_MODEL;
  if (provider === "groq") return { model: groq(id), id: `groq:${id}` };
  return { model: google.interactions(id), id: `google:${id}` };
}

/** Is an API key set for the configured provider? (checked before calling, for a clear error) */
export function llmKeyPresent(): boolean {
  const provider = (process.env.LLM_PROVIDER ?? "google").toLowerCase();
  return provider === "groq" ? !!process.env.GROQ_API_KEY : !!process.env.GOOGLE_GENERATIVE_AI_API_KEY;
}
