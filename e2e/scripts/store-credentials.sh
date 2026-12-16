#!/bin/bash
#
# One-time (and rotation) setup: store the TEST ACCOUNT login of ONE environment in the macOS Keychain.
#
#   cd e2e && ./scripts/store-credentials.sh dev            # default access control
#   cd e2e && ./scripts/store-credentials.sh prod --strict  # macOS prompts you on EVERY read
#   E2E_ENV=dev ./scripts/store-credentials.sh              # the environment can also come from E2E_ENV
#
# macOS only. On another system do not use this script: set E2E_CRED_SOURCE=env with E2E_USERNAME and
# E2E_PASSWORD (or E2E_CRED_SOURCE=op for 1Password) instead. See README, "Credentials".
#
# What it does
#   - Asks for the username (not a secret; shown as you type).
#   - Hands the password prompt to `security` itself (`-w` as the LAST option), so the password is
#     read silently from the terminal. It never appears in this script's variables, in argv, in the
#     process environment, in shell history, or in any file.
#   - Stores ONE item per environment: service "amplify-e2e-<environment>-resource", account = the username.
#     Any older item under that service is removed first, so there is never an ambiguous pair.
#
# Reading it back is done by e2e/lib/credentials.ts at run time, in memory only.
#
# Default vs --strict
#   default : the `security` tool (which created the item) may read it without a prompt while your
#             login keychain is unlocked. Any process running as you can run `security` too.
#   --strict: adds -T "" so NO application is pre-trusted: macOS asks for your keychain password
#             each time. Safer against local malware, but every automated run will prompt.
#
# Override the item name with E2E_KEYCHAIN_SERVICE if you ever need a second account (the same value must be set when running).

set -euo pipefail

ENV_NAME="${E2E_ENV:-}"
STRICT=0
for arg in "$@"; do
  case "$arg" in
    --strict) STRICT=1 ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    -*) echo "Unknown option: $arg" >&2; exit 2 ;;
    *) ENV_NAME="$arg" ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "The Keychain is macOS only. On this system use E2E_CRED_SOURCE=env (E2E_USERNAME + E2E_PASSWORD) or E2E_CRED_SOURCE=op. See README, 'Credentials'." >&2
  exit 2
fi
if [[ -z "$ENV_NAME" || ! "$ENV_NAME" =~ ^[a-z][a-z0-9-]{0,30}$ ]]; then
  echo "Say which environment: ./scripts/store-credentials.sh <environment>   (the name from your ~/.amplify-e2e/config.json, e.g. dev)" >&2
  exit 2
fi
SERVICE="${E2E_KEYCHAIN_SERVICE:-amplify-e2e-${ENV_NAME}-resource}"

if [[ ! -t 0 ]]; then
  echo "Run this in an interactive terminal (it prompts for the password)." >&2
  exit 2
fi

printf 'Test account username for "%s": ' "$ENV_NAME"
IFS= read -r USER_NAME
if [[ -z "$USER_NAME" ]]; then
  echo "No username given; nothing stored." >&2
  exit 2
fi

# Remove any previous item for this service (ignore "not found").
while security delete-generic-password -s "$SERVICE" >/dev/null 2>&1; do :; done

echo "Now enter the password when prompted (input is hidden; you will be asked twice)."
if [[ "$STRICT" == "1" ]]; then
  security add-generic-password -s "$SERVICE" -a "$USER_NAME" \
    -D "Amplify e2e test account ($ENV_NAME)" -T "" -w
else
  security add-generic-password -s "$SERVICE" -a "$USER_NAME" \
    -D "Amplify e2e test account ($ENV_NAME)" -w
fi

unset USER_NAME
echo "Stored in your login keychain as service \"$SERVICE\"."
echo "Check without revealing it:  cd e2e && E2E_ENV=$ENV_NAME npm run check-credentials"
