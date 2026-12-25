import assert from "node:assert/strict";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { Duplex } from "node:stream";
import { test } from "node:test";
import { addressComparison } from "./address-kernel-comparison";
import { makeSyntheticArmV3 } from "./v3-test-fixtures";
import { applyProxyCoverageV3 } from "./v3/scanner";
import { visitLimits } from "./v3/online/run";
import {
  MAX_PUBLIC_SCAN_PROXY_TRANSACTION_LIMIT,
  MAX_RECORDED_PROXY_BLOCKS,
  MAX_PUBLIC_SCAN_PROXY_RESPONSE_BYTE_LIMIT,
  MAX_PUBLIC_SCAN_PROXY_UNIQUE_TARGET_LIMIT,
  MAX_PUBLIC_SCAN_PROXY_UPLOAD_BYTE_LIMIT,
  PUBLIC_SCAN_PROXY_DNS_LOOKUP_TIMEOUT_MS,
  PUBLIC_SCAN_PROXY_RESPONSE_BYTE_BUDGET_NAME,
  isValidPublicScanProxyUpstreamStatusLine,
  LOCAL_UPSTREAM_ERROR_CODES,
  startPublicScanProxy
} from "./public-scan-proxy";

// Compute byte allowances from the literal wire messages independently
// of the proxy's accounting. Fixture responses suppress automatic Date.
const okHeaders = Buffer.byteLength("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n");
const postHeaders = (path: string, port: number, n: number) => Buffer.byteLength(
  `POST ${path} HTTP/1.1\r\nHost: public.test:${port}\r\nContent-Length: ${n}\r\nConnection: close\r\n\r\n`
);

test("response bytes have a distinct identity from the request-count ceiling", () => {
  assert.equal(PUBLIC_SCAN_PROXY_RESPONSE_BYTE_BUDGET_NAME, "response-bytes");
  assert.notEqual(PUBLIC_SCAN_PROXY_RESPONSE_BYTE_BUDGET_NAME, "request-capture");
});

test("public scan proxy refuses private DNS results before opening the upstream socket", async (t) => {
  let privateServerHits = 0;
  const privateServer = http.createServer((_request, response) => {
    privateServerHits += 1;
    response.end("private metadata");
  });
  await listen(privateServer);

  const privatePort = (privateServer.address() as AddressInfo).port;
  const proxy = await startPublicScanProxy({
    allowNonStandardPortsForTests: true,
    resolveHost: async () => [{ address: "127.0.0.1", family: 4 }]
  });

  t.after(async () => {
    await proxy.close();
    await closeServer(privateServer);
  });

  await assert.rejects(() => proxyGet(proxy.server, `http://rebind.test:${privatePort}/latest`));

  assert.equal(privateServerHits, 0);
  assert.deepEqual(proxy.blockedTargets, [
    {
      target: `http://rebind.test:${privatePort}/`,
      reason: "non-public-address"
    }
  ]);
});

test("a client that leaves during CONNECT lookup or dialing cannot strand an upstream", { timeout: 5000 }, async t => {
  for (const duringDns of [false, true]) {
    const started = Promise.withResolvers<void>();
    const resolved = Promise.withResolvers<void>();
    const dials: net.Socket[] = [];
    const proxy = await startPublicScanProxy({
      resolveHost: async () => {
        if (duringDns) {
          started.resolve();
          await resolved.promise;
        }
        return [{ address: "1.1.1.1", family: 4 }];
      },
      connectUpstreamForTests: () => {
        const socket = new net.Socket();
        dials.push(socket);
        started.resolve();
        return socket;
      }
    });
    t.after(() => proxy.close());
    const url = new URL(proxy.server);
    const browser = net.connect(Number(url.port), url.hostname);
    browser.on("error", () => {});
    t.after(() => { browser.destroy(); });
    browser.write("CONNECT fixture.test:443 HTTP/1.1\r\nHost: fixture.test:443\r\n\r\n");
    await started.promise;
    browser.end();
    await new Promise(resolve => setTimeout(resolve, 40));
    resolved.resolve();
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(dials.length, duringDns ? 0 : 1);
    assert.ok(dials.every(socket => socket.destroyed), "pre-connect FIN releases every open dial");
  }
});

test("a plain HTTP request cannot dial without space for its header block", async t => {
  let dials = 0;
  const proxy = await startPublicScanProxy({
    uploadByteLimitBytes: 8,
    resolveHost: async () => [{ address: "1.1.1.1", family: 4 }],
    connectUpstreamForTests: () => {
      dials++;
      const socket = new net.Socket();
      setImmediate(() => socket.destroy(new Error("not connected")));
      return socket;
    }
  });
  t.after(() => proxy.close());
  await rawProxyGet(proxy.server, "http://fixture.test/resource").catch(() => {});
  assert.equal(dials, 0);
  assert.equal(proxy.getDiagnostics().uploadByteBudget.captureLoss?.count, 1);
});

test("a proxy failure belongs only to its interval, even past the examples cap", async t => {
  const proxy = await startPublicScanProxy({
    resolveHost: async () => [{ address: "127.0.0.1", family: 4 }],
    transactionLimit: MAX_RECORDED_PROXY_BLOCKS + 1
  });
  t.after(() => proxy.close());
  const before = proxy.getDiagnostics();
  for (let i = 0; i <= MAX_RECORDED_PROXY_BLOCKS; i++) {
    const check = visitLimits(proxy);
    await rawProxyGet(proxy.server, "http://fixture.test/resource").catch(() => {});
    assert.equal(check(), "restricted");
    assert.equal(visitLimits(proxy)(), null);
  }
  assert.deepEqual(before.blockedTargetCounts, {});
  assert.equal(proxy.blockedTargets.length, MAX_RECORDED_PROXY_BLOCKS);
  assert.equal(proxy.getDiagnostics().blockedTargetCounts?.["non-public-address"], MAX_RECORDED_PROXY_BLOCKS + 1);
  await rawProxyGet(proxy.server, "http://fixture.test/resource").catch(() => {});
  assert.equal(visitLimits(proxy)(), "exhausted");
});

test("the production dial receives the verified address, never the hostname, on both proxy paths", async (t) => {
  // Every other proxy test replaces defaultConnectUpstream through
  // connectUpstreamForTests, so none of them can see what production hands to
  // net.connect. This one keeps the production function and observes its
  // socket options one layer down: the pin must dial the address that passed
  // the public check. Dialing the hostname would let a resolver that answered
  // a public address at verification and a private one at connect time reach
  // loopback or link-local from the container.
  const upstream = responseServer(() => "pinned");
  await listen(upstream);
  const port = portOf(upstream);
  const dialed: net.TcpNetConnectOpts[] = [];
  let resolveCalls = 0;
  const proxy = await startPublicScanProxy({
    allowNonStandardPortsForTests: true,
    resolveHost: async () => {
      resolveCalls += 1;
      return [{ address: "93.184.216.34", family: 4 }];
    },
    dialUpstreamForTests: (options) => {
      dialed.push({ ...options });
      // The verified address is not on this machine; land the socket on the
      // loopback fixture so the transaction completes without the network.
      return net.connect({ host: "127.0.0.1", port: options.port });
    }
  });
  t.after(async () => {
    await proxy.close();
    await closeServer(upstream);
  });

  assert.equal(await proxyGet(proxy.server, `http://pinned.test:${port}/resource`), "pinned");
  assert.deepEqual(dialed, [{ host: "93.184.216.34", port, family: 4 }]);
  assert.equal(resolveCalls, 1);

  const tunnel = await openTunnel(proxy.server, `pinned.test:${port}`);
  tunnel.destroy();
  assert.deepEqual(dialed[1], { host: "93.184.216.34", port, family: 4 }, "CONNECT dials the same pin");

  // A public IP literal is its own pin: no resolver call, and the literal is
  // what gets dialed. (The CONNECT above resolved once more: an https: pin is
  // cached apart from the http: one.)
  const resolveCallsBeforeLiteral = resolveCalls;
  assert.equal(await proxyGet(proxy.server, `http://93.184.216.34:${port}/literal`), "pinned");
  assert.equal(resolveCalls, resolveCallsBeforeLiteral, "an IP literal is never resolved");
  assert.deepEqual(dialed[2], { host: "93.184.216.34", port, family: 4 });
  assert.equal(dialed.length, 3);
  assert.deepEqual(proxy.blockedTargets, []);
});

test("the pin is the address literal the guard read, never the string it was handed", async (t) => {
  // net.connect resolves any host that is not an address literal, and that
  // second answer is checked by nobody. The guard reads an address through a
  // trailing dot, brackets and letter case, so the string it was handed can
  // pass the public check and still not be a literal: "8.8.8.8." is one.
  // What reaches the dial must be the literal itself, with its own family.
  const upstream = responseServer(() => "pinned");
  await listen(upstream);
  const port = portOf(upstream);
  const dialed: net.TcpNetConnectOpts[] = [];
  let resolveCalls = 0;
  let answer = [{ address: "93.184.216.34", family: 4 }];
  const proxy = await startPublicScanProxy({
    allowNonStandardPortsForTests: true,
    resolveHost: async () => {
      resolveCalls += 1;
      return answer;
    },
    dialUpstreamForTests: (options) => {
      dialed.push({ ...options });
      return net.connect({ host: "127.0.0.1", port: options.port });
    }
  });
  t.after(async () => {
    await proxy.close();
    await closeServer(upstream);
  });

  // A public literal spelled with two trailing dots stays a name through the
  // URL parser, and the guard strips one dot and reads the rest as 8.8.8.8.
  assert.equal(new URL("http://8.8.8.8../").hostname, "8.8.8.8..");
  assert.equal(await proxyGet(proxy.server, `http://8.8.8.8..:${port}/literal`), "pinned");
  const tunnel = await openTunnel(proxy.server, `8.8.8.8..:${port}`);
  tunnel.destroy();
  assert.deepEqual(dialed, [
    { host: "8.8.8.8", port, family: 4 },
    { host: "8.8.8.8", port, family: 4 }
  ]);
  assert.equal(resolveCalls, 0, "a literal is never resolved");

  // A resolver answer the guard reads as public is pinned as its literal
  // too, and the family is the literal's, whatever the resolver said.
  const spellings: Array<[{ address: string; family: number }, { host: string; family: number }]> = [
    [{ address: "93.184.216.34.", family: 4 }, { host: "93.184.216.34", family: 4 }],
    [{ address: "[2606:4700:4700::1111]", family: 6 }, { host: "2606:4700:4700::1111", family: 6 }],
    [{ address: "2606:4700:4700::AAAA.", family: 4 }, { host: "2606:4700:4700::aaaa", family: 6 }]
  ];
  for (const [index, [resolved, expected]] of spellings.entries()) {
    answer = [resolved];
    dialed.length = 0;
    assert.equal(await proxyGet(proxy.server, `http://answer-${index}.test:${port}/resolved`), "pinned");
    assert.deepEqual(dialed, [{ host: expected.host, port, family: expected.family }], resolved.address);
    assert.notEqual(net.isIP(String(dialed[0].host)), 0, `${resolved.address} is dialed as a literal`);
  }
  assert.deepEqual(proxy.blockedTargets, []);
});

test("a resolver answer that is no address literal is refused by the guard, and nothing is dialed by name", async (t) => {
  // "2606:4700:1.2.3.4::" (a dotted quad followed by a compression) is no
  // address: Node does not read it as one. The guard once did, and the pin's
  // backstop (a string Node does not read as a literal is refused as a
  // resolver failure) was what kept it from net.connect as a host name. The
  // guard now refuses it itself. No string is known today that the guard
  // reads as a public address and Node does not read as a literal, so no test
  // reaches the backstop; it stays in the code for the day one exists.
  const dialed: string[] = [];
  const proxy = await startPublicScanProxy({
    resolveHost: async () => [{ address: "2606:4700:1.2.3.4::", family: 6 }],
    dialUpstreamForTests: (options) => {
      dialed.push(String(options.host));
      const socket = new net.Socket();
      setImmediate(() => socket.destroy(new Error("no dial in this test")));
      return socket;
    }
  });
  t.after(() => proxy.close());

  assert.equal(net.isIP("2606:4700:1.2.3.4::"), 0);
  await assert.rejects(() => proxyGet(proxy.server, "http://odd-answer.test/"));
  const status = (await rawProxyConnect(proxy.server, "odd-answer.test:443")).toString("latin1").split("\r\n")[0];
  assert.equal(status, "HTTP/1.1 403 Forbidden");
  assert.deepEqual(dialed, []);
  assert.deepEqual(proxy.blockedTargets, [
    { target: "http://odd-answer.test/", reason: "non-public-address" },
    { target: "https://odd-answer.test/", reason: "non-public-address" }
  ]);
});

test("a numeric host with a leading zero is never a literal: loopback is refused, and the rest is resolved and verified", async (t) => {
  // 0177.0.0.1 is loopback to every octal reader and 177.0.0.1 to a decimal
  // one; 0010.0.0.1 is 8.0.0.1 and 10.0.0.1. Two trailing dots carry either
  // past the URL parser as a name. Neither reading is trusted: the shape
  // check refuses what a URL parser reads as loopback, and anything else is
  // pinned from the resolver's verified answer, never from the host string.
  const dialed: string[] = [];
  const asked: string[] = [];
  const proxy = await startPublicScanProxy({
    resolveHost: async (hostname) => {
      asked.push(hostname);
      return [{ address: "93.184.216.34", family: 4 }];
    },
    dialUpstreamForTests: (options) => {
      dialed.push(String(options.host));
      const socket = new net.Socket();
      setImmediate(() => socket.destroy(new Error("no dial in this test")));
      return socket;
    }
  });
  t.after(() => proxy.close());

  await assert.rejects(() => proxyGet(proxy.server, "http://0177.0.0.1../"));
  assert.deepEqual(asked, []);
  assert.deepEqual(dialed, []);
  assert.deepEqual(proxy.blockedTargets, [{ target: "http://0177.0.0.1../", reason: "non-public-address" }]);

  await assert.rejects(() => proxyGet(proxy.server, "http://0010.0.0.1../"));
  assert.deepEqual(asked, ["0010.0.0.1."], "the host is resolved as the name it is");
  assert.deepEqual(dialed, ["93.184.216.34"], "and only the verified answer is dialed");
});

test("public scan proxy refuses a mixed resolver answer whichever position the private address holds", async (t) => {
  // The pin admits a hostname only when EVERY resolved address is public. A
  // check that admitted the answer on ANY public address would pin whichever
  // address comes first, so both orders are exercised, with the production
  // dial in place and a loopback fixture to make an admitted private pin
  // visible as a served request rather than a network timeout.
  let privateServerHits = 0;
  const privateServer = http.createServer((_request, response) => {
    privateServerHits += 1;
    response.end("private metadata");
  });
  await listen(privateServer);
  const privatePort = portOf(privateServer);
  t.after(() => closeServer(privateServer));

  const answers = [
    [
      { address: "127.0.0.1", family: 4 },
      { address: "1.1.1.1", family: 4 }
    ],
    [
      { address: "1.1.1.1", family: 4 },
      { address: "127.0.0.1", family: 4 }
    ],
    [
      { address: "2606:4700:4700::1111", family: 6 },
      { address: "::ffff:127.0.0.1", family: 6 }
    ],
    [
      { address: "1.1.1.1", family: 4 },
      { address: "169.254.169.254", family: 4 }
    ]
  ];
  for (const answer of answers) {
    const label = answer.map((entry) => entry.address).join(", ");
    const dialed: string[] = [];
    const proxy = await startPublicScanProxy({
      allowNonStandardPortsForTests: true,
      resolveHost: async () => answer,
      dialUpstreamForTests: (options) => {
        dialed.push(String(options.host));
        return net.connect({ host: "127.0.0.1", port: options.port });
      }
    });
    try {
      await assert.rejects(() => proxyGet(proxy.server, `http://rebind.test:${privatePort}/latest`), label);
      assert.deepEqual(
        proxy.blockedTargets,
        [{ target: `http://rebind.test:${privatePort}/`, reason: "non-public-address" }],
        label
      );
      assert.deepEqual(dialed, [], `nothing is dialed for answer [${label}]`);
    } finally {
      await proxy.close();
    }
  }
  assert.equal(privateServerHits, 0);
});

test("public scan proxy refuses local names and private literals before resolving or dialing", async (t) => {
  const privateServer = http.createServer((_request, response) => response.end("private metadata"));
  await listen(privateServer);
  const privatePort = portOf(privateServer);
  t.after(() => closeServer(privateServer));

  let resolveCalls = 0;
  const dialed: string[] = [];
  const proxy = await startPublicScanProxy({
    allowNonStandardPortsForTests: true,
    // A resolver that would admit anything, so a shape check that stopped
    // running shows up as a served request rather than a resolver refusal.
    resolveHost: async () => {
      resolveCalls += 1;
      return [{ address: "1.1.1.1", family: 4 }];
    },
    dialUpstreamForTests: (options) => {
      dialed.push(String(options.host));
      return net.connect({ host: "127.0.0.1", port: options.port });
    }
  });
  t.after(() => proxy.close());

  const hosts = ["metadata.internal", "localhost", "printer.local", "10.0.0.1", "169.254.169.254", "[::1]", "[::ffff:127.0.0.1]"];
  for (const host of hosts) {
    await assert.rejects(() => proxyGet(proxy.server, `http://${host}:${privatePort}/latest`), host);
  }
  const tunnelStatus = (await rawProxyConnect(proxy.server, `metadata.internal:${privatePort}`)).toString("latin1").split("\r\n")[0];
  assert.doesNotMatch(tunnelStatus, /^HTTP\/1\.1 200 /);

  assert.equal(resolveCalls, 0, "a refused shape never reaches the resolver");
  assert.deepEqual(dialed, []);
  assert.deepEqual(
    proxy.blockedTargets.map((entry) => entry.reason),
    Array.from({ length: hosts.length + 1 }, () => "non-public-address")
  );
});

test("public scan proxy refuses IPv6 outside global unicast, as a literal and as a resolver answer", async (t) => {
  // 2000::/3 is the only public IPv6. A literal or a resolved address in the
  // space the registry reserves must stop at the guard on both proxy paths.
  // The production dial is in place, so an admitted address shows up here as
  // a dial rather than as a timeout on a route this machine lacks.
  const dialed: string[] = [];
  let answer = [{ address: "2606:4700:4700::1111", family: 6 }];
  const proxy = await startPublicScanProxy({
    resolveHost: async () => answer,
    dialUpstreamForTests: (options) => {
      dialed.push(String(options.host));
      const socket = new net.Socket();
      setImmediate(() => socket.destroy(new Error("no dial in this test")));
      return socket;
    }
  });
  t.after(() => proxy.close());

  const literals = ["[1::1]", "[200::1]", "[4000::1]", "[8000::1]", "[e000::1]", "[fbff::1]", "[fe00::1]"];
  for (const host of literals) {
    await assert.rejects(() => proxyGet(proxy.server, `http://${host}/`), host);
    const status = (await rawProxyConnect(proxy.server, `${host}:443`)).toString("latin1").split("\r\n")[0];
    assert.equal(status, "HTTP/1.1 403 Forbidden", host);
  }
  const answers = ["200::1", "4000::1", "fbff::1"];
  for (const [index, address] of answers.entries()) {
    answer = [{ address, family: 6 }];
    await assert.rejects(() => proxyGet(proxy.server, `http://reserved-answer-${index}.test/`), address);
  }

  assert.deepEqual(dialed, []);
  assert.deepEqual(
    proxy.blockedTargets.map((entry) => entry.reason),
    Array.from({ length: literals.length * 2 + answers.length }, () => "non-public-address")
  );
});

test("public scan proxy retries host resolution after a rejected pin", async (t) => {
  let resolveCalls = 0;
  const proxy = await startPublicScanProxy({
    resolveHost: async () => {
      resolveCalls += 1;
      return [{ address: "127.0.0.1", family: 4 }];
    }
  });

  t.after(() => proxy.close());

  await assert.rejects(() => proxyGet(proxy.server, "http://rebind.test/first"));
  await assert.rejects(() => proxyGet(proxy.server, "http://rebind.test/second"));

  assert.equal(resolveCalls, 2);
  assert.deepEqual(proxy.blockedTargets, [
    { target: "http://rebind.test/", reason: "non-public-address" },
    { target: "http://rebind.test/", reason: "non-public-address" }
  ]);
});

test("public scan proxy cleanly refuses plaintext websocket upgrades", async (t) => {
  const proxy = await startPublicScanProxy({
    resolveHost: async () => [{ address: "1.1.1.1", family: 4 }]
  });

  t.after(() => proxy.close());

  const response = await rawProxyUpgrade(proxy.server, "ws://socket.test/events");

  assert.match(response, /^HTTP\/1\.1 400 Bad Request/);
  assert.deepEqual(proxy.blockedTargets, [{ target: "ws://socket.test/", reason: "upgrade-blocked" }]);
});

test("public scan proxy records a DNS failure as resolution-failed, not a private-address block", async (t) => {
  const proxy = await startPublicScanProxy({
    resolveHost: async () => {
      throw new Error("getaddrinfo ENOTFOUND dead.test");
    }
  });

  t.after(() => proxy.close());

  await assert.rejects(() => proxyGet(proxy.server, "http://dead.test/pixel"));

  assert.deepEqual(proxy.blockedTargets, [{ target: "http://dead.test/", reason: "resolution-failed" }]);
});

test("the resolver's authoritative no-such-name is name-not-found, and every other DNS failure is resolution-failed", async (t) => {
  // The same reading the scan target check gives a getaddrinfo code
  // (isAuthoritativeDnsFailure in url-safety.ts): ENOTFOUND, ENODATA and an
  // empty answer are a property of the name, and a temporary failure or an
  // error with no code is a failure of the resolver, which proves nothing.
  const dnsError = (code: string | undefined, host: string) =>
    Object.assign(new Error(`getaddrinfo ${code ?? "failed"} ${host}`), code === undefined ? {} : { code });
  const answers: Record<string, () => Promise<Array<{ address: string; family: number }>>> = {
    "nxdomain.test": () => Promise.reject(dnsError("ENOTFOUND", "nxdomain.test")),
    "nodata.test": () => Promise.reject(dnsError("ENODATA", "nodata.test")),
    "empty.test": async () => [],
    "servfail.test": () => Promise.reject(dnsError("EAI_AGAIN", "servfail.test")),
    "uncoded.test": () => Promise.reject(dnsError(undefined, "uncoded.test"))
  };
  const proxy = await startPublicScanProxy({ resolveHost: (hostname) => answers[hostname]!() });
  t.after(() => proxy.close());

  for (const host of Object.keys(answers)) {
    const response = await settleWithin(rawProxyConnect(proxy.server, `${host}:443`), 2_000);
    assert.match(response.toString("latin1"), /^HTTP\/1\.1 403 Forbidden/, host);
  }
  await assert.rejects(() => proxyGet(proxy.server, "http://nxdomain.test/pixel"));

  assert.deepEqual(proxy.blockedTargets, [
    { target: "https://nxdomain.test/", reason: "name-not-found" },
    { target: "https://nodata.test/", reason: "name-not-found" },
    { target: "https://empty.test/", reason: "name-not-found" },
    { target: "https://servfail.test/", reason: "resolution-failed" },
    { target: "https://uncoded.test/", reason: "resolution-failed" },
    { target: "http://nxdomain.test/", reason: "name-not-found" }
  ]);
});

test("a DNS lookup that outlives its backstop is refused as resolution-failed and never reissued", async (t) => {
  // A lookup that never returned held its CONNECT, and every later one to the
  // same host, until the scan ended. Ending it must not start another lookup
  // for that host either: the abandoned one still holds a resolver thread.
  const calls: string[] = [];
  const proxy = await startPublicScanProxy({
    dnsLookupTimeoutMs: 50,
    resolveHost: (hostname) => {
      calls.push(hostname);
      if (hostname === "hung.test") return new Promise(() => undefined);
      return Promise.reject(new Error("getaddrinfo EAI_AGAIN flaky.test"));
    }
  });
  t.after(() => proxy.close());

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await settleWithin(rawProxyConnect(proxy.server, "hung.test:443"), 2_000);
    assert.match(response.toString("latin1"), /^HTTP\/1\.1 403 Forbidden/);
  }
  // An ordinary resolver failure is still retried on the next request.
  await settleWithin(rawProxyConnect(proxy.server, "flaky.test:443"), 2_000);
  await settleWithin(rawProxyConnect(proxy.server, "flaky.test:443"), 2_000);

  assert.deepEqual(calls, ["hung.test", "flaky.test", "flaky.test"]);
  assert.deepEqual(
    proxy.blockedTargets,
    ["hung.test", "hung.test", "flaky.test", "flaky.test"].map((host) => ({
      target: `https://${host}/`,
      reason: "resolution-failed"
    }))
  );
});

test("closing the proxy cancels a pending DNS backstop so it records nothing after the scan", async (t) => {
  let announceLookup: () => void = () => undefined;
  const lookupStarted = new Promise<void>((resolve) => {
    announceLookup = resolve;
  });
  const proxy = await startPublicScanProxy({
    dnsLookupTimeoutMs: 100,
    resolveHost: () => {
      announceLookup();
      return new Promise(() => undefined);
    }
  });
  // A second close is harmless; this one only runs if the test fails early.
  t.after(() => proxy.close());

  const pending = rawProxyConnect(proxy.server, "hung.test:443").catch(() => Buffer.alloc(0));
  await settleWithin(lookupStarted, 2_000);
  await proxy.close();
  await pending;
  await new Promise((resolve) => setTimeout(resolve, 250));

  assert.deepEqual(proxy.blockedTargets, []);
});

test("public scan proxy records a non-standard port as blocked-port before resolving", async (t) => {
  let resolveCalls = 0;
  const proxy = await startPublicScanProxy({
    resolveHost: async () => {
      resolveCalls += 1;
      return [{ address: "1.1.1.1", family: 4 }];
    }
  });

  t.after(() => proxy.close());

  await assert.rejects(() => proxyGet(proxy.server, "http://ports.test:8080/admin"));

  assert.equal(resolveCalls, 0);
  assert.deepEqual(proxy.blockedTargets, [{ target: "http://ports.test:8080/", reason: "blocked-port" }]);
});

test("public scan proxy validates the upstream status line for ServerResponse compatibility", () => {
  assert.equal(isValidPublicScanProxyUpstreamStatusLine(200, "OK"), true);
  assert.equal(isValidPublicScanProxyUpstreamStatusLine(204, ""), true);
  assert.equal(isValidPublicScanProxyUpstreamStatusLine(599, undefined), true);
  assert.equal(isValidPublicScanProxyUpstreamStatusLine(undefined, "Bad Gateway"), false);
  assert.equal(isValidPublicScanProxyUpstreamStatusLine(99, "Too Low"), false);
  assert.equal(isValidPublicScanProxyUpstreamStatusLine(1_000, "Too High"), false);
  assert.equal(isValidPublicScanProxyUpstreamStatusLine(200, "Bad\u0007Phrase"), false);
  assert.equal(isValidPublicScanProxyUpstreamStatusLine(200, "Injected\r\nHeader: value"), false);
});

test("public scan proxy closes and records a malformed upstream status without poisoning later requests", async (t) => {
  let upstreamHits = 0;
  const upstream = net.createServer((socket) => {
    // Reply to the GET. Closing a socket with unread client bytes can
    // reset the connection before Linux delivers the response to Node.
    socket.once("data", () => {
      upstreamHits += 1;
      if (upstreamHits === 1) {
        socket.end(Buffer.from("HTTP/1.1 200 Bad\x07Phrase\r\nContent-Length: 4\r\nConnection: close\r\n\r\nnope", "latin1"));
        return;
      }
      socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
    });
  });
  const upstreamSockets = trackServerSockets(upstream);
  await listen(upstream);
  const upstreamPort = portOf(upstream);
  const proxy = await budgetTestProxy(okHeaders + 16);

  t.after(async () => {
    await proxy.close();
    for (const socket of upstreamSockets) socket.destroy();
    await closeServer(upstream);
  });

  const malformed = await rawProxyGet(proxy.server, `http://public.test:${upstreamPort}/malformed`);
  assert.equal(malformed.byteLength, 0);
  assert.deepEqual(proxy.blockedTargets, [
    { target: `http://public.test:${upstreamPort}/`, reason: "invalid-upstream-response" }
  ]);
  assert.equal(proxy.getDiagnostics().invalidUpstreamResponseCount, 1);
  assert.equal(proxy.getDiagnostics().responseByteBudget.forwardedBytes, 0);

  const valid = await rawProxyGet(proxy.server, `http://public.test:${upstreamPort}/valid`);
  assert.equal(rawResponseBody(valid).toString(), "ok");
  assert.equal(proxy.getDiagnostics().responseByteBudget.forwardedBytes, okHeaders + 2);
  assert.equal(upstreamHits, 2);
});

test("public scan proxy classifies an HTTP-parser rejection as an invalid upstream response", async (t) => {
  const upstream = net.createServer((socket) => {
    socket.once("data", () => {
      socket.end("HTTP/1.1 99 Too Low\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    });
  });
  const upstreamSockets = trackServerSockets(upstream);
  await listen(upstream);
  const upstreamPort = portOf(upstream);
  const proxy = await budgetTestProxy(16);

  t.after(async () => {
    await proxy.close();
    for (const socket of upstreamSockets) socket.destroy();
    await closeServer(upstream);
  });

  assert.equal(
    (await rawProxyGet(proxy.server, `http://public.test:${upstreamPort}/parser-rejected`)).byteLength,
    0
  );
  assert.deepEqual(proxy.blockedTargets, [
    { target: `http://public.test:${upstreamPort}/`, reason: "invalid-upstream-response" }
  ]);
  assert.equal(proxy.getDiagnostics().invalidUpstreamResponseCount, 1);
});

test("public scan proxy rejects an upstream 101 response without leaving the downstream request open", async (t) => {
  let markUpstreamClosed: (() => void) | undefined;
  const upstreamClosed = new Promise<void>((resolve) => {
    markUpstreamClosed = resolve;
  });
  const upstream = net.createServer((socket) => {
    socket.once("close", () => markUpstreamClosed?.());
    socket.once("data", () => {
      socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: test\r\n\r\n");
    });
  });
  const upstreamSockets = trackServerSockets(upstream);
  await listen(upstream);
  const upstreamPort = portOf(upstream);
  const proxy = await budgetTestProxy(16);

  t.after(async () => {
    await proxy.close();
    for (const socket of upstreamSockets) socket.destroy();
    await closeServer(upstream);
  });

  const [wire] = await settleWithin(
    Promise.all([
      rawProxyGet(proxy.server, `http://public.test:${upstreamPort}/protocol-switch`),
      upstreamClosed
    ]),
    1_000
  );
  assert.equal(wire.byteLength, 0);
  assert.deepEqual(proxy.blockedTargets, [
    { target: `http://public.test:${upstreamPort}/`, reason: "invalid-upstream-response" }
  ]);
  assert.equal(proxy.getDiagnostics().invalidUpstreamResponseCount, 1);
  assert.equal(proxy.getDiagnostics().responseByteBudget.forwardedBytes, 0);
});

test("invalid upstream response diagnostics are target-free and not capped with blocked-target examples", async (t) => {
  const requestCount = MAX_RECORDED_PROXY_BLOCKS + 5;
  const upstream = net.createServer((socket) => {
    // Consume the request first. Closing with unread data can reset a socket
    // before the proxy sees any of the malformed response.
    socket.once("data", () => {
      socket.end(Buffer.from("HTTP/1.1 200 Bad\x07Phrase\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", "latin1"));
    });
  });
  const upstreamSockets = trackServerSockets(upstream);
  await listen(upstream);
  const upstreamPort = portOf(upstream);
  const proxy = await budgetTestProxy(16);

  t.after(async () => {
    await proxy.close();
    for (const socket of upstreamSockets) socket.destroy();
    await closeServer(upstream);
  });

  await Promise.all(
    Array.from({ length: requestCount }, (_, index) =>
      rawProxyGet(proxy.server, `http://public.test:${upstreamPort}/malformed-${index}`)
    )
  );

  assert.equal(proxy.blockedTargets.length, MAX_RECORDED_PROXY_BLOCKS);
  assert.equal(
    proxy.blockedTargets.every((entry) => entry.reason === "invalid-upstream-response"),
    true,
    JSON.stringify(proxy.getDiagnostics().blockedTargetCounts)
  );
  assert.equal(proxy.getDiagnostics().invalidUpstreamResponseCount, requestCount);
  const arm = makeSyntheticArmV3();
  applyProxyCoverageV3(proxy, [arm]);
  assert.deepEqual(arm.probes.network, { status: "partial", reason: "proxy-invalid-upstream-response" });
});

test("ordinary upstream connection failures remain distinct and do not increment invalid-response diagnostics", async (t) => {
  const temporary = net.createServer();
  await listen(temporary);
  const unavailablePort = portOf(temporary);
  await closeServer(temporary);
  const proxy = await budgetTestProxy(16);
  t.after(() => proxy.close());

  assert.equal(
    (await rawProxyGet(proxy.server, `http://public.test:${unavailablePort}/unavailable`)).byteLength,
    0
  );

  assert.deepEqual(proxy.blockedTargets, [
    { target: `http://public.test:${unavailablePort}/`, reason: "upstream-failed" }
  ]);
  assert.equal(proxy.getDiagnostics().invalidUpstreamResponseCount, 0);
});

test("an upstream socket error the scanner's own host raised is recorded apart from the site's upstream failure", async (t) => {
  // "upstream-failed" is read as the site's answer, so an errno that only the
  // scanner's own host raises (out of descriptors, buffers or local
  // addresses, or a local permission refusal) must not be recorded as it.
  // Routing errors and the remote side's refusals, resets and timeouts stay
  // "upstream-failed": a dead host or a router on the path produces them.
  const accepted = new Set<net.Socket>();
  const silent = net.createServer((socket) => {
    accepted.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => accepted.delete(socket));
  });
  await listen(silent);
  const silentPort = portOf(silent);
  let nextCode = "";
  const proxy = await startPublicScanProxy({
    resolveHost: async () => [{ address: "1.1.1.1", family: 4 }],
    connectUpstreamForTests: () => {
      const code = nextCode;
      const socket = net.connect({ host: "127.0.0.1", port: silentPort });
      socket.once("connect", () => {
        setTimeout(() => socket.destroy(Object.assign(new Error(`read ${code}`), { code })), 20);
      });
      return socket;
    }
  });
  t.after(async () => {
    await proxy.close();
    for (const socket of accepted) socket.destroy();
    await closeServer(silent);
  });

  const cases: Array<[string, string]> = [
    ...[...LOCAL_UPSTREAM_ERROR_CODES].map((code): [string, string] => [code, "local-upstream-failure"]),
    ...["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "ENETUNREACH", "EHOSTUNREACH"].map(
      (code): [string, string] => [code, "upstream-failed"]
    )
  ];
  assert.deepEqual(
    [...LOCAL_UPSTREAM_ERROR_CODES].sort(),
    ["EACCES", "EADDRINUSE", "EADDRNOTAVAIL", "EMFILE", "ENFILE", "ENOBUFS", "ENOMEM", "EPERM"]
  );
  for (const [code] of cases) {
    nextCode = code;
    const host = `${code.toLowerCase()}.test`;
    await settleWithin(rawProxyConnect(proxy.server, `${host}:443`).catch(() => Buffer.alloc(0)), 2_000);
    await settleWithin(rawProxyGet(proxy.server, `http://${host}/`).catch(() => Buffer.alloc(0)), 2_000);
  }
  assert.deepEqual(
    proxy.blockedTargets,
    cases.flatMap(([code, reason]) => [
      { target: `https://${code.toLowerCase()}.test/`, reason },
      { target: `http://${code.toLowerCase()}.test/`, reason }
    ])
  );
});

test("public scan proxy close destroys an outstanding upstream socket", { timeout: 2_000 }, async () => {
  let accepted: (() => void) | undefined;
  let closed: (() => void) | undefined;
  const upstreamAccepted = new Promise<void>((resolve) => {
    accepted = resolve;
  });
  const upstreamClosed = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const upstreamSockets = new Set<net.Socket>();
  const upstream = net.createServer((socket) => {
    upstreamSockets.add(socket);
    socket.resume();
    socket.once("close", () => {
      upstreamSockets.delete(socket);
      closed?.();
    });
    accepted?.();
  });
  await listen(upstream);
  const upstreamPort = portOf(upstream);
  const proxy = await budgetTestProxy(16);
  const pending = rawProxyGet(proxy.server, `http://public.test:${upstreamPort}/never-responds`);

  await upstreamAccepted;
  await proxy.close();
  await pending;
  await upstreamClosed;
  assert.equal(upstreamSockets.size, 0);
  await closeServer(upstream);
});

test("a downstream abort closes the still-streaming upstream response", async (t) => {
  let markUpstreamClosed: (() => void) | undefined;
  const upstreamClosed = new Promise<void>((resolve) => {
    markUpstreamClosed = resolve;
  });
  const upstream = net.createServer((socket) => {
    socket.once("close", () => markUpstreamClosed?.());
    socket.once("data", () => {
      socket.write(
        "HTTP/1.1 200 OK\r\nContent-Length: 1000\r\nConnection: keep-alive\r\n\r\npartial"
      );
    });
  });
  const upstreamSockets = trackServerSockets(upstream);
  await listen(upstream);
  const upstreamPort = portOf(upstream);
  const proxy = await budgetTestProxy(1024);

  t.after(async () => {
    await proxy.close();
    for (const socket of upstreamSockets) socket.destroy();
    await closeServer(upstream);
  });

  await abortProxyGetAfterFirstData(proxy.server, `http://public.test:${upstreamPort}/stream`);
  await settleWithin(upstreamClosed, 1_000);

  assert.deepEqual(proxy.blockedTargets, []);
  assert.equal(proxy.getDiagnostics().invalidUpstreamResponseCount, 0);
  assert.equal(proxy.getDiagnostics().responseByteBudget.captureLoss, null);
  assert.equal(proxy.getDiagnostics().uploadByteBudget.captureLoss, null);
});

test("a tunnel keeps the response bytes still queued to the browser when the upstream closes", async (t) => {
  const payload = Buffer.alloc(4 * 1024 * 1024, 0x42);
  let upstream: Duplex | undefined;
  const proxy = await tunnelDoubleProxy(8 * 1024 * 1024, (created) => {
    upstream = created;
  });

  t.after(async () => {
    await proxy.close();
  });

  const browser = await openTunnel(proxy.server, "tunnel.test:443");
  // A browser that is not reading right now leaves the response queued on its
  // socket. On a real connection that state lasts only for the moment between
  // two reads, so the double is what makes the window observable at all.
  upstream?.push(payload);
  upstream?.push(null);
  upstream?.resume();
  await streamEvent(upstream, "end");
  // The origin closes the connection immediately after its half-close, the
  // ordinary one-shot shape that ends a tunnel while bytes are in flight.
  upstream?.destroy();
  await streamEvent(upstream, "close");

  const delivered = await settleWithin(drainSocket(browser), 5_000);

  assert.equal(delivered.received, payload.byteLength);
  // A truncation here would be silent: the browser sees an ordinary close and
  // the byte budget still reports every byte as forwarded.
  assert.equal(delivered.hadError, false);
  assert.equal(proxy.getDiagnostics().responseByteBudget.forwardedBytes, payload.byteLength);
  assert.equal(proxy.getDiagnostics().responseByteBudget.captureLoss, null);
});

test("a tunnel whose upstream closes without half-closing still tears the browser socket down", async (t) => {
  let upstream: Duplex | undefined;
  const proxy = await tunnelDoubleProxy(1024, (created) => {
    upstream = created;
  });

  t.after(async () => {
    await proxy.close();
  });

  const browser = await openTunnel(proxy.server, "tunnel.test:443");
  upstream?.push(Buffer.alloc(16, 0x42));
  // No EOF: an aborted origin owes the browser nothing, so waiting for a
  // half-close that will never arrive would leave the tunnel open forever.
  upstream?.destroy();

  const delivered = await settleWithin(drainSocket(browser), 1_000);

  assert.ok(delivered.received <= 16);
  assert.equal(browser.destroyed, true);
});

test("public scan proxy rejects response-byte overrides that could disable its safe cap", async () => {
  await assert.rejects(
    () => startPublicScanProxy({ responseByteLimitBytes: MAX_PUBLIC_SCAN_PROXY_RESPONSE_BYTE_LIMIT + 1 }),
    /positive integer no greater/
  );
  await assert.rejects(() => startPublicScanProxy({ responseByteLimitBytes: 0 }), /positive integer no greater/);
  await assert.rejects(
    () => startPublicScanProxy({ uploadByteLimitBytes: MAX_PUBLIC_SCAN_PROXY_UPLOAD_BYTE_LIMIT + 1 }),
    /positive integer no greater/
  );
  await assert.rejects(() => startPublicScanProxy({ uploadByteLimitBytes: 0 }), /positive integer no greater/);
  await assert.rejects(
    () => startPublicScanProxy({ transactionLimit: MAX_PUBLIC_SCAN_PROXY_TRANSACTION_LIMIT + 1 }),
    /transaction limit must be a positive integer no greater/
  );
  await assert.rejects(
    () => startPublicScanProxy({ transactionLimit: 0 }),
    /transaction limit must be a positive integer no greater/
  );
  await assert.rejects(
    () => startPublicScanProxy({ uniqueTargetLimit: MAX_PUBLIC_SCAN_PROXY_UNIQUE_TARGET_LIMIT + 1 }),
    /unique-target limit must be a positive integer no greater/
  );
  await assert.rejects(
    () => startPublicScanProxy({ uniqueTargetLimit: 0 }),
    /unique-target limit must be a positive integer no greater/
  );
  // The DNS backstop sits past the resolver's own schedule; an override may
  // only shorten it, or it could turn into a limit a scan never reaches.
  await assert.rejects(
    () => startPublicScanProxy({ dnsLookupTimeoutMs: PUBLIC_SCAN_PROXY_DNS_LOOKUP_TIMEOUT_MS + 1 }),
    /DNS lookup timeout must be a positive integer no greater/
  );
  await assert.rejects(
    () => startPublicScanProxy({ dnsLookupTimeoutMs: 0 }),
    /DNS lookup timeout must be a positive integer no greater/
  );
});

test("public scan proxy bounds target fan-out before a second DNS lookup", async (t) => {
  let resolveCalls = 0;
  const proxy = await startPublicScanProxy({
    transactionLimit: 10,
    uniqueTargetLimit: 1,
    resolveHost: async () => {
      resolveCalls += 1;
      return [{ address: "127.0.0.1", family: 4 }];
    }
  });
  t.after(() => proxy.close());

  await assert.rejects(() => proxyGet(proxy.server, "http://first-target.test/"));
  await assert.rejects(() => proxyGet(proxy.server, "http://second-target.test/"));

  assert.equal(resolveCalls, 1);
  assert.equal(proxy.blockedTargets.some((entry) => entry.reason === "resource-limit"), true);
  assert.deepEqual(proxy.getDiagnostics().trafficBudget, {
    name: "proxy-traffic",
    family: "requests",
    transactionLimit: 10,
    transactionsSeen: 2,
    uniqueTargetLimit: 1,
    uniqueTargetsSeen: 1,
    captureLoss: {
      family: "requests",
      phaseId: null,
      kind: "cap",
      count: 1,
      detail: "proxy-traffic"
    }
  });
});

test("public scan proxy bounds repeated HTTP transactions independently of page routing", async (t) => {
  let resolveCalls = 0;
  const proxy = await startPublicScanProxy({
    transactionLimit: 1,
    uniqueTargetLimit: 10,
    resolveHost: async () => {
      resolveCalls += 1;
      return [{ address: "127.0.0.1", family: 4 }];
    }
  });
  t.after(() => proxy.close());

  await assert.rejects(() => proxyGet(proxy.server, "http://same-target.test/one"));
  await assert.rejects(() => proxyGet(proxy.server, "http://same-target.test/two"));

  assert.equal(resolveCalls, 1);
  assert.equal(proxy.getDiagnostics().trafficBudget.captureLoss?.count, 1);
  // The diagnostic and the example describe the same refusal. Neither can
  // establish a per-visit count, even on a scan with only one final visit.
  for (const count of [1, 3]) {
    const arms = Array.from({ length: count }, () => makeSyntheticArmV3());
    applyProxyCoverageV3(proxy, arms);
    for (const arm of arms) {
      for (const name of ["network", "beacons", "cname", "keystrokes"] as const) {
        assert.deepEqual(arm.probes[name], { status: "partial", reason: "proxy-capture-limit-reached" });
      }
    }
  }
  const existing = makeSyntheticArmV3();
  existing.probes.network = { status: "partial", reason: "request-cap-reached", omittedCount: 3 };
  existing.probes.policy = { status: "complete" };
  existing.policy = { url: "https://shop.example/privacy", textLength: 920, language: null,
    fromIframe: false, claims: [], mentionedEntities: [], unmentionedEntities: ["Google Analytics"] };
  existing.probes.keystrokes = { status: "skipped", reason: "probe-disabled" };
  applyProxyCoverageV3(proxy, [existing]);
  assert.equal(existing.policy, null);
  assert.deepEqual(existing.probes.policy, { status: "unavailable", reason: "policy-coverage-unverified" });
  assert.deepEqual(existing.probes.network, { status: "partial", reason: "request-cap-reached", omittedCount: 3 });
  assert.deepEqual(existing.probes.keystrokes, { status: "skipped", reason: "probe-disabled" });
});

test("blocked-target diagnostics stay bounded without losing a later private-address signal", async (t) => {
  const proxy = await startPublicScanProxy({
    resolveHost: async (hostname) => {
      if (hostname === "private-late.test") return [{ address: "127.0.0.1", family: 4 }];
      throw new Error("synthetic DNS failure");
    }
  });
  t.after(() => proxy.close());

  for (let index = 0; index < MAX_RECORDED_PROXY_BLOCKS + 5; index += 1) {
    await assert.rejects(() => proxyGet(proxy.server, "http://dead-many.test/pixel"));
  }
  await assert.rejects(() => proxyGet(proxy.server, "http://private-late.test/metadata"));

  assert.equal(proxy.blockedTargets.length, MAX_RECORDED_PROXY_BLOCKS);
  assert.equal(proxy.blockedTargets.some((entry) => entry.reason === "non-public-address"), true);
  const arm = makeSyntheticArmV3();
  applyProxyCoverageV3(proxy, [arm]);
  assert.deepEqual(arm.probes.network, { status: "partial", reason: "proxy-non-public-target-blocked" });
});

test("public scan proxy forwards a normal HTTP upload and meters it separately from the response", async (t) => {
  const upstream = http.createServer((request, response) => {
    let received = 0;
    request.on("data", (chunk: Buffer) => {
      received += chunk.byteLength;
    });
    request.on("end", () => {
      response.sendDate = false;
      response.setHeader("Connection", "close");
      response.end(String(received));
    });
  });
  await listen(upstream);
  const upstreamPort = portOf(upstream);
  const head = postHeaders("/upload", upstreamPort, 5);
  const proxy = await budgetTestProxy(okHeaders + 64, head + 6);

  t.after(async () => {
    await proxy.close();
    await closeServer(upstream);
  });

  const wire = await rawProxyPost(proxy.server, `http://public.test:${upstreamPort}/upload`, Buffer.from("hello"));

  assert.equal(rawResponseBody(wire).toString(), "5");
  assert.deepEqual(proxy.getDiagnostics().uploadByteBudget, {
    name: "request-upload",
    family: "requests",
    limitBytes: head + 6,
    forwardedBytes: head + 5,
    remainingBytes: 1,
    limitReached: false,
    captureLoss: null
  });
  assert.equal(proxy.getDiagnostics().responseByteBudget.forwardedBytes, okHeaders + 1);
});

test("public scan proxy truncates an oversized HTTP upload before bytes exceed the aggregate cap", async (t) => {
  let settleObserved!: (bytes: number) => void;
  const observed = new Promise<number>((resolve) => {
    settleObserved = resolve;
  });
  const upstream = http.createServer((request) => {
    let received = 0;
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      settleObserved(received);
    };
    request.on("data", (chunk: Buffer) => {
      received += chunk.byteLength;
    });
    request.once("end", settle);
    request.once("close", settle);
  });
  await listen(upstream);
  const upstreamPort = portOf(upstream);
  const head = postHeaders("/oversized", upstreamPort, 1024 * 1024);
  const proxy = await budgetTestProxy(okHeaders + 64, head + 16);

  t.after(async () => {
    await proxy.close();
    await closeServer(upstream);
  });

  await rawProxyPost(proxy.server, `http://public.test:${upstreamPort}/oversized`, Buffer.alloc(1024 * 1024)).catch(
    () => Buffer.alloc(0)
  );

  assert.equal(await observed, 16);
  assert.deepEqual(proxy.getDiagnostics().uploadByteBudget, {
    name: "request-upload",
    family: "requests",
    limitBytes: head + 16,
    forwardedBytes: head + 16,
    remainingBytes: 0,
    limitReached: true,
    captureLoss: {
      family: "requests",
      phaseId: null,
      kind: "cap",
      count: 1,
      detail: "request-upload"
    }
  });
  assert.equal(proxy.getDiagnostics().responseByteBudget.forwardedBytes, 0);
  assert.deepEqual(proxy.blockedTargets, []);
});

test("public scan proxy caps CONNECT client-to-upstream bytes including the parser head", async (t) => {
  let settleObserved!: (bytes: number) => void;
  const observed = new Promise<number>((resolve) => {
    settleObserved = resolve;
  });
  const upstream = net.createServer((socket) => {
    let received = 0;
    socket.on("data", (chunk: Buffer) => {
      received += chunk.byteLength;
    });
    socket.once("close", () => settleObserved(received));
  });
  await listen(upstream);
  const upstreamPort = portOf(upstream);
  const proxy = await budgetTestProxy(64, 16);

  t.after(async () => {
    await proxy.close();
    await closeServer(upstream);
  });

  await rawProxyConnectUpload(
    proxy.server,
    `tunnel.test:${upstreamPort}`,
    Buffer.alloc(1024 * 1024)
  ).catch(() => Buffer.alloc(0));

  assert.equal(await observed, 16);
  assert.equal(proxy.getDiagnostics().uploadByteBudget.forwardedBytes, 16);
  assert.equal(proxy.getDiagnostics().uploadByteBudget.captureLoss?.count, 1);
  assert.equal(proxy.getDiagnostics().responseByteBudget.forwardedBytes, 0);
  assert.equal(proxy.getDiagnostics().trafficBudget.transactionsSeen, 1);
  assert.deepEqual(proxy.blockedTargets, []);
});

test("public scan proxy synchronously aggregates concurrent CONNECT uploads without overshoot", async (t) => {
  let totalReceived = 0;
  let closedConnections = 0;
  let settleObserved!: (bytes: number) => void;
  const observed = new Promise<number>((resolve) => {
    settleObserved = resolve;
  });
  const upstream = net.createServer((socket) => {
    socket.on("data", (chunk: Buffer) => {
      totalReceived += chunk.byteLength;
    });
    socket.once("close", () => {
      closedConnections += 1;
      if (closedConnections === 2) settleObserved(totalReceived);
    });
  });
  await listen(upstream);
  const upstreamPort = portOf(upstream);
  const proxy = await budgetTestProxy(64, 20);

  t.after(async () => {
    await proxy.close();
    await closeServer(upstream);
  });

  await Promise.all(
    [Buffer.alloc(32, "a"), Buffer.alloc(32, "b")].map((payload) =>
      rawProxyConnectUpload(proxy.server, `tunnel.test:${upstreamPort}`, payload).catch(() => Buffer.alloc(0))
    )
  );

  assert.equal(await observed, 20);
  assert.equal(proxy.getDiagnostics().uploadByteBudget.forwardedBytes, 20);
  assert.equal(proxy.getDiagnostics().uploadByteBudget.captureLoss?.count, 2);
});

test("public scan proxy forwards a socket-level HTTP response below the aggregate byte cap", async (t) => {
  const upstream = responseServer(() => "hello");
  await listen(upstream);
  const upstreamPort = portOf(upstream);
  const proxy = await budgetTestProxy(okHeaders + 6);

  t.after(async () => {
    await proxy.close();
    await closeServer(upstream);
  });

  const wire = await rawProxyGet(proxy.server, `http://public.test:${upstreamPort}/under`);

  assert.equal(rawResponseBody(wire).toString(), "hello");
  assert.deepEqual(proxy.getDiagnostics().responseByteBudget, {
    name: "response-bytes",
    family: "requests",
    limitBytes: okHeaders + 6,
    forwardedBytes: okHeaders + 5,
    remainingBytes: 1,
    limitReached: false,
    captureLoss: null
  });
});

test("public scan proxy permits an exact HTTP byte-cap response, then refuses new upstream work", async (t) => {
  let upstreamHits = 0;
  const upstream = responseServer(() => {
    upstreamHits += 1;
    return "hello";
  });
  await listen(upstream);
  const upstreamPort = portOf(upstream);
  const proxy = await budgetTestProxy(okHeaders + 5);

  t.after(async () => {
    await proxy.close();
    await closeServer(upstream);
  });

  const exact = await rawProxyGet(proxy.server, `http://public.test:${upstreamPort}/exact`);
  assert.equal(rawResponseBody(exact).toString(), "hello");
  const arm = makeSyntheticArmV3();
  applyProxyCoverageV3(proxy, [arm]);
  assert.equal(arm.probes.network.status, "complete");
  assert.deepEqual(proxy.getDiagnostics().responseByteBudget, {
    name: "response-bytes",
    family: "requests",
    limitBytes: okHeaders + 5,
    forwardedBytes: okHeaders + 5,
    remainingBytes: 0,
    limitReached: true,
    captureLoss: null
  });

  const refused = await rawProxyGet(proxy.server, `http://public.test:${upstreamPort}/refused`);
  assert.equal(refused.byteLength, 0);
  assert.equal(upstreamHits, 1);
  applyProxyCoverageV3(proxy, [arm]);
  assert.deepEqual(arm.probes.network, { status: "partial", reason: "proxy-capture-limit-reached" });
  assert.deepEqual(proxy.getDiagnostics().responseByteBudget.captureLoss, {
    family: "requests",
    phaseId: null,
    kind: "cap",
    count: 1,
    detail: "response-bytes"
  });
});

test("public scan proxy truncates a socket-level HTTP response that exceeds the byte cap", async (t) => {
  const upstream = responseServer(() => "abcdef");
  await listen(upstream);
  const upstreamPort = portOf(upstream);
  const proxy = await budgetTestProxy(okHeaders + 5);

  t.after(async () => {
    await proxy.close();
    await closeServer(upstream);
  });

  const wire = await rawProxyGet(proxy.server, `http://public.test:${upstreamPort}/over`);

  assert.equal(rawResponseBody(wire).toString(), "abcde");
  assert.deepEqual(proxy.getDiagnostics().responseByteBudget, {
    name: "response-bytes",
    family: "requests",
    limitBytes: okHeaders + 5,
    forwardedBytes: okHeaders + 5,
    remainingBytes: 0,
    limitReached: true,
    captureLoss: {
      family: "requests",
      phaseId: null,
      kind: "cap",
      count: 1,
      detail: "response-bytes"
    }
  });
});

test("public scan proxy caps raw upstream bytes in a CONNECT tunnel", async (t) => {
  const upstream = net.createServer((socket) => socket.end("abcdef"));
  await listen(upstream);
  const upstreamPort = portOf(upstream);
  const proxy = await budgetTestProxy(5);

  t.after(async () => {
    await proxy.close();
    await closeServer(upstream);
  });

  const wire = await rawProxyConnect(proxy.server, `tunnel.test:${upstreamPort}`);

  assert.match(wire.toString(), /^HTTP\/1\.1 200 Connection Established/);
  assert.equal(rawResponseBody(wire).toString(), "abcde");
  assert.equal(proxy.getDiagnostics().responseByteBudget.forwardedBytes, 5);
  assert.equal(proxy.getDiagnostics().responseByteBudget.captureLoss?.count, 1);
});

test("public scan proxy aggregates one byte budget across HTTP responses and CONNECT tunnels", async (t) => {
  let httpHits = 0;
  const httpUpstream = responseServer(() => {
    httpHits += 1;
    return "http";
  });
  const tunnelUpstream = net.createServer((socket) => socket.end("tls!"));
  await Promise.all([listen(httpUpstream), listen(tunnelUpstream)]);
  const httpPort = portOf(httpUpstream);
  const tunnelPort = portOf(tunnelUpstream);
  const proxy = await budgetTestProxy(2 * okHeaders + 10);

  t.after(async () => {
    await proxy.close();
    await Promise.all([closeServer(httpUpstream), closeServer(tunnelUpstream)]);
  });

  const first = await rawProxyGet(proxy.server, `http://public.test:${httpPort}/one`);
  const second = await rawProxyConnect(proxy.server, `tunnel.test:${tunnelPort}`);
  const third = await rawProxyGet(proxy.server, `http://public.test:${httpPort}/three`);
  const refused = await rawProxyGet(proxy.server, `http://public.test:${httpPort}/four`);

  assert.equal(rawResponseBody(first).toString(), "http");
  assert.equal(rawResponseBody(second).toString(), "tls!");
  assert.equal(rawResponseBody(third).toString(), "ht");
  assert.equal(refused.byteLength, 0);
  assert.equal(httpHits, 2);
  assert.deepEqual(proxy.getDiagnostics().responseByteBudget, {
    name: "response-bytes",
    family: "requests",
    limitBytes: 2 * okHeaders + 10,
    forwardedBytes: 2 * okHeaders + 10,
    remainingBytes: 0,
    limitReached: true,
    captureLoss: {
      family: "requests",
      phaseId: null,
      kind: "cap",
      count: 2,
      detail: "response-bytes"
    }
  });
});

async function proxyGet(proxyServer: string, targetUrl: string): Promise<string> {
  const proxy = new URL(proxyServer);
  const target = new URL(targetUrl);

  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: proxy.hostname,
        port: Number(proxy.port),
        method: "GET",
        path: target.toString(),
        headers: {
          Host: target.host
        }
      },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          body += chunk;
        });
        response.on("end", () => resolve(body));
      }
    );
    request.on("error", reject);
    request.end();
  });
}

function responseServer(body: () => string): http.Server {
  return http.createServer((_request, response) => {
    const payload = body();
    response.sendDate = false;
    response.setHeader("Content-Length", Buffer.byteLength(payload));
    response.setHeader("Connection", "close");
    response.end(payload);
  });
}

async function budgetTestProxy(responseByteLimitBytes: number, uploadByteLimitBytes?: number) {
  return startPublicScanProxy({
    allowNonStandardPortsForTests: true,
    responseByteLimitBytes,
    ...(uploadByteLimitBytes === undefined ? {} : { uploadByteLimitBytes }),
    resolveHost: async () => [{ address: "1.1.1.1", family: 4 }],
    connectUpstreamForTests: (target) => net.connect({ host: "127.0.0.1", port: target.port })
  });
}

/**
 * A CONNECT upstream the test drives by hand. Only "connect" and the duplex
 * itself are used by the tunnel path, and hand-driving the EOF and the close
 * is the only way to reach the "browser socket still holds queued bytes"
 * state without depending on kernel buffer timing.
 */
async function tunnelDoubleProxy(responseByteLimitBytes: number, onUpstream: (upstream: Duplex) => void) {
  return startPublicScanProxy({
    allowNonStandardPortsForTests: true,
    responseByteLimitBytes,
    resolveHost: async () => [{ address: "1.1.1.1", family: 4 }],
    connectUpstreamForTests: () => {
      const upstream = new Duplex({
        read() {},
        write(_chunk, _encoding, callback) {
          callback();
        }
      });
      setImmediate(() => upstream.emit("connect"));
      onUpstream(upstream);
      return upstream as unknown as net.Socket;
    }
  });
}

async function openTunnel(proxyServer: string, authority: string): Promise<net.Socket> {
  const proxy = new URL(proxyServer);
  const socket = net.connect({ host: proxy.hostname, port: Number(proxy.port) });
  socket.on("error", () => {});
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () =>
      socket.write([`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`, "", ""].join("\r\n"))
    );
    socket.once("data", (chunk: Buffer) => {
      const statusLine = chunk.toString("latin1").split("\r\n")[0];
      if (statusLine.startsWith("HTTP/1.1 200 ")) resolve();
      else reject(new Error(`Tunnel refused: ${statusLine}`));
    });
    socket.once("error", reject);
  });
  socket.pause();
  return socket;
}

async function drainSocket(socket: net.Socket): Promise<{ received: number; hadError: boolean }> {
  return new Promise((resolve) => {
    let received = 0;
    socket.on("data", (chunk: Buffer) => {
      received += chunk.byteLength;
    });
    socket.once("close", (hadError: boolean) => resolve({ received, hadError }));
    socket.resume();
  });
}

async function streamEvent(stream: Duplex | undefined, event: "end" | "close"): Promise<void> {
  await new Promise<void>((resolve) => stream?.once(event, () => resolve()));
}

function portOf(server: net.Server): number {
  return (server.address() as AddressInfo).port;
}

async function listen(server: net.Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(0, "127.0.0.1");
  });
}

async function closeServer(server: net.Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function settleWithin<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Operation did not settle within ${timeoutMs}ms.`)), timeoutMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function trackServerSockets(server: net.Server): Set<net.Socket> {
  const sockets = new Set<net.Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  return sockets;
}

async function rawProxyGet(proxyServer: string, targetUrl: string): Promise<Buffer> {
  const proxy = new URL(proxyServer);
  const target = new URL(targetUrl);
  return collectSocket(
    net.connect({ host: proxy.hostname, port: Number(proxy.port) }),
    [
      `GET ${target.toString()} HTTP/1.1`,
      `Host: ${target.host}`,
      "Connection: close",
      "",
      ""
    ].join("\r\n")
  );
}

async function abortProxyGetAfterFirstData(proxyServer: string, targetUrl: string): Promise<void> {
  const proxy = new URL(proxyServer);
  const target = new URL(targetUrl);
  await new Promise<void>((resolve, reject) => {
    const socket = net.connect({ host: proxy.hostname, port: Number(proxy.port) });
    socket.once("connect", () => {
      socket.write(
        [
          `GET ${target.toString()} HTTP/1.1`,
          `Host: ${target.host}`,
          "Connection: close",
          "",
          ""
        ].join("\r\n")
      );
    });
    socket.once("data", () => socket.destroy());
    socket.once("close", () => resolve());
    socket.once("error", reject);
  });
}

async function rawProxyConnect(proxyServer: string, authority: string): Promise<Buffer> {
  const proxy = new URL(proxyServer);
  return collectSocket(
    net.connect({ host: proxy.hostname, port: Number(proxy.port) }),
    [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`, "Connection: close", "", ""].join("\r\n")
  );
}

async function rawProxyPost(proxyServer: string, targetUrl: string, body: Buffer): Promise<Buffer> {
  const proxy = new URL(proxyServer);
  const target = new URL(targetUrl);
  const headers = Buffer.from(
    [
      `POST ${target.toString()} HTTP/1.1`,
      `Host: ${target.host}`,
      `Content-Length: ${body.byteLength}`,
      "Connection: close",
      "",
      ""
    ].join("\r\n")
  );
  return collectSocket(net.connect({ host: proxy.hostname, port: Number(proxy.port) }), Buffer.concat([headers, body]));
}

async function rawProxyConnectUpload(proxyServer: string, authority: string, body: Buffer): Promise<Buffer> {
  const proxy = new URL(proxyServer);
  const headers = Buffer.from(
    [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`, "Connection: close", "", ""].join("\r\n")
  );
  return collectSocket(net.connect({ host: proxy.hostname, port: Number(proxy.port) }), Buffer.concat([headers, body]));
}

function collectSocket(socket: net.Socket, request: string | Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    };
    socket.once("connect", () => socket.write(request));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.once("end", finish);
    socket.once("close", finish);
    socket.once("error", reject);
  });
}

function rawResponseBody(response: Buffer): Buffer {
  const boundary = response.indexOf("\r\n\r\n");
  return boundary < 0 ? Buffer.alloc(0) : response.subarray(boundary + 4);
}

async function rawProxyUpgrade(proxyServer: string, targetUrl: string): Promise<string> {
  const proxy = new URL(proxyServer);
  const target = new URL(targetUrl);

  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: proxy.hostname, port: Number(proxy.port) }, () => {
      socket.write(
        [
          `GET ${target.toString()} HTTP/1.1`,
          `Host: ${target.host}`,
          "Connection: Upgrade",
          "Upgrade: websocket",
          "",
          ""
        ].join("\r\n")
      );
    });

    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      data += chunk;
    });
    socket.on("end", () => resolve(data));
    socket.on("error", reject);
  });
}

test("a client that resets during the CONNECT preflight cannot crash the process", async (t) => {
  // Node removes its own socket 'error' listener before emitting 'connect' and
  // 'upgrade'. Every refusal branch and the DNS await used to run before this
  // handler attached one, so an ordinary Chromium reset (cancelled fetch,
  // navigated-away iframe, aborted scan) surfaced as an unhandled 'error'
  // event, which Node escalates to an uncaughtException that exits the
  // scanner container mid-scan.
  const uncaught: Error[] = [];
  const existing = process.listeners("uncaughtException");
  for (const listener of existing) process.off("uncaughtException", listener);
  const capture = (error: Error): void => {
    uncaught.push(error);
  };
  process.on("uncaughtException", capture);

  // Hold the preflight open so the reset lands inside the window that had no
  // listener, rather than after the handler finished wiring one up.
  const proxy = await startPublicScanProxy({
    allowNonStandardPortsForTests: true,
    resolveHost: async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
      return [{ address: "203.0.113.10", family: 4 }];
    }
  });

  t.after(async () => {
    process.off("uncaughtException", capture);
    for (const listener of existing) process.on("uncaughtException", listener as never);
    await proxy.close();
  });

  const port = Number(new URL(proxy.server).port);
  for (const opening of [
    "CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n",
    "GET / HTTP/1.1\r\nHost: example.com\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"
  ]) {
    await new Promise<void>((resolve) => {
      const socket = net.connect(port, "127.0.0.1", () => {
        socket.write(opening);
        setTimeout(() => socket.resetAndDestroy(), 40);
      });
      socket.on("error", () => undefined);
      socket.on("close", () => setTimeout(resolve, 120));
    });
  }

  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual(
    uncaught.map((error) => (error as NodeJS.ErrnoException).code ?? error.message),
    [],
    "a client reset must never reach the process as an uncaught exception"
  );
});

test("an upstream error after the tunnel opens never writes a status line into the TLS stream", async (t) => {
  // Once "200 Connection Established" is sent, the client socket carries the
  // browser's TLS records. closeTunnel only checks `socket.destroyed`, which is
  // false for a live tunnel, so an upstream reset used to push a plaintext
  // "HTTP/1.1 502 Bad Gateway" into the middle of those records: Chromium then
  // reported a TLS protocol error and the scan blamed the wrong cause.
  let upstreamSocket: Duplex | null = null;
  const proxy = await tunnelDoubleProxy(1024, (upstream) => {
    upstreamSocket = upstream;
  });
  t.after(async () => {
    await proxy.close();
  });

  const client = await openTunnel(proxy.server, "tunnel.test:443");
  const received: Buffer[] = [];
  client.on("data", (chunk: Buffer) => received.push(chunk));
  client.resume();

  const closed = new Promise<void>((resolve) => client.once("close", () => resolve()));
  assert.ok(upstreamSocket, "the upstream must have connected");
  (upstreamSocket as unknown as Duplex).emit("error", new Error("ECONNRESET"));
  await closed;

  const afterEstablished = Buffer.concat(received).toString("latin1");
  assert.doesNotMatch(afterEstablished, /HTTP\/1\.1 502/);
  assert.doesNotMatch(afterEstablished, /Bad Gateway/);
  assert.equal(afterEstablished, "", "the tunnel must close silently, not answer in plaintext");
});

test("admitsTarget answers what the traffic budget would grant, without claiming", async (t) => {
  // The scanner asks before it opens a policy page: a policy on a host the
  // scan never reached cannot load once every distinct-host slot is taken,
  // and that refusal used to be published as the site's policy failing.
  const upstream = responseServer(() => "ok");
  await listen(upstream);
  const port = portOf(upstream);
  const proxy = await startPublicScanProxy({
    allowNonStandardPortsForTests: true,
    resolveHost: async () => [{ address: "93.184.216.34", family: 4 }],
    connectUpstreamForTests: () => net.connect({ host: "127.0.0.1", port }),
    uniqueTargetLimit: 1,
    transactionLimit: 3
  });
  t.after(async () => {
    await proxy.close();
    await closeServer(upstream);
  });
  const reached = new URL(`http://reached.test:${port}/`);
  const other = new URL(`http://other.test:${port}/policy`);

  assert.equal(proxy.admitsTarget(other), true, "a free slot admits any host");
  assert.equal(proxy.admitsTarget(other), true, "asking claims nothing");
  assert.equal(proxy.getDiagnostics().trafficBudget.transactionsSeen, 0);

  assert.equal(await proxyGet(proxy.server, `http://reached.test:${port}/a`), "ok");
  assert.equal(proxy.admitsTarget(new URL(`http://reached.test:${port}/b`)), true, "a reached host keeps its slot");
  assert.equal(proxy.admitsTarget(reached), true);
  assert.equal(proxy.admitsTarget(other), false, "no slot is left for a new host");

  assert.equal(await proxyGet(proxy.server, `http://reached.test:${port}/c`), "ok");
  assert.equal(await proxyGet(proxy.server, `http://reached.test:${port}/d`), "ok");
  assert.equal(proxy.admitsTarget(reached), false, "no transaction is left for any host");
  assert.equal(proxy.getDiagnostics().trafficBudget.transactionsSeen, 3);
});

test("allowedLoopbackTarget permits only the configured loopback host and port while blocking other loopback ports", async (t) => {
  let otherHits = 0;
  const targetServer = responseServer(() => "staging ok");
  const otherServer = http.createServer((_req, res) => {
    otherHits += 1;
    res.end("other loopback");
  });
  await listen(targetServer);
  await listen(otherServer);
  const targetPort = portOf(targetServer);
  const otherPort = portOf(otherServer);

  const proxy = await startPublicScanProxy({
    allowedLoopbackTarget: { hostname: "127.0.0.1", port: targetPort }
  });

  t.after(async () => {
    await proxy.close();
    await closeServer(targetServer);
    await closeServer(otherServer);
  });

  assert.equal(await proxyGet(proxy.server, `http://127.0.0.1:${targetPort}/`), "staging ok");
  await assert.rejects(() => proxyGet(proxy.server, `http://127.0.0.1:${otherPort}/`));
  assert.equal(otherHits, 0);
});


test("network gaps distinguish resolver faults, policy refusals and authoritative misses", async t => {
  for (const [reason, gap, kind] of [
    ["resolution-failed", "proxy-dns-lookup-failed", "loss"],
    ["name-not-found", null, null],
    ["blocked-port", "proxy-port-blocked", "restricted"],
    ["upgrade-blocked", "proxy-upgrade-blocked", "restricted"],
    ["non-public-address", "proxy-non-public-target-blocked", "restricted"]
  ] as const) {
    const proxy = await startPublicScanProxy({
      resolveHost: async () => {
        if (reason === "resolution-failed") throw Object.assign(new Error("retry"), { code: "EAI_AGAIN" });
        return reason === "name-not-found" ? [] : [{ address: "127.0.0.1", family: 4 }];
      }
    });
    t.after(() => proxy.close());
    const during = visitLimits(proxy);
    if (reason === "upgrade-blocked") await rawProxyUpgrade(proxy.server, "http://sample.test/socket");
    else await rawProxyConnect(proxy.server, reason === "blocked-port" ? "sample.test:444" : "sample.test:443");
    assert.equal(proxy.blockedTargets[0]?.reason, reason);
    assert.equal(during(), kind);
    assert.equal(visitLimits(proxy)(), null, "an incident must not taint the next online visit");
    const arm = makeSyntheticArmV3();
    applyProxyCoverageV3(proxy, [arm]);
    for (const name of ["network", "websockets", "beacons", "cname", "keystrokes"] as const) {
      assert.equal(arm.probes[name].status, gap ? "partial" : "complete", name);
      if (gap) assert.equal(arm.probes[name].reason, gap);
    }
  }
});

test("plain HTTP carries bounded large headers and never invents a server 431", async t => {
  const value = "x".repeat(20 * 1024);
  let received = 0;
  const local = http.createServer({ maxHeaderSize: 256 * 1024 }, (request, reply) => {
    received = String(request.headers["x-test"]).length;
    reply.setHeader("x-test", value);
    reply.end("ok");
  });
  await listen(local);
  const proxy = await budgetTestProxy(128 * 1024);
  t.after(async () => { await proxy.close(); await closeServer(local); });
  const url = new URL(proxy.server);
  const get = (text: string) => collectSocket(net.connect(Number(url.port), url.hostname),
    `GET http://fixture.test:${portOf(local)}/ HTTP/1.1\r\nHost: fixture.test\r\nX-Test: ${text}\r\nConnection: close\r\n\r\n`);
  const response = await get(value);
  assert.equal(received, value.length);
  assert.ok(response.includes(value));
  assert.equal(rawResponseBody(response).toString(), "ok");
  assert.equal((await get("y".repeat(270 * 1024))).length, 0);
  assert.equal(proxy.getDiagnostics().blockedTargetCounts?.["request-header-limit"], 1);
  assert.equal(received, value.length);
});

test("CONNECT has a dial deadline and idle disposal does not report a peer failure", { timeout: 5000 }, async t => {
  const hung = new net.Socket();
  const stalled = await startPublicScanProxy({
    connectTimeoutMs: 60, resolveHost: async () => [{ address: "1.1.1.1", family: 4 }],
    connectUpstreamForTests: () => hung
  });
  t.after(() => stalled.close());
  const failed = await settleWithin(rawProxyConnect(stalled.server, "dial.test:443"), 1500);
  assert.match(failed.toString(), /^HTTP\/1\.1 502/);
  assert.ok(hung.destroyed);
  assert.equal(stalled.blockedTargets[0]?.reason, "upstream-failed");

  const local = net.createServer(socket => socket.pipe(socket));
  await listen(local);
  const idle = await startPublicScanProxy({
    idleTimeoutMs: 100, resolveHost: async () => [{ address: "1.1.1.1", family: 4 }],
    connectUpstreamForTests: () => net.connect(portOf(local), "127.0.0.1")
  });
  t.after(async () => { await idle.close(); await closeServer(local); });
  const tunnel = await openTunnel(idle.server, "idle.test:443");
  const drained = drainSocket(tunnel);
  tunnel.write("ping");
  assert.equal((await settleWithin(drained, 1500)).received, 4);
  assert.equal(idle.blockedTargets.length, 0);
});

test("a failed first dial uses only verified addresses and pins the first success", async t => {
  const peer = responseServer(() => "verified");
  await listen(peer);
  let lookups = 0;
  const dials: string[] = [];
  const proxy = await startPublicScanProxy({
    resolveHost: async () => {
      lookups++;
      return [{ address: "1.1.1.1", family: 4 }, { address: "8.8.8.8.", family: 6 }];
    },
    dialUpstreamForTests: options => {
      dials.push(String(options.host));
      assert.equal(options.family, 4);
      if (options.host === "1.1.1.1") {
        const socket = new net.Socket();
        setImmediate(() => socket.destroy(Object.assign(new Error("refused"), { code: "ECONNREFUSED" })));
        return socket;
      }
      return net.connect(portOf(peer), "127.0.0.1");
    }
  });
  t.after(async () => { await proxy.close(); await closeServer(peer); });
  for (let i = 0; i < 2; i++) assert.equal(await proxyGet(proxy.server, "http://dual.test/"), "verified");
  for (let i = 0; i < 2; i++) (await openTunnel(proxy.server, "dual.test:443")).destroy();
  assert.equal(lookups, 2);
  assert.deepEqual(dials, ["1.1.1.1", "8.8.8.8", "8.8.8.8", "1.1.1.1", "8.8.8.8", "8.8.8.8"]);
  assert.deepEqual(proxy.blockedTargets, []);
});

test("a verifier outage is a local failure for both literal and resolved addresses", async t => {
  t.mock.method(addressComparison, "available", () => false);
  t.mock.method(addressComparison, "isPublicIpAddressCompared", () => false);
  let attempts = 0;
  const proxy = await startPublicScanProxy({
    resolveHost: async () => [{ address: "1.1.1.1", family: 4 }],
    connectUpstreamForTests: () => { attempts++; throw new Error("unexpected dial"); }
  });
  t.after(() => proxy.close());
  for (const host of ["1.1.1.1", "public.test", "localhost"]) {
    await assert.rejects(proxyGet(proxy.server, `http://${host}/`));
  }
  assert.equal(attempts, 0);
  assert.deepEqual(proxy.blockedTargets.map(row => row.reason), [
    "local-upstream-failure", "local-upstream-failure", "non-public-address"
  ]);
});
