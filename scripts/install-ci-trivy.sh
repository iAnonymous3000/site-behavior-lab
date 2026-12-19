#!/usr/bin/env bash
# Ubuntu x64 only. Match the immutable release and check the extracted
# executable independently before exposing its path to any scan step.
# To update the pins, verify the archive and the release checksum file
# with gh release verify-asset against aquasecurity/trivy.
set -euo pipefail
umask 077
directory=$(mktemp -d "${RUNNER_TEMP:?}/sbl-trivy.XXXXXXXX")
cd "$directory"
archive=trivy_0.77.0_Linux-64bit.tar.gz
archive_sha=c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6
binary_sha=ced1c210b96d6c27142c6d08b2abcd5a818cc3248c9d98deb23e8f93ed39ac37

# Only a transient transfer failure gets another attempt. A bad checksum
# or a scanner failure must stop the job.
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  --retry 1 --retry-delay 2 --retry-connrefused --connect-timeout 15 --max-time 150 \
  --max-filesize 53080331 --output "$archive" \
  "https://github.com/aquasecurity/trivy/releases/download/v0.77.0/$archive"
printf '%s  %s\n' "$archive_sha" "$archive" | sha256sum --check -
tar -xOzf "$archive" trivy > trivy
printf '%s  trivy\n' "$binary_sha" | sha256sum --check -
chmod 500 trivy
printf 'executable=%s/trivy\n' "$directory" >> "${GITHUB_OUTPUT:?}"
