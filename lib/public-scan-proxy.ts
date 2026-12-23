import dns from "node:dns/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import net from "node:net";
import { type Duplex, type Readable, type Writable } from "node:stream";
import { addressComparison, isPublicIpAddressCompared } from "./address-kernel-comparison";
import { RESPONSE_BYTE_CAPTURE_LOSS_DETAIL } from "./capture-loss-detail-contract";
import { isIpAddress, normalizeHostname } from "./ip-safety";
import { PublicScanError } from "./public-errors";
import { assertPublicHttpUrlShape, isAuthoritativeDnsFailure } from "./url-safety";

export type ResolvedHostAddress = {
  address: string;
  family: number;
};

export type ResolvePublicHost = (hostname: string) => Promise<ResolvedHostAddress[]>;

export type BlockedProxyTarget = {
  target: string;
  /**
   * Why the proxy refused or failed the connection. Consumers word user-facing
   * copy from this: only "non-public-address" is a private/local-network guard
   * block. "name-not-found" is the resolver's authoritative answer that the
   * name has no address (getaddrinfo ENOTFOUND or ENODATA, or an empty
   * answer), the same reading the scan target check gives it;
   * "resolution-failed" is every other DNS failure, a failure of the resolver
   * itself (EAI_AGAIN, a lookup abandoned at its backstop, anything else),
   * which proves nothing about the name. "upstream-failed" is an
   * ordinary TCP or HTTP-client failure (the host may simply be down; a
   * refusal, reset or timeout on the network between, or from an outage of
   * the scanner's own egress, records the same), "local-upstream-failure" a
   * socket error the scanner's own host raised for the upstream connection
   * (LOCAL_UPSTREAM_ERROR_CODES), which says nothing about the site,
   * "invalid-upstream-response" an upstream response that cannot be safely
   * reflected, "blocked-port" the standard-ports policy, "upgrade-blocked"
   * the WebSocket-proxying refusal, "resource-limit" the independent proxy
   * traffic bound, and "invalid-target" a malformed proxy request. None of
   * those prove a private-network target and must never be described as one.
   */
  reason:
    | "invalid-target"
    | "non-public-address"
    | "name-not-found"
    | "resolution-failed"
    | "request-header-limit"
    | "blocked-port"
    | "upgrade-blocked"
    | "upstream-failed"
    | "local-upstream-failure"
    | "invalid-upstream-response"
    | "resource-limit";
};

/**
 * Upstream socket errors the scanner's own host raises: it ran out of file
 * descriptors, buffers or memory, had no local address or port to bind, or
 * its own policy refused the socket. They are recorded as
 * "local-upstream-failure", never as the site's "upstream-failed". Routing
 * errors (ENETUNREACH, EHOSTUNREACH) and the remote side's refusals, resets
 * and timeouts stay "upstream-failed": a dead host or a router on the path
 * produces them too, and an outage of the scanner's own network is what the
 * sweep's separate egress probe checks after every answer. These errors
 * arise inside the scanner's process, where that probe cannot see them.
 */
export const LOCAL_UPSTREAM_ERROR_CODES: ReadonlySet<string> = new Set([
  "EMFILE",
  "ENFILE",
  "ENOBUFS",
  "ENOMEM",
  "EADDRNOTAVAIL",
  "EADDRINUSE",
  "EACCES",
  "EPERM"
]);

function upstreamFailureReason(error: unknown): "upstream-failed" | "local-upstream-failure" {
  const code =
    error !== null && typeof error === "object" && "code" in error ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && LOCAL_UPSTREAM_ERROR_CODES.has(code) ? "local-upstream-failure" : "upstream-failed";
}

export type PublicScanProxy = {
  server: string;
  blockedTargets: BlockedProxyTarget[];
  /**
   * Target-free snapshots of the independent downstream and upload budgets.
   * They are deliberately shaped so the measurement kernel can turn each
   * `captureLoss` into request-family quality facts without persisting URLs.
   */
  getDiagnostics: () => PublicScanProxyDiagnostics;
  /**
   * Whether the traffic budget would admit a new transaction to this target
   * now: a transaction is left, and the target is one the scan already
   * reached or a distinct-host slot is free. Claims nothing.
   */
  admitsTarget: (target: URL) => boolean;
  close: () => Promise<void>;
};

// Distinct from the 1,000-request routing/recording budget. These two limits
// used to share `request-capture`, so the measurement kernel merged their loss
// counts and the public reader could not tell a count ceiling from a 64 MiB
// response-byte ceiling without parsing a warning sentence.
export const PUBLIC_SCAN_PROXY_RESPONSE_BYTE_BUDGET_NAME = RESPONSE_BYTE_CAPTURE_LOSS_DETAIL;
export const DEFAULT_PUBLIC_SCAN_PROXY_RESPONSE_BYTE_LIMIT = 64 * 1024 * 1024;
export const MAX_PUBLIC_SCAN_PROXY_RESPONSE_BYTE_LIMIT = 128 * 1024 * 1024;
export const PUBLIC_SCAN_PROXY_UPLOAD_BYTE_BUDGET_NAME = "request-upload" as const;
export const DEFAULT_PUBLIC_SCAN_PROXY_UPLOAD_BYTE_LIMIT = 16 * 1024 * 1024;
export const MAX_PUBLIC_SCAN_PROXY_UPLOAD_BYTE_LIMIT = 128 * 1024 * 1024;
export const PUBLIC_SCAN_PROXY_TRAFFIC_BUDGET_NAME = "proxy-traffic" as const;
export const DEFAULT_PUBLIC_SCAN_PROXY_TRANSACTION_LIMIT = 2_000;
export const MAX_PUBLIC_SCAN_PROXY_TRANSACTION_LIMIT = 4_000;
export const DEFAULT_PUBLIC_SCAN_PROXY_UNIQUE_TARGET_LIMIT = 256;
export const MAX_PUBLIC_SCAN_PROXY_UNIQUE_TARGET_LIMIT = 1_000;
export const MAX_RECORDED_PROXY_BLOCKS = 100;
/**
 * Backstop for one proxy DNS lookup, not a product timeout.
 *
 * resolv.conf(5): the system resolver waits `timeout` (default 5 s) for a
 * name server before trying the next, makes `attempts` (default 2) rounds, and
 * uses at most MAXNS (3) name servers, so a default-configured resolver
 * answers or fails on its own within about 30 s. This sits one more timeout
 * past that, so it only ends a lookup that outlived the resolver's own
 * schedule (one that never returns, or waited on a saturated libuv pool) and
 * never turns a slow answer into a refusal. The 5 s preflight bound in
 * url-safety.ts is deliberately not reused: it is a fail-fast timeout for the
 * scanned URL, and the resolver only retries after 5 s, so a subresource whose
 * first query was dropped would be refused here where it loads today.
 */
export const PUBLIC_SCAN_PROXY_DNS_LOOKUP_TIMEOUT_MS = 35_000;
const TCP_CONNECT_MS = 12_000;
const UPSTREAM_IDLE_MS = 30_000;
const PROXY_HEADER_BYTES = 256 * 1024;
class IdleExpiry extends Error { readonly code = "ETIMEDOUT"; }

type PublicScanProxyByteBudgetName =
  | typeof PUBLIC_SCAN_PROXY_RESPONSE_BYTE_BUDGET_NAME
  | typeof PUBLIC_SCAN_PROXY_UPLOAD_BYTE_BUDGET_NAME;

export type PublicScanProxyCaptureLoss<Name extends PublicScanProxyByteBudgetName = PublicScanProxyByteBudgetName> = {
  family: "requests";
  phaseId: null;
  kind: "cap";
  /** Number of streams refused or truncated after this shared cap. */
  count: number;
  detail: Name;
};

export type PublicScanProxyDiagnostics = {
  /**
   * Uncapped, target-free count. `blockedTargets` is a bounded examples list,
   * so evidence-quality decisions must use this diagnostic instead.
   */
  invalidUpstreamResponseCount: number;
  /** Target-free cumulative counts. The capped examples can stop growing. */
  blockedTargetCounts?: Partial<Record<BlockedProxyTarget["reason"], number>>;
  trafficBudget: {
    name: typeof PUBLIC_SCAN_PROXY_TRAFFIC_BUDGET_NAME;
    family: "requests";
    transactionLimit: number;
    transactionsSeen: number;
    uniqueTargetLimit: number;
    uniqueTargetsSeen: number;
    captureLoss: {
      family: "requests";
      phaseId: null;
      kind: "cap";
      count: number;
      detail: typeof PUBLIC_SCAN_PROXY_TRAFFIC_BUDGET_NAME;
    } | null;
  };
  responseByteBudget: {
    name: typeof PUBLIC_SCAN_PROXY_RESPONSE_BYTE_BUDGET_NAME;
    family: "requests";
    limitBytes: number;
    /** Normalized HTTP status line, headers and body plus raw upstream CONNECT bytes. */
    forwardedBytes: number;
    remainingBytes: number;
    /** The cap was reached; capture loss exists only when a stream was cut. */
    limitReached: boolean;
    captureLoss: PublicScanProxyCaptureLoss<typeof PUBLIC_SCAN_PROXY_RESPONSE_BYTE_BUDGET_NAME> | null;
  };
  uploadByteBudget: {
    name: typeof PUBLIC_SCAN_PROXY_UPLOAD_BYTE_BUDGET_NAME;
    family: "requests";
    limitBytes: number;
    /** Normalized HTTP request line, headers and body plus raw client-to-upstream CONNECT bytes. */
    forwardedBytes: number;
    remainingBytes: number;
    /** The cap was reached; capture loss exists only when a stream was cut. */
    limitReached: boolean;
    captureLoss: PublicScanProxyCaptureLoss<typeof PUBLIC_SCAN_PROXY_UPLOAD_BYTE_BUDGET_NAME> | null;
  };
};

type PinnedTarget = {
  protocol: "http:" | "https:";
  alternatives?: readonly ResolvedHostAddress[];
  hostname: string;
  port: number;
  address: string;
  family: number;
};

export type AllowedLoopbackTarget = Readonly<{
  hostname: string;
  port: number;
}>;

type StartPublicScanProxyOptions = {
  allowNonStandardPortsForTests?: boolean;
  /**
   * Explicitly allow proxying to ONE exact loopback target (host + port) for
   * local staging scans (`--allow-loopback`), while keeping the public-address
   * policy enforced for every other host, port, and subresource.
   */
  allowedLoopbackTarget?: AllowedLoopbackTarget;
  /**
   * Production callers should use the fixed default. A bounded override keeps
   * socket tests small and permits a lower deployment cap without allowing a
   * caller to disable the resource bound.
   */
  responseByteLimitBytes?: number;
  /** Test/deployment override with the same non-disableable bound as responses. */
  uploadByteLimitBytes?: number;
  /**
   * Bounds proxy transactions, including traffic Playwright routing misses.
   * Plain HTTP requests count individually; an HTTPS CONNECT tunnel counts as
   * one transaction because its encrypted logical requests are not visible to
   * this proxy. Aggregate byte limits still bound every tunnel.
   */
  transactionLimit?: number;
  /** Bounds DNS/connect fan-out and the successful target cache. */
  uniqueTargetLimit?: number;
  /** Test override that can only shorten the per-lookup DNS backstop. */
  dnsLookupTimeoutMs?: number;
  /** Test overrides can shorten but cannot extend these backstops. */
  connectTimeoutMs?: number;
  idleTimeoutMs?: number;
  resolveHost?: ResolvePublicHost;
  /** Routes an already validated, pinned target in deterministic socket tests. */
  connectUpstreamForTests?: (target: Readonly<PinnedTarget>) => net.Socket;
  /**
   * Test seam UNDER the production dial rather than in place of it: receives
   * the exact socket options defaultConnectUpstream builds from a pinned
   * target. connectUpstreamForTests replaces that function wholesale, so no
   * test through it can observe whether the verified address or the hostname
   * is what production hands to net.connect.
   */
  dialUpstreamForTests?: UpstreamDialer;
};

type UpstreamDialer = (options: net.TcpNetConnectOpts) => net.Socket;

const DEFAULT_HTTP_PORT = 80;
const DEFAULT_HTTPS_PORT = 443;

function isLoopbackIpLiteral(address: string): boolean {
  const normalized = normalizeHostname(address);
  if (normalized === "::1") return true;
  if (/^::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized)) {
    return net.isIPv4(normalized.slice("::ffff:".length));
  }
  return net.isIPv4(normalized) && normalized.startsWith("127.");
}

function normalizeAllowedLoopbackTarget(
  target: AllowedLoopbackTarget | undefined
): AllowedLoopbackTarget | undefined {
  if (!target) return undefined;
  const hostname = normalizeHostname(target.hostname);
  const isAllowedLoopbackHost = hostname === "localhost" || isLoopbackIpLiteral(hostname);
  if (!isAllowedLoopbackHost) {
    throw new Error(`allowedLoopbackTarget must be a loopback host, got ${target.hostname}`);
  }
  if (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535) {
    throw new Error(`allowedLoopbackTarget port must be 1..65535, got ${target.port}`);
  }
  return { hostname, port: target.port };
}

export async function startPublicScanProxy(options: StartPublicScanProxyOptions = {}): Promise<PublicScanProxy> {
  const allowedLoopbackTarget = normalizeAllowedLoopbackTarget(options.allowedLoopbackTarget);
  const pendingLookupDeadlines = new Set<ReturnType<typeof setTimeout>>();
  const resolveHost = resolveHostWithinDeadline(
    options.resolveHost ?? defaultResolveHost,
    normalizeDnsLookupTimeout(options.dnsLookupTimeoutMs),
    pendingLookupDeadlines
  );
  const blockedTargets: BlockedProxyTarget[] = [];
  const pinnedTargets = new Map<string, Promise<PinnedTarget>>();
  const sockets = new Set<Duplex>();
  const responseByteBudget = new AggregateByteBudget(
    PUBLIC_SCAN_PROXY_RESPONSE_BYTE_BUDGET_NAME,
    normalizeResponseByteLimit(options.responseByteLimitBytes)
  );
  const uploadByteBudget = new AggregateByteBudget(
    PUBLIC_SCAN_PROXY_UPLOAD_BYTE_BUDGET_NAME,
    normalizeUploadByteLimit(options.uploadByteLimitBytes)
  );
  const trafficBudget = new ProxyTrafficBudget(
    normalizeTransactionLimit(options.transactionLimit),
    normalizeUniqueTargetLimit(options.uniqueTargetLimit)
  );
  const blockedTargetCounts: NonNullable<PublicScanProxyDiagnostics["blockedTargetCounts"]> = {};
  const dialUpstream: UpstreamDialer = options.dialUpstreamForTests ?? net.connect;
  const rawConnectUpstream =
    options.connectUpstreamForTests ?? ((target: Readonly<PinnedTarget>) => defaultConnectUpstream(target, dialUpstream));
  const connectMs = normalizePositiveBoundedLimit(options.connectTimeoutMs ?? TCP_CONNECT_MS, TCP_CONNECT_MS, "connect time");
  const idleMs = normalizePositiveBoundedLimit(options.idleTimeoutMs ?? UPSTREAM_IDLE_MS, UPSTREAM_IDLE_MS, "idle time");
  let closing = false;
  const connectUpstream = (target: Readonly<PinnedTarget>, budgetMs = connectMs): net.Socket => {
    const socket = rawConnectUpstream(target);
    trackSocket(socket, sockets);
    const expire = () => socket.destroy(Object.assign(new Error("Proxy upstream timeout"), { code: "ETIMEDOUT" }));
    const timer = setTimeout(expire, budgetMs);
    timer.unref();
    socket.once("close", () => clearTimeout(timer));
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.setTimeout?.(idleMs, () => socket.destroy(new IdleExpiry("Proxy idle timeout")));
    });
    if (closing) socket.destroy();
    return socket;
  };

  const state: ProxyState = {
    allowNonStandardPorts: options.allowNonStandardPortsForTests === true,
    allowedLoopbackTarget, resolveHost, blockedTargets, blockedTargetCounts, pinnedTargets,
    trafficBudget, responseByteBudget, uploadByteBudget, connectUpstream, connectMs
  };
  const server = http.createServer({ maxHeaderSize: PROXY_HEADER_BYTES }, (request, response) => {
    handleHttpProxyRequest(request, response, state).catch(() => {
      if (!response.destroyed) response.destroy();
    });
  });

  // Node's default 431 would look like a response from the website.
  server.on("clientError", (error, socket) => {
    if ((error as NodeJS.ErrnoException).code === "HPE_HEADER_OVERFLOW") {
      recordBlockedTarget(state, "unknown", "request-header-limit");
    }
    socket.destroy();
  });

  server.on("connect", (request, socket, head) => {
    handleHttpsConnect(request, socket, head, state).catch(() => {
      if (!socket.destroyed) socket.destroy();
    });
  });

  server.on("upgrade", (request, socket) => handleUpgradeRequest(request, socket, state));

  server.on("connection", (socket) => trackSocket(socket, sockets));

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

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Public scan proxy did not bind a TCP port.");
  }

  return {
    server: `http://127.0.0.1:${address.port}`,
    blockedTargets,
    getDiagnostics: () => ({
      invalidUpstreamResponseCount: blockedTargetCounts["invalid-upstream-response"] ?? 0,
      blockedTargetCounts: { ...blockedTargetCounts },
      trafficBudget: trafficBudget.snapshot(),
      responseByteBudget: responseByteBudget.snapshot(),
      uploadByteBudget: uploadByteBudget.snapshot()
    }),
    admitsTarget: (target) => trafficBudget.wouldAdmit(target),
    close: async () => {
      closing = true;
      // The proxy lives for one scan, so this is what clamps a lookup deadline
      // to the scan budget: none fires, or records a block, after the scan.
      for (const timer of pendingLookupDeadlines) clearTimeout(timer);
      pendingLookupDeadlines.clear();
      const serverClosed = new Promise<void>((resolve) => server.close(() => resolve()));
      for (const socket of sockets) socket.destroy();
      await serverClosed;
    }
  };
}

function hasTransferCapacity(state: ProxyState) {
  for (const budget of [state.responseByteBudget, state.uploadByteBudget]) {
    if (!budget.hasCapacity()) {
      budget.recordCaptureLoss();
      return false;
    }
  }
  return true;
}

// Count normalized start lines, fields and terminating CRLF without
// retaining values. Chunk framing and transport overhead are excluded.
function headerBytes(firstLine: string, fields: http.OutgoingHttpHeaders) {
  let bytes = firstLine.length + 4;
  for (const [name, values] of Object.entries(fields)) {
    if (values === undefined) continue;
    for (const value of Array.isArray(values) ? values : [values]) bytes += name.length + 4 + String(value).length;
  }
  return bytes;
}

async function handleHttpProxyRequest(
  request: IncomingMessage,
  response: ServerResponse,
  state: ProxyState
): Promise<void> {
  const targetUrl = parseHttpProxyUrl(request);
  if (!state.trafficBudget.claim(targetUrl)) {
    recordBlockedTarget(state, targetUrl ? safeTargetLabel(targetUrl) : "unknown", "resource-limit");
    response.destroy();
    return;
  }
  if (!targetUrl || targetUrl.protocol !== "http:") {
    recordBlockedTarget(state, request.url ?? "unknown", "invalid-target");
    response.destroy();
    return;
  }

  if (!hasTransferCapacity(state)) {
    response.destroy();
    return;
  }

  let target: PinnedTarget;
  try {
    target = await getPinnedTarget(targetUrl, state);
  } catch (error) {
    recordBlockedTarget(state, safeTargetLabel(targetUrl), blockedReasonFromError(error));
    response.destroy();
    return;
  }

  if (response.destroyed || request.socket.destroyed) return;
  const path = `${targetUrl.pathname}${targetUrl.search}`;
  const headers = proxyRequestHeaders(request.headers, targetUrl.host);
  if (!hasTransferCapacity(state) ||
      !state.uploadByteBudget.claimHeaders(headerBytes(`${request.method} ${path} HTTP/1.1`, headers))) {
    response.destroy();
    return;
  }
  let uploadCapped = false;
  let upstreamOutcomeRecorded = false;
  const recordUpstreamFailure = (error: unknown) => {
    if (uploadCapped || upstreamOutcomeRecorded) return;
    upstreamOutcomeRecorded = true;
    recordBlockedTarget(state, safeTargetLabel(targetUrl), upstreamFailureReason(error));
  };
  const recordInvalidUpstreamResponse = () => {
    if (upstreamOutcomeRecorded) return;
    upstreamOutcomeRecorded = true;
    recordBlockedTarget(state, safeTargetLabel(targetUrl), "invalid-upstream-response");
  };

  let connection: net.Socket;
  try {
    connection = await dialPinned(target, state, request.socket);
  } catch (error) {
    if (!response.destroyed && !request.socket.destroyed) recordUpstreamFailure(error);
    response.destroy();
    return;
  }
  if (response.destroyed || request.socket.destroyed) {
    connection.destroy();
    return;
  }
  const upstream = http.request(
    {
      maxHeaderSize: PROXY_HEADER_BYTES,
      host: target.address,
      port: target.port,
      family: target.family,
      method: request.method,
      path,
      headers,
      createConnection: () => connection
    },
    (upstreamResponse) => {
      if (!state.responseByteBudget.hasCapacity()) {
        state.responseByteBudget.recordCaptureLoss();
        upstreamResponse.destroy();
        response.destroy();
        return;
      }
      if (!isValidPublicScanProxyUpstreamStatusLine(upstreamResponse.statusCode, upstreamResponse.statusMessage)) {
        recordInvalidUpstreamResponse();
        upstreamResponse.destroy();
        response.destroy();
        return;
      }
      const statusLine = `HTTP/${upstreamResponse.httpVersion} ${upstreamResponse.statusCode} ${upstreamResponse.statusMessage ?? ""}`;
      if (!state.responseByteBudget.claimHeaders(headerBytes(statusLine, upstreamResponse.headersDistinct))) {
        upstreamResponse.destroy();
        response.destroy();
        return;
      }
      try {
        response.writeHead(upstreamResponse.statusCode, upstreamResponse.statusMessage, upstreamResponse.headers);
      } catch {
        // Node's client parser is deliberately more permissive than its server
        // writer. Keep any future parser/writer mismatch inside this request so
        // hostile upstream metadata cannot escape the callback or leak sockets.
        recordInvalidUpstreamResponse();
        upstreamResponse.destroy();
        response.destroy();
        return;
      }
      pipeWithinResponseByteBudget(upstreamResponse, response, state.responseByteBudget);
    }
  );

  response.once("close", () => {
    if (!response.writableFinished) upstream.destroy();
  });
  upstream.on("error", (error) => {
    if (response.destroyed) return;
    if (isHttpParserError(error)) {
      recordInvalidUpstreamResponse();
    } else {
      recordUpstreamFailure(error);
    }
    if (!response.destroyed) response.destroy();
  });

  // A 101 response is surfaced as `upgrade`, not through the response callback
  // or the request's error path. This HTTP proxy does not support switching an
  // ordinary request to an arbitrary upstream protocol, so close both sides
  // explicitly instead of leaving the downstream request open until teardown.
  upstream.once("upgrade", (_upstreamResponse, upstreamSocket) => {
    recordInvalidUpstreamResponse();
    upstreamSocket.destroy();
    if (!response.destroyed) response.destroy();
  });

  pipeWithinByteBudget(request, upstream, state.uploadByteBudget, undefined, () => {
    uploadCapped = true;
  });
}

const VALID_UPSTREAM_STATUS_MESSAGE = /^[\t\x20-\x7e\x80-\xff]*$/;

/**
 * Incoming HTTP accepts some status metadata that ServerResponse.writeHead
 * refuses. Validate at that narrower boundary before reflecting upstream data.
 */
export function isValidPublicScanProxyUpstreamStatusLine(
  statusCode: number | undefined,
  statusMessage: string | undefined
): statusCode is number {
  return (
    Number.isInteger(statusCode) &&
    (statusCode as number) >= 100 &&
    (statusCode as number) <= 999 &&
    (statusMessage === undefined || VALID_UPSTREAM_STATUS_MESSAGE.test(statusMessage))
  );
}

function isHttpParserError(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  return typeof error.code === "string" && error.code.startsWith("HPE_");
}

async function handleHttpsConnect(
  request: IncomingMessage,
  clientSocket: Duplex,
  head: Buffer,
  state: ProxyState
): Promise<void> {
  // FIRST, before any budget check, refusal, or await. Node removes its own
  // 'error' listener before emitting 'connect', so until something re-attaches
  // one an ordinary client reset is an unhandled 'error' event, which Node
  // turns into an uncaughtException and the process exits. Chromium resets
  // proxy sockets as a matter of course (cancelled fetch, navigated-away
  // iframe, aborted scan), and every early return below plus the DNS await
  // used to run with no listener attached, so a routine reset in that window
  // took down the whole scanner container.
  clientSocket.on("error", () => clientSocket.destroy());
  // Node hands off CONNECT before DNS or the dial has settled. Stop an
  // abandoned dial here, then let the pipes own normal half-closes.

  const abandon = () => {

    if (!clientSocket.destroyed) clientSocket.destroy();
  };
  clientSocket.once("end", abandon);
  clientSocket.once("close", abandon);
  clientSocket.read(0);

  const targetUrl = parseConnectUrl(request.url ?? "");
  if (!state.trafficBudget.claim(targetUrl)) {
    recordBlockedTarget(state, targetUrl ? safeTargetLabel(targetUrl) : request.url ?? "unknown", "resource-limit");
    closeTunnel(clientSocket, 509);
    return;
  }
  if (!targetUrl) {
    recordBlockedTarget(state, request.url ?? "unknown", "invalid-target");
    closeTunnel(clientSocket, 400);
    return;
  }

  if (!hasTransferCapacity(state)) {
    closeTunnel(clientSocket, 509);
    return;
  }

  let target: PinnedTarget;
  try {
    target = await getPinnedTarget(targetUrl, state);
  } catch (error) {
    recordBlockedTarget(state, safeTargetLabel(targetUrl), blockedReasonFromError(error));
    closeTunnel(clientSocket, 403);
    return;
  }

  if (clientSocket.destroyed || clientSocket.readableEnded) return;
  if (!hasTransferCapacity(state)) {
    closeTunnel(clientSocket, 509);
    return;
  }
  let upstream: net.Socket;
  try {
    upstream = await dialPinned(target, state, clientSocket);
  } catch (error) {
    if (!clientSocket.destroyed) {
      recordBlockedTarget(state, safeTargetLabel(targetUrl), upstreamFailureReason(error));
      closeTunnel(clientSocket, 502);
    }
    return;
  }
  clientSocket.off("close", abandon);
  clientSocket.off("end", abandon);
  if (clientSocket.destroyed || clientSocket.readableEnded) {
    upstream.destroy();
    return;
  }
  if (!hasTransferCapacity(state)) {
    upstream.destroy();
    closeTunnel(clientSocket, 509);
    return;
  }
  let uploadCapped = false;
  upstream.once("error", (error) => {
    if (!uploadCapped && !clientSocket.destroyed && !(error instanceof IdleExpiry)) {
      recordBlockedTarget(state, safeTargetLabel(targetUrl), upstreamFailureReason(error));
    }
    // Never inject a second HTTP status into an established TLS tunnel.
    clientSocket.destroy();
  });
  clientSocket.once("error", () => upstream.destroy());
  clientSocket.write("HTTP/1.1 200 Connection Established\r\nConnection: keep-alive\r\n\r\n");
  pipeWithinResponseByteBudget(upstream, clientSocket, state.responseByteBudget);
  // The CONNECT parser may already have read the first tunnel bytes.
  pipeWithinByteBudget(clientSocket, upstream, state.uploadByteBudget, head, () => {
    uploadCapped = true;
  });
}

function handleUpgradeRequest(request: IncomingMessage, socket: Duplex, state: ProxyState): void {
  // Same reason as the CONNECT handler: 'upgrade' is emitted with no 'error'
  // listener on the socket, and this refusal path never attached one at all.
  socket.on("error", () => socket.destroy());

  // A deliberate policy refusal (plaintext WebSocket proxying is unsupported),
  // not a malformed request and not a private-network block.
  const targetUrl = parseUpgradeProxyUrl(request);
  if (!state.trafficBudget.claim(targetUrl)) {
    recordBlockedTarget(state, targetUrl ? safeTargetLabel(targetUrl) : request.url ?? "unknown", "resource-limit");
    closeTunnel(socket, 509);
    return;
  }
  recordBlockedTarget(state, targetUrl ? safeTargetLabel(targetUrl) : request.url ?? "unknown", "upgrade-blocked");
  closeTunnel(socket, 400);
}

type ProxyState = {
  allowNonStandardPorts: boolean;
  allowedLoopbackTarget?: AllowedLoopbackTarget;
  resolveHost: ResolvePublicHost;
  blockedTargets: BlockedProxyTarget[];
  pinnedTargets: Map<string, Promise<PinnedTarget>>;
  trafficBudget: ProxyTrafficBudget;
  blockedTargetCounts: NonNullable<PublicScanProxyDiagnostics["blockedTargetCounts"]>;
  responseByteBudget: AggregateByteBudget<typeof PUBLIC_SCAN_PROXY_RESPONSE_BYTE_BUDGET_NAME>;
  uploadByteBudget: AggregateByteBudget<typeof PUBLIC_SCAN_PROXY_UPLOAD_BYTE_BUDGET_NAME>;
  connectMs: number;
  connectUpstream: (target: Readonly<PinnedTarget>, budgetMs: number) => net.Socket;
};

async function getPinnedTarget(targetUrl: URL, state: ProxyState): Promise<PinnedTarget> {
  const hostname = normalizeHostname(targetUrl.hostname);
  const port = targetUrl.port ? Number(targetUrl.port) : defaultPort(targetUrl.protocol);
  const cacheKey = `${targetUrl.protocol}//${hostname}:${port}`;
  let pinnedTarget = state.pinnedTargets.get(cacheKey);

  if (!pinnedTarget) {
    const pendingTarget = resolvePinnedTarget(targetUrl, hostname, port, state);
    pinnedTarget = pendingTarget.catch((error) => {
      // A lookup abandoned at its deadline still holds a resolver thread, so
      // its refusal stays pinned instead of starting another lookup for the
      // same host on another thread. Every other failure may be retried.
      const lookupAbandoned = error instanceof ProxyTargetBlockedError && error.lookupAbandoned;
      if (!lookupAbandoned && state.pinnedTargets.get(cacheKey) === pinnedTarget) {
        state.pinnedTargets.delete(cacheKey);
      }
      throw error;
    });
    state.pinnedTargets.set(cacheKey, pinnedTarget);
  }

  return pinnedTarget;
}

/**
 * Typed pin failure, so the recorded block reason distinguishes a private/local
 * target (a guard block) from a DNS or policy failure (which proves nothing
 * about the target's network location).
 */
class ProxyTargetBlockedError extends Error {
  constructor(
    readonly reason: BlockedProxyTarget["reason"],
    readonly lookupAbandoned = false
  ) {
    super(`Proxy target blocked: ${reason}`);
  }
}

class ProxyDnsLookupTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Proxy DNS lookup exceeded its ${timeoutMs} ms backstop.`);
  }
}

function blockedReasonFromError(error: unknown): BlockedProxyTarget["reason"] {
  return error instanceof ProxyTargetBlockedError ? error.reason : "invalid-target";
}

async function resolvePinnedTarget(
  targetUrl: URL,
  hostname: string,
  port: number,
  state: ProxyState
): Promise<PinnedTarget> {
  // Explicitly allow ONE target loopback host+port (for CLI --allow-loopback)
  // before the public-address check, while keeping every other loopback port
  // and private address blocked.
  if (
    state.allowedLoopbackTarget &&
    hostname === state.allowedLoopbackTarget.hostname &&
    port === state.allowedLoopbackTarget.port
  ) {
    let loopbackAddresses: ResolvedHostAddress[];
    if (isIpAddress(hostname)) {
      loopbackAddresses = [{ address: hostname, family: hostname.includes(":") ? 6 : 4 }];
    } else {
      try {
        loopbackAddresses = await state.resolveHost(hostname);
      } catch (error) {
        if (error instanceof ProxyDnsLookupTimeoutError) {
          throw new ProxyTargetBlockedError("resolution-failed", true);
        }
        throw new ProxyTargetBlockedError(isAuthoritativeDnsFailure(error) ? "name-not-found" : "resolution-failed");
      }
    }
    if (loopbackAddresses.length === 0) {
      throw new ProxyTargetBlockedError("name-not-found");
    }
    if (!loopbackAddresses.every(({ address }) => isLoopbackIpLiteral(address))) {
      throw new ProxyTargetBlockedError("non-public-address");
    }
    const candidates: PinnedTarget[] = [];
    for (const { address } of loopbackAddresses) {
      const literal = normalizeHostname(address);
      const family = net.isIP(literal);
      if (family === 0) throw new ProxyTargetBlockedError("resolution-failed");
      candidates.push({
        protocol: targetUrl.protocol as "http:" | "https:",
        hostname,
        port,
        address: literal,
        family
      });
    }
    return { ...candidates[0], alternatives: candidates.slice(1, 4) };
  }

  // The hostname-shape policy (localhost, .local/.internal, private-address
  // literals) applies to every target; the standard-port rule is checked
  // separately so its refusal is never recorded as a private-address block.
  try {
    assertPublicHttpUrlShape(urlWithoutPort(targetUrl.protocol, hostname));
  } catch (error) {
    throw new ProxyTargetBlockedError(
      error instanceof PublicScanError && error.status === 503 ? "local-upstream-failure" : "non-public-address"
    );
  }
  if (!state.allowNonStandardPorts && targetUrl.port) {
    throw new ProxyTargetBlockedError("blocked-port");
  }

  let addresses: ResolvedHostAddress[];
  if (isIpAddress(hostname)) {
    addresses = [{ address: hostname, family: hostname.includes(":") ? 6 : 4 }];
  } else {
    try {
      addresses = await state.resolveHost(hostname);
    } catch (error) {
      if (error instanceof ProxyDnsLookupTimeoutError) {
        throw new ProxyTargetBlockedError("resolution-failed", true);
      }
      throw new ProxyTargetBlockedError(isAuthoritativeDnsFailure(error) ? "name-not-found" : "resolution-failed");
    }
  }

  if (addresses.length === 0) {
    throw new ProxyTargetBlockedError("name-not-found");
  }

  if (!addresses.every(({ address }) => isPublicIpAddressCompared(address, "proxy-connect-addresses"))) {
    throw new ProxyTargetBlockedError(addressComparison.available() ? "non-public-address" : "local-upstream-failure");
  }

  // Pin the literal the public check read, never the string it was handed.
  // That check reads an address through a trailing dot, brackets and letter
  // case, and net.connect resolves any host that is not an address literal:
  // "8.8.8.8." passes the check and would then be looked up a second time,
  // with nobody checking that answer. A string Node does not read as an
  // address at all is refused for the same reason, as a resolver failure,
  // which claims nothing about the target.
  const verified: ResolvedHostAddress[] = [];
  for (const { address } of addresses) {
    const literal = normalizeHostname(address);
    const family = net.isIP(literal);
    if (family === 0) throw new ProxyTargetBlockedError("resolution-failed");
    if (verified.length < 4 && !verified.some(item => item.address === literal)) {
      verified.push({ address: literal, family });
    }
  }
  return {
    protocol: targetUrl.protocol as "http:" | "https:",
    hostname, port, ...verified[0], alternatives: verified.slice(1)
  };
}

/** Select from the single verified DNS answer before handing over any
 * request bytes. No retry after connect, so a POST cannot be replayed.
 * All attempts share one deadline. Keep the first success for later dials. */
async function dialPinned(target: PinnedTarget, state: ProxyState, client: Duplex): Promise<net.Socket> {
  const deadline = performance.now() + state.connectMs;
  const candidates = [{ address: target.address, family: target.family }, ...(target.alternatives ?? [])];
  for (const [index, candidate] of candidates.entries()) {
    const remaining = deadline - performance.now();
    if (client.destroyed || remaining <= 0) break;
    const socket = state.connectUpstream(
      { protocol: target.protocol, hostname: target.hostname, port: target.port, ...candidate },
      Math.max(1, Math.floor(remaining / (candidates.length - index)))
    );
    const cancel = () => socket.destroy();
    client.once("close", cancel);
    try {
      await new Promise<void>((resolve, reject) => {
        const closed = () => reject(new Error("Connection closed before establishment"));
        const failed = (error: Error) => reject(error);
        socket.once("close", closed);
        socket.once("error", failed);
        socket.once("connect", () => {
          socket.off("close", closed);
          socket.off("error", failed);
          resolve();
        });
      });
      if (target.alternatives) {
        target.address = candidate.address;
        target.family = candidate.family;
        delete target.alternatives;
      }
      return socket;
    } catch (error) {
      socket.destroy();
      if (client.destroyed || index === candidates.length - 1 || upstreamFailureReason(error) === "local-upstream-failure") throw error;
    } finally {
      client.off("close", cancel);
    }
  }
  throw new Error("Connection cancelled or timed out");
}

function urlWithoutPort(protocol: string, hostname: string): URL {
  return new URL(`${protocol}//${hostForUrl(hostname)}/`);
}

function hostForUrl(hostname: string): string {
  return hostname.includes(":") ? `[${hostname}]` : hostname;
}

function parseHttpProxyUrl(request: IncomingMessage): URL | null {
  if (!request.url) return null;

  try {
    if (/^https?:\/\//i.test(request.url)) {
      return new URL(request.url);
    }

    const host = request.headers.host;
    if (!host) return null;
    return new URL(`http://${host}${request.url}`);
  } catch {
    return null;
  }
}

function parseConnectUrl(value: string): URL | null {
  try {
    const parsed = new URL(`https://${value}`);
    if (parsed.port && parsed.port !== String(DEFAULT_HTTPS_PORT)) {
      return parsed;
    }
    return new URL(`https://${parsed.hostname}/`);
  } catch {
    return null;
  }
}

function parseUpgradeProxyUrl(request: IncomingMessage): URL | null {
  if (!request.url) return null;

  try {
    if (/^wss?:\/\//i.test(request.url)) {
      return new URL(request.url);
    }

    const host = request.headers.host;
    if (!host) return null;
    return new URL(`ws://${host}${request.url}`);
  } catch {
    return null;
  }
}

function proxyRequestHeaders(headers: IncomingMessage["headers"], host: string): http.OutgoingHttpHeaders {
  const forwarded: http.OutgoingHttpHeaders = { ...headers, host, connection: "close" };
  delete forwarded["proxy-authorization"];
  delete forwarded["proxy-connection"];
  return forwarded;
}

function closeTunnel(socket: Duplex, status: 400 | 403 | 502 | 509): void {
  if (socket.destroyed) return;
  const message =
    status === 400
      ? "Bad Request"
      : status === 403
        ? "Forbidden"
        : status === 502
          ? "Bad Gateway"
          : "Bandwidth Limit Exceeded";
  socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\n\r\n`, () => socket.destroy());
}

function recordBlockedTarget(
  { blockedTargets, blockedTargetCounts }: ProxyState,
  target: string,
  reason: BlockedProxyTarget["reason"]
): void {
  blockedTargetCounts[reason] = (blockedTargetCounts[reason] ?? 0) + 1;
  const entry = { target, reason };
  if (blockedTargets.length < MAX_RECORDED_PROXY_BLOCKS) {
    blockedTargets.push(entry);
    return;
  }
  // Preserve at least one example of every reason even after hostile traffic
  // fills the diagnostics cap; scanner security decisions depend on retaining
  // evidence that a non-public target was blocked.
  if (blockedTargets.some((blocked) => blocked.reason === reason)) return;
  const replaceIndex = blockedTargets.findLastIndex(
    (blocked, index) => blockedTargets.findIndex((candidate) => candidate.reason === blocked.reason) !== index
  );
  if (replaceIndex >= 0) blockedTargets[replaceIndex] = entry;
}

function safeTargetLabel(url: URL): string {
  return `${url.protocol}//${url.host}/`;
}

function defaultPort(protocol: string): number {
  return protocol === "https:" ? DEFAULT_HTTPS_PORT : DEFAULT_HTTP_PORT;
}

async function defaultResolveHost(hostname: string): Promise<ResolvedHostAddress[]> {
  return dns.lookup(hostname, { all: true, verbatim: true });
}

/**
 * dns.lookup is getaddrinfo on the libuv pool and cannot be cancelled, so a
 * lookup that never returns used to hold its request, and every later request
 * to the same host, until the scan ended. Race it against the backstop; the
 * deadline is unreferenced and tracked so closing the proxy clears it.
 */
function resolveHostWithinDeadline(
  resolveHost: ResolvePublicHost,
  timeoutMs: number,
  pendingDeadlines: Set<ReturnType<typeof setTimeout>>
): ResolvePublicHost {
  return async (hostname) => {
    const lookup = Promise.resolve().then(() => resolveHost(hostname));
    // Observe a late failure after the race so it can never become an
    // unhandled rejection.
    void lookup.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new ProxyDnsLookupTimeoutError(timeoutMs)), timeoutMs);
      timer.unref();
      pendingDeadlines.add(timer);
    });
    try {
      return await Promise.race([lookup, deadline]);
    } finally {
      if (timer) {
        clearTimeout(timer);
        pendingDeadlines.delete(timer);
      }
    }
  };
}

function defaultConnectUpstream(target: Readonly<PinnedTarget>, dial: UpstreamDialer): net.Socket {
  // Dial the address that was verified public, never the hostname: a resolver
  // that answered a public address at verification and a private one at
  // connect time would otherwise reach loopback or link-local from here.
  return dial({
    host: target.address,
    port: target.port,
    family: target.family
  });
}

type ByteBudgetDiagnostics<Name extends PublicScanProxyByteBudgetName> = {
  name: Name;
  family: "requests";
  limitBytes: number;
  forwardedBytes: number;
  remainingBytes: number;
  limitReached: boolean;
  captureLoss: PublicScanProxyCaptureLoss<Name> | null;
};

class AggregateByteBudget<Name extends PublicScanProxyByteBudgetName> {
  private forwardedBytes = 0;
  private affectedStreams = 0;

  constructor(readonly name: Name, readonly limitBytes: number) {}

  hasCapacity(): boolean {
    return this.forwardedBytes < this.limitBytes;
  }

  // Never forward part of a header block.
  claimHeaders(bytes: number): boolean {
    if (bytes > this.limitBytes - this.forwardedBytes) {
      this.recordCaptureLoss();
      return false;
    }
    this.forwardedBytes += bytes;
    return true;
  }

  claim(requestedBytes: number): { allowedBytes: number; exceeded: boolean } {
    if (!Number.isSafeInteger(requestedBytes) || requestedBytes < 0) {
      throw new Error("Proxy byte-budget chunks must have a nonnegative safe-integer byte length.");
    }
    const allowedBytes = Math.min(requestedBytes, this.limitBytes - this.forwardedBytes);
    this.forwardedBytes += allowedBytes;
    return { allowedBytes, exceeded: allowedBytes < requestedBytes };
  }

  recordCaptureLoss(): void {
    this.affectedStreams += 1;
  }

  snapshot(): ByteBudgetDiagnostics<Name> {
    return {
      name: this.name,
      family: "requests",
      limitBytes: this.limitBytes,
      forwardedBytes: this.forwardedBytes,
      remainingBytes: this.limitBytes - this.forwardedBytes,
      limitReached: !this.hasCapacity(),
      captureLoss:
        this.affectedStreams === 0
          ? null
          : {
              family: "requests",
              phaseId: null,
              kind: "cap",
              count: this.affectedStreams,
              detail: this.name
            }
    };
  }
}

/**
 * Independent proxy-layer bound. Page routing is evidence collection, not a
 * resource-control boundary: popup first requests and browser-internal traffic
 * can reach the proxy without a page route. This counter therefore gates every
 * proxy transaction and every new DNS/connect target before upstream work.
 */
class ProxyTrafficBudget {
  private transactionsSeen = 0;
  private refused = 0;
  private readonly uniqueTargets = new Set<string>();

  constructor(
    readonly transactionLimit: number,
    readonly uniqueTargetLimit: number
  ) {}

  claim(target: URL | null): boolean {
    this.transactionsSeen += 1;
    if (this.transactionsSeen > this.transactionLimit) {
      this.refused += 1;
      return false;
    }
    if (target === null) return true;

    const key = proxyTargetKey(target);
    if (this.uniqueTargets.has(key)) return true;
    if (this.uniqueTargets.size >= this.uniqueTargetLimit) {
      this.refused += 1;
      return false;
    }
    this.uniqueTargets.add(key);
    return true;
  }

  /** The admission `claim` would grant this target now, without claiming. */
  wouldAdmit(target: URL): boolean {
    if (this.transactionsSeen >= this.transactionLimit) return false;
    return this.uniqueTargets.has(proxyTargetKey(target)) || this.uniqueTargets.size < this.uniqueTargetLimit;
  }

  snapshot(): PublicScanProxyDiagnostics["trafficBudget"] {
    return {
      name: PUBLIC_SCAN_PROXY_TRAFFIC_BUDGET_NAME,
      family: "requests",
      transactionLimit: this.transactionLimit,
      transactionsSeen: this.transactionsSeen,
      uniqueTargetLimit: this.uniqueTargetLimit,
      uniqueTargetsSeen: this.uniqueTargets.size,
      captureLoss:
        this.refused === 0
          ? null
          : {
              family: "requests",
              phaseId: null,
              kind: "cap",
              count: this.refused,
              detail: PUBLIC_SCAN_PROXY_TRAFFIC_BUDGET_NAME
            }
    };
  }
}

function proxyTargetKey(target: URL): string {
  const hostname = normalizeHostname(target.hostname);
  const port = target.port ? Number(target.port) : defaultPort(target.protocol);
  return `${target.protocol}//${hostname}:${port}`;
}

/**
 * Stream with normal Node backpressure and at most one partial chunk at the
 * boundary. The shared budget is claimed synchronously before each write, so
 * concurrent HTTP responses and CONNECT tunnels cannot oversubscribe it.
 */
function pipeWithinResponseByteBudget(
  source: Readable,
  destination: Writable,
  budget: AggregateByteBudget<typeof PUBLIC_SCAN_PROXY_RESPONSE_BYTE_BUDGET_NAME>
): void {
  pipeWithinByteBudget(source, destination, budget);
}

/**
 * Forward one direction through an aggregate, synchronously claimed budget.
 * An optional initial chunk covers CONNECT bytes parsed alongside its headers.
 * No concurrent stream can oversubscribe because every claim completes before
 * its corresponding write; at the boundary only the allowed prefix is sent.
 */
function pipeWithinByteBudget<Name extends PublicScanProxyByteBudgetName>(
  source: Readable,
  destination: Writable,
  budget: AggregateByteBudget<Name>,
  initialChunk?: Buffer,
  onLimit?: () => void
): void {
  let terminated = false;

  const terminateAtLimit = () => {
    source.destroy();
    destination.destroy();
  };

  const forward = (value: Buffer | string) => {
    if (terminated) return;
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    const claim = budget.claim(chunk.byteLength);

    if (claim.exceeded) {
      terminated = true;
      budget.recordCaptureLoss();
      onLimit?.();
      source.pause();
      if (claim.allowedBytes === 0) {
        terminateAtLimit();
        return;
      }
      destination.write(chunk.subarray(0, claim.allowedBytes), terminateAtLimit);
      return;
    }

    if (!destination.write(chunk)) {
      source.pause();
      destination.once("drain", () => {
        if (!terminated && !destination.destroyed) source.resume();
      });
    }
  };

  if (initialChunk && initialChunk.length > 0) forward(initialChunk);
  if (!terminated) source.on("data", forward);

  source.once("end", () => {
    if (!terminated && !destination.destroyed) destination.end();
  });
  source.once("close", () => {
    // A normal EOF is already propagated with `end()` above. A close before
    // EOF is an abort, so the paired stream must not remain open indefinitely.
    if (!source.readableEnded && !destination.destroyed) destination.destroy();
  });
  source.once("error", () => {
    if (!terminated && !destination.destroyed) destination.destroy();
  });
  destination.once("close", () => {
    // In particular, tear down an upstream response when the browser cancels
    // its downstream request. Preserve a completed source's normal half-close.
    if (source.readableEnded || source.destroyed) return;
    // Nothing can consume this source any more, so stop pulling from it before
    // its bytes are claimed against a budget they can never reach.
    source.off("data", forward);
    source.pause();
    stopSourceWithoutDroppingItsOutput(source);
  });
  destination.once("error", () => {
    if (!terminated && !source.destroyed) source.destroy();
  });
}

/**
 * Close a source whose destination is gone without discarding bytes the source
 * still owes its own reader. A CONNECT tunnel's browser socket is the upload
 * pipe's source and the response pipe's destination at the same time, so
 * destroying it the instant the upstream socket closes drops response bytes
 * that are still queued toward the browser. The browser then sees a clean
 * close, which is exactly the silent truncation this proxy must never produce.
 * When a graceful half-close is already in flight, wait for it to flush; the
 * socket is tracked by the server, so proxy close still guarantees teardown.
 */
function stopSourceWithoutDroppingItsOutput(source: Readable): void {
  const output = source as Readable & Partial<Writable>;
  if (output.writableEnded !== true || output.writableFinished === true) {
    source.destroy();
    return;
  }
  source.once("finish", () => {
    if (!source.destroyed) source.destroy();
  });
}

function normalizeResponseByteLimit(value: number | undefined): number {
  const limit = value ?? DEFAULT_PUBLIC_SCAN_PROXY_RESPONSE_BYTE_LIMIT;
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit > MAX_PUBLIC_SCAN_PROXY_RESPONSE_BYTE_LIMIT) {
    throw new Error(
      `Public scan proxy response-byte limit must be a positive integer no greater than ${MAX_PUBLIC_SCAN_PROXY_RESPONSE_BYTE_LIMIT}.`
    );
  }
  return limit;
}

function normalizeUploadByteLimit(value: number | undefined): number {
  const limit = value ?? DEFAULT_PUBLIC_SCAN_PROXY_UPLOAD_BYTE_LIMIT;
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit > MAX_PUBLIC_SCAN_PROXY_UPLOAD_BYTE_LIMIT) {
    throw new Error(
      `Public scan proxy upload-byte limit must be a positive integer no greater than ${MAX_PUBLIC_SCAN_PROXY_UPLOAD_BYTE_LIMIT}.`
    );
  }
  return limit;
}

function normalizeDnsLookupTimeout(value: number | undefined): number {
  const timeoutMs = value ?? PUBLIC_SCAN_PROXY_DNS_LOOKUP_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > PUBLIC_SCAN_PROXY_DNS_LOOKUP_TIMEOUT_MS) {
    throw new Error(
      `Public scan proxy DNS lookup timeout must be a positive integer no greater than ${PUBLIC_SCAN_PROXY_DNS_LOOKUP_TIMEOUT_MS} ms.`
    );
  }
  return timeoutMs;
}

function normalizeTransactionLimit(value: number | undefined): number {
  return normalizePositiveBoundedLimit(
    value ?? DEFAULT_PUBLIC_SCAN_PROXY_TRANSACTION_LIMIT,
    MAX_PUBLIC_SCAN_PROXY_TRANSACTION_LIMIT,
    "transaction"
  );
}

function normalizeUniqueTargetLimit(value: number | undefined): number {
  return normalizePositiveBoundedLimit(
    value ?? DEFAULT_PUBLIC_SCAN_PROXY_UNIQUE_TARGET_LIMIT,
    MAX_PUBLIC_SCAN_PROXY_UNIQUE_TARGET_LIMIT,
    "unique-target"
  );
}

function normalizePositiveBoundedLimit(value: number, maximum: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > maximum) {
    throw new Error(`Public scan proxy ${label} limit must be a positive integer no greater than ${maximum}.`);
  }
  return value;
}

function trackSocket(socket: Duplex, sockets: Set<Duplex>): void {
  sockets.add(socket);
  socket.once("close", () => sockets.delete(socket));
}
