import { Show, createSignal } from "solid-js"
import { shellQuote } from "../../shared/handoff.ts"
import { useApp } from "../context.tsx"
import { Button, Dialog } from "../ui/primitives.tsx"

const DIRECT_OPEN_COMMAND = "kanban-agent open"
const DIRECT_NPM_COMMAND = "npm start"
const OPENCODE_MCP_SNIPPET = JSON.stringify(
  {
    $schema: "https://opencode.ai/config.json",
    mcp: {
      "kanban-agent": {
        type: "local",
        command: ["kanban-agent", "mcp"],
        enabled: true,
      },
    },
  },
  null,
  2,
)
const CLAUDE_MCP_COMMAND = "claude mcp add kanban-agent -- kanban-agent mcp"
const CLAUDE_PROMPT_EN =
  "Check if the kanban-agent server is running via get_server_status, then list my projects and summarize open tasks."
const CLAUDE_PROMPT_PT_BR =
  "Verifique se o servidor kanban-agent está ativo via get_server_status, depois liste meus projetos e resuma as tarefas abertas."
const OTHER_MCP_SNIPPET = JSON.stringify(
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
const OTHER_CLI_SNIPPET = 'kanban-agent report --cwd "$PWD" --status running'
const SKILL_INSTALL_CLAUDE_COMMAND = "kanban-agent skill install --target claude"
const SKILL_INSTALL_PROJECT_COMMAND = "kanban-agent skill install --target project"
const SKILL_PRINT_COMMAND = "kanban-agent skill print"
const SETUP_INTERACTIVE_COMMAND = "kanban-agent setup"

function CopyBlock(props: { label: string; code: string; copyLabel: string; onCopy: () => void }) {
  return (
    <div class="kb-section">
      <div class="kb-section-head">
        <span class="kb-switch-label">{props.label}</span>
        <span class="kb-foot-grow" />
        <Button variant="ghost" size="small" icon="copy" onClick={props.onCopy}>
          {props.copyLabel}
        </Button>
      </div>
      <pre class="kb-code-block">{props.code}</pre>
    </div>
  )
}

export function ServerDialog(props: { onClose(): void }) {
  const app = useApp()
  const [tab, setTab] = createSignal<"direct" | "agents">("direct")
  const [checking, setChecking] = createSignal(false)

  const info = () => app.healthInfo()
  const serverUrl = () => info()?.url ?? (typeof window !== "undefined" ? window.location.origin : "")
  const projectCommand = () => {
    const project = app.activeProject()
    if (!project) return undefined
    return `kanban-agent open --project ${shellQuote(project.root)}`
  }
  const claudePrompt = () => (app.locale() === "pt-BR" ? CLAUDE_PROMPT_PT_BR : CLAUDE_PROMPT_EN)

  const reconnect = async () => {
    if (checking()) return
    setChecking(true)
    try {
      await app.checkServer()
    } finally {
      setChecking(false)
    }
  }

  return (
    <Dialog
      title={app.t("server.title")}
      description={app.t("server.description")}
      size="large"
      onClose={props.onClose}
      footer={
        <Button variant="contrast" onClick={props.onClose}>
          {app.t("action.close")}
        </Button>
      }
    >
      <div class="kb-form">
        <div class="kb-switch kb-server-tabs" role="tablist" aria-label={app.t("server.title")}>
          <button
            type="button"
            role="tab"
            data-server-tab="direct"
            data-active={tab() === "direct" ? "true" : undefined}
            aria-selected={tab() === "direct"}
            onClick={() => setTab("direct")}
          >
            {app.t("server.tab.direct")}
          </button>
          <button
            type="button"
            role="tab"
            data-server-tab="agents"
            data-active={tab() === "agents" ? "true" : undefined}
            aria-selected={tab() === "agents"}
            onClick={() => setTab("agents")}
          >
            {app.t("server.tab.agents")}
          </button>
        </div>

        <Show when={tab() === "direct"}>
          <div class="kb-form" role="tabpanel">
            <dl class="kb-grid">
              <dt>{app.t("server.status")}</dt>
              <dd>
                <span class="kb-conn" data-state={app.connection()}>
                  <span class="kb-conn-dot" />
                  <span>{app.t(`conn.${app.connection()}`)}</span>
                </span>
              </dd>

              <dt>{app.t("server.url")}</dt>
              <dd>
                <span class="kb-mono">{serverUrl()}</span>
                <Show when={serverUrl()}>
                  <Button variant="ghost" size="small" icon="copy" onClick={() => void app.copy(serverUrl())}>
                    {app.t("action.copy")}
                  </Button>
                </Show>
              </dd>

              <Show when={info()?.port !== undefined}>
                <dt>{app.t("server.port")}</dt>
                <dd class="kb-mono">{info()!.port}</dd>
              </Show>

              <Show when={info()?.pid !== undefined}>
                <dt>{app.t("server.pid")}</dt>
                <dd class="kb-mono">{info()!.pid}</dd>
              </Show>

              <Show when={info()?.configDir}>
                <dt>{app.t("server.configDir")}</dt>
                <dd class="kb-mono">{info()!.configDir}</dd>
              </Show>
            </dl>

            <div>
              <Button variant="neutral" icon="refresh" busy={checking()} onClick={() => void reconnect()}>
                {app.t(checking() ? "server.reconnecting" : "server.reconnect")}
              </Button>
            </div>

            <hr class="kb-divider" />

            <div class="kb-section">
              <span class="kb-section-title">{app.t("server.direct.title")}</span>
              <span class="kb-note">{app.t("server.direct.body")}</span>
            </div>

            <CopyBlock
              label={app.t("server.direct.command")}
              code={DIRECT_OPEN_COMMAND}
              copyLabel={app.t("action.copy")}
              onCopy={() => void app.copy(DIRECT_OPEN_COMMAND, "toast.commandCopied")}
            />

            <CopyBlock
              label="npm"
              code={DIRECT_NPM_COMMAND}
              copyLabel={app.t("action.copy")}
              onCopy={() => void app.copy(DIRECT_NPM_COMMAND, "toast.commandCopied")}
            />

            <Show when={projectCommand()}>
              {(cmd) => (
                <CopyBlock
                  label={app.t("server.direct.projectCommand")}
                  code={cmd()}
                  copyLabel={app.t("action.copy")}
                  onCopy={() => void app.copy(cmd(), "toast.commandCopied")}
                />
              )}
            </Show>

            <div class="kb-section">
              <span class="kb-switch-label">{app.t("server.direct.launchers")}</span>
              <span class="kb-note">{app.t("server.direct.launchers.hint")}</span>
              <div class="kb-list">
                <span class="kb-mono">scripts/open-kanban.sh</span>
                <span class="kb-mono">scripts/open-kanban.cmd</span>
              </div>
            </div>
          </div>
        </Show>

        <Show when={tab() === "agents"}>
          <div class="kb-form" role="tabpanel">
            <div class="kb-section" data-server-workflow="true">
              <span class="kb-section-title">{app.t("server.agents.workflow.title")}</span>
              <span class="kb-note">{app.t("server.agents.workflow.body")}</span>
              <div class="kb-list">
                <span class="kb-note">{app.t("server.agents.workflow.step1")}</span>
                <span class="kb-note">{app.t("server.agents.workflow.step2")}</span>
                <span class="kb-note">{app.t("server.agents.workflow.step3")}</span>
                <span class="kb-note">{app.t("server.agents.workflow.step4")}</span>
              </div>
            </div>

            <CopyBlock
              label={app.t("server.agents.setup.command")}
              code={SETUP_INTERACTIVE_COMMAND}
              copyLabel={app.t("action.copy")}
              onCopy={() => void app.copy(SETUP_INTERACTIVE_COMMAND, "toast.commandCopied")}
            />

            <hr class="kb-divider" />

            <div class="kb-section">
              <span class="kb-section-title">{app.t("server.agents.opencode.title")}</span>
              <span class="kb-note">{app.t("server.agents.opencode.body")}</span>
            </div>

            <CopyBlock
              label={app.t("server.agents.opencode.config")}
              code={OPENCODE_MCP_SNIPPET}
              copyLabel={app.t("action.copy")}
              onCopy={() => void app.copy(OPENCODE_MCP_SNIPPET)}
            />

            <hr class="kb-divider" />

            <div class="kb-section">
              <span class="kb-section-title">{app.t("server.agents.claude.title")}</span>
              <span class="kb-note">{app.t("server.agents.claude.body")}</span>
            </div>

            <CopyBlock
              label="MCP (stdio)"
              code={CLAUDE_MCP_COMMAND}
              copyLabel={app.t("action.copy")}
              onCopy={() => void app.copy(CLAUDE_MCP_COMMAND, "toast.commandCopied")}
            />

            <CopyBlock
              label={app.t("server.agents.claude.prompt")}
              code={claudePrompt()}
              copyLabel={app.t("action.copy")}
              onCopy={() => void app.copy(claudePrompt(), "toast.promptCopied")}
            />

            <hr class="kb-divider" />

            <div class="kb-section">
              <span class="kb-section-title">{app.t("server.agents.other.title")}</span>
              <span class="kb-note">{app.t("server.agents.other.body")}</span>
            </div>

            <CopyBlock
              label={app.t("settings.mcpSnippet")}
              code={OTHER_MCP_SNIPPET}
              copyLabel={app.t("action.copy")}
              onCopy={() => void app.copy(OTHER_MCP_SNIPPET)}
            />

            <CopyBlock
              label={app.t("settings.cliSnippet")}
              code={OTHER_CLI_SNIPPET}
              copyLabel={app.t("action.copy")}
              onCopy={() => void app.copy(OTHER_CLI_SNIPPET, "toast.commandCopied")}
            />

            <hr class="kb-divider" />

            <div class="kb-form" data-server-skill="true">
              <div class="kb-section">
                <span class="kb-section-title">{app.t("server.agents.skill.title")}</span>
                <span class="kb-note">{app.t("server.agents.skill.body")}</span>
              </div>

              <CopyBlock
                label={app.t("server.agents.skill.claude")}
                code={SKILL_INSTALL_CLAUDE_COMMAND}
                copyLabel={app.t("action.copy")}
                onCopy={() => void app.copy(SKILL_INSTALL_CLAUDE_COMMAND, "toast.commandCopied")}
              />

              <CopyBlock
                label={app.t("server.agents.skill.universal")}
                code={SKILL_INSTALL_PROJECT_COMMAND}
                copyLabel={app.t("action.copy")}
                onCopy={() => void app.copy(SKILL_INSTALL_PROJECT_COMMAND, "toast.commandCopied")}
              />

              <CopyBlock
                label={app.t("server.agents.skill.preview")}
                code={SKILL_PRINT_COMMAND}
                copyLabel={app.t("action.copy")}
                onCopy={() => void app.copy(SKILL_PRINT_COMMAND, "toast.commandCopied")}
              />
            </div>
          </div>
        </Show>
      </div>
    </Dialog>
  )
}
