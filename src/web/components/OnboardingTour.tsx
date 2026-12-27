import { For, Show, createEffect, createSignal, onCleanup, type JSX } from "solid-js"
import { useApp } from "../context.tsx"
import { Button, IconButton } from "../ui/primitives.tsx"

type TourStep = {
  target: string
  titleKey: string
  bodyKey: string
}

type Rect = {
  top: number
  left: number
  width: number
  height: number
}

const STEPS: readonly TourStep[] = [
  { target: "server", titleKey: "tour.step.server.title", bodyKey: "tour.step.server.body" },
  { target: "projects", titleKey: "tour.step.projects.title", bodyKey: "tour.step.projects.body" },
  { target: "mode", titleKey: "tour.step.mode.title", bodyKey: "tour.step.mode.body" },
  { target: "columns", titleKey: "tour.step.columns.title", bodyKey: "tour.step.columns.body" },
  { target: "new-task", titleKey: "tour.step.tasks.title", bodyKey: "tour.step.tasks.body" },
  { target: "settings", titleKey: "tour.step.settings.title", bodyKey: "tour.step.settings.body" },
]

const SPOTLIGHT_PAD = 4
const VIEWPORT_MARGIN = 12
const CARD_GAP = 14
const CARD_MAX_WIDTH = 380
const CARD_EST_HEIGHT = 240

export function OnboardingTour(props: { onClose(): void; onComplete(): void }) {
  const app = useApp()
  const [index, setIndex] = createSignal(0)
  const [rect, setRect] = createSignal<Rect | null>(null)
  const [viewport, setViewport] = createSignal({
    width: typeof window !== "undefined" ? window.innerWidth : 1280,
    height: typeof window !== "undefined" ? window.innerHeight : 720,
  })
  let cardRef: HTMLDivElement | undefined

  const step = () => STEPS[index()] ?? STEPS[0]
  const isFirst = () => index() === 0
  const isLast = () => index() === STEPS.length - 1

  const next = () => {
    if (isLast()) {
      props.onComplete()
      return
    }
    setIndex((current) => Math.min(STEPS.length - 1, current + 1))
  }

  const prev = () => {
    setIndex((current) => Math.max(0, current - 1))
  }

  const measure = (scrollIntoView: boolean) => {
    if (typeof window === "undefined" || typeof document === "undefined") return
    setViewport({ width: window.innerWidth, height: window.innerHeight })
    const el = document.querySelector(`[data-tour="${step().target}"]`) as HTMLElement | null
    if (!el) {
      setRect(null)
      return
    }
    if (scrollIntoView) {
      el.scrollIntoView?.({ block: "nearest", inline: "nearest" })
    }
    const r = el.getBoundingClientRect()
    if (r.width > 0 && r.height > 0) {
      setRect({ top: r.top, left: r.left, width: r.width, height: r.height })
    } else {
      setRect(null)
    }
  }

  createEffect(() => {
    void index()
    measure(true)
    const frame = typeof requestAnimationFrame !== "undefined" ? requestAnimationFrame(() => measure(false)) : undefined
    onCleanup(() => {
      if (frame !== undefined && typeof cancelAnimationFrame !== "undefined") {
        cancelAnimationFrame(frame)
      }
    })
  })

  createEffect(() => {
    if (typeof window === "undefined") return
    const onViewportChange = () => measure(false)
    window.addEventListener("resize", onViewportChange)
    window.addEventListener("scroll", onViewportChange, true)
    onCleanup(() => {
      window.removeEventListener("resize", onViewportChange)
      window.removeEventListener("scroll", onViewportChange, true)
    })
  })

  createEffect(() => {
    if (typeof window === "undefined") return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowRight") {
        event.preventDefault()
        event.stopPropagation()
        next()
      } else if (event.key === "ArrowLeft") {
        event.preventDefault()
        event.stopPropagation()
        prev()
      } else if (event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        props.onComplete()
      }
    }
    window.addEventListener("keydown", onKeyDown, true)
    onCleanup(() => window.removeEventListener("keydown", onKeyDown, true))
  })

  const spotlightStyle = (target: Rect): JSX.CSSProperties => {
    const vp = viewport()
    const top = Math.max(0, target.top - SPOTLIGHT_PAD)
    const left = Math.max(0, target.left - SPOTLIGHT_PAD)
    const width = Math.min(vp.width - left, target.width + SPOTLIGHT_PAD * 2)
    const height = Math.min(vp.height - top, target.height + SPOTLIGHT_PAD * 2)
    return {
      top: `${top}px`,
      left: `${left}px`,
      width: `${Math.max(0, width)}px`,
      height: `${Math.max(0, height)}px`,
    }
  }

  const cardStyle = (): JSX.CSSProperties => {
    const target = rect()
    if (!target) {
      return {
        top: "50%",
        left: "50%",
        transform: "translate(-50%, -50%)",
      }
    }
    const vp = viewport()
    const cardWidth = Math.min(CARD_MAX_WIDTH, Math.max(240, vp.width - VIEWPORT_MARGIN * 2))
    const cardHeight = cardRef?.offsetHeight || CARD_EST_HEIGHT

    const maxLeft = Math.max(VIEWPORT_MARGIN, vp.width - cardWidth - VIEWPORT_MARGIN)
    const left = Math.min(maxLeft, Math.max(VIEWPORT_MARGIN, target.left))

    const belowTop = target.top + target.height + CARD_GAP
    const aboveTop = target.top - CARD_GAP - cardHeight
    let top: number
    if (belowTop + cardHeight <= vp.height - VIEWPORT_MARGIN) {
      top = belowTop
    } else if (aboveTop >= VIEWPORT_MARGIN) {
      top = aboveTop
    } else {
      const maxTop = Math.max(VIEWPORT_MARGIN, vp.height - cardHeight - VIEWPORT_MARGIN)
      top = Math.min(maxTop, Math.max(VIEWPORT_MARGIN, (vp.height - cardHeight) / 2))
    }

    return {
      top: `${top}px`,
      left: `${left}px`,
      width: `${cardWidth}px`,
    }
  }

  return (
    <div class="kb-tour-layer">
      <div class="kb-tour-backdrop" aria-hidden="true" data-has-spotlight={rect() ? "true" : undefined} />
      <Show when={rect()}>
        {(target) => <div class="kb-tour-spotlight" aria-hidden="true" style={spotlightStyle(target())} />}
      </Show>
      <div
        ref={cardRef}
        class="kb-tour-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="kb-tour-title"
        data-tour-dialog="true"
        data-tour-step={step().target}
        data-centered={rect() ? undefined : "true"}
        style={cardStyle()}
      >
        <div class="kb-tour-head">
          <span class="kb-badge">{app.t("tour.stepCounter", { current: index() + 1, total: STEPS.length })}</span>
          <IconButton icon="close" label={app.t("action.close")} size="small" onClick={() => props.onComplete()} />
        </div>

        <h2 id="kb-tour-title" class="kb-tour-title">
          {app.t(step().titleKey)}
        </h2>
        <p class="kb-tour-body">{app.t(step().bodyKey)}</p>

        <div class="kb-tour-dots">
          <For each={STEPS}>
            {(item, i) => (
              <button
                type="button"
                class="kb-tour-dot"
                data-active={i() === index() ? "true" : undefined}
                aria-label={app.t("tour.stepCounter", { current: i() + 1, total: STEPS.length })}
                aria-current={i() === index() ? "step" : undefined}
                title={app.t(item.titleKey)}
                onClick={() => setIndex(i())}
              />
            )}
          </For>
        </div>

        <div class="kb-tour-footer">
          <Button variant="ghost" size="small" onClick={() => props.onComplete()}>
            {app.t("tour.skip")}
          </Button>
          <span class="kb-foot-grow" />
          <Button variant="neutral" size="small" disabled={isFirst()} onClick={prev}>
            {app.t("tour.prev")}
          </Button>
          <Button variant="contrast" size="small" onClick={next}>
            {app.t(isLast() ? "tour.finish" : "tour.next")}
          </Button>
        </div>
      </div>
    </div>
  )
}
