# 脚本与完整 MCP 工具

所有命令的 `<skill-dir>` 均为当前安装目录。Python 3.10+；macOS、Linux、Windows 均可用。不要求 Node.js，不需要额外 MCP 客户端配置。

| 命令 | 用途 |
| --- | --- |
| `configure --token-stdin` | 从标准输入验证并保存稿间密钥，不回显 |
| `configure --token-file <文件>` | 从私密文件读取密钥；文件由调用者用完删除 |
| `configure --server <https地址/mcp> --token-stdin` | 配置另一稿间实例；仅允许 HTTPS 或本机 HTTP |
| `workspaces` | 列出该密钥实时可访问的全部工作区 |
| `use <ID或唯一名称>` | 记录本地工作区选择，只修改 skill 本地状态 |
| `status --workspace <ID或名称>` | 输出实时状态、实际变更和完整未处理批注 |
| `memory --workspace <名称> [--file <主题.md>] [--status]` | 先输出记忆索引；按文件名读正文或查询总结标记 |
| `summarize-memory --workspace <名称> [--version <ID>] [--again]` | 准备外部 Agent 总结批次；提交后用 `--continue-from <批次ID>` 继续 |
| `tools` / `tools <名称>` | 从服务端发现全部工具及完整 JSON Schema |
| `call <名称> --workspace <工作区> --args-file <JSON>` | 调用任意工具，与 MCP 功能和权限一致 |
| `call <名称> --args-file -` | 从 stdin 读取参数 JSON |
| `download-file <资源路径> <本地文件> --workspace <工作区>` | 分页下载原始字节；`--version <版本ID>` 可读历史文件 |
| `upload-file <本地文件> <资源路径> --workspace <工作区> --revision <数字>` | base64 上传资源，`--replace` 明确覆盖，`--provider` 记录 AI 身份 |

`call` 的 `--provider` 只接受 SKILL.md 列出的模型家族。明确身份可保存为 `configure --provider <家族>`，或者每次调用传入。切换模型后及时改正，不能默认所有 AI 都是 ChatGPT。

`resolve_annotation` 与 `update_annotation(status=completed)` **必须填写** `model_provider`；脚本从 `--provider` 或明确配置的模型家族补入，缺少时拒绝完成。返回的 `resolvedByIdentity` 为实际完成者的身份（用户 ID、用户名、人工/AI 来源和模型家族），`resolvedAt` 为完成时间，均独立于创建者。旧记录可能缺少模型或稳定用户 ID，不将创建者身份代入。只编辑结果不改变完成身份/时间；重新打开清除完成身份，结果保留为草稿。

`set_annotation_model` 的 `model_target` 可选 `creator`（默认，创建者）或 `completion`（完成者）。显式填写 `model_provider` 为校正后的供应商；该工具不从配置自动填模型，也可通过 `--provider` 指定校正值。只允许工作区拥有者或该署名所属用户校正 AI；不能将人工署名改成 AI，不改变完成时间或所属用户。历史署名传 `version_id`，完成者校正只影响同一次完成事件。

日常读写能力（实时 `tools` 为准）：

- 文稿：`read_manuscript`、`apply_patch`、`apply_source_patch`、`update_paragraph`、`revert_paragraph`、`confirm_translation_alignment`、`export_latex`。
- 批注：`add_annotation`、`add_annotation_reply`、`update_annotation`、`resolve_annotation`、`delete_annotation`、`restore_annotation`、`set_annotation_model`。
- 历史：`list_versions`、`read_version`、`retain_version`、`restore_version`、`read_activity`。
- 项目文件：`list_project_files`、`read_project_file`、`write_project_file`、`rename_project_file`、`delete_project_file`、`restore_project_file`。
- 工作区：`list_workspaces`。服务端以后新增的工具可直接 `call`，无需改本地固定列表。

`read_manuscript` 与 `read_version` 的区块含 `display_number` 和补齐两位的 `display_label`，与对应版本网页的全文正文编号一致；标题、作者及源码专用区块返回 null。章节或 `block_ids` 筛选保持全文编号。区块 `id` 独立且稳定，所有编辑参数继续使用它，不将显示序号当作 ID。

批注选取与顺序：`read_manuscript` 默认只返回当前稿的**未归档**批注——未处理（open）在前、已处理未归档（completed）在后，各组按时间**从新到旧**；输出超长被截断时只会砍掉末尾最旧的已处理批注，最新的待处理批注永远在最前。已归档进保留版本的批注用 `comments="archived"` 单独查询（只有计数或归属时用它，不混入实时待办），两批合并用 `comments="all"`；要读某个历史版本当时的批注与文本，用 `read_version(version_id, comments=...)` 单独查询，不把历史混入实时输出。`read_manuscript` 的 `diff_blocks` 与基线同样只反映相对最近保留版本的未归档修改；已归档的文本修改按版本用 `read_version` 读取。`include_deleted=true` 在任一调用中附带已删除批注原文。

写入 JSON 前先看具体 schema，不猜字段。使用最新 `expected_revision`，每次成功写入后接续返回的 revision。文本补丁格式是 `patches: [{block_id, language, old_text, new_text}]`；每个 old_text 必须在原区块里唯一匹配，源码补丁另带 scope。保留原始换行和 LaTeX 转义，不用模糊匹配替换。

`status` 的修改数是与当前保存基线实际不同的区块数，分 en/zh，包含单独的删除列表；不是编辑操作次数，也不冒充网页的差异片段数。源码、未应用草稿、批注与已归档批注分别报告：未处理批注给全文，已归档批注只计数（需要内容时按版本 `read_version` 读取）。它不会切换网页的版本对比选择。需要其他历史对照时读取版本真实内容自行比较，并注明基准。

错误处理：401 更换有效密钥；403 当前用户/密钥范围无权限；409 重新读取并判断；400 查看真实 schema。请求超时或连接中断后先回读，不自动重发写入。私密密钥只写进 config.json；不要把 config.json、带密钥的下载包或密钥临时文件提交到仓库。分享 skill 时使用网页“未配置密钥”选项。
## 批注追评

先用 `read_manuscript` 读取待处理批注的 `body` 和按时间排列的 `replies`，再用 `call add_annotation_reply` 提交对整段讨论的追评。工具参数为 `comment_id`、`body`、`model_provider` 和最新的 `expected_revision`。可通过 `--provider` 传实际模型家族，或使用已配置的模型家族。

有批注权限即可追评工作区中任意作者的待处理批注。追评保留该批注的待处理状态，最新的 `revision` 和 `reply_id` 随写入结果返回。历史版本在 `read_version` 中显示保留时的讨论。

`read_manuscript`、`read_version` 及 `status` 中返回的批注均保留 `replies`。该列表按发送顺序逐条提供正文、作者和时间，没有追评时为空数组。

## 词句批注

`add_annotation` 支持精确到单个词；`block_id` 是所在区块，不是引用范围。批注默认锚定**英文原文**（language=en）：英文是主稿，一个问题的批注只建在英文上，不要在中文译文上再复制一条同样的批注——中英一一对应只会冗余。language=zh 仅用于只存在于中文译文的问题（误译、漏译、中文表述问题）。先读取当前所选语言的正文，用 `quote` 传该问题对应的最小、连续且语义完整的词/短语/句子。高亮仅覆盖引用文本。上下文使用紧邻引用的真实 `prefix` / `suffix`（含空格与标点），按网页可见文字填写，不包含包裹文字的 LaTeX 格式命令；它们帮助定位而不扩大高亮。

例如原文为 `The model uses a shared encoder and a separate encoder.`，只标注第二个 `encoder` 的定位参数为：

```json
{"quote":"encoder","prefix":"and a separate ","suffix":"."}
```

其余必填参数 `block_id`、`language`、`body`、`model_provider` 和 `expected_revision` 按实时 schema 与读取结果填写。不要把上下文省略号当作原文。重复词优先用前后文区分，不把整句或整段放入 `quote` 只为定位。

每条批注对应一个可独立处理的问题：不同位置的问题分开创建，同一句内的两个独立词语问题也分开；不要在一条大引用下以“1./2./…”罗列。只有不可分割、针对整段结构/整体论证的问题才引用整段或传空 `quote`。同一个问题的说明、依据和解决步骤可以保留在一条批注中。`update_annotation` 修改正文时保持这一粒度，不合并其他位置的独立问题。

## 工作区记忆工具

`read_workspace_memory` 先返回 Markdown 索引，再通过 `filename` 读取单个主题。`summarize_workspace_memory` 默认准备外部总结批次，不要求内置模型；`update_workspace_memory` 合并主题正文并原子标记已考虑的批注。三者均要求 `workspace_name`，不是省略目标的全局记忆。记忆使用 `expected_memory_revision`，与文稿 revision 分开。参数、来源标记与内置模式见 [记忆流程](memory.md)。
