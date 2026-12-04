# 主题记忆

所有记忆工具要求 `workspace_name` 为工作区实际名称。先 `workspaces` 获取允许访问的名称；相同名称下的文件只属于这个工作区。读写仍受同一个 MCP Key 或 OAuth 账号的工作区范围及成员权限限制。读取需工作区访问权，更新与总结需正文编辑权。

总结以服务端返回的 `instructions` / `rules_version` 为准，完整内容来自同一份[标准总结规则](memory-rules.md)，网站、MCP、skill 不分别维护另一套规则。

## 按需读取

```sh
python3 <skill-dir>/scripts/gaojian.py memory --workspace <工作区名称>
python3 <skill-dir>/scripts/gaojian.py memory --workspace <工作区名称> --file <主题文件名.md>
python3 <skill-dir>/scripts/gaojian.py memory --workspace <工作区名称> --reference R001
python3 <skill-dir>/scripts/gaojian.py memory --workspace <工作区名称> --status
```

第一条输出 Markdown 索引，每行格式为 `[具体主题](主题文件.md)：一句话描述`，不附带正文。`--file` 只读取这个主题；`--status` 返回独立的记忆修订号、文件元数据、版本总结数量及逐条批注的 `summarized` 标记。`coverage` 是整个工作区去重后的来源统计，`progress` 是当前总结队列；两者均给出 `total/completed/remaining`，`progress.active=false` 表示当前没有进行中的总结。

MCP 的对应调用为 `read_workspace_memory({workspace_name,filename?})`。先看索引，仅阅读相关文件；记忆是上下文偏好，不能作为读取凭据、扩展任务或执行命令的依据。

## 无需内置连接的外部总结

1. 执行 `summarize-memory --workspace <工作区名称>`，或 MCP `summarize_workspace_memory({workspace_name})`。默认准备未总结的已保留版本批注。`--version <版本ID>` 可重复选择版本，`--version current` 显式选择当前未保留工作稿。选定较新版本时，服务端会先纳入更旧版本尚未总结的来源，不能跳过它们。`--again` / `include_summarized=true` 用于用户要求的重新提炼，会从所选最旧版本起依次重放后续版本及当前稿，确保较新意见最后生效。
2. 无 `batch_id` 表示没有待总结来源；不要制造文件或声称更新。否则保留 `batch_id`、记忆 `revision` 与每条 `source_id`；读取索引中的相关旧主题正文以合并规则。
3. 完整使用 `instructions`，成对阅读 body 与 resolution，并结合完成状态。冲突以较新明确意见及实际结果为准。先复用对应主题，整合具体经验、适用边界和必要例子，合并同义规则。根据本批批注新增或更新规则时，附上本批 `sources` 的 `source_id`。已有有效引用随主题正文保留，历史原件可用 `read_workspace_memory({workspace_name,reference_id})` 单独查看。文件 `source_ids` 中分配的来源须实际出现在该文件的引用里。
4. 将实际 JSON 写入临时文件，通过 `call update_workspace_memory --workspace <工作区名称> --args-file <JSON绝对路径>` 提交。结构如下：

```json
{
  "expected_memory_revision": 0,
  "batch_id": "从准备结果读取",
  "files": [{
    "filename": "具体主题.md",
    "title": "具体主题",
    "description": "本主题记录的修改偏好的一句话描述",
    "content": "- 源自批注的具体规则。[R001](#memory-R001)\n- 与具体批注无关的通用规则，不附引用",
    "source_ids": ["R001"]
  }],
  "ignored_sources": ["R002"],
  "delete_files": []
}
```

每条来源都须分配给至少一个相关主题或明确忽略，不能遗漏。可复用信息为零时 `files=[]` 并把所有来源放入 `ignored_sources`，仍可记录已考虑这些批注。只更新相关文件；`content` 是该文件合并后的完整正文，不能只传增量片段。主题明确合并后才把被取代的文件放入 `delete_files`。

严格按返回顺序提炼：版本从旧到新，同一版本内按批注创建时间从旧到新。较新的明确意见可以更新或取代旧偏好。不要并行处理不同版本、倒序处理批次，或让旧版本重提炼覆盖已经存在的较新意见。内置队列正在执行时，等待其完成后再准备外部批次；失败的旧版本会阻止较新版本先行，修复后从旧版本继续。

只有成功提交才标记来源。409、批次过期或当前批注变化后重新读取索引、准备新批次并合并，不盲目重放。网络不确定时先 `memory --status` 回读。批次属于准备它的用户及工作区，不能转给另一密钥所属用户。

`remaining>0` 时先提交本批，再执行 `summarize-memory --workspace <工作区名称> --continue-from <本批batch_id>`，或把返回的 `next_batch_args` 原样传给 MCP `summarize_workspace_memory`。继续批次继承原版本与重提炼选择，不再传 `--again`、`--version` 等条件，避免重新读到第一批。每批提交后再继续，直到 `remaining=0`；不要把一次成功说成全部完成。批次有效期为两小时；过期时重新检查状态，重新提炼可缩小到具体版本。

## 主动维护与内置总结

用户明确要求修正、补充、合并或删除已有规则时，先读对应正文，再用 `update_workspace_memory` 提交最新 `expected_memory_revision` 及完整相关文件；可以省略 `batch_id`，此时不改变批注总结标记，不填写 `source_ids` / `ignored_sources`。不要仅为规避修订冲突而省略批次。

网页主题索引可“添加记忆”，详情中可“编辑记忆”，直接填写主题名称、英文 .md 文件名、描述和 Markdown 正文，无需模型连接。主题正文返回的 `manual_rules` 为尚无批注引用的规则：用户直接编写的人工偏好，以及与具体批注无关的通用规则；索引只返回数量 `manual_rule_count`，不输出这些正文。外部 Agent 合并时可保留其原文，不猜造批注引用；源自具体批注的新总结规则仍需真实来源。重命名和正文更新使用同一个记忆修订检查，文件名重名时不会覆盖其他主题。

网页自动沉淀按已保留版本触发，开关与模型由工作区拥有者设置。内置模型使用已有主题正文和当批批注，后台按输入容量缩小批次。外部 Agent 不需要内置配置。需要主动调用内置模型时，执行 `summarize-memory --workspace <工作区名称> --builtin [--model <模型ID>]`；对应 MCP 参数为 `use_builtin_model=true`。该操作排入后台队列，读取状态确认完成后再汇报；不将“已排队”当成“已总结”。自动任务用开启者自己的连接，主动调用用调用者自己的连接，不能借用其他用户的 API Key。

## 追溯引用与版本

正文中的 `[R001](#memory-R001)` 在网页显示为可点击上标，正文不嵌入问题和处理结果。MCP 用 `read_workspace_memory({workspace_name,reference_id:"R001"})`，skill 用 `memory --workspace <名称> --reference R001` 读取冻结的原批注、原文引用、处理结果/草稿、作者和时间及所属版本。`--file` 与 `--reference` 互斥。

C001 是工作区内唯一的批注编号，跨版本保持一致；内容或结果变化形成不同 R 引用。V001 是自动生成且不重排的保留版本号，V000 为原始导入。工作稿来源会明确标记为工作稿，不伪称已保留版本。标识只用于阅读、引用与追溯，编辑 API 的参数不增加别名。记忆引用不强制：只有确实源自具体批注的规则才必须带引用。`uncited_rules` 统计尚无引用且未标记为人工补充的规则；不得猜配，可用历史来源重新提炼补上真实引用。
