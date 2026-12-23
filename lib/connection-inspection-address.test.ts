import assert from "node:assert/strict";
import { test } from "node:test";
import {
  INSPECTED_ADDRESS_MAX_CHARS,
  isPublishedAddressShape
} from "./connection-inspection-address";
import allowlists from "./redaction-allowlists.json";
test("the grammar takes published addresses and refuses everything redaction never writes", () => {
  for (const accepted of [
    "https://pixel.example.net/{seg}",
    "http://cdn.example.net/",
    "https://{label}.{label}.example.com/{n}/api/{seg}",
    "https://www.googletagmanager.com/{seg}",
    "https://xn--bcher-kva.example/{seg}",
    "https://cdn.example.net/{seg}/{seg}/{seg}/{seg}/{seg}/{seg}"
  ]) {
    assert.equal(isPublishedAddressShape(accepted), true, accepted);
  }
  for (const refused of [
    "https://pixel.example.net/{seg}?id=",
    "https://pixel.example.net/{seg}#x",
    "https://pixel.example.net:443/{seg}",
    "https://alice:secret@pixel.example.net/{seg}",
    "https://Pixel.example.net/{seg}",
    "https://pixel.example.net/{seg}/",
    "https://pixel.example.net",
    "https://pixel.example.net/p.gif",
    "https://pixel.example.net/%7Bseg%7D",
    "https://localhost/{seg}",
    "https://203.0.113.9/{seg}",
    "https://[2001:db8::1]/{seg}",
    "javascript://pixel.example.net/{seg}",
    "https://pixel.example.net/{seg}/{seg}/{seg}/{seg}/{seg}/{seg}/{seg}",
    `https://${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(63)}.example.net/{seg}`,
    " https://pixel.example.net/{seg}",
    "https://pixel.example.net/{seg}\n"
  ]) {
    assert.equal(isPublishedAddressShape(refused), false, JSON.stringify(refused));
  }
  assert.equal(isPublishedAddressShape(`https://cdn.example.net/${"a".repeat(INSPECTED_ADDRESS_MAX_CHARS)}`), false);
});

test("every reviewed literal fits the grammar's label and segment classes", () => {
  // A literal the grammar could not read would make every row naming it
  // offer no link, with nothing else failing.
  for (const label of allowlists.subdomainLabels.literals) {
    assert.equal(isPublishedAddressShape(`https://${label}.example.net/{seg}`), true, label);
  }
  for (const literal of allowlists.routeLiterals.literals) {
    assert.equal(isPublishedAddressShape(`https://cdn.example.net/${literal}`), true, literal);
  }
});
