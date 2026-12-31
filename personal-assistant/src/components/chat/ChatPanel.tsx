"use client";

import { useState, useRef, useEffect } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Send, Loader2, SquarePen } from "lucide-react";
import { cn } from "@/lib/utils";
import { nanoid } from "@/lib/nanoid";
import { ConfirmCard } from "@/components/ui/ConfirmCard";
import type { ChatStreamEvent, PendingAction } from "@/types";

interface ChatItem {
  id: string;
  role: "user" | "assistant";
  content: string;
  actions?: PendingAction[];
  /** Outcome per action index: true = carried out, false = discarded */
  settled?: Record<number, boolean>;
  error?: string;
}

const STORAGE_KEY = "assistant.chat.v1";

const TOOL_LABELS: Record<string, string> = {
  get_emails: "Checking your inbox",
  read_email: "Reading the email",
  send_email: "Preparing the email",
  get_calendar_events: "Checking your calendar",
  create_calendar_event: "Adding to your calendar",
  search_ghl_contact: "Searching contacts",
  get_ghl_pipeline: "Looking at your pipeline",
  create_ghl_task: "Creating the task",
};

export function ChatPanel() {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [activity, setActivity] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  // Conversation history lives in this browser so it survives reloads.
  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) setItems(JSON.parse(saved));
    } catch { /* storage unavailable or corrupt: start fresh */ }
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!loaded || isLoading) return;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(-100))); } catch { /* ignore */ }
  }, [items, loaded, isLoading]);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [items, activity]);

  const patch = (id: string, fn: (m: ChatItem) => ChatItem) =>
    setItems((prev) => prev.map((m) => (m.id === id ? fn(m) : m)));

  const send = async () => {
    const text = input.trim();
    if (!text || isLoading) return;

    const history = [...items, { id: nanoid(), role: "user" as const, content: text }];
    const assistantId = nanoid();
    setItems([...history, { id: assistantId, role: "assistant", content: "" }]);
    setInput("");
    setIsLoading(true);

    const handle = (event: ChatStreamEvent) => {
      if (event.type === "text") {
        setActivity(null);
        patch(assistantId, (m) => ({ ...m, content: m.content + event.text }));
      } else if (event.type === "tool") {
        setActivity(TOOL_LABELS[event.name] ?? "Working");
      } else if (event.type === "confirm") {
        patch(assistantId, (m) => ({ ...m, actions: [...(m.actions ?? []), event.action] }));
      } else if (event.type === "error") {
        patch(assistantId, (m) => ({ ...m, error: event.message }));
      }
    };

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: history.map(({ role, content }) => ({ role, content })),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      });
      if (res.status === 401) { window.location.href = "/login"; return; }
      if (!res.ok || !res.body) throw new Error();

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) if (line.trim()) handle(JSON.parse(line));
      }
    } catch {
      patch(assistantId, (m) => ({ ...m, error: "The connection was interrupted. Please try again." }));
    } finally {
      setActivity(null);
      setIsLoading(false);
    }
  };

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-4 py-3 border-b border-warm-100">
        <h2 className="font-semibold text-warm-800">Chat</h2>
        <button onClick={() => setItems([])} disabled={isLoading || items.length === 0}
          className="flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg text-warm-500 hover:bg-warm-100 disabled:opacity-40">
          <SquarePen className="w-3.5 h-3.5" />New chat
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4 min-h-0">
        {items.length === 0 && (
          <p className="text-sm text-warm-400 text-center mt-12 max-w-sm mx-auto">
            Ask about your inbox, calendar, contacts or pipeline, or have me draft an email. Anything I prepare to send waits for your approval.
          </p>
        )}
        {items.map((m, i) => (
          <ChatMessage key={m.id} item={m}
            onSettled={(i, done) => patch(m.id, (x) => ({ ...x, settled: { ...x.settled, [i]: done } }))}
            thinking={isLoading && i === items.length - 1 ? activity ?? "Thinking" : null} />
        ))}
        <div ref={bottomRef} />
      </div>

      <div className="border-t border-warm-100 p-4">
        <div className="flex gap-2 items-end">
          <textarea value={input} onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
            placeholder="Ask anything… draft an email, check your schedule, look up a contact"
            rows={1}
            className="flex-1 resize-none rounded-xl border border-warm-200 px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-coral-300 focus:border-transparent bg-white placeholder:text-warm-300 max-h-32" />
          <button onClick={send} disabled={!input.trim() || isLoading}
            className={cn("w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 transition-all",
              input.trim() && !isLoading ? "bg-coral-500 hover:bg-coral-600 text-white" : "bg-warm-100 text-warm-300 cursor-not-allowed")}
            aria-label="Send message">
            {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          </button>
        </div>
      </div>
    </div>
  );
}

function ChatMessage({ item, thinking, onSettled }: { item: ChatItem; thinking: string | null; onSettled: (index: number, done: boolean) => void }) {
  if (item.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[80%] rounded-2xl rounded-br-sm px-4 py-3 text-sm bg-coral-500 text-white">
          <p className="whitespace-pre-wrap">{item.content}</p>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-2">
      {item.content.trim() && (
        <div className="max-w-[85%] rounded-2xl rounded-bl-sm px-4 py-3 text-sm bg-warm-50 text-warm-800 border border-warm-100 markdown">
          <ReactMarkdown remarkPlugins={[remarkGfm]}
            components={{ a: (props) => <a {...props} target="_blank" rel="noopener noreferrer" /> }}>
            {item.content}
          </ReactMarkdown>
        </div>
      )}
      {item.actions?.map((a, i) => <ConfirmCard key={i} action={a} settled={item.settled?.[i]} onSettled={(done) => onSettled(i, done)} />)}
      {thinking && (
        <p className="flex items-center gap-2 text-xs text-warm-400 px-1">
          <Loader2 className="w-3 h-3 animate-spin" />{thinking}…
        </p>
      )}
      {item.error && <p className="text-xs text-red-600 bg-red-50 rounded-lg px-3 py-2">{item.error}</p>}
    </div>
  );
}
