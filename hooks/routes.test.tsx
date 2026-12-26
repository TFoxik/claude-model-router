import type { Args, EngineInterface, On } from 'claude-code'
import { expect, mock, test as engineTest } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { CostTab, Lesson, LevelBand, LevelKind } from '../types'
import { levelOptions } from './routing/routes-pane'
import { HANDOFF_PROMPT, NEAR_COMPACT_NUDGE } from './handoffs/handoff'
import { paneOf } from './ui/kit'

import {
  commandLabel,
  printable,
  typedText,
  fmtAge,
  versionOf,
} from './core/format'
import {
  MODELS,
  SMALL_CONTEXT,
  contextLevel,
  costOf,
  rewriteCause,
  rewriteOf,
  rewritePrice,
  labelOf,
} from './core/pricing'
import {
  commandStats,
  addStep,
  sanitizeHistory,
  todayUsd,
} from './core/ledger'
import {
  DEFAULT_CONFIG,
  levelOf,
  sanitizeConfig,
  startingConfig,
} from './core/config'
import { pingRead } from './core/measure'
import {
  FORK,
  PRESETS,
  effortForLabel,
  parseSetting,
  presetOf,
  withPreset,
  estimateChanges,
  modeSwitchCost,
  resolve,
  routeForSpawn,
  shouldSwitch,
} from './routing/routes'

/** The engine always answers AbovePrompt, with nothing when no plugin draws there; this stands for that, and lets any other failure below through. */
const test: typeof engineTest = ((name: string, fn: (...args: never[]) => unknown) =>
  engineTest(name, ((...args: unknown[]) => {
    const on = args[1] as On | undefined
    on?.('ui.render', { component: 'AbovePrompt' }, (async ($: EngineInterface, e: Args<'ui.render'>, next: (e: Args<'ui.render'>) => Promise<unknown>) => {
      const { Text } = $.ui.resolve(e)
      return next(e).catch(error => {
        if (!String(error).includes('no implementation for ui.render')) throw error
        return <Text key="engine-base">{''}</Text>
      })
    }) as never)
    return fn(...(args as never[]))
  }) as never)) as never

const opus = MODELS.opus.id
const sonnet = MODELS.sonnet.id
const haiku = MODELS.haiku.id
const MINE = withPreset(DEFAULT_CONFIG, 'mine')!
const PANE_IDS = { route: 'model-router', cost: 'model-router-cost', context: 'model-router-ctx', handoffs: 'model-router-handoffs' } as const
const mountPane = ($: Engine, pane: keyof typeof PANE_IDS, surface: 'terminal' | 'desktop' = 'terminal') =>
  $.ui.mount({ plugin: 'model-router', surface, component: 'Pane', requestId: PANE_IDS[pane], props: {} as never })
/** The Cost pane, switched to `tab` the way `/route cost <tab>` does. */
const mountCost = async ($: Engine, tab: CostTab) => {
  await $.command.run({ command: 'route', args: `cost ${tab}`, origin: { kind: 'composer' } } as unknown as Args<'command.run'>)
  return mountPane($, 'cost')
}
const mountBand = ($: Engine, surface: 'terminal' | 'desktop' = 'desktop', props: Record<string, unknown> = {}) =>
  $.ui.mount({ plugin: 'model-router', surface, component: 'AbovePrompt', props: props as never })
const bandOf = ($: Engine) => mountBand($)
type Drawn = { type?: string; props?: { key?: string; justifyContent?: string }; children?: unknown[] }
/** Our row's own rows, then any other plugin's row the engine stacked below it. */
const bandRows = async (band: Awaited<ReturnType<typeof bandOf>>) => {
  const top = (((await band.drawn()) as Drawn).children ?? []) as Drawn[]
  const isStack = top[0]?.type === 'Box' && top[0].props?.key === undefined
  return isStack ? [...((top[0]!.children ?? []) as Drawn[]), ...top.slice(1)] : top
}
const rowKeys = async (band: Awaited<ReturnType<typeof bandOf>>) => (await bandRows(band)).map(one => one.props?.key ?? one.children?.[0])
const buttonKeys = async (band: Awaited<ReturnType<typeof bandOf>>) => (await band.findAll({ type: 'Button' })).map(one => one.key)
const useMine = ($: Engine) => $.command.run({ command: 'route', args: 'preset mine', origin: { kind: 'composer' } } as unknown as Args<'command.run'>)

test('plan falls back to main, sub:<type> to sub:*', () => {
  const config = { ...DEFAULT_CONFIG, routes: { main: { model: 'opus', effort: 'medium' }, 'sub:*': { model: 'sonnet', effort: 'high' } } } as const
  const cfg = { ...config, routes: { ...config.routes } }
  expect(resolve(cfg, 'plan')).toEqual({ model: opus, effort: 'medium' })
  expect(resolve(cfg, 'sub:Explore')).toEqual({ model: sonnet, effort: 'high' })
  expect(resolve(cfg, 'sub:my-custom-agent')).toEqual({ model: sonnet, effort: 'high' })
  expect(resolve(cfg, 'workflow')).toEqual({ model: sonnet, effort: 'high' })
})

test('a fresh install inherits everything; an install with history keeps mine', () => {
  expect(resolve(DEFAULT_CONFIG, 'main')).toEqual({ model: undefined, effort: undefined })
  expect(resolve(DEFAULT_CONFIG, 'sub:Explore')).toEqual({ model: undefined, effort: undefined })
  expect(startingConfig(undefined, false)).toBe(DEFAULT_CONFIG)
  expect(startingConfig(undefined, true)).toEqual(MINE)
  expect(startingConfig({ routes: { main: { model: 'haiku', effort: 'low' } } }, true).routes).toEqual({ main: { model: 'haiku', effort: 'low' } })
  expect(resolve(MINE, 'main')).toEqual({ model: opus, effort: 'medium' })
  expect(resolve(MINE, 'plan')).toEqual({ model: opus, effort: 'high' })
  expect(resolve(MINE, 'sub:general-purpose')).toEqual({ model: sonnet, effort: 'high' })
})

test('a route left inherit everywhere changes nothing, and forks are never routed', () => {
  const cfg = { ...DEFAULT_CONFIG, routes: {} }
  expect(resolve(cfg, 'main')).toEqual({ model: undefined, effort: undefined })
  expect(resolve(DEFAULT_CONFIG, FORK)).toEqual({})
  expect(resolve({ ...DEFAULT_CONFIG, isEnabled: false }, 'main')).toEqual({})
})

test('spawns map to routes', () => {
  expect(routeForSpawn({ subagentType: 'Explore', fork: false })).toBe('sub:Explore')
  expect(routeForSpawn({ subagentType: 'fork', fork: true })).toBe(FORK)
  expect(routeForSpawn({ subagentType: 'general-purpose', fork: false, workflow: { runId: 'wf_1', agentIndex: 1 } })).toBe('workflow')
  expect(routeForSpawn({ subagentType: 'teammate', fork: false, isTeammate: true })).toBe('teammate')
})

test('every preset names only known models', () => {
  for (const preset of Object.values(PRESETS)) {
    for (const setting of Object.values(preset.routes)) {
      expect(setting.model === 'inherit' || setting.model in MODELS).toBe(true)
    }
  }
})

test('auto effort from the classifier label', () => {
  expect(effortForLabel('trivial', 'fix typo')).toBe('low')
  expect(effortForLabel('standard', 'explain this')).toBe('medium')
  expect(effortForLabel('hard', 'redesign the rollback flow')).toBe('high')
  expect(effortForLabel('hard', 'refactor the installer')).toBe('xhigh')
  expect(effortForLabel(undefined, 'anything')).toBe('medium')
})

test('switch guard: upgrades go, small or freshly compacted contexts go, big downgrades hold', () => {
  const from = { model: opus, effort: 'high' as const }
  const down = { model: opus, effort: 'low' as const }
  expect(shouldSwitch({ contextTokens: 500_000, isAfterCompact: false, from: down, to: from })).toBe(true)
  expect(shouldSwitch({ contextTokens: SMALL_CONTEXT - 1, isAfterCompact: false, from, to: down })).toBe(true)
  expect(shouldSwitch({ contextTokens: 500_000, isAfterCompact: true, from, to: down })).toBe(true)
  expect(shouldSwitch({ contextTokens: 500_000, isAfterCompact: false, from, to: down })).toBe(false)
  expect(shouldSwitch({ contextTokens: 25_000, isAfterCompact: false, from, to: down })).toBe(false)
  expect(shouldSwitch({ contextTokens: 25_000, isAfterCompact: false, from: { model: opus, effort: 'xhigh' }, to: down })).toBe(true)
  expect(shouldSwitch({ contextTokens: 25_000, isAfterCompact: false, from, to: down, ttlMinutes: 5 })).toBe(true)
})

test('cost uses the model the API reports', () => {
  const usage = { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  expect(costOf(usage, opus)).toBe(24)
  expect(costOf(usage, haiku)).toBe(0.6)
  expect(costOf(usage, 'something-else')).toBe(0)
})

type Sent = { model: string; effort?: unknown; agentId?: string }

function bottomStep(on: On, sent: Sent[]) {
  on('turn.step', async function* (_$, e) {
    sent.push({ model: e.model, effort: e.effort, agentId: e.agentId })
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null }
  })
}

async function step($: Engine, turnId: string, agentId?: string) {
  const e: Args<'turn.step'> = { turnId, index: 0, model: sonnet, effort: 'max', messageCount: 1, ...(agentId ? { agentId } : {}) }
  const stream = $.turn.step(e)
  for await (const _chunk of stream) {
    // drain
  }
  return stream.result
}

async function attach($: Engine, type: 'plan_mode' | 'plan_mode_exit') {
  const detail = type === 'plan_mode'
    ? { reminder: 'full' as const, planFilePath: '/p.md', hasPlan: false }
    : { planFilePath: '/p.md', hasPlan: false }
  await $.prompt.attachment({ type, text: 'x', origin: { kind: 'engine' }, detail } as Args<'prompt.attachment'>)
}

test('main and plan turns get their own model and effort', async ($, on) => {
  mock.store(on)
  const sent: Sent[] = []
  bottomStep(on, sent)
  on('prompt.attachment', (_$, e) => ({ text: e.text }))
  await useMine($)

  await step($, 't1')
  await attach($, 'plan_mode')
  await step($, 't2')
  await attach($, 'plan_mode_exit')
  await step($, 't3')

  expect(sent.map(one => [one.model, one.effort])).toEqual([
    [opus, 'medium'],
    [opus, 'high'],
    [opus, 'medium'],
  ])
})

test('subagents are routed by type at spawn and at every step', async ($, on) => {
  mock.store(on)
  const sent: Sent[] = []
  bottomStep(on, sent)
  const spawned: Array<string | undefined> = []
  on('agent.spawn', (_$, e) => {
    spawned.push(e.model)
    return { model: e.model ?? e.parentModel, agentId: `a-${spawned.length}` }
  })

  const spawn = (subagentType: string, fork = false) =>
    $.agent.spawn({
      tool_use_id: 'tu',
      prompt: 'p',
      description: 'd',
      subagentType,
      provider: { plugin: 'engine', tier: 'core' },
      parentModel: opus,
      background: false,
      fork,
    } as Args<'agent.spawn'>)

  await useMine($)
  await spawn('Explore')
  await spawn('fork', true)
  await step($, 's1', 'a-1')
  await step($, 's2', 'a-2')

  expect(spawned).toEqual([sonnet, undefined])
  expect(sent).toEqual([
    { model: sonnet, effort: 'high', agentId: 'a-1' },
    { model: sonnet, effort: 'max', agentId: 'a-2' },
  ])
})

test('with routing off subagents keep the session\'s model at spawn and at every step', async ($, on) => {
  mock.store(on)
  const sent: Sent[] = []
  bottomStep(on, sent)
  const spawned: Array<string | undefined> = []
  on('agent.spawn', (_$, e) => {
    spawned.push(e.model)
    return { model: e.model ?? e.parentModel, agentId: `a-${spawned.length}` }
  })
  await useMine($)
  await route($, 'off')
  await $.agent.spawn({
    tool_use_id: 'tu',
    prompt: 'p',
    description: 'd',
    subagentType: 'Explore',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: opus,
    background: false,
    fork: false,
  } as Args<'agent.spawn'>)
  await step($, 's1', 'a-1')

  expect(spawned).toEqual([undefined])
  expect(sent).toEqual([{ model: sonnet, effort: 'max', agentId: 'a-1' }])
})

test('with routing off auto effort sends nothing to the classifier', async ($, on) => {
  mock.store(on, { config: { ...DEFAULT_CONFIG, isEnabled: false, preset: 'balanced', routes: PRESETS.balanced!.routes } })
  const classified: string[] = []
  on('model.classify', (_$, e) => {
    classified.push(e.text)
    return { value: 'hard' }
  })
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await $.turn.start({ text: 'refactor the autoupdate rollback', turnId: 'u1' })
  expect(classified).toEqual([])
})

test('auto mode classifies the prompt and sets the main effort', async ($, on) => {
  mock.store(on, { config: { ...DEFAULT_CONFIG, preset: 'balanced', routes: PRESETS.balanced!.routes } })
  const sent: Sent[] = []
  bottomStep(on, sent)
  on('model.classify', (_$, e) => ({ value: e.text.includes('typo') ? 'trivial' : 'hard' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 1000, window: 1_000_000 }, rateLimits: [] } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })

  await $.turn.start({ text: 'fix typo in readme', turnId: 'u1' })
  await step($, 'u1')
  await $.turn.start({ text: 'refactor the autoupdate rollback', turnId: 'u2' })
  await step($, 'u2')

  expect(sent.map(one => [one.model, one.effort])).toEqual([
    [opus, 'low'],
    [opus, 'xhigh'],
  ])
})

test('the pane draws on terminal and desktop', async ($, on) => {
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 100_000, window: 1_000_000 }, rateLimits: [] } }))
  on('session.model', () => ({ value: opus }))
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'model-router', surface, component: 'Pane', requestId: 'model-router', props: {} as never })
    expect(await ui.find({ key: 'm:main' })).toBeDefined()
    expect(await ui.find({ key: 'e:plan' })).toBeDefined()
    await ui.unmount()
  }
})

test('the band is three rows with the route line alone on top, and has no Hide to misclick', async ($, on) => {
  mock.store(on, { bandShown: true, config: MINE })
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('command.run', () => ({ text: 'engine' }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => { const { Text } = $.ui.resolve(e); return <Text key="engine-band">engine</Text> })
  on('ui.status', () => ({ value: undefined }))
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'model-router', surface, component: 'AbovePrompt', props: {} as never })
    expect(await ui.drawn()).toMatchObject({ type: 'Box', props: { flexDirection: 'column' } })
    const rows = await bandRows(ui)
    expect(rows.map(one => one.props?.key ?? one.children?.[0])).toEqual(['band-route', 'band-health', 'band-actions', 'engine'])
    expect(rows[2]!.props?.justifyContent).toBe('flex-end')
    expect(await ui.find({ type: 'Text', text: /Opus med\b/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Sonnet high/ })).toBeDefined()
    expect(await ui.find({ key: 'band-open' })).toBeDefined()
    expect(await ui.find({ key: 'band-hide' })).toBeUndefined()
    await ui.unmount()
  }
  await route($, 'band off')
  const ui = await mountBand($, 'terminal')
  expect(await ui.find({ key: 'band-open' })).toBeUndefined()
  await ui.unmount()
})

test('the Routes pane shows and hides the band', async ($, on) => {
  sharedStore(on, { bandShown: true, config: MINE })
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  on('session.model', () => ({ value: opus }))
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => { const { Text } = $.ui.resolve(e); return <Text key="engine-band">engine</Text> })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const pane = await mountPane($, 'route')
  expect((await pane.find({ key: 'band-toggle' }))?.text).toBe('Hide')
  await pane.press({ key: 'band-toggle' })
  expect((await pane.find({ key: 'band-toggle' }))?.text).toBe('Show')
  const band = await mountBand($, 'terminal')
  expect(await band.find({ key: 'band-open' })).toBeUndefined()
  await band.unmount()
  await pane.press({ key: 'band-toggle' })
  const back = await mountBand($, 'terminal')
  expect(await back.find({ key: 'band-open' })).toBeDefined()
  await back.unmount()
  await pane.unmount()
})

test('estimates: only the live main-loop route pays a cache rewrite up front', () => {
  const next = { ...MINE, routes: { ...MINE.routes, main: { model: 'sonnet', effort: 'low' }, 'sub:*': { model: 'haiku', effort: 'low' } } } as typeof MINE
  const rows = estimateChanges(MINE, next, { contextTokens: 100_000, liveRoute: 'main', sessionModel: opus, ttlMinutes: 60 })
  const main = rows.find(one => one.route === 'main')!
  const sub = rows.find(one => one.route === 'sub:*')!
  expect(Math.abs(main.switchCost - 0.38)).toBeLessThan(1e-9)
  expect(main.perTurnDelta).toBeLessThan(0)
  expect(sub.switchCost).toBe(0)
  expect(sub.perTurnDelta).toBeLessThan(0)
  expect(rows.some(one => one.route === 'plan')).toBe(false)
  expect(Math.abs(modeSwitchCost(MINE, 100_000, opus) - 0.78)).toBeLessThan(1e-9)
  expect(Math.abs(modeSwitchCost({ ...MINE, cacheTtlMinutes: 5 }, 100_000, opus) - 0.48)).toBeLessThan(1e-9)
})

test('pane edits stay a draft until Apply', async ($, on) => {
  mock.store(on)
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 100_000, window: 1_000_000 }, rateLimits: [] } }))
  on('session.model', () => ({ value: opus }))
  const sent: Sent[] = []
  bottomStep(on, sent)
  await useMine($)
  const ui = await mountPane($, 'route')
  await ui.select({ key: 'm:main', value: 'sonnet' })
  expect(await ui.find({ key: 'apply' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^cache .* now$/ })).toBeDefined()
  await step($, 'd1')
  await ui.press({ key: 'apply' })
  expect(await ui.find({ key: 'apply' })).toBeUndefined()
  await step($, 'd2')
  expect(sent.map(one => one.model)).toEqual([opus, sonnet])
  await ui.unmount()
})

test('footer shows cache, context and the 5h window', async ($, on) => {
  mock.store(on)
  const clock = mock.clock(on, { now: Date.parse('2026-10-08T10:00:00Z') })
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { tokens: 100_000, window: 1_000_000, percent: 10 },
      rateLimits: [{ kind: 'five_hour', percentUsed: 38.4, resetsAt: '2026-10-08T12:10:00Z' }, { kind: 'seven_day', percentUsed: 12 }],
    },
  }))
  on('ui.render', { component: 'SessionMode' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text key="engine-modes">engine</Text>
  })
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('turn.step', async function* (_$, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      stopReason: 'end_turn',
      usage: { model: opus, input_tokens: 1000, cache_read_input_tokens: 96_000, cache_creation_input_tokens: 3000, output_tokens: 500 },
    }
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const ui = await $.ui.mount({ plugin: 'model-router', surface: 'desktop', component: 'SessionMode', props: { modes: [] } })
  await step($, 'h1')
  expect((await ui.find({ key: 'stats' }))?.text).toMatch(/^▤ today \$/)
  const band = await bandOf($)
  expect(await band.find({ type: 'Text', text: /^cache 96% 60m · context \d+% · last \$0\.06 · session \$0\.06 · 5h 38% · 7d 12%$/ })).toBeDefined()
  expect((await band.find({ key: 'ctx' }))?.text).toBe('Context')
  expect((await band.find({ key: 'band-cost' }))?.text).toBe('Cost')
  expect(await buttonKeys(band)).toEqual(['ctx', 'band-cost', 'band-open'])
  await band.unmount()
  await clock.advance(61 * 60_000)
  const band2 = await mountBand($, 'desktop')
  expect(await band2.find({ type: 'Text', text: /^cache cold/ })).toBeDefined()
  await band2.unmount()
  await ui.unmount()
})

test('the band measures context against the configured window, not the model maximum', async ($, on) => {
  mock.store(on)
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      rateLimits: [],
      context: {
        tokens: 400_000,
        window: 1_000_000,
        percent: 40,
        breakdown: { categories: [], totalTokens: 400_000, maxTokens: 500_000, rawMaxTokens: 500_000, percentage: 80, gridRows: [], model: opus, isAutoCompactEnabled: false },
      },
    },
  }) as never)
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: usageOf(400_000) }
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'h1')
  const band = await bandOf($)
  expect(await band.find({ type: 'Text', text: /context 80%/ })).toBeDefined()
  await band.unmount()
})

test('the band colours cache, context and the 5h window by the configured levels, not the defaults', async ($, on) => {
  mock.store(on, { config: { ...DEFAULT_CONFIG, levels: { cache: { warn: 99, bad: 97 }, context: { warn: 5, bad: 9 }, limits: { warn: 30, bad: 35 } } } })
  on('session.usage', () => ({
    value: { startedAt: 0, context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [{ kind: 'five_hour', percentUsed: 38.4 }, { kind: 'seven_day', percentUsed: 12 }] },
  }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { model: opus, input_tokens: 1000, cache_read_input_tokens: 96_000, cache_creation_input_tokens: 3000, output_tokens: 500 } }
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'h1')
  const band = await bandOf($)
  const colorOf = async (text: RegExp) => (await band.find({ type: 'Text', text }))?.props.color
  expect(await colorOf(/^96%$/)).toBe('error')
  expect(await colorOf(/^10%$/)).toBe('error')
  expect(await colorOf(/^38%$/)).toBe('error')
  expect(await colorOf(/^12%$/)).toBe('success')
  await band.unmount()
})

test('last is the whole prompt: main steps and its subagents, reset on the next prompt', async ($, on) => {
  mock.store(on)
  const usage = { model: opus, input_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0 }
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 1000, window: 1_000_000, percent: 0 }, rateLimits: [] } }))
  on('ui.render', { component: 'SessionMode' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text key="engine-modes">engine</Text>
  })
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  on('agent.spawn', (_$, e) => ({ model: e.model ?? opus, agentId: 'sub-1' }))
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage }
  })
  const ui = await mountBand($, 'desktop')

  await $.prompt.submit({ text: '/simplify', origin: { kind: 'composer' } } as Args<'prompt.submit'>)
  await $.turn.start({ text: 'simplify', turnId: 'p1' })
  await step($, 'p1')
  await $.agent.spawn({ tool_use_id: 'tu', prompt: 'p', description: 'd', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, parentModel: opus, background: false, fork: false } as Args<'agent.spawn'>)
  await step($, 's1', 'sub-1')
  await step($, 's1', 'sub-1')
  await step($, 'p1')
  expect(await ui.find({ type: 'Text', text: / · last \$0\.02( · |$)/ })).toBeDefined()
  const breakdown = await mountCost($, 'last')
  expect(await breakdown.find({ type: 'Text', text: '2 requests · main $0.0080 · 1 subagent $0.0080' })).toBeUndefined()
  expect(await breakdown.find({ type: 'Text', text: '4 requests · main $0.0080 · 1 subagent $0.0080' })).toBeDefined()
  expect(await breakdown.find({ type: 'Text', text: 'Main loop' })).toBeDefined()
  expect(await breakdown.find({ type: 'Text', text: 'general-purpose · d' })).toBeDefined()
  await breakdown.unmount()

  await $.prompt.submit({ text: 'next', origin: { kind: 'composer' } } as Args<'prompt.submit'>)
  await $.turn.start({ text: 'next', turnId: 'p2' })
  await step($, 'p2')
  expect(await ui.find({ type: 'Text', text: / · last \$0\.0040( · |$)/ })).toBeDefined()
  await ui.unmount()
})

test('the context pane breaks the window down', async ($, on) => {
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      rateLimits: [],
      context: {
        tokens: 120_000,
        window: 1_000_000,
        percent: 12,
        breakdown: {
          categories: [
            { name: 'Messages', tokens: 80_000, color: 'claude', isDeferred: false, kind: 'used' },
            { name: 'System tools', tokens: 30_000, color: 'subtle', isDeferred: false, kind: 'used' },
            { name: 'MCP tools', tokens: 9000, color: 'suggestion', isDeferred: true, kind: 'deferred' },
            { name: 'Free space', tokens: 800_000, color: 'subtle', isDeferred: false, kind: 'free' },
          ],
          totalTokens: 120_000,
          maxTokens: 1_000_000,
          rawMaxTokens: 1_000_000,
          autocompactSource: 'model-default',
          percentage: 12,
          gridRows: [],
          model: 'claude-opus-5-5',
          memoryFiles: [{ path: '/Users/x/repo/CLAUDE.md', type: 'Project', tokens: 2000 }],
          mcpTools: [
            { name: 'search', serverName: 'jira', tokens: 4000 },
            { name: 'get', serverName: 'jira', tokens: 1000 },
          ],
          agents: [],
          autoCompactThreshold: 900_000,
          isAutoCompactEnabled: true,
          apiUsage: null,
        },
      },
    } as never,
  }))
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'model-router', surface, component: 'Pane', requestId: 'model-router-ctx', props: {} as never })
    expect(await ui.find({ type: 'Text', text: '120k / 1000k · 12%' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Messages' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'jira' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /780k to go/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'TIPS' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /MCP server jira loads 5k/ })).toBeDefined()
    expect(await ui.find({ type: surface === 'desktop' ? 'Svg' : 'Text', text: surface === 'desktop' ? undefined : /█/ })).toBeDefined()
    await ui.unmount()
  }
})

const CTX = DEFAULT_CONFIG.levels.context

test('context colour follows distance to auto-compaction', () => {
  expect(contextLevel(500_000, 1_000_000, undefined, CTX)).toBe('success')
  expect(contextLevel(700_000, 1_000_000, undefined, CTX)).toBe('warning')
  expect(contextLevel(900_000, 1_000_000, undefined, CTX)).toBe('error')
  expect(contextLevel(500_000, 1_000_000, 800_000, CTX)).toBe('warning')
  expect(contextLevel(700_000, 1_000_000, 800_000, CTX)).toBe('error')
  expect(contextLevel(500_000, 1_000_000, undefined, { warn: 40, bad: 70 })).toBe('warning')
  expect(contextLevel(700_000, 1_000_000, undefined, { warn: 40, bad: 70 })).toBe('error')
  expect(contextLevel(300_000, 1_000_000, undefined, { warn: 40, bad: 70 })).toBe('success')
})

test('band colours: cache is good high, context and limits good low, and only ordered whole percents are kept', () => {
  const levels = DEFAULT_CONFIG.levels
  expect([80, 79, 50, 49].map(pct => levelOf('cache', pct, levels))).toEqual(['success', 'warning', 'warning', 'error'])
  expect([59, 60, 85].map(pct => levelOf('context', pct, levels))).toEqual(['success', 'warning', 'error'])
  expect([69, 70, 90].map(pct => levelOf('limits', pct, levels))).toEqual(['success', 'warning', 'error'])
  expect(sanitizeConfig({ levels: { context: { warn: 50, bad: 75 } } }).levels).toEqual({ ...levels, context: { warn: 50, bad: 75 } })
  expect(sanitizeConfig({ levels: { context: { warn: 75, bad: 50 }, cache: { warn: 50, bad: 80 }, limits: { warn: 0, bad: 101 } } }).levels).toEqual(levels)
  expect(sanitizeConfig({ levels: { cache: { warn: 90, bad: 60 }, limits: { warn: 50.5, bad: 80 } } }).levels).toEqual({ ...levels, cache: { warn: 90, bad: 60 } })
  expect(sanitizeConfig({}).levels).toEqual(levels)
})

test('commands are labelled and ranked by average cost', () => {
  expect(commandLabel('/simplify the auth module')).toBe('/simplify')
  expect(commandLabel('fix the typo')).toBe('prompt')
  const stats = commandStats([
    { at: 0, repo: 'r', label: '/simplify', text: '', usd: 2, requests: 1, agents: 4 },
    { at: 0, repo: 'r', label: '/simplify', text: '', usd: 4, requests: 1, agents: 4 },
    { at: 0, repo: 'r', label: 'prompt', text: '', usd: 1, requests: 1, agents: 0 },
  ])
  expect(stats.map(one => [one.label, one.runs, one.avg, one.max])).toEqual([
    ['/simplify', 2, 3, 4],
    ['prompt', 1, 1, 1],
  ])
})

test('finished prompts are saved across sessions and shown in Stats', async ($, on) => {
  mock.store(on, { config: MINE })
  const usage = { model: opus, input_tokens: 250_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0 }
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 1000, window: 1_000_000, percent: 0 }, rateLimits: [] } }))
  on('session.repo', () => ({ value: { root: '/x/my-app', remote: null, internal: true, name: 'my-app' } as never }))
  on('session.root', () => ({ value: '/x/my-app' }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.end', () => ({}) as never)
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage }
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })

  await $.prompt.submit({ text: '/simplify hooks', origin: { kind: 'composer' } } as Args<'prompt.submit'>)
  await $.turn.start({ text: '/simplify hooks', turnId: 'a' })
  await step($, 'a')
  await $.prompt.submit({ text: 'fix typo', origin: { kind: 'composer' } } as Args<'prompt.submit'>)
  await $.turn.start({ text: 'fix typo', turnId: 'b' })

  const ui = await mountCost($, 'history')
  expect(await ui.find({ type: 'Text', text: 'Cost · my-app' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '/simplify' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 run · total \$1\.00/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Opus 5\.5 medium \$1\.00/ })).toBeDefined()
  await ui.unmount()
})

test('rewrites: only a big write with a cause counts, priced above a warm read', () => {
  const write = { input_tokens: 1000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 100_000 }
  expect(rewriteOf(write, opus, 'cold')).toEqual({ cause: 'cold', tokens: 100_000, usd: 0.78 })
  expect(rewriteOf(write, opus, undefined)).toBeUndefined()
  expect(rewriteOf({ ...write, cache_creation_input_tokens: 10_000 }, opus, 'cold')).toBeUndefined()
  expect(rewriteOf({ ...write, cache_read_input_tokens: 150_000 }, opus, 'switch')).toBeUndefined()
  expect(rewritePrice(sonnet, 200_000)).toEqual({ write: 0.8, warm: 0.04, premium: 0.76 })
  expect(rewritePrice(sonnet, 200_000, 5).write).toBe(0.5)
  expect([fmtAge(60_000), fmtAge(72 * 60_000)]).toEqual(['1m', '1h12m'])
})

test('rewrite cause: expiry, then a route change, never right after compaction', () => {
  const hour = 60 * 60_000
  const base = { isAfterCompact: false, now: 2 * hour, ttlMinutes: 60, to: { model: opus, effort: 'medium' as const } }
  expect(rewriteCause({ ...base, prevAt: 0 })).toBe('cold')
  expect(rewriteCause({ ...base, prevAt: 1.5 * hour, from: { model: sonnet, effort: 'medium' } })).toBe('switch')
  expect(rewriteCause({ ...base, prevAt: 1.5 * hour, from: { model: opus, effort: 'high' } })).toBe('switch')
  expect(rewriteCause({ ...base, prevAt: 1.5 * hour, from: base.to })).toBeUndefined()
  expect(rewriteCause({ ...base, prevAt: 0, isAfterCompact: true })).toBeUndefined()
})

type StepUsage = { model: string; input_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number; output_tokens: number }

const usageOf = (read: number, write = 0): StepUsage => ({ model: opus, input_tokens: 0, cache_read_input_tokens: read, cache_creation_input_tokens: write, output_tokens: 0 })

/** A session whose context size and step usage the test can change as it goes. */
function guardSession(on: On, facts: { context: number; usage: StepUsage; breakdown?: unknown }) {
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: facts.context, window: 1_000_000, percent: 20, ...(facts.breakdown ? { breakdown: facts.breakdown } : {}) }, rateLimits: [] } }) as never)
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('command.run', () => ({ text: 'engine' }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: facts.usage }
  })
}

const submit = ($: Engine, text: string) => $.prompt.submit({ text, origin: { kind: 'composer' } } as Args<'prompt.submit'>)
const route = ($: Engine, args: string) => $.command.run({ command: 'route', args, origin: { kind: 'composer' } } as unknown as Args<'command.run'>)
const T0 = Date.parse('2026-10-08T10:00:00Z')

test('a cold send over a big context is dropped once, priced on the routed model', async ($, on) => {
  mock.store(on, { config: { ...DEFAULT_CONFIG, routes: { ...DEFAULT_CONFIG.routes, main: { model: 'sonnet', effort: 'medium' } } } })
  const clock = mock.clock(on, { now: T0 })
  guardSession(on, { context: 200_000, usage: usageOf(200_000) })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'a')
  expect((await submit($, 'warm')).drop).toBeUndefined()
  await clock.advance(61 * 60_000)
  const band = await mountBand($, 'desktop')
  expect(await band.find({ type: 'Text', text: /^cache cold \$0\.80/ })).toBeDefined()
  await band.unmount()
  expect((await submit($, '/simplify')).drop).toBeUndefined()
  for (const kind of ['plugin', 'task-notification', 'scheduled-trigger', 'peer']) {
    expect((await $.prompt.submit({ text: 'x', origin: { kind } } as unknown as Args<'prompt.submit'>)).drop).toBeUndefined()
  }
  const refused = await submit($, 'recap')
  expect(refused.drop).toBe('model-router: the prompt cache went cold 1m ago. This send re-writes ~200k tokens on Sonnet 5.5 = $0.80 (warm would be $0.04). Send it again to pay it, or /clear and start from a note.')
  expect((await submit($, 'recap')).drop).toBeUndefined()
})

test('the guard skips small contexts, and can warn or be switched off', async ($, on) => {
  mock.store(on)
  const clock = mock.clock(on, { now: T0 })
  const facts = { context: 40_000, usage: usageOf(40_000) }
  guardSession(on, facts)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'a')
  await clock.advance(61 * 60_000)
  expect((await submit($, 'small')).drop).toBeUndefined()
  facts.context = 200_000
  for (const mode of ['warn', 'off']) {
    await route($, `guard ${mode}`)
    expect((await submit($, 'recap')).drop).toBeUndefined()
  }
})

test('a compaction shows its new size on the band at once, until the next request measures it', async ($, on) => {
  mock.store(on)
  mock.clock(on, { now: T0 })
  const facts = { context: 300_000, usage: usageOf(300_000) }
  guardSession(on, facts)
  on('session.compact', (_$, e) => ({ messages: e.messages, tokensBefore: 300_000, tokensAfter: 30_000 }))
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'a')
  const contextText = async () => {
    const band = await mountBand($, 'desktop')
    const text = (await band.find({ type: 'Text', text: /context \d+%/ }))?.text
    await band.unmount()
    return text?.match(/context (\d+)%/)?.[1]
  }
  expect(await contextText()).toBe('20')
  await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'summary', toolUses: [] }] } as unknown as Args<'session.compact'>)
  expect(await contextText()).toBe('3')
  facts.usage = usageOf(32_000)
  await step($, 'b')
  expect(await contextText()).toBe('20')
})

test('cache rewrites are tallied by cause and shown in Last and Stats', async ($, on) => {
  mock.store(on, { config: { ...MINE, coldGuard: 'off' } })
  const clock = mock.clock(on, { now: T0 })
  const warm = usageOf(100_000)
  const rebuilt = usageOf(0, 100_000)
  const facts = { context: 100_000, usage: warm }
  guardSession(on, facts)
  on('prompt.attachment', (_$, e) => ({ text: e.text }))
  on('session.compact', (_$, e) => ({ messages: e.messages }))
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const prompt = async (id: string, usage: StepUsage) => {
    facts.usage = usage
    await submit($, id)
    await $.turn.start({ text: id, turnId: id })
    await step($, id)
  }

  await prompt('a', warm)
  await clock.advance(61 * 60_000)
  await prompt('cold', rebuilt)
  const last = await mountCost($, 'last')
  expect(await last.find({ type: 'Text', text: 'includes a cold cache rewrite of 100k tokens, $0.78' })).toBeDefined()
  expect(await last.find({ type: 'Text', text: /^The cache had gone cold, which cost \$0\.78/ })).toBeDefined()
  await last.unmount()

  await prompt('b', warm)
  await attach($, 'plan_mode')
  await prompt('switch', rebuilt)
  await attach($, 'plan_mode_exit')
  await $.session.compact({ messages: [{ role: 'user', text: 'summary', toolUses: [] }] } as unknown as Args<'session.compact'>)
  await clock.advance(61 * 60_000)
  await prompt('after-compact', rebuilt)
  await prompt('done', warm)

  const stats = await mountCost($, 'history')
  expect(await stats.find({ type: 'Text', text: /^↻ 2 cache rewrites \$1\.56$/ })).toBeDefined()
  expect(await stats.find({ type: 'Text', text: /^↻ route switch rewrite of 100k tokens, \$0\.78$/ })).toBeDefined()
  expect(await stats.find({ type: 'Text', text: /^Cache rewrites cost \$1\.56/ })).toBeDefined()
  await stats.unmount()
})

test('stored config is kept only where this version understands it', () => {
  expect(sanitizeConfig(null)).toEqual(DEFAULT_CONFIG)
  const cfg = sanitizeConfig({
    isEnabled: false,
    routes: { main: { model: 'sonnet', effort: 'low' }, plan: { model: 'gpt', effort: 'low' }, 'sub:x': { model: 'haiku', effort: 'bogus' }, nope: { model: 'opus', effort: 'low' } },
    cacheTtlMinutes: 7,
    coldGuard: 'maybe',
    isLearning: 'yes',
  })
  expect(cfg).toEqual({ ...DEFAULT_CONFIG, isEnabled: false, routes: { main: { model: 'sonnet', effort: 'low' } } })
  expect(sanitizeConfig({ routes: { main: { model: 'constructor', effort: 'low' } } }).routes).toEqual(DEFAULT_CONFIG.routes)
  expect(sanitizeConfig({ autoHandoff: true }).autoHandoff).toBe(true)
  expect(sanitizeConfig({ autoHandoff: 'yes' }).autoHandoff).toBe(false)
  expect(sanitizeConfig({}).isHandoffs).toBe(true)
  expect(sanitizeConfig({ isHandoffs: false }).isHandoffs).toBe(false)
  expect(sanitizeConfig({ isHandoffs: 'no' }).isHandoffs).toBe(true)
  expect(DEFAULT_CONFIG.autoHandoff).toBe(false)
  expect(sanitizeConfig({ showNext: false }).showNext).toBe(false)
  expect(sanitizeConfig({ showNext: 'no' }).showNext).toBe(true)
  expect(DEFAULT_CONFIG.showNext).toBe(true)
  const good = { at: 1, repo: 'r', label: 'prompt', text: 't', usd: 1, requests: 1, agents: 0 }
  expect(sanitizeHistory([good, null, { ...good, text: 3 }, 'x'])).toEqual([good])
  expect(sanitizeHistory({})).toEqual([])
})

test('route, model, effort and preset names are checked as own keys', () => {
  expect(parseSetting('main', 'constructor', 'low')).toMatch(/Unknown model/)
  expect(parseSetting('Explore', 'haiku', 'low')).toMatch(/Unknown route/)
  expect(parseSetting('sub:Explore', 'haiku', 'auto')).toMatch(/main and plan only/)
  expect(parseSetting('sub:my-agent', 'haiku', 'low')).toEqual({ model: 'haiku', effort: 'low' })
  expect(parseSetting('plan', 'opus', 'auto')).toEqual({ model: 'opus', effort: 'auto' })
  expect([presetOf('constructor'), presetOf('__proto__')]).toEqual([undefined, undefined])
  expect(presetOf('max')?.label).toBe('Max quality')
  expect(printable('a\u001b[31mb\nc')).toBe('a [31mb c')
})

test('names the panes show reach them without terminal control characters', () => {
  expect(commandLabel('/x\u001b]0;title\u0007 now')).toBe('/x')
  expect(routeForSpawn({ subagentType: 'odd\u001b[2J', fork: false })).toBe('sub:odd [2J')
  expect(labelOf('model\u001b[2J')).toBe('model [2J')
  const dirty = { at: 1, repo: 'r\u001b', label: '/a\u0007', text: 't\u001b[31m', usd: 1, requests: 1, agents: 0 }
  expect(sanitizeHistory([dirty])).toEqual([{ ...dirty, repo: 'r ', label: '/a ', text: 't [31m' }])
})

test('prompt text drops the tags Claude Code wraps commands, agent messages and reminders in', () => {
  const command = '<command-message>simplify</command-message>\n<command-name>/simplify</command-name>\n<command-args>and commit</command-args>'
  expect(typedText(command)).toBe('/simplify and commit')
  expect(typedText(command.slice(0, 50))).toBe('')
  expect(typedText('<agent-message from="a1b2"> [Subagent hand-back] The report')).toBe('agent message')
  expect(typedText('<system-reminder>be brief</system-reminder>\nfix the <div> layout')).toBe('fix the <div> layout')
  expect(typedText('go ahead')).toBe('go ahead')
})

test('a step adds to its item once, in place', () => {
  const usage = { model: opus, input_tokens: 1_000_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0 }
  const one = addStep({ usd: 0, requests: 0, items: [] }, { id: 'main', route: 'main', label: 'Main loop', effort: 'high', usage, ttlMinutes: 60 })
  const two = addStep(one, { id: 'main', route: 'main', label: 'Main loop', usage, ttlMinutes: 60 })
  expect(two.items).toHaveLength(1)
  expect(two.items[0]).toMatchObject({ requests: 2, input: 2_000_000, usd: 8, effort: 'high' })
  expect([two.usd, two.requests]).toEqual([8, 2])
  expect(two.items[0]!.isMixed).toBeUndefined()
  const three = addStep(two, { id: 'main', route: 'main', label: 'Main loop', usage: { ...usage, model: sonnet }, ttlMinutes: 60 })
  expect(three.items[0]).toMatchObject({ model: sonnet, isMixed: true })
})

test('today sums only the tail of time-ordered history', () => {
  const day = 86_400_000
  const records = [0, day, 2 * day, 2 * day + 1000].map((at, i) => ({ at: T0 - 2 * day + at, repo: 'r', label: 'prompt', text: '', usd: i + 1, requests: 1, agents: 0 }))
  expect(todayUsd(records, T0 + 1000)).toBe(7)
})

test('only a person can change routes; anyone can open a pane; stats clear empties history', async ($, on) => {
  mock.store(on, { history: [{ at: T0, repo: 'unknown', label: 'prompt', text: 'x', usd: 1, requests: 1, agents: 0 }] })
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  on('ui.open', () => ({ value: undefined }) as never)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const run = (args: string, kind: string) => $.command.run({ command: 'route', args, origin: { kind } } as unknown as Args<'command.run'>)
  expect((await run('off', 'peer')).text).toMatch(/only runs when you type it/)
  expect((await run('stats', 'peer')).text).toBe('Cost pane opened on History.')
  const mountStats = () => mountPane($, 'cost')
  const before = await mountStats()
  expect(await before.find({ type: 'Text', text: /^1 prompt$/ })).toBeDefined()
  await before.unmount()
  expect((await run('stats clear', 'composer')).text).toBe('Prompt history cleared.')
  const after = await mountStats()
  expect(await after.find({ type: 'Text', text: 'Nothing recorded yet.' })).toBeDefined()
  await after.unmount()
})

test('prompt text can be switched off, which also blanks what was kept', async ($, on) => {
  const kept = { at: T0, repo: 'unknown', label: 'prompt', text: 'secret plan', usd: 1, requests: 1, agents: 0 }
  mock.store(on, { history: [kept] })
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  expect((await route($, 'stats text off')).text).toMatch(/saved prompt text was removed/)
  for (const text of ['another secret', 'next']) {
    await submit($, text)
    await $.turn.start({ text, turnId: text })
    await step($, text)
  }
  const stats = await mountCost($, 'history')
  expect(await stats.find({ type: 'Text', text: /^3 prompts$/ })).toBeDefined()
  expect(await stats.find({ type: 'Text', text: /secret/ })).toBeUndefined()
  await stats.unmount()
})

test('an install with history but no saved config keeps routing as mine', async ($, on) => {
  mock.store(on, { history: [{ at: T0, repo: 'r', label: 'prompt', text: '', usd: 1, requests: 1, agents: 0 }] })
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  const sent: Sent[] = []
  bottomStep(on, sent)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'a')
  expect(sent.map(one => [one.model, one.effort])).toEqual([[opus, 'medium']])
})

test('Apply takes only the routing from the draft', async ($, on) => {
  mock.store(on, { config: MINE })
  guardSession(on, { context: 100_000, usage: usageOf(100_000) })
  on('session.model', () => ({ value: opus }))
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const ui = await mountPane($, 'route')
  await ui.select({ key: 'm:main', value: 'sonnet' })
  await route($, 'ttl 5')
  await ui.press({ key: 'apply' })
  expect(await ui.find({ key: 'apply' })).toBeUndefined()
  expect(await ui.find({ key: 'ttl' })).toMatchObject({ props: { value: '5' } })
  expect(await ui.find({ key: 'm:main' })).toMatchObject({ props: { value: 'sonnet' } })
  await ui.unmount()
})

const record = (text: string, at = T0) => ({ at, repo: 'unknown', label: 'prompt', text, usd: 1, requests: 1, agents: 0 })

/** A store the test can read and change, as another session sharing it would. */
function sharedStore(on: On, data: Record<string, unknown>, unreadable = new Set<string>()) {
  on('store.get', (_$, e) => {
    if (unreadable.has(e.key)) throw new Error('store busy')
    return { value: data[e.key] }
  })
  on('store.set', (_$, e) => {
    data[e.key] = e.value
    return { value: undefined }
  })
}

test('saves merge with what another session stored meanwhile', async ($, on) => {
  const data: Record<string, unknown> = { config: MINE, history: [record('mine')] }
  sharedStore(on, data)
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  data.history = [record('mine'), record('from the other session')]
  data.config = { ...MINE, cacheTtlMinutes: 5 }
  for (const text of ['this session', 'next']) {
    await submit($, text)
    await $.turn.start({ text, turnId: text })
    await step($, text)
  }
  expect((data.history as Array<{ text: string }>).map(r => r.text)).toEqual(['mine', 'from the other session', 'this session'])
  await route($, 'guard warn')
  expect(data.config).toMatchObject({ cacheTtlMinutes: 5, coldGuard: 'warn' })
  await route($, 'stats text off')
  expect((data.history as Array<{ text: string }>).every(r => r.text === '')).toBe(true)
})

test('a failed store read never saves over what is stored', async ($, on) => {
  const custom = { ...MINE, coldGuard: 'warn' }
  const data: Record<string, unknown> = { config: custom, history: [record('kept')] }
  const unreadable = new Set(['config', 'history'])
  sharedStore(on, data, unreadable)
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  on('ui.log', () => ({ value: undefined }) as never)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  for (const text of ['a', 'b']) {
    await submit($, text)
    await $.turn.start({ text, turnId: text })
    await step($, text)
  }
  await route($, 'set main haiku low')
  expect(data).toEqual({ config: custom, history: [record('kept')] })
})

test('Apply keeps an on/off change made while the draft was open', async ($, on) => {
  mock.store(on, { config: MINE })
  guardSession(on, { context: 100_000, usage: usageOf(100_000) })
  on('session.model', () => ({ value: opus }))
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const ui = await mountPane($, 'route')
  await ui.select({ key: 'm:main', value: 'sonnet' })
  await route($, 'off')
  await ui.press({ key: 'apply' })
  expect(await ui.find({ type: 'Text', text: '○ off' })).toBeDefined()
  await ui.unmount()
})

test('a /route change reports success even when the status refresh fails', async ($, on) => {
  mock.store(on, { config: MINE })
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.usage', () => {
    throw new Error('no usage')
  })
  const sent: Sent[] = []
  on('turn.step', async function* (_$, e) {
    sent.push({ model: e.model, effort: e.effort })
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: usageOf(1000) }
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'a')
  expect((await route($, 'set main sonnet low')).text).toBe('main → sonnet · low.')
  await step($, 'b')
  expect(sent.map(one => one.model)).toEqual([opus, sonnet])
})

test('agents not seen at spawn are routed from the agent list, and looked up once', async ($, on) => {
  mock.store(on, { config: { ...MINE, routes: { ...MINE.routes, 'sub:Explore': { model: 'haiku', effort: 'low' }, teammate: { model: 'opus', effort: 'high' } } } })
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  let lists = 0
  on('agent.list', () => {
    lists += 1
    return { value: [{ id: 'ex', type: 'Explore' }, { id: 'tm', type: 'general-purpose', teammateId: 't1' }, { id: 'fk', type: FORK }] } as never
  })
  const sent: Sent[] = []
  bottomStep(on, sent)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  for (const id of ['ex', 'ex', 'tm', 'fk']) await step($, 's', id)
  expect(sent.map(one => one.model)).toEqual([haiku, haiku, opus, sonnet])
  expect(lists).toBe(3)
})

test('slash commands that reach the model are guarded once learned or from a prompt-only source', async ($, on) => {
  const data: Record<string, unknown> = { config: MINE }
  sharedStore(on, data)
  const clock = mock.clock(on, { now: T0 })
  guardSession(on, { context: 200_000, usage: usageOf(200_000) })
  on('command.list', () => ({ value: [{ name: 'help', description: '', source: 'builtin' }, { name: 'mcp-prompt', description: '', source: 'mcp' }, { name: 'simplify', description: '', source: 'builtin' }] }) as never)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const command = (name: string) => $.command.run({ command: name, args: '', origin: { kind: 'composer' } } as unknown as Args<'command.run'>)

  await command('simplify')
  await $.turn.start({ text: 'simplify', turnId: 'warm' })
  await step($, 'warm')
  expect(data.modelCommands).toEqual(['simplify'])
  await command('help')
  await submit($, 'a plain prompt')
  await $.turn.start({ text: 'a plain prompt', turnId: 'plain' })
  expect(data.modelCommands).toEqual(['simplify'])

  await clock.advance(61 * 60_000)
  expect((await command('help')).text).toBe('engine')
  expect((await command('simplify')).text).toMatch(/^model-router: the prompt cache went cold .* Run \/simplify again to pay it/)
  expect((await command('simplify')).text).toBe('engine')
})

test('with context off a slash command that reaches the model is not held on a cold cache', async ($, on) => {
  sharedStore(on, { config: MINE })
  const clock = mock.clock(on, { now: T0 })
  guardSession(on, { context: 200_000, usage: usageOf(200_000) })
  on('command.list', () => ({ value: [{ name: 'simplify', description: '', source: 'builtin' }] }) as never)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const command = (name: string) => $.command.run({ command: name, args: '', origin: { kind: 'composer' } } as unknown as Args<'command.run'>)
  await command('simplify')
  await $.turn.start({ text: 'simplify', turnId: 'warm' })
  await step($, 'warm')
  await clock.advance(61 * 60_000)
  expect((await command('simplify')).text).toMatch(/^model-router: the prompt cache went cold/)
  await step($, 'again')
  await clock.advance(61 * 60_000)
  await route($, 'context off')
  expect((await command('simplify')).text).toBe('engine')
})

test('a prompt-only command is guarded on its first cold run', async ($, on) => {
  mock.store(on, { config: MINE })
  const clock = mock.clock(on, { now: T0 })
  guardSession(on, { context: 200_000, usage: usageOf(200_000) })
  on('command.list', () => ({ value: [{ name: 'mcp-prompt', description: '', source: 'mcp' }] }) as never)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'a')
  await clock.advance(61 * 60_000)
  const command = (kind: string) => $.command.run({ command: 'mcp-prompt', args: '', origin: { kind } } as unknown as Args<'command.run'>)
  expect((await command('task-notification')).text).toBe('engine')
  expect((await command('composer')).text).toMatch(/Run \/mcp-prompt again/)
})

test('a hot reload mid-prompt keeps the running prompt and its cost', async ($, on) => {
  const data: Record<string, unknown> = { config: MINE }
  sharedStore(on, data)
  mock.clock(on, { now: T0 })
  on('session.id', () => ({ value: 'session-1' }) as never)
  guardSession(on, { context: 1000, usage: usageOf(10_000) })
  const start = () => $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await start()
  await submit($, 'work')
  await $.turn.start({ text: 'work', turnId: 'p1' })
  await step($, 'p1')
  await start()
  await step($, 'p1')

  const last = await mountCost($, 'last')
  expect(await last.find({ type: 'Text', text: '2 requests · main $0.0040 · 0 subagents $0.0000' })).toBeDefined()
  await last.unmount()
  await submit($, 'next')
  await $.turn.start({ text: 'next', turnId: 'p2' })
  const [saved] = data.history as Array<{ text: string; usd: number; requests: number }>
  expect([saved!.text, saved!.usd, saved!.requests]).toEqual(['work', 0.004, 2])
})

test('a background agent that outlives its prompt is charged to that prompt', async ($, on) => {
  const data: Record<string, unknown> = { config: MINE }
  sharedStore(on, data)
  const clock = mock.clock(on, { now: T0 })
  guardSession(on, { context: 1000, usage: { ...usageOf(0), input_tokens: 1_000_000 } })
  on('agent.spawn', (_$, e) => ({ model: e.model ?? opus, agentId: 'bg' }))
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const prompt = async (text: string) => {
    await submit($, text)
    await $.turn.start({ text, turnId: text })
  }

  await prompt('start a background agent')
  await step($, 'start a background agent')
  await $.agent.spawn({ tool_use_id: 'tu', prompt: 'p', description: 'd', subagentType: 'Explore', provider: { plugin: 'engine', tier: 'core' }, parentModel: opus, background: true, fork: false } as Args<'agent.spawn'>)
  await clock.advance(60_000)
  await prompt('next')
  await step($, 'bg-1', 'bg')
  await step($, 'bg-2', 'bg')

  const [first] = data.history as Array<{ text: string; usd: number; requests: number }>
  expect([first!.text, first!.usd, first!.requests]).toEqual(['start a background agent', 12, 3])
  const last = await mountCost($, 'last')
  expect(await last.find({ type: 'Text', text: 'No requests in this prompt yet.' })).toBeDefined()
  await last.unmount()
})

test('an agent no list names is left on its model, even while a workflow spawn is pending', async ($, on) => {
  mock.store(on, { config: { ...MINE, routes: { ...MINE.routes, workflow: { model: 'haiku', effort: 'low' } } } })
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('agent.list', () => ({ value: [] }) as never)
  const sent: Sent[] = []
  bottomStep(on, sent)
  on('agent.spawn', async (_$, e) => {
    await step($, 'compaction', 'engine-fork')
    return { model: e.model ?? opus, agentId: 'wf-1' }
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await $.agent.spawn({ tool_use_id: 'tu', prompt: 'p', description: 'd', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, parentModel: opus, background: false, fork: false, workflow: { runId: 'wf_1', agentIndex: 1 } } as Args<'agent.spawn'>)
  await step($, 'w', 'wf-1')
  expect(sent.map(one => [one.agentId, one.model])).toEqual([['engine-fork', sonnet], ['wf-1', haiku]])
})

const complete = ($: Engine, turnId: string, agentId?: string) =>
  $.turn.complete({ turnId, answer: '', durationMs: 1, isAborted: false, reason: 'answer', ...(agentId ? { agentId } : {}) } as unknown as Args<'turn.complete'>)

/** The learn card the band draws, or undefined with none. */
async function shownCard($: Engine) {
  const band = await bandOf($)
  const [title, more, fact, body] = await Promise.all(['learn-card-title', 'learn-card-more', 'learn-card-fact', 'learn-card-body'].map(key => band.find({ key })))
  await band.unmount()
  return title === undefined ? undefined : { title: title.text, more: more?.text, fact: fact?.text, hasBody: body !== undefined }
}

/** A session with learn mode set as given, two prompts apart by more than the cache TTL, the second rebuilding the cache. */
async function coldPrompts($: Engine, on: On, isLearning: boolean) {
  mock.store(on, { config: { ...MINE, coldGuard: 'off', isLearning } })
  const clock = mock.clock(on, { now: T0 })
  const facts = { context: 100_000, usage: usageOf(100_000) }
  guardSession(on, facts)
  const toasts: string[] = []
  on('ui.toast', (_$, e) => {
    toasts.push(e.text)
    return { value: undefined } as never
  })
  on('ui.open', () => ({ value: undefined }) as never)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const prompt = async (id: string, usage: StepUsage) => {
    facts.usage = usage
    await submit($, id)
    await $.turn.start({ text: id, turnId: id })
    await step($, id)
    await complete($, id)
  }
  await prompt('a', usageOf(100_000))
  await clock.advance(61 * 60_000)
  return { prompt, clock, facts, toasts }
}

test('learn mode: the expiry card shows while idle, and the cold rewrite takes its place when the turn ends', async ($, on) => {
  const { prompt } = await coldPrompts($, on, true)
  expect(await shownCard($)).toEqual({
    title: '📚 Cache about to go cold',
    more: undefined,
    fact: 'The prompt cache goes cold in 5m. A send before then reads the 100k tokens for $0.02; after, it re-writes them on Opus 5.5 for $0.80. Leaving for longer? /route away',
    hasBody: true,
  })
  await prompt('cold', usageOf(0, 100_000))
  expect(await shownCard($)).toEqual({
    title: '📚 Cache went cold',
    more: '+1 more',
    fact: 'The cache had expired after 1h01m idle, so this send re-wrote 100k tokens on Opus 5.5 for $0.80; read warm they would have cost $0.02.',
    hasBody: true,
  })
})

test('learn mode off: no card, and a turn running when it is switched off shows none', async ($, on) => {
  const { prompt, clock } = await coldPrompts($, on, false)
  await prompt('cold', usageOf(0, 100_000))
  expect(await shownCard($)).toBeUndefined()
  await route($, 'learn on')
  await clock.advance(61 * 60_000)
  await submit($, 'x')
  await $.turn.start({ text: 'x', turnId: 'x' })
  await step($, 'x')
  await route($, 'learn off')
  await complete($, 'x')
  await route($, 'learn on')
  expect(await shownCard($)).toBeUndefined()
})

test('switching learn mode off takes the card down', async ($, on) => {
  const { clock } = await learningSession($, on)
  await clock.advance(55 * 60_000)
  expect(await shownCard($)).toMatchObject({ title: '📚 Cache about to go cold' })
  await route($, 'learn off')
  await route($, 'learn on')
  expect(await shownCard($)).toBeUndefined()
})

test('a muted topic gets no card; the next costliest lesson does', async ($, on) => {
  const { prompt } = await coldPrompts($, on, true)
  expect((await route($, 'learn mute nope')).text).toMatch(/^Usage: \/route learn mute\|unmute <topic>, topics: cold-rewrite, /)
  expect((await route($, 'learn mute cold-rewrite')).text).toBe('Learn mode stays quiet about "Cache went cold" now. /route learn unmute cold-rewrite brings it back.')
  await prompt('cold', usageOf(0, 100_000))
  expect(await shownCard($)).toMatchObject({ title: '📚 An expensive model did most of the work', more: undefined })
  expect((await route($, 'learn unmute pricey-model')).text).toBe('Learn mode explains "An expensive model did most of the work" again.')
})

test('a muted cold-rewrite topic drops the why from the cold-send guard', async ($, on) => {
  const { clock } = await learningSession($, on, 'refuse')
  await route($, 'learn mute cold-rewrite')
  await clock.advance(61 * 60_000)
  const held = await submit($, 'recap')
  expect(held.drop).not.toMatch(/Why:/)
})

test('a subagent turn ending does not flush the main loop lessons', async ($, on) => {
  const { facts } = await coldPrompts($, on, true)
  facts.usage = usageOf(0, 100_000)
  await submit($, 'c')
  await $.turn.start({ text: 'c', turnId: 'c' })
  await step($, 'c')
  await complete($, 's1', 'sub-1')
  expect(await shownCard($)).toBeUndefined()
  await complete($, 'c')
  expect(await shownCard($)).toMatchObject({ title: '📚 Cache went cold' })
})

test('the card explains a topic the first time and shows only the fact after', async ($, on) => {
  const { prompt, clock } = await coldPrompts($, on, true)
  await prompt('cold', usageOf(0, 100_000))
  expect(await shownCard($)).toMatchObject({ title: '📚 Cache went cold', hasBody: true })
  await clock.advance(61 * 60_000)
  await prompt('cold2', usageOf(0, 100_000))
  expect(await shownCard($)).toMatchObject({ title: '📚 Cache went cold', hasBody: false })
})

test('the next prompt you send takes the card down, and so does Got it', async ($, on) => {
  const { prompt } = await coldPrompts($, on, true)
  expect(await shownCard($)).toMatchObject({ title: '📚 Cache about to go cold' })
  await submit($, 'go on')
  expect(await shownCard($)).toBeUndefined()
  await prompt('cold', usageOf(0, 100_000))
  expect(await shownCard($)).toMatchObject({ title: '📚 Cache went cold' })
  const band = await bandOf($)
  await band.press({ key: 'learn-got' })
  await band.unmount()
  expect(await shownCard($)).toBeUndefined()
})

test('Mute topic mutes the card topic, takes the card down and says how to undo it', async ($, on) => {
  const { prompt, clock, toasts } = await coldPrompts($, on, true)
  await prompt('cold', usageOf(0, 100_000))
  const band = await bandOf($)
  await band.press({ key: 'learn-mute' })
  await band.unmount()
  expect(await shownCard($)).toBeUndefined()
  expect(toasts.at(-1)).toBe('Learn mode stays quiet about "Cache went cold" now. /route learn unmute cold-rewrite brings it back.')
  await clock.advance(61 * 60_000)
  await prompt('cold2', usageOf(0, 100_000))
  expect((await shownCard($))?.title).not.toBe('📚 Cache went cold')
})

test('the card goes away when its topic is muted by command', async ($, on) => {
  const { prompt } = await coldPrompts($, on, true)
  await prompt('cold', usageOf(0, 100_000))
  expect(await shownCard($)).toMatchObject({ title: '📚 Cache went cold' })
  await route($, 'learn mute cold-rewrite')
  expect(await shownCard($)).toBeUndefined()
})

test('/clear takes the card down', async ($, on) => {
  const { prompt } = await coldPrompts($, on, true)
  await prompt('cold', usageOf(0, 100_000))
  expect(await shownCard($)).toMatchObject({ title: '📚 Cache went cold' })
  await $.command.run({ command: 'clear', args: '', origin: { kind: 'user' } } as unknown as Args<'command.run'>)
  expect(await shownCard($)).toBeUndefined()
})

test('with the band hidden the card still shows, above what else sits over the prompt', async ($, on) => {
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => { const { Text } = $.ui.resolve(e); return <Text key="engine-band">engine</Text> })
  const { prompt } = await coldPrompts($, on, true)
  await route($, 'band off')
  await prompt('cold', usageOf(0, 100_000))
  const band = await bandOf($)
  expect(await rowKeys(band)).toEqual(['learn-card', 'engine'])
  expect(await band.find({ key: 'band-open' })).toBeUndefined()
  await band.unmount()
})

test('a session drawn only where nothing sits above the prompt gets the lesson as a toast', async ($, on) => {
  on('session.surfaces', () => ({ value: ['vscode'] }) as never)
  const { prompt, toasts } = await coldPrompts($, on, true)
  await prompt('cold', usageOf(0, 100_000))
  expect(toasts.at(-1)).toBe('Cache went cold: The cache had expired after 1h01m idle, so this send re-wrote 100k tokens on Opus 5.5 for $0.80; read warm they would have cost $0.02.')
})

test('on the desktop the lesson is a card and no toast', async ($, on) => {
  on('session.surfaces', () => ({ value: ['desktop', 'mobile'] }) as never)
  const { prompt, toasts } = await coldPrompts($, on, true)
  await prompt('cold', usageOf(0, 100_000))
  expect(toasts.filter(one => one.startsWith('Cache went cold'))).toEqual([])
  expect(await shownCard($)).toMatchObject({ title: '📚 Cache went cold' })
})

test('a slash command you run takes the card down, but /route does not', async ($, on) => {
  const { prompt } = await coldPrompts($, on, true)
  await prompt('cold', usageOf(0, 100_000))
  await submit($, '/route learn')
  expect(await shownCard($)).toMatchObject({ title: '📚 Cache went cold' })
  await submit($, '/compact')
  expect(await shownCard($)).toBeUndefined()
})

test('a prompt nobody typed, such as a task notification, leaves the card up', async ($, on) => {
  const { prompt } = await coldPrompts($, on, true)
  await prompt('cold', usageOf(0, 100_000))
  await $.prompt.submit({ text: 'task done', origin: { kind: 'task-notification' } } as Args<'prompt.submit'>)
  expect(await shownCard($)).toMatchObject({ title: '📚 Cache went cold' })
})

test('a new session without /clear, such as approving a plan with a fresh context, takes the card down', async ($, on) => {
  const id = { current: 'a' }
  on('session.id', () => ({ value: id.current }) as never)
  const { prompt } = await coldPrompts($, on, true)
  await prompt('cold', usageOf(0, 100_000))
  id.current = 'b'
  await $.prompt.submit({ text: 'implement the plan', origin: { kind: 'task-notification' } } as Args<'prompt.submit'>)
  await $.turn.start({ text: 'implement the plan', turnId: 'n' })
  expect(await shownCard($)).toBeUndefined()
})

test('a held cold send keeps the card; it was never sent', async ($, on) => {
  const { clock } = await learningSession($, on, 'refuse')
  await clock.advance(61 * 60_000)
  expect(await shownCard($)).toMatchObject({ title: '📚 Cache about to go cold' })
  const held = await submit($, 'recap')
  expect(held.drop).toBeDefined()
  expect(await shownCard($)).toMatchObject({ title: '📚 Cache about to go cold' })
})

test('a survey above the prompt wins over the card', async ($, on) => {
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => { const { Text } = $.ui.resolve(e); return <Text>survey</Text> })
  const { prompt } = await coldPrompts($, on, true)
  await prompt('cold', usageOf(0, 100_000))
  const ui = await mountBand($, 'desktop', { hasSurvey: true })
  expect(await ui.find({ key: 'learn-card' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'survey' })).toBeDefined()
  await ui.unmount()
})

test('/route learn prints learn mode and the muted topics from anywhere; on, off and mute only when typed', async ($, on) => {
  mock.store(on, { config: { ...MINE, learnMuted: ['cold-rewrite'] } })
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const run = (args: string, kind: string) => $.command.run({ command: 'route', args, origin: { kind } } as unknown as Args<'command.run'>)
  expect((await run('learn', 'peer')).text).toBe('Learn mode is off.\nMuted: cold-rewrite (/route learn unmute cold-rewrite)')
  expect((await run('learn on', 'peer')).text).toMatch(/only runs when you type it/)
  expect((await run('learn on', 'composer')).text).toMatch(/^Learn mode on/)
  await run('learn unmute cold-rewrite', 'composer')
  expect((await run('learn', 'peer')).text).toBe('Learn mode is on.\nNo topics muted.')
  expect((await run('learn off', 'composer')).text).toBe('Learn mode off.')
})

test('versionOf reads a plausible version from plugin.json, nothing else', () => {
  expect(versionOf('{ "name": "model-router", "version": "1.6.0" }')).toBe('1.6.0')
  expect(versionOf('{ "version": "2.0.0-beta.1" }')).toBe('2.0.0-beta.1')
  expect(versionOf('{ "version": "1.6.0\u001b[2J" }')).toBeUndefined()
  expect(versionOf('{ "version": 3 }')).toBeUndefined()
  expect(versionOf('{}')).toBeUndefined()
  expect(versionOf('not json')).toBeUndefined()
})

/** A session whose plugin.json says `manifest.version`, its store in `data`, toasts collected. */
function versionSession(on: On, data: Record<string, unknown>, unreadable = new Set<string>()) {
  sharedStore(on, data, unreadable)
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  const manifest = { version: '1.5.0' }
  on('fs.read', (_$, e) => ({ value: e.path.endsWith('/.claude-plugin/plugin.json') ? JSON.stringify(manifest) : '' }) as never)
  const toasts: string[] = []
  on('ui.toast', (_$, e) => {
    toasts.push(e.text)
    return { value: undefined } as never
  })
  return { manifest, toasts }
}

test('a new version says so once after it loads; a fresh install and the same version stay quiet', async ($, on) => {
  const data: Record<string, unknown> = {}
  const { manifest, toasts } = versionSession(on, data)
  const start = () => $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await start()
  expect(data.version).toBe('1.5.0')
  expect(toasts).toEqual([])
  await start()
  expect(toasts).toEqual([])
  manifest.version = '1.6.0'
  await start()
  expect(toasts).toEqual(['model-router 1.6.0 loaded (was 1.5.0)'])
  expect(data.version).toBe('1.6.0')
  await start()
  expect(toasts).toHaveLength(1)
})

test('the first version that records itself, over settings an older one saved, says it loaded', async ($, on) => {
  const data: Record<string, unknown> = { config: MINE }
  const { toasts } = versionSession(on, data)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  expect(toasts).toEqual(['model-router 1.5.0 loaded'])
  expect(data.version).toBe('1.5.0')
})

test('a failed store read never toasts or saves a version', async ($, on) => {
  const data: Record<string, unknown> = { config: MINE, version: '1.5.0' }
  const { manifest, toasts } = versionSession(on, data, new Set(['version']))
  manifest.version = '1.6.0'
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  expect(toasts).toEqual([])
  expect(data.version).toBe('1.5.0')
})

test('a Learn pane left open by an older version is closed at start', async ($, on) => {
  mock.store(on)
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  const closed: string[] = []
  on('ui.panes', () => ({ value: [{ id: 'model-router-learn', title: 'Learn', isShown: true, isFocused: false, isPlaced: true }] }) as never)
  on('ui.close', (_$, e) => {
    closed.push(e.id)
    return { value: undefined } as never
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  expect(closed).toEqual(['model-router-learn'])
})

test('a failed lessons read never saves over them', async ($, on) => {
  const kept = [{ kind: 'cold-rewrite', at: T0, repo: 'r', fact: 'kept' }]
  const data: Record<string, unknown> = { config: { ...MINE, coldGuard: 'off', isLearning: true }, lessons: kept }
  sharedStore(on, data, new Set(['lessons']))
  const clock = mock.clock(on, { now: T0 })
  const facts = { context: 100_000, usage: usageOf(100_000) }
  guardSession(on, facts)
  on('ui.toast', () => ({ value: undefined }) as never)
  on('ui.log', () => ({ value: undefined }) as never)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  for (const [id, usage] of [['a', usageOf(100_000)], ['cold', usageOf(0, 100_000)]] as const) {
    if (id === 'cold') await clock.advance(61 * 60_000)
    facts.usage = usage
    await submit($, id)
    await $.turn.start({ text: id, turnId: id })
    await step($, id)
    await complete($, id)
  }
  expect(data.lessons).toEqual(kept)
})

/** A learning session over a 200k context on the mine preset, one warm prompt in. */
async function learningSession($: Engine, on: On, coldGuard: 'refuse' | 'off' = 'off') {
  mock.store(on, { config: { ...MINE, coldGuard, isLearning: true } })
  const clock = mock.clock(on, { now: T0 })
  guardSession(on, { context: 200_000, usage: usageOf(200_000) })
  on('ui.toast', () => ({ value: undefined }) as never)
  on('prompt.attachment', (_$, e) => ({ text: e.text }))
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const prompt = async (id: string, before?: () => Promise<void>) => {
    await submit($, id)
    await $.turn.start({ text: id, turnId: id })
    await before?.()
    await step($, id)
    await complete($, id)
  }
  await prompt('a')
  return { clock, prompt }
}

test('learn mode warns while idle, before the cache goes cold', async ($, on) => {
  const { clock } = await learningSession($, on)
  await clock.advance(54 * 60_000)
  expect(await shownCard($)).toBeUndefined()
  await clock.advance(60_000)
  expect(await shownCard($)).toEqual({
    title: '📚 Cache about to go cold',
    more: undefined,
    fact: 'The prompt cache goes cold in 5m. A send before then reads the 200k tokens for $0.04; after, it re-writes them on Opus 5.5 for $1.60. Leaving for longer? /route away',
    hasBody: true,
  })
})

test('the expiry card still shows when a setting changed between the cache crossing the line and the next tick', async ($, on) => {
  mock.store(on, { config: { ...MINE, coldGuard: 'off', isLearning: true } })
  const clock = mock.clock(on, { now: T0 })
  guardSession(on, { context: 200_000, usage: usageOf(200_000) })
  on('ui.toast', () => ({ value: undefined }) as never)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await clock.advance(30_000)
  await submit($, 'a')
  await $.turn.start({ text: 'a', turnId: 'a' })
  await step($, 'a')
  await complete($, 'a')
  await clock.advance(55 * 60_000 + 10_000)
  expect(await shownCard($)).toBeUndefined()
  expect((await route($, 'next off')).text).toMatch(/^Next-step advice off/)
  expect(await shownCard($)).toBeUndefined()
  await clock.advance(20_000)
  expect(await shownCard($)).toMatchObject({ title: '📚 Cache about to go cold' })
})

test('learn mode explains why the cold-send guard held a message', async ($, on) => {
  const { clock } = await learningSession($, on, 'refuse')
  await clock.advance(61 * 60_000)
  const held = await submit($, 'recap')
  expect(held.drop).toMatch(/Send it again to pay it, or \/clear and start from a note\.\n\nWhy: Each request re-sends the whole conversation\./)
})

test('learn mode warns that leaving plan mode will rewrite the cache too', async ($, on) => {
  const { prompt } = await learningSession($, on)
  await prompt('p', () => attach($, 'plan_mode'))
  expect(await shownCard($)).toMatchObject({
    title: '📚 Plan mode switches rewrite the cache',
    fact: 'Plan mode runs on Opus 5.5 high and normal work on Opus 5.5 medium, so each switch re-writes the cache: at 200k tokens, entering cost about $1.60 and leaving will cost about $1.60. Routing both the same avoids it; so does switching while the context is small.',
  })
  await prompt('p2', () => attach($, 'plan_mode'))
  expect(await shownCard($)).toBeUndefined()
})

test('/route away prices stepping away for this session, from anywhere', async ($, on) => {
  const { clock } = await learningSession($, on)
  await clock.advance(18 * 60_000)
  const run = (kind: string) => $.command.run({ command: 'route', args: 'away', origin: { kind } } as unknown as Args<'command.run'>)
  const away = await run('peer')
  expect(away.text).toContain('200k tokens of context on Opus 5.5, cache warm for 42m more (60-minute TTL).')
})

test('learn mode is switched from the /route pane, which no longer opens a Learn pane', async ($, on) => {
  mock.store(on, { config: MINE })
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  on('session.model', () => ({ value: opus }))
  on('ui.open', () => ({ value: undefined }) as never)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const routes = await mountPane($, 'route', 'desktop')
  expect(await routes.find({ type: 'Text', text: /explains cache misses and model costs/ })).toBeDefined()
  expect(await routes.find({ key: 'learn-open' })).toBeUndefined()
  await routes.press({ key: 'learn-toggle' })
  expect(await routes.find({ type: 'Text', text: /explains cache misses and model costs/ })).toBeDefined()
  expect(await routes.find({ type: 'Text', text: / ● on/ })).toBeDefined()
  await routes.unmount()
})

const okTool = (on: On) => on('tool.call', () => ({ result: '', text: 'ok' }) as never)

test('a commit over a big context turns the band to next /clear until the next prompt, and learn mode says why', async ($, on) => {
  okTool(on)
  const { prompt } = await learningSession($, on)
  await prompt('c', async () => {
    await $.tool.call({ tool: 'Bash', command: 'git commit -m "done"', tool_use_id: 'tu1' } as never)
  })
  expect(await shownCard($)).toMatchObject({
    title: '📚 Clear after committing',
    fact: 'Work was committed. Each further request re-reads the 200k tokens of finished work ($0.04 warm): /clear and start the next task fresh, or /compact to carry a summary.',
  })
  const card = await bandOf($)
  await card.press({ key: 'learn-got' })
  await card.unmount()
  const band = await bandOf($)
  expect((await band.find({ key: 'advice' }))?.text).toBe('next /clear')
  expect(await band.find({ type: 'Text', text: /next \/clear/ })).toBeUndefined()
  expect(await buttonKeys(band)).toEqual(['advice', 'ctx', 'band-cost', 'band-open'])
  await band.unmount()
  await prompt('d')
  const after = await bandOf($)
  expect(await after.find({ key: 'advice' })).toBeUndefined()
  await after.unmount()
})

test('with context off learn mode teaches no next-step advice', async ($, on) => {
  okTool(on)
  const { prompt } = await learningSession($, on)
  await route($, 'context off')
  await prompt('c', async () => {
    await $.tool.call({ tool: 'Bash', command: 'git commit -m "done"', tool_use_id: 'tu1' } as never)
  })
  expect(await shownCard($)).toBeUndefined()
})

test('with context off the band shows no next-step advice, and it comes back with context on', async ($, on) => {
  okTool(on)
  const { prompt } = await learningSession($, on)
  await prompt('c', async () => {
    await $.tool.call({ tool: 'Bash', command: 'git commit -m "done"', tool_use_id: 'tu1' } as never)
  })
  const card = await bandOf($)
  await card.press({ key: 'learn-got' })
  await card.unmount()
  const shown = await bandOf($)
  expect(await buttonKeys(shown)).toEqual(['advice', 'ctx', 'band-cost', 'band-open'])
  await shown.unmount()
  await route($, 'context off')
  const off = await bandOf($)
  expect(await buttonKeys(off)).toEqual(['band-cost', 'band-open'])
  await off.unmount()
  await route($, 'context on')
  const back = await bandOf($)
  expect((await back.find({ key: 'advice' }))?.text).toBe('next /clear')
  await back.unmount()
})

test('MCP servers and plugins are counted per repo, and long-idle ones are listed by /route unused', async ($, on) => {
  const DAY = 86_400_000
  const old = { firstSeen: T0 - 20 * DAY, sessionsSeen: 12, calls: 0 }
  const data: Record<string, unknown> = { config: { ...MINE, coldGuard: 'off' }, toolUse: { unknown: { sessions: 12, items: { 'mcp:jira': old, 'mcp:github': old } } } }
  sharedStore(on, data)
  mock.clock(on, { now: T0 })
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  okTool(on)
  on('tool.list', () => ({ value: [{ name: 'mcp__jira__search', description: '', mcp: true }, { name: 'mcp__github__get', description: '', mcp: true }, { name: 'mcp__notion__authenticate', description: '', mcp: true }, { name: 'Bash', description: '', mcp: false }] }) as never)
  on('settings.read', () => ({ value: { enabledPlugins: { 'superpowers@official': true, 'hooks-only@x': true, 'off@x': false } } }) as never)
  on('command.list', () => ({ value: [{ name: 'superpowers:brainstorm', description: '', source: 'plugin', plugin: 'superpowers@official' }] }) as never)
  on('session.id', () => ({ value: 'session-1' }) as never)
  const unused = async () => (await $.command.run({ command: 'route', args: 'unused', origin: { kind: 'peer' } } as unknown as Args<'command.run'>)).text
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await submit($, 'go')
  await $.turn.start({ text: 'go', turnId: 'go' })
  await $.tool.call({ tool: 'mcp__github__get', tool_use_id: 'tu1' } as never)
  await $.tool.call({ tool: 'Skill', skill: 'superpowers:brainstorming', tool_use_id: 'tu2' } as never)
  expect(await unused()).not.toMatch(/github/)
  // The same session starting again, as after /login, keeps its unsaved calls and is counted once.
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'go')
  await complete($, 'go')
  const repo = (data.toolUse as Record<string, { sessions: number; items: Record<string, unknown> }>).unknown!
  expect(repo.sessions).toBe(13)
  expect(repo.items).toEqual({
    'mcp:jira': { ...old, sessionsSeen: 13 },
    'mcp:github': { ...old, sessionsSeen: 13, calls: 1, lastUsed: T0 },
    'plugin:superpowers': { firstSeen: T0, sessionsSeen: 1, calls: 1, lastUsed: T0 },
  })
  expect(await unused()).toBe('Unused in unknown (13 sessions recorded):\n  › MCP servers not used in this repo: jira. Turn each off in /mcp; it stays off for this repo only.')
})

test('the Context pane names an idle MCP server in place of its size tip', async ($, on) => {
  const old = { firstSeen: T0 - 20 * 86_400_000, sessionsSeen: 12, calls: 0 }
  mock.store(on, { toolUse: { unknown: { sessions: 12, items: { 'mcp:jira': old } } } })
  mock.clock(on, { now: T0 })
  on('tool.list', () => ({ value: [{ name: 'mcp__jira__search', description: '', mcp: true }] }) as never)
  const ran: string[] = []
  on('command.run', (_$, e) => {
    ran.push(e.command)
    return { text: '' }
  })
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      rateLimits: [],
      context: {
        tokens: 20_000,
        window: 1_000_000,
        percent: 2,
        breakdown: {
          categories: [{ name: 'Messages', tokens: 14_000, color: 'claude', isDeferred: false, kind: 'used' }],
          totalTokens: 20_000,
          maxTokens: 1_000_000,
          rawMaxTokens: 1_000_000,
          autocompactSource: 'model-default',
          percentage: 2,
          gridRows: [],
          model: 'claude-opus-5-5',
          memoryFiles: [],
          mcpTools: [{ name: 'search', serverName: 'jira', tokens: 6000 }],
          agents: [],
          isAutoCompactEnabled: false,
          apiUsage: null,
        },
      },
    } as never,
  }))
  const ui = await mountPane($, 'context')
  expect(await ui.find({ type: 'Text', text: 'jira' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^MCP server · not used in this repo over 12 sessions\. In \/mcp, pick it and choose Disable/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /MCP server jira loads/ })).toBeUndefined()
  await ui.press({ key: 'action:idle:mcp:jira' })
  expect(ran).toEqual(['mcp'])
  await ui.unmount()
})

test('the Context pane advises compacting from its own breakdown, before any request', async ($, on) => {
  mock.store(on)
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      rateLimits: [],
      context: {
        tokens: 700_000,
        window: 1_000_000,
        percent: 70,
        breakdown: {
          categories: [{ name: 'Messages', tokens: 650_000, color: 'claude', isDeferred: false, kind: 'used' }],
          totalTokens: 700_000,
          maxTokens: 1_000_000,
          rawMaxTokens: 1_000_000,
          autocompactSource: 'model-default',
          percentage: 70,
          gridRows: [],
          model: 'claude-opus-5-5',
          memoryFiles: [],
          mcpTools: [],
          agents: [],
          autoCompactThreshold: 800_000,
          isAutoCompactEnabled: true,
          apiUsage: null,
        },
      },
    } as never,
  }))
  const ui = await mountPane($, 'context')
  expect(await ui.find({ type: 'Text', text: /^100k tokens to auto-compact: \/compact now/ })).toBeDefined()
  await ui.unmount()
})

/** An auto-handoff session: 200k tokens on a 60m cache, two steps open, the writes and plugin prompts collected. */
async function handoffSession($: Engine, on: On, data: Record<string, unknown> = {}, config: Record<string, unknown> = {}, context = { tokens: 200_000, window: 1_000_000 }) {
  data.config = { ...MINE, coldGuard: 'off', autoHandoff: true, cacheTtlMinutes: 60, ...config }
  sharedStore(on, data)
  const clock = mock.clock(on, { now: T0 })
  const usage = usageOf(200_000)
  on('session.usage', () => ({ value: { startedAt: 0, context: { ...context, percent: Math.round((context.tokens / context.window) * 100) }, rateLimits: [] } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage }
  })
  okTool(on)
  mock.env(on, { HOME: '/home/me' })
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }) as never)
  on('agent.list', () => ({ value: [] }) as never)
  on('session.id', () => ({ value: 'session-1' }) as never)
  const written: string[] = []
  on('fs.write', (_$, e) => {
    written.push(e.text)
    return { value: undefined } as never
  })
  const asked: string[] = []
  on('prompt.submit', (_$, e) => {
    if (e.origin.kind === 'plugin') asked.push(e.text)
    return { text: e.text }
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await submit($, 'a')
  await $.turn.start({ text: 'a', turnId: 'a' })
  await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 'one', status: 'pending' }, { content: 'two', status: 'pending' }], tool_use_id: 't1' } as never)
  await step($, 'a')
  await complete($, 'a')
  const answer = ($: Engine, turnId: string, text: string) =>
    $.turn.complete({ turnId, answer: text, durationMs: 1, isAborted: false, reason: 'answer' } as unknown as Args<'turn.complete'>)
  return { clock, written, asked, answer }
}

const NEAR = { tokens: 900_000, window: 1_000_000 }
const reminders = (ran: unknown) => ((ran as { context?: readonly string[] }).context ?? []).filter(one => one.startsWith(NEAR_COMPACT_NUDGE))
const bash = ($: Engine, id: string, agentId?: string) => $.tool.call({ tool: 'Bash', command: 'ls', tool_use_id: id, ...(agentId === undefined ? {} : { agentId }) } as never)

test('near auto-compact, one main tool result carries a reminder to write a handoff file', async ($, on) => {
  await handoffSession($, on, {}, {}, NEAR)
  await $.turn.start({ text: 'b', turnId: 'b' })
  const first = reminders(await bash($, 'n1'))
  expect(first).toEqual([expect.stringContaining('/home/me/.claude/handoffs/unknown/')])
  expect(reminders(await bash($, 'n2'))).toEqual([])
})

test('a subagent\'s tool result gets no near-compact reminder', async ($, on) => {
  await handoffSession($, on, {}, {}, NEAR)
  await $.turn.start({ text: 'b', turnId: 'b' })
  expect(reminders(await bash($, 'n1', 'agent-1'))).toEqual([])
  expect(reminders(await bash($, 'n2'))).toHaveLength(1)
})

test('no near-compact reminder with auto-handoff off', async ($, on) => {
  await handoffSession($, on, {}, { autoHandoff: false }, NEAR)
  await $.turn.start({ text: 'b', turnId: 'b' })
  expect(reminders(await bash($, 'n1'))).toEqual([])
})

test('no near-compact reminder far from auto-compact', async ($, on) => {
  await handoffSession($, on)
  await $.turn.start({ text: 'b', turnId: 'b' })
  expect(reminders(await bash($, 'n1'))).toEqual([])
})

test('once the reminded handoff is on disk, the compaction summary is told to point at it', async ($, on) => {
  const told: (string | undefined)[] = []
  on('session.compact', (_$, e) => {
    told.push(e.instructions)
    return { messages: e.messages, tokensBefore: 900_000, tokensAfter: 40_000 }
  })
  const saved = new Set<string>()
  on('fs.exists', (_$, e) => ({ value: saved.has(e.path) }) as never)
  await handoffSession($, on, {}, {}, NEAR)
  await $.turn.start({ text: 'b', turnId: 'b' })
  const path = /(\/home\/me\/\.claude\/handoffs\/unknown\/\S+\.md)/.exec(reminders(await bash($, 'n1'))[0] ?? '')?.[1] ?? ''
  expect(path).not.toBe('')
  saved.add(path)
  await $.session.compact({ trigger: 'auto', instructions: 'keep the plan', messages: [{ role: 'user', text: 'x', toolUses: [] }] } as unknown as Args<'session.compact'>)
  expect(told).toHaveLength(1)
  expect(told[0]).toContain('keep the plan')
  expect(told[0]).toContain(path)
})

test('after a compaction the next stretch near auto-compact gets its own reminder', async ($, on) => {
  on('session.compact', (_$, e) => ({ messages: e.messages, tokensBefore: 900_000, tokensAfter: 40_000 }))
  await handoffSession($, on, {}, {}, NEAR)
  await $.turn.start({ text: 'b', turnId: 'b' })
  expect(reminders(await bash($, 'n1'))).toHaveLength(1)
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'x', toolUses: [] }] } as unknown as Args<'session.compact'>)
  expect(reminders(await bash($, 'n2'))).toEqual([])
  await step($, 'b')
  expect(reminders(await bash($, 'n3'))).toHaveLength(1)
})

test('a compaction with no handoff written is told nothing extra', async ($, on) => {
  const told: (string | undefined)[] = []
  on('session.compact', (_$, e) => {
    told.push(e.instructions)
    return { messages: e.messages, tokensBefore: 900_000, tokensAfter: 40_000 }
  })
  on('fs.exists', () => ({ value: false }) as never)
  await handoffSession($, on, {}, {}, NEAR)
  await $.turn.start({ text: 'b', turnId: 'b' })
  await bash($, 'n1')
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'x', toolUses: [] }] } as unknown as Args<'session.compact'>)
  expect(told).toEqual([undefined])
})

test('auto-handoff asks once in the cache\'s last minutes and saves the reply of its own turn', async ($, on) => {
  const { clock, written, asked, answer } = await handoffSession($, on)
  await clock.advance(56 * 60_000)
  expect(asked).toEqual([])
  await clock.advance(2 * 60_000)
  expect(asked).toEqual([HANDOFF_PROMPT])
  await clock.advance(60_000)
  expect(asked).toHaveLength(1)
  await $.turn.start({ text: HANDOFF_PROMPT, turnId: 'h' })
  await answer($, 'h', '# Handoff')
  expect(written).toEqual(['# Handoff\n'])
})

test('another plugin\'s prompt running before the auto-handoff is not saved as the handoff', async ($, on) => {
  const { clock, written, asked, answer } = await handoffSession($, on)
  await clock.advance(58 * 60_000)
  expect(asked).toEqual([HANDOFF_PROMPT])
  await $.prompt.submit({ text: 'from another plugin', origin: { kind: 'plugin', name: 'other' } } as Args<'prompt.submit'>)
  await $.turn.start({ text: 'from another plugin', turnId: 'o' })
  await answer($, 'o', 'not a handoff')
  expect(written).toEqual([])
  await $.turn.start({ text: HANDOFF_PROMPT, turnId: 'h' })
  await answer($, 'h', '# Handoff')
  expect(written).toEqual(['# Handoff\n'])
})

test('a correction typed while Claude is working counts toward the corrections advice', async ($, on) => {
  const { prompt } = await learningSession($, on)
  await submit($, 'no, use the other file')
  await $.turn.start({ text: 'no, use the other file', turnId: 'b' })
  await $.prompt.submit({ text: 'still broken', turnId: 'b', origin: { kind: 'composer' } } as Args<'prompt.submit'>)
  await step($, 'b')
  await complete($, 'b')
  const band = await bandOf($)
  expect((await band.find({ key: 'advice' }))?.text).toBe('next /clear')
  await band.unmount()
  await prompt('c')
})

test('pressing a pane that is open behind another brings it to the front', async ($, on) => {
  mock.store(on)
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  const calls: string[] = []
  const shown = { current: 'model-router-handoffs' }
  on('ui.panes', () => ({ value: ['model-router-cost', 'model-router-handoffs'].map(id => ({ id, title: id, isShown: id === shown.current, isFocused: false, isPlaced: true })) }) as never)
  on('ui.close', (_$, e) => {
    calls.push(`close ${e.id}`)
    return { value: undefined } as never
  })
  on('ui.open', (_$, e) => {
    calls.push(`open ${e.id}`)
    shown.current = e.id
    return { value: { isPlaced: true } } as never
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const ui = await $.ui.mount({ plugin: 'model-router', surface: 'desktop', component: 'SessionMode', props: { modes: [] } })
  await ui.press({ key: 'stats' })
  expect(calls).toEqual(['close model-router-cost', 'open model-router-cost'])
  await ui.press({ key: 'stats' })
  expect(calls).toEqual(['close model-router-cost', 'open model-router-cost', 'open model-router-cost'])
  await ui.unmount()
})

test('an auto-handoff and a Write into the folder are recorded with their titles; the newer supersedes the older', async ($, on) => {
  const data: Record<string, unknown> = {}
  const { clock, answer } = await handoffSession($, on, data)
  await clock.advance(58 * 60_000)
  await $.turn.start({ text: HANDOFF_PROMPT, turnId: 'h' })
  await answer($, 'h', '# Auto: review routes\n## Goal\nCheck the routing table.')
  const auto = Object.entries(data.handoffs as Record<string, { title?: string; status: string; repo: string }>)
  expect(auto).toHaveLength(1)
  expect(auto[0]![1]).toMatchObject({ title: 'Auto: review routes', gist: 'Check the routing table.', status: 'open', repo: 'unknown' })
  await submit($, 'write one by hand')
  await $.turn.start({ text: 'write one by hand', turnId: 'w' })
  await $.tool.call({ tool: 'Write', file_path: '/home/me/.claude/handoffs/unknown/manual.md', content: '# Manual handoff\n', tool_use_id: 'tw' } as never)
  const all = data.handoffs as Record<string, { title?: string; status: string }>
  expect(all['/home/me/.claude/handoffs/unknown/manual.md']).toMatchObject({ title: 'Manual handoff', gist: '', status: 'open' })
  expect(all[auto[0]![0]]!.status).toBe('superseded')
})

test('a handoff saved by another session meanwhile is kept when this one records its own', async ($, on) => {
  const data: Record<string, unknown> = {}
  await handoffSession($, on, data)
  data.handoffs = { '/home/me/.claude/handoffs/unknown/theirs.md': { repo: 'unknown', at: T0, sessionId: 'other', status: 'open' } }
  await submit($, 'write one')
  await $.turn.start({ text: 'write one', turnId: 'w' })
  await $.tool.call({ tool: 'Write', file_path: '/home/me/.claude/handoffs/unknown/mine.md', content: '# Mine\n', tool_use_id: 'tw' } as never)
  expect(Object.keys(data.handoffs as object).sort()).toEqual(['/home/me/.claude/handoffs/unknown/mine.md', '/home/me/.claude/handoffs/unknown/theirs.md'])
})

/** A session whose handoff folder lists the given files, their text the values; `listing` steers and counts what the folder does. */
async function listedSession($: Engine, on: On, files: Record<string, string>, data: Record<string, unknown> = {}) {
  data.config = { ...MINE, coldGuard: 'off' }
  sharedStore(on, data)
  const clock = mock.clock(on, { now: T0 })
  const usage = usageOf(1000)
  const listing = { current: files, mtimeMs: T0 - 60_000, isDenied: false, isMissing: false, dropsPrompts: false, lists: 0, reads: 0 }
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 1000, window: 1_000_000, percent: 20 }, rateLimits: [] } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('command.run', () => ({ text: 'engine' }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  on('prompt.submit', (_$, e) => (listing.dropsPrompts ? { drop: 'dropped below' } : { text: e.text }) as never)
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage }
  })
  mock.env(on, { HOME: '/home/me' })
  on('session.id', () => ({ value: 'session-1' }) as never)
  on('fs.list', (_$, e) => {
    if (listing.isDenied) throw Object.assign(new Error('denied'), { code: 'EACCES' })
    if (e.path === '/home/me/.claude/handoffs/unknown') {
      listing.lists++
      if (listing.isMissing) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      return { value: Object.keys(listing.current).map(name => ({ name, kind: 'file', size: 1, mtimeMs: listing.mtimeMs, isLink: false })) } as never
    }
    if (e.path === '/home/me/.claude/handoffs') return { value: [{ name: 'unknown', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }] } as never
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  })
  on('fs.exists', (_$, e) => ({ value: !(listing.isMissing && e.path === '/home/me/.claude/handoffs/unknown') }) as never)
  on('fs.read', (_$, e) => {
    listing.reads++
    return { value: listing.current[e.path.split('/').pop()!] ?? '' } as never
  })
  const filled: string[] = []
  on('prompt.fill', (_$, e) => {
    filled.push(e.text)
    return { isFilled: true } as never
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await clock.settle()
  return { listing, filled, data, clock }
}

test('the Handoffs pane lists open handoffs; Done and Not relevant fold them with a reason, Reopen brings one back', async ($, on) => {
  await listedSession($, on, { 'a.md': '# Fix the band\n', 'b.md': 'no heading' })
  const pane = await mountPane($, 'handoffs', 'desktop')
  expect(await pane.find({ type: 'Text', text: 'Fix the band' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'b.md' })).toBeDefined()
  await pane.press({ key: 'done:/home/me/.claude/handoffs/unknown/a.md' })
  await pane.press({ key: 'drop:/home/me/.claude/handoffs/unknown/b.md' })
  expect(await pane.find({ type: 'Text', text: 'Fix the band' })).toBeUndefined()
  await pane.press({ key: 'closed-toggle' })
  expect(await pane.find({ type: 'Text', text: /done$/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /not relevant$/ })).toBeDefined()
  await pane.press({ key: 'reopen:/home/me/.claude/handoffs/unknown/a.md' })
  await pane.press({ key: 'closed-toggle' })
  expect(await pane.find({ type: 'Text', text: 'Fix the band' })).toBeDefined()
  await pane.unmount()
})

test('the Handoffs pane shows what each handoff is about under its title', async ($, on) => {
  await listedSession($, on, { 'a.md': '# Fix the band\n\n## Goal\nMake the band three lines.\n' })
  const pane = await mountPane($, 'handoffs', 'desktop')
  expect(await pane.find({ type: 'Text', text: 'Make the band three lines.' })).toBeDefined()
  await pane.unmount()
})

test('a handoff recorded before gists gets one on the next listing, read once', async ($, on) => {
  const path = '/home/me/.claude/handoffs/unknown/old.md'
  const data: Record<string, unknown> = { handoffs: { [path]: { repo: 'unknown', at: T0 - 60_000, title: 'Old one', status: 'open' } } }
  const { listing, clock } = await listedSession($, on, { 'old.md': '# Old one\n\nWhat it was about.\n' }, data)
  await route($, 'handoffs')
  await clock.settle()
  expect((data.handoffs as Record<string, { gist?: string }>)[path]!.gist).toBe('What it was about.')
  const reads = listing.reads
  await route($, 'handoffs')
  await clock.settle()
  expect(listing.reads).toBe(reads)
})

test('Resume fills the prompt box with the handoff path and sends nothing', async ($, on) => {
  const { filled } = await listedSession($, on, { 'a.md': '# A\n' })
  const pane = await mountPane($, 'handoffs', 'desktop')
  await pane.press({ key: 'resume:/home/me/.claude/handoffs/unknown/a.md' })
  expect(filled).toEqual(['resume from ~/.claude/handoffs/unknown/a.md'])
  await pane.unmount()
})

test('a handoff deleted from disk is forgotten on the next listing; a failed listing forgets nothing', async ($, on) => {
  const { listing, data } = await listedSession($, on, { 'a.md': '# A\n', 'b.md': '# B\n' })
  await route($, 'handoffs')
  expect(Object.keys(data.handoffs as object)).toHaveLength(2)
  listing.current = { 'b.md': '# B\n' }
  await route($, 'handoffs')
  expect(Object.keys(data.handoffs as object)).toEqual(['/home/me/.claude/handoffs/unknown/b.md'])
  listing.isDenied = true
  await route($, 'handoffs')
  expect(Object.keys(data.handoffs as object)).toEqual(['/home/me/.claude/handoffs/unknown/b.md'])
})

test('the pane says where handoffs go when there are none', async ($, on) => {
  await listedSession($, on, {})
  const pane = await mountPane($, 'handoffs')
  expect(await pane.find({ type: 'Text', text: /^No handoffs in unknown\./ })).toBeDefined()
  await pane.unmount()
})

test('sending a prompt with an open handoff\'s path marks it resumed; a prompt the cold guard holds does not', async ($, on) => {
  const { data } = await listedSession($, on, { 'a.md': '# A\n', 'b.md': '# B\n' })
  await submit($, 'resume from ~/.claude/handoffs/unknown/a.md')
  const all = data.handoffs as Record<string, { status: string }>
  expect(all['/home/me/.claude/handoffs/unknown/a.md']!.status).toBe('resumed')
  expect(all['/home/me/.claude/handoffs/unknown/b.md']!.status).toBe('open')
})

test('a held cold send resumes nothing', async ($, on) => {
  const data: Record<string, unknown> = { config: { ...MINE, coldGuard: 'refuse' } }
  sharedStore(on, data)
  const clock = mock.clock(on, { now: T0 })
  guardSession(on, { context: 200_000, usage: usageOf(200_000) })
  mock.env(on, { HOME: '/home/me' })
  on('fs.list', (_$, e) => ({ value: e.path.endsWith('/unknown') ? [{ name: 'a.md', kind: 'file', size: 1, mtimeMs: T0, isLink: false }] : [] }) as never)
  on('fs.exists', () => ({ value: true }) as never)
  on('fs.read', () => ({ value: '# A\n' }) as never)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await clock.settle()
  await submit($, 'go')
  await $.turn.start({ text: 'go', turnId: 'go' })
  await step($, 'go')
  await complete($, 'go')
  await clock.advance(61 * 60_000)
  const held = await submit($, 'resume from ~/.claude/handoffs/unknown/a.md')
  expect(held.drop).toBeDefined()
  expect((data.handoffs as Record<string, { status: string }>)['/home/me/.claude/handoffs/unknown/a.md']!.status).toBe('open')
})

test('the band shows handoffs ●N for other sessions\' open handoffs, through prompts and after the pane is opened', async ($, on) => {
  await listedSession($, on, { 'a.md': '# A\n', 'b.md': '# B\n' })
  const band = await bandOf($)
  expect((await band.find({ key: 'band-handoffs' }))?.text).toBe('Handoffs ●2')
  expect(await buttonKeys(band)).toEqual(['band-handoffs', 'ctx', 'band-cost', 'band-open'])
  await band.unmount()
  await submit($, 'hello')
  const still = await bandOf($)
  expect((await still.find({ key: 'band-handoffs' }))?.text).toBe('Handoffs ●2')
  await still.press({ key: 'band-handoffs' })
  await still.unmount()
  const after = await bandOf($)
  expect((await after.find({ key: 'band-handoffs' }))?.text).toBe('Handoffs ●2')
  await after.unmount()
})

test('each open handoff shows its open steps, six at most, under a hint on what to do with it', async ($, on) => {
  const steps = Array.from({ length: 8 }, (_, i) => `${i + 1}. ${i === 0 ? '(you) ' : ''}step ${i + 1}`).join('\n')
  await listedSession($, on, { 'a.md': `# A\n## Open steps\n${steps}\n` })
  const pane = await mountPane($, 'handoffs', 'desktop')
  expect(await pane.find({ type: 'Text', text: /^Resume to pick one up here\./ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: '(you)' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'step 6' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'step 7' })).toBeUndefined()
  expect(await pane.find({ type: 'Text', text: '+2 more' })).toBeDefined()
  await pane.unmount()
})

test('a handoff read before steps were kept is read once more for them', async ($, on) => {
  const data: Record<string, unknown> = { handoffs: { '/home/me/.claude/handoffs/unknown/a.md': { repo: 'unknown', at: T0, title: 'A', gist: '', status: 'open' } } }
  await listedSession($, on, { 'a.md': '# A\n## Open steps\n1. first\n' }, data)
  expect((data.handoffs as Record<string, { steps?: string[] }>)['/home/me/.claude/handoffs/unknown/a.md']!.steps).toEqual(['first'])
})

test('a handoff edited on disk is read again on the next listing, its steps updated', async ($, on) => {
  const path = '/home/me/.claude/handoffs/unknown/a.md'
  const { listing, data, clock } = await listedSession($, on, { 'a.md': '# A\n## Open steps\n1. first\n2. second\n' })
  await route($, 'handoffs')
  await clock.settle()
  expect((data.handoffs as Record<string, { steps?: string[] }>)[path]!.steps).toEqual(['first', 'second'])
  listing.current = { 'a.md': '# A\n## Open steps\n1. second\n2. third\n' }
  listing.mtimeMs = T0
  await route($, 'handoffs')
  await clock.settle()
  expect((data.handoffs as Record<string, { at: number; steps?: string[] }>)[path]).toMatchObject({ at: T0 - 60_000, steps: ['second', 'third'] })
})

test('with Handoffs off, auto-handoff never asks even when its own switch is on', async ($, on) => {
  const data: Record<string, unknown> = {}
  const { clock, asked } = await handoffSession($, on, data)
  await route($, 'handoffs off')
  await clock.advance(58 * 60_000)
  expect(asked).toEqual([])
  expect((data.config as { autoHandoff: boolean }).autoHandoff).toBe(true)
})

test('/route handoffs off hides the band badge and the pane offers Turn on; on brings both back', async ($, on) => {
  await listedSession($, on, { 'a.md': '# A\n' })
  expect((await route($, 'handoffs off'))?.text).toMatch(/^Handoffs off/)
  const band = await bandOf($)
  expect(await band.find({ key: 'band-handoffs' })).toBeUndefined()
  await band.unmount()
  const pane = await mountPane($, 'handoffs', 'desktop')
  expect(await pane.find({ type: 'Text', text: /^Handoffs are off/ })).toBeDefined()
  await pane.press({ key: 'handoffs-on' })
  expect(await pane.find({ type: 'Text', text: /^Handoffs are off/ })).toBeUndefined()
  await pane.unmount()
  expect((await route($, 'handoffs on'))?.text).toMatch(/^Handoffs on/)
  expect((await route($, 'handoffs maybe'))?.text).toMatch(/^Usage: \/route handoffs on\|off/)
})

test('the Routes pane switches Handoffs, and shows Auto-handoff only while Handoffs is on', async ($, on) => {
  on('session.model', () => ({ value: opus }))
  await listedSession($, on, {})
  const pane = await mountPane($, 'route')
  expect((await pane.find({ key: 'handoffs-toggle' }))?.text).toBe('Turn off')
  expect(await pane.find({ key: 'handoff-toggle' })).toBeDefined()
  await pane.press({ key: 'handoffs-toggle' })
  expect((await pane.find({ key: 'handoffs-toggle' }))?.text).toBe('Turn on')
  expect(await pane.find({ key: 'handoff-toggle' })).toBeUndefined()
  await pane.unmount()
})

test('a stale handoff keeps Done and Not relevant, and Reopen on an old closed one brings it back to the open list', async ($, on) => {
  const old = T0 - 20 * 86_400_000
  const data: Record<string, unknown> = {
    handoffs: {
      '/home/me/.claude/handoffs/unknown/stale.md': { repo: 'unknown', at: old, title: 'Stale one', status: 'open' },
      '/home/me/.claude/handoffs/unknown/done.md': { repo: 'unknown', at: old, title: 'Old done', status: 'done' },
    },
  }
  await listedSession($, on, { 'stale.md': '# Stale one\n', 'done.md': '# Old done\n' }, data)
  const pane = await mountPane($, 'handoffs', 'desktop')
  await pane.press({ key: 'closed-toggle' })
  expect(await pane.find({ key: 'done:/home/me/.claude/handoffs/unknown/stale.md' })).toBeDefined()
  expect(await pane.find({ key: 'drop:/home/me/.claude/handoffs/unknown/stale.md' })).toBeDefined()
  expect(await pane.find({ key: 'reopen:/home/me/.claude/handoffs/unknown/stale.md' })).toBeUndefined()
  await pane.press({ key: 'reopen:/home/me/.claude/handoffs/unknown/done.md' })
  await pane.press({ key: 'closed-toggle' })
  expect(await pane.find({ type: 'Text', text: 'Old done' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'Stale one' })).toBeUndefined()
  await pane.unmount()
})

test('/route handoffs lists the folder once, and a file with no heading is read only once', async ($, on) => {
  const { listing, clock } = await listedSession($, on, { 'plain.md': 'no heading here' })
  const [lists, reads] = [listing.lists, listing.reads]
  await route($, 'handoffs')
  await clock.settle()
  expect(listing.lists - lists).toBe(1)
  await route($, 'handoffs')
  await clock.settle()
  expect(listing.reads - reads).toBe(0)
})

test('a prompt dropped further down does not resume the handoff it names', async ($, on) => {
  const { listing, data } = await listedSession($, on, { 'a.md': '# A\n' })
  listing.dropsPrompts = true
  await submit($, 'resume from ~/.claude/handoffs/unknown/a.md')
  expect((data.handoffs as Record<string, { status: string }>)['/home/me/.claude/handoffs/unknown/a.md']!.status).toBe('open')
})

test('two quick presses both stick', async ($, on) => {
  const { data, clock } = await listedSession($, on, { 'a.md': '# A\n', 'b.md': '# B\n' })
  const pane = await mountPane($, 'handoffs', 'desktop')
  await Promise.all([pane.press({ key: 'done:/home/me/.claude/handoffs/unknown/a.md' }), pane.press({ key: 'drop:/home/me/.claude/handoffs/unknown/b.md' })])
  await clock.settle()
  const all = data.handoffs as Record<string, { status: string }>
  expect([all['/home/me/.claude/handoffs/unknown/a.md']!.status, all['/home/me/.claude/handoffs/unknown/b.md']!.status]).toEqual(['done', 'dropped'])
  await pane.unmount()
})

test('a repo folder that is gone forgets its handoffs, and other repos keep theirs', async ($, on) => {
  const other = '/home/me/.claude/handoffs/other/x.md'
  const data: Record<string, unknown> = { handoffs: { [other]: { repo: 'other', at: T0, title: 'X', status: 'open' } } }
  const { listing, clock } = await listedSession($, on, { 'a.md': '# A\n' }, data)
  expect(Object.keys(data.handoffs as object).sort()).toEqual([other, '/home/me/.claude/handoffs/unknown/a.md'])
  listing.isMissing = true
  await route($, 'handoffs')
  await clock.settle()
  expect(Object.keys(data.handoffs as object)).toEqual([other])
})

test('a pane name, a Cost tab, or stats as the History tab', () => {
  expect(paneOf('context')).toEqual({ pane: 'context' })
  expect(paneOf('cost')).toEqual({ pane: 'cost' })
  expect(paneOf('last')).toEqual({ pane: 'cost', tab: 'last' })
  expect(paneOf('session')).toEqual({ pane: 'cost', tab: 'session' })
  expect(paneOf('stats')).toEqual({ pane: 'cost', tab: 'history' })
})

test('the Cost pane switches between Last prompt, Session and History; /route picks a tab, and the old pane ids show it', async ($, on) => {
  mock.store(on)
  mock.clock(on, { now: T0 })
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await submit($, 'hello')
  await $.turn.start({ text: 'hello', turnId: 'a' })
  await step($, 'a')
  expect((await route($, 'cost session')).text).toBe('Cost pane opened on Session.')
  const pane = await mountPane($, 'cost')
  expect(await pane.find({ type: 'Text', text: 'This session, by route' })).toBeDefined()
  expect(await pane.find({ key: 'scope-repo' })).toBeUndefined()
  await pane.press({ key: 'tab-history' })
  expect(await pane.find({ key: 'scope-repo' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /^1 prompt$/ })).toBeDefined()
  await pane.press({ key: 'tab-last' })
  expect(await pane.find({ type: 'Text', text: /^1 request · main/ })).toBeDefined()
  await pane.unmount()
  expect((await route($, 'last')).text).toBe('Cost pane opened on Last prompt.')
  expect((await route($, 'cost')).text).toBe('Cost pane opened.')
  expect((await route($, 'cost bogus')).text).toMatch(/^Usage: \/route /)
  const old = await $.ui.mount({ plugin: 'model-router', surface: 'terminal', component: 'Pane', requestId: 'model-router-stats', props: {} as never })
  expect(await old.find({ key: 'tab-history' })).toBeDefined()
  await old.unmount()
})

test('the Routes pane holds every setting: guard and cache lifetime apply at once, and keeping prompt text off removes it', async ($, on) => {
  const data: Record<string, unknown> = { config: MINE, history: [record('secret plan')] }
  sharedStore(on, data)
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  on('session.model', () => ({ value: opus }))
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const pane = await mountPane($, 'route')
  await pane.select({ key: 'guard', value: 'warn' })
  await pane.select({ key: 'ttl', value: '5' })
  expect(await pane.find({ key: 'guard' })).toMatchObject({ props: { value: 'warn' } })
  expect(await pane.find({ key: 'ttl' })).toMatchObject({ props: { value: '5' } })
  expect(data.config).toMatchObject({ coldGuard: 'warn', cacheTtlMinutes: 5 })
  expect((await pane.find({ key: 'text-toggle' }))?.text).toBe('Turn off')
  await pane.press({ key: 'text-toggle' })
  expect((await pane.find({ key: 'text-toggle' }))?.text).toBe('Turn on')
  expect(data.config).toMatchObject({ keepPromptText: false })
  expect((data.history as Array<{ text: string }>).map(one => one.text)).toEqual([''])
  await pane.unmount()
})

test('/route handoffs auto on|off sets auto-handoff, and the older /route handoff on|off still does', async ($, on) => {
  on('session.model', () => ({ value: opus }))
  await listedSession($, on, {})
  expect((await route($, 'handoffs auto on')).text).toMatch(/^Auto-handoff on/)
  const pane = await mountPane($, 'route')
  expect((await pane.find({ key: 'handoff-toggle' }))?.text).toBe('Turn off')
  expect((await route($, 'handoff off')).text).toBe('Auto-handoff off.')
  expect((await pane.find({ key: 'handoff-toggle' }))?.text).toBe('Turn on')
  expect((await route($, 'handoffs auto')).text).toMatch(/^Usage: \/route handoffs auto on\|off/)
  await pane.unmount()
})

test('the Context pane prices the ways to step away once a big context is cached, as /route away does', async ($, on) => {
  mock.store(on, { config: MINE })
  mock.clock(on, { now: T0 })
  const breakdown = {
    categories: [{ name: 'Messages', tokens: 190_000, color: 'claude', isDeferred: false, kind: 'used' }],
    totalTokens: 200_000,
    maxTokens: 1_000_000,
    rawMaxTokens: 1_000_000,
    autocompactSource: 'model-default',
    percentage: 20,
    gridRows: [],
    model: opus,
    memoryFiles: [],
    mcpTools: [],
    agents: [],
    autoCompactThreshold: 800_000,
    isAutoCompactEnabled: true,
    apiUsage: null,
  }
  guardSession(on, { context: 200_000, usage: usageOf(200_000), breakdown })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const before = await mountPane($, 'context')
  expect(await before.find({ type: 'Text', text: 'BEFORE A BREAK' })).toBeUndefined()
  await before.unmount()
  await step($, 'a')
  const after = await mountPane($, 'context')
  expect(await after.find({ type: 'Text', text: 'BEFORE A BREAK' })).toBeDefined()
  const [header] = ((await route($, 'away')).text ?? '').split('\n')
  expect(header).toMatch(/^200k tokens of context on .+, cache warm for 60m more/)
  expect(await after.find({ type: 'Text', text: header! })).toBeDefined()
  await after.unmount()
})

test('own skills no repo uses, and one only this repo uses, are listed with their fix and a button', async ($, on) => {
  const DAY = 86_400_000
  const seen = { firstSeen: T0 - 20 * DAY, sessionsSeen: 12, calls: 0 }
  const data: Record<string, unknown> = {
    config: { ...MINE, coldGuard: 'off' },
    toolUse: {
      app: { sessions: 12, items: { 'skill:tdd': seen, 'skill:sprint': { ...seen, calls: 3, lastUsed: T0 - DAY } } },
      web: { sessions: 12, items: { 'skill:tdd': seen, 'skill:sprint': seen } },
      cli: { sessions: 12, items: { 'skill:tdd': seen, 'skill:sprint': seen } },
    },
  }
  sharedStore(on, data)
  mock.clock(on, { now: T0 })
  const breakdown = {
    categories: [{ name: 'Messages', tokens: 14_000, color: 'claude', isDeferred: false, kind: 'used' }],
    totalTokens: 20_000,
    maxTokens: 1_000_000,
    rawMaxTokens: 1_000_000,
    autocompactSource: 'model-default',
    percentage: 2,
    gridRows: [],
    model: 'claude-opus-5-5',
    memoryFiles: [],
    mcpTools: [],
    agents: [],
    skills: { totalSkills: 2, includedSkills: 2, tokens: 120, skillFrontmatter: [{ name: 'tdd', source: 'userSettings', tokens: 53 }, { name: 'sprint', source: 'userSettings', tokens: 67 }] },
    isAutoCompactEnabled: false,
    apiUsage: null,
  }
  guardSession(on, { context: 20_000, usage: usageOf(1000), breakdown })
  mock.env(on, { HOME: '/home/me' })
  on('session.repo', () => ({ value: { root: '/home/me/app', remote: null, internal: false, name: null } as never }))
  const missing = () => {
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  }
  on('fs.list', (_$, e) =>
    e.path === '/home/me/.claude/skills'
      ? ({
          value: [
            { name: 'tdd', kind: 'dir', size: 0, mtimeMs: 0, isLink: false },
            { name: 'sprint', kind: 'other', size: 0, mtimeMs: 0, isLink: true },
            { name: '.trash', kind: 'dir', size: 0, mtimeMs: 0, isLink: false },
          ],
        } as never)
      : missing(),
  )
  on('fs.exists', (_$, e) => ({ value: e.path.endsWith('/SKILL.md') }) as never)
  on('fs.read', (_$, e) => (e.path === '/home/me/.agents/.skill-lock.json' ? ({ value: JSON.stringify({ skills: { tdd: { source: 'mattpocock/skills' } } }) } as never) : missing()))
  const filled: string[] = []
  on('prompt.fill', (_$, e) => {
    filled.push(e.text)
    return { isFilled: true } as never
  })
  await $.session.start({ cwd: '/home/me/app', surface: null, isInteractive: true })
  const unused = (await $.command.run({ command: 'route', args: 'unused', origin: { kind: 'peer' } } as unknown as Args<'command.run'>)).text
  expect(unused).toBe(
    [
      'Unused in app (12 sessions recorded):',
      '  › Skills and commands not used in any repo: tdd (from mattpocock/skills). Archive them (moving back restores; installed ones stay in ~/.agents/skills for other agents):',
      '      ! mkdir -p ~/.claude/skills-archive && mv ~/.claude/skills/tdd ~/.claude/skills-archive/',
      '  › sprint is only used in this repo. Make it a project skill here:',
      '      ! mkdir -p "/home/me/app/.claude/skills" && ln -s "$(readlink -f ~/.claude/skills/sprint)" "/home/me/app/.claude/skills"/sprint && rm ~/.claude/skills/sprint',
    ].join('\n'),
  )
  const ui = await mountPane($, 'context', 'desktop')
  expect(await ui.find({ type: 'Text', text: 'UNUSED MCP SERVERS, PLUGINS AND SKILLS' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^skill · not used in any repo for 30 days · ~53 tokens a session \(1 from mattpocock\/skills/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^skill · used only in this repo · ~67 tokens a session elsewhere/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /skills listed take/ })).toBeUndefined()
  await ui.press({ key: 'action:idle:own-skills' })
  expect(filled).toEqual(['! mkdir -p ~/.claude/skills-archive && mv ~/.claude/skills/tdd ~/.claude/skills-archive/'])
  await ui.unmount()
})

const openPanes = (on: On, ids: string[]) => {
  const closed: string[] = []
  on('ui.panes', () => ({ value: ids.map(id => ({ id, title: id, isShown: true, isFocused: false, isPlaced: true })) }) as never)
  on('ui.close', (_$, e) => {
    closed.push(e.id)
    return { value: undefined } as never
  })
  return closed
}

test('a config from before the switches loads with cost and context on, and the band as it was', async ($, on) => {
  const { isCost, isContext, ...old } = DEFAULT_CONFIG
  expect(sanitizeConfig(old)).toMatchObject({ isCost: true, isContext: true })
  mock.store(on, { bandShown: true, config: old })
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'a')
  const band = await bandOf($)
  expect(await buttonKeys(band)).toEqual(['ctx', 'band-cost', 'band-open'])
  expect(await band.find({ type: 'Text', text: /^cache .* · context \d+% · last \$.* · session \$/ })).toBeDefined()
  await band.unmount()
})

test('/route cost off switches cost, not routing, and closes its pane', async ($, on) => {
  const data: Record<string, unknown> = { bandShown: true, config: MINE }
  sharedStore(on, data)
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  on('session.model', () => ({ value: opus }))
  const closed = openPanes(on, ['model-router-cost'])
  on('ui.render', { component: 'Pane' }, ($, e) => { const { Text } = $.ui.resolve(e); return <Text key="engine-pane">engine</Text> })
  on('ui.render', { component: 'SessionMode' }, ($, e) => { const { Text } = $.ui.resolve(e); return <Text key="engine-modes">engine</Text> })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'a')
  const before = await bandOf($)
  expect(await buttonKeys(before)).toContain('band-cost')
  await before.unmount()
  expect((await route($, 'cost off')).text).toBe('Cost off: no Cost pane, footer or band money; history keeps recording (/route stats clear deletes it).')
  expect(data.config).toMatchObject({ isEnabled: true, isCost: false })
  expect(closed).toEqual(['model-router-cost'])
  const band = await bandOf($)
  expect(await buttonKeys(band)).toEqual(['ctx', 'band-open'])
  expect(await band.find({ type: 'Text', text: /last \$/ })).toBeUndefined()
  await band.unmount()
  for (const verb of ['cost', 'last', 'stats', 'cost session']) expect((await route($, verb)).text).toBe('Cost is off. /route cost on turns it on.')
  const pane = await mountPane($, 'cost')
  expect(await pane.find({ key: 'tab-last' })).toBeUndefined()
  expect(await pane.find({ type: 'Text', text: 'engine' })).toBeDefined()
  await pane.unmount()
  const footer = await $.ui.mount({ plugin: 'model-router', surface: 'desktop', component: 'SessionMode', props: { modes: [] } })
  expect(await footer.find({ key: 'stats' })).toBeUndefined()
  expect(await footer.find({ type: 'Text', text: 'engine' })).toBeDefined()
  await footer.unmount()
  const routes = await mountPane($, 'route')
  expect((await routes.find({ key: 'cost-toggle' }))?.text).toBe('Turn on')
  await routes.press({ key: 'cost-toggle' })
  expect((await routes.find({ key: 'cost-toggle' }))?.text).toBe('Turn off')
  expect(data.config).toMatchObject({ isCost: true })
  await routes.press({ key: 'cost-toggle' })
  expect(closed).toEqual(['model-router-cost', 'model-router-cost'])
  await routes.unmount()
  expect((await route($, 'cost on')).text).toBe('Cost on.')
  expect((await route($, 'cost')).text).toBe('Cost pane opened.')
  expect(data.config).toMatchObject({ isEnabled: true, isCost: true })
  const person = (args: string) => $.command.run({ command: 'route', args, origin: { kind: 'peer' } } as unknown as Args<'command.run'>)
  expect((await person('cost off')).text).toMatch(/only runs when you type it/)
  expect(data.config).toMatchObject({ isCost: true })
})

test('with context off a cold send goes through and the band shows no cache or context', async ($, on) => {
  const data: Record<string, unknown> = { bandShown: true, config: { ...DEFAULT_CONFIG, routes: { ...DEFAULT_CONFIG.routes, main: { model: 'sonnet', effort: 'medium' } } } }
  sharedStore(on, data)
  const clock = mock.clock(on, { now: T0 })
  guardSession(on, { context: 200_000, usage: usageOf(200_000) })
  const closed = openPanes(on, ['model-router-ctx'])
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'a')
  await clock.advance(61 * 60_000)
  expect((await route($, 'context off')).text).toBe('Context off: no Context pane, cold-send guard, next-step advice or band cache and context; measuring keeps running.')
  expect(data.config).toMatchObject({ isEnabled: true, isContext: false, coldGuard: 'refuse' })
  expect(closed).toEqual(['model-router-ctx'])
  expect((await submit($, 'recap')).drop).toBeUndefined()
  const band = await bandOf($)
  expect(await band.find({ type: 'Text', text: /cache/ })).toBeUndefined()
  expect(await buttonKeys(band)).toEqual(['band-cost', 'band-open'])
  await band.unmount()
  for (const verb of ['context', 'away', 'unused']) expect((await route($, verb)).text).toBe('Context is off. /route context on turns it on.')
  expect((await route($, 'guard warn')).text).toBe('Cold sends go through with their price shown.')
  expect((await route($, 'next off')).text).toMatch(/^Next-step advice off/)
  expect(data.config).toMatchObject({ coldGuard: 'warn', showNext: false })
  const routes = await mountPane($, 'route')
  await routes.press({ key: 'context-toggle' })
  expect(data.config).toMatchObject({ isContext: true })
  await routes.unmount()
  expect((await route($, 'context')).text).toBe('Context pane opened.')
  const back = await bandOf($)
  expect(await back.find({ type: 'Text', text: /^cache cold/ })).toBeDefined()
  expect(await buttonKeys(back)).toEqual(['ctx', 'band-cost', 'band-open'])
  await back.unmount()
})

test('/route features lists the five features and their state', async ($, on) => {
  mock.store(on)
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await route($, 'cost off')
  const text = (await $.command.run({ command: 'route', args: 'features', origin: { kind: 'peer' } } as unknown as Args<'command.run'>)).text!
  const lines = text.split('\n')
  expect(lines.map(one => one.split(/\s+/)[0])).toEqual(['routing', 'context', 'cost', 'handoffs', 'learn', 'Turn'])
  for (const state of ['routing  on', 'context  on', 'cost  off', 'handoffs  on', 'learn  off']) expect(text).toContain(state)
  expect(lines[0]).toBe('routing  on   models and effort per kind of work')
  expect(lines.at(-1)).toBe('Turn one on or off with /route <feature> on|off.')
  expect((await route($, 'routing off')).text).toBe('Model router disabled.')
  expect((await route($, 'routing on')).text).toBe('Model router enabled.')
})

test('every feature switches through /route <feature> on|off with its own answer, and only for a person', async ($, on) => {
  mock.store(on)
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const stateOf = async () => (await route($, 'features')).text!.split('\n').slice(0, 5).map(one => one.split(/\s+/).slice(0, 2).join(' '))
  for (const feature of ['routing', 'context', 'cost', 'handoffs', 'learn']) {
    const off = (await route($, `${feature} off`)).text!
    expect(off).not.toMatch(/^Usage/)
    expect(await stateOf()).toContain(`${feature} off`)
    expect((await route($, `${feature} on`)).text).not.toBe(off)
    expect(await stateOf()).toContain(`${feature} on`)
  }
  expect((await route($, 'handoffs off')).text).toBe('Handoffs off: no count in the band and no auto-handoff. Handoffs you save with /handoff are still listed in /route handoffs.')
  expect((await route($, 'off')).text).toBe('Model router disabled.')
  expect((await route($, 'on')).text).toBe('Model router enabled.')
  const peer = await $.command.run({ command: 'route', args: 'learn off', origin: { kind: 'peer' } } as unknown as Args<'command.run'>)
  expect(peer.text).toBe('model-router: /route learn only runs when you type it.')
  expect(await stateOf()).toContain('learn on')
  expect((await route($, 'handoffs auto on')).text).toMatch(/^Auto-handoff on/)
})

test('stats clear works with cost off', async ($, on) => {
  const data: Record<string, unknown> = { history: [record('x')] }
  sharedStore(on, data)
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await route($, 'cost off')
  expect(data.config).toMatchObject({ isEnabled: true, isCost: false })
  expect((await route($, 'stats clear')).text).toBe('Prompt history cleared.')
  expect((await route($, 'stats text off')).text).toMatch(/^Stats keeps only labels/)
  expect((await route($, 'ttl 5')).text).toBe('Cache lifetime set to 5 minutes.')
  expect((await route($, 'band off')).text).toBe('Model router band hidden.')
})


test('another plugin\'s band stays below ours while the band is shown', async ($, on) => {
  mock.store(on, { bandShown: true, config: MINE })
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => { const { Text } = $.ui.resolve(e); return <Text key="engine-band">engine</Text> })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'a')
  const band = await bandOf($)
  expect(await rowKeys(band)).toEqual(['band-route', 'band-health', 'band-actions', 'engine'])
  expect(await band.find({ type: 'Text', text: 'engine' })).toBeDefined()
  expect(await band.find({ key: 'band-open' })).toBeDefined()
  await band.unmount()
})

test('with cost and context off the band drops its empty health row', async ($, on) => {
  mock.store(on, { bandShown: true, config: MINE })
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'a')
  await route($, 'cost off')
  await route($, 'context off')
  const band = await bandOf($)
  expect(await rowKeys(band)).toEqual(['band-route', 'band-actions'])
  expect(await buttonKeys(band)).toEqual(['band-open'])
  await band.unmount()
})

test('with cost off the health row keeps cache and context only', async ($, on) => {
  mock.store(on, { bandShown: true, config: MINE })
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'a')
  await route($, 'cost off')
  const band = await bandOf($)
  expect(await band.find({ type: 'Text', text: /^cache .* · context \d+%$/ })).toBeDefined()
  expect(await band.find({ type: 'Text', text: /last \$/ })).toBeUndefined()
  expect(await buttonKeys(band)).toEqual(['ctx', 'band-open'])
  await route($, 'cost on')
  await route($, 'context off')
  const back = await bandOf($)
  expect(await back.find({ type: 'Text', text: /^last \$.* · session \$/ })).toBeDefined()
  expect(await back.find({ type: 'Text', text: /cache/ })).toBeUndefined()
  await band.unmount()
  await back.unmount()
})

test('another plugin whose band row fails leaves ours drawn', async ($, on) => {
  mock.store(on, { bandShown: true, config: MINE })
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  on('ui.render', { component: 'AbovePrompt' }, () => {
    throw new Error('below boom')
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'a')
  const band = await bandOf($)
  expect(await rowKeys(band)).toEqual(['band-route', 'band-health', 'band-actions'])
  await band.unmount()
})

test('with context or handoffs off their sub-settings stay greyed with no control; a stale Cost or Context pane is closed at start', async ($, on) => {
  mock.store(on, { config: { ...MINE, isCost: false, isContext: false, isHandoffs: false } })
  guardSession(on, { context: 1000, usage: usageOf(1000) })
  on('session.model', () => ({ value: opus }))
  const closed = openPanes(on, ['model-router-cost', 'model-router-ctx', 'model-router-handoffs'])
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  expect(closed.sort()).toEqual(['model-router-cost', 'model-router-ctx'])
  const pane = await mountPane($, 'route')
  expect(await pane.find({ key: 'guard' })).toBeUndefined()
  expect(await pane.find({ key: 'next-toggle' })).toBeUndefined()
  expect(await pane.find({ key: 'handoff-toggle' })).toBeUndefined()
  expect(await pane.findAll({ type: 'Text', text: 'needs Context' })).toHaveLength(5)
  expect(await pane.findAll({ type: 'Text', text: 'needs Handoffs' })).toHaveLength(1)
  expect(await pane.find({ type: 'Text', text: /saves a handoff before the cache goes cold or auto-compact runs/ })).toBeDefined()
  expect(await pane.find({ key: 'ttl' })).toBeDefined()
  await pane.press({ key: 'context-toggle' })
  await pane.press({ key: 'handoffs-toggle' })
  expect(await pane.find({ key: 'guard' })).toBeDefined()
  expect(await pane.find({ key: 'next-toggle' })).toBeDefined()
  expect(await pane.find({ key: 'handoff-toggle' })).toBeDefined()
  expect(await pane.findAll({ type: 'Text', text: /^needs / })).toHaveLength(1)
  expect(await pane.find({ type: 'Text', text: 'needs Cost' })).toBeDefined()
  await pane.unmount()
})

test('a keep-warm ping counts as warm only when the cache served most of the prompt', () => {
  const usage = (read: number) => ({ input_tokens: 10, cache_read_input_tokens: read, cache_creation_input_tokens: 0, output_tokens: 2 })
  expect(pingRead(usage(150_000), 200_000)).toBe('warm')
  expect(pingRead(usage(2_000), 200_000)).toBe('cold')
})

test('the keep-warm ceiling is read from the config, anything else falls back to 4 h', () => {
  expect(sanitizeConfig({ ...DEFAULT_CONFIG, warmHours: 6 }).warmHours).toBe(6)
  expect(sanitizeConfig({ ...DEFAULT_CONFIG, warmHours: 9 }).warmHours).toBe(4)
  const { warmHours: _dropped, ...old } = DEFAULT_CONFIG
  expect(sanitizeConfig(old).warmHours).toBe(4)
})

test('autoWarm is read from the config, anything else falls back to off', () => {
  expect(DEFAULT_CONFIG.autoWarm).toBe(false)
  expect(sanitizeConfig({ ...DEFAULT_CONFIG, autoWarm: true }).autoWarm).toBe(true)
  expect(sanitizeConfig({ ...DEFAULT_CONFIG, autoWarm: 'yes' }).autoWarm).toBe(false)
})

type ForkReply = { isAnswered: true; text: string; usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number } } | { isAnswered: false; reason: string; status?: number }
const forkRead = (read: number): ForkReply => ({ isAnswered: true, text: 'OK', usage: { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: read, cache_creation_input_tokens: 0 } })

const WARM_BREAKDOWN = {
  categories: [{ name: 'Messages', tokens: 190_000, color: 'claude', isDeferred: false, kind: 'used' }],
  totalTokens: 200_000,
  maxTokens: 1_000_000,
  rawMaxTokens: 1_000_000,
  autocompactSource: 'model-default',
  percentage: 20,
  gridRows: [],
  model: opus,
  memoryFiles: [],
  mcpTools: [],
  agents: [],
  autoCompactThreshold: 800_000,
  isAutoCompactEnabled: true,
  apiUsage: null,
}

/** A 200k session on the 60-minute cache, one main request at T0; forks answer from `replies` in turn, then read the whole cache. */
async function warmSession($: Engine, on: On, replies: ForkReply[] = [], config: Record<string, unknown> = {}, onFork?: () => Promise<void>, tokens = 200_000) {
  const store: Record<string, unknown> = { config: { ...MINE, coldGuard: 'refuse', cacheTtlMinutes: 60, ...config } }
  sharedStore(on, store)
  const clock = mock.clock(on, { now: T0 })
  guardSession(on, { context: tokens, usage: usageOf(tokens), breakdown: { ...WARM_BREAKDOWN, totalTokens: tokens } })
  const toasts: string[] = []
  on('ui.toast', (_$, e) => {
    toasts.push(e.text)
    return { value: undefined } as never
  })
  const forks: string[] = []
  on('model.fork', async (_$, e) => {
    forks.push(e.prompt)
    await onFork?.()
    return { value: replies.shift() ?? forkRead(200_000) } as never
  })
  const logs: string[] = []
  on('ui.log', (_$, e) => {
    logs.push(e.text)
    return { value: undefined } as never
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await submit($, 'a')
  await step($, 'a')
  const isRunning = async () => (await route($, 'warm stop')).text !== "Keep warm isn't running."
  return { clock, forks, logs, isRunning, toasts, store }
}

test('/route warm keeps the cache warm with a fork before each expiry until the ceiling', async ($, on) => {
  const { clock, forks, logs } = await warmSession($, on)
  expect((await route($, 'warm 2h')).text).toBe('Keeping the cache warm for up to 2 h; it stops when you send anything.')
  await clock.advance(53 * 60_000)
  expect(forks).toEqual([])
  await clock.advance(60_000)
  expect(forks).toEqual(['Reply with OK.'])
  await clock.advance(54 * 60_000)
  expect(forks).toHaveLength(2)
  await clock.advance(20 * 60_000)
  expect(logs.some(one => one.startsWith('model-router: keep-warm stopped'))).toBe(true)
  await clock.advance(60 * 60_000)
  expect(forks).toHaveLength(2)
})

test('sending a prompt ends a keep-warm run and the prompt is not held', async ($, on) => {
  const { clock, forks, isRunning } = await warmSession($, on)
  await route($, 'warm')
  await clock.advance(54 * 60_000)
  expect(forks).toHaveLength(1)
  await clock.advance(30 * 60_000)
  expect((await submit($, 'back')).drop).toBeUndefined()
  expect(await isRunning()).toBe(false)
  await clock.advance(30 * 60_000)
  expect(forks).toHaveLength(1)
})

test('keep-warm is not offered on the 5-minute cache and not on a cold one', async ($, on) => {
  const { clock, forks } = await warmSession($, on)
  await route($, 'ttl 5')
  expect((await route($, 'warm')).text).toBe('Keep warm needs the 60-minute cache: /route ttl 60.')
  await route($, 'ttl 60')
  await clock.advance(61 * 60_000)
  expect((await route($, 'warm')).text).toBe("Keep warm can't help: the cache is already cold.")
  expect(forks).toEqual([])
})

test('a failed ping is retried, a ping that read nothing from the cache ends the run', async ($, on) => {
  const { clock, forks, isRunning } = await warmSession($, on, [{ isAnswered: false, reason: 'api-error', status: 529 }, forkRead(200_000), forkRead(0)])
  await route($, 'warm')
  await clock.advance(54 * 60_000)
  expect(forks).toHaveLength(1)
  await clock.advance(60_000)
  expect(forks).toHaveLength(2)
  await clock.advance(54 * 60_000)
  expect(forks).toHaveLength(3)
  expect(await isRunning()).toBe(false)
})

test('while keep-warm runs the cache-expiring lesson stays quiet', async ($, on) => {
  const { clock, forks } = await warmSession($, on, Array(10).fill({ isAnswered: false, reason: 'api-error', status: 529 }), { isLearning: true, coldGuard: 'off' })
  await route($, 'warm')
  await clock.advance(56 * 60_000)
  expect(forks.length).toBeGreaterThan(0)
  expect(await shownCard($)).toBeUndefined()
})

test('auto-handoff stays quiet while keep-warm runs', async ($, on) => {
  on('model.fork', () => ({ value: { isAnswered: false, reason: 'api-error', status: 529 } }) as never)
  const { clock, asked } = await handoffSession($, on)
  await route($, 'warm')
  await clock.advance(58 * 60_000)
  expect(asked).toEqual([])
})

test('Context off ends a keep-warm run, and only a person can start or stop one', async ($, on) => {
  const { isRunning } = await warmSession($, on)
  const peer = (args: string) => $.command.run({ command: 'route', args, origin: { kind: 'peer' } } as unknown as Args<'command.run'>)
  expect((await peer('warm')).text).toBe('model-router: /route warm only runs when you type it.')
  await route($, 'warm')
  expect((await peer('warm stop')).text).toBe('model-router: /route warm only runs when you type it.')
  await route($, 'context off')
  expect(await isRunning()).toBe(false)
})

test('a keep-warm run survives a hot reload', async ($, on) => {
  const { clock, forks } = await warmSession($, on)
  await route($, 'warm')
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await clock.advance(54 * 60_000)
  expect(forks).toHaveLength(1)
})

test('the fork\'s own main-loop step passes through unrouted', async ($, on) => {
  mock.store(on, { config: { ...MINE, coldGuard: 'off', cacheTtlMinutes: 60 } })
  const clock = mock.clock(on, { now: T0 })
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 200_000, window: 1_000_000, percent: 20 }, rateLimits: [] } }) as never)
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('ui.toast', () => ({ value: undefined }) as never)
  const seen: string[] = []
  on('turn.step', async function* (_$, e) {
    seen.push(e.model)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: usageOf(200_000) }
  })
  on('model.fork', async () => {
    await step($, 'fork')
    return { value: forkRead(200_000) } as never
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'a')
  expect(seen).toEqual([MODELS.opus.id])
  await route($, 'warm')
  await clock.advance(54 * 60_000)
  expect(seen).toEqual([MODELS.opus.id, sonnet])
})

test('the band shows a keep-warm run with its spend, even with Cost off, and Stop ends it', async ($, on) => {
  const { clock, isRunning } = await warmSession($, on)
  await route($, 'warm')
  await clock.advance(54 * 60_000)
  await route($, 'cost off')
  let band = await mountBand($, 'desktop')
  expect(await band.find({ type: 'Text', text: /^warm ● 3h \d+m left · \$0\.\d+/ })).toBeDefined()
  await band.press({ key: 'warm-stop' })
  await band.unmount()
  expect(await isRunning()).toBe(false)
  band = await mountBand($, 'desktop')
  expect(await band.find({ type: 'Text', text: /^warm ●/ })).toBeUndefined()
  expect(await band.find({ key: 'warm-stop' })).toBeUndefined()
  await band.unmount()
})

test('the Away section starts and stops keep-warm, and offers it only on the 60-minute cache', async ($, on) => {
  const { isRunning } = await warmSession($, on)
  let pane = await mountPane($, 'context')
  expect(await pane.find({ key: 'warm-stop-pane' })).toBeUndefined()
  await pane.press({ key: 'warm-start' })
  await pane.unmount()
  pane = await mountPane($, 'context')
  expect(await pane.find({ key: 'warm-start' })).toBeUndefined()
  await pane.press({ key: 'warm-stop-pane' })
  await pane.unmount()
  expect(await isRunning()).toBe(false)
  await route($, 'ttl 5')
  pane = await mountPane($, 'context')
  expect(await pane.find({ key: 'warm-start' })).toBeUndefined()
  expect(await pane.find({ type: 'Text', text: /needs the 60-min cache/ })).toBeDefined()
  await pane.unmount()
})

test('the Routes pane sets the keep-warm ceiling, greyed with Context off', async ($, on) => {
  await warmSession($, on)
  const pane = await mountPane($, 'route')
  await pane.select({ key: 'warm-hours', value: '2' })
  expect((await route($, 'warm')).text).toBe('Keeping the cache warm for up to 2 h; it stops when you send anything.')
  await route($, 'warm stop')
  await pane.press({ key: 'context-toggle' })
  expect(await pane.findAll({ type: 'Text', text: 'needs Context' })).toHaveLength(5)
  await pane.unmount()
})

test('a keep-warm run stops when the cache lifetime is set to 5 minutes', async ($, on) => {
  const { clock, forks, logs, isRunning } = await warmSession($, on)
  await route($, 'warm')
  await route($, 'ttl 5')
  await clock.advance(10 * 60_000)
  expect(forks).toEqual([])
  expect(await isRunning()).toBe(false)
  expect(logs.some(one => one.startsWith('model-router: keep-warm stopped'))).toBe(true)
})

test('with the band hidden a keep-warm run still shows above the prompt, with its Stop', async ($, on) => {
  const { isRunning } = await warmSession($, on)
  await route($, 'band off')
  await route($, 'warm')
  const band = await mountBand($, 'desktop')
  expect(await band.find({ type: 'Text', text: /^warm ●/ })).toBeDefined()
  expect(await band.find({ key: 'band-open' })).toBeUndefined()
  await band.press({ key: 'warm-stop' })
  await band.unmount()
  expect(await isRunning()).toBe(false)
})

test('the fork\'s step under an agent no list names is not counted', async ($, on) => {
  on('agent.list', () => ({ value: [] }) as never)
  const { clock } = await warmSession($, on, [], {}, async () => {
    await step($, 'fork', 'fork-agent')
  })
  await route($, 'warm')
  await clock.advance(54 * 60_000)
  const cost = await mountCost($, 'session')
  expect(await cost.find({ type: 'Text', text: /Engine \(forks/ })).toBeUndefined()
  expect(await cost.find({ type: 'Text', text: 'Keep warm (cache pings while away)' })).toBeDefined()
  expect(await cost.find({ type: 'Text', text: /keep-warm/ })).toBeUndefined()
  await cost.unmount()
})

test('a person\'s own turn while a ping is out is still routed', async ($, on) => {
  mock.store(on, { config: { ...MINE, coldGuard: 'off', cacheTtlMinutes: 60 } })
  const clock = mock.clock(on, { now: T0 })
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 200_000, window: 1_000_000, percent: 20 }, rateLimits: [] } }) as never)
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('ui.toast', () => ({ value: undefined }) as never)
  const seen: string[] = []
  on('turn.step', async function* (_$, e) {
    seen.push(`${e.turnId}:${e.model}`)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: usageOf(200_000) }
  })
  on('model.fork', async () => {
    await $.turn.start({ text: 'back', turnId: 'p' })
    await step($, 'p')
    return { value: forkRead(200_000) } as never
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'a')
  await route($, 'warm')
  await clock.advance(54 * 60_000)
  expect(seen).toContain(`p:${MODELS.opus.id}`)
})

test('a fork that never answers is given up on, and the run still ends at its ceiling', async ($, on) => {
  const { clock, forks, isRunning } = await warmSession($, on, [], {}, () => new Promise<void>(() => undefined))
  await route($, 'warm 1h')
  await clock.advance(54 * 60_000)
  expect(forks).toHaveLength(1)
  await clock.advance(10 * 60_000)
  expect(await isRunning()).toBe(false)
})

test('the Routes pane turns keep-warm on and off next to its ceiling, and says why when it can\'t', async ($, on) => {
  const { isRunning } = await warmSession($, on)
  let pane = await mountPane($, 'route')
  await pane.press({ key: 'warm-toggle' })
  await pane.unmount()
  pane = await mountPane($, 'route')
  expect(await pane.find({ type: 'Text', text: / ● on · 4h 0m left/ })).toBeDefined()
  await pane.press({ key: 'warm-toggle' })
  await pane.unmount()
  expect(await isRunning()).toBe(false)
  await route($, 'ttl 5')
  pane = await mountPane($, 'route')
  await pane.press({ key: 'warm-toggle' })
  await pane.unmount()
  expect(await isRunning()).toBe(false)
})

test('/route levels sets, shows and resets the band colours, and refuses a pair in the wrong order', async ($, on) => {
  mock.store(on)
  guardSession(on, { context: 40_000, usage: usageOf(40_000) })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  expect((await route($, 'levels context 50 75')).text).toMatch(/context amber from 50%, red from 75%/)
  expect((await route($, 'levels cache 90 60')).text).toMatch(/cache amber below 90%, red below 60%/)
  expect((await route($, 'levels context 75 50')).text).toMatch(/^context needs whole percents from 1 to 100, amber below red/)
  expect((await route($, 'levels cache 50 90')).text).toMatch(/^cache needs whole percents from 1 to 100, amber above red/)
  expect((await route($, 'levels limits 60')).text).toMatch(/^Usage: \/route levels/)
  expect((await route($, 'levels')).text).toMatch(/context amber from 50%, red from 75% · limits amber from 70%, red from 90%/)
  expect((await route($, 'levels reset')).text).toMatch(/cache amber below 80%, red below 50% · context amber from 60%, red from 85%/)
})

test('the Routes pane sets band colours, offers only values that keep amber before red, and greys them with their feature off', async ($, on) => {
  mock.store(on)
  guardSession(on, { context: 40_000, usage: usageOf(40_000) })
  on('session.model', () => ({ value: opus }))
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const pane = await mountPane($, 'route')
  expect(await pane.find({ type: 'Text', text: 'amber from 60%, red from 85%, toward auto-compact' })).toBeDefined()
  await pane.select({ key: 'level-context-warn', value: '50' })
  await pane.select({ key: 'level-cache-bad', value: '40' })
  expect((await route($, 'levels')).text).toMatch(/cache amber below 80%, red below 40% · context amber from 50%, red from 85%/)
  const offered = (kind: LevelKind, band: LevelBand, side: keyof LevelBand) => levelOptions(kind, band, side).map(one => one.value)
  expect(offered('context', { warn: 50, bad: 85 }, 'warn')).toContain('80')
  expect(offered('context', { warn: 50, bad: 85 }, 'warn')).not.toContain('85')
  expect(offered('cache', { warn: 80, bad: 40 }, 'bad')).not.toContain('80')
  expect(offered('cache', { warn: 80, bad: 43 }, 'bad')).toContain('43')
  await route($, 'cost off')
  expect(await pane.find({ key: 'level-limits-warn' })).toBeUndefined()
  await pane.unmount()
})

test('the band names the app model the route overrides, and says nothing when the route inherits it', async ($, on) => {
  mock.store(on, { bandShown: true, config: MINE })
  guardSession(on, { context: 40_000, usage: usageOf(40_000) })
  on('ui.status', () => ({ value: undefined }))
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await step($, 'a')
  let band = await mountBand($, 'desktop')
  expect((await band.find({ type: 'Text', text: '(app: Sonnet)' }))?.props.color).toBe('warning')
  expect(await band.find({ type: 'Text', text: /^▸ main · Opus 5\.5 med/ })).toBeDefined()
  await band.unmount()
  await route($, 'set main inherit')
  await step($, 'b')
  band = await mountBand($, 'desktop')
  expect(await band.find({ type: 'Text', text: /^\(app:/ })).toBeUndefined()
  expect(await band.find({ type: 'Text', text: /^▸ main · Sonnet 5\.5/ })).toBeDefined()
  await band.unmount()
})

test('/route warm auto on|off sets auto keep warm and says when it cannot act', async ($, on) => {
  await warmSession($, on, [], { warmHours: 2 })
  expect((await route($, 'warm auto on')).text).toBe('Auto keep warm on: an idle session starts keeping its cache warm 6 min before it expires, for up to 2 h after your last message.')
  expect((await route($, 'warm auto off')).text).toBe('Auto keep warm off: start it with /route warm before a break.')
  await route($, 'ttl 5')
  expect((await route($, 'warm auto on')).text).toBe('Auto keep warm on, but it needs the 60-minute cache: /route ttl 60.')
  expect((await route($, 'warm auto')).text).toBe('Usage: /route warm [1-6h] (keep the cache warm while you are away), /route warm stop, or /route warm auto on|off (start it by itself when a session sits idle)')
})

test('the Routes pane Auto button turns auto keep warm on and off', async ($, on) => {
  await warmSession($, on)
  let pane = await mountPane($, 'route')
  expect((await pane.find({ key: 'warm-auto' }))?.props.label).toBe('Auto: off')
  await pane.press({ key: 'warm-auto' })
  await pane.unmount()
  pane = await mountPane($, 'route')
  expect((await pane.find({ key: 'warm-auto' }))?.props.label).toBe('Auto: on')
  await pane.press({ key: 'warm-auto' })
  await pane.unmount()
  pane = await mountPane($, 'route')
  expect((await pane.find({ key: 'warm-auto' }))?.props.label).toBe('Auto: off')
  await pane.unmount()
})

test('auto keep warm starts by itself in the last 6 minutes and logs it', async ($, on) => {
  const { clock, forks, logs } = await warmSession($, on, [], { autoWarm: true, warmHours: 2 })
  await clock.advance(53 * 60_000)
  expect(forks).toEqual([])
  await clock.advance(60_000)
  expect(forks).toEqual(['Reply with OK.'])
  expect(logs).toContain('model-router: keep-warm started on its own; it stops 2 h after your last message.')
})

test('auto keep warm turned on in another session reaches a session already running', async ($, on) => {
  const { clock, forks, store } = await warmSession($, on, [], { autoWarm: false, warmHours: 2 })
  await clock.advance(30 * 60_000)
  store.config = { ...MINE, coldGuard: 'refuse', cacheTtlMinutes: 60, autoWarm: true, warmHours: 2 }
  await clock.advance(24 * 60_000)
  expect(forks).toEqual(['Reply with OK.'])
})

test('an auto run stops at the limit counted from the last request and does not start again', async ($, on) => {
  const { clock, forks, logs } = await warmSession($, on, [], { autoWarm: true, warmHours: 1 })
  await clock.advance(54 * 60_000)
  expect(forks).toHaveLength(1)
  await clock.advance(7 * 60_000)
  expect(logs.some(one => one.startsWith('model-router: keep-warm stopped: it reached its limit'))).toBe(true)
  await clock.advance(60 * 60_000)
  expect(forks).toHaveLength(1)
})

test('Stop warm keeps auto keep warm off until the next send, which re-arms it', async ($, on) => {
  const { clock, forks } = await warmSession($, on, [], { autoWarm: true, warmHours: 4 })
  await clock.advance(54 * 60_000)
  await route($, 'warm stop')
  await clock.advance(55 * 60_000)
  expect(forks).toHaveLength(1)
  await submit($, 'back')
  await step($, 'b')
  await clock.advance(54 * 60_000)
  expect(forks).toHaveLength(2)
})

test('auto keep warm leaves the 5-minute cache alone', async ($, on) => {
  const { clock, forks, logs } = await warmSession($, on, [], { autoWarm: true, cacheTtlMinutes: 5 })
  await clock.advance(10 * 60_000)
  expect(forks).toEqual([])
  expect(logs.filter(one => one.includes('keep-warm'))).toEqual([])
})

test('auto keep warm leaves small sessions alone', async ($, on) => {
  const { clock, forks } = await warmSession($, on, [], { autoWarm: true }, undefined, 40_000)
  await clock.advance(55 * 60_000)
  expect(forks).toEqual([])
})

test('auto keep warm waits while a turn is running', async ($, on) => {
  const { clock, forks, logs } = await warmSession($, on, [], { autoWarm: true })
  await $.turn.start({ text: 'long', turnId: 'long' })
  await clock.advance(55 * 60_000)
  expect(forks).toEqual([])
  expect(logs.filter(one => one.includes('keep-warm'))).toEqual([])
})

test('auto-handoff fires after an auto run reaches its limit', async ($, on) => {
  on('model.fork', () => ({ value: forkRead(200_000) }) as never)
  const { clock, asked } = await handoffSession($, on, {}, { autoWarm: true, warmHours: 1 })
  await clock.advance(59 * 60_000)
  expect(asked).toEqual([])
  await clock.advance(53 * 60_000)
  expect(asked).toEqual([expect.stringContaining(HANDOFF_PROMPT)])
})

test('a command that never reaches the model does not bring back a stopped auto run', async ($, on) => {
  const { clock, forks } = await warmSession($, on, [], { autoWarm: true, warmHours: 4 })
  await clock.advance(54 * 60_000)
  await route($, 'warm stop')
  await $.command.run({ command: 'help', args: '', origin: { kind: 'composer' } } as unknown as Args<'command.run'>).catch(() => undefined)
  await clock.advance(55 * 60_000)
  expect(forks).toHaveLength(1)
})

test('the Routes pane Auto button says why it cannot act on the 5-minute cache', async ($, on) => {
  const { toasts } = await warmSession($, on)
  await route($, 'ttl 5')
  const pane = await mountPane($, 'route')
  await pane.press({ key: 'warm-auto' })
  await pane.unmount()
  expect(toasts.at(-1)).toBe('Auto keep warm on, but it needs the 60-minute cache: /route ttl 60.')
})

test('a command of yours that reaches the model re-arms auto keep warm', async ($, on) => {
  const { clock, forks } = await warmSession($, on, [], { autoWarm: true, warmHours: 4 })
  await clock.advance(54 * 60_000)
  await route($, 'warm stop')
  await $.command.run({ command: 'review', args: '', origin: { kind: 'composer' } } as unknown as Args<'command.run'>)
  await $.turn.start({ text: '/review', turnId: 'b' })
  await step($, 'b')
  await complete($, 'b')
  await clock.advance(54 * 60_000)
  expect(forks).toHaveLength(2)
})
