const $ = (id) => document.getElementById(id)
const fmtDuration = (ms) => ms == null ? '—' : ms < 1000 ? `${Math.round(ms)}ms` : ms < 60000 ? `${(ms/1000).toFixed(1)}s` : `${(ms/60000).toFixed(1)}m`
const fmtPct = (v) => v == null ? '—' : `${(v*100).toFixed(1)}%`
const fmtDate = (v) => v ? new Date(v).toLocaleString([], {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}) : '—'
const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
async function get(path) { const r = await fetch(path, {cache:'no-store'}); if (!r.ok) throw new Error(`Request failed (${r.status})`); return r.json() }
function renderOverview(data) {
  $('total').textContent = data.total
  $('success').textContent = fmtPct(data.successRate)
  $('average').textContent = fmtDuration(data.averageMs)
  $('active').textContent = data.active
  $('total-foot').textContent = `${data.done} done · ${data.failed} failed`
  $('outcome-total').textContent = data.total
  $('bench-average').textContent = fmtDuration(data.averageMs)
  $('median').textContent = fmtDuration(data.medianMs)
  $('p90').textContent = fmtDuration(data.p90Ms)
  const statuses = [
    ['Done',data.done,'done'],['Failed',data.failed,'failed'],['Cancelled',data.cancelled,'cancelled'],
    ['Refused',data.refused,'refused'],['Active',data.active,'active'],
  ]
  const colors = {done:'#171717',failed:'#d36a61',cancelled:'#d8b45b',refused:'#aaa',active:'#7e91a8'}
  const total = Math.max(1,statuses.reduce((s,x)=>s+x[1],0))
  let cursor=0
  const segments=statuses.filter(x=>x[1]>0).map(x=>{const start=cursor;cursor+=x[1]/total*360;return `${colors[x[2]]} ${start}deg ${cursor}deg`})
  $('donut').style.background = segments.length ? `conic-gradient(${segments.join(',')})` : '#e9e9e7'
  $('legend').innerHTML = statuses.map(([name,count,key])=>`<div class="legend-item"><i class="swatch ${key}"></i>${name}<b>${count}</b></div>`).join('')
}
function renderAgents(agents) {
  $('agent-count').textContent=agents.length
  $('agents-meta').textContent=`${agents.length} AGENT${agents.length===1?'':'S'} FOUND`
  $('agent-grid').innerHTML=agents.length?agents.map(a=>`<article class="agent-card"><div class="agent-top"><div class="agent-avatar">${escapeHtml((a.name||'?').slice(0,1).toUpperCase())}</div><span class="agent-state">${a.total?'OBSERVED':'NO INVOCATIONS'}</span></div><h3>${escapeHtml(a.name)}</h3><div class="agent-id" title="${escapeHtml(a.agentId)}">${escapeHtml(a.agentId)}</div><div class="agent-stats"><div><span>Invocations</span><strong>${a.total}</strong></div><div><span>Success rate</span><strong>${fmtPct(a.successRate)}</strong></div><div><span>Avg. duration</span><strong>${fmtDuration(a.averageDurationMs)}</strong></div><div><span>Failures</span><strong>${a.failed}</strong></div></div></article>`).join(''):'<div class="empty">No agents found yet. Start the collector to record activity.</div>'
}
function renderInvocations(rows) {
  $('invocations').innerHTML=rows.length?rows.map(r=>`<tr><td class="agent-cell">${escapeHtml(r.agent_name)}</td><td><span class="status ${escapeHtml(r.state)}">${escapeHtml(r.state)}</span></td><td>${fmtDate(r.created_at)}</td><td>${fmtDuration(r.duration_ms)}</td><td class="mono" title="${escapeHtml(r.id)}">${escapeHtml(r.id)}</td></tr>`).join(''):'<tr><td colspan="5" class="empty">No invocations recorded yet.</td></tr>'
}
async function refresh() {
  $('connection').classList.remove('error')
  $('connection').innerHTML='<i></i> Updating'
  try {
    const [overview,invocations,health]=await Promise.all([get('/api/overview'),get('/api/invocations?limit=100'),get('/api/health')])
    renderOverview(overview);renderAgents(overview.agents);renderInvocations(invocations)
    $('updated').textContent=new Date().toLocaleTimeString([], {hour:'numeric',minute:'2-digit',second:'2-digit'})
    $('connection').innerHTML='<i></i> Live · Local'
  } catch(error) {
    $('connection').classList.add('error')
    $('connection').innerHTML='<i></i> Disconnected'
    $('updated').textContent='API unavailable'
    $('invocations').innerHTML=`<tr><td colspan="5" class="empty">${escapeHtml(error.message)}. Start the local dashboard server with npm run dev.</td></tr>`
  }
}
$('refresh').addEventListener('click',refresh)
refresh()
setInterval(refresh,10000)
