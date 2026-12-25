import { render } from "solid-js/web"
import { AppProvider } from "./context.tsx"
import { Workspace } from "./components/Workspace.tsx"
import "./style.css"

const root = document.getElementById("root")
if (!root) throw new Error("Missing #root mount element.")

render(
  () => (
    <AppProvider>
      <Workspace />
    </AppProvider>
  ),
  root,
)
