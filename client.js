/**
 * session-rewind client entry: a "修改并重发" action on every durable user
 * message row. It opens an editor prefilled with that message's text; on
 * submit it builds on the harness's own session-fork capability: branch the
 * session at the previous assistant reply of that input, send the edited text
 * as the new branch's prompt, switch the view to the branch, and archive the
 * source session so the branch replaces the current session.
 *
 * The component asks for nothing beyond the `slots`, `sessions` services and
 * React/ReactDOM (the same modules official client plugins require). The
 * fork-point lookup goes to the harness web server via the same relative-URL
 * resolution official client plugins use (no Origin is sent by the renderer,
 * which the host's loopback admission accepts).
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
                '将基于这条输入之前的最后一次回复创建分支，并用修改后的内容重新发送；新分支会替换当前会话（原会话归档）。'),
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
                }, pending ? '正在创建分支并发送…' : '重新发送'),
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
      function EditAndResend({ messageId, sessionId, forkResend, originalText }) {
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
            .then(() => forkResend(sessionId, messageId, text))
            .then(() => {
              setEditing(false)
              setNotice('已在新分支中重新发送')
            })
            .catch((error) => {
              const message = String(error?.message ?? '')
              if (message.indexOf('resend-failed:') === 0) {
                setNotice('已创建分支，但发送失败（' + message.slice('resend-failed:'.length) + '）；请在新会话输入框手动发送。')
              } else if (message.includes('fork-unavailable')) {
                setNotice('这条输入之前没有可用的回复，无法基于它创建分支')
              } else if (message.includes('message-not-found')) {
                setNotice('该消息已不在当前会话中，请刷新后重试')
              } else if (message.includes('not-a-user-message')) {
                setNotice('只能修改用户自己发送的消息')
              } else if (message.includes('session-not-found')) {
                setNotice('会话不存在或已关闭，请刷新后重试')
              } else if (message.includes('not-trusted')) {
                setNotice('请求来源未被允许')
              } else {
                setNotice('创建分支并重发失败，请稍后重试')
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
            'aria-label': '修改并重发（基于上一个回复创建分支）',
            title: '修改并重发（基于上一个回复创建分支）',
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
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
        const clientService = (name) => {
          try { return ctx.get?.(name) ?? ctx[name] } catch { return undefined }
        }

        const requestForkPoint = (sessionId, messageId) => fetch(
          resolveRequestUrl('/plugins/session-rewind/fork-point?sessionId=' + encodeURIComponent(sessionId)
            + '&messageId=' + encodeURIComponent(messageId)),
          { credentials: 'same-origin' },
        ).then((response) => {
          if (!response.ok) {
            return response.json().catch(() => ({})).then((payload) => {
              const error = new Error(payload?.error ?? `fork-point failed (${response.status})`)
              throw error
            })
          }
          return response.json()
        })

        /**
         * Build on the harness's own fork capability: branch the session at
         * the previous assistant reply of the edited input, send the edited
         * text as the new branch's prompt, switch to the branch, and archive
         * the source so the branch replaces the current session.
         */
        const forkResend = async (sessionId, messageId, text) => {
          const point = await requestForkPoint(sessionId, messageId)
          if (typeof point?.atSeq !== 'number') throw new Error('fork-unavailable')
          const childId = await ctx.sessions.fork({ sessionId, atSeq: point.atSeq, increaseTitle: false })
          let reference
          try {
            reference = ctx.sessions.retain(childId, { source: 'controllerOperation' })
            const binding = await reference.ready
            const result = await binding.session.prompt([{ type: 'text', text }], 'queue')
            if (result !== undefined && result !== null && result.ok === false) {
              const code = result.error?.code ?? result.error?.message ?? 'unknown'
              throw new Error('resend-failed:' + String(code))
            }
          } catch (error) {
            try { reference?.release?.() } catch { /* already released */ }
            throw error
          }
          // Show the branch as the current conversation; the source is archived
          // so the branch visibly takes its place in the sidebar.
          const uiWorkspace = clientService('uiWorkspace')
          if (uiWorkspace !== undefined && typeof uiWorkspace.openSession === 'function') {
            try { uiWorkspace.openSession(childId) } catch (error) { console.warn('[session-rewind] open forked session failed:', error) }
          }
          const workspaces = clientService('workspaces')
          if (workspaces !== undefined && typeof workspaces.archiveSession === 'function') {
            try { await workspaces.archiveSession(sessionId) } catch (error) { console.warn('[session-rewind] archive source session failed:', error) }
          }
          // The opened view retains the child on its own after a beat.
          await sleep(1200)
          try { reference.release() } catch { /* view owns it now */ }
          return { ok: true, childId }
        }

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

        ctx.slots.inject('conversation.chat.user-actions', () => ctx.slots.register(
          {
            name: 'conversation.chat.user-actions',
            id: 'session-rewind',
            order: 20,
            inject: (sessionId) => ({
              sessionId,
              forkResend,
              originalText,
            }),
          },
          EditAndResend,
        ))
      }

      return { inject: ['slots', 'sessions'], apply }
    },
  })
})()
