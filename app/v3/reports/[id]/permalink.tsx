"use client";

import { useMemo, type ComponentProps } from "react";
import { ReportViewV3 } from "@/app/_components/v3/ReportViewV3";
import { unpackPageReportV3, type PageReportV3 } from "@/lib/v3/report-page-props";

export function Permalink({ report, ...props }: Omit<ComponentProps<typeof ReportViewV3>, "report"> & {
  report: PageReportV3;
}) {
  const original = useMemo(() => unpackPageReportV3(report), [report]);
  return <ReportViewV3 {...props} report={original} />;
}
