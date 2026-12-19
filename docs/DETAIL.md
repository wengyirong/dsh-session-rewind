# 编辑并重发（基于会话分支，session-rewind）

在每条**用户消息**的操作行加一个铅笔按钮「修改并重发（基于上一个回复创建分支）」。点击后打开对话框，文本框预填这条消息的文字；修改并点「重新发送」后，插件直接调用 DeepSeek Harness 自带的**会话分支（fork）**能力：

1. 以「这条用户输入的上一个返回」（前一条 `assistant/message`）为边界拉出一个新分支；
2. 把修改后的文字作为新提示发到分支里，模型重新回答；
3. 把当前视图切到分支，并归档原会话——在侧栏里分支直接**取代**当前会话。

不新增多余页面：用户看到的就是同一个位置上的对话被替换成了「截至上一条回复的历史 + 修改后的新输入和新回复」。

## 原理

1. **找分叉点（宿主路由）**：`GET /plugins/session-rewind/fork-point?sessionId=…&messageId=…`
   宿主在完整会话日志中找到这条 `user/message`（要求 `source.kind === 'user'`），向前找最近一条 `assistant/message`（surfaceOp=append），返回它的 seq 作为 `atSeq`（即「对应输入的上一个返回」）。若这条输入之前没有任何助手回复（首条输入），则回退到输入前一条事件的 seq。
2. **拉分支**：客户端调用 `ctx.sessions.fork({ sessionId, atSeq, increaseTitle: false })`（内置 fork Remote）。新会话继承到边界为止的全部事件，宿主在切点处补齐 fork 收尾（`session/end-seed {inherited:true}`、合成的 `step/end`、`turn/end`）。分叉点之后的原输入、过程与回答都不在分支里。
3. **重发**：客户端用 `ctx.sessions.retain(childId, …)` 取得分支的 Session 绑定，调用 `binding.session.prompt([{ type: 'text', text }], 'queue')` 发送修改后的文本——宿主按普通输入路径注入 runtime-context 并开始新一轮。
4. **覆盖当前会话**：`ctx.uiWorkspace.openSession(childId)` 把主视图切到分支；`ctx.workspaces.archiveSession(sessionId)` 归档原会话，它在侧栏中被隐藏，位置由分支接替。原会话仍可从归档中手动恢复（内置归档，不是物理删除）。

之前的「原地 surface replace / 裁剪事件窗口」实现已移除，不再改写任何会话日志。

## 使用

1. 悬停在某条用户消息上，点操作行里的铅笔图标。
2. 在对话框里修改文本（「取消」/ Esc / 点遮罩关闭）。
3. 点「重新发送」。当前视图会切换到分支：上方是继承的历史（有「以上为继承的历史消息」分隔线），接着是修改后的输入与新的回复。

## 局限

- 分支是一个新的 Session（内置 fork 的语义）；「覆盖当前会话」= 切到分支 + 归档原会话，旧会话仍在归档里而不是被物理删除。
- 只能编辑**用户自己发送的消息**的文本块（图片、附件不保留）。
- 分支继承的标题取自分叉点之前最后一次标题事件；若原会话的标题是在该回复之后才由 LLM 生成的，分支可能显示较早的标题。
- 首条输入之前没有「上一个返回」时，以输入前一条事件为切点分叉。
- 分发/发送失败时对话框会提示；若分支已建但发送失败，可去新会话输入框手动发送。
- 界面文案为中文；插件元数据标题/描述有 zh/en locale。
