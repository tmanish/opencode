import { createStore } from "solid-js/store"

// Shared "which project is the workbench focused on" state, read by both the
// left sidebar and the right panel so files/git/terminal always target the
// same repository the user sees selected.
const STORAGE_KEY = "oc.workbench.v1"

const initial = (() => {
  if (typeof localStorage === "undefined") return {}
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Record<string, unknown>
    return typeof raw.project === "string" ? { project: raw.project } : {}
  } catch {
    return {}
  }
})()

const [workbench, setStore] = createStore({ project: "", ...initial })

export { workbench }

/** Set (or clear with "") the explicit project override chosen in the project switcher. */
export function setWorkbenchProject(worktree: string) {
  setStore("project", worktree)
  if (typeof localStorage === "undefined") return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ project: workbench.project }))
  } catch {
    /* storage may be unavailable */
  }
}
