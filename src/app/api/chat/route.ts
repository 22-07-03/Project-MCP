// POST /api/chat: one Genie turn, streamed back in the AI SDK UI-message format (useChat reads it).
//
// Body: { messages: UIMessage[] } (the chat so far, kept in the browser).
// Auth: the session cookie (or a Bearer token), same as every other API route.
// The reply streams text, tool calls and tool results as they happen.
import { safeValidateUIMessages, type UIMessage } from "ai";
import { errorResponse, readJson } from "@/lib/api";
import { createLogger } from "@/lib/debug";
import { describeLlmError, lastUserText, MAX_USER_CHARS, runGenieTurn } from "@/lib/genie/agent";
import { llmKeyPresent } from "@/lib/genie/model";
import { requireUser } from "@/lib/services/auth";
import { AppError } from "@/lib/services/errors";

const log = createLogger("genie:route");

// A turn is a few model steps of ~5-7 s each on the free tier. Give it room.
export const maxDuration = 60;

// The whole chat (with tool results) is sent each turn; Vercel itself caps bodies at 4.5 MB.
const MAX_CHAT_BODY_BYTES = 4 * 1024 * 1024;
const MAX_MESSAGES_IN_BODY = 200; // the agent keeps the last 40; this just bounds the request

export async function POST(req: Request) {
  try {
    const user = await requireUser(req);
    const body = (await readJson(req, MAX_CHAT_BODY_BYTES)) as { messages?: unknown };
    if (!Array.isArray(body?.messages) || body.messages.length === 0) {
      throw new AppError("INVALID_INPUT", "Send { messages: [...] } with at least one message.");
    }
    if (body.messages.length > MAX_MESSAGES_IN_BODY) {
      throw new AppError("INVALID_INPUT", `Too many messages (max ${MAX_MESSAGES_IN_BODY}). Start a new chat.`);
    }
    const parsed = await safeValidateUIMessages<UIMessage>({ messages: body.messages });
    if (!parsed.success) throw new AppError("INVALID_INPUT", `Invalid messages: ${parsed.error.message.slice(0, 200)}`);
    const messages = parsed.data;
    if (messages.at(-1)?.role !== "user") throw new AppError("INVALID_INPUT", "The last message must be from the user.");
    const said = lastUserText(messages);
    if (!said.trim()) throw new AppError("INVALID_INPUT", "Your message is empty.");
    if (said.length > MAX_USER_CHARS) {
      throw new AppError("MESSAGE_TOO_LONG", `That message is too long (max ${MAX_USER_CHARS} characters). Please shorten it.`);
    }
    if (!llmKeyPresent()) throw new AppError("LLM_NOT_CONFIGURED", "Genie's AI service is not configured on this server.", 503);

    const result = await runGenieTurn({ user, messages, abortSignal: req.signal });
    return result.toUIMessageStreamResponse({
      originalMessages: messages,
      onError: (error) => describeLlmError(error).user,
    });
  } catch (e) {
    if (!(e instanceof AppError)) log.error("chat request failed", { error: e instanceof Error ? e.stack ?? e.message : String(e) });
    return errorResponse(e);
  }
}
