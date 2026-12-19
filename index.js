/**
 * session-rewind host entry: find the fork point for editing a historical
 * user input.
 *
 * The plugin now builds on the harness's own session-fork capability: the
 * client asks this route where to branch (`atSeq` = the seq of the previous
 * assistant reply before the edited input), forks through the ordinary
 * `sessions.fork` client API, sends the edited text as a new prompt in the
 * fork child, and then archives the source session so the branch replaces it.
 *
 * Route: GET /plugins/session-rewind/fork-point?sessionId=…&messageId=…
 * returns `{ ok, atSeq, targetSeq }`; nothing is mutated on the host.
 */

const ROUTE_PATH = '/plugins/session-rewind/fork-point'
/** Routes registered by earlier iterations of this bundle in this process. */
const LEGACY_ROUTE_PATHS = [
  '/plugins/session-rewind/reset',
  '/plugins/session-rewind/resend',
  '/plugins/session-rewind/edit-resend',
]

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
 * Loopback admission for the fork-point route. The client plugin calls this
 * route from the harness's own renderer, whose fetch sends no Origin; an
 * explicit Origin is only admitted when it names a loopback authority. A
 * missing or non-loopback Host is refused. Mirrors the harness's own trust
 * layer without copying workbuddy's full trusted-hosts machinery.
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
 * Locate the user input carrying `messageId` in the session log and return the
 * seq of the assistant reply immediately preceding it — "对应输入的上一个返回".
 * That reply is the inclusive fork boundary; everything after it (the edited
 * input, its turn scaffolding and its answer) is left behind in the source.
 *
 * When no prior assistant reply exists (the input opens the conversation),
 * the last event before the input is used instead.
 *
 * @returns `{ atSeq, targetSeq }`; throws an Error carrying `.code`.
 */
function findForkPoint(session, messageId) {
  const events = session.snapshotEvents(0, session.seq)
  let index = -1
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]
    if (event.type === 'user/message' && event.data?.id === messageId) {
      index = i
      break
    }
  }
  if (index === -1) {
    const error = new Error('message not found in the session log')
    error.code = 'message-not-found'
    throw error
  }
  const target = events[index]
  if (target.data?.source?.kind !== 'user') {
    const error = new Error('only a user-authored message can be edited')
    error.code = 'not-user-message'
    throw error
  }
  for (let i = index - 1; i >= 0; i--) {
    const event = events[i]
    if (event.type === 'assistant/message' && event.surfaceOp === 'append') {
      return { atSeq: event.seq, targetSeq: target.seq }
    }
  }
  if (index === 0) {
    const error = new Error('nothing exists before this message to fork from')
    error.code = 'fork-unavailable'
    throw error
  }
  return { atSeq: events[index - 1].seq, targetSeq: target.seq }
}

export function apply(ctx) {
  // Release routes from earlier in-process iterations of this bundle so a
  // reload cleanly swaps to this one's single route.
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
      return webCtx.webServer.register({
        kind: 'exact',
        path: ROUTE_PATH,
        auth: 'anonymous',
        handler: async (req, res) => {
          if (req.method !== 'GET') {
            json(res, 405, { error: 'method not allowed' })
            return
          }
          if (!requireLoopback(req, res)) return
          const query = new URL(req.url ?? '/', 'http://localhost').searchParams
          const sessionId = query.get('sessionId')
          const messageId = query.get('messageId')
          if (typeof sessionId !== 'string' || sessionId === ''
            || typeof messageId !== 'string' || messageId === '') {
            json(res, 400, { error: 'sessionId and messageId are required' })
            return
          }
          const agent = ctx.get('agents')?.get(sessionId)
          if (agent === undefined) {
            json(res, 404, { error: 'session-not-found' })
            return
          }
          try {
            const point = findForkPoint(agent.session, messageId)
            json(res, 200, { ok: true, atSeq: point.atSeq, targetSeq: point.targetSeq })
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
            if (code === 'fork-unavailable') {
              json(res, 409, { error: 'fork-unavailable' })
              return
            }
            json(res, 500, { error: 'internal' })
          }
        },
      })
    }, 'session-rewind: fork-point route')
  })
}
