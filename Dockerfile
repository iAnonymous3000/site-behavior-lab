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
RUN sed -i 's|^URIs: .*|URIs: https://snapshot.ubuntu.com/ubuntu/20261217T000000Z/|' /etc/apt/sources.list.d/ubuntu.sources \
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
# Pin security updates from the fixed Ubuntu snapshot. The glibc and D-Bus
# versions address CVE-2026-136270 and CVE-2026-143951. Both packages from
# shadow (login and passwd) must include the USN-9867-1 fix.
# This stage has no application inputs, so the package layer can be cached.
#
# Use one list for apt and the final installed-version checks. --only-upgrade
# skips missing packages, so require exactly one installed copy at each pin
# after the purge. A second architecture would add a second dpkg-query row.
# Keep independent minimum checks for the original high-severity fixes and
# for packages the base already provides. Both apt steps verify their origin.
RUN sed -i 's|^URIs: .*|URIs: https://snapshot.ubuntu.com/ubuntu/20261217T000000Z/|' /etc/apt/sources.list.d/ubuntu.sources \
  && ! grep -rqsE '^[^#]*http://' /etc/apt/sources.list /etc/apt/sources.list.d \
  && apt-get -o Acquire::Retries=3 -o APT::Update::Error-Mode=any update \
  && set -- \
    libc-bin=2.39-0ubuntu8.13 libc6=2.39-0ubuntu8.13 \
    dbus=1.14.10-4ubuntu4.2 dbus-bin=1.14.10-4ubuntu4.2 dbus-daemon=1.14.10-4ubuntu4.2 \
    dbus-session-bus-common=1.14.10-4ubuntu4.2 dbus-system-bus-common=1.14.10-4ubuntu4.2 \
    dbus-user-session=1.14.10-4ubuntu4.2 libdbus-1-3=1.14.10-4ubuntu4.2 \
    login=1:4.13+dfsg1-4ubuntu3.4 passwd=1:4.13+dfsg1-4ubuntu3.4 \
    bsdutils=1:2.39.3-9ubuntu6.7 gcc-14-base=14.2.0-4ubuntu2~24.04.2 \
    git=1:2.43.0-1ubuntu7.5 git-man=1:2.43.0-1ubuntu7.5 \
    gstreamer1.0-plugins-base=1.24.2-1ubuntu0.8 \
    gstreamer1.0-plugins-good=1.24.2-1ubuntu1.10 krb5-locales=1.20.1-6ubuntu2.12 \
    libasound2-data=1.2.11-1ubuntu0.6 libasound2t64=1.2.11-1ubuntu0.6 \
    libatomic1=14.2.0-4ubuntu2~24.04.2 libblkid1=2.39.3-9ubuntu6.7 \
    libcups2t64=2.4.7-1.2ubuntu7.17 libdw1t64=0.190-1.1ubuntu0.2 \
    libelf1t64=0.190-1.1ubuntu0.2 libevent-2.1-7t64=2.1.12-stable-9ubuntu2.3 \
    libexpat1=2.6.1-2ubuntu0.9 libfdisk1=2.39.3-9ubuntu6.7 \
    libgcc-s1=14.2.0-4ubuntu2~24.04.2 libgfortran5=14.2.0-4ubuntu2~24.04.2 \
    libgomp1=14.2.0-4ubuntu2~24.04.2 libgssapi-krb5-2=1.20.1-6ubuntu2.12 \
    libgstreamer-gl1.0-0=1.24.2-1ubuntu0.8 \
    libgstreamer-plugins-base1.0-0=1.24.2-1ubuntu0.8 \
    libgstreamer-plugins-good1.0-0=1.24.2-1ubuntu1.10 \
    libgstreamer1.0-0=1.24.2-1ubuntu0.2 libharfbuzz-icu0=8.3.0-2ubuntu0.1 \
    libharfbuzz0b=8.3.0-2ubuntu0.1 libicu74=74.2-1ubuntu3.3 \
    libk5crypto3=1.20.1-6ubuntu2.12 libkrb5-3=1.20.1-6ubuntu2.12 \
    libkrb5support0=1.20.1-6ubuntu2.12 libmount1=2.39.3-9ubuntu6.7 \
    libopenjp2-7=2.5.0-2ubuntu0.6 libpython3.12-minimal=3.12.3-1ubuntu0.18 \
    libpython3.12-stdlib=3.12.3-1ubuntu0.18 libsasl2-2=2.1.28+dfsg1-5ubuntu3.2 \
    libsasl2-modules=2.1.28+dfsg1-5ubuntu3.2 \
    libsasl2-modules-db=2.1.28+dfsg1-5ubuntu3.2 libslang2=2.3.3-3ubuntu0.1 \
    libsmartcols1=2.39.3-9ubuntu6.7 libsndfile1=1.2.2-1ubuntu5.24.04.3 \
    libspeex1=1.2.1-2ubuntu2.24.04.2 libsqlite3-0=3.45.1-1ubuntu2.12 \
    libssl3t64=3.0.13-0ubuntu3.18 libstdc++6=14.2.0-4ubuntu2~24.04.2 \
    libtag1v5=1.13.1-1ubuntu0.1 libtag1v5-vanilla=1.13.1-1ubuntu0.1 \
    libtiff6=4.5.1+git230720-4ubuntu2.7 libuuid1=2.39.3-9ubuntu6.7 \
    libxi6=2:1.8.1-1ubuntu0.2 libxrender1=1:0.9.10-1.1ubuntu0.1 \
    libzstd1=1.5.5+dfsg2-2ubuntu0.1 mount=2.39.3-9ubuntu6.7 \
    openssl=3.0.13-0ubuntu3.18 python3.12=3.12.3-1ubuntu0.18 \
    python3.12-minimal=3.12.3-1ubuntu0.18 tar=1.35+dfsg-3ubuntu0.5 \
    util-linux=2.39.3-9ubuntu6.7 zstd=1.5.5+dfsg2-2ubuntu0.1 \
  && apt-get -o Acquire::Retries=3 install -y --no-install-recommends --only-upgrade "$@" \
  && ls /var/lib/apt/lists | grep -q '^snapshot\.ubuntu\.com_ubuntu_[0-9TZ]*_dists_noble-security_InRelease$' \
  && ! ls /var/lib/apt/lists | grep -v '^snapshot\.ubuntu\.com_' | grep -q 'ubuntu\.com' \
  && apt-get purge -y gstreamer1.0-plugins-bad libgstreamer-plugins-bad1.0-0 \
  && apt-get clean \
  && rm -rf /var/lib/apt/lists/* \
  && rm -rf /usr/lib/node_modules /usr/local/lib/node_modules \
  && rm -f /usr/bin/npm /usr/bin/npx /usr/bin/corepack /usr/bin/yarn /usr/bin/yarnpkg \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
  && ! command -v npm && ! command -v npx && ! command -v yarn && ! command -v corepack \
  && for pin in "$@"; do \
       installed=$(dpkg-query -W -f='${db:Status-Status}=${Version}' "${pin%%=*}") || exit 1; \
       test "$installed" = "installed=${pin#*=}" || exit 1; \
     done \
  && test "$(dpkg-query -W -f='${db:Status-Status}' libssl3t64)" = installed \
  && v=$(dpkg-query -W -f='${Version}' libssl3t64) \
  && dpkg --compare-versions "$v" ge 3.0.13-0ubuntu3.18 \
  && test "$(dpkg-query -W -f='${db:Status-Status}' openssl)" = installed \
  && v=$(dpkg-query -W -f='${Version}' openssl) \
  && dpkg --compare-versions "$v" ge 3.0.13-0ubuntu3.18 \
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
  && dpkg --compare-versions "$v" ge 1.14.10-4ubuntu4.2 \
  && test "$(dpkg-query -W -f='${db:Status-Status}' login)" = installed \
  && v=$(dpkg-query -W -f='${Version}' login) \
  && dpkg --compare-versions "$v" ge 1:4.13+dfsg1-4ubuntu3.4 \
  && test "$(dpkg-query -W -f='${db:Status-Status}' passwd)" = installed \
  && v=$(dpkg-query -W -f='${Version}' passwd) \
  && dpkg --compare-versions "$v" ge 1:4.13+dfsg1-4ubuntu3.4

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
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(async r=>{const h=await r.json();process.exit(r.ok && h.ok===true && h.scansAvailable===true && h.checks?.addressKernel==='ready' ? 0 : 1)}).catch(()=>process.exit(1))"

CMD ["./node_modules/.bin/next", "start", "--hostname", "0.0.0.0", "--port", "3000"]
