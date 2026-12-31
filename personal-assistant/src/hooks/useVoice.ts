"use client";

import { useState, useRef, useCallback, useEffect } from "react";
import type { PendingAction, VoiceStatus } from "@/types";

interface UseVoiceReturn {
  status: VoiceStatus;
  start: () => Promise<void>;
  stop: () => void;
  audioLevel: number;
  lastTranscript: string;
  error: string | null;
  /** Emails and invitations the assistant prepared, awaiting approval */
  pendingActions: PendingAction[];
  /** Tell the assistant what the user decided about the oldest pending action */
  settleAction: (action: PendingAction, done: boolean) => void;
}

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function useVoice(): UseVoiceReturn {
  const [status, setStatus] = useState<VoiceStatus>("idle");
  const [audioLevel, setAudioLevel] = useState(0);
  const [lastTranscript, setLastTranscript] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pendingActions, setPendingActions] = useState<PendingAction[]>([]);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const micRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animFrameRef = useRef<number | null>(null);

  const send = (event: unknown) => {
    if (dcRef.current?.readyState === "open") dcRef.current.send(JSON.stringify(event));
  };

  const pollAudioLevel = useCallback(() => {
    if (!analyserRef.current) return;
    const data = new Uint8Array(analyserRef.current.frequencyBinCount);
    analyserRef.current.getByteFrequencyData(data);
    setAudioLevel(data.reduce((a, b) => a + b, 0) / data.length / 128);
    animFrameRef.current = requestAnimationFrame(pollAudioLevel);
  }, []);

  /** Releases the microphone, the call and the audio graph. */
  const teardown = useCallback(() => {
    if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    animFrameRef.current = null;
    dcRef.current?.close();
    pcRef.current?.close();
    micRef.current?.getTracks().forEach((t) => t.stop());
    audioCtxRef.current?.close().catch(() => {});
    if (audioRef.current) audioRef.current.srcObject = null;
    dcRef.current = null;
    pcRef.current = null;
    micRef.current = null;
    audioCtxRef.current = null;
    analyserRef.current = null;
    setAudioLevel(0);
  }, []);

  const stop = useCallback(() => {
    teardown();
    setStatus("idle");
  }, [teardown]);

  useEffect(() => teardown, [teardown]);

  const handleEvent = useCallback(async (event: MessageEvent) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(event.data as string);
    } catch {
      return;
    }

    switch (msg.type) {
      case "output_audio_buffer.started":
        setStatus("speaking");
        break;
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        setStatus("listening");
        break;
      // Transcript of what the assistant said (name differs between API versions)
      case "response.output_audio_transcript.done":
      case "response.audio_transcript.done":
        if (typeof msg.transcript === "string") setLastTranscript(msg.transcript);
        break;
      case "error":
        console.error("Realtime error:", msg.error);
        break;
      case "response.function_call_arguments.done": {
        let output: unknown;
        try {
          const res = await fetch("/api/tools", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: msg.name,
              args: JSON.parse((msg.arguments as string) || "{}"),
              timeZone: timeZone(),
            }),
          });
          const data = await res.json();
          if (data.pending) setPendingActions((prev) => [...prev, data.pending as PendingAction]);
          output = data.output ?? { error: data.error ?? "Tool failed" };
        } catch {
          output = { error: "The tool could not be reached" };
        }
        send({
          type: "conversation.item.create",
          item: { type: "function_call_output", call_id: msg.call_id, output: JSON.stringify(output) },
        });
        send({ type: "response.create" });
        break;
      }
    }
  }, []);

  const start = useCallback(async () => {
    setStatus("connecting");
    setError(null);

    try {
      // Ask for the microphone first so a refusal is reported clearly.
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => {
        throw new Error("Microphone access was blocked");
      });
      micRef.current = mic;

      const tokenRes = await fetch("/api/realtime/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timeZone: timeZone() }),
      });
      if (tokenRes.status === 401) throw new Error("Please sign in again");
      if (!tokenRes.ok) throw new Error("Voice is not available right now");
      const { clientSecret } = (await tokenRes.json()) as { clientSecret: string };

      const pc = new RTCPeerConnection();
      pcRef.current = pc;

      if (!audioRef.current) {
        audioRef.current = document.createElement("audio");
        audioRef.current.autoplay = true;
        document.body.appendChild(audioRef.current);
      }
      pc.ontrack = (e) => {
        if (audioRef.current) audioRef.current.srcObject = e.streams[0];
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
          setError("The voice connection dropped");
          teardown();
          setStatus("error");
        }
      };

      mic.getTracks().forEach((t) => pc.addTrack(t, mic));

      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      ctx.createMediaStreamSource(mic).connect(analyser);
      analyserRef.current = analyser;
      animFrameRef.current = requestAnimationFrame(pollAudioLevel);

      const dc = pc.createDataChannel("oai-events");
      dcRef.current = dc;
      dc.addEventListener("message", handleEvent);
      dc.addEventListener("open", () => setStatus("listening"));

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      const sdpRes = await fetch("https://api.openai.com/v1/realtime/calls", {
        method: "POST",
        headers: { Authorization: `Bearer ${clientSecret}`, "Content-Type": "application/sdp" },
        body: offer.sdp,
      });
      if (!sdpRes.ok) throw new Error("Could not connect to the voice service");

      await pc.setRemoteDescription({ type: "answer", sdp: await sdpRes.text() });
    } catch (err) {
      console.error("Voice start error:", err);
      setError(err instanceof Error ? err.message : "Voice failed to start");
      teardown();
      setStatus("error");
    }
  }, [handleEvent, pollAudioLevel, teardown]);

  const settleAction = useCallback((action: PendingAction, done: boolean) => {
    setPendingActions((prev) => prev.filter((a) => a !== action));
    const what = action.type === "send_email" ? "email" : "calendar invitation";
    send({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{
          type: "input_text",
          text: done
            ? `(On screen, I approved the ${what}. It has now been ${action.type === "send_email" ? "sent" : "created"}.)`
            : `(On screen, I discarded the ${what}. It was not ${action.type === "send_email" ? "sent" : "created"}.)`,
        }],
      },
    });
    send({ type: "response.create" });
  }, []);

  return { status, start, stop, audioLevel, lastTranscript, error, pendingActions, settleAction };
}
