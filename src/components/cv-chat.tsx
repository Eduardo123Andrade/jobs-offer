"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import type { CvChatMessage } from "@/db/schema";
import { readCvStream } from "@/lib/cv/progress";
import { formatSeconds, ProgressLog, type Step } from "./cv-progress-log";

const EXAMPLES = ["Deixe o resumo mais curto", "Destaque mais a experiência com React", "Estou disponível para realocação, coloque no CV"];

type Props = { applicationId: number; messages: CvChatMessage[]; disabled: boolean };

/** Chat to ask the AI for edits on the saved tailored CV. Each answer may rewrite the CV and its PDF. */
export function CvChat({ applicationId, messages, disabled }: Props) {
  const router = useRouter();
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  const [now, setNow] = useState(0);
  const [refreshing, startTransition] = useTransition();
  const listRef = useRef<HTMLDivElement>(null);
  const busy = pending !== null;

  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  // Keep the newest message in view.
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages.length, pending, steps.length]);

  async function send(text: string) {
    const message = text.trim();
    if (!message || busy) return;
    const start = Date.now();
    setPending(message);
    setDraft("");
    setError(null);
    setSteps([]);
    setStartedAt(start);
    setNow(start);
    try {
      const res = await fetch(`/api/applications/${applicationId}/tailored-cv/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message }),
      });
      const result = await readCvStream(res, (event, elapsedMs) => setSteps((s) => [...s, { event, elapsedMs }]));
      if (result.ok) startTransition(() => router.refresh());
      else {
        setError(result.error);
        setDraft(message);
      }
    } catch {
      setError("Falha de conexão com o servidor.");
      setDraft(message);
    } finally {
      setPending(null);
      setSteps([]);
    }
  }

  return (
    <section className="card flex flex-col gap-3 p-5 lg:max-h-[calc(100vh-2rem)]">
      <div>
        <h2 className="font-medium">Pedir edições à IA</h2>
        <p className="text-xs text-muted">
          A IA lê seu CV e o Sobre mim, edita o CV (e o PDF salvo) e cria ou edita notas do Sobre mim com o que você contar aqui. Gerar de novo começa uma conversa nova.
        </p>
      </div>

      {(messages.length > 0 || busy) && (
        <div ref={listRef} className="max-h-96 min-h-0 space-y-2 overflow-y-auto pr-1 lg:max-h-none lg:flex-1">
          {messages.map((m, i) => (
            <Bubble key={i} message={m} />
          ))}
          {pending && <Bubble message={{ role: "user", content: pending, at: "" }} />}
          {busy && (
            <div className="space-y-1">
              <p className="text-xs text-muted">IA trabalhando… {formatSeconds(now - startedAt)}</p>
              {steps.length > 0 && <ProgressLog steps={steps} running />}
            </div>
          )}
        </div>
      )}

      {messages.length === 0 && !busy && (
        <div className="flex flex-wrap gap-1.5">
          {EXAMPLES.map((e) => (
            <button key={e} type="button" className="rounded-full border border-border px-2.5 py-1 text-xs text-muted hover:text-foreground" onClick={() => setDraft(e)}>
              {e}
            </button>
          ))}
        </div>
      )}

      {error && <p className="rounded-md border border-red-500/40 bg-red-500/10 p-2 text-sm text-red-600 dark:text-red-400">{error}</p>}

      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          send(draft);
        }}
      >
        <textarea
          className="input field-sizing-content h-auto max-h-48 min-h-16 resize-none py-2"
          rows={2}
          maxLength={2000}
          placeholder="Ex.: troque a ordem das skills, encurte o resumo… (Enter envia, Shift+Enter quebra linha)"
          value={draft}
          disabled={busy || disabled}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send(draft);
            }
          }}
        />
        <button className="btn-primary self-end" type="submit" disabled={busy || disabled || refreshing || !draft.trim()}>
          {busy ? "Enviando…" : "Enviar"}
        </button>
      </form>
    </section>
  );
}

function Bubble({ message }: { message: CvChatMessage }) {
  const mine = message.role === "user";
  return (
    <div className={`flex ${mine ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[85%] whitespace-pre-line rounded-lg px-3 py-2 text-sm ${
          mine ? "bg-foreground text-background" : "border border-border bg-background"
        }`}
      >
        {message.content}
        {!mine &&
          (message.actions?.length ? (
            <ul className="mt-1.5 space-y-0.5 text-[11px] text-muted">
              {message.actions.map((a) => (
                <li key={a}>
                  ✓{" "}
                  {a.includes("Sobre mim") ? (
                    <Link href="/sobre-mim" className="underline hover:text-foreground">
                      {a}
                    </Link>
                  ) : (
                    a
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <span className="mt-1 block text-[11px] text-muted">{message.edited ? "✓ CV atualizado" : "Nada alterado"}</span>
          ))}
      </div>
    </div>
  );
}
