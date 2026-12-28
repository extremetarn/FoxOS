# 本机 MCP 操作示例

调用时按工具实际声明组装参数。以下示例仅用于理解顺序，不在真实项目试写。将示例编号换成真实返回值，每次独立写入都生成新的请求编号。省略 eventTime 代表当下操作，已知过去时间传带时区的 ISO 8601 时间，未知传 null。level 可取普通、内部、受限。

## 定位和登记

先调用 context，参数为 `{}`。若已确定编号可传 `{"projectId":"P01"}`。在 projects 中核对轮次和模块。按需用 read 查项目记录，例如 `{"projectId":"P01","type":"node","roundId":"R01","q":"存储"}`。清单可筛选 round、node、module、card、idea、result、report、attachment、event。total 大于返回条数时，不据此断定某项不存在。

缺少的对象用 register 依次建立。每行单独调用一次。只有负责人明确允许才新建项目。

```jsonl
{"requestId":"demo-01","type":"project","key":"docs-sandbox","title":"离线档案试验"}
{"requestId":"demo-02","type":"round","projectId":"P01","key":"first","title":"首轮验证"}
{"requestId":"demo-03","type":"module","projectId":"P01","key":"store","code":"DB","title":"本机存储"}
{"requestId":"demo-04","type":"node","projectId":"P01","roundId":"R01","key":"local-db","title":"数据库开发","goal":"重启后仍可读","done":"核对原修订和附件","deps":[],"eventTime":null}
```

created 为 false 时核对原编号，禁止按名称擅自合并。节点进展用 write 追加，fields 可含 status、work、arts、gap 和 deps。助手只写 plan 或 doing，完成由负责人确认。

## 选型和追问

旧卡缺少 choice 时，只补实现或证据可以带 id、baseRev、reason，传 `"fields":{"impl":"核实后的实现说明"}` 或 `"fields":{}` 与 evidence。要补录技术名，请像新卡一样明确提交本节点和全套选型字段。不要只添一个名称继续使用旧版的整段说明。

先用 read 查 `{"projectId":"P01","type":"node","roundId":"R01"}`，再查 `{"projectId":"P01","id":"N01"}`。核对节点目标与 linked.cards。下面用 write 对本机存储引擎做一次选择。节点“数据库开发”上还可单独决定日志模式，不能将两项打包为“存储模块”。

- nodeId 必须指向同轮流程节点。moduleId 只作分类。kind 写具体类别，例如关系数据库、通信协议或图算法。choice 只写一个具体名称，最长 80 字。省略 title，标题由 choice 生成，不附加副标题。特性及其取舍写进 decide。
- 同一节点已有相同技术和相同问题时，先读返回的卡号，按原卡追加修订。相同技术在不同节点或解决不同问题时，可以分别记录。
- purpose、constraint、decide 分别写问题、约束和选择理由。options 列出同一问题的不同备选，cost 逐项说明未选原因。仅当确无替代时传 `"options":[]` 和 noAlternativeReason 说明客观依据。改回有备选时同时传 `"noAlternativeReason":null`。
- 卡片顶层的 cost 写所选技术的代价，recheck 写具体的复评触发条件。cases 至少一个可核验场景。算法卡另附 algorithm，含 io、steps 字符串数组、example、complexity、edge。重大替换在 fields 传 needsOwnerDecision 为 true，在负责人决定前保持 candidate。
- 同一问题更换技术时带 id、baseRev、reason，明确重填 choice、decision、decide、cost、recheck、cases 以及备选或唯一依据。重查前一版的实现、引用和适用性。只补实现时单独传 impl。每次写完回读新版本，并从节点 linked.cards 确认归属。

```json
{"requestId":"demo-05","projectId":"P01","roundId":"R01","type":"card","level":"内部","fields":{"moduleId":"M01","nodeId":"N01","choice":"SQLite","kind":"关系数据库","purpose":"如何保证本机修订和回执同时落盘？","constraint":"离线运行，不安装额外数据库服务","decision":"candidate","decide":"SQLite 在应用进程中执行事务，修订与回执可一起提交或回滚。","options":[{"name":"JSON 文件","cost":"要自行实现跨文件的一致性与崩溃恢复"}],"cost":"并发写入需要排队","recheck":"出现持续写锁超时或需要跨主机写入时重评","cases":[{"key":"restart","name":"提交后立即重启，核对修订和回执是否同时存在"}],"paths":["src/store.ts"]}}
```

用 read 读取 `{"projectId":"P01","id":"DB-01","rev":1,"history":true}`，核对 current.rev 和 revision.rev。以下 write 各自独立，先确定原想法是否已存在。新想法必须有来源，针对整个项目时传 `"link":{"type":"project","id":"P01"}`，针对具体记录时带上编号和当时的版次。历史原话不能覆盖。

```jsonl
{"requestId":"demo-06","projectId":"P01","type":"idea","fields":{"text":"重启时如何确认写完了？","link":{"type":"card","id":"DB-01","rev":1}}}
{"requestId":"demo-07","projectId":"P01","type":"card","id":"DB-01","baseRev":1,"reason":"补充恢复条件","fields":{"impl":"将记录、事件和回执放在同一事务，重启后按请求号回查。"}}
{"requestId":"demo-08","projectId":"P01","type":"idea","id":"I-01","baseRev":1,"reason":"回应恢复问题","fields":{"step":"分析","note":"DB-01 第 2 版新增事务说明，重启验证尚未完成。"}}
```

## 证据与报告

调用 attach 前确认授权，传 requestId、projectId、name、contentBase64 和可选 sha256、mediaType、note。文件上限为 8 MiB，宿主可能另有限制。不要上传私钥、令牌或真实敏感日志。校验失败就停止依赖该附件的写入。使用返回的 attachmentId 组成 evidence 数组。

下例假设试验确实失败，仅演示登记方法。使用 write 写实测结果和报告，成功必须有 evidence，未测用 untested，证据不足用 insufficient 并说明缺口。服务根据每个修订上各场景的最新实测计算汇总。

```jsonl
{"requestId":"demo-09","projectId":"P01","type":"result","fields":{"cardId":"DB-01","cardRev":2,"caseKey":"restart","outcome":"fail","env":"隔离测试目录，Node 24","note":"重启后未查到原记录"}}
{"requestId":"demo-10","projectId":"P01","roundId":"R01","type":"report","fields":{"title":"本机回查","goal":"重启可读","result":"重启回查失败","changes":"补充事务约束","gaps":"缺少中断位置证据","decisionsNeeded":"暂无","refs":[{"id":"DB-01","rev":2},{"id":"V-01","rev":1}]}}
```

## 中断后的动作

- 回执丢失用 result 查 `{"requestId":"demo-07"}`。只有 not_written 时可原号原参数重发。若 07 成功、08 失败，回查 I-01 后只补答复。
- STALE_BASE 时回读当前版，确认仍适用后用新请求编号、更新后的基准和原因追加。有分歧时先请参与者确认。
- MISSING_EVIDENCE 时先核对项目和证据授权，补齐附件后检查技术卡的当前版本，再换新请求编号提交。已经入账的拒绝会按原号重放，补件后仍不能复用该编号。
- NEEDS_OWNER、LEVEL_LOCKED 或 FORBIDDEN 时报告所需的负责人操作。没有凭据或凭据已吊销时停止，不尝试替换身份。
- 返回工具缺失、参数不合法或找不到项目时，不宣称已保存。只向用户索取不能从授权上下文取得的最少信息。

## 项目提炼情景

在已获准且未受限的项目中读取技术卡，核对普通级别、当前版次和可共享范围。用 labPropose 将可复用的新方法提炼为情景。只填重新表述的通用问题，不复制项目原文。下例假设隔离库另有一张普通级别的 DB-02。上文的 DB-01 是内部资料，禁止为提题而降级。

```json
{
  "requestId":"lab-demo-propose",
  "projectId":"P01",
  "cardId":"DB-02",
  "cardRev":1,
  "fields":{
    "title":"中断写入后的恢复",
    "scenario":"离线工具在一次写入中同时保存正文和附件，保存期间可能退出。",
    "goal":"重启后，正文和附件要么同时可读，要么都未生效。"
  }
}
```

从回执取得实际题号，用 labRead 核对情景。同一项目同一张卡复用题号。created 为 false 时查看 hint 和原题，不能声称改了题面。卡片换版、情景或目标改变后，先确认方法仍一致，再按现有题面原文和技术卡当前版重新提炼。题面修改仍由负责人进行。超时先查 result，重试使用同一请求编号和原内容。

## 思维实验室

使用 labRead、labWrite 和实验室的 attach 时省略 projectId。按题号查阅不依赖项目。普通题对本机获准宿主可见，内部、受限题仅对负责人及获全部项目授权的宿主可见。助手可从项目提炼情景，不通过 labWrite 新建或修改题面。

- 用 labRead 传 `{"id":"S-01","history":true}` 回看原题和已有轮次。只查一轮时传 `{"id":"S-01","round":1,"rev":2}`。不传 round 的 rev 指题面版本。查目录可传 q 和 limit，注意 total。
- 用 labWrite 提交一轮。下方是隔离示例，实验须使用已确认的实际题号。保存前再次核对题面版本和已登记轮次。新轮由服务分配轮号，修订同一轮时加 round、baseRev、reason，fields 可只写有变动的字段。未传 evidence 沿用原证据，显式空数组才清空。

```json
{
  "type":"round","id":"S-01","requestId":"lab-demo-first",
  "fields":{
    "title":"保留事件首次出现的顺序",
    "limits":"相等规则一致，可容纳所有不同项。",
    "proposal":"按输入顺序扫描，用集合记录已出现的项，第一次出现时输出。",
    "complexity":"平均时间 O(n)，额外空间 O(k)，k 为不同项数。",
    "baselines":[{"name":"逐项扫描","summary":"在已输出序列中逐个查找。","complexity":"最坏时间 O(n²)。"}],
    "metrics":[{"name":"最坏比较次数的增长","mainstream":"可达二次增长","ours":"依赖集合实现","note":"推演，未计时"}],
    "reasoning":"每个新项只在首次出现时输出。",
    "counterexamples":"全部相同时线性扫描很短，集合可能没有优势。",
    "conclusion":"预计可减少不同项很多时的重复查找。",
    "applies":"可容纳所有不同项的输入。",
    "gaps":"未测内存、耗时与真实数据分布。"
  }
}
```

文献依据用 literature 数组，每条含 citation 和 claim，基线注明 source。实测需有基线、至少一项同时填有 mainstream 和 ours 的指标、完整 measurement 和已登记证据。measurement 包含 env、steps 字符串数组、data、result。使用 attach 传 lab 为 true、唯一 requestId、name 和标准 Base64 的 contentBase64，单件上限 8 MiB。核对回执的 attachmentId 与 sha256，轮次顶层 evidence 引用实验室证据。服务计算 tier。没有达到实测时 gaps 必填。实测只说明存在对照材料，不自动判定方案获胜。

### 技术成熟度

- 每轮实测在 fields 写 scenario（相较原题改变了什么，不填表示原情景）、criterion（明确可复核的通过判据）、verdict（实际达到判据为 pass，未达到为 fail）、applies（适用条件）、excludes（禁用情景）。在 counterexamples 保留失败与反例。样本的有效差异写入 measurement.data。无法判定时不要填 pass。
- 用 labRead 按题号查 maturity。count 为不同情景数，required 为最低数量，projectCount 为项目贡献，rounds 为计入的轮次，excluded 逐轮解释未计入原因。结合 status 和 gaps 复核。相同情景和目标下每轮只看最新修订。只调级别或题名时保留原进度，改变情景或目标后按新条件计算。
- 同一项目卡全项验证通过算 1 个情景，卡片改版后需重新提炼。原情景重放、同一数据换标签或重复证据不多计。每轮请提交该情景独立的运行证据。若混入已计数轮次或来源项目的同一份证据，该轮不增加情景数。
- 同一方法保持方案和适用、禁用条件表述一致。不同方案不能拼数。发现失败、边界矛盾或未覆盖的约束时如实保留，复核后再下结论。系统检查材料的一致性，不能判断文字改写是否代表真正不同的情景。满 3 个情景仍须复核。

项目技术卡的 fields 可加 `"labRefs":[{"id":"S-01","round":1,"rev":2}]`。省略 rev 时服务固定为当时的版本。不要将项目附件当作实验室附件，也不要在实验室写入项目内部来源。

## 技术储备池

先核对 context。技术池凭据的 scope 是空数组，只列 context、result、techSearch、techRead、techWrite。它能独立检索、修订和追加实现说明，不授予项目、命题和附件权限。池内不分级别，所有文字必须可共享。隐去项目名、路径、凭据、原始样本及业务细节。

### 检索与按需展开

用 techSearch 检索本机技术池。query 和 category 至少提供一个，同时提供时取交集。category 传「全部」可从 categoryCounts 查看命中范围内各分类的卡数。一张卡可属于多个分类，不能将各项相加当作总数。可用分类名以工具枚举为准，传「未分类」可查询没有命中分类词的卡。env 为环境描述，constraints 和 goals 为字符串数组。先读首批，默认至多 3 条，最多 10 条，整页不超过 4 KiB。unknown 需单独核实。无合格项时说明缺口。只有追查反例时才传 includePaused 为 true。

```json
{
  "query": "去重",
  "env": "Node.js 24",
  "constraints": ["保留首次出现的顺序"],
  "goals": ["降低重复查找成本"]
}
```

用 techRead 展开一个版本的一段，整页不超过 8 KiB。示例编号须替换为实际结果。同号并存时加 op 指明版本的操作编号。current 提示有新版时仍按原版解释。

```json
{
  "id": "T-01234567",
  "rev": 1,
  "section": "metrics"
}
```

可选段落为 overview（问题、适用和禁用）、env（环境和前置条件）、principle、comparison、metrics、records（实现与验证）、source（入池依据）、feedback（实践）和 history（版次与操作编号）。两种工具都只返回一份 JSON 文本。需要更多时保留原查询参数，将 nextCursor 作为 cursor 传入。文字在 data.parts，清单在 data.items。同一条记录跨页时，按记录编号和 parts 内的字段名依次拼接。不要跨卡、跨版本或换段沿用游标。没有 nextCursor 就停止。项目卡引用同号并存版本时，techRefs 中也要传 op。

### 写入与回访

techWrite 每次带独立 requestId、type 和 fields。requestId 可用 UUID，最多 128 字符，只用英文字母、数字、点、下划线、连字符和冒号。用 result 核对回执，再按卡号和确切版次用 techRead 回读。以下字段名在 fields 内，标明顶层的除外。

- **card 收录**　顶层传 subject，省略 id。先读 labRead 的 maturity，核对至少 3 个不同情景的判据、结果和独立证据，检查边界一致。填写 title、problem、applies、excludes、env、preconditions、principle、metrics、comparison、recheck。性能数字注明版本、硬件、规模、并发、单位和测法，未测说明原因。服务负责钉住来源。不直接提交项目实测代替实验室。
- **card 修订**　顶层传 id、baseRev、reason，fields 只写改动。基准过期先回读。有并存版本时，在 reason 记录比较和选择的理由并以顶层 resolves 指明收拢的操作编号。
- **record**　顶层传 id、cardRev，同号并存时加 op。kind 为 impl 时写 text。verify 或 failure 另写 scenario、criterion 和 verdict，失败用 fail。通过用 pass，顶层 evidence 至少引用一份可核验的实验室证据。复核时顶层 resolves 列出本次已核实的暂停项编号。只改标题不能消除反例。
- **adopt**　先在项目技术卡用 `"techRefs":[{"id":"T-01234567","rev":1}]` 固定版本。确认实际采用后，顶层传 id、cardRev、projectId 和 projectCard（项目技术卡的 id、rev），填写 summary、scenario、env、scale、why、expected。保留返回的采用编号。只浏览或列为备选不登记。
- **visit**　顶层使用原 adoptionId。填写 actual 和 outcome。confirmed 表示符合预期，partial 须写 difference，counterexample 须写 defect 并回实验室复核，dropped 表示弃用。reproduce 记录可共享的复现条件与证据。补测追加回访，沿用同一采用编号。

文件导出和合并只在本机界面操作。写入回执只确认本机保存成功。
