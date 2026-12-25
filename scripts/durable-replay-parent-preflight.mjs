#!/usr/bin/env node

// Keep the historical entry point fail-closed. Local main and origin/main
// can both lag the server and cannot establish that a parent is still free.
console.error("Durable admission was retired in ac24536e. Replay capture requires a live admission route and a newly reviewed preflight.");
process.exitCode = 1;
