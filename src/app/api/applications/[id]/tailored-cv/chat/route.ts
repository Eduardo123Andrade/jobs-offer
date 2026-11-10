import type { NextRequest } from "next/server";
import { getApplication } from "@/lib/applications";
import { notFound, parseId, validationError } from "@/lib/api";
import { streamCvJob } from "@/lib/cv/stream";
import { editTailoredCv } from "@/lib/cv/chat";
import { cvChatInput } from "@/lib/validation";

/** Handles a chat message (CV edits, "Sobre mim" notes) on the tailored CV, streaming progress as NDJSON. */
export async function POST(req: NextRequest, ctx: RouteContext<"/api/applications/[id]/tailored-cv/chat">) {
  const id = parseId((await ctx.params).id);
  const application = id && (await getApplication(id));
  if (!application) return notFound();
  const parsed = cvChatInput.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return validationError(parsed.error);
  return streamCvJob(`cv chat #${application.id}`, (onProgress) => editTailoredCv(application, parsed.data.message, onProgress));
}
