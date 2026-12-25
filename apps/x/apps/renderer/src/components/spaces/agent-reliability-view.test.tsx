import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { spaces } from '@x/shared'
import { AgentReliabilityView } from './agent-reliability-view'

vi.mock('@/hooks/use-space-members', () => ({
    useOrgRoster: () => [
        { id: 'agent-1', displayName: 'Atlas', kind: 'agent', agentKind: 'hermes', ownerId: 'owner-1', personal: false },
        { id: 'agent-2', displayName: 'Nova', kind: 'agent', agentKind: 'codex', ownerId: 'owner-2', personal: true },
    ],
}))

vi.mock('@/components/spaces/agents-dialog', () => ({
    AgentsDialog: ({ open, start }: { open: boolean; start?: { agentId?: string } }) =>
        open ? <div role="dialog">Agent profile {start?.agentId}</div> : null,
}))

vi.mock('recharts', () => ({
    ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    BarChart: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    CartesianGrid: () => null,
    Tooltip: () => null,
    XAxis: () => null,
    YAxis: () => null,
    Bar: () => null,
}))

function invocation(id: string, agentId: string, state: spaces.InvocationState, seconds: number): spaces.Invocation {
    const start = new Date('2026-12-24T12:00:00.000Z')
    const end = new Date(start.getTime() + seconds * 1000)
    return {
        id,
        agentId,
        state,
        createdAt: start.toISOString(),
        updatedAt: end.toISOString(),
    } as unknown as spaces.Invocation
}

const org = {
    id: 'org-1',
    name: 'Test org',
    spaces: [{ id: 'space-1', name: 'Engineering' }, { id: 'space-2', name: 'Research' }],
} as unknown as import('@/hooks/use-spaces').OrgWithSpaces

const rows = [
    invocation('done-1', 'agent-1', 'done', 30),
    invocation('done-2', 'agent-1', 'done', 60),
    invocation('failed-1', 'agent-2', 'failed', 45),
    invocation('cancelled-1', 'agent-2', 'cancelled', 20),
    invocation('waiting-1', 'agent-2', 'waiting', 10),
    invocation('refused-1', 'agent-2', 'refused', 0),
]

const invoke = vi.fn(async (_channel: string, args: { spaceId: string }) => ({
    invocations: args.spaceId === 'space-1' ? rows : [],
}))

beforeEach(() => {
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
})

afterEach(() => {
    cleanup()
    vi.clearAllMocks()
})

describe('AgentReliabilityView', () => {
    it('calculates completion and failure rates from resolved invocations only', async () => {
        render(<AgentReliabilityView org={org} onPageChange={vi.fn()} />)

        await waitFor(() => expect(screen.getByText('50%')).toBeInTheDocument())
        expect(screen.getByText('25%')).toBeInTheDocument()
        expect(screen.getByText('6')).toBeInTheDocument()
        expect(screen.getAllByText('Cancelled').length).toBeGreaterThan(0)
        expect(screen.getByText('Currently waiting')).toBeInTheDocument()
        expect(screen.getByText('Not delivered')).toBeInTheDocument()
        expect(screen.getByText('cancelled-1')).toBeInTheDocument()
    })

    it('filters history without treating refused invocations as resolved', async () => {
        render(<AgentReliabilityView org={org} onPageChange={vi.fn()} />)

        await screen.findByText('refused-1')
        fireEvent.click(screen.getByRole('button', { name: 'Resolved' }))

        await waitFor(() => {
            expect(screen.getByText('done-1')).toBeInTheDocument()
            expect(screen.queryByText('refused-1')).not.toBeInTheDocument()
            expect(screen.queryByText('waiting-1')).not.toBeInTheDocument()
        })
    })

    it('filters cancelled and refused outcomes independently', async () => {
        render(<AgentReliabilityView org={org} onPageChange={vi.fn()} />)

        await screen.findByText('refused-1')
        fireEvent.click(screen.getByRole('button', { name: 'Cancelled' }))
        expect(screen.getByText('cancelled-1')).toBeInTheDocument()
        expect(screen.queryByText('refused-1')).not.toBeInTheDocument()

        fireEvent.click(screen.getByRole('button', { name: 'Not delivered' }))
        expect(screen.getByText('refused-1')).toBeInTheDocument()
        expect(screen.queryByText('cancelled-1')).not.toBeInTheDocument()
    })

    it('lists active workspace agents without invocation history and opens their real profile view', async () => {
        invoke.mockResolvedValue({ invocations: [] })
        render(<AgentReliabilityView org={{ ...org, spaces: [] }} onPageChange={vi.fn()} />)

        expect(await screen.findByText('Atlas')).toBeInTheDocument()
        expect(screen.getByText('Nova')).toBeInTheDocument()
        fireEvent.change(screen.getByRole('textbox', { name: 'Search agents…' }), { target: { value: 'nova' } })
        expect(screen.getByText('Nova')).toBeInTheDocument()
        expect(screen.queryByText('Atlas')).not.toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Open profile' }))
        expect(screen.getByRole('dialog')).toHaveTextContent('Agent profile agent-2')
    })

    it('shows a useful empty state when no invocations exist', async () => {
        invoke.mockResolvedValue({ invocations: [] })
        render(<AgentReliabilityView org={{ ...org, spaces: [] }} onPageChange={vi.fn()} />)

        await screen.findByText('No invocation data yet')
        expect(screen.getByText('No agents to compare')).toBeInTheDocument()
    })
})
