import { createMemo, type Accessor } from "solid-js"
import { useGlobal } from "@/context/global"
import { useNotification } from "@/context/notification"
import { usePermission } from "@/context/permission"
import { sessionPermissionRequest, sessionQuestionRequest } from "@/pages/session/composer/session-request-tree"
import { ServerConnection } from "@/context/server"
import type { ServerSync } from "@/context/server-sync"

export function sessionAttention(
  serverSync: Pick<ServerSync, "child" | "session">,
  permission: Pick<ReturnType<typeof usePermission>, "autoResponds">,
  directory: string,
  sessionId: string,
): "question" | "permission" | undefined {
  const [store] = serverSync.child(directory, { bootstrap: false })
  if (sessionQuestionRequest(store.session, serverSync.session.data.question, sessionId)) return "question"
  const pending = sessionPermissionRequest(store.session, serverSync.session.data.permission, sessionId, (item) => {
    return !permission.autoResponds(item, directory)
  })
  if (pending) return "permission"
}

export function useSessionTabAvatarState(
  server: Accessor<ServerConnection.Key>,
  directory: Accessor<string>,
  sessionId: Accessor<string>,
) {
  const global = useGlobal()
  const notification = useNotification()
  const permission = usePermission()
  const connection = createMemo(() => global.servers.list().find((item) => ServerConnection.key(item) === server()))
  const sync = createMemo(() => {
    const conn = connection()
    if (conn) return global.ensureServerCtx(conn).sync
  })
  const needsAttention = createMemo(() => {
    const serverSync = sync()
    if (!serverSync) return false
    return !!sessionAttention(serverSync, permission, directory(), sessionId())
  })
  const unread = createMemo(
    () => needsAttention() || notification.ensureServerState(server()).session.unseenCount(sessionId()) > 0,
  )
  const loading = createMemo(() => {
    const serverSync = sync()
    if (!serverSync) return false
    if (needsAttention()) return false
    return serverSync.session.data.session_working(sessionId())
  })
  return { unread, loading, attention: needsAttention }
}
