// scripts/gates.mjs
//
// Orquestrador dos gates. Roda todas as regras (ou, com `--quick`, só as rápidas
// de tipo e lint que o hook usa a cada commit), consolida as violações e termina
// com uma linha por violação no formato `G<ID> <arquivo>` — ou
// `G10 <arquivo> <dependencia>` para dependência sem uso — saindo com código ≠ 0
// se qualquer regra falhar.
//
// Nunca para na primeira falha: cada regra é isolada; se uma quebra, as demais
// rodam e o resultado é consolidado no fim. É o que o `kit-gates/` verifica
// ("roda todas as verificações antes de sair, mesmo quando uma delas falha").
//
// Regras e ferramentas:
//   G1  tsc --noEmit (api/ e web/)
//   G2  eslint --max-warnings 0 (api/ e web/)
//   G3  vitest run (testes unitários da API)
//   G4  nada em api/src/http/ importa @prisma/client nem */repositories/*
//   G5  process.env só em api/src/config/; import.meta.env só em web/src/config/
//   G6  api/src/services/ não importa express, multer nem */http/*
//   G7  openai só em api/src/integrations/
//   G8  web/ não importa arquivos de api/
//   G9  nenhum import circular em api/src/ nem em web/src/
//   G10 knip (arquivo/export/dependência sem uso)
//   G11 nenhum console.log/console.error em api/src/http/
//   G12 nenhum new PrismaClient() fora de api/src/repositories/ e api/src/jobs/
//
// Uso:
//   node scripts/gates.mjs           roda todas as regras (G1–G12)
//   node scripts/gates.mjs --quick   roda só G1 + G2 (tipo + lint)
//   bash scripts/gates.sh [--quick]  wrapper em shell

import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Extensões de fonte consideradas pelas regras de arquitetura. */
const SRC_EXTS = ['.ts', '.tsx']

/** Caminho (relativo à raiz) de um arquivo absoluto, com barras `/`. */
function rel(abs) {
  return path.relative(ROOT, abs).split(path.sep).join('/')
}

/** Executa um binário local de `dir/node_modules/.bin` de forma síncrona. */
function run(cmd, args, cwd) {
  return spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    maxBuffer: 64 * 1024 * 1024,
  })
}

/** Caminho do binário `name` dentro de `dir/node_modules/.bin`. */
function bin(dir, name) {
  return path.join(dir, 'node_modules', '.bin', name)
}

/** Lista arquivos (recursivo) com as extensões dadas, ignorando `node_modules` e `.git`. */
function walkFiles(dir, exts) {
  const out = []
  const stack = [dir]
  while (stack.length) {
    const cur = stack.pop()
    let entries
    try {
      entries = readdirSync(cur, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.git') continue
      const full = path.join(cur, e.name)
      if (e.isDirectory()) stack.push(full)
      else if (e.isFile() && exts.some((x) => full.endsWith(x))) out.push(full)
    }
  }
  return out.sort()
}

/** `file` está dentro de `dir` (ou é o próprio `dir`)? */
function isUnder(file, dir) {
  const r = path.relative(dir, file)
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r))
}

/** Remove comentários (linha e bloco) para que código comentado não conte como violação. */
function stripComments(content) {
  return content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
}

/** Extrai os especificadores de módulo de todos os `import`/`export ... from`. */
function extractSpecifiers(content) {
  const specs = new Set()
  const fromRe = /\b(?:import|export)\s+[^'"`]*?\s+from\s*['"]([^'"]+)['"]/g
  let m
  while ((m = fromRe.exec(content)) !== null) specs.add(m[1])
  const sideRe = /\bimport\s*['"]([^'"]+)['"]/g
  while ((m = sideRe.exec(content)) !== null) specs.add(m[1])
  const dynRe = /\bimport\s*\(\s*['"]([^'"]+)['"]/g
  while ((m = dynRe.exec(content)) !== null) specs.add(m[1])
  return [...specs]
}

const FILE_EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts']
const INDEX_FILES = ['index.ts', 'index.tsx', 'index.js', 'index.jsx', 'index.mjs']

/** Resolve um especificador relativo (a partir de `fromFile`) para um arquivo do repo, ou null. */
function resolveImport(fromFile, specifier) {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return null
  const base = path.resolve(path.dirname(fromFile), specifier)
  const candidates = [
    base,
    ...FILE_EXTS.map((e) => base + e),
    ...INDEX_FILES.map((i) => path.join(base, i)),
  ]
  for (const c of candidates) {
    try {
      if (statSync(c).isFile()) return path.resolve(c)
    } catch {
      /* tenta o próximo */
    }
  }
  return null
}

/** Deduplica violações por `file` (+ `dependency`) e devolve ordenado. */
function unique(violations) {
  const seen = new Set()
  const out = []
  for (const v of violations) {
    const key = v.dependency ? `${v.file}\u0000${v.dependency}` : v.file
    if (seen.has(key)) continue
    seen.add(key)
    out.push(v)
  }
  return out.sort((a, b) => {
    if (a.file !== b.file) return a.file.localeCompare(b.file)
    return (a.dependency || '').localeCompare(b.dependency || '')
  })
}

/** Componentes fortemente conexos (Tarjan). */
function stronglyConnected(nodes, edges) {
  let index = 0
  const indices = new Map()
  const lowlink = new Map()
  const onStack = new Set()
  const stack = []
  const comps = []

  const connect = (v) => {
    indices.set(v, index)
    lowlink.set(v, index)
    index += 1
    stack.push(v)
    onStack.add(v)

    for (const w of edges.get(v) || []) {
      if (!indices.has(w)) {
        connect(w)
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)))
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)))
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp = []
      let w
      do {
        w = stack.pop()
        onStack.delete(w)
        comp.push(w)
      } while (w !== v)
      comps.push(comp)
    }
  }

  for (const n of nodes) if (!indices.has(n)) connect(n)
  return comps
}

/** Arquivos (absolutos) que participam de um ciclo de imports. */
function filesInCycles(files) {
  const byPath = new Set(files)
  const edges = new Map()
  for (const f of files) edges.set(f, [])

  for (const f of files) {
    const content = stripComments(readFileSync(f, 'utf8'))
    for (const spec of extractSpecifiers(content)) {
      const target = resolveImport(f, spec)
      if (target && byPath.has(target)) edges.get(f).push(target)
    }
  }

  const result = new Set()
  for (const f of files) if (edges.get(f).includes(f)) result.add(f)
  for (const comp of stronglyConnected(files, edges)) {
    if (comp.length > 1) for (const f of comp) result.add(f)
  }
  return [...result]
}

// ---------------------------------------------------------------------------
// Regras
//
// Cada regra devolve uma lista de violações `{ file, dependency? }`, com `file`
// relativo à raiz do repositório. `dependency` só existe na G10.
// ---------------------------------------------------------------------------

/** G1 — zero erro de tipo em api/ e web/. */
async function ruleG1(ctx) {
  const out = []
  for (const pkg of ['api', 'web']) {
    const dir = ctx[pkg]
    const res = run(bin(dir, 'tsc'), ['--noEmit', '--pretty', 'false'], dir)
    if (res.error) throw new Error(`tsc (${pkg}): ${res.error.message}`)
    const text = `${res.stdout || ''}${res.stderr || ''}`
    for (const line of text.split('\n')) {
      const m = line.match(/^\s*([^\s(]+)\(\d+,\d+\): error TS\d+:/)
      if (m) out.push({ file: `${pkg}/${m[1]}` })
    }
  }
  return unique(out)
}

/** G2 — lint sem erro nem warning em api/ e web/. */
async function ruleG2(ctx) {
  const out = []
  for (const pkg of ['api', 'web']) {
    const dir = ctx[pkg]
    const res = run(bin(dir, 'eslint'), ['.', '--max-warnings', '0', '--format', 'json'], dir)
    if (res.error) throw new Error(`eslint (${pkg}): ${res.error.message}`)
    let report
    try {
      report = JSON.parse((res.stdout || '').trim())
    } catch {
      report = null
    }
    if (!Array.isArray(report)) {
      throw new Error(`eslint (${pkg}): ${((res.stderr || res.stdout) || '').trim()}`)
    }
    for (const f of report) {
      const msgs = (f.messages || []).filter((m) => m.severity === 1 || m.severity === 2)
      if (msgs.length > 0) out.push({ file: rel(f.filePath) })
    }
  }
  return unique(out)
}

/** G3 — testes unitários da API rodam e passam. */
async function ruleG3(ctx) {
  const dir = ctx.api
  const res = run(bin(dir, 'vitest'), ['run'], dir)
  if (res.error) throw new Error(`vitest: ${res.error.message}`)
  if (res.status === 0) return []
  const text = `${res.stdout || ''}${res.stderr || ''}`
  const files = new Set()
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*FAIL\s+(.+?)\s+>/)
    if (m) files.add(`api/${m[1]}`)
  }
  return [...files].map((f) => ({ file: f }))
}

/** G4 — nada em api/src/http/ importa @prisma/client nem de repositories/. */
async function ruleG4(ctx) {
  const httpDir = path.join(ctx.api, 'src', 'http')
  const repositoriesDir = path.join(ctx.api, 'src', 'repositories')
  const out = []
  for (const file of walkFiles(httpDir, SRC_EXTS)) {
    const content = stripComments(readFileSync(file, 'utf8'))
    for (const spec of extractSpecifiers(content)) {
      if (spec === '@prisma/client' || spec.startsWith('@prisma/client/')) {
        out.push({ file: rel(file) })
        break
      }
      const target = resolveImport(file, spec)
      if (target && isUnder(target, repositoriesDir)) {
        out.push({ file: rel(file) })
        break
      }
    }
  }
  return unique(out)
}

/** G5 — process.env só em api/src/config/; import.meta.env só em web/src/config/. */
async function ruleG5(ctx) {
  const out = []
  const apiConfig = path.join(ctx.api, 'src', 'config')
  for (const file of walkFiles(path.join(ctx.api, 'src'), SRC_EXTS)) {
    if (isUnder(file, apiConfig)) continue
    if (/process\.env/.test(stripComments(readFileSync(file, 'utf8')))) out.push({ file: rel(file) })
  }
  const webConfig = path.join(ctx.web, 'src', 'config')
  for (const file of walkFiles(path.join(ctx.web, 'src'), SRC_EXTS)) {
    if (isUnder(file, webConfig)) continue
    if (/import\.meta\.env/.test(stripComments(readFileSync(file, 'utf8')))) out.push({ file: rel(file) })
  }
  return unique(out)
}

/** G6 — api/src/services/ não importa express, multer nem de http/. */
async function ruleG6(ctx) {
  const servicesDir = path.join(ctx.api, 'src', 'services')
  const httpDir = path.join(ctx.api, 'src', 'http')
  const out = []
  for (const file of walkFiles(servicesDir, SRC_EXTS)) {
    const content = stripComments(readFileSync(file, 'utf8'))
    for (const spec of extractSpecifiers(content)) {
      if (
        spec === 'express' ||
        spec.startsWith('express/') ||
        spec === 'multer' ||
        spec.startsWith('multer/')
      ) {
        out.push({ file: rel(file) })
        break
      }
      const target = resolveImport(file, spec)
      if (target && isUnder(target, httpDir)) {
        out.push({ file: rel(file) })
        break
      }
    }
  }
  return unique(out)
}

/** G7 — openai só em api/src/integrations/. */
async function ruleG7(ctx) {
  const integrationsDir = path.join(ctx.api, 'src', 'integrations')
  const out = []
  for (const file of walkFiles(path.join(ctx.api, 'src'), SRC_EXTS)) {
    if (isUnder(file, integrationsDir)) continue
    const content = stripComments(readFileSync(file, 'utf8'))
    for (const spec of extractSpecifiers(content)) {
      if (spec === 'openai' || spec.startsWith('openai/')) {
        out.push({ file: rel(file) })
        break
      }
    }
  }
  return unique(out)
}

/** G8 — nada em web/ importa arquivos de api/. */
async function ruleG8(ctx) {
  const out = []
  for (const file of walkFiles(ctx.web, SRC_EXTS)) {
    const content = stripComments(readFileSync(file, 'utf8'))
    for (const spec of extractSpecifiers(content)) {
      const target = resolveImport(file, spec)
      if (target && isUnder(target, ctx.api)) {
        out.push({ file: rel(file) })
        break
      }
    }
  }
  return unique(out)
}

/** G9 — nenhum import circular em api/src/ nem em web/src/. */
async function ruleG9(ctx) {
  const out = []
  for (const pkg of ['api', 'web']) {
    const files = walkFiles(path.join(ctx[pkg], 'src'), SRC_EXTS)
    for (const f of filesInCycles(files)) out.push({ file: rel(f) })
  }
  return unique(out)
}

/** G10 — nenhum arquivo/export/dependência sem uso (knip). */
async function ruleG10(ctx) {
  const out = []
  for (const pkg of ['api', 'web']) {
    const dir = ctx[pkg]
    const res = run(bin(dir, 'knip'), ['--reporter', 'json'], dir)
    if (res.error) throw new Error(`knip (${pkg}): ${res.error.message}`)
    let json
    try {
      json = JSON.parse((res.stdout || '').trim())
    } catch {
      json = null
    }
    if (!json || !Array.isArray(json.issues)) {
      throw new Error(`knip (${pkg}): ${((res.stderr || res.stdout) || '').trim().slice(0, 300)}`)
    }
    for (const issue of json.issues) {
      const deps = [...(issue.dependencies || []), ...(issue.devDependencies || [])]
      if (deps.length > 0) {
        for (const d of deps) out.push({ file: `${pkg}/${issue.file}`, dependency: d.name })
      } else {
        const dead =
          (issue.files && issue.files.length > 0) ||
          (issue.exports && issue.exports.length > 0) ||
          (issue.types && issue.types.length > 0) ||
          (issue.enumMembers && issue.enumMembers.length > 0) ||
          (issue.namespaceMembers && issue.namespaceMembers.length > 0)
        if (dead) out.push({ file: `${pkg}/${issue.file}` })
      }
    }
  }
  return unique(out)
}

/** G11 — nenhum console.log/console.error em api/src/http/ (log é borda, não handler). */
async function ruleG11(ctx) {
  const httpDir = path.join(ctx.api, 'src', 'http')
  const out = []
  for (const file of walkFiles(httpDir, SRC_EXTS)) {
    if (/console\.(log|error)\b/.test(stripComments(readFileSync(file, 'utf8')))) {
      out.push({ file: rel(file) })
    }
  }
  return unique(out)
}

/** G12 — nenhum new PrismaClient() fora de api/src/repositories/ e api/src/jobs/. */
async function ruleG12(ctx) {
  const repositoriesDir = path.join(ctx.api, 'src', 'repositories')
  const jobsDir = path.join(ctx.api, 'src', 'jobs')
  const out = []
  for (const file of walkFiles(path.join(ctx.api, 'src'), SRC_EXTS)) {
    if (isUnder(file, repositoriesDir) || isUnder(file, jobsDir)) continue
    if (/new\s+PrismaClient\s*\(/.test(stripComments(readFileSync(file, 'utf8')))) {
      out.push({ file: rel(file) })
    }
  }
  return unique(out)
}

const RULES = [
  { id: 'G1', label: 'tipos: tsc --noEmit em api/ e web/', quick: true, run: ruleG1 },
  { id: 'G2', label: 'lint: eslint --max-warnings 0 em api/ e web/', quick: true, run: ruleG2 },
  { id: 'G3', label: 'testes: vitest run (api/src/**/*.test.ts)', quick: false, run: ruleG3 },
  { id: 'G4', label: 'http sem @prisma/client nem repositories', quick: false, run: ruleG4 },
  { id: 'G5', label: 'env só em config/', quick: false, run: ruleG5 },
  { id: 'G6', label: 'services sem express/multer/http', quick: false, run: ruleG6 },
  { id: 'G7', label: 'openai só em integrations/', quick: false, run: ruleG7 },
  { id: 'G8', label: 'web sem import de api/', quick: false, run: ruleG8 },
  { id: 'G9', label: 'sem import circular em api/src e web/src', quick: false, run: ruleG9 },
  { id: 'G10', label: 'código morto: knip', quick: false, run: ruleG10 },
  { id: 'G11', label: 'sem console.log/console.error em api/src/http/', quick: false, run: ruleG11 },
  { id: 'G12', label: 'sem new PrismaClient() fora de repositories/ e jobs/', quick: false, run: ruleG12 },
]

// ---------------------------------------------------------------------------
// Formatação e execução
// ---------------------------------------------------------------------------

/** Converte uma violação na linha final `G<ID> <arquivo>` (ou `G10 <arquivo> <dependencia>`). */
export function formatViolation(id, violation) {
  return violation.dependency
    ? `${id} ${violation.file} ${violation.dependency}`
    : `${id} ${violation.file}`
}

/**
 * Roda as regras (todas, ou só as de `--quick`) e consolida o resultado.
 * Nunca para na primeira falha: cada regra é isolada num try/catch.
 *
 * @returns {{ lines: string[], failed: boolean }}
 */
export async function runGates({
  quick = false,
  root = ROOT,
  rules = RULES,
  log = (...args) => process.stderr.write(...args),
} = {}) {
  const ctx = { root, api: path.join(root, 'api'), web: path.join(root, 'web') }
  const selected = rules.filter((rule) => !quick || rule.quick)

  const lines = []
  let failed = false

  for (const rule of selected) {
    log(`[${rule.id}] ${rule.label}\n`)
    try {
      const violations = await rule.run(ctx)
      if (violations.length > 0) {
        failed = true
        for (const violation of violations) lines.push(formatViolation(rule.id, violation))
      }
    } catch (err) {
      // Nunca para na primeira falha: registra o erro e segue para a próxima regra.
      failed = true
      log(`[${rule.id}] ERRO: ${err && err.message ? err.message : err}\n`)
    }
  }

  return { lines, failed }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const invokedDirectly =
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (invokedDirectly) {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Uso: node scripts/gates.mjs [--quick]')
    console.log('  --quick  roda só G1 (tipos) e G2 (lint), para o hook de commit')
    process.exit(0)
  }

  const quick = args.includes('--quick')
  const { lines, failed } = await runGates({ quick })

  // Lista final de violações: uma linha por violação.
  for (const line of lines) console.log(line)

  process.exit(failed ? 1 : 0)
}
