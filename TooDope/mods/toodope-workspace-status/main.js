import { View, div, image, svg } from 'gpui-kit'
import { h_flex } from 'gpui-base'
import {
  spaces,
  panes,
  terminals,
  agents,
  shared,
  setShared,
  theme,
  run,
  window,
  keys,
  nextCommand,
  openOverlay,
  exec,
  hc,
  home,
  notify,
  layout,
  focused,
} from 'herdr'

const HISTORY_KEY = 'space.navigation'
const PANE_HISTORY_KEY = 'pane.navigation'
const TAB_SELECTION_KEY = 'toodope.tabs.selection'
const HISTORY_LIMIT = 40

function find(node, id) {
  if (node?.id === id) return node

  for (const child of node?.children ?? []) {
    const found = find(child, id)
    if (found) return found
  }

  return null
}

// Both histories are a list of visited ids and where the person is in it; walking
// back and forward moves the pointer, and going somewhere new drops the rest.
function readHistory(key) {
  try {
    const remembered = shared(key)
    const stored =
      remembered && typeof remembered === 'object'
        ? remembered
        : JSON.parse(localStorage.getItem(key) ?? 'null')

    const entries = Array.isArray(stored?.entries)
      ? stored.entries.filter((id) => typeof id === 'string')
      : []

    const requested = Number.isInteger(stored?.index)
      ? stored.index
      : entries.length - 1

    return {
      entries,
      index: entries.length
        ? Math.max(0, Math.min(requested, entries.length - 1))
        : -1,
    }
  } catch {
    return { entries: [], index: -1 }
  }
}

function visit(history, id) {
  if (!id || history.entries[history.index] === id) return null

  const entries = history.entries.slice(0, history.index + 1)
  entries.push(id)
  if (entries.length > HISTORY_LIMIT)
    entries.splice(0, entries.length - HISTORY_LIMIT)

  return { entries, index: entries.length - 1 }
}

function historyTarget(history, ids, delta) {
  for (
    let index = history.index + delta;
    index >= 0 && index < history.entries.length;
    index += delta
  )
    if (ids.has(history.entries[index])) return index
  return null
}

function place(space, ps) {
  const tabs = new Set((space.tabs ?? []).map((tab) => tab.id))
  return ps.find((pane) => tabs.has(pane.tab) && pane.cwd)?.cwd || space.folder
}

// The same pane details the pane header's terminal-ID control copies.
function paneDetails(pane, space) {
  const tab = space?.tabs?.find((item) => item.id === pane.tab)

  return [
    ['Terminal ID', pane.terminal],
    ['Pane ID', pane.pane],
    ['Tab ID', pane.tab],
    ['Tab', tab?.name],
    ['Space ID', space?.id],
    ['Space', space?.name],
    ['Program', pane.program?.name],
    ['App', pane.app],
    ['Directory', pane.cwd],
    ['Branch', pane.branch],
    ['Status', pane.status],
  ]
    .filter(
      ([, value]) => value !== undefined && value !== null && value !== '',
    )
    .map(([label, value]) => `${label}: ${value}`)
    .join('\n')
}

const isWindowsPath = (path) => /^[a-z]:[\\/]/i.test(path) || /^\\\\/.test(path)
const powershellQuote = (value) => `'${String(value).replace(/'/g, "''")}'`

async function launchCode(args, options) {
  if (!isWindowsPath(home())) return exec('code', args, options)

  const command = `& 'code' ${args.map(powershellQuote).join(' ')}; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }`

  return exec(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command],
    options,
  )
}

const isHome = (path) =>
  path?.replace(/\/+$/, '') === home().replace(/\/+$/, '')

// hc starts commands as `bash -lc "..."`. That shell stays the process group
// leader, so core reports the shell's own PID as the foreground PID even while
// it runs the command. An interactive shell has only flags (`-l`, `-i`); a
// shell carrying `-c`, a script path, or another positional argument is busy
// with the command it was started to run.
function shellRunsCommand(terminal) {
  const argv = terminal?.foreground?.argv ?? terminal?.argv
  if (!Array.isArray(argv)) return false
  return argv.some(
    (arg, index) =>
      index > 0 &&
      typeof arg === 'string' &&
      arg !== '' &&
      !/^[-+]/.test(arg) &&
      // `env NAME=value program` carries its environment before the command.
      !/^[A-Za-z_][A-Za-z0-9_]*=/.test(arg),
  )
}

function hasActiveProcess(info, terminal, foregroundActive) {
  const program = info?.program ?? terminal?.program

  if (program?.agent) return (info?.status ?? terminal?.status) === 'working'
  if (program?.shell === false) return true

  if (shellRunsCommand(terminal)) return true

  // A shell stays the reported program while it runs a foreground script.
  // Core exposes that process group's leader separately from the shell PID.
  if (
    Number.isInteger(terminal?.pid) &&
    Number.isInteger(terminal?.foreground?.pid) &&
    terminal.foreground.pid !== terminal.pid
  )
    return true

  return foregroundActive?.[terminal?.address] === true
}

// A terminal's readable name: a pane follows its live title (status glyph
// stripped, but paths fall back to the program), while a helper has no pane and
// uses its own name/template like the Tabs and Agents lists.
function cleanTitle(value) {
  return (value ?? '')
    .replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, '')
    .replace(/^\[ [!.] \] /, '')
    .trim()
}

function terminalDisplayName(pane, terminal) {
  const program = pane?.program ?? terminal?.program

  if (pane) {
    const title = cleanTitle(pane.title)
    const path = /^[~/]|^[A-Za-z]:\\/.test(
      (pane.title ?? '').replace(/^[^\p{L}\p{N}~/]+/u, ''),
    )

    return (title && !path ? title : program?.name) || 'Terminal'
  }

  return terminal?.name || terminal?.template || program?.name || ''
}

// Count foreground processes, not shells waiting at a prompt. Agents count
// only while working; other non-shell foreground programs count as active.
function activeTerminalCounts(
  sp,
  ps,
  all,
  foregroundActive,
  tabCounts,
  activeBySpace,
) {
  const tabSpace = new Map()
  for (const s of sp) for (const tab of s.tabs ?? []) tabSpace.set(tab.id, s.id)

  const owner = new Map()
  const tabOwner = new Map()
  const paneByAddress = new Map()

  for (const p of ps)
    if (p.terminal && tabSpace.has(p.tab)) {
      owner.set(p.terminal, tabSpace.get(p.tab))
      tabOwner.set(p.terminal, p.tab)
    }

  for (const p of ps) if (p.terminal) paneByAddress.set(p.terminal, p)

  let grew = true

  while (grew) {
    grew = false

    for (const terminal of all) {
      if (
        terminal.parent &&
        owner.has(terminal.parent) &&
        !owner.has(terminal.address)
      ) {
        owner.set(terminal.address, owner.get(terminal.parent))
        tabOwner.set(terminal.address, tabOwner.get(terminal.parent))
        grew = true
      }
    }
  }

  const byAddress = new Map(all.map((terminal) => [terminal.address, terminal]))
  const counts = new Map(sp.map((s) => [s.id, 0]))

  for (const [address, space] of owner) {
    const terminal = byAddress.get(address)

    if (
      terminal?.state === 'live' &&
      hasActiveProcess(paneByAddress.get(address), terminal, foregroundActive)
    ) {
      counts.set(space, (counts.get(space) ?? 0) + 1)
      const tab = tabOwner.get(address)
      if (tab) tabCounts.set(tab, (tabCounts.get(tab) ?? 0) + 1)

      const pane = paneByAddress.get(address)
      activeBySpace[space] ??= []
      activeBySpace[space].push({
        terminal: address,
        pane: pane?.pane,
        tab,
        name: terminalDisplayName(pane, terminal),
        directory: pane?.cwd || terminal.cwd,
      })
    }
  }

  return counts
}

export default class WorkspaceStatus extends View {
  // The status view stays mounted when the sidebar is hidden, so pane
  // navigation and the recent-spaces picker remain available in that state.
  init(_props, cx) {
    this.foregroundActive = {}
    this.foregroundRefreshing = false
    this.claimed = new Set() // new spaces this mod has already placed

    this.spaceHistory = readHistory(HISTORY_KEY)
    this.paneHistory = readHistory(PANE_HISTORY_KEY)
    setShared(HISTORY_KEY, this.spaceHistory)
    setShared(PANE_HISTORY_KEY, this.paneHistory)
    this.trackHistory()

    this.refreshForeground(cx)
    cx.timer.every(5000, (cx) => this.refreshForeground(cx))
    cx.timer.every(250, (cx) => {
      if (this.trackHistory()) cx.notify()
    })

    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand()
        if (command === 'navigate-back') this.navigatePane(-1, cx)
        else if (command === 'navigate-forward') this.navigatePane(1, cx)
        else if (command === 'recent-spaces' || command === 'recent')
          this.openHistory()
        else if (command === 'open-tabs') this.openPanel('tab-list')
        else if (command === 'open-agents') this.openPanel('agents')
        else if (command === 'active-terminals') this.openActiveTerminals()
        else if (command === 'new-space') this.newSpace(cx)
        else if (command === 'copy-path') this.copyChosenPath(cx)
        else if (command === 'copy-pane-info') this.copyChosenPaneInfo(cx)
        else if (command === 'open-vscode') this.openChosenProject(cx)
        else if (command === 'rename-tab-pane') this.renameTabPane(panes())
      }
    })
  }

  // Remember where the person is: the shown space feeds the recent-spaces
  // picker, and the focused pane feeds Back and Forward. Runs off the sidebar,
  // so both keep working while it is folded or hidden.
  trackHistory() {
    const space = spaces().find((s) => s.active)?.id
    const pane = focused()?.pane ?? null
    const nextSpace = visit(this.spaceHistory, space)
    const nextPane = visit(this.paneHistory, pane)

    if (nextSpace) {
      this.spaceHistory = nextSpace
      setShared(HISTORY_KEY, nextSpace)
    }
    if (nextPane) {
      this.paneHistory = nextPane
      setShared(PANE_HISTORY_KEY, nextPane)
    }
    return Boolean(nextSpace || nextPane)
  }

  // Back and Forward walk the panes the person focused, across spaces and tabs,
  // and focus the pane they land on.
  navigatePane(delta, cx) {
    const ids = new Set(panes().map((pane) => pane.pane))
    const index = historyTarget(this.paneHistory, ids, delta)
    if (index === null) return

    this.paneHistory = { ...this.paneHistory, index }
    setShared(PANE_HISTORY_KEY, this.paneHistory)
    run('pane.focus', { pane: this.paneHistory.entries[index] })
    cx?.notify()
  }

  // Herdr appends a new space; put this one right after the space it was made
  // from, so adding a space does not send it to the far end of the list.
  newSpace(cx) {
    const list = spaces()
    const from = list.find((space) => space.active)
    const anchor = from?.id ?? null
    const anchorIndex = from?.index ?? list.length
    const machine = from?.machine ?? null
    const before = new Set(list.map((space) => space.id))

    run('space.new')

    cx.spawn(async (cx) => {
      let created = null
      for (let i = 0; i < 80 && !created; i++) {
        await cx.sleep(25)
        created =
          spaces().find(
            (space) =>
              !before.has(space.id) &&
              !this.claimed.has(space.id) &&
              (space.machine ?? null) === machine,
          ) ?? null
      }
      if (!created) return

      this.claimed.add(created.id)
      const live = spaces()
      const ids = new Set(live.map((space) => space.id))
      for (const id of this.claimed) if (!ids.has(id)) this.claimed.delete(id)

      const index =
        (live.find((space) => space.id === anchor)?.index ?? anchorIndex) + 1
      run('space.move', { id: created.id, index })
      cx.notify()
    })
  }

  refreshForeground(cx) {
    if (this.foregroundRefreshing) return

    const all = terminals()
    const panesByAddress = new Map(
      panes()
        .filter((p) => p.terminal)
        .map((p) => [p.terminal, p]),
    )
    const candidates = all.filter((terminal) => {
      if (terminal.state !== 'live') return false
      const info = panesByAddress.get(terminal.address) ?? terminal
      const program = info.program ?? terminal.program
      return !program?.agent && program?.shell !== false
    })
    const live = new Set(
      all
        .filter((terminal) => terminal.state === 'live')
        .map((terminal) => terminal.address),
    )

    this.foregroundRefreshing = true
    cx.spawn(async (cx) => {
      const next = { ...this.foregroundActive }

      try {
        for (const address of Object.keys(next))
          if (!live.has(address)) delete next[address]

        const results = await Promise.all(
          candidates.map(async (terminal) => {
            try {
              const result = await hc(['get', terminal.address, '--json'])
              if (result.code !== 0) return null

              const current = JSON.parse(result.stdout)
              return [
                terminal.address,
                shellRunsCommand(current) ||
                  (Number.isInteger(current.pid) &&
                    Number.isInteger(current.foreground?.pid) &&
                    current.foreground.pid !== current.pid),
              ]
            } catch {
              return null
            }
          }),
        )

        for (const result of results) if (result) next[result[0]] = result[1]

        if (JSON.stringify(next) !== JSON.stringify(this.foregroundActive)) {
          this.foregroundActive = next
          cx.notify()
        }
      } finally {
        this.foregroundRefreshing = false
      }
    })
  }

  openHistory() {
    const ids = [...new Set(this.spaceHistory.entries.slice().reverse())]
      .filter((id) => spaces().some((space) => space.id === id))
      .slice(0, 10)

    openOverlay({
      mod: 'toodope-space-history',
      kind: 'dialog',
      width: 480,
      height: Math.min(
        620,
        Math.max(220, 160 + Math.min(ids.length * 53, 420)),
      ),
      props: { spaceIds: ids },
    })
  }

  // The palette's Open tabs/agents commands show that view in the right column.
  openPanel(child) {
    if (!find(layout(), child)) return

    run('layout.select', { stack: 'panel-body', child })
    run('layout.show', { id: 'panel' })
  }

  // The footer's agent count mirrors the tab bar's Agents control: it opens the
  // right panel on Agents, and closes it when Agents is already showing.
  toggleAgents() {
    const root = layout()
    if (!find(root, 'agents')) return

    const panel = find(root, 'panel')
    const body = find(root, 'panel-body')

    if (panel && !panel.hidden && body?.active === 'agents') {
      run('layout.hide', { id: 'panel' })
      return
    }

    run('layout.select', { stack: 'panel-body', child: 'agents' })
    run('layout.show', { id: 'panel' })
  }

  openActiveTerminals() {
    const active = shared('space.activeTerminals') ?? {}
    const byId = new Map(spaces().map((space) => [space.id, space]))
    const groups = Object.entries(active)
      .filter(([, terminals]) => Array.isArray(terminals) && terminals.length)
      .map(([id, terminals]) => {
        const space = byId.get(id)
        return {
          space: {
            id,
            name: space?.name ?? id,
            machine: space?.machine,
            tabs: space?.tabs?.map(({ id: tabId, name }) => ({
              id: tabId,
              name,
            })),
          },
          terminals,
        }
      })
    const total = groups.reduce(
      (count, group) => count + group.terminals.length,
      0,
    )
    const listHeight = Math.min(420, total * 56 + groups.length * 34)

    openOverlay({
      mod: 'toodope-active-terminals',
      kind: 'dialog',
      width: 520,
      height: Math.min(620, Math.max(210, 170 + listHeight)),
      props: { groups },
    })
  }

  // Tabs picked with Cmd/Ctrl-click or Shift-click in the Tabs list, in the
  // active space. The list keeps this in shared state for palette and menu actions.
  selectedTabs(space, ps) {
    const stored = shared(TAB_SELECTION_KEY)
    if (!space || stored?.space !== space.id || !Array.isArray(stored.ids))
      return []

    const picked = new Set(stored.ids)
    return (space.tabs ?? []).filter((tab) => picked.has(tab.id))
  }

  chosenPaneInTab(ps, tabId) {
    const mine = ps.filter((pane) => pane.tab === tabId)
    return mine.find((pane) => pane.focused) ?? mine[0] ?? null
  }

  // Palette path and VS Code commands act on the selected tabs when there are
  // any, otherwise on the chosen pane just like the footer buttons.
  actionContext(sp = spaces(), ps = panes()) {
    const space = sp.find((item) => item.active)
    const tabs = this.selectedTabs(space, ps)
    if (tabs.length) {
      const seen = new Set()
      const folders = []
      for (const tab of tabs) {
        const pane = this.chosenPaneInTab(ps, tab.id)
        const cwd = pane?.cwd
        if (!cwd || seen.has(cwd)) continue
        seen.add(cwd)
        folders.push({ tab, pane, cwd })
      }
      return { space, folders }
    }

    const { space: active, chosen, cwd } = this.chosenContext(sp, ps)
    return {
      space: active,
      folders: cwd ? [{ pane: chosen, cwd }] : [],
    }
  }

  // The footer and the palette act on the pane being used, not the first pane
  // in the space: copy-path, VS Code, branch and changed files follow it.
  chosenContext(sp = spaces(), ps = panes()) {
    const space = sp.find((s) => s.active)
    const tabs = new Set((space?.tabs ?? []).map((tab) => tab.id))
    const mine = ps.filter((pane) => tabs.has(pane.tab))
    const chosen = mine.find((pane) => pane.focused) ?? mine[0] ?? null
    const cwd = chosen?.cwd ?? (space ? place(space, ps) : null)
    return { space, chosen, cwd }
  }

  hasProject(space, cwd) {
    return Boolean(cwd) && space?.name !== '~' && !isHome(cwd)
  }

  copyPath(cwd, cx) {
    if (!cwd) return
    cx.write_to_clipboard(cwd)
    notify({ title: 'Copied absolute path', body: cwd, level: 'success' })
  }

  openProject(space, cwd, cx) {
    if (!cwd || space.name === '~' || isHome(cwd)) return

    cx.spawn(async () => {
      try {
        const args = ['--new-window']
        let options = { cwd }

        if (space.machine) {
          const result = await hc(['machine', 'ls', '--json'])
          if (result.code !== 0)
            throw new Error(
              result.stderr || result.stdout || 'Could not list machines.',
            )

          const machine = (JSON.parse(result.stdout).machines ?? []).find(
            (item) => item.name === space.machine,
          )
          if (!machine?.target)
            throw new Error(
              `No SSH target is configured for machine ${space.machine}.`,
            )
          if (machine.via)
            throw new Error(
              'This machine uses a Herdr via connection; configure an equivalent SSH host for VS Code Remote-SSH.',
            )

          args.push('--remote', `ssh-remote+${machine.target}`, cwd)
          options = { cwd: home() }
        } else {
          args.push(cwd)
        }

        const result = await launchCode(args, options)
        if (result.code !== 0)
          throw new Error(
            result.stderr ||
              result.stdout ||
              `VS Code exited with code ${result.code}.`,
          )
      } catch (error) {
        notify({
          title: "Couldn't open project in VS Code",
          body: String(error.message ?? error),
          level: 'error',
        })
      }
    })
  }

  // The palette's commands mirror the footer's buttons when no tabs are
  // selected, and act on every selected tab's chosen pane when they are.
  copyChosenPath(cx) {
    const { folders } = this.actionContext()
    const paths = folders.map((folder) => folder.cwd)
    if (!paths.length) {
      notify({
        title: 'No folder to copy',
        body: 'The chosen pane has no folder path.',
        level: 'info',
      })
      return
    }
    if (paths.length === 1) {
      this.copyPath(paths[0], cx)
      return
    }

    const text = paths.join('\n')
    cx.write_to_clipboard(text)
    notify({
      title: `Copied ${paths.length} paths`,
      body: text,
      level: 'success',
    })
  }

  copyChosenPaneInfo(cx) {
    const { space, chosen } = this.chosenContext()
    if (!chosen) {
      notify({
        title: 'No pane to copy',
        body: 'The active space has no chosen pane.',
        level: 'info',
      })
      return
    }

    const details = paneDetails(chosen, space)
    cx.write_to_clipboard(details)
    notify({
      title: 'Copied pane details',
      body: chosen.terminal ?? chosen.pane,
      level: 'success',
    })
  }

  openChosenProject(cx) {
    const { space, folders } = this.actionContext()
    const projects = folders
      .filter((folder) => this.hasProject(space, folder.cwd))
      .map((folder) => folder.cwd)
    if (!projects.length) {
      notify({
        title: 'No project to open',
        body: 'The chosen pane has no project folder.',
        level: 'info',
      })
      return
    }
    for (const cwd of projects) this.openProject(space, cwd, cx)
  }

  // Rename the shown tab and its first pane together.
  renameTabPane(ps = panes()) {
    const space = spaces().find((item) => item.active)
    const tab =
      space?.tabs?.find((item) => item.active) ?? space?.tabs?.[0] ?? null
    if (!tab) return

    const firstPane = ps.find((pane) => pane.tab === tab.id)
    openOverlay({
      mod: 'toodope-rename-tab-pane',
      kind: 'dialog',
      width: 430,
      height: 240,
      props: {
        tabId: tab.id,
        value: tab.named ? tab.name : (firstPane?.name ?? ''),
      },
    })
  }

  // The palette key as actually bound, not a hardcoded one; without a
  // binding the hint stays useful ("commands") instead of lying.
  hint(t) {
    const mac = window()?.platform === 'macos'

    const mod = {
      cmd: mac ? '⌘' : 'Ctrl+',
      ctrl: mac ? '⌃' : 'Ctrl+',
      shift: mac ? '⇧' : 'Shift+',
      alt: mac ? '⌥' : 'Alt+',
      option: mac ? '⌥' : 'Alt+',
    }

    const b = keys().find(
      (k) => k.section === 'global' && k.action === 'app.palette',
    )

    const parts =
      b && b.keys.endsWith('--')
        ? [...b.keys.slice(0, -2).split('-'), '-']
        : b?.keys.split('-')

    const key =
      parts &&
      parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join('')

    return key ? `${key}  commands` : 'commands'
  }

  render() {
    const t = theme()
    const sp = spaces()
    const ps = panes()
    const { space, chosen, cwd } = this.chosenContext(sp, ps)
    const gitKey =
      space && cwd ? JSON.stringify([space.machine ?? null, cwd]) : null
    const git = gitKey ? shared('space.gitInfo')?.[gitKey] : null
    const branch = chosen
      ? (chosen.branch ?? git?.branch ?? null)
      : (space?.branch ?? null)
    const changed = typeof git?.changed === 'number' ? git.changed : undefined
    const project = this.hasProject(space, cwd)
    const list = agents()
    const needs = list.filter((a) => a.status === 'blocked').length
    const activeTabCounts = new Map()
    const activeBySpace = {}
    const activeCounts = activeTerminalCounts(
      sp,
      ps,
      terminals(),
      this.foregroundActive,
      activeTabCounts,
      activeBySpace,
    )
    const sharedActiveCounts = Object.fromEntries(activeCounts)
    if (
      JSON.stringify(shared('space.activeTerminalCounts') ?? {}) !==
      JSON.stringify(sharedActiveCounts)
    )
      setShared('space.activeTerminalCounts', sharedActiveCounts)
    if (
      JSON.stringify(shared('space.activeTerminals') ?? {}) !==
      JSON.stringify(activeBySpace)
    )
      setShared('space.activeTerminals', activeBySpace)

    const sharedActiveTabCounts = Object.fromEntries(activeTabCounts)
    if (
      JSON.stringify(shared('space.activeTabTerminalCounts') ?? {}) !==
      JSON.stringify(sharedActiveTabCounts)
    )
      setShared('space.activeTabTerminalCounts', sharedActiveTabCounts)

    const active = [...activeCounts.values()].reduce(
      (total, count) => total + count,
      0,
    )

    const root = layout()
    const panel = find(root, 'panel')
    const agentsOn = Boolean(
      find(root, 'agents') &&
      panel &&
      !panel.hidden &&
      find(root, 'panel-body')?.active === 'agents',
    )

    const label = (icon, text) =>
      h_flex()
        .gap(6)
        .items_center()
        .child(svg(`mods/workspace-chrome/${icon}.svg`).size(13))
        .child(text)

    return h_flex()
      .size_full()
      .px(14)
      .gap(16)
      .items_center()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(11.8)
      .text_color(t.muted)
      .child(
        label(
          space?.machine ? 'server' : 'monitor',
          space?.machine ?? 'This computer',
        ),
      )
      .child(
        h_flex()
          .gap(12)
          .items_center()
          .child(
            h_flex()
              .id('status-agents')
              .h(22)
              .px(6)
              .gap(6)
              .items_center()
              .rounded(6)
              .cursor_pointer()
              .when(agentsOn, (el) =>
                el
                  .bg(t.selected)
                  .text_color(t.foreground)
                  .border(1)
                  .border_color(t.accent),
              )
              .when(!agentsOn, (el) =>
                el.hover((s) =>
                  s
                    .bg(t.input)
                    .border(1)
                    .border_color(t.accent)
                    .text_color(t.foreground),
                ),
              )
              .tooltip('Show or hide the Agents panel')
              .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => {
                cx.stop_propagation()
                this.toggleAgents()
              })
              .child(div().size(6).rounded(3).bg(t.dim))
              .child(`${list.length} agents`)
              .when(needs > 0, (el) =>
                el.child(
                  div().text_color(t.blocked).child(`· ${needs} needs you`),
                ),
              ),
          )
          .child(
            h_flex()
              .id('status-active-terminals')
              .h(22)
              .px(6)
              .gap(6)
              .items_center()
              .cursor_pointer()
              .rounded(6)
              .hover((s) =>
                s
                  .bg(t.input)
                  .border(1)
                  .border_color(t.accent)
                  .text_color(t.foreground),
              )
              .tooltip(
                'View active terminals by space; idle shells and non-working agents are excluded',
              )
              .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => {
                cx.stop_propagation()
                this.openActiveTerminals()
              })
              .child(svg('mods/workspace-chrome/terminal.svg').size(13))
              .child(`${active} active`),
          ),
      )
      .when(Boolean(branch) || typeof changed === 'number', (el) =>
        el.child(div().w(1).h(14).flex_none().bg(t.border)).child(
          h_flex()
            .gap(12)
            .items_center()
            .when(Boolean(branch), (el) => el.child(label('branch', branch)))
            .when(typeof changed === 'number', (el) =>
              el.child(
                h_flex()
                  .gap(6)
                  .items_center()
                  .tooltip(`${changed} changed files in the chosen pane`)
                  .child(svg('mods/workspace-chrome/file-text.svg').size(13))
                  .child(`${changed} changed`),
              ),
            ),
        ),
      )
      .child(div().flex_1())
      .when(Boolean(cwd), (el) =>
        el.child(
          h_flex()
            .gap(2)
            .items_center()
            .child(
              div()
                .id('status-copy-path')
                .size(23)
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .rounded(5)
                .cursor_pointer()
                .text_color(t.dim)
                .hover((s) =>
                  s
                    .bg(t.input)
                    .border(1)
                    .border_color(t.accent)
                    .text_color(t.foreground),
                )
                .tooltip('Copy absolute path')
                .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
                .on_click((_e, cx) => {
                  cx.stop_propagation()
                  this.copyPath(cwd, cx)
                })
                .child(svg('mods/toodope-spaces/copy.svg').size(16)),
            )
            .when(project, (controls) =>
              controls.child(
                div()
                  .id('status-open-vscode')
                  .size(23)
                  .flex_none()
                  .flex()
                  .items_center()
                  .justify_center()
                  .rounded(5)
                  .cursor_pointer()
                  .text_color(t.dim)
                  .hover((s) =>
                    s
                      .bg(t.input)
                      .border(1)
                      .border_color(t.accent)
                      .text_color(t.foreground),
                  )
                  .tooltip('Open project in VS Code')
                  .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
                  .on_click((_e, cx) => {
                    cx.stop_propagation()
                    this.openProject(space, cwd, cx)
                  })
                  .child(image('mods/toodope-spaces/vscode.svg').size(16)),
              ),
            ),
        ),
      )
      .child(
        div()
          .id('palette')
          .text_color(t.dim)
          .on_click(() => run('app.palette'))
          .child(this.hint(t)),
      )
  }
}
