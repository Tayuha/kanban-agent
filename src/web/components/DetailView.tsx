import { For, Show, createEffect, createSignal, on } from "solid-js"
import {
  blockingTasks,
  categories,
  dependentTasks,
  dueDateState,
  hasManagedWorktree,
  mergeChecklistItems,
  stageChecklistTemplate,
  taskDirectory,
  taskLinks,
  taskTags,
} from "../../shared/board.ts"
import { baseName, daysInStage, formatCost, formatDuration, shortID, timeAgo } from "../../shared/format.ts"
import { safeExternalUrl } from "../../shared/handoff.ts"
import { statusLabelKey } from "../../shared/select.ts"
import { normalizeTodos } from "../../shared/todo.ts"
import type { Task, TaskActivityEvent, TodoItem, TodoSummary, VcsDiff, VcsSummary } from "../../shared/types.ts"
import { api } from "../api-client.ts"
import { useApp } from "../context.tsx"
import { Button, IconButton, Loader } from "../ui/primitives.tsx"
import { Progress, StatusDot } from "./common.tsx"
import { RejectTaskDialog } from "./Dialogs.tsx"

type DetailViewProps = {
  task: Task | undefined
  onBack(): void
  onEdit(task: Task): void
  onArchive(task: Task): void
  onDelete(task: Task): void
  drawer?: boolean
}

export function DetailView(props: DetailViewProps) {
  const app = useApp()
  const [changes, setChanges] = createSignal<VcsSummary | undefined>()
  const [changesLoading, setChangesLoading] = createSignal(false)
  const [changesError, setChangesError] = createSignal(false)
  const [newTodo, setNewTodo] = createSignal("")
  const [autoScroll, setAutoScroll] = createSignal(true)
  const [stopping, setStopping] = createSignal(false)
  const [diffOpen, setDiffOpen] = createSignal(false)
  const [diffFile, setDiffFile] = createSignal<string | undefined>(undefined)
  const [diff, setDiff] = createSignal<VcsDiff | undefined>()
  const [diffLoading, setDiffLoading] = createSignal(false)
  const [diffError, setDiffError] = createSignal(false)
  const [reviewNote, setReviewNote] = createSignal("")
  const [reviewBusy, setReviewBusy] = createSignal(false)
  const [rejectOpen, setRejectOpen] = createSignal(false)
  let request = 0
  let diffRequest = 0
  let logViewerEl: HTMLDivElement | undefined

  const isSimple = () => Boolean(props.task && app.kanbanMode(props.task.projectID) === "simple")

  const loadChanges = async (task: Task) => {
    const token = ++request
    setChangesLoading(true)
    setChangesError(false)
    try {
      const res = await api.vcsChanges(task.projectID, task.id)
      if (token !== request) return
      setChanges(res.summary ?? undefined)
      setChangesError(false)
    } catch {
      if (token !== request) return
      setChanges(undefined)
      setChangesError(true)
    } finally {
      if (token === request) setChangesLoading(false)
    }
  }

  const loadDiff = async (task: Task, file: string | undefined) => {
    const token = ++diffRequest
    setDiffLoading(true)
    setDiffError(false)
    try {
      const res = await api.getTaskDiff(task.projectID, task.id, file)
      if (token !== diffRequest) return
      setDiff(res)
      setDiffError(false)
    } catch {
      if (token !== diffRequest) return
      setDiff(undefined)
      setDiffError(true)
    } finally {
      if (token === diffRequest) setDiffLoading(false)
    }
  }

  createEffect(
    on(
      () => [props.task?.id, props.task?.worktreePath, props.task?.directory, isSimple()] as const,
      () => {
        const task = props.task
        setChanges(undefined)
        setChangesError(false)
        setDiffOpen(false)
        setDiffFile(undefined)
        setDiff(undefined)
        setDiffError(false)
        setDiffLoading(false)
        setReviewNote("")
        diffRequest++
        if (!task || isSimple()) {
          request++
          setChangesLoading(false)
          return
        }
        void loadChanges(task)
      },
    ),
  )

  createEffect(
    on(
      () =>
        [
          props.task?.projectID,
          props.task?.id,
          props.task?.worktreePath,
          props.task?.directory,
          diffOpen(),
          diffFile(),
          isSimple(),
        ] as const,
      () => {
        const task = props.task
        if (!task || isSimple() || !diffOpen()) {
          diffRequest++
          setDiffLoading(false)
          return
        }
        void loadDiff(task, diffFile())
      },
    ),
  )

  const live = () => (props.task ? app.live(props.task.projectID)?.tasks[props.task.id] : undefined)
  const claim = () => (props.task ? app.claimFor(props.task.projectID, props.task.id) : undefined)
  const profiles = () => app.prefs().executionProfiles ?? []
  const modelLabel = () => live()?.model ?? props.task?.model
  const board = () => app.board(props.task?.projectID)
  const boardColumns = () => (props.task ? categories(board(), props.task.projectID) : [])
  const qaStage = () => {
    const cols = boardColumns()
    return cols.find((category) => category.id === "qa") ?? cols.find((category) => /\bqa\b|quality|review|revis/i.test(category.name))
  }
  const inQaStage = () => {
    const stage = qaStage()
    return Boolean(props.task && stage && props.task.categoryID === stage.id)
  }
  const tags = () => (props.task ? taskTags(board(), props.task) : [])
  const blockers = () => (props.task ? blockingTasks(board(), props.task) : [])
  const blocks = () => (props.task ? dependentTasks(board(), props.task) : [])
  const stageAge = () => (props.task ? daysInStage(props.task) : 0)
  const status = () => live()?.status ?? "none"
  const externalUrl = () => safeExternalUrl(props.task?.externalUrl)
  const links = () => (props.task ? taskLinks(props.task) : [])
  const pt = () => app.locale() === "pt-BR"
  const ui = (en: string, ptBR: string) => (pt() ? ptBR : en)

  const boardColumns = () => (props.task ? categories(board(), props.task.projectID) : [])
  const finalStage = () => {
    const cols = boardColumns()
    return cols.length > 1 ? cols[cols.length - 1] : undefined
  }
  const qaStage = () => {
    const cols = boardColumns()
    return cols.find((col) => col.id === "qa") ?? cols.find((col) => /\bqa\b|quality|review|revis/i.test(col.name))
  }
  const inQaStage = () => {
    const stage = qaStage()
    return Boolean(props.task && stage && props.task.categoryID === stage.id)
  }
  const adjustmentsStage = () => {
    const cols = boardColumns()
    const qa = qaStage()
    const final = finalStage()
    return (
      cols.find((col) => col.id === "in-progress") ??
      cols.find((col) => /progress|andamento|desenvolvimento|doing/i.test(col.name)) ??
      cols.find((col) => col.id !== qa?.id && col.id !== final?.id)
    )
  }

  type DiffLineKind = "add" | "del" | "hunk" | "meta" | "context"
  const diffLines = () => {
    const raw = diff()?.diff ?? ""
    if (!raw) return []
    const lines = raw.split(/\r?\n/)
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop()
    return lines.map((text, index) => {
      let kind: DiffLineKind = "context"
      if (text.startsWith("+++ ") || text.startsWith("--- ")) kind = "meta"
      else if (text.startsWith("@@")) kind = "hunk"
      else if (text.startsWith("+")) kind = "add"
      else if (text.startsWith("-")) kind = "del"
      else if (
        text.startsWith("diff --git") ||
        text.startsWith("index ") ||
        text.startsWith("new file") ||
        text.startsWith("deleted file") ||
        text.startsWith("similarity ") ||
        text.startsWith("rename ") ||
        text.startsWith("Binary file")
      ) {
        kind = "meta"
      }
      return { text, kind, index }
    })
  }

  const refreshChanges = (task: Task) => {
    void loadChanges(task)
    if (diffOpen()) void loadDiff(task, diffFile())
  }

  const approveTask = async (task: Task) => {
    const target = finalStage()
    if (!target || reviewBusy()) return
    setReviewBusy(true)
    try {
      await app.updateTask(task, { categoryID: target.id })
      app.toast("success", app.t("qa.approved", { stage: target.name }))
    } finally {
      setReviewBusy(false)
    }
  }

  const requestAdjustments = async (task: Task) => {
    const target = adjustmentsStage()
    if (!target || reviewBusy()) return
    setReviewBusy(true)
    try {
      const note = reviewNote().trim()
      const combined = note ? [task.notes?.trim(), note].filter(Boolean).join("\n\n") : undefined
      await app.updateTask(task, {
        categoryID: target.id,
        ...(combined !== undefined ? { notes: combined } : {}),
      })
      setReviewNote("")
      app.toast("success", app.t("qa.changesRequested", { stage: target.name }))
    } finally {
      setReviewBusy(false)
    }
  }

  const copyMergeCommand = (task: Task) => {
    if (!task.branch) return
    void app.copy(`git merge --no-edit ${task.branch}`, "toast.mergeCommandCopied")
  }

  const taskLogsSnapshot = () => {
    const task = props.task
    return task ? app.taskLogs(task.projectID, task.id) : undefined
  }
  const logLines = () => taskLogsSnapshot()?.lines ?? []
  const lastRun = () => taskLogsSnapshot()?.lastRun ?? null
  const canRetryLogs = () => {
    const run = lastRun()
    if (!run) return false
    return run.state === "cancelled" || (run.state === "failed" && run.exitCode !== 0)
  }
  const formatLogTime = (ts: number) => {
    const date = new Date(ts)
    const pad = (value: number) => String(value).padStart(2, "0")
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  }
  const copyLogs = () => {
    const lines = logLines()
    if (lines.length === 0) return
    const text = lines
      .map((line) => (line.stream === "stderr" ? `[stderr] ${line.line}` : line.line))
      .join("\n")
    void app.copy(text, "toast.logCopied")
  }
  const stopExecution = async (task: Task) => {
    if (stopping()) return
    setStopping(true)
    try {
      await app.stopTask(task)
    } finally {
      setStopping(false)
    }
  }
  const retryExecution = (task: Task) => {
    const run = lastRun()
    if (!run) return
    if (!(run.state === "cancelled" || (run.state === "failed" && run.exitCode !== 0))) return
    const harnessId = run.harnessId || task.harness
    if (!harnessId) return
    void app.dispatchTask(task, {
      harnessId,
      mode: "headless",
      ...(run.model ? { model: run.model } : {}),
      ...(run.agent ? { agent: run.agent } : {}),
    })
  }

  createEffect(
    on(
      () => [props.task?.projectID, props.task?.id] as const,
      ([projectID, taskID]) => {
        if (!projectID || !taskID) return
        void app.refreshTaskLogs(projectID, taskID)
      },
    ),
  )

  createEffect(() => {
    const count = logLines().length
    const enabled = autoScroll()
    if (!enabled || count === 0) return
    queueMicrotask(() => {
      if (logViewerEl && enabled) logViewerEl.scrollTop = logViewerEl.scrollHeight
    })
  })
  const columnName = (categoryID: string | undefined) => {
    if (!categoryID) return "—"
    const cols = categories(board(), props.task?.projectID)
    return cols.find((col) => col.id === categoryID)?.name ?? categoryID
  }
  const approvalLabel = (statusValue: string | undefined) => {
    if (!statusValue) return app.t("approval.none")
    return app.t(`approval.${statusValue}`)
  }
  const activityBadgeLabel = (event: TaskActivityEvent) => {
    if (event.type === "created") return ui("Created", "Criado")
    if (event.type === "moved") return ui("Moved", "Movido")
    if (event.type === "approval") return ui("Approval", "Aprovação")
    if (event.type === "archived") return ui("Archived", "Arquivado")
    return ui("Restored", "Restaurado")
  }
  const activityText = (event: TaskActivityEvent) => {
    if (event.type === "created") {
      return event.to ? `${ui("Added to", "Adicionado em")} ${columnName(event.to)}` : ui("Task created", "Cartão criado")
    }
    if (event.type === "moved") {
      return `${columnName(event.from)} → ${columnName(event.to)}`
    }
    if (event.type === "approval") {
      return `${approvalLabel(event.from)} → ${approvalLabel(event.to)}`
    }
    if (event.type === "archived") {
      return ui("Moved to archive", "Enviado para o arquivo")
    }
    return ui("Restored from archive", "Restaurado do arquivo")
  }
  const linkHost = (url: string) => {
    try {
      return new URL(url).hostname
    } catch {
      return url
    }
  }
  const renderLinksSection = (task: Task) => {
    const items = () => taskLinks(task)
    return (
      <Show when={items().length > 0}>
        <div class="kb-section" data-detail="links">
          <div class="kb-section-head">
            <span class="kb-section-title">{ui("Links", "Links")}</span>
            <span class="kb-section-detail">{items().length}</span>
          </div>
          <div class="kb-list">
            <For each={items()}>
              {(link) => (
                <a
                  class="kb-row"
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={link.url}
                >
                  <span class="kb-badge">↗</span>
                  <span class="kb-row-main">{link.label}</span>
                  <Show when={link.label !== linkHost(link.url)}>
                    <span class="kb-row-meta kb-mono">{linkHost(link.url)}</span>
                  </Show>
                </a>
              )}
            </For>
          </div>
        </div>
      </Show>
    )
  }
  const renderActivitySection = (task: Task) => {
    const events = () => [...(task.activity ?? [])].sort((a, b) => b.at - a.at)
    return (
      <Show when={events().length > 0}>
        <div class="kb-section" data-detail="activity">
          <div class="kb-section-head">
            <span class="kb-section-title">{ui("Activity", "Atividade")}</span>
            <span class="kb-section-detail">{events().length}</span>
          </div>
          <div class="kb-list">
            <For each={events()}>
              {(event) => (
                <div class="kb-row" data-activity-id={event.id} data-activity-type={event.type}>
                  <span class="kb-badge">{activityBadgeLabel(event)}</span>
                  <span class="kb-row-main" title={activityText(event)}>
                    {activityText(event)}
                  </span>
                  <span class="kb-row-meta kb-mono">{timeAgo(event.at)}</span>
                </div>
              )}
            </For>
          </div>
        </div>
      </Show>
    )
  }
  const hasLiveTodos = () =>
    Boolean(live()?.todos && live()!.todos!.total > 0 && !props.task?.manualTodos) ||
    Boolean(live()?.todos && live()!.todos!.items !== props.task?.manualTodos && live()?.status !== "none")
  const manualSummary = (task: Task): TodoSummary | undefined => normalizeTodos(task.manualTodos)
  const renderChecklistSection = (task: Task) => {
    const liveSummary = () => (hasLiveTodos() && live()?.todos && live()!.todos!.total > 0 ? live()!.todos : undefined)
    const summary = () => (isSimple() ? manualSummary(task) : liveSummary() ?? manualSummary(task))
    const showLive = () => !isSimple() && Boolean(liveSummary())
    return (
      <div class="kb-section">
        <div class="kb-section-head">
          <span class="kb-section-title">
            {isSimple() ? app.t("detail.checklist") : app.t("detail.todos")}
          </span>
          <Show when={summary() && summary()!.total > 0}>
            <span class="kb-section-detail">
              {app.t("detail.todos.progress", { done: summary()!.done, total: summary()!.total })}
            </span>
          </Show>
          <Show when={isSimple() && !showLive()}>
            <span class="kb-foot-grow" />
            <Button
              variant="ghost"
              size="small"
              icon="plus"
              data-action="load-checklist-template"
              onClick={() => loadTemplateChecklist(task)}
            >
              {app.t("checklist.loadTemplate")}
            </Button>
          </Show>
        </div>
        <Show when={summary() && summary()!.total > 0}>
          <Progress todos={summary()} showLabel={false} />
        </Show>
        <Show when={showLive()}>
          <div class="kb-list">
            <For each={live()!.todos!.items}>
              {(item) => (
                <div
                  class="kb-row kb-todo"
                  data-done={item.completed ? "true" : undefined}
                  data-active={item.status === "in_progress" ? "true" : undefined}
                >
                  <span class="kb-row-icon" aria-hidden="true">
                    {item.completed ? "✓" : item.status === "in_progress" ? "◐" : "○"}
                  </span>
                  <span class="kb-row-main" title={item.content}>
                    {item.content}
                  </span>
                </div>
              )}
            </For>
          </div>
        </Show>
        <Show when={!showLive()}>
          <div class="kb-list">
            <For each={task.manualTodos ?? []}>
              {(item, index) => (
                <div class="kb-row kb-todo" data-done={item.completed ? "true" : undefined}>
                  <input
                    type="checkbox"
                    checked={item.completed}
                    aria-label={item.content}
                    onChange={() => toggleManualTodo(task, index())}
                  />
                  <span class="kb-row-main" title={item.content}>
                    {item.content}
                  </span>
                  <Show when={!(item.completed || item.status === "completed")}>
                    <button
                      type="button"
                      class="kb-todo-promote"
                      data-action="promote-todo"
                      title={app.t("detail.todos.promoteHint")}
                      onClick={() => promoteManualTodo(task, index())}
                    >
                      {app.t("detail.todos.promote")}
                    </button>
                  </Show>
                  <button
                    type="button"
                    class="kb-icon-button"
                    aria-label={app.t("action.remove")}
                    onClick={() => removeManualTodo(task, index())}
                  >
                    ×
                  </button>
                </div>
              )}
            </For>
          </div>
          <form
            class="kb-field-row"
            onSubmit={(event) => {
              event.preventDefault()
              addManualTodo(task)
            }}
          >
            <input
              type="text"
              class="kb-input"
              placeholder={app.t("detail.todos.add")}
              value={newTodo()}
              onInput={(event) => setNewTodo(event.currentTarget.value)}
            />
            <Button type="submit" variant="neutral" size="small">
              {app.t("action.add")}
            </Button>
          </form>
        </Show>
      </div>
    )
  }

  const toggleManualTodo = (task: Task, index: number) => {
    const current = [...(task.manualTodos ?? [])]
    const item = current[index]
    if (!item) return
    const completed = !item.completed
    current[index] = { ...item, completed, status: completed ? "completed" : "pending" }
    void app.updateTask(task, { manualTodos: current })
  }

  const addManualTodo = (task: Task) => {
    const content = newTodo().trim()
    if (!content) return
    const next: TodoItem[] = [
      ...(task.manualTodos ?? []),
      { content, status: "pending", completed: false },
    ]
    setNewTodo("")
    void app.updateTask(task, { manualTodos: next })
  }

  const removeManualTodo = (task: Task, index: number) => {
    const next = (task.manualTodos ?? []).filter((_, i) => i !== index)
    void app.updateTask(task, { manualTodos: next })
  }

  const promoteManualTodo = (task: Task, index: number) => {
    void app.promoteTodo(task, index)
  }

  const loadTemplateChecklist = (task: Task) => {
    const merged = mergeChecklistItems(task.manualTodos, stageChecklistTemplate(task.categoryID, app.locale()))
    if (merged.added > 0) {
      void app.updateTask(task, { manualTodos: merged.items })
      app.toast("success", app.t("checklist.templateLoaded", { count: merged.added }))
    } else {
      app.toast("default", app.t("checklist.templateNoNew"))
    }
  }

  return (
    <Show
      when={props.task}
      fallback={
        <div class="kb-empty">
          <span class="kb-empty-title">{app.t("toast.noTask")}</span>
        </div>
      }
    >
      {(task) => (
        <>
          <div class={props.drawer ? "kb-detail kb-detail-drawer-inner" : "kb-detail"}>
            <div class="kb-detail-head">
            <IconButton
              icon={props.drawer ? "close" : "arrow-left"}
              label={props.drawer ? app.t("action.close") : app.t("action.back")}
              size="small"
              onClick={props.onBack}
            />
            <span class="kb-detail-title">{task().title}</span>
            <Show when={!isSimple() || status() !== "none"}>
              <span
                class="kb-chip"
                data-tone={status() === "running" ? "warning" : status() === "idle" ? "success" : undefined}
              >
                <StatusDot status={status()} /> {app.t(statusLabelKey(status()))}
              </span>
            </Show>
          </div>

          <div class="kb-detail-actions">
            <Show when={!isSimple()}>
              <Button variant="contrast" size="small" icon="terminal" onClick={() => void app.copyCommand(task())}>
                {app.t("action.copyCommand")}
              </Button>
              <Button variant="neutral" size="small" icon="external" onClick={() => app.openEditor(task())}>
                {app.t("action.openEditor")}
              </Button>
              <Show when={task().prompt}>
                <Button variant="ghost" size="small" icon="prompt" onClick={() => void app.copyPrompt(task())}>
                  {app.t("action.copyPrompt")}
                </Button>
              </Show>
              <For each={profiles()}>
                {(profile) => (
                  <button
                    type="button"
                    class="kb-btn"
                    data-variant="neutral"
                    data-size="small"
                    data-profile-id={profile.id}
                    title={app.commandForProfile(task(), profile)}
                    onClick={() => void app.copyWithProfile(task(), profile)}
                  >
                    <span>{profile.name}</span>
                  </button>
                )}
              </For>
            </Show>
            <Button
              variant={isSimple() ? "neutral" : "ghost"}
              size="small"
              icon="file-text"
              data-action="copy-brief"
              onClick={() => void app.copyBrief(task(), isSimple() ? undefined : changes())}
            >
              {app.t("action.copyBrief")}
            </Button>
            <Show when={externalUrl()}>
              <Button variant={isSimple() ? "neutral" : "ghost"} size="small" icon="link" onClick={() => app.openUrl(task())}>
                {app.t("action.openUrl")}
              </Button>
            </Show>
            <Button variant={isSimple() && !externalUrl() ? "neutral" : "ghost"} size="small" icon="edit" onClick={() => props.onEdit(task())}>
              {app.t("action.edit")}
            </Button>
            <Button
              variant="ghost"
              size="small"
              icon="copy"
              data-action="save-template"
              onClick={() => void app.saveTaskTemplate(task())}
            >
              {app.t("template.saveFromTask")}
            </Button>
            <Button variant="ghost" size="small" icon="archive" onClick={() => props.onArchive(task())}>
              {app.t("action.archive")}
            </Button>
            <Button variant="ghost" size="small" icon="trash" onClick={() => props.onDelete(task())}>
              {app.t("action.delete")}
            </Button>
          </div>

          <Show when={inQaStage()}>
            <div class="kb-section kb-qa-review" data-detail="qa-review">
              <div class="kb-section-head">
                <span class="kb-section-title">{app.t("qa.review")}</span>
                <Show when={qaStage()}>
                  {(stage) => <span class="kb-section-detail">{stage().name}</span>}
                </Show>
              </div>
              <div class="kb-qa-actions">
                <Show when={!isSimple()}>
                  <input
                    type="text"
                    class="kb-input kb-qa-note"
                    placeholder={app.t("qa.notePlaceholder")}
                    aria-label={app.t("qa.notePlaceholder")}
                    value={reviewNote()}
                    onInput={(event) => setReviewNote(event.currentTarget.value)}
                  />
                </Show>
                <div class="kb-qa-buttons">
                  <Show when={!isSimple()}>
                    <Button
                      variant="contrast"
                      size="small"
                      data-action="qa-approve"
                      busy={reviewBusy()}
                      disabled={!finalStage() || task().categoryID === finalStage()?.id}
                      onClick={() => void approveTask(task())}
                    >
                      {app.t("qa.approve")}
                    </Button>
                    <Button
                      variant="neutral"
                      size="small"
                      data-action="qa-request-changes"
                      busy={reviewBusy()}
                      disabled={!adjustmentsStage()}
                      onClick={() => void requestAdjustments(task())}
                    >
                      {app.t("qa.requestChanges")}
                    </Button>
                  </Show>
                  <Button
                    variant="danger"
                    size="small"
                    icon="undo"
                    data-action="qa-reject"
                    onClick={() => setRejectOpen(true)}
                  >
                    {app.t("qa.reject.button")}
                  </Button>
                  <Show when={!isSimple()}>
                    <Button
                      variant="ghost"
                      size="small"
                      icon="copy"
                      data-action="qa-copy-merge"
                      disabled={!task().branch}
                      onClick={() => copyMergeCommand(task())}
                    >
                      {app.t("qa.copyMerge")}
                    </Button>
                  </Show>
                </div>
              </div>
            </div>
          </Show>

          <Show when={isSimple()}>{renderChecklistSection(task())}</Show>

          <Show when={isSimple() && task().notes}>
            <div class="kb-section">
              <span class="kb-section-title">{app.t("task.field.notes")}</span>
              <span class="kb-note kb-preserve">{task().notes}</span>
            </div>
          </Show>

          <Show when={isSimple() && tags().length > 0}>
            <div class="kb-section">
              <span class="kb-section-title">{app.t("task.field.tags")}</span>
              <div class="kb-card-tags">
                <For each={tags()}>
                  {(tag) => (
                    <span class="kb-tag" style={{ "--kb-tag": tag.color }}>
                      {tag.name}
                    </span>
                  )}
                </For>
              </div>
            </div>
          </Show>

          <Show when={isSimple() && links().length > 0}>{renderLinksSection(task())}</Show>

          <dl class="kb-grid">
            <dt>{app.t("detail.project")}</dt>
            <dd>{task().projectName}</dd>
            <Show when={claim()}>
              {(activeClaim) => {
                const remainingMin = () =>
                  Math.max(1, Math.ceil((activeClaim().expiresAt - Date.now()) / 60_000))
                return (
                  <>
                    <dt>{app.t("detail.claim")}</dt>
                    <dd data-detail="claim">
                      <span class="kb-badge kb-badge-claim">
                        {activeClaim().owner}
                      </span>
                      <span class="kb-note">
                        {app.t("detail.claim.expires", { min: remainingMin() })}
                      </span>
                      <Button
                        variant="ghost"
                        size="small"
                        data-action="release-claim"
                        onClick={() => void app.releaseClaim(task().projectID, task().id)}
                      >
                        {app.t("action.releaseClaim")}
                      </Button>
                    </dd>
                  </>
                )
              }}
            </Show>
            <Show when={!isSimple()}>
              <dt>{app.t("detail.branch")}</dt>
              <dd class="kb-mono">
                {task().branch}{" "}
                <IconButton icon="copy" label={app.t("action.copy")} size="small" onClick={() => void app.copy(task().branch)} />
              </dd>
              <Show when={task().baseBranch}>
                <dt>{app.t("detail.base")}</dt>
                <dd class="kb-mono">{task().baseBranch}</dd>
              </Show>
              <Show when={hasManagedWorktree(task())}>
                <dt>{app.t("detail.worktree")}</dt>
                <dd class="kb-mono">
                  <span title={task().worktreePath}>{baseName(task().worktreePath)}</span>{" "}
                  <Show when={task().worktreeMode}>
                    <span class="kb-badge">{task().worktreeMode}</span>{" "}
                  </Show>
                  <IconButton
                    icon="copy"
                    label={app.t("action.copyPath")}
                    size="small"
                    onClick={() => void app.copy(task().worktreePath!)}
                  />
                </dd>
              </Show>
            </Show>
            <Show when={task().revision}>
              <dt>{app.t("detail.revision")}</dt>
              <dd class="kb-mono" data-detail="revision">
                <span class="kb-badge kb-badge-rev">{task().revision}</span>
              </dd>
            </Show>
            <Show when={task().assignee}>
              <dt>{app.t("detail.assignee")}</dt>
              <dd data-detail="assignee">{task().assignee}</dd>
            </Show>
            <Show when={task().approvalStatus}>
              {(approval) => (
                <>
                  <dt>{app.t("detail.approval")}</dt>
                  <dd data-detail="approval">
                    <span class="kb-badge kb-badge-approval" data-approval={approval()}>
                      {app.t(`approval.${approval()}`)}
                    </span>
                  </dd>
                </>
              )}
            </Show>
            <dt>{app.t("detail.stageAge")}</dt>
            <dd data-detail="stageAge">
              {stageAge() === 0
                ? app.t("detail.stageAge.today")
                : app.t("detail.stageAge.days", { days: stageAge() })}
            </dd>
            <Show when={task().dueDate}>
              {(due) => {
                const state = () => dueDateState(due())
                return (
                  <>
                    <dt>{app.t("detail.dueDate")}</dt>
                    <dd class="kb-mono" data-detail="dueDate">
                      <span>{due()}</span>
                      <Show when={state()}>
                        {(st) => (
                          <span class="kb-badge kb-badge-due" data-due={st()}>
                            {app.t(
                              st() === "overdue"
                                ? "due.overdue"
                                : st() === "soon"
                                  ? "due.soon"
                                  : "due.onTrack",
                            )}
                          </span>
                        )}
                      </Show>
                    </dd>
                  </>
                )
              }}
            </Show>
            <Show when={task().directory}>
              <dt>{isSimple() ? app.t("detail.folder.simple") : app.t("detail.folder")}</dt>
              <dd class="kb-mono">
                <span title={task().directory}>{task().directory}</span>{" "}
                <IconButton
                  icon="copy"
                  label={app.t("action.copyPath")}
                  size="small"
                  onClick={() => void app.copy(task().directory!)}
                />
              </dd>
            </Show>
            <Show when={!isSimple()}>
              <Show when={!hasManagedWorktree(task()) && !task().directory}>
                <dt>{app.t("detail.worktree")}</dt>
                <dd>
                  <span class="kb-note">{app.t("task.noWorktree")}</span>
                </dd>
              </Show>
              <Show when={live()?.harness ?? task().harness}>
                <dt>{app.t("detail.harness")}</dt>
                <dd class="kb-mono" data-detail="harness">{live()?.harness ?? task().harness}</dd>
              </Show>
              <Show when={modelLabel()}>
                <dt>{app.t("detail.model")}</dt>
                <dd class="kb-mono" data-detail="model">{modelLabel()}</dd>
              </Show>
              <Show when={task().effort}>
                <dt>{app.t("detail.effort")}</dt>
                <dd class="kb-mono" data-detail="effort">{task().effort}</dd>
              </Show>
              <dt>{app.t("detail.cost")}</dt>
              <dd>{formatCost(live()?.cost)}</dd>
            </Show>
            <dt>{app.t("task.created")}</dt>
            <dd>{timeAgo(task().createdAt)}</dd>
            <dt>{app.t("task.updated")}</dt>
            <dd>{timeAgo(task().updatedAt)}</dd>
            <Show when={!isSimple() && (live()?.sessionID ?? task().sessionID)}>
              <dt>{app.t("detail.session")}</dt>
              <dd class="kb-mono">
                {shortID(live()?.sessionID ?? task().sessionID)}
                <Show when={live()?.sessionTitle}> · {live()!.sessionTitle}</Show>
              </dd>
            </Show>
          </dl>

          <Show when={blockers().length > 0}>
            <div class="kb-section" data-detail="blockedBy">
              <span class="kb-section-title">{app.t("detail.blockedBy")}</span>
              <div class="kb-dep-links">
                <For each={blockers()}>
                  {(linked) => (
                    <button
                      type="button"
                      class="kb-dep-link"
                      data-tone="danger"
                      onClick={() => app.selectTask(linked.id)}
                    >
                      <Show when={linked.revision}>
                        <span class="kb-badge kb-badge-rev">{linked.revision}</span>
                      </Show>
                      <span>{linked.title}</span>
                    </button>
                  )}
                </For>
              </div>
            </div>
          </Show>

          <Show when={blocks().length > 0}>
            <div class="kb-section" data-detail="blocks">
              <span class="kb-section-title">{app.t("detail.blocks")}</span>
              <div class="kb-dep-links">
                <For each={blocks()}>
                  {(linked) => (
                    <button
                      type="button"
                      class="kb-dep-link"
                      onClick={() => app.selectTask(linked.id)}
                    >
                      <Show when={linked.revision}>
                        <span class="kb-badge kb-badge-rev">{linked.revision}</span>
                      </Show>
                      <span>{linked.title}</span>
                    </button>
                  )}
                </For>
              </div>
            </div>
          </Show>

          <Show when={!isSimple()}>
            <div class="kb-section">
              <div class="kb-section-head">
                <span class="kb-section-title">Command</span>
                <IconButton
                  icon="copy"
                  label={app.t("action.copyCommand")}
                  size="small"
                  onClick={() => void app.copyCommand(task())}
                />
              </div>
              <pre class="kb-code-block">{app.commandFor(task())}</pre>
            </div>

            <Show when={task().prompt}>
              <div class="kb-section">
                <div class="kb-section-head">
                  <span class="kb-section-title">{app.t("detail.prompt")}</span>
                  <IconButton
                    icon="copy"
                    label={app.t("action.copyPrompt")}
                    size="small"
                    onClick={() => void app.copyPrompt(task())}
                  />
                </div>
                <pre class="kb-code-block">{task().prompt}</pre>
              </div>
            </Show>

            <div class="kb-section kb-logs-section" data-detail="logs">
              <div class="kb-section-head">
                <span class="kb-section-title">{app.t("detail.logs")}</span>
                <Show when={lastRun()}>
                  {(run) => (
                    <span class="kb-badge kb-run-state" data-state={run().state}>
                      {app.t(`detail.logs.state.${run().state}`)}
                    </span>
                  )}
                </Show>
                <Show when={lastRun()?.exitCode !== undefined && lastRun()?.exitCode !== null}>
                  <span class="kb-section-detail kb-mono">
                    {app.t("detail.logs.exit", { code: lastRun()!.exitCode! })}
                  </span>
                </Show>
                <span class="kb-foot-grow" />
                <label class="kb-log-toggle">
                  <input
                    type="checkbox"
                    checked={autoScroll()}
                    onChange={(event) => setAutoScroll(event.currentTarget.checked)}
                  />
                  <span>{app.t("detail.logs.autoScroll")}</span>
                </label>
                <Button
                  variant="ghost"
                  size="small"
                  icon="copy"
                  data-action="copy-log"
                  disabled={logLines().length === 0}
                  onClick={copyLogs}
                >
                  {app.t("detail.logs.copy")}
                </Button>
                <Show when={lastRun()?.state === "running"}>
                  <Button
                    variant="danger"
                    size="small"
                    data-action="stop-execution"
                    busy={stopping()}
                    onClick={() => void stopExecution(task())}
                  >
                    {app.t("action.stopExecution")}
                  </Button>
                </Show>
                <Show when={canRetryLogs()}>
                  <Button
                    variant="neutral"
                    size="small"
                    icon="refresh"
                    data-action="retry-execution"
                    onClick={() => retryExecution(task())}
                  >
                    {app.t("action.retry")}
                  </Button>
                </Show>
              </div>
              <Show when={lastRun()}>
                {(run) => (
                  <div class="kb-log-meta kb-mono">
                    <span>{run().harnessId || "—"}</span>
                    <Show when={run().model}>
                      <span>· {run().model}</span>
                    </Show>
                    <Show when={run().agent}>
                      <span>· {run().agent}</span>
                    </Show>
                  </div>
                )}
              </Show>
              <div
                class="kb-log-viewer"
                ref={logViewerEl}
                role="log"
                aria-live="polite"
                data-state={lastRun()?.state ?? "idle"}
              >
                <Show
                  when={logLines().length > 0}
                  fallback={<div class="kb-log-empty">{app.t("detail.logs.empty")}</div>}
                >
                  <For each={logLines()}>
                    {(line) => (
                      <div class="kb-log-line" data-stream={line.stream}>
                        <span class="kb-log-time">{formatLogTime(line.ts)}</span>
                        <span class="kb-log-text">{line.line}</span>
                      </div>
                    )}
                  </For>
                </Show>
              </div>
            </div>

            <Show when={task().notes}>
              <div class="kb-section">
                <span class="kb-section-title">{app.t("task.field.notes")}</span>
                <span class="kb-note kb-preserve">{task().notes}</span>
              </div>
            </Show>

            <Show when={tags().length > 0}>
              <div class="kb-section">
                <span class="kb-section-title">{app.t("task.field.tags")}</span>
                <div class="kb-card-tags">
                  <For each={tags()}>
                    {(tag) => (
                      <span class="kb-tag" style={{ "--kb-tag": tag.color }}>
                        {tag.name}
                      </span>
                    )}
                  </For>
                </div>
              </div>
            </Show>

            {renderChecklistSection(task())}

            {renderLinksSection(task())}

            <Show when={(task().runs?.length ?? 0) > 0}>
              <div class="kb-section" data-detail="runs">
                <div class="kb-section-head">
                  <span class="kb-section-title">{app.t("detail.runs")}</span>
                  <span class="kb-section-detail">{task().runs!.length}</span>
                </div>
                <div class="kb-runs-list">
                  <For each={[...(task().runs ?? [])].sort((a, b) => b.finishedAt - a.finishedAt)}>
                    {(run) => (
                      <div class="kb-run-row" data-run-id={run.id} data-outcome={run.outcome}>
                        <div class="kb-run-badges">
                          <Show when={run.harness}>
                            <span class="kb-badge" data-badge="harness">{run.harness}</span>
                          </Show>
                          <Show when={run.model}>
                            <span class="kb-badge kb-badge-model" data-badge="model">{run.model}</span>
                          </Show>
                          <Show when={!run.harness && !run.model}>
                            <span class="kb-note">unknown</span>
                          </Show>
                        </div>
                        <span class="kb-run-meta kb-mono">{formatDuration(run.durationMs)}</span>
                        <span class="kb-run-meta kb-mono">{formatCost(run.cost)}</span>
                        <span class="kb-badge kb-run-outcome" data-outcome={run.outcome}>
                          {app.t(`detail.runs.outcome.${run.outcome}`)}
                        </span>
                      </div>
                    )}
                  </For>
                </div>
              </div>
            </Show>

            <Show when={(live()?.subagents.length ?? 0) > 0}>
              <div class="kb-section">
                <div class="kb-section-head">
                  <span class="kb-section-title">{app.t("detail.subagents")}</span>
                  <Show when={(live()?.runningSubagents ?? 0) > 0}>
                    <span class="kb-section-detail kb-tone-warning">
                      {app.t("card.runningSubagents", { count: live()!.runningSubagents })}
                    </span>
                  </Show>
                </div>
                <div class="kb-list">
                  <For each={live()?.subagents ?? []}>
                    {(subagent) => (
                      <div class="kb-row">
                        <StatusDot status={subagent.status} label={app.t(statusLabelKey(subagent.status))} />
                        <span class="kb-row-main" title={subagent.title}>
                          {subagent.title}
                        </span>
                        <Show when={subagent.todos && subagent.todos.total > 0}>
                          <span class="kb-row-meta">
                            {subagent.todos!.done}/{subagent.todos!.total}
                          </span>
                        </Show>
                        <span class="kb-row-meta">{formatCost(subagent.cost)}</span>
                      </div>
                    )}
                  </For>
                </div>
              </div>
            </Show>

            <div class="kb-section">
              <div class="kb-section-head">
                <span class="kb-section-title">{app.t("detail.changes")}</span>
                <Show when={changes()?.base}>
                  <span class="kb-section-detail">{app.t("detail.changes.branch", { base: changes()!.base! })}</span>
                </Show>
                <span class="kb-foot-grow" />
                <IconButton
                  icon="refresh"
                  label={app.t("detail.changes.refresh")}
                  size="small"
                  busy={changesLoading()}
                  onClick={() => refreshChanges(task())}
                />
              </div>
              <Show when={changesLoading()}>
                <Loader size="small" />
              </Show>
              <Show when={changesError() && !changesLoading()}>
                <span class="kb-note">{app.t("detail.changes.error")}</span>
              </Show>
              <Show when={changes() && !changesLoading()}>
                <Show
                  when={(changes()?.files.length ?? 0) > 0}
                  fallback={<span class="kb-note">{app.t("detail.changes.empty")}</span>}
                >
                  <div class="kb-row">
                    <span class="kb-row-main">{app.t("detail.changes.files", { count: changes()!.files.length })}</span>
                    <span class="kb-add">{app.t("detail.additions", { count: changes()!.additions })}</span>
                    <span class="kb-del">{app.t("detail.deletions", { count: changes()!.deletions })}</span>
                  </div>
                  <div class="kb-changes">
                    <For each={changes()!.files.slice(0, 60)}>
                      {(file) => (
                        <div class="kb-change">
                          <span class="kb-row-icon" aria-hidden="true">
                            {file.status === "added"
                              ? "A"
                              : file.status === "deleted"
                                ? "D"
                                : file.status === "untracked"
                                  ? "?"
                                  : "M"}
                          </span>
                          <span class="kb-change-file" title={file.file}>
                            {file.file}
                          </span>
                          <span class="kb-add">+{file.additions}</span>
                          <span class="kb-del">−{file.deletions}</span>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </Show>
              <Show when={!changes() && !changesLoading() && !changesError()}>
                <span class="kb-note">{app.t("detail.changes.empty")}</span>
              </Show>
              <div class="kb-row">
                <span class="kb-note kb-mono" title={taskDirectory(task())}>
                  {taskDirectory(task())}
                </span>
              </div>
            </div>

            <div class="kb-section kb-diff-section" data-detail="diff">
              <div class="kb-section-head">
                <button
                  type="button"
                  class="kb-diff-toggle"
                  data-action="toggle-diff"
                  aria-expanded={diffOpen()}
                  onClick={() => setDiffOpen(!diffOpen())}
                >
                  <span class="kb-diff-chevron" aria-hidden="true">
                    {diffOpen() ? "▾" : "▸"}
                  </span>
                  <span class="kb-section-title">{app.t("detail.diff")}</span>
                  <Show when={(changes()?.files.length ?? 0) > 0}>
                    <span class="kb-section-detail">
                      {app.t("detail.changes.files", { count: changes()!.files.length })}
                    </span>
                  </Show>
                </button>
                <span class="kb-foot-grow" />
                <Show when={diffOpen()}>
                  <IconButton
                    icon="refresh"
                    label={app.t("detail.diff.refresh")}
                    size="small"
                    busy={diffLoading()}
                    onClick={() => void loadDiff(task(), diffFile())}
                  />
                </Show>
              </div>
              <Show when={diffOpen()}>
                <div class="kb-diff-toolbar">
                  <label class="kb-diff-file-label">
                    <span class="kb-note">{app.t("detail.diff.file")}</span>
                    <select
                      class="kb-select kb-diff-file-select"
                      data-action="diff-file"
                      aria-label={app.t("detail.diff.file")}
                      value={diffFile() ?? ""}
                      onChange={(event) => setDiffFile(event.currentTarget.value || undefined)}
                    >
                      <option value="">{app.t("detail.diff.allFiles")}</option>
                      <For each={changes()?.files ?? []}>
                        {(file) => <option value={file.file}>{file.file}</option>}
                      </For>
                      <Show
                        when={
                          diffFile() !== undefined &&
                          !(changes()?.files ?? []).some((file) => file.file === diffFile())
                        }
                      >
                        <option value={diffFile()}>{diffFile()}</option>
                      </Show>
                    </select>
                  </label>
                </div>
                <Show when={diffLoading()}>
                  <Loader size="small" />
                </Show>
                <Show when={diffError() && !diffLoading()}>
                  <span class="kb-note">{app.t("detail.diff.error")}</span>
                </Show>
                <Show when={!diffLoading() && !diffError()}>
                  <Show
                    when={diffLines().length > 0}
                    fallback={<span class="kb-note">{app.t("detail.diff.empty")}</span>}
                  >
                    <Show when={diff()?.truncated}>
                      <span class="kb-badge kb-diff-truncated">
                        {app.t("detail.diff.truncated", {
                          kb: Math.round((diff()?.maxBytes ?? 200_000) / 1000),
                        })}
                      </span>
                    </Show>
                    <div class="kb-diff-viewer" role="region" aria-label={app.t("detail.diff")}>
                      <For each={diffLines()}>
                        {(line) => (
                          <div class="kb-diff-line" data-kind={line.kind} data-line={line.index}>
                            <span class="kb-diff-text">{line.text || " "}</span>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>
                </Show>
              </Show>
            </div>
          </Show>

          {renderActivitySection(task())}
          </div>
          <Show when={rejectOpen()}>
            <RejectTaskDialog task={task()} onClose={() => setRejectOpen(false)} />
          </Show>
        </>
      )}
    </Show>
  )
}
