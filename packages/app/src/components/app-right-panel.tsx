import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { createStore, produce } from "solid-js/store"
import { makeEventListener } from "@solid-primitives/event-listener"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { FileEditor, type FileEditorController } from "@/components/file-editor"
import { FileIcon } from "@opencode-ai/ui/file-icon"
import { Icon } from "@opencode-ai/ui/icon"
import { Icon as IconV2 } from "@opencode-ai/ui/v2/icon"
import { SDKProvider, useSDK } from "@/context/sdk"
import { Terminal } from "@/components/terminal"
import type { LocalPTY } from "@/context/terminal"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { useLayout, type LocalProject } from "@/context/layout"
import { useServer } from "@/context/server"
import { useServerSDK } from "@/context/server-sdk"
import { workbench } from "@/components/workbench"
import { showToast } from "@/utils/toast"

const STORAGE_KEY = "oc.right-panel.v1"

type PanelFile = { dir: string; path: string }

type PanelState = {
  open: boolean
  /** "terminal" | "browser" | "git" | `file:<relative path>` */
  tab: string
  maximized: boolean
  url: string
  files: PanelFile[]
}

const initial = (() => {
  if (typeof localStorage === "undefined") return {}
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Record<string, unknown>
    const value: Partial<PanelState> = {}
    if (typeof raw.open === "boolean") value.open = raw.open
    if (typeof raw.tab === "string") value.tab = raw.tab
    if (typeof raw.maximized === "boolean") value.maximized = raw.maximized
    if (typeof raw.url === "string") value.url = raw.url
    if (Array.isArray(raw.files))
      value.files = raw.files.filter(
        (item): item is PanelFile =>
          !!item && typeof item === "object" && typeof item.dir === "string" && typeof item.path === "string",
      )
    return value
  } catch {
    return {}
  }
})()

export type GitFileStatus = {
  file: string
  additions: number
  deletions: number
  status: "added" | "deleted" | "modified"
}

const GIT_STATUS_COLOR = {
  added: "bg-v2-state-fg-success",
  deleted: "bg-v2-state-fg-danger",
  modified: "bg-v2-state-fg-warning",
} as const

const [panel, setPanel] = createStore<PanelState>({
  open: false,
  tab: "terminal",
  maximized: false,
  url: "",
  files: [],
  ...initial,
})

function save() {
  if (typeof localStorage === "undefined") return
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        open: panel.open,
        tab: panel.tab,
        maximized: panel.maximized,
        url: panel.url,
        files: panel.files,
      }),
    )
  } catch {
    /* storage may be unavailable */
  }
}

export const rightPanel = panel

export function toggleRightPanel() {
  setPanel("open", (open) => !open)
  save()
}

export function openGitInRightPanel() {
  setPanel(
    produce((draft) => {
      draft.open = true
      draft.tab = "git"
    }),
  )
  save()
}

export function openFileInRightPanel(dir: string, path: string) {
  setPanel(
    produce((draft) => {
      draft.open = true
      if (!draft.files.some((file) => file.dir === dir && file.path === path))
        draft.files = [...draft.files, { dir, path }]
      draft.tab = fileTabId({ dir, path })
    }),
  )
  save()
}

function closeFileTab(file: PanelFile) {
  setPanel(
    produce((draft) => {
      draft.files = draft.files.filter((item) => !(item.dir === file.dir && item.path === file.path))
      if (draft.tab === fileTabId(file)) draft.tab = "terminal"
    }),
  )
  save()
}

function fileName(path: string) {
  return path.replace(/[/\\]$/, "").split(/[/\\]/).pop() ?? path
}

// Unsaved-edit markers for open file tabs, keyed by `${dir}\0${path}`.
const [fileDirty, setFileDirty] = createStore<Record<string, boolean>>({})

function fileKey(file: PanelFile) {
  return `${file.dir}\0${file.path}`
}

// Tab id includes the directory so the same relative path in two projects
// never collides (and switching projects can't activate the wrong file).
function fileTabId(file: PanelFile) {
  return `file:${file.dir}\0${file.path}`
}

const HEADER_BUTTON =
  "flex size-7 shrink-0 cursor-default items-center justify-center rounded-[6px] text-v2-icon-icon-muted transition-[background-color,color] duration-[120ms] hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-icon-icon-base focus-visible:outline-none disabled:opacity-40 disabled:hover:bg-transparent"

function GlobeSvg() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6.4" stroke="currentColor" />
      <path d="M1.6 8h12.8M8 1.6c-1.8 1.8-2.7 4-2.7 6.4s.9 4.6 2.7 6.4c1.8-1.8 2.7-4 2.7-6.4S9.8 3.4 8 1.6Z" stroke="currentColor" />
    </svg>
  )
}

function ReloadSvg() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M13.4 8a5.4 5.4 0 1 1-1.6-3.8M13.4 1.6v3.2h-3.2" stroke="currentColor" stroke-linecap="square" />
    </svg>
  )
}

function MaximizeSvg() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M9.5 2h4.5v4.5M14 2 9.5 6.5M6.5 14H2V9.5M2 14l4.5-4.5" stroke="currentColor" stroke-linecap="square" />
    </svg>
  )
}

export function AppRightPanel() {
  const language = useLanguage()
  const layout = useLayout()
  const global = useGlobal()
  const server = useServer()

  const projects = createMemo(() => layout.projects.list())
  const activeProject = createMemo(() => {
    const conn = server.current
    const last = conn ? global.ensureServerCtx(conn).projects.last() : undefined
    return (
      projects().find((project) => project.worktree === workbench.project) ??
      projects().find((project) => project.worktree === layout.home.selection().directory) ??
      projects().find((project) => project.worktree === last) ??
      projects()[0]
    )
  })

  return (
    <Show when={panel.open}>
      <Show
        when={activeProject()?.worktree}
        keyed
        fallback={
          <aside
            data-component="app-right-panel"
            class="hidden md:flex shrink-0 min-h-0 min-w-0 flex-col items-center justify-center border-l border-v2-border-border-muted bg-v2-background-bg-deep px-6 text-center text-[12px] text-v2-text-text-faint"
            classList={{ "w-[440px]": !panel.maximized, "flex-1": panel.maximized }}
          >
            {language.t("sidebar.project.empty")}
          </aside>
        }
      >
      {/* Keyed on the stable worktree string, NOT the project object: `project.updated`
          events churn object identity and would otherwise remount the panel, killing
          the terminal PTY and discarding unsaved editor edits. */}
      {(worktree) => (
        <aside
          data-component="app-right-panel"
          class="hidden md:flex shrink-0 min-h-0 min-w-0 flex-col border-l border-v2-border-border-muted bg-v2-background-bg-deep"
          classList={{ "w-[440px]": !panel.maximized, "flex-1": panel.maximized }}
        >
          <div class="flex h-9 shrink-0 items-center gap-1 border-b border-v2-border-border-muted px-2">
            <button
              type="button"
              data-action="right-panel-tab-git"
              class="flex h-7 cursor-default items-center gap-1.5 rounded-[6px] px-2 text-[12px] leading-4 [font-weight:530] transition-[background-color,color] duration-[120ms] focus-visible:outline-none"
              classList={{
                "bg-v2-background-bg-layer-03 text-v2-text-text-base": panel.tab === "git",
                "text-v2-text-text-faint hover:text-v2-text-text-base": panel.tab !== "git",
              }}
              onClick={() => {
                setPanel("tab", "git")
                save()
              }}
            >
              <IconV2 name="branch" class="size-3.5" />
              {language.t("sidebar.git")}
            </button>
            <button
              type="button"
              data-action="right-panel-tab-terminal"
              class="flex h-7 cursor-default items-center gap-1.5 rounded-[6px] px-2 text-[12px] leading-4 [font-weight:530] transition-[background-color,color] duration-[120ms] focus-visible:outline-none"
              classList={{
                "bg-v2-background-bg-layer-03 text-v2-text-text-base": panel.tab === "terminal",
                "text-v2-text-text-faint hover:text-v2-text-text-base": panel.tab !== "terminal",
              }}
              onClick={() => {
                setPanel("tab", "terminal")
                save()
              }}
            >
              <Icon name="terminal-active" class="size-3.5" />
              {language.t("rightpanel.terminal")}
            </button>
            <button
              type="button"
              data-action="right-panel-tab-browser"
              class="flex h-7 cursor-default items-center gap-1.5 rounded-[6px] px-2 text-[12px] leading-4 [font-weight:530] transition-[background-color,color] duration-[120ms] focus-visible:outline-none"
              classList={{
                "bg-v2-background-bg-layer-03 text-v2-text-text-base": panel.tab === "browser",
                "text-v2-text-text-faint hover:text-v2-text-text-base": panel.tab !== "browser",
              }}
              onClick={() => {
                setPanel("tab", "browser")
                save()
              }}
            >
              <GlobeSvg />
              {language.t("rightpanel.browser")}
            </button>
            <For each={panel.files.filter((file) => file.dir === worktree)}>
              {(file) => (
                <div
                  class="group flex h-7 min-w-0 max-w-40 cursor-default items-center gap-1.5 rounded-[6px] px-2 text-[12px] leading-4 [font-weight:530] transition-[background-color,color] duration-[120ms]"
                  classList={{
                    "bg-v2-background-bg-layer-03 text-v2-text-text-base": panel.tab === fileTabId(file),
                    "text-v2-text-text-faint hover:text-v2-text-text-base": panel.tab !== fileTabId(file),
                  }}
                >
                  <button
                    type="button"
                    class="flex min-w-0 items-center gap-1.5 focus-visible:outline-none"
                    onClick={() => {
                      setPanel("tab", fileTabId(file))
                      save()
                    }}
                  >
                    <FileIcon node={{ path: file.path, type: "file" }} class="size-3.5 shrink-0 grayscale opacity-80" />
                    <span class="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{fileName(file.path)}</span>
                    <Show when={fileDirty[fileKey(file)]}>
                      <span
                        aria-hidden="true"
                        class="size-1.5 shrink-0 rounded-full bg-v2-text-text-accent"
                        title={language.t("rightpanel.file.unsaved")}
                      />
                    </Show>
                  </button>
                  <button
                    type="button"
                    class="flex size-4 shrink-0 items-center justify-center rounded-[4px] text-v2-icon-icon-muted opacity-0 transition-opacity duration-[120ms] hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-icon-icon-base group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none"
                    aria-label={language.t("rightpanel.closeFile")}
                    onClick={() => closeFileTab(file)}
                  >
                    ×
                  </button>
                </div>
              )}
            </For>
            <div class="flex-1" />
            <button
              type="button"
              class={HEADER_BUTTON}
              aria-label={language.t("rightpanel.maximize")}
              aria-pressed={panel.maximized}
              classList={{ "text-v2-icon-icon-accent": panel.maximized }}
              onClick={() => {
                setPanel("maximized", (value) => !value)
                save()
              }}
            >
              <MaximizeSvg />
            </button>
          </div>
          <div class="relative min-h-0 flex-1">
            <div class="absolute inset-0" classList={{ hidden: panel.tab !== "terminal" }}>
              <SDKProvider directory={() => worktree}>
                <PanelTerminal />
              </SDKProvider>
            </div>
            <div class="absolute inset-0 flex flex-col" classList={{ hidden: panel.tab !== "browser" }}>
              <PanelBrowser />
            </div>
            <Show when={panel.tab === "git"}>
              <div class="absolute inset-0">
                <PanelGit worktree={worktree} vcs={() => activeProject()?.vcs} />
              </div>
            </Show>
            <For each={panel.files.filter((file) => file.dir === worktree)}>
              {(file) => (
                <div class="absolute inset-0" classList={{ hidden: panel.tab !== fileTabId(file) }}>
                  <SDKProvider directory={() => worktree}>
                    <PanelFileView file={file} />
                  </SDKProvider>
                </div>
              )}
            </For>
            {/* A persisted file tab can belong to a project other than the active one
                (after switching projects); show a gentle prompt instead of blank. */}
            <Show
              when={
                panel.tab.startsWith("file:") &&
                !panel.files.some((file) => file.dir === worktree && fileTabId(file) === panel.tab)
              }
            >
              <div class="absolute inset-0 flex items-center justify-center px-6 text-center text-[12px] text-v2-text-text-faint">
                {language.t("rightpanel.file.otherProject")}
              </div>
            </Show>
          </div>
        </aside>
      )}
      </Show>
    </Show>
  )
}

function PanelTerminal() {
  const sdk = useSDK()
  const language = useLanguage()
  const [pty, setPty] = createSignal<LocalPTY>()
  const [error, setError] = createSignal(false)
  let disposed = false

  onMount(() => {
    sdk()
      .client.pty.create({ title: "zsh" })
      .then((result: { data?: { id: string } }) => {
        if (!result.data) return
        // The panel may unmount before create resolves; reap the orphan PTY.
        if (disposed) {
          void sdk().client.pty.remove({ ptyID: result.data.id }).catch(() => {})
          return
        }
        setPty({ id: result.data.id, title: "zsh", titleNumber: 0 })
      })
      .catch(() => setError(true))
  })

  onCleanup(() => {
    disposed = true
    const value = pty()
    if (value) void sdk().client.pty.remove({ ptyID: value.id }).catch(() => {})
  })

  return (
    <Show
      when={pty()}
      keyed
      fallback={
        <div class="flex size-full items-center justify-center text-[12px] text-v2-text-text-faint">
          {language.t(error() ? "rightpanel.terminal.error" : "common.loading")}
        </div>
      }
    >
      {(value) => <Terminal pty={value} autoFocus class="size-full p-2" />}
    </Show>
  )
}

function PanelGit(props: { worktree: string; vcs: () => string | undefined }) {
  const language = useLanguage()
  const serverSDK = useServerSDK()
  const queryClient = useQueryClient()
  const client = serverSDK().ensureDirSdkContext(props.worktree).client
  const [store, setStore] = createStore({ message: "", busy: false })

  const connected = () => props.vcs() === "git"

  const status = useQuery(() => ({
    queryKey: ["right-panel", "git", props.worktree] as const,
    enabled: connected(),
    refetchInterval: 10_000,
    refetchOnMount: "always" as const,
    staleTime: 0,
    queryFn: async () => {
      const [info, result] = await Promise.all([client.vcs.get(), client.vcs.status()])
      return { branch: info.data?.branch, files: [...((result.data ?? []) as GitFileStatus[])] }
    },
  }))

  async function initRepository() {
    if (store.busy) return
    setStore("busy", true)
    const ok = await client.project
      .initGit()
      .then(() => true)
      .catch(() => false)
    setStore("busy", false)
    if (!ok) {
      showToast({ variant: "error", title: language.t("sidebar.git.setup.failed") })
      return
    }
    // Refreshed project info arrives through sync; nudge the git queries along.
    void queryClient.invalidateQueries({ queryKey: ["right-panel", "git"] })
    void queryClient.invalidateQueries({ queryKey: ["sidebar", "vcs"] })
  }

  async function commit() {
    if (!store.message.trim() || store.busy) return
    setStore("busy", true)
    const result = await client.vcs
      .commit({ message: store.message.trim() })
      .catch((error) => ({ data: { ok: false, output: String(error) } }))
    setStore("busy", false)
    if (!result.data?.ok) {
      showToast({ variant: "error", title: language.t("sidebar.git.failed"), description: result.data?.output ?? "" })
      return
    }
    setStore("message", "")
    showToast(language.t("sidebar.git.committed"))
    void status.refetch()
  }

  async function push() {
    if (store.busy) return
    setStore("busy", true)
    const result = await client.vcs.push().catch((error) => ({ data: { ok: false, output: String(error) } }))
    setStore("busy", false)
    if (!result.data?.ok) {
      showToast({ variant: "error", title: language.t("sidebar.git.failed"), description: result.data?.output ?? "" })
      return
    }
    showToast(language.t("sidebar.git.pushed"))
  }

  return (
    <Show
      when={connected()}
      fallback={
        <div class="flex size-full flex-col items-center justify-center gap-3 px-8 text-center">
          <IconV2 name="branch" class="size-6 text-v2-icon-icon-muted" />
          <div class="text-[13px] leading-5 [font-weight:530] text-v2-text-text-base">
            {language.t("sidebar.git.setup.title")}
          </div>
          <p class="max-w-[280px] text-[12px] leading-5 text-v2-text-text-muted">
            {language.t("sidebar.git.setup.description")}
          </p>
          <button
            type="button"
            data-action="git-setup"
            disabled={store.busy}
            onClick={() => void initRepository()}
            class="mt-1 flex h-7 cursor-default items-center rounded-[6px] px-3 text-[13px] [font-weight:600] transition-[background-color,color] duration-[120ms] focus-visible:outline-none enabled:bg-v2-background-bg-accent enabled:text-[#ffffff] enabled:hover:opacity-90 disabled:bg-v2-background-bg-layer-02 disabled:text-v2-text-text-faint"
          >
            {language.t("sidebar.git.setup.action")}
          </button>
        </div>
      }
    >
    <div class="flex size-full flex-col">
      <div class="flex h-7 shrink-0 items-center gap-2 border-b border-v2-border-border-muted px-3 text-[11px] text-v2-text-text-faint">
        <IconV2 name="branch" class="size-3.5 shrink-0" />
        <span class="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{status.data?.branch ?? ""}</span>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto">
        <Show
          when={(status.data?.files.length ?? 0) > 0}
          fallback={
            <div class="flex h-full items-center justify-center px-4 text-center text-[12px] text-v2-text-text-faint">
              {language.t("sidebar.git.clean")}
            </div>
          }
        >
          <For each={status.data?.files}>
            {(item) => (
              <div class="flex h-8 min-w-0 items-center gap-2 border-b border-v2-border-border-muted px-3 text-[12px]">
                <span aria-hidden="true" class={`size-2 shrink-0 rounded-full ${GIT_STATUS_COLOR[item.status]}`} />
                <FileIcon node={{ path: item.file, type: "file" }} class="size-4 shrink-0 grayscale opacity-80" />
                <span class="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-v2-text-text-base">
                  {item.file}
                </span>
                <span class="shrink-0 tabular-nums text-v2-state-fg-success">+{item.additions}</span>
                <span class="shrink-0 tabular-nums text-v2-state-fg-danger">−{item.deletions}</span>
              </div>
            )}
          </For>
        </Show>
      </div>
      <div class="flex shrink-0 flex-col gap-2 border-t border-v2-border-border-muted p-3">
        <textarea
          rows={2}
          placeholder={language.t("sidebar.git.summary")}
          value={store.message}
          disabled={store.busy}
          onInput={(event) => setStore("message", event.currentTarget.value)}
          class="w-full resize-none rounded-[8px] border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-3 py-2 text-[13px] text-v2-text-text-base placeholder:text-v2-text-text-faint focus:border-v2-border-border-focus focus:outline-none"
        />
        <div class="flex items-center justify-end gap-2">
          <ButtonV2 variant="neutral" disabled={store.busy} onClick={() => void push()}>
            {language.t("sidebar.git.push")}
          </ButtonV2>
          <button
            type="button"
            disabled={store.busy || !store.message.trim() || (status.data?.files.length ?? 0) === 0}
            onClick={() => void commit()}
            class="flex h-7 cursor-default items-center rounded-[6px] px-3 text-[13px] [font-weight:600] transition-[background-color,color] duration-[120ms] focus-visible:outline-none enabled:bg-v2-background-bg-accent enabled:text-[#ffffff] enabled:hover:opacity-90 disabled:bg-v2-background-bg-layer-02 disabled:text-v2-text-text-faint"
          >
            {language.t("sidebar.git.commit")}
          </button>
        </div>
      </div>
    </div>
    </Show>
  )
}

function PanelFileView(props: { file: PanelFile }) {
  const sdk = useSDK()
  const language = useLanguage()
  const queryClient = useQueryClient()
  const [state, setState] = createStore({
    loading: true,
    error: false,
    type: "text" as "text" | "binary",
    initial: "",
    mode: "view" as "view" | "edit",
    dirty: false,
    saving: false,
  })
  let controller: FileEditorController | undefined
  // Baseline of what's on disk; doc-vs-baseline comparison drives the dirty flag.
  let saved = ""

  onMount(() => {
    sdk()
      .client.file.read({ path: props.file.path })
      .then((result: { data?: { type: "text" | "binary"; content: string } }) => {
        saved = result.data?.content ?? ""
        setState({ loading: false, type: result.data?.type ?? "text", initial: saved })
      })
      // Never present a failed read as an empty editable document — saving that
      // would overwrite the real file with nothing.
      .catch(() => setState({ loading: false, error: true }))
  })

  onCleanup(() => {
    setFileDirty(produce((draft) => delete draft[fileKey(props.file)]))
  })

  // Cmd/Ctrl+S saves while this file tab is active, even without editor focus,
  // and always suppresses the browser's own save dialog.
  makeEventListener(window, "keydown", (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return
    if (panel.tab !== fileTabId(props.file)) return
    event.preventDefault()
    void save()
  })

  function markDirty(doc: string) {
    const dirty = doc !== saved
    if (dirty === state.dirty) return
    setState("dirty", dirty)
    setFileDirty(fileKey(props.file), dirty)
  }

  async function save() {
    if (state.saving || state.mode !== "edit") return
    const doc = controller?.getDoc() ?? ""
    if (doc === saved) return
    setState("saving", true)
    const ok = await sdk()
      .client.v2.fs.write({ path: props.file.path, content: doc })
      .then(() => true)
      .catch(() => false)
    setState("saving", false)
    if (!ok) {
      showToast({ variant: "error", title: language.t("rightpanel.file.saveFailed") })
      return
    }
    // Re-read the editor: the user may have typed during the await, so mark
    // clean against the actual current doc rather than the captured one.
    saved = doc
    markDirty(controller?.getDoc() ?? doc)
    showToast(language.t("rightpanel.file.saved"))
    void queryClient.invalidateQueries({ queryKey: ["right-panel", "git"] })
    void queryClient.invalidateQueries({ queryKey: ["sidebar", "vcs"] })
  }

  function discard() {
    controller?.setDoc(saved)
    markDirty(saved)
    setState("mode", "view")
  }

  return (
    <div class="flex size-full flex-col">
      <div class="flex h-8 shrink-0 items-center gap-2 border-b border-v2-border-border-muted px-3 text-[11px] text-v2-text-text-faint">
        <span class="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap" dir="rtl">
          {props.file.path}
        </span>
        <Show when={state.type === "text" && !state.loading && !state.error}>
          <Show
            when={state.mode === "edit"}
            fallback={
              <ButtonV2
                variant="neutral"
                class="h-6 px-2 text-[12px]"
                onClick={() => {
                  setState("mode", "edit")
                  controller?.focus()
                }}
              >
                {language.t("rightpanel.file.edit")}
              </ButtonV2>
            }
          >
            <ButtonV2 variant="ghost-muted" class="h-6 px-2 text-[12px]" disabled={state.saving} onClick={discard}>
              {language.t("rightpanel.file.discard")}
            </ButtonV2>
            <button
              type="button"
              disabled={state.saving || !state.dirty}
              onClick={() => void save()}
              class="flex h-6 cursor-default items-center rounded-[6px] px-2.5 text-[12px] [font-weight:600] transition-[background-color,color] duration-[120ms] focus-visible:outline-none enabled:bg-v2-background-bg-accent enabled:text-[#ffffff] enabled:hover:opacity-90 disabled:bg-v2-background-bg-layer-02 disabled:text-v2-text-text-faint"
            >
              {language.t("rightpanel.file.save")}
            </button>
          </Show>
        </Show>
      </div>
      <div class="min-h-0 flex-1 overflow-auto">
        <Show
          when={!state.loading}
          fallback={
            <div class="flex h-full items-center justify-center text-[12px] text-v2-text-text-faint">
              {language.t("common.loading")}
            </div>
          }
        >
          <Show when={!state.error} fallback={
            <div class="flex h-full items-center justify-center px-4 text-center text-[12px] text-v2-text-text-faint">
              {language.t("rightpanel.file.readFailed")}
            </div>
          }>
          <Show
            when={state.type === "text"}
            fallback={
              <div class="flex h-full items-center justify-center text-[12px] text-v2-text-text-faint">
                {language.t("rightpanel.file.binary")}
              </div>
            }
          >
            <FileEditor
              doc={state.initial}
              filename={fileName(props.file.path)}
              editable={state.mode === "edit"}
              onDocChanged={markDirty}
              onRequestSave={() => void save()}
              controller={(value) => {
                controller = value
              }}
              class="size-full"
            />
          </Show>
          </Show>
        </Show>
      </div>
    </div>
  )
}

function PanelBrowser() {
  const language = useLanguage()
  const [state, setState] = createStore({
    input: panel.url,
    history: panel.url ? [panel.url] : ([] as string[]),
    index: panel.url ? 0 : -1,
    generation: 0,
  })
  const current = () => (state.index >= 0 ? state.history[state.index] : undefined)

  function normalize(raw: string) {
    const value = raw.trim()
    if (!value) return
    if (/^https?:\/\//i.test(value)) return value
    if (/^localhost(:\d+)?([/?#]|$)/i.test(value) || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?([/?#]|$)/.test(value))
      return `http://${value}`
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?#]|$)/i.test(value)) return `https://${value}`
    return `https://www.google.com/search?q=${encodeURIComponent(value)}`
  }

  function go(raw: string) {
    const url = normalize(raw)
    if (!url) return
    setState(
      produce((draft) => {
        draft.history = [...draft.history.slice(0, draft.index + 1), url]
        draft.index = draft.history.length - 1
        draft.input = url
      }),
    )
    setPanel("url", url)
    save()
  }

  function step(delta: number) {
    setState(
      produce((draft) => {
        const next = draft.index + delta
        if (next < 0 || next >= draft.history.length) return
        draft.index = next
        draft.input = draft.history[next]
      }),
    )
    const url = current()
    if (url) {
      setPanel("url", url)
      save()
    }
  }

  return (
    <>
      <div class="flex h-9 shrink-0 items-center gap-1 border-b border-v2-border-border-muted px-2">
        <button
          type="button"
          class={HEADER_BUTTON}
          aria-label={language.t("rightpanel.back")}
          disabled={state.index <= 0}
          onClick={() => step(-1)}
        >
          <Icon name="arrow-left" class="size-4" />
        </button>
        <button
          type="button"
          class={HEADER_BUTTON}
          aria-label={language.t("rightpanel.forward")}
          disabled={state.index >= state.history.length - 1}
          onClick={() => step(1)}
        >
          <Icon name="arrow-right" class="size-4" />
        </button>
        <button
          type="button"
          class={HEADER_BUTTON}
          aria-label={language.t("rightpanel.reload")}
          disabled={!current()}
          onClick={() => setState("generation", (value) => value + 1)}
        >
          <ReloadSvg />
        </button>
        <input
          type="text"
          data-slot="right-panel-url"
          placeholder={language.t("rightpanel.url.placeholder")}
          value={state.input}
          onInput={(event) => setState("input", event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return
            event.preventDefault()
            go(event.currentTarget.value)
          }}
          class="h-7 min-w-0 flex-1 rounded-[6px] border border-transparent bg-v2-background-bg-layer-01 px-3 text-[12px] text-v2-text-text-base placeholder:text-v2-text-text-faint focus:border-v2-border-border-focus focus:outline-none"
        />
      </div>
      <div class="min-h-0 flex-1 bg-v2-background-bg-base">
        <Show
          when={current() ? `${state.generation}\0${current()}` : undefined}
          keyed
          fallback={
            <div class="flex size-full items-center justify-center text-[12px] text-v2-text-text-faint">
              {language.t("rightpanel.browser.empty")}
            </div>
          }
        >
          {(key) => (
            <iframe
              title={language.t("rightpanel.browser")}
              src={key.split("\0")[1]}
              class="size-full border-0 bg-white"
              sandbox="allow-scripts allow-forms allow-popups allow-downloads"
            />
          )}
        </Show>
      </div>
    </>
  )
}
