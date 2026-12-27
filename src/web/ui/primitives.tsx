import { For, Show, createEffect, createSignal, onCleanup, type JSX } from "solid-js"
import { Icon, type IconName } from "./icons.tsx"

export function Button(props: {
  variant?: "contrast" | "neutral" | "ghost" | "danger"
  size?: "small" | "normal"
  icon?: IconName
  busy?: boolean
  disabled?: boolean
  type?: "button" | "submit"
  title?: string
  "data-action"?: string
  onClick?: () => void
  children: JSX.Element
}) {
  return (
    <button
      type={props.type ?? "button"}
      class="kb-btn"
      data-variant={props.variant ?? "neutral"}
      data-size={props.size ?? "normal"}
      data-action={props["data-action"]}
      title={props.title}
      disabled={props.disabled || props.busy}
      onClick={() => props.onClick?.()}
    >
      <Show when={props.busy} fallback={<Show when={props.icon}><Icon name={props.icon!} size="small" /></Show>}>
        <Loader size="small" />
      </Show>
      <span>{props.children}</span>
    </button>
  )
}

export function IconButton(props: {
  icon: IconName
  label: string
  size?: "small" | "normal"
  busy?: boolean
  pressed?: boolean
  disabled?: boolean
  "data-action"?: string
  onClick?: () => void
}) {
  return (
    <button
      type="button"
      class="kb-icon-btn"
      data-size={props.size ?? "normal"}
      data-pressed={props.pressed ? "true" : undefined}
      data-action={props["data-action"]}
      aria-label={props.label}
      aria-pressed={props.pressed}
      title={props.label}
      disabled={props.disabled || props.busy}
      onClick={(event) => {
        event.stopPropagation()
        props.onClick?.()
      }}
    >
      <Show when={props.busy} fallback={<Icon name={props.icon} size={props.size === "small" ? "small" : "normal"} />}>
        <Loader size="small" />
      </Show>
    </button>
  )
}

export function Tooltip(props: { value: string; children: JSX.Element }) {
  return (
    <span class="kb-tooltip-wrap" title={props.value}>
      {props.children}
    </span>
  )
}

export function Loader(props: { size?: "small" | "normal" }) {
  return <span class="kb-loader" data-size={props.size ?? "normal"} aria-hidden="true" />
}

export function Keybind(props: { keys: readonly string[] }) {
  return (
    <span class="kb-keybind">
      <For each={props.keys}>{(key) => <kbd>{key}</kbd>}</For>
    </span>
  )
}

export function TextInput(props: {
  label: string
  value: string
  placeholder?: string
  type?: "text" | "url" | "search"
  size?: "normal" | "large"
  autofocus?: boolean
  disabled?: boolean
  "data-field"?: string
  onInput(value: string): void
  onSubmit?(): void
}) {
  let ref: HTMLInputElement | undefined
  createEffect(() => {
    if (props.autofocus) {
      queueMicrotask(() => ref?.focus())
    }
  })
  return (
    <input
      ref={ref}
      type={props.type ?? "text"}
      class="kb-input"
      data-size={props.size ?? "normal"}
      data-field={props["data-field"]}
      aria-label={props.label}
      placeholder={props.placeholder}
      value={props.value}
      disabled={props.disabled}
      onInput={(event) => props.onInput(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && props.onSubmit) {
          event.preventDefault()
          props.onSubmit()
        }
      }}
    />
  )
}

export function Select<T extends string>(props: {
  label: string
  options: readonly { value: T; label: string }[]
  value: T | undefined
  placeholder?: string
  disabled?: boolean
  "data-field"?: string
  onChange(value: T): void
}) {
  let ref: HTMLSelectElement | undefined
  createEffect(() => {
    const next = props.value ?? ""
    // Track options so the selected value is re-applied if <For> replaces <option> nodes.
    void props.options
    if (ref && ref.value !== next) {
      ref.value = next
    }
  })
  return (
    <select
      ref={ref}
      class="kb-select"
      data-field={props["data-field"]}
      aria-label={props.label}
      value={props.value ?? ""}
      disabled={props.disabled}
      onChange={(event) => props.onChange(event.currentTarget.value as T)}
    >
      <Show when={props.placeholder && !props.value}>
        <option value="" disabled selected={!props.value}>
          {props.placeholder}
        </option>
      </Show>
      <For each={props.options}>
        {(opt) => (
          <option value={opt.value} selected={opt.value === props.value}>
            {opt.label}
          </option>
        )}
      </For>
    </select>
  )
}

export function Switch(props: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange(checked: boolean): void
}) {
  return (
    <button
      type="button"
      role="switch"
      class="kb-switch-toggle"
      aria-label={props.label}
      aria-checked={props.checked}
      data-checked={props.checked ? "true" : undefined}
      disabled={props.disabled}
      onClick={() => props.onChange(!props.checked)}
    >
      <span class="kb-switch-thumb" />
    </button>
  )
}

export type MenuEntry =
  | { type: "separator" }
  | { type?: "item"; label: string; icon?: IconName; disabled?: boolean; danger?: boolean; onSelect(): void }

export function Menu(props: { label: string; items: readonly MenuEntry[] }) {
  const [open, setOpen] = createSignal(false)
  let rootRef: HTMLDivElement | undefined

  createEffect(() => {
    if (!open()) return
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef && !rootRef.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener("mousedown", onPointerDown, true)
    document.addEventListener("keydown", onKey, true)
    onCleanup(() => {
      document.removeEventListener("mousedown", onPointerDown, true)
      document.removeEventListener("keydown", onKey, true)
    })
  })

  return (
    <div ref={rootRef} class="kb-menu-wrap" onClick={(event) => event.stopPropagation()}>
      <button
        type="button"
        class="kb-icon-btn"
        data-size="small"
        aria-label={props.label}
        aria-haspopup="menu"
        aria-expanded={open()}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="more" size="small" />
      </button>
      <Show when={open()}>
        <div class="kb-menu" role="menu" aria-label={props.label}>
          <For each={props.items}>
            {(entry) =>
              entry.type === "separator" ? (
                <div class="kb-menu-sep" role="separator" />
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  class="kb-menu-item"
                  data-danger={entry.danger ? "true" : undefined}
                  disabled={entry.disabled}
                  onClick={() => {
                    setOpen(false)
                    entry.onSelect()
                  }}
                >
                  <Show when={entry.icon}>
                    <Icon name={entry.icon!} size="small" />
                  </Show>
                  <span>{entry.label}</span>
                </button>
              )
            }
          </For>
        </div>
      </Show>
    </div>
  )
}

export function Dialog(props: {
  title: string
  description?: string
  size?: "normal" | "large" | "x-large"
  onClose(): void
  footer?: JSX.Element
  children: JSX.Element
}) {
  createEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation()
        props.onClose()
      }
    }
    window.addEventListener("keydown", onKey)
    onCleanup(() => window.removeEventListener("keydown", onKey))
  })

  return (
    <div
      class="kb-modal-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) props.onClose()
      }}
    >
      <div
        class="kb-modal"
        data-size={props.size ?? "normal"}
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
      >
        <header class="kb-modal-head">
          <div class="kb-modal-head-copy">
            <h2 class="kb-modal-title">{props.title}</h2>
            <Show when={props.description}>
              <p class="kb-modal-desc">{props.description}</p>
            </Show>
          </div>
          <IconButton icon="close" label="Close" size="small" onClick={props.onClose} />
        </header>
        <div class="kb-modal-body">{props.children}</div>
        <Show when={props.footer}>
          <footer class="kb-modal-foot">{props.footer}</footer>
        </Show>
      </div>
    </div>
  )
}

export function SettingsLayout(props: { title: string; description?: string; children: JSX.Element }) {
  return (
    <div class="kb-settings">
      <div class="kb-settings-head">
        <span class="kb-section-title">{props.title}</span>
        <Show when={props.description}>
          <span class="kb-note">{props.description}</span>
        </Show>
      </div>
      {props.children}
    </div>
  )
}

export function SettingsSection(props: { title: string; children: JSX.Element }) {
  return (
    <section class="kb-settings-section">
      <h3 class="kb-settings-section-title">{props.title}</h3>
      <div class="kb-settings-rows">{props.children}</div>
    </section>
  )
}

export function SettingsRow(props: {
  id?: string
  title: string
  description?: string
  children: JSX.Element
}) {
  return (
    <div class="kb-settings-row" id={props.id}>
      <div class="kb-settings-copy">
        <span class="kb-switch-label">{props.title}</span>
        <Show when={props.description}>
          <span class="kb-switch-description">{props.description}</span>
        </Show>
      </div>
      <div class="kb-settings-control">{props.children}</div>
    </div>
  )
}
