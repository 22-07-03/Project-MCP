"use client";
// Phase 4, Step 6: the Genie chat.
//
//   - useChat -> POST /api/chat; Genie's reply streams in word by word
//   - every tool call is a row in the trace (ToolRow); refusals are amber
//   - preview_order -> PreviewCard with [Yes, place it] [Change something]
//   - place/track/cancel -> OrderCard with [Track] [Cancel]
//   - "Genie is thinking…" + Stop while it works; suggestion chips on an empty chat
//   - history saved in localStorage per user (D3) + a New chat button
//   - window events for the cart panel (Step 7): DATA_CHANGED_EVENT as soon as a cart/order tool
//     result streams in, TURN_FINISHED_EVENT after every turn
import { useChat } from "@ai-sdk/react";
import type { UIMessage } from "ai";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  DATA_CHANGED_EVENT,
  STORAGE_PREFIX,
  TURN_FINISHED_EVENT,
  chatErrorText,
  forStorage,
  fromStorage,
  isToolPart,
  latestPreviewId,
  newDataChanges,
  orderFrom,
  previewFrom,
  type ToolPart,
} from "@/lib/client/chat-display";
import { dietLabel, goToLogin, type Profile } from "@/lib/client/api";
import { useProfile } from "../ProfileProvider";
import { Button } from "../ui";
import { OrderCard, PreviewCard } from "./Cards";
import { Markdown } from "./Markdown";
import { ToolRow } from "./ToolRow";

const MAX_CHARS = 2000; // same limit as /api/chat

export function GenieChat() {
  const { profile, error } = useProfile();
  if (!profile)
    return (
      <div className="flex flex-1 items-center justify-center rounded-2xl border border-zinc-200 bg-white p-8 text-sm text-zinc-500">
        {error ?? "Loading Genie…"}
      </div>
    );
  // Rendered only in the browser (the profile is fetched client-side), so reading localStorage
  // while creating the state below can't cause a hydration mismatch. key: a new user = a new chat.
  return <ChatSession key={profile.id} profile={profile} />;
}

function suggestions(p: Profile): string[] {
  const diet = p.diet === "nonveg" ? "" : `${dietLabel(p.diet).toLowerCase()} `;
  return [`Something spicy, ${diet}under ₹${p.budget}`, "Biryani for two", "Quick lunch in 30 minutes", "What's in my cart?"];
}

function ChatSession({ profile }: { profile: Profile }) {
  const storageKey = STORAGE_PREFIX + profile.id;
  const [initial] = useState<UIMessage[]>(() => fromStorage(window.localStorage.getItem(storageKey)));
  const { messages, sendMessage, status, stop, setMessages, error, clearError, regenerate } = useChat({
    id: storageKey,
    messages: initial,
    onFinish: () => window.dispatchEvent(new Event(TURN_FINISHED_EVENT)),
  });
  const [input, setInput] = useState("");
  const [placeholder, setPlaceholder] = useState("Tell Genie what you feel like eating…");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  const busy = status === "submitted" || status === "streaming";
  const err = chatErrorText(error);

  // Save the chat whenever a turn ends (not on every streamed word).
  useEffect(() => {
    if (status === "ready" || status === "error") window.localStorage.setItem(storageKey, JSON.stringify(forStorage(messages)));
  }, [messages, status, storageKey]);

  // Tell the cart panel the moment a cart/order tool result streams in (not only at turn end).
  const seenData = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!seenData.current) {
      seenData.current = new Set(newDataChanges(messages, new Set())); // history from storage: already shown
      return;
    }
    const fresh = newDataChanges(messages, seenData.current);
    if (!fresh.length) return;
    fresh.forEach((id) => seenData.current!.add(id));
    window.dispatchEvent(new Event(DATA_CHANGED_EVENT));
  }, [messages]);

  // Logged out in another tab / session expired -> back to the login page.
  useEffect(() => {
    if (err?.code === "UNAUTHORIZED") goToLogin();
  }, [err?.code]);

  // Follow the reply as it streams, unless the user scrolled up to read something.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages, status]);

  function send(text: string) {
    const t = text.trim();
    if (!t || busy) return;
    if (error) clearError();
    stickToBottom.current = true;
    void sendMessage({ text: t.slice(0, MAX_CHARS) });
    setInput("");
    setPlaceholder("Tell Genie what you feel like eating…");
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send(input);
    }
  }

  function newChat() {
    if (busy) void stop();
    setMessages([]);
    clearError();
    window.localStorage.removeItem(storageKey);
    inputRef.current?.focus();
  }

  function askForChange() {
    setPlaceholder("What should Genie change? e.g. “make it two” or “something less spicy”");
    inputRef.current?.focus();
  }

  const newestPreview = latestPreviewId(messages);
  const last = messages[messages.length - 1];
  const waitingForModel = busy && (last?.role !== "assistant" || !last.parts.some((p) => p.type === "text" && p.state === "streaming"));

  return (
    <section className="flex h-[calc(100dvh-10.5rem)] min-h-[420px] flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white">
      <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-2.5">
        <div>
          <h1 className="text-sm font-semibold text-zinc-900">Genie</h1>
          <p className="text-xs text-zinc-500">Asks before it orders. Every step it takes is shown below its reply.</p>
        </div>
        <div className="flex items-center gap-1">
          <a href="#cart" className="rounded-lg px-3 py-1.5 text-xs font-medium text-orange-700 hover:bg-orange-50 lg:hidden">
            🛒 Cart ↓
          </a>
          <Button variant="ghost" className="px-3 py-1.5 text-xs" onClick={newChat} disabled={!messages.length && !error}>
            New chat
          </Button>
        </div>
      </div>

      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="flex-1 space-y-4 overflow-y-auto px-4 py-4"
        aria-live="polite"
      >
        {!messages.length && (
          <div className="mx-auto mt-8 max-w-md text-center">
            <div className="text-3xl">✦</div>
            <h2 className="mt-2 font-semibold text-zinc-900">Hi {profile.name.split(" ")[0]}, what are you craving?</h2>
            <p className="mt-1 text-sm text-zinc-500">
              Genie only shows food you can eat ({dietLabel(profile.diet).toLowerCase()}
              {profile.allergens.length ? `, no ${profile.allergens.join(", ")}` : ""}) from places that deliver to {profile.city}.
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              {suggestions(profile).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => send(s)}
                  className="rounded-full border border-orange-200 bg-orange-50 px-3 py-1.5 text-sm text-orange-800 hover:bg-orange-100"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m, idx) => (
          <Message
            key={m.id}
            message={m}
            isLast={idx === messages.length - 1}
            busy={busy}
            newestPreview={newestPreview}
            onSend={send}
            onChange={askForChange}
          />
        ))}

        {waitingForModel && (
          <div className="flex items-center gap-2 text-sm text-zinc-500" role="status">
            <span className="flex gap-1" aria-hidden>
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-orange-500 [animation-delay:-0.3s]" />
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-orange-500 [animation-delay:-0.15s]" />
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-orange-500" />
            </span>
            Genie is thinking…
          </div>
        )}

        {err && err.code !== "UNAUTHORIZED" && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
            <span className="flex-1">{err.text}</span>
            <Button variant="secondary" className="px-3 py-1 text-xs" onClick={() => void regenerate()}>
              Try again
            </Button>
          </div>
        )}
      </div>

      <form
        className="border-t border-zinc-100 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
      >
        <div className="flex items-end gap-2">
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={placeholder}
            maxLength={MAX_CHARS}
            rows={1}
            aria-label="Message Genie"
            className="max-h-40 min-h-[42px] flex-1 resize-none rounded-xl border border-zinc-300 px-3 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-200"
          />
          {busy ? (
            <Button type="button" variant="secondary" onClick={() => void stop()}>
              ■ Stop
            </Button>
          ) : (
            <Button type="submit" disabled={!input.trim()}>
              Send
            </Button>
          )}
        </div>
        <p className="mt-1 flex justify-between text-[11px] text-zinc-400">
          <span>Enter to send · Shift+Enter for a new line</span>
          {input.length > MAX_CHARS - 200 && <span>{MAX_CHARS - input.length} characters left</span>}
        </p>
      </form>
    </section>
  );
}

function Message({
  message,
  isLast,
  busy,
  newestPreview,
  onSend,
  onChange,
}: {
  message: UIMessage;
  isLast: boolean;
  busy: boolean;
  newestPreview: string | null;
  onSend: (t: string) => void;
  onChange: () => void;
}) {
  if (message.role === "user") {
    const text = message.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
    return (
      <div className="flex justify-end">
        <div className="max-w-[80%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-orange-600 px-3.5 py-2 text-sm text-white">{text}</div>
      </div>
    );
  }
  if (message.role !== "assistant") return null;

  // Buttons on cards work only on the newest message, and only while Genie is idle.
  const live = isLast && !busy;
  return (
    <div className="flex max-w-[88%] flex-col gap-1.5">
      {message.parts.map((part, i) => {
        if (part.type === "text")
          return part.text.trim() ? (
            <div key={i} className="rounded-2xl rounded-bl-sm bg-zinc-100 px-3.5 py-2 text-sm text-zinc-900">
              <Markdown text={part.text} />
            </div>
          ) : null;
        if (!isToolPart(part)) return null;
        const tp = part as unknown as ToolPart;
        const preview = previewFrom(tp);
        const order = orderFrom(tp);
        return (
          <div key={tp.toolCallId ?? i} className="flex flex-col gap-1.5">
            <ToolRow part={tp} />
            {preview && <PreviewCard preview={preview} live={live && preview.confirmation_id === newestPreview} onSend={onSend} onChange={onChange} />}
            {order && <OrderCard order={order} live={live} onSend={onSend} />}
          </div>
        );
      })}
    </div>
  );
}
