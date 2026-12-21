# Local fixture image only, never pushed. Use an offline builder with both pinned images
# already present and --network=none. The production entry stays outside this image (G-6).
#
# No "# syntax=" line, so BuildKit pulls no frontend image.
#
# Named contexts, each read-only through a bind mount or a COPY:
#   scn : the six npm tarballs the scanner graph needs, copied from the host npm cache.
#   src : lib/, investigation/core/, tools/adblock-wasm/reproducibility-contract.json
#         and package-lock.json of the named commit.
# Stage 0 supplies the recorder, its checksum-verified Node and the S4 harness only.
FROM sbl-s4-runner:6.8.0@sha256:096ba8bb3d48bbe598887bfbd1339e33579621d315e56dc745ff35fcd9b1ce21

# Use the scanner's pinned base. S4's browser is a different revision.
FROM mcr.microsoft.com/playwright:v1.66.1-noble@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199 AS scanner
USER root
ENV SBL_CHROMIUM=/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux-arm64/chrome-headless-shell

# The scanner's packages, installed offline from the six tarballs with the base's own npm and
# lifecycle scripts off, so playwright's install script never runs and no browser is fetched. npm
# checks every tarball against the lock's integrity.
WORKDIR /opt/scanner
COPY steps/package-1.66.1.json ./package.json
COPY steps/package-lock-1.66.1.json ./package-lock.json
RUN --mount=type=bind,from=scn,target=/dl-scn \
    --mount=type=tmpfs,target=/tmp/scn-cache \
    export npm_config_cache=/tmp/scn-cache \
      npm_config_userconfig=/tmp/scn-cache/empty-userconfig \
      npm_config_globalconfig=/tmp/scn-cache/empty-globalconfig \
      npm_config_update_notifier=false npm_config_audit=false npm_config_fund=false \
      npm_config_ignore_scripts=true \
  && : > /tmp/scn-cache/empty-userconfig && : > /tmp/scn-cache/empty-globalconfig \
  && test "$(dpkg --print-architecture)" = arm64 \
  && test "$(command -v node)" = /usr/local/bin/node \
  && printf '%s  /usr/local/bin/node\n' 62ef2e996f2243b00e542354359321a1fad6325906847ae49f6df1db3c2b5f5b | sha256sum -c - \
  && test "$(npm --version)" = "11.21.3" && test "$(node --version)" = "v26.15.1" \
  && test "$PLAYWRIGHT_BROWSERS_PATH" = "/ms-playwright" \
  && test "$("$SBL_CHROMIUM" --version)" = "Google Chrome for Testing 161.0.8219.4" \
  && for f in /dl-scn/*.tgz; do npm cache add "$f" --offline || exit 1; done \
  && npm ci --offline --ignore-scripts \
  && test "$(node -p "require('./node_modules/playwright-core/package.json').version")" = "1.66.1" \
  && node -e "const shell=require('./node_modules/playwright-core/browsers.json').browsers.find(b=>b.name==='chromium-headless-shell'); if (shell.revision!=='1260'||shell.browserVersion!=='161.0.8219.4') process.exit(1)"

# The scanner and investigation core come from the same commit.
# lib/ keeps its place because the scanner reads lib/adblock-wasm and lib/trust-kernel-wasm relative
# to the working directory. Then the reference set, from the transpiled modules themselves.
COPY --from=src lib/ /opt/scanner/lib/
COPY --from=src investigation/core/ /opt/scanner/investigation/core/
COPY --from=src tools/adblock-wasm/reproducibility-contract.json /opt/scanner/tools/adblock-wasm/reproducibility-contract.json
COPY --from=src package-lock.json /opt/scanner/commit-package-lock.json
COPY steps/check-and-transpile.cjs steps/reference-set.cjs /opt/scanner-build/
RUN node /opt/scanner-build/check-and-transpile.cjs /opt/scanner \
  && mkdir -p /opt/s5 \
  && node /opt/scanner-build/reference-set.cjs /opt/scanner /opt/s5/reference-set.json \
  && chown -R root:pwuser /opt/scanner && chmod -R g+rX,a-w /opt/scanner

# A restrictive host umask must not prevent the fixture account from
# reading the scanner. Verify the actual runtime entry and dependency graph.
USER pwuser
RUN test ! -w /opt/scanner/package.json \
  && /usr/local/bin/node -e "const s=require('/opt/scanner/dist/lib/scanner.js'); if (typeof s.scanSiteWithMeasurement!=='function'||typeof s.closeSharedBrowserForTests!=='function') process.exit(1)" \
  && /usr/local/bin/node -e "const a=require('/opt/scanner/dist/investigation/core/live-attempt.js'); if (typeof a.liveAttemptRows!=='function') process.exit(1)"

FROM scanner
USER root
ARG BUILD_COMMIT
ARG IDENTITY_DIGEST
ARG RECORDER_RELEASE=6.8.0
COPY --from=0 /opt/rea-node/ /opt/rea-node/
COPY --from=0 /opt/rea/ /opt/rea/
COPY --from=0 /opt/harness/ /opt/harness/
RUN test "$(/opt/rea-node/bin/node -p "require('/opt/rea/node_modules/rea-agents/package.json').version")" = "$RECORDER_RELEASE" \
  && test "$(/opt/rea-node/bin/node --version)" = "v24.22.3" \
  && test -f /opt/harness/guard-proxy.mjs

# The runner, the fixture entry and its stand-in, the fixture pages and plans. The production entry
# (entry-production.mjs, beside this file) is not copied: no COPY names it.
COPY runner/ /opt/s5/runner/
COPY fixture/ /opt/s5/fixture/
COPY plans/ /opt/s5/plans/
COPY recorder-domains-6.8.0.json /opt/s5/
RUN test -z "$(find /opt/s5 -name 'entry-production*')" \
  && for f in /opt/s5/runner/*.mjs /opt/s5/fixture/*.mjs; do node --check "$f" || exit 1; done \
  && printf '{"buildCommit":"%s","identityDigest":"%s","recorderRelease":"%s"}\n' "$BUILD_COMMIT" "$IDENTITY_DIGEST" "$RECORDER_RELEASE" > /opt/s5/build.json \
  && node -e "const b=require('/opt/s5/build.json'); if (!/^[0-9a-f]{40}$/.test(b.buildCommit) || !/^[0-9a-f]{64}$/.test(b.identityDigest)) { console.error('BUILD_COMMIT must be 40 hex and IDENTITY_DIGEST 64 hex'); process.exit(1); }" \
  && chown -R root:pwuser /opt/s5 && chmod -R g+rX,a-w /opt/s5

# Literal environment. Nothing comes from the host.
ENV HOME=/tmp/home \
    TMPDIR=/tmp \
    XDG_CACHE_HOME=/tmp/cache \
    NO_UPDATE_NOTIFIER=1 \
    CI=1 \
    REA_VERSION=${RECORDER_RELEASE}

USER pwuser
WORKDIR /opt/scanner
RUN test -r /opt/s5/fixture/entry-fixture.mjs && test ! -w /opt/s5/build.json \
  && test -r /opt/s5/reference-set.json && test -x "$SBL_CHROMIUM"
# One process tree per container: timeout is PID 1 and kills the runner, and with it the container,
# after 15 minutes. The host-side docker kill is a second limit.
ENTRYPOINT ["/usr/bin/timeout", "-s", "KILL", "900", "/usr/local/bin/node", "/opt/s5/fixture/entry-fixture.mjs"]
