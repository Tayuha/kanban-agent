import { For, Index, Show, createEffect, createSignal, on, onCleanup } from "solid-js"
import {
  DEFAULT_CATEGORIES,
  MAX_TAG_DEFAULT_TODOS,
  MAX_TASK_LINKS,
  VALID_APPROVAL_STATUSES,
  addAutomation,
  addCategory,
  addTag,
  applyBoardPreset,
  categories,
  deleteAutomation,
  deleteCategory,
  deleteTag,
  generateBranch,
  hasBranch,
  mergeChecklistItems,
  moveCategory,
  normalizeTagDefaultTodos,
  normalizeTaskLinks,
  rejectTaskForFixes,
  stageChecklistTemplate,
  tagsOf,
  toggleAutomation,
  updateCategory,
  updateTag,
  updateTask as updateTaskModel,
  validateBranch,
  wouldCreateCycle,
} from "../../shared/board.ts"
import { normalizeHarnessId, supportedEffortsForModel } from "../../shared/effort.ts"
import { safeExternalUrl } from "../../shared/handoff.ts"
import type {
  ApprovalStatus,
  AutomationTrigger,
  BoardAutomationRule,
  BoardPreset,
  ReasoningEffort,
  Tag,
  Task,
  TaskLink,
  TodoItem,
  WorktreeMode,
} from "../../shared/types.ts"
import type { BranchList, HarnessInfo } from "../api-client.ts"
import { useApp } from "../context.tsx"
import { Button, Dialog, IconButton, Select, Switch, TextInput } from "../ui/primitives.tsx"
import { Field, SwitchRow } from "./common.tsx"

const DEFAULT_BASE = "__kanban_agent_default__"

export function TaskDialog(props: {
  initialProjectID: string
  initialCategoryID?: string
  task?: Task
  onOpenTags(projectID: string): void
  onClose(): void
}) {
  const app = useApp()
  const editing = () => props.task !== undefined
  const suggested = generateBranch()
  const initialProjectID = props.task?.projectID ?? props.initialProjectID
  const boardFor = (projectID: string) => app.board(projectID)

  const initialCategory = () => {
    const list = categories(boardFor(initialProjectID), initialProjectID)
    if (props.initialCategoryID && list.some((category) => category.id === props.initialCategoryID)) {
      return props.initialCategoryID
    }
    const preferred = app.prefs().defaultCategoryID
    if (preferred && list.some((category) => category.id === preferred)) return preferred
    return list[0]?.id ?? DEFAULT_CATEGORIES[0]!.id
  }

  const [projectID, setProjectID] = createSignal(initialProjectID)
  const [title, setTitle] = createSignal(props.task?.title ?? "")
  const [branch, setBranch] = createSignal(props.task?.branch ?? "")
  const [base, setBase] = createSignal(props.task?.baseBranch ?? "")
  const [categoryID, setCategoryID] = createSignal(props.task?.categoryID ?? initialCategory())
  const [harness, setHarness] = createSignal(props.task?.harness ?? app.prefs().defaultHarness)
  const [model, setModel] = createSignal(props.task?.model ?? app.prefs().defaultModel)
  const [effort, setEffort] = createSignal<ReasoningEffort | "">(
    props.task?.effort ?? app.prefs().defaultEffort ?? "",
  )
  const [harnessList, setHarnessList] = createSignal<HarnessInfo[]>([])
  const effortOptions = (): ReasoningEffort[] => {
    const harnessId = normalizeHarnessId(harness())
    const modelId = model().trim()
    if (!harnessId || !modelId) return []
    const discovered = harnessList().find((item) => item.id === harnessId)
    const option = discovered?.models.find((item) => (item.model ?? item.id) === modelId)
    if (option?.supportedEfforts && option.supportedEfforts.length > 0) {
      return [...option.supportedEfforts]
    }
    return (
      supportedEffortsForModel(harnessId, modelId, {
        discoveredOpenCode: app.prefs().discoveredOpenCode,
      }) ?? []
    )
  }
  const [externalUrl, setExternalUrl] = createSignal(props.task?.externalUrl ?? "")
  const [links, setLinks] = createSignal<TaskLink[]>(props.task?.links ? props.task.links.map((item) => ({ ...item })) : [])
  const [newLinkLabel, setNewLinkLabel] = createSignal("")
  const [newLinkUrl, setNewLinkUrl] = createSignal("")
  const [linkError, setLinkError] = createSignal<string | undefined>()
  const [revision, setRevision] = createSignal(props.task?.revision ?? "")
  const [dueDate, setDueDate] = createSignal(props.task?.dueDate ?? "")
  const [assignee, setAssignee] = createSignal(props.task?.assignee ?? "")
  const [approvalStatus, setApprovalStatus] = createSignal<ApprovalStatus | "">(props.task?.approvalStatus ?? "")
  const [blockedBy, setBlockedBy] = createSignal<string[]>(props.task?.blockedBy ? [...props.task.blockedBy] : [])
  const [directory, setDirectory] = createSignal(props.task?.directory ?? "")
  const [notes, setNotes] = createSignal(props.task?.notes ?? "")
  const [prompt, setPrompt] = createSignal(props.task?.prompt ?? app.prefs().initialPrompt)
  const [tagIDs, setTagIDs] = createSignal<string[]>(props.task?.tagIDs ? [...props.task.tagIDs] : [])
  const [manualTodos, setManualTodos] = createSignal<TodoItem[]>(props.task?.manualTodos ? [...props.task.manualTodos] : [])
  const [newTodo, setNewTodo] = createSignal("")
  const [selectedTemplateID, setSelectedTemplateID] = createSignal("")
  const [makeWorktree, setMakeWorktree] = createSignal(!editing() && app.kanbanMode(initialProjectID) !== "simple")
  const [worktreeMode, setWorktreeMode] = createSignal<WorktreeMode>(app.prefs().defaultWorktreeMode)
  const [attachExisting, setAttachExisting] = createSignal(false)
  const [branches, setBranches] = createSignal<BranchList>({ isRepo: false, branches: [] })
  const [checking, setChecking] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>()
  let branchRequest = 0

  const isSimple = () => app.kanbanMode(projectID()) === "simple"
  const pt = () => app.locale() === "pt-BR"
  const ui = (en: string, ptBR: string) => (pt() ? ptBR : en)

  createEffect(() => {
    const options = effortOptions()
    const current = effort()
    if (current && !options.includes(current)) setEffort("")
  })

  createEffect(
    on(projectID, (id) => {
      if (isSimple()) {
        setHarnessList([])
        return
      }
      let cancelled = false
      void app
        .fetchHarnesses(id)
        .then((list) => {
          if (!cancelled) setHarnessList(list)
        })
        .catch(() => {
          if (!cancelled) setHarnessList([])
        })
      onCleanup(() => {
        cancelled = true
      })
    }),
  )
  const project = () => app.projects().find((row) => row.id === projectID())
  const currentBranch = () => branch().trim() || suggested
  const templates = () => boardFor(projectID()).taskTemplates ?? []
  const selectedTagChecklistTemplates = (): Tag[] => {
    const selected = new Set(tagIDs())
    return tagsOf(boardFor(projectID()), projectID()).filter(
      (tag) => tag.role === "primary" && selected.has(tag.id) && (tag.defaultTodos?.length ?? 0) > 0,
    )
  }

  const applyTemplate = (templateID: string) => {
    setSelectedTemplateID(templateID)
    if (!templateID) return
    const currentBoard = boardFor(projectID())
    const tpl = currentBoard.taskTemplates?.find((item) => item.id === templateID)
    if (!tpl) return
    const validCategories = categories(currentBoard, projectID())
    if (tpl.defaultCategoryID && validCategories.some((c) => c.id === tpl.defaultCategoryID)) {
      setCategoryID(tpl.defaultCategoryID)
    }
    const validTags = new Set(tagsOf(currentBoard, projectID()).map((tag) => tag.id))
    setTagIDs((tpl.tagIDs ?? []).filter((tagID) => validTags.has(tagID)))
    setNotes(tpl.notes ?? "")
    setManualTodos(
      (tpl.manualTodos ?? []).map((item) => ({
        content: item.content,
        status: "pending" as const,
        completed: false,
      })),
    )
    setRevision(tpl.revision ?? "")
    setAssignee(tpl.assignee ?? "")
    setApprovalStatus(tpl.approvalStatus ?? "")
    if (!isSimple()) {
      setHarness(tpl.harness ?? app.prefs().defaultHarness)
      setModel(tpl.model ?? app.prefs().defaultModel)
      setEffort("")
      setPrompt(tpl.prompt ?? app.prefs().initialPrompt)
    }
    app.toast("success", app.t("template.applied", { name: tpl.name }))
  }

  const addChecklistItem = () => {
    const content = newTodo().trim()
    if (!content) return
    setManualTodos((items) => [...items, { content, status: "pending", completed: false }])
    setNewTodo("")
  }

  const removeChecklistItem = (index: number) => {
    setManualTodos((items) => items.filter((_, i) => i !== index))
  }

  const loadChecklistTemplate = () => {
    const res = mergeChecklistItems(manualTodos(), stageChecklistTemplate(categoryID(), app.locale()))
    if (res.added > 0) {
      setManualTodos(res.items)
      app.toast("success", app.t("checklist.templateLoaded", { count: res.added }))
    } else {
      app.toast("default", app.t("checklist.templateNoNew"))
    }
  }

  const applyTagChecklist = (tag: Tag) => {
    const template: TodoItem[] = (tag.defaultTodos ?? []).map((content) => ({
      content,
      status: "pending" as const,
      completed: false,
    }))
    const res = mergeChecklistItems(manualTodos(), template)
    if (res.added > 0) {
      setManualTodos(res.items)
      app.toast("success", app.t("checklist.tagApplied", { count: res.added, tag: tag.name }))
    } else {
      app.toast("default", app.t("checklist.tagNoNew", { tag: tag.name }))
    }
  }

  const addLink = () => {
    setLinkError(undefined)
    const rawUrl = newLinkUrl().trim()
    if (!rawUrl) return
    const safeUrl = safeExternalUrl(rawUrl)
    if (!safeUrl) {
      setLinkError(ui("Use an http:// or https:// URL.", "Use uma URL http:// ou https://."))
      return
    }
    const current = links()
    if (current.some((item) => item.url === safeUrl)) {
      setLinkError(ui("This link is already added.", "Este link já foi adicionado."))
      return
    }
    if (current.length >= MAX_TASK_LINKS) {
      setLinkError(
        ui(`Maximum of ${MAX_TASK_LINKS} links per card.`, `Máximo de ${MAX_TASK_LINKS} links por cartão.`),
      )
      return
    }
    const next = normalizeTaskLinks([...current, { label: newLinkLabel().trim(), url: safeUrl }])
    if (next) setLinks(next)
    setNewLinkLabel("")
    setNewLinkUrl("")
  }

  const removeLink = (index: number) => {
    setLinkError(undefined)
    setLinks((items) => items.filter((_, i) => i !== index))
  }

  const linksChanged = (next: readonly TaskLink[], prev: readonly TaskLink[] | undefined): boolean => {
    const before = prev ?? []
    if (next.length !== before.length) return true
    return next.some((item, i) => item.label !== before[i]?.label || item.url !== before[i]?.url)
  }

  const buildFinalLinks = (): { links: TaskLink[]; error?: string } => {
    const base = [...links()]
    const pendingUrl = newLinkUrl().trim()
    if (!pendingUrl) {
      return { links: normalizeTaskLinks(base) ?? [] }
    }
    const safeUrl = safeExternalUrl(pendingUrl)
    if (!safeUrl) {
      return {
        links: base,
        error: ui("Use an http:// or https:// URL.", "Use uma URL http:// ou https://."),
      }
    }
    if (!base.some((item) => item.url === safeUrl)) {
      if (base.length >= MAX_TASK_LINKS) {
        return {
          links: base,
          error: ui(`Maximum of ${MAX_TASK_LINKS} links per card.`, `Máximo de ${MAX_TASK_LINKS} links por cartão.`),
        }
      }
      base.push({ label: newLinkLabel().trim(), url: safeUrl })
    }
    return { links: normalizeTaskLinks(base) ?? [] }
  }

  createEffect(
    on([projectID, isSimple], () => {
      const row = project()
      if (!row || editing()) return
      const token = ++branchRequest
      if (isSimple()) {
        setChecking(false)
        setBranches({ isRepo: false, branches: [] })
        setMakeWorktree(false)
        setAttachExisting(false)
        return
      }
      setChecking(true)
      setBase("")
      void app
        .branches(row.id)
        .then((result) => {
          if (token !== branchRequest) return
          setBranches(result)
          setMakeWorktree(result.isRepo)
          if (result.base) setBase(result.base)
        })
        .catch(() => {
          if (token !== branchRequest) return
          setBranches({ isRepo: false, branches: [] })
          setMakeWorktree(false)
        })
        .finally(() => {
          if (token === branchRequest) setChecking(false)
        })
    }),
  )

  createEffect(
    on(projectID, (id) => {
      const list = categories(boardFor(id), id)
      if (!list.some((category) => category.id === categoryID())) {
        setCategoryID(list[0]?.id ?? DEFAULT_CATEGORIES[0]!.id)
      }
      const validTags = new Set(tagsOf(boardFor(id), id).map((tag) => tag.id))
      setTagIDs((ids) => ids.filter((tagID) => validTags.has(tagID)))
      const validDeps = new Set(
        boardFor(id).tasks
          .filter((item) => item.projectID === id && !item.archived && (!editing() || item.id !== props.task!.id))
          .map((item) => item.id),
      )
      setBlockedBy((ids) => ids.filter((depID) => validDeps.has(depID)))
      const validTemplates = new Set((boardFor(id).taskTemplates ?? []).map((item) => item.id))
      if (selectedTemplateID() && !validTemplates.has(selectedTemplateID())) {
        setSelectedTemplateID("")
      }
    }),
  )

  const toggleTag = (tagID: string) =>
    setTagIDs((ids) => (ids.includes(tagID) ? ids.filter((id) => id !== tagID) : [...ids, tagID]))

  const toggleBlockedBy = (depID: string) =>
    setBlockedBy((ids) => (ids.includes(depID) ? ids.filter((id) => id !== depID) : [...ids, depID]))

  const dependencyCandidates = () =>
    boardFor(projectID()).tasks.filter(
      (candidate) =>
        candidate.projectID === projectID() &&
        !candidate.archived &&
        (!editing() || candidate.id !== props.task!.id) &&
        (!editing() || !wouldCreateCycle(boardFor(projectID()), props.task!.id, candidate.id)),
    )

  const validate = (): string | undefined => {
    const row = project()
    if (!row) return app.t("task.validation.project")
    if (!categories(boardFor(projectID()), projectID()).some((category) => category.id === categoryID())) {
      return app.t("task.validation.category")
    }
    if (isSimple()) {
      if (!title().trim()) return app.t("task.validation.title")
    } else {
      if (!title().trim() && !branch().trim()) return app.t("task.validation.title")
      if (!editing()) {
        const value = currentBranch()
        if (validateBranch(value)) return app.t("task.validation.branch")
        if (hasBranch(boardFor(projectID()), projectID(), value)) return app.t("task.validation.duplicate")
      }
    }
    if (externalUrl().trim() && !safeExternalUrl(externalUrl())) {
      return app.t("task.validation.url")
    }
    const pendingLink = buildFinalLinks()
    if (pendingLink.error) {
      return pendingLink.error
    }
    return undefined
  }

  const submit = async () => {
    if (busy() || checking()) return
    setError(undefined)
    setLinkError(undefined)
    const problem = validate()
    if (problem) {
      setError(problem)
      return
    }
    const finalLinks = buildFinalLinks().links

    if (editing()) {
      await app.updateTask(props.task!, {
        title: title().trim(),
        notes: notes().trim(),
        ...(isSimple()
          ? { directory: directory().trim() }
          : {
              prompt: prompt().trim(),
              harness: harness().trim(),
              model: model().trim(),
              effort:
                effort() && effortOptions().includes(effort() as ReasoningEffort)
                  ? (effort() as ReasoningEffort)
                  : "",
            }),
        revision: revision().trim(),
        dueDate: dueDate().trim(),
        assignee: assignee().trim(),
        approvalStatus: approvalStatus(),
        blockedBy: blockedBy(),
        externalUrl: externalUrl().trim(),
        categoryID: categoryID(),
        tagIDs: tagIDs(),
        manualTodos: manualTodos(),
      })
      if (linksChanged(finalLinks, props.task!.links)) {
        await app.saveBoard(
          props.task!.projectID,
          updateTaskModel(app.board(props.task!.projectID), props.task!.id, { links: finalLinks }),
        )
      }
      props.onClose()
      return
    }

    setBusy(true)
    try {
      let created: Task
      if (isSimple()) {
        created = await app.createTask({
          projectID: projectID(),
          title: title().trim(),
          branch: "",
          categoryID: categoryID(),
          directory: directory().trim() || undefined,
          tagIDs: tagIDs(),
          notes: notes().trim() || undefined,
          externalUrl: externalUrl().trim() || undefined,
          revision: revision().trim() || undefined,
          dueDate: dueDate().trim() || undefined,
          assignee: assignee().trim() || undefined,
          approvalStatus: approvalStatus() || undefined,
          blockedBy: blockedBy().length > 0 ? blockedBy() : undefined,
          manualTodos: manualTodos().length > 0 ? manualTodos() : undefined,
          makeWorktree: false,
          worktreeMode: worktreeMode(),
          attachExisting: false,
        })
      } else {
        created = await app.createTask({
          projectID: projectID(),
          title: title().trim(),
          branch: currentBranch(),
          baseBranch: base().trim() || undefined,
          categoryID: categoryID(),
          tagIDs: tagIDs(),
          notes: notes().trim() || undefined,
          prompt: prompt().trim() || undefined,
          harness: harness().trim() || undefined,
          model: isSimple() ? undefined : (model().trim() || undefined),
          effort:
            !isSimple() && effort() && effortOptions().includes(effort() as ReasoningEffort)
              ? (effort() as ReasoningEffort)
              : undefined,
          externalUrl: externalUrl().trim() || undefined,
          revision: revision().trim() || undefined,
          dueDate: dueDate().trim() || undefined,
          assignee: assignee().trim() || undefined,
          approvalStatus: approvalStatus() || undefined,
          blockedBy: blockedBy().length > 0 ? blockedBy() : undefined,
          manualTodos: manualTodos().length > 0 ? manualTodos() : undefined,
          makeWorktree: branches().isRepo && makeWorktree(),
          worktreeMode: worktreeMode(),
          attachExisting: attachExisting(),
        })
      }
      if (finalLinks.length > 0) {
        await app.saveBoard(
          projectID(),
          updateTaskModel(app.board(projectID()), created.id, { links: finalLinks }),
        )
      }
      props.onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : app.t("task.error.create"))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      title={editing() ? app.t("task.edit.title") : app.t("task.new.title")}
      description={
        editing()
          ? isSimple()
            ? app.t("task.edit.description.simple")
            : app.t("task.edit.description")
          : isSimple()
            ? app.t("task.new.description.simple")
            : app.t("task.new.description")
      }
      size="large"
      onClose={props.onClose}
      footer={
        <div class="kb-form-footer">
          <Button variant="ghost" onClick={props.onClose}>
            {app.t("action.cancel")}
          </Button>
          <Button variant="contrast" busy={busy()} disabled={checking()} onClick={() => void submit()}>
            {editing() ? app.t("action.save") : app.t("action.create")}
          </Button>
        </div>
      }
    >
      <div class="kb-form">
        <Show when={!editing() && templates().length > 0}>
          <Field label={app.t("template.picker.label")}>
            <div class="kb-template-picker">
              <Select
                label={app.t("template.picker.label")}
                data-field="taskTemplate"
                options={[
                  { value: "", label: app.t("template.picker.none") },
                  ...templates().map((item) => ({ value: item.id, label: item.name })),
                ]}
                value={selectedTemplateID()}
                onChange={applyTemplate}
                disabled={busy()}
              />
              <Show when={selectedTemplateID()}>
                <IconButton
                  icon="trash"
                  label={app.t("action.remove")}
                  size="small"
                  data-action="delete-template"
                  onClick={() => {
                    const id = selectedTemplateID()
                    if (!id) return
                    setSelectedTemplateID("")
                    void app.deleteTaskTemplate(projectID(), id)
                  }}
                />
              </Show>
            </div>
          </Field>
        </Show>

        <Field label={app.t("task.field.title")}>
          <TextInput
            label={app.t("task.field.title")}
            value={title()}
            placeholder={
              isSimple() ? app.t("task.field.title.placeholder.simple") : app.t("task.field.title.placeholder")
            }
            onInput={setTitle}
            onSubmit={() => void submit()}
            size="large"
            autofocus
          />
        </Field>

        <Show when={!editing()}>
          <Field label={app.t("task.field.project")}>
            <Select
              label={app.t("task.field.project")}
              options={app.projects().map((row) => ({ value: row.id, label: row.name }))}
              value={projectID()}
              onChange={setProjectID}
              disabled={busy()}
            />
          </Field>

          <Show when={!isSimple()}>
            <Field
              label={app.t("task.field.branch")}
              hint={
                branches().isRepo
                  ? branch().trim()
                    ? undefined
                    : app.t("task.generate.branch")
                  : app.t("task.worktree.unavailable")
              }
            >
              <div class="kb-field-row">
                <TextInput
                  label={app.t("task.field.branch")}
                  value={branch()}
                  placeholder={suggested}
                  onInput={setBranch}
                />
                <Button variant="neutral" size="small" onClick={() => setBranch(generateBranch())}>
                  {app.t("task.field.branch.generate")}
                </Button>
              </div>
            </Field>

            <Show when={makeWorktree() && branches().isRepo}>
              <div class="kb-two-col">
                <Field label={app.t("task.worktree.mode")}>
                  <Select
                    label={app.t("task.worktree.mode")}
                    options={[
                      { value: "branch" as WorktreeMode, label: app.t("task.worktree.mode.branch") },
                      { value: "detached" as WorktreeMode, label: app.t("task.worktree.mode.detached") },
                    ]}
                    value={worktreeMode()}
                    onChange={setWorktreeMode}
                    disabled={busy()}
                  />
                </Field>
                <Field label={app.t("task.field.base")}>
                  <Select
                    label={app.t("task.field.base")}
                    options={[
                      { value: DEFAULT_BASE, label: app.t("task.field.base.auto") },
                      ...branches().branches.map((value) => ({ value, label: value })),
                    ]}
                    value={base().trim() || DEFAULT_BASE}
                    onChange={(value) => setBase(value === DEFAULT_BASE ? "" : value)}
                    disabled={busy()}
                  />
                </Field>
              </div>
            </Show>
          </Show>
        </Show>

        <Field label={app.t("task.field.category")}>
          <Select
            label={app.t("task.field.category")}
            options={categories(boardFor(projectID()), projectID()).map((c) => ({ value: c.id, label: c.name }))}
            value={categoryID()}
            onChange={setCategoryID}
          />
        </Field>

        <div class="kb-two-col">
          <Field label={app.t("task.field.assignee")}>
            <TextInput
              label={app.t("task.field.assignee")}
              value={assignee()}
              placeholder={app.t("task.field.assignee.placeholder")}
              data-field="assignee"
              onInput={setAssignee}
            />
          </Field>
          <Field label={app.t("task.field.approval")}>
            <Select<ApprovalStatus | "">
              label={app.t("task.field.approval")}
              data-field="approvalStatus"
              options={[
                { value: "", label: app.t("approval.none") },
                ...VALID_APPROVAL_STATUSES.map((status) => ({
                  value: status,
                  label: app.t(`approval.${status}`),
                })),
              ]}
              value={approvalStatus()}
              onChange={setApprovalStatus}
            />
          </Field>
        </div>

        <Show when={isSimple()}>
          <div class="kb-two-col">
            <Field label={app.t("task.field.revision")}>
              <TextInput
                label={app.t("task.field.revision")}
                value={revision()}
                placeholder={app.t("task.field.revision.placeholder")}
                data-field="revision"
                onInput={setRevision}
              />
            </Field>
            <Field label={app.t("task.field.dueDate")}>
              <input
                type="date"
                class="kb-input"
                aria-label={app.t("task.field.dueDate")}
                data-field="dueDate"
                value={dueDate()}
                onInput={(event) => setDueDate(event.currentTarget.value)}
              />
            </Field>
          </div>
          <Field label={app.t("task.field.directory.simple")}>
            <TextInput
              label={app.t("task.field.directory.simple")}
              value={directory()}
              placeholder={app.t("task.field.directory.placeholder.simple")}
              data-field="directory"
              onInput={setDirectory}
            />
          </Field>
        </Show>

        <Show when={!isSimple()}>
          <div class="kb-two-col">
            <Field label={app.t("task.field.harness")}>
              <TextInput
                label={app.t("task.field.harness")}
                value={harness()}
                placeholder={app.t("task.field.harness.placeholder")}
                onInput={setHarness}
              />
            </Field>
            <Field label={app.t("task.field.model")}>
              <TextInput
                label={app.t("task.field.model")}
                value={model()}
                placeholder={app.t("task.field.model.placeholder")}
                onInput={setModel}
              />
            </Field>
          </div>
          <Show when={effortOptions().length > 0}>
            <Field label={app.t("task.field.effort")} hint={app.t("task.field.effort.hint")}>
              <Select<string>
                label={app.t("task.field.effort")}
                data-field="effort"
                value={effort()}
                options={[
                  { value: "", label: app.t("task.field.effort.default") },
                  ...effortOptions().map((value) => ({
                    value,
                    label: app.t(`effort.${value}`),
                  })),
                ]}
                onChange={(value) => setEffort(value as ReasoningEffort | "")}
              />
            </Field>
          </Show>
        </Show>

        <Field label={app.t("task.field.tags")}>
          {(() => {
            const allTags = () => tagsOf(boardFor(projectID()), projectID())
            const primaryTags = () => allTags().filter((tag) => tag.role === "primary")
            const auxiliaryTags = () => allTags().filter((tag) => tag.role !== "primary")
            const renderTagButton = (tag: ReturnType<typeof allTags>[number]) => (
              <button
                type="button"
                class="kb-tag"
                style={{ "--kb-tag": tag.color }}
                data-role={tag.role === "primary" ? "primary" : "auxiliary"}
                data-active={tagIDs().includes(tag.id) ? "true" : undefined}
                aria-pressed={tagIDs().includes(tag.id)}
                onClick={() => toggleTag(tag.id)}
              >
                {tag.name}
              </button>
            )
            return (
              <div class="kb-tag-picker-groups">
                <Show
                  when={primaryTags().length > 0}
                  fallback={
                    <div class="kb-tag-picker">
                      <For each={allTags()}>{renderTagButton}</For>
                      <Show when={allTags().length === 0}>
                        <span class="kb-field-hint">{app.t("task.field.tags.empty")}</span>
                      </Show>
                      <Button variant="ghost" size="small" icon="tags" onClick={() => props.onOpenTags(projectID())}>
                        {app.t("tags.manage")}
                      </Button>
                    </div>
                  }
                >
                  <div class="kb-tag-picker-group" data-tag-group="primary">
                    <span class="kb-tags-group-label">{app.t("tags.role.primaryGroup")}</span>
                    <div class="kb-tag-picker">
                      <For each={primaryTags()}>{renderTagButton}</For>
                    </div>
                  </div>
                  <Show when={auxiliaryTags().length > 0}>
                    <div class="kb-tag-picker-group" data-tag-group="auxiliary">
                      <span class="kb-tags-group-label">{app.t("tags.role.auxiliaryGroup")}</span>
                      <div class="kb-tag-picker">
                        <For each={auxiliaryTags()}>{renderTagButton}</For>
                      </div>
                    </div>
                  </Show>
                  <div>
                    <Button variant="ghost" size="small" icon="tags" onClick={() => props.onOpenTags(projectID())}>
                      {app.t("tags.manage")}
                    </Button>
                  </div>
                </Show>
                <Show when={selectedTagChecklistTemplates().length > 0}>
                  <div class="kb-tag-checklist-actions">
                    <For each={selectedTagChecklistTemplates()}>
                      {(tag) => (
                        <Button
                          variant="ghost"
                          size="small"
                          icon="plus"
                          data-action="apply-tag-checklist"
                          data-tag-id={tag.id}
                          title={tag.name}
                          onClick={() => applyTagChecklist(tag)}
                        >
                          {app.t("checklist.applyTag", { count: tag.defaultTodos?.length ?? 0 })}
                        </Button>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
            )
          })()}
        </Field>

        <Field
          label={app.t("task.field.blockedBy")}
          hint={dependencyCandidates().length > 0 ? app.t("task.field.blockedBy.hint") : undefined}
        >
          <div class="kb-dep-picker" data-field="blockedBy">
            <For each={dependencyCandidates()}>
              {(candidate) => {
                const selected = () => blockedBy().includes(candidate.id)
                return (
                  <button
                    type="button"
                    class="kb-dep-chip"
                    data-dep-id={candidate.id}
                    data-active={selected() ? "true" : undefined}
                    aria-pressed={selected()}
                    onClick={() => toggleBlockedBy(candidate.id)}
                  >
                    <Show when={candidate.revision}>
                      <span class="kb-mono">{candidate.revision}</span>
                    </Show>
                    <span>{candidate.title}</span>
                  </button>
                )
              }}
            </For>
            <Show when={dependencyCandidates().length === 0}>
              <span class="kb-field-hint">{app.t("task.field.blockedBy.empty")}</span>
            </Show>
          </div>
        </Field>

        <Show when={editing() && !isSimple()}>
          <Field label={app.t("task.field.branch")} hint={app.t("task.branchLocked")}>
            <span class="kb-mono">{props.task?.branch}</span>
          </Field>
        </Show>

        <Show when={!editing() && isSimple()}>
          <div class="kb-field">
            <div class="kb-checklist-head">
              <span class="kb-field-label">{app.t("task.field.checklist")}</span>
              <Button
                variant="ghost"
                size="small"
                icon="plus"
                data-action="load-checklist-template"
                onClick={loadChecklistTemplate}
              >
                {app.t("checklist.loadTemplate")}
              </Button>
            </div>
            <Show when={manualTodos().length > 0}>
              <div class="kb-list">
                <For each={manualTodos()}>
                  {(item, index) => (
                    <div class="kb-row kb-todo">
                      <span class="kb-row-icon" aria-hidden="true">○</span>
                      <span class="kb-row-main" title={item.content}>
                        {item.content}
                      </span>
                      <button
                        type="button"
                        class="kb-icon-button"
                        aria-label={app.t("action.remove")}
                        onClick={() => removeChecklistItem(index())}
                      >
                        ×
                      </button>
                    </div>
                  )}
                </For>
              </div>
            </Show>
            <div class="kb-field-row">
              <TextInput
                label={app.t("task.field.checklist")}
                value={newTodo()}
                placeholder={app.t("task.field.checklist.placeholder")}
                onInput={setNewTodo}
                onSubmit={addChecklistItem}
              />
              <Button variant="neutral" size="small" onClick={addChecklistItem}>
                {app.t("task.field.checklist.add")}
              </Button>
            </div>
          </div>
        </Show>

        <Show when={!isSimple()}>
          <Field label={app.t("task.field.prompt")}>
            <textarea
              class="kb-textarea"
              aria-label={app.t("task.field.prompt")}
              placeholder={app.t("task.field.prompt.placeholder")}
              value={prompt()}
              onInput={(event) => setPrompt(event.currentTarget.value)}
            />
          </Field>
        </Show>

        <Field label={app.t("task.field.notes")}>
          <textarea
            class="kb-textarea"
            aria-label={app.t("task.field.notes")}
            placeholder={
              isSimple() ? app.t("task.field.notes.placeholder.simple") : app.t("task.field.notes.placeholder")
            }
            value={notes()}
            onInput={(event) => setNotes(event.currentTarget.value)}
          />
        </Field>

        <Field label={isSimple() ? app.t("task.field.url.simple") : app.t("task.field.url")}>
          <TextInput
            label={isSimple() ? app.t("task.field.url.simple") : app.t("task.field.url")}
            type="url"
            value={externalUrl()}
            placeholder={
              isSimple() ? app.t("task.field.url.placeholder.simple") : app.t("task.field.url.placeholder")
            }
            onInput={setExternalUrl}
          />
        </Field>

        <div class="kb-field" data-field="links">
          <div class="kb-section-head">
            <span class="kb-field-label">{ui("Additional links", "Links adicionais")}</span>
            <span class="kb-section-detail">
              {links().length}/{MAX_TASK_LINKS}
            </span>
          </div>
          <Show when={links().length > 0}>
            <div class="kb-list">
              <For each={links()}>
                {(item, index) => (
                  <div class="kb-row">
                    <span class="kb-row-main" title={item.url}>
                      {item.label}
                    </span>
                    <span class="kb-row-meta kb-mono" title={item.url}>
                      {item.url}
                    </span>
                    <button
                      type="button"
                      class="kb-icon-button"
                      aria-label={app.t("action.remove")}
                      data-action="remove-link"
                      onClick={() => removeLink(index())}
                    >
                      ×
                    </button>
                  </div>
                )}
              </For>
            </div>
          </Show>
          <div class="kb-two-col">
            <TextInput
              label={ui("Link label", "Nome do link")}
              value={newLinkLabel()}
              placeholder={ui("Label (e.g. PR, Figma, Drive)", "Nome (ex.: PR, Figma, Drive)")}
              onInput={(value) => {
                setNewLinkLabel(value)
                setLinkError(undefined)
              }}
              onSubmit={addLink}
            />
            <div class="kb-field-row">
              <TextInput
                label={ui("Link URL", "URL do link")}
                type="url"
                value={newLinkUrl()}
                placeholder="https://..."
                onInput={(value) => {
                  setNewLinkUrl(value)
                  setLinkError(undefined)
                }}
                onSubmit={addLink}
              />
              <Button variant="neutral" size="small" data-action="add-link" onClick={addLink}>
                {app.t("action.add")}
              </Button>
            </div>
          </div>
          <Show when={linkError()}>
            <span class="kb-error" role="alert">
              {linkError()}
            </span>
          </Show>
        </div>

        <Show when={!editing() && !isSimple()}>
          <SwitchRow label={app.t("task.worktree")} description={app.t("task.worktree.description")}>
            <Switch
              label={app.t("task.worktree")}
              checked={makeWorktree()}
              onChange={setMakeWorktree}
              disabled={busy() || checking() || !branches().isRepo}
            />
          </SwitchRow>
          <Show when={makeWorktree() && branches().isRepo && worktreeMode() === "branch"}>
            <SwitchRow label={app.t("task.worktree.attachExisting")}>
              <Switch
                label={app.t("task.worktree.attachExisting")}
                checked={attachExisting()}
                onChange={setAttachExisting}
                disabled={busy()}
              />
            </SwitchRow>
          </Show>
          <Show when={checking()}>
            <span class="kb-field-hint">{app.t("task.worktree.checking")}</span>
          </Show>
        </Show>

        <Show when={error()}>
          <div class="kb-error" role="alert">
            {error()}
          </div>
        </Show>
      </div>
    </Dialog>
  )
}

export function ColumnsDialog(props: { projectID: string; projectName?: string; onClose(): void }) {
  const app = useApp()
  const board = () => app.board(props.projectID)
  const columns = () => categories(board(), props.projectID)
  const tags = () => tagsOf(board(), props.projectID)
  const automations = () => board().automations ?? []
  const isSimple = () => app.kanbanMode(props.projectID) === "simple"
  const [selectedPreset, setSelectedPreset] = createSignal<BoardPreset>("architecture")
  const [autoTrigger, setAutoTrigger] = createSignal<AutomationTrigger>("all_manual_todos_done")
  const [autoFromCol, setAutoFromCol] = createSignal("")
  const [autoToCol, setAutoToCol] = createSignal("")
  const [autoTagID, setAutoTagID] = createSignal("")
  const [autoApproval, setAutoApproval] = createSignal<ApprovalStatus | "">("")
  const save = (next: ReturnType<typeof addCategory>) => void app.saveBoard(props.projectID, next)

  const colName = (id: string | undefined) => {
    if (!id) return app.t("automations.anyColumn")
    return columns().find((c) => c.id === id)?.name ?? id
  }
  const tagName = (id: string | undefined) => {
    if (!id) return ""
    return tags().find((t) => t.id === id)?.name ?? id
  }

  const triggerOptions = () => {
    const base: { value: AutomationTrigger; label: string }[] = []
    if (!isSimple()) {
      base.push({
        value: "agent_idle_all_todos_done",
        label: app.t("automations.trigger.agent_idle_all_todos_done"),
      })
    }
    base.push(
      { value: "all_manual_todos_done", label: app.t("automations.trigger.all_manual_todos_done") },
      { value: "moved_to_category", label: app.t("automations.trigger.moved_to_category") },
    )
    return base
  }

  const effectiveToCol = () => {
    const cols = columns()
    const current = autoToCol()
    if (current && cols.some((c) => c.id === current)) return current
    return cols[cols.length - 1]?.id ?? ""
  }

  const effectiveMovedCol = () => {
    const cols = columns()
    const current = autoFromCol()
    if (current && cols.some((c) => c.id === current)) return current
    return cols[cols.length - 1]?.id ?? ""
  }

  const canAddRule = () => {
    const cols = columns()
    if (cols.length === 0) return false
    if (autoTrigger() === "moved_to_category") {
      return Boolean(effectiveMovedCol()) && (Boolean(autoTagID()) || Boolean(autoApproval()))
    }
    return Boolean(effectiveToCol())
  }

  const submitAutomation = () => {
    if (!canAddRule()) return
    const trigger = autoTrigger()
    if (trigger === "moved_to_category") {
      save(
        addAutomation(board(), {
          enabled: true,
          trigger,
          fromCategoryID: effectiveMovedCol(),
          ...(autoTagID() ? { addTagID: autoTagID() } : {}),
          ...(autoApproval() ? { setApprovalStatus: autoApproval() as ApprovalStatus } : {}),
        }),
      )
      setAutoTagID("")
      setAutoApproval("")
      return
    }
    save(
      addAutomation(board(), {
        enabled: true,
        trigger,
        ...(autoFromCol() ? { fromCategoryID: autoFromCol() } : {}),
        toCategoryID: effectiveToCol(),
      }),
    )
    setAutoFromCol("")
  }

  const addAgentPreset = () => {
    const cols = columns()
    if (cols.length < 2) return
    const fromCategoryID = cols.length >= 3 ? cols[1]!.id : cols[0]!.id
    const toCategoryID = cols[cols.length - 1]!.id
    save(
      addAutomation(board(), {
        enabled: true,
        trigger: "agent_idle_all_todos_done",
        fromCategoryID,
        toCategoryID,
      }),
    )
  }

  const addChecklistPreset = () => {
    const cols = columns()
    if (cols.length === 0) return
    const toCategoryID = cols[cols.length - 1]!.id
    save(
      addAutomation(board(), {
        enabled: true,
        trigger: "all_manual_todos_done",
        toCategoryID,
      }),
    )
  }

  const describeRule = (rule: BoardAutomationRule): string => {
    if (rule.trigger === "moved_to_category") {
      const target = colName(rule.fromCategoryID ?? rule.toCategoryID)
      const effects: string[] = []
      if (rule.addTagID) effects.push(`+${tagName(rule.addTagID)}`)
      if (rule.setApprovalStatus) effects.push(app.t(`approval.${rule.setApprovalStatus}`))
      return `${target} → ${effects.join(", ")}`
    }
    return `${colName(rule.fromCategoryID)} → ${colName(rule.toCategoryID)}`
  }

  const remove = async (id: string, name: string) => {
    if (columns().length <= 1) {
      app.toast("error", app.t("columns.title"), app.t("columns.last"))
      return
    }
    const ok = await app.confirm({
      title: app.t("column.delete.title"),
      description: `${name}. ${app.t("column.delete.description")}`,
      confirmLabel: app.t("action.delete"),
      danger: true,
    })
    if (ok) save(deleteCategory(board(), props.projectID, id))
  }

  const applyPreset = async () => {
    const preset = selectedPreset()
    const presetLabel = app.t(`preset.${preset}`)
    const ok = await app.confirm({
      title: app.t("columns.applyPreset.confirm.title"),
      description: app.t("columns.applyPreset.confirm.body.tags", { preset: presetLabel }),
      confirmLabel: app.t("action.save"),
    })
    if (!ok) return
    const saved = await app.saveBoard(
      props.projectID,
      applyBoardPreset(board(), props.projectID, preset, app.locale()),
    )
    if (saved) {
      app.toast("success", app.t("toast.presetApplied", { preset: presetLabel }))
    }
  }

  return (
    <Dialog
      title={app.t("columns.title")}
      description={
        props.projectName
          ? app.t("columns.description.project", { project: props.projectName })
          : app.t("columns.description")
      }
      size="large"
      onClose={props.onClose}
      footer={
        <Button variant="contrast" onClick={props.onClose}>
          {app.t("action.close")}
        </Button>
      }
    >
      <div class="kb-columns">
        <Index each={columns()}>
          {(category, index) => (
            <div class="kb-column-row">
              <input
                class="kb-color"
                type="color"
                aria-label={`${app.t("columns.color")} ${index + 1}`}
                value={category().color}
                onChange={(event) =>
                  save(updateCategory(board(), props.projectID, category().id, { color: event.currentTarget.value }))
                }
              />
              <input
                type="text"
                aria-label={`${app.t("columns.name")} ${index + 1}`}
                value={category().name}
                onInput={(event) =>
                  save(updateCategory(board(), props.projectID, category().id, { name: event.currentTarget.value }))
                }
              />
              <input
                type="number"
                class="kb-wip-input"
                min="0"
                max="999"
                aria-label={app.t("columns.wipLimit")}
                placeholder={app.t("columns.wipLimit.placeholder")}
                title={app.t("columns.wipLimit")}
                data-column-wip={category().id}
                value={category().wipLimit ?? ""}
                onInput={(event) => {
                  const raw = event.currentTarget.value.trim()
                  const num = Number(raw)
                  const wipLimit = !raw || !Number.isFinite(num) || num <= 0 ? null : Math.min(999, Math.floor(num))
                  save(updateCategory(board(), props.projectID, category().id, { wipLimit }))
                }}
              />
              <span class="kb-col-count">
                {board().tasks.filter((task) => task.projectID === props.projectID && task.categoryID === category().id).length}
              </span>
              <button
                type="button"
                class="kb-icon-button"
                aria-label={app.t("action.moveUp")}
                disabled={index === 0}
                onClick={() => save(moveCategory(board(), props.projectID, category().id, -1))}
              >
                ↑
              </button>
              <button
                type="button"
                class="kb-icon-button"
                aria-label={app.t("action.moveDown")}
                disabled={index === columns().length - 1}
                onClick={() => save(moveCategory(board(), props.projectID, category().id, 1))}
              >
                ↓
              </button>
              <button
                type="button"
                class="kb-icon-button"
                aria-label={app.t("column.delete")}
                disabled={columns().length <= 1}
                onClick={() => void remove(category().id, category().name)}
              >
                ×
              </button>
            </div>
          )}
        </Index>
        <div class="kb-field-row">
          <Button variant="neutral" size="small" icon="plus" onClick={() => save(addCategory(board(), props.projectID, "New column"))}>
            {app.t("columns.add")}
          </Button>
        </div>
        <hr class="kb-divider" />
        <div class="kb-preset-bar" data-columns-preset="true">
          <span class="kb-field-label">{app.t("columns.applyPreset.label")}</span>
          <Select<BoardPreset>
            label={app.t("columns.applyPreset.label")}
            options={[
              { value: "architecture", label: app.t("preset.architecture") },
              { value: "engineering", label: app.t("preset.engineering") },
              { value: "multidisciplinary", label: app.t("preset.multidisciplinary") },
              { value: "default", label: app.t("preset.default") },
            ]}
            value={selectedPreset()}
            onChange={setSelectedPreset}
          />
          <Button
            variant="neutral"
            size="small"
            icon="sliders"
            data-action="apply-preset"
            onClick={() => void applyPreset()}
          >
            {app.t("columns.applyPreset.button")}
          </Button>
        </div>

        <hr class="kb-divider" />
        <div class="kb-automations" data-columns-automations="true">
          <div class="kb-automations-head">
            <span class="kb-field-label">{app.t("automations.title")}</span>
            <span class="kb-field-hint">{app.t("automations.description")}</span>
          </div>

          <div class="kb-automations-presets">
            <Show when={!isSimple()}>
              <Button
                variant="neutral"
                size="small"
                icon="plus"
                disabled={columns().length < 2}
                data-action="preset-auto-agent"
                onClick={addAgentPreset}
              >
                {app.t("automations.preset.agentQa")}
              </Button>
            </Show>
            <Button
              variant="neutral"
              size="small"
              icon="plus"
              disabled={columns().length === 0}
              data-action="preset-auto-checklist"
              onClick={addChecklistPreset}
            >
              {app.t("automations.preset.checklistDone")}
            </Button>
          </div>

          <Show
            when={automations().length > 0}
            fallback={<span class="kb-field-hint">{app.t("automations.empty")}</span>}
          >
            <div class="kb-automations-list">
              <For each={automations()}>
                {(rule) => (
                  <div class="kb-automation-row" data-automation-id={rule.id} data-enabled={rule.enabled ? "true" : "false"}>
                    <Switch
                      label={app.t(`automations.trigger.${rule.trigger}`)}
                      checked={rule.enabled}
                      onChange={(enabled) => save(toggleAutomation(board(), rule.id, enabled))}
                    />
                    <div class="kb-automation-info">
                      <span class="kb-automation-trigger">{app.t(`automations.trigger.${rule.trigger}`)}</span>
                      <span class="kb-automation-detail kb-mono">{describeRule(rule)}</span>
                    </div>
                    <button
                      type="button"
                      class="kb-icon-button"
                      aria-label={app.t("action.delete")}
                      onClick={() => save(deleteAutomation(board(), rule.id))}
                    >
                      ×
                    </button>
                  </div>
                )}
              </For>
            </div>
          </Show>

          <div class="kb-automations-form">
            <Select<AutomationTrigger>
              label={app.t("automations.title")}
              data-field="auto-trigger"
              options={triggerOptions()}
              value={
                isSimple() && autoTrigger() === "agent_idle_all_todos_done"
                  ? "all_manual_todos_done"
                  : autoTrigger()
              }
              onChange={(value) => {
                setAutoTrigger(value)
                setAutoFromCol("")
                setAutoTagID("")
                setAutoApproval("")
              }}
            />

            <Show when={autoTrigger() === "moved_to_category"}>
              <Select
                label={app.t("automations.toColumn")}
                data-field="auto-from"
                options={columns().map((c) => ({ value: c.id, label: c.name }))}
                value={effectiveMovedCol()}
                onChange={setAutoFromCol}
              />
              <Select
                label={app.t("automations.addTag")}
                data-field="auto-tag"
                options={[
                  { value: "", label: `— ${app.t("automations.addTag")} —` },
                  ...tags().map((t) => ({ value: t.id, label: t.name })),
                ]}
                value={autoTagID()}
                onChange={setAutoTagID}
              />
              <Select<ApprovalStatus | "">
                label={app.t("automations.setApproval")}
                data-field="auto-approval"
                options={[
                  { value: "", label: `— ${app.t("automations.setApproval")} —` },
                  ...VALID_APPROVAL_STATUSES.map((status) => ({
                    value: status,
                    label: app.t(`approval.${status}`),
                  })),
                ]}
                value={autoApproval()}
                onChange={setAutoApproval}
              />
            </Show>

            <Show when={autoTrigger() !== "moved_to_category"}>
              <Select
                label={app.t("automations.fromColumn")}
                data-field="auto-from"
                options={[
                  { value: "", label: app.t("automations.anyColumn") },
                  ...columns().map((c) => ({ value: c.id, label: c.name })),
                ]}
                value={autoFromCol()}
                onChange={setAutoFromCol}
              />
              <Select
                label={app.t("automations.toColumn")}
                data-field="auto-to"
                options={columns().map((c) => ({ value: c.id, label: c.name }))}
                value={effectiveToCol()}
                onChange={setAutoToCol}
              />
            </Show>

            <div class="kb-automations-form-actions">
              <Button
                variant="neutral"
                size="small"
                icon="plus"
                disabled={!canAddRule()}
                data-action="add-automation"
                onClick={submitAutomation}
              >
                {app.t("automations.add")}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </Dialog>
  )
}

export function RejectTaskDialog(props: { task: Task; onClose(): void }) {
  const app = useApp()
  const columns = () => categories(app.board(props.task.projectID), props.task.projectID)
  const [feedback, setFeedback] = createSignal("")
  const [checklist, setChecklist] = createSignal("")
  const [targetCategoryID, setTargetCategoryID] = createSignal(columns()[0]?.id ?? "")
  const [error, setError] = createSignal<string | undefined>()
  const [busy, setBusy] = createSignal(false)

  createEffect(
    on(columns, (list) => {
      if (list.length > 0 && !list.some((category) => category.id === targetCategoryID())) {
        setTargetCategoryID(list[0]!.id)
      }
    }),
  )

  const submit = async () => {
    if (busy()) return
    setError(undefined)
    const text = feedback().trim()
    if (!text) {
      setError(app.t("qa.reject.feedbackRequired"))
      return
    }
    const list = columns()
    const target = list.find((category) => category.id === targetCategoryID()) ?? list[0]
    if (!target) return
    const checklistItems = checklist()
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
    setBusy(true)
    try {
      const current = app.board(props.task.projectID)
      const next = rejectTaskForFixes(current, props.task.id, {
        feedback: text,
        checklistItems,
        targetCategoryID: target.id,
      })
      if (next === current) {
        setError(app.t("qa.reject.feedbackRequired"))
        return
      }
      const ok = await app.saveBoard(props.task.projectID, next)
      if (!ok) return
      app.toast("success", app.t("qa.reject.success", { stage: target.name }))
      props.onClose()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      title={app.t("qa.reject.title")}
      description={app.t("qa.reject.description")}
      onClose={props.onClose}
      footer={
        <>
          <Button variant="neutral" onClick={props.onClose}>
            {app.t("action.cancel")}
          </Button>
          <Button
            variant="danger"
            data-action="confirm-reject-task"
            busy={busy()}
            onClick={() => void submit()}
          >
            {app.t("qa.reject.confirm")}
          </Button>
        </>
      }
    >
      <form
        class="kb-form"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <Field label={app.t("qa.reject.feedback")}>
          <textarea
            class="kb-textarea"
            data-field="reject-feedback"
            aria-label={app.t("qa.reject.feedback")}
            placeholder={app.t("qa.reject.feedback.placeholder")}
            value={feedback()}
            onInput={(event) => {
              setFeedback(event.currentTarget.value)
              setError(undefined)
            }}
          />
        </Field>
        <Field label={app.t("qa.reject.checklist")} hint={app.t("qa.reject.checklist.hint")}>
          <textarea
            class="kb-textarea"
            data-field="reject-checklist"
            aria-label={app.t("qa.reject.checklist")}
            placeholder={app.t("qa.reject.checklist.placeholder")}
            value={checklist()}
            onInput={(event) => setChecklist(event.currentTarget.value)}
          />
        </Field>
        <Field label={app.t("qa.reject.destination")} hint={app.t("qa.reject.destination.hint")}>
          <Select
            label={app.t("qa.reject.destination")}
            data-field="reject-destination"
            options={columns().map((category) => ({ value: category.id, label: category.name }))}
            value={targetCategoryID()}
            onChange={setTargetCategoryID}
          />
        </Field>
        <Show when={error()}>
          <div class="kb-error" role="alert">
            {error()}
          </div>
        </Show>
      </form>
    </Dialog>
  )
}

export function TagsDialog(props: { projectID: string; projectName?: string; onClose(): void }) {
  const app = useApp()
  const board = () => app.board(props.projectID)
  const tags = () => tagsOf(board(), props.projectID)
  const save = (next: ReturnType<typeof addTag>) => void app.saveBoard(props.projectID, next)
  const [expandedTagIDs, setExpandedTagIDs] = createSignal<string[]>([])
  const [draftTodos, setDraftTodos] = createSignal<Record<string, string>>({})

  const isChecklistOpen = (tagID: string) => expandedTagIDs().includes(tagID)
  const checklistDraft = (tag: Tag) => draftTodos()[tag.id] ?? (tag.defaultTodos ?? []).join("\n")

  const commitDefaultTodos = (tag: Tag) => {
    const raw = draftTodos()[tag.id]
    if (raw === undefined) return
    setDraftTodos((prev) => {
      const next = { ...prev }
      delete next[tag.id]
      return next
    })
    const normalized = normalizeTagDefaultTodos(raw.split(/\r?\n/)) ?? []
    const current = tag.defaultTodos ?? []
    if (normalized.length === current.length && normalized.every((item, i) => item === current[i])) return
    save(updateTag(board(), props.projectID, tag.id, { defaultTodos: normalized }))
  }

  const commitAllDefaultTodos = () => {
    const drafts = draftTodos()
    if (Object.keys(drafts).length === 0) return
    let nextBoard = board()
    let changed = false
    for (const tag of tags()) {
      const raw = drafts[tag.id]
      if (raw === undefined) continue
      const normalized = normalizeTagDefaultTodos(raw.split(/\r?\n/)) ?? []
      const current = tag.defaultTodos ?? []
      if (normalized.length === current.length && normalized.every((item, i) => item === current[i])) continue
      nextBoard = updateTag(nextBoard, props.projectID, tag.id, { defaultTodos: normalized })
      changed = true
    }
    setDraftTodos({})
    if (changed) save(nextBoard)
  }

  const closeDialog = () => {
    commitAllDefaultTodos()
    props.onClose()
  }

  const toggleChecklist = (tag: Tag) => {
    if (isChecklistOpen(tag.id)) {
      commitDefaultTodos(tag)
      setExpandedTagIDs((ids) => ids.filter((id) => id !== tag.id))
      return
    }
    setDraftTodos((prev) => ({ ...prev, [tag.id]: (tag.defaultTodos ?? []).join("\n") }))
    setExpandedTagIDs((ids) => [...ids, tag.id])
  }

  const remove = async (id: string, name: string) => {
    const used = board().tasks.filter((task) => task.projectID === props.projectID && task.tagIDs?.includes(id)).length
    const ok = await app.confirm({
      title: app.t("tags.delete.title"),
      description: `${name}. ${app.t("tags.delete.description", { count: used })}`,
      confirmLabel: app.t("action.delete"),
      danger: true,
    })
    if (ok) save(deleteTag(board(), props.projectID, id))
  }

  return (
    <Dialog
      title={app.t("tags.title")}
      description={
        props.projectName
          ? app.t("tags.description.project", { project: props.projectName })
          : app.t("tags.description")
      }
      size="large"
      onClose={closeDialog}
      footer={
        <Button variant="contrast" onClick={closeDialog}>
          {app.t("action.close")}
        </Button>
      }
    >
      <div class="kb-columns">
        <Show when={tags().length === 0}>
          <span class="kb-field-hint">{app.t("tags.empty")}</span>
        </Show>
        <Index each={tags()}>
          {(tag, index) => {
            const expanded = () => isChecklistOpen(tag().id)
            const defaultCount = () => tag().defaultTodos?.length ?? 0
            return (
              <div class="kb-tag-row-wrap" data-tag-id={tag().id} data-checklist-open={expanded() ? "true" : undefined}>
                <div class="kb-column-row">
                  <input
                    class="kb-color"
                    type="color"
                    aria-label={`${app.t("tags.color")} ${index + 1}`}
                    value={tag().color}
                    onChange={(event) =>
                      save(updateTag(board(), props.projectID, tag().id, { color: event.currentTarget.value }))
                    }
                  />
                  <input
                    type="text"
                    aria-label={`${app.t("tags.name")} ${index + 1}`}
                    value={tag().name}
                    onInput={(event) =>
                      save(updateTag(board(), props.projectID, tag().id, { name: event.currentTarget.value }))
                    }
                  />
                  <button
                    type="button"
                    class="kb-tag-role-btn"
                    data-tag-role={tag().role === "primary" ? "primary" : "auxiliary"}
                    title={app.t("tags.role.toggle")}
                    aria-label={`${app.t("tags.role.toggle")}: ${tag().name}`}
                    aria-pressed={tag().role === "primary"}
                    onClick={() =>
                      save(
                        updateTag(board(), props.projectID, tag().id, {
                          role: tag().role === "primary" ? "auxiliary" : "primary",
                        }),
                      )
                    }
                  >
                    {app.t(tag().role === "primary" ? "tags.role.primary" : "tags.role.auxiliary")}
                  </button>
                  <button
                    type="button"
                    class="kb-tag-vis-btn"
                    data-tag-visible={tag().clientVisible === false ? "false" : "true"}
                    title={app.t(tag().clientVisible === false ? "tags.clientHidden" : "tags.clientVisible")}
                    aria-label={app.t(tag().clientVisible === false ? "tags.clientHidden" : "tags.clientVisible")}
                    onClick={() =>
                      save(
                        updateTag(board(), props.projectID, tag().id, {
                          clientVisible: tag().clientVisible === false,
                        }),
                      )
                    }
                  >
                    {app.t(tag().clientVisible === false ? "summary.tags.ignore" : "summary.tags.show")}
                  </button>
                  <button
                    type="button"
                    class="kb-tag-checklist-btn"
                    data-action="toggle-tag-checklist"
                    data-tag-id={tag().id}
                    aria-expanded={expanded()}
                    aria-label={`${app.t("tags.checklist.toggle")}: ${tag().name}`}
                    title={app.t("tags.checklist.toggle")}
                    onClick={() => toggleChecklist(tag())}
                  >
                    {app.t("tags.checklist.button")}
                    <Show when={defaultCount() > 0}>
                      <span class="kb-col-count">{defaultCount()}</span>
                    </Show>
                  </button>
                  <span class="kb-col-count">
                    {board().tasks.filter((task) => task.projectID === props.projectID && task.tagIDs?.includes(tag().id)).length}
                  </span>
                  <button
                    type="button"
                    class="kb-icon-button"
                    aria-label={`${app.t("tags.delete.title")} ${tag().name}`}
                    onClick={() => void remove(tag().id, tag().name)}
                  >
                    ×
                  </button>
                </div>
                <Show when={expanded()}>
                  <div class="kb-tag-default-todos">
                    <label class="kb-field-label" for={`tag-default-todos-${tag().id}`}>
                      {app.t("tags.checklist.label")}
                    </label>
                    <textarea
                      id={`tag-default-todos-${tag().id}`}
                      class="kb-textarea"
                      data-field="tag-default-todos"
                      rows={3}
                      placeholder={app.t("tags.checklist.placeholder")}
                      value={checklistDraft(tag())}
                      onInput={(event) =>
                        setDraftTodos((prev) => ({ ...prev, [tag().id]: event.currentTarget.value }))
                      }
                      onBlur={() => commitDefaultTodos(tag())}
                    />
                    <span class="kb-field-hint">
                      {app.t("tags.checklist.hint", { max: MAX_TAG_DEFAULT_TODOS })}
                    </span>
                  </div>
                </Show>
              </div>
            )
          }}
        </Index>
        <div>
          <Button variant="neutral" size="small" icon="plus" onClick={() => save(addTag(board(), props.projectID, "New tag"))}>
            {app.t("tags.add")}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
