"use client";

import { useEffect, useState } from "react";

/** Keep the live region mounted. Do not read every keystroke back to the user. */
export function ResultStatusV3({ message }: { message: string }) {
  const [announcement, setAnnouncement] = useState(message);
  useEffect(() => {
    const timer = setTimeout(() => setAnnouncement(message), 240);
    return () => clearTimeout(timer);
  }, [message]);
  return <span className="visually-hidden" role="status" aria-atomic="true">{announcement}</span>;
}
