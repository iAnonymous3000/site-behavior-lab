import { sha256BytesHex } from "../../sha256";
import { canonicalJsonV3 } from "../canonical-json";
import { check } from "../journey/shape";
import { verifyCase } from "./evidence";
import { FILE_BYTES, type Intent } from "./protocol";
import { ReceiptReader } from "./receipt";
import { studyShape, type Case, type Visit } from "./record";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

// Only the closed visit returned by record() enters this class. Parse
// our own canonical bytes here, never unchecked wire bytes. Keep the
// bytes once across the potentially long gaps between visits.
class PackedVisit {
  readonly bytes: Uint8Array;
  constructor(visit: Visit) {
    this.bytes = encoder.encode(canonicalJsonV3(visit));
  }
  read(): Visit {
    return JSON.parse(decoder.decode(this.bytes));
  }
}

const packedStudy = studyShape(value => {
  check(value instanceof PackedVisit);
  return value;
});

// All envelope keys are closed, non-index field names. Visits have
// already been canonicalized by the same serializer as portable files.
// Emit just the envelope around them, without joining a study-sized string.
function* parts(value: unknown): Generator<Uint8Array> {
  if (value instanceof PackedVisit) {
    yield value.bytes;
  } else if (Array.isArray(value)) {
    yield encoder.encode("[");
    for (const [index, item] of value.entries()) {
      if (index) yield encoder.encode(",");
      yield* parts(item);
    }
    yield encoder.encode("]");
  } else if (value && typeof value === "object") {
    yield encoder.encode("{");
    let comma = "";
    for (const key of Object.keys(value).sort()) {
      check(/^[a-zA-Z]/.test(key));
      yield encoder.encode(comma + JSON.stringify(key) + ":");
      yield* parts((value as Record<string, unknown>)[key]);
      comma = ",";
    }
    yield encoder.encode("}");
  } else {
    yield encoder.encode(canonicalJsonV3(value));
  }
}

export function issuerReader(intent: Intent) {
  return new ReceiptReader(intent, visit => new PackedVisit(visit), input => {
    const study = packedStudy(input);
    // Schedule and semantic checks may need a previous visit. Materialize
    // a discovery visit or a bounded profile only while it is being read.
    const view: Case = {
      ...study,
      discovery: study.discovery.map(({ path, visit }) => ({ path, get visit() { return visit.read(); } })),
      profiles: study.profiles.map(({ round, variant, visits }) => ({
        round, variant, get visits() { return visits.map(v => v.read()); }
      }))
    };
    const evidence = verifyCase(view);
    // The shared synchronous byte digest needs one contiguous view.
    // Size it before allocation. No joined text or full object graph.
    const chunks: Uint8Array[] = [];
    const overhead = '{"evidence":,"sha256":""}'.length + 64;
    let length = 0;
    for (const bytes of parts(study)) {
      length += bytes.length;
      check(length + overhead <= FILE_BYTES);
      chunks.push(bytes);
    }
    const joined = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      joined.set(chunk, offset);
      offset += chunk.length;
    }
    return { evidence, sha256: sha256BytesHex(joined) };
  });
}
