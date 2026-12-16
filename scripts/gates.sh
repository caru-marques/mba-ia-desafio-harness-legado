#!/usr/bin/env bash
# scripts/gates.sh — wrapper do orquestrador de gates.
#
# Roda `scripts/gates.mjs` a partir da raiz do repositório (não importa o
# diretório atual), repassando os argumentos (ex.: `--quick`).

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec node "$ROOT/scripts/gates.mjs" "$@"
