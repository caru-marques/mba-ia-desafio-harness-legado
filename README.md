# Balcão

Central de chamados. Clientes abrem chamados, uma IA faz a triagem (categoria e prioridade) em segundo plano, atendentes assumem, respondem e resolvem, e o admin acompanha as estatísticas.

- `api/`: API em Express + Prisma e o worker de triagem.
- `web/`: front em React + Vite.
- `blackbox/`: testes caixa-preta da API.

## Pré-requisitos

- Node.js 22 ou superior
- Docker (com o plugin `docker compose` ou o binário standalone `docker-compose`)

## Como rodar

A subida é um comando só, a partir da raiz:

```bash
bash scripts/up.sh     # sobe tudo: Postgres, API, worker e front
bash scripts/down.sh   # derruba tudo desta cópia (preserva logs e anexos)
```

O `up.sh` é **idempotente**: rodar de novo sem derrubar só imprime os endereços e termina. Ele não exige portas fixas nem `docker compose up -d` manual — aloca portas livres, um banco e uma pasta de anexos **próprios desta cópia** e sobe os três processos em background.

Ao terminar, o `up.sh` informa (na saída padrão):

```
=== Balcão no ar (cópia <id>) ===
API:        http://localhost:<porta-da-api>
Front:      http://localhost:<porta-do-front>
Banco:      postgresql://balcao:balcao@localhost:<porta-do-banco>/<nome-do-banco>
Container:  <nome-do-container-postgres>
Anexos:     <pasta-de-anexos>
Logs:       <pasta-de-logs>
Derrubar:   bash scripts/down.sh
```

Abra a URL do **Front** para usar o sistema. O `up.sh` também instala o hook de commit (gates rápidos) em `.git/hooks/`, sem passo extra.

## Contas da seed

| Papel | E-mail | Senha |
|---|---|---|
| admin | `admin@balcao.dev` | `Admin@123` |
| atendente | `agente@balcao.dev` | `Agente@123` |
| cliente | `cliente@balcao.dev` | `Cliente@123` |

## Gates

Rode a partir da raiz:

```bash
bash scripts/gates.sh          # todas as regras (G1–G12)
bash scripts/gates.sh --quick  # só G1 (tipo) + G2 (lint); usado no hook de commit
```

Cada violação sai como uma linha `G<ID> <arquivo>` (e `G10 <arquivo> <dependencia>` para dependência sem uso); o comando termina com código diferente de zero se alguma regra falhar.

| Regra | Ferramenta | O que impede |
|---|---|---|
| G1 | `tsc --noEmit` | erro de tipo em `api/` e `web/` |
| G2 | ESLint (`--max-warnings 0`) | variável/import sem uso e `any` explícito |
| G3 | Vitest | teste unitário da API quebrado |
| G4 | script `gates.mjs` | import de `@prisma/client`/`repositories` em `api/src/http/` |
| G5 | script `gates.mjs` | `process.env`/`import.meta.env` fora de `config/` |
| G6 | script `gates.mjs` | `express`/`multer`/`http` importado em `api/src/services/` |
| G7 | script `gates.mjs` | `openai` importado fora de `api/src/integrations/` |
| G8 | script `gates.mjs` | `web/` importando código de `api/` |
| G9 | script `gates.mjs` | import circular em `api/src`/`web/src` |
| G10 | knip | arquivo/export/dependência sem uso |
| G11 | script `gates.mjs` | `console.log`/`console.error` em `api/src/http/` |
| G12 | script `gates.mjs` | `new PrismaClient()` fora de `api/src/repositories/` e `api/src/jobs/` |

### Regras próprias (G11 e G12)

- **G11 — sem `console.log`/`console.error` em `api/src/http/`.** Log é borda, não handler: a camada HTTP devolve respostas e delega o resto; o diagnóstico fica na infraestrutura, não espalhado pelos handlers.
- **G12 — sem `new PrismaClient()` fora de `api/src/repositories/` e `api/src/jobs/`.** O acesso ao banco é responsabilidade da camada de repositórios (e do worker em `jobs/`). Instanciar o client fora desses lugares espalha a configuração de conexão e dificulta testes e a troca de fonte de dados.

### Aplicando os exemplos de violação

Há um exemplo versionado de cada regra própria em `scripts/regras-proprias/`. Para conferir que o gate pega, copie o exemplo para o lugar errado, rode os gates e desfaça:

```bash
# G11
cp scripts/regras-proprias/g11-console-log.ts.modelo api/src/http/console-log-exemplo.ts
bash scripts/gates.sh    # deve acusar "G11 api/src/http/console-log-exemplo.ts"
rm api/src/http/console-log-exemplo.ts

# G12
cp scripts/regras-proprias/g12-prisma-client.ts.modelo api/src/utils/prisma-exemplo.ts
bash scripts/gates.sh    # deve acusar "G12 api/src/utils/prisma-exemplo.ts"
rm api/src/utils/prisma-exemplo.ts
```

O arquivo de exemplo não é importado por ninguém, então o knip também o acusa como código morto (`G10`); isso é esperado — a linha que importa é a da regra própria.

## Decisões

### Isolamento das cópias

O projeto foi pensado para vários agentes trabalharem ao mesmo tempo, cada um numa worktree. Para duas cópias não brigarem entre si:

- Cada cópia deriva um **id** do caminho da pasta e guarda o estado em `.balcao/state.env` (`COPY_ID`, portas, banco, anexos, PIDs).
- Portas livres são alocadas na hora (API, front e banco), sem depender de `4000`/`5173`/`5432`.
- Cada cópia sobe o seu **Postgres próprio** (`docker compose --project-name balcao-<id>`) com banco `balcao_<id>` e volume isolado.
- Os **anexos** ficam em `.balcao/uploads/`, separados por cópia; o front de cada cópia recebe a URL da sua API via `web/.env` (`VITE_API_URL`).
- O **CORS** da API reflete a origem do front (`origin: true`), então cada front conversa com a sua API em qualquer porta alocada — sem origem fixa (a `5173` de antes quebrava a segunda cópia).
- A **seed** ficou idempotente (upsert por e-mail + chamados só com a base vazia), então rodar de novo não duplica nem falha.

### Correção das violações que já existiam

O código de partida violava várias invariantes. Foram corrigidas **sem mudar o comportamento da API** (a suíte caixa-preta em `blackbox/` é o contrato):

- **G5** — configuração centralizada em `api/src/config/env.ts` (zod) e `web/src/config/env.ts`, em vez de `process.env`/`import.meta.env` espalhados.
- **G6** — `HttpError` movido para `api/src/domain/`; os services deixaram de importar `express`/`multer`/`http`.
- **G4 + G7** — composition root (`api/src/composition.ts`) faz o wiring; rotas importam só services/integrations, e `openai` ficou restrito a `integrations/`.
- **G8** — tipos de domínio duplicados em `web/src/domain/`, desacoplando o front da API.
- **G9** — `formatTicketRef` movido para `api/src/utils/format.ts`, quebrando o ciclo entre services.
- **G10** — removidos `legacy-sla.ts`, as deps sem uso (`lodash`, `axios`) e exports mortos.
- **G11/G2** — `console.log` removido da camada `http/` e os `any` tipados até o `tsc --noEmit` passar.

### Documentação para agentes

- O `AGENTS.md` (índice, ≤60 linhas) é a porta de entrada dos agentes: subir/derrubar/gates, contas da seed e regras de camada, com progressive disclosure para o detalhe.
- O `CLAUDE.md` deixou de ser um manual longo e agora **aponta para o `AGENTS.md`**.
- O README (este arquivo) é a documentação para humanos.

## Registro de incidentes

Os erros reais de agentes durante o trabalho, e a mudança de harness que impede cada um de se repetir, estão em [docs/incidentes.md](docs/incidentes.md).

## Testes

**Unitários** (sem banco), dentro de `api/`:

```bash
cd api && npm test
```

**Integração** (banco separado `balcao_test`), dentro de `api/`. Primeiro crie e migre o banco de teste no Postgres da cópia e rode apontando para ele:

```bash
cd api
DATABASE_URL_TEST=postgresql://balcao:balcao@localhost:<porta-do-banco>/balcao_test npx prisma migrate deploy
DATABASE_URL_TEST=postgresql://balcao:balcao@localhost:<porta-do-banco>/balcao_test npm run test:integration
```

**Caixa-preta**, com a API e o worker no ar (o que o `up.sh` garante), a partir da raiz. A suíte usa `API_URL` (padrão `http://localhost:4000`):

```bash
API_URL=http://localhost:<porta-da-api> cd blackbox && npm test
```

## IA

Por padrão a API usa o modo fake (`AI_MODE=fake`), que classifica os chamados por palavras-chave e não precisa de chave nenhuma. Para usar a OpenAI, coloque `AI_MODE=openai` e preencha `OPENAI_API_KEY` em `api/.env` (e reinicie a API).

## Problemas comuns

- **Chamado parado em "Em triagem"**: o worker caiu. Veja `.balcao/logs/worker.log`; derrube e suba de novo (`bash scripts/down.sh` e `bash scripts/up.sh`).
- **Front em branco**: limpe o `localStorage` do navegador e faça login de novo.
- **"A API não responde" no `up.sh`**: há estado em `.balcao/state.env` mas a cópia não está saudável. Rode `bash scripts/down.sh` e suba de novo.
- **Seed**: é idempotente, então rodar de novo não duplica nem falha. Para zerar tudo, `bash scripts/down.sh` (remove o banco e o volume da cópia) e suba de novo.
