# Registro de incidentes

> **Requisito 4.** Registro dos erros reais que agentes cometeram durante o trabalho e de qual mudança no harness (gate, hook, script ou documentação) impede a repetição. Cada incidente aponta o **commit** que introduziu a mudança de proteção.

Formato de cada incidente:

- **O que aconteceu** — o erro real cometido por um agente.
- **Mudança no harness** — qual gate, hook, script ou documentação impede a repetição.
- **Commit** — o hash do commit que introduz essa mudança (verificável com `git show --stat <hash>`).

## Incidentes

### 1. Seed não-idempotente quebra a segunda subida

**O que aconteceu.** O comando de subida herdou a seed do jeito que ela estava: `prisma.user.create` e `prisma.ticket.create` direto. A primeira subida funcionava, mas numa segunda execução o Postgres recusava o `create` com violação de unicidade no e-mail ("Unique constraint") e os chamados demo seriam duplicados.

**Mudança no harness.** A seed foi reescrita para ser idempotente: `upsert` por e-mail nos três usuários (com `update` vazio) e criação dos três chamados demo apenas quando `ticket.count() === 0`. Com isso o `scripts/up.sh` roda `npm run seed` com segurança em toda subida, inclusive na repetição sem derrubar.

**Commit:** `f0e0cdfb91edc04803150de2fa98f0d1e08e4d9e`

### 2. CLI dos scripts virava no-op por causa do symlink `/tmp → /private/tmp`

**O que aconteceu.** A checagem de "execução direta" (`invokedDirectly`) comparava `import.meta.url` — que o Node resolve através de symlink — com `pathToFileURL(process.argv[1])`, sem resolver. Num clone em `/tmp` no macOS (que é symlink para `/private/tmp`), os CLIs de `state.mjs` e `free-port.mjs` entravam no caminho errado e viravam no-op: as portas e o `state.env` saíam vazios.

**Mudança no harness.** A comparação passou a resolver os dois lados com `realpathSync` (`realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))`), em `scripts/lib/state.mjs` e `scripts/lib/free-port.mjs`.

**Commit:** `9ef23443c9834b89e4f5a6ccab923c2bf6f0e544`

### 3. Porta livre sondada no host errado — a segunda cópia colidia na porta default

**O que aconteceu.** A sonda de porta livre testava sempre em `127.0.0.1`. No macOS o `SO_REUSEADDR` permite um bind específico coexistir com um wildcard, então sondar em `127.0.0.1` não detectava a API (que escuta em `::`) nem o Postgres (em `0.0.0.0`) já em uso. Resultado: a segunda cópia tentava a porta default e o Docker falhava com "port is already allocated".

**Mudança no harness.** `findFreePort(preferred, host)` passou a receber o host de bind, e o `scripts/up.sh` sonda cada porta no mesmo host em que o componente escuta: API e Postgres em `0.0.0.0`, front em `127.0.0.1` (com `vite --host 127.0.0.1`).

**Commit:** `e0044cc8d759e64b7c57e33822d0a682782a0188`
