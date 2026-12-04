import { View, div, svg, image } from 'gpui-kit'
import { h_flex, Scrollbar, ScrollHandle } from 'gpui-base'
import {
  spaces,
  panes,
  run,
  openOverlay,
  theme,
  window,
  shared,
  layout,
  settings,
} from 'herdr'

const TAB_DRAG_DELAY = 200
const TAB_DRAG_DISTANCE = 6
const TAB_HEIGHT = 35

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

function tabMoveIndex(tabs, sourceID, targetID, after) {
  const from = tabs.findIndex((tab) => tab.id === sourceID)
  const target = tabs.findIndex((tab) => tab.id === targetID)
  if (from < 0 || target < 0) return null

  const boundary = target + (after ? 1 : 0)
  const destination = boundary - (from < boundary ? 1 : 0)
  return destination === from ? null : destination + 1
}

function afterMiddle(event) {
  const x =
    event.local_position?.x ?? (event.position?.x ?? 0) - (event.bounds?.x ?? 0)
  return x > (event.bounds?.width ?? Infinity) / 2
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

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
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

function agentsIcon(t) {
  return div()
    .relative()
    .flex_none()
    .w(14)
    .h(14)
    .child(div().absolute().left(6).top(0).w(2).h(3).rounded_full().bg(t.ansi5))
    .child(
      div()
        .absolute()
        .left(2)
        .top(3)
        .w(10)
        .h(10)
        .rounded(3)
        .border(1)
        .border_color(t.ansi5)
        .bg(t.chrome),
    )
    .child(div().absolute().left(4).top(6).w(2).h(2).rounded_full().bg(t.ansi5))
    .child(div().absolute().left(8).top(6).w(2).h(2).rounded_full().bg(t.ansi5))
    .child(
      div().absolute().left(5).top(10).w(4).h(1).rounded_full().bg(t.ansi5),
    )
}

function find(node, id) {
  if (node?.id === id) return node

  for (const child of node?.children ?? []) {
    const found = find(child, id)
    if (found) return found
  }

  return null
}

export default class Tabs extends View {
  init() {
    this.drag = null
    this.ignoreClickUntil = 0
    this.panels = JSON.parse(localStorage.getItem('panels') ?? '{}')
    this.scroll = ScrollHandle.new()
    this.selected = undefined
    this.selectedIndex = -1
    this.rowWidth = undefined
  }

  beginTabDrag(tab, event, cx) {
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
    // Re-render now: other controls (the plus) check this.drag for hover styling
    // and must stop hovering before the drag passes its hold threshold.
    cx.notify()
  }

  dragReady(drag, point) {
    const distance = Math.hypot(point.x - drag.start.x, point.y - drag.start.y)
    return (
      Date.now() - drag.pressedAt >= TAB_DRAG_DELAY &&
      distance >= TAB_DRAG_DISTANCE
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

  finishTabDrag(tab, event, cx) {
    if (!this.drag) return
    cx.stop_propagation()
    this.hoverTab(tab, event, cx)
    this.commitTabDrag(tab.id, cx)
  }

  commitTabDrag(clickedID, cx) {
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

  cancelTabDrag(cx) {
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

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return

    const now = panel.hidden ? null : (body?.active ?? null)

    if (space.id !== this.space) {
      const first = this.space === undefined
      this.space = space.id
      this.pending = null

      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null,
          want = enabled.includes(stored) ? stored : null

        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 }

          if (want) {
            run('layout.select', { stack: 'panel-body', child: want })
            run('layout.show', { id: 'panel' })
          } else run('layout.hide', { id: 'panel' })

          return
        }
      }
    }

    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return
      this.pending = null
    }

    if (this.panels[space.id] === now) return
    this.panels[space.id] = now

    localStorage.setItem('panels', JSON.stringify(this.panels))
  }

  render() {
    const t = theme()
    const space = spaces().find((p) => p.active)
    const shown = space?.tabs ?? []
    const allPanes = panes()
    const activeCounts = shared('space.activeTabTerminalCounts') ?? {}
    const active = shown.findIndex((tab) => tab.active)
    const selected = shown[active]?.id
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected
      this.selectedIndex = active
      if (active >= 0) this.scroll.scroll_to_item(active)
    }
    // A full-screen program that paints its own background fills the sheet under
    // the active tab: the tab takes that color too, so it reads as part of the sheet.
    const onSheet = allPanes.filter((p) => p.tab === selected)
    const sheetColor = (
      onSheet.find((p) => p.zoomed) ??
      (onSheet.length === 1 ? onSheet[0] : null)
    )?.program_background
    const sheetInk = sheetColor && inkOn(sheetColor)
    const closeInk = sheetColor && mix(sheetColor, sheetInk, 0.78)
    const foot = (side) =>
      svg(`mods/toodope-tabs-active-dot/foot-${side}.svg`)
        .size(9)
        .absolute()
        .bottom(0)
        .text_color(sheetColor ?? t.background)

    const stop = (_e, cx) => cx.stop_propagation()

    const button = (id, label, action, dropLast = false) =>
      div()
        .id(id)
        .relative()
        .size(28)
        .py(2)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(6)
        .text_color(t.dim)
        .when(!(dropLast && this.drag), (el) =>
          el.hover((s) => s.bg(t.hover).text_color(t.foreground)),
        )
        .on_mouse_down('left', stop)
        .on_mouse_move((event, cx) => {
          if (dropLast && shown.length)
            this.hoverTab(
              shown.at(-1),
              { ...event, local_position: { x: Infinity } },
              cx,
            )
        })
        .on_mouse_up('left', (event, cx) => {
          if (!this.drag) return
          if (dropLast && shown.length) {
            const last = shown.at(-1)
            this.hoverTab(
              last,
              { ...event, local_position: { x: Infinity } },
              cx,
            )
            this.commitTabDrag(last.id, cx)
          } else this.cancelTabDrag(cx)
        })
        .on_click((event, cx) => {
          cx.stop_propagation()
          if (Date.now() < this.ignoreClickUntil) return
          action(event, cx)
        })
        .when(dropLast && this.drag?.active, (el) =>
          el.child(
            div()
              .absolute()
              .top(1)
              .left(1)
              .right(1)
              .bottom(1)
              .rounded(5)
              .border(1)
              .border_color(t.accent),
          ),
        )
        .child(label)

    const item = (c, i) => {
      const leadPane = lead(allPanes, c.id)
      const program = leadPane?.program

      const name = label(c, leadPane)
      const programSheet = c.active && sheetColor
      const ink = c.active ? (sheetInk ?? t.foreground) : t.muted

      const tab = h_flex()
        .id(`tab-${c.id}`)
        .relative()
        .h(TAB_HEIGHT)
        .px(13)
        .gap(7)
        .rounded_t(9)
        .items_center()
        .flex_none()
        .text_size(12.5)
        .when(c.active, (el) => el.bg(sheetColor ?? t.background).font_medium())
        .when(!programSheet && !this.drag?.active, (el) =>
          el.hover((s) => s.bg(t.hover)),
        )
        .text_color(ink)
        .when(this.drag?.active && this.drag.id === c.id, (el) =>
          el.opacity(0.35),
        )
        .on_mouse_down('left', (e, cx) => {
          this.beginTabDrag(c, e, cx)
        })
        .on_mouse_move((e, cx) => this.hoverTab(c, e, cx))
        .on_mouse_up('left', (e, cx) => this.finishTabDrag(c, e, cx))
        .on_mouse_down('right', (_e, cx) => {
          cx.stop_propagation()
          this.cancelTabDrag(cx)

          openOverlay({
            mod: 'menu',
            kind: 'popup',
            width: 200,
            props: { tab: 'tab', target: { id: c.id, space: space.id } },
          })
        })
        .when(Boolean(program?.icon), (el) =>
          el.child(
            div()
              .flex_none()
              .opacity(c.active ? 1 : 0.6)
              .child(
                program.tint
                  ? svg(program.icon).size(14).text_color(ink)
                  : image(program.icon).size(14),
              ),
          ),
        )
        .when((activeCounts[c.id] ?? 0) > 0, (el) =>
          el.child(
            div()
              .id(`active-terminal-${c.id}`)
              .size(6)
              .flex_none()
              .rounded(3)
              .bg(t.ansi2)
              .tooltip(
                `${activeCounts[c.id]} active terminal${activeCounts[c.id] === 1 ? '' : 's'}`,
              ),
          ),
        )
        .child(div().min_w(0).max_w(170).truncate().child(name))
        .when(c.zoomed, (el) =>
          el.child(
            svg('mods/pane/unzoom.svg')
              .size(12)
              .flex_none()
              .text_color(t.accent),
          ),
        )
        .when(c.status === 'working', (el) =>
          el.child(
            svg('mods/workspace-chrome/spinner.svg')
              .size(12)
              .flex_none()
              .text_color(t.working)
              .spin(900),
          ),
        )
        .when(c.status === 'blocked' || c.status === 'done', (el) =>
          el.child(div().size(6).rounded(3).bg(t[c.status])),
        )
        .when(c.active, (el) =>
          el.child(
            div()
              .id(`close-${c.id}`)
              .flex_none()
              .text_color(closeInk ?? t.dim)
              .hover((s) => s.text_color(ink))
              .on_mouse_down('left', stop)
              .on_mouse_up('left', (_e, cx) => this.cancelTabDrag(cx))
              .on_click((_e, cx) => {
                cx.stop_propagation()
                if (Date.now() < this.ignoreClickUntil) return
                run('tab.close', { id: c.id })
              })
              .child(svg('mods/pane/close.svg').size(12)),
          ),
        )
        .when(c.active, (el) =>
          el.child(
            div()
              .absolute()
              .top(1)
              .left(1)
              .right(1)
              .bottom(1)
              .rounded_t(8)
              .border(1)
              .border_color(t.accent),
          ),
        )
        .when(this.drag?.active && this.drag.target?.id === c.id, (el) =>
          el.child(
            div()
              .id(`drop-indicator-${c.id}`)
              .absolute()
              .top(2)
              .bottom(2)
              .w(2)
              .rounded(1)
              .bg(t.accent)
              .when(this.drag.target.after, (line) => line.right(-4))
              .when(!this.drag.target.after, (line) => line.left(-4)),
          ),
        )

      return h_flex()
        .id(`tab-slot-${c.id}`)
        .relative()
        .h(TAB_HEIGHT)
        .items_start()
        .flex_none()
        .when(c.active, (el) => el.px(9))
        .when(i <= active, (el) =>
          el.on_size_change((_size, cx) => {
            this.scroll.scroll_to_item(active)
            cx.notify()
          }),
        )
        .child(tab)
        .when(c.active, (el) => el.child(foot('left').left(0)))
        .when(c.active, (el) => el.child(foot('right').right(0)))
    }

    const root = layout(),
      sidebar = find(root, 'sidebar'),
      w = window()

    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding =
      w?.platform === 'macos' &&
      w.titlebar === 'none' &&
      !w.fullscreen &&
      root?.traffic_lights
        ? Math.max(
            10,
            (root.traffic_lights[0] + 64) / settings().zoom -
              (sidebar?.hidden ? 0 : (sidebar?.size?.px ?? 0)),
          )
        : 10

    const panel = find(root, 'panel'),
      body = find(root, 'panel-body')

    const enabled = find(root, 'agents') ? ['agents'] : []

    this.syncPanel(space, panel, body, enabled)

    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id

      return h_flex()
        .id(`panel-${id}`)
        .relative()
        .h(28)
        .px(9)
        .gap(6)
        .flex_none()
        .items_center()
        .rounded(7)
        .text_size(12.5)
        .when(on, (el) => el.bg(t.selected))
        .text_color(on ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover))
        .on_mouse_down('left', stop)
        .on_mouse_up('left', (_e, cx) => this.cancelTabDrag(cx))
        .on_click(() => {
          if (Date.now() < this.ignoreClickUntil) return
          if (on) run('layout.hide', { id: 'panel' })
          else {
            run('layout.select', { stack: 'panel-body', child: id })
            run('layout.show', { id: 'panel' })
          }
        })
        .child(icon ? svg(icon).size(14) : agentsIcon(t))
        .child(label)
    }

    return h_flex()
      .size_full()
      .min_w(0)
      .h_full()
      .pl(lightsPadding)
      .pr(12)
      .items_end()
      .on_size_change(({ width }, cx) => {
        if (width === this.rowWidth) return
        this.rowWidth = width
        cx.notify()
      })
      .on_mouse_move((event, cx) => this.movePointer(event, cx))
      .on_mouse_up('left', (_event, cx) => this.commitTabDrag(null, cx))
      .on_hover((hovered, cx) => {
        if (!hovered) this.cancelTabDrag(cx)
      })
      .when(Boolean(sidebar?.hidden), (el) =>
        el.child(
          h_flex()
            .h(TAB_HEIGHT)
            .flex_none()
            .items_center()
            .child(
              button(
                'restore-sidebar',
                svg('mods/workspace-chrome/sidebar.svg').size(15),
                () => {
                  run('layout.show', { id: 'sidebar' })
                  run('layout.hide', { id: 'sheet-left-margin' })
                },
              ),
            ),
        ),
      )
      .child(
        div()
          .relative()
          .flex_initial()
          .min_w(0)
          .h_full()
          .child(
            h_flex()
              .id('tab-scroll')
              .h_full()
              .min_w(0)
              .items_end()
              .pl(4)
              .pr(4)
              .overflow_x_scroll()
              .track_scroll(this.scroll)
              .on_size_change((_size, cx) => {
                if (active >= 0) {
                  this.scroll.scroll_to_item(active)
                  cx.notify()
                }
              })
              .children(shown.map(item)),
          )
          .when(shown.length > 0, (el) =>
            el.child(
              Scrollbar.horizontal('tab-scroll')
                .viewport_from_layout()
                .absolute()
                .top(6)
                .left(0)
                .right(0)
                .h(9),
            ),
          ),
      )
      .child(
        h_flex()
          .h(TAB_HEIGHT)
          .flex_none()
          .items_center()
          .child(
            button(
              'tab-new',
              svg('mods/workspace-chrome/plus.svg').size(15),
              () =>
                openOverlay({
                  mod: 'toodope-new-menu',
                  kind: 'popup',
                  width: 250,
                  height: 512,
                }),
              true,
            ),
          ),
      )
      .child(div().flex_1())
      .child(
        h_flex()
          .h(TAB_HEIGHT)
          .flex_none()
          .items_center()
          .when(enabled.includes('agents'), (el) =>
            el.child(panelButton('agents', 'Agents', null)),
          )
          .when(w?.buttons, (el) =>
            el.child(
              h_flex()
                .ml(16)
                .gap(8)
                .flex_none()
                .items_center()
                .child(
                  button(
                    'minimize',
                    w.platform === 'windows'
                      ? svg('mods/toodope-tabs-active-dot/win-min.svg').size(16)
                      : '−',
                    () => run('window.minimize'),
                  ),
                )
                .child(
                  button(
                    'maximize',
                    w.platform === 'windows'
                      ? svg(
                          `mods/toodope-tabs-active-dot/${w.maximized ? 'win-restore' : 'win-max'}.svg`,
                        ).size(16)
                      : '□',
                    () => run('window.maximize'),
                  ),
                )
                .child(
                  button(
                    'close-window',
                    w.platform === 'windows'
                      ? svg('mods/toodope-tabs-active-dot/win-close.svg').size(
                          16,
                        )
                      : svg('mods/pane/close.svg').size(13),
                    () => run('window.close'),
                  ),
                ),
            ),
          ),
      )
  }
}
