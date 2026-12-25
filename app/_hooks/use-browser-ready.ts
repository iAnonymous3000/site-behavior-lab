"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};
const onClient = () => true;
const onServer = () => false;

// The server and the first hydration render have no working handlers yet.
// A later client-only mount is already interactive. Waiting another effect
// cycle there can lose focus when returning from a result to the form.
export function useBrowserReady(): boolean {
  return useSyncExternalStore(subscribe, onClient, onServer);
}
