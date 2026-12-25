import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

export function createStore(databasePath) {
  const path = resolve(databasePath)
  mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = FULL')
  db.exec(`
    CREATE TABLE IF NOT EXISTS checkpoints (
      space_id TEXT PRIMARY KEY,
      last_offset INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS durable_events (
      space_id TEXT NOT NULL,
      offset INTEGER NOT NULL,
      at TEXT NOT NULL,
      event_type TEXT NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (space_id, offset)
    );

    CREATE TABLE IF NOT EXISTS invocations (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      thread_root_id TEXT NOT NULL,
      trigger_message_id TEXT NOT NULL,
      state TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      error TEXT,
      response_message_id TEXT,
      response_text TEXT,
      response_match_method TEXT,
      raw_json TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS invocations_agent_thread
      ON invocations(space_id, agent_id, thread_root_id, created_at);

    CREATE TABLE IF NOT EXISTS invocation_states (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invocation_id TEXT NOT NULL,
      state TEXT NOT NULL,
      at TEXT NOT NULL,
      activity_id TEXT,
      activity TEXT,
      raw_json TEXT NOT NULL,
      UNIQUE(invocation_id, state, at, activity_id)
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL,
      thread_root_id TEXT NOT NULL,
      author_id TEXT NOT NULL,
      body TEXT NOT NULL,
      posted_at TEXT NOT NULL,
      offset INTEGER NOT NULL,
      edited_at TEXT,
      deleted_at TEXT
    );

    CREATE INDEX IF NOT EXISTS messages_thread_time
      ON messages(space_id, thread_root_id, posted_at);
  `)

  const getCheckpoint = db.prepare('SELECT last_offset FROM checkpoints WHERE space_id = ?')
  const saveCheckpoint = db.prepare(`
    INSERT INTO checkpoints(space_id, last_offset, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(space_id) DO UPDATE SET
      last_offset = MAX(checkpoints.last_offset, excluded.last_offset),
      updated_at = excluded.updated_at
  `)

  const upsertInvocation = db.prepare(`
    INSERT INTO invocations(
      id, space_id, agent_id, thread_root_id, trigger_message_id,
      state, created_at, updated_at, error, raw_json
    ) VALUES (
      @id, @spaceId, @agentId, @threadRootId, @triggerMessageId,
      @state, @createdAt, @updatedAt, @error, @rawJson
    )
    ON CONFLICT(id) DO UPDATE SET
      state = excluded.state,
      updated_at = excluded.updated_at,
      error = excluded.error,
      raw_json = excluded.raw_json
    WHERE excluded.updated_at >= invocations.updated_at
  `)

  const addState = db.prepare(`
    INSERT OR IGNORE INTO invocation_states(
      invocation_id, state, at, activity_id, activity, raw_json
    ) VALUES (?, ?, ?, ?, ?, ?)
  `)

  const insertEvent = db.prepare(`
    INSERT OR IGNORE INTO durable_events(space_id, offset, at, event_type, payload)
    VALUES (?, ?, ?, ?, ?)
  `)

  const insertMessage = db.prepare(`
    INSERT OR IGNORE INTO messages(
      id, space_id, thread_root_id, author_id, body, posted_at, offset
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `)

  const updateMessage = db.prepare(`
    UPDATE messages SET body = ?, edited_at = ?
    WHERE id = ?
  `)

  const deleteMessage = db.prepare(`
    UPDATE messages SET body = '', deleted_at = ?
    WHERE id = ?
  `)

  const attachResponse = db.prepare(`
    UPDATE invocations
    SET response_message_id = ?, response_text = ?, response_match_method = ?
    WHERE id = ?
  `)

  const findActiveInvocation = db.prepare(`
    SELECT id FROM invocations
    WHERE space_id = ? AND agent_id = ? AND thread_root_id = ?
      AND trigger_message_id <> ?
      AND created_at <= ?
      AND state IN ('pending', 'working', 'waiting')
    ORDER BY created_at DESC
    LIMIT 1
  `)

  const findLatestResponse = db.prepare(`
    SELECT id, body FROM messages
    WHERE space_id = ? AND author_id = ? AND thread_root_id = ?
      AND id <> ? AND posted_at >= ? AND posted_at <= ?
    ORDER BY posted_at DESC, offset DESC
    LIMIT 1
  `)

  const applyMessageEdit = db.prepare(`
    UPDATE invocations
    SET response_text = (
      SELECT body FROM messages WHERE id = invocations.response_message_id
    )
    WHERE response_message_id = ?
  `)

  const txDurableEvent = db.transaction((frame) => {
    const event = frame.event
    const inserted = insertEvent.run(
      frame.spaceId, frame.offset, frame.at, event.type, JSON.stringify(event),
    ).changes > 0

    if (inserted && event.type === 'message') {
      const message = event.message
      const threadRootId = message.threadRoot ?? message.id
      insertMessage.run(
        message.id, frame.spaceId, threadRootId, message.author.id,
        message.body, message.postedAt, frame.offset,
      )

      // A message authored by an invoked agent is a response candidate, not
      // proof of correctness. The association is explicitly marked heuristic.
      const candidate = findActiveInvocation.get(
        frame.spaceId, message.author.id, threadRootId, message.id, message.postedAt,
      )
      if (candidate) {
        attachResponse.run(message.id, message.body, 'agent + thread + active time window', candidate.id)
      }
    }

    if (inserted && event.type === 'message_edited') {
      const edit = event.edit
      updateMessage.run(edit.body, edit.at, edit.messageId)
      applyMessageEdit.run(edit.messageId)
    }

    if (inserted && event.type === 'message_deleted') {
      const deletion = event.deletion
      deleteMessage.run(deletion.at, deletion.messageId)
      applyMessageEdit.run(deletion.messageId)
    }

    saveCheckpoint.run(frame.spaceId, frame.offset, frame.at)
    return inserted
  })

  function recordInvocation(invocation, spaceId, frameAt, activityEntry) {
    const threadRootId = invocation.conversation?.threadRootId
    const invocationSpaceId = invocation.conversation?.spaceId ?? spaceId
    if (!invocation.id || !invocation.agentId || !threadRootId || !invocation.trigger?.messageId) return

    upsertInvocation.run({
      id: invocation.id,
      spaceId: invocationSpaceId,
      agentId: invocation.agentId,
      threadRootId,
      triggerMessageId: invocation.trigger.messageId,
      state: invocation.state,
      createdAt: invocation.createdAt,
      updatedAt: invocation.updatedAt,
      error: invocation.error ?? null,
      rawJson: JSON.stringify(invocation),
    })

    const activity = activityEntry ?? invocation.activityHistory?.at(-1)
    addState.run(
      invocation.id,
      invocation.state,
      frameAt ?? invocation.updatedAt,
      activity?.id ?? null,
      activity?.activity ?? invocation.activity ?? null,
      JSON.stringify({ invocation, activity: activity ?? null }),
    )

    if (['done', 'failed', 'cancelled', 'refused'].includes(invocation.state)) {
      const response = findLatestResponse.get(
        invocationSpaceId, invocation.agentId, threadRootId,
        invocation.trigger.messageId, invocation.createdAt, invocation.updatedAt,
      )
      if (response) {
        attachResponse.run(
          response.id, response.body,
          'agent + thread + invocation time window (latest message)',
          invocation.id,
        )
      }
    }
  }

  const txInvocation = db.transaction((invocation, spaceId, frameAt, activityEntry) => {
    recordInvocation(invocation, spaceId, frameAt, activityEntry)
  })

  return {
    getLastOffset(spaceId) {
      return getCheckpoint.get(spaceId)?.last_offset ?? 0
    },
    recordDurableEvent(frame) {
      return txDurableEvent(frame)
    },
    recordInvocationState(frame) {
      if (frame.invocation) {
        txInvocation(frame.invocation, frame.spaceId, frame.at, frame.activityEntry)
      }
    },
    reconcileInvocations(spaceId, invocations) {
      const tx = db.transaction(() => {
        for (const invocation of invocations) {
          recordInvocation(invocation, spaceId, invocation.updatedAt, undefined)
        }
      })
      tx()
    },
    report() {
      const rows = db.prepare('SELECT * FROM invocations ORDER BY created_at DESC').all()
      const done = rows.filter((row) => row.state === 'done')
      const failed = rows.filter((row) => row.state === 'failed')
      const cancelled = rows.filter((row) => row.state === 'cancelled')
      const refused = rows.filter((row) => row.state === 'refused')
      const durations = done
        .map((row) => Date.parse(row.updated_at) - Date.parse(row.created_at))
        .filter((value) => Number.isFinite(value) && value >= 0)
        .sort((a, b) => a - b)
      const percentile = (values, p) => values.length
        ? values[Math.min(values.length - 1, Math.ceil(values.length * p) - 1)]
        : null
      const sum = durations.reduce((total, value) => total + value, 0)
      const operationalDenominator = done.length + failed.length
      return {
        total: rows.length,
        done: done.length,
        failed: failed.length,
        cancelled: cancelled.length,
        refused: refused.length,
        active: rows.filter((row) => ['queued', 'pending', 'working', 'waiting'].includes(row.state)).length,
        operationalSuccessRate: operationalDenominator ? done.length / operationalDenominator : null,
        averageDoneDurationMs: durations.length ? sum / durations.length : null,
        medianDoneDurationMs: percentile(durations, 0.5),
        p90DoneDurationMs: percentile(durations, 0.9),
        evaluatedAnswers: 0,
        answerAccuracy: null,
        note: 'Answer accuracy is not inferred from invocation status or duration.',
      }
    },
    close() {
      db.close()
    },
  }
}
