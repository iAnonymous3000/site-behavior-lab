"use client";

import { useEffect, useState } from "react";
import { resolveWholeScanDeadlineMsV3 } from "@/lib/v3/scan-deadlines";

export function ElapsedTime() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = performance.now();
    let timer = window.setTimeout(tick, 1000);
    // A callback can run just before the next second or well after it in
    // a background tab. Recalculate the next boundary from elapsed time.
    function tick() {
      const elapsed = performance.now() - start;
      setSeconds(Math.floor(elapsed / 1000));
      timer = window.setTimeout(tick, Math.ceil(1000 - elapsed % 1000));
    }
    return () => window.clearTimeout(timer);
  }, []);
  return <span role="timer" aria-live="off">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")} elapsed</span>;
}

export function VisitWait({ count }: { count: number }) {
  const minutes = Math.ceil(resolveWholeScanDeadlineMsV3(count - 1) / 60_000);
  return (
    <p>
      <strong>{count} {count === 1 ? "visit" : "visits"} planned</strong> ·{" "}
      <ElapsedTime />.
      {" "}Allow about {minutes} minutes for the scan. Queue and network time can add to the wait.
      Stopping ends the wait in this tab. The scanner may still finish and save a report.
    </p>
  );
}
