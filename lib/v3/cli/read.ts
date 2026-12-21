import { createHash } from "node:crypto";
import { open, lstat } from "node:fs/promises";
import { parseStrictJson } from "../../strict-json";
import { check } from "../journey/shape";

export async function read(file: string, max: number) {
  check(file && !file.startsWith("-"));
  const meta = await lstat(file);
  check(meta.isFile() && meta.size > 0 && meta.size <= max);
  const fd = await open(file,"r");
  try {
    const current = await fd.stat();
    check(current.isFile() && current.ino === meta.ino && current.dev === meta.dev && current.size === meta.size);
    const bytes = Buffer.alloc(current.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await fd.read(bytes,offset,bytes.length-offset,null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    check(offset === meta.size);
    const data = bytes.subarray(0,offset);
    const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
    const input = parseStrictJson(raw.replace(/^\ufeff/, ""), max) as { schema?: unknown; report?: unknown };
    return { input, raw, size: offset, sourceSha256: createHash("sha256").update(data).digest("hex") };
  } finally { await fd.close(); }
}
