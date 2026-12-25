"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import s from "./investigate.module.css";

// A form mounted again after a result is already interactive. Disabling
// it for one effect cycle would drop focus on Clear and start over.
const subscribe = () => () => {};
const onClient = () => true;
const onServer = () => false;

// Keep native links and disclosure panels readable if a client chunk never
// arrives. Only enable the controls once their handlers are attached.
export function BrowserControls({ base, label, children }: {
  base: string; label: string; children: ReactNode;
}) {
  const ready = useSyncExternalStore(subscribe, onClient, onServer);
  return <>
    {!ready && (
      <div className={s.notice}>
        <p>{label} require JavaScript. If the controls stay disabled, you can still{" "}
          <a href={base + "/directory/"}>browse saved visits</a>,{" "}
          <a href={base + "/investigate/mozilla/"}>read a reviewed investigation</a> or{" "}
          <a href={base + "/methodology/"}>check the methods</a>.
        </p>
      </div>
    )}
    <fieldset aria-label={label} className={s.browserControls} disabled={!ready}>{children}</fieldset>
  </>;
}
