# dsh-session-rewind

Edit a user message and send it again — **in place**, in the same DeepSeek Harness session.

A pencil action appears on every user message. It opens an editor prefilled with that message; on "重新发送" the session is rewound to the step **before** that user input (the input and everything after it are discarded), then the edited text is sent again as an ordinary prompt and the model answers afresh. No new session, no branch, the same session id.

## Requirements

- DeepSeek Harness `^0.3.0-rc.4`.

## Install

From the DSH plugin market once listed, or directly from this repository:

```sh
dsh plugin add github:wengyirong/dsh-session-rewind
```

Or in the Desktop **Plugins** page, choose to add a plugin from a GitHub source / local directory (this repository root).

## Usage

1. Hover a user message in the conversation; click the pencil icon in its action row (tooltip: 修改并重发（回退到这条输入之前）).
2. Edit the text in the "修改并重新发送" dialog. Cancel / Esc / clicking the mask closes it.
3. Click "重新发送". The transcript is truncated to everything before that input, and the edited input plus its new reply appear in its place.

## How it works

- **Host** (`index.js`): `POST /plugins/session-rewind/edit-resend` runs inside the agent's `runMaintenance`. It locates the user input on the session surface and appends one `user/message` rewind marker with `surfaceOp: { op: 'replace', startSeq: <target node>, endSeq: <last node> }` and `sourceEventSeqs` covering the target and every following node — so the rewind starts at the user input itself, leaving everything before it intact. The durable log is append-only and keeps every original event.
- **Client** (`client.js`): the dialog collects the edited text; after the host accepts the rewind it submits the text through the public `Session.prompt([{ type: 'text', text }], 'queue')` path, so DSH injects its usual runtime context and starts a new turn. The client also trims the in-memory conversation event window to the spans the host reports (GET the same route with `sessionId`), so the rendered transcript matches the rewound model context; this is re-applied on reload / session switch.
- Both routes bind to the loopback web server only, with Host/Origin checks.

## Limitations

- Only **user-authored** messages can be edited; only their **text** blocks are kept and resent (images/attachments on the original message are not carried over).
- The rewind is irreversible. A message that is no longer on the session surface (e.g. already compacted away) returns `message-not-found`; a busy agent returns `busy` (retry later).
- View trimming applies in windows that have this plugin's client half loaded; the model context is rewound regardless.
- UI strings are Chinese; plugin metadata title/description are localized (zh/en).

## License

MIT
