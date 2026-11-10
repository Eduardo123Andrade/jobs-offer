import type { NextRequest } from "next/server";
import { getApplication } from "@/lib/applications";
import { notFound, parseId } from "@/lib/api";
import { streamCvJob } from "@/lib/cv/stream";
import { tailorCv } from "@/lib/cv/tailor";

/** Generates (or regenerates) the tailored CV with the AI CLI chosen by CV_AI_PROVIDER, streaming progress as NDJSON. */
export async function POST(_req: NextRequest, ctx: RouteContext<"/api/applications/[id]/tailored-cv">) {
  const id = parseId((await ctx.params).id);
  const application = id && (await getApplication(id));
  if (!application) return notFound();
  return streamCvJob(`cv #${application.id}`, (onProgress) => tailorCv(application, onProgress));
}
