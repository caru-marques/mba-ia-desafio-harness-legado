# Plano de implementação — Harness do Balcão

> Baseado no `ENUNCIADO.md`. Objetivo: instalar o harness (subir/derrubar por cópia, gates, hook, documentação e registro de incidentes), sem mudar o comportamento da API.

## Diagnóstico do estado atual

**Invariantes que o código de hoje já viola** (vão precisar de refatoração real):

| Regra | Violações encontradas |
|---|---|
| G1 | **OK (0 erros)** — `tsc --noEmit` passa em `api/` e `web/` (confirmado na Fase 0) |
| G2 | **Não há ESLint configurado.** Vários `any` explícitos (routes, middlewares, errors, repositories, worker) |
| G4 | `http/routes/tickets.ts`, `attachments.ts`, `auth.ts` importam repositories; `health.ts` e `stats.ts` importam `prisma` de `repositories/prisma` |
| G5 | `process.env` em `main.ts`, `http/middlewares/auth.ts`, `http/routes/tickets.ts`, `integrations/ai-client.ts`, `jobs/triage-worker.ts`, `services/attachment-service.ts`. `import.meta.env` em `web/src/api/client.ts`, `api/tickets.ts`, `pages/TicketDetailPage.tsx` |
| G6 | `services/ticket-service.ts` e `services/attachment-service.ts` importam `../http/errors`; `attachment-service.ts` importa `type { Request } from 'express'` |
| G7 | `http/routes/tickets.ts` importa `openai` (só deveria estar em `integrations/`) |
| G8 | `web/src/api/tickets.ts` e `pages/TicketDetailPage.tsx` importam `../../../api/src/domain/ticket` (o front já importa da API!) |
| G9 | Ciclo `ticket-service.ts` ↔ `notification-service.ts` (`formatTicketRef`) |
| G10 | Arquivo morto `utils/legacy-sla.ts`; deps sem uso `lodash` (api) e `axios` (web); exports sem uso (`calculateSlaDeadline`, `SLA_HOURS`, etc.) |
| G11 | `console.log` em `http/errors.ts` (linha 33) e `http/routes/health.ts` (linha 11) — log na borda |
| G12 | **OK (0)** — `new PrismaClient()` só em `repositories/prisma.ts` e `jobs/triage-worker.ts` |

**Pistas do enunciado confirmadas:** a doc mente (`npm run migrate` não existe; o comando real é `npx prisma migrate deploy`), a seed não é idempotente (usa `create`), e tudo com endereço fixo (portas 4000/5173/5432, `cors` fixo em `http://localhost:5173`, `/tmp/balcao/uploads`, `VITE_API_URL` fixo em `4000`) vira conflito na segunda cópia.

**Bloqueio de `.env`:** regra de *deny* nas permissões do Claude Code (bloqueia leitura **e** escrita de `.env`/`.env.example`) + hook `block-sensitive-files.sh` (bloqueia `cp .env.example .env` no shell). Na Fase 0 o conteúdo foi fornecido pelo usuário e o `api/.env` foi criado manualmente. Impacto na Fase 1: o `up.sh` gera o `.env` por script (fora do sandbox do Claude), então não é bloqueado; mas o Claude não consegue ler/escrever `.env` diretamente durante o desenvolvimento.

## Decisões de arquitetura (resumo)

- **Isolamento por cópia:** cada cópia ganha um **id** (derivado do path, armazenado em `.balcao/state.env`), **portas livres** próprias (API, front, Postgres), **um container Postgres próprio** (`docker compose --project-name balcao-<id>`), **banco próprio** e **pasta de anexos própria**. O front de cada cópia recebe o `VITE_API_URL` da sua API via `web/.env`.
- **Seed idempotente:** `upsert` por e-mail nos usuários + criação dos 3 chamados apenas se a base estiver vazia.
- **Ferramentas de gates:** `tsc --noEmit` (G1), **ESLint + typescript-eslint** (G2), **Vitest** (G3), script próprio em Node para as regras de arquitetura G4–G9, **knip** (G10). Orquestradas por `scripts/gates.sh` → `scripts/gates.mjs`, que roda tudo e imprime `G<ID> <arquivo>` no final.
- **Regras próprias:** G11 (sem `console.log`/`console.error` em `http/`) e G12 (sem `new PrismaClient()` fora de `repositories/` e `jobs/`).
- **Hook:** `scripts/hooks/pre-commit` (roda gates `--quick` = tipo+lint), instalado no clone pelo próprio `up.sh`.

---

## Fase 0 — Subir o sistema base e sentir o problema

- [x] `git pull` e `npm install` em `api/` e `web/`
- [x] `docker compose up -d` e subir tudo seguindo o README atual (3 terminais)
- [x] Conferir login das 3 contas da seed e triagem fake de um chamado
- [x] **Autorização:** pedir permissão para ler `api/.env.example` (conteúdo sensível)
- [x] Rodar `npx prisma migrate deploy` + `npm run seed` **duas vezes** e registrar o erro de "Unique constraint" (motivação da seed idempotente)
- [x] Rodar `tsc --noEmit` em `api/` e `web/` e anotar os erros de tipo atuais (baseline do G1)
- [x] Criar branch de trabalho (não commitar direto na `main` até o fim)

---

## Fase 1 — Ambiente que sobe sozinho (Requisito 1)

### 1.1 Estrutura de estado e portas
- [x] Adicionar `.balcao/` ao `.gitignore` (estado runtime: `state.env`, `logs/`, `pids/`)
- [x] Criar `scripts/lib/` com helper de **porta livre** (Node `net` — Node 22 é pré-requisito garantido)
- [x] Definir formato de `.balcao/state.env`: `COPY_ID`, `API_PORT`, `WEB_PORT`, `DB_PORT`, `DB_NAME`, `UPLOAD_DIR`, `JWT_SECRET`, `PROJECT_NAME`, `PID_API`, `PID_WORKER`, `PID_WEB`

### 1.2 Parametrizar o docker-compose
- [x] Editar `docker-compose.yml` para aceitar `DB_PORT` (default 5432) e `DB_NAME` (default `balcao`); volume `pgdata` prefixado pelo project-name (isolação automática por `--project-name`)
- [x] Garantir que rodar `docker compose up -d` **sem variáveis** preserva o comportamento antigo (porta 5432 / banco `balcao`)

### 1.3 `scripts/up.sh`
- [x] Pré-requisitos: verificar Node e Docker
- [x] `npm ci` em `api/` e `web/` se `node_modules` ausente (respeita o lockfile — dica do enunciado); pular se já instalado
- [x] Idempotência: se `.balcao/state.env` existe e a API da cópia responde em `/api/health`, imprimir endereços e sair 0 (rodar de novo sem derrubar funciona)
- [x] Se não existe: gerar `COPY_ID`, alocar portas livres (API, front, DB), `UPLOAD_DIR` e `JWT_SECRET`; gravar `state.env`
- [x] Subir Postgres: `docker compose --project-name balcao-<id> up -d` com `DB_PORT`/`DB_NAME`
- [x] Aguardar banco saudável (retry com `pg_isready`/`prisma`)
- [x] Gerar `api/.env` (DATABASE_URL, PORT, AI_MODE=fake, OPENAI_API_KEY="", JWT_SECRET, UPLOAD_DIR, TRIAGE_INTERVAL_MS) e `web/.env` (VITE_API_URL)
- [x] `npx prisma generate` + `npx prisma migrate deploy` + `npm run seed` (idempotente)
- [x] Subir em background: API, worker, front (nohup + PID + logs em `.balcao/logs/`)
- [x] Aguardar `/api/health` e o front responder
- [x] **Instalar o hook** (Fase 4) — já fica ativo "sem passo extra"
- [x] Imprimir: URL da API, URL do front, banco (URL + nome + container), pasta de anexos, pasta de logs, e o comando de derrubar

### 1.4 `scripts/down.sh`
- [x] Ler `state.env`; se ausente, avisar e sair
- [x] Matar PIDs de API/worker/front (escalar para `kill -9`)
- [x] `docker compose --project-name balcao-<id> down -v` (só aquela cópia)
- [x] Remover `state.env` e pids; preservar logs

### 1.5 Seed idempotente
- [x] Reescrever `api/prisma/seed.ts`: `upsert` dos 3 usuários por e-mail; criar os 3 chamados demo só se `ticket.count() === 0`
- [x] Testar `up` **duas vezes seguidas** (sem derrubar) → sem erro e sem duplicar seed

### 1.6 Validação do Requisito 1
- [x] Clone limpo em pasta nova → `up` sobe tudo e informa endereços
- [x] `up` de novo sem derrubar → termina sem erro
- [x] Duas worktrees (`copia-a`/`copia-b`) → portas/banco/anexos diferentes; login nas duas; chamado numa não aparece na outra; triagem independente
- [x] Anexo `.txt` aparece só na pasta de anexos da cópia que o criou
- [x] `down` da `copia-b` não afeta a `copia-a`; subir `copia-b` de novo funciona

---

## Fase 2 — Gates (Requisito 2)

### 2.1 Infraestrutura
- [x] Adicionar devDeps: `eslint`, `@eslint/js`, `typescript-eslint`, `knip` (autorizado pelo enunciado — "ferramentas de dev à vontade")
- [x] Criar `api/eslint.config.mjs` e `web/eslint.config.mjs`: `no-unused-vars` e `no-explicit-any` como **error** + `--max-warnings 0`; reconhecer globals do Vitest em `*.test.ts`
- [x] Adicionar scripts `typecheck` (`tsc --noEmit`) em `api/` e `web/`
- [x] Criar `knip.json` (entry points, testes, ignorar `kit-gates/`, restrito a `api/src` e `web/src`)

### 2.2 Orquestrador `scripts/gates.mjs`
- [x] Rodar **todas** as verificações e só sair no fim (nunca parar na primeira falha)
- [x] Normalizar saídas para `G<ID> <caminho-relativo>` (e `G10 <arquivo> <dependencia>` para dep sem uso)
- [x] Exit code ≠ 0 se qualquer regra falhar
- [x] Suportar flag `--quick` (só G1+G2) para o hook
- [x] `scripts/gates.sh` como wrapper (`node scripts/gates.mjs "$@"`)

### 2.3 Implementar cada regra (G1–G10)
- [x] **G1** — `tsc --noEmit` em api e web
- [x] **G2** — `eslint --max-warnings 0` em api e web (pega variável/import sem uso e `any`)
- [x] **G3** — `vitest run` (unitários `api/src/**/*.test.ts`)
- [x] **G4** — script: nenhum import de `@prisma/client` nem `*/repositories/*` em `api/src/http/**`
- [x] **G5** — script: `process.env` só em `api/src/config/**`; `import.meta.env` só em `web/src/config/**`
- [x] **G6** — script: `api/src/services/**` não importa `express`, `multer` nem `*/http/*` (inclusive `import type`)
- [x] **G7** — script: `openai` só em `api/src/integrations/**`
- [x] **G8** — script: `web/**` não importa de `api/**` (inclusive `import type`)
- [x] **G9** — script: detecção de ciclo por grafo de imports em `api/src` e `web/src`
- [x] **G10** — `knip`: arquivo sem uso, export sem uso (inclusive tipo), dependência sem uso
- [x] Rodar `bash kit-gates/verificar.sh . "bash scripts/gates.sh"` e corrigir até **todas `barrada`**

### 2.4 Regras próprias (≥2)
- [x] **G11** — "Nenhum `console.log`/`console.error` em `api/src/http/`" (log é borda, não handler)
- [x] **G12** — "Nenhum `new PrismaClient()` fora de `api/src/repositories/` e `api/src/jobs/`"
- [x] Documentar motivação de cada uma (README + comentário no gate)
- [x] Criar **exemplo de violação versionado** para cada regra (arquivo fora de `api/src`/`web/src`, ex. patch/`.modelo` em `scripts/regras-proprias/`), com instrução de como aplicar no README
- [x] Conferir que aplicar o exemplo faz os gates falharem e desfazer

---

## Fase 3 — Refatorar o código para os gates passarem (sem mudar comportamento)

### 3.1 G5 — centralizar configuração
- [x] Expandir `api/src/config/env.ts` (zod): `DATABASE_URL`, `NODE_ENV`, `PORT` (default 4000), `JWT_SECRET`, `AI_MODE` (default `fake`), `OPENAI_API_KEY`, `UPLOAD_DIR`, `TRIAGE_INTERVAL_MS`
- [x] Criar `web/src/config/env.ts` exportando `API_URL`
- [x] Atualizar todos os pontos de `process.env`/`import.meta.env` para usar `config` (main, auth middleware, ai-client, attachment-service, triage-worker, client.ts, tickets.ts, TicketDetailPage)
- [x] Atualizar `api/.env.example` (com autorização)

### 3.2 G6 — tirar `express`/`http` dos services
- [x] Mover `HttpError` para `api/src/domain/http-error.ts`; `http/errors.ts` re-exporta
- [x] `attachment-service`: assinatura `upload(user, file, ticketId)` sem `Request`; tipar `UploadedFile`
- [x] Atualizar imports dos services para `domain/http-error`
- [x] Atualizar `attachment-service.test.ts` e `ticket-service.test.ts` (imports + assinatura)

### 3.3 G4 + G7 — composition root
- [x] Criar `api/src/composition.ts` (wiring repositories → services)
- [x] Criar `stats-service` (+ repository de stats) e `health-service`
- [x] Criar `suggestion-service` (usa `suggestReply` de `integrations/ai-client`; remove `openai` e `userRepository` da rota)
- [x] Rotas `tickets`, `attachments`, `auth`, `health`, `stats` passam a importar só services/integrations
- [x] Manter o formato exato das respostas (contrato da caixa-preta)

### 3.4 G8 — desacoplar front da API
- [x] Criar tipos de domínio duplicados em `web/src/domain/ticket.ts`
- [x] Atualizar `web/src/api/tickets.ts` e `pages/TicketDetailPage.tsx` para importar de lá

### 3.5 G9 — quebrar o ciclo
- [x] Mover `formatTicketRef` para `api/src/utils/format.ts`; atualizar `notification-service` e o teste

### 3.6 G10 — remover mortos
- [x] Apagar `api/src/utils/legacy-sla.ts`
- [x] Remover `calculateSlaDeadline`, `SLA_HOURS` (e des-exportar `PAGE_SIZE`), exports não usados apontados pelo knip
- [x] Remover deps sem uso `lodash` (api) e `axios` (web)
- [x] Revisar/remover qualquer outro export sem uso que o knip acusar

### 3.7 G11 — tirar `console.log`/`console.error` da borda
- [x] Remover `console.log` de `api/src/http/errors.ts` (linha 33) e `api/src/http/routes/health.ts` (linha 11); o diagnóstico vai para fora da camada http (a G12 já nasce limpa)

### 3.8 G2/G1 — limpar `any` e tipos
- [x] Tipar `asyncHandler`, `errorHandler`, `req.user` (declaration merging do Express), serializers `toTicketJson`/`toReplyJson`, `serializeUser`, `catch (err: any)` → `unknown`
- [x] Corrigir erros de tipo até `tsc --noEmit` passar em api e web

### 3.9 Validação de não-regressão
- [x] `npm test` (unitários) verde
- [x] Subir e rodar a **suíte caixa-preta** do repo base contra a cópia (`blackbox/`), sem chave de IA

---

## Fase 4 — Hook de Git (Requisito 2, final)

- [x] Criar `scripts/hooks/pre-commit` que roda `bash scripts/gates.sh --quick` e bloqueia em falha
- [x] Fazer `up.sh` instalá-lo (`cp` para `.git/hooks/pre-commit` + `chmod +x`)
- [ ] Testar em clone novo: commit com erro de tipo → bloqueado; commit com variável sem uso → bloqueado
- [ ] Conferir que a config do hook mostra que roda **tipo e lint**

---

## Fase 5 — Documentação (Requisito 3)

- [ ] Escrever `AGENTS.md` (≤60 linhas): como subir/derrubar/gates, contas da seed, regras de camada, onde está o detalhe
- [ ] Reescrever `CLAUDE.md` para **apontar para o `AGENTS.md`** (sai de cena a versão atual)
- [ ] Validar que **todo comando e caminho** citado no `AGENTS.md` existe e funciona
- [ ] Reescrever `README.md` para humanos com as seções do **Entregável**: como rodar (pré-requisitos, subir/derrubar/gates, o que a subida informa), contas da seed, gates (G1–G10 + regras próprias, ferramenta de cada uma, como aplicar os exemplos), decisões (isolamento, correções de violações, mudanças na doc) e link do registro de incidentes

---

## Fase 6 — Registro de incidentes (Requisito 4)

- [ ] Criar `docs/incidentes.md`
- [ ] Registrar **≥3 erros reais de agentes** usados no trabalho, cada um com: o que aconteceu, qual mudança no harness (gate/hook/script/doc) impede a repetição, e o **hash do commit** dessa mudança
- [ ] Garantir que cada hash aponta para commit que mexe no harness (`git show --stat <hash>`)

---

## Fase 7 — Validação final (fluxo completo do avaliador)

- [ ] Reproduzir os **passos 1–11** do "Fluxo do avaliador" um a um
- [ ] `bash kit-gates/verificar.sh . "bash scripts/gates.sh"` → saída 0 (todas `barrada`)
- [ ] Aplicar os exemplos das regras próprias e conferir que falham
- [ ] `git grep -nE "eslint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck" -- api/src web/src` → nada
- [ ] `wc -l AGENTS.md` ≤ 60
- [ ] `ls -d api/src/config api/src/domain api/src/http api/src/services api/src/repositories api/src/integrations api/src/main.ts api/src/jobs/triage-worker.ts web/src web/src/main.tsx` → tudo presente
- [ ] Commit final na `main` do fork público (mensagem curta + atribuição `Co-Authored-By: Claude Code <noreply@anthropic.com>`)

---

## Observações / riscos

- **`docker compose` (plugin v2) ausente na máquina de dev:** só o binário standalone `docker-compose` (v5.1.3) está instalado; `docker compose` não existe. O README/CLAUDE.md/ENUNCIADO usam `docker compose`. Os scripts do harness (Fase 1.2–1.4) precisam detectar o comando disponível (`docker compose` → fallback `docker-compose`) para rodar tanto na máquina do avaliador quanto localmente.
- **knip (G10)** é a parte mais sensível a config: entry points, arquivos de teste, `kit-gates/` ignorado e restrição a `api/src`/`web/src` precisam estar certos, senão gera falso positivo/negativo. Rodar o `kit-gates` a cada ajuste de config (dica do enunciado).
- **`import type` nas regras G6/G8** é o caso traiçoeiro citado no enunciado: cobrir explicitamente no parser de imports.
- **`npm ci` vs `npm install`**: confirmado na Fase 0 — `npm install` reescreveu os `package-lock.json` de `api/` e `web/` (metadados). O up usará `npm ci` (respeita o lockfile) e testará em clone limpo para confirmar a dica do enunciado.
- **Comportamento congelado:** nenhuma resposta/status/código de erro da API muda; a caixa-preta é o cinto de segurança.
