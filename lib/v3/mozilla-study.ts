/**
 * The public case study is a dated publication. Pin the reviewed source
 * bytes. Reject drift instead of rendering new observations beside old prose.
 * No caller controls a file path or can select a private recording.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256BytesHex } from "../sha256";
import { siteUrl } from "../site-url";
import { parseStrictJson } from "../strict-json";
import { parsePlan, PLAN_LIMIT, REPORT_LIMIT } from "./journey/plan";
import { readJourney } from "./journey/evidence";
import { journeyFindings } from "./journey/findings";

const sources = {
  controls: {
    file: "mozilla.json",
    title: "Choices and signals",
    pages: ["Homepage", "VPN page"],
    plan: "4a49e879aa86296f675a09c7874313286ca9de0585c3582f08e7b5dcbc78a986",
    observations: "0d4772b71526bd5f9f9b9d203a4019958d46ee13d52b7d115ca3e209872ba357"
  },
  notices: {
    file: "mozilla-notices.json",
    title: "Other pages",
    pages: ["About", "General privacy", "Website notice"],
    plan: "d704be6c1cd6453b9fb3c3949caa1fd628eb8bda25ceb67a952471e506357421",
    observations: "7fc9648f799d5bf9b1d4ad20bac9c50d8a3000a8e9895cf7bbcebada68ae39fd"
  },
  withdrawal: {
    file: "mozilla-withdrawal.json",
    title: "Cookies after a prior visit",
    pages: ["Homepage", "VPN page"],
    plan: "c4a7a511e79d58f3a00c5f4f7b32d1a7bcafe35e870f1ea4fd9c7a231acf0fa3",
    observations: "2af254a0b641db91472df767a4f254ccc51a28c4e30ab256bbceefc7dd615f48"
  }
};

export type StudyId = keyof typeof sources;
export const publishedStudies = Object.keys(sources) as StudyId[];

function asset(name: string, label: string, text: string, digest?: string) {
  const bytes = new TextEncoder().encode(text);
  const sha256 = sha256BytesHex(bytes);
  if (digest && sha256 !== digest) throw new Error("Published study digest mismatch");
  return { name, label, text, sha256, size: bytes.length };
}

export function studyAssets(id: StudyId) {
  if (!Object.hasOwn(sources,id)) throw new Error("Unknown study");
  const source = sources[id];
  const dir = join(process.cwd(),"docs","experiments");
  const plan = asset(id + "-plan.json", "Plan", readFileSync(join(dir,source.file),"utf8"),source.plan);
  const input = asset(id + ".json", "Observations", readFileSync(join(dir,"reference",source.file),"utf8"),source.observations);
  const recipe = parsePlan(parseStrictJson(plan.text,PLAN_LIMIT));
  const file = readJourney(parseStrictJson(input.text,REPORT_LIMIT),recipe);
  const result = journeyFindings(file);
  const findings = asset(id + "-findings.json", "Findings",
    JSON.stringify({sourceSha256:input.sha256,...result}) + "\n");
  return {id, title:source.title, pages:source.pages, file, result, files:[input, plan, findings]};
}

export function studyIndex() {
  return {
    schema: "sbl-study-index/1",
    url: siteUrl("/investigate/mozilla/"),
    scope: "Signed-out public Mozilla website pages in desktop Chromium. Simulated signals. Region reported by the pages.",
    unit: "Each profile is new. Document visits within a profile share state. A zero is limited to supported measurements.",
    experiments: publishedStudies.map(id=>{
      const {title,pages,file,result,files}=studyAssets(id);
      return {id,title,pages,startedAt:file.startedAt,chromium:file.chromium,planSha256:file.planSha256,
        visits:result.plannedVisits, profiles:result.profiles, withGaps:result.withGaps,
        files:files.map(f=>({kind:f.label,url:siteUrl("/investigate/mozilla/"+f.name),bytes:f.size,sha256:f.sha256}))};
    })
  };
}
