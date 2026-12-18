import { agentMethodologyV3 } from "@/lib/v3/agent-methodology";

export const dynamic = "force-static";

export function GET(): Response {
  return Response.json(agentMethodologyV3());
}
