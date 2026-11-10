import { progressLabel, type CvProgress } from "@/lib/cv/progress";

export type Step = { event: CvProgress; elapsedMs: number };

export const formatSeconds = (ms: number) => `${Math.max(0, Math.round(ms / 1000))}s`;

const PROBLEM_STEPS: CvProgress["step"][] = ["ai-failed", "invalid-json", "rejected"];

export function ProgressLog({ steps, running }: { steps: Step[]; running: boolean }) {
  return (
    <ol className="space-y-1 rounded-md border border-border bg-background p-3 text-xs" aria-live="polite">
      {steps.map((s, i) => {
        const current = running && i === steps.length - 1;
        const problem = PROBLEM_STEPS.includes(s.event.step);
        return (
          <li key={i} className={`flex gap-2 ${problem ? "text-amber-600 dark:text-amber-400" : current ? "" : "text-muted"}`}>
            <span className="w-4 shrink-0 text-center">{current ? <span className="inline-block animate-spin">◌</span> : problem ? "!" : "✓"}</span>
            <span className="w-10 shrink-0 tabular-nums">{formatSeconds(s.elapsedMs)}</span>
            <span className="min-w-0 break-words">{progressLabel(s.event)}</span>
          </li>
        );
      })}
    </ol>
  );
}
