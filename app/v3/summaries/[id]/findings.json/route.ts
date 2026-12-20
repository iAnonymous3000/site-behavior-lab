import { readAgentReport, readPublishedManifest } from "@/lib/v3/agent-reports";

export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return readPublishedManifest().reports.map(({ reportId }) => ({ id: reportId }));
}

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const summary = readAgentReport(id);
  if (!summary) return new Response(null, { status: 404 });
  return new Response(summary.findings, { headers: { "Content-Type": "application/json; charset=utf-8" } });
}
