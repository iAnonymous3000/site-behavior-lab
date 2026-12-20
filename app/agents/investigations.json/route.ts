import { agentIndex } from "@/lib/v3/cases/catalog";

export const dynamic = "force-static";

export function GET(): Response {
  return Response.json(agentIndex());
}
