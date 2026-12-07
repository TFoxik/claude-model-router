import type { Timer } from 'claude-code'
import type { Carried, Effort } from '../../types'
import { NO_STEPS } from './signals'
import type { Boundary, Steps } from './signals'

type Session = {
  repo: string
  home?: string
  // The repo's root, for commands a tip puts in the prompt.
  root?: string
  // MCP servers and plugins used since the last save, whether this session has been counted yet, and the running prompt.
  kept: Carried
  isTurnRunning: boolean
  /** A keep-warm fork is in flight: its own main-loop request, if the engine raises one, is not routed or counted. */
  isPinging: boolean
  isAfterCompact: boolean
  lastMain?: { route: string; model: string; effort?: Effort; at: number }
  // Each agent's route, label and the prompt that started it (its `current.at`), when spawned in view.
  agents: Map<string, { route: string; label?: string; promptAt?: number }>
  // The label of the prompt the next turn.start opens; undefined while a prompt's turns run.
  pendingPrompt?: string
  // Work wrapped up (a commit, a PR) since the person last prompted.
  boundary?: Boundary
  // Todos and tasks open, a plan on disk with no other edit since, correcting prompts in a row, and read/search tokens since the last fresh context.
  steps: Steps
  // File edits since the last git commit, by any agent; outlives a compaction like the steps.
  editsSinceCommit: number
  planPath?: string
  corrections: number
  explored: number
  isExploreTaught: boolean
  hasHandoffSkill: boolean
  // An auto-handoff saved since the person last prompted.
  handoffPath?: string
  // The context's size after a compaction, until the next main-loop request measures it.
  compactedTokens?: number
  compactAt?: number
  compactCheckedAt?: number
  messagesShare?: number
  // The window the context is held to, which a setting can make smaller than the model's own; `modelWindow` is the model's, to notice a switch.
  window?: number
  modelWindow?: number
  tick?: Timer
}

/** Per-load memory shared by the core and the features: a hot reload starts it over, which only costs one unguarded turn. Core and register.tsx write it; a feature writes only the fields it owns (`handoffPath`, `isAfterCompact`). */
export const session: Session = {
  repo: 'unknown',
  kept: { used: {}, isUncounted: true },
  isTurnRunning: false,
  isPinging: false,
  isAfterCompact: false,
  agents: new Map(),
  pendingPrompt: 'prompt',
  steps: NO_STEPS,
  editsSinceCommit: 0,
  corrections: 0,
  explored: 0,
  isExploreTaught: false,
  hasHandoffSkill: false,
}
