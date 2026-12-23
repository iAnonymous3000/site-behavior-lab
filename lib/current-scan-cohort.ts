import path from "node:path";
import { readBoundedUtf8File } from "./bounded-utf8-file";
import { isCorpusStats, type CorpusStats } from "./corpus-stats";
import { CORPUS_STATS_JSON_MAX_BYTES } from "./report-resource-limits";
import { parseStrictJson } from "./strict-json";

/** Report pages rank against the matching committed cohort only. */
export async function loadCommittedCorpusStats(): Promise<CorpusStats | null> {
  try {
    const { contents } = await readBoundedUtf8File(path.resolve("public/corpus-stats.json"), CORPUS_STATS_JSON_MAX_BYTES);
    const parsed = parseStrictJson(contents, CORPUS_STATS_JSON_MAX_BYTES);
    return isCorpusStats(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
