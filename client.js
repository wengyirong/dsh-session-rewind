/**
 * session-rewind client entry: a "修改并重发" action on every durable user
 * message row. It opens an editor prefilled with that message's text; on
 * submit it asks the host to rewind the session to just before that input
 * (dropping it and everything after it), then sends the edited text again
 * through the ordinary Session prompt API, in the same session.
 *
 * The component asks for nothing beyond the `slots`, `sessions` services and
 * React/ReactDOM (the same modules official client plugins require). The
 * request goes to the harness web server via the same relative-URL resolution
 * official client plugins use (no Origin is sent by the renderer, which the
 * host's loopback admission accepts).
 */
(function () {
  'use strict'
  window.__ModuleLoader__.load({
    id: '@wengyirong/dsh-session-rewind',
    factory(require) {
      const React = require('react')
      const ReactDOM = require('react-dom')
      const h = React.createElement

      /**
       * Resolve a logical plugin URL against the document base. Copied from
       * the official client plugins: under the desktop `dsh-app://app/` scheme
       * the pathname is `/` and the logical URL is returned unchanged, which
       * lands on the harness web server's loopback listener.
       */
      function defaultBase() {
        return globalThis.document?.baseURI
      }
      function resolveRequestUrl(logical, base = defaultBase()) {
        if (base === undefined) return logical
        try {
          const url = new URL(logical.replace(/^\/+/u, ''), base)
          return `${url.pathname}${url.search}`
        } catch {
          return logical
        }
      }

      /**
       * Drop the events a rewind shadowed from the conversation's own event
       * window so the on-screen transcript ends before the edited input too.
       *
       * The chat transcript is assembled from append-origin events only, so a
       * surface replacement changes the model context but leaves the rendered
       * rows alone. Rebasing the window at the rewind boundary (the binding's
       * own event source) makes the conversation view rebuild as if the
       * discarded span had never been appended. The durable log stays intact.
       *
       * @param source The Session binding's event source.
       * @returns whether the window was changed.
       */
      function trimWithRanges(source, ranges) {
        if (source === undefined || typeof source.replace !== 'function') return false
        if (!Array.isArray(ranges) || ranges.length === 0) return false
        const snapshot = source.getSnapshot()
        const entries = snapshot.entries
        // The host knows every span a rewind marker ever shadowed in the whole
        // durable log; drop those spans from the loaded window. This works for
        // the initial page and for later appends alike.
        const dropped = (seq) => ranges.some((range) => (
          Array.isArray(range) && typeof range[0] === 'number' && seq >= range[0] && seq < range[1]
        ))
        const next = entries.filter((entry) => {
          const seq = entry?.event?.seq
          return typeof seq !== 'number' || !dropped(seq)
        })
        if (next.length === entries.length) return false
        source.replace(next, snapshot.hasMore)
        return true
      }

      const BUTTON_STYLE = {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 'calc(28px + var(--dsh-content-font-delta, 0px))',
        height: 'calc(28px + var(--dsh-content-font-delta, 0px))',
        padding: '6px',
        border: 'none',
        borderRadius: 'var(--dsw-radius-sm)',
        background: 'transparent',
        color: 'var(--dsw-alias-label-tertiary)',
        cursor: 'pointer',
      }
      const BUTTON_DISABLED_STYLE = {
        cursor: 'default',
        opacity: 0.4,
      }
      const NOTICE_STYLE = {
        paddingLeft: '4px',
        color: 'var(--dsw-alias-label-tertiary)',
        fontSize: '13px',
        lineHeight: '20px',
      }

      /** The pencil glyph shown inside the action button. */
      function EditIcon() {
        return h(
          'svg',
          {
            viewBox: '0 0 24 24',
            width: 'calc(16px + var(--dsh-content-font-delta, 0px))',
            height: 'calc(16px + var(--dsh-content-font-delta, 0px))',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.8,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': true,
            style: { flex: 'none', display: 'block' },
          },
          h('path', { d: 'M4.5 19.5l.9-4.4L16.6 3.9a1.9 1.9 0 0 1 2.7 0l.8.8a1.9 1.9 0 0 1 0 2.7L8.9 18.6l-4.4.9Z' }),
          h('path', { d: 'M14.6 5.9l3.5 3.5' }),
        )
      }

      const DIALOG = {
        overlay: {
          position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', alignItems: 'center',
          justifyContent: 'center', padding: '24px',
        },
        mask: {
          position: 'absolute', inset: 0, background: 'var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.35))',
          backdropFilter: 'var(--dsw-mask-blur, blur(2px))',
        },
        dialog: {
          position: 'relative', zIndex: 1, boxSizing: 'border-box', display: 'flex', flexDirection: 'column',
          width: 'min(560px, 100%)', maxHeight: '100%', overflow: 'hidden', paddingBottom: '24px',
          border: 0, borderRadius: 'var(--dsw-radius-panel, 16px)',
          background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1))',
          boxShadow: 'var(--dsw-elevation-prominent, 0 8px 32px rgba(0, 0, 0, 0.25))',
          color: 'var(--dsw-alias-label-primary)',
        },
        header: {
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px',
          padding: '22px 24px 12px',
        },
        title: { margin: 0, fontSize: '16px', lineHeight: '24px', fontWeight: 500 },
        description: {
          margin: 0, padding: '0 24px', fontSize: '14px', lineHeight: '22px',
          color: 'var(--dsw-alias-label-primary)',
        },
        body: { display: 'flex', flexDirection: 'column', minWidth: 0, marginTop: '20px', padding: '0 24px' },
        textarea: {
          boxSizing: 'border-box', width: '100%', minHeight: '132px', resize: 'vertical',
          padding: '10px 12px', border: '1px solid var(--dsw-alias-border-l2)',
          borderRadius: 'var(--dsw-radius-sm)', background: 'var(--dsw-alias-bg-layer-1)',
          color: 'var(--dsw-alias-label-primary)', font: 'inherit', fontSize: '14px', lineHeight: '22px',
        },
        footer: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '8px', padding: '0 24px' },
        secondary: {
          padding: '6px 16px', border: '1px solid var(--dsw-alias-border-l2)',
          borderRadius: 'var(--dsw-radius-sm)', background: 'transparent',
          color: 'var(--dsw-alias-label-primary)', fontSize: '14px', lineHeight: '22px', cursor: 'pointer',
        },
        primary: {
          padding: '6px 16px', border: 'none', borderRadius: 'var(--dsw-radius-sm)',
          background: 'var(--dsw-alias-brand-primary)', color: '#fff',
          fontSize: '14px', lineHeight: '22px', cursor: 'pointer',
        },
        feedback: {
          margin: '8px 0 0', padding: '0 24px', fontSize: '13px', lineHeight: '20px',
          color: 'var(--dsw-alias-state-error-primary)',
        },
      }

      /**
       * The in-page editor for one user input. Rendered as a portal on
       * document.body so the hover-only action row neither clips nor dims it.
       */
      function EditDialog({ draft, pending, feedback, onChange, onCancel, onSubmit }) {
        const textarea = React.useRef(null)

        React.useEffect(() => {
          const el = textarea.current
          if (el === null) return
          el.focus()
          el.setSelectionRange(el.value.length, el.value.length)
        }, [])

        const onKeyDown = (event) => {
          if (event.key === 'Escape' && !pending) {
            event.stopPropagation()
            onCancel()
          }
        }

        const canSend = !pending && draft.trim() !== ''

        return ReactDOM.createPortal(
          h(
            'div',
            { style: DIALOG.overlay, role: 'presentation', onKeyDown },
            h('div', { style: DIALOG.mask, 'aria-hidden': true, onClick: pending ? undefined : onCancel }),
            h(
              'div',
              {
                role: 'dialog',
                'aria-modal': true,
                'aria-label': '修改并重新发送',
                style: DIALOG.dialog,
              },
              h('div', { style: DIALOG.header },
                h('h2', { style: DIALOG.title }, '修改并重新发送'),
              ),
              h('p', { style: DIALOG.description },
                '将丢弃这条输入及其之后的全部对话（不可撤销），然后在原会话用修改后的内容重新提问。'),
              h('div', { style: DIALOG.body },
                h('textarea', {
                  ref: textarea,
                  'aria-label': '修改后的输入',
                  value: draft,
                  rows: 6,
                  disabled: pending,
                  onChange: (event) => onChange(event.target.value),
                  style: DIALOG.textarea,
                }),
              ),
              feedback === null ? null : h('p', { role: 'status', style: DIALOG.feedback }, feedback),
              h('div', { style: Object.assign({}, DIALOG.footer, { marginTop: '20px' }) },
                h('button', {
                  type: 'button', disabled: pending, onClick: onCancel,
                  style: Object.assign({}, DIALOG.secondary, pending ? { opacity: 0.4, cursor: 'default' } : {}),
                }, '取消'),
                h('button', {
                  type: 'button', disabled: !canSend, onClick: onSubmit,
                  style: Object.assign({}, DIALOG.primary, canSend ? {} : { opacity: 0.4, cursor: 'default' }),
                }, pending ? '正在重新发送…' : '重新发送'),
              ),
            ),
          ),
          document.body,
        )
      }

      /**
       * The per-message edit control. `messageId` comes from the slot owner
       * (the durable user message row); everything else comes from the slot
       * injection.
       */
      function EditAndResend({ messageId, sessionId, request, resend, trim, originalText }) {
        // A ref guards the whole request -> resend span against a second click
        // before React re-renders the disabled buttons.
        const inFlight = React.useRef(false)
        const pendingState = React.useState(false)
        const noticeState = React.useState(null)
        const editingState = React.useState(false)
        const draftState = React.useState('')
        const isPending = pendingState[0]
        const setPending = pendingState[1]
        const notice = noticeState[0]
        const setNotice = noticeState[1]
        const editing = editingState[0]
        const setEditing = editingState[1]
        const draft = draftState[0]
        const setDraft = draftState[1]

        // Re-apply the view trim when this row appears after a reload or a
        // session switch: a fresh event window brings the discarded events back.
        React.useEffect(() => { trim(sessionId) }, [sessionId, trim])

        const openEditor = () => {
          if (inFlight.current) return
          setNotice(null)
          setDraft(originalText(sessionId, messageId))
          setEditing(true)
        }

        const cancelEdit = () => {
          if (inFlight.current) return
          setEditing(false)
        }

        const submitEdit = () => {
          if (inFlight.current) return
          if (draft.trim() === '') return
          const text = draft
          inFlight.current = true
          setPending(true)
          setNotice(null)
          Promise.resolve()
            .then(() => request(sessionId, messageId, text))
            .then(() => {
              // Rewind landed on the host: let the transcript drop the
              // discarded span, then submit the edited input like any prompt.
              trim(sessionId)
              return resend(sessionId, text)
            })
            .then((result) => {
              if (result !== undefined && result !== null && result.ok === false) {
                const code = result.error?.code ?? result.error?.message ?? 'unknown'
                throw new Error('resend-failed:' + String(code))
              }
              setEditing(false)
              setNotice('已修改并重新发送')
            })
            .catch((error) => {
              const message = String(error?.message ?? '')
              if (message.indexOf('resend-failed:') === 0) {
                setNotice('已回退，但重发失败（' + message.slice('resend-failed:'.length) + '）；请在输入框手动重新发送。')
                setEditing(false)
              } else if (message.includes('busy')) {
                setNotice('会话正在处理中，请稍后再试')
              } else if (message.includes('message-not-found')) {
                setNotice('该消息已不在当前对话中，可能已被变化，请刷新后重试')
              } else if (message.includes('not-a-user-message')) {
                setNotice('只能修改用户自己发送的消息')
              } else if (message.includes('session-not-found')) {
                setNotice('会话不存在或已关闭，请刷新后重试')
              } else if (message.includes('not-trusted')) {
                setNotice('请求来源未被允许')
              } else {
                setNotice('修改重发失败，请稍后重试')
              }
            })
            .then(() => {
              inFlight.current = false
              setPending(false)
            })
        }

        return h(
          React.Fragment,
          null,
          h('button', {
            type: 'button',
            disabled: isPending,
            'aria-label': '修改并重发（回退到这条输入之前）',
            title: '修改并重发（回退到这条输入之前）',
            'aria-haspopup': 'dialog',
            onClick: openEditor,
            style: isPending ? Object.assign({}, BUTTON_STYLE, BUTTON_DISABLED_STYLE) : BUTTON_STYLE,
          }, h(EditIcon, null)),
          notice === null ? null : h('span', { role: 'status', style: NOTICE_STYLE }, notice),
          editing
            ? h(EditDialog, {
              draft,
              pending: isPending,
              feedback: notice,
              onChange: setDraft,
              onCancel: cancelEdit,
              onSubmit: submitEdit,
            })
            : null,
        )
      }

      function apply(ctx) {
        // One trim subscription per live binding; re-armed when a reload or a
        // session switch installs a new binding for the same session id.
        // The drop ranges come from the host (computed over the whole durable
        // log), because a loaded window alone may not contain every marker.
        const watched = new Map()
        const rangesBySession = new Map()
        const pendingRanges = new Map()

        const applyRanges = (sessionId) => {
          const record = watched.get(sessionId)
          const ranges = rangesBySession.get(sessionId)
          if (record === undefined || ranges === undefined) return false
          try {
            return trimWithRanges(record.source, ranges)
          } catch (error) {
            console.warn('[session-rewind] conversation trim failed:', error)
            return false
          }
        }

        const watch = (sessionId) => {
          let source
          try {
            source = ctx.sessions?.binding?.(sessionId)?.eventSource
          } catch {
            source = undefined
          }
          if (source === undefined) return
          let record = watched.get(sessionId)
          if (record === undefined || record.source !== source) {
            try { record?.unsubscribe?.() } catch { /* gone with its binding */ }
            const unsubscribe = source.subscribe(() => { applyRanges(sessionId) })
            record = { source, unsubscribe }
            watched.set(sessionId, record)
            applyRanges(sessionId)
          }
        }

        const loadRanges = (sessionId) => {
          if (rangesBySession.has(sessionId)) {
            applyRanges(sessionId)
            return Promise.resolve()
          }
          let pending = pendingRanges.get(sessionId)
          if (pending === undefined) {
            pending = fetch(
              resolveRequestUrl('/plugins/session-rewind/edit-resend?sessionId=' + encodeURIComponent(sessionId)),
              { credentials: 'same-origin' },
            ).then((response) => (response.ok ? response.json() : null)).then((payload) => {
              pendingRanges.delete(sessionId)
              if (payload !== null && payload !== undefined && Array.isArray(payload.ranges)) {
                rangesBySession.set(sessionId, payload.ranges)
                watch(sessionId)
                applyRanges(sessionId)
              }
            }).catch(() => { pendingRanges.delete(sessionId) })
            pendingRanges.set(sessionId, pending)
          }
          return pending
        }

        const trim = (sessionId) => {
          watch(sessionId)
          return loadRanges(sessionId)
        }

        ctx.effect(() => () => {
          for (const record of watched.values()) {
            try { record.unsubscribe() } catch { /* already released */ }
          }
          watched.clear()
        }, 'session-rewind: conversation trim subscriptions')

        // Read the current text of one durable user message off the live window.
        const originalText = (sessionId, messageId) => {
          try {
            const entries = ctx.sessions?.binding?.(sessionId)?.eventSource.getSnapshot().entries ?? []
            for (let i = entries.length - 1; i >= 0; i--) {
              const event = entries[i]?.event
              if (event === undefined || event.type !== 'user/message') continue
              if (event.data?.id !== messageId) continue
              const blocks = Array.isArray(event.data.content) ? event.data.content : []
              return blocks
                .filter((block) => block?.type === 'text' && typeof block.text === 'string')
                .map((block) => block.text)
                .join('\n')
            }
          } catch {
            /* fall through to an empty editor */
          }
          return ''
        }

        // Send the edited text through the ordinary Session prompt path.
        const resend = (sessionId, text) => {
          try {
            const session = ctx.sessions?.binding?.(sessionId)?.session
            if (session === undefined) {
              return Promise.resolve({ ok: false, error: { code: 'session-not-found', message: 'session is not retained' } })
            }
            return Promise.resolve(session.prompt([{ type: 'text', text }], 'queue'))
          } catch (error) {
            return Promise.reject(error)
          }
        }

        ctx.slots.inject('conversation.chat.user-actions', () => ctx.slots.register(
          {
            name: 'conversation.chat.user-actions',
            id: 'session-rewind',
            order: 20,
            inject: (sessionId) => ({
              sessionId,
              trim,
              resend,
              originalText,
              request: (sid, messageId, text) => fetch(
                resolveRequestUrl('/plugins/session-rewind/edit-resend'),
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  credentials: 'same-origin',
                  body: JSON.stringify({ sessionId: sid, messageId, text }),
                },
              ).then((response) => {
                if (!response.ok) {
                  return response.json().catch(() => ({})).then((payload) => {
                    const error = new Error(payload?.error ?? `resend failed (${response.status})`)
                    throw error
                  })
                }
                return response.json().then((payload) => {
                  if (payload !== null && payload !== undefined && Array.isArray(payload.ranges)) {
                    rangesBySession.set(sid, payload.ranges)
                  }
                  return payload
                })
              }),
            }),
          },
          EditAndResend,
        ))
      }

      return { inject: ['slots', 'sessions'], apply }
    },
  })
})()