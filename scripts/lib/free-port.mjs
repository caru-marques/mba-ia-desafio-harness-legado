// scripts/lib/free-port.mjs
//
// Helper de porta livre, usado pelo `up.sh` para alocar portas próprias por cópia
// (API, front e Postgres). Usa o módulo `net` do Node — Node 22 é pré-requisito
// garantido do projeto, então não há dependência externa.
//
// Como módulo:
//   import { findFreePort } from './free-port.mjs'
//   const port = await findFreePort()          // porta efêmera, escolhida pelo SO
//   const port = await findFreePort(4000)      // tenta a 4000; se ocupada, cai para efêmera
//
// Como CLI (para shell):
//   node scripts/lib/free-port.mjs                 # porta livre (host 0.0.0.0)
//   node scripts/lib/free-port.mjs 4000            # tenta a 4000 primeiro (host 0.0.0.0)
//   node scripts/lib/free-port.mjs 5173 127.0.0.1  # tenta a 5173 no loopback IPv4

import net from 'node:net'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * Encontra uma porta TCP livre no host.
 *
 * Abre um servidor de teste e pergunta ao SO qual porta foi atribuída; em seguida
 * fecha o servidor e devolve a porta. Com `preferred = 0` (padrão), o SO escolhe
 * uma porta efêmera livre — sem colisão entre cópias rodando ao mesmo tempo.
 *
 * @param {number} preferred Porta preferida. Se estiver livre, é usada; senão o
 *   SO escolhe uma efêmera. Use 0 (padrão) para sempre deixar o SO escolher.
 * @param {string} host Endereço de bind do servidor de teste. Deve casar com o
 *   host em que o componente de fato vai escutar (ex.: `0.0.0.0` para a API e o
 *   Postgres, que escutam em wildcard; `127.0.0.1` para o front, que escuta em
 *   loopback). No macOS o `SO_REUSEADDR` permite coexistir um bind específico com
 *   um wildcard, então sondar num host errado deixa a porta "parecer livre".
 * @returns {Promise<number>} Porta livre.
 */
export function findFreePort(preferred = 0, host = '0.0.0.0') {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once('error', (err) => {
      // A porta preferida está ocupada (ex.: EADDRINUSE). Quando há preferida,
      // cai para uma porta efêmera escolhida pelo SO; sem preferida, propaga o erro.
      if (preferred !== 0) {
        findFreePort(0, host).then(resolve, reject)
      } else {
        reject(err)
      }
    })
    server.listen(preferred, host, () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

// Execução direta: `node scripts/lib/free-port.mjs [portaPreferida] [host]`.
const invokedDirectly =
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (invokedDirectly) {
  const preferred = Number(process.argv[2] || 0)
  const host = process.argv[3] || '0.0.0.0'
  try {
    const port = await findFreePort(preferred, host)
    console.log(String(port))
  } catch (err) {
    console.error(`free-port: ${err.message}`)
    process.exit(1)
  }
}
