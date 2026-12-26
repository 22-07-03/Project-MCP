"use client";
// One tool call in Genie's trace: icon + name + key inputs + status. Click to see the full JSON.
// Refusals (the guardrails firing) are amber, so the user can SEE them working.
import { useState } from "react";
import { toolInfo, type ToolPart } from "@/lib/client/chat-display";

const TONE = {
  running: "border-zinc-200 bg-white text-zinc-600",
  ok: "border-zinc-200 bg-white text-zinc-700",
  refused: "border-amber-300 bg-amber-50 text-amber-900",
  error: "border-red-200 bg-red-50 text-red-800",
} as const;

const BADGE = {
  running: "text-zinc-500",
  ok: "text-green-700",
  refused: "font-medium text-amber-800",
  error: "font-medium text-red-700",
} as const;

export function ToolRow({ part }: { part: ToolPart }) {
  const [open, setOpen] = useState(false);
  const info = toolInfo(part);
  return (
    <div className={`rounded-lg border text-xs ${TONE[info.status]}`} data-tool={info.name} data-status={info.status}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left"
      >
        <span aria-hidden>{info.icon}</span>
        <span className="shrink-0 font-medium">{info.label}</span>
        {info.inputs && <span className="hidden min-w-0 truncate text-zinc-500 sm:inline">{info.inputs}</span>}
        <span className={`ml-auto flex min-w-0 items-center gap-1 ${BADGE[info.status]}`} title={info.result}>
          {info.status === "running" && <span className="h-2 w-2 animate-pulse rounded-full bg-orange-500" aria-hidden />}
          {info.status === "ok" && "✓ "}
          {info.status === "refused" && "⚠ "}
          <span className="truncate">{info.result}</span>
        </span>
        <span className="shrink-0 text-zinc-400" aria-hidden>
          {open ? "▾" : "▸"}
        </span>
      </button>
      {open && (
        <div className="space-y-1.5 border-t border-inherit px-2.5 py-2">
          <JsonBlock title="Input" value={part.input ?? {}} />
          {part.state === "output-available" && <JsonBlock title="Result" value={part.output} />}
          {part.state === "output-error" && <JsonBlock title="Error" value={part.errorText} />}
        </div>
      )}
    </div>
  );
}

function JsonBlock({ title, value }: { title: string; value: unknown }) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return (
    <div>
      <div className="mb-0.5 font-medium text-zinc-500">{title}</div>
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-zinc-900 p-2 font-mono text-[11px] leading-snug text-zinc-100">
        {text}
      </pre>
    </div>
  );
}
