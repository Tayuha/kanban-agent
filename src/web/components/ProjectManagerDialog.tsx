import { For, Show, createEffect, createMemo, createSignal } from "solid-js"
import { isBoardLike } from "../../shared/board.ts"
import { remapImportedBoard, type ImportMode } from "../../shared/boards.ts"
import type { Board, BoardPreset, KanbanMode } from "../../shared/types.ts"
import { api } from "../api-client.ts"
import { useApp } from "../context.tsx"
import { Button, Dialog, Select, TextInput } from "../ui/primitives.tsx"
import { Field } from "./common.tsx"

const MAX_IMPORT_BYTES = 5_000_000

export function ProjectManagerDialog(props: { onClose(): void }) {
  const app = useApp()
  const isPt = () => app.locale() === "pt-BR"
  const label = (en: string, pt: string) => (isPt() ? pt : en)

  const [path, setPath] = createSignal("")
  const [name, setName] = createSignal("")
  const [kanbanMode, setKanbanMode] = createSignal<KanbanMode>(app.prefs().defaultKanbanMode)
  const [preset, setPreset] = createSignal<BoardPreset>("architecture")
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>()

  let fileInput: HTMLInputElement | undefined
  const [importFileName, setImportFileName] = createSignal<string | undefined>()
  const [importedBoard, setImportedBoard] = createSignal<Board | undefined>()
  const [importMode, setImportMode] = createSignal<ImportMode>("merge")
  const [importTargetID, setImportTargetID] = createSignal<string | undefined>(
    app.activeProjectID() ?? app.projects()[0]?.id,
  )
  const [targetBoardSnapshot, setTargetBoardSnapshot] = createSignal<
    { projectID: string; board: Board } | undefined
  >()
  const [importBusy, setImportBusy] = createSignal(false)
  const [importError, setImportError] = createSignal<string | undefined>()
  const [syncTargetID, setSyncTargetID] = createSignal<string | undefined>(
    app.activeProjectID() ?? app.projects()[0]?.id,
  )
  const [syncMode, setSyncMode] = createSignal<ImportMode>("merge")
  const [syncBusy, setSyncBusy] = createSignal<"push" | "pull" | undefined>()

  const syncTarget = createMemo(
    () =>
      app.projects().find((project) => project.id === syncTargetID()) ??
      app.activeProject() ??
      app.projects()[0],
  )
  const syncConfigured = () => Boolean(app.prefs().syncDir?.trim())

  const runSyncPush = async () => {
    const target = syncTarget()
    if (!target || syncBusy()) return
    setSyncBusy("push")
    try {
      await app.syncPush(target.id, app.prefs().syncDir)
    } finally {
      setSyncBusy(undefined)
    }
  }

  const runSyncPull = async () => {
    const target = syncTarget()
    if (!target || syncBusy()) return
    setSyncBusy("pull")
    try {
      await app.syncPull(target.id, syncMode(), app.prefs().syncDir)
    } finally {
      setSyncBusy(undefined)
    }
  }

  const effectiveTarget = createMemo(() => {
    const chosen = importTargetID()
    return (
      (chosen ? app.projects().find((p) => p.id === chosen) : undefined) ??
      app.activeProject() ??
      app.projects()[0]
    )
  })

  createEffect(() => {
    const target = effectiveTarget()
    if (!target || !importedBoard()) return
    if (target.id === app.activeProjectID()) {
      setTargetBoardSnapshot(undefined)
      return
    }
    let cancelled = false
    void api
      .getBoard(target.id)
      .then((res) => {
        if (!cancelled) setTargetBoardSnapshot({ projectID: target.id, board: res.board })
      })
      .catch(() => {
        if (!cancelled) setTargetBoardSnapshot(undefined)
      })
    return () => {
      cancelled = true
    }
  })

  const currentBoardForTarget = createMemo(() => {
    const target = effectiveTarget()
    if (!target) return undefined
    const snap = targetBoardSnapshot()
    if (snap && snap.projectID === target.id) return snap.board
    return app.board(target.id)
  })

  const importPreview = createMemo(() => {
    const parsed = importedBoard()
    const target = effectiveTarget()
    if (!parsed || !target) return undefined
    return remapImportedBoard(
      parsed,
      { id: target.id, root: target.root, name: target.name },
      { mode: importMode(), currentBoard: currentBoardForTarget() },
    )
  })

  const clearImport = () => {
    setImportFileName(undefined)
    setImportedBoard(undefined)
    setImportError(undefined)
    if (fileInput) fileInput.value = ""
  }

  const onSelectImportFile = async (file: File | undefined) => {
    if (!file) return
    setImportError(undefined)
    if (file.size > MAX_IMPORT_BYTES) {
      setImportedBoard(undefined)
      setImportFileName(undefined)
      setImportError(
        label(
          "The selected JSON file exceeds the 5 MB board limit.",
          "O arquivo JSON selecionado excede o limite de 5 MB.",
        ),
      )
      return
    }
    try {
      const text = await file.text()
      const parsed: unknown = JSON.parse(text)
      if (!isBoardLike(parsed)) {
        setImportedBoard(undefined)
        setImportFileName(undefined)
        setImportError(
          label(
            "Invalid board JSON: expected a kanban-board.json snapshot with categories and tasks.",
            "JSON de quadro inválido: esperado um snapshot kanban-board.json com colunas e tarefas.",
          ),
        )
        return
      }
      setImportFileName(file.name)
      setImportedBoard(parsed)
    } catch (cause) {
      setImportedBoard(undefined)
      setImportFileName(undefined)
      setImportError(
        label(
          `Could not read JSON file: ${cause instanceof Error ? cause.message : String(cause)}`,
          `Não foi possível ler o arquivo JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      )
    } finally {
      if (fileInput) fileInput.value = ""
    }
  }

  const applyImport = async () => {
    const parsed = importedBoard()
    const target = effectiveTarget()
    if (!parsed || !target || importBusy()) return

    setImportError(undefined)
    setImportBusy(true)
    try {
      const latest = await api.getBoard(target.id)
      const currentBoard = latest.board
      const result = remapImportedBoard(
        parsed,
        { id: target.id, root: target.root, name: target.name },
        { mode: importMode(), currentBoard },
      )

      if (importMode() === "replace" && currentBoard.tasks.length > 0) {
        const ok = await app.confirm({
          title: label("Replace current board?", "Substituir o quadro atual?"),
          description: label(
            `This replaces ${currentBoard.tasks.length} task(s) in "${target.name}" with ${result.stats.totalTasks} imported task(s). A backup will be saved to kanban-board.backup.json first.`,
            `Isso substituirá ${currentBoard.tasks.length} tarefa(s) em "${target.name}" por ${result.stats.totalTasks} tarefa(s) importada(s). Um backup será salvo em kanban-board.backup.json antes.`,
          ),
          confirmLabel: label("Replace board", "Substituir quadro"),
          danger: true,
        })
        if (!ok) return
      }

      const backup = await api.backupBoard(target.id, currentBoard)
      const saved = await app.saveBoard(target.id, result.board, {
        force: target.id !== app.activeProjectID(),
      })
      if (!saved) return

      app.toast(
        "success",
        label("Backup imported", "Backup importado"),
        label(
          `${result.stats.totalTasks} task(s) ready in "${target.name}". Previous board backed up to ${backup.path}.`,
          `${result.stats.totalTasks} tarefa(s) pronta(s) em "${target.name}". Quadro anterior salvo em ${backup.path}.`,
        ),
      )
      clearImport()
      if (target.id !== app.activeProjectID()) {
        app.setActiveProjectID(target.id)
      }
    } catch (cause) {
      setImportError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setImportBusy(false)
    }
  }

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

        <hr class="kb-divider" />

        <div class="kb-form" data-section="backup-import">
          <div class="kb-archive-main">
            <span class="kb-archive-title">
              {label("Import backup JSON", "Importar backup JSON")}
            </span>
            <span class="kb-note">
              {label(
                "Imports a kanban-board.json snapshot from any OS or project, automatically remapping project IDs, paths, tags, and columns. Saves the current board to kanban-board.backup.json before applying.",
                "Importa um snapshot kanban-board.json de qualquer SO ou projeto, remapeando automaticamente IDs, caminhos, tags e colunas. Salva o quadro atual em kanban-board.backup.json antes de aplicar.",
              )}
            </span>
          </div>

          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            style={{ display: "none" }}
            aria-label={label("Choose backup JSON file", "Escolher arquivo JSON de backup")}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              void onSelectImportFile(file)
            }}
          />

          <Show
            when={app.projects().length > 0}
            fallback={
              <span class="kb-note">
                {label(
                  "Add a project first to import a backup into it.",
                  "Adicione um projeto primeiro para importar um backup.",
                )}
              </span>
            }
          >
            <div class="kb-two-col">
              <Field label={label("Target project", "Projeto de destino")}>
                <Select<string>
                  label={label("Target project", "Projeto de destino")}
                  options={app.projects().map((project) => ({
                    value: project.id,
                    label: project.name,
                  }))}
                  value={effectiveTarget()?.id}
                  onChange={setImportTargetID}
                />
              </Field>
              <Field label={label("Import mode", "Modo de importação")}>
                <Select<ImportMode>
                  label={label("Import mode", "Modo de importação")}
                  options={[
                    {
                      value: "merge",
                      label: label("Merge with current board", "Mesclar com o quadro atual"),
                    },
                    {
                      value: "replace",
                      label: label("Replace current board", "Substituir o quadro atual"),
                    },
                  ]}
                  value={importMode()}
                  onChange={setImportMode}
                />
              </Field>
            </div>

            <div class="kb-field-row">
              <span class="kb-note kb-mono" style={{ overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>
                {importFileName() ?? label("No file selected", "Nenhum arquivo selecionado")}
              </span>
              <Button
                icon="upload"
                size="small"
                disabled={importBusy()}
                onClick={() => fileInput?.click()}
              >
                {label("Choose JSON file", "Escolher JSON")}
              </Button>
            </div>

            <Show when={importPreview()}>
              {(preview) => (
                <div class="kb-archive-row" style={{ "align-items": "flex-start" }}>
                  <div class="kb-archive-main">
                    <span class="kb-archive-title">
                      {importFileName()}{" "}
                      <span class="kb-badge">
                        {label(
                          `${preview().stats.importedTasks} task(s)`,
                          `${preview().stats.importedTasks} tarefa(s)`,
                        )}
                      </span>
                      <Show when={preview().remappedFrom.crossProject}>
                        {" "}
                        <span class="kb-badge">
                          {label("Remapped", "Remapeado")}
                        </span>
                      </Show>
                      <Show when={preview().remappedFrom.crossOs}>
                        {" "}
                        <span class="kb-badge">
                          {label("Cross-OS", "Cross-OS")}
                        </span>
                      </Show>
                    </span>
                    <Show when={preview().remappedFrom.projectRoot || preview().remappedFrom.projectID}>
                      <span class="kb-archive-meta kb-mono">
                        {preview().remappedFrom.projectRoot || preview().remappedFrom.projectID}
                        {" -> "}
                        {effectiveTarget()?.root}
                      </span>
                    </Show>
                    <span class="kb-note">
                      <Show
                        when={importMode() === "merge"}
                        fallback={label(
                          `Replace: ${preview().stats.totalTasks} task(s), ${preview().stats.categoriesCount} column(s), ${preview().stats.tagsCount} tag(s).`,
                          `Substituir: ${preview().stats.totalTasks} tarefa(s), ${preview().stats.categoriesCount} coluna(s), ${preview().stats.tagsCount} tag(s).`,
                        )}
                      >
                        {label(
                          `Merge: +${preview().stats.addedTasks} added, ${preview().stats.updatedTasks} updated -> ${preview().stats.totalTasks} total task(s), ${preview().stats.categoriesCount} column(s), ${preview().stats.tagsCount} tag(s).`,
                          `Mesclar: +${preview().stats.addedTasks} adicionada(s), ${preview().stats.updatedTasks} atualizada(s) -> ${preview().stats.totalTasks} tarefa(s) no total, ${preview().stats.categoriesCount} coluna(s), ${preview().stats.tagsCount} tag(s).`,
                        )}
                      </Show>
                    </span>
                  </div>
                  <Button
                    variant="ghost"
                    size="small"
                    disabled={importBusy()}
                    onClick={clearImport}
                  >
                    {label("Clear", "Limpar")}
                  </Button>
                  <Button
                    variant={importMode() === "replace" ? "danger" : "contrast"}
                    size="small"
                    busy={importBusy()}
                    onClick={() => void applyImport()}
                  >
                    {label("Apply import", "Aplicar importação")}
                  </Button>
                </div>
              )}
            </Show>
          </Show>

          <Show when={importError()}>
            <div class="kb-error" role="alert">
              {importError()}
            </div>
          </Show>
        </div>

        <hr class="kb-divider" />

        <div class="kb-form" data-section="cloud-sync">
          <div class="kb-archive-main">
            <span class="kb-archive-title">{app.t("settings.section.sync")}</span>
            <span class="kb-note">
              {syncConfigured() ? app.t("settings.syncDir.description") : app.t("sync.notConfigured")}
            </span>
            <Show when={syncConfigured()}>
              <span class="kb-archive-meta kb-mono">{app.prefs().syncDir}</span>
            </Show>
          </div>

          <Show
            when={app.projects().length > 0}
            fallback={<span class="kb-note">{app.t("project.empty")}</span>}
          >
            <div class="kb-two-col">
              <Field label={app.t("sync.target")}>
                <Select<string>
                  label={app.t("sync.target")}
                  options={app.projects().map((project) => ({
                    value: project.id,
                    label: project.name,
                  }))}
                  value={syncTarget()?.id}
                  onChange={setSyncTargetID}
                />
              </Field>
              <Field label={app.t("sync.mode.label")}>
                <Select<ImportMode>
                  label={app.t("sync.mode.label")}
                  options={[
                    { value: "merge", label: app.t("sync.mode.merge") },
                    { value: "replace", label: app.t("sync.mode.replace") },
                  ]}
                  value={syncMode()}
                  onChange={setSyncMode}
                />
              </Field>
            </div>

            <div class="kb-field-row">
              <Button
                icon="upload"
                size="small"
                data-action="sync-push"
                busy={syncBusy() === "push"}
                disabled={!syncConfigured() || Boolean(syncBusy())}
                onClick={() => void runSyncPush()}
              >
                {app.t("sync.push")}
              </Button>
              <Button
                icon="download"
                size="small"
                data-action="sync-pull"
                busy={syncBusy() === "pull"}
                disabled={!syncConfigured() || Boolean(syncBusy())}
                onClick={() => void runSyncPull()}
              >
                {app.t("sync.pull")}
              </Button>
            </div>
          </Show>
        </div>
      </div>
    </Dialog>
  )
}
