import "server-only";
import { progressLabel, type CvProgress, type CvStreamLine } from "./progress";
import { FabricationError } from "./tailor";

/**
 * Runs a slow CV job (from ~20s to a few minutes), streaming its progress as NDJSON (one CvStreamLine per
 * line) and logging it to the server console with `tag`.
 */
export function streamCvJob(tag: string, job: (onProgress: (e: CvProgress) => void) => Promise<unknown>) {
  const encoder = new TextEncoder();
  const started = Date.now();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (line: CvStreamLine) => controller.enqueue(encoder.encode(JSON.stringify(line) + "\n"));
      try {
        await job((event) => {
          const elapsedMs = Date.now() - started;
          console.log(`[${tag}] ${(elapsedMs / 1000).toFixed(0)}s ${progressLabel(event)}`);
          send({ type: "progress", event, elapsedMs });
        });
        send({ type: "done" });
      } catch (err) {
        const error = err instanceof Error ? err.message : "Erro ao gerar o CV";
        console.log(`[${tag}] erro: ${error}`);
        send({ type: "error", error, violations: err instanceof FabricationError ? err.violations : undefined });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-cache" },
  });
}
