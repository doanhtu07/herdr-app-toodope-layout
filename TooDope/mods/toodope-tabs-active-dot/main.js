import { View, div, svg } from 'gpui-kit'
import { h_flex } from 'gpui-base'
import {
  spaces,
  panes,
  shared,
  run,
  openOverlay,
  theme,
  window,
  layout,
  settings,
} from 'herdr'

const PANE_HISTORY_KEY = 'pane.navigation'

function paneHistory() {
  try {
    const sharedHistory = shared(PANE_HISTORY_KEY)
    const stored =
      sharedHistory && typeof sharedHistory === 'object'
        ? sharedHistory
        : JSON.parse(localStorage.getItem(PANE_HISTORY_KEY) ?? 'null')

    const entries = Array.isArray(stored?.entries)
      ? stored.entries.filter((id) => typeof id === 'string')
      : []

    const requestedIndex = Number.isInteger(stored?.index)
      ? stored.index
      : entries.length - 1

    const index = entries.length
      ? Math.max(0, Math.min(requestedIndex, entries.length - 1))
      : -1

    return { entries, index }
  } catch {
    return { entries: [], index: -1 }
  }
}

// Whether Back or Forward has a pane to land on, using the history the status
// mod keeps while it records focus.
function historyTarget(history, ids, delta) {
  for (
    let index = history.index + delta;
    index >= 0 && index < history.entries.length;
    index += delta
  )
    if (ids.has(history.entries[index])) return index
  return null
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

export default class TabBar extends View {
  init() {
    const stored = localStorage.getItem('panel.view')
    this.known = stored !== null
    this.panelView = null
    if (stored !== null) {
      try {
        this.panelView = JSON.parse(stored)
      } catch {
        this.panelView = null
      }
    }
    this.space = undefined
    this.pending = null
  }

  rememberPanel(view) {
    if (this.panelView === view) return
    this.panelView = view
    localStorage.setItem('panel.view', JSON.stringify(view))
  }

  // The right column's open/closed state and Tabs/Agents view are global:
  // opening it in one space shows the same view after switching spaces.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return

    const now = panel.hidden ? null : (body?.active ?? null)
    const want = enabled.includes(this.panelView) ? this.panelView : null

    if (!this.known) {
      this.known = true
      this.space = space.id
      this.rememberPanel(enabled.includes(now) ? now : null)
      return
    }

    if (space.id !== this.space) {
      this.space = space.id
      this.pending = null

      if (want !== now) {
        this.pending = { want, until: Date.now() + 1000 }

        if (want) {
          run('layout.select', { stack: 'panel-body', child: want })
          run('layout.show', { id: 'panel' })
        } else run('layout.hide', { id: 'panel' })

        return
      }
    }

    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return
      this.pending = null
    }

    this.rememberPanel(now)
  }

  render() {
    const t = theme()
    const space = spaces().find((item) => item.active)
    const stop = (_e, cx) => cx.stop_propagation()

    const button = (id, label, action) =>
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
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down('left', stop)
        .on_click(action)
        .child(label)

    // Back and Forward walk the panes the status mod has seen focused.
    const paneIDs = new Set(panes().map((pane) => pane.pane))
    const paneVisits = paneHistory()
    const paneTarget = (delta) => historyTarget(paneVisits, paneIDs, delta)

    const navButton = (id, icon, label, enabled, action) =>
      div()
        .id(id)
        .size(28)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(6)
        .text_color(t.dim)
        .when(enabled, (el) =>
          el.hover((s) => s.bg(t.hover).text_color(t.foreground)),
        )
        .when(!enabled, (el) => el.opacity(0.35))
        .tooltip(label)
        .on_mouse_down('left', stop)
        .on_click(() => {
          if (enabled) action()
        })
        .child(svg(icon).size(15))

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

    const enabled = ['tab-list', 'agents'].filter((id) => find(root, id))

    this.syncPanel(space, panel, body, enabled)

    // Tabs and Agents are the right column's two views.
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
        .on_click(() => {
          if (on) run('layout.hide', { id: 'panel' })
          else {
            run('layout.select', { stack: 'panel-body', child: id })
            run('layout.show', { id: 'panel' })
          }
        })
        .child(icon)
        .child(label)
    }

    return h_flex()
      .size_full()
      .min_w(0)
      .h_full()
      .pl(lightsPadding)
      .pr(12)
      .items_center()
      .when(Boolean(sidebar?.hidden), (el) =>
        el.child(
          h_flex()
            .h(28)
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
        h_flex()
          .h(28)
          .gap(2)
          .flex_none()
          .items_center()
          .child(
            navButton(
              'pane-history-back',
              'mods/workspace-chrome/chevron-left.svg',
              'Back to previous pane',
              paneTarget(-1) !== null,
              () => run('toodope-workspace-status.navigate-back'),
            ),
          )
          .child(
            navButton(
              'pane-history-forward',
              'mods/workspace-chrome/chevron-right.svg',
              'Forward to next pane',
              paneTarget(1) !== null,
              () => run('toodope-workspace-status.navigate-forward'),
            ),
          ),
      )
      .child(
        h_flex()
          .h(28)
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
            ),
          ),
      )
      .child(div().flex_1())
      .child(
        h_flex()
          .h(28)
          .gap(4)
          .flex_none()
          .items_center()
          .when(enabled.includes('tab-list'), (el) =>
            el.child(
              panelButton(
                'tab-list',
                'Tabs',
                svg('mods/toodope-vertical-tabs/tabs.svg').size(14),
              ),
            ),
          )
          .when(enabled.includes('agents'), (el) =>
            el.child(panelButton('agents', 'Agents', agentsIcon(t))),
          ),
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
                  ? svg('mods/toodope-tabs-active-dot/win-close.svg').size(16)
                  : svg('mods/pane/close.svg').size(13),
                () => run('window.close'),
              ),
            ),
        ),
      )
  }
}
