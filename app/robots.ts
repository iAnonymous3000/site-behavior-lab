import type { MetadataRoute } from "next";
import { buildRobotsPolicy } from "@/lib/robots-policy";
import { siteBaseUrl } from "@/lib/site-url";

export const dynamic = "force-static";

const STATIC_EXPORT = process.env.NEXT_PUBLIC_SITE_BEHAVIOR_LAB_STATIC_EXPORT === "1";

export default function robots(): MetadataRoute.Robots {
  // The static library publishes curated reports. On the Node origin both
  // /reports/ and /v3/reports/ carry noindex in metadata and X-Robots-Tag.
  // Let crawlers read those directives. API paths remain disallowed.
  return buildRobotsPolicy(STATIC_EXPORT, siteBaseUrl());
}
