import { blockingTasks, categories, dueDateState, taskDirectory, taskTags } from "./board.ts"
import { t } from "./i18n.ts"
import type { Board, KanbanMode, Locale, Task, TodoItem, VcsSummary } from "./types.ts"

export type TaskBriefOptions = {
  locale: Locale
  mode: KanbanMode
  vcsSummary?: VcsSummary | null
}

function isCompleted(item: TodoItem): boolean {
  return item.completed === true || item.status === "completed"
}

function dueStateLabel(state: "overdue" | "soon" | "ok" | undefined, locale: Locale): string | undefined {
  if (state === "overdue") return t("due.overdue", undefined, locale)
  if (state === "soon") return t("due.soon", undefined, locale)
  if (state === "ok") return t("due.onTrack", undefined, locale)
  return undefined
}

/**
 * Generates a self-contained, model-agnostic Markdown brief for a single task
 * that can be pasted into any AI chat, CLI harness, or evaluation runner.
 */
export function renderTaskBriefMarkdown(
  board: Board,
  task: Task,
  options: TaskBriefOptions,
): string {
  const { locale, mode, vcsSummary } = options
  const pt = locale === "pt-BR"
  const cols = categories(board, task.projectID)
  const stageByID = new Map(cols.map((col) => [col.id, col.name]))
  const stageName = stageByID.get(task.categoryID) ?? task.categoryID
  const tags = taskTags(board, task)
  const blockers = blockingTasks(board, task)

  const lines: string[] = [`# ${task.title}`, ""]

  const meta: string[] = []
  meta.push(`- **${pt ? "Projeto" : "Project"}:** ${task.projectName}`)
  meta.push(`- **${pt ? "Etapa" : "Stage"}:** ${stageName}`)
  if (task.revision) {
    meta.push(`- **${pt ? "Revisão" : "Revision"}:** ${task.revision}`)
  }
  if (task.dueDate) {
    const state = dueStateLabel(dueDateState(task.dueDate), locale)
    meta.push(
      `- **${pt ? "Prazo" : "Due date"}:** ${task.dueDate}${state ? ` (${state})` : ""}`,
    )
  }
  if (task.assignee) {
    meta.push(`- **${pt ? "Responsável" : "Assignee"}:** ${task.assignee}`)
  }
  if (task.approvalStatus) {
    meta.push(
      `- **${pt ? "Aprovação" : "Approval"}:** ${t(`approval.${task.approvalStatus}`, undefined, locale)}`,
    )
  }
  if (tags.length > 0) {
    meta.push(`- **Tags:** ${tags.map((tag) => tag.name).join(", ")}`)
  }
  if (mode === "full") {
    if (task.branch) {
      meta.push(`- **Branch:** \`${task.branch}\``)
    }
    if (task.baseBranch) {
      meta.push(`- **${pt ? "Branch base" : "Base branch"}:** \`${task.baseBranch}\``)
    }
    const dir = taskDirectory(task)
    if (dir) {
      meta.push(`- **${pt ? "Diretório / Worktree" : "Directory / Worktree"}:** \`${dir}\``)
    }
    if (task.harness) {
      meta.push(`- **Harness:** ${task.harness}`)
    }
    if (task.model) {
      meta.push(`- **${pt ? "Modelo" : "Model"}:** ${task.model}`)
    }
  }
  lines.push(...meta)

  if (blockers.length > 0) {
    lines.push("")
    lines.push(`## ${pt ? "Bloqueios ativos" : "Active blockers"} (${blockers.length})`)
    lines.push("")
    for (const blocker of blockers) {
      const blockerStage = stageByID.get(blocker.categoryID) ?? blocker.categoryID
      lines.push(`- ${blocker.title} (${blockerStage})`)
    }
  }

  if (task.notes?.trim()) {
    lines.push("")
    lines.push(`## ${pt ? "Notas" : "Notes"}`)
    lines.push("")
    lines.push(task.notes.trim())
  }

  const todos = task.manualTodos ?? []
  if (todos.length > 0) {
    const pending = todos.filter((item) => !isCompleted(item))
    const completed = todos.filter((item) => isCompleted(item))
    lines.push("")
    lines.push(`## Checklist (${completed.length}/${todos.length})`)
    lines.push("")
    if (pending.length > 0) {
      for (const item of pending) {
        const marker =
          item.status === "in_progress"
            ? pt
              ? " *(em andamento)*"
              : " *(in progress)*"
            : ""
        lines.push(`- [ ] ${item.content}${marker}`)
      }
    }
    if (completed.length > 0) {
      for (const item of completed) {
        lines.push(`- [x] ${item.content}`)
      }
    }
  }

  if (mode === "full" && task.prompt?.trim()) {
    lines.push("")
    lines.push("## Prompt")
    lines.push("")
    lines.push(task.prompt.trim())
  }

  if (mode === "full" && vcsSummary && vcsSummary.files.length > 0) {
    lines.push("")
    lines.push(`## ${pt ? "Arquivos alterados (Git diff)" : "Changed files (Git diff)"}`)
    lines.push("")
    lines.push(
      `+${vcsSummary.additions} / -${vcsSummary.deletions} (${vcsSummary.files.length} ${
        pt
          ? vcsSummary.files.length === 1
            ? "arquivo"
            : "arquivos"
          : vcsSummary.files.length === 1
            ? "file"
            : "files"
      })`,
    )
    lines.push("")
    for (const file of vcsSummary.files) {
      lines.push(`- \`${file.status}\` \`${file.file}\` (+${file.additions} / -${file.deletions})`)
    }
  }

  return `${lines.join("\n")}\n`
}
