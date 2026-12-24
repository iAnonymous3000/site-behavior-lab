"use client";

import { useEffect, useRef } from "react";
import { AlertTriangle, FlaskConical } from "lucide-react";
import { staticAssetPath } from "./client-runtime";

export default function ErrorPage() {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return (
    <main className="app-shell route-state-shell da">
      <section className="side-card route-state-card" role="alert" aria-labelledby="route-error-title">
        <div className="brand-mark" aria-hidden="true">
          <FlaskConical size={22} />
        </div>
        <AlertTriangle size={32} aria-hidden="true" />
        <p className="eyebrow">Site Behavior Lab</p>
        <h1 id="route-error-title" tabIndex={-1} ref={heading}>This page could not be shown.</h1>
        <p>If a visit finished, its report may have been saved. Retry reloads this page and can clear unsaved work.</p>
        <div className="route-state-actions">
          <button className="primary-button" type="button" onClick={() => window.location.reload()}>Retry</button>
          <a className="secondary-button" href={staticAssetPath("/")}>Scanner home</a>
          <a className="ghost-button" href={staticAssetPath("/directory/")}>Browse reports</a>
        </div>
      </section>
    </main>
  );
}
