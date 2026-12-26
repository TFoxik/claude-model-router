import { expect, test } from 'claude-code/testing'

import { HANDOFF_PROMPT, NEAR_COMPACT_NUDGE, compactInstructions, handoffPath, handoffPrompt, handoffWindow, isAgentBusy, nearCompactNudge, pendingAfter, shouldAutoHandoff, shouldNudgeNearCompact, tildePath } from './handoff'
import type { HandoffFacts, NearCompactFacts } from './handoff'

const due: HandoffFacts = { isOn: true, isArmed: true, isIdle: true, isPromptEmpty: true, canSave: true, warmMinutes: 2, ttlMinutes: 60, tokens: 140_000, openSteps: 3, hasPlan: false, editsSinceCommit: 0 }

test('auto-handoff fires in the last minutes of a warm cache with work open', () => {
  expect(shouldAutoHandoff(due)).toBe(true)
  expect(shouldAutoHandoff({ ...due, openSteps: 0, hasPlan: true })).toBe(true)
  expect(shouldAutoHandoff({ ...due, warmMinutes: 3 })).toBe(true)
})

test('edits left uncommitted count as open work without a todo list or plan', () => {
  const noList = { ...due, openSteps: 0, hasPlan: false }
  expect(shouldAutoHandoff({ ...noList, editsSinceCommit: 3 })).toBe(true)
  expect(shouldAutoHandoff({ ...noList, editsSinceCommit: 2 })).toBe(false)
  expect(shouldAutoHandoff({ ...noList, editsSinceCommit: 0 })).toBe(false)
})

test('each condition alone holds it back', () => {
  for (const over of [
    { isOn: false },
    { isArmed: false },
    { isIdle: false },
    { isPromptEmpty: false },
    { canSave: false },
    { warmMinutes: 0 },
    { warmMinutes: 4 },
    { tokens: 49_000 },
    { openSteps: 1 },
  ] satisfies Partial<HandoffFacts>[]) {
    expect(shouldAutoHandoff({ ...due, ...over })).toBe(false)
  }
})

test('a 5-minute cache gets a narrower window the minute tick still sees', () => {
  expect(handoffWindow(60)).toBe(3)
  expect(handoffWindow(5)).toBe(2)
  expect(shouldAutoHandoff({ ...due, ttlMinutes: 5, warmMinutes: 3 })).toBe(false)
  expect(shouldAutoHandoff({ ...due, ttlMinutes: 5, warmMinutes: 2 })).toBe(true)
})

test('an agent held on its own work counts as busy; one idle between turns does not', () => {
  for (const status of ['pending', 'running', 'waiting']) expect(isAgentBusy(status)).toBe(true)
  for (const status of ['idle', 'completed', 'failed', 'killed']) expect(isAgentBusy(status)).toBe(false)
})

test('handoff files go under ~/.claude/handoffs/<repo>/ with a local timestamp and short session id', () => {
  const at = new Date(2026, 9, 11, 14, 32).getTime()
  expect(handoffPath('/Users/x', 'claude-model-router', at, 'ab12cd34-ffff-0000')).toBe('/Users/x/.claude/handoffs/claude-model-router/2026-10-11-1432-ab12cd34.md')
  expect(handoffPath('/Users/x/', 'my repo/../evil', at, '../../etc')).toBe('/Users/x/.claude/handoffs/my-repo-..-evil/2026-10-11-1432---..-etc.md')
  expect(handoffPath('/Users/x', '..', at, 's')).toBe('/Users/x/.claude/handoffs/-/2026-10-11-1432-s.md')
})

test('a sanitised segment never climbs out of the handoffs folder', () => {
  const path = handoffPath('/h', '../..', 0, '../x')
  expect(path.startsWith('/h/.claude/handoffs/')).toBe(true)
  const parts = path.slice('/h/.claude/handoffs/'.length).split('/')
  expect(parts).toHaveLength(2)
  expect(parts[0]!.startsWith('.')).toBe(false)
})

test('paths under home are shown with a tilde', () => {
  expect(tildePath('/Users/x/.claude/handoffs/r/a.md', '/Users/x')).toBe('~/.claude/handoffs/r/a.md')
  expect(tildePath('/tmp/a.md', '/Users/x')).toBe('/tmp/a.md')
  expect(tildePath('/Users/xy/a.md', '/Users/x')).toBe('/Users/xy/a.md')
  expect(tildePath('/Users/x/a.md', undefined)).toBe('/Users/x/a.md')
})

test('a pending handoff is dropped once a refused submit, a prompt of yours or a fresh context outlives it', () => {
  const asked = { tokens: 140_000, model: 'm' }
  expect(pendingAfter(asked, { kind: 'submitted', isDropped: true })).toBeUndefined()
  expect(pendingAfter(asked, { kind: 'submitted', isDropped: false })).toBe(asked)
  expect(pendingAfter(asked, { kind: 'user-prompt' })).toBeUndefined()
  const running = { ...asked, turnId: 't1' }
  expect(pendingAfter(running, { kind: 'user-prompt' })).toBe(running)
  expect(pendingAfter(running, { kind: 'fresh-context' })).toBeUndefined()
  expect(pendingAfter(undefined, { kind: 'user-prompt' })).toBeUndefined()
})

test('the handoff prompt asks for open steps under a heading, each tagged with who does it', () => {
  expect(HANDOFF_PROMPT).toContain('## Open steps')
  expect(HANDOFF_PROMPT).toContain('(you)')
  expect(HANDOFF_PROMPT).toContain('(claude)')
})

test('with edits left uncommitted, the handoff prompt asks to say so and keeps the text its turn is told by', () => {
  expect(handoffPrompt(2)).toBe(HANDOFF_PROMPT)
  const uncommitted = handoffPrompt(3)
  expect(uncommitted.startsWith(HANDOFF_PROMPT)).toBe(true)
  expect(uncommitted).toContain('not committed')
})

const near: NearCompactFacts = { isOn: true, isArmed: true, isMain: true, canSave: true, fill: 0.86, tokens: 430_000, openSteps: 3, hasPlan: false, editsSinceCommit: 0 }

test('near auto-compact with work open, the main conversation is asked for a handoff on disk', () => {
  expect(shouldNudgeNearCompact(near)).toBe(true)
  expect(shouldNudgeNearCompact({ ...near, fill: 0.85 })).toBe(true)
  expect(shouldNudgeNearCompact({ ...near, openSteps: 0, hasPlan: true })).toBe(true)
  expect(shouldNudgeNearCompact({ ...near, openSteps: 0, editsSinceCommit: 3 })).toBe(true)
})

test('each near-compact condition alone holds the nudge back', () => {
  for (const over of [
    { isOn: false },
    { isArmed: false },
    { isMain: false },
    { canSave: false },
    { fill: 0.84 },
    { tokens: 49_000 },
    { openSteps: 1 },
  ] satisfies Partial<NearCompactFacts>[]) {
    expect(shouldNudgeNearCompact({ ...near, ...over })).toBe(false)
  }
})

test('the near-compact nudge names the file to write, asks for open steps and says to carry on', () => {
  const text = nearCompactNudge('/home/me/.claude/handoffs/r/x.md', 0)
  expect(text.startsWith(NEAR_COMPACT_NUDGE)).toBe(true)
  expect(text).toContain('/home/me/.claude/handoffs/r/x.md')
  expect(text).toContain('## Open steps')
  expect(text).toContain('carry on')
  expect(text).not.toContain('not committed')
  expect(nearCompactNudge('/p.md', 3)).toContain('not committed')
})

test('compaction instructions point the summary at the saved handoff and keep what was asked already', () => {
  expect(compactInstructions('/p.md')).toContain('/p.md')
  const kept = compactInstructions('/p.md', 'keep the plan')
  expect(kept.startsWith('keep the plan')).toBe(true)
  expect(kept).toContain('/p.md')
  expect(compactInstructions('/p.md', '  ')).toBe(compactInstructions('/p.md'))
})
