import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadAddressKernel, type AddressKernel } from "./address-kernel";
import {
  ADDRESS_COMPARISON_LOGGED_PER_KIND,
  ADDRESS_COMPARISON_QUIET_MS,
  ADDRESS_COMPARISON_RECORDS,
  ADDRESS_COMPARISON_SUMMARY_EVERY,
  ADDRESS_DECISION_SITES,
  addressComparison,
  createAddressComparison,
  type AddressComparison
} from "./address-kernel-comparison";
import { isPublicIpAddress } from "./ip-safety";
import { assertPublicHttpUrl, assertPublicHttpUrlShape } from "./url-safety";

// Live fail-closed enforcement: an address is public ONLY when BOTH the pinned
// Verus-checked WASM kernel and lib/ip-safety.ts agree it is public. Any
// disagreement, reader failure, or kernel unavailability fails closed (false)
// and is counted/logged without ever leaking the address text.

const SAMPLE = [
  "8.8.8.8", "10.0.0.1", "192.168.1.1", "1.1.1.1", "127.0.0.1", "[2606:4700:4700::1111]", "fc00::1", "::1",
  "2001:db8::1", "::ffff:8.8.8.8", "::ffff:10.0.0.1", "2001:1::1", "example.com", "0177.0.0.1", "8.8.8.8."
];

const LINE =
  /^Address kernel comparison: (decision-differs|reader-differs|kernel-unavailable) at (url-resolved-addresses|url-address-literal|proxy-connect-addresses) \((ipv4|ipv6|none); TypeScript says (not )?public(, the kernel says (not )?public)?\)\. Refused fail-closed\.( Further records of this kind here are counted, not logged\.)?$/;

const TOTALS =
  /^Address kernel comparison totals: process ([0-9a-f]{16}), (\d+) comparisons: agreed (\d+) \(ipv4 (\d+), ipv6 (\d+), none (\d+)\), not-an-address (\d+) \(ipv4 (\d+), ipv6 (\d+), none (\d+)\), decision-differs (\d+) \(ipv4 (\d+), ipv6 (\d+), none (\d+)\), reader-differs (\d+) \(ipv4 (\d+), ipv6 (\d+), none (\d+)\), kernel-unavailable (\d+) \(ipv4 (\d+), ipv6 (\d+), none (\d+)\)\.$/;

function collect() {
  const lines: string[] = [];
  return { lines, log: (line: string) => void lines.push(line) };
}

/** A timer the test fires by hand. Only the newest armed timer is live, as with the real one. */
function handTimer() {
  const state = { armed: 0, cancelled: 0, unrefs: 0, delays: [] as number[], live: undefined as (() => void) | undefined };
  const setTimer = (callback: () => void, ms: number) => {
    state.armed += 1;
    state.delays.push(ms);
    state.live = callback;
    let unrefd = false;
    return {
      unref: () => {
        if (!unrefd) state.unrefs += 1;
        unrefd = true;
      },
      cancel: () => {
        state.cancelled += 1;
        if (state.live === callback) state.live = undefined;
      }
    };
  };
  const fire = (): boolean => {
    const callback = state.live;
    state.live = undefined;
    callback?.();
    return callback !== undefined;
  };
  return { state, setTimer, fire };
}

/** The totals a line states, checked against the comparison's own counts, kind by kind and family by family. */
function assertTotalsLine(line: string, comparison: AddressComparison): void {
  const match = TOTALS.exec(line);
  assert.ok(match, line);
  assert.equal(match[1], comparison.processId);
  const counts = comparison.counts();
  let total = 0;
  ADDRESS_COMPARISON_RECORDS.forEach((record, index) => {
    const of = (family: "ipv4" | "ipv6" | "none"): number =>
      ADDRESS_DECISION_SITES.reduce((value, site) => value + counts[site][record][family], 0);
    const [all, ipv4, ipv6, none] = match.slice(3 + index * 4, 7 + index * 4).map(Number);
    assert.deepEqual([ipv4, ipv6, none], [of("ipv4"), of("ipv6"), of("none")], record);
    assert.equal(all, ipv4 + ipv6 + none, record);
    total += all;
  });
  assert.equal(Number(match[2]), total);
}

const opposite = (kernel: AddressKernel): AddressKernel => ({
  isPublicIpv4: (value) => !kernel.isPublicIpv4(value),
  isPublicIpv6: (high, low) => !kernel.isPublicIpv6(high, low)
});

test("with the vendored kernel every sampled address agrees, and nothing is logged", () => {
  const { lines, log } = collect();
  const comparison = createAddressComparison({ log });
  for (const address of SAMPLE) {
    assert.equal(comparison.isPublicIpAddressCompared(address, "proxy-connect-addresses"), isPublicIpAddress(address), address);
  }
  const counts = comparison.counts()["proxy-connect-addresses"];
  assert.deepEqual(counts.agreed, { ipv4: 6, ipv6: 7, none: 0 });
  assert.deepEqual(counts["not-an-address"], { ipv4: 0, ipv6: 0, none: 2 });
  assert.deepEqual(lines, []);
  assert.deepEqual(comparison.counts()["url-address-literal"].agreed, { ipv4: 0, ipv6: 0, none: 0 });
});

test("a kernel that disagrees fails closed (never admits when either side refuses), and records without the address", async () => {
  const { loadAddressKernel } = await import("./address-kernel");
  const { lines, log } = collect();
  const comparison = createAddressComparison({ loadKernel: () => opposite(loadAddressKernel()), log });
  for (const address of SAMPLE) {
    // Since the flipped kernel always disagrees with TS, fail-closed MUST refuse every address.
    assert.equal(comparison.isPublicIpAddressCompared(address, "url-resolved-addresses"), false, address);
  }
  const counts = comparison.counts()["url-resolved-addresses"];
  assert.deepEqual(counts["decision-differs"], { ipv4: 6, ipv6: 7, none: 0 });
  assert.deepEqual(counts.agreed, { ipv4: 0, ipv6: 0, none: 0 });
  assert.equal(lines.length, ADDRESS_COMPARISON_LOGGED_PER_KIND);
  assert.equal(
    lines[0],
    "Address kernel comparison: decision-differs at url-resolved-addresses (ipv4; TypeScript says public, the kernel says not public). Refused fail-closed."
  );
  for (const line of lines) {
    assert.match(line, LINE);
    // No address, in any spelling: a line has no digit beside none, and no
    // text of a sampled address.
    assert.doesNotMatch(line.replace(/ipv[46]/g, ""), /\d/);
    for (const address of SAMPLE) assert.equal(line.includes(address), false);
  }
  assert.match(lines[ADDRESS_COMPARISON_LOGGED_PER_KIND - 1], /counted, not logged\.$/);
});

test("the reference refuses a spelling the value rule admits, and live enforcement keeps the refusal", () => {
  const { lines, log } = collect();
  const comparison = createAddressComparison({ log });
  assert.equal(comparison.isPublicIpAddressCompared("0:0:0:0:0:ffff:8.8.8.8", "url-address-literal"), false);
  assert.deepEqual(comparison.counts()["url-address-literal"]["decision-differs"], { ipv4: 0, ipv6: 1, none: 0 });
  assert.deepEqual(lines, [
    "Address kernel comparison: decision-differs at url-address-literal (ipv6; TypeScript says not public, the kernel says public). Refused fail-closed."
  ]);
});

test("load errors and traps retry after bounded backoff, still checking both classifiers", () => {
  let now = 0;
  let loads = 0;
  const comparison = createAddressComparison({
    log: () => {},
    now: () => now,
    loadKernel() {
      loads++;
      if (loads === 1) throw Error("transient");
      if (loads === 2) return { isPublicIpv4() { throw Error("trap"); }, isPublicIpv6: () => false };
      return loadAddressKernel();
    }
  });
  const probe = () => comparison.isPublicIpAddressCompared("1.1.1.1", "url-address-literal");
  assert.equal(comparison.available(), false);
  now = 999;
  assert.equal(probe(), false);
  assert.equal(loads, 1);
  now++;
  assert.equal(probe(), false);
  assert.equal(comparison.available(), false);
  now = 2_999;
  assert.equal(probe(), false);
  assert.equal(loads, 2);
  now++;
  assert.equal(probe(), true);
  assert.equal(comparison.isPublicIpAddressCompared("127.0.0.1", "url-address-literal"), false);
  assert.equal(loads, 3);
});

test("an offline verifier is a scanner outage for literals and lookups", async (t) => {
  t.mock.method(addressComparison, "available", () => false);
  t.mock.method(addressComparison, "isPublicIpAddressCompared", () => false);
  for (const host of ["1.1.1.1", "domain.example"]) {
    await assert.rejects(assertPublicHttpUrl(new URL("https://" + host), {
      lookup: async () => [{ address: "1.1.1.1", family: 4 }]
    }), { status: 503 });
  }
  assert.throws(() => assertPublicHttpUrlShape(new URL("https://localhost")), { status: 400 });
});

test("a kernel that cannot load, or throws, fails closed without per-address retries", () => {
  for (const failure of ["load", "call"] as const) {
    const { lines, log } = collect();
    let loads = 0;
    const comparison = createAddressComparison({
      log,
      loadKernel: () => {
        loads += 1;
        if (failure === "load") throw new Error("absent");
        return {
          isPublicIpv4: () => {
            throw new Error("trap");
          },
          isPublicIpv6: () => {
            throw new Error("trap");
          }
        };
      }
    });
    for (const address of SAMPLE) {
      assert.equal(comparison.isPublicIpAddressCompared(address, "proxy-connect-addresses"), false, address);
    }
    assert.equal(loads, 1, failure);
    assert.deepEqual(comparison.counts()["proxy-connect-addresses"]["kernel-unavailable"], { ipv4: 6, ipv6: 7, none: 0 }, failure);
    assert.equal(lines.length, ADDRESS_COMPARISON_LOGGED_PER_KIND);
    for (const line of lines) assert.match(line, LINE);
    assert.match(lines[0], /^Address kernel comparison: kernel-unavailable at proxy-connect-addresses \(ipv4; TypeScript says public\)\./);
  }
});

test("a text the two readers do not agree is an address fails closed, and the kernel is not asked", () => {
  let asked = 0;
  const kernel: AddressKernel = { isPublicIpv4: () => (asked += 1) > 0, isPublicIpv6: () => (asked += 1) > 0 };
  const cases: [string, () => ReturnType<typeof import("./address-kernel").readAddressValue>, string][] = [
    ["8.8.8.8", () => null, "none"],
    ["8.8.8.8", () => { throw new Error("reader"); }, "none"],
    ["example.com", () => ({ family: 4, value: 0x08080808 }), "ipv4"]
  ];
  for (const [address, readValue, family] of cases) {
    const { lines, log } = collect();
    const comparison = createAddressComparison({ loadKernel: () => kernel, readValue, log });
    assert.equal(comparison.isPublicIpAddressCompared(address, "url-resolved-addresses"), false);
    const counts = comparison.counts()["url-resolved-addresses"]["reader-differs"];
    assert.equal(counts[family as "none" | "ipv4"], 1);
    assert.equal(lines.length, 1);
    assert.match(lines[0], LINE);
  }
  assert.equal(asked, 0);
});

test("a log that throws changes no decision", () => {
  const comparison = createAddressComparison({
    log: () => {
      throw new Error("log");
    }
  });
  assert.equal(comparison.isPublicIpAddressCompared("8.8.8.8", "url-address-literal"), true);
  assert.equal(comparison.isPublicIpAddressCompared("10.0.0.1", "url-address-literal"), false);
  assert.equal(comparison.isPublicIpAddressCompared("0:0:0:0:0:ffff:8.8.8.8", "url-address-literal"), false);
});

test("the totals are logged once for each thousand comparisons, with the process id", () => {
  const { lines, log } = collect();
  const comparison = createAddressComparison({ log, setTimer: handTimer().setTimer });
  for (let index = 0; index < ADDRESS_COMPARISON_SUMMARY_EVERY; index += 1) {
    comparison.isPublicIpAddressCompared(index % 4 === 0 ? "2606:4700::1" : "8.8.8.8", "proxy-connect-addresses");
  }
  assert.deepEqual(lines, [
    `Address kernel comparison totals: process ${comparison.processId}, 1000 comparisons: agreed 1000 (ipv4 750, ipv6 250, none 0), not-an-address 0 (ipv4 0, ipv6 0, none 0), decision-differs 0 (ipv4 0, ipv6 0, none 0), reader-differs 0 (ipv4 0, ipv6 0, none 0), kernel-unavailable 0 (ipv4 0, ipv6 0, none 0).`
  ]);
  assertTotalsLine(lines[0], comparison);
});

test("when the comparisons go quiet the totals are logged once, and not again until there is a new comparison", () => {
  const { lines, log } = collect();
  const timer = handTimer();
  const comparison = createAddressComparison({ log, setTimer: timer.setTimer });
  for (const address of SAMPLE) comparison.isPublicIpAddressCompared(address, "proxy-connect-addresses");
  comparison.isPublicIpAddressCompared("0:0:0:0:0:ffff:8.8.8.8", "url-address-literal");
  const before = lines.length;

  // One timer at a time: each comparison cancels the one before and arms
  // another, for the named interval, and every one is told not to hold the
  // process open.
  assert.equal(timer.state.armed, SAMPLE.length + 1);
  assert.equal(timer.state.cancelled, SAMPLE.length);
  assert.equal(timer.state.unrefs, timer.state.armed);
  assert.deepEqual([...new Set(timer.state.delays)], [ADDRESS_COMPARISON_QUIET_MS]);

  assert.equal(timer.fire(), true);
  assert.equal(lines.length, before + 1);
  assertTotalsLine(lines[lines.length - 1], comparison);
  assert.match(lines[lines.length - 1], / 16 comparisons: agreed 13 \(ipv4 6, ipv6 7, none 0\), not-an-address 2 \(ipv4 0, ipv6 0, none 2\), decision-differs 1 \(ipv4 0, ipv6 1, none 0\),/);
  // No address in it: without the id and the counts the line has no digit
  // beside the family names, and it holds no sampled text.
  const bare = lines[lines.length - 1].replace(comparison.processId, "").replace(/ \d+(?=[ ,)])/g, "").replace(/ipv[46]/g, "");
  assert.doesNotMatch(bare, /\d/);
  for (const address of [...SAMPLE, "0:0:0:0:0:ffff:8.8.8.8"]) assert.equal(lines[lines.length - 1].includes(address), false);

  // Nothing is armed after it fired, so nothing more is written.
  assert.equal(timer.fire(), false);
  assert.equal(lines.length, before + 1);

  // A new comparison arms it again, and the next line is the newer totals.
  comparison.isPublicIpAddressCompared("8.8.8.8", "url-resolved-addresses");
  assert.equal(timer.fire(), true);
  assert.equal(lines.length, before + 2);
  assertTotalsLine(lines[lines.length - 1], comparison);
  assert.match(lines[lines.length - 1], / 17 comparisons: agreed 14 /);
});

test("a quiet timer that fires with the totals already logged writes nothing", () => {
  const { lines, log } = collect();
  const timer = handTimer();
  const comparison = createAddressComparison({ log, setTimer: timer.setTimer });
  for (let index = 0; index < ADDRESS_COMPARISON_SUMMARY_EVERY; index += 1) {
    comparison.isPublicIpAddressCompared("8.8.8.8", "proxy-connect-addresses");
  }
  assert.equal(lines.length, 1);
  assert.equal(timer.fire(), true);
  assert.equal(lines.length, 1);
});

test("each comparison has its own random id", () => {
  const ids = new Set(Array.from({ length: 50 }, () => createAddressComparison({ setTimer: handTimer().setTimer }).processId));
  assert.equal(ids.size, 50);
  for (const id of ids) assert.match(id, /^[0-9a-f]{16}$/);
});

test("a log that throws inside the quiet timer, and a timer that cannot be armed, reach nobody", () => {
  const timer = handTimer();
  let logged = 0;
  const comparison = createAddressComparison({
    setTimer: timer.setTimer,
    log: () => {
      logged += 1;
      throw new Error("log");
    }
  });
  assert.equal(comparison.isPublicIpAddressCompared("8.8.8.8", "url-address-literal"), true);
  assert.doesNotThrow(() => timer.fire());
  assert.equal(logged, 1);
  assert.equal(timer.fire(), false);

  // A totals line whose log failed is not tried again for the same totals:
  // the thousandth comparison fails to log, and the quiet timer after it
  // has nothing new to say.
  for (let index = 1; index < ADDRESS_COMPARISON_SUMMARY_EVERY; index += 1) {
    comparison.isPublicIpAddressCompared("8.8.8.8", "url-address-literal");
  }
  assert.equal(logged, 2);
  assert.doesNotThrow(() => timer.fire());
  assert.equal(logged, 2);

  for (const broken of [
    () => {
      throw new Error("no timers");
    },
    () => ({
      unref: () => {
        throw new Error("no unref");
      },
      cancel: () => {
        throw new Error("no cancel");
      }
    })
  ]) {
    const { lines, log } = collect();
    const unarmed = createAddressComparison({ setTimer: broken, log });
    assert.equal(unarmed.isPublicIpAddressCompared("8.8.8.8", "url-address-literal"), true);
    assert.equal(unarmed.isPublicIpAddressCompared("10.0.0.1", "url-address-literal"), false);
    assert.equal(unarmed.counts()["url-address-literal"].agreed.ipv4, 2);
    // The record line of a difference is still written: a timer that cannot
    // be armed costs the quiet totals line and nothing else.
    assert.equal(unarmed.isPublicIpAddressCompared("0:0:0:0:0:ffff:8.8.8.8", "url-address-literal"), false);
    assert.equal(lines.length, 1);
    assert.match(lines[0], LINE);
  }
});

test("the real timer is unref'd: a process that only compared an address ends at once", async () => {
  const { spawnSync } = await import("node:child_process");
  const script = `const { isPublicIpAddressCompared } = require(${JSON.stringify(path.join(__dirname, "address-kernel-comparison.js"))}); const t = Date.now(); isPublicIpAddressCompared("8.8.8.8", "url-address-literal"); process.on("exit", () => console.log(Date.now() - t));`;
  const child = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 30_000, killSignal: "SIGKILL" });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.signal, null);
  assert.ok(Number(child.stdout.trim()) < ADDRESS_COMPARISON_QUIET_MS / 2, child.stdout);
});

test("the three decisions go through the comparison, and the image carries the module", () => {
  const source = (file: string): string => readFileSync(path.join(process.cwd(), file), "utf8");
  const urlSafety = source("lib/url-safety.ts");
  const proxy = source("lib/public-scan-proxy.ts");
  // Neither file asks the reference directly, so no decision is uncounted.
  assert.doesNotMatch(urlSafety, /\bisPublicIpAddress\b/);
  assert.doesNotMatch(proxy, /\bisPublicIpAddress\b/);
  assert.equal(urlSafety.match(/isPublicIpAddressCompared\(address, "url-resolved-addresses"\)/g)?.length, 1);
  assert.equal(urlSafety.match(/isPublicIpAddressCompared\(hostname, "url-address-literal"\)/g)?.length, 1);
  assert.equal(proxy.match(/isPublicIpAddressCompared\(address, "proxy-connect-addresses"\)/g)?.length, 1);
  assert.match(source("Dockerfile"), /^COPY --from=build \/app\/lib\/trust-kernel-wasm \.\/lib\/trust-kernel-wasm$/m);

  // And the process's own comparison is the one a real decision reaches.
  const before = addressComparison.counts()["url-address-literal"].agreed.ipv4;
  assert.throws(() => assertPublicHttpUrlShape(new URL("http://10.0.0.1/")), /Local and private network targets are blocked/);
  assertPublicHttpUrlShape(new URL("http://8.8.8.8/"));
  assert.equal(addressComparison.counts()["url-address-literal"].agreed.ipv4, before + 2);
});
