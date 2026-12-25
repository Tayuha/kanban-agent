import { For, Show, createEffect, createSignal } from "solid-js"
import { useApp } from "../context.tsx"
import { Icon, type IconName } from "../ui/icons.tsx"

export type PaletteCommand = {
  id: string
  label: string
  keywords?: string
  icon?: IconName
  shortcut?: string
  disabled?: boolean
  run(): void
}

export function CommandPalette(props: {
  commands: readonly PaletteCommand[]
  onClose(): void
}) {
  const app = useApp()
  const [query, setQuery] = createSignal("")
  const [active, setActive] = createSignal(0)
  let inputRef: HTMLInputElement | undefined

  const filtered = () => {
    const q = query().trim().toLowerCase()
    return props.commands
      .filter((cmd) => !cmd.disabled)
      .filter((cmd) => !q || `${cmd.label} ${cmd.keywords ?? ""}`.toLowerCase().includes(q))
  }

  createEffect(() => {
    filtered()
    setActive(0)
  })

  createEffect(() => {
    queueMicrotask(() => inputRef?.focus())
  })

  const runCommand = (cmd: PaletteCommand | undefined) => {
    if (!cmd) return
    props.onClose()
    cmd.run()
  }

  return (
    <div
      class="kb-modal-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) props.onClose()
      }}
    >
      <div class="kb-palette" role="dialog" aria-modal="true" aria-label={app.t("command.palette")}>
        <div class="kb-palette-head">
          <Icon name="search" size="small" />
          <input
            ref={inputRef}
            type="text"
            class="kb-palette-input"
            placeholder={app.t("command.palette.placeholder")}
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              const items = filtered()
              if (event.key === "Escape") {
                event.preventDefault()
                props.onClose()
              } else if (event.key === "ArrowDown") {
                event.preventDefault()
                setActive((i) => Math.min(items.length - 1, i + 1))
              } else if (event.key === "ArrowUp") {
                event.preventDefault()
                setActive((i) => Math.max(0, i - 1))
              } else if (event.key === "Enter") {
                event.preventDefault()
                runCommand(items[active()])
              }
            }}
          />
          <kbd class="kb-palette-kbd">Esc</kbd>
        </div>
        <div class="kb-palette-list" role="listbox">
          <Show
            when={filtered().length > 0}
            fallback={<div class="kb-palette-empty">{app.t("command.palette.empty")}</div>}
          >
            <For each={filtered()}>
              {(cmd, index) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={index() === active()}
                  class="kb-palette-item"
                  data-active={index() === active() ? "true" : undefined}
                  onMouseEnter={() => setActive(index())}
                  onClick={() => runCommand(cmd)}
                >
                  <Show when={cmd.icon}>
                    <Icon name={cmd.icon!} size="small" />
                  </Show>
                  <span class="kb-palette-label">{cmd.label}</span>
                  <Show when={cmd.shortcut}>
                    <kbd class="kb-palette-kbd">{cmd.shortcut}</kbd>
                  </Show>
                </button>
              )}
            </For>
          </Show>
        </div>
      </div>
    </div>
  )
}
