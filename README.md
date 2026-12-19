# dsh-session-rewind

Edit a user message and send it again by **branching** the DeepSeek Harness session at that input's previous reply — then the branch replaces the current session.

A pencil action appears on every user message. It opens an editor prefilled with that message; on “重新发送” the plugin looks up the fork point (the assistant reply just before that input), forks the session there with the built-in `sessions.fork` API, sends the edited text in the new branch through the ordinary prompt path, switches the view to the branch, and archives the source session so the branch takes its place.

## Requirements

- DeepSeek Harness `^0.3.0-rc.4`.

## Install

From the DSH plugin market once listed, or directly from this repository:

```sh
dsh plugin add github:wengyirong/dsh-session-rewind
```

Or in the Desktop **Plugins** page, add a plugin from a GitHub source / local directory (this repository root).

## Usage

1. Hover a user message in the conversation; click the pencil icon in its action row (tooltip: 修改并重发（基于上一个回复创建分支）).
2. Edit the text in the “修改并重新发送” dialog. Cancel / Esc / clicking the mask closes it.
3. Click “重新发送”. The view switches to the new branch: inherited history up to the previous reply, the “以上为继承的历史消息” divider, then the edited input and its new reply.

## How it works

- **Host** (`index.js`): `GET /plugins/session-rewind/fork-point?sessionId=…&messageId=…` is a read-only route. It finds the `user/message` carrying `messageId` in the session log and walks back to the nearest earlier `assistant/message` (append) — the previous reply — returning `{ ok, atSeq, targetSeq }`. The route checks Host/Origin on the loopback web server.
- **Client** (`client.js`): the dialog collects the edited text. On submit it calls the built-in `ctx.sessions.fork({ sessionId, atSeq, increaseTitle: false })` to branch at that reply, retains the branch and sends the edited text with `binding.session.prompt([{ type: 'text', text }], 'queue')` (normal runtime context and a new turn follow), switches the main view with `ctx.uiWorkspace.openSession(childId)`, and archives the source session with `ctx.workspaces.archiveSession(sessionId)` so the branch replaces it in the sidebar.

## Limitations

- Branching is the built-in fork: the branch is a new Session id. “Replacing the current session” means switching the view to the branch and archiving the source session; the source stays in the archive and can be restored from there.
- Only **user-authored** messages can be edited; only their **text** blocks are kept and resent (images/attachments on the original message are not carried over).
- The inherited title comes from the last title event before the fork boundary; a title generated after that reply is not part of the branch.
- An input with no earlier assistant reply (the first input) forks at the event just before the input.
- If the branch was created but sending failed, the dialog says so; send manually from the new branch's composer.
- UI strings are Chinese; plugin metadata title/description are localized (zh/en).

## License

MIT
