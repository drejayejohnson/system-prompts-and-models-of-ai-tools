"use client";

import { useEffect, useState } from "react";
import { useSession, signIn, signOut } from "next-auth/react";
import { CheckCircle2, Circle } from "lucide-react";
import { cn } from "@/lib/utils";

export default function SettingsPage() {
  const { data: session, status } = useSession();
  const [server, setServer] = useState<{ openai: boolean; anthropic: boolean; ghl: boolean } | null>(null);
  useEffect(() => {
    fetch("/api/status").then((r) => (r.ok ? r.json() : null)).then(setServer).catch(() => {});
  }, []);
  const integrations = [
    { name: "Google (Gmail + Calendar)", description: "Read emails and manage your calendar", connected: status === "authenticated", onConnect: () => signIn("google"), onDisconnect: () => signOut() },
    { name: "GoHighLevel CRM", description: "Access contacts, pipeline, and appointments", connected: !!server?.ghl, configNote: "Set GHL_API_KEY and GHL_LOCATION_ID on the server" },
    { name: "OpenAI (voice)", description: "Powers the voice assistant", connected: !!server?.openai, configNote: "Set OPENAI_API_KEY on the server" },
    { name: "Claude (chat and drafting)", description: "Powers chat, summaries and email drafts", connected: !!server?.anthropic, configNote: "Set ANTHROPIC_API_KEY on the server" },
  ];
  return (
    <div className="max-w-xl mx-auto p-6 space-y-8">
      <div>
        <h1 className="text-xl font-semibold text-warm-900">Settings</h1>
        <p className="text-sm text-warm-500 mt-1">Manage your integrations and preferences</p>
      </div>
      <section>
        <h2 className="text-sm font-semibold text-warm-700 uppercase tracking-wide mb-3">Integrations</h2>
        <div className="space-y-3">
          {integrations.map((intg) => (
            <div key={intg.name} className="flex items-start justify-between gap-4 p-4 rounded-xl bg-white border border-warm-100">
              <div className="flex items-start gap-3">
                {intg.connected ? <CheckCircle2 className="w-5 h-5 text-coral-500 mt-0.5 flex-shrink-0" /> : <Circle className="w-5 h-5 text-warm-300 mt-0.5 flex-shrink-0" />}
                <div>
                  <p className="text-sm font-medium text-warm-800">{intg.name}</p>
                  <p className="text-xs text-warm-400 mt-0.5">{intg.description}</p>
                  {!intg.connected && intg.configNote && <p className="text-xs text-warm-400 mt-1 italic">{intg.configNote}</p>}
                  {intg.connected && intg.name.startsWith("Google") && session?.user && <p className="text-xs text-coral-500 mt-0.5">{session.user.email}</p>}
                </div>
              </div>
              {intg.onConnect && (
                <button onClick={intg.connected ? intg.onDisconnect : intg.onConnect}
                  className={cn("text-xs px-3 py-1.5 rounded-lg font-medium flex-shrink-0 transition-colors", intg.connected ? "bg-warm-100 text-warm-600 hover:bg-warm-200" : "bg-coral-500 text-white hover:bg-coral-600")}>
                  {intg.connected ? "Disconnect" : "Connect"}
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
      <p className="text-xs text-warm-400">
        Keys are set as environment variables on the server, never in the browser. See SETUP.md in the project for the full list.
      </p>
    </div>
  );
}
