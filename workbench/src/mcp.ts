import { categories } from './service/pool-category.ts'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { zodToJsonSchema } from 'zod-to-json-schema'
import { authenticate } from './auth.ts'
import { Store, MAX_BLOB } from './store.ts'
import { call, canUseTool } from './service.ts'
import { ServiceError } from './service/errors.ts'
import { MAX_CHOICE_LENGTH } from './service/selection.ts'
import type { ToolName } from './service/types.ts'

// The transport owns stdout. Neither requests, file contents nor credentials go to logs.
const token = process.env.FOXOS_TOKEN ?? ''
delete process.env.FOXOS_TOKEN
const db = new Store()
const server = new Server({ name: 'foxos', version: '0.2.0' }, { capabilities: { tools: {} } })
const registry = new Map<string, { name: ToolName; tool: Tool; schema: z.ZodTypeAny }>()
const id = z.string().min(1).max(128)
const rev = z.number().int().positive()
const projectId = id.optional().describe('来自 context 的项目编号；同名项目须核实编号')
const requestId = id.describe('一次操作一个唯一编号。断线重试使用原号与原参数')
const eventTime = z
  .string()
  .datetime({ offset: true })
  .nullable()
  .optional()
  .describe('带时区的发生时间；未知传 null；实时操作可省略')
const level = z.enum(['普通', '内部', '受限']).optional()
const key = z.string().min(1).max(80).describe('上级范围内稳定的业务标识，不能只靠标题合并')
const str = z.string()
const ref = z.object({ id, rev: rev.nullable().optional() }).strict()
const subjectId = z.string().regex(/^S-\d{2,}$/)
const labRef = z.object({ id: subjectId, round: rev, rev: rev.optional() }).strict()
const fields = z
  .object({
    title: str.describe('技术卡省略此项，标题只取 choice，技术特性写入 decide。'),
    goal: str,
    done: str,
    status: str,
    work: str.nullable(),
    arts: z.array(str),
    gap: str.nullable(),
    deps: z.array(id),
    dates: str.nullable(),
    moduleId: id.describe('技术卡的归档模块，仅用于分类与编号。'),
    nodeId: id.describe('新卡必填。先读本轮流程节点及其关联卡，每个节点可有多项独立选型。'),
    choice: str.max(MAX_CHOICE_LENGTH).describe('唯一拟选或已选的技术、协议、算法或方法名。独立的选择分卡，同节点同名同问题修订原卡。换技术时重填 decision、decide、cost、recheck、cases 与对照，原实现和引用不自动沿用。'),
    kind: str.describe('具体技术类别，例如关系数据库、传输协议、图算法。不可笼统写技术、架构决策或其他。'),
    purpose: str.describe('在该节点需要解决的一个具体技术问题。'),
    constraint: str.describe('影响这次取舍的硬性条件，例如版本、资源、延迟上限。不要复制节点目标。'),
    decision: z.enum(['candidate', 'adopted']).describe('规划中的方案用 candidate，实际采用后才用 adopted。'),
    decide: str.describe('说明为何在上述约束下选择 choice，比较备选方案。实现经过写 impl。'),
    options: z.array(z.object({ name: str, cost: str }).strict()).describe('同一问题的其他可行方案与各自未选原因。无替代时传 [] 并填 noAlternativeReason。'),
    noAlternativeReason: str.nullable().describe('仅在没有其他可行方案时说明客观限制及依据。有备选时省略，修订可用 null 清空。'),
    cost: str.describe('选择此方案付出的代价或限制。'),
    recheck: str.describe('需要重新选型的具体触发条件。'),
    impl: str.nullable(),
    env: str.nullable(),
    facts: z.array(z.object({ kind: z.enum(['fact', 'guess', 'advice']), text: str }).strict()),
    algorithm: z
      .object({ io: str, steps: z.array(str), example: str, complexity: str, edge: str })
      .strict()
      .nullable(),
    cases: z.array(z.object({ key: id, name: str }).strict()).describe('至少一个可验证该选型的场景，实测结果另用 result 记录。'),
    paths: z.array(str),
    text: str,
    link: ref.extend({ type: z.enum(['project', 'node', 'card', 'report']) }).nullable(),
    step: z.enum(['提出', '分析', '处理', '落实', '复用', '重开']),
    note: str.nullable(),
    result: str,
    changes: str,
    gaps: str,
    decisionsNeeded: str,
    refs: z.array(ref),
    techRefs: z
      .array(z.object({ id, rev, op: id.optional() }).strict())
      .describe('固定引用技术储备卡的确切版本。仅引用不记为实际采用。'),
    labRefs: z.array(labRef).describe('技术卡固定引用实验轮次。未传 rev 时固定为当时的版本。'),
    cardId: id,
    cardRev: rev,
    caseKey: id,
    outcome: z.enum(['pass', 'fail', 'untested', 'insufficient']),
    needsOwnerDecision: z.boolean(),
  })
  .partial()
  .strict()

function reply(data: object, isError = false): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: { ...data }, isError }
}
function execute(name: string, input: unknown): CallToolResult {
  try {
    const actor = authenticate(db, token)
    if (!actor)
      throw new ServiceError('UNAUTHENTICATED', '本机宿主未授权或凭据已吊销。', {
        next: '请负责人在项目设置中签发本机凭据。',
      })
    const entry = registry.get(name)
    if (!entry)
      throw new ServiceError('UNKNOWN_TOOL', '没有这个本机工具。', {
        next: '请重新列出可用工具。请在本机设置中管理宿主授权。',
      })
    // Parse the advertised schema here so even malformed arguments get recovery instructions.
    const parsed = entry.schema.safeParse(input)
    if (!parsed.success) {
      const issues = parsed.error.issues
      const denied = issues.some((e) => e.code === 'unrecognized_keys')
      const paths = issues.flatMap((e) =>
        e.code === 'unrecognized_keys'
          ? e.keys.map((key) => [...e.path, key].join('.'))
          : [e.path.join('.') || 'arguments'],
      )
      throw new ServiceError(
        denied ? 'FORBIDDEN_FIELD' : 'NEEDS_INPUT',
        denied
          ? '含未声明字段。身份与权限由工作台管理，验证汇总由服务计算。'
          : '请核对缺少或格式不符的参数。',
        {
          fields: [...new Set(paths)],
          next: denied
            ? '移除未声明字段，核对原请求结果后用新编号发送。'
            : paths.includes('eventTime')
              ? '请提供带时区的 ISO 8601 时间，发生时间未知时传 null。'
              : '对照工具声明补齐或修正字段。本次未进入写入服务。',
        },
      )
    }
    return reply(call(db, actor, entry.name, parsed.data))
  } catch (err) {
    if (err instanceof ServiceError) {
      const error = err.toJSON()
      error.next ??= '核对当前宿主权限、项目编号和参数后再操作。'
      return reply({ ok: false, error }, true)
    }
    return reply(
      {
        ok: false,
        error: {
          code: 'LOCAL_FAILURE',
          state: '待确认',
          message: '无法确认本机操作。',
          next: '检查工作台存储，再用 result 查询原请求。',
          retryable: true,
        },
      },
      true,
    )
  }
}

function expose<T extends z.ZodRawShape>(
  name: ToolName,
  description: string,
  shape: T,
  readOnlyHint = false,
) {
  const schema = z.object(shape).strict()
  registry.set(name, {
    name,
    schema,
    tool: {
      name,
      description,
      inputSchema: zodToJsonSchema(schema, {
        strictUnions: true,
        pipeStrategy: 'input',
      }) as Tool['inputSchema'],
      annotations: { readOnlyHint, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    },
  })
}
expose(
  'context',
  '先查本机身份、项目范围、轮次和模块。多项目时按编号选择，不能凭名称猜测。',
  { projectId },
  true,
)
expose('register', '登记项目、轮次、模块或流程节点。模块需要 code，节点需要完成条件 done；复用稳定 key。', {
  requestId,
  projectId,
  type: z.enum(['project', 'round', 'module', 'node']),
  roundId: id.optional(),
  key,
  title: str.min(1).max(200),
  goal: str.optional(),
  code: str.optional(),
  done: str.optional(),
  deps: z.array(id).optional(),
  eventTime,
  level,
})
expose(
  'read',
  '按范围列清单，或提供 id、rev、history 查看指定修订与验证。选型前先按 type=node、roundId 列节点，再按节点 id 查 linked.cards 里的当前选型。回查历史卡时按 revision.fields.nodeId 确认当时的关联。',
  {
    projectId,
    id: id.optional(),
    rev: rev.optional(),
    type: z
      .enum(['round', 'module', 'node', 'card', 'idea', 'report', 'result', 'attachment', 'event'])
      .optional(),
    roundId: id.optional(),
    q: str.optional(),
    history: z.boolean().optional(),
    limit: z.number().int().min(1).max(1000).optional(),
  },
  true,
)
expose('attach', '仅登记获准证据。实验室用 lab:true 且不传 projectId。单个文件上限 8 MiB。', {
  requestId,
  projectId,
  lab: z.boolean().optional(),
  name: str.min(1).max(255),
  contentBase64: str.min(1).max(4 * Math.ceil(MAX_BLOB / 3)),
  sha256: str.regex(/^[a-f0-9]{64}$/i).optional(),
  note: str.optional(),
  mediaType: str.optional(),
  eventTime,
})
expose(
  'write',
  '技术卡只记一个流程节点上的一次选型。先 read 节点。choice 填具体技术名，自动生成标题。新卡 fields 还须有 nodeId、moduleId、kind、purpose、constraint、decision、decide、cost、recheck、cases 及 options 或 noAlternativeReason。能独立更换的选择分卡，范围与进展写 node，验收总结写 report。修订须带 id、baseRev、reason。验证结果引用 cardId、cardRev、caseKey，不手填汇总。',
  {
    requestId,
    projectId,
    type: z.enum(['node', 'card', 'idea', 'report', 'result']),
    id: id.optional(),
    baseRev: rev.optional(),
    roundId: id.optional(),
    key: key.optional(),
    reason: str.optional(),
    eventTime,
    level,
    evidence: z.array(id).optional(),
    fields,
  },
)
expose(
  'labRead',
  '跨项目思维实验室。列命题或用 id 查原题、技术成熟度和各轮结果。round、rev 可定位实验版本。不要传项目编号。',
  {
    id: subjectId.optional(),
    round: rev.optional(),
    rev: rev.optional(),
    history: z.boolean().optional(),
    q: str.optional(),
    limit: z.number().int().min(1).max(1000).optional(),
  },
  true,
)
const text = z.string().min(1).max(20000)
expose(
  'techSearch',
  '按问题或分类检索本机技术储备池。至少提供 query 或 category，组合时取交集。category 传「全部」查看分类计数。默认 3 条，最多 10 条。',
  {
    query: z.string().max(200).optional(),
    category: z.enum(['全部', ...categories]).optional().describe('按技术领域或问题类型过滤，未分类也可查'),
    env: text.max(500).optional(),
    constraints: z.array(text.max(200)).max(20).optional(),
    goals: z.array(text.max(200)).max(20).optional(),
    limit: rev.optional(),
    cursor: str.optional(),
    includePaused: z.boolean().optional().describe('复核反例时可包含暂停推荐的卡'),
  },
  true,
)
expose(
  'techRead',
  '按编号和确切版本只展开所需的一段。游标只对原卡、原版、原段有效。',
  {
    id,
    rev,
    op: id.optional(),
    section: z.enum([
      'overview',
      'principle',
      'comparison',
      'metrics',
      'env',
      'records',
      'source',
      'feedback',
      'history',
    ]),
    cursor: str.optional(),
  },
  true,
)
expose(
  'techWrite',
  '仅写可共享内容。card 从成熟命题 subject 收录，修订用 id、baseRev 和 reason。record 针对 id 和 cardRev 追加记录。adopt 关联实际采用的项目卡，visit 按 adoptionId 追加回访。',
  {
    requestId,
    eventTime,
    type: z.enum(['card', 'record', 'adopt', 'visit']),
    id: id.optional(),
    baseRev: rev.optional(),
    reason: text.optional(),
    subject: subjectId.optional(),
    cardRev: rev.optional(),
    projectId,
    op: id.optional(),
    projectCard: z.object({ id, rev }).strict().optional(),
    adoptionId: id.optional(),
    resolves: z.array(id).optional(),
    evidence: z.array(id).optional(),
    fields: z
      .object({
        title: text,
        note: text.optional(),
        problem: text,
        applies: text,
        excludes: text,
        env: text,
        preconditions: text,
        principle: text,
        metrics: text,
        comparison: text,
        recheck: text,
        kind: z.enum(['impl', 'verify', 'failure']),
        scenario: text,
        criterion: text,
        verdict: z.enum(['pass', 'fail']),
        text,
        summary: text,
        scale: text,
        why: text,
        expected: text,
        outcome: z.enum(['confirmed', 'partial', 'counterexample', 'dropped']),
        actual: text,
        difference: text,
        defect: text,
        reproduce: text,
      })
      .partial()
      .strict(),
  },
)
expose(
  'labPropose',
  '在获准项目中发现可复用的新技术时，从已登记的项目技术卡提炼实验室情景。只写可共享的问题与目标，不抄原名、路径、样本或凭据。不改已有题面，不自动开展实验。',
  {
    requestId,
    projectId: id,
    cardId: id,
    cardRev: rev,
    eventTime,
    fields: z.object({ title: z.string().min(1).max(200), scenario: text, goal: text }).strict(),
  },
)
expose(
  'labWrite',
  '按既有题号追加一轮实验，修订须传 round、baseRev 和 reason。新轮必填 proposal、complexity、conclusion，未实测须写 gaps。技术成熟度由服务计算。只使用可共享内容。',
  {
    type: z.literal('round'),
    id: subjectId,
    requestId,
    round: rev.optional(),
    baseRev: rev.optional(),
    reason: z.string().min(1).max(2000).optional(),
    eventTime,
    evidence: z.array(id).max(200).optional(),
    fields: z
      .object({
        title: z.string().min(1).max(200).nullable(),
        scenario: text.nullable(),
        criterion: text.nullable(),
        verdict: z.enum(['pass', 'fail']).nullable(),
        excludes: text.nullable(),
        limits: text.nullable(),
        proposal: text,
        complexity: text,
        reasoning: text.nullable(),
        baselines: z.array(
          z
            .object({ name: text, summary: text, source: text.optional(), complexity: text.optional() })
            .strict(),
        ),
        metrics: z.array(
          z
            .object({ name: text, mainstream: text.optional(), ours: text.optional(), note: text.optional() })
            .strict(),
        ),
        applies: text.nullable(),
        counterexamples: text.nullable(),
        conclusion: text,
        gaps: text.nullable(),
        literature: z.array(z.object({ citation: text, claim: text }).strict()),
        measurement: z
          .object({ env: text, steps: z.array(text).min(1), data: text, result: text })
          .strict()
          .nullable(),
      })
      .partial()
      .strict(),
  },
)
expose(
  'result',
  '仅查询当前宿主自己的请求回执。写入状态待确认时，先按请求编号查询。',
  { requestId },
  true,
)

server.setRequestHandler(ListToolsRequestSchema, () => {
  const actor = authenticate(db, token)
  return {
    tools: [...registry.values()]
      .filter((entry) => actor && canUseTool(actor, entry.name))
      .map((x) => x.tool),
  }
})
server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
  const result = execute(params.name, params.arguments ?? {})
  if (params.name !== 'techSearch' && params.name !== 'techRead') return result
  // 只传一份 JSON 正文。按最终 MCP 返回值计费，不能用重复的结构化副本挤占上下文。
  const compact = { content: result.content, isError: result.isError }
  const budget = params.name === 'techSearch' ? 4096 : 8192
  if (Buffer.byteLength(JSON.stringify(compact)) <= budget) return compact
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          ok: false,
          error: {
            code: 'RESPONSE_LIMIT',
            message: '该页超过返回上限，请精简条件或缩小检索范围。',
            state: '未写入',
          },
        }),
      },
    ],
  }
})
const transport = new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 12 * 1024 * 1024 })
process.stdin.once('end', () => {
  void server.close().finally(() => db.close())
})
await server.connect(transport)
