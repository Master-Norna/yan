// 言 · 常量、内置提示词取值、运行期状态
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
// ---------- 数据模型（JSDoc，供 tsc --checkJs 与编辑器；见 src/types.d.ts 的说明）----------
// 存下来的东西只有这几种：Store 里挂着设置、模型、对话、记忆与草稿；对话里是消息，消息上挂步骤，步骤上可挂帮手
/**
 * @typedef {Object} Attachment 附件的元数据；原件（data）另存存储根的 附件/（落盘不成时暂存 IndexedDB），只在读出时才带
 * @property {string} id
 * @property {"image"|"text"|"file"} kind
 * @property {string} name
 * @property {string} mime
 * @property {number} size
 * @property {number} [modifiedAt]
 * @property {boolean} [extracted] 文档已在本机抽出正文
 * @property {boolean} [modelImage] 原图需要在送给模型时适配格式或尺寸
 * @property {number} [tokens] 入库时估的字数（文本或抽出的正文）
 * @property {string} [data] 模型可读正文，或原件的 data: URL
 * @property {string} [rawData] 非 UTF-8 文本的原字节（data: URL，整份读取、暂存及备份时带）
 * @property {string} [extractedText]
 * @property {string} [extractionError]
 * @property {string} [savedAt] 收入浏览器内卷宗的时间
 * @property {string} [archive] 磁盘卷宗里的相对路径（availableDocuments 用）
 * @property {string} [skill] 点名用的技能（「＋」→「技能」置入的那份说明）：附件条画锦囊、写这个名字
 * @property {boolean} [quoted] 随引文的画面（游目圈点）：不进附件栏，画在引文里；引文撤了它跟着撤
 */
/** @typedef {{ text: string, messageId?: string, model?: string, url?: string, image?: string }} Quote 引用追问：划选的一段与它所在的消息（旁注锚文本作引文时没有 messageId）；游目圈点的另带给模型的一份与网址，image 是那幅画面的附件 id（附件照常随消息走，只是画在引文里） */
/** @typedef {{ id: string, name: string, arguments: string }} ToolCall 流式拼出的一次工具调用 */
/** @typedef {{ path: string, name: string, size: number, root?: string }} Deliverable 成品：path 是卷宗里的路；root 有值时是那个目录里的路（行的工作目录，或答复里写的绝对路所在的那层） */
/** @typedef {{ prompt_tokens: number, completion_tokens: number, total_tokens: number, cached_tokens?: number }} Usage cached_tokens：提示里读自缓存的部分 */
/** @typedef {"ask"|"review"|"auto"} CommandPolicy 问而后行 / 审而后行 / 径行 */
/** @typedef {"streaming"|"complete"|"stopped"|"error"|"interrupted"} ReplyStatus 主答、旁注与帮手共用的作答状态；步骤另用 StepStatus */
/** @typedef {{ thinking?: string, signature?: string, redacted?: string }} ThinkingBlock Anthropic 回传的思考块 */
/** @typedef {{ steps: number, broken?: number, gone?: number, text: string }} TrailDigest 行迹摘要缓存：steps / broken / gone 是定格时的计数，见 settledDigest */
/** @typedef {"openai"|"anthropic"|"chatgpt"|"siliconflow"} ApiKind 模型配置与专司共用的接口类型 */
/** @typedef {"running"|"pending"|"done"|"error"|"skipped"|"interrupted"} StepStatus interrupted 只给差遣：帮手断着，等人续（见 holdHelper） */
/** @typedef {{ question: string, header: string, multi: boolean, options: { label: string, description: string }[] }} AskQuestion */
/**
 * @typedef {Object} SubAgent 差遣出去的帮手的一趟：自己的一段对话，步骤画在派它的那一答的差遣卡片里
 * @property {string} id
 * @property {string} [helper] 同一名帮手的几趟（差遣与续派）认同一个，取头一趟的 id
 * @property {string} task
 * @property {string} [at] 领命的时刻；差遣面板里这一趟的命上题「主 · 时刻」，早先存下的没有，取派它的那一答的
 * @property {string} content
 * @property {string} reasoning
 * @property {Step[]} steps
 * @property {ReplyStatus} status interrupted：断着等人续
 * @property {Usage|null} usage
 * @property {Usage|null} [billed] 断过又续上的：断前已记进那一答的那份，那一答收尾时只算其后新耗的
 * @property {boolean} [charged] 用量已记进派它的那一答（帮手收工时自己记、或那一答收尾时并入），另一边不再记
 * @property {string} [effort] 这一趟的思考档位（模型实际认的那一档）；没有即不带字段、由接口定
 * @property {ThinkingBlock[]|null} [thinkingBlocks]
 * @property {string} [report] 最后一轮说的话，即交回主模型的回报
 * @property {number} [durationMs]
 * @property {number} [startedAt] 正在做时的起始时刻（毫秒），题头据此走用时；收工即删
 * @property {boolean} [waiting] 交过进展、睡着等自己挂的后台指令（醒来即删）
 * @property {Break[]} [breaks]
 * @property {TrailDigest} [trailDigest] 行迹摘要头一回送出时定格的样子（见 settledDigest；broken 是那时已停、已断的步数，gone 是那时随桥接重启而止的后台）
 * @property {ToolCall[]|null} [toolCalls]
 */
/** @typedef {{ oldStart: number, newStart: number, oldCount: number, newCount: number }} DiffHunk 覆盖写摘出的一块：两侧各从第几行起、各有几行（新侧按号从这一步的参数里切出） */
/**
 * @typedef {Object} Step 行迹里的一步：一次工具调用及其结果、呈现与开合状态
 * @property {string} id
 * @property {string} name 工具名；user_note 是作答途中用户寄来的补言，relay_note 是递回来的回报，fold 是一答之内的撮要（模型也可自己调），前两样不是工具
 * @property {string} arguments 模型给的参数原文（JSON）
 * @property {StepStatus} status
 * @property {string} [title] 标题行：指令、路径、关键词……
 * @property {string} [gist] 模型用白话说这一步要做什么（参数里的 description）：有它，指令那一行题头写它，指令原文退到底下
 * @property {boolean} [keep] 收尾前对照是因守转待复核而拦的（右侧事由画朱）
 * @property {string} [label] 这一步另有名目时的标签（存中文原文），盖过工具自己的（翻技能记作「技能」）
 * @property {string} [result] 标题行右侧的一句结果
 * @property {string} [errorDetail] 折起的失败详情，不另进工具摘要
 * @property {string} [note]
 * @property {string} [url]
 * @property {any[]} [results] 检索 / 翻记忆 / 查旧谈的命中
 * @property {string} [output] 指令输出、搜索结果、目录清单、计算结果、接口响应
 * @property {string} [code] run_js 跑的代码
 * @property {Array<{ text: string, status: string }>} [plan] update_plan 的清单
 * @property {number} [exitCode]
 * @property {boolean} [readOnly] 只读指令，免确认
 * @property {boolean} [effect] 这一步算不算动了手（见 15-tools/00-registry.js 的 sideEffectOf）：守、缓存作废、收尾重查都按它判，check_command 看后台为假、结束它为真
 * @property {string} [sandboxWhy] 问而后行里严的沙箱会拦下它的原因；请示时写明，批了就出沙箱跑
 * @property {{ id: string, claim: string, target: string }} [gate] 正等用户批的守的关口（见 keepHook），批完即去
 * @property {string[] | boolean} [granted] 批过了哪几条守的关口（旧存盘是 true）：这件工具自己不再另问，审查也知道那几条守这一步已照过
 * @property {{ ok: boolean, why: string, kind?: string }} [reviewed] 审而后行里交专司的审查模型判过：准了照做（指令带 reviewed 交桥接），驳了即不做；kind 是外发的种类（git-push、mcp:服务:工具…），同类再做时审查据此从严（见 03-review.js 的 reviewCase）
 * @property {boolean} [background] 后台指令
 * @property {{ id: string, key?: string, state: "running"|"done"|"stopped"|"lost"|"evicted", started?: number, report?: { text: string, relay: any } }} [bg] 后台指令的编号和状态：running 时页面在等；started 是起跑时刻，供书眉的漏计时。report 是结束回报的可恢复副本（连投递号），先落盘再寄，刷新后续递。尚未报过、未主动停止且仍有结果的指令结束后才递回报；lost 是桥接已失去这条指令，evicted 是结果未能留住（见 15-tools/20-command.js 的 watchBackground）
 * @property {{ id: string, due: number, every?: number, state: "waiting"|"done"|"stopped"|"missing", created?: number }} [timer] 等时刻的候（set_timer）：桥接那头的编号、几时叫（every：此后隔多久再叫）；waiting 时书眉的漏列着它；missing 是备份带回来、桥接那头没有的约（未恢复）
 * @property {{ old: string, new: string } | { hunks: DiffHunk[], old: string }} [diff] 覆盖写：旧格式是前后两段；新格式只存旧侧的行与各块两侧的行号，新侧按号从这一步的参数里取（见 22-changes.js 的 hunksText）
 * @property {string} [written] write_file 写下的内容：早先的步骤记整份（过长只留开头），现在不另存——整份就在这一步的参数里
 * @property {string} [previous] write_file 覆盖掉的原文：早先的步骤才记（过长只留开头），现在换成 diff 的旧侧摘录
 * @property {{ path: string, added: number, removed: number, created?: boolean, lines?: number }} [change] lines：这一步之后这件的行数
 * @property {number} [at] 调用发起时正文的长度（时间线分组、思绪按轮切分都靠它）
 * @property {number} [atSeq] 这一步落定的次序：补言递上时会改 at，同一处先后落下的两步按它排先后（见 14-chat-engine/00-history.js 的 answerParts）
 * @property {number} [rat] 调用发起时思绪的长度
 * @property {string} [scope] 帮手的步骤记它所属的帮手 id
 * @property {string} [sig] 读、写、改之后这件文件的指纹（再写再改时比对，见 seenSig）
 * @property {{ start: number, end: number, total: number }} [readRange] 未截断的读取范围（同指纹拼成全文）
 * @property {boolean} [completeFile] 精确编辑前已看过全文且改时无漂移
 * @property {string} [drifted] 改时发现读后已被谁改过：这一处照原文改了，别处没看过，整份覆盖前须重读
 * @property {string} [root] 读、写、改文件时落在哪个目录（换了目录，先前读过的不算数）
 * @property {Attachment[]} [attachments] 补言（user_note）随带的附件
 * @property {Quote} [quote] 补言带着的引文（行迹里画短的那句，递给模型时拼进给模型的那份）
 * @property {boolean} [cached] 结果是复用的
 * @property {boolean} [skipped]
 * @property {boolean} [expanded] 输出摊开 / 折起；未记则按状态定（报错折起）
 * @property {boolean} [full] 输出看全 / 只看前 10 行
 * @property {boolean} [folded] 差遣：面板里这一趟的行迹人亲手收起 / 摊开过；未记则按状态定（见 helperRunFolded）
 * @property {SubAgent} [sub]
 * @property {"tell"|"resume"|"stop"|"read"} [mode] 传话一步做的是哪样：递话、续派、叫停、翻看
 * @property {string} [ref] 传话、叫停说到的那一趟（步骤 id）
 * @property {string} [noteId] 传话递去的那句话在帮手时间线里的步骤 id
 * @property {Relay} [relay] 作答途中回来的回报（relay_note）是谁
 * @property {string} [report] 回报、传话递上时给模型的原话：往后重装这一答时插回原处（见 replay）
 * @property {boolean} [steer] 补言是把正在写的一轮停在句尾递上的（前缀与接在工具结果之后的不同）
 * @property {{ questions: AskQuestion[] }} [form]
 * @property {string[]} [answers]
 * @property {string} [conversationId] 翻旧谈
 * @property {string} [date]
 * @property {{ steps?: number, from?: number, to?: number, head?: boolean, until?: number, covered?: string[], exactCoverage?: boolean }} [fold] 撮要：并了几步、撮前撮后各几字；head 是压的这一问之前的前文（笔记在 note）；until 是笔记接回正文的位置，covered 是被这一次替掉的步骤 id（重装时照这个范围放，见 00-history.js 的 answerParts）
 */
/**
 * 回来的是谁（细线、行迹里的「回报」一步照它画，见 relayLabel；导出、翻旧谈与撮要只分类别，见 relayClassText）：帮手（不带 kind）、后台指令结束（bg）、时刻到（timer）
 * @typedef {Object} Relay
 * @property {string} step 点它回到哪一步（帮手那一趟、挂候的那一步）
 * @property {string} title 帮手名、后台编号、候的那句话
 * @property {boolean} ok
 * @property {"bg"|"timer"} [kind]
 * @property {number} [exitCode]
 * @property {string} [gist] 后台指令起时那句白话
 * @property {boolean} [lost] 后台指令随桥接重启而止（旧记录：现已不为它叫醒）
 * @property {number} [late] 时刻到时迟了多久（桥接那时没开）
 * @property {string} [delivery] 候的本次投递号，周期的每一次不同，用于落盘确认与重投去重
 */
/**
 * @typedef {Object} Message
 * @property {string} id
 * @property {"user"|"assistant"|"context"} role context 是上下文分隔：带 summary 的是压缩，不带的是旧版硬切
 * @property {Relay[]} [relay] 帮手的回报（或候到了：后台指令结束、时刻到）另起的一问：谁回来了。内容（content）是回报原文，送给模型，导出、翻旧谈与撮要也照录
 * @property {string} content
 * @property {string} timestamp
 * @property {ReplyStatus} [status]
 * @property {string} [modelName]
 * @property {Attachment[]} [attachments]
 * @property {Quote} [quote]
 * @property {string} [reasoning]
 * @property {Step[]} [steps]
 * @property {ToolCall[]|null} [toolCalls] 只在流式期间用
 * @property {ThinkingBlock[]|null} [thinkingBlocks] 这一轮的思考块（Anthropic 带工具调用时要回传），只在流式期间用
 * @property {Usage|null} [usage]
 * @property {number} [tokenCount] 这一答耗的墨
 * @property {boolean} [tokenEstimated]
 * @property {string} [error]
 * @property {string} [interruptedAt]
 * @property {Break[]} [breaks]
 * @property {TrailDigest} [trailDigest] 行迹摘要头一回送出时定格的样子（见 settledDigest；broken 是那时已停、已断的步数，gone 是那时随桥接重启而止的后台）
 * @property {number} [durationMs]
 * @property {number} [startedAt] 正在作答时的起始时刻（毫秒），行迹题头据此走用时；收尾即删
 * @property {Deliverable[]} [deliverables] 这一答交给人看的成品（答复里链到的本机文件，见 replyDeliverables）
 * @property {boolean} [toolsOpen]
 * @property {boolean} [toolsTouched]
 * @property {boolean} [firstThoughtOpen] 首段思绪的手动开合（进了行迹仍是同一段）
 * @property {boolean} [reasoningOpen]
 * @property {boolean} [reasoningTouched]
 * @property {string} [summary] 压缩分隔上的摘要
 * @property {number} [compacted] 压进摘要的条数
 * @property {boolean} [compacting]
 * @property {{ key: string, files?: { id: string, size: number }[], reasoningOnly?: boolean }} [cold] 收了尾，思绪与帮手的经过另存在对话目录的 行迹/ 里；files 是挪走的附件，reasoningOnly 表明无步骤、只另存了思绪
 * @property {{ root: string, at: string, files: number }} [checkpoint] 这一答头一回动手改文件前记下的目录（见 14-chat-engine/80-checkpoint.js）
 * @property {{ at: string, restored: number, removed: number, failed?: number }[]} [rewound] 人把目录退回到这一答开工前的几回
 */
/** @typedef {{ at: string, why: string, auto?: boolean }} Break 途中断过的一回：何时、为何；auto 是自动接着写上了的。续写不清，查「为何总断」时翻它 */
/** @typedef {{ id: string, parentId: string|null, messages: Message[], createdAt: string }} Fork 被换下来的一段尾巴 */
/** @typedef {{ id: string, anchor: { messageId: string, text: string, occurrence?: number, part?: number }, createdAt: string, updatedAt: string, messages: Message[] }} Thread 旁注；occurrence 是所注文字在所在块里的第几次出现（从 0 起），part 是收尾后第几块可读文字；旧旁注没有 part */
/**
 * @typedef {Object} Conversation
 * @property {string} id
 * @property {string} title
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {string} profileId
 * @property {Message[]} messages 当前走的这条路
 * @property {Fork[]} forks
 * @property {Thread[]} threads
 * @property {string} [workdir] 绑了目录即为行
 * @property {CommandPolicy} [commandPolicy] 指令权限模式
 * @property {string} [reasoning] 思考档位
 * @property {string} [presetId] 用的哪个预设；空即言的本色
 * @property {string} [groupId] 归在哪个分组；空即散列
 * @property {boolean} [pinned]
 * @property {boolean} [unread]
 * @property {boolean} [titleAuto]
 * @property {boolean} [titled]
 * @property {number} [titleTries]
 * @property {boolean} [showCompacted]
 * @property {{ report: string, relay: Relay }[]} [heldReports] 上一答断着时回来的回报，下一答开工时递上
 */
/**
 * @typedef {Object} Profile 一份模型配置
 * @property {string} id
 * @property {string} name
 * @property {string} model
 * @property {string} [baseUrl]
 * @property {string} [apiKey]
 * @property {ApiKind} [api] 接口类型；没写按地址认（anthropic.com）；chatgpt 是在浏览器里登录的 ChatGPT 订阅；siliconflow 即 OpenAI 兼容、地址填好
 * @property {number} [temperature] 留空即不传，由接口定
 * @property {number} [maxTokens] 只对 Anthropic 有意义（Messages API 必填）；OpenAI 兼容接口不传，由服务端定
 * @property {string} quota 用量上限，如 "100k"；空则不限
 * @property {number} usedTokens
 * @property {boolean} [tools] 本机工具，默认开
 * @property {number} [contextWindow]
 * @property {string} [reasoning] 此模型记住的思考档位；留空由接口决定
 * @property {string} [reasoningLevels] 此模型认的思考档位，逗号分隔；none 是不认；探到的与手填的都记在这里
 * @property {string} [reasoningProbed] 探过档位时模型的身份（接口|地址|模型 ID，见 reasoningProbeKey），亲手填的前面带 manual|；换了任一样再探
 * @property {string[]} [modelList]
 */
/**
 * @typedef {Object} Preset 预设：一套打包好的做法，选了它的对话都照这一套——提示词排在系统提示最前，工具与 MCP 只给挑中的，可带默认模型与指令权限
 * @property {string} id
 * @property {string} name
 * @property {string} prompt
 * @property {string[]|null} tools 给哪几组内置工具（见 TOOL_GROUPS）；null 即全给
 * @property {string[]|null} mcp 给哪几个 MCP 服务；null 即全给
 * @property {string} profileId 选它时换到这个模型；空则不换
 * @property {CommandPolicy|""} policy 选它时的指令权限；空则照设置里的默认
 */
/** @typedef {Pick<Profile, "baseUrl"|"apiKey"|"model"|"api">} Endpoint 发一次请求要的那几样：模型配置与专司里另配的一份都够 */
/** @typedef {Required<Endpoint> & { on: boolean, modelList: string[] }} Duty 专司里另配的一份（审查、生图各一）：与模型配置同形，只认接口、地址、Key、模型；on 是开没开 */
/** @typedef {{ id: string, category: string, text: string, updatedAt: string }} MemoryItem 记忆的一类：类名与全文 */
/** @typedef {{ text: string, attachments: Attachment[], quote?: Quote|null, updatedAt?: string }} Draft */
/**
 * @typedef {Object} Settings
 * @property {string} name
 * @property {"light"|"dark"|"system"} theme
 * @property {"zh"|"en"} [language] 界面语言；没选过的随浏览器
 * @property {"on"|"off"|"system"} inkMotion
 * @property {boolean} compactTrail 默认收起思绪与各步骤输出，不改变整段行迹的开合
 * @property {"sans"|"serif"|"mixed"|"kai"|"fangsong"} font
 * @property {string} accent
 * @property {string} activeProfileId 默认模型：新对话起手用它；只在设置里「设为默认」时改，打开旧对话、在菜单里换模型都不动它
 * @property {Preset[]} presets
 * @property {string} presetId 新对话用的预设（上回选的）；空即本色
 * @property {{ id: string, name: string, createdAt: string, presetId: string, workdir: string }[]} groups 分组：自立的几组，对话各记 groupId；组里新起的对话用组的预设、绑组的默认目录
 * @property {string} [pendingGroupId] 从组首「＋」另起的新对话归进这一组（用过即清）
 * @property {boolean} [notify] 桌面通知（设置 → 通用）：页面不在眼前时答毕、待你定夺、帮手断了弹系统通知；准许各浏览器自记
 * @property {boolean} autoTitle 自动拟题（设置 → 专司）：随对话的模型，只有开关
 * @property {Duty} dutyReview 审查（设置 → 专司）：审而后行里规则标疑的那一步交它再判；关着即照规则回绝
 * @property {boolean} memoryEnabled 全局记忆（设置 → 记忆）：每问带上最新版，由主模型维护；关着即不带不记
 * @property {Duty} dutyImage 生图（设置 → 专司）：配了才把生图交给模型
 * @property {string} [pendingWorkdir] 欢迎页目录签里待绑的目录
 * @property {string[]} collapsedRepos
 * @property {Record<string, string>} [workdirNames] 目录组自起的名字（键：目录）：只改侧栏显示，不动真实目录；空即用目录末段
 * @property {Record<string, string>} [groupAt] 侧栏各组删过的对话里最近动过的时刻（键同 collapsedRepos：目录，或 group:组 id）：删了组里最新的一段，组不往下掉（见 historyKey）
 * @property {CommandPolicy} commandPolicyDefault 新对话默认的指令权限模式
 * @property {boolean} [sandbox] 沙箱总开关（默认开）：桥接那头筛指令、锁目录、去机密环境变量
 * @property {"anywhere"|"inside"} toolReach
 * @property {{ enabled?: boolean, browser?: "msedge"|"chrome"|"chromium" }} [stage] 游目自己的浏览器（设置 → 游目）：开没开、用哪个；家当都在存储根/游目
 * @property {boolean} [stageFit] 游目「适应页面」：执事定死的视口等它歇手后放开（默认开）
 * @property {"bing"|"baidu"|"google"} [stageSearch] 游目地址栏里输的不像网址时交给哪家搜（默认必应）
 * @property {"chat"|"library"|"groups"} [lastView] 上次停在哪一页，刷新后回到原处
 * @property {string} [lastConversationId]
 * @property {{ packs: string[], pip: string, npm: string }} env 沙箱环境：选了哪几组工具、另装的包（下载源不让人选，桥接准备时自己比，见 server/mirror.js）
 * @property {Record<string, Record<string, any>>} mcpServers 接入的 MCP 服务，照通行的 mcpServers 写法：{ 名字: { command, args, cwd, env } 或 { url, headers, type } }
 */
/**
 * @typedef {Object} Store 整个本地存储（主体在 IndexedDB；localStorage 只留启动镜像）
 * @property {number} version
 * @property {Settings} settings
 * @property {Profile[]} profiles
 * @property {Conversation[]} conversations
 * @property {{ items: MemoryItem[] }} memory 一类一份全文，由主模型维护
 * @property {Record<string, Draft>} drafts
 */
// 内置提示词都在 prompts/ 目录里，这里只做取值与填空；{{名字}} 由 vars 填入，缺文件时报错并给空串，不让请求整个失败
const PROMPTS = window.YAN_PROMPTS || {};
function prompt(path, vars = {}) {
  const text = path.split(".").reduce((node, key) => node?.[key], PROMPTS);
  if (text == null) {
    console.error(`缺少内置提示词：${path}（prompts/ 目录未加载？）`);
    return "";
  }
  return fillTemplate(text, vars);
}
// 提示词的写法：字符串或按行拼的数组，{{名字}} 在运行时填入
function fillTemplate(text, vars = {}) {
  return (Array.isArray(text) ? text.join("\n") : String(text)).replace(/\{\{(\w+)\}\}/g, (_, key) => String(vars[key] ?? "")).trim();
}
const APP_VERSION = "1.4.24"; // 与 package.json 同步；以桥接返回的为准
const FOLLOW_THRESHOLD = 80;
const $ = selector => document.querySelector(selector);
const uid = () => crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const now = () => new Date().toISOString();
/** @type {string|null} 正在看的对话 */
let currentId = null;
// 一步在「落定次序」里的位置：旧存盘（12-12 之前）里没有 atSeq，那一版按数组下标排（0 起）。
// 显式写下的照用；null、NaN 与其它非数字都算没写——Number(null) 是 0，不能让它冒充显式值。
// 重装排序、撮要覆盖判定、分配新号都经这一处，免得几处各写一套回退
function stepSeq(step, index) {
  const value = Number(step?.atSeq);
  return step?.atSeq == null || !Number.isFinite(value) ? index : value;
}
// 步骤落定（发起调用、递上补言）的先后：同一处正文偏移上可以先后落两步，重装这一答时按它排。
// 按这一答里已有的最大序号往下数，不靠页内计数器——页面重开时计数器从零起，新递的补言会排到旧笔记前面去
function nextStepAtSeq(message) {
  // 新起一步时把下标也折算进「已有的最大序号」，不然它从 1 起数，会排到同一偏移上更早落定的旧步骤前面去
  const steps = message?.steps || [];
  let max = 0;
  for (let index = 0; index < steps.length; index += 1) max = Math.max(max, stepSeq(steps[index], index));
  return max + 1;
}
let view = "chat";
let editingMessageId = null;
// 改问时去掉的附件（id）：保存后新问不带它们，旧版本里原样留着
let editingDropped = new Set();
// 侧栏里正在改名的那一段：对话是 chat:对话 id，「集」组是 group:组 id，目录组是目录（同 collapsedRepos 的键）
/** @type {string|null} */
let renamingKey = null,
  // 改过字没有：没改过时重画照新标题填，别拿旧框里的字把刚拟好的题盖回去
  renamingTyped = false,
  renderingHistory = false;
let historyQuery = "";
/** @type {Attachment[]} 案上待发的附件 */
let pendingAttachments = [];
// 欢迎页上为这段还没发出的新对话挑的模型；空即照预设带的、再照默认。发出后记在对话上，另起新对话时清空
let pendingProfileId = "";
/** @type {Quote|null} */
let pendingQuote = null;
// 这个页面的名号：总线认它回话（01-bridge.js），几个页面同开时租约认它是谁在作答（01-store/40-leases.js）
const PAGE_ID = uid();
// 这个页签的名号（TAB_ID）：同一标签页刷新、重新进入仍是它（记在 sessionStorage 里），另开的标签页各是各的。
// 复制标签页、恢复会话会把 sessionStorage 连同名号一并带过来，两页同号会互相盖掉对方寄出后的续稿——
// 所以名号还要在浏览器里占住：页面活着时一直攥着 Web Lock「yan-tab:<名号>」，页面一结束（刷新、关掉、崩掉）
// 由浏览器自动放开，不靠离页事件去清什么登记。启动时（boot 里，动草稿之前）试拿：拿得到才算自己的号，
// 拿不到（另一活页正攥着）就换一个新号。寄出后本页新打的续稿认名号作主（见 02-conversation.js）
const TAB_LOCK_PREFIX = "yan-tab:";
let TAB_ID = (() => {
  try {
    const saved = sessionStorage.getItem("yan-tab");
    if (saved) return saved;
    const id = uid();
    sessionStorage.setItem("yan-tab", id);
    return id;
  } catch {
    return PAGE_ID;
  }
})();
// 试拿这个名号的锁：拿到就一直攥着（回调返回一个永不落定的 Promise，页面结束由浏览器放开），回 true；
// 被另一活页攥着回 false；没有 Web Locks 的环境不设这道防，按拿得到算
function holdTabLock(id) {
  return new Promise(resolve => {
    const locks = typeof navigator === "undefined" ? null : navigator.locks;
    if (typeof locks?.request !== "function") return resolve(true);
    let done = false;
    const settle = ok => {
      if (done) return;
      done = true;
      resolve(ok);
    };
    try {
      locks
        .request(TAB_LOCK_PREFIX + id, { ifAvailable: true }, lock => {
          settle(!!lock);
          if (lock) return new Promise(() => {});
        })
        .catch(() => settle(true));
    } catch {
      settle(true);
    }
  });
}
// 定下这一页的名号：sessionStorage 里的号拿得到锁就用它（刷新、重开时原来的页已经结束，锁自动放开了）；
// 被另一活页占着（复制标签页带来的同号）就换一个新号记进 sessionStorage 再拿
async function claimTabId() {
  if (await holdTabLock(TAB_ID)) return TAB_ID;
  TAB_ID = uid();
  try {
    sessionStorage.setItem("yan-tab", TAB_ID);
  } catch {}
  await holdTabLock(TAB_ID);
  return TAB_ID;
}
let suppressViz = false;
let followBottom = true,
  autoScrolling = false;
const scrollPositions = new Map();
