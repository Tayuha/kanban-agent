import { For, Show, createEffect, createMemo, createSignal } from "solid-js"
import {
  addMeetingSnapshot,
  deleteMeetingSnapshot,
  normalizeBrandProfile,
  safeBrandLogoUrl,
  setBrandProfile,
  tagsOf,
  updateTag,
} from "../../shared/board.ts"
import type { BrandPreset } from "../../shared/types.ts"
import {
  buildClientSummary,
  buildMeetingSnapshot,
  diffMeetingSnapshot,
  renderClientSummaryCsv,
  renderClientSummaryHtml,
  renderClientSummaryMarkdown,
  summaryFileName,
} from "../../shared/summary.ts"
import { useApp } from "../context.tsx"
import { Button, Dialog } from "../ui/primitives.tsx"

function isItemDone(item: { completed?: boolean; status?: string }): boolean {
  return item.completed === true || item.status === "completed"
}

const MAX_LOGO_UPLOAD_BYTES = 350 * 1024
const MAX_BRAND_PRESETS = 20
const SUPPORTED_LOGO_FILE_RE = /\.(png|jpe?g|webp|svg)$/i
const SUPPORTED_LOGO_ACCEPT = ".png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml"

export function ClientSummaryDialog(props: {
  projectID: string
  tagIDs: readonly string[]
  onClose(): void
}) {
  const app = useApp()
  const [tab, setTab] = createSignal<"preview" | "markdown">("preview")
  const [includeChecklist, setIncludeChecklist] = createSignal(true)
  const [includeNotes, setIncludeNotes] = createSignal(true)
  const [includeEmpty, setIncludeEmpty] = createSignal(true)
  const [uniquePrimaryTag, setUniquePrimaryTag] = createSignal(false)
  const [showBrandEditor, setShowBrandEditor] = createSignal(false)

  const currentBoard = () => app.board(props.projectID)
  const projectTags = () => tagsOf(currentBoard(), props.projectID)
  const savedBrand = () => currentBoard().brandProfile

  const [brandName, setBrandName] = createSignal("")
  const [brandSubtitle, setBrandSubtitle] = createSignal("")
  const [brandClient, setBrandClient] = createSignal("")
  const [brandLogo, setBrandLogo] = createSignal("")
  const [brandPrimary, setBrandPrimary] = createSignal("#2563eb")
  const [brandSecondary, setBrandSecondary] = createSignal("#0f172a")
  const [brandFooter, setBrandFooter] = createSignal("")
  const [presetLabel, setPresetLabel] = createSignal("")
  const [selectedPresetID, setSelectedPresetID] = createSignal("")

  const brandPresets = () => app.prefs().brandPresets ?? []
  const selectedPreset = () => brandPresets().find((preset) => preset.id === selectedPresetID())
  const brandLogoPreview = createMemo(() => safeBrandLogoUrl(brandLogo()))

  createEffect(() => {
    const b = savedBrand()
    setBrandName(b?.name ?? "")
    setBrandSubtitle(b?.subtitle ?? "")
    setBrandClient(b?.clientName ?? "")
    setBrandLogo(b?.logoUrl ?? "")
    setBrandPrimary(b?.primaryColor ?? "#2563eb")
    setBrandSecondary(b?.secondaryColor ?? "#0f172a")
    setBrandFooter(b?.footerText ?? "")
  })

  const liveBrand = createMemo(() => {
    if (showBrandEditor()) {
      return normalizeBrandProfile({
        name: brandName(),
        subtitle: brandSubtitle(),
        clientName: brandClient(),
        logoUrl: brandLogo(),
        primaryColor: brandPrimary(),
        secondaryColor: brandSecondary(),
        footerText: brandFooter(),
      })
    }
    return savedBrand()
  })

  const saveBrand = async () => {
    const next = normalizeBrandProfile({
      name: brandName(),
      subtitle: brandSubtitle(),
      clientName: brandClient(),
      logoUrl: brandLogo(),
      primaryColor: brandPrimary(),
      secondaryColor: brandSecondary(),
      footerText: brandFooter(),
    })
    await app.saveBoard(props.projectID, setBrandProfile(currentBoard(), next))
    app.toast("success", app.t("summary.brand.saved"))
  }

  const clearBrand = async () => {
    await app.saveBoard(props.projectID, setBrandProfile(currentBoard(), null))
    setBrandName("")
    setBrandSubtitle("")
    setBrandClient("")
    setBrandLogo("")
    setBrandPrimary("#2563eb")
    setBrandSecondary("#0f172a")
    setBrandFooter("")
    app.toast("default", app.t("summary.brand.cleared"))
  }

  const applyPreset = (preset: BrandPreset) => {
    setBrandName(preset.name ?? "")
    setBrandSubtitle(preset.subtitle ?? "")
    setBrandClient(preset.clientName ?? "")
    setBrandLogo(preset.logoUrl ?? "")
    setBrandPrimary(preset.primaryColor ?? "#2563eb")
    setBrandSecondary(preset.secondaryColor ?? "#0f172a")
    setBrandFooter(preset.footerText ?? "")
  }

  const loadPreset = (id: string) => {
    setSelectedPresetID(id)
    const preset = brandPresets().find((item) => item.id === id)
    if (!preset) return
    applyPreset(preset)
    app.toast("success", app.t("summary.brand.library.loaded"), preset.label)
  }

  const savePreset = async () => {
    const profile = normalizeBrandProfile({
      name: brandName(),
      subtitle: brandSubtitle(),
      clientName: brandClient(),
      logoUrl: brandLogo(),
      primaryColor: brandPrimary(),
      secondaryColor: brandSecondary(),
      footerText: brandFooter(),
    })
    if (!profile) {
      app.toast("error", app.t("summary.brand.library.empty"))
      return
    }
    const existing = brandPresets()
    if (existing.length >= MAX_BRAND_PRESETS) {
      app.toast("error", app.t("summary.brand.library.full", { max: MAX_BRAND_PRESETS }))
      return
    }
    const label = (presetLabel().trim() || brandName().trim() || profile.name || "Brand").slice(0, 80)
    const id = `brand_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
    const next: BrandPreset[] = [...existing, { ...profile, id, label }]
    if (!(await app.updatePrefs({ brandPresets: next }))) return
    setSelectedPresetID(id)
    setPresetLabel("")
    app.toast("success", app.t("summary.brand.library.saved"), label)
  }

  const deletePreset = async () => {
    const id = selectedPresetID()
    const preset = selectedPreset()
    if (!id || !preset) return
    const next = brandPresets().filter((item) => item.id !== id)
    if (!(await app.updatePrefs({ brandPresets: next }))) return
    setSelectedPresetID("")
    app.toast("default", app.t("summary.brand.library.deleted"), preset.label)
  }

  const handleLogoFile = (file: File | undefined) => {
    if (!file) return
    if (!SUPPORTED_LOGO_FILE_RE.test(file.name)) {
      app.toast("error", app.t("summary.brand.upload.invalidType"))
      return
    }
    if (file.size > MAX_LOGO_UPLOAD_BYTES) {
      app.toast("error", app.t("summary.brand.upload.tooLarge"))
      return
    }
    const reader = new FileReader()
    reader.onerror = () => app.toast("error", app.t("summary.brand.upload.readError"))
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : ""
      const safe = safeBrandLogoUrl(result)
      if (!safe) {
        app.toast("error", app.t("summary.brand.upload.invalid"))
        return
      }
      setBrandLogo(safe)
      app.toast("success", app.t("summary.brand.upload.done"), file.name)
    }
    reader.readAsDataURL(file)
  }

  const toggleTagVisible = (tagID: string, currentlyVisible: boolean) => {
    void app.saveBoard(
      props.projectID,
      updateTag(currentBoard(), props.projectID, tagID, { clientVisible: !currentlyVisible }),
    )
  }

  const projectName = () =>
    app.projects().find((p) => p.id === props.projectID)?.name ??
    app.activeProject()?.name ??
    props.projectID

  const report = createMemo(() =>
    buildClientSummary(currentBoard(), props.projectID, {
      projectName: projectName(),
      mode: app.kanbanMode(props.projectID),
      locale: app.locale(),
      includeEmptyStages: includeEmpty(),
      includeNotes: includeNotes(),
      includeChecklistItems: includeChecklist(),
      uniquePrimaryTag: uniquePrimaryTag(),
      brandProfile: liveBrand(),
      tagIDs: props.tagIDs,
    }),
  )

  const [snapshotLabel, setSnapshotLabel] = createSignal("")
  const [compareSnapshotID, setCompareSnapshotID] = createSignal("")
  const snapshots = () => currentBoard().meetingSnapshots ?? []
  const orderedSnapshots = createMemo(() => [...snapshots()].reverse())
  const selectedSnapshot = createMemo(() => snapshots().find((item) => item.id === compareSnapshotID()))
  const meetingDiff = createMemo(() => {
    const previous = selectedSnapshot()
    return previous ? diffMeetingSnapshot(report(), previous) : undefined
  })
  const taskTitles = createMemo(() => {
    const titles = new Map<string, string>()
    for (const stage of report().stages) {
      for (const task of stage.tasks) titles.set(task.id, task.title)
    }
    return titles
  })
  const diffTaskLabel = (ids: readonly string[]): string => {
    if (ids.length === 0) return app.t("summary.diff.none")
    return ids.map((id) => taskTitles().get(id) ?? id).join(", ")
  }
  const signed = (value: number, suffix = ""): string => `${value > 0 ? "+" : ""}${value}${suffix}`

  const saveSnapshot = async () => {
    const board = currentBoard()
    const next = addMeetingSnapshot(board, buildMeetingSnapshot(report(), { label: snapshotLabel() }))
    if (next === board) {
      app.toast("error", app.t("summary.snapshot.capReached"))
      return
    }
    await app.saveBoard(props.projectID, next)
    setSnapshotLabel("")
    app.toast("success", app.t("summary.snapshot.saved"))
  }

  const removeSnapshot = async (snapshotID: string) => {
    await app.saveBoard(props.projectID, deleteMeetingSnapshot(currentBoard(), snapshotID))
    if (compareSnapshotID() === snapshotID) setCompareSnapshotID("")
    app.toast("default", app.t("summary.snapshot.removed"))
  }

  const markdown = createMemo(() =>
    renderClientSummaryMarkdown(report(), {
      includeEmptyStages: includeEmpty(),
      includeNotes: includeNotes(),
      includeChecklistItems: includeChecklist(),
      previousSnapshot: selectedSnapshot(),
    }),
  )

  // Always switch to the formatted preview before printing so raw Markdown is never printed.
  const handlePrint = () => {
    if (tab() !== "preview") {
      setTab("preview")
      requestAnimationFrame(() => requestAnimationFrame(() => window.print()))
      return
    }
    window.print()
  }

  const downloadSummaryFile = (
    content: string,
    extension: "md" | "html" | "csv",
    mimeType: string,
    toastKey: string,
  ) => {
    const current = report()
    const fileName = summaryFileName(current.projectName, current.generatedDate, current.locale, extension)
    const blob = new Blob([content], { type: mimeType })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = fileName
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    app.toast("success", app.t(toastKey), fileName)
  }

  const downloadMarkdown = () =>
    downloadSummaryFile(markdown(), "md", "text/markdown;charset=utf-8", "summary.toast.downloaded")

  const downloadHtml = () =>
    downloadSummaryFile(
      renderClientSummaryHtml(report(), {
        includeEmptyStages: includeEmpty(),
        includeNotes: includeNotes(),
        includeChecklistItems: includeChecklist(),
        previousSnapshot: selectedSnapshot(),
      }),
      "html",
      "text/html;charset=utf-8",
      "summary.toast.htmlDownloaded",
    )

  const downloadCsv = () =>
    downloadSummaryFile(
      renderClientSummaryCsv(report()),
      "csv",
      "text/csv;charset=utf-8",
      "summary.toast.csvDownloaded",
    )

  return (
    <Dialog
      title={app.t("summary.title")}
      description={app.t("summary.description")}
      size="x-large"
      onClose={props.onClose}
      footer={
        <div class="kb-form-footer kb-summary-footer">
          <Button
            variant="neutral"
            icon="copy"
            data-action="copy-summary-md"
            onClick={() => void app.copy(markdown(), "summary.toast.copied")}
          >
            {app.t("summary.copyMarkdown")}
          </Button>
          <Button
            variant="neutral"
            icon="download"
            data-action="download-summary-md"
            onClick={downloadMarkdown}
          >
            {app.t("summary.downloadMarkdown")}
          </Button>
          <Button
            variant="neutral"
            icon="download"
            data-action="download-summary-html"
            onClick={downloadHtml}
          >
            {app.t("summary.downloadHtml")}
          </Button>
          <Button
            variant="neutral"
            icon="download"
            data-action="download-summary-csv"
            onClick={downloadCsv}
          >
            {app.t("summary.downloadCsv")}
          </Button>
          <Button
            variant="neutral"
            data-action="print-summary"
            onClick={handlePrint}
          >
            {app.t("summary.print")}
          </Button>
          <span class="kb-summary-footer-grow" />
          <Button variant="contrast" onClick={props.onClose}>
            {app.t("action.close")}
          </Button>
        </div>
      }
    >
      <div class="kb-form">
        <div class="kb-summary-toolbar">
          <div class="kb-switch kb-server-tabs" role="tablist" aria-label={app.t("summary.title")}>
            <button
              type="button"
              role="tab"
              data-summary-tab="preview"
              data-active={tab() === "preview" ? "true" : undefined}
              aria-selected={tab() === "preview"}
              onClick={() => setTab("preview")}
            >
              {app.t("summary.tab.preview")}
            </button>
            <button
              type="button"
              role="tab"
              data-summary-tab="markdown"
              data-active={tab() === "markdown" ? "true" : undefined}
              aria-selected={tab() === "markdown"}
              onClick={() => setTab("markdown")}
            >
              {app.t("summary.tab.markdown")}
            </button>
          </div>

          <div class="kb-summary-options" role="group" aria-label={app.t("summary.section.overview")}>
            <label class="kb-summary-toggle">
              <input
                type="checkbox"
                data-summary-option="checklist"
                checked={includeChecklist()}
                onChange={(e) => setIncludeChecklist(e.currentTarget.checked)}
              />
              <span>{app.t("summary.options.includeChecklist")}</span>
            </label>
            <label class="kb-summary-toggle">
              <input
                type="checkbox"
                data-summary-option="notes"
                checked={includeNotes()}
                onChange={(e) => setIncludeNotes(e.currentTarget.checked)}
              />
              <span>{app.t("summary.options.includeNotes")}</span>
            </label>
            <label class="kb-summary-toggle">
              <input
                type="checkbox"
                data-summary-option="empty"
                checked={includeEmpty()}
                onChange={(e) => setIncludeEmpty(e.currentTarget.checked)}
              />
              <span>{app.t("summary.options.includeEmpty")}</span>
            </label>
            <label class="kb-summary-toggle">
              <input
                type="checkbox"
                data-summary-option="unique-primary"
                checked={uniquePrimaryTag()}
                onChange={(e) => setUniquePrimaryTag(e.currentTarget.checked)}
              />
              <span>{app.t("summary.options.uniquePrimaryTag")}</span>
            </label>
            <Button
              variant={showBrandEditor() ? "contrast" : "ghost"}
              size="small"
              data-action="toggle-brand-editor"
              onClick={() => setShowBrandEditor((v) => !v)}
            >
              {app.t("summary.brand.toggle")}
            </Button>
          </div>
        </div>

        <Show when={showBrandEditor()}>
          <section class="kb-summary-brand-editor" data-summary-brand-editor="true">
            <div class="kb-section-head">
              <span class="kb-section-title">{app.t("summary.brand.title")}</span>
              <span class="kb-foot-grow" />
              <Button variant="ghost" size="small" data-action="clear-brand" onClick={() => void clearBrand()}>
                {app.t("summary.brand.clear")}
              </Button>
              <Button variant="contrast" size="small" data-action="save-brand" onClick={() => void saveBrand()}>
                {app.t("summary.brand.save")}
              </Button>
            </div>
            <p class="kb-note">{app.t("summary.brand.hint")}</p>
            <div class="kb-summary-brand-grid">
              <label class="kb-field">
                <span>{app.t("summary.brand.name")}</span>
                <input
                  type="text"
                  data-brand-input="name"
                  value={brandName()}
                  onInput={(e) => setBrandName(e.currentTarget.value)}
                />
              </label>
              <label class="kb-field">
                <span>{app.t("summary.brand.subtitle")}</span>
                <input
                  type="text"
                  data-brand-input="subtitle"
                  value={brandSubtitle()}
                  onInput={(e) => setBrandSubtitle(e.currentTarget.value)}
                />
              </label>
              <label class="kb-field">
                <span>{app.t("summary.brand.client")}</span>
                <input
                  type="text"
                  data-brand-input="client"
                  value={brandClient()}
                  onInput={(e) => setBrandClient(e.currentTarget.value)}
                />
              </label>
              <label class="kb-field">
                <span>{app.t("summary.brand.logoUrl")}</span>
                <input
                  type="url"
                  data-brand-input="logo"
                  placeholder="https://... or data:image/png;base64,..."
                  value={brandLogo()}
                  onInput={(e) => setBrandLogo(e.currentTarget.value)}
                />
              </label>
              <div
                class="kb-field kb-summary-brand-full kb-summary-brand-upload"
                data-brand-upload="true"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  handleLogoFile(e.dataTransfer?.files?.[0])
                }}
              >
                <span>{app.t("summary.brand.upload.label")}</span>
                <div class="kb-summary-brand-upload-row">
                  <input
                    type="file"
                    accept={SUPPORTED_LOGO_ACCEPT}
                    data-brand-input="logo-file"
                    aria-label={app.t("summary.brand.upload.label")}
                    onChange={(e) => {
                      const input = e.currentTarget
                      handleLogoFile(input.files?.[0])
                      input.value = ""
                    }}
                  />
                  <Show when={brandLogoPreview()}>
                    {(src) => (
                      <img
                        class="kb-summary-brand-logo-preview"
                        src={src()}
                        alt={app.t("summary.brand.upload.preview")}
                      />
                    )}
                  </Show>
                </div>
                <span class="kb-note">{app.t("summary.brand.upload.hint")}</span>
              </div>
              <label class="kb-field">
                <span>{app.t("summary.brand.primaryColor")}</span>
                <div class="kb-color-pair">
                  <input
                    class="kb-color"
                    type="color"
                    value={brandPrimary()}
                    onChange={(e) => setBrandPrimary(e.currentTarget.value)}
                  />
                  <input
                    type="text"
                    data-brand-input="primary"
                    value={brandPrimary()}
                    onInput={(e) => setBrandPrimary(e.currentTarget.value)}
                  />
                </div>
              </label>
              <label class="kb-field">
                <span>{app.t("summary.brand.secondaryColor")}</span>
                <div class="kb-color-pair">
                  <input
                    class="kb-color"
                    type="color"
                    value={brandSecondary()}
                    onChange={(e) => setBrandSecondary(e.currentTarget.value)}
                  />
                  <input
                    type="text"
                    data-brand-input="secondary"
                    value={brandSecondary()}
                    onInput={(e) => setBrandSecondary(e.currentTarget.value)}
                  />
                </div>
              </label>
              <label class="kb-field kb-summary-brand-full">
                <span>{app.t("summary.brand.footer")}</span>
                <input
                  type="text"
                  data-brand-input="footer"
                  value={brandFooter()}
                  onInput={(e) => setBrandFooter(e.currentTarget.value)}
                />
              </label>
            </div>
            <div class="kb-summary-brand-library" data-brand-library="true">
              <span class="kb-summary-brand-library-title">{app.t("summary.brand.library.title")}</span>
              <div class="kb-summary-brand-library-row">
                <select
                  class="kb-select"
                  data-brand-library="select"
                  aria-label={app.t("summary.brand.library.title")}
                  value={selectedPresetID()}
                  onChange={(e) => loadPreset(e.currentTarget.value)}
                >
                  <option value="">{app.t("summary.brand.library.select")}</option>
                  <For each={brandPresets()}>
                    {(preset) => <option value={preset.id}>{preset.label}</option>}
                  </For>
                </select>
                <Button
                  variant="ghost"
                  size="small"
                  disabled={!selectedPreset()}
                  data-action="delete-brand-preset"
                  onClick={() => void deletePreset()}
                >
                  {app.t("summary.brand.library.delete")}
                </Button>
              </div>
              <div class="kb-summary-brand-library-row">
                <input
                  class="kb-input"
                  type="text"
                  data-brand-input="preset-label"
                  aria-label={app.t("summary.brand.library.label")}
                  placeholder={app.t("summary.brand.library.labelPlaceholder")}
                  value={presetLabel()}
                  onInput={(e) => setPresetLabel(e.currentTarget.value)}
                />
                <Button
                  variant="neutral"
                  size="small"
                  disabled={brandPresets().length >= MAX_BRAND_PRESETS}
                  data-action="save-brand-preset"
                  onClick={() => void savePreset()}
                >
                  {app.t("summary.brand.library.save")}
                </Button>
              </div>
              <p class="kb-note">
                {app.t("summary.brand.library.hint", {
                  count: brandPresets().length,
                  max: MAX_BRAND_PRESETS,
                })}
              </p>
            </div>
          </section>
        </Show>

        <section class="kb-summary-snapshots" data-summary-snapshots="true">
          <div class="kb-summary-snapshot-controls">
            <label class="kb-field">
              <span>{app.t("summary.snapshot.label")}</span>
              <input
                type="text"
                data-snapshot-label="true"
                value={snapshotLabel()}
                onInput={(e) => setSnapshotLabel(e.currentTarget.value)}
              />
            </label>
            <Button
              variant="contrast"
              size="small"
              data-action="save-meeting-snapshot"
              onClick={() => void saveSnapshot()}
            >
              {app.t("summary.snapshot.save")}
            </Button>
            <label class="kb-field">
              <span>{app.t("summary.snapshot.compare")}</span>
              <select
                data-snapshot-compare="true"
                value={compareSnapshotID()}
                onChange={(e) => setCompareSnapshotID(e.currentTarget.value)}
              >
                <option value="">{app.t("summary.snapshot.none")}</option>
                <For each={orderedSnapshots()}>
                  {(snapshot) => (
                    <option value={snapshot.id}>
                      {snapshot.label ? `${snapshot.label} — ${snapshot.date}` : snapshot.date}
                    </option>
                  )}
                </For>
              </select>
            </label>
            <Show when={selectedSnapshot()}>
              {(snapshot) => (
                <Button
                  variant="ghost"
                  size="small"
                  data-action="delete-meeting-snapshot"
                  onClick={() => void removeSnapshot(snapshot().id)}
                >
                  {app.t("summary.snapshot.delete")}
                </Button>
              )}
            </Show>
          </div>
        </section>

        <Show when={projectTags().length > 0}>
          <div class="kb-summary-tag-vis" data-summary-tag-visibility="true">
            <span class="kb-summary-tag-vis-label">{app.t("summary.tags.visibilityTitle")}:</span>
            <div class="kb-summary-tag-vis-list">
              <For each={projectTags()}>
                {(tag) => {
                  const visible = () => tag.clientVisible !== false
                  return (
                    <button
                      type="button"
                      class="kb-summary-tag-chip"
                      data-visible={visible() ? "true" : "false"}
                      style={{ "--kb-tag": tag.color }}
                      title={app.t(visible() ? "tags.clientVisible" : "tags.clientHidden")}
                      onClick={() => toggleTagVisible(tag.id, visible())}
                    >
                      <span class="kb-col-dot" style={{ background: tag.color }} aria-hidden="true" />
                      <span>{tag.name}</span>
                      <span class="kb-summary-tag-chip-state">
                        {visible() ? "✓" : "✕"}
                      </span>
                    </button>
                  )
                }}
              </For>
            </div>
          </div>
        </Show>

        <div
          class="kb-summary-printable"
          data-summary-preview="true"
          hidden={tab() !== "preview"}
          role="tabpanel"
          style={
            report().brandProfile?.primaryColor || report().brandProfile?.secondaryColor
              ? {
                  "--kb-brand-primary": report().brandProfile?.primaryColor ?? "var(--kb-accent)",
                  "--kb-brand-secondary": report().brandProfile?.secondaryColor ?? "var(--kb-fg)",
                }
              : undefined
          }
        >
          <header class="kb-summary-head" data-branded={report().brandProfile ? "true" : undefined}>
            <Show when={report().brandProfile?.logoUrl}>
              {(logo) => (
                <img class="kb-summary-brand-logo" src={logo()} alt={report().brandProfile?.name ?? ""} />
              )}
            </Show>
            <div class="kb-summary-head-main">
              <Show when={report().brandProfile?.name}>
                <div class="kb-summary-brand-eyebrow">
                  <strong>{report().brandProfile!.name}</strong>
                  <Show when={report().brandProfile?.subtitle}>
                    <span> · {report().brandProfile!.subtitle}</span>
                  </Show>
                </div>
              </Show>
              <h3 class="kb-summary-project">{report().projectName}</h3>
              <div class="kb-summary-meta">
                <Show when={report().brandProfile?.clientName}>
                  <span>
                    {app.t("summary.brand.client")}: <strong>{report().brandProfile!.clientName}</strong>
                  </span>
                </Show>
                <span>{app.t("summary.generatedAt", { date: report().generatedDate })}</span>
                <Show when={report().activeTagNames.length > 0}>
                  <span class="kb-chip">
                    {app.t("summary.activeFilter", { tags: report().activeTagNames.join(", ") })}
                  </span>
                </Show>
              </div>
            </div>
          </header>

            <section class="kb-summary-kpis" aria-label={app.t("summary.section.overview")}>
              <div class="kb-summary-kpi">
                <span class="kb-summary-kpi-label">{app.t("summary.kpi.total")}</span>
                <strong class="kb-summary-kpi-value">{report().totalTasks}</strong>
              </div>
              <div class="kb-summary-kpi" data-tone="success">
                <span class="kb-summary-kpi-label">{app.t("summary.kpi.completed")}</span>
                <strong class="kb-summary-kpi-value">{report().completedStageTasks}</strong>
              </div>
              <div class="kb-summary-kpi">
                <span class="kb-summary-kpi-label">{app.t("summary.kpi.pending")}</span>
                <strong class="kb-summary-kpi-value">{report().pendingTasks}</strong>
              </div>
              <div class="kb-summary-kpi">
                <span class="kb-summary-kpi-label">{app.t("summary.kpi.checklist")}</span>
                <strong class="kb-summary-kpi-value">
                  {report().checklistDone}/{report().checklistTotal} · {report().checklistPercent}%
                </strong>
              </div>
              <Show when={report().overdueCount > 0}>
                <div class="kb-summary-kpi" data-tone="danger">
                  <span class="kb-summary-kpi-label">{app.t("summary.kpi.overdue")}</span>
                  <strong class="kb-summary-kpi-value">{report().overdueCount}</strong>
                </div>
              </Show>
              <Show when={report().soonCount > 0}>
                <div class="kb-summary-kpi" data-tone="warning">
                  <span class="kb-summary-kpi-label">{app.t("summary.kpi.soon")}</span>
                  <strong class="kb-summary-kpi-value">{report().soonCount}</strong>
                </div>
              </Show>
              <Show when={report().blockedCount > 0}>
                <div class="kb-summary-kpi" data-kpi="blocked" data-tone="danger">
                  <span class="kb-summary-kpi-label">{app.t("summary.kpi.blocked")}</span>
                  <strong class="kb-summary-kpi-value">{report().blockedCount}</strong>
                </div>
              </Show>
            </section>

            <Show when={meetingDiff()}>
              {(diff) => (
                <section class="kb-summary-section kb-summary-diff" data-summary-meeting-diff="true">
                  <h4 class="kb-summary-section-title">{app.t("summary.section.meetingDiff")}</h4>
                  <p class="kb-note">
                    {app.t("summary.snapshot.basedOn", {
                      snapshot: diff().snapshotLabel
                        ? `${diff().snapshotLabel} · ${diff().snapshotDate}`
                        : diff().snapshotDate,
                    })}
                  </p>
                  <div class="kb-summary-diff-grid">
                    <div class="kb-summary-diff-item" data-diff="completed">
                      <span class="kb-summary-kpi-label">{app.t("summary.diff.newlyCompleted")}</span>
                      <strong>{diffTaskLabel(diff().newlyCompletedTasks)}</strong>
                    </div>
                    <div class="kb-summary-diff-item" data-diff="blocked">
                      <span class="kb-summary-kpi-label">{app.t("summary.diff.newlyBlocked")}</span>
                      <strong>{diffTaskLabel(diff().newlyBlockedTasks)}</strong>
                    </div>
                    <div class="kb-summary-diff-item" data-diff="resolved">
                      <span class="kb-summary-kpi-label">{app.t("summary.diff.resolvedBlockers")}</span>
                      <strong>{diffTaskLabel(diff().resolvedBlockers)}</strong>
                    </div>
                    <div class="kb-summary-diff-item" data-diff="checklist">
                      <span class="kb-summary-kpi-label">{app.t("summary.diff.checklistDelta")}</span>
                      <strong>{signed(diff().checklistPercentDelta, "%")}</strong>
                    </div>
                    <div class="kb-summary-diff-item" data-diff="total">
                      <span class="kb-summary-kpi-label">{app.t("summary.diff.totalTasksDelta")}</span>
                      <strong>{signed(diff().totalTasksDelta)}</strong>
                    </div>
                  </div>
                </section>
              )}
            </Show>

            <Show when={report().disciplines.length > 0}>
              <section class="kb-summary-section" data-summary-disciplines="true">
                <h4 class="kb-summary-section-title">{app.t("summary.section.disciplines")}</h4>
                <div class="kb-summary-table-wrap">
                  <table class="kb-summary-table">
                    <thead>
                      <tr>
                        <th>{app.t("summary.col.discipline")}</th>
                        <th class="kb-summary-num">{app.t("summary.col.tasks")}</th>
                        <th class="kb-summary-num">{app.t("summary.col.final")}</th>
                        <th class="kb-summary-num">{app.t("summary.col.checklist")}</th>
                        <th>{app.t("summary.col.progress")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <For each={report().disciplines}>
                        {(discipline) => (
                          <tr>
                            <td>
                              <span class="kb-summary-disc-name">
                                <span
                                  class="kb-col-dot"
                                  style={{ background: discipline.color }}
                                  aria-hidden="true"
                                />
                                <span>{discipline.name}</span>
                              </span>
                            </td>
                            <td class="kb-summary-num">{discipline.totalTasks}</td>
                            <td class="kb-summary-num">{discipline.completedStageTasks}</td>
                            <td class="kb-summary-num">
                              {discipline.checklistDone}/{discipline.checklistTotal}
                            </td>
                            <td>
                              <div class="kb-summary-bar-cell">
                                <div class="kb-summary-bar" aria-hidden="true">
                                  <span
                                    class="kb-summary-bar-fill"
                                    style={{
                                      width: `${discipline.checklistPercent}%`,
                                      background: discipline.color,
                                    }}
                                  />
                                </div>
                                <span class="kb-summary-pct">{discipline.checklistPercent}%</span>
                              </div>
                            </td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                    <tfoot>
                      <tr class="kb-summary-total-row" data-summary-unique-total="true">
                        <td><strong>{app.t("summary.col.uniqueTotal")}</strong></td>
                        <td class="kb-summary-num"><strong>{report().totalTasks}</strong></td>
                        <td class="kb-summary-num"><strong>{report().completedStageTasks}</strong></td>
                        <td class="kb-summary-num">
                          <strong>{report().checklistDone}/{report().checklistTotal}</strong>
                        </td>
                        <td>
                          <div class="kb-summary-bar-cell">
                            <div class="kb-summary-bar" aria-hidden="true">
                              <span
                                class="kb-summary-bar-fill"
                                style={{
                                  width: `${report().checklistPercent}%`,
                                  background: report().brandProfile?.primaryColor ?? "var(--kb-accent)",
                                }}
                              />
                            </div>
                            <span class="kb-summary-pct"><strong>{report().checklistPercent}%</strong></span>
                          </div>
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                <Show when={report().hasTagOverlap}>
                  <p class="kb-note kb-summary-overlap-note" data-summary-overlap="true">
                    {app.t("summary.overlapWarning", {
                      sum: report().disciplineTotalTasksSum,
                      unique: report().totalTasks,
                    })}
                  </p>
                </Show>
                <Show when={report().hiddenDisciplineCount > 0}>
                  <p class="kb-note kb-summary-overlap-note">
                    {app.t("summary.tags.hiddenHint", { count: report().hiddenDisciplineCount })}
                  </p>
                </Show>
              </section>
            </Show>

            <section class="kb-summary-section" data-summary-stages="true">
              <h4 class="kb-summary-section-title">{app.t("summary.section.stages")}</h4>
              <Show
                when={report().stages.length > 0}
                fallback={<p class="kb-note kb-summary-empty">{app.t("summary.noTasks")}</p>}
              >
                <div class="kb-summary-stages">
                  <For each={report().stages}>
                    {(stage) => (
                      <article
                        class="kb-summary-stage"
                        data-empty={stage.tasks.length === 0 ? "true" : undefined}
                      >
                        <header class="kb-summary-stage-head">
                          <span
                            class="kb-col-dot"
                            style={{ background: stage.color }}
                            aria-hidden="true"
                          />
                          <h5 class="kb-summary-stage-title">{stage.name}</h5>
                          <Show when={stage.tasks.length === 0}>
                            <span class="kb-summary-stage-empty-inline">
                              {app.t("summary.stage.empty")}
                            </span>
                          </Show>
                          <span class="kb-summary-stage-count">{stage.totalTasks}</span>
                          <Show when={stage.checklistTotal > 0}>
                            <span class="kb-summary-stage-progress">
                              {stage.checklistDone}/{stage.checklistTotal} · {stage.checklistPercent}%
                            </span>
                          </Show>
                        </header>

                        <Show when={stage.tasks.length > 0}>
                          <div class="kb-summary-task-list">
                            <For each={stage.tasks}>
                              {(task) => (
                                <div class="kb-summary-task">
                                  <div class="kb-summary-task-head">
                                    <span class="kb-summary-task-title">{task.title}</span>
                                    <div class="kb-summary-task-badges">
                                      <Show when={task.revision}>
                                        <span class="kb-badge kb-badge-rev">{task.revision}</span>
                                      </Show>
                                      <Show when={!stage.isFinal && task.blockedByCount > 0}>
                                        <span class="kb-badge kb-badge-blocked" data-badge="blocked">
                                          {app.t("card.blocked", { count: task.blockedByCount })}
                                        </span>
                                      </Show>
                                      <Show when={task.approvalStatus}>
                                        {(status) => (
                                          <span
                                            class="kb-badge kb-badge-approval"
                                            data-badge="approval"
                                            data-approval={status()}
                                          >
                                            {app.t(`approval.${status()}`)}
                                          </span>
                                        )}
                                      </Show>
                                      <Show when={task.assignee}>
                                        {(assignee) => (
                                          <span class="kb-badge kb-badge-assignee" data-badge="assignee">
                                            {assignee()}
                                          </span>
                                        )}
                                      </Show>
                                      <Show when={task.dueDate}>
                                        <span
                                          class="kb-badge kb-badge-due"
                                          data-due={stage.isFinal ? "ok" : task.dueState}
                                        >
                                          {task.dueDate}
                                        </span>
                                      </Show>
                                      <Show when={task.checklistTotal > 0}>
                                        <span class="kb-badge kb-summary-count-badge">
                                          {task.checklistDone}/{task.checklistTotal}
                                        </span>
                                      </Show>
                                    </div>
                                  </div>

                                  <Show
                                    when={
                                      task.tags.length > 0 ||
                                      (report().mode === "full" &&
                                        (task.branch || task.harness || task.model))
                                    }
                                  >
                                    <div class="kb-summary-task-meta">
                                      <For each={task.tags}>
                                        {(tag) => (
                                          <span class="kb-tag" style={{ "--kb-tag": tag.color }}>
                                            {tag.name}
                                          </span>
                                        )}
                                      </For>
                                      <Show when={report().mode === "full" && task.branch}>
                                        <span class="kb-summary-tech kb-mono">{task.branch}</span>
                                      </Show>
                                      <Show when={report().mode === "full" && task.harness}>
                                        <span class="kb-badge">{task.harness}</span>
                                      </Show>
                                      <Show when={report().mode === "full" && task.model}>
                                        <span class="kb-badge kb-badge-model">{task.model}</span>
                                      </Show>
                                    </div>
                                  </Show>

                                  <Show when={includeChecklist() && task.checklistItems.length > 0}>
                                    <ul class="kb-summary-checklist">
                                      <For each={task.checklistItems}>
                                        {(item) => {
                                          const done = () => isItemDone(item)
                                          return (
                                            <li data-done={done() ? "true" : undefined}>
                                              <span class="kb-summary-check-mark" aria-hidden="true">
                                                {done() ? "✓" : "○"}
                                              </span>
                                              <span>{item.content}</span>
                                            </li>
                                          )
                                        }}
                                      </For>
                                    </ul>
                                  </Show>

                                  <Show when={includeNotes() && task.notes?.trim()}>
                                    <p class="kb-summary-notes kb-preserve">{task.notes!.trim()}</p>
                                  </Show>
                                </div>
                              )}
                            </For>
                          </div>
                        </Show>
                      </article>
                    )}
                  </For>
                </div>
              </Show>
            </section>

            <Show when={report().brandProfile?.footerText}>
              <footer class="kb-summary-brand-footer" data-summary-brand-footer="true">
                {report().brandProfile!.footerText}
              </footer>
            </Show>
          </div>

        <Show when={tab() === "markdown"}>
          <div role="tabpanel" class="kb-summary-markdown-pane" data-summary-markdown="true">
            <pre class="kb-code-block kb-summary-md-pre">{markdown()}</pre>
          </div>
        </Show>
      </div>
    </Dialog>
  )
}
