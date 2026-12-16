# CLAUDE.md

Instruções para o Claude Code neste repositório.

O [`AGENTS.md`](./AGENTS.md) é o índice do harness — leia-o antes de qualquer tarefa. Ele traz como subir/derrubar (`scripts/up.sh`/`scripts/down.sh`), rodar os gates (`scripts/gates.sh`), as contas da seed e as regras de camada (G1–G12). O detalhe de cada assunto está no `README.md` e nos scripts de `scripts/`.

Regras que valem sempre:

- Responda em português.
- Não mude o comportamento da API: rotas, corpos, status e códigos de erro. A suíte caixa-preta em `blackbox/` é o contrato.
- Nunca faça commit do `.env` (nem de `api/.env`/`web/.env`).
- Não instale bibliotecas novas nem crie/delete arquivos sem necessidade — pergunte antes.
- O hook `scripts/hooks/pre-commit` roda os gates rápidos (tipo + lint) a cada commit; só contorne com `--no-verify` em último caso.
