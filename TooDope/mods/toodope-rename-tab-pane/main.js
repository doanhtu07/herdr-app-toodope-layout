// Rename tab & pane: enter a name and rename a tab and its first pane together.
import { View, div } from 'gpui-kit'
import { v_flex, h_flex, InputState, Input } from 'gpui-base'
import { run, props, closeOverlay, theme, panes } from 'herdr'

function cleanName(value) {
  return (value ?? '').trim()
}

export default class RenameTabPane extends View {
  init(_props, cx) {
    this.tabId = props()?.tabId ?? null
    this.text = props()?.value ?? ''
    this.input = InputState.new({
      value: this.text,
      placeholder: 'Tab and pane name',
    })
    if (this.text)
      this.input.set_selected_range({ start: 0, end: this.text.length })

    this.input.on('change', (_event, cx) => {
      this.text = this.input.value()
      cx.notify()
    })
    this.input.on('submit', () => this.submit())

    this.inputFocused = true
    this.input.on('focus', (_event, cx) => {
      this.inputFocused = true
      cx.notify()
    })
    this.input.on('blur', (_event, cx) => {
      this.inputFocused = false
      cx.notify()
    })
    this.input.focus()
    cx.timer.after(600, () => this.input.focus())
    this.handle = cx.focus_handle()
  }

  submit() {
    const name = cleanName(this.text)
    if (!name || !this.tabId) return

    const firstPane = panes().find((pane) => pane.tab === this.tabId)
    closeOverlay(props()?.overlay)
    run('tab.rename', { id: this.tabId, name })
    if (firstPane) run('pane.rename', { pane: firstPane.pane, name })
  }

  render() {
    const t = theme()
    const name = cleanName(this.text)

    const button = (id, text, primary, action) =>
      h_flex()
        .id(id)
        .h(32)
        .px(14)
        .items_center()
        .rounded(8)
        .border(1)
        .border_color(primary ? t.solid : t.input)
        .bg(primary ? t.solid : t.raised)
        .text_color(primary ? t.solid_foreground : t.foreground)
        .text_size(12.5)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.opacity(0.88))
        .on_click(action)
        .child(text)

    return v_flex()
      .id('rename-tab-pane')
      .track_focus(this.handle)
      .on_key_down((event, cx) => {
        if (event.key === 'escape') {
          closeOverlay(props()?.overlay)
          cx.stop_propagation()
        }
      })
      .w_full()
      .min_h(0)
      .p(18)
      .bg(t.popover)
      .text_color(t.foreground)
      .child(
        h_flex()
          .items_center()
          .child(
            div()
              .flex_1()
              .text_size(15)
              .font_semibold()
              .child('Rename tab & pane'),
          )
          .child(div().text_size(11).text_color(t.dim).child('Esc')),
      )
      .child(div().pt(16).pb(7).text_size(11.5).text_color(t.dim).child('Name'))
      .child(
        Input.new(this.input)
          .h(36)
          .px(10)
          .rounded(9)
          .border(1)
          .border_color(this.inputFocused ? t.accent : t.input)
          .bg(t.background)
          .text_size(12.8)
          .text_color(t.foreground),
      )
      .child(
        div()
          .pt(6)
          .text_size(11.5)
          .text_color(t.dim)
          .child(
            'Renames the tab and its first pane. Names starting with # mark a header.',
          ),
      )
      .child(
        h_flex()
          .pt(20)
          .gap(8)
          .justify_end()
          .child(
            button('rtp-cancel', 'Cancel', false, () =>
              closeOverlay(props()?.overlay),
            ),
          )
          .child(
            div()
              .when(!name, (el) => el.opacity(0.4))
              .child(button('rtp-save', 'Save', true, () => this.submit())),
          ),
      )
  }
}
