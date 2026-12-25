import Database from 'better-sqlite3'
import { resolve } from 'node:path'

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

    return [...groups.entries()].map(([agentId, invocations]) => {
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
    }).sort((a, b) => b.total - a.total)
  } finally {
    db.close()
  }
}
