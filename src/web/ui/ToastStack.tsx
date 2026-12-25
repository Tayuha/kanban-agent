import { For, Show } from "solid-js"
import { Icon } from "./icons.tsx"

export type ToastAction = {
  label: string
  run(): void
}

export type ToastItem = {
  id: string
  variant: "default" | "success" | "error"
  title: string
  description?: string
  actions?: readonly ToastAction[]
}

export function ToastStack(props: {
  items: readonly ToastItem[]
  onDismiss(id: string): void
}) {
  return (
    <Show when={props.items.length > 0}>
      <div class="kb-toasts" role="status" aria-live="polite">
        <For each={props.items}>
          {(item) => (
            <div class="kb-toast" data-variant={item.variant}>
              <div class="kb-toast-copy">
                <div class="kb-toast-title">{item.title}</div>
                <Show when={item.description}>
                  <div class="kb-toast-desc">{item.description}</div>
                </Show>
              </div>
              <Show when={item.actions && item.actions.length > 0}>
                <div class="kb-toast-actions">
                  <For each={item.actions}>
                    {(action) => (
                      <button
                        type="button"
                        class="kb-toast-btn"
                        onClick={() => {
                          props.onDismiss(item.id)
                          action.run()
                        }}
                      >
                        {action.label}
                      </button>
                    )}
                  </For>
                </div>
              </Show>
              <button
                type="button"
                class="kb-icon-btn"
                data-size="small"
                aria-label="Dismiss"
                onClick={() => props.onDismiss(item.id)}
              >
                <Icon name="close" size="small" />
              </button>
            </div>
          )}
        </For>
      </div>
    </Show>
  )
}
