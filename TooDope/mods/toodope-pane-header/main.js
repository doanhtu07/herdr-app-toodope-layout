import { View, div, svg, image } from 'gpui-kit'
import { h_flex } from 'gpui-base'
import { panes, props, run, theme, home, spaces, notify, shared } from 'herdr'

function icon(p, size, color) {
  if (!p?.icon) return null

  return p.tint
    ? svg(p.icon).size(size).flex_none().text_color(color)
    : image(p.icon).w(size).h(size).flex_none()
}

function folder(cwd) {
  if (!cwd) return ''

  const h = home()
  return cwd === h
    ? '~'
    : cwd.startsWith(h + '/')
      ? '~' + cwd.slice(h.length)
      : cwd
}

// Any pane named "#Title" is a header pane, highlighted like its tab.
function isHeader(name) {
  return typeof name === 'string' && name.startsWith('#')
}

function mixHex(background, foreground, weight) {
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

// A program that paints its own background (a full-screen app, say) also tints
// the header, so the tab, header and program read as one surface.
function programInk(theme, background) {
  const rgb = [1, 3, 5].map((i) => parseInt(background.slice(i, i + 2), 16))
  const linear = (channel) => {
    const srgb = channel / 255
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  }
  const light =
    0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2])
  const ink = (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? 0 : 255
  const mix = (weight) =>
    '#' +
    rgb
      .map((channel) =>
        Math.round(channel + (ink - channel) * weight)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  const foreground = mix(1)
  return {
    ...theme,
    foreground,
    muted: foreground,
    dim: mix(0.78),
    hover: mix(0.12),
    input: mix(0.12),
    raised: mix(0.1),
    selected: mix(0.16),
    accent: foreground,
    working: foreground,
    blocked: foreground,
    done: foreground,
  }
}

function agentInstructions(address, pane, space, tab, cwd) {
  const context = [
    `pane ${pane}`,
    space?.name && `space "${space.name}"`,
    tab?.name && `tab "${tab.name}"`,
    cwd && `directory ${cwd}`,
  ]
    .filter(Boolean)
    .join(' · ')

  return [
    `This session runs in a herdr-core terminal. Your hc address is \`${address}\` (\`$HC_TERMINAL_ID\`); helpers report back with \`hc send ${address} ...\`. The Herdr app shows it as a pane, and terminals you start with \`hc run\` appear under you in its sidebar, where the user can peek at them.`,
    '',
    `You are in ${context}.`,
    '',
    'Before your first `hc` command this session, load the `/herdr-core` skill (it has you read `hc --skill`, the manual for this version). Preferences:',
    '',
    '- Delegate work to helper agents in hc terminals (`hc run --bg --name <name> --cwd <dir> claude "<task>"`), not built-in subagents, so the user can watch and steer them. Use a folder the helper already trusts (the repo, or your own cwd) so it does not stall on the trust prompt. Keep built-in subagents for quick lookups.',
    "- Run dev servers, watchers and other long-running processes with `hc run --bg --name <name> --cwd <repo> -- <command>`, never your shell tool's background mode, so the user can see them.",
    '- Run slow builds, test suites and CI watches the same way and wait with `hc wait`, not sleep or polling.',
    '- Name each terminal after what it runs. Leave dev servers running; remove finished one-off terminals once you have their result. Clean up only terminals you started.',
    '- For the Herdr window itself (layouts, keys, mods), read `herdr-app --skill`.',
  ].join('\n')
}

export default class PaneHeader extends View {
  init() {
    this.hovered = false
  }

  me() {
    return panes().find((p) => p.pane === props()?.pane)
  }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) =>
        s.bg(t.input).border(1).border_color(t.accent).text_color(t.foreground),
      )
      .on_click((_e, cx) => {
        cx.stop_propagation()
        run(command, args)
      })
      .child(svg(`mods/pane/${icon}.svg`).size(14))
  }

  copyButton(t, id, icon, label, onClick) {
    return div()
      .id(id)
      .flex_none()
      .w(20)
      .h(20)
      .flex()
      .items_center()
      .justify_center()
      .rounded(5)
      .text_color(t.dim)
      .tooltip(label)
      .cursor_pointer()
      .hover((s) =>
        s.bg(t.input).border(1).border_color(t.accent).text_color(t.foreground),
      )
      .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation()
        onClick(cx)
      })
      .child(svg(`mods/toodope-pane-header/${icon}.svg`).size(12))
  }

  render() {
    const base = theme()
    const p = this.me()
    if (!p) return div()
    const background = p.program_background
    const headerFill = isHeader(p.name)
      ? mixHex(background ?? base.background, base.done, 0.52)
      : null
    const t = headerFill
      ? programInk(base, headerFill)
      : background
        ? programInk(base, background)
        : base

    const name =
      p.name ||
      ((p.program?.agent || p.program?.shell) && p.program.name) ||
      p.title ||
      p.program?.name ||
      'shell'
    const pic = icon(p.program, 14, t.dim)
    const st = p.status
    const pane = p.pane
    const terminal = p.terminal
    const identifier = terminal ?? pane
    const space = spaces().find((s) => s.tabs?.some((tab) => tab.id === p.tab))
    const tab = space?.tabs?.find((item) => item.id === p.tab)
    // A green dot means this pane has a foreground process, not merely focus:
    // the same active terminals the tab bar and status footer count.
    const running =
      Boolean(terminal) &&
      Object.values(shared('space.activeTerminals') ?? {}).some((list) =>
        (Array.isArray(list) ? list : []).some(
          (item) => item.terminal === terminal,
        ),
      )
    const details = [
      ['Terminal ID', terminal],
      ['Pane ID', pane],
      ['Tab ID', p.tab],
      ['Tab', tab?.name],
      ['Space ID', space?.id],
      ['Space', space?.name],
      ['Program', p.program?.name],
      ['App', p.app],
      ['Directory', p.cwd],
      ['Branch', p.branch],
      ['Status', p.status],
    ]
      .filter(
        ([, value]) => value !== undefined && value !== null && value !== '',
      )
      .map(([label, value]) => `${label}: ${value}`)
      .join('\n')
    const identifierHint = terminal
      ? `Terminal ID: ${terminal}\nPane ID: ${pane}\nClick to copy all details`
      : `Pane ID: ${pane}\nClick to copy all details`

    return (
      h_flex()
        .id(`pane-head-${pane}`)
        .size_full()
        .px(14)
        .gap(8)
        .items_center()
        .when(Boolean(headerFill), (el) => el.bg(headerFill))
        .when(!headerFill && !background, (el) => el.bg(t.background))
        .when(!background, (el) => el.border_b(1).border_color(t.border))
        .text_size(12.5)
        .on_hover((hovered, cx) => {
          this.hovered = hovered
          cx.notify()
        })
        .on_click(() => run('pane.focus', { pane }))
        .when(Boolean(pic), (el) =>
          el.child(
            div()
              .flex_none()
              .opacity(p.focused || background ? 1 : 0.6)
              .child(pic),
          ),
        )
        // The same green dot the tab bar uses, shown while this pane has a
        // foreground process, between the program icon and the pane name.
        .when(running, (el) =>
          el.child(
            div()
              .id(`pane-active-${pane}`)
              .size(6)
              .flex_none()
              .rounded(3)
              .bg(t.ansi2)
              .tooltip('Foreground process running'),
          ),
        )
        .child(
          div()
            .flex_none()
            .truncate()
            .max_w(260)
            .font_medium()
            .text_color(p.focused || background ? t.foreground : t.muted)
            .child(name),
        )
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_color(t.dim)
            .child(p.branch ? `${folder(p.cwd)} · ${p.branch}` : folder(p.cwd)),
        )
        .when(st === 'working', (el) =>
          el.child(
            svg('mods/workspace-chrome/spinner.svg')
              .size(12)
              .flex_none()
              .text_color(t.working)
              .spin(900),
          ),
        )
        .when(st === 'blocked', (el) =>
          el.child(
            div()
              .flex_none()
              .px(6)
              .h(18)
              .flex()
              .items_center()
              .rounded(5)
              .bg(t.blocked + '26')
              .text_size(10.5)
              .font_semibold()
              .text_color(t.blocked)
              .child('Needs you'),
          ),
        )
        .when(st === 'done', (el) =>
          el.child(div().size(7).flex_none().rounded(4).bg(t.done)),
        )
        .when(this.hovered, (el) =>
          el
            .child(
              this.button(t, `ph-r-${pane}`, 'split-right', 'pane.split', {
                direction: 'right',
                pane,
              }),
            )
            .child(
              this.button(t, `ph-d-${pane}`, 'split-down', 'pane.split', {
                direction: 'down',
                pane,
              }),
            )
            .child(
              this.button(
                t,
                `ph-z-${pane}`,
                p.zoomed ? 'unzoom' : 'zoom',
                'pane.zoom',
                {
                  pane,
                },
              ),
            )
            .child(
              this.button(t, `ph-x-${pane}`, 'close', 'pane.close', { pane }),
            ),
        )
        .when(Boolean(terminal), (el) =>
          el.child(
            this.copyButton(
              t,
              `ph-instr-${pane}`,
              'agent-prompt',
              'Copy agent instructions',
              (cx) => {
                cx.write_to_clipboard(
                  agentInstructions(terminal, pane, space, tab, p.cwd),
                )
                notify({
                  title: 'Copied agent instructions',
                  body: identifier,
                  level: 'success',
                })
              },
            ),
          ),
        )
        .child(
          div()
            .id(`pane-id-${pane}`)
            .flex_none()
            .px(6)
            .h(20)
            .flex()
            .items_center()
            .rounded(5)
            .bg(t.selected)
            .text_size(10.5)
            .font_semibold()
            .text_color(t.foreground)
            .tooltip(identifierHint)
            .cursor_pointer()
            .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              cx.stop_propagation()
              cx.write_to_clipboard(details)
              notify({
                title: 'Copied pane details',
                body: identifier,
                level: 'success',
              })
            })
            .child(identifier),
        )
    )
  }
}
