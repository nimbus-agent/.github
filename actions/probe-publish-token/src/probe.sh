#!/usr/bin/env bash
# Asks a marketplace whether a publish token is still accepted. Reads TOOL, NAMESPACE and
# PUBLISH_TOKEN from the environment and writes `status` to $GITHUB_OUTPUT.
#
# The token goes only into the environment variable the vendor's CLI reads, never into an argument.
# The CLI's output is discarded: its error messages can echo request context, and this runs in a
# public repository's logs.
#
# CLI versions are pinned EXACTLY, not by range: this hands a live publish credential to the resolved
# package, so `@latest` (or a `^` range, which still floats) would put a third-party release in the
# credential's trust boundary. Bumping these is a deliberate, reviewed change. `--ignore-scripts`
# keeps the install from running any dependency's lifecycle scripts; neither `verify-pat` needs one
# (checked against both pinned versions with a rejected token: each reached the vendor and failed).

# Each tool has its own branch, and any other name stops here: a typo must never hand one vendor's
# token to the other.
case "${TOOL}" in
  vsce)
    verify_token() {
      VSCE_PAT="${PUBLISH_TOKEN}" npx --yes --ignore-scripts @vscode/vsce@3.9.2 verify-pat "${NAMESPACE}"
    }
    reach_url="https://marketplace.visualstudio.com/"
    ;;
  ovsx)
    verify_token() {
      OVSX_PAT="${PUBLISH_TOKEN}" npx --yes --ignore-scripts ovsx@1.0.2 verify-pat "${NAMESPACE}"
    }
    reach_url="https://open-vsx.org/api/-/search?size=1"
    ;;
  *)
    echo "::error::probe-publish-token: the input 'tool' must be 'vsce' or 'ovsx'"
    exit 1
    ;;
esac

if [[ -z "${PUBLISH_TOKEN}" ]]; then
  # An unset secret cannot be assessed as live or revoked, and nobody is asked about it. `dead` is
  # reserved for a rejection by a reachable service: here it would be a false revocation alarm.
  # Whether an unconfigured token is a hard failure is the caller's call.
  echo "status=not-configured" >> "$GITHUB_OUTPUT"
  echo "probe ${TOOL}: secret not configured (no token to check)"
  exit 0
fi

verify_token >/dev/null 2>&1
code=$?
if [[ "$code" -eq 0 ]]; then
  echo "status=ok" >> "$GITHUB_OUTPUT"
  echo "probe ${TOOL} (${NAMESPACE}): ok"
  exit 0
fi

# A non-zero exit alone does NOT mean the token is revoked: registry downtime, a timeout or
# rate-limiting look identical. Only call it dead if the service is reachable; otherwise report
# indeterminate, so the caller warns instead of raising a false revocation alarm.
http="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "$reach_url" 2>/dev/null)"
if [[ "$http" == "200" ]]; then
  echo "status=dead" >> "$GITHUB_OUTPUT"
  echo "probe ${TOOL} (${NAMESPACE}): failed (exit=${code}) and service reachable -> dead"
else
  echo "status=indeterminate" >> "$GITHUB_OUTPUT"
  echo "probe ${TOOL} (${NAMESPACE}): failed (exit=${code}) and service unreachable (http=${http}) -> indeterminate"
fi
exit 0
