// A fuzzy picker for every space, tab, and pane. Type letters in order and the
// list ranks the best matches instead of looking for an exact substring. Quiet
// spaces stay listed, and every tab and pane gets a row, so a renamed pane is
// one keystroke away. Cmd+P and Ctrl+P open it (see keys.json).

import { View, div, image, svg } from 'gpui-kit'
import { h_flex, v_flex, InputState, Input } from 'gpui-base'
import {
  spaces,
  panes,
  focused,
  layoutOptions,
  run,
  theme,
  settings,
  props,
  closeOverlay,
  shared,
  setShared,
} from 'herdr'

const LIST_MAX = 480
const PAGE = 10

// Row heights by kind. Search results keep the same tree shape, so a tab row
// still sits under its space and a pane row under its tab. A space row is
// taller when it names its machine, and groups get a little air between them.
const HEIGHT = { tab: 32, pane: 40 }
const GROUP_GAP = 8

function rowHeight(row) {
  if (row.kind === 'space') return row.detail ? 44 : 36
  return HEIGHT[row.kind]
}

const MARK = {
  ansi6: '#22a99a',
  ansi3: '#e3814f',
  ansi4: '#5b8def',
  ansi5: '#8b7cf6',
  ansi2: '#3fae6a',
  ansi1: '#d9649a',
}
const PROJECT_COLORS = ['ansi6', 'ansi3', 'ansi4', 'ansi5', 'ansi2', 'ansi1']

// A space's avatar follows the Space marks option: a colored letter tile, or
// its emoji/color dot. Colors live in shared "space.colors", assigned the same
// way every TooDope mod assigns them.
function spaceColors() {
  const ids = new Set(spaces().map((space) => space.id))
  const kept = Object.fromEntries(
    Object.entries(shared('space.colors') ?? {}).filter(([id]) => ids.has(id)),
  )
  let changed =
    Object.keys(kept).length !==
    Object.keys(shared('space.colors') ?? {}).length

  for (const space of spaces()) {
    if (kept[space.id] || space.name === '~') continue
    const uses = (color) =>
      Object.values(kept).filter((value) => value === color).length
    kept[space.id] = PROJECT_COLORS.reduce((best, color) =>
      uses(color) < uses(best) ? color : best,
    )
    changed = true
  }

  if (changed) setShared('space.colors', kept)
  return kept
}

function spaceFill(t, color) {
  if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) return color
  return t[color ?? 'ansi6'] ?? t.accent
}

// Keep the whole leading emoji in the avatar (the same rule as the spaces list).
const EMOJI =
  /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u

function spaceLabel(name) {
  const emoji = EMOJI.exec(name)?.[0]
  return emoji ? name.slice(emoji.length).trimStart() : name
}

// Fuzzy score of `q` in `text`, with the matched positions; null: no match.
// Letters must appear in order. Word starts and consecutive runs score higher,
// so "hl" finds "herdr-layout" the way a Seamless-style fuzzy picker does.
function fuzzy(q, text) {
  const source = text ?? ''
  const lower = source.toLowerCase()
  let score = 0
  let at = 0
  let run = 0
  const hits = []

  for (const ch of q) {
    const index = lower.indexOf(ch, at)
    if (index < 0) return null

    const start = index === 0 || /[\s:.\-_/]/.test(lower[index - 1])
    run = index === at && hits.length ? run + 1 : 0
    score += 1 + (start ? 6 : 0) + run * 3 - Math.min(index - at, 6) * 0.3
    hits.push(index)
    at = index + ch.length
  }

  return { score: score - source.length * 0.02, hits }
}

function folder(cwd) {
  if (!cwd) return ''
  return cwd.replace(/\/+$/, '').split('/').pop() ?? cwd
}

// Same cleanup the tab bar and pane header use: drop a status glyph but keep a
// leading bracket or quote.
function cleanTitle(value) {
  return (value ?? '')
    .replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, '')
    .replace(/^\[ [!.] \] /, '')
    .trim()
}

function paneTitle(pane) {
  if (pane.name) return pane.name
  if (pane.program?.agent || pane.program?.shell) return pane.program.name

  const title = cleanTitle(pane.title)
  const path = /^[~/]|^[A-Za-z]:\\/.test(
    (pane.title ?? '').replace(/^[^\p{L}\p{N}~/]+/u, ''),
  )

  return (title && !path ? title : pane.program?.name) || 'Pane'
}

function paneDetail(pane) {
  return [folder(pane.cwd), pane.branch].filter(Boolean).join(' · ')
}

// A tab someone named keeps that name; an unnamed tab follows its agent's live
// title, as the Tabs list does.
function tabLabel(tab, lead) {
  const program = lead?.program?.name
  const base = tab.named ? tab.name : (program ?? 'Terminal')
  if (!lead?.program?.agent) return base

  const live = cleanTitle(lead.title)
  const path = /^[~/]|^[A-Za-z]:\\/.test(
    (lead.title ?? '').replace(/^[^\p{L}\p{N}~/]+/u, ''),
  )
  const telling =
    live &&
    live !== lead.terminal &&
    live !== program &&
    !path &&
    !live.includes('@') &&
    live.toLowerCase() !== lead.program.key

  return (tab.name === program || !tab.named) && telling ? live : base
}

function leadPane(all, tab) {
  const mine = all.filter((pane) => pane.tab === tab)
  return (
    mine.find((pane) => pane.focused) ??
    mine.find((pane) => pane.program?.agent) ??
    mine[0]
  )
}

function programIcon(program, size, color) {
  if (!program?.icon) return null
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(color)
    : image(program.icon).w(size).h(size).flex_none()
}

function statusMark(t, status) {
  if (status === 'working')
    return svg('mods/workspace-chrome/spinner.svg')
      .size(12)
      .flex_none()
      .text_color(t.working)
      .spin(900)
  if (status === 'blocked' || status === 'done')
    return div()
      .size(6)
      .flex_none()
      .rounded(3)
      .bg(t[status])
      .tooltip(status === 'blocked' ? 'Needs you' : 'Finished')
  return null
}

export default class Picker extends View {
  init(_props, cx) {
    this.query = ''
    this.at = null
    this.scroll = 0
    this.maxScroll = 0
    this.listHeight = null

    this.input = InputState.new({
      placeholder: 'Go to a space, tab, or pane…',
    })
    this.input.on('change', (_event, cx) => {
      this.query = this.input.value()
      this.at = null
      this.scroll = 0
      cx.notify()
    })
    this.input.on('submit', (_event, cx) => {
      this.go(this.rows()[this.at], cx)
    })
    this.input.focus()
    cx.timer.after(600, () => this.input.focus())

    this.handle = cx.focus_handle()
  }

  close() {
    closeOverlay(props()?.overlay)
  }

  // Every space, tab, and pane. An empty query keeps the natural tree order;
  // a query filters and ranks each level by its best match, while a matching
  // space or tab keeps its children visible so the context is still readable.
  rows() {
    const q = this.query.trim().toLowerCase().replace(/\s+/g, '')
    const all = panes()
    const colors = spaceColors()

    const groups = spaces().map((space) => {
      const color = colors[space.id] ?? PROJECT_COLORS[0]
      const avatar = EMOJI.exec(space.name)?.[0]
      const label = spaceLabel(space.name)
      const spaceRow = {
        kind: 'space',
        key: `space-${space.id}`,
        space,
        label,
        emoji: avatar,
        color,
        detail: space.machine ?? '',
        // Search only what someone can see on the row and its family rows, so a
        // match never looks arbitrary. Hidden paths and titles would otherwise
        // keep whole groups that show no highlighted letter.
        search: [space.name, space.machine].filter(Boolean).join(' '),
      }

      const tabs = space.tabs.map((tab) => {
        const mine = all.filter((pane) => pane.tab === tab.id)
        const lead = leadPane(all, tab)
        const label = tabLabel(tab, lead)
        const tabRow = {
          kind: 'tab',
          key: `tab-${tab.id}`,
          space,
          tab,
          lead,
          label,
          search: [space.name, label].filter(Boolean).join(' '),
        }

        const paneRows = mine.map((pane) => {
          const label = paneTitle(pane)
          return {
            kind: 'pane',
            key: `pane-${pane.pane}`,
            space,
            tab,
            pane,
            label,
            detail: paneDetail(pane),
            search: [space.name, tabLabel(tab, lead), label, paneDetail(pane)]
              .filter(Boolean)
              .join(' '),
          }
        })

        return { tab, row: tabRow, panes: paneRows }
      })

      return { space, row: spaceRow, tabs }
    })

    if (!q) {
      const rows = []
      for (const group of groups) {
        rows.push(group.row)
        for (const tab of group.tabs) {
          rows.push(tab.row)
          rows.push(...tab.panes)
        }
      }
      return rows
    }

    const match = (row) => {
      const label = fuzzy(q, row.label)
      const detail = row.detail ? fuzzy(q, row.detail) : null
      const context = fuzzy(q, row.search)

      if (!label && !detail && !context) return null

      return {
        score: Math.max(
          label ? label.score : -Infinity,
          detail ? detail.score - 3 : -Infinity,
          context ? context.score - 6 : -Infinity,
        ),
        hits: label?.hits ?? null,
        detailHits: !label && detail ? detail.hits : null,
        matched: true,
      }
    }

    const kept = []
    for (const group of groups) {
      const spaceMatch = match(group.row)

      const tabs = []
      for (const item of group.tabs) {
        const tabMatch = match(item.row)
        const matchedPanes = []
        for (const pane of item.panes) {
          const paneMatch = match(pane)
          if (paneMatch) matchedPanes.push({ ...pane, ...paneMatch })
        }

        if (!tabMatch && !matchedPanes.length) continue

        matchedPanes.sort((a, b) => b.score - a.score)
        tabs.push({
          ...item,
          row: tabMatch ? { ...item.row, ...tabMatch } : item.row,
          panes: matchedPanes,
          score: Math.max(
            tabMatch ? tabMatch.score : -Infinity,
            matchedPanes[0]?.score ?? -Infinity,
          ),
        })
      }

      if (!spaceMatch && !tabs.length) continue

      tabs.sort((a, b) => b.score - a.score)
      kept.push({
        ...group,
        row: spaceMatch ? { ...group.row, ...spaceMatch } : group.row,
        tabs,
        score: Math.max(
          spaceMatch ? spaceMatch.score : -Infinity,
          tabs[0]?.score ?? -Infinity,
        ),
      })
    }

    kept.sort((a, b) => b.score - a.score)
    const rows = []
    for (const group of kept) {
      rows.push(group.row)
      for (const tab of group.tabs) {
        rows.push(tab.row)
        rows.push(...tab.panes)
      }
    }
    return rows
  }

  opening(rows) {
    const current = focused()
    const space = spaces().find((item) => item.active)
    const tab = space?.tabs.find((item) => item.active)
    const tabID = current?.tab ?? tab?.id
    const mine = panes().filter((pane) => pane.tab === tabID)
    const paneID =
      current?.pane ?? (mine.find((pane) => pane.focused) ?? mine[0])?.pane

    let index = paneID
      ? rows.findIndex((row) => row.kind === 'pane' && row.pane.pane === paneID)
      : -1

    if (index < 0)
      index = rows.findIndex(
        (row) => row.kind === 'tab' && row.tab.id === tabID,
      )
    if (index < 0)
      index = rows.findIndex((row) => row.kind === 'space' && row.space.active)

    return Math.max(0, index)
  }

  firstMatch(rows) {
    return Math.max(
      0,
      rows.findIndex((row) => row.matched),
    )
  }

  go(row) {
    if (!row) return
    this.close()

    if (!row.space.active) run('space.select', { id: row.space.id })
    if (row.kind === 'tab') run('tab.select', { id: row.tab.id })
    if (row.kind === 'pane') {
      if (!row.tab.active) run('tab.select', { id: row.tab.id })
      run('pane.focus', { pane: row.pane.pane })
    }
  }

  // Draw a label with the fuzzy hits in the accent color. Indices refer to the
  // original string, so only the matched letters light up.
  marked(t, text, hits, ink, selected, size = 12.5) {
    const base = ink ?? (selected ? t.foreground : t.muted)
    if (!hits?.length)
      return div().truncate().text_size(size).text_color(base).child(text)

    const lit = new Set(hits)
    const parts = []
    let buffer = ''
    let hot = false

    for (let index = 0; index < text.length; index++) {
      const on = lit.has(index)
      if (on !== hot && buffer) {
        parts.push([buffer, hot])
        buffer = ''
      }
      hot = on
      buffer += text[index]
    }
    if (buffer) parts.push([buffer, hot])

    return h_flex()
      .min_w(0)
      .overflow_hidden()
      .text_size(size)
      .children(
        parts.map(([part, on]) =>
          div()
            .text_color(on ? t.accent : base)
            .when(on, (element) => element.font_semibold())
            .child(part.replace(/ /g, '\u00a0')),
        ),
      )
  }

  keycap(t, key, label) {
    return h_flex()
      .gap(6)
      .items_center()
      .text_size(11)
      .text_color(t.dim)
      .child(
        div()
          .px(6)
          .py(3)
          .rounded(5)
          .border_1()
          .border_color(t.border)
          .bg(t.raised)
          .text_color(t.muted)
          .child(key),
      )
      .child(label)
  }

  render() {
    const t = theme()
    const all = spaces()
    const rows = this.rows()

    if (!rows.length) {
      this.at = null
    } else if (this.at === null) {
      this.at = this.query.trim() ? this.firstMatch(rows) : this.opening(rows)
    }
    this.at = Math.max(0, Math.min(this.at ?? 0, rows.length - 1))

    const tops = []
    let y = 0
    rows.forEach((row, index) => {
      if (index > 0 && row.kind === 'space') y += GROUP_GAP
      tops.push(y)
      y += rowHeight(row)
    })
    const total = y
    const natural = Math.min(LIST_MAX, total)

    // The popup can be shorter than the list wants, and flex shrinks the list
    // below the height it asked for. Measure what it got, so scrolling agrees
    // with the pixels on screen.
    const height = Math.min(natural, this.listHeight ?? natural)
    const fixed = total > height

    this.maxScroll = Math.max(0, total - height)
    if (fixed && rows.length) {
      const start = tops[this.at]
      const end = start + rowHeight(rows[this.at])
      if (start < this.scroll) this.scroll = start
      if (end > this.scroll + height) this.scroll = end - height
    }
    this.scroll = Math.max(0, Math.min(this.scroll, this.maxScroll))

    const place = (element, index) =>
      fixed
        ? element
            .absolute()
            .left(0)
            .right(0)
            .top(tops[index] - this.scroll)
            .bottom(
              height - (tops[index] + rowHeight(rows[index]) - this.scroll),
            )
        : element.flex_none().h(rowHeight(rows[index]))

    const visible = (index) =>
      !fixed ||
      (tops[index] + rowHeight(rows[index]) > this.scroll &&
        tops[index] < this.scroll + height)

    const row = (item, index) => {
      const selected = index === this.at
      const firstInGroup = item.kind === 'space' && index > 0

      const chrome = (element) =>
        element
          .id(`tp-${item.key}`)
          .mx(4)
          .px(10)
          .gap(9)
          .items_center()
          .rounded(8)
          .cursor_pointer()
          .text_size(12.5)
          .when(firstInGroup, (line) => line.border_t(1).border_color(t.border))
          .when(selected, (fill) => fill.bg(t.selected))
          .hover((fill) => fill.bg(t.hover))
          .on_click(() => this.go(item))

      if (item.kind === 'space') {
        const letters = layoutOptions().space_marks === 'letter'
        const active = item.space.active
        const fill = letters
          ? (MARK[item.color] ?? spaceFill(t, item.color))
          : spaceFill(t, item.color)
        const mark = statusMark(t, item.space.status)

        return chrome(h_flex())
          .text_color(active ? t.foreground : t.muted)
          .when(active, (element) => element.font_medium())
          .child(
            letters
              ? h_flex()
                  .size(20)
                  .flex_none()
                  .rounded(6)
                  .bg(fill)
                  .items_center()
                  .justify_center()
                  .text_size(11)
                  .font_bold()
                  .text_color('#ffffff')
                  .child(item.emoji ?? [...item.label][0]?.toUpperCase() ?? '?')
              : h_flex()
                  .size(20)
                  .flex_none()
                  .items_center()
                  .justify_center()
                  .when(Boolean(item.emoji), (element) =>
                    element.child(div().text_size(14).child(item.emoji)),
                  )
                  .when(!item.emoji, (element) =>
                    element.child(div().size(9).rounded(3).bg(fill)),
                  ),
          )
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .gap(2)
              .child(this.marked(t, item.label, item.hits, undefined, selected))
              .when(Boolean(item.detail), (element) =>
                element.child(
                  this.marked(
                    t,
                    item.detail,
                    item.detailHits,
                    t.dim,
                    selected,
                    10.8,
                  ),
                ),
              ),
          )
          .when(active, (element) =>
            element.child(
              div()
                .px(7)
                .py(3)
                .rounded(5)
                .bg(t.raised)
                .text_size(9.5)
                .font_semibold()
                .text_color(t.accent)
                .child('CURRENT'),
            ),
          )
          .when(Boolean(mark), (element) => element.child(mark))
      }

      if (item.kind === 'tab') {
        const active = item.tab.active
        const icon = programIcon(item.lead?.program, 14, t.muted)
        const mark = statusMark(t, item.tab.status)

        return chrome(h_flex())
          .pl(30)
          .text_color(active ? t.foreground : t.muted)
          .when(active, (element) => element.font_medium())
          .when(Boolean(icon), (element) => element.child(icon))
          .when(!icon, (element) =>
            element.child(
              svg('mods/workspace-chrome/terminal.svg')
                .size(13)
                .flex_none()
                .text_color(t.dim),
            ),
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .child(
                this.marked(t, item.label, item.hits, undefined, selected),
              ),
          )
          .when(active, (element) =>
            element.child(div().size(5).flex_none().rounded(3).bg(t.accent)),
          )
          .when(Boolean(mark), (element) => element.child(mark))
      }

      const active = item.pane.focused
      const icon = programIcon(item.pane.program, 13, t.muted)
      const mark = statusMark(t, item.pane.status)

      return chrome(h_flex())
        .pl(54)
        .text_color(active ? t.foreground : t.muted)
        .when(active, (element) => element.font_medium())
        .when(Boolean(icon), (element) => element.child(icon))
        .when(!icon, (element) =>
          element.child(div().size(5).flex_none().rounded(3).bg(t.dim)),
        )
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .gap(2)
            .child(this.marked(t, item.label, item.hits, undefined, selected))
            .when(Boolean(item.detail), (element) =>
              element.child(
                this.marked(
                  t,
                  item.detail,
                  item.detailHits,
                  t.dim,
                  selected,
                  10.8,
                ),
              ),
            ),
        )
        .when(active, (element) =>
          element.child(div().size(5).flex_none().rounded(3).bg(t.accent)),
        )
        .when(Boolean(mark), (element) => element.child(mark))
    }

    const list = []
    rows.forEach((item, index) => {
      if (visible(index)) list.push(place(row(item, index), index))
    })

    const tabCount = all.reduce((sum, space) => sum + space.tabs.length, 0)
    const paneCount = panes().length

    return v_flex()
      .id('toodope-picker')
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(18)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .on_key_down((event, cx) => {
        const key = event.key
        if (key === 'escape') return this.close()
        if (!rows.length) return

        // Stops at the ends: wrapping would jump out of sight.
        if (key === 'down') this.at = Math.min(this.at + 1, rows.length - 1)
        else if (key === 'up') this.at = Math.max(this.at - 1, 0)
        else if (key === 'pagedown')
          this.at = Math.min(this.at + PAGE, rows.length - 1)
        else if (key === 'pageup') this.at = Math.max(this.at - PAGE, 0)
        else if (key === 'home') this.at = 0
        else if (key === 'end') this.at = rows.length - 1
        else return

        cx.stop_propagation()
        cx.notify()
      })
      .child(
        h_flex()
          .items_center()
          .child(
            v_flex()
              .flex_1()
              .gap(2)
              .child(
                div()
                  .text_size(15)
                  .font_semibold()
                  .text_color(t.foreground)
                  .child('Go to…'),
              )
              .child(
                div()
                  .text_size(10.8)
                  .text_color(t.dim)
                  .child(
                    `${all.length} ${
                      all.length === 1 ? 'space' : 'spaces'
                    } · ${tabCount} ${tabCount === 1 ? 'tab' : 'tabs'} · ${
                      paneCount
                    } ${paneCount === 1 ? 'pane' : 'panes'}`,
                  ),
              ),
          )
          .child(
            div()
              .id('tp-esc')
              .px(6)
              .py(2)
              .rounded(5)
              .text_size(11)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => this.close())
              .child('Esc'),
          ),
      )
      .child(
        h_flex()
          .h(36)
          .flex_none()
          .px(10)
          .gap(8)
          .items_center()
          .rounded(9)
          .border_1()
          .border_color(t.accent)
          .bg(t.background)
          .child(
            svg('mods/workspace-chrome/search.svg').size(15).text_color(t.dim),
          )
          .child(
            Input.new(this.input)
              .flex_1()
              .h_full()
              .text_size(12.8)
              .text_color(t.foreground),
          ),
      )
      .child(
        rows.length
          ? div()
              .id('tp-rows')
              .relative()
              .mb(2)
              .h(natural)
              .min_h(0)
              .on_size_change((size, cx) => {
                const seen = Math.round(size.height / settings().zoom)

                if (seen !== this.listHeight) {
                  this.listHeight = seen
                  cx.notify()
                }
              })
              .when(fixed, (element) => element.overflow_hidden())
              .on_scroll_wheel((event, cx) => {
                this.scroll = Math.max(
                  0,
                  Math.min(this.scroll - event.delta.y, this.maxScroll),
                )
                // The selection follows the wheel so the next frame does not
                // scroll it back out of view.
                while (this.at < rows.length - 1 && tops[this.at] < this.scroll)
                  this.at++
                while (
                  this.at > 0 &&
                  tops[this.at] + rowHeight(rows[this.at]) >
                    this.scroll + height
                )
                  this.at--
                cx.notify()
              })
              .children(fixed ? list : [v_flex().children(list)])
          : div()
              .px(16)
              .py(14)
              .text_size(13)
              .text_color(t.dim)
              .child(
                this.query
                  ? `Nothing matches “${this.query}”.`
                  : 'No spaces yet.',
              ),
      )
      .child(
        h_flex()
          .gap(16)
          .items_center()
          .children([
            this.keycap(t, '↑ ↓', 'Navigate'),
            this.keycap(t, 'Enter', 'Open'),
            this.keycap(t, 'Esc', 'Close'),
          ]),
      )
  }
}
