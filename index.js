/**
 * session-rewind host entry: rewind a live session to just before a chosen
 * user input so the edited text can be sent again in place.
 *
 * Channel: a POST route on the harness web server. The client plugin calls it
 * with the session id, the durable user message id of the message being
 * edited, and the edited text; the host performs the session mutation itself,
 * then the client sends the edited prompt through the ordinary Session prompt
 * API. Everything after the previous state is discarded: the chosen user
 * message and every node after it are replaced by one rewind marker whose
 * `surfaceOp: { op: 'replace' }` keeps the model-visible surface in the same
 * session (no fork, no new session).
 *
 * The mutation mirrors the compaction body's replacement
 * (`session.append('user/message', ..., { surfaceOp: { op: 'replace', ... } })`).
 */

import { randomUUID } from 'node:crypto'

const REWIND_MARKER = '（会话已回退到这条用户输入之前；用户修改了输入并重新发送）'
const REWIND_SOURCE = Object.freeze({ kind: 'session-rewind' })
const ROUTE_PATH = '/plugins/session-rewind/edit-resend'
/** Routes registered by earlier iterations of this bundle in this process. */
const LEGACY_ROUTE_PATHS = ['/plugins/session-rewind/reset', '/plugins/session-rewind/resend']

/** Write a JSON response with an explicit content type and length. */
function json(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

/** Whether a bare hostname is a loopback name (IPv4 127.0.0.0/8, ::1, localhost variants). */
function isLocalHostname(hostname) {
  const stripped = hostname.endsWith('.') && !hostname.endsWith('..')
    ? hostname.slice(0, -1)
    : hostname
  return stripped === 'localhost' || stripped === '::1' || isIpv4Loopback(stripped)
}

/** Whether a string is an IPv4 loopback address (any 127.x.y.z). */
function isIpv4Loopback(value) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(value)
  if (match === null) return false
  const octets = match.slice(1, 5).map((part) => Number(part))
  if (octets.some((octet) => octet > 255)) return false
  if (match.slice(1, 5).some((part) => part.length > 1 && part.startsWith('0'))) return false
  return octets[0] === 127
}

/** Strip an optional `:port` from a Host header value, IPv6-bracket aware. */
function hostnameOfHost(host) {
  let value = host
  if (value.startsWith('[')) {
    const close = value.indexOf(']')
    if (close !== -1) return value.slice(0, close + 1)
    return value
  }
  const colon = value.indexOf(':')
  return colon === -1 ? value : value.slice(0, colon)
}

/**
 * Loopback admission for the resend route. The client plugin calls this route
 * from the harness's own renderer, whose fetch sends no Origin; an explicit
 * Origin is only admitted when it names a loopback authority. A missing or
 * non-loopback Host is refused. This mirrors the harness's own trust layer
 * (the web server binds a loopback address, so a genuine request always lands
 * on one) without copying workbuddy's full trusted-hosts machinery.
 */
function requireLoopback(req, res) {
  const host = req.headers.host
  const origin = req.headers.origin
  if (!host || host.trim() === '' || !isLocalHostname(hostnameOfHost(host))) {
    json(res, 403, { error: 'host-not-trusted' })
    return false
  }
  if (origin !== undefined && origin.trim() !== '') {
    let parsed
    try {
      parsed = new URL(origin)
    } catch {
      parsed = undefined
    }
    const ok = parsed !== undefined
      && (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && isLocalHostname(parsed.hostname)
    if (!ok) {
      json(res, 403, { error: 'origin-not-trusted' })
      return false
    }
  }
  return true
}

/**
 * Rewind the session to the step before the chosen user input: locate the
 * surface node whose message carries `messageId`, then replace that node and
 * every node after it with a single rewind marker. Returns
 * `{ ok, targetSeq, count }`, where `count` is the number of surface nodes
 * discarded (the chosen input included).
 */
function runRewind(agent, messageId) {
  const session = agent.session
  const nodes = session.surface.nodes
  if (nodes.length === 0) {
    const error = new Error('session has no surface nodes')
    error.code = 'empty'
    throw error
  }
  // Find the chosen user input by scanning the current surface for the message id.
  let targetIndex = -1
  for (let i = 0; i < nodes.length; i++) {
    const event = session.eventAt(nodes[i])
    if (event === undefined) continue
    const message = session.deriveEventMessage(event)
    if (message !== null && message.id === messageId) {
      targetIndex = i
      break
    }
  }
  if (targetIndex === -1) {
    const error = new Error('message is outside the current conversation surface')
    error.code = 'message-not-found'
    throw error
  }
  const targetSeq = nodes[targetIndex]
  const targetEvent = session.eventAt(targetSeq)
  if (targetEvent === undefined || targetEvent.type !== 'user/message'
    || targetEvent.data?.source?.kind !== 'user') {
    const error = new Error('only a user-authored message can be edited and resent')
    error.code = 'not-user-message'
    throw error
  }
  const tail = nodes[nodes.length - 1]
  const shadowedSeqs = nodes.slice(targetIndex)
  // A rewind marker in the shape `createUserMessage` produces, built with the
  // host-less `node:crypto` UUID so this bundle needs no package dependency:
  // `dsh-session`'s message validation only requires a nonempty string id, the
  // `user` role, a `source.kind`, and an array `content`.
  const marker = {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: REWIND_MARKER }],
    source: REWIND_SOURCE,
  }
  session.append('user/message', marker, {
    surfaceOp: { op: 'replace', startSeq: targetSeq, endSeq: tail },
    sourceEventSeqs: [...shadowedSeqs],
  })
  return { ok: true, targetSeq, count: shadowedSeqs.length }
}

/**
 * Every span a rewind marker ever shadowed in this session's durable log, as
 * `[startSeq, markerSeq)`: the client drops these from its own event window so
 * the on-screen transcript matches the model-visible context again.
 */
function rewindRanges(session) {
  const events = session.snapshotEvents(0, session.seq)
  const ranges = []
  for (const event of events) {
    if (event.type !== 'user/message') continue
    const op = event.surfaceOp
    if (op === undefined || op === null || typeof op !== 'object' || op.op !== 'replace') continue
    if (event.data?.source?.kind !== 'session-rewind') continue
    if (typeof op.startSeq !== 'number') continue
    ranges.push([op.startSeq, event.seq])
  }
  return ranges
}

export function apply(ctx) {
  // This bundle's route lives on the shared web server. Earlier in-process
  // iterations of the bundle may still own their routes (they registered
  // without returning a disposer): release those stale entries so a reload
  // cleanly swaps to this iteration's single route.
  function releaseLegacyRoutes(webCtx) {
    try {
      const table = webCtx.webServer?.exact
      if (table !== undefined && typeof table.delete === 'function') {
        for (const legacy of LEGACY_ROUTE_PATHS) {
          if (table.has(legacy)) table.delete(legacy)
        }
      }
    } catch {
      /* the server's internals are not ours to touch */
    }
  }

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => {
      releaseLegacyRoutes(webCtx)
      // Returning the disposer lets the effect remove the route on reload.
      return webCtx.webServer.register({
        kind: 'exact',
        path: ROUTE_PATH,
        auth: 'anonymous',
        handler: async (req, res) => {
          if (req.method !== 'POST') {
            if (req.method === 'GET') {
              const q = new URL(req.url ?? '/', 'http://localhost').searchParams
              const agent = ctx.get('agents')?.get(q.get('sessionId') ?? '')
              if (agent === undefined) {
                json(res, 404, { error: 'session-not-found' })
                return
              }
              json(res, 200, { ok: true, ranges: rewindRanges(agent.session) })
              return
            }
            json(res, 405, { error: 'method not allowed' })
            return
          }
          if (!requireLoopback(req, res)) return
          let body
          try {
            body = JSON.parse(await readBody(req))
          } catch {
            json(res, 400, { error: 'invalid body' })
            return
          }
          const { sessionId, messageId, text } = body ?? {}
          if (typeof sessionId !== 'string' || typeof messageId !== 'string'
            || typeof text !== 'string' || text.trim() === '') {
            json(res, 400, { error: 'sessionId, messageId and text are required' })
            return
          }
          const agent = ctx.get('agents')?.get(sessionId)
          if (agent === undefined) {
            json(res, 404, { error: 'session-not-found' })
            return
          }
          try {
            const result = await agent.runMaintenance(async () => runRewind(agent, messageId))
            json(res, 200, Object.assign({}, result, { ranges: rewindRanges(agent.session) }))
          } catch (error) {
            const code = error?.code
            if (code === 'message-not-found') {
              json(res, 409, { error: 'message-not-found' })
              return
            }
            if (code === 'not-user-message') {
              json(res, 409, { error: 'not-a-user-message' })
              return
            }
            if (code === 'empty') {
              json(res, 409, { error: 'session-is-empty' })
              return
            }
            if (String(error?.message ?? '').includes('already has active work')) {
              json(res, 409, { error: 'busy' })
              return
            }
            json(res, 500, { error: 'internal' })
          }
        },
      })
    }, 'session-rewind: register resend route')
  })
}

/** Read the full request body as UTF-8 text with a sane size cap. */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 1_000_000) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}