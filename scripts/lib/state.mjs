// scripts/lib/state.mjs
//
// Definição canônica do formato de `.balcao/state.env` — o estado de runtime de
// uma cópia do Balcão. É o ponto único onde o formato é definido; `up.sh` e
// `down.sh` leem/gravam por aqui (via CLI) em vez de fazer `source` do arquivo,
// para não quebrar com caminho ou segredo que contenha espaço/caractere especial.
//
// Formato do arquivo:
//   - uma linha `CHAVE=valor` por entrada, sem aspas ao redor do valor;
//   - linhas em branco e linhas iniciadas por `#` são ignoradas;
//   - as chaves canônicas aparecem na ordem de STATE_KEYS.
//
// Chaves:
//   COPY_ID      id curto da cópia, derivado do caminho absoluto do repositório
//                (ex.: "a1b2c3"). Usado para nomear o projeto Docker e isolar a cópia.
//   PROJECT_NAME nome do projeto `docker compose` da cópia: `balcao-<COPY_ID>`.
//   API_PORT     porta livre da API no host.
//   WEB_PORT     porta livre do front (Vite) no host.
//   DB_PORT      porta livre do Postgres no host (mapeada para 5432 no container).
//   DB_NAME      nome do banco da cópia dentro do Postgres.
//   UPLOAD_DIR   caminho absoluto da pasta de anexos da cópia.
//   JWT_SECRET   segredo usado para assinar o token JWT.
//   PID_API      PID do processo da API  (preenchido após subir; vazio antes).
//   PID_WORKER   PID do processo do worker (idem).
//   PID_WEB      PID do processo do front  (idem).
//
// Como módulo:
//   import { readState, writeState, STATE_KEYS } from './state.mjs'
//
// Como CLI (para shell):
//   node scripts/lib/state.mjs get API_PORT [baseDir]
//   node scripts/lib/state.mjs set API_PORT=4000 WEB_PORT=5173 [baseDir]

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const STATE_DIR = '.balcao'
export const STATE_FILE = '.balcao/state.env'

// Chaves canônicas, na ordem em que devem aparecer no arquivo.
export const STATE_KEYS = [
  'COPY_ID',
  'PROJECT_NAME',
  'API_PORT',
  'WEB_PORT',
  'DB_PORT',
  'DB_NAME',
  'UPLOAD_DIR',
  'JWT_SECRET',
  'PID_API',
  'PID_WORKER',
  'PID_WEB',
]

/** Converte o conteúdo de `state.env` num objeto. Linhas em branco/comentário e linhas malformadas são ignoradas. */
export function parseState(content) {
  const state = {}
  for (const line of content.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    const value = trimmed.slice(eq + 1).trim()
    if (STATE_KEYS.includes(key)) state[key] = value
  }
  return state
}

/** Serializa um objeto de estado para o formato `state.env` (só as chaves canônicas, na ordem). */
export function serializeState(values) {
  return STATE_KEYS.map((key) => `${key}=${values[key] ?? ''}`).join('\n') + '\n'
}

/** Lê `state.env` a partir de `baseDir` (padrão: diretório atual). Arquivo ausente → objeto vazio. */
export async function readState(baseDir = process.cwd()) {
  const content = await readFile(path.join(baseDir, STATE_FILE), 'utf8').catch(() => '')
  return parseState(content)
}

/** Grava `state.env` em `baseDir` (padrão: diretório atual), criando o arquivo e a pasta `.balcao/`. */
export async function writeState(values, baseDir = process.cwd()) {
  const file = path.join(baseDir, STATE_FILE)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, serializeState(values), 'utf8')
}

// Execução direta: `node scripts/lib/state.mjs get CHAVE | set CHAVE=valor ...`.
const invokedDirectly =
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (invokedDirectly) {
  const [cmd, ...rest] = process.argv.slice(2)
  const baseDir = process.cwd()

  try {
    if (cmd === 'get') {
      const key = rest[0]
      const state = await readState(baseDir)
      console.log(state[key] ?? '')
    } else if (cmd === 'set') {
      const values = {}
      for (const pair of rest) {
        const eq = pair.indexOf('=')
        if (eq <= 0) continue
        values[pair.slice(0, eq)] = pair.slice(eq + 1)
      }
      for (const key of Object.keys(values)) {
        if (!STATE_KEYS.includes(key)) {
          throw new Error(`chave desconhecida: ${key}`)
        }
      }
      const current = await readState(baseDir)
      await writeState({ ...current, ...values }, baseDir)
    } else {
      console.error('state: uso: node scripts/lib/state.mjs get CHAVE | set CHAVE=valor ...')
      process.exit(2)
    }
  } catch (err) {
    console.error(`state: ${err.message}`)
    process.exit(1)
  }
}
