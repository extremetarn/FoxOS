// 写入服务的公开契约：存储集合、记录形状，以及项目、思维实验室和技术储备池工具的输入输出。
// 界面、MCP 与 Skill 都按这里的字段取名。修改字段前先通知对方。

/** 服务只依赖存储的这两个方法；Store 类在结构上满足它。 */
export interface Tx {
  get<T>(collection: string, key: string): T | undefined
  list<T>(collection: string): T[]
  put(collection: string, key: string, value: unknown): void
  putBlob(projectId: string, bytes: Uint8Array): string
  getBlob(projectId: string, sha256: string): Uint8Array | undefined
}
export interface Storage {
  transact<T>(fn: (tx: Tx) => T): T
  read?<T>(fn: (tx: Pick<Tx, 'get' | 'list' | 'getBlob'>) => T): T
}
export type Role = 'owner' | 'agent'
export interface Actor {
  id: string
  name: string
  role: Role
  projectIds: string[] | '*'
}
export interface ActorRef {
  id: string
  name: string
  role: Role
}

export type Level = '普通' | '内部' | '受限'
export type RecType = 'round' | 'node' | 'card' | 'idea' | 'report' | 'result'
export type ToolName = 'context' | 'register' | 'read' | 'attach' | 'write' | 'result' | 'labRead' | 'labWrite' | 'labPropose' | 'techSearch' | 'techRead' | 'techWrite'

// ── 集合与键 ────────────────────────────────────────────────
// projects     key = 项目编号，如 "P01"
// records      key = JSON.stringify([项目编号, 记录编号])       每条记录的当前头
// revisions    key = JSON.stringify([项目编号, 记录编号, 版次])   只追加，不改不删
// attachments  key = JSON.stringify([项目编号, sha256])          附件元数据，内容按内容识别
// modules      key = JSON.stringify([项目编号, 模块编号])          技术档案的模块，带卡片编号前缀
// events       key = JSON.stringify([项目编号, 序号])            事件台，只追加
// requests     key = JSON.stringify([操作者编号, 请求编号])        幂等账本
// counters     key = JSON.stringify([项目编号, 名称])              各类编号的流水号；项目流水号用 ["_", "project"]
// 以下是思维实验室。它不在任何项目下，不进事件台。
// labSubjects         key = JSON.stringify([题号])                  题头，题号形如 S-01
// labSubjectRevisions key = JSON.stringify([题号, 版次])             题面各版，只追加
// labRounds           key = JSON.stringify([题号, 轮次])             每一轮的当前头
// labRoundRevisions   key = JSON.stringify([题号, 轮次, 版次])        轮次各版，只追加
// labAttachments      key = JSON.stringify([上传者编号, sha256])      实验室证据的元数据，每个上传者对同一内容各记一条
// 以下是技术储备池。它不在任何项目下，不进事件台，池里不分级别。
// 卡号形如 T-1a2b3c4d，采用编号形如 U-1a2b3c4d，操作编号 op 是 16 位十六进制，都带随机部分，跨端唯一。
// techCards            key = JSON.stringify([卡号])                      卡头：当前版与并存的分支
// techRevisions        key = JSON.stringify([卡号, 操作编号])              卡片各版，按操作编号各存一份
// techRecords          key = JSON.stringify([操作编号])                    实现、验证与失败记录，只追加
// techAdoptions        key = JSON.stringify([采用编号])                    项目采用记录
// techVisits           key = JSON.stringify([采用编号, 操作编号])          采用后的回访，只追加
// _techExchange        key = "remote:" + 操作编号                          交换时记下哪些操作来自别的端
export const BUCKETS = {
  projects: 'projects',
  records: 'records',
  revisions: 'revisions',
  attachments: 'attachments',
  modules: 'modules',
  events: 'events',
  requests: 'requests',
  counters: 'counters',
  labSubjects: 'labSubjects',
  labSources: 'labSources',
  labSubjectRevisions: 'labSubjectRevisions',
  labRounds: 'labRounds',
  labRoundRevisions: 'labRoundRevisions',
  labAttachments: 'labAttachments',
  techCards: 'techCards',
  techRevisions: 'techRevisions',
  techRecords: 'techRecords',
  techAdoptions: 'techAdoptions',
  techVisits: 'techVisits',
  exchange: '_techExchange',
} as const
export const MAX_ATTACHMENT = 8 * 1024 * 1024
/** 实验室证据在 blobs 表里的存放范围。它不是项目编号，项目证据不会落在这里。 */
export const LAB_SCOPE = 'LAB'

export interface Project {
  id: string
  key: string
  title: string
  goal: string | null
  createdAt: string
  createdBy: ActorRef
  endpoint: 'workbench'
}

export interface RecordHead {
  projectId: string
  id: string
  type: RecType
  rev: number
  /** 稳定业务标识。同范围内相同标识复用同一编号；名称不作为合并依据。 */
  key: string | null
  roundId: string | null
  moduleId: string | null
  nodeId: string | null
  createdAt: string
  createdBy: ActorRef
  level: Level
  levelBy: ActorRef | null
  levelAt: string | null
  needsOwnerDecision: boolean
}

export interface Revision {
  projectId: string
  id: string
  type: RecType
  rev: number
  prevRev: number | null
  /** 本端接收时间。 */
  at: string
  /** 事件发生时间。无法确认时为 null。 */
  eventTime: string | null
  timeSource: 'server' | 'caller' | 'unknown'
  /** 经手人，由服务端从凭据识别。 */
  actor: ActorRef
  /** 决定人。需负责人决定的事项由负责人作出时记录。 */
  decidedBy: ActorRef | null
  /** 变更理由。追加修订时必填。 */
  reason: string | null
  level: Level | null
  endpoint: 'workbench'
  requestId: string | null
  code: string | null
  /** 类型字段，合并后的完整快照。 */
  fields: Fields
  /** 本版引用的证据附件编号。 */
  evidence: string[]
}

export interface Attachment {
  projectId: string
  id: string
  sha256: string
  name: string
  size: number
  mediaType: string | null
  note: string | null
  at: string
  eventTime: string | null
  actor: ActorRef
  requestId: string | null
  code: string | null
  endpoint: 'workbench'
}
/** 实验室证据的元数据。与项目附件分开存放，互不通用。每个上传者对同一内容各有一条，名称和备注互不可见。 */
export type LabAttachment = Omit<Attachment, 'projectId'>
/** 轮次引用的一份证据：内容摘要，以及经哪位上传者的记录引用。 */
export interface LabEvidenceRef {
  sha256: string
  by: string
}

export interface EventRow {
  projectId: string
  seq: number
  at: string
  eventTime: string | null
  actor: ActorRef
  kind: 'register' | 'write' | 'attach'
  type: RecType | 'module' | 'attachment' | 'project'
  id: string
  rev: number | null
  text: string
  requestId: string | null
  code: string | null
  endpoint: 'workbench'
}

export interface Module {
  projectId: string
  id: string
  key: string
  code: string
  title: string
  createdAt: string
  createdBy: ActorRef
}

export interface RequestEntry {
  actorId: string
  requestId: string
  code: string
  tool: ToolName
  hash: string
  status: 'done' | 'rejected'
  at: string
  projectId: string | null
  /** 成功时的回执，或被拒绝时的错误。 */
  outcome: unknown
}

// ── 类型字段 ────────────────────────────────────────────────
export type NodeStatus = 'plan' | 'doing' | 'done'
export interface NodeFields {
  title: string
  goal: string
  /** 完成条件。 */
  done: string
  status: NodeStatus
  /** 实际经过。 */
  work: string | null
  arts: string[]
  gap: string | null
  deps: string[]
  dates: string | null
}
export interface CardFields {
  /** 所属模块。建档后不能更换。 */
  moduleId: string
  /** 关联的流程节点。每一版记下当时关联的节点，没有为 null。 */
  nodeId: string | null
  title: string
  kind: string
  purpose: string
  constraint: string
  decision: 'adopted' | 'candidate'
  decide: string
  options: { name: string; cost: string }[]
  cost: string
  recheck: string
  impl: string | null
  env: string | null
  deploy: 'unknown'
  facts: { kind: 'fact' | 'guess' | 'advice'; text: string }[]
  algorithm: { io: string; steps: string[]; example: string; complexity: string; edge: string } | null
  /** 应测场景。验证状态由各场景的结果计算，不直接写。 */
  cases: { key: string; name: string }[]
  /** 关联的文件、目录或依赖清单，用于变化后提示复核。 */
  paths: string[]
  /** 关联的思维实验室题号与轮次。写入时由服务端钉住当时的版本。 */
  labRefs: LabRef[]
  /** 采用的技术储备卡与版次。写入时由服务端核对储备卡确有这一版。 */
  techRefs: TechRef[]
}
export type IdeaStep = '提出' | '分析' | '处理' | '落实' | '复用' | '重开'
export type IdeaStatus = '待答' | '试验中' | '已采纳' | '已落实' | '暂缓' | '不采纳'
export interface IdeaLink {
  type: 'project' | 'node' | 'card' | 'report'
  id: string
  /** 指向的修订。null 表示当时未指定。 */
  rev: number | null
}
export interface IdeaFields {
  text: string
  link: IdeaLink | null
  step: IdeaStep
  status: IdeaStatus
  note: string | null
}
export interface ReportFields {
  title: string
  goal: string
  result: string
  changes: string
  gaps: string
  decisionsNeeded: string
  /** 引用的记录与修订。写入时由服务端钉住当时的版本。 */
  refs: { id: string; rev: number | null }[]
}
export type Outcome = 'pass' | 'fail' | 'untested' | 'insufficient'
export interface ResultFields {
  cardId: string
  cardRev: number
  caseKey: string
  outcome: Outcome
  env: string | null
  note: string | null
}

export interface RoundFields {
  title: string
  goal: string | null
}
/** 修订里保存的类型字段，按记录类型对应其中一种。 */
export type Fields = RoundFields | NodeFields | CardFields | IdeaFields | ReportFields | ResultFields

// ── 思维实验室 ──────────────────────────────────────────────
// 跨项目的题与轮次。提题可绑定来源，但不得将项目私有内容带入题面视图。
export interface LabSource {
  subjectRev: number
  verified: boolean
  failed: boolean
  proofs: string[]
  projectId: string
  cardId: string
  cardRev: number
}
export interface LabProposalInput extends Pick<LabSource, 'projectId' | 'cardId' | 'cardRev'> {
  requestId: string
  eventTime?: string | null
  fields: Record<string, unknown>
}
export interface LabMaturity {
  count: number
  required: number
  status: string
  gaps: string[]
  projectCount: number
  rounds: number[]
  excluded: { round: number; reason: string }[]
}
/** 证据档位。由这一版的内容算出，不能手填。 */
export type LabTier = '推演' | '文献' | '实测'
export interface LabSubjectFields {
  title: string
  /** 情景。 */
  scenario: string
  /** 目标。 */
  goal: string
}
/** 题头。 */
export interface LabSubject {
  id: string
  source?: LabSource
  /** 稳定业务标识，负责人出题时给出；没有为 null。 */
  key: string | null
  rev: number
  /** 资料级别。轮次跟随它，范围受限的宿主只读得到普通级别的题。 */
  level: Level
  levelBy: ActorRef | null
  levelAt: string | null
  createdAt: string
  createdBy: ActorRef
  updatedAt: string
  /** 已经开到第几轮。没有轮次为 0。 */
  lastRound: number
}
export interface LabSubjectRevision {
  id: string
  rev: number
  prevRev: number | null
  at: string
  eventTime: string | null
  timeSource: 'server' | 'caller' | 'unknown'
  actor: ActorRef
  reason: string | null
  /** 这一版题面的资料级别。 */
  level: Level
  endpoint: 'workbench'
  requestId: string
  code: string
  fields: LabSubjectFields
}
export interface LabBaseline {
  name: string
  summary: string
  /** 出处。没有为 null。 */
  source: string | null
  complexity: string | null
}
export interface LabMetric {
  name: string
  /** 主流方案在同一条件下的取值。 */
  mainstream: string | null
  /** 我们的方案在同一条件下的取值。 */
  ours: string | null
  note: string | null
}
export interface LabLiterature {
  /** 文献出处。 */
  citation: string
  /** 它支持的论点。 */
  claim: string
}
export interface LabMeasurement {
  env: string
  /** 复现步骤。 */
  steps: string[]
  /** 数据，或数据所在的位置。 */
  data: string
  result: string
}
export interface LabRoundFields {
  scenario?: string | null
  criterion?: string | null
  excludes?: string | null
  verdict?: 'pass' | 'fail' | null
  title: string | null
  /** 限制与前提。 */
  limits: string | null
  /** 我们的方案。 */
  proposal: string
  complexity: string
  /** 主流方案。 */
  baselines: LabBaseline[]
  /** 指标对比。 */
  metrics: LabMetric[]
  counterexamples: string | null
  conclusion: string
  /** 适用范围。 */
  applies: string | null
  /** 缺口。档位不到实测时必填。 */
  gaps: string | null
  /** 推演依据。 */
  reasoning: string | null
  /** 文献依据。 */
  literature: LabLiterature[]
  /** 实测依据。 */
  measurement: LabMeasurement | null
}
export interface LabRound {
  id: string
  round: number
  rev: number
}
export interface LabRoundRevision {
  id: string
  round: number
  rev: number
  prevRev: number | null
  at: string
  eventTime: string | null
  timeSource: 'server' | 'caller' | 'unknown'
  actor: ActorRef
  reason: string | null
  /** 作答时题面的版本。题面之后改了，旧轮次仍能按原题回看。 */
  subjectRev: number
  endpoint: 'workbench'
  requestId: string
  code: string
  /** 合并后的完整快照。 */
  fields: LabRoundFields
  /** 本版引用的证据。 */
  evidence: LabEvidenceRef[]
}
/** 卡片对实验室的引用。rev 由服务端在写入时钉住，存下来的总是一个版本号。 */
export interface LabRef {
  id: string
  round: number
  rev: number
}
/** 引用的入参形状。rev 省略时取那一轮当时的最新版。 */
export type LabRefInput = Omit<LabRef, 'rev'> & { rev: number | null }
/** 读卡时给出的引用摘要。 */
export interface LabRefView {
  id: string
  title: string
  round: number
  rev: number
  tier: LabTier
}

// ── 计算结果 ────────────────────────────────────────────────
export type ValidationStatus = '验证通过' | '验证不通过' | '待验证' | '未测'
export interface CaseState {
  key: string
  name: string
  outcome: Outcome | null
  evidence: string[]
  at: string | null
}
export interface Validation {
  status: ValidationStatus
  /** 当前修订没有结果、旧修订有结果时为真，表示改动后需要复核。 */
  stale: boolean
  passed: number
  failed: number
  untested: number
  insufficient: number
  total: number
  cases: CaseState[]
}

// ── 六个工具 ────────────────────────────────────────────────
export interface RoundSummary {
  id: string
  number: number
  title: string
  goal: string | null
}
export interface ProjectSummary {
  id: string
  key: string
  title: string
  goal: string | null
  rounds: RoundSummary[]
  modules: { id: string; code: string; title: string }[]
  counts: { nodes: number; cards: number; ideas: number; reports: number; results: number; attachments: number }
  /** 本机项目内的记录与附件总数。 */
  onlyLocal: number
}
export interface ContextInput {
  projectId?: string
}
export interface ContextOutput {
  endpoint: 'workbench'
  actor: ActorRef
  /** 可写范围。* 表示全部项目。 */
  scope: string[] | '*'
  projects: ProjectSummary[]
  /** 传了 projectId，或只有一个可写项目时给出，后续调用沿用。 */
  bound: { projectId: string; roundId: string | null } | null
  canCreateProject: boolean
  hint: string
}

export type RegisterType = 'project' | 'round' | 'module' | 'node'
export interface RegisterInput {
  requestId: string
  type: RegisterType
  projectId?: string
  roundId?: string
  key: string
  title: string
  goal?: string
  /** 仅 module：卡片编号前缀，如 DB。 */
  code?: string
  /** 仅 node。 */
  done?: string
  deps?: string[]
  eventTime?: string | null
  level?: Level
}
export interface RegisterOutput {
  ok: true
  endpoint: 'workbench'
  onlyLocal: true
  requestId: string
  code: string
  at: string
  projectId: string
  type: RegisterType
  id: string
  /** false 表示同标识已存在，复用原编号，没有新写入。 */
  created: boolean
  rev: number | null
  number?: number
  replayed?: boolean
}

export interface RecordView {
  head: RecordHead
  fields: Fields
  at: string
  eventTime: string | null
  actor: ActorRef
  reason: string | null
  evidence: string[]
  validation?: Validation
}
export interface ReadInput {
  projectId?: string
  /** 给了编号就读一条记录；不给就列清单。 */
  id?: string
  rev?: number
  /** 列清单时按类型筛选：round、node、card、idea、report、result、module、attachment、event。 */
  type?: string
  roundId?: string
  /** 列清单时的关键字，匹配编号、标题和正文。 */
  q?: string
  /** 读一条记录时是否带全部修订。 */
  history?: boolean
  limit?: number
}
export interface ReadOutput {
  endpoint: 'workbench'
  project: { id: string; title: string }
  rounds: RoundSummary[]
  /** 读一条记录。 */
  record?: RecordHead
  /** 指定版本，不给 rev 时是当前版本。 */
  revision?: Revision
  current?: { rev: number }
  history?: { rev: number; at: string; eventTime: string | null; actor: ActorRef; reason: string | null; requestId: string | null; code: string | null }[]
  linked?: {
    ideas: RecordView[]
    results: RecordView[]
    evidence: Attachment[]
    /** 读流程节点时给出：当前挂在它下面的技术卡。 */
    cards?: RecordView[]
    /** 读带 labRefs 的技术卡时给出。读不到的题不出现，也不带正文。 */
    lab?: LabRefView[]
    /** 读带 techRefs 的技术卡时给出，只有储备卡的编号、版次和标题。 */
    tech?: TechRefView[]
  }
  validation?: Validation
  /** 列清单。 */
  items: (RecordView | Attachment | EventRow | Module)[]
  total: number
}

export interface AttachInput {
  requestId: string
  projectId?: string
  /** true 表示登记到思维实验室，这时不带 projectId。 */
  lab?: boolean
  name: string
  contentBase64: string
  /** 调用方已知的摘要，给了就核对。 */
  sha256?: string
  mediaType?: string
  note?: string
  eventTime?: string | null
}
export interface AttachOutput {
  ok: true
  endpoint: 'workbench'
  onlyLocal: true
  requestId: string
  code: string
  at: string
  /** 登记到实验室时为 null。 */
  projectId: string | null
  /** 登记到实验室时为 true。 */
  lab?: true
  attachmentId: string
  sha256: string
  name: string
  size: number
  /** true 表示同内容已登记过，复用原附件。 */
  duplicate: boolean
  replayed?: boolean
}

export type WriteType = 'node' | 'card' | 'idea' | 'report' | 'result'
export interface WriteInput {
  requestId: string
  projectId?: string
  type: WriteType
  /** 不给就新建；给了就在原记录上追加一版。 */
  id?: string
  /** 追加修订时必填，须等于当前版本。 */
  baseRev?: number
  roundId?: string
  /** 新建时的稳定业务标识，可省略。 */
  key?: string
  eventTime?: string | null
  level?: Level
  /** 追加修订时必填。 */
  reason?: string
  evidence?: string[]
  /** 类型字段。追加时与上一版合并，数组整体替换。 */
  fields: Record<string, unknown>
}
export interface WriteOutput {
  ok: true
  endpoint: 'workbench'
  onlyLocal: true
  requestId: string
  code: string
  at: string
  projectId: string
  id: string
  type: WriteType
  rev: number
  prevRev: number | null
  eventTime: string | null
  location: { projectId: string; id: string; rev: number }
  validation?: Validation
  replayed?: boolean
}

export interface ResultInput {
  requestId: string
}
export type ResultStatus = 'done' | 'rejected' | 'not_written'
export interface ResultOutput {
  endpoint: 'workbench'
  requestId: string
  /** done 已入库；rejected 被规则拒绝；not_written 服务端没有这次请求的记录。 */
  status: ResultStatus
  code?: string
  tool?: ToolName
  at?: string
  projectId?: string
  receipt?: unknown
  error?: unknown
  /** 沿用原请求编号重发是否有意义：只有 not_written 为 true。done 已入库；rejected 同内容会得到同样的拒绝。 */
  retryable: boolean
  next: string
}

// ── 思维实验室 ──────────────────────────────────────────────
export interface LabReadInput {
  /** 题号。不给就列题目。 */
  id?: string
  /** 给了就读这一轮。 */
  round?: number
  /** 指定版本。单独给时读题面的某一版。 */
  rev?: number
  /** 读题时带题面各版；读某一轮时带这一轮各版的清单。 */
  history?: boolean
  /** 列题目时的关键字，匹配题号、标题、情景和目标。 */
  q?: string
  limit?: number
}
export interface LabRoundSummary {
  round: number
  rev: number
  tier: LabTier
  at: string
  actor: ActorRef
}
export interface LabSubjectSummary {
  id: string
  title: string
  scenario: string
  goal: string
  level: Level
  rev: number
  /** 每一轮只给摘要。 */
  rounds: LabRoundSummary[]
}
/** 题面的某一版，默认当前版。 */
export interface LabSubjectView {
  id: string
  fromProject?: boolean
  source?: Pick<LabSource, 'projectId' | 'cardId' | 'cardRev'>
  key: string | null
  rev: number
  level: Level
  levelBy: ActorRef | null
  levelAt: string | null
  createdAt: string
  createdBy: ActorRef
  updatedAt: string
  lastRound: number
  /** 这一版题面的写入信息。 */
  at: string
  eventTime: string | null
  actor: ActorRef
  reason: string | null
  requestId: string
  code: string
  title: string
  scenario: string
  goal: string
}
export interface LabRoundView {
  id: string
  round: number
  rev: number
  prevRev: number | null
  subjectRev: number
  at: string
  eventTime: string | null
  actor: ActorRef
  reason: string | null
  tier: LabTier
  requestId: string
  code: string
  fields: LabRoundFields
  /** 引用证据的内容摘要，规范化后的引用，原样回传可以再次引用。 */
  evidence: string[]
}
export interface LabSubjectVersion {
  rev: number
  at: string
  eventTime: string | null
  actor: ActorRef
  reason: string | null
  requestId: string
  code: string
  /** 这一版的题面。 */
  fields: LabSubjectFields
}
export interface LabRoundVersion {
  rev: number
  at: string
  eventTime: string | null
  actor: ActorRef
  reason: string | null
  tier: LabTier
  requestId: string
  code: string
}
export interface LabReadOutput {
  /** 读取题面时按该版题面及各轮最新修订计算。 */
  maturity?: LabMaturity
  endpoint: 'workbench'
  /** 列题目：读得到的题。 */
  items: LabSubjectSummary[]
  total: number
  /** 读一道题或某一轮时的题面。 */
  subject?: LabSubjectView
  /** 读一道题时每一轮的最新版。 */
  rounds?: LabRoundView[]
  /** 读某一轮时的内容。 */
  round?: LabRoundView
  /** 读的是较早的版本时给出当前版本号。 */
  current?: { rev: number }
  /** 读题时是题面各版，读某一轮时是这一轮各版的清单。 */
  history?: (LabSubjectVersion | LabRoundVersion)[]
  /** 所读内容引用的证据元数据。 */
  evidence: LabAttachment[]
}
export type LabWriteType = 'subject' | 'round'
export interface LabWriteInput {
  requestId: string
  type: LabWriteType
  /** 题号。新建题时不给。 */
  id?: string
  /** 给了就修订这一轮；不给就新开一轮。 */
  round?: number
  /** 修订题面或某一轮时必填，须等于当前版本。 */
  baseRev?: number
  /** 新建题时的稳定业务标识，可省略。 */
  key?: string
  eventTime?: string | null
  /** 仅负责人改题面时可给。轮次跟随题的级别。 */
  level?: Level
  /** 修订时必填。 */
  reason?: string
  /** 仅 round。修订时不给表示沿用上一版的证据。 */
  evidence?: string[]
  /** 类型字段。修订时与上一版合并，数组整体替换。 */
  fields: Record<string, unknown>
}
export interface LabWriteOutput {
  hint?: string
  ok: true
  endpoint: 'workbench'
  onlyLocal: true
  requestId: string
  code: string
  at: string
  /** 实验室不在任何项目下。 */
  projectId: null
  id: string
  type: LabWriteType
  /** 新建或修改题面时为 null。 */
  round: number | null
  rev: number
  prevRev: number | null
  /** true 表示新建了题或新开了一轮；false 表示复用同标识的题，或修订了已有的内容。 */
  created: boolean
  /** 仅 round：这一版内容所在的档位。 */
  tier?: LabTier
  location: { id: string; round: number | null; rev: number }
  replayed?: boolean
}

// ── 技术储备池 ──────────────────────────────────────────────
// 跨项目的技术储备卡库，加专用的检索工具。不在任何项目下，不进事件台，池里不分级别。
// 每次写入是一个带跨端唯一编号的操作：同步时按编号合并，重试不增卡、不增版。
/** 储备卡的文字字段。十项都必填，没有结论的写「未测」和原因。修订时与上一版合并；这里只能写可共享的内容。 */
export interface TechFields {
  /** 一句话说明解决什么问题。 */
  title: string
  /** 要解决的问题。 */
  problem: string
  /** 适用情景。 */
  applies: string
  /** 禁用情景。 */
  excludes: string
  /** 环境要求。 */
  env: string
  /** 前置条件。 */
  preconditions: string
  /** 实现原理。 */
  principle: string
  /** 性能指标。 */
  metrics: string
  /** 横向对比。 */
  comparison: string
  /** 重新评估条件。 */
  recheck: string
}
/** 来源锚点：只存受控引用和可共享的说明，不复制原始项目或实验。 */
export interface TechOrigin {
  /** 作为研发依据的实验室题号、研发轮次和版次，入池时钉住。 */
  lab: { id: string; round: number; rev: number }[]
  /** 发起时原项目技术卡的具体版本。来源不在本机或无权核验时仍可用卡。 */
  project: { projectId: string; cardId: string; cardRev: number } | null
  /** 可共享的说明。 */
  note: string | null
}
/** 入池时记下的核验依据：当时服务算出的实验室成熟度。另一端同步时不拉取实验室原件。 */
export interface TechBasis {
  subject: string
  subjectRev: number
  count: number
  projectCount: number
  /** 计入的实验室轮次。 */
  rounds: number[]
}
export interface TechRevision {
  id: string
  rev: number
  prevRev: number | null
  /** 上一版的操作编号。版次号在两端各改时会重号，主线靠它认定；第 1 版为 null。 */
  parent: string | null
  /** 写下这一版的操作编号，也是它的存储键。 */
  op: string
  at: string
  eventTime: string | null
  timeSource: Revision['timeSource']
  actor: ActorRef
  /** 追加修订时必填。 */
  reason: string | null
  endpoint: 'workbench'
  requestId: string
  code: string
  fields: TechFields
  origin: TechOrigin
  /** 仅第 1 版。 */
  basis?: TechBasis
  /** 这一版收拢的并存分支的操作编号。 */
  resolves: string[]
}
/** 卡头。 */
export interface TechCard {
  id: string
  /** 当前版的版本号。 */
  rev: number
  /** 当前版的操作编号。 */
  head: string
  title: string
  createdAt: string
  createdBy: ActorRef
  updatedAt: string
  /** 两端在同一基准上各改各的：没有成为当前版的那些版本的操作编号，待裁决。 */
  pending: string[]
}
export type TechRecordKind = 'impl' | 'verify' | 'failure'
/** 储备卡某一版上的实现、验证或失败记录，只追加。 */
export interface TechRecord {
  /** 操作编号。 */
  id: string
  cardId: string
  /** 针对储备卡的哪一版。 */
  cardRev: number
  /** 那一版的操作编号。版次号可能重号，记录靠它钉到确切的一版。 */
  revOp: string
  kind: TechRecordKind
  /** 验证或失败记录针对的情景。 */
  scenario: string | null
  /** 判据。 */
  criterion: string | null
  verdict: 'pass' | 'fail' | null
  text: string
  /** 引用的实验室证据，只存附件编号或内容摘要，不带原件、名称和备注。 */
  evidence: string[]
  /** 仅复核通过的验证记录：这一条关闭了哪些暂停项（记录或回访的编号）。 */
  resolves: string[]
  at: string
  eventTime: string | null
  timeSource: Revision['timeSource']
  actor: ActorRef
  endpoint: 'workbench'
  requestId: string
  code: string
}
/** 项目采用储备卡时写的可共享概略。 */
export interface TechAdoptionFields {
  /** 项目概略。 */
  summary: string
  /** 实际场景。 */
  scenario: string
  /** 运行环境。 */
  env: string
  /** 使用规模。 */
  scale: string
  /** 采用理由。 */
  why: string
  /** 预期效果。 */
  expected: string
}
export type TechAdoptionStatus = 'pending' | 'confirmed' | 'partial' | 'counterexample' | 'dropped'
/** 项目实际采用某版储备卡的记录。只检索、打开或列为候选不计采用。 */
export interface TechAdoption {
  /** 采用编号。 */
  id: string
  /** 写下这条记录的操作编号。 */
  op: string
  cardId: string
  /** 实际采用的版次。 */
  cardRev: number
  /** 实际采用的那一版的操作编号。 */
  revOp: string
  /** 受控引用：固定引用了这一版储备卡的项目技术卡。 */
  project: { projectId: string; cardId: string; cardRev: number }
  fields: TechAdoptionFields
  /** 按最近一次回访得出；没有回访为 pending。 */
  status: TechAdoptionStatus
  at: string
  eventTime: string | null
  timeSource: Revision['timeSource']
  actor: ActorRef
  endpoint: 'workbench'
  requestId: string
  code: string
}
export type TechVisitOutcome = 'confirmed' | 'partial' | 'counterexample' | 'dropped'
/** 对一条采用记录的回访：实际效果与差异。补测与重试只追加回访，不增加采用次数。 */
export interface TechVisit {
  /** 操作编号。 */
  id: string
  adoptionId: string
  outcome: TechVisitOutcome
  /** 实际效果。 */
  actual: string
  /** 与预期或基线的差异。 */
  difference: string | null
  /** 缺陷表现。 */
  defect: string | null
  /** 证据与复现条件。 */
  reproduce: string | null
  at: string
  eventTime: string | null
  timeSource: Revision['timeSource']
  actor: ActorRef
  endpoint: 'workbench'
  requestId: string
  code: string
}
/** 项目技术卡对储备卡的引用。rev 与 op 由服务端核对并钉住，存下来的总是一个确切的版本。 */
export interface TechRef {
  id: string
  rev: number
  /** 那一版的操作编号。 */
  op: string
}
/** 引用的入参形状。op 省略时取当前版或主线上的那一份；这一版并存两份时必须给出。 */
export type TechRefInput = Omit<TechRef, 'op'> & { op?: string }
/** 读项目技术卡时给出的引用摘要。不带储备卡正文。 */
export interface TechRefView {
  id: string
  rev: number
  op: string
  title: string
  /** 这一版之后仍有未关闭的暂停项。 */
  paused?: true
}
/** 交换包里的一行不带请求编号、回执编号，也不带经手人的编号与名称：这些是本端的事，只留角色。 */
export type PackActor = Pick<ActorRef, 'role'>
export type TechPackRevision = Omit<TechRevision, 'requestId' | 'code' | 'actor'> & { actor: PackActor }
export type TechPackRecord = Omit<TechRecord, 'requestId' | 'code' | 'actor'> & { actor: PackActor }
export type TechPackAdoption = Omit<TechAdoption, 'requestId' | 'code' | 'actor'> & { actor: PackActor }
export type TechPackVisit = Omit<TechVisit, 'requestId' | 'code' | 'actor'> & { actor: PackActor }
/** 两端交换用的一包内容。只含池里的可共享内容，不含实验室或项目的原件。 */
export interface TechPack {
  format: 1
  revisions: TechPackRevision[]
  records: TechPackRecord[]
  adoptions: TechPackAdoption[]
  visits: TechPackVisit[]
}
/** 导入一包后的结果。added 是本端原来没有的操作，known 是本端已有的同一操作。 */
export interface TechImportReport {
  format: 1
  added: { revisions: number; records: number; adoptions: number; visits: number }
  known: { revisions: number; records: number; adoptions: number; visits: number }
  /** 当前版往前走的卡：从哪一版到哪一版。 */
  heads: { id: string; from: number; to: number }[]
  /** 导入后仍有并存待裁决版本的卡。 */
  pending: { id: string; rev: number; ops: string[] }[]
}
/** 卡的暂停状态。 */
export interface TechPaused {
  paused: boolean
  open: { id: string; kind: TechRecordKind | 'visit'; rev: number; scenario: string | null; at: string }[]
}

export interface TechSearchInput {
  /** 要解决的问题或关键字，必填。 */
  query: string
  /** 运行环境。 */
  env?: string
  /** 硬约束。 */
  constraints?: string[]
  /** 目标。 */
  goals?: string[]
  /** 每页条数，默认 3，最多 10。 */
  limit?: number
  cursor?: string
  /** 为真时连暂停推荐的卡一起列出。 */
  includePaused?: boolean
}
export interface TechItem {
  id: string
  rev: number
  title: string
  /** 一句话命中理由。 */
  why: string
  /** 关键限制：禁用情景的第一句。 */
  limit: string | null
  /** 依据的类型：实验室实测、项目实践，或只有推演。 */
  evidence: '实测' | '实践' | '推演'
  /** 上次复核时间。 */
  checkedAt: string | null
  /** 给出的硬约束里卡片没有提到的，待核实。 */
  unknown: string[]
  /** 暂停推荐中。 */
  paused?: true
}
export interface TechSearchOutput {
  endpoint: 'workbench'
  items: TechItem[]
  /** 符合条件的卡总数。 */
  total: number
  nextCursor?: string
  /** 没有命中时的一句说明：池里没有卡、条件落在禁用情景里，或关键字区分不出来。 */
  message?: string
}
export type TechSection = 'overview' | 'principle' | 'comparison' | 'metrics' | 'env' | 'records' | 'source' | 'feedback' | 'history'
export interface TechReadInput {
  id: string
  /** 读哪一版，不自动跳到最新版。 */
  rev: number
  /** 这一版有两份并存时的操作编号。不给时读当前版上的那一版，其次是主线上的那一版。 */
  op?: string
  section: TechSection
  cursor?: string
}
export interface TechReadOutput {
  endpoint: 'workbench'
  id: string
  rev: number
  /** 读的是哪一份版本的操作编号。 */
  op: string
  section: TechSection
  /** 读的不是当前版时给出当前版本号。 */
  current?: { rev: number }
  /** 按段落不同：文字段是 { parts, more? }，清单段是 { total, items }，来源是一个对象。 */
  data: unknown
  nextCursor?: string
}
export type TechWriteType = 'card' | 'record' | 'adopt' | 'visit'
export interface TechWriteInput {
  requestId: string
  /** card 新建或修订储备卡；record 追加实现、验证或失败记录；adopt 登记项目采用；visit 对采用记录回访。 */
  type: TechWriteType
  /** 卡号。新建储备卡时不给，其余必填。 */
  id?: string
  /** 修订储备卡时必填，须等于当前版本。 */
  baseRev?: number
  /** 修订储备卡时必填。 */
  reason?: string
  /** 新建储备卡时必填：作为研发依据的实验室题号。 */
  subject?: string
  /** record 与 adopt 必填：针对或采用储备卡的哪一版。 */
  cardRev?: number
  /** record 与 adopt 可给：这一版有两份并存时，指明是哪一份的操作编号。 */
  op?: string
  /** adopt 必填：固定引用了这一版储备卡的项目编号。 */
  projectId?: string
  /** adopt 可给：实际采用它的项目技术卡及其当前版。同一项目里有多张卡引用时不猜，必须指明。 */
  projectCard?: { id: string; rev: number }
  /** visit 必填：采用编号。 */
  adoptionId?: string
  /** 修订储备卡时可给：这一版收拢的并存版本的操作编号。复核通过的验证记录必给：要关闭的暂停项编号。 */
  resolves?: string[]
  eventTime?: string | null
  /** 仅 record：实验室证据的附件编号或 sha256。 */
  evidence?: string[]
  /** 类型字段，按 type 对应一种。修订储备卡时与上一版合并。 */
  fields: Record<string, unknown>
}
export interface TechWriteOutput {
  ok: true
  endpoint: 'workbench'
  onlyLocal: true
  requestId: string
  code: string
  at: string
  /** 技术池不在任何项目下；只有 adopt 带发起采用的项目。 */
  projectId: string | null
  type: TechWriteType
  /** 卡号、记录编号、采用编号或回访编号。 */
  id: string
  /** card：这一版的版本号；record 与 adopt：针对或采用的储备卡版次；visit：null。 */
  rev: number | null
  prevRev: number | null
  /** false 表示复用了已有的卡或采用，没有新写入。 */
  created: boolean
  hint?: string
  /** card：这张卡当前并存待裁决的版本数。 */
  pending?: number
  /** 写完之后这张卡仍在暂停推荐。 */
  paused?: true
  location: { id: string; rev: number | null }
  replayed?: boolean
}

export type ToolInput = ContextInput | RegisterInput | ReadInput | AttachInput | WriteInput | ResultInput | LabReadInput | LabWriteInput | LabProposalInput | TechSearchInput | TechReadInput | TechWriteInput
export type ToolOutput = ContextOutput | RegisterOutput | ReadOutput | AttachOutput | WriteOutput | ResultOutput | LabReadOutput | LabWriteOutput | TechSearchOutput | TechReadOutput | TechWriteOutput
export type ToolHandler<I, O> = (tx: Tx, actor: Actor, input: I, ctx: CallContext) => O
export interface CallContext {
  /** 本端接收时间。同一次调用里不变。 */
  now: () => string
  /** 本次请求的回执编号，如 W-31。只读工具为空串。 */
  code: string
  /** 工具定位到的项目。账本用它标注请求的归属。 */
  projectId: string | null
}
