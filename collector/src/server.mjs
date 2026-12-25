import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { getAgentReport } from './agent-report.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const webRoot = resolve(here, '../../web')
const databasePath = resolve(process.env.DATABASE_PATH ?? './data/agent-reliability.sqlite')
const port = Number(process.env.PORT ?? 4173)
const host = process.env.HOST ?? '127.0.0.1'

if (!existsSync(databasePath)) {
  console.error(`Database not found at ${databasePath}. Start the collector first with npm start.`)
  process.exit(1)
}

function json(res, status, value) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(JSON.stringify(value))
}

function withDb(callback) {
  const db = new Database(databasePath, { readonly: true, fileMustExist: true })
  try { return callback(db) } finally { db.close() }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`)
  if (url.pathname.startsWith('/api/')) {
    try {
      if (url.pathname === '/api/health') {
        return json(res, 200, { ok: true, database: 'connected', updatedAt: new Date().toISOString() })
      }
      if (url.pathname === '/api/overview') {
        const data = withDb((db) => {
          const rows = db.prepare('SELECT state, created_at, updated_at FROM invocations').all()
          const done = rows.filter((r) => r.state === 'done')
          const failed = rows.filter((r) => r.state === 'failed')
          const durations = done.map((r) => Date.parse(r.updated_at) - Date.parse(r.created_at)).filter((n) => Number.isFinite(n) && n >= 0)
          durations.sort((a,b) => a-b)
          const percentile = (p) => durations.length ? durations[Math.min(durations.length-1, Math.ceil(durations.length*p)-1)] : null
          return {
            total: rows.length, done: done.length, failed: failed.length,
            cancelled: rows.filter((r) => r.state === 'cancelled').length,
            refused: rows.filter((r) => r.state === 'refused').length,
            active: rows.filter((r) => ['queued','pending','working','waiting'].includes(r.state)).length,
            successRate: done.length + failed.length ? done.length / (done.length + failed.length) : null,
            averageMs: durations.length ? durations.reduce((a,b)=>a+b,0)/durations.length : null,
            medianMs: percentile(.5), p90Ms: percentile(.9),
            accuracy: null, sampleSize: rows.length,
          }
        })
        return json(res, 200, { ...data, agents: getAgentReport(databasePath) })
      }
      if (url.pathname === '/api/agents') {
        return json(res, 200, getAgentReport(databasePath))
      }
      if (url.pathname === '/api/invocations') {
        const limit = Math.min(250, Math.max(1, Number(url.searchParams.get('limit') ?? 100)))
        const agentId = url.searchParams.get('agentId')
        const rows = withDb((db) => {
          const query = agentId
            ? db.prepare('SELECT id, space_id, agent_id, thread_root_id, state, created_at, updated_at, error, response_text, response_match_method FROM invocations WHERE agent_id = ? ORDER BY created_at DESC LIMIT ?').all(agentId, limit)
            : db.prepare('SELECT id, space_id, agent_id, thread_root_id, state, created_at, updated_at, error, response_text, response_match_method FROM invocations ORDER BY created_at DESC LIMIT ?').all(limit)
          return query
        })
        const names = new Map(getAgentReport(databasePath).map((a) => [a.agentId, a.name]))
        return json(res, 200, rows.map((r) => ({
          ...r, agent_name: names.get(r.agent_id) ?? 'Unresolved agent',
          duration_ms: Math.max(0, Date.parse(r.updated_at) - Date.parse(r.created_at)),
        })))
      }
      return json(res, 404, { error: 'API route not found' })
    } catch (error) {
      console.error('API error:', error)
      return json(res, 500, { error: 'Unable to read reliability database' })
    }
  }

  const requested = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)
  const filePath = resolve(webRoot, '.' + requested)
  if (filePath !== webRoot && !filePath.startsWith(webRoot + sep)) {
    res.writeHead(403); return res.end('Forbidden')
  }
  const types = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.svg':'image/svg+xml' }
  readFile(filePath).then((body) => {
    res.writeHead(200, { 'Content-Type': types[extname(filePath)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options':'nosniff' })
    res.end(body)
  }).catch(() => { res.writeHead(404); res.end('Not found') })
})

server.listen(port, host, () => {
  console.log(`Reliability dashboard: http://${host}:${port}`)
  console.log('Local-only server. Rowboat token is not exposed to the browser.')
})
