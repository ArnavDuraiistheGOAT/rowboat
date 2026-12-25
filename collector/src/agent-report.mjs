import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const directoryPath = resolve(here, '../agents.json')

function loadDirectory() {
  try {
    const parsed = JSON.parse(readFileSync(directoryPath, 'utf8'))
    return Array.isArray(parsed.agents) ? parsed.agents : []
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

export function getAgentReport(databasePath) {
  const db = new Database(resolve(databasePath), { readonly: true })
  try {
    const rows = db.prepare(`
      SELECT agent_id, state, created_at, updated_at
      FROM invocations
      ORDER BY created_at DESC
    `).all()

    const groups = new Map()
    for (const row of rows) {
      if (!groups.has(row.agent_id)) groups.set(row.agent_id, [])
      groups.get(row.agent_id).push(row)
    }

    const directory = new Map(loadDirectory().map((agent) => [agent.id, agent.name]))
    const allAgentIds = new Set([...directory.keys(), ...groups.keys()])

    return [...allAgentIds].map((agentId) => {
      const invocations = groups.get(agentId) ?? []
      const done = invocations.filter((row) => row.state === 'done')
      const failed = invocations.filter((row) => row.state === 'failed')
      const cancelled = invocations.filter((row) => row.state === 'cancelled')
      const refused = invocations.filter((row) => row.state === 'refused')
      const durations = done
        .map((row) => Date.parse(row.updated_at) - Date.parse(row.created_at))
        .filter((value) => Number.isFinite(value) && value >= 0)
      const denominator = done.length + failed.length

      return {
        agentId,
        name: directory.get(agentId) ?? `Unresolved agent (${agentId.slice(0, 8)})`,
        total: invocations.length,
        done: done.length,
        failed: failed.length,
        cancelled: cancelled.length,
        refused: refused.length,
        active: invocations.filter((row) =>
          ['queued', 'pending', 'working', 'waiting'].includes(row.state)
        ).length,
        successRate: denominator ? done.length / denominator : null,
        averageDurationMs: durations.length
          ? durations.reduce((sum, value) => sum + value, 0) / durations.length
          : null,
      }
    }).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
  } finally {
    db.close()
  }
}
