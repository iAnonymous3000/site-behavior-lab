/** Keep the static library indexable and the scanner execution origin dark. */
export function buildRobotsPolicy(staticExport: boolean, baseUrl: string) {
  if (staticExport) {
    return {
      rules: { userAgent: "*", allow: "/" },
      sitemap: `${baseUrl}/sitemap.xml`
    };
  }

  // Both generations of share links must let a crawler read their page-level
  // noindex. The longer allow rules win over the ordinary-route disallow.
  return {
    rules: {
      userAgent: "*",
      allow: ["/reports/", "/v3/reports/"],
      disallow: "/"
    }
  };
}
