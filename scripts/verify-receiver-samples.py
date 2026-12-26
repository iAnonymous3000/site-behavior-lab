"""Offline cross-check of two fixed loopback exercises. Python 3, standard library only."""
from collections import Counter, defaultdict
from hashlib import sha256
from pathlib import Path
import gzip
import json
import sys


SAMPLES = {
    "2026-12-25": "60ba38cf51e79408ed592ae30da7064c38a89531fc12578649a039e1b5eab649",
    "2026-12-26": "97a5921f8479812fa0e60f78db62f743ab546b06af42ee0c5da36a2cd7425f64",
}
ROUTES = {
    "google-ads-tag": ("tag", "page"),
    "ads-remarketing": ("conversion", "page"),
    "matomo-record": ("frame", "frame"),
    "plausible-event": ("page", "page"),
    "umami-event": ("worker", "service-worker"),
}
CHECKS = ("tag", "conversion", "pixel", "pageViews", "scrolls", "page", "frame", "worker")


def require(ok, what):
    if not ok:
        raise SystemExit("Receiver verification failed at " + what)


def responses(visit):
    counts = Counter()
    positions = set()
    for request in visit["observed"]["requests"]:
        if request["delivery"] != "response" or not 200 <= request["status"] < 300:
            continue
        require(request["position"] not in positions, "request identity")
        positions.add(request["position"])
        counts["pageViews"] += "page_view" in request["events"]
        counts["scrolls"] += "scroll" in request["events"]
    counts["pixel"] = sum(row["format"] == "meta-pixel" and row["position"] in positions
                          for row in visit["beacons"])
    for row in visit["detail"]["review"]["flows"]:
        if row["route"] in ROUTES:
            check, owner = ROUTES[row["route"]]
            require(200 <= row["status"] < 300, "flow status")
            require((row.get("via") or {}).get("owner", "page") == owner, "flow origin")
            counts[check] += 1
    return counts


def visits(scenario, file):
    # The driver visits discovery pages first, then profiles in recorded order.
    for item in file["discovery"]:
        visit = item["visit"]
        yield visit, not visit["observed"]["gaps"], None
    for profile in file["profiles"]:
        usable = True
        for visit in profile["visits"]:
            role = visit["observed"]["role"]
            usable = usable and not visit["observed"]["gaps"]
            page = role == "page" or (visit["document"] == "entry" and role in ("reopened", "opt-out-reopened"))
            # In the variable fixture, round three was triggered by earlier results.
            extra = scenario == "variable" and profile["round"] == 3
            group = (profile["variant"], visit["document"]) if page and not extra and profile["variant"] != "markers" else None
            yield visit, usable, group


def verify(date, data):
    require(sha256(data).hexdigest() == SAMPLES[date], "archive digest for " + date)
    sample = json.loads(gzip.decompress(data))
    expected = sample["totals"]
    require(sample["schema"] == "sbl-loopback-replay/1", "format")
    require(len(set(s["id"] for s in sample["scenarios"])) == len(sample["scenarios"]) == expected["scenarios"], "scenario roster")
    gaps, received, seen = [], Counter(), Counter()
    total = zeros = positive = headers = comparisons = 0
    for item in sample["scenarios"]:
        study, receiver = item["study"], item["receiver"]
        raw = json.dumps(study, ensure_ascii=False, separators=(",", ":")).encode()
        require(sha256(raw).hexdigest() == receiver["studySha256"], "study binding")
        file = study["evidence"]
        require(file["intent"]["version"] == expected["protocol"] and file["chromium"] == expected["chromium"], "version")
        require(file["startedAt"].startswith(date) and file["origin"] == "https://example.org", "fixture")
        sequence = list(visits(item["id"], file))
        require(len(sequence) == len(receiver["rows"]), "visit count")
        groups = defaultdict(lambda: [0, 0])
        for ordinal, ((visit, usable, group), row) in enumerate(zip(sequence, receiver["rows"]), 1):
            total += 1
            require(row["visit"] == ordinal and row["forbidden"] == 0, "visit order or forbidden traffic")
            actual = responses(visit)
            for key in CHECKS:
                received[key] += row[key]
                seen[key] += actual[key]
                if row[key] != actual[key]:
                    gaps.append(dict(scenario=item["id"], visit=ordinal, route=key, received=row[key],
                                     observed=actual[key], result="unknown" if visit["incompleteNetwork"] else "different"))
                elif row[key]:
                    positive += 1
                else:
                    zeros += 1
            if usable and row["home"]:
                document = next(r for r in visit["observed"]["requests"] if r["kind"] == "document")
                for signal in ("dnt", "gpc"):
                    require(document["wire"][signal] is bool(row[signal]), "document header")
                    headers += 1
            if group:
                pair = groups[group]
                # Count visits, not requests. Loading a tag alone does not count.
                if usable:
                    for i, counts in enumerate((row, actual)):
                        pair[i] += any(counts[key] for key in CHECKS if key != "tag")
        require(all(a == b for a, b in groups.values()), "visits with a selected event")
        comparisons += len(groups)
    require(gaps == expected["gaps"], "locations of missing events")
    require(seen == expected["observed"] and received == expected["received"], "request totals")
    for key, count in (("visits", total), ("routeChecks", total * len(CHECKS)), ("matchingZeros", zeros),
                       ("matchingNonzero", positive), ("headerChecks", headers), ("collectionComparisons", comparisons)):
        require(count == expected[key], key)
    print(date, total, "visits,", positive, "nonzero and", zeros, "zero matches,", headers, "headers,",
          comparisons, "groups,", seen["pageViews"], "of", received["pageViews"], "page views recorded")
    for gap in gaps:
        print(" ", gap["scenario"], "visit", gap["visit"], gap["route"], gap["result"])


if __name__ == "__main__":
    if len(sys.argv) > 2:
        raise SystemExit("Usage: python3 verify-receiver-samples.py [directory containing both archives]")
    root = Path(sys.argv[1]) if len(sys.argv) == 2 else Path(__file__).resolve().parents[1] / "public/verification"
    for day in SAMPLES:
        path = root / ("receiver-" + day + ".json.gz")
        with path.open("rb") as stream:
            verify(day, stream.read(65_536))
    print("Controlled samples only. This checks the saved counts, not the collector or field accuracy.")
