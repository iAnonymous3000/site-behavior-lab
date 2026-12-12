ARG SITE_BEHAVIOR_LAB_BUILD_COMMIT=""
ARG SITE_BEHAVIOR_LAB_VERIFIED_MEASUREMENT_CANDIDATE_PROOF=""

# Keep one literal, immutable external base so Docker Dependabot can update it.
# lib/toolchain-provenance.test.ts ties this tag to package.json and requires
# the digest, preventing the runtime image from drifting behind the scanner.
FROM mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579 AS playwright-base

# Upgrade the base's NodeSource package before running Node in any stage.
# Keep the measured browser fixed. Both package hashes come from the signed
# NodeSource 26.x indexes (docs/toolchain-epoch.md). Retire this step when a
# qualified browser base supplies the required Node and npm versions.
#
# Production launches the headless shell in this base's own /ms-playwright:
# the runner stage below is FROM playwright-base and copies only /app from the
# build, so the deps stage's `npx playwright install chromium` never reaches
# it (and keeps a revision folder the base already completed). That folder
# must hold the build playwright-core's browsers.json names, the one CI and
# local tests install, so this stage requires exactly one headless shell in
# that revision's folder, at that exact Chrome for Testing version, before
# either stage builds on it. A base rebuilt with a newer patch under the same
# revision fails here. lib/toolchain-provenance.test.ts ties the revision and
# version to browsers.json.
#
# Verify apt and libapt-pkg6.0t64 before the first apt download. The Node
# upgrade uses no apt index. Only the package for this architecture with
# the exact digest below may reach dpkg.
RUN test "$(dpkg-query -W -f='${Version}' nodejs)" = "26.13.1-1nodesource1" \
  && arch=$(dpkg --print-architecture) \
  && case "$arch" in \
       amd64) sha=5f68232f2f7bd82952211c8f2a7acabf983a8b288a42935eaa201d254e336855 ;; \
       arm64) sha=7dfc7e786dcc92d59889339e77560a0be3ac8f53335a2df7e7b043d6be75c641 ;; \
       *) exit 1 ;; \
     esac \
  && curl --proto '=https' --fail --silent --show-error --location --retry 3 --max-time 120 \
       "https://deb.nodesource.com/node_26.x/pool/main/n/nodejs/nodejs_26.15.0-1nodesource1_${arch}.deb" -o /tmp/nodejs.deb \
  && printf '%s  /tmp/nodejs.deb\n' "$sha" | sha256sum -c - \
  && dpkg -i /tmp/nodejs.deb \
  && rm /tmp/nodejs.deb \
  && test "$(node --version)" = "v26.15.0" \
  && test "$(npm --version)" = "11.21.3" \
  && set -- /ms-playwright/chromium_headless_shell-1255/*/chrome-headless-shell \
  && test "$#" -eq 1 \
  && test -x "$1" \
  && test "$("$1" --version)" = "Google Chrome for Testing 159.0.8154.6" \
  && test "$(dpkg-query -W -f='${db:Status-Status}' apt)" = installed \
  && v=$(dpkg-query -W -f='${Version}' apt) \
  && dpkg --compare-versions "$v" ge 2.8.4ubuntu0.1 \
  && test "$(dpkg-query -W -f='${db:Status-Status}' libapt-pkg6.0t64)" = installed \
  && v=$(dpkg-query -W -f='${Version}' libapt-pkg6.0t64) \
  && dpkg --compare-versions "$v" ge 2.8.4ubuntu0.1

# Dependencies depend on the lockfile and pinned base, not the source commit
# or public build identity. Keep these layers reusable when either changes;
# source checks and the application build below still receive the exact SHA.
# They form their own stage so CI can export exactly these reusable layers to
# its build cache, and not the per-commit source and check layers after them.
FROM playwright-base AS deps

# Independent ZIP interoperability checks use the system reader. Install it
# only in the build stages; the scanner runtime does not need archive tools.
#
# The apt that downloads here is the base's, already verified >= 2.8.4ubuntu0.1
# (past CVE-2026-109518, remote code execution via hard link reuse during
# package download retries) in playwright-base above. It downloads from HTTPS
# sources only with bounded Acquire::Retries=3 and APT::Update::Error-Mode=any,
# so transient snapshot 5xx answers retry cleanly while any still-failed index
# fails the step. The https source both deps and runner read is Ubuntu's
# snapshot of its archive at one fixed time, which also makes the unzip this
# stage installs the same in every build.
RUN sed -i 's|^URIs: .*|URIs: https://snapshot.ubuntu.com/ubuntu/20261209T000000Z/|' /etc/apt/sources.list.d/ubuntu.sources \
  && ! grep -rqsE '^[^#]*http://' /etc/apt/sources.list /etc/apt/sources.list.d \
  && apt-get -o Acquire::Retries=3 -o APT::Update::Error-Mode=any update \
  && apt-get -o Acquire::Retries=3 install -y --no-install-recommends unzip \
  && ls /var/lib/apt/lists | grep -q '^snapshot\.ubuntu\.com_ubuntu_[0-9TZ]*_dists_noble-security_InRelease$' \
  && ! ls /var/lib/apt/lists | grep -v '^snapshot\.ubuntu\.com_' | grep -q 'ubuntu\.com' \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json ./
RUN npm ci && npx playwright install chromium

FROM deps AS source

ARG SITE_BEHAVIOR_LAB_BUILD_COMMIT
ARG SITE_BEHAVIOR_LAB_VERIFIED_MEASUREMENT_CANDIDATE_PROOF

ENV SITE_BEHAVIOR_LAB_BUILD_COMMIT=${SITE_BEHAVIOR_LAB_BUILD_COMMIT}
ENV SITE_BEHAVIOR_LAB_VERIFIED_MEASUREMENT_CANDIDATE_PROOF=${SITE_BEHAVIOR_LAB_VERIFIED_MEASUREMENT_CANDIDATE_PROOF}

# Every production image must identify the exact source revision that built it.
# The deploy wrapper supplies Workers Builds' tested commit (or local HEAD);
# rejecting empty/placeholders keeps health and future v2 provenance honest.
RUN node -e "const value=process.argv[1]; if(!/^[0-9a-f]{40}$/.test(value)) throw new Error('SITE_BEHAVIOR_LAB_BUILD_COMMIT must be a full lowercase Git SHA')" "${SITE_BEHAVIOR_LAB_BUILD_COMMIT}"
RUN node -e "const value=process.argv[1]; if(value && (value.length>4096 || !/^[A-Za-z0-9_-]+$/.test(value))) throw new Error('SITE_BEHAVIOR_LAB_VERIFIED_MEASUREMENT_CANDIDATE_PROOF must be empty or one bounded base64url proof')" "${SITE_BEHAVIOR_LAB_VERIFIED_MEASUREMENT_CANDIDATE_PROOF}"

# Public origin baked into the build so shared live-scan report links unfurl with
# their Open Graph / X card. NEXT_PUBLIC_ vars are inlined by `next build`, so a
# runtime env cannot change it, and Cloudflare Workers Builds builds this image
# without passing a --build-arg, so the default below is what ships. Defaults to
# this deployment's scanner origin; override with --build-arg for a self-host, or
# set "" to omit the card image (links still render the report).
ARG NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL="https://scan.sitebehavior.org"
ENV NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL=${NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL}

# Public Turnstile site key, inlined into the client bundle the container also
# serves. The scanner enforces Turnstile, so without this the scan form on the
# container origin (including on shared /reports/:id pages) shows a "no site
# key" error and cannot scan. As with SITE_URL, NEXT_PUBLIC_ vars are inlined at
# build time and Workers Builds passes no --build-arg, so this default is what
# ships. Turnstile *site* keys are public (rendered to every visitor); only the
# secret key is server-side. Self-hosts on another domain override with their own.
ARG NEXT_PUBLIC_SITE_BEHAVIOR_LAB_TURNSTILE_SITE_KEY="0x4AAAAAADo4etedrrGyi43a"
ENV NEXT_PUBLIC_SITE_BEHAVIOR_LAB_TURNSTILE_SITE_KEY=${NEXT_PUBLIC_SITE_BEHAVIOR_LAB_TURNSTILE_SITE_KEY}

# Public evidence-library origin, inlined into the client bundle. The container's
# /status/ page fetches <origin>/deployment.json to compare the live site and
# scanner revisions, so a self-host that leaves the default in place compares
# its own revision against sitebehavior.org and reports "degraded" for an
# unrelated project's deploy. Override with --build-arg to your own Pages
# origin. Scheme and host only.
ARG NEXT_PUBLIC_SITE_BEHAVIOR_LAB_LIBRARY_ORIGIN="https://sitebehavior.org"
ENV NEXT_PUBLIC_SITE_BEHAVIOR_LAB_LIBRARY_ORIGIN=${NEXT_PUBLIC_SITE_BEHAVIOR_LAB_LIBRARY_ORIGIN}

COPY . .

# Every build of the default target runs the whole check here, the unit
# suite included. The stage boundary above adds no instruction: it names the
# exact source tree, so hosted CI can test that image and build from it.
FROM source AS build
RUN npm run check && rm -rf .next/cache && npm prune --omit=dev

# Hosted CI only. CI runs test:unit in separate jobs on the source image
# above, hands this stage that same image by digest (a named build context),
# then hands the default target this stage in place of build, also by digest.
# It runs every other part of check, and the HSTS test, so a revision whose
# browser lost its preload list fails here too. No stage of the default
# target depends on it, so no plain build builds it.
FROM source AS compiled
RUN npm run check:without-unit && rm -rf .next/cache && npm prune --omit=dev

FROM playwright-base AS runner-base

# The runtime serves the already-built app with node alone. Remove the base
# image's global package managers (their bundled tar, undici, and sigstore
# copies are exactly the kind of fixed-upstream vulnerable code this image
# would otherwise ship without ever executing) and the WebKit-only GStreamer
# "bad" plugin set that the Chromium-only scanner never loads. The build stage
# above still uses the base's npm; this stage must end with no package manager
# at all, and container release evidence independently asserts that absence.
#
# The image scan refuses a base package with a HIGH or CRITICAL advisory. The
# v1.65.1-noble base already ships five advisory-named fixes on both linux/amd64
# and linux/arm64: libssl3t64 and openssl 3.0.13-0ubuntu3.16 (past
# CVE-2026-84782, HIGH, OpenSSL), libbrotli1 1.1.0-2ubuntu0.1 (past
# CVE-2026-111497, HIGH, out-of-bounds write in the Brotli decoder), and apt
# and libapt-pkg6.0t64 2.8.4ubuntu0.1 (past CVE-2026-109518, HIGH, remote code
# execution via hard link reuse during package download retries). Two newer
# HIGH advisories affect the base: CVE-2026-136270 (glibc OUTPUT_CHARSET
# sanitization: libc-bin and libc6 2.39-0ubuntu8.12, fixed in 2.39-0ubuntu8.13)
# and CVE-2026-143951 (D-Bus privilege escalation via forged replies: dbus,
# dbus-bin, dbus-daemon, dbus-session-bus-common, dbus-system-bus-common,
# dbus-user-session and libdbus-1-3 1.14.10-4ubuntu4.1, fixed in
# 1.14.10-4ubuntu4.2). This step upgrades exactly those nine packages to their
# patched Ubuntu revisions (--only-upgrade, installing and removing nothing
# beyond the GStreamer purge below). Both fixes are Ubuntu-revision-only updates
# so CONTAINER_IMAGE_PACKAGE_REVIEWS.json stays unchanged. Drop each pin when a
# base digest ships its fix.
#
# The end of this step fails the image build unless every package an advisory
# above names is installed exactly once and at or past its fix: the five
# base-shipped fixes (libssl3t64, openssl, libbrotli1, apt, libapt-pkg6.0t64)
# and the nine pinned packages (libc-bin, libc6, dbus, dbus-bin, dbus-daemon,
# dbus-session-bus-common, dbus-system-bus-common, dbus-user-session,
# libdbus-1-3). dpkg-query prints the status of each copy it knows, so the
# check passes only for one copy whose status is installed: a missing package,
# one left as configuration files or half installed, and a second
# architecture's copy, whose version the read would join to the first one's,
# all stop the chain. It ends this step rather than taking a step of its own:
# a step that changes no file still adds a layer, the same empty one each time,
# the base stage's checking step already adds one, and the container package
# inventory refuses an image that lists one layer twice.
# lib/toolchain-provenance.test.ts ties this list to the pins and base-fixed
# minimums and keeps the check in this step.
#
# This stage holds only the commit-independent package step, ahead of the build
# commit's ARG and ENV and of the files copied from the build: it rewrites the
# base's sources to the fixed HTTPS snapshot, upgrades the nine pinned
# packages, verifies the fetched index origin, purges the unused GStreamer
# plugins, strips global package managers, and checks all fourteen versions.
# With nothing of a commit in scope, its layer depends on the base and on this
# step's own text alone, so it forms its own stage (`runner-base`) and hosted
# CI exports it to its own build-cache scope alongside `deps`
# (.github/workflows/ci.yml) without exporting any per-commit layers. `FROM
# runner-base AS runner` below adds no layer.
#
# Because playwright-base already verified apt and libapt-pkg6.0t64 >=
# 2.8.4ubuntu0.1 (past CVE-2026-109518), both deps and runner use bounded
# Acquire::Retries=3 while keeping APT::Update::Error-Mode=any, the HTTPS
# snapshot rewrite, plain-HTTP rejection, and the two /var/lib/apt/lists
# snapshot-origin checks so a failed index still fails closed and no live
# Ubuntu mirror can slip in. docs/toolchain-epoch.md says how to choose and
# verify the snapshot time, and lib/toolchain-provenance.test.ts enforces all
# three stages' rules.
RUN sed -i 's|^URIs: .*|URIs: https://snapshot.ubuntu.com/ubuntu/20261209T000000Z/|' /etc/apt/sources.list.d/ubuntu.sources \
  && ! grep -rqsE '^[^#]*http://' /etc/apt/sources.list /etc/apt/sources.list.d \
  && apt-get -o Acquire::Retries=3 -o APT::Update::Error-Mode=any update \
  && apt-get -o Acquire::Retries=3 install -y --no-install-recommends --only-upgrade \
    libc-bin=2.39-0ubuntu8.13 libc6=2.39-0ubuntu8.13 \
    dbus=1.14.10-4ubuntu4.2 dbus-bin=1.14.10-4ubuntu4.2 dbus-daemon=1.14.10-4ubuntu4.2 \
    dbus-session-bus-common=1.14.10-4ubuntu4.2 dbus-system-bus-common=1.14.10-4ubuntu4.2 \
    dbus-user-session=1.14.10-4ubuntu4.2 libdbus-1-3=1.14.10-4ubuntu4.2 \
  && ls /var/lib/apt/lists | grep -q '^snapshot\.ubuntu\.com_ubuntu_[0-9TZ]*_dists_noble-security_InRelease$' \
  && ! ls /var/lib/apt/lists | grep -v '^snapshot\.ubuntu\.com_' | grep -q 'ubuntu\.com' \
  && apt-get purge -y gstreamer1.0-plugins-bad libgstreamer-plugins-bad1.0-0 \
  && apt-get clean \
  && rm -rf /var/lib/apt/lists/* \
  && rm -rf /usr/lib/node_modules /usr/local/lib/node_modules \
  && rm -f /usr/bin/npm /usr/bin/npx /usr/bin/corepack /usr/bin/yarn /usr/bin/yarnpkg \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
  && ! command -v npm && ! command -v npx && ! command -v yarn && ! command -v corepack \
  && test "$(dpkg-query -W -f='${db:Status-Status}' libssl3t64)" = installed \
  && v=$(dpkg-query -W -f='${Version}' libssl3t64) \
  && dpkg --compare-versions "$v" ge 3.0.13-0ubuntu3.16 \
  && test "$(dpkg-query -W -f='${db:Status-Status}' openssl)" = installed \
  && v=$(dpkg-query -W -f='${Version}' openssl) \
  && dpkg --compare-versions "$v" ge 3.0.13-0ubuntu3.16 \
  && test "$(dpkg-query -W -f='${db:Status-Status}' libbrotli1)" = installed \
  && v=$(dpkg-query -W -f='${Version}' libbrotli1) \
  && dpkg --compare-versions "$v" ge 1.1.0-2ubuntu0.1 \
  && test "$(dpkg-query -W -f='${db:Status-Status}' apt)" = installed \
  && v=$(dpkg-query -W -f='${Version}' apt) \
  && dpkg --compare-versions "$v" ge 2.8.4ubuntu0.1 \
  && test "$(dpkg-query -W -f='${db:Status-Status}' libapt-pkg6.0t64)" = installed \
  && v=$(dpkg-query -W -f='${Version}' libapt-pkg6.0t64) \
  && dpkg --compare-versions "$v" ge 2.8.4ubuntu0.1 \
  && test "$(dpkg-query -W -f='${db:Status-Status}' libc-bin)" = installed \
  && v=$(dpkg-query -W -f='${Version}' libc-bin) \
  && dpkg --compare-versions "$v" ge 2.39-0ubuntu8.13 \
  && test "$(dpkg-query -W -f='${db:Status-Status}' libc6)" = installed \
  && v=$(dpkg-query -W -f='${Version}' libc6) \
  && dpkg --compare-versions "$v" ge 2.39-0ubuntu8.13 \
  && test "$(dpkg-query -W -f='${db:Status-Status}' dbus)" = installed \
  && v=$(dpkg-query -W -f='${Version}' dbus) \
  && dpkg --compare-versions "$v" ge 1.14.10-4ubuntu4.2 \
  && test "$(dpkg-query -W -f='${db:Status-Status}' dbus-bin)" = installed \
  && v=$(dpkg-query -W -f='${Version}' dbus-bin) \
  && dpkg --compare-versions "$v" ge 1.14.10-4ubuntu4.2 \
  && test "$(dpkg-query -W -f='${db:Status-Status}' dbus-daemon)" = installed \
  && v=$(dpkg-query -W -f='${Version}' dbus-daemon) \
  && dpkg --compare-versions "$v" ge 1.14.10-4ubuntu4.2 \
  && test "$(dpkg-query -W -f='${db:Status-Status}' dbus-session-bus-common)" = installed \
  && v=$(dpkg-query -W -f='${Version}' dbus-session-bus-common) \
  && dpkg --compare-versions "$v" ge 1.14.10-4ubuntu4.2 \
  && test "$(dpkg-query -W -f='${db:Status-Status}' dbus-system-bus-common)" = installed \
  && v=$(dpkg-query -W -f='${Version}' dbus-system-bus-common) \
  && dpkg --compare-versions "$v" ge 1.14.10-4ubuntu4.2 \
  && test "$(dpkg-query -W -f='${db:Status-Status}' dbus-user-session)" = installed \
  && v=$(dpkg-query -W -f='${Version}' dbus-user-session) \
  && dpkg --compare-versions "$v" ge 1.14.10-4ubuntu4.2 \
  && test "$(dpkg-query -W -f='${db:Status-Status}' libdbus-1-3)" = installed \
  && v=$(dpkg-query -W -f='${Version}' libdbus-1-3) \
  && dpkg --compare-versions "$v" ge 1.14.10-4ubuntu4.2

FROM runner-base AS runner

ARG SITE_BEHAVIOR_LAB_BUILD_COMMIT

# Standard OCI labels make the locally tested image independently inspectable.
# The release-evidence gate requires this revision to match clean Git HEAD and
# the runtime health identity; labels never substitute for live deployment
# readback or proof of the separately configured Cloudflare deployment path.
LABEL org.opencontainers.image.title="Site Behavior Lab" \
  org.opencontainers.image.source="https://github.com/iAnonymous3000/site-behavior-lab" \
  org.opencontainers.image.revision="${SITE_BEHAVIOR_LAB_BUILD_COMMIT}" \
  org.opencontainers.image.licenses="AGPL-3.0-or-later"

WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV SITE_BEHAVIOR_LAB_REPORT_STORE_DIR=/var/lib/site-behavior-lab/reports
ENV SITE_BEHAVIOR_LAB_BUILD_COMMIT=${SITE_BEHAVIOR_LAB_BUILD_COMMIT}
# dns.lookup is getaddrinfo on libuv's threadpool, four threads by default and
# shared by the whole Next process. The scan proxy resolves every host a page
# reaches on it, and so does the scanned URL's preflight under its 5 s bound,
# which counts time spent queued. Two concurrent scans could pin all four
# threads on slow third-party hosts and queue the other scan's preflight past
# that bound into a refused scan.
ENV UV_THREADPOOL_SIZE=16

COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY --from=build /app/lib/adblock-wasm ./lib/adblock-wasm
COPY --from=build /app/lib/trust-kernel-wasm ./lib/trust-kernel-wasm
COPY --from=build /app/lib/og-fonts ./lib/og-fonts
COPY --from=build /app/public ./public
COPY --from=build /app/scripts/public-build-commit.mjs ./scripts/public-build-commit.mjs
COPY --from=build /app/next.config.mjs ./next.config.mjs

# Scans open attacker-controlled pages, so the runtime must not be root. The
# scanner also launches Chromium with an explicit environment allowlist, so its
# child processes do not inherit R2, Turnstile, or access-token secrets from the
# Next process. pwuser ships with the Playwright base image; .next needs
# ownership because `next start` writes .next/cache.
RUN mkdir -p /var/lib/site-behavior-lab/reports \
  && chown -R pwuser:pwuser /var/lib/site-behavior-lab/reports /app/.next
VOLUME ["/var/lib/site-behavior-lab/reports"]
USER pwuser

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["./node_modules/.bin/next", "start", "--hostname", "0.0.0.0", "--port", "3000"]
