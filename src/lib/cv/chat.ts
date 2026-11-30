import "server-only";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { tailoredCvs, type Application, type CvAnalysis, type CvChatMessage, type ProfileNote } from "@/db/schema";
import { createProfileNote, listCvNotes, updateProfileNote } from "@/lib/profile-notes";
import type { analyzeFit } from "./analyze";
import { askAi, modelTag, parseJsonAnswer } from "./ai";
import type { CvProgress } from "./progress";
import { cvHeader, loadCv } from "./source";
import { analyzeApplication, getTailoredCv, jobTextOf, savePdf } from "./tailor";
import { findReviewIssues, REVIEW_RULES } from "./review";
import { findFabrications, findNoteFabrications } from "./validate";

/**
 * What the model may do in one answer. Reading needs no call: the CV, the "Sobre mim" notes (with ids) and the
 * job are all in its context. Nothing is written until every action of the answer passes the checks.
 */
type Action =
  | { tool: "edit_cv"; find: string; replace: string }
  | { tool: "create_note"; title?: string; content: string }
  | { tool: "update_note"; id: number; title?: string; content?: string };
type ChatAnswer = { reply: string; actions?: Action[] };

type NoteDraft = { id: number | null; title: string; content: string };
type Plan = { markdown: string | null; notes: NoteDraft[]; noteOps: Action[]; problems: string[] };

/** How many earlier turns the model sees; older ones are already reflected in the CV and notes. */
const CHAT_HISTORY = 12;

/**
 * Handles one chat message on a saved tailored CV: the model may edit the CV and create or edit "Sobre mim"
 * notes (only with what the candidate said in the chat). Same anti-fabrication check as generation, run against
 * the facts as they would be after the note changes. Both turns are saved either way, so the conversation keeps
 * its context.
 */
export async function editTailoredCv(a: Application, message: string, onProgress: (e: CvProgress) => void = () => {}) {
  const current = await getTailoredCv(a.id);
  if (!current) throw new Error("Gere o CV adaptado antes de pedir edições.");
  onProgress({ step: "analyze" });
  const jobText = jobTextOf(a);
  const [{ cv, analysis }, notes] = await Promise.all([analyzeApplication(a), listCvNotes()]);
  const history = current.chat.slice(-CHAT_HISTORY);
  // What the candidate said is the only new source of facts the model may write into notes.
  const saidByCandidate = [...history.filter((m) => m.role === "user").map((m) => m.content), message].join("\n");
  const context = buildContext(current.markdown, cv.facts, notes, jobText, a, history);
  const instruction = buildInstruction(analysis, current.language, message);

  let feedback = "";
  // Stored as "<provider>-cli:<model>"; if the provider changed since, no model matches and the order stays.
  let model: string | undefined = current.model.replace(/^\w+-cli:/, "");
  let reply = "";
  let plan: Plan = { markdown: null, notes, noteOps: [], problems: [] };
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await askAi(instruction + feedback, context, model, (e) =>
      onProgress(e.kind === "try" ? { step: "ai", model: e.model, attempt: attempt + 1 } : { step: "ai-failed", model: e.model, reason: e.reason ?? "" }),
    );
    model = res.model;
    let answer: ChatAnswer;
    try {
      answer = parseJsonAnswer<ChatAnswer>(res.text);
      if (typeof answer.reply !== "string") throw new Error("sem o campo reply");
    } catch (err) {
      onProgress({ step: "invalid-json" });
      if (attempt === 1) throw new Error(`A IA retornou uma resposta ilegível (${err instanceof Error ? err.message : err}).`);
      feedback = "\n\nYOUR PREVIOUS ANSWER WAS NOT VALID JSON. Answer with ONLY the JSON object, escaping newlines inside strings as \\n.";
      continue;
    }
    reply = answer.reply.trim();
    const actions = Array.isArray(answer.actions) ? answer.actions : [];
    if (!actions.length) {
      plan = { markdown: null, notes, noteOps: [], problems: [] };
      break;
    }
    onProgress({ step: "validate" });
    plan = await planActions(actions, current.markdown, notes, saidByCandidate);
    if (!plan.problems.length && plan.markdown !== null) {
      const facts = (await loadCv(cv.language, plan.notes)).facts;
      plan.problems = [
        ...findFabrications(plan.markdown, cv.markdown, facts, jobText),
        ...findStructureChanges(plan.markdown, current.markdown),
        ...findHeaderChanges(cvHeader(plan.markdown), cvHeader(current.markdown)),
        // Only what this edit breaks, so an issue already in the CV doesn't block unrelated requests.
        ...newItems(findReviewIssues(plan.markdown, cv.markdown), findReviewIssues(current.markdown, cv.markdown)),
      ];
    }
    if (!plan.problems.length) break;
    onProgress({ step: "rejected", violations: plan.problems });
    feedback = `\n\nYOUR PREVIOUS ANSWER WAS REJECTED, nothing was applied:\n${plan.problems
      .map((v) => `- ${v}`)
      .join("\n")}\nFix every one of these and answer again. If the request cannot be done, return no actions and explain it in "reply".`;
  }

  const log: string[] = [];
  let edited = false;
  if (plan.problems.length) {
    reply =
      `Não fiz nada, o resultado não passou na verificação: ${plan.problems.join("; ")}. ` +
      "Tente pedir de outro jeito, dizendo explicitamente a informação que quer no Sobre mim.";
  } else {
    for (const op of plan.noteOps) {
      if (op.tool === "create_note") {
        const note = await createProfileNote({ title: op.title?.trim() ?? "", content: op.content.trim(), useInCv: true });
        log.push(`Criou a nota "${note.title || "Sem título"}" no Sobre mim`);
      } else if (op.tool === "update_note") {
        const note = await updateProfileNote(op.id, {
          ...(op.title !== undefined && { title: op.title.trim() }),
          ...(op.content !== undefined && { content: op.content.trim() }),
        });
        if (note) log.push(`Editou a nota "${note.title || "Sem título"}" do Sobre mim`);
      }
    }
    edited = plan.markdown !== null && plan.markdown !== current.markdown;
    if (edited) log.push("Atualizou o CV");
  }

  const now = new Date().toISOString();
  const markdown = edited ? plan.markdown : null;
  const chat: CvChatMessage[] = [
    ...current.chat,
    { role: "user", content: message, at: now },
    { role: "assistant", content: reply || (log.length ? "Feito." : "Não fiz alterações."), at: now, edited, actions: log },
  ];
  await db
    .update(tailoredCvs)
    .set({ chat, ...(markdown && { markdown, model: modelTag(model!) }) })
    .where(eq(tailoredCvs.id, current.id));
  if (markdown) {
    onProgress({ step: "pdf" });
    await savePdf(a, markdown, current.language);
  }
  onProgress({ step: "done" });
}

/**
 * Dry run of the model's actions: the CV after its edits and the notes after creating/editing, without
 * writing anything. `problems` lists what can't be applied.
 */
async function planActions(actions: Action[], cvMarkdown: string, notes: ProfileNote[], saidByCandidate: string): Promise<Plan> {
  const problems: string[] = [];
  const drafts: NoteDraft[] = notes.map((n) => ({ id: n.id, title: n.title, content: n.content }));
  const noteOps: Action[] = [];
  let markdown = cvMarkdown;
  let cvTouched = false;
  // A note may hold only what the candidate already has on record or said in this chat.
  const allowed = [notes.map((n) => n.content).join("\n"), saidByCandidate].join("\n");

  for (const action of actions) {
    if (action?.tool === "edit_cv") {
      const { find, replace } = action;
      if (typeof find !== "string" || typeof replace !== "string" || !find) continue;
      const i = markdown.indexOf(find);
      if (i === -1) {
        problems.push(`edit_cv: "find" não existe no CV: ${JSON.stringify(find.length > 80 ? `${find.slice(0, 80)}…` : find)}`);
        continue;
      }
      markdown = markdown.slice(0, i) + replace + markdown.slice(i + find.length);
      cvTouched = true;
    } else if (action?.tool === "create_note") {
      if (typeof action.content !== "string" || !action.content.trim()) continue;
      problems.push(...findNoteFabrications(action.content, allowed));
      drafts.push({ id: null, title: action.title ?? "", content: action.content });
      noteOps.push(action);
    } else if (action?.tool === "update_note") {
      const id = Number(action.id);
      const draft = drafts.find((d) => d.id === id);
      if (!draft) {
        problems.push(`update_note: a nota #${action.id} não existe (ou não está marcada para usar no CV)`);
        continue;
      }
      if (typeof action.content === "string") {
        problems.push(...findNoteFabrications(action.content, `${allowed}\n${draft.content}`));
        draft.content = action.content;
      }
      if (typeof action.title === "string") draft.title = action.title;
      noteOps.push({ ...action, id });
    }
  }
  return { markdown: cvTouched ? markdown : null, notes: drafts.filter((d) => d.content.trim()), noteOps, problems };
}

/**
 * The header (name, title, contacts) may get additions the candidate asks for, like "disponível para
 * realocação", but the name line, emails and links must survive verbatim.
 */
function findHeaderChanges(edited: string, current: string): string[] {
  const keep = [
    ...(current.match(/^# .*$/gm) ?? []),
    ...(current.match(/[\w.%+-]+@[\w.-]+\.\w+/g) ?? []),
    ...(current.match(/\[[^\]]*\]\([^)]*\)/g) ?? []),
  ];
  return keep.filter((k) => !edited.includes(k)).map((k) => `cabeçalho: "${k}" foi alterado ou removido`);
}

const headings = (md: string) => md.match(/^#{2,3} .*$/gm)?.map((h) => h.trim()) ?? [];

/**
 * Section and experience headings must stay verbatim and in order. Catches the model translating or
 * restructuring the CV when only a small edit was asked (e.g. a request written in Portuguese on an English CV).
 */
function findStructureChanges(edited: string, current: string): string[] {
  const before = headings(current);
  let i = 0;
  const changed = headings(edited).filter((h) => {
    while (i < before.length && before[i] !== h) i++;
    return i++ >= before.length;
  });
  return changed.length ? [`títulos de seção alterados ou fora de ordem: ${changed.slice(0, 3).join(" | ")}`] : [];
}

function buildContext(cv: string, facts: string, notes: ProfileNote[], jobText: string, a: Application, history: CvChatMessage[]) {
  return [
    "=== CURRENT TAILORED CV (markdown, the one to edit) ===",
    cv,
    "=== CANDIDATE FACTS (all CV versions + the candidate's notes; the ONLY source of truth about the candidate) ===",
    facts,
    "=== SOBRE MIM NOTES (the candidate's notes, with the ids for update_note) ===",
    notes.map((n) => `[note #${n.id}] ${n.title || "(sem título)"}\n${n.content}`).join("\n\n") || "(none)",
    "=== JOB POSTING ===",
    [a.company && `Company: ${a.company}`, a.role && `Role: ${a.role}`].filter(Boolean).join("\n"),
    jobText,
    "=== EARLIER MESSAGES IN THIS CONVERSATION ===",
    history.map((m) => `${m.role === "user" ? "CANDIDATE" : "YOU"}: ${m.content}`).join("\n\n") || "(none)",
  ].join("\n\n");
}

function buildInstruction(an: ReturnType<typeof analyzeFit>, language: CvAnalysis["language"], message: string) {
  const lang = language === "pt" ? "Brazilian Portuguese" : "English";
  return `You are an expert technical recruiter helping a candidate fine-tune the resume they already tailored for the job posting given on stdin (CURRENT TAILORED CV). You can read everything on stdin and act through tools. The candidate now says:

"""
${message}
"""

TOOLS (put the calls in "actions"; they run in order, and only if ALL of them pass a program's checks):
- {"tool": "edit_cv", "find": "<text copied EXACTLY from CURRENT TAILORED CV>", "replace": "<new text>"}: replaces that text in the CV. "find" must be character-for-character identical, including markdown symbols, and long enough to occur once (a whole line or paragraph is best). Everything you don't edit stays as it is. To remove a line, include its trailing newline in "find" and leave "replace" empty.
- {"tool": "create_note", "title": "<short title>", "content": "<text>"}: adds a note to the candidate's "Sobre mim". Notes count as CANDIDATE FACTS right away, so later edit_cv calls in the same answer may use them.
- {"tool": "update_note", "id": <note id>, "title": "<optional>", "content": "<full new text>"}: rewrites an existing note from SOBRE MIM NOTES. Prefer this over create_note when a note on the same topic exists.

RULES FOR NOTES:
- A note may contain ONLY information the candidate stated themselves in this conversation (the message above or earlier CANDIDATE messages) or that is already in their notes. Never add details, numbers, technologies or claims they did not say.
- When the candidate tells you something about themselves (availability, relocation, a skill, a project...) and wants it in the CV or in the "Sobre mim", save it with create_note/update_note, written in Brazilian Portuguese in the first person, and then use edit_cv in the same answer if it belongs in the CV.

HARD RULES FOR THE CV (a program verifies them and rejects violations):
1. Use ONLY facts from CANDIDATE FACTS plus the notes you create/update in this same answer. Never add technologies, tools, companies, job titles, dates, numbers, metrics, certifications, domains or responsibilities that are not there.
2. Do NOT borrow claims from the job posting that the facts don't support.
3. Never claim, even indirectly, experience with: ${an.missing.join(", ") || "(none)"}, unless the candidate tells you they have it and you save it in a note first.
4. In the header block (before the first "---") keep the name, email and links exactly as they are; you may add to it only what the candidate asks (e.g. availability for relocation at the end of the location line). Keep every "## " and "### " heading verbatim and in order, and the same dates. Change only what the candidate asked for (plus what is strictly needed to keep the CV coherent).
5. The CV is written in ${lang} and must stay in ${lang}, even though the candidate writes to you in Portuguese. Never translate it unless explicitly asked.

${REVIEW_RULES}
(Unless the candidate explicitly asks otherwise, every edit must keep these.)

If the message is a question (including about what is in the CV or notes), answer it from what you read and return no actions.

In "reply", talk to the candidate as "você", say what you did (or why not), and call CANDIDATE FACTS "seu CV e o Sobre mim".

Answer with ONLY a JSON object, no prose:
{"reply": "<short answer in Brazilian Portuguese>", "actions": [<tool calls, or empty>]}`;
}

const newItems = (after: string[], before: string[]) => after.filter((i) => !before.includes(i));
