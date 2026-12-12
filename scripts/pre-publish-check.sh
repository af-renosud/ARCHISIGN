#!/bin/bash
# Pre-publish gate: lockfile URL check -> size guard -> typecheck -> lint -> database-change preview ->
# production build -> server Node tests -> full Playwright suite against a dedicated,
# self-managed test server.
# Stops at the first failure and prints a GO / NO-GO summary with timings.
#
# The browser test server runs in development mode with the E2E auth bypass,
# schedulers disabled and the local file/email sandbox. It must never point at
# production data. The same script runs in GitHub Actions (.github/workflows/ci.yml).
#
# Usage: ./scripts/pre-publish-check.sh
# Env overrides: E2E_PORT (default 5055), E2E_CHROMIUM_PATH, E2E_SERVER_TIMEOUT (seconds, default 120),
#   SCHEMA_PROD_CATALOG (production catalog snapshot JSON for the database-change preview),
#   ARCHISIGN_SCHEMA_ACK (comma-separated keys of destructive database changes that are intended)
set -uo pipefail

cd "$(dirname "$0")/.."

E2E_PORT="${E2E_PORT:-5055}"
E2E_SERVER_TIMEOUT="${E2E_SERVER_TIMEOUT:-120}"
LOG_DIR="generated-artifacts/pre-publish"
# Files and emails from the browser tests stay here: no Object Storage writes
# and no real emails (see server/testSandbox.ts).
SANDBOX_DIR="$(pwd)/generated-artifacts/test-sandbox"
mkdir -p "$LOG_DIR"

if [ "${NODE_ENV:-}" = "production" ] || [ "${REPLIT_DEPLOYMENT:-}" = "1" ]; then
  echo "Refusing to run the pre-publish gate in a production environment." >&2
  exit 2
fi
if [ -z "${DATABASE_URL:-}" ]; then
  echo "DATABASE_URL must point at the development database." >&2
  exit 2
fi

if [ -z "${E2E_CHROMIUM_PATH:-}" ] && command -v chromium >/dev/null 2>&1; then
  E2E_CHROMIUM_PATH="$(command -v chromium)"
fi
export E2E_CHROMIUM_PATH="${E2E_CHROMIUM_PATH:-}"

# Throwaway partner API key used only by the test server and the browser
# tests, so the gate never depends on (or exposes) a real tenant key.
E2E_ARCHIDOC_KEY="e2e-gate-$(date +%s)-$RANDOM"

STEP_NAMES=()
STEP_RESULTS=()
STEP_TIMES=()
SERVER_PID=""

stop_server() {
  if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill -TERM -- "-$SERVER_PID" 2>/dev/null || kill -TERM "$SERVER_PID" 2>/dev/null
    for _ in $(seq 1 20); do
      kill -0 "$SERVER_PID" 2>/dev/null || break
      sleep 0.5
    done
    kill -KILL -- "-$SERVER_PID" 2>/dev/null || true
  fi
  SERVER_PID=""
}

summary() {
  local verdict="$1"
  echo
  echo "================ PRE-PUBLISH GATE SUMMARY ================"
  for i in "${!STEP_NAMES[@]}"; do
    printf "  %-26s %-8s %6ss\n" "${STEP_NAMES[$i]}" "${STEP_RESULTS[$i]}" "${STEP_TIMES[$i]}"
  done
  echo "-----------------------------------------------------------"
  echo "  Logs: $LOG_DIR/"
  echo "  RESULT: $verdict"
  echo "==========================================================="
}

on_exit() { stop_server; }
trap on_exit EXIT
trap 'echo "Interrupted."; exit 130' INT TERM

run_step() {
  local name="$1"; shift
  local log="$LOG_DIR/$(echo "$name" | tr ' A-Z' '-a-z').log"
  echo
  echo ">>> [$name] $*"
  local start=$SECONDS
  "$@" 2>&1 | tee "$log"
  local status=${PIPESTATUS[0]}
  local elapsed=$((SECONDS - start))
  STEP_NAMES+=("$name")
  STEP_TIMES+=("$elapsed")
  if [ "$status" -eq 0 ]; then
    STEP_RESULTS+=("PASS")
  else
    STEP_RESULTS+=("FAIL")
    echo ">>> [$name] failed with exit code $status (log: $log)"
    summary "NO-GO"
    exit 1
  fi
}

browser_tests() {
  # Runs inside the tee pipeline's subshell, so it needs its own cleanup trap.
  trap stop_server EXIT
  if [ -z "$E2E_CHROMIUM_PATH" ]; then
    echo "No system chromium found; using Playwright's bundled browser (npx playwright install chromium)."
  fi
  if curl -s -o /dev/null "http://localhost:$E2E_PORT/health"; then
    echo "Port $E2E_PORT is already in use; set E2E_PORT to a free port." >&2
    return 1
  fi

  echo "Starting dedicated test server on port $E2E_PORT (development mode, auth bypass, schedulers off, local file/email sandbox)..."
  rm -rf "$SANDBOX_DIR"
  NODE_ENV=development PORT="$E2E_PORT" E2E_AUTH_BYPASS=1 ARCHISIGN_DISABLE_SCHEDULERS=1 \
    ARCHIDOC_API_KEY="$E2E_ARCHIDOC_KEY" \
    ARCHISIGN_TEST_SANDBOX=1 ARCHISIGN_TEST_STORAGE_DIR="$SANDBOX_DIR" \
    setsid npx tsx server/index.ts > "$LOG_DIR/test-server.log" 2>&1 &
  SERVER_PID=$!

  local ready=""
  for _ in $(seq 1 "$E2E_SERVER_TIMEOUT"); do
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
      echo "Test server exited during start-up; see $LOG_DIR/test-server.log" >&2
      tail -20 "$LOG_DIR/test-server.log" >&2
      return 1
    fi
    if [ "$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$E2E_PORT/")" = "200" ]; then
      ready=1; break
    fi
    sleep 1
  done
  if [ -z "$ready" ]; then
    echo "Test server did not become ready within ${E2E_SERVER_TIMEOUT}s" >&2
    return 1
  fi

  E2E_BASE_URL="http://localhost:$E2E_PORT" E2E_AUTH_BYPASS=1 ARCHIDOC_API_KEY="$E2E_ARCHIDOC_KEY" \
    npx playwright test
  local status=$?
  stop_server
  return $status
}

echo "ArchiSign pre-publish gate — $(date -u +"%Y-%m-%d %H:%M:%SZ")"
run_step "Lockfile URLs" node scripts/normalize-lockfile.mjs --check
run_step "Size guard" npx tsx scripts/size-guard.ts
run_step "Typecheck" npm run check
run_step "Lint" npx eslint . --max-warnings=0
if [ -n "${SCHEMA_PROD_CATALOG:-}" ]; then
  run_step "Database-change preview" npx tsx scripts/schema-preview.ts --prod-catalog "$SCHEMA_PROD_CATALOG"
else
  run_step "Database-change preview" npx tsx scripts/schema-preview.ts
fi
run_step "Production build" npm run build
run_step "Server tests" ./scripts/run-node-tests.sh
run_step "Browser tests" browser_tests
summary "GO"
