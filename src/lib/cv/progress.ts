// Progress of a CV tailoring run, streamed from the API to the page (one JSON per line).
// Kept free of server-only imports so the client component can use the types and labels.

export type CvProgress =
  | { step: "analyze" }
  | { step: "ai"; model: string; attempt: number }
  | { step: "ai-failed"; model: string; reason: string }
  | { step: "validate" }
  | { step: "invalid-json" }
  | { step: "rejected"; violations: string[] }
  | { step: "pdf" }
  | { step: "done" };

export type CvStreamLine =
  | { type: "progress"; event: CvProgress; elapsedMs: number }
  | { type: "done" }
  | { type: "error"; error: string; violations?: string[] };

export function progressLabel(e: CvProgress): string {
  switch (e.step) {
    case "analyze":
      return "Comparando a vaga com o seu CV";
    case "ai":
      return `${e.attempt > 1 ? "Nova tentativa: pedindo" : "Pedindo"} à IA (modelo ${e.model})…`;
    case "ai-failed":
      return `Modelo ${e.model} falhou: ${e.reason}`;
    case "validate":
      return "Verificando se a IA inventou algo";
    case "invalid-json":
      return "Resposta da IA ilegível, tentando de novo";
    case "rejected":
      return `IA tentou incluir ${e.violations.length} informação(ões) que não estão no seu CV, tentando de novo`;
    case "pdf":
      return "Gerando e salvando o PDF";
    case "done":
      return "Pronto";
  }
}

export type CvJobResult = { ok: true } | { ok: false; error: string; violations?: string[] };

/** Client side of a streamed CV job: feeds each progress event to `onProgress` and resolves with the outcome. */
export async function readCvStream(res: Response, onProgress: (event: CvProgress, elapsedMs: number) => void): Promise<CvJobResult> {
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => ({}));
    return { ok: false, error: body.error ?? `Erro ${res.status}` };
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const raw of lines) {
      if (!raw.trim()) continue;
      const line = JSON.parse(raw) as CvStreamLine;
      if (line.type === "progress") onProgress(line.event, line.elapsedMs);
      else if (line.type === "error") return { ok: false, error: line.error, violations: line.violations };
      else return { ok: true };
    }
  }
  return { ok: false, error: "A conexão terminou antes do fim." };
}
