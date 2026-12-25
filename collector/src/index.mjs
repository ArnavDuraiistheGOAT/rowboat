import WebSocket from 'ws'
import { createStore } from './store.mjs'

const baseUrl = (process.env.ROWBOAT_BASE_URL ?? '').replace(/\/$/, '')
const token = process.env.ROWBOAT_TOKEN
const spaceIds = (process.env.ROWBOAT_SPACE_IDS ?? '').split(',').map((value) => value.trim()).filter(Boolean)
const databasePath = process.env.DATABASE_PATH ?? './data/agent-reliability.sqlite'

if (!baseUrl || !token || spaceIds.length === 0) {
  console.error('Set ROWBOAT_BASE_URL, ROWBOAT_TOKEN, and ROWBOAT_SPACE_IDS in collector/.env.')
  process.exit(1)
}

const store = createStore(databasePath)
const sockets = new Set()
let stopping = false
let reconnectAttempt = 0
let reconnectTimer
let watchdogTimer
let lastTrafficAt = 0

function log(message, details = {}) {
  console.log(new Date().toISOString(), message, JSON.stringify(details))
}

async function reconcileSpace(spaceId) {
  const url = `${baseUrl}/v1/spaces/${encodeURIComponent(spaceId)}/invocations`
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`Invocation snapshot failed for ${spaceId}: HTTP ${response.status}`)
  const data = await response.json()
  if (!Array.isArray(data.invocations)) throw new Error(`Unexpected invocation snapshot shape for ${spaceId}`)
  store.reconcileInvocations(spaceId, data.invocations)
  log('Reconciled invocation snapshot', { spaceId, count: data.invocations.length })
}

function resetWatchdog(ws) {
  lastTrafficAt = Date.now()
  clearTimeout(watchdogTimer)
  watchdogTimer = setTimeout(() => {
    if (ws.readyState === WebSocket.OPEN && Date.now() - lastTrafficAt >= 45_000) {
      log('No Harbor traffic for 45 seconds; reconnecting')
      ws.terminate()
    }
  }, 45_500)
}

function scheduleReconnect() {
  if (stopping || reconnectTimer) return
  const delay = Math.min(30_000, 1_000 * (2 ** reconnectAttempt)) * (0.5 + Math.random() * 0.5)
  reconnectAttempt += 1
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined
    connect()
  }, delay)
  log('Reconnect scheduled', { delayMs: Math.round(delay) })
}

function handleFrame(frame) {
  if (!frame || typeof frame !== 'object') return
  if (frame.kind === 'ping') return

  if (frame.kind === 'subscribed') {
    log('Subscribed', { spaceId: frame.spaceId, fromOffset: frame.fromOffset })
    void reconcileSpace(frame.spaceId).catch((error) => log('Snapshot reconciliation failed', { spaceId: frame.spaceId, error: error.message }))
    return
  }

  if (frame.kind === 'invocation_state') {
    store.recordInvocationState(frame)
    const invocation = frame.invocation
    log('Invocation state', {
      spaceId: frame.spaceId,
      invocationId: invocation?.id,
      agentId: invocation?.agentId,
      state: invocation?.state,
      activity: frame.activityEntry?.activity,
    })
    return
  }

  if (frame.kind === 'event') {
    store.recordDurableEvent(frame)
    log('Durable event saved', { spaceId: frame.spaceId, offset: frame.offset, eventType: frame.event?.type })
    return
  }

  if (frame.kind === 'error') {
    log('Harbor error frame', { code: frame.code, message: frame.message, spaceId: frame.spaceId })
  }
}

function connect() {
  if (stopping) return
  const url = `${baseUrl.replace(/^http/, 'ws')}/v1/live`
  const ws = new WebSocket(url, {
    headers: { Authorization: `Bearer ${token}` },
    handshakeTimeout: 15_000,
    perMessageDeflate: false,
    maxPayload: 2 * 1024 * 1024,
  })
  sockets.add(ws)
  log('Connecting to Harbor', { url: url.replace(/\/v1\/live$/, '/v1/live') })

  ws.on('open', () => {
    reconnectAttempt = 0
    resetWatchdog(ws)
    for (const spaceId of spaceIds) {
      const afterOffset = store.getLastOffset(spaceId)
      ws.send(JSON.stringify({ kind: 'subscribe', spaceId, afterOffset }))
      log('Subscription requested', { spaceId, afterOffset })
    }
  })

  ws.on('message', (data) => {
    resetWatchdog(ws)
    try {
      handleFrame(JSON.parse(data.toString()))
    } catch (error) {
      log('Frame processing error', { error: error.message })
      // The durable offset is only advanced inside the successful DB transaction.
      // Reconnect/replay will therefore retry a frame that failed to persist.
      ws.terminate()
    }
  })

  ws.on('pong', () => resetWatchdog(ws))
  ws.on('error', (error) => log('WebSocket error', { error: error.message }))
  ws.on('close', (code, reason) => {
    clearTimeout(watchdogTimer)
    sockets.delete(ws)
    log('Harbor socket closed', { code, reason: reason.toString() })
    scheduleReconnect()
  })
}

function shutdown() {
  if (stopping) return
  stopping = true
  clearTimeout(reconnectTimer)
  clearTimeout(watchdogTimer)
  for (const ws of sockets) ws.close()
  store.close()
  log('Collector stopped')
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

connect()
