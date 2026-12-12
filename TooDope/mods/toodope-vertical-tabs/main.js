import { View, div, svg, image } from 'gpui-kit'
import { h_flex, v_flex, ScrollHandle } from 'gpui-base'
import {
  spaces,
  panes,
  terminals,
  run,
  openOverlay,
  theme,
  shared,
} from 'herdr'

const DRAG_DELAY = 200
const DRAG_DISTANCE = 6
const ROW_HEIGHT = 34

// Black or white text, whichever reads better on a program's background.
function inkOn(hex) {
  const lin = (v) =>
    (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16)))
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? '#000000' : '#ffffff'
}

function mix(background, foreground, weight) {
  return (
    '#' +
    [1, 3, 5]
      .map((i) => {
        const base = parseInt(background.slice(i, i + 2), 16)
        const ink = parseInt(foreground.slice(i, i + 2), 16)
        return Math.round(base + (ink - base) * weight)
          .toString(16)
          .padStart(2, '0')
      })
      .join('')
  )
}

// Terminals with a foreground process right now. The same shared list the
// space rows, status footer, pane headers, and Agents rows use.
function runningTerminals() {
  const bySpace = shared('space.activeTerminals')
  const running = new Set()
  if (!bySpace || typeof bySpace !== 'object') return running

  for (const list of Object.values(bySpace))
    if (Array.isArray(list))
      for (const item of list)
        if (typeof item?.terminal === 'string') running.add(item.terminal)
  return running
}

// Live helper terminals that belong to a tab but have no pane of their own,
// grouped by tab and ordered depth first. Ownership follows parent links from
// each pane terminal, the same way the status footer attributes them.
function helpersByTab(allPanes, allTerminals) {
  const owner = new Map()
  for (const pane of allPanes)
    if (pane.terminal) owner.set(pane.terminal, pane.tab)

  const children = new Map()
  for (const terminal of allTerminals)
    if (terminal.parent) {
      const list = children.get(terminal.parent) ?? []
      list.push(terminal)
      children.set(terminal.parent, list)
    }

  const helpers = new Map()
  const add = (terminal, tab, depth) => {
    if (terminal.state !== 'live') return
    if (!helpers.has(tab)) helpers.set(tab, [])
    helpers.get(tab).push({ terminal, depth })
    for (const child of children.get(terminal.address) ?? [])
      add(child, tab, depth + 1)
  }

  for (const terminal of allTerminals)
    if (terminal.parent && owner.has(terminal.parent))
      add(terminal, owner.get(terminal.parent), 0)
  return helpers
}

function tabMoveIndex(tabs, sourceID, targetID, after) {
  const from = tabs.findIndex((tab) => tab.id === sourceID)
  const target = tabs.findIndex((tab) => tab.id === targetID)
  if (from < 0 || target < 0) return null

  const boundary = target + (after ? 1 : 0)
  const destination = boundary - (from < boundary ? 1 : 0)
  return destination === from ? null : destination + 1
}

function afterMiddle(event) {
  const y =
    event.local_position?.y ?? (event.position?.y ?? 0) - (event.bounds?.y ?? 0)
  return y > (event.bounds?.height ?? Infinity) / 2
}

function contains(bounds, point) {
  return (
    bounds &&
    point.x >= bounds.x &&
    point.x <= bounds.x + bounds.width &&
    point.y >= bounds.y &&
    point.y <= bounds.y + bounds.height
  )
}

function lead(panes, tab) {
  const mine = panes.filter((pane) => pane.tab === tab)
  return (
    mine.find((pane) => pane.focused) ??
    mine.find((pane) => pane.program?.agent) ??
    mine[0]
  )
}

// Same as the tab bar: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) =>
  (s ?? '')
    .replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, '')
    .replace(/^\[ [!.] \] /, '')
    .trim()

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, leadPane) {
  const prog = leadPane?.program?.name
  const base = tab.named ? tab.name : (prog ?? 'Terminal')
  if (!leadPane?.program?.agent) return base
  const live = clean(leadPane.title)
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test(
    (leadPane.title ?? '').replace(/^[^\p{L}\p{N}~/]+/u, ''),
  )
  const telling =
    live &&
    live !== leadPane.terminal &&
    live !== prog &&
    !path &&
    !live.includes('@') &&
    live.toLowerCase() !== leadPane.program.key
  return (tab.name === prog || !tab.named) && telling ? live : base
}

export default class VerticalTabs extends View {
  init() {
    this.drag = null
    this.ignoreClickUntil = 0
    this.scroll = ScrollHandle.new()
    this.selected = undefined
    this.listHeight = undefined
  }

  beginDrag(tab, event, cx) {
    cx.stop_propagation()

    if (event.click_count === 2) {
      this.drag = null
      this.ignoreClickUntil = Date.now() + 300
      run('tab.rename', { id: tab.id })
      return
    }

    const point = event.position ?? { x: 0, y: 0 }
    this.drag = {
      id: tab.id,
      start: point,
      point,
      pressedAt: Date.now(),
      active: false,
      target: null,
    }
    // Re-render now: row hover styling must stop before the drag passes its
    // hold threshold so the drop line stays clear.
    cx.notify()
  }

  dragReady(drag, point) {
    const distance = Math.hypot(point.x - drag.start.x, point.y - drag.start.y)
    return (
      Date.now() - drag.pressedAt >= DRAG_DELAY && distance >= DRAG_DISTANCE
    )
  }

  hoverTab(tab, event, cx) {
    if (!this.drag) return

    const point = event.position ?? this.drag.point
    this.drag.point = point
    this.drag.active ||= this.dragReady(this.drag, point)

    if (this.drag.active) {
      this.drag.target = {
        id: tab.id,
        after: afterMiddle(event),
        bounds: event.bounds,
      }
      cx.notify()
    }
  }

  finishDrag(tab, event, cx) {
    if (!this.drag) return
    cx.stop_propagation()
    this.hoverTab(tab, event, cx)
    this.commitDrag(tab.id, cx)
  }

  commitDrag(clickedID, cx) {
    const drag = this.drag
    this.drag = null
    if (!drag) return

    const space = spaces().find((item) => item.active)
    if (space && drag.active && drag.target) {
      const index = tabMoveIndex(
        space.tabs ?? [],
        drag.id,
        drag.target.id,
        drag.target.after,
      )
      if (index !== null) run('tab.move', { id: drag.id, index })
      this.ignoreClickUntil = Date.now() + 300
    } else if (!drag.active && drag.id === clickedID) {
      run('tab.select', { id: clickedID })
    }

    cx?.notify()
  }

  cancelDrag(cx) {
    if (!this.drag) return
    this.drag = null
    this.ignoreClickUntil = Date.now() + 300
    cx?.notify()
  }

  movePointer(event, cx) {
    if (!this.drag) return

    const point = event.position ?? this.drag.point
    this.drag.point = point
    this.drag.active ||= this.dragReady(this.drag, point)

    if (
      this.drag.active &&
      this.drag.target?.bounds &&
      !contains(this.drag.target.bounds, point)
    ) {
      this.drag.target = null
      cx.notify()
    } else if (this.drag.active) cx.notify()
  }

  render() {
    const t = theme()
    const space = spaces().find((item) => item.active)
    const tabs = space?.tabs ?? []
    const allPanes = panes()
    const activeCounts = shared('space.activeTabTerminalCounts') ?? {}
    const running = runningTerminals()
    const helpers = helpersByTab(allPanes, terminals())
    const active = tabs.findIndex((tab) => tab.active)

    if (active !== this.selected) {
      this.selected = active
      if (active >= 0) this.scroll.scroll_to_item(active)
    }

    // A full-screen program that paints its own background fills the sheet:
    // the active row takes that color too, so it reads as part of the sheet.
    const onSheet = allPanes.filter((pane) => pane.tab === tabs[active]?.id)
    const sheetColor = (
      onSheet.find((pane) => pane.zoomed) ??
      (onSheet.length === 1 ? onSheet[0] : null)
    )?.program_background
    const sheetInk = sheetColor && inkOn(sheetColor)
    const closeInk = sheetColor && mix(sheetColor, sheetInk, 0.78)

    const stop = (_e, cx) => cx.stop_propagation()

    const row = (tab) => {
      const leadPane = lead(allPanes, tab.id)
      const program = leadPane?.program
      const name = label(tab, leadPane)
      const ink = tab.active ? (sheetInk ?? t.foreground) : t.muted

      return h_flex()
        .id(`vt-${tab.id}`)
        .relative()
        .h(ROW_HEIGHT)
        .flex_none()
        .px(8)
        .gap(9)
        .items_center()
        .rounded(8)
        .text_size(12.5)
        .when(tab.active, (el) =>
          el.bg(sheetColor ?? t.background).font_medium(),
        )
        .when(!tab.active && !this.drag?.active, (el) =>
          el.hover((s) => s.bg(t.hover)),
        )
        .text_color(ink)
        .when(this.drag?.active && this.drag.id === tab.id, (el) =>
          el.opacity(0.35),
        )
        .on_mouse_down('left', (e, cx) => this.beginDrag(tab, e, cx))
        .on_mouse_move((e, cx) => this.hoverTab(tab, e, cx))
        .on_mouse_up('left', (e, cx) => this.finishDrag(tab, e, cx))
        .on_mouse_down('right', (_e, cx) => {
          cx.stop_propagation()
          this.cancelDrag(cx)

          openOverlay({
            mod: 'menu',
            kind: 'popup',
            width: 200,
            props: { tab: 'tab', target: { id: tab.id, space: space.id } },
          })
        })
        .when(Boolean(program?.icon), (el) =>
          el.child(
            div()
              .flex_none()
              .opacity(tab.active ? 1 : 0.6)
              .child(
                program.tint
                  ? svg(program.icon).size(14).text_color(ink)
                  : image(program.icon).size(14),
              ),
          ),
        )
        .when((activeCounts[tab.id] ?? 0) > 0, (el) =>
          el.child(
            h_flex()
              .id(`vt-active-terminal-${tab.id}`)
              .flex_none()
              .gap(3)
              .items_center()
              .text_color(t.ansi2)
              .tooltip(
                `${activeCounts[tab.id]} active terminal${activeCounts[tab.id] === 1 ? '' : 's'} in this tab, including helpers`,
              )
              .child(div().size(6).flex_none().rounded(3).bg(t.ansi2))
              .child(String(activeCounts[tab.id])),
          ),
        )
        .child(div().flex_1().min_w(0).truncate().child(name))
        .when(tab.zoomed, (el) =>
          el.child(
            svg('mods/pane/unzoom.svg')
              .size(12)
              .flex_none()
              .text_color(t.accent),
          ),
        )
        .when(tab.status === 'working', (el) =>
          el.child(
            svg('mods/workspace-chrome/spinner.svg')
              .size(12)
              .flex_none()
              .text_color(t.working)
              .spin(900),
          ),
        )
        .when(tab.status === 'blocked' || tab.status === 'done', (el) =>
          el.child(div().size(6).rounded(3).bg(t[tab.status])),
        )
        .when(tab.active, (el) =>
          el.child(
            div()
              .id(`vt-close-${tab.id}`)
              .flex_none()
              .text_color(closeInk ?? t.dim)
              .hover((s) => s.text_color(ink))
              .on_mouse_down('left', stop)
              .on_mouse_up('left', (_e, cx) => this.cancelDrag(cx))
              .on_click((_e, cx) => {
                cx.stop_propagation()
                if (Date.now() < this.ignoreClickUntil) return
                run('tab.close', { id: tab.id })
              })
              .child(svg('mods/pane/close.svg').size(12)),
          ),
        )
        .when(tab.active, (el) =>
          el.child(
            div()
              .absolute()
              .top(1)
              .left(1)
              .right(1)
              .bottom(1)
              .rounded(7)
              .border(1)
              .border_color(t.accent),
          ),
        )
        .when(this.drag?.active && this.drag.target?.id === tab.id, (el) =>
          el.child(
            div()
              .id(`vt-drop-indicator-${tab.id}`)
              .absolute()
              .left(8)
              .right(8)
              .h(2)
              .rounded(1)
              .bg(t.accent)
              .when(this.drag.target.after, (line) => line.bottom(-2))
              .when(!this.drag.target.after, (line) => line.top(-2)),
          ),
        )
    }

    // Helpers belong to their parent's tab but have no pane (and so no row of
    // their own in the tab model). Show them nested under the tab so the green
    // dots and active-terminal counts have a visible terminal behind them.
    const helperRow = (tab, entry) => {
      const k = entry.terminal
      const program = k.program
      const name = k.name || k.title || program?.name || k.address
      return h_flex()
        .id(`vt-helper-${tab.id}-${k.address}`)
        .h(26)
        .flex_none()
        .rounded(6)
        .pl(28 + entry.depth * 14)
        .pr(8)
        .gap(7)
        .items_center()
        .text_size(11.5)
        .text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(`Peek at ${name}`)
        .on_click(() => run('terminal.peek', { terminal: k.address }))
        .when(Boolean(program?.icon), (el) =>
          el.child(
            div()
              .flex_none()
              .opacity(0.7)
              .child(
                program.tint
                  ? svg(program.icon).size(12).text_color(t.muted)
                  : image(program.icon).size(12),
              ),
          ),
        )
        .when(running.has(k.address), (el) =>
          el.child(
            div()
              .size(6)
              .flex_none()
              .rounded(3)
              .bg(t.ansi2)
              .tooltip('Active terminal'),
          ),
        )
        .child(div().flex_1().min_w(0).truncate().child(name))
    }

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .rounded(10)
      .overflow_hidden()
      .text_size(13)
      .on_hover((hovered, cx) => {
        if (!hovered) this.cancelDrag(cx)
      })
      .on_mouse_move((event, cx) => this.movePointer(event, cx))
      .on_mouse_up('left', (_event, cx) => this.commitDrag(null, cx))
      .child(
        h_flex()
          .px(16)
          .h(41)
          .pt(14)
          .pb(5)
          .flex_none()
          .items_center()
          .justify_between()
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(
                div()
                  .text_size(11.5)
                  .font_medium()
                  .text_color(t.dim)
                  .child('Tabs'),
              )
              .when(tabs.length > 0, (el) =>
                el.child(
                  div()
                    .text_color(t.dim)
                    .opacity(0.8)
                    .child(String(tabs.length)),
                ),
              ),
          ),
      )
      .child(
        v_flex()
          .id('vt-list')
          .flex_1()
          .min_h(0)
          .px(8)
          .pt(4)
          .gap(2)
          .pb(8)
          .overflow_y_scrollbar()
          .mode('always')
          .track_scroll(this.scroll)
          .on_size_change(({ height }, cx) => {
            if (height === this.listHeight) return
            this.listHeight = height
            if (active >= 0) {
              this.scroll.scroll_to_item(active)
              cx.notify()
            }
          })
          .children(
            tabs.map((tab) =>
              v_flex()
                .flex_none()
                .gap(2)
                .child(row(tab))
                .children(
                  (helpers.get(tab.id) ?? []).map((entry) =>
                    helperRow(tab, entry),
                  ),
                ),
            ),
          ),
      )
  }
}
