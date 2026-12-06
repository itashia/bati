set -eu

action_path="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
workspace="${GITHUB_WORKSPACE:-$PWD}"
reports="$(mktemp -d)"
trap 'rm -rf -- "$reports"' EXIT

cd -- "$workspace/${BATI_ACTION_DIR:-.}"
export BATI_ACTION_PROJECT="$PWD"

run_check() {
  local name="$1" status=0
  shift
  node "$action_path/dist/cli.js" --json "$@" > "$reports/$name.json" || status="$?"
  printf '%s\n' "$status" > "$reports/$name.status"
}

if [[ "${BATI_ACTION_OFFLINE:-false}" == "true" ]]; then
  run_check doctor doctor . --check --offline
else
  run_check doctor doctor . --check
fi

run_check deps deps . --check

if [[ -n "${BATI_ACTION_OLD_SPEC:-}" && -n "${BATI_ACTION_NEW_SPEC:-}" ]]; then
  run_check diff api diff -- "$BATI_ACTION_OLD_SPEC" "$BATI_ACTION_NEW_SPEC"
fi

node "$action_path/scripts/annotations.mjs" "$reports"
