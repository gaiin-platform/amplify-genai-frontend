# Load temporary AWS credentials into THIS shell without them touching shell history or disk.
#
#   source scripts/aws-env.sh                  # silent prompts, one value at a time
#   source scripts/aws-env.sh --from-clipboard # macOS only (pbpaste/pbcopy). Copy the "export AWS_..." block from the
#                                              # AWS access portal first; this reads it, then clears the clipboard
#   source scripts/aws-env.sh --clear          # remove the three variables from this shell
#
# It must be SOURCED (not executed) so the exports land in your shell. Works in zsh and bash.
#
# Why this is safer than pasting `export` lines at the prompt:
#   - nothing you paste is ever a typed command, so it cannot enter shell history;
#   - from the clipboard we extract ONLY the three AWS_* values with a strict pattern and never
#     eval/execute the text, so a malicious clipboard cannot run code;
#   - the clipboard is wiped afterwards.
# The values then live only in this shell's environment (and children it starts), never in a file.
# Nothing here prints a credential. They expire on their own (typically 1-12h); open a new
# terminal or run --clear when done.
#
# Optional instead: use an SSO profile and skip this script:  export AWS_PROFILE=<profile>

_e2e_aws_usage() { echo "usage: source scripts/aws-env.sh [--from-clipboard | --clear]"; }

_e2e_aws_pick() { # $1=KEY, stdin=text  -> prints value for KEY only if it is well-formed
  sed -nE "s/^[[:space:]]*(export[[:space:]]+)?$1=[\"']?([A-Za-z0-9\/+=_.:-]+)[\"']?[[:space:]]*\$/\2/p" | head -n 1
}

_e2e_aws_main() {
  case "${1:-}" in
    --clear)
      unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
      echo "Cleared AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY / AWS_SESSION_TOKEN from this shell."
      return 0 ;;
    --from-clipboard)
      local text
      if ! command -v pbpaste >/dev/null 2>&1; then
        echo "--from-clipboard needs macOS (pbpaste/pbcopy). Use the silent prompts (no argument) or AWS_PROFILE instead." >&2
        return 1
      fi
      text="$(pbpaste)"
      local id secret token
      id="$(printf '%s\n' "$text" | _e2e_aws_pick AWS_ACCESS_KEY_ID)"
      secret="$(printf '%s\n' "$text" | _e2e_aws_pick AWS_SECRET_ACCESS_KEY)"
      token="$(printf '%s\n' "$text" | _e2e_aws_pick AWS_SESSION_TOKEN)"
      text=""
      if [ -z "$id" ] || [ -z "$secret" ]; then
        echo "Clipboard does not contain AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY lines. Nothing loaded." >&2
        return 1
      fi
      export AWS_ACCESS_KEY_ID="$id" AWS_SECRET_ACCESS_KEY="$secret"
      if [ -n "$token" ]; then export AWS_SESSION_TOKEN="$token"; else unset AWS_SESSION_TOKEN; fi
      printf '' | pbcopy
      echo "Loaded credentials from the clipboard (session token: $([ -n "$token" ] && echo yes || echo no)). Clipboard cleared."
      ;;
    "" )
      local id secret token
      printf 'AWS_ACCESS_KEY_ID (hidden): ';     IFS= read -rs id;     echo
      printf 'AWS_SECRET_ACCESS_KEY (hidden): '; IFS= read -rs secret; echo
      printf 'AWS_SESSION_TOKEN (hidden, Enter if none): '; IFS= read -rs token; echo
      if [ -z "$id" ] || [ -z "$secret" ]; then echo "Missing key id or secret. Nothing loaded." >&2; return 1; fi
      export AWS_ACCESS_KEY_ID="$id" AWS_SECRET_ACCESS_KEY="$secret"
      if [ -n "$token" ]; then export AWS_SESSION_TOKEN="$token"; else unset AWS_SESSION_TOKEN; fi
      echo "Loaded credentials (session token: $([ -n "$token" ] && echo yes || echo no))."
      ;;
    *) _e2e_aws_usage >&2; return 2 ;;
  esac
  # The region comes from your local config (services.region), so none is set here.
  echo "Next: python3 services/preflight.py   (checks they work and that the account is on the allowlist for this environment)"
}

_e2e_aws_main "$@"
_e2e_rc=$?
unset -f _e2e_aws_main _e2e_aws_pick _e2e_aws_usage
return $_e2e_rc 2>/dev/null || exit $_e2e_rc
