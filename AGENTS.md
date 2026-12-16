# AGENTS.md — Balcão (índice do harness)

Central de chamados: clientes abrem chamados, o worker faz a triagem com IA (fake por padrão), atendentes respondem e o admin acompanha os números. Três partes: `api/` (Express + Prisma + worker), `web/` (React + Vite) e `blackbox/` (testes caixa-preta). O detalhe de cada assunto está no `README.md` e nos scripts de `scripts/`.

## Subir, derrubar e rodar os gates

```bash
bash scripts/up.sh            # sobe tudo desta cópia (Postgres, API, worker, front)
bash scripts/down.sh          # derruba tudo desta cópia (preserva logs e anexos)
bash scripts/gates.sh         # roda todas as regras (G1–G12)
bash scripts/gates.sh --quick # só G1 (tipo) + G2 (lint) — é o que o hook roda
```

- O `up.sh` é idempotente: rodar de novo sem derrubar só imprime os endereços. Ele aloca portas, banco e pasta de anexos **próprios desta cópia** (por isso várias worktrees convivem) e informa a URL da API e do front, o banco, o container, os anexos, os logs e o comando de derrubar.
- O `up.sh` instala o hook `scripts/hooks/pre-commit` (gates rápidos) em `.git/hooks/` — todo commit passa por tipo + lint, sem passo extra.

## Contas da seed

| Papel | E-mail | Senha |
|---|---|---|
| admin | `admin@balcao.dev` | `Admin@123` |
| atendente | `agente@balcao.dev` | `Agente@123` |
| cliente | `cliente@balcao.dev` | `Cliente@123` |

## Regras de camada (gates G4–G12)

- `api/src/config/` é o único lugar de `process.env`; `web/src/config/` o único de `import.meta.env` (G5).
- `api/src/http/` não importa `@prisma/client`/`repositories` (G4) nem usa `console.log`/`console.error` (G11).
- `api/src/services/` não importa `express`, `multer` nem nada de `*/http/*` (G6).
- `api/src/integrations/` é o único lugar de `openai` (G7).
- `web/` nunca importa código de `api/` (G8). Sem ciclos de import (G9). Sem código morto (G10).
- `new PrismaClient()` só em `api/src/repositories/` e `api/src/jobs/` (G12).

## Testes

```bash
cd api && npm test      # unitários (api/src/**/*.test.ts, sem banco)
cd blackbox && npm test # caixa-preta (com API e worker no ar)
```

Integração: `cd api && npm run test:integration` — precisa do banco `balcao_test` criado e de `DATABASE_URL_TEST` apontando para ele (setup no `README.md`).
