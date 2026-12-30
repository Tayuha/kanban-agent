import { For, Show, createEffect, createSignal } from "solid-js"
import { categories, newID } from "../../shared/board.ts"
import { VALID_REASONING_EFFORTS, supportedEffortsForModel } from "../../shared/effort.ts"
import type { ImportMode } from "../../shared/boards.ts"
import type {
  Alignment,
  Density,
  ExecutionProfile,
  HandoffAction,
  HandoffEditor,
  KanbanMode,
  LocalePref,
  ReasoningEffort,
  ThemeMode,
  WebhookEvent,
  WebhookKind,
  WebhookTarget,
  WorktreeMode,
} from "../../shared/types.ts"
import { api } from "../api-client.ts"
import { useApp } from "../context.tsx"
import {
  Button,
  Dialog,
  Select,
  SettingsLayout,
  SettingsRow,
  SettingsSection,
  Switch,
  TextInput,
} from "../ui/primitives.tsx"

const MCP_SNIPPET = JSON.stringify(
  {
    mcpServers: {
      "kanban-agent": {
        command: "kanban-agent",
        args: ["mcp"],
      },
    },
  },
  null,
  2,
)

const CLI_SNIPPET = `# Report start from any agent hook or wrapper script
kanban-agent report --cwd "$PWD" --status running --harness claude

# Report completion with optional cost & todos
kanban-agent report --cwd "$PWD" --status idle --cost 0.14 \\
  --todos-json '[{"content":"Write tests","status":"completed"}]'`

const WEBHOOK_KINDS: readonly WebhookKind[] = ["generic", "discord", "slack"]
const WEBHOOK_EVENTS: readonly WebhookEvent[] = ["agent_idle", "moved_to_qa", "task_completed"]
const MAX_WEBHOOKS = 10

function isValidWebhookUrl(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 2048 || /[\s\x00-\x1f\x7f]/.test(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    if (parsed.username || parsed.password) return false
    return parsed.protocol === "https:" || (parsed.protocol === "http:" && parsed.hostname === "127.0.0.1")
  } catch {
    return false
  }
}

export function SettingsDialog(props: { onClose(): void }) {
  const app = useApp()
  const prefs = () => app.prefs()
  const [notifPermission, setNotifPermission] = createSignal(
    typeof Notification !== "undefined" ? Notification.permission : "unsupported",
  )
  const [profileName, setProfileName] = createSignal("")
  const [profileHarness, setProfileHarness] = createSignal("")
  const [profileModel, setProfileModel] = createSignal("")
  const [profileEffort, setProfileEffort] = createSignal<ReasoningEffort | "">("")
  const [profileSupportedEfforts, setProfileSupportedEfforts] = createSignal<ReasoningEffort[]>([])
  const [profileCommand, setProfileCommand] = createSignal("")
  const [discovering, setDiscovering] = createSignal(false)
  const [discoveryError, setDiscoveryError] = createSignal<string | undefined>()
  const [pullMode, setPullMode] = createSignal<ImportMode>("merge")
  const [syncBusy, setSyncBusy] = createSignal<"push" | "pull" | undefined>()
  const [webhookName, setWebhookName] = createSignal("")
  const [webhookUrl, setWebhookUrl] = createSignal("")
  const [webhookKind, setWebhookKind] = createSignal<WebhookKind>("generic")
  const [webhookEvents, setWebhookEvents] = createSignal<WebhookEvent[]>([...WEBHOOK_EVENTS])
  const [testingWebhookID, setTestingWebhookID] = createSignal<string>()

  const profiles = () => prefs().executionProfiles ?? []
  const webhooks = () => prefs().webhooks ?? []
  const effortOptionsFor = (harness: string, model: string) =>
    supportedEffortsForModel(harness, model, { discoveredOpenCode: prefs().discoveredOpenCode }) ?? []
  const defaultEffortOptions = () => effortOptionsFor(prefs().defaultHarness, prefs().defaultModel)
  const defaultEffortValue = () => {
    const current = prefs().defaultEffort
    return current && defaultEffortOptions().includes(current) ? current : ""
  }
  const profileEffortOptions = () => {
    const override = profileSupportedEfforts()
    if (override.length > 0) {
      return VALID_REASONING_EFFORTS.filter((effort) => override.includes(effort))
    }
    return effortOptionsFor(profileHarness(), profileModel())
  }
  const toggleProfileSupportedEffort = (effort: ReasoningEffort) => {
    setProfileSupportedEfforts((previous) => {
      const selected = previous.includes(effort)
        ? previous.filter((item) => item !== effort)
        : [...previous, effort]
      return VALID_REASONING_EFFORTS.filter((item) => selected.includes(item))
    })
  }

  createEffect(() => {
    const options = profileEffortOptions()
    const current = profileEffort()
    if (current && !options.includes(current)) setProfileEffort("")
  })

  const syncConfigured = () => Boolean(prefs().syncDir?.trim())

  const runSyncPush = async () => {
    const projectID = app.activeProjectID()
    if (!projectID || syncBusy()) return
    setSyncBusy("push")
    try {
      await app.syncPush(projectID, prefs().syncDir)
    } finally {
      setSyncBusy(undefined)
    }
  }

  const runSyncPull = async () => {
    const projectID = app.activeProjectID()
    if (!projectID || syncBusy()) return
    setSyncBusy("pull")
    try {
      await app.syncPull(projectID, pullMode(), prefs().syncDir)
    } finally {
      setSyncBusy(undefined)
    }
  }

  const addProfile = async () => {
    const name = profileName().trim()
    const harness = profileHarness().trim()
    if (!name || !harness) return
    const effort = profileEffort()
    const supportedEfforts = profileSupportedEfforts()
    const next: ExecutionProfile = {
      id: newID("prof"),
      name,
      harness,
      ...(profileModel().trim() ? { model: profileModel().trim() } : {}),
      ...(effort && profileEffortOptions().includes(effort) ? { effort } : {}),
      ...(supportedEfforts.length > 0 ? { supportedEfforts } : {}),
      ...(profileCommand().trim() ? { commandTemplate: profileCommand().trim() } : {}),
    }
    await app.updatePrefs({ executionProfiles: [...profiles(), next] })
    setProfileName("")
    setProfileHarness("")
    setProfileModel("")
    setProfileEffort("")
    setProfileSupportedEfforts([])
    setProfileCommand("")
  }

  const removeProfile = async (id: string) => {
    await app.updatePrefs({ executionProfiles: profiles().filter((item) => item.id !== id) })
  }

  const runDiscovery = async () => {
    if (discovering()) return
    setDiscovering(true)
    setDiscoveryError(undefined)
    try {
      await app.discoverOpenCode(app.activeProjectID())
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setDiscoveryError(message || app.t("settings.opencodeDiscovery.error"))
      app.toast("error", app.t("settings.opencodeDiscovery.error"), message)
    } finally {
      setDiscovering(false)
    }
  }

  const discovery = () => prefs().discoveredOpenCode
  const formatUpdated = (ts: number) => {
    const date = new Date(ts)
    if (Number.isNaN(date.getTime())) return ""
    try {
      return date.toLocaleString(app.locale() === "pt-BR" ? "pt-BR" : "en-US")
    } catch {
      return date.toISOString()
    }
  }
  const discoverySummary = () => {
    const cache = discovery()
    if (!cache) return ""
    return app.t("settings.opencodeDiscovery.summary", {
      models: cache.models.length,
      agents: cache.agents.length,
      date: formatUpdated(cache.updatedAt),
    })
  }

  const toggleWebhookEvent = (event: WebhookEvent) => {
    setWebhookEvents((current) =>
      current.includes(event) ? current.filter((item) => item !== event) : [...current, event],
    )
  }

  const canAddWebhook = () =>
    webhookName().trim().length > 0 &&
    isValidWebhookUrl(webhookUrl()) &&
    webhookEvents().length > 0 &&
    webhooks().length < MAX_WEBHOOKS

  const addWebhook = async () => {
    if (!canAddWebhook()) return
    const next: WebhookTarget = {
      id: newID("wh"),
      name: webhookName().trim(),
      url: webhookUrl().trim(),
      kind: webhookKind(),
      events: webhookEvents(),
      enabled: true,
    }
    await app.updatePrefs({ webhooks: [...webhooks(), next] })
    setWebhookName("")
    setWebhookUrl("")
    setWebhookKind("generic")
    setWebhookEvents([...WEBHOOK_EVENTS])
  }

  const toggleWebhook = async (id: string, enabled: boolean) => {
    await app.updatePrefs({
      webhooks: webhooks().map((item) => (item.id === id ? { ...item, enabled } : item)),
    })
  }

  const removeWebhook = async (id: string) => {
    await app.updatePrefs({ webhooks: webhooks().filter((item) => item.id !== id) })
  }

  const testWebhook = async (id: string) => {
    setTestingWebhookID(id)
    try {
      await api.testWebhook(id)
      app.toast("success", app.t("settings.webhooks.testSuccess"))
    } catch (error) {
      app.toast(
        "error",
        app.t("settings.webhooks.testFailed"),
        error instanceof Error ? error.message : undefined,
      )
    } finally {
      setTestingWebhookID(undefined)
    }
  }
  const requestNotifications = async () => {
    if (typeof Notification === "undefined") return
    const result = await Notification.requestPermission()
    setNotifPermission(result)
    if (result === "granted") {
      await app.updatePrefs({ notify: true })
    }
  }

  return (
    <Dialog
      title={app.t("settings.title")}
      description={app.t("settings.description")}
      size="x-large"
      onClose={props.onClose}
      footer={
        <Button variant="contrast" onClick={props.onClose}>
          {app.t("action.close")}
        </Button>
      }
    >
      <SettingsLayout title={app.t("settings.title")}>
        <SettingsSection title={app.t("settings.section.board")}>
          <SettingsRow title={app.t("settings.locale")} description={app.t("settings.locale.description")}>
            <Select<LocalePref>
              label={app.t("settings.locale")}
              options={[
                { value: "auto", label: app.t("locale.auto") },
                { value: "pt-BR", label: app.t("locale.pt-BR") },
                { value: "en", label: app.t("locale.en") },
              ]}
              value={prefs().locale}
              onChange={(locale) => void app.updatePrefs({ locale })}
            />
          </SettingsRow>
          <Show when={app.activeProjectID()}>
            {(pid) => (
              <SettingsRow title={app.t("settings.projectMode")} description={app.t("settings.projectMode.description")}>
                <Select<KanbanMode>
                  label={app.t("settings.projectMode")}
                  options={[
                    { value: "full", label: app.t("mode.full") },
                    { value: "simple", label: app.t("mode.simple") },
                  ]}
                  value={app.kanbanMode(pid())}
                  onChange={(mode) => void app.setKanbanMode(pid(), mode)}
                />
              </SettingsRow>
            )}
          </Show>
          <SettingsRow title={app.t("settings.defaultMode")} description={app.t("settings.defaultMode.description")}>
            <Select<KanbanMode>
              label={app.t("settings.defaultMode")}
              options={[
                { value: "full", label: app.t("mode.full") },
                { value: "simple", label: app.t("mode.simple") },
              ]}
              value={prefs().defaultKanbanMode}
              onChange={(defaultKanbanMode) => void app.updatePrefs({ defaultKanbanMode })}
            />
          </SettingsRow>
          <SettingsRow title={app.t("settings.theme")} description={app.t("settings.theme.description")}>
            <Select<ThemeMode>
              label={app.t("settings.theme")}
              options={[
                { value: "system", label: app.t("theme.system") },
                { value: "light", label: app.t("theme.light") },
                { value: "dark", label: app.t("theme.dark") },
              ]}
              value={prefs().theme}
              onChange={(theme) => void app.updatePrefs({ theme })}
            />
          </SettingsRow>
          <SettingsRow title={app.t("settings.alignment")} description={app.t("settings.alignment.description")}>
            <Select<Alignment>
              label={app.t("settings.alignment")}
              options={[
                { value: "fit", label: app.t("alignment.fit") },
                { value: "scroll", label: app.t("alignment.scroll") },
              ]}
              value={prefs().alignment}
              onChange={(alignment) => void app.updatePrefs({ alignment })}
            />
          </SettingsRow>
          <SettingsRow title={app.t("settings.density")} description={app.t("settings.density.description")}>
            <Select<Density>
              label={app.t("settings.density")}
              options={[
                { value: "comfortable", label: app.t("density.comfortable") },
                { value: "compact", label: app.t("density.compact") },
              ]}
              value={prefs().density}
              onChange={(density) => void app.updatePrefs({ density })}
            />
          </SettingsRow>
          <SettingsRow title={app.t("settings.columnWidth")} description={app.t("settings.columnWidth.description")}>
            <Select
              label={app.t("settings.columnWidth")}
              options={[
                { value: "240", label: app.t("width.240") },
                { value: "280", label: app.t("width.280") },
                { value: "340", label: app.t("width.340") },
              ]}
              value={String(prefs().columnWidth)}
              onChange={(value) => void app.updatePrefs({ columnWidth: Number(value) })}
            />
          </SettingsRow>
          <SettingsRow title={app.t("settings.defaultCategory")} description={app.t("settings.defaultCategory.description")}>
            <Select
              label={app.t("settings.defaultCategory")}
              options={categories(app.board(), app.activeProjectID()).map((c) => ({ value: c.id, label: c.name }))}
              value={prefs().defaultCategoryID}
              placeholder={app.t("column.label")}
              onChange={(defaultCategoryID) => void app.updatePrefs({ defaultCategoryID })}
            />
          </SettingsRow>
        </SettingsSection>

        <Show when={app.kanbanMode() === "full"}>
          <SettingsSection title={app.t("settings.section.work")}>
          <SettingsRow title={app.t("settings.worktreeMode")} description={app.t("settings.worktreeMode.description")}>
            <Select<WorktreeMode>
              label={app.t("settings.worktreeMode")}
              options={[
                { value: "branch", label: app.t("task.worktree.mode.branch") },
                { value: "detached", label: app.t("task.worktree.mode.detached") },
              ]}
              value={prefs().defaultWorktreeMode}
              onChange={(defaultWorktreeMode) => void app.updatePrefs({ defaultWorktreeMode })}
            />
          </SettingsRow>
          <SettingsRow title={app.t("settings.worktreeBaseDir")} description={app.t("settings.worktreeBaseDir.description")}>
            <TextInput
              label={app.t("settings.worktreeBaseDir")}
              value={prefs().worktreeBaseDir ?? ""}
              placeholder={app.healthInfo()?.dataDir ? `${app.healthInfo()!.dataDir}/worktrees` : ""}
              onInput={(worktreeBaseDir) => void app.updatePrefs({ worktreeBaseDir: worktreeBaseDir || undefined })}
            />
          </SettingsRow>
          <SettingsRow title={app.t("settings.handoffAction")} description={app.t("settings.handoffAction.description")}>
            <Select<HandoffAction>
              label={app.t("settings.handoffAction")}
              options={[
                { value: "copy-command", label: app.t("settings.handoff.copy-command") },
                { value: "editor", label: app.t("settings.handoff.editor") },
                { value: "copy-prompt", label: app.t("settings.handoff.copy-prompt") },
                { value: "url", label: app.t("settings.handoff.url") },
              ]}
              value={prefs().defaultHandoffAction}
              onChange={(defaultHandoffAction) => void app.updatePrefs({ defaultHandoffAction })}
            />
          </SettingsRow>
          <SettingsRow title={app.t("settings.editor")} description={app.t("settings.editor.description")}>
            <Select<HandoffEditor>
              label={app.t("settings.editor")}
              options={[
                { value: "vscode", label: "VS Code (vscode://)" },
                { value: "cursor", label: "Cursor (cursor://)" },
                { value: "zed", label: "Zed (zed://)" },
                { value: "custom", label: "Custom URI template" },
              ]}
              value={prefs().handoffEditor}
              onChange={(handoffEditor) => void app.updatePrefs({ handoffEditor })}
            />
          </SettingsRow>
          <Show when={prefs().handoffEditor === "custom"}>
            <SettingsRow title={app.t("settings.customUri")} description={app.t("settings.customUri.description")}>
              <TextInput
                label={app.t("settings.customUri")}
                value={prefs().handoffCustomUri ?? ""}
                placeholder="windsurf://file{{dir}}"
                onInput={(handoffCustomUri) => void app.updatePrefs({ handoffCustomUri })}
              />
            </SettingsRow>
          </Show>
          <SettingsRow title={app.t("settings.commandTemplate")} description={app.t("settings.commandTemplate.description")}>
            <TextInput
              label={app.t("settings.commandTemplate")}
              value={prefs().handoffCommandTemplate}
              onInput={(handoffCommandTemplate) => void app.updatePrefs({ handoffCommandTemplate })}
            />
          </SettingsRow>
          <SettingsRow title={app.t("settings.defaultHarness")} description={app.t("settings.defaultHarness.description")}>
            <TextInput
              label={app.t("settings.defaultHarness")}
              value={prefs().defaultHarness}
              placeholder="antigravity / claude-code / opencode / cursor / unsloth"
              onInput={(defaultHarness) => void app.updatePrefs({ defaultHarness })}
            />
          </SettingsRow>
          <SettingsRow title={app.t("settings.defaultModel")} description={app.t("settings.defaultModel.description")}>
            <TextInput
              label={app.t("settings.defaultModel")}
              value={prefs().defaultModel}
              placeholder="gemini-helium-high / claude-opus-5-6 / qwen-4"
              onInput={(defaultModel) => void app.updatePrefs({ defaultModel })}
            />
          </SettingsRow>
          <Show when={defaultEffortOptions().length > 0}>
            <SettingsRow
              title={app.t("settings.defaultEffort")}
              description={app.t("settings.defaultEffort.description")}
            >
              <Select<string>
                label={app.t("settings.defaultEffort")}
                data-field="default-effort"
                options={[
                  { value: "", label: app.t("task.field.effort.default") },
                  ...defaultEffortOptions().map((effort) => ({
                    value: effort,
                    label: app.t(`effort.${effort}`),
                  })),
                ]}
                value={defaultEffortValue()}
                onChange={(value) =>
                  void app.updatePrefs({
                    defaultEffort: value ? (value as ReasoningEffort) : undefined,
                  })
                }
              />
            </SettingsRow>
          </Show>
          <SettingsRow title={app.t("settings.prompt")} description={app.t("settings.prompt.description")}>
            <TextInput
              label={app.t("settings.prompt")}
              value={prefs().initialPrompt}
              placeholder={app.t("settings.prompt.placeholder")}
              onInput={(initialPrompt) => void app.updatePrefs({ initialPrompt })}
            />
          </SettingsRow>
          <div class="kb-section" data-settings-profiles="true">
            <div class="kb-switch-copy">
              <span class="kb-switch-label">{app.t("settings.profiles.title")}</span>
              <span class="kb-switch-description">{app.t("settings.profiles.description")}</span>
            </div>
            <Show
              when={profiles().length > 0}
              fallback={<span class="kb-note">{app.t("settings.profiles.empty")}</span>}
            >
              <div class="kb-profiles-list">
                <For each={profiles()}>
                  {(profile) => (
                    <div class="kb-profile-row" data-profile-row={profile.id}>
                      <div class="kb-profile-info">
                        <span class="kb-profile-name">{profile.name}</span>
                        <span class="kb-profile-meta kb-mono">
                          {profile.harness}
                          <Show when={profile.model}> · {profile.model}</Show>
                          <Show when={profile.effort}> · {profile.effort}</Show>
                          <Show when={profile.supportedEfforts?.length}>
                            {" "}· {profile.supportedEfforts?.join(", ")}
                          </Show>
                          <Show when={profile.commandTemplate}> · {profile.commandTemplate}</Show>
                        </span>
                      </div>
                      <Button
                        variant="ghost"
                        size="small"
                        icon="trash"
                        onClick={() => void removeProfile(profile.id)}
                      >
                        {app.t("action.remove")}
                      </Button>
                    </div>
                  )}
                </For>
              </div>
            </Show>
            <form
              class="kb-profile-form"
              onSubmit={(event) => {
                event.preventDefault()
                void addProfile()
              }}
            >
              <TextInput
                label={app.t("settings.profiles.name")}
                data-field="profile-name"
                value={profileName()}
                placeholder={app.t("settings.profiles.name.placeholder")}
                onInput={setProfileName}
              />
              <TextInput
                label={app.t("task.field.harness")}
                data-field="profile-harness"
                value={profileHarness()}
                placeholder="claude-code"
                onInput={setProfileHarness}
              />
              <TextInput
                label={app.t("task.field.model")}
                data-field="profile-model"
                value={profileModel()}
                placeholder={app.t("task.field.model.placeholder")}
                onInput={setProfileModel}
              />
              <Show when={profileEffortOptions().length > 0}>
                <Select<string>
                  label={app.t("task.field.effort")}
                  data-field="profile-effort"
                  value={profileEffort()}
                  options={[
                    { value: "", label: app.t("task.field.effort.default") },
                    ...profileEffortOptions().map((effort) => ({
                      value: effort,
                      label: app.t(`effort.${effort}`),
                    })),
                  ]}
                  onChange={(value) => setProfileEffort(value as ReasoningEffort | "")}
                />
              </Show>
              <div class="kb-profile-efforts" data-field="profile-supported-efforts">
                <span class="kb-switch-label">{app.t("settings.profiles.efforts")}</span>
                <span class="kb-switch-description">{app.t("settings.profiles.efforts.hint")}</span>
                <div
                  class="kb-ctx-mode-toggle"
                  role="group"
                  aria-label={app.t("settings.profiles.efforts")}
                >
                  <For each={VALID_REASONING_EFFORTS}>
                    {(effort) => (
                      <button
                        type="button"
                        class="kb-ctx-mode-btn"
                        data-effort={effort}
                        data-active={profileSupportedEfforts().includes(effort) ? "true" : undefined}
                        aria-pressed={profileSupportedEfforts().includes(effort)}
                        onClick={() => toggleProfileSupportedEffort(effort)}
                      >
                        {app.t(`effort.${effort}`)}
                      </button>
                    )}
                  </For>
                </div>
              </div>
              <TextInput
                label={app.t("settings.profiles.command")}
                data-field="profile-command"
                value={profileCommand()}
                placeholder={prefs().handoffCommandTemplate}
                onInput={setProfileCommand}
              />
              <div class="kb-profile-form-actions">
                <Button
                  type="submit"
                  variant="neutral"
                  size="small"
                  icon="plus"
                  data-action="add-profile"
                  disabled={!profileName().trim() || !profileHarness().trim()}
                >
                  {app.t("settings.profiles.add")}
                </Button>
              </div>
            </form>
          </div>
          </SettingsSection>
        </Show>

        <SettingsSection title={app.t("settings.section.sync")}>
          <SettingsRow title={app.t("settings.syncDir")} description={app.t("settings.syncDir.description")}>
            <TextInput
              label={app.t("settings.syncDir")}
              data-field="sync-dir"
              value={prefs().syncDir ?? ""}
              placeholder={app.t("settings.syncDir.placeholder")}
              onInput={(syncDir) => void app.updatePrefs({ syncDir })}
            />
          </SettingsRow>
          <SettingsRow title={app.t("sync.mode.label")}>
            <Select<ImportMode>
              label={app.t("sync.mode.label")}
              data-field="sync-mode"
              options={[
                { value: "merge", label: app.t("sync.mode.merge") },
                { value: "replace", label: app.t("sync.mode.replace") },
              ]}
              value={pullMode()}
              onChange={setPullMode}
            />
          </SettingsRow>
          <SettingsRow
            title={app.t("settings.section.sync")}
            description={syncConfigured() ? prefs().syncDir : app.t("sync.notConfigured")}
          >
            <div class="kb-field-row">
              <Button
                variant="neutral"
                size="small"
                icon="upload"
                data-action="sync-push"
                busy={syncBusy() === "push"}
                disabled={!app.activeProjectID() || !syncConfigured() || Boolean(syncBusy())}
                onClick={() => void runSyncPush()}
              >
                {app.t("sync.push")}
              </Button>
              <Button
                variant="neutral"
                size="small"
                icon="download"
                data-action="sync-pull"
                busy={syncBusy() === "pull"}
                disabled={!app.activeProjectID() || !syncConfigured() || Boolean(syncBusy())}
                onClick={() => void runSyncPull()}
              >
                {app.t("sync.pull")}
              </Button>
            </div>
          </SettingsRow>
        </SettingsSection>

        <SettingsSection title={app.t("settings.section.notify")}>
          <SettingsRow title={app.t("settings.notify")} description={app.t("settings.notify.description")}>
            <Switch
              label={app.t("settings.notify")}
              checked={prefs().notify}
              onChange={(notify) => void app.updatePrefs({ notify })}
            />
          </SettingsRow>
          <Show when={notifPermission() !== "unsupported"}>
            <SettingsRow title={app.t("settings.notify.request")}>
              <Show
                when={notifPermission() === "default"}
                fallback={
                  <span class="kb-note">
                    {notifPermission() === "granted"
                      ? app.t("settings.notify.granted")
                      : app.t("settings.notify.denied")}
                  </span>
                }
              >
                <Button variant="neutral" size="small" onClick={() => void requestNotifications()}>
                  {app.t("settings.notify.request")}
                </Button>
              </Show>
            </SettingsRow>
          </Show>
        </SettingsSection>

        <SettingsSection title={app.t("settings.section.webhooks")}>
          <div class="kb-section" data-settings-webhooks="true">
            <div class="kb-switch-copy">
              <span class="kb-switch-label">{app.t("settings.section.webhooks")}</span>
              <span class="kb-switch-description">{app.t("settings.webhooks.description")}</span>
            </div>
            <Show
              when={webhooks().length > 0}
              fallback={<span class="kb-note">{app.t("settings.webhooks.empty")}</span>}
            >
              <div class="kb-profiles-list">
                <For each={webhooks()}>
                  {(webhook) => (
                    <div class="kb-profile-row" data-webhook-row={webhook.id}>
                      <div class="kb-profile-info">
                        <span class="kb-profile-name">{webhook.name}</span>
                        <span class="kb-profile-meta kb-mono">
                          {app.t(`settings.webhooks.kind.${webhook.kind}`)} ·{" "}
                          {webhook.events.map((event) => app.t(`settings.webhooks.event.${event}`)).join(", ")} ·{" "}
                          {webhook.url}
                        </span>
                      </div>
                      <div class="kb-webhook-actions">
                        <Switch
                          label={webhook.name}
                          checked={webhook.enabled}
                          onChange={(enabled) => void toggleWebhook(webhook.id, enabled)}
                        />
                        <Button
                          variant="neutral"
                          size="small"
                          busy={testingWebhookID() === webhook.id}
                          data-action="test-webhook"
                          onClick={() => void testWebhook(webhook.id)}
                        >
                          {app.t("settings.webhooks.test")}
                        </Button>
                        <Button
                          variant="ghost"
                          size="small"
                          icon="trash"
                          data-action="remove-webhook"
                          onClick={() => void removeWebhook(webhook.id)}
                        >
                          {app.t("action.remove")}
                        </Button>
                      </div>
                    </div>
                  )}
                </For>
              </div>
            </Show>
            <form
              class="kb-profile-form kb-webhook-form"
              onSubmit={(event) => {
                event.preventDefault()
                void addWebhook()
              }}
            >
              <TextInput
                label={app.t("settings.webhooks.name")}
                data-field="webhook-name"
                value={webhookName()}
                placeholder={app.t("settings.webhooks.name.placeholder")}
                onInput={setWebhookName}
              />
              <TextInput
                label={app.t("settings.webhooks.url")}
                data-field="webhook-url"
                type="url"
                value={webhookUrl()}
                placeholder={app.t("settings.webhooks.url.placeholder")}
                onInput={setWebhookUrl}
              />
              <Select<WebhookKind>
                label={app.t("settings.webhooks.kind")}
                data-field="webhook-kind"
                options={WEBHOOK_KINDS.map((kind) => ({
                  value: kind,
                  label: app.t(`settings.webhooks.kind.${kind}`),
                }))}
                value={webhookKind()}
                onChange={setWebhookKind}
              />
              <div class="kb-field kb-webhook-events">
                <span class="kb-field-label">{app.t("settings.webhooks.events")}</span>
                <div class="kb-webhook-event-list">
                  <For each={WEBHOOK_EVENTS}>
                    {(event) => (
                      <label class="kb-webhook-event">
                        <input
                          type="checkbox"
                          checked={webhookEvents().includes(event)}
                          onChange={() => toggleWebhookEvent(event)}
                        />
                        <span>{app.t(`settings.webhooks.event.${event}`)}</span>
                      </label>
                    )}
                  </For>
                </div>
              </div>
              <Show when={webhookUrl().trim().length > 0 && !isValidWebhookUrl(webhookUrl())}>
                <span class="kb-field-hint kb-webhook-error" data-webhook-error="url">
                  {app.t("settings.webhooks.urlInvalid")}
                </span>
              </Show>
              <div class="kb-profile-form-actions kb-webhook-form-actions">
                <Show when={webhooks().length >= MAX_WEBHOOKS}>
                  <span class="kb-field-hint">{app.t("settings.webhooks.capReached")}</span>
                </Show>
                <Button
                  type="submit"
                  variant="neutral"
                  size="small"
                  icon="plus"
                  data-action="add-webhook"
                  disabled={!canAddWebhook()}
                >
                  {app.t("settings.webhooks.add")}
                </Button>
              </div>
            </form>
          </div>
        </SettingsSection>

        <Show when={app.kanbanMode() === "full"}>
          <SettingsSection title={app.t("settings.section.agents")}>
            <SettingsRow
              title={app.t("settings.opencodeDiscovery.title")}
              description={app.t("settings.opencodeDiscovery.description")}
            >
              <div class="kb-field-row" data-discovery-controls="true">
                <Button
                  variant="neutral"
                  size="small"
                  busy={discovering()}
                  data-action="discover-opencode"
                  onClick={() => void runDiscovery()}
                >
                  {app.t("settings.opencodeDiscovery")}
                </Button>
              </div>
              <Show when={discovering()}>
                <span class="kb-note">{app.t("settings.opencodeDiscovery.running")}</span>
              </Show>
              <Show when={!discovering() && discoveryError()}>
                <span class="kb-note kb-tone-danger" data-discovery-error="true">
                  {discoveryError()}
                </span>
              </Show>
              <Show when={!discovering() && !discoveryError() && discoverySummary()}>
                <span class="kb-note" data-discovery-summary="true">
                  {discoverySummary()}
                </span>
              </Show>
            </SettingsRow>
            <div class="kb-section">
              <div class="kb-section-head">
                <span class="kb-switch-label">{app.t("settings.mcpSnippet")}</span>
                <span class="kb-foot-grow" />
                <Button variant="ghost" size="small" icon="copy" onClick={() => void app.copy(MCP_SNIPPET)}>
                  {app.t("action.copy")}
                </Button>
              </div>
              <pre class="kb-code-block">{MCP_SNIPPET}</pre>
            </div>
            <div class="kb-section">
              <div class="kb-section-head">
                <span class="kb-switch-label">{app.t("settings.cliSnippet")}</span>
                <span class="kb-foot-grow" />
                <Button variant="ghost" size="small" icon="copy" onClick={() => void app.copy(CLI_SNIPPET)}>
                  {app.t("action.copy")}
                </Button>
              </div>
              <pre class="kb-code-block">{CLI_SNIPPET}</pre>
            </div>
          </SettingsSection>
        </Show>
      </SettingsLayout>
    </Dialog>
  )
}
