#!/usr/bin/env bash
# scripts/up.sh — sobe o Balcão inteiro (Postgres, API, worker e front) para esta cópia.
#
# Idempotente: se `.balcao/state.env` existe e a API da cópia responde em
# `/api/health`, só imprime os endereços e sai 0. Caso contrário, aloca portas
# livres, um banco e uma pasta de anexos próprios e sobe tudo.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

STATE_SCRIPT="$ROOT/scripts/lib/state.mjs"
FREE_PORT="$ROOT/scripts/lib/free-port.mjs"
LOG_DIR="$ROOT/.balcao/logs"
PID_DIR="$ROOT/.balcao/pids"

log()  { printf '%s\n' "$*" >&2; }
die()  { printf 'erro: %s\n' "$*" >&2; exit 1; }

install_hook() {
  local hook_src="$ROOT/scripts/hooks/pre-commit"
  local hook_dst="$ROOT/.git/hooks/pre-commit"
  # Só age em repositório git e quando o hook (Fase 4) existir.
  [ -d "$ROOT/.git/hooks" ] || return 0
  [ -f "$hook_src" ] || return 0
  cp "$hook_src" "$hook_dst"
  chmod +x "$hook_dst"
  log "hook pre-commit instalado em .git/hooks/pre-commit."
}

print_summary() {
  local db_container
  db_container="$($COMPOSE --project-name "$PROJECT_NAME" ps --format '{{.Name}}' db 2>/dev/null | head -1)"
  [ -z "$db_container" ] && db_container="$PROJECT_NAME-db-1"

  cat <<EOF
=== Balcão no ar (cópia $COPY_ID) ===
API:        http://localhost:$API_PORT
Front:      http://localhost:$WEB_PORT
Banco:      postgresql://balcao:balcao@localhost:$DB_PORT/$DB_NAME
Container:  $db_container
Anexos:     $UPLOAD_DIR
Logs:       $LOG_DIR
Derrubar:   bash scripts/down.sh
EOF
}

# ---- Pré-requisitos ----------------------------------------------------------
command -v node >/dev/null 2>&1   || die "Node.js não encontrado (pré-requisito: Node 22+)"
command -v docker >/dev/null 2>&1 || die "Docker não encontrado"
command -v curl >/dev/null 2>&1   || die "curl não encontrado"

# `docker compose` (plugin v2) quando existir; senão `docker-compose` standalone.
if docker compose version >/dev/null 2>&1; then
  COMPOSE="docker compose"
elif docker-compose version >/dev/null 2>&1; then
  COMPOSE="docker-compose"
else
  die "nem 'docker compose' nem 'docker-compose' encontrado"
fi

wait_db() {
  for _ in $(seq 1 30); do
    if $COMPOSE --project-name "$PROJECT_NAME" exec -T db pg_isready -U balcao -d "$DB_NAME" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  return 1
}

wait_http() {
  local url=$1 tries=${2:-30}
  for _ in $(seq 1 "$tries"); do
    if curl -fsS "$url" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  return 1
}

# ---- Hook (Fase 4) ----------------------------------------------------------------
# (Re)instala o gancho em toda execução — inclusive no caminho de idempotência —
# para garantir que toda cópia fique protegida sem passo extra.
install_hook

# ---- Idempotência ------------------------------------------------------------
if [ -f "$ROOT/.balcao/state.env" ]; then
  COPY_ID="$(node "$STATE_SCRIPT" get COPY_ID)"
  PROJECT_NAME="$(node "$STATE_SCRIPT" get PROJECT_NAME)"
  API_PORT="$(node "$STATE_SCRIPT" get API_PORT)"
  WEB_PORT="$(node "$STATE_SCRIPT" get WEB_PORT)"
  DB_PORT="$(node "$STATE_SCRIPT" get DB_PORT)"
  DB_NAME="$(node "$STATE_SCRIPT" get DB_NAME)"
  UPLOAD_DIR="$(node "$STATE_SCRIPT" get UPLOAD_DIR)"

  if [ -n "$API_PORT" ] && curl -fsS "http://localhost:$API_PORT/api/health" >/dev/null 2>&1; then
    log "cópia já está no ar; nada a fazer."
    print_summary
    exit 0
  fi

  die "há estado em .balcao/state.env mas a API não responde. Rode 'bash scripts/down.sh' e tente de novo."
fi

# ---- Dependências (npm ci respeita o lockfile; pula se já instalado) ----------
if [ ! -d "$ROOT/api/node_modules" ]; then
  log "instalando dependências da API (npm ci)..."
  (cd "$ROOT/api" && npm ci)
fi
if [ ! -d "$ROOT/web/node_modules" ]; then
  log "instalando dependências do front (npm ci)..."
  (cd "$ROOT/web" && npm ci)
fi

# ---- Alocação do estado desta cópia -------------------------------------------
COPY_ID="$(node -e 'console.log(require("node:crypto").createHash("sha256").update(process.argv[1]).digest("hex").slice(0, 8))' "$ROOT")"
PROJECT_NAME="balcao-$COPY_ID"
DB_NAME="balcao_$COPY_ID"
# Cada porta é sondada no mesmo host em que o componente vai escutar: a API
# (Express) e o Postgres (docker) escutam em wildcard, o front (Vite) em loopback.
API_PORT="$(node "$FREE_PORT" 4000 0.0.0.0)"
WEB_PORT="$(node "$FREE_PORT" 5173 127.0.0.1)"
DB_PORT="$(node "$FREE_PORT" 5432 0.0.0.0)"
UPLOAD_DIR="$ROOT/.balcao/uploads"
JWT_SECRET="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))')"

node "$STATE_SCRIPT" set \
  COPY_ID="$COPY_ID" \
  PROJECT_NAME="$PROJECT_NAME" \
  API_PORT="$API_PORT" \
  WEB_PORT="$WEB_PORT" \
  DB_PORT="$DB_PORT" \
  DB_NAME="$DB_NAME" \
  UPLOAD_DIR="$UPLOAD_DIR" \
  JWT_SECRET="$JWT_SECRET"

# ---- Postgres -----------------------------------------------------------------
log "subindo Postgres (projeto $PROJECT_NAME, porta $DB_PORT, banco $DB_NAME)..."
export DB_PORT DB_NAME
$COMPOSE --project-name "$PROJECT_NAME" up -d
wait_db || die "o banco não ficou pronto em 30s (veja 'docker ps' e os logs do container)."

# ---- Configuração (.env) -------------------------------------------------------
log "gerando api/.env e web/.env..."
cat > "$ROOT/api/.env" <<EOF
DATABASE_URL=postgresql://balcao:balcao@localhost:$DB_PORT/$DB_NAME
PORT=$API_PORT
AI_MODE=fake
OPENAI_API_KEY=
JWT_SECRET=$JWT_SECRET
UPLOAD_DIR=$UPLOAD_DIR
TRIAGE_INTERVAL_MS=2000
EOF

cat > "$ROOT/web/.env" <<EOF
VITE_API_URL=http://localhost:$API_PORT
EOF

# ---- Migrations + seed ---------------------------------------------------------
log "prisma generate + migrate deploy + seed..."
(cd "$ROOT/api" && npx prisma generate)
(cd "$ROOT/api" && npx prisma migrate deploy)
(cd "$ROOT/api" && npm run seed)

# ---- Processos em background ----------------------------------------------------
mkdir -p "$UPLOAD_DIR" "$LOG_DIR" "$PID_DIR"

log "subindo API, worker e front em background..."

(
  cd "$ROOT/api"
  nohup npm run start >"$LOG_DIR/api.log" 2>&1 &
  echo $! > "$PID_DIR/api.pid"
)

(
  cd "$ROOT/api"
  nohup npm run worker >"$LOG_DIR/worker.log" 2>&1 &
  echo $! > "$PID_DIR/worker.pid"
)

(
  cd "$ROOT/web"
  nohup npm run dev -- --port "$WEB_PORT" --host 127.0.0.1 >"$LOG_DIR/web.log" 2>&1 &
  echo $! > "$PID_DIR/web.pid"
)

PID_API="$(cat "$PID_DIR/api.pid")"
PID_WORKER="$(cat "$PID_DIR/worker.pid")"
PID_WEB="$(cat "$PID_DIR/web.pid")"
node "$STATE_SCRIPT" set PID_API="$PID_API" PID_WORKER="$PID_WORKER" PID_WEB="$PID_WEB"

# ---- Aguardar respostas ----------------------------------------------------------
log "aguardando API e front responderem..."
wait_http "http://localhost:$API_PORT/api/health" 30 \
  || die "a API não respondeu em /api/health (veja $LOG_DIR/api.log)."
wait_http "http://localhost:$WEB_PORT" 30 \
  || log "AVISO: o front não respondeu em 30s (veja $LOG_DIR/web.log)."

print_summary
