import assert from "node:assert/strict";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { test } from "node:test";
import { startPublicScanProxy } from "./public-scan-proxy";

// Runtime and edge fixes made when Part 2 of the v3 work landed. Each test
// here failed on the tree before its fix.

// ---------------------------------------------------------------------------
// Localhost through the pinned proxy (CLI --allow-loopback)
// ---------------------------------------------------------------------------

test("an allowed localhost target reaches a server bound only to 127.0.0.1 when ::1 resolves first", async (t) => {
  // getaddrinfo commonly answers localhost with ::1 before 127.0.0.1. A local
  // staging server bound only to 127.0.0.1 then refused every scan, because
  // the pin dialed the first resolved address and nothing else.
  const server = responseServer("local ok");
  await listen(server, "127.0.0.1");
  const port = portOf(server);
  const dialed: string[] = [];
  const proxy = await startPublicScanProxy({
    allowedLoopbackTarget: { hostname: "localhost", port },
    resolveHost: async () => [
      { address: "::1", family: 6 },
      { address: "127.0.0.1", family: 4 }
    ],
    // The production dial, observed: every attempt really goes to net.connect.
    dialUpstreamForTests: (options) => {
      dialed.push(String(options.host));
      return net.connect(options);
    }
  });
  t.after(async () => {
    await proxy.close();
    await closeServer(server);
  });

  assert.equal(await proxyGet(proxy.server, `http://localhost:${port}/`), "local ok");
  // ::1 was tried first, in resolver order, and then 127.0.0.1 carried the request.
  assert.deepEqual(dialed.slice(0, 2), ["::1", "127.0.0.1"]);
  assert.equal(dialed.at(-1), "127.0.0.1");

  const tunnel = await openTunnel(proxy.server, `localhost:${port}`);
  tunnel.destroy();
  assert.equal(dialed.at(-1), "127.0.0.1", "CONNECT dials the address that connected");
  assert.deepEqual(proxy.blockedTargets, []);
});

test("an allowed localhost target dials the first resolved address alone when it connects", async (t) => {
  const server = responseServer("first ok");
  await listen(server, "127.0.0.1");
  const port = portOf(server);
  const dialed: string[] = [];
  const proxy = await startPublicScanProxy({
    allowedLoopbackTarget: { hostname: "localhost", port },
    resolveHost: async () => [
      { address: "127.0.0.1", family: 4 },
      { address: "::1", family: 6 }
    ],
    dialUpstreamForTests: (options) => {
      dialed.push(String(options.host));
      return net.connect(options);
    }
  });
  t.after(async () => {
    await proxy.close();
    await closeServer(server);
  });

  assert.equal(await proxyGet(proxy.server, `http://localhost:${port}/`), "first ok");
  assert.ok(dialed.length > 0);
  assert.ok(dialed.every((host) => host === "127.0.0.1"), `dialed ${dialed.join(", ")}`);
});

test("trying each loopback address widens nothing for public targets", async (t) => {
  // A public name with two answers still dials only the first verified
  // address, and a loopback name whose answers include a public address is
  // still refused before any socket opens.
  const upstream = responseServer("pinned");
  await listen(upstream, "127.0.0.1");
  const port = portOf(upstream);
  const dialed: net.TcpNetConnectOpts[] = [];
  const proxy = await startPublicScanProxy({
    allowNonStandardPortsForTests: true,
    allowedLoopbackTarget: { hostname: "localhost", port },
    resolveHost: async (hostname) =>
      hostname === "localhost"
        ? [
            { address: "::1", family: 6 },
            { address: "93.184.216.34", family: 4 }
          ]
        : [
            { address: "93.184.216.34", family: 4 },
            { address: "93.184.216.35", family: 4 }
          ],
    dialUpstreamForTests: (options) => {
      dialed.push({ ...options });
      return net.connect({ host: "127.0.0.1", port: options.port });
    }
  });
  t.after(async () => {
    await proxy.close();
    await closeServer(upstream);
  });

  assert.equal(await proxyGet(proxy.server, `http://public.test:${port}/`), "pinned");
  assert.deepEqual(dialed, [{ host: "93.184.216.34", port, family: 4 }]);

  await assert.rejects(() => proxyGet(proxy.server, `http://localhost:${port}/`));
  assert.equal(dialed.length, 1, "a mixed loopback and public answer opens no socket");
  assert.deepEqual(proxy.blockedTargets, [{ target: `http://localhost:${port}/`, reason: "non-public-address" }]);
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function responseServer(body: string): http.Server {
  return http.createServer((_request, response) => {
    response.setHeader("Content-Length", Buffer.byteLength(body));
    response.setHeader("Connection", "close");
    response.end(body);
  });
}

async function listen(server: net.Server, host: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function portOf(server: net.Server): number {
  return (server.address() as AddressInfo).port;
}

async function closeServer(server: http.Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function proxyGet(proxyServer: string, targetUrl: string): Promise<string> {
  const proxy = new URL(proxyServer);
  const target = new URL(targetUrl);
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: proxy.hostname, port: Number(proxy.port), method: "GET", path: target.toString(), headers: { Host: target.host } },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          body += chunk;
        });
        response.on("end", () => resolve(body));
        response.on("error", reject);
      }
    );
    request.on("error", reject);
    request.end();
  });
}

async function openTunnel(proxyServer: string, authority: string): Promise<net.Socket> {
  const proxy = new URL(proxyServer);
  const socket = net.connect({ host: proxy.hostname, port: Number(proxy.port) });
  socket.on("error", () => {});
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => socket.write([`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`, "", ""].join("\r\n")));
    socket.once("data", (chunk: Buffer) => {
      const statusLine = chunk.toString("latin1").split("\r\n")[0];
      if (statusLine.startsWith("HTTP/1.1 200 ")) resolve();
      else reject(new Error(`Tunnel refused: ${statusLine}`));
    });
    socket.once("close", () => reject(new Error("Tunnel closed before a status line.")));
  });
  return socket;
}
