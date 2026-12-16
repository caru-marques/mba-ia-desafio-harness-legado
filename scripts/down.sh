#!/usr/bin/env bash
# scripts/down.sh — derruba o Balcão desta cópia: mata os processos (API, worker e
# front) junto com seus descendentes, remove o Postgres e o volume da cópia via
# `docker compose down -v`, e apaga o estado de runtime (state.env e pids).
#
# Preserva `.balcao/logs/` e `.balcao/uploads/` de propósito — o que é removido é
# só o estado de "subido", não os artefatos de diagnóstico nem os anexos.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

STATE_SCRIPT="$ROOT/scripts/lib/state.mjs"
STATE_FILE="$ROOT/.balcao/state.env"
PID_DIR="$ROOT/.balcao/pids"

log() { printf '%s\n' "$*" >&2; }
die() { printf 'erro: %s\n' "$*" >&2; exit 1; }

# ---- Estado ------------------------------------------------------------------
if [ ! -f "$STATE_FILE" ]; then
  log "nada para derrubar: .balcao/state.env não existe."
  exit 0
fi

COPY_ID="$(node "$STATE_SCRIPT" get COPY_ID)"
PROJECT_NAME="$(node "$STATE_SCRIPT" get PROJECT_NAME)"
PID_API="$(node "$STATE_SCRIPT" get PID_API)"
PID_WORKER="$(node "$STATE_SCRIPT" get PID_WORKER)"
PID_WEB="$(node "$STATE_SCRIPT" get PID_WEB)"

# `docker compose` (plugin v2) quando existir; senão `docker-compose` standalone.
if docker compose version >/dev/null 2>&1; then
  COMPOSE="docker compose"
elif docker-compose version >/dev/null 2>&1; then
  COMPOSE="docker-compose"
else
  die "nem 'docker compose' nem 'docker-compose' encontrado"
fi

# ---- Matar processos ----------------------------------------------------------
# Coleta um PID e todos os seus descendentes (recursivo). O `npm run ...` que o
# up.sh registra é só o pai; os servidores de verdade são netos (npm -> sh -> tsx/
# vite). Mata-se a árvore inteira, capturada de uma vez, para não deixar órfão.
declare -a TREE_PIDS=()

collect_tree() {
  local pid=$1
  [ -z "$pid" ] && return 0
  TREE_PIDS+=("$pid")
  local child
  for child in $(pgrep -P "$pid" 2>/dev/null || true); do
    collect_tree "$child"
  done
}

for pid in "$PID_API" "$PID_WORKER" "$PID_WEB"; do
  collect_tree "$pid"
done

if [ "${#TREE_PIDS[@]}" -gt 0 ]; then
  log "encerrando processos da cópia $COPY_ID (${#TREE_PIDS[@]} PID)..."
  # TERM de baixo para cima (filhos antes dos pais).
  for ((i = ${#TREE_PIDS[@]} - 1; i >= 0; i--)); do
    kill -TERM "${TREE_PIDS[$i]}" 2>/dev/null || true
  done

  # Espera um encerramento limpo; senão, escala para kill -9.
  sleep 2
  for pid in "${TREE_PIDS[@]}"; do
    if kill -0 "$pid" 2>/dev/null; then
      log "processo $pid não encerrou; escalando para kill -9."
      kill -9 "$pid" 2>/dev/null || true
    fi
  done
fi

# ---- Postgres + volume ---------------------------------------------------------
if [ -n "$PROJECT_NAME" ]; then
  log "derrubando Postgres (projeto $PROJECT_NAME)..."
  $COMPOSE --project-name "$PROJECT_NAME" down -v
fi

# ---- Estado de runtime -----------------------------------------------------------
rm -f "$STATE_FILE"
rm -f "$PID_DIR"/api.pid "$PID_DIR"/worker.pid "$PID_DIR"/web.pid

log "cópia $COPY_ID derrubada. Logs e anexos preservados em .balcao/."
