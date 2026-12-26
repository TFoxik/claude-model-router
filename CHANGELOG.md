# Release notes

## Unreleased

### ✨ What's new

- **Auto-handoff before auto-compact, too.** With auto-handoff on, once the context is 85% of the way to auto-compact with work open, the next tool result of the main conversation reminds Claude to write a handoff to `~/.claude/handoffs/<repo>/` when the step in progress is done, and to carry on. If that file exists when the compaction runs, the summary is told to name it and to read it before the next step. This works mid-turn, so long unattended runs that compact without ever going idle get a handoff too. One reminder per stretch between compactions; subagents get none.

## 1.11.2 — 2026-12-07

Maintenance release: the band's context figure matches your context setting.

### 🐛 Bug fixes

- **The band's context percent counted against the model's full window** (1M on Opus) instead of the smaller context size you set, so it showed 40% while the Context pane showed 80%. It now uses the same window as the Context pane.
- **Turning on auto keep warm in one session didn't reach sessions already open.** They now pick up settings saved elsewhere within a minute.

## 1.11.1 — 2026-11-27

Maintenance release: a fix for a hook that could hang.

### 🐛 Bug fixes

- **A command with a long run of dashed flags could freeze the hook** that spots commits. It now finishes at once.

## 1.11.0 — 2026-11-20

Keep warm can now start by itself, so you don't have to remember it before a break.

### ✨ What's new

- **Keep warm by itself.** Turn on **Auto** in Routes › Keep warm, or `/route warm auto on`: an idle session starts keeping its cache warm 6 minutes before it expires, for up to the hours set after your last message. A break gets one run; your next message re-arms it. Auto-handoff still saves a handoff once the run ends. [Docs](https://tfoxik.github.io/claude-model-router/#routes)

### 🐛 Bug fixes

- **Another plugin's row could sit above the band** on Claude Code 2.1.329, which gives each plugin its own row above the prompt. The router's band is on top again.

### ⬆️ Upgrade notes

- Auto is off by default, and it applies to every session once on. Sessions under 50k tokens of context are left alone, since rebuilding their cache costs less than keeping it warm.

## 1.10.0 — 2026-11-14

Know when the router overrides the model you picked, and choose where the band's colours change.

### ✨ What's new

- **The band says when a route overrides the app's model.** When a route replaces the model the app would use, an amber `(app: Fable)` follows it: `▸ main · Opus 5.5 med (app: Fable)` means you're on Opus. To let the app decide, set that route to `inherit` or turn routing off. [Docs](https://tfoxik.github.io/claude-model-router/#band)
- **Shorter efforts in the band.** `medium` shows as `med`.
- **Choose where the band turns amber and red.** Routes › Band colours has an amber and a red picker for cache, context and the 5h / 7d limits, or use `/route levels context 50 75`. `/route levels` shows them, and `/route levels reset` restores the defaults. [Docs](https://tfoxik.github.io/claude-model-router/#routes)

### ⬆️ Upgrade notes

- The 5h and 7d limits now show green below their amber threshold, instead of no colour.
- The defaults are unchanged: cache is amber below 80% and red below 50%; context is amber from 60% and red from 85% (measured toward auto-compact); the limits are amber from 70% and red from 90%.

## 1.9.1 — 2026-11-03

A smaller local store, and the right context size right after a compaction.

### 🐛 Bug fixes

- **After a compaction, the band, the Routes pane and the cold-send guard kept the old context size** until the next request. They now use the new size at once.

### ⬆️ Upgrade notes

- The local store stays smaller: prompt history keeps costs to the micro-dollar (about 6% smaller), and usage for repos with no session in 90 days is dropped, so throwaway folders no longer pile up. `/route unused` no longer counts those repos as evidence.

## 1.9.0 — 2026-11-02

Keep the prompt cache warm while you step away, so you come back without paying to rebuild it.

### ✨ What's new

- **Keep the cache warm while you're away.** Click **Keep warm** in the Context pane's Before a break box, or type `/route warm`. About six minutes before each cache expiry, the router sends one tiny ping, which adds nothing to the conversation and can't run a tool. [Docs](https://tfoxik.github.io/claude-model-router/#away)
- **It stops on its own.** A run ends when you send anything, at its time limit, with **Stop warm** in the band, or if the cache goes cold anyway. The limit is 4 h by default; set 1, 2, 4 or 6 h in Routes › Keep warm, or use `/route warm 2h` for one run.
- **You see what it costs.** While it runs, the band shows `warm ●` with the time left and what the pings have cost so far, and Cost › Session lists the total as **Keep warm (cache pings while away)**. Auto-handoff waits while a run is active.

### ⬆️ Upgrade notes

- Keep warm works on the 60-minute cache only (`/route ttl 60`). On the 5-minute cache, a ping every few minutes would cost more than rebuilding the cache.

## 1.8.0 — 2026-11-02

### Added

- **Cost and Context can be switched off, and `/route features` lists every feature.** `/route cost off` hides the Cost pane, the footer's `▤ today` and the band's money and 5h / 7d limits; `/route context off` hides the Context pane and the band's cache and context, and stops the cold-send guard and the next-step advice. Both are also rows in the Routes pane, and both default to on, so nothing changes until you turn one off. Measuring and the local prompt history keep running either way, so turning one back on loses nothing, and `/route stats clear` always deletes the history. `/route features` shows each feature, routing, context, cost, handoffs and learn, as on or off with a line on what it does.

### Changed

- **The Routes pane holds still while you switch things.** Every switch keeps its description whether it is on or off, a setting that depends on a feature that is off (Auto-handoff on Handoffs, Next-step advice and the Cold-cache guard on Context) stays in place greyed with `needs Handoffs` or `needs Context` instead of disappearing, **Turn on / off** is always the rightmost button, and the model and effort pickers line up.
- **Auto-handoff also counts edits you haven't committed as open work.** Three or more file edits since the last `git commit` run in the session now make work open, as two open todos or tasks or an unstarted plan already did, so a long change left uncommitted without a todo list gets its handoff before the cache goes cold. The handoff then asks Claude to mark those files as uncommitted and to make committing them an open step. Edits by subagents count; edits under `~/.claude/`, such as handoffs and memory, don't. A commit made outside the session, in your own terminal, isn't seen.

### Fixed

- **The band no longer hides what other plugins draw above the prompt.** With the band shown, another plugin's band or banner was dropped; it now stays below ours. A row with nothing in it is no longer drawn, so the band shrinks only when both Cost and Context are off.

## 1.7.1 — 2026-10-15

### Fixed

- **The update toast also shows the first time.** Updating from 1.6.0 or older, which never recorded a version, now says `model-router 1.7.1 loaded` instead of staying quiet. A fresh install still stays quiet.

## 1.7.0 — 2026-10-15

### Added

- **The router says when an update reaches your session.** After `claude plugin update` and `/reload-plugins` (or a restart), a toast says `model-router 1.7.0 loaded (was 1.6.0)` once, so you know the new version is running. A first install and further reloads of the same version stay quiet.

## 1.6.0 — 2026-10-15

### Changed

- **Lessons show as a card above the band, right when they apply.** When a turn ends, or the cache is about to go cold, learn mode shows the lesson most worth it as a card above the band: the concept the first time, this turn's numbers every time, and how many other lessons fired. It goes away when you send your next prompt, press **Got it**, or press **Mute topic**, which silences that kind of lesson. It shows even with the band hidden. In VS Code, which has no band, the lesson shows as a toast instead. Before, a lesson was an 8-second toast and waited in the Learn pane, which you opened after you had moved on.

### Removed

- **The Learn pane, the band's `Learn ●N` button and the unread count.** A lesson now only means something next to the turn it is about. `/route learn` prints whether learn mode is on and which topics are muted, with the command to unmute each. The three habits moved to the README.

## 1.5.0 — 2026-10-15

### Added

- **Personal skills and commands are tracked too.** The unused-items advice now covers everything in `~/.claude/skills` and `~/.claude/commands`, downloaded ones included, per repo, next to MCP servers and plugins. A plugin's skills still count toward their plugin. Project skills and Claude Code's built-in skills aren't tracked.
  - Recording of them starts with this version, so their advice shows after the usual two weeks and ten sessions.
  - Ones no repo has used in 30 days share one Context-pane tip with an **Archive** button, which moves them to `~/.claude/skills-archive`. Moving them back restores them.
  - One used only in this repo, and never in at least two other settled repos, gets **Move here**: it becomes a project skill, and other repos stop loading it. A linked skill is re-linked to its resolved target.
  - A skill the `skills` CLI installed is named with its source, from `~/.agents/.skill-lock.json`. Archiving it moves only Claude Code's link.
  - Tips are weighed by the listing tokens `/context` reports for each skill and plugin.
- **claude.ai skills are tracked too.** The skills synced from your claude.ai account (what `/context` lists as synced) are counted per repo like the others, by the tokens their listing costs.
  - Ones no repo has used in 30 days share one Context-pane tip that points to claude.ai/customize/skills, where they are switched off for every repo at once. Claude Code drops a skill switched off there at its next sync.
  - When at least half of them are unused, the tip also names `"syncClaudeAiSkills": false` in `~/.claude/settings.json`, which stops syncing every claude.ai skill, the ones you use too.
  - There is no button: no command switches one off.
- **An "Unused MCP servers, plugins and skills" section in the Context pane.** Idle MCP servers, plugins and skills are listed there, sorted by the tokens they cost, instead of competing for the three TIPS slots. Each shows its name, then one line on what it is and why it's listed. Six are shown, and `/route unused` has the rest. The generic "skills listed take Nk" tip steps aside while the section names plugins or skills.
  - Plugins get **Disable here** (`claude plugin disable <id> --scope local`, run from the repo root) or **Disable everywhere** (`--scope user`). Skills get **Archive** or **Move here**. These buttons put the command in your prompt; nothing changes until you press Enter.
  - Claude Code has no command that turns one MCP server off, so an MCP row says how: pick it in `/mcp` and choose Disable for this repo, or for a claude.ai connector no repo uses, disconnect it under Settings → Connectors. Its **Open /mcp** button opens that menu.
  - `/route unused` prints the same commands.

### Fixed

- **A claude.ai connector counts once, whichever app loaded it.** The desktop app names a connector by an id where the CLI says `claude.ai Figma`. These were tracked as two servers, so a connector used only from the CLI could be listed as unused in every repo, with advice to disconnect it in claude.ai.
  - The id is now matched to the connector's name through `/context`, and usage recorded under the id is merged into that name.
  - An id with no known name is only ever advised off for this repo, in `/mcp`, never disconnected everywhere.

### Changed

- claude.ai's own Visualize connector is no longer tracked, under either name.
- Servers that Claude Code's own apps bring are no longer tracked, so they are never suggested for turning off. These are the desktop app's panes, browser and terminal, Claude in Chrome, and the IDE bridge.
- The README's privacy section lists the new reads: your skill folders and the skills CLI's lock file.

## 1.4.2 — 2026-10-14

### Fixed

- **Auto-handoff waits for background agents that are held.** A subagent waiting on its own background work or on a plan's approval now counts as busy, so the handoff is no longer asked for while it is about to change what the handoff would describe. Teammates idle between messages still don't hold it back.

## 1.4.1 — 2026-10-14

### Fixed

- **The Handoffs pane picks up edits to a handoff.** Tick off or rewrite a handoff's open steps, or let a tool rewrite the file, and the pane shows the new title, gist and steps the next time it lists the folder. Before, it kept what it read the first time.

## 1.4.0 — 2026-10-14

### Changed

- **Handoffs ●N stays in the band while handoffs are open.** Opening the Handoffs pane no longer hides it for the rest of the session; resume a handoff, or mark it Done or Not relevant, to clear it.
- **Each handoff in its own box, with its open steps.** Under the title and what it is about (now a few lines, not two), the pane lists up to six of the handoff's open steps, the top-level items under its `## Open steps`, with `(you)` and `(claude)` dimmed. A line at the top says what each button is for.

## 1.3.0 — 2026-10-14

### Added

- **Auto-handoffs end with their open steps**, under `## Open steps`, each tagged `(you)` or `(claude)`, so you see at a glance what's left and who does it.

### For tool authors

- **Handoffs can be closed by other tools.** A `<handoff>.md.closed` file beside a handoff shows it as done, unless you reopened it in the pane after the file was written. The router never writes these itself.

## 1.2.1 — 2026-10-12

### Fixed

- **The band's Learn ●N counts only this session.** A new session or a `/clear` no longer inherits unread lessons from hours or days ago, and sessions running side by side in the same repo no longer count each other's. Every lesson still shows in the Learn pane.

## 1.2.0 — 2026-10-11

### Changed

- **One Cost pane.** The Last pane, Stats and the Routes pane's "Spend this session" box are now one **Cost** pane with three tabs: **Last prompt**, **Session** (spend per route) and **History** (kept across sessions, for this repo or all). The band's **Last** button is now **Cost** and opens it on Last prompt; the footer's `▤ today` opens History. `/route cost [last|session|history]` picks a tab; `/route last` and `/route stats` still work.
- **The band's session total moved to the cost line**: `… · last $0.05 · session $1.23 · 5h …`. The route line now shows only routes.
- **Routes pane: routing first.** The pane is titled Routes. The live route, preset and route table come first; every setting sits in one **Settings** box below them, grouped into Coaching, Handoffs, and Cache and display. The cold-cache guard, the cache lifetime and keeping prompt text, until now commands only, have controls there too.
- **`/route handoffs auto on|off`** turns auto-handoff on or off, next to `/route handoffs on|off`. The old `/route handoff on|off` still works.

### Added

- **Before a break, in the Context pane.** Once a sizeable context is cached, the Context pane prices the ways to step away, the same as `/route away`.

### Fixed

- **README and field guide: what the mod reads, writes and spends.** They now say it reads and writes handoffs in `~/.claude/handoffs/`, and that auto-handoff, when on, is a second optional model call.
- A file written to `~/.claude/handoffs/../` is no longer taken for a handoff.

## 1.1.0 — 2026-10-11

### Added

- **What each handoff is about.** The Handoffs pane shows a dimmed line or two under each title: the first paragraph under the handoff's `## Goal`, or after its title, as plain text. Handoffs you already have get theirs on the next listing.

## 1.0.1 — 2026-10-11

### Changed

- **A tidier band.** The cache and cost line is plain text now, evenly spaced, and every button sits right-aligned on the band's last line: Handoffs, Learn, the `next /clear` advice (shown once, highlighted), then **Context**, **Last** and **Routes**. A desktop draws buttons as native controls with their own padding, so mixing them into the text lines made the spacing and left edge uneven.

## 1.0.0 — 2026-10-11

### Added

- **Handoffs on/off.** `/route handoffs on|off`, a **Turn on** line in the Handoffs pane and a **Handoffs** row in the Routes pane switch the whole feature: off hides the band's count and keeps auto-handoff from asking. Handoffs you save with `/handoff` are still listed. Auto-handoff now sits under it in the Routes pane.

### Changed

- **The band is always three lines.** The route line and the health row each get the full width, and Handoffs, Learn and Routes share the third line, so the band no longer grows to four lines when both counts show. `handoffs ●N` is now `Handoffs ●N`.
- **Hide moved off the band**, away from the buttons you click every day: hide or show the band from the Routes pane's **Band** row, or with `/route band off|on`.

## 0.9.1 — 2026-10-11

### Changed

- **Handoffs pane, under the hood.** Fewer store writes and file reads: a refresh that finds nothing new saves nothing, folders and titles are read in parallel, and session start lists only the current repo's handoffs. Handoff titles and repo names drop control characters, as history and lessons already do.

## 0.9.0 — 2026-10-11

### Added

- **Handoffs pane.** `/route handoffs` lists this repo's handoffs with Resume, Done and Not relevant. Handoffs close on their own when superseded by a newer one from the same session or resumed by a prompt naming them, and fold away as stale after 14 days. The band shows `handoffs ●N` for handoffs other sessions left open, until you open the pane.

### Fixed

- **Panes come to the front.** Clicking a band or footer button for a pane that is already open behind another, such as **today** for Stats, now brings it to the front.

## 0.8.6 — 2026-10-11

### Fixed

- **Auto-handoff.** The handoff is now saved. Before, Claude was asked for it but the reply never reached `~/.claude/handoffs/`, and another plugin's prompt arriving at the same time could be saved as the handoff instead.
- **Corrections.** A correction typed while Claude is still working now counts toward the "corrections in a row" advice.

## 0.8.5 — 2026-10-11

### Fixed

- **Learn pane.** Clicking an earlier lesson in the desktop app now shows its full text; it stayed cut off at one line. Click its time to fold it again.

## 0.8.4 — 2026-10-11

### Changed

- **Learn pane.** Clicking an earlier lesson only shows its full text, without repeating the date and repo the pane already shows. The newest lesson, never cut short, is no longer clickable.

## 0.8.3 — 2026-10-11

### Changed

- **Learn pane.** Each lesson shows the time next to its date. Click a lesson to read it whole, with the full date and its repo; click again to fold it. **show N more** under Earlier lists every older lesson of a topic, not just two. Habits sit in a box of their own, each command on its own line above its reason.

## 0.8.2 — 2026-10-11

### Changed

- The mod no longer names or looks for other plugins: `/route away`'s "Keep warm" option, the field guide and the README describe idle pings without pointing to a tool, and the startup check for a second cold-send guard is gone.

## 0.8.1 — 2026-10-11

### Added

- **Next-step advice switch.** `/route next on|off`, or the new **Next-step advice** row in the Routes pane, shows or hides the band's `next /clear`, `/compact` or `/handoff` and the advice tip at the top of the Context pane. On by default. Off also stops learn mode teaching from that advice. Auto-handoff keeps its own switch.

## 0.8.0 — 2026-10-11

### Added

- **Hand off, start fresh, start over.** The band's advice learns four situations from Claude Code's best practices:
  - **Steps still open**: after a commit, near auto-compact or when the conversation fills the context, it says `next /handoff` instead of clear or compact while two or more todos or tasks are open. A written handoff keeps the plan's detail; a summary does not. It names your `/handoff` skill if you have one, and otherwise says how to ask for one.
  - **Plan written**: once `ExitPlanMode` saves a plan, or a `specs/` or `plans/` Markdown file, `SPEC.md` or `PLAN.md` is written, it says `next /clear` and to implement the plan in a fresh context, until another file is edited.
  - **Two corrections in a row**: it says `next /clear` and to start over with one better prompt, or Esc Esc to rewind.
  - **Exploration**: when reads and searches put 30k tokens or more, and 30% of the context, into the main conversation, the Context pane suggests a subagent next time.
- **Auto-handoff (opt-in).** `/route handoff on`, or the new row in the Routes pane: in the cache's last minutes, with work open and nothing typed or running, model-router asks Claude for a handoff while the cache is still warm and saves it under `~/.claude/handoffs/<repo>/`. Once per prompt; it never clears the session. The band then says `next /clear` with the file to resume from.
- **Habits.** The Learn pane lists three habits no hook can spot: `/clear` between unrelated tasks, `/btw` for side questions, and Esc Esc to rewind.
- New learn topics: `handoff`, `plan-ready`, `corrections`, `exploration`, `auto-handoff`.

### Changed

- The compact advice for a conversation-heavy context also offers Esc Esc → *Summarize up to here*.

## 0.7.0 — 2026-10-11

### Added

- **Carry on, compact or clear.** When carrying on is not the best move, the band shows `next /clear` or `next /compact`; click it for the reason in the Context pane, priced for this session.
  - **Clear**: after a `git commit` or a pull request (`gh pr create` / `merge`) over 50k tokens or more, until your next prompt. Also when the cache has gone cold over a big context, since `/compact` would pay the rewrite too.
  - **Compact**: within 15% of auto-compact, or when the conversation is most of a context that is 60% of the way there.
  - These replace the Context pane's own compaction tips, so the band and the pane always agree.
  - With learn mode on, a toast explains why clearing after a commit pays. Its new topic is `strategy`. A growing context is still taught by `context-high`, which now also says what to keep when compacting.
- **Unused MCP servers and plugins.** The mod notes, per repo, which MCP servers and plugins are loaded and which get used, from tool calls, skills, plugin agents and slash commands. Once one has been loaded for two weeks and ten sessions without use in 30 days, the Context pane tips and the new `/route unused` name it with the setting that turns it off. Recording starts with this version.
  - `/route unused` groups them: the MCP servers in one line with the `/mcp` fix (off for that repo only), `"disableClaudeAiConnectors": true` when none of the connected claude.ai connectors is used, and a ready-to-paste `enabledPlugins` block for `.claude/settings.local.json`. Anything no repo uses points to its config or `/plugin` instead.
  - Servers are named as `/mcp` names them, `claude.ai Gmail` and `plugin:slint:slint-docs` included.
  - Only connected servers count: a connector you never signed in to offers just its sign-in tools and is never listed. A plugin listed covers its own MCP server, which isn't listed again.
  - A plugin's hooks can't be seen, so plugin lines say so, and plugins with only hooks are never listed.
  - Each session counts once, even across `/login` or `/reload-plugins`, and calls not yet saved count straight away.
  - `MODEL_ROUTER_IDLE_DEV=1` lists them after a single session, for trying it out.

### Fixed

- `/reload-plugins` no longer loses the prompt still running: its cost stays in the footer's `▤ today` and is saved to Stats when it finishes. Before, a reload dropped it from both.

## 0.6.4 — 2026-10-10

### Changed

- Tips in the Context, Last prompt cost and Stats panes sit in their own amber-bordered box, so they no longer blend into the figures above them.

## 0.6.3 — 2026-10-10

### Fixed

- Every name the panes show from outside the mod is stripped of terminal control characters: slash command labels in Stats, the repo name in Stats and Learn, agent types in the Routes and Last prompt panes, and unknown model names. History and lessons saved by earlier versions are cleaned when they load.
- `claude plugin validate` passes again: the Learn pane's scope setting from 0.6.2 is declared in the plugin's types.

## 0.6.2 — 2026-10-10

### Changed

- The Learn pane shows this repo's lessons first, with **This repo** / **All** buttons like the Stats pane; the choice is kept across sessions. When this repo has none yet, it says how many other repos have under All.
- The band's **Learn ●N** count follows that scope, so it no longer counts lessons from other repos while the pane shows only this one.

## 0.6.1 — 2026-10-10

### Changed

- The Learn pane is titled **Learn · all repos**, since lessons, mutes and learn mode are shared by every repo and session. Once its lessons come from more than one repo, each fact starts with the repo it came from.

## 0.6.0 — 2026-10-10

### Added

- Tips at the bottom of the Context, Last and Stats panes: up to three each, biggest saving first, worked out locally with no model call.
  - **Context**: a memory file of 3k tokens or more (CLAUDE.md, auto-memory), an MCP server whose loaded tool schemas reach 5k, a skills listing of 3k or more, custom agent descriptions of 2k or more, a conversation filling most of the window, or auto-compaction close ahead.
  - **Last**: how to avoid the cache rewrite the prompt paid for, a cheaper route when Opus or Fable did most of the work, or which subagent route to move when subagents did most of the spending. Always on, unlike the learn mode toasts.
  - **Stats**: cache rewrites adding up, a command averaging 3× a plain prompt or more, or Opus and Fable doing 80% of the spending.

## 0.5.1 — 2026-10-09

### Fixed

- Stats in the desktop app: a long prompt no longer pushes its cost off the row; it ends in "…" instead. The same holds for long names in the other panes.
- Stats shows slash commands as typed (`/simplify and commit`) and a message from an agent as `agent message`, not the tags Claude Code wraps them in. Prompts recorded earlier are cleaned up too.
- Stats keeps its gap between the average-cost and most-expensive sections in the desktop app.

## 0.5.0 — 2026-10-09

### Added

- Learn mode topics can be muted: **mute** beside each topic in the Learn pane, or `/route learn mute <topic>`. A muted topic is not kept, toasted or counted, and a muted `cold-rewrite` drops the "Why" from the cold-send guard. Muted topics are listed at the bottom of the pane to unmute.

### Changed

- The Learn pane is easier to scan: each topic sits in its own card, the latest fact leads with its date in a column of its own, earlier facts take one line each, and the "why" comes after the facts.
- The band's **Learn ●N** counts lessons that toasted and the first of each topic, not every quiet repeat: with Opus routed on the main loop, the expensive-model lesson no longer grows the count on each prompt.

## 0.4.0 — 2026-10-09

### Added

- Learn mode, off by default: `/route learn on`. Cache rewrites, an expensive model doing most of a prompt, context growing toward auto-compact, compaction and subagent-heavy prompts each become a lesson with the measured numbers: a toast when it happens (at most one per turn, once an hour per topic, three times per topic) and a **Learn** pane that explains each concept the first times and lists the facts. The band shows **Learn ●N** while lessons are unread.
- Learn mode warns before a cost too: 5 minutes before the cache goes cold while idle, when plan mode is routed differently from normal work (what each switch rewrites, including the way back), and why the cold-send guard held a message.
- Learn mode can be switched on and off from the `/route` pane, where it is described, and from the Learn pane.
- `/route away`: before a break, the ways to step away from a session (note plus `/clear`, `/compact` while warm, `/rename` and `/resume`, keep-warm pings, nothing), each priced for the session's context, routed model and cache.

## 0.3.2 — 2026-10-09

### Changed

- Stats is easier to scan: today, 7 days and all-time totals sit side by side, each command has a bar comparing its average cost to the priciest one, models are colour-coded, and each expensive prompt shows its date in its own column with cache rewrites on their own line.

## 0.3.1 — 2026-10-09

### Fixed

- Every hook that passes an event on now fails open explicitly: if the router's own code throws, the prompt, command, spawn, compaction or plan-mode tool call goes on as if the router weren't there. `claude plugin validate` lists them as gating hooks with `.catch`.

## 0.3.0 — 2026-10-09

### Fixed

- The cold-send guard holds only what you type. A task notification, scheduled trigger or peer message arriving on a cold cache used to be dropped with nobody to resend it.
- Two open sessions no longer overwrite each other's Stats history or settings: each save starts from what is stored.
- A failed read of the stored settings or history no longer saves defaults over them.
- Apply in the `/route` pane no longer turns routing back on after `/route off`.
- A `/route` change no longer reports failure when only the status refresh after it failed.
- A background subagent that keeps running after its prompt is charged to that prompt in Stats, not to whichever prompt is running when it finishes.
- An agent the router can't identify, such as the engine's own compaction or memory fork, is no longer given the workflow route's model while a workflow agent is starting. It keeps the engine's model, and its cost shows as Engine.

### Added

- The cold-send guard also holds slash commands that reach the model: user commands and MCP prompts always, skills once they have been seen to start a model turn.

## 0.2.0 — 2026-10-09

### Changed

- **A fresh install changes no model.** The default is the new `inherit` preset: costs, the band and the cold-send guard work, but routing starts only when you pick a preset (`/route preset mine`) or set a route. Saved settings carry over on update, and an older install that never saved its settings keeps routing as `mine`.
- **Apply in the `/route` pane takes only the routing** (on/off, preset, routes) from the draft, so a TTL, guard or prompt-text change made by command while the pane was open is kept.
- `/route set` checks the route name and keeps `auto` effort to `main` and `plan`.
- Commands that change settings run only when you type them, not from a peer session, channel or trigger. Opening a pane works from anywhere.

### Added

- **Cold-send guard.** When the prompt cache has expired over 50k+ tokens of context, the next message is dropped once with what re-sending it costs, priced on the model the turn is routed to. Send it again to pay it. `/route guard refuse|warn|off`.
- **Cache rewrites in the cost panes.** Requests that rebuilt the cache, because it expired or the route changed model or effort, are shown in **Last** and counted in **Stats**. The band shows `cold $x` once the cache is cold.
- `/route stats clear` deletes the saved prompt history.
- `/route stats text off` stops keeping prompt text in Stats and removes text already kept; `on` turns it back on (the default).
- README section on what the mod sees, keeps and sends.

### Fixed

- A malformed or older stored config or history no longer breaks every request: invalid entries are dropped on load.
- `/route preset constructor` and similar names no longer wipe the routes.
- Bookkeeping errors (saving history, refreshing status) never fail the request being counted.
- Text from agents, MCP servers and memory-file paths is stripped of terminal control characters before display.

### Internal

- Status refreshes only after main-loop requests and skips unchanged updates; history saves don't block the next prompt.
- `hooks/register.tsx` keeps the hooks and everything that touches engine state; the panes and band are pure views in `hooks/ui/`.

## 0.1.0 — 2026-10-08

First release.

- Model and effort per route: `main`, `plan`, and each subagent type, with presets (`mine`, `balanced`, `frugal`, `max`) and a cache-aware `auto` effort.
- Band above the prompt: active route, prompt-cache hit rate and warm timer, context use, last prompt's cost, 5-hour and 7-day limits.
- Panes: `/route` (routes, draft with cost estimate, spend per route), Last prompt cost, Context breakdown, Stats (commands by average cost, most expensive prompts, kept across sessions).
- `/route` commands: `stats`, `context`, `last`, `preset`, `set`, `on`/`off`, `band`, `ttl`.
