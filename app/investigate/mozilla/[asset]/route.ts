import { publishedStudies, studyAssets, studyIndex } from "@/lib/v3/mozilla-study";

export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return [{asset:"index.json"},...publishedStudies.flatMap(id => studyAssets(id).files.map(({ name }) => ({ asset: name })))];
}

export async function GET(_request: Request, context: { params: Promise<{ asset: string }> }) {
  const { asset } = await context.params;
  if (asset === "index.json") return Response.json(studyIndex());
  for (const id of publishedStudies) {
    const selected = studyAssets(id).files.find(f => f.name === asset);
    if (selected) return new Response(selected.text, {
      headers: { "Content-Type": "application/json; charset=utf-8" }
    });
  }
  return new Response(null, { status: 404 });
}
