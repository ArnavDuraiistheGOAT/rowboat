import { useCallback, useEffect, useMemo, useState, type ComponentType } from 'react'
import { Activity, AlertTriangle, CheckCircle2, Clock3, RefreshCw, XCircle } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from 'recharts'
import { Button } from '@/components/kit/button'
import { Badge } from '@/components/kit/badge'
import { Card } from '@/components/kit/card'
import { SearchField } from '@/components/kit/search-field'
import { AgentsDialog, type AgentsDialogStart } from '@/components/spaces/agents-dialog'
import { isRetiredAgent } from '@/lib/spaces-direct'
import { kindInfo } from '@/lib/agent-kinds'
import { isConnectionMember } from '@x/shared/dist/spaces.js'
import { EmptyState, LoadingState, Page, SectionTitle } from '@/components/kit/page'
import { Segmented } from '@/components/kit/segmented'
import { useOrgRoster } from '@/hooks/use-space-members'
import type { OrgWithSpaces } from '@/hooks/use-spaces'

type InvocationRow = {
    invocation: spaces.Invocation
    spaceName: string
}

type PageChoice = 'agents' | 'reliability'
type Filter = 'all' | 'active' | 'resolved' | 'failed' | 'cancelled' | 'refused'

const ACTIVE = new Set<spaces.InvocationState>(['queued', 'pending', 'working', 'waiting'])
const RESOLVED = new Set<spaces.InvocationState>(['done', 'failed', 'cancelled'])

function elapsedMs(invocation: spaces.Invocation): number | null {
    const start = Date.parse(invocation.createdAt)
    const end = Date.parse(invocation.updatedAt)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null
    return end - start
}

function formatDuration(ms: number | null): string {
    if (ms === null) return '—'
    const seconds = Math.round(ms / 1000)
    if (seconds < 60) return `${seconds}s`
    const minutes = Math.floor(seconds / 60)
    if (minutes < 60) return `${minutes}m ${seconds % 60}s`
    const hours = Math.floor(minutes / 60)
    return `${hours}h ${minutes % 60}m`
}

function formatDate(value: string): string {
    const date = new Date(value)
    return Number.isFinite(date.getTime()) ? date.toLocaleString() : 'Unknown'
}

function stateLabel(state: spaces.InvocationState): string {
    return state.charAt(0).toUpperCase() + state.slice(1)
}

function Metric({ label, value, detail, icon: Icon }: {
    label: string
    value: string
    detail: string
    icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
}) {
    return (
        <Card variant="soft" size="md">
            <div className="flex items-center justify-between gap-3">
                <p className="text-sm text-muted-foreground">{label}</p>
                <Icon className="size-4 text-muted-foreground" aria-hidden />
            </div>
            <p className="mt-3 text-2xl font-semibold tabular-nums tracking-tight">{value}</p>
            <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
        </Card>
    )
}

/**
 * Agent Reliability is deliberately built on Harbor's existing invocation
 * listing. Harbor currently returns at most its latest 100 invocations for
 * each space, so this view labels the scope rather than implying lifetime
 * analytics. Historical event retention can be added in a later backend slice.
 */
export function AgentReliabilityView({ org, onPageChange }: {
    org: OrgWithSpaces
    onPageChange: (page: PageChoice) => void
}) {
    const spaceIds = useMemo(() => org.spaces.map((space) => space.id), [org.spaces])
    const roster = useOrgRoster(org.id, spaceIds)
    const [rows, setRows] = useState<InvocationRow[]>([])
    const [loading, setLoading] = useState(true)
    const [refreshing, setRefreshing] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [filter, setFilter] = useState<Filter>('all')
    const [query, setQuery] = useState('')
    const [agentQuery, setAgentQuery] = useState('')
    const [agentDialog, setAgentDialog] = useState<AgentsDialogStart | null>(null)

    const load = useCallback(async () => {
        setLoading(true)
        setRefreshing(true)
        setError(null)
        const collected: InvocationRow[] = []
        const failedSpaces: string[] = []

        // Bound concurrent requests so a large organization does not flood Harbor.
        for (let offset = 0; offset < org.spaces.length; offset += 4) {
            const batch = org.spaces.slice(offset, offset + 4)
            const results = await Promise.all(batch.map(async (space) => {
                try {
                    const result = await window.ipc.invoke('spaces:listInvocations', { orgId: org.id, spaceId: space.id })
                    return { space, invocations: result.invocations, failed: false }
                } catch {
                    return { space, invocations: [] as spaces.Invocation[], failed: true }
                }
            }))
            for (const result of results) {
                if (result.failed) failedSpaces.push(result.space.name)
                else collected.push(...result.invocations.map((invocation) => ({ invocation, spaceName: result.space.name })))
            }
        }

        collected.sort((a, b) => Date.parse(b.invocation.createdAt) - Date.parse(a.invocation.createdAt))
        setRows(collected)
        setError(failedSpaces.length > 0
            ? `Could not load analytics from ${failedSpaces.length} space${failedSpaces.length === 1 ? '' : 's'}: ${failedSpaces.join(', ')}.`
            : null)
        setLoading(false)
        setRefreshing(false)
    }, [org.id, org.spaces])

    useEffect(() => { void load() }, [load])

    const names = useMemo(() => new Map(roster.map((member) => [member.id, member.displayName])), [roster])
    // Match the real Agents page: active org agents only, excluding retired system agents and space connections.
    const directoryAgents = useMemo(() => roster
        .filter((member) => member.kind === 'agent' && !member.removedAt && !member.deactivatedAt && !isRetiredAgent(member) && !isConnectionMember(member))
        .sort((a, b) => a.displayName.localeCompare(b.displayName)), [roster])
    const visibleAgents = useMemo(() => {
        const needle = agentQuery.trim().toLowerCase()
        return directoryAgents.filter((agent) => `${agent.displayName} ${agent.agentKind ?? ''} ${names.get(agent.ownerId ?? '') ?? ''}`.toLowerCase().includes(needle))
    }, [directoryAgents, agentQuery, names])
    const stats = useMemo(() => {
        const byAgent = new Map<string, { total: number; done: number; failed: number; cancelled: number; refused: number; waiting: number; active: number; resolved: number; elapsed: number; elapsedCount: number }>()
        let done = 0
        let failed = 0
        let cancelled = 0
        let refused = 0
        let waiting = 0
        let active = 0
        let elapsedTotal = 0
        let elapsedCount = 0

        for (const row of rows) {
            const invocation = row.invocation
            const item = byAgent.get(invocation.agentId) ?? { total: 0, done: 0, failed: 0, cancelled: 0, refused: 0, waiting: 0, active: 0, resolved: 0, elapsed: 0, elapsedCount: 0 }
            item.total += 1
            if (invocation.state === 'done') { item.done += 1; done += 1 }
            if (invocation.state === 'failed') { item.failed += 1; failed += 1 }
            if (invocation.state === 'cancelled') { item.cancelled += 1; cancelled += 1 }
            if (invocation.state === 'refused') { item.refused += 1; refused += 1 }
            if (invocation.state === 'waiting') { item.waiting += 1; waiting += 1 }
            if (ACTIVE.has(invocation.state)) { item.active += 1; active += 1 }
            if (RESOLVED.has(invocation.state)) {
                item.resolved += 1
                const duration = elapsedMs(invocation)
                if (duration !== null) { item.elapsed += duration; item.elapsedCount += 1; elapsedTotal += duration; elapsedCount += 1 }
            }
            byAgent.set(invocation.agentId, item)
        }

        const resolved = done + failed + cancelled
        const agentRows = [...byAgent.entries()].map(([agentId, value]) => ({
            agentId,
            name: names.get(agentId) ?? 'Agent no longer in roster',
            ...value,
            completionRate: value.resolved > 0 ? value.done / value.resolved : null,
            averageMs: value.elapsedCount > 0 ? value.elapsed / value.elapsedCount : null,
        })).sort((a, b) => b.total - a.total)

        return {
            total: rows.length,
            done,
            failed,
            cancelled,
            refused,
            waiting,
            active,
            resolved,
            completionRate: resolved > 0 ? done / resolved : null,
            failureRate: resolved > 0 ? failed / resolved : null,
            averageMs: elapsedCount > 0 ? elapsedTotal / elapsedCount : null,
            agentRows,
        }
    }, [rows, names])

    const filteredRows = useMemo(() => rows.filter(({ invocation, spaceName }) => {
        if (filter === 'active' && !ACTIVE.has(invocation.state)) return false
        if (filter === 'resolved' && !RESOLVED.has(invocation.state)) return false
        if (filter === 'failed' && invocation.state !== 'failed') return false
        if (filter === 'cancelled' && invocation.state !== 'cancelled') return false
        if (filter === 'refused' && invocation.state !== 'refused') return false
        const agentName = names.get(invocation.agentId) ?? ''
        const haystack = `${agentName} ${spaceName} ${invocation.id} ${invocation.state}`.toLowerCase()
        return haystack.includes(query.trim().toLowerCase())
    }), [rows, filter, names, query])

    const chartData = stats.agentRows.slice(0, 8).map((agent) => ({
        name: agent.name.length > 18 ? `${agent.name.slice(0, 17)}…` : agent.name,
        completed: agent.done,
        failed: agent.failed,
        waiting: agent.waiting,
        cancelled: agent.cancelled,
        refused: agent.refused,
    }))

    const insights: string[] = []
    if (stats.waiting > 0) insights.push(`${stats.waiting} invocation${stats.waiting === 1 ? ' is' : 's are'} currently waiting for a person.`)
    if (stats.resolved >= 5 && stats.failureRate !== null && stats.failureRate >= 0.2) {
        insights.push(`The failure rate is ${Math.round(stats.failureRate * 100)}% across resolved invocations. Review the failed task history for recurring issues.`)
    }
    const busiest = stats.agentRows[0]
    if (busiest) insights.push(`${busiest.name} has the most recorded activity in this snapshot (${busiest.total} invocations).`)
    if (insights.length === 0) insights.push('More completed and failed tasks are needed before meaningful patterns can be identified.')

    return (
        <Page
            label="Agent reliability"
            title="Agent reliability"
            description={`Performance snapshot across ${org.spaces.length} shared spaces in ${org.name}.`}
            actions={
                <div className="flex flex-wrap items-center gap-2">
                    <Segmented label="Page" value="reliability" onChange={(value) => onPageChange(value as PageChoice)}
                        options={[{ value: 'agents', label: 'Agents' }, { value: 'reliability', label: 'Reliability' }]} />
                    <Button variant="outline" size="sm" onClick={() => void load()} disabled={refreshing}>
                        <RefreshCw className={`mr-1.5 size-3.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
                    </Button>
                </div>
            }
        >
            {error && (
                <div role="status" className="mb-4 rounded-lg border border-warning/30 bg-warning/5 px-3 py-2 text-sm text-muted-foreground">
                    {error} Results may be incomplete.
                </div>
            )}
            {loading ? <LoadingState label="Loading agent invocations…" /> : (
                <>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                        <Metric label="Recorded invocations" value={String(stats.total)} detail="Latest available records" icon={Activity} />
                        <Metric label="Completion rate" value={stats.completionRate === null ? '—' : `${Math.round(stats.completionRate * 100)}%`} detail={`${stats.done} completed of ${stats.resolved} resolved`} icon={CheckCircle2} />
                        <Metric label="Failure rate" value={stats.failureRate === null ? '—' : `${Math.round(stats.failureRate * 100)}%`} detail={`${stats.failed} failed · ${stats.cancelled} cancelled · ${stats.refused} refused`} icon={XCircle} />
                        <Metric label="Currently waiting" value={String(stats.waiting)} detail={`${stats.active} active or queued overall`} icon={Clock3} />
                    </div>

                    <section aria-label="Agent directory" className="mt-7">
                        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
                            <div>
                                <SectionTitle size="md">Workspace agents</SectionTitle>
                                <p className="mt-1 text-sm text-muted-foreground">All active agents in this organization, including agents with no recorded invocations.</p>
                            </div>
                            <SearchField value={agentQuery} onChange={(event) => setAgentQuery(event.target.value)} onClear={() => setAgentQuery('')} placeholder="Search agents…" size="md" className="max-w-xs" />
                        </div>
                        <Card variant="outline" size="none">
                            {visibleAgents.length > 0 ? (
                                <ul className="divide-y">
                                    {visibleAgents.map((agent) => (
                                        <li key={agent.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                                            <div className="min-w-0">
                                                <p className="truncate text-sm font-medium">{agent.displayName}</p>
                                                <p className="mt-0.5 truncate text-xs text-muted-foreground">
                                                    {kindInfo(agent.agentKind ?? 'custom').label} · {agent.ownerId ? `Added by ${names.get(agent.ownerId) ?? 'a workspace member'}` : 'Built-in'}
                                                </p>
                                            </div>
                                            <div className="flex shrink-0 items-center gap-2">
                                                <Badge variant="outline" size="md">{agent.personal ? 'Personal' : 'Shared'}</Badge>
                                                <Button size="sm" variant="outline" onClick={() => setAgentDialog({ name: 'agent', agentId: agent.id })}>Open profile</Button>
                                            </div>
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <EmptyState title={directoryAgents.length === 0 ? 'No active agents in this organization' : 'No matching agents'} size="sm">
                                    {directoryAgents.length === 0 ? 'Agents added to this organization will appear here.' : 'Try a different agent name, type, or owner.'}
                                </EmptyState>
                            )}
                        </Card>
                        <AgentsDialog org={org} open={agentDialog !== null} onOpenChange={(open) => { if (!open) setAgentDialog(null) }} start={agentDialog ?? undefined} />
                    </section>

                    <div className="mt-6 grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(280px,0.9fr)]">
                        <Card variant="outline" size="lg">
                            <SectionTitle size="sm">Invocations by agent</SectionTitle>
                            <p className="mt-1 text-xs text-muted-foreground">Completed, failed, cancelled, refused, and waiting records.</p>
                            {chartData.length > 0 ? (
                                <div className="mt-4 h-64 w-full">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <BarChart data={chartData} margin={{ top: 8, right: 8, left: -20, bottom: 8 }}>
                                            <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
                                            <XAxis dataKey="name" tick={{}} interval={0} />
                                            <YAxis allowDecimals={false} tick={{}} />
                                            <ChartTooltip />
                                            <Bar dataKey="completed" name="Completed" stackId="a" fill="var(--chart-2)" radius={[0, 0, 0, 0]} />
                                            <Bar dataKey="failed" name="Failed" stackId="a" fill="var(--chart-5)" />
                                            <Bar dataKey="waiting" name="Waiting" stackId="a" fill="var(--chart-3)" />
                                            <Bar dataKey="cancelled" name="Cancelled" stackId="a" fill="var(--chart-4)" />
                                            <Bar dataKey="refused" name="Not delivered" stackId="a" fill="var(--chart-1)" radius={[3, 3, 0, 0]} />
                                        </BarChart>
                                    </ResponsiveContainer>
                                </div>
                            ) : <EmptyState title="No invocation data yet" size="sm">Agent activity will appear here when agents are used in shared spaces.</EmptyState>}
                        </Card>

                        <Card variant="outline" size="lg">
                            <SectionTitle size="sm">Observed patterns</SectionTitle>
                            <p className="mt-1 text-xs text-muted-foreground">Simple observations from the records shown here, not AI-generated conclusions.</p>
                            <ul className="mt-4 space-y-3">
                                {insights.map((insight, index) => (
                                    <li key={index} className="flex gap-2 text-sm">
                                        <Activity className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                                        <span>{insight}</span>
                                    </li>
                                ))}
                            </ul>
                            {stats.averageMs !== null && (
                                <p className="mt-4 border-t pt-3 text-sm text-muted-foreground">
                                    Average time from invocation creation to resolution: <span className="font-medium text-foreground">{formatDuration(stats.averageMs)}</span>.
                                </p>
                            )}
                        </Card>
                    </div>

                    <section className="mt-7">
                        <div className="flex flex-wrap items-end justify-between gap-3">
                            <div>
                                <SectionTitle size="md">Agent comparison</SectionTitle>
                                <p className="mt-1 text-sm text-muted-foreground">Compare activity within this snapshot; task types and difficulty are not currently recorded here.</p>
                            </div>
                        </div>
                        {stats.agentRows.length > 0 ? (
                            <Card variant="outline" size="none" className="mt-3 overflow-x-auto">
                                <table className="w-full min-w-[620px] text-left text-sm">
                                    <thead className="bg-muted/50 text-xs text-muted-foreground">
                                        <tr>
                                            <th className="px-4 py-3 font-medium">Agent</th>
                                            <th className="px-4 py-3 text-right font-medium">Invocations</th>
                                            <th className="px-4 py-3 text-right font-medium">Completed</th>
                                            <th className="px-4 py-3 text-right font-medium">Failed</th>
                                            <th className="px-4 py-3 text-right font-medium">Cancelled</th>
                                            <th className="px-4 py-3 text-right font-medium">Refused</th>
                                            <th className="px-4 py-3 text-right font-medium">Completion</th>
                                            <th className="px-4 py-3 text-right font-medium">Avg. resolution</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y">
                                        {stats.agentRows.map((agent) => (
                                            <tr key={agent.agentId}>
                                                <td className="px-4 py-3 font-medium">{agent.name}</td>
                                                <td className="px-4 py-3 text-right tabular-nums">{agent.total}</td>
                                                <td className="px-4 py-3 text-right tabular-nums">{agent.done}</td>
                                                <td className="px-4 py-3 text-right tabular-nums">{agent.failed}</td>
                                                <td className="px-4 py-3 text-right tabular-nums">{agent.cancelled}</td>
                                                <td className="px-4 py-3 text-right tabular-nums">{agent.refused}</td>
                                                <td className="px-4 py-3 text-right tabular-nums">{agent.completionRate === null ? '—' : `${Math.round(agent.completionRate * 100)}%`}</td>
                                                <td className="px-4 py-3 text-right tabular-nums">{formatDuration(agent.averageMs)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </Card>
                        ) : <EmptyState title="No agents to compare" size="sm" />}
                    </section>

                    <section className="mt-7">
                        <div className="flex flex-wrap items-end justify-between gap-3">
                            <div>
                                <SectionTitle size="md">Task history</SectionTitle>
                                <p className="mt-1 text-sm text-muted-foreground">Invocation records from the spaces you can access.</p>
                            </div>
                            <SearchField value={query} onChange={(event) => setQuery(event.target.value)} onClear={() => setQuery('')} placeholder="Search agents, spaces, IDs…" aria-label="Search task history" className="max-w-xs" />
                        </div>
                        <div className="mt-3">
                            <Segmented label="Filter history" value={filter} onChange={(value) => setFilter(value as Filter)}
                                options={[
                                    { value: 'all', label: 'All' },
                                    { value: 'active', label: 'Active' },
                                    { value: 'resolved', label: 'Resolved' },
                                    { value: 'failed', label: 'Failed' },
                                    { value: 'cancelled', label: 'Cancelled' },
                                    { value: 'refused', label: 'Not delivered' },
                                ]} />
                        </div>
                        {filteredRows.length > 0 ? (
                            <Card variant="outline" size="none" className="mt-3 overflow-x-auto">
                                <table className="w-full min-w-[680px] text-left text-sm">
                                    <thead className="bg-muted/50 text-xs text-muted-foreground">
                                        <tr>
                                            <th className="px-4 py-3 font-medium">Agent</th>
                                            <th className="px-4 py-3 font-medium">Space</th>
                                            <th className="px-4 py-3 font-medium">Status</th>
                                            <th className="px-4 py-3 font-medium">Created</th>
                                            <th className="px-4 py-3 text-right font-medium">Time to resolution</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y">
                                        {filteredRows.map(({ invocation, spaceName }) => (
                                            <tr key={invocation.id}>
                                                <td className="px-4 py-3"><div className="font-medium">{names.get(invocation.agentId) ?? 'Agent no longer in roster'}</div><div className="mt-0.5 font-mono text-xs text-muted-foreground">{invocation.id}</div></td>
                                                <td className="px-4 py-3 text-muted-foreground">{spaceName}</td>
                                                <td className="px-4 py-3">
                                                    <Badge variant="neutral" size="md">{stateLabel(invocation.state)}</Badge>
                                                </td>
                                                <td className="px-4 py-3 text-muted-foreground">{formatDate(invocation.createdAt)}</td>
                                                <td className="px-4 py-3 text-right tabular-nums">{invocation.state === 'refused' ? 'Not delivered' : RESOLVED.has(invocation.state) ? formatDuration(elapsedMs(invocation)) : 'In progress'}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </Card>
                        ) : <EmptyState title="No matching tasks" size="sm">Try another filter or search term.</EmptyState>}
                    </section>

                    <Card variant="soft" size="sm" className="mt-6 flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        <p className="text-xs text-muted-foreground">Data limitation: Harbor currently exposes up to its latest 100 invocations per space. This dashboard is a recent-activity snapshot, not lifetime analytics. Time to resolution includes queue time and is not pure agent execution time. Historical event storage, approval-decision reporting, task categories, and user feedback are not yet available through this view.</p>
                    </Card>
                </>
            )}
        </Page>
    )
}
