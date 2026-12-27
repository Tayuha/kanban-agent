import { For, Show } from "solid-js"
import { useApp } from "../context.tsx"
import { Keybind } from "../ui/primitives.tsx"

export function HelpView() {
  const app = useApp()
  const isSimple = () => app.kanbanMode() === "simple"
  const rows = (): { keys: readonly string[]; text: string }[] => [
    { keys: ["Ctrl/Cmd", "K"], text: app.t("help.key.palette") },
    { keys: ["N"], text: app.t("help.key.n") },
    { keys: ["E"], text: app.t("help.key.e") },
    { keys: ["A"], text: app.t("help.key.a") },
    { keys: ["V"], text: app.t("help.key.v") },
    { keys: ["Shift", "V"], text: app.t("help.key.shiftv") },
    { keys: ["Enter"], text: app.t(isSimple() ? "help.key.enter.simple" : "help.key.enter") },
    { keys: ["/"], text: app.t("help.key.slash") },
    { keys: ["C"], text: app.t("help.key.c") },
    { keys: ["↑", "↓", "←", "→"], text: app.t("help.key.arrows") },
    { keys: ["Shift", "↑↓←→"], text: app.t("help.key.shiftarrows") },
    { keys: ["Esc"], text: app.t("help.key.escape") },
  ]

  return (
    <div class="kb-help">
      <div class="kb-section">
        <span class="kb-section-title">{app.t("help.title")}</span>
        <span class="kb-note">{app.t(isSimple() ? "help.intro.simple" : "help.intro")}</span>
      </div>

      <div class="kb-section">
        <span class="kb-section-title">{app.t("help.keys")}</span>
        <div class="kb-list">
          <For each={rows()}>
            {(row) => (
              <div class="kb-help-row">
                <span>
                  <Keybind keys={row.keys} />
                </span>
                <span>{row.text}</span>
              </div>
            )}
          </For>
        </div>
      </div>

      <Show when={!isSimple()}>
        <div class="kb-section">
          <span class="kb-section-title">{app.t("help.statuses")}</span>
          <div class="kb-list">
            <div class="kb-row">
              <span class="kb-dot" data-status="running" />
              <span class="kb-row-main">{app.t("help.status.running")}</span>
            </div>
            <div class="kb-row">
              <span class="kb-dot" data-status="idle" />
              <span class="kb-row-main">{app.t("help.status.idle")}</span>
            </div>
            <div class="kb-row">
              <span class="kb-dot" data-status="none" />
              <span class="kb-row-main">{app.t("help.status.none")}</span>
            </div>
          </div>
        </div>
      </Show>

      <div class="kb-section">
        <Show when={!isSimple()}>
          <span class="kb-note">{app.t("help.worktrees")}</span>
        </Show>
        <span class="kb-note">{app.t(isSimple() ? "help.storage.simple" : "help.storage")}</span>
        <Show when={!isSimple()}>
          <span class="kb-note">{app.t("help.agents")}</span>
        </Show>
      </div>
    </div>
  )
}
