// The Tabs list's context menu, with TooDope's path, VS Code, and header actions.
import { View, div, svg, image } from 'gpui-kit'
import { v_flex, h_flex } from 'gpui-base'
import {
  run,
  props,
  closeOverlay,
  openOverlay,
  theme,
  shared,
  spaces,
} from 'herdr'

const TAB_SELECTION_KEY = 'toodope.tabs.selection'

function selectedIDs(space) {
  const stored = shared(TAB_SELECTION_KEY)
  if (!stored || stored.space !== space?.id || !Array.isArray(stored.ids))
    return []
  const valid = new Set((space.tabs ?? []).map((tab) => tab.id))
  return stored.ids.filter((id) => valid.has(id))
}

function items(p) {
  const space =
    spaces().find((item) => item.id === p?.space) ??
    spaces().find((item) => item.active)
  const tab = space?.tabs?.find((item) => item.id === p?.tabId)
  if (!space || !tab) return []

  const selected = selectedIDs(space)
  const multi = selected.includes(tab.id) && selected.length > 1
  const paths = {
    label: 'Copy path',
    command: 'toodope-workspace-status.copy-path',
    icon: 'copy',
  }
  const vscode = {
    label: 'Open in VS Code',
    command: 'toodope-workspace-status.open-vscode',
    icon: 'vscode',
  }

  if (multi)
    return [
      paths,
      vscode,
      {
        label: 'New tab',
        command: 'tab.new',
        args: { space: space.id },
        icon: 'plus',
      },
    ]

  return [
    {
      label: 'Rename',
      command: 'tab.rename',
      args: { id: tab.id },
      icon: 'square-pen',
    },
    {
      label: 'Rename tab & pane',
      action: 'rename-tab-pane',
      tabId: tab.id,
      icon: 'square-pen',
    },
    paths,
    vscode,
    {
      label: 'New tab',
      command: 'tab.new',
      args: { space: space.id },
      icon: 'plus',
    },
    {
      label: 'Close',
      command: 'tab.close',
      args: { id: tab.id },
      icon: 'x',
    },
  ]
}

function icon(item, t) {
  if (item.icon === 'vscode')
    return image('mods/toodope-spaces/vscode.svg').size(14).flex_none()
  const path =
    item.icon === 'copy'
      ? 'mods/toodope-spaces/copy.svg'
      : `mods/workspace-chrome/${item.icon}.svg`
  return svg(path).size(14).flex_none().text_color(t.muted)
}

export default class TabMenu extends View {
  init(_props, cx) {
    this.at = 0
    this.handle = cx.focus_handle()
    this.handle.focus()
  }

  choose(item, cx) {
    if (!item) return
    const p = props()
    closeOverlay(p?.overlay)
    if (item.action === 'rename-tab-pane') {
      const space =
        spaces().find((entry) => entry.id === p?.space) ??
        spaces().find((entry) => entry.active)
      const tab = space?.tabs?.find((entry) => entry.id === item.tabId)
      openOverlay({
        mod: 'toodope-rename-tab-pane',
        kind: 'dialog',
        width: 430,
        height: 240,
        props: {
          tabId: item.tabId,
          value: tab?.named ? tab.name : '',
        },
      })
      return
    }
    run(item.command, item.args)
  }

  render() {
    const t = theme()
    const list = items(props())
    this.at = Math.max(0, Math.min(this.at, Math.max(0, list.length - 1)))

    return v_flex()
      .id('toodope-tab-menu')
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((event, cx) => {
        if (event.key === 'down') this.at = (this.at + 1) % list.length
        else if (event.key === 'up')
          this.at = (this.at + list.length - 1) % list.length
        else if (event.key === 'enter') this.choose(list[this.at], cx)
        else if (event.key === 'escape') closeOverlay(props()?.overlay)
        else return
        cx.stop_propagation()
        cx.notify()
      })
      .children(
        list.map((item, index) =>
          h_flex()
            .id(`tm-${index}`)
            .h(31)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .text_color(t.foreground)
            .when(index === this.at, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .on_click((_event, cx) => this.choose(item, cx))
            .child(icon(item, t))
            .child(div().flex_1().child(item.label)),
        ),
      )
  }
}
