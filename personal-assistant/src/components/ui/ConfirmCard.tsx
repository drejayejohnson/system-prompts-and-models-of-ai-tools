"use client";

import { useState } from "react";
import { Send, CalendarPlus, X, Loader2, Check } from "lucide-react";
import type { PendingAction } from "@/types";

type State = "pending" | "working" | "done" | "dismissed" | "error";

/**
 * Shows something the assistant prepared (an email, an event with invitees)
 * and only carries it out when the user presses the button.
 */
export function ConfirmCard({ action, settled, onSettled }: {
  action: PendingAction;
  /** Outcome recorded earlier, so a reloaded card cannot be sent twice */
  settled?: boolean;
  onSettled?: (done: boolean) => void;
}) {
  const [state, setState] = useState<State>(settled === undefined ? "pending" : settled ? "done" : "dismissed");
  const isEmail = action.type === "send_email";

  const confirm = async () => {
    setState("working");
    try {
      const res = await fetch(isEmail ? "/api/email" : "/api/calendar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action.params),
      });
      if (!res.ok) throw new Error();
      setState("done");
      onSettled?.(true);
    } catch {
      setState("error");
    }
  };

  const dismiss = () => {
    setState("dismissed");
    onSettled?.(false);
  };

  return (
    <div className="rounded-xl border border-coral-200 bg-white p-4 text-sm text-warm-800 shadow-sm w-full max-w-md text-left">
      <p className="text-xs font-semibold uppercase tracking-wide text-coral-600">
        {isEmail ? "Email ready to send" : "Event with invitations"}
      </p>

      {action.type === "send_email" ? (
        <div className="mt-2 space-y-1">
          <p><span className="text-warm-400">To:</span> {action.params.to}</p>
          <p><span className="text-warm-400">Subject:</span> {action.params.subject}</p>
          <p className="mt-2 whitespace-pre-wrap rounded-lg bg-warm-50 p-3 max-h-48 overflow-y-auto">{action.params.body}</p>
        </div>
      ) : (
        <div className="mt-2 space-y-1">
          <p className="font-medium">{action.params.title}</p>
          <p className="text-warm-500">{action.params.start.replace("T", " ")} to {action.params.end.replace("T", " ")}</p>
          {action.params.location && <p className="text-warm-500">{action.params.location}</p>}
          <p><span className="text-warm-400">Invites:</span> {action.params.attendees?.join(", ")}</p>
        </div>
      )}

      <div className="mt-3 flex items-center gap-2">
        {state === "done" ? (
          <span className="flex items-center gap-1 text-green-700"><Check className="w-4 h-4" />{isEmail ? "Sent" : "Created"}</span>
        ) : state === "dismissed" ? (
          <span className="text-warm-400">Discarded</span>
        ) : (
          <>
            <button onClick={confirm} disabled={state === "working"}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-coral-500 hover:bg-coral-600 text-white font-medium disabled:opacity-60">
              {state === "working" ? <Loader2 className="w-4 h-4 animate-spin" /> : isEmail ? <Send className="w-4 h-4" /> : <CalendarPlus className="w-4 h-4" />}
              {isEmail ? "Send" : "Create and invite"}
            </button>
            <button onClick={dismiss} disabled={state === "working"}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-warm-500 hover:bg-warm-100">
              <X className="w-4 h-4" />Discard
            </button>
            {state === "error" && <span className="text-red-600">Failed. Try again.</span>}
          </>
        )}
      </div>
    </div>
  );
}
