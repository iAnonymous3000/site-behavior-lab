------------------------- MODULE TurnstileProbeCache -------------------------
(***************************************************************************)
(* The public-ingress preflight's Turnstile probe cache, in each of the    *)
(* forms it has had:                                                       *)
(*                                                                         *)
(*   "pending"  cachedTurnstileConfigurationProbe in                       *)
(*              cloudflare/container-worker.ts at 3b093595 (974626e0^):     *)
(*              the pending promise is cached for a minute.                *)
(*   "capped"   createTurnstileProbeCache in lib/turnstile-probe-cache.ts  *)
(*              at fb617874 (844eddf9^): settled answers only, and at most *)
(*              MaxInFlight probes, the rest read the last answer or       *)
(*              "unavailable".                                             *)
(*   "late"     844eddf9, before startup order and expiring reservations. *)
(*   "current"  order probes by start, expire abandoned reservations.       *)
(*   "uncapped" a seeded fault: "current" without its cap.                 *)
(*                                                                         *)
(* One isolate, one secret. Each request runs get() once. JavaScript runs  *)
(* get() from its start to the await of the probe as one step, and from   *)
(* the probe's settlement to its return as one step, so each is one action *)
(* here. Time is whole ticks; the code's constants are scaled, keeping the *)
(* comparisons the code makes (age < hold, age <= hold + deadline).        *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
  Version,        \* "pending", "capped", "late", "current" or "uncapped"
  Requests,       \* request ids; each is also the id of the probe it starts
  MaxTime,        \* the last tick explored
  SettledTTL,     \* TURNSTILE_PROBE_SETTLED_TTL_MS (and the old 60 s window)
  UnavailableTTL, \* TURNSTILE_PROBE_UNAVAILABLE_TTL_MS
  Deadline,       \* TURNSTILE_CONFIGURATION_PROBE_TIMEOUT_MS
  MaxInFlight,    \* TURNSTILE_PROBE_MAX_IN_FLIGHT
  CancelRunsFinally \* TRUE: a cancelled request's finally still runs

Results == {"verified", "misconfigured", "unavailable"}
None == "none"
NoSettled == [owner |-> 0, has |-> FALSE, at |-> 0, hold |-> 0, result |-> None]
NoPending == [has |-> FALSE, expiresAt |-> 0, owner |-> None]
Hold(res) == IF res = "unavailable" THEN UnavailableTTL ELSE SettledTTL

VARIABLES
  now,       \* the clock (Date.now)
  pc,        \* each request: "idle", "probing", "waiting", "done", "cancelled"
  probe,     \* each request's probe: status "none", "running", "settled", "dead"
  inFlight,  \* the code's inFlight counter ("capped", "current")
  settled,   \* the code's settled slot; has = FALSE when empty ("capped", "current")
  pending,   \* the old cache: [expiresAt, owner]; has = FALSE when empty ("pending")
  awaits,    \* the probe a "waiting" request awaits ("pending")
  answer,    \* what each finished request's get() returned
  source,    \* "own" probe, "cache" read, or "cap" refusal
  age,       \* for a cache read: now minus the answer's settle time
  returned   \* every result some probe actually returned

vars == <<now, pc, probe, inFlight, settled, pending, awaits, answer, source, age, returned>>

Init ==
  /\ now = 0
  /\ pc = [r \in Requests |-> "idle"]
  /\ probe = [r \in Requests |-> [status |-> "none", started |-> 0, settledAt |-> 0, result |-> None, overCap |-> FALSE]]
  /\ inFlight = 0
  /\ settled = NoSettled
  /\ pending = NoPending
  /\ awaits = [r \in Requests |-> None]
  /\ answer = [r \in Requests |-> None]
  /\ source = [r \in Requests |-> None]
  /\ age = [r \in Requests |-> 0]
  /\ returned = {}

Finish(r, res, src, a) ==
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ answer' = [answer EXCEPT ![r] = res]
  /\ source' = [source EXCEPT ![r] = src]
  /\ age' = [age EXCEPT ![r] = a]

\* A settled answer a request may read instead of probing ("current").
Fresh == settled.has /\ now - settled.at < settled.hold
Usable == settled.has /\ now - settled.at <= settled.hold + Deadline

StartProbe(r) ==
  /\ pc' = [pc EXCEPT ![r] = "probing"]
  /\ probe' = [probe EXCEPT ![r] = [status |-> "running", started |-> now, settledAt |-> 0, result |-> None,
                                     overCap |-> Version # "pending" /\ inFlight >= MaxInFlight /\ Usable]]

(* get(), from its start to the await of the probe. *)
Arrive(r) ==
  /\ pc[r] = "idle"
  \* Identities are interchangeable. Number callers by arrival order.
  /\ \A q \in Requests : q < r => pc[q] # "idle"
  /\ CASE Version \in {"current", "late"} ->
          \/ /\ Fresh
             /\ Finish(r, settled.result, "cache", now - settled.at)
             /\ UNCHANGED <<probe, inFlight, settled, pending, awaits, returned>>
          \/ /\ ~Fresh /\ Usable /\ inFlight >= MaxInFlight
             /\ Finish(r, settled.result, "cache", now - settled.at)
             /\ UNCHANGED <<probe, inFlight, settled, pending, awaits, returned>>
          \/ /\ ~Fresh /\ ~(Usable /\ inFlight >= MaxInFlight)
             /\ StartProbe(r)
             /\ inFlight' = inFlight + 1
             /\ UNCHANGED <<settled, pending, awaits, answer, source, age, returned>>
       [] Version = "uncapped" ->
          \/ /\ Fresh
             /\ Finish(r, settled.result, "cache", now - settled.at)
             /\ UNCHANGED <<probe, inFlight, settled, pending, awaits, returned>>
          \/ /\ ~Fresh
             /\ StartProbe(r)
             /\ inFlight' = inFlight + 1
             /\ UNCHANGED <<settled, pending, awaits, answer, source, age, returned>>
       [] Version = "capped" ->
          \/ /\ Fresh
             /\ Finish(r, settled.result, "cache", now - settled.at)
             /\ UNCHANGED <<probe, inFlight, settled, pending, awaits, returned>>
          \/ /\ ~Fresh /\ inFlight >= MaxInFlight
             /\ IF settled.has
                  THEN Finish(r, settled.result, "cache", now - settled.at)
                  ELSE Finish(r, "unavailable", "cap", 0)
             /\ UNCHANGED <<probe, inFlight, settled, pending, awaits, returned>>
          \/ /\ ~Fresh /\ inFlight < MaxInFlight
             /\ StartProbe(r)
             /\ inFlight' = inFlight + 1
             /\ UNCHANGED <<settled, pending, awaits, answer, source, age, returned>>
       [] Version = "pending" ->
          \/ /\ pending.has /\ pending.expiresAt > now
             /\ LET p == probe[pending.owner] IN
                  IF p.status = "settled"
                    THEN /\ Finish(r, p.result, "cache", now - p.settledAt)
                         /\ UNCHANGED awaits
                    ELSE /\ pc' = [pc EXCEPT ![r] = "waiting"]
                         /\ awaits' = [awaits EXCEPT ![r] = pending.owner]
                         /\ UNCHANGED <<answer, source, age>>
             /\ UNCHANGED <<probe, inFlight, settled, pending, returned>>
          \/ /\ ~(pending.has /\ pending.expiresAt > now)
             /\ StartProbe(r)
             /\ pending' = [has |-> TRUE, expiresAt |-> now + SettledTTL, owner |-> r]
             /\ UNCHANGED <<inFlight, settled, awaits, answer, source, age, returned>>
  /\ UNCHANGED now

(* The probe settles, inside its deadline, and get() runs to its return. *)
Settle(r, res) ==
  /\ pc[r] = "probing"
  /\ probe[r].status = "running"
  /\ probe' = [probe EXCEPT ![r] = [@ EXCEPT !.status = "settled", !.settledAt = now, !.result = res]]
  /\ returned' = returned \cup {res}
  /\ IF Version = "pending"
       THEN LET waiters == {w \in Requests : pc[w] = "waiting" /\ awaits[w] = r} IN
            /\ pc' = [w \in Requests |-> IF w = r \/ w \in waiters THEN "done" ELSE pc[w]]
            /\ answer' = [w \in Requests |-> IF w = r \/ w \in waiters THEN res ELSE answer[w]]
            /\ source' = [w \in Requests |-> IF w = r THEN "own" ELSE IF w \in waiters THEN "cache" ELSE source[w]]
            /\ UNCHANGED <<age, inFlight, settled>>
       ELSE /\ Finish(r, res, "own", 0)
            /\ inFlight' = inFlight - 1
            /\ settled' = IF Version \in {"current", "uncapped"} /\ r < settled.owner
                          THEN settled
                          ELSE [owner |-> r, has |-> TRUE, at |-> now, hold |-> Hold(res), result |-> res]
  /\ UNCHANGED <<now, pending, awaits>>

(* The client goes away. The request's I/O goes with it: its probe never   *)
(* settles. Whether its finally still runs is CancelRunsFinally.           *)
Cancel(r) ==
  /\ pc[r] \in {"probing", "waiting"}
  /\ pc' = [pc EXCEPT ![r] = "cancelled"]
  /\ IF pc[r] = "probing"
       THEN /\ probe' = [probe EXCEPT ![r].status = "dead"]
            /\ inFlight' = IF Version # "pending" /\ CancelRunsFinally THEN inFlight - 1 ELSE inFlight
       ELSE UNCHANGED <<probe, inFlight>>
  /\ UNCHANGED <<now, settled, pending, awaits, answer, source, age, returned>>

(* catch maps a rejected probe to the same short-lived result. *)
Reject(r) == Settle(r, "unavailable")

(* Time passes; a running probe settles by its deadline. Current code
   expires abandoned reservations before the next decision. *)
Abandoned == {r \in Requests : probe[r].status = "dead" /\ now - probe[r].started <= Deadline}
Expiring == {r \in Abandoned : now - probe[r].started = Deadline}
Tick ==
  /\ now < MaxTime
  /\ \A r \in Requests : probe[r].status = "running" => now + 1 - probe[r].started <= Deadline
  /\ now' = now + 1
  /\ inFlight' = IF Version \in {"current", "uncapped"} /\ ~CancelRunsFinally
                 THEN inFlight - Cardinality(Expiring) ELSE inFlight
  /\ UNCHANGED <<pc, probe, settled, pending, awaits, answer, source, age, returned>>

Next ==
  \/ Tick
  \/ \E r \in Requests : Arrive(r) \/ Cancel(r) \/ Reject(r)
  \/ \E r \in Requests, res \in Results : Settle(r, res)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Properties. Each says what a caller of get() may rely on.               *)

(* A request that is still live never awaits a probe that a cancelled    *)
(* request owned: another client's disconnect cannot hang or fail it.     *)
OwnIO == \A r \in Requests : pc[r] = "waiting" => probe[awaits[r]].status # "dead"

(* No answer is invented: every answer is one some probe returned.        *)
NoInventedAnswer == \A r \in Requests : pc[r] = "done" => answer[r] \in returned

(* An answer read from the cache settled no longer ago than its own hold  *)
(* time plus one probe deadline.                                          *)
BoundedAge == \A r \in Requests :
  (pc[r] = "done" /\ source[r] = "cache") => age[r] <= Hold(answer[r]) + Deadline

(* An older probe completing late cannot replace a newer settled probe. *)
Latest == Version = "pending" \/
  (\A r \in Requests : probe[r].status = "settled" => settled.owner >= r)

(* A lost finally can reserve capacity only through the probe deadline. *)
CounterTrue == Version = "pending" \/
  inFlight = Cardinality({r \in Requests : probe[r].status = "running"})
             + (IF CancelRunsFinally THEN 0 ELSE Cardinality(Abandoned))

(* The cost bound: a probe starts while MaxInFlight are already counted   *)
(* only when no answer is there to read within the age bound.             *)
CapStep == \A r \in Requests : ~probe[r].overCap

TypeOK ==
  /\ now \in 0..MaxTime
  /\ pc \in [Requests -> {"idle", "probing", "waiting", "done", "cancelled"}]
  /\ inFlight \in 0..Cardinality(Requests)
  /\ returned \subseteq Results
=============================================================================
