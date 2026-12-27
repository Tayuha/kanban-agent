import { For, Show } from "solid-js"
import { hasManagedWorktree, taskTags } from "../../shared/board.ts"
import { baseName, timeAgo } from "../../shared/format.ts"
import { visibleArchive } from "../../shared/select.ts"
import type { Task } from "../../shared/types.ts"
import { useApp } from "../context.tsx"
import { Button, Menu } from "../ui/primitives.tsx"

type ArchiveViewProps = {
  projectID: string
  query: string
  tagIDs: readonly string[]
}

export function ArchiveView(props: ArchiveViewProps) {
  const app = useApp()
  const board = () => app.board(props.projectID)
  const isSimple = () => app.kanbanMode(props.projectID) === "simple"
  const tasks = () => visibleArchive(board(), props.projectID, props.query, props.tagIDs)
  const locationOf = (task: Task) =>
    task.directory ?? (hasManagedWorktree(task) ? task.worktreePath : undefined)

  const remove = async (task: Task, removeWorktree: boolean) => {
    const ok = await app.confirm({
      title: app.t("task.delete.title"),
      description: app.t("task.delete.description", { title: task.title }),
      confirmLabel: app.t("action.delete"),
      danger: true,
    })
    if (!ok) return
    try {
      await app.deleteTask(task, removeWorktree)
    } catch (error) {
      app.toast("error", app.t("task.error.deleteWorktree"), error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <div class="kb-archive">
      <Show
        when={tasks().length > 0}
        fallback={
          <div class="kb-empty">
            <span class="kb-empty-title">
              {props.query.trim()
                ? app.t("archive.empty.search")
                : props.tagIDs.length > 0
                  ? app.t("archive.empty.tags")
                  : app.t("archive.empty")}
            </span>
          </div>
        }
      >
        <For each={tasks()}>
          {(task) => (
            <div class="kb-archive-row">
              <div class="kb-archive-main">
                <span class="kb-archive-title">{task.title}</span>
                <span class="kb-archive-meta">
                  {locationOf(task) ? baseName(locationOf(task)!) : task.projectName} ·{" "}
                  {app.t("archive.archivedAt", { time: timeAgo(task.archivedAt ?? task.updatedAt) })}
                </span>
                <Show when={!isSimple() && task.branch}>
                  <span class="kb-archive-meta kb-mono">{task.branch}</span>
                </Show>
                <Show when={taskTags(board(), task).length > 0}>
                  <div class="kb-card-tags">
                    <For each={taskTags(board(), task)}>
                      {(tag) => (
                        <span class="kb-tag" style={{ "--kb-tag": tag.color }}>
                          {tag.name}
                        </span>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
              <Button variant="ghost" size="small" icon="undo" onClick={() => void app.restoreTask(task)}>
                {app.t("action.restore")}
              </Button>
              <Menu
                label={task.title}
                items={[
                  {
                    label: app.t("archive.delete"),
                    icon: "trash",
                    danger: true,
                    onSelect: () => void remove(task, false),
                  },
                  ...(hasManagedWorktree(task)
                    ? [
                        {
                          label: `${app.t("archive.delete")} · ${app.t("detail.worktree")}`,
                          icon: "worktree" as const,
                          danger: true,
                          onSelect: () => void remove(task, true),
                        },
                      ]
                    : []),
                ]}
              />
            </div>
          )}
        </For>
      </Show>
    </div>
  )
}
