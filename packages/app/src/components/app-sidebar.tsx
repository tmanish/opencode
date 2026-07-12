import type { Session } from "@opencode-ai/sdk/v2/client"
import { createEffect, createMemo, For, onMount, Show, startTransition } from "solid-js"
import { createStore } from "solid-js/store"
import { useNavigate } from "@solidjs/router"
import { useQuery } from "@tanstack/solid-query"
import { FileIcon } from "@opencode-ai/ui/file-icon"
import { Icon } from "@opencode-ai/ui/icon"
import { ProjectAvatar } from "@opencode-ai/ui/v2/project-avatar-v2"
import { Icon as IconV2 } from "@opencode-ai/ui/v2/icon"
import { MenuV2 } from "@opencode-ai/ui/v2/menu-v2"
import { ScrollView } from "@opencode-ai/ui/scroll-view"
import { getProjectAvatarVariant, useLayout, type LocalProject } from "@/context/layout"
import { useCommand } from "@/context/command"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import { useServerSDK } from "@/context/server-sdk"
import { useServerSync } from "@/context/server-sync"
import { useTabs } from "@/context/tabs"
import { openFileInRightPanel, openGitInRightPanel, type GitFileStatus } from "@/components/app-right-panel"
import { setWorkbenchProject, workbench } from "@/components/workbench"
import { useSettingsCommand } from "@/components/settings-dialog"
import { usePermission } from "@/context/permission"
import { displayName, getProjectAvatarSource, sortedRootSessions } from "@/pages/layout/helpers"
import { sessionAttention } from "@/pages/layout/project-avatar-state"
import { sessionTitle } from "@/utils/session-title"
import { getCompactRelativeTime } from "@/utils/time"
import { Persist, persisted } from "@/utils/persist"

const ROW =
  "flex h-7 w-full min-w-0 shrink-0 cursor-default items-center gap-2 rounded-[6px] px-2 text-left text-[13px] leading-4 [font-weight:440] text-v2-text-text-muted transition-[background-color,color] duration-[120ms] hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base focus-visible:bg-v2-overlay-simple-overlay-hover focus-visible:outline-none"
const ROW_LABEL = "min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap"
const ROW_TIME = "shrink-0 text-[11px] leading-4 text-v2-text-text-faint tabular-nums"
const SECTION_LABEL = "px-2 pt-4 pb-1 text-[11px] leading-4 [font-weight:530] text-v2-text-text-faint"

type FileEntry = {
  name?: string
  path: string
  type: "file" | "directory"
  ignored?: boolean
  mtime?: number | string
}

export function AppSidebar() {
  const language = useLanguage()
  const layout = useLayout()
  const global = useGlobal()
  const server = useServer()
  const serverSDK = useServerSDK()
  const sync = useServerSync()
  const tabs = useTabs()
  const command = useCommand()
  const permission = usePermission()
  const openSettings = useSettingsCommand()
  const navigate = useNavigate()

  const [state, setState] = persisted(
    Persist.global("sidebar.v1"),
    createStore({
      tab: "explorer" as "explorer" | "project",
      expanded: {} as Record<string, boolean>,
    }),
  )

  const projects = createMemo(() => layout.projects.list())
  const serverCtx = () => {
    const conn = server.current
    if (!conn) return
    return global.ensureServerCtx(conn)
  }
  const activeProject = createMemo(() => {
    return (
      projects().find((project) => project.worktree === workbench.project) ??
      projects().find((project) => project.worktree === layout.home.selection().directory) ??
      projects().find((project) => project.worktree === serverCtx()?.projects.last()) ??
      projects()[0]
    )
  })

  const sessionsFor = (project: LocalProject) =>
    sortedRootSessions(sync().child(project.worktree, { bootstrap: false })[0], Date.now()).slice(0, 8)

  const projectExpanded = (project: LocalProject) =>
    state.expanded[project.worktree] ?? project.worktree === activeProject()?.worktree

  function toggleProject(project: LocalProject) {
    const next = !projectExpanded(project)
    setState("expanded", project.worktree, next)
    if (next) void sync().project.loadSessions(project.worktree, { limit: 16 })
  }

  function openSession(project: LocalProject, session: Session) {
    const ctx = serverCtx()
    if (!ctx) return
    ctx.projects.open(project.worktree)
    ctx.projects.touch(project.worktree)
    setWorkbenchProject("")
    void startTransition(() => {
      const tab = tabs.addSessionTab({ server: server.key, sessionId: session.id })
      tabs.select(tab)
    })
  }

  function openDraft(project: LocalProject) {
    const existing = tabs.store.find(
      (tab) => tab.type === "draft" && tab.server === server.key && tab.directory === project.worktree,
    )
    if (existing) {
      tabs.select(existing)
      return
    }
    tabs.newDraft({ server: server.key, directory: project.worktree }, "")
  }

  function newChat() {
    const project = activeProject()
    if (!project) {
      navigate("/new-session")
      return
    }
    openDraft(project)
  }

  function openAgent(project: LocalProject) {
    const session = sessionsFor(project)[0]
    if (!session) {
      openDraft(project)
      return
    }
    openSession(project, session)
  }

  const workingOn = (project: LocalProject) => {
    const session = sessionsFor(project)[0]
    if (!session) return false
    return sync().session.data.session_working(session.id)
  }

  // Resolve the dir-scoped client in component scope; calling ensureDirSdkContext
  // inside the queryFn would leak a refcount on every poll (its onCleanup is a
  // no-op without an owner).
  const gitClient = createMemo(() => {
    const project = activeProject()
    if (!project) return
    return serverSDK().ensureDirSdkContext(project.worktree).client
  })
  const gitQuery = useQuery(() => ({
    queryKey: ["sidebar", "vcs", server.key, activeProject()?.worktree ?? ""] as const,
    enabled: state.tab === "project" && activeProject()?.vcs === "git",
    refetchInterval: 10_000,
    queryFn: async () => {
      const client = gitClient()
      if (!client) return { branch: undefined as string | undefined, files: [] as GitFileStatus[] }
      const [info, status] = await Promise.all([client.vcs.get(), client.vcs.status()])
      return {
        branch: info.data?.branch,
        files: [...((status.data ?? []) as GitFileStatus[])],
      }
    },
  }))

  // The active project auto-expands in the tree, so keep its sessions loaded as it changes.
  createEffect(() => {
    const project = activeProject()
    if (project) void sync().project.loadSessions(project.worktree, { limit: 16 })
  })

  return (
    <aside
      data-component="app-sidebar"
      class="hidden md:flex w-60 shrink-0 min-h-0 flex-col border-r border-v2-border-border-muted bg-v2-background-bg-deep"
    >
      <div class="flex w-full shrink-0 items-center gap-1 px-2 pt-2">
        <For each={["explorer", "project"] as const}>
          {(tab) => (
            <button
              type="button"
              class="h-7 flex-1 rounded-[6px] text-center text-[12px] leading-4 [font-weight:530] transition-[background-color,color] duration-[120ms] focus-visible:outline-none"
              classList={{
                "bg-v2-background-bg-layer-03 text-v2-text-text-base": state.tab === tab,
                "text-v2-text-text-faint hover:text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover":
                  state.tab !== tab,
              }}
              onClick={() => setState("tab", tab)}
            >
              {language.t(tab === "explorer" ? "sidebar.tab.explorer" : "sidebar.tab.project")}
            </button>
          )}
        </For>
      </div>

      <Show when={state.tab === "explorer"}>
        <ScrollView class="min-h-0 flex-1">
          <div class="flex flex-col gap-px px-2 pt-3">
            <button type="button" class={ROW} data-action="sidebar-new-chat" onClick={newChat}>
              <IconV2 name="edit" class="size-4 shrink-0" />
              <span class={ROW_LABEL}>{language.t("sidebar.newChat")}</span>
            </button>
            <button type="button" class={ROW} data-action="sidebar-search" onClick={() => command.show()}>
              <IconV2 name="magnifying-glass" class="size-4 shrink-0" />
              <span class={ROW_LABEL}>{language.t("sidebar.search")}</span>
            </button>
          </div>
          <div class={SECTION_LABEL}>{language.t("sidebar.projects")}</div>
          <div class="flex flex-col gap-px px-2 pb-4">
            <For each={projects()}>
              {(project) => (
                <>
                  <button
                    type="button"
                    class={ROW}
                    data-component="sidebar-project-row"
                    onClick={() => toggleProject(project)}
                  >
                    <span
                      class="flex size-3 shrink-0 items-center justify-center text-v2-icon-icon-muted transition-transform duration-[120ms]"
                      classList={{ "-rotate-90": !projectExpanded(project) }}
                    >
                      <IconV2 name="chevron-down" class="size-3" />
                    </span>
                    <ProjectAvatar
                      fallback={displayName(project)}
                      src={getProjectAvatarSource(project.id, project.icon)}
                      variant={getProjectAvatarVariant(project.icon?.color)}
                    />
                    <span class={`${ROW_LABEL} text-v2-text-text-base [font-weight:530]`}>{displayName(project)}</span>
                  </button>
                  <Show when={projectExpanded(project)}>
                    <Show
                      when={sessionsFor(project).length > 0}
                      fallback={
                        <div class="py-1 pl-9 pr-2 text-[12px] leading-4 text-v2-text-text-faint">
                          {language.t("sidebar.sessions.empty")}
                        </div>
                      }
                    >
                      <For each={sessionsFor(project)}>
                        {(session) => (
                          <button
                            type="button"
                            class={`${ROW} pl-9`}
                            data-component="sidebar-session-row"
                            onClick={() => openSession(project, session)}
                          >
                            <span class={ROW_LABEL}>{sessionTitle(session.title) || session.id}</span>
                            <Show when={sessionAttention(sync(), permission, session.directory, session.id)}>
                              <span
                                aria-hidden="true"
                                class="size-1.5 shrink-0 animate-pulse rounded-full bg-v2-state-fg-warning"
                              />
                            </Show>
                            <span class={ROW_TIME}>
                              {getCompactRelativeTime(session.time.updated ?? session.time.created, language.t)}
                            </span>
                          </button>
                        )}
                      </For>
                    </Show>
                  </Show>
                </>
              )}
            </For>
          </div>
        </ScrollView>
      </Show>

      <Show when={state.tab === "project"}>
        {/* Keyed on the stable worktree string, not the project object, so `project.updated`
            identity churn doesn't remount and reset the file tree's expansion state. */}
        <Show
          when={activeProject()?.worktree}
          keyed
          fallback={
            <div class="flex-1 px-4 pt-4 text-[12px] text-v2-text-text-faint">{language.t("sidebar.project.empty")}</div>
          }
        >
          {(worktree) => {
            const project = createMemo(() => activeProject() ?? ({ worktree, expanded: true } as LocalProject))
            return (
            <>
              <div class="flex shrink-0 items-center gap-1 px-2 pt-3 pb-1">
                <MenuV2 gutter={6} modal={false} placement="bottom-start">
                  <MenuV2.Trigger data-action="sidebar-project-switcher" class={`${ROW} h-8`}>
                    <ProjectAvatar
                      fallback={displayName(project())}
                      src={getProjectAvatarSource(project().id, project().icon)}
                      variant={getProjectAvatarVariant(project().icon?.color)}
                    />
                    <span class={`${ROW_LABEL} text-[13px] [font-weight:530] text-v2-text-text-base`}>
                      {displayName(project())}
                    </span>
                    <IconV2 name="chevron-down" class="size-3 shrink-0 text-v2-icon-icon-muted" />
                  </MenuV2.Trigger>
                  <MenuV2.Portal>
                    <MenuV2.Content>
                      <For each={projects()}>
                        {(item) => (
                          <MenuV2.Item
                            onSelect={() => {
                              setWorkbenchProject(item.worktree)
                              void sync().project.loadSessions(item.worktree, { limit: 16 })
                            }}
                          >
                            <span class="flex min-w-0 items-center gap-2">
                              <ProjectAvatar
                                fallback={displayName(item)}
                                src={getProjectAvatarSource(item.id, item.icon)}
                                variant={getProjectAvatarVariant(item.icon?.color)}
                              />
                              <span class="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">
                                {displayName(item)}
                              </span>
                              <Show when={item.worktree === worktree}>
                                <Icon name="check-small" class="size-4 shrink-0 text-v2-icon-icon-accent" />
                              </Show>
                            </span>
                          </MenuV2.Item>
                        )}
                      </For>
                    </MenuV2.Content>
                  </MenuV2.Portal>
                </MenuV2>
              </div>
              <ScrollView class="min-h-0 flex-1">
                <div class="flex flex-col gap-px px-2 pb-4">
                  <button type="button" class={ROW} data-action="sidebar-agent" onClick={() => openAgent(project())}>
                    <Icon name="speech-bubble" class="size-4 shrink-0" />
                    <span class={`${ROW_LABEL} [font-weight:530] text-v2-text-text-base`}>
                      {language.t("sidebar.agent")}
                    </span>
                    <Show when={workingOn(project())}>
                      <span
                        aria-hidden="true"
                        data-slot="agent-working-dot"
                        class="size-1.5 shrink-0 animate-pulse rounded-full bg-v2-background-bg-accent"
                      />
                    </Show>
                    <Show when={sessionsFor(project())[0]}>
                      {(session) => (
                        <span class={ROW_TIME}>
                          {getCompactRelativeTime(session().time.updated ?? session().time.created, language.t)}
                        </span>
                      )}
                    </Show>
                  </button>
                  <SidebarFileTree
                    project={project()}
                    onOpenFile={(path) => openFileInRightPanel(worktree, path)}
                    formatTime={(ms) => getCompactRelativeTime(ms, language.t)}
                  />
                </div>
              </ScrollView>
              <div class="flex shrink-0 items-center border-t border-v2-border-border-muted px-2 py-1.5">
                <button type="button" data-action="sidebar-git" class={ROW} onClick={() => openGitInRightPanel()}>
                  <IconV2 name="branch" class="size-4 shrink-0" />
                  <span class="shrink-0">{language.t("sidebar.git")}</span>
                  <Show
                    when={project().vcs === "git"}
                    fallback={
                      <span class="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-v2-text-text-faint">
                        {language.t("sidebar.git.none")}
                      </span>
                    }
                  >
                    <span class="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-v2-text-text-faint">
                      {gitQuery.data?.branch ?? ""}
                    </span>
                    <Show
                      when={(gitQuery.data?.files.length ?? 0) > 0}
                      fallback={<span class="shrink-0 text-v2-text-text-faint">✓</span>}
                    >
                      <span class="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-v2-background-bg-accent px-1 text-[10px] leading-none text-white tabular-nums">
                        {gitQuery.data?.files.length}
                      </span>
                    </Show>
                  </Show>
                </button>
              </div>
            </>
            )
          }}
        </Show>
      </Show>

      <div class="flex shrink-0 items-center gap-px border-t border-v2-border-border-muted px-2 py-1.5">
        <button type="button" class={ROW} data-action="sidebar-settings" onClick={() => openSettings()}>
          <IconV2 name="settings-gear" class="size-4 shrink-0" />
          <span class={ROW_LABEL}>{language.t("sidebar.settings")}</span>
        </button>
      </div>
    </aside>
  )
}


function SidebarFileTree(props: {
  project: LocalProject
  onOpenFile: (path: string) => void
  formatTime: (ms: number) => string
}) {
  const serverSDK = useServerSDK()
  const [store, setStore] = createStore({
    entries: {} as Record<string, FileEntry[] | undefined>,
    expanded: {} as Record<string, boolean>,
  })

  // Keyed to the project worktree: the parent recreates this component per project.
  const client = serverSDK().ensureDirSdkContext(props.project.worktree).client

  function load(dir: string) {
    if (store.entries[dir]) return
    client.file
      .list({ path: dir || "." })
      .then((result: { data?: readonly FileEntry[] }) =>
        setStore(
          "entries",
          dir,
          (result.data ?? []).filter((entry) => !entry.ignored),
        ),
      )
      .catch(() => setStore("entries", dir, []))
  }

  function toggle(dir: string) {
    const next = !store.expanded[dir]
    setStore("expanded", dir, next)
    if (next) load(dir)
  }

  onMount(() => load(""))

  const name = (entry: FileEntry) => entry.name ?? entry.path.replace(/[/\\]$/, "").split(/[/\\]/).pop() ?? entry.path

  const rows = (dir: string, depth: number) => (
    <For each={store.entries[dir]}>
      {(entry) => (
        <Show
          when={entry.type === "directory"}
          fallback={
            <button
              type="button"
              class={ROW}
              style={{ "padding-left": `${8 + depth * 14}px` }}
              data-component="sidebar-file-row"
              onDblClick={() => props.onOpenFile(entry.path)}
            >
              <FileIcon node={{ path: entry.path, type: "file" }} class="size-4 shrink-0 grayscale opacity-80" />
              <span class={ROW_LABEL}>{name(entry)}</span>
              <Show when={typeof entry.mtime === "number"}>
                <span class={ROW_TIME}>{props.formatTime(entry.mtime as number)}</span>
              </Show>
            </button>
          }
        >
          <button
            type="button"
            class={ROW}
            style={{ "padding-left": `${8 + depth * 14}px` }}
            data-component="sidebar-dir-row"
            onClick={() => toggle(entry.path)}
          >
            <span
              class="flex size-3 shrink-0 items-center justify-center text-v2-icon-icon-muted transition-transform duration-[120ms]"
              classList={{ "-rotate-90": !store.expanded[entry.path] }}
            >
              <IconV2 name="chevron-down" class="size-3" />
            </span>
            <IconV2 name="folder" class="size-4 shrink-0" />
            <span class={ROW_LABEL}>{name(entry)}</span>
          </button>
          <Show when={store.expanded[entry.path]}>{rows(entry.path, depth + 1)}</Show>
        </Show>
      )}
    </For>
  )

  return <div class="flex flex-col gap-px">{rows("", 0)}</div>
}
