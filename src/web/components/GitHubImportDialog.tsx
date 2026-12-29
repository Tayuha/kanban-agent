import { For, Show, createSignal, onMount } from "solid-js"
import { safeExternalUrl } from "../../shared/handoff.ts"
import { api, type GitHubIssue } from "../api-client.ts"
import { useApp } from "../context.tsx"
import { Button, Dialog, Loader } from "../ui/primitives.tsx"

export function GitHubImportDialog(props: { projectID: string; onClose(): void }) {
  const app = useApp()
  const [loading, setLoading] = createSignal(true)
  const [available, setAvailable] = createSignal(true)
  const [authenticated, setAuthenticated] = createSignal(true)
  const [message, setMessage] = createSignal<string | undefined>()
  const [issues, setIssues] = createSignal<GitHubIssue[]>([])
  const [selected, setSelected] = createSignal<number[]>([])
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>()

  const load = async () => {
    setLoading(true)
    setError(undefined)
    try {
      const res = await api.listGitHubIssues(props.projectID)
      setAvailable(res.available)
      setAuthenticated(res.authenticated)
      setMessage(res.message)
      setIssues(res.issues)
      setSelected(res.issues.map((issue) => issue.number))
    } catch (cause) {
      setAvailable(false)
      setAuthenticated(false)
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }

  onMount(() => {
    void load()
  })

  const toggle = (number: number, checked: boolean) => {
    setSelected((current) =>
      checked ? [...new Set([...current, number])] : current.filter((value) => value !== number),
    )
  }

  const allSelected = () => issues().length > 0 && selected().length === issues().length

  const importSelected = async () => {
    const numbers = selected()
    if (numbers.length === 0 || busy()) return
    setBusy(true)
    setError(undefined)
    try {
      const res = await api.importGitHubIssues(props.projectID, { numbers })
      if (!res.available || !res.authenticated) {
        setAvailable(res.available)
        setAuthenticated(res.authenticated)
        setMessage(res.message)
        setError(res.message ?? app.t("github.unauthenticated"))
        return
      }
      await app.loadBoard(props.projectID)
      if (res.imported > 0) {
        app.toast(
          "success",
          res.skipped > 0
            ? app.t("github.toast.importedSkipped", { count: res.imported, skipped: res.skipped })
            : app.t("github.toast.imported", { count: res.imported }),
        )
        props.onClose()
      } else {
        app.toast("default", app.t("github.toast.none"))
        props.onClose()
      }
    } catch (cause) {
      setError(
        app.t("github.error", { message: cause instanceof Error ? cause.message : String(cause) }),
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      title={app.t("github.title")}
      description={app.t("github.description")}
      size="large"
      onClose={props.onClose}
      footer={
        <>
          <Button variant="neutral" onClick={props.onClose}>
            {app.t("action.close")}
          </Button>
          <Button
            variant="contrast"
            icon="download"
            busy={busy()}
            disabled={loading() || selected().length === 0 || !available() || !authenticated()}
            data-action="github-import-confirm"
            onClick={() => void importSelected()}
          >
            {app.t("github.import", { count: selected().length })}
          </Button>
        </>
      }
    >
      <div class="kb-github-import" data-github-dialog="true">
        <Show when={loading()}>
          <div class="kb-github-state">
            <Loader size="small" />
            <span class="kb-note">{app.t("github.loading")}</span>
          </div>
        </Show>

        <Show when={!loading() && !available()}>
          <div class="kb-github-state" data-github-state="unavailable">
            <span class="kb-note">{app.t("github.unavailable")}</span>
            <Show when={message()}>
              <span class="kb-field-hint">{message()}</span>
            </Show>
          </div>
        </Show>

        <Show when={!loading() && available() && !authenticated()}>
          <div class="kb-github-state" data-github-state="unauthenticated">
            <span class="kb-note">{app.t("github.unauthenticated")}</span>
            <Show when={message()}>
              <span class="kb-field-hint">{message()}</span>
            </Show>
          </div>
        </Show>

        <Show when={!loading() && available() && authenticated()}>
          <Show
            when={issues().length > 0}
            fallback={
              <div class="kb-github-state" data-github-state="empty">
                <span class="kb-note">{app.t("github.empty")}</span>
              </div>
            }
          >
            <div class="kb-github-toolbar">
              <span class="kb-note">{app.t("github.selected", { count: selected().length })}</span>
              <div class="kb-form-footer">
                <Button
                  variant="ghost"
                  size="small"
                  disabled={allSelected()}
                  onClick={() => setSelected(issues().map((issue) => issue.number))}
                >
                  {app.t("github.selectAll")}
                </Button>
                <Button
                  variant="ghost"
                  size="small"
                  disabled={selected().length === 0}
                  onClick={() => setSelected([])}
                >
                  {app.t("github.clear")}
                </Button>
              </div>
            </div>
            <div class="kb-github-list">
              <For each={issues()}>
                {(issue) => (
                  <label class="kb-github-issue" data-issue-number={issue.number}>
                    <input
                      type="checkbox"
                      checked={selected().includes(issue.number)}
                      onChange={(event) => toggle(issue.number, event.currentTarget.checked)}
                    />
                    <span class="kb-github-issue-copy">
                      <span class="kb-github-issue-title">
                        <span class="kb-github-issue-number">#{issue.number}</span>{" "}
                        <Show when={safeExternalUrl(issue.url)} fallback={<span>{issue.title}</span>}>
                          {(url) => (
                            <a href={url()} target="_blank" rel="noreferrer noopener">
                              {issue.title}
                            </a>
                          )}
                        </Show>
                      </span>
                      <Show when={issue.labels.length > 0 || issue.assignees.length > 0}>
                        <span class="kb-github-issue-meta">
                          <For each={issue.labels}>{(label) => <span class="kb-badge">{label}</span>}</For>
                          <For each={issue.assignees}>
                            {(assignee) => <span class="kb-github-assignee">@{assignee}</span>}
                          </For>
                        </span>
                      </Show>
                    </span>
                  </label>
                )}
              </For>
            </div>
          </Show>
        </Show>

        <Show when={error()}>
          <div class="kb-error">{error()}</div>
        </Show>
      </div>
    </Dialog>
  )
}
