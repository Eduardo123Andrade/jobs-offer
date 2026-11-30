/**
 * Quality checks from the candidate's professional CV review ("Análise de Currículo", applied in the V5 base CV).
 * Unlike validate.ts these are not about invented facts: they catch a tailored CV that undoes a fix the review
 * asked for (typos, weak wording, unbolded metrics, missing company context, CEFR level, length).
 * Returns human-readable issues (empty = OK).
 */

/** Same rules, as instructions for the model, so it gets them right the first time. */
export const REVIEW_RULES = `STYLE RULES (from the candidate's professional CV review; a program checks them too):
- Write "IaC" (never "laC"). Refer to people as engineers, never developers ("junior engineers" / "engenheiros júnior"). Never use the title "Software Lead".
- Every number or metric inside a Professional Experience bullet must be in **bold** (e.g. **60%**, **6x faster**, **200 operators**). Keep key technologies in bold as BASE CV does.
- Keep every italic line under an experience/project heading (location and dates, company context) exactly as in BASE CV: recruiters abroad don't know these companies.
- No vague scale claims like "thousands of users" / "milhares de usuários": use only the concrete figures from the facts.
- Use strong engineering verbs (Architected, Designed, Shipped, Eliminated, Led) instead of "Owned and managed" / "Responsible for".
- Languages: keep English with its CEFR level exactly as in BASE CV.
- The project "**Stack:**" line keeps its items separated by " · ".
- At most 2 A4 pages: do not make the CV longer than BASE CV; if you add something, cut something less relevant.`;

const PATTERNS: [RegExp, string][] = [
  [/\blaC\b/, "“laC” no lugar de “IaC”"],
  [/\bjunior developers?\b|\bdesenvolvedor(?:es)? j[úu]nior(?:es)?\b/i, "“junior developer(s)”: use “junior engineer(s)” / “engenheiro(s) júnior”"],
  [/\bSoftware Lead\b/, "Cargo “Software Lead”: use “Senior Software Engineer (Tech Lead)”"],
  [/\bprofessional working proficiency\b/i, "Inglês como “Professional Working Proficiency”: use o nível CEFR"],
  [/\bthousands[- ]of[- ]users\b|\bmilhares de usu[áa]rios\b/i, "Escala vaga (“thousands of users”): use o número concreto"],
  [/\bowned and managed\b|\bresponsible for\b|\bresponsável por\b/i, "Verbo fraco (“Owned and managed” / “Responsible for”): use um verbo de engenharia"],
];

export function findReviewIssues(generated: string, base: string): string[] {
  const issues: string[] = [];
  for (const [re, msg] of PATTERNS) if (re.test(generated)) issues.push(msg);

  for (const bullet of section(generated, /experi[eê]nc/i).filter((l) => /^\s*[-*] /.test(l))) {
    // Standalone numbers only: "v1", "OAuth2" or "EC2" are names, not metrics.
    if (/(?:^|[\s(])\d[\d.,]*(?:\+|%|x)?(?=[\s).,;:]|$)/.test(bullet.replace(/\*\*[^*]+\*\*/g, ""))) issues.push(`Métrica sem negrito no bullet: “${excerpt(bullet)}”`);
  }

  const outLines = new Set(generated.split("\n").map((l) => l.trim()));
  for (const line of base.split("\n").map((l) => l.trim())) {
    if (/^\*[^*].*\*$/.test(line) && !outLines.has(line)) issues.push(`Linha de contexto/data alterada ou removida: “${excerpt(line)}”`);
  }

  const english = section(generated, /^(languages|idiomas)$/i).find((l) => /english|ingl[êe]s/i.test(l));
  if (section(base, /^(languages|idiomas)$/i).some((l) => /CEFR/.test(l)) && !(english && /CEFR/.test(english))) {
    issues.push("Inglês sem o nível CEFR na seção de idiomas");
  }

  for (const line of generated.split("\n")) {
    const stack = line.match(/^\*\*Stack:\*\*\s*(.+)/)?.[1];
    if (stack && !/[·,|]/.test(stack) && stack.trim().split(/\s+/).length > 2) issues.push("Linha “Stack:” sem separadores entre as tecnologias");
  }

  return issues;
}

/** Same rule for the rendered PDF: the review asks for 1 to 2 pages. */
export function findLengthIssue(pdf: Buffer): string | null {
  const pages = (pdf.toString("latin1").match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length;
  return pages > 2 ? `O CV ficou com ${pages} páginas; o máximo é 2. Encurte o texto.` : null;
}

/** Lines of the "## " section whose title matches, up to the next "## ". */
function section(md: string, title: RegExp): string[] {
  const out: string[] = [];
  let inside = false;
  for (const line of md.split("\n")) {
    if (line.startsWith("## ")) inside = title.test(line.slice(3).trim());
    else if (inside) out.push(line);
  }
  return out;
}

const excerpt = (s: string) => {
  const t = s.replace(/^\s*[-*]\s+/, "").replace(/\*/g, "").trim();
  return t.length > 70 ? `${t.slice(0, 70)}…` : t;
};
