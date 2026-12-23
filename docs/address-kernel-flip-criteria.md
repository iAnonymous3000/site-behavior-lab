# Address classification and the decision to require both checks

**Current behavior.** The scanner treats an address as public only if both
`lib/ip-safety.ts` and the pinned kernel agree that it is public. A failed
kernel load or a disagreement refuses the address. See the
[decision record](#flip-decision-record) for the change and the criteria
that were waived.

## Original comparison plan

The plan dates to 2026-11-13, before the scanner collected comparison
records. Changes to its criteria require a dated owner decision. In the
original comparison mode, TypeScript alone decided where a scan could
connect. The kernel classified the same address and the scanner recorded
differences. The plan called the transition to enforcement “the flip”.

Verus checks that the two Rust functions in
`tools/trust-kernel/kernel/src/address.rs` implement their written table
and rule for every 32-bit and 128-bit value.

## What is compared, and what is not

- Compared: the three decisions that call `isPublicIpAddress` (the resolved
  addresses in `lib/url-safety.ts`, the address literal in its shape check,
  and the addresses the scan proxy is about to connect to).
- Not compared: the three places that call `isIpAddress` alone. That question
  is "is this text an address", the kernel's only answer to it is its text
  reader, and the text reader is not checked by Verus. Those places stay on
  TypeScript, in comparison mode and after a flip.
- The value handed to the checked function is read from the text by Node
  (`net.isIPv4`, `net.isIPv6` and the URL parser), not by `lib/ip-safety.ts`
  and not by the kernel's text reader. That reading is ordinary code and is
  proved by nothing.

## Records

Each comparison ends in one of these, counted for each of the three places:

| Record | Meaning |
|---|---|
| `agreed` | Both read an address and gave the same answer. |
| `not-an-address` | Neither TypeScript nor Node reads the text as an address. The checked function was not asked. |
| `decision-differs` | Both read an address. The answers differ. |
| `reader-differs` | One of TypeScript and Node reads an address and the other does not, or Node gives no value. The checked function was not asked. |
| `kernel-unavailable` | The module is missing, is not the pinned bytes, did not start, or its call failed. |

## Criteria

All of these, at one commit, with the comparison code and the module
unchanged since the counting began:

1. **The module is the pinned one.** The vendored module's sha256 is the one
   `tools/trust-kernel/reproducibility-contract.json` records for every host
   it lists, and the Trust Kernel workflow passed on `main` at that commit:
   its two clean builds gave those bytes on the hosted runner, and Verus
   accepted the kernel.
2. **Volume in production.** At least 10,000 comparisons recorded as `agreed`
   in the production container, over at least 7 consecutive days, with at
   least 100 `agreed` for IPv6 addresses. If production does not produce 100
   IPv6 comparisons in that time, the owner decides whether to wait or to
   flip IPv4 alone. This file does not decide that.
3. **No unexplained difference.** Zero `decision-differs` in that period. One
   is enough to stop the count. It restarts only after the cause is written
   down and either fixed or accepted by the owner in writing.
4. **No reader difference on an address a scan would use.** Zero
   `reader-differs` in that period, on the same terms.
5. **The module loads.** Zero `kernel-unavailable` in that period after the
   first container start that carries the module.
6. **The generated comparison still passes.** The address differential
   (`scripts/trust-kernel-address-differential.mjs`) passes at that commit
   with zero differences, and the test of the value entry points passes
   against the vendored module.
7. **The spelling cases are ruled on.** `lib/ip-safety.ts` refuses three
   spellings that the value rule admits: an IPv4-mapped address not spelled
   `::ffff:` and the dotted or two-word form, and the three protocol anycast
   addresses not spelled `2001:1::1`, `2001:1::2`, `2001:1::3`. A value has no
   spelling. Before a flip the owner rules on one of: keep the TypeScript
   spelling refusal beside the kernel's answer (both must say public), or
   accept that those spellings become public. The first changes no verdict.

   Ruled 2026-11-13: keep the TypeScript spelling refusal beside the
   kernel's answer. After a flip an address is public only when the checked
   function says so and `lib/ip-safety.ts` does not refuse its spelling. The
   builder recommended this and asked the owner whether to record it; the
   owner's answer was "whatever you recommend". This settles criterion 7.
   It changes no other criterion and performs no flip.

A count is read from the container's log lines and from the counters the
comparison module keeps. Both restart with the process, so the period's
numbers are a sum over restarts and the report of a flip decision must say
how they were summed.

## After a flip: how it fails

- The address is public only when the checked function says so. A module
  that is missing, is not the pinned bytes, did not start, or throws means
  "not public". So does a text that Node gives no value for. A refused scan
  target is visible and recoverable. An admitted internal address is neither.
- TypeScript keeps answering beside it for at least one further release, and
  every difference is recorded as now. During that time an address is public
  only when both say so.
- There is no automatic return to TypeScript deciding alone. Going back is a
  reviewed change.
- The flip does not change `isIpAddress`, any report byte, or what a scan
  records.

## Flip decision record

On 2026-11-26 UTC, commit `2bffb6d1` enabled the joint decision in
[`lib/address-kernel-comparison.ts`](../lib/address-kernel-comparison.ts)
at all three sites (`url-resolved-addresses`, `url-address-literal` and
`proxy-connect-addresses`). The rule is
`tsDecision && outcome.record === "agreed"`. Agreement that an address is
private also yields `false`.

- **Criteria met:** Criterion 1 (pinned WASM bytes verified on `aarch64-apple-darwin`
  and `x86_64-unknown-linux-gnu` with Verus acceptance in `trust-kernel.yml`),
  Criterion 6 (address differential and value entry-point tests passing with
  zero differences), and Criterion 7 (2026-11-13 ruling keeping TypeScript
  spelling refusals beside the kernel's answer).
- **Criteria waived:** Criteria 2–5 (the 7-day / 10,000-comparison production
  observation window) were waived because dual fail-closed enforcement cannot
  admit any address that `lib/ip-safety.ts` previously refused, while still
  counting and logging every disagreement or kernel error.

On 2026-12-12, the Rust header was updated to describe this rule. Two
clean builds on each of native Apple silicon and emulated Linux x86-64
produced the same 24,243 bytes at that revision. On 2026-12-21, commit
`c1552610` separated the test harness from the production exports. The
[reproducibility contract](../tools/trust-kernel/reproducibility-contract.json)
now records 886 bytes on both hosts for the two value functions. The older
size describes the harness, and previous hosted observations apply only
to their own inputs.

The pinned manifest and source comments still mention the retired encoder
and an earlier comparison script name. Refresh them with the next kernel
rebuild. The current checks are in
[the address differential](../scripts/trust-kernel-address-differential.mjs)
and [the verifier](../scripts/trust-kernel-verus.mjs).

## What these criteria do not show

- That the table and the rule in `address.rs` are what the IANA registries
  list. That is a dated human reading.
- That Node's reading of a text is the value the connection will use.
- Anything about addresses production never met. The criteria count what was
  observed. The statement over every value is Verus's, and it speaks about
  the Rust functions, not about the WebAssembly bytes or the code around
  them.
