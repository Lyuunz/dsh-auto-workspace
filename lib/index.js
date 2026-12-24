/**
 * dsh-auto-workspace — 自动时间工作区（宿主半区）
 *
 * 目标：每开一个新会话，就给它一个以本地时间（精确到秒）命名的工作区文件夹；
 * 但这个文件夹在「对话真正发生之前」并不存在 —— 用户按下发送键（第一轮开始）时
 * 才把目录留在磁盘上。
 *
 * ── 为什么不能简单地「推迟创建」 ──────────────────────────────────────────
 * 两个 DSH 的硬约束：
 *
 *  1. 会话必须在点「新建会话」时就存在，否则 composer 是 inert 的（没有会话就没有
 *     输入框）。而 `createOrAdopt` 会无条件 `mkdir(cwd)` —— 见
 *     dsh-api-session-controller/lib/index.js:444-448。
 *
 *  2. 会话必须属于一个**已登记**的 Workspace，否则空白会话的 Hero 也不给输入：
 *     ui-conversation 里 `inert = sessionId === undefined || (hero && chipTitle === undefined)`，
 *     而 chipTitle 只在 `sessionWorkspace`（workspaces.items 里认领了该会话的那行）
 *     或 workspace 列表还没 ready 时才拿得到。
 *
 * 而登记工作区时 `attachSession` 会 `realpath` + `stat` 校验目录（entity.js:57-89），
 * 所以「登记」这个动作本身要求目录短暂存在。
 *
 * ── 于是做法是：短暂存在 → 登记 → 立刻收回 ────────────────────────────────
 *   `session/created`（会话还全新，seq === 0）：
 *       mkdir（resume 时补建）→ indexHeader + 登记 Workspace + attachSession → rmdir
 *   用户按下发送（`agent/inbox/inserted`，以及兜底的 `turn/start` / `user/message`）：
 *       mkdir，把目录真正留下来
 *
 * 目录存在的窗口只有「登记那几次 fs 调用」那么长（毫秒级），用户看不到；发送之前
 * 去资源管理器里看，那个文件夹是不存在的。
 *
 * 注意 `indexHeader`：应用重启后注册表重建索引时，目录不存在 → 这条会话被标成
 * invalid 并从 `sessionIds` 里过滤掉。而 `attachSession` 的写入会按 `sessionPaths`
 * 再过滤一次，不先修好索引就会把会话从工作区记录里挤掉。所以登记前先让索引
 * 认下这条 header。`indexHeader` 在 dsh-workspace 里是普通方法，不是 `#private`。
 *
 * 关闭「发送前不建目录」这个行为：环境变量 DSH_AUTO_WORKSPACE_LAZY=0。
 *
 * 零依赖：打包版 Desktop 的模块解析基准是 profile 目录，`@deepseek-ai/*` 在那里
 * 解析不到，所以只用 node 内建模块（与 dsh-memory-plugin 同样的取舍）。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'dsh-auto-workspace'

/** 工作区注册表由 dsh-web-app 挂载；没有它就没法登记工作区，所以是硬依赖。 */
export const inject = ['workspaceRegistry']

const HOME_DIR_NAME = '.dsh'

/** 与 dsh-home-paths 的 resolveDshHome 保持一致：$DSH_HOME（非空白）优先，否则 ~/.dsh。 */
function resolveDshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) return path.resolve(fromEnv.trim())
  return path.join(os.homedir(), HOME_DIR_NAME)
}

/** 自动工作区的根目录：`<DSH home>\workspaces`，客户端按同一条规则算同一个值。 */
const ROOT = path.join(resolveDshHome(), 'workspaces')

/**
 * 兼容根目录。
 *
 * 客户端只能看到「用户主目录」（`$host.home`），它按 `~\.dsh\workspaces` 算 —— 与
 * 上面的 ROOT 一致。但更早的版本在客户端把根目录算成了 `~\workspaces`（漏了 .dsh），
 * 那时创建的会话 cwd 已经落在了那里；把旧位置也认下来，这些会话才能继续被归进
 * 「快速会话」并被正常登记。
 */
const LEGACY_ROOTS = [path.join(os.homedir(), 'workspaces')]

/**
 * 「登记完就把预留目录收回」（= 发送前磁盘上没有这个文件夹）。
 *
 * ⚠️ **默认关闭**，因为 DSH 的工作区成员关系是由**文件系统**决定的：
 *
 *   dsh-workspace/lib/index.js
 *     get sessionIds() { return this.record.sessionIds.filter((id) => this.host.sessionPath(id) === this.record.path) }
 *     // indexHeader 里只有 cwd 是**真实存在的目录**才 sessionPaths.set(id, path)，
 *     // 否则进 invalidSessionPaths，并被 reportFilteredCandidates 报成
 *     // `filtered session ... : cwd '...' is not a directory`
 *
 * 目录一旦被收回，任何一次索引重建（启动时的 replaceHeaderIndex/indexLiveSessions，
 * 或 attachSession → readSessionHeader 触发的全量重建）都会把这条会话判为无效、
 * 从工作区成员里**过滤**掉。记录里还留着它（workspace.json 看着正常），
 * 但 getter 读出来是空的 —— 于是前端 `sessionWorkspace` 为空 → `chipTitle` 为空 →
 * ui-conversation 判定 `inert` → 编辑框变成「选择一个工作区开始」，
 * 点「新会话」也进不去直接对话。
 *
 * 所以「预留目录留下」是「新会话即可直接对话」成立的前提，两者不可兼得。
 * 想要旧行为（发送前不留目录）：DSH_AUTO_WORKSPACE_DROP_RESERVED=1。
 */
const DROP_RESERVED = process.env.DSH_AUTO_WORKSPACE_DROP_RESERVED === '1'

/** Windows 路径比较用的小写化；两种分隔符都归一。 */
function normalize(p) {
  return String(p ?? '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
}

const NORMALIZED_ROOTS = [ROOT, ...LEGACY_ROOTS].map(normalize)

/** 这个路径是不是本插件预留的工作区（根目录的**子目录**，根目录自身不算）。 */
function isAutoPath(p) {
  const n = normalize(p)
  if (n === '') return false
  return NORMALIZED_ROOTS.some((root) => n.startsWith(`${root}\\`))
}

// 诊断日志放在 DSH 数据目录而不是插件目录：桌面 App 的沙箱对自己的安装目录
// 通常是只读的，但对 ~/.dsh 一直可写（workspace.json 就在那里）。
const DIAGNOSTIC_FILE = path.join(ROOT, '.dsh-auto-workspace.log')

/**
 * 落一份纯文本诊断日志到插件自己的目录。
 *
 * 客户端半区没法写文件，而「点新建会话到底有没有走到本插件」这件事宿主侧一眼能看出来：
 * 客户端只有真的调了 session.create，才会有一条 cwd 在自动根目录下的 session/created。
 * 浏览器控制台我读不到，所以写在这里。
 */
function diagnostic(message) {
  try {
    fs.appendFileSync(DIAGNOSTIC_FILE, `${new Date().toISOString()} ${message}\n`, 'utf8')
  } catch {
    // 写不了就算了
  }
}

function note(ctx, level, message) {
  try {
    const logger = ctx?.logger
    if (logger && typeof logger[level] === 'function') logger[level](`[dsh-auto-workspace] ${message}`)
    else if (level === 'error' || level === 'warn') console.warn(`[dsh-auto-workspace] ${message}`)
  } catch {
    // 日志失败不影响主流程
  }
  diagnostic(message)
}

/** 确保目录存在。返回是否可用。 */
function ensureDirectory(ctx, cwd) {
  try {
    fs.mkdirSync(cwd, { recursive: true })
    return true
  } catch (err) {
    note(ctx, 'error', `创建工作区目录失败 (${cwd}): ${err?.message ?? err}`)
    return false
  }
}

/**
 * 目录是不是空的。拿不准（读失败）时保守返回 false —— 宁可当成已在使用，
 * 也不要把一个可能正在用的目录收走。
 */
function directoryIsEmpty(cwd) {
  try {
    return fs.readdirSync(cwd).length === 0
  } catch {
    return false
  }
}

/**
 * 这条会话是不是那个「预留的主人」。
 *
 * 子 agent 的子会话和 fork 出来的子会话都跟父会话共用同一个 cwd。它们同样会触发
 * `session/created`，但它们不是预留的主人：既不该重复登记工作区，更不该让谁去
 * 收回那个目录 —— 父会话可能正在里面干活。
 */
function ownsReservation(session) {
  const header = session?.header
  if (header === undefined) return false
  if (header.origin === 'subagent') return false
  if (header.parentSession !== undefined) return false
  return true
}

/**
 * 还有没有别的活着的会话共用这个 cwd。有就别收回目录。
 * 拿不到会话列表时保守返回 true（宁可不删）。
 */
function cwdSharedByAnother(ctx, cwd, sessionId) {
  let sessions
  try {
    sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
  } catch {
    return true
  }
  if (sessions === undefined || typeof sessions.list !== 'function') return false
  try {
    for (const other of sessions.list()) {
      if (other?.id === sessionId) continue
      if (other?.header?.cwd === cwd) return true
    }
  } catch {
    return true
  }
  return false
}

/**
 * 收回预留目录。`rmdirSync` 只在目录为空时成功，所以已经装了东西的目录不会被误删。
 */
function dropReservedDirectory(ctx, cwd) {
  try {
    fs.rmdirSync(cwd)
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTEMPTY' || err.code === 'EEXIST')) return
    note(ctx, 'warn', `收回预留目录失败 (${cwd}): ${err?.message ?? err}`)
  }
}

/**
 * 真删会话：`sessionPersistence.reserveDeletion(id)` → `reservation.delete()`。
 *
 * DSH 的 UI 只有「归档会话」；官方 ui-workspace 的 README 也明说「没有 Session 删除：
 * 会话可以归档但绝不会被删除」。但 JSONL 持久化后端（dsh-session-persistence-jsonl）
 * 实现了真正的删除：拿到该会话的写锁后，把会话目录改名成 <id>~deleting-<token>
 * （立刻从所有列表/查询里消失），随后删除整个目录。这里直接用它。
 */
async function deleteSessionPermanently(ctx, sessionId) {
  const persistence = typeof ctx.get === 'function' ? ctx.get('sessionPersistence') : undefined
  if (persistence === undefined || typeof persistence.reserveDeletion !== 'function') {
    throw new Error('sessionPersistence.reserveDeletion 不可用')
  }
  const capabilities = typeof persistence.capabilities === 'function' ? persistence.capabilities() : undefined
  if (capabilities !== undefined && capabilities.delete !== true) {
    throw new Error('当前 Session 持久化后端不支持删除 (capabilities.delete=false)')
  }
  let reservation
  try {
    reservation = await persistence.reserveDeletion(sessionId)
  } catch (err) {
    if (err?.name !== 'SessionAlreadyOwnedError' && !/active write handle|already owned/i.test(String(err?.message ?? ''))) throw err
    // 空白会话的 Agent 还活着，SessionData 的写句柄没关 → reserveDeletion 报
    // 「already owned by an active write handle」。先调 SessionData.close() 释放写句柄。
    const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
    const session = typeof sessions?.get === 'function' ? sessions.get(sessionId) : undefined
    const data = session?.data
    if (data === undefined || typeof data.close !== 'function') {
      diagnostic(`delete: 找不到可关闭的写句柄 ${sessionId} keys=${JSON.stringify(Object.keys(session ?? {}))}`)
      throw err
    }
    await data.close()
    diagnostic(`delete: 已关闭空白会话的写句柄 ${sessionId}`)
    reservation = await persistence.reserveDeletion(sessionId)
  }
  try {
    await reservation.delete()
  } catch (err) {
    try { await reservation.release() } catch {}
    throw err
  }
  // 把 live 内存登记也摘掉：否则下次启动自愈按 sessions.list() 还会看到它，
  // ensureDirectory 又会把刚删的目录/工作区建回来。
  detachLiveSession(ctx, sessionId)
  // 让所有客户端立刻把这条会话从「会话列表」里移除（等价于 session/disposed 的转发事件）。
  try { ctx.emit('api-session/removed', sessionId) } catch {}
  diagnostic(`delete: 已永久删除会话 ${sessionId}`)
}

/**
 * 从 live 的 SessionStore / AgentRegistry 里摘掉这条会话的登记（TS private，编译后是普通方法）。
 * 摘 Session 会触发 session/disposed → api-session/removed；摘 Agent 会触发 agent/disposed。
 */
function detachLiveSession(ctx, sessionId) {
  try {
    const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
    const store = sessions?.store
    const entry = store !== undefined && typeof store.get === 'function' ? store.get(sessionId) : undefined
    if (entry !== undefined && typeof sessions.detachEntered === 'function') sessions.detachEntered(entry)
  } catch {}
  try {
    const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
    const store = agents?.store
    const entry = store !== undefined && typeof store.get === 'function' ? store.get(sessionId) : undefined
    if (entry !== undefined && typeof agents.detachEntered === 'function') agents.detachEntered(entry)
  } catch {}
}

/**
 * 把 cwd 登记成工作区，并把会话挂进去。
 * 无状态：可以在任何时刻重复调用。
 * @param ctx - 宿主 context。
 * @param sessionLike - 至少有 `{ id, header: { cwd } }`；`session` 与 `agent.session` 都满足。
 */
async function bindReservation(ctx, sessionLike) {
  const registry = ctx.workspaceRegistry
  if (registry === undefined) {
    diagnostic('bind: 跳过 —— ctx.workspaceRegistry 不可用')
    return
  }
  const cwd = sessionLike?.header?.cwd
  const sessionId = sessionLike?.id
  if (typeof cwd !== 'string' || cwd === '' || typeof sessionId !== 'string') {
    diagnostic(`bind: 跳过 —— 参数不完整 cwd=${cwd ?? '-'} id=${sessionId ?? '-'}`)
    return
  }
  try {
    // DSH 0.3.0 起不能手动调 indexHeader：它变成 private indexHeader(header, cwd)，
    // 只传 header 会抛「Cannot read properties of undefined (reading 'status')」。
    // 0.3.0 的 attachSession 自己 readSessionHeader（从 live sessions 读 header）
    // 并 rememberSessionPath —— 成员关系由它保证，不需要预先修索引。

    let workspace = await registry.resolveByPath(cwd)
    if (workspace === undefined) {
      diagnostic(`bind: 新建工作区 path=${cwd} title=${path.basename(cwd)}`)
      workspace = await registry.create(cwd, path.basename(cwd))
    }
    if (workspace !== undefined && !workspace.sessionIds.includes(sessionId)) {
      // 0.3.0：上一轮启动时索引里是 invalid 的会话虽然还留在记录里，但 sessionIds
      // getter 会按 sessionPaths 把它过滤掉 —— 看起来「没挂上」。而 attachSession
      // 对已记账的 id 会跳过校验、也不 rememberSessionPath（修不好索引）。
      // 先 detach 把它从记录里摘掉，再 attach 走完整校验 → rememberSessionPath → 挂回。
      if (typeof workspace.detachSession === "function") await workspace.detachSession(sessionId)
      await workspace.attachSession(sessionId)
      diagnostic(`bind: 已挂到工作区 ${path.basename(cwd)} (session ${sessionId})`)
    }
    return workspace
  } catch (err) {
    // 登记失败不该让这一轮对话挂掉：目录已经建好，工具能正常工作。
    diagnostic(`bind: 失败 ${cwd} / ${sessionId} -> ${err?.message ?? err}`)
    note(ctx, 'warn', `登记工作区失败 (${cwd} / ${sessionId}): ${err?.message ?? err}`)
    return undefined
  }
}

export function apply(ctx) {
  note(ctx, 'info', `已启用；自动工作区根目录 ${ROOT}${DROP_RESERVED ? '（发送前不建目录 —— 注意重启后可能要求重选工作区）' : '（预留目录保留，保证新会话即可直接对话）'}`)

  // 插件加载时把根目录准备好（只建根目录，不建任何子目录）
  if (!ensureDirectory(ctx, ROOT)) return

  // 客户端「切走且无草稿」时调用：真正删除刚建的空白快速会话（不是归档）。
  // 只有 owner 的已认证请求能到；sessionId 还必须是自动工作区根目录下的会话。
  try {
    const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
    if (webServer !== undefined && typeof webServer.register === 'function') {
      ctx.effect(() => webServer.register({
        kind: 'exact',
        auth: 'required',
        path: '/api/dsh-auto-workspace/delete-session',
        handler: async (req, res, peer) => {
          let targetId = '-'
          const reply = (status, body) => {
            res.statusCode = status
            res.setHeader('content-type', 'application/json; charset=utf-8')
            res.end(JSON.stringify(body))
          }
          try {
            if (peer?.principal?.kind !== 'owner') return reply(403, { ok: false, error: 'forbidden' })
            if (req.method !== 'POST') { res.setHeader('allow', 'POST'); return reply(405, { ok: false, error: 'method not allowed' }) }
            const chunks = []
            for await (const chunk of req) chunks.push(chunk)
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            const sessionId = parsed?.sessionId
            if (typeof sessionId === 'string') targetId = sessionId
            if (typeof sessionId !== 'string' || sessionId === '') return reply(400, { ok: false, error: 'sessionId required' })
            const session = (typeof ctx.get === 'function' ? ctx.get('sessions') : undefined)?.get?.(sessionId)
            const cwd = session?.header?.cwd
            if (cwd === undefined || !isAutoPath(cwd)) return reply(403, { ok: false, error: 'not an auto-workspace session' })
            await deleteSessionPermanently(ctx, sessionId)
            return reply(200, { ok: true })
          } catch (err) {
            diagnostic(`delete: 失败 ${targetId} -> ${err?.message ?? err}`)
            return reply(500, { ok: false, error: String(err?.message ?? err) })
          }
        },
      }), 'dsh-auto-workspace: 删除空白快速会话路由')
    }
  } catch (err) {
    note(ctx, 'warn', `注册 delete-session 路由失败: ${err?.message ?? err}`)
  }

  // ── 预留：会话刚建立（或重启后被 resume）。目录短暂存在一下，登记完立刻收回 ──
  ctx.on('session/created', (session) => {
    try {
      const cwd = session?.header?.cwd
      // 每一条会话创建都留一行，浏览器控制台读不到，只能落盘。
      diagnostic(
        `session/created id=${session?.id} seq=${session?.seq} auto=${isAutoPath(cwd)} owner=${ownsReservation(session)} cwd=${cwd ?? '-'}`,
      )
      // 子 agent / fork 的子会话共用父会话的 cwd，它们不是预留的主人。
      if (!ownsReservation(session)) return
      if (!isAutoPath(cwd)) return
      /**
       * 「这条预留用过了吗」不能用 seq 判断 —— 踩过坑：
       * DSH 给每个新会话都写会话日志（在 ~/.dsh/sessions，不是工作区目录），
       * 所以重启后 resume 的预留会话 seq 已经不是 0，会被误判成「已用过」，
       * 从此不再登记，Hero 就永远要求选工作区。
       * 真正可靠的判据是**工作区目录本身是不是空的**：
       * 没干过活 = 空；只要里面落下过任何文件，就绝不再动它。
       */
      if (!ensureDirectory(ctx, cwd)) return
      if (!directoryIsEmpty(cwd)) {
        diagnostic(`bind: 跳过 —— 目录非空，视为已在使用 (${cwd})`)
        return
      }
      void bindReservation(ctx, session)
        .then((workspace) => {
          // 把**前端会看到的成员关系**写进日志：DSH 的 sessionIds 是 getter，
          // 会按「该会话的 cwd 是否为真实目录」实时过滤。这里读到的就是过滤后的值，
          // 出问题时一眼能分辨是「没登记上」还是「被索引过滤掉了」。
          if (workspace !== undefined) {
            const members = workspace.sessionIds ?? []
            diagnostic(
              `bind: 工作区 ${path.basename(cwd)} 成员=${members.length} 含本会话=${members.includes(session.id)}`,
            )
          }
        })
        .finally(() => {
          if (!DROP_RESERVED) return
          // 登记期间用户可能已经按了发送 —— 那时目录必须留下。
          if (session.seq !== 0 && !directoryIsEmpty(cwd)) {
            diagnostic(`bind: 不收回 —— 会话已开始 (seq=${session.seq})`)
            return
          }
          // 有别的会话共用这个 cwd（fork 出来的兄弟会话）时也不能收回。
          if (cwdSharedByAnother(ctx, cwd, session.id)) return
          dropReservedDirectory(ctx, cwd)
        })
    } catch (err) {
      // 同步抛出会否决并回滚这次会话创建，所以这里必须全部吞掉。
      note(ctx, 'warn', `session/created 处理失败: ${err?.message ?? err}`)
    }
  })

  /**
   * 兑现：让目录真正留下来，并确认工作区已经登记。
   * 目录对任何共用它的会话都要存在，所以 `ensureDirectory` 不区分主人。
   */
  const materialize = (sessionLike) => {
    const cwd = sessionLike?.header?.cwd
    if (!isAutoPath(cwd)) return
    if (!ensureDirectory(ctx, cwd)) return
    if (!ownsReservation(sessionLike)) return
    void bindReservation(ctx, sessionLike)
  }

  // 主触发点：用户按下发送、消息进收件箱。必须早于任何 `turn/start` 监听者 ——
  // dsh-workspace-changes 会在 turn/start 上 realpath(cwd)，目录不在就 ENOENT。
  ctx.on('agent/inbox/inserted', (payload) => {
    try {
      materialize(payload?.agent?.session)
    } catch (err) {
      note(ctx, 'warn', `agent/inbox/inserted 处理失败: ${err?.message ?? err}`)
    }
  })

  // 兜底：主触发点没覆盖到的路径，幂等。
  ctx.on('session/event', (session, event) => {
    try {
      if (event?.type !== 'turn/start' && event?.type !== 'user/message') return
      materialize(session)
    } catch (err) {
      note(ctx, 'warn', `session/event 处理失败: ${err?.message ?? err}`)
    }
  })

  /**
   * 启动后一次性自愈（不是轮询：整条生命周期只跑一次）。
   *
   * 背景（踩过）：DSH 的 WorkspaceRegistry.mutate 落盘时，会把 sessionIds 再按
   * 「该会话的 cwd 当时是否为真实目录」过滤一遍。启动瞬间索引还没修好时发生的
   * 任何一次写入，都会把预留会话从**磁盘记录**里抹掉 —— 内存里可能还在，所以
   * 当次看着正常，下一次重启才暴露：Hero 的 composer 变成「请先选择工作区」。
   *
   * 所以启动稳定后补一次：把记录里丢了成员的自动会话重新挂回去（幂等，
   * 已经挂好的不产生写入）。
   */
  ctx.effect(() => {
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const sessions = ctx.get('sessions')
          if (sessions === undefined || typeof sessions.list !== 'function') return
          const persistence = typeof ctx.get === 'function' ? ctx.get('sessionPersistence') : undefined
          for (const session of sessions.list()) {
            const cwd = session?.header?.cwd
            if (!isAutoPath(cwd)) continue
            if (!ownsReservation(session)) continue
            if (persistence !== undefined && typeof persistence.stat === 'function') {
              let stored
              try { stored = await persistence.stat(session.id) } catch { stored = true }
              if (stored === undefined) {
                detachLiveSession(ctx, session.id)
                diagnostic(`自愈: 跳过并摘除已不存在的会话 ${session.id}`)
                continue
              }
            }
            const workspace = await bindReservation(ctx, session)
            if (workspace === undefined) continue
            const members = workspace.sessionIds ?? []
            diagnostic(
              `自愈: 工作区 ${path.basename(cwd)} 成员=${members.length} 含本会话=${members.includes(session.id)}`,
            )
          }
        } catch (err) {
          note(ctx, 'warn', `启动自愈失败: ${err?.message ?? err}`)
        }
      })()
    }, 3000)
    return () => clearTimeout(timer)
  }, 'dsh-auto-workspace: 启动后一次性补回工作区成员')
}
