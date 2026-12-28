#!/usr/bin/env bash
# Zero Factory worktree pre-start :: hotcode-dev-zerovisual (Node/TypeScript/npm).
#
# The dispatcher runs this inside each isolated git worktree (cwd=worktree,
# clean child env + ZEROFACTORY_* vars) immediately before zf-builder prompt
# assembly. It hydrates node_modules, runs a fast baseline check, and prints a
# compact context block. Contract:
#
#   exit 0  -> ready; stdout (< 4,000 chars) is injected into the builder prompt.
#   exit 1  -> soft failure (hydration or baseline); combined output is injected
#              as "Worktree Pre-Start Warning" so the builder sees it immediately.
#   exit 78 -> EX_CONFIG; hard block (primary runtime missing / engines violation).
#              Aborts the builder launch without spending any LLM tokens.
#
# Design notes:
#   * node_modules is hydrated by COPYING from the main checkout when
#     package-lock.json sha256 matches -- NEVER a symlink: .gitignore uses
#     `node_modules/` (trailing slash = directory-only pattern), so a symlink
#     named node_modules would show up as an untracked file. cp -a keeps the
#     relative .bin symlinks intact. Fallback: npm ci --prefer-offline.
#   * The .node_modules-lock-hash marker convention is shared with
#     .zerofactory/precommit.sh (ensure_deps) so a prestart-hydrated tree
#     skips the gate's npm ci. Both artifacts written here (node_modules/,
#     .node_modules-lock-hash) are gitignored -> the script stays git-clean.
#   * Baseline = npm run typecheck (tsc --noEmit). The full Vitest suite and
#     the Prettier gate belong to .zerofactory/precommit.sh, not here.
#   * Idempotent: safe to run repeatedly; the cached path is a no-op.
set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

LOCKFILE="package-lock.json"
MARKER=".node_modules-lock-hash"

# ------------------------------------------------------------------ hard gates
if ! command -v node >/dev/null 2>&1; then
  echo "ZEROFACTORY PRESTART HARD BLOCK (78): 'node' not found in PATH -- the npm/TypeScript toolchain cannot run. Install Node.js >= 20 and re-dispatch."
  exit 78
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "ZEROFACTORY PRESTART HARD BLOCK (78): 'npm' not found in PATH -- dependencies and the gate cannot run. Install Node.js >= 20 (ships npm) and re-dispatch."
  exit 78
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "ZEROFACTORY PRESTART HARD BLOCK (78): node $(node -v 2>/dev/null) violates package.json engines (>=20.0.0). Upgrade Node.js and re-dispatch."
  exit 78
fi

# ---------------------------------------------------------- worktree context
BRANCH="$(git symbolic-ref --short -q HEAD 2>/dev/null || echo '(detached)')"
HEAD_SHA="$(git rev-parse --short HEAD 2>/dev/null || echo '(none)')"
DIRTY_COUNT="$(git status --porcelain 2>/dev/null | wc -l | tr -d '[:space:]')"
[ -n "$DIRTY_COUNT" ] || DIRTY_COUNT=0
NVMRC="$(cat .nvmrc 2>/dev/null || echo '-')"

# ------------------------------------------------------------ dep hydration
LOCK_HASH=""
if [ -f "$LOCKFILE" ]; then
  LOCK_HASH="$(sha256sum "$LOCKFILE" 2>/dev/null | awk '{print $1}')"
fi

DEPS_STATUS=""
HYDRATED=0

if [ -d node_modules ] && [ ! -L node_modules ] && [ -n "$LOCK_HASH" ] && [ -f "$MARKER" ] && [ "$(cat "$MARKER" 2>/dev/null)" = "$LOCK_HASH" ]; then
  DEPS_STATUS="cached (node_modules present, $LOCKFILE unchanged since last hydration)"
  HYDRATED=1
else
  # Mirror `npm ci` semantics: drop any stale/foreign tree first. rm -rf never
  # follows a node_modules symlink (it removes the link itself), so the
  # gitignore trailing-slash trap can never leave an untracked artifact.
  rm -rf node_modules

  # Fast path: copy from the main checkout when lockfiles match (sha256).
  COMMON_DIR="$(git rev-parse --git-common-dir 2>/dev/null || true)"
  if [ -n "$COMMON_DIR" ]; then
    case "$COMMON_DIR" in
      /*) MAIN_DIR="$(cd "$COMMON_DIR/.." && pwd)" ;;
      *)  MAIN_DIR="$(cd "$ROOT_DIR/$COMMON_DIR/.." && pwd)" ;;
    esac
    if [ "$MAIN_DIR" != "$ROOT_DIR" ] && [ -d "$MAIN_DIR/node_modules" ] && [ ! -L "$MAIN_DIR/node_modules" ] \
      && [ -n "$LOCK_HASH" ] && [ -f "$MAIN_DIR/$LOCKFILE" ] \
      && [ "$(sha256sum "$MAIN_DIR/$LOCKFILE" 2>/dev/null | awk '{print $1}')" = "$LOCK_HASH" ]; then
      mkdir -p node_modules
      if cp -a "$MAIN_DIR/node_modules/." node_modules/ 2>/dev/null; then
        printf '%s' "$LOCK_HASH" > "$MARKER"
        DEPS_STATUS="copied from main checkout ($MAIN_DIR) -- $LOCKFILE sha256 match"
        HYDRATED=1
      fi
    fi
  fi

  # Slow path fallback: clean install from the lockfile (or npm install when
  # the lockfile is missing -- an anomaly worth surfacing, not hiding).
  if [ "$HYDRATED" -eq 0 ]; then
    if [ -n "$LOCK_HASH" ]; then
      NPM_OUT="$(npm ci --prefer-offline --no-audit --no-fund 2>&1)" && NPM_RC=0 || NPM_RC=$?
      if [ "$NPM_RC" -eq 0 ]; then
        printf '%s' "$LOCK_HASH" > "$MARKER"
        DEPS_STATUS="npm ci --prefer-offline (clean lockfile install)"
        HYDRATED=1
      else
        DEPS_STATUS="FAILED: npm ci exited $NPM_RC (registry/network?); tail: $(printf '%s' "$NPM_OUT" | tail -c 300)"
      fi
    else
      NPM_OUT="$(npm install --prefer-offline --no-audit --no-fund 2>&1)" && NPM_RC=0 || NPM_RC=$?
      if [ "$NPM_RC" -eq 0 ]; then
        DEPS_STATUS="npm install (WARNING: $LOCKFILE missing -- unexpected, investigate)"
        HYDRATED=1
      else
        DEPS_STATUS="FAILED: npm install exited $NPM_RC and $LOCKFILE is missing; tail: $(printf '%s' "$NPM_OUT" | tail -c 300)"
      fi
    fi
  fi
fi

# ------------------------------------------------------------ baseline check
BASELINE="skipped (deps not hydrated or no tsconfig.json)"
TC_RC=0
BASELINE_TAIL=""
if [ "$HYDRATED" -eq 1 ] && [ -f tsconfig.json ]; then
  T0="$(date +%s)"
  TC_OUT="$(npm run typecheck 2>&1)" && TC_RC=0 || TC_RC=$?
  T1="$(date +%s)"
  ELAPSED=$((T1 - T0))
  if [ "$TC_RC" -eq 0 ]; then
    BASELINE="PASS -- npm run typecheck (tsc --noEmit) in ${ELAPSED}s"
  else
    BASELINE="FAIL -- npm run typecheck exited $TC_RC after ${ELAPSED}s (pre-existing baseline errors; tail below)"
    BASELINE_TAIL="$(printf '%s' "$TC_OUT" | tail -c 600)"
  fi
fi

# --------------------------------------------------------------- exit code
EXIT_CODE=0
[ "$HYDRATED" -eq 1 ] || EXIT_CODE=1
[ "$TC_RC" -eq 0 ] || EXIT_CODE=1

# ------------------------------------------------------------- context block
cat <<EOF
== Zero Factory prestart :: hotcode-dev-zerovisual ==
worktree : $ROOT_DIR
task     : ${ZEROFACTORY_TASK_ID:-(unset)} | board: ${ZEROFACTORY_BOARD_SLUG:-(unset)}
git      : $BRANCH @ $HEAD_SHA | dirty: $DIRTY_COUNT file(s)
runtime  : node $(node -v 2>/dev/null) | npm $(npm -v 2>/dev/null) | engines >=20 | .nvmrc: $NVMRC
deps     : $DEPS_STATUS
baseline : $BASELINE
verify   : ./.zerofactory/precommit.sh            # full gate: prettier + typecheck + vitest
           npx vitest run tests/unit/<file>      # targeted unit tests
           npm run build                         # tsup dist build
EOF

if [ -n "$BASELINE_TAIL" ]; then
  printf '%s\n' "--- baseline tail ---" "$BASELINE_TAIL"
fi

exit "$EXIT_CODE"