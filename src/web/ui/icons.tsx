import type { JSX } from "solid-js"

export type IconName =
  | "task"
  | "plus"
  | "sliders"
  | "expand"
  | "collapse"
  | "tags"
  | "refresh"
  | "upload"
  | "download"
  | "help"
  | "branch"
  | "worktree"
  | "folder"
  | "terminal"
  | "external"
  | "link"
  | "close"
  | "edit"
  | "archive"
  | "trash"
  | "palette"
  | "arrow-up"
  | "arrow-down"
  | "arrow-left"
  | "prompt"
  | "copy"
  | "undo"
  | "settings"
  | "sun"
  | "moon"
  | "search"
  | "command"
  | "more"
  | "file-text"
  | "chart"
  | "stop"

function pathOf(name: IconName): JSX.Element {
  switch (name) {
    case "task":
      return (
        <>
          <rect x="3" y="4" width="18" height="16" rx="2.5" />
          <path d="M9 4v16M15 4v16M5.5 9h1.5M11.5 9h1.5M11.5 13h1.5M17.5 9h1" />
        </>
      )
    case "plus":
      return <path d="M12 5v14M5 12h14" />
    case "sliders":
      return <path d="M4 6h16M4 12h16M4 18h16M8 4v4M16 10v4M10 16v4" />
    case "expand":
      return <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
    case "collapse":
      return <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
    case "tags":
      return (
        <>
          <path d="M3 7a2 2 0 0 1 2-2h6l9 9-7 7-9-9V7Z" />
          <circle cx="8" cy="9" r="1.2" />
        </>
      )
    case "refresh":
      return <path d="M20 12a8 8 0 1 1-2.34-5.66L20 9M20 4v5h-5" />
    case "upload":
      return <path d="M12 16V4M7 9l5-5 5 5M4 20h16" />
    case "download":
      return <path d="M12 4v12M7 11l5 5 5-5M4 20h16" />
    case "help":
      return (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M9.5 9.5a2.5 2.5 0 0 1 4.8.8c0 1.7-2.3 2.2-2.3 3.7M12 17h.01" />
        </>
      )
    case "branch":
      return (
        <>
          <circle cx="6" cy="6" r="2.2" />
          <circle cx="6" cy="18" r="2.2" />
          <circle cx="18" cy="8" r="2.2" />
          <path d="M6 8.2v7.6M18 10.2c0 4-6 3.5-12 5.6" />
        </>
      )
    case "worktree":
      return (
        <>
          <rect x="3" y="4" width="7" height="6" rx="1.5" />
          <rect x="14" y="4" width="7" height="6" rx="1.5" />
          <rect x="8.5" y="14" width="7" height="6" rx="1.5" />
          <path d="M6.5 10v2h11v-2M12 12v2" />
        </>
      )
    case "folder":
      return <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5v-11Z" />
    case "terminal":
      return <path d="M4 17l5-5-5-5M11 17h9" />
    case "external":
      return <path d="M14 5h5v5M10 14L19 5M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4" />
    case "link":
      return (
        <>
          <path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5" />
          <path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5" />
        </>
      )
    case "close":
      return <path d="M6 6l12 12M18 6L6 18" />
    case "edit":
      return <path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5Z" />
    case "archive":
      return (
        <>
          <rect x="3" y="4" width="18" height="4" rx="1" />
          <path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8M10 12h4" />
        </>
      )
    case "trash":
      return <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />
    case "palette":
      return (
        <>
          <circle cx="12" cy="12" r="9" />
          <circle cx="9" cy="10" r="1" />
          <circle cx="15" cy="10" r="1" />
          <circle cx="12" cy="15.5" r="1" />
        </>
      )
    case "arrow-up":
      return <path d="M12 19V5M6 11l6-6 6 6" />
    case "arrow-down":
      return <path d="M12 5v14M6 13l6 6 6-6" />
    case "arrow-left":
      return <path d="M19 12H5M11 6l-6 6 6 6" />
    case "prompt":
      return <path d="M4 5h16v11H7l-3 3V5ZM8 9h8M8 12h5" />
    case "copy":
      return (
        <>
          <rect x="9" y="9" width="11" height="11" rx="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </>
      )
    case "undo":
      return <path d="M9 14L4 9l5-5M4 9h10a6 6 0 1 1 0 12h-3" />
    case "settings":
      return (
        <>
          <circle cx="12" cy="12" r="3" />
          <path d="M12 2.5v2.5M12 19v2.5M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M2.5 12H5M19 12h2.5M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" />
        </>
      )
    case "sun":
      return (
        <>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
        </>
      )
    case "moon":
      return <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
    case "search":
      return (
        <>
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-4-4" />
        </>
      )
    case "command":
      return <path d="M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3Z" />
    case "more":
      return (
        <>
          <circle cx="5" cy="12" r="1.4" />
          <circle cx="12" cy="12" r="1.4" />
          <circle cx="19" cy="12" r="1.4" />
        </>
      )
    case "file-text":
      return (
        <>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
          <path d="M14 2v6h6M8 13h8M8 17h6M8 9h2" />
        </>
      )
    case "chart":
      return (
        <>
          <path d="M3 3v18h18" />
          <path d="M8 17v-5M13 17V9M18 17v-8" />
        </>
      )
    case "stop":
      return <rect x="6" y="6" width="12" height="12" rx="2" />
  }
}

export function Icon(props: { name: IconName; size?: "small" | "normal"; class?: string }) {
  const px = () => (props.size === "small" ? 14 : 16)
  return (
    <svg
      class={props.class ? `kb-svg ${props.class}` : "kb-svg"}
      width={px()}
      height={px()}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {pathOf(props.name)}
    </svg>
  )
}
