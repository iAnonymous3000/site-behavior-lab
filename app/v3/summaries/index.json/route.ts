import { buildAgentIndex } from "@/lib/v3/agent-reports";

export const dynamic = "force-static";

export function GET() {
  return Response.json(buildAgentIndex());
}
