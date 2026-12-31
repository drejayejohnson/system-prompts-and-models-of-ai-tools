"use client";

import { useEffect, useState } from "react";
import { Mail, RefreshCw, Loader2, Wand2, Reply, ArrowLeft } from "lucide-react";
import { formatDate, cn } from "@/lib/utils";
import type { EmailMessage, EmailThread } from "@/types";

export interface ReplyTarget {
  threadId: string;
  to: string;
  subject: string;
  quoted: string;
}

const senderName = (from: string) => from.split("<")[0].replace(/"/g, "").trim() || from;
const senderAddress = (from: string) => from.match(/<([^>]+)>/)?.[1] ?? from.trim();

export function EmailList({ onReply }: { onReply?: (target: ReplyTarget) => void }) {
  const [threads, setThreads] = useState<EmailThread[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<EmailThread | null>(null);

  const fetchEmails = async () => {
    setLoading(true); setError(null);
    try {
      const res = await fetch("/api/email?maxResults=20");
      if (!res.ok) throw new Error("Failed to load emails");
      setThreads((await res.json()).threads ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unknown error");
    } finally { setLoading(false); }
  };

  useEffect(() => { fetchEmails(); }, []);

  if (open) return <ThreadView thread={open} onBack={() => setOpen(null)} onReply={onReply} />;
  if (loading) return <div className="flex items-center justify-center h-64 text-warm-400"><Loader2 className="w-6 h-6 animate-spin mr-2" />Loading emails…</div>;
  if (error) return <div className="flex flex-col items-center justify-center h-64 gap-3 text-warm-500"><Mail className="w-10 h-10 text-warm-300" /><p className="text-sm">{error}</p><button onClick={fetchEmails} className="text-xs text-coral-600 hover:underline">Try again</button></div>;

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-4 py-3 border-b border-warm-100">
        <h2 className="font-semibold text-warm-800">Inbox</h2>
        <button onClick={fetchEmails} className="p-1.5 rounded-lg hover:bg-warm-100 text-warm-500 transition-colors" aria-label="Refresh">
          <RefreshCw className="w-4 h-4" />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto divide-y divide-warm-50">
        {threads.length === 0 && <p className="text-center py-12 text-sm text-warm-400">No emails found</p>}
        {threads.map((t) => (
          <button key={t.id} onClick={() => setOpen(t)}
            className={cn("w-full text-left px-4 py-3 hover:bg-warm-50 transition-colors", t.unread && "bg-orange-50/50")}>
            <div className="flex items-start justify-between gap-2">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  {t.unread && <span className="w-2 h-2 rounded-full bg-coral-500 flex-shrink-0" />}
                  <p className={cn("text-sm truncate", t.unread ? "font-semibold text-warm-900" : "text-warm-700")}>{senderName(t.from)}</p>
                </div>
                <p className="text-sm font-medium text-warm-800 truncate mt-0.5">{t.subject}</p>
                <p className="text-xs text-warm-400 truncate mt-0.5">{t.snippet}</p>
              </div>
              <div className="flex flex-col items-end gap-1 flex-shrink-0">
                <p className="text-xs text-warm-400 whitespace-nowrap">{formatDate(t.date)}</p>
                {t.messageCount > 1 && <span className="text-xs bg-warm-100 text-warm-500 rounded-full px-1.5">{t.messageCount}</span>}
              </div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

function ThreadView({ thread, onBack, onReply }: { thread: EmailThread; onBack: () => void; onReply?: (t: ReplyTarget) => void }) {
  const [messages, setMessages] = useState<EmailMessage[] | null>(null);
  const [error, setError] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [summarizing, setSummarizing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/email/${encodeURIComponent(thread.id)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => { if (!cancelled) setMessages(d.messages ?? []); })
      .catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [thread.id]);

  const asText = () =>
    (messages ?? []).map((m) => `From: ${m.from}\nDate: ${m.date}\n\n${m.body}`).join("\n\n---\n\n");

  const summarize = async () => {
    setSummarizing(true);
    try {
      const res = await fetch("/api/assist", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ task: "summarize", text: `Subject: ${thread.subject}\n\n${asText()}` }) });
      const data = await res.json();
      setSummary(res.ok ? data.text : "Could not summarise this thread.");
    } catch { setSummary("Could not summarise this thread."); }
    finally { setSummarizing(false); }
  };

  const reply = () => {
    const last = messages?.[messages.length - 1];
    if (!last) return;
    onReply?.({
      threadId: thread.id,
      to: senderAddress(last.from),
      subject: /^re:/i.test(thread.subject) ? thread.subject : `Re: ${thread.subject}`,
      quoted: asText().slice(-8000),
    });
  };

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-2 px-4 py-3 border-b border-warm-100">
        <button onClick={onBack} className="p-1.5 rounded-lg hover:bg-warm-100 text-warm-500" aria-label="Back to inbox"><ArrowLeft className="w-4 h-4" /></button>
        <h2 className="flex-1 font-semibold text-warm-800 truncate">{thread.subject}</h2>
        <button onClick={summarize} disabled={!messages || summarizing}
          className="flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg bg-coral-100 text-coral-700 hover:bg-coral-200 disabled:opacity-50">
          {summarizing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}Summarize
        </button>
        {onReply && (
          <button onClick={reply} disabled={!messages?.length}
            className="flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg bg-coral-500 text-white hover:bg-coral-600 disabled:opacity-50">
            <Reply className="w-3 h-3" />Reply
          </button>
        )}
      </div>
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {summary && <div className="rounded-xl bg-coral-50 border border-coral-100 p-3 text-sm text-warm-800 whitespace-pre-wrap">{summary}</div>}
        {error && <p className="text-sm text-warm-500 text-center py-8">This email could not be loaded.</p>}
        {!messages && !error && <div className="flex items-center justify-center py-12 text-warm-400"><Loader2 className="w-5 h-5 animate-spin mr-2" />Loading…</div>}
        {messages?.map((m) => (
          <article key={m.id} className="rounded-xl border border-warm-100 bg-white p-4">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-sm font-medium text-warm-800 truncate">{senderName(m.from)}</p>
              <p className="text-xs text-warm-400 whitespace-nowrap">{formatDate(m.date)}</p>
            </div>
            <p className="text-xs text-warm-400 truncate">to {m.to}</p>
            <p className="mt-3 text-sm text-warm-700 whitespace-pre-wrap break-words">{m.body || "(no text content)"}</p>
          </article>
        ))}
      </div>
    </div>
  );
}
