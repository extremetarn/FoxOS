import type { TechFields } from './types.ts'

// Derived entirely from the selected revision. Do not inspect restricted
// source material or match negative examples.

const rules: Record<string, RegExp> = {
  前端: /前端|网页|无头浏览器|页面|界面|表单|组件|浏览器|渲染|布局|响应式|交互|焦点|样式|滚动|导航|视口|弹窗|侧栏|可访问性|无障碍|动效|按钮|可视化|图表|路由高亮|键盘|鼠标|触屏|拖拽|滚轮|画布|选中态|客户端窗口|\b(?:html5?|css3?|dom|vue(?:js)?[23]?|react|angular|svelte|jsx|scss|tailwind|echarts|svg|webgl|canvas|webview2?|aria|ui|ux|vite|frontend)\b/i,
  后端: /后端|服务端|中间件|控制器|业务层|线程池|线程安全|异步任务|定时任务|任务调度|请求处理|对象池|消息队列|并发控制|分布式锁|幂等|缓存|依赖注入|序列化|垃圾回收|\b(?:iplat4j|java\d*|jdk\d*|jvm|spring|springboot|servlet|django|fastapi|flask|node\.js|nodejs|express|nestjs|koa|asp\.net|gin|backend|tomcat|kafka|rabbitmq)\b/i,
  服务与网络:
    /网关|服务发现|微服务|反向代理|负载均衡|长连接|断线重连|心跳|断点续传|超时重试|网络|套接字|网卡|推送协议|流式传输|流式响应|连接复用|服务接口|接口协议|跨域|局域网|\b(?:https?\d?|tcp|udp|tls|ip[v46]?|dns|cdn|sse|websockets?|grpc|rpc|mqtt|quic|restful|rest|mcp|cors|nginx|socket|ssh|ftp|sftp|smb)\b/i,
  数据库:
    /(?<!时区)数据库|数据表|关系库|查询计划|执行计划|慢查询|复合索引|覆盖索引|外键|主键|存储过程|行锁|死锁|事务隔离|数据库连接池|分库分表|分区表|达梦|建表|\b(?:sql|sqlite3?|db2|mysql|mariadb|postgres(?:ql)?|redis|mongodb|oracle|jdbc|jcc|ibatis|mybatis|hibernate|orm|ddl|dml|mvcc|wal|clickhouse|elasticsearch)\b/i,
  数据处理:
    /数据处理|数据清洗|数据转换|数据抽取|批处理|数据迁移|数据集|电子表|文件解析|数据导入|数据导出|数据聚合|压缩包|字符编码|文本解析|反序列化|分隔符|列映射|透视表|\b(?:xlsx?|excel|wps|ooxml|poi|csv|tsv|jsonl?|xml|yaml|parquet|etl|pandas|spark|pdf|zip|utf-?8)\b/i,
  算法: /算法|哈希表|保序去重|拓扑排序|二分查找|二分定位|插值|量化|矩阵运算|逆变换|滑动窗口|滑窗|拓扑|路径规划|最短路|图遍历|优先队列|动态规划|贪心|字典树|前缀树|布隆过滤|字符串匹配|采样算法|差分|并查集|时间复杂度|空间复杂度|\b(?:bfs|dfs|lru|lfu|kmp|dijkstra|kahn|trie|heap|regex|simd|diff)\b/i,
  工程与运维:
    /部署|容器化|镜像构建|持续集成|自动化测试|单元测试|回归测试|集成测试|构建工具|打包发布|灰度发布|运维|监控|可观测|日志采集|健康检查|容灾|备份|磁盘空间|内存监测|版本控制|依赖管理|流水线|\b(?:docker|kubernetes|k8s|compose|linux|systemd|jenkins|git|maven|gradle|npm|pnpm|webpack|devops|prometheus|grafana|junit|ci\/cd)\b/i,
  安全: /安全审计|访问控制|鉴权|身份认证|授权|权限|令牌|凭据|密码|密钥|脱敏|签名验证|验签|加密|解密|证书|防火墙|注入防护|隐私|防重放|越权|沙箱|\b(?:oauth2?|jwt|rbac|acl|csrf|xss|csp|sso|mfa|tls|dpapi|hmac|aes|ecdsa|sha-?256)\b/i,
}

// Problem labels are independent of the runtime. A browser test environment
// containing Playwright, pixel counts or animations is not a UI use case.
const problems = {
  导航与焦点:
    /导航|路由|焦点|键盘|快捷键|组合键|页码|方向键|返回键|页签|选项卡|面包屑|锚点|键入跳转|当前项|探照灯|\btabindex\b/i,
  表单与输入:
    /表单|输入框|输入法|输入值|输入处理|输入控件|选择器|下拉框|下拉列表|下拉选项|单选|多选|复选|全选|选择控件|选择状态|受控.{0,4}选择|数字步进|勾选|验证码|滑块|数值步进|文本框|自动补全|就地编辑|字段联动|受控字段|提交按钮|动态字段|字段错误|双列表|表单项/,
  指针与手势:
    /指针|拖拽|拖动|拖放|拖曳|拖到|下拉刷新|下拉阈值|滑动阈值|松手|按压|悬停|鼠标|手势|触摸|触控|长按|双击|滚轮|框选|套索|捏合|右键/,
  状态与数据流:
    /状态机|受控组件|状态管理|状态切换|状态同步|状态恢复|数据流|撤销|重做|草稿|暂存|乐观更新|单一数据源|双向绑定|选中态|选中键|当前路由|联动更新|\breducer\b/i,
  反馈与加载:
    /加载中|加载状态|进度|骨架屏|操作反馈|消息提示|错误提示|空状态|空态|通知|告警|重试按钮|等待态|等待提示|\b(?:toast|spinner)\b/i,
  浮层与弹窗: /对话框|模态|弹层|弹窗|抽屉|菜单|气泡|浮层|提示框|弹出框|浮窗|\b(?:tooltip|popover|dialog)\b/i,
  布局与尺寸:
    /布局|宽高比|响应式|断点布局|溢出|截断|换行|分隔条|分栏|双栏|栅格布局|对齐|虚拟滚动|虚拟列表|吸附|视口|滚动锚|锚定|自适应|折叠|行高|列宽|尺寸约束|容器尺寸|等宽|描述列表|\b(?:flex|grid|sticky)\b/i,
  可视化与图形:
    /图表|坐标轴|刷选|开高低收|扇区|圆弧|角度量化|网格.{0,4}量化|插值|趋势|图例|散点图|折线图|条形图|柱状图|饼图|环图|桑基图|雷达图|树图|热力图|色标|比例尺|数据域|可视化|绘制|着色|投影|三角剖分|拾取|取色|色轮|矢量图形|图形绘制|画布|曲线|路径绘制|坐标变换|图元|\b(?:d3|echarts|svg|canvas|webgl|plotly)\b/i,
  动效与过渡: /动画|过渡|缓动|动效|补间|关键帧|回弹|闪烁|淡入|淡出|\b(?:animation|transition|keyframes)\b/i,
  样式与主题: /主题|暗色|深色模式|亮色|样式|设计令牌|自定义属性|高亮|配色|色板|皮肤|色彩|颜色对比|字体/,
  文本处理:
    /文本|字素簇|引用标注|表情符号|富文本|分词|编码转换|正则表达式|转义|字符串|行内代码|\b(?:markdown|unicode)\b/i,
  时间与本地化:
    /日期|日历|时区|时间戳|时间格式|时间区间|本地时间|绝对时间|持续时间|到期时间|时间轴|本地化|自然日|国际化|计时|按压时长|到期|定时器|逐周期|日程|逐日|\b(?:i18n|intl)\b/i,
  无障碍:
    /无障碍|语义按钮|辅助技术|屏幕阅读器|读屏|可访问性|辅助名称|替代文本|焦点可见|键盘用户|键盘可达|减弱动态|可达性|\b(?:aria|a11y|accessibility)\b/i,
  音视频: /音频|视频|波形|语音|听写|麦克风|摄像头|媒体时钟|录音|播放器|字幕|播放进度/,
  文件与导入导出:
    /上传|下载|导入|(?:文件|数据|批量|报表|表格|工作簿|全量|分页|流式)导出|导出(?:为|到|文件|数据|报表|表格|工作簿)|文件清单|剪贴板|断点续传|大文件|附件|分块|\b(?:xlsx?|excel|csv|multipart|ooxml|zip|pdf)\b/i,
  校验与去重: /校验|去重|判重|合法性|数据验证|防重|重复提交|边界检查|约束验证/,
  排序与聚合: /排序|聚合|分组|归并|汇总|分桶|透视表/,
  性能与效率:
    /性能|内存开销|内存占用|服务内存|内存峰值|耗时|吞吐|懒加载|延迟加载|节流|防抖|卡顿|帧率|基准测试|复杂度|虚拟列表|虚拟滚动|\bbenchmark\b/i,
  并发与可靠性:
    /并发|竞态|竞争条件|原子性|原子操作|互斥锁|发送锁|死锁|幂等|重试|超时|故障恢复|回滚|降级|中断恢复|断线|背压|限流|隔离级别|断点续传|\b(?:mutex|lock|queue)\b/i,
  存储与查询:
    /持久化|存储引擎|表结构|查询语句|缓存策略|缓存失效|快照|备份|落盘|读写分离|分片|(?<!时区)数据库|索引优化/,
  测试与诊断:
    /日志采集|链路追踪|监控|诊断|排障|埋点|崩溃报告|单元测试|集成测试|自动化测试|测试用例|测试夹具|断言|覆盖率|回归测试|\b(?:mock|profiling|debugger)\b/i,
  构建与发布:
    /构建|编译|打包|代码分割|版本发布|发布流程|环境变量|特性开关|配置管理|\b(?:vite|webpack|rollup|esbuild|bundler)\b/i,
}

export const categories = [...Object.keys(rules), ...Object.keys(problems), '未分类']
type Field = 'title' | 'problem' | 'env'
const labels = { title: '标题', problem: '问题', env: '环境' }
export function classifyWithReasons(fields: TechFields) {
  const text = (key: Field) => fields[key].normalize('NFKC')
  const source = { title: text('title'), problem: text('problem'), env: text('env') }
  function hits(table: Record<string, RegExp>, keys: Field[], limit: number) {
    const found = new Map<string, string>()
    for (const key of keys) {
      for (const [label, pattern] of Object.entries(table)) {
        if (found.has(label)) continue
        // Runtime prose often mentions the page used for testing a backend.
        // Only explicit browser stacks qualify as frontend evidence there.
        const evidence =
          key === 'env' && label === '前端'
            ? /无头|浏览器|网页视图|\b(?:playwright|edge|chrome|firefox|dom|css|svg|webgl|vue|react|angular|webview2?)\b/i
            : pattern
        const match = evidence.exec(source[key])
        if (!match) continue
        found.set(label, labels[key] + '命中「' + match[0] + '」')
        if (found.size === limit) return found
      }
    }
    return found
  }
  const layers = hits(rules, ['title', 'problem', 'env'], 3)
  const issues = hits(problems, ['title', 'problem'], 4)
  if (!layers.size && !issues.size) return new Map([['未分类', '主要字段没有命中分类词']])
  return new Map([...layers, ...issues])
}
export function classify(fields: TechFields) {
  return [...classifyWithReasons(fields).keys()]
}
