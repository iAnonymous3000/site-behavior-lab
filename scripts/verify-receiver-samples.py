"""Offline cross-check of fixed loopback exercises. Python 3, standard library only."""
from collections import Counter, defaultdict
from hashlib import sha256
from pathlib import Path
import gzip
import json
import sys


SAMPLES = {
    "2026-12-25": (7, "60ba38cf51e79408ed592ae30da7064c38a89531fc12578649a039e1b5eab649"),
    "2026-12-26": (8, "97a5921f8479812fa0e60f78db62f743ab546b06af42ee0c5da36a2cd7425f64"),
    "2026-12-26-v9": (9, "3b9773f928f1c7751d7a2628fc52798e7748710401aaa31d69db6d3f074704f5"),
    "2026-12-26-v9-extensions": (9, "fecaf6bcf6321e77e2d328e72ed9804cd9a5cd35cfe567c087860445cc75a64b"),
    "2026-12-27-v11": (11, "a7725c7e51265cd419148a7c97160209e267541f88f325f80e9be285c1c779e3"),
    "2026-12-27-v11-extensions": (11, "cc2ae8e979eb2991bd1795a44a690329d18f46abf5c40ab957ae1e07c06822ad"),
}
CORE = {"banner", "complianz", "contexts", "continued", "cookieyes", "denied", "events-only",
        "notice", "quiet", "repeat", "standard", "unconfirmed", "variable"}
EXTENSIONS = {"frame-banner", "shadow-banner", "partial-fields", "directory"}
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
    for key, fmt in (("clarity", "clarity-collect"), ("zaraz", "cloudflare-zaraz")):
        counts[key] = sum(b["format"] == fmt and b["position"] in positions for b in visit["beacons"])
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


def verify(identity, data):
    version, digest = SAMPLES[identity]
    require(sha256(data).hexdigest() == digest, "archive digest for " + identity)
    return recount(identity, version, json.loads(gzip.decompress(data)))


def recount(identity, version, sample):
    date = identity[:10]
    roster = EXTENSIONS if identity.endswith("-extensions") else CORE
    expected = sample["totals"]
    require(sample["schema"] == "sbl-loopback-replay/1", "format")
    require(expected["protocol"] == "sbl-online/" + str(version), "protocol")
    require({s["id"] for s in sample["scenarios"]} == roster and
            len(roster) == len(sample["scenarios"]) == expected["scenarios"], "scenario roster")
    gaps, received, seen = [], Counter(), Counter()
    total = zeros = positive = headers = comparisons = 0
    for item in sample["scenarios"]:
        study, receiver = item["study"], item["receiver"]
        raw = json.dumps(study, ensure_ascii=False, separators=(",", ":")).encode()
        require(sha256(raw).hexdigest() == receiver["studySha256"], "study binding")
        file = study["evidence"]
        body = json.dumps(file, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
        require(sha256(body).hexdigest() == study["sha256"], "evidence binding")
        checks = CHECKS + (("clarity", "zaraz") if item["id"] == "partial-fields" else ())
        require(file["intent"]["version"] == expected["protocol"] and file["chromium"] == expected["chromium"], "version")
        require(file["startedAt"].startswith(date) and file["origin"] == "https://example.org", "fixture")
        sequence = list(visits(item["id"], file))
        require(len(sequence) == len(receiver["rows"]), "visit count")
        groups = defaultdict(lambda: [0, 0])
        for ordinal, ((visit, usable, group), row) in enumerate(zip(sequence, receiver["rows"]), 1):
            total += 1
            require(row["visit"] == ordinal and row["forbidden"] == 0, "visit order or forbidden traffic")
            actual = responses(visit)
            for key in checks:
                require(type(row[key]) is int and row[key] >= 0, "receiver count")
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
                        pair[i] += any(counts[key] for key in checks if key != "tag")
        require(all(a == b for a, b in groups.values()), "visits with a selected event")
        comparisons += len(groups)
    require(gaps == expected["gaps"], "locations of missing events")
    require(seen == expected["observed"] and received == expected["received"], "request totals")
    for key, count in (("visits", total), ("routeChecks", positive + zeros + len(gaps)), ("matchingZeros", zeros),
                       ("matchingNonzero", positive), ("headerChecks", headers), ("collectionComparisons", comparisons)):
        require(count == expected[key], key)
    print(identity, expected["protocol"], total, "visits,", positive, "nonzero and", zeros, "zero matches,", headers, "headers,",
          comparisons, "groups,", seen["pageViews"], "of", received["pageViews"], "page views recorded")
    for gap in gaps:
        print(" ", gap["scenario"], "visit", gap["visit"], gap["route"], gap["result"])
    return expected


def recount_notice(item, raw, version=10):
    """Check the two synthetic policy counterexamples, without any Lab reader."""
    require(sha256(raw).hexdigest() == item["sha256"], "policy study bytes")
    study = json.loads(raw)
    source = study["evidence"]
    require(source["intent"]["version"] == "sbl-online/" + str(version) and
            source["origin"] == "https://example.org" and "receipt" not in study, "local policy identity")
    blocks = [" ".join(part.split()) for part in item["notice"].split("\n\n") if part.strip()]
    notice = source["discovery"][1]["visit"]["notice"]
    require(notice["identified"] and not notice["truncated"] and
            notice["sha256"] == sha256("\n".join(blocks).encode()).hexdigest(), "notice digest")
    require("We never send page titles to Google Analytics." in blocks and
            "The _ga cookie expires within 12 days." in blocks, "policy statements")
    qualified = item["id"] == "qualified"
    require(("a fictional service" in blocks[-1]) == qualified, "policy qualification")
    passages = notice["statements"]
    if qualified:
        context = dict(block=len(blocks), sha256=sha256(blocks[-1].encode()).hexdigest())
        held = notice.get("withheld", [])
        require(not passages and notice.get("scope") == dict(context, reason="example") and
                all(h["reason"] == "example" and h["context"] == context for h in held), "policy scope")
        passages = [h["statement"] for h in held]
    else:
        require(not notice.get("scope") and not notice.get("withheld"), "direct scope")
    require(len(passages) == 4 and sorted(p["quote"] for p in passages) == sorted(blocks[1:5]), "policy quotes")
    rows = list(visits(item["id"], source))
    expected = 10 if qualified else 12
    require(len(rows) == len(item["receiver"]) == expected, "policy visits")
    extra = [p["variant"] for p in source["profiles"] if p["round"] == 3]
    require(extra == ([] if qualified else ["default", "dnt"]), "policy follow-up")
    totals = Counter()
    for number, ((visit, usable, _), row) in enumerate(zip(rows, item["receiver"]), 1):
        observed = visit["observed"]
        doc, = (request for request in observed["requests"] if request["kind"] == "document")
        require(usable and not visit["incompleteNetwork"], "policy visit coverage")
        counts = responses(visit)
        titles = sum(r["owner"] == "page" and r["kind"] == "ga4" and
                     r["destination"] == "google-analytics.com" and r["delivery"] == "response" and
                     r["status"] == 204 and "page-title" in r["fields"] for r in observed["requests"])
        home = int(visit["document"] == "entry")
        require(row == dict(visit=number, home=home, gpc=int(doc["wire"]["gpc"]), dnt=int(doc["wire"]["dnt"]),
                            tag=counts["tag"], pageViews=counts["pageViews"], titles=titles), "policy receiver")
        require(titles == counts["tag"] == counts["pageViews"] == home, "policy route")
        if home:
            require(observed["after"]["ttl"]["ga"] > 12 * 86400 + 1, "remaining lifetime")
        totals.update(row)
    require(totals["home"] == expected - 1 and totals["dnt"] == (3 if qualified else 4) and
            totals["gpc"] == 3, "policy controls")
    return totals


def recount_parameters(item, raw):
    """Join five fixed synthetic inputs by visit. The server counts a 503,
    while the browser must leave that response unconfirmed in this table."""
    require(sha256(raw).hexdigest() == item["sha256"], "parameter study bytes")
    require(b"fixture-secret" not in raw and b"some_key" not in raw and b"accountId" not in raw, "raw value")
    study = json.loads(raw)
    source = study["evidence"]
    require(source["intent"]["version"] == "sbl-online/11" and source["origin"] == "https://example.org"
            and "receipt" not in study, "local parameter identity")
    sequence = list(visits("parameters", source))
    require(len(sequence) == len(item["receiver"]) == 9, "parameter visits")
    totals = Counter()
    for number, ((visit, usable, _), row) in enumerate(zip(sequence, item["receiver"]), 1):
        require(usable and not visit["incompleteNetwork"], "parameter coverage")
        table = visit["detail"]["review"]["parameters"]
        require(table["omitted"] == 0 and len(table["rows"]) == 5, "parameter table")
        # The first visit is discovery. It did not yet know which page
        # to compare. A parameter key alone never proves a value.
        address = ["web-address"] if number == 1 else ["page-match", "web-address"]
        expected = {
            "address": ("example.net", "GET", "query", address, 204, False),
            "identifier": ("example.org", "POST", "body", ["page-view", "event-key", "identifier-key"], 204, False),
            "unconfirmed": ("example.org", "GET", "query", ["page-view", "event-key"], None, False),
            "opaque": ("example.org", "POST", "body", [], 204, True),
            "title": ("example.org", "GET", "path", ["title-key"], 204, False)
        }
        positions = set()
        for r in table["rows"]:
            require(r["position"] not in positions and r["owner"] == "page", "parameter identity")
            positions.add(r["position"])
        counts = {k: sum(r == dict(site=site, method=verb, sources=[location], hints=hints, status=status,
                                   partial=partial, owner="page", position=r["position"]) for r in table["rows"])
                  for k, (site, verb, location, hints, status, partial) in expected.items()}
        counts["sent204"] = sum(r["status"] == 204 for r in table["rows"])
        # The collector cannot distinguish an error response from no
        # successful response here. Only the fixture knows the status.
        require(row["visit"] == number and row["inputs"] == dict(counts, sent503=1)
                and all(counts[k] == 1 for k in expected) and counts["sent204"] == 4, "parameter controls")
        totals.update(row["inputs"])
    return totals


def verify_notices(root, expected, version=10):
    index = "policy-examples-v10.json" if version == 10 else "review-controls-v11.json"
    with (root / index).open("rb") as stream:
        data = stream.read(65537)
    require(len(data) <= 65536 and sha256(data).hexdigest() == expected, "policy index digest")
    manifest = json.loads(data)
    names = ["direct", "qualified"]
    schema = "sbl-policy-examples/1" if version == 10 else "sbl-review-controls/1"
    require(manifest["format"] == schema and manifest["protocol"] == "sbl-online/" + str(version) and
            [entry["id"] for entry in manifest["examples"]] == names, "policy index")
    for name, item in zip(names, manifest["examples"]):
        file = "policy-" + name + "-v" + str(version) + ".json"
        require(item["file"] == file, "policy filename")
        with (root / file).open("rb") as stream:
            counts = recount_notice(item, stream.read(131073), version)
        print(name, len(item["receiver"]), "visits,", counts["titles"], "title parameters and lifetimes over 12 days,",
              counts["dnt"], "DNT headers including the header-only control")
    require(manifest["examples"][0]["receiver"][:10] == manifest["examples"][1]["receiver"], "common visits")
    print("Counts match on the ten shared visits. The fictional service excludes the extra default and DNT pair.")
    if version == 11:
        control = manifest["parameters"]
        require(control["file"] == "parameter-shapes-v11.json", "parameter filename")
        with (root / control["file"]).open("rb") as stream:
            totals = recount_parameters(control, stream.read(131073))
        print("Parameter controls over nine visits:", totals["sent204"], "successful responses and",
              totals["sent503"], "503 responses without a success claim.", totals["opaque"], "partial bodies.")


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] in ("--policy", "--review"):
        verify_notices(Path(sys.argv[3]), sys.argv[2], 11 if sys.argv[1] == "--review" else 10)
        sys.exit(0)
    if len(sys.argv) > 2:
        raise SystemExit("Usage: python3 verify-receiver-samples.py [archive directory] or (--policy | --review) INDEX_SHA256 DIRECTORY")
    root = Path(sys.argv[1]) if len(sys.argv) == 2 else Path(__file__).resolve().parents[1] / "public/verification"
    runs = {}
    for key in SAMPLES:
        path = root / ("receiver-" + key + ".json.gz")
        with path.open("rb") as stream:
            runs[key] = verify(key, stream.read(65_537))
    old, new = runs["2026-12-26"], runs["2026-12-26-v9"]
    require(old["fixtureSha256"] != new["fixtureSha256"] and
            old["evaluatorSha256"] == new["evaluatorSha256"] and
            new["fixtureSha256"] == runs["2026-12-26-v9-extensions"]["fixtureSha256"], "source comparison")
    latest = runs["2026-12-27-v11"]
    require(latest["fixtureSha256"] != new["fixtureSha256"] and
            latest["fixtureSha256"] == runs["2026-12-27-v11-extensions"]["fixtureSha256"] and
            latest["evaluatorSha256"] == new["evaluatorSha256"], "protocol 11 source comparison")
    print("Protocols 8, 9 and 11 used different fixture sources and the same core evaluator.")
    print("Controlled samples only. This checks the saved counts, not the collector or field accuracy.")
