import { For, Show, createSignal } from "solid-js"
import type { BoardPreset, KanbanMode } from "../../shared/types.ts"
import { useApp } from "../context.tsx"
import { Button, Dialog, Select, TextInput } from "../ui/primitives.tsx"
import { Field } from "./common.tsx"

export function ProjectManagerDialog(props: { onClose(): void }) {
  const app = useApp()
  const [path, setPath] = createSignal("")
  const [name, setName] = createSignal("")
  const [kanbanMode, setKanbanMode] = createSignal<KanbanMode>(app.prefs().defaultKanbanMode)
  const [preset, setPreset] = createSignal<BoardPreset>("architecture")
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>()

  const submit = async () => {
    const trimmed = path().trim()
    if (!trimmed || busy()) return
    setError(undefined)
    setBusy(true)
    try {
      await app.addProject(trimmed, name().trim() || undefined, {
        kanbanMode: kanbanMode(),
        preset: kanbanMode() === "simple" ? preset() : undefined,
      })
      setPath("")
      setName("")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string, projectName: string) => {
    const ok = await app.confirm({
      title: app.t("project.remove.confirm", { name: projectName }),
      description: app.t("project.remove.body"),
      confirmLabel: app.t("project.remove"),
      danger: true,
    })
    if (ok) await app.removeProject(id)
  }

  return (
    <Dialog
      title={app.t("project.title")}
      description={app.t("project.description")}
      size="large"
      onClose={props.onClose}
      footer={
        <Button variant="contrast" onClick={props.onClose}>
          {app.t("action.close")}
        </Button>
      }
    >
      <div class="kb-form">
        <form
          class="kb-form"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <Field label={app.t("project.path")}>
            <TextInput
              label={app.t("project.path")}
              value={path()}
              placeholder={app.t("project.path.placeholder")}
              onInput={setPath}
              autofocus
            />
          </Field>
          <div class="kb-field-row">
            <TextInput
              label={app.t("project.name")}
              value={name()}
              placeholder={app.t("project.name.placeholder")}
              onInput={setName}
            />
            <Button type="submit" variant="contrast" icon="plus" busy={busy()}>
              {app.t("project.add")}
            </Button>
          </div>
          <div class="kb-two-col">
            <Field
              label={app.t("mode.label")}
              hint={app.t(kanbanMode() === "simple" ? "mode.simple.description" : "mode.full.description")}
            >
              <Select<KanbanMode>
                label={app.t("mode.label")}
                options={[
                  { value: "full", label: app.t("mode.full") },
                  { value: "simple", label: app.t("mode.simple") },
                ]}
                value={kanbanMode()}
                onChange={setKanbanMode}
              />
            </Field>
            <Show when={kanbanMode() === "simple"}>
              <Field
                label={app.t("preset.label")}
                hint={app.t(`preset.${preset()}.description`)}
              >
                <Select<BoardPreset>
                  label={app.t("preset.label")}
                  options={[
                    { value: "architecture", label: app.t("preset.architecture") },
                    { value: "engineering", label: app.t("preset.engineering") },
                    { value: "multidisciplinary", label: app.t("preset.multidisciplinary") },
                    { value: "default", label: app.t("preset.default") },
                  ]}
                  value={preset()}
                  onChange={setPreset}
                />
              </Field>
            </Show>
          </div>
          <Show when={error()}>
            <div class="kb-error" role="alert">
              {error()}
            </div>
          </Show>
        </form>

        <hr class="kb-divider" />

        <div class="kb-columns">
          <Show when={app.projects().length === 0}>
            <span class="kb-note">{app.t("project.empty")}</span>
          </Show>
          <For each={app.projects()}>
            {(project) => {
              const mode = () => app.kanbanMode(project.id)
              return (
                <div class="kb-archive-row" data-project-id={project.id}>
                  <div class="kb-archive-main">
                    <span class="kb-archive-title">
                      {project.name}{" "}
                      <span class="kb-badge" data-mode={mode()}>
                        {mode() === "simple" ? app.t("mode.simple.short") : app.t("mode.full.short")}
                      </span>{" "}
                      <span class="kb-badge">{project.isGitRepo ? app.t("project.git") : app.t("project.nonGit")}</span>
                      <Show when={project.hasBoardFile}>
                        {" "}
                        <span class="kb-badge">{app.t("project.hasBoard")}</span>
                      </Show>
                    </span>
                    <span class="kb-archive-meta kb-mono" title={project.root}>
                      {project.root}
                    </span>
                  </div>
                  <Button
                    variant="ghost"
                    size="small"
                    title={app.t("command.toggleMode")}
                    onClick={() => void app.setKanbanMode(project.id, mode() === "simple" ? "full" : "simple")}
                  >
                    {mode() === "simple" ? app.t("mode.full.short") : app.t("mode.simple.short")}
                  </Button>
                  <Button
                    variant={app.activeProjectID() === project.id ? "contrast" : "neutral"}
                    size="small"
                    onClick={() => {
                      app.setActiveProjectID(project.id)
                      props.onClose()
                    }}
                  >
                    {app.t("action.open")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="small"
                    onClick={() => void remove(project.id, project.name)}
                  >
                    {app.t("project.remove")}
                  </Button>
                </div>
              )
            }}
          </For>
        </div>
      </div>
    </Dialog>
  )
}
