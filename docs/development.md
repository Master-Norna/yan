# 代码结构与开发

[← 文档目录](README.md) · [English](en/development.md)

零依赖、无转译：源码分成多段，桥接在请求 `/support.js`（`prompts/` 在前、`src/` 在后）与 `/app.css` 时按路径顺序即时拼接（子目录就地展开）（ETag 取各段的路径、大小、修改时间及拼接长度），改这些段刷新即生效，改桥接则需重启；拼接结果不落成文件，仓库里没有拼好的产物。

| 目录 / 文件 | 内容 |
| --- | --- |
| `src/` | 页面脚本，按领域分段，拼进同一个闭包：`00-state` 数据模型（Store / Conversation / Message / Step / Profile… 以 JSDoc typedef 写在顶部）与跨领域的页面状态，`01-bridge` 与桥接说话的唯一口子（接上、总线、`bridge()`），`01-store/` 存储（各段自带自己的常量与簿记，`90-open` 在它们立起之后读出 `store`），其后是对话数据、笔意图标与小工具、Markdown、启动、言 / 行两态与欢迎页（`06-mode-welcome/`：目录与权限档位、欢迎页、目录签与附件签、开合对话）、渲染与画法（`07-render/`）、行迹（`08-trail/`）、附件、旁注、记忆、外观、输入区、文件与卷宗（`13-files/`）、对话引擎（`14-chat-engine/`：历史、进行中的活、发送、读流、轮次、拟题、系统提示、上下文压缩，以及信箱——把帮手、后台指令与定时回报送给该醒的那一个）、工具（`15-tools/`）、接口与余墨（`16-api`）、设置（`17-settings/`）、计数与导航、导出、图（`19-intent/`：一件工程要成立的结论图，存在目录的 `.yan/图.json`、跨对话沿用——理顺改动、判状态与回归、写给模型读的字，凭据的登记，读写与附着、收尾前对照，卡片上那张图的摆法与画法）、分组、听音、游目（`26-stage/`）。一块写大了就拆成同序号的子目录，里面各段照名字顺序就地展开，拼出来与一个文件无异。各领域自己的状态写在自己那一段开头，不往 `00-state` 堆。`types.d.ts` 是给类型检查用的全局声明，运行时不加载 |
| 登记表 | 扩展言的几处口子都是一张表，加一样东西只加一份登记：**工具**（`src/15-tools/`，一件一份：给谁用、可否并发、有无副作用、怎么执行、行迹怎么画、带给下一问的摘要；作答途中从外面递进来的话——补言、回报、传话——也登记在这张表里，`replay` 写明它给模型的那一条，当场递上与往后重装这一答（下一问、续写、压缩转写都经 `answerParts`）走同一个写法，递得进去的往后就重装得出来；交给模型的定义、执行、行迹卡片、出处都从这张表派生，另在 `prompts/tools.js` 写一段说明）、**模型接口**（`server/model/` 的 `PROVIDERS`：往哪发、带什么头、请求体与事件流怎么换、怎么列模型、档位有无定表；页面只说 OpenAI chat.completions 的话）、**设置栏**（`src/17-settings/00-panel.js` 的 `SETTINGS_TABS`：画法与接事件一对，面板可写在自己的领域里）、**系统提示**（`prompts/assistant.js` 末的 `order` 表）、**正文嵌件**（`src/04-markdown/00-markdown.js` 的 `EMBEDS`：认哪种围栏、写到一半的占位、写完的样子、画进页面后起来的一步；交互网页是其中一份）、**文件种类**（`src/13-files/00-kinds.js` 的 `FILE_KINDS`：扩展名、大类、件图、预览器怎么看、正文怎么抽）、**浮层**（`src/03-ui-utils.js` 的 `LAYERS`：Esc 收最上面开着的一层，各层登记在自己那一段）、**菜单**（`openMenu`：一列项，按钮与点了做什么出自同一份）、**消息动作**（`src/07-message-actions.js` 的 `MESSAGE_ACTIONS`）、**凭据**（`src/19-intent/05-anchors.js` 的 `ANCHOR_KINDS`：图里一项凭什么成立——写法、多久取一回指纹、怎么取、怎么说给人听、罩不罩得住某个改过的文件；文件、目录、探针、测试各一份）。新功能先看它是哪张表的一份登记；哪张都不是，先立表再落第一份 |
| `styles/` | 样式，按层次分段（基础与主题、布局、欢迎页、对话、正文内容、文件、输入区、设置、行迹、组件、动效与响应式、纸墨皮肤）；顺序即层叠顺序 |
| `i18n/` | 界面的英文译文表 `en.js`：键是界面上的中文原文（带变量的记作 `{0}`，译文里 `{0\|question\|questions}` 按数挑单复数）。页面上给人看的字写成 `t("…")` 或 `` t`…${x}…` ``；桥接回的整句报错在显示处（提示条、对话里的报错、设置的状态行）过 `tr()`，逻辑里仍认中文原文。印章与给模型看的话不进表。界面为英文时才由 `theme-boot.js` 载入（没手动选过则随浏览器语言）；`test/unit/i18n.test.mjs` 查漏译，`test/i18n.mjs` 测实际页面 |
| `prompts/` | 内置提示词与工具说明，拼 `/support.js` 时排在最前（闭包之外），见其 README |
| `web/` | 页面外壳，桥接挂在站点根上：`index.html`（骨架与写死的初稿）、`theme-boot.js`（开页前定深浅色、季节与语言）、`preview.html` + `preview-runtime.js`（交互内容与 JS 计算的隔离沙箱）、`icon.svg`。`web/` 本身即静态白名单，加一件只需放进去 |
| `server.js` · `server/bus.js` · `server/model/` · `server/web.js` · `server/search.js` · `server/headless.js` · `server/http.js` · `server/lifecycle.js` · `server/root-lock.js` · `server/work/` · `server/chats.js` · `server/store.js` · `server/files.js` · `server/video.js` · `server/sandbox.js` · `server/mcp/` · `server/skills.js` · `server/env/` · `server/mirror.js` · `server/stage.js` · `server/taskbar.js` · `server/platform.js` · `server/headless-proxy.js` · `server/checkpoints.js` · `server/timers.js` · `server/usage.js` | 本机桥接：`server.js` 管门禁、接口表、静态与拼接，`server/bus.js` 是总线（一个页面一条事件流，长请求的响应都从它回去，页面只常占一条连接，不被浏览器同源六条连接的上限卡住），`server/model/` 管模型转发（测试连接、列模型、对话；OpenAI 兼容、Anthropic、ChatGPT 订阅各一份登记；别家事件流换回 chat.completions 分块的骨架在 `sse.js`，各家只写一个事件换成什么；交给页面的只有事件流，流还是整份看正文开头，也只在这里判），`server/web.js` 管联网（地址门禁、翻网页、调接口；翻网页与抓取只经 `fetchPublicResponse`，更新只认固定主机表、走全局代理），`server/search.js` 管检索（几家检索源登记成表、按序试，结果答非所问即换下一家），`server/headless.js` 是检索与翻网页兜底用的无头浏览器（本机 Edge / Chrome，按需起、闲三分钟关，页里每个请求都过地址门禁），`server/http.js` 是各接口共用的读写 JSON、出错回 400、收直传的原件与原子写盘，`server/lifecycle.js` 是便携包的空闲退出（普通请求与总线共用一份在途计数，没有在途请求、也没有后台作业，静默 30 秒才退），`server/root-lock.js` 让同一存储根只由一个桥接持有（标记按根路径放在系统临时目录，每次启动各一份，后来者不会误删前一任的）；`server/work/` 是执事接口（`index.js` 落点与沙箱筛查、指令与后台指令的接口并装配其余几段，`files.js` 写、读、改、下载，`find.js` 列目录与检索，`intent.js` 图的读写与内容指纹，`paths.js` 目录内外与越界链接，`text.js` 编码认读，`shell.js` 起指令、收进程树与后台指令，`locks.js` 同一文件的写锁，`atomic.js` 先写临时文件再替换的原子写，`picker.js` 系统的选择框（目录、文件），`office.js` Office 原地编辑（只改选中的 XML，ZIP 其余记录原样搬运，8 MB 上限））与卷宗目录接口（`archive.js`：列、收、取、删）；对话目录接口（全量或按 ID 读、存、删）、附件目录接口（存、取、删、清）与存储目录（配置的读写、换位置；有对话正作答、后台指令在跑或环境正在准备／清空时不换）；MCP 服务池（起、连外部服务，列工具、调工具）；技能（`skills.js`：照 SKILL.md 写法认存储根的 `技能/` 一处，列出、只读技能目录之内的文件，并存、删）；沙箱环境（装、查、清，给桥接起的进程接上）；视频换壳（浏览器认不得的封装借环境里的 ffmpeg 换进 MP4）；下载源自适应（`mirror.js`：环境与游目共用，镜像与官方各取一截比快慢）；游目的浏览器接法（`stage.js`：给 Playwright 补调试口与放行，替页面问调试口地址；`taskbar.js`：屏幕外那扇窗不占任务栏）；碰系统的几件事（`platform.js`：开网页、开文件、在文件管理器里显出、收进程树、找本机浏览器、读系统代理，Windows 与 macOS 各一份）；无头浏览器的本机代理（`headless-proxy.js`：连接时只用验过的 IP）；检查点（`checkpoints.js`：一答头一回动手前记下目录的样子，可整个退回；文件按内容哈希存一份，不靠 git）；候的等时刻（`timers.js`：约好的时刻记在存储根，到点交给页面，重启不丢）；用量簿（`usage.js`：页面报增量，按日按类加进 用量.json）；沙箱的三道筛（指令、路径、环境变量）是纯函数，单独一段 |
| `test/` | `npm test` 先跑 `test/unit/`（Node 自带的 `node --test`，把 `src/` 拼起来在 Node 里测纯函数：工具参数救治、流式分段、diff 计数、余墨、思考档位、只读指令、输出裁行、沙箱筛查……几秒跑完），再跑端到端：起假模型接口、测试桥接与无头 Edge / Chrome，逐个跑用例（对谈、执事、言行合一与卷宗、差遣、旁注、记忆、分组、余墨与历史、表单、健壮性、桥接安全）；Windows 与 macOS 都跑（指令类的测试数据按平台给 PowerShell 或 sh 写法，见 `test/helpers/shell-command.mjs`）。推到 `main` 与每个 PR 都由 GitHub Actions（`.github/workflows/ci.yml`）在 Windows 上跑单测、类型检查、格式检查与端到端，这两项挡合并；macOS 全套（类型、单测、端到端）也跑，不挡 |
| `pack/` | 便携包：`pack.mjs` 按宿主打 Windows x64 或 macOS arm64 ZIP，两者都带官方 Node。Windows 用 `言.exe`（`launcher.cs`，由系统的 `csc` 编译）启动，macOS 用 `start.command`。见[启动与运行](start.md) |
| `server/build.js` | 拼接规则（桥接与单元测试共用）；`npm run format` 用 Prettier 统一格式，`npm run check` 用 `tsc --checkJs` 做类型检查（页面按 `jsconfig.json`，桥接按 `jsconfig.server.json`）——Prettier 经 npx 临时取用，TypeScript 与 Node 的类型表装进不入库的 node_modules（`--no-save`），只在开发时，不进运行时、不进依赖 |

几条跨模块的边界只有一处定规矩：开工共用 `claimTurn`（正文、新对话、旁注、续帮手与回报），认领回来重查目录退回；旁注在 `withSideTurn` 内通过检查后才改记录并注册作业。模型的上游请求共用 `fetchUpstream`，各家与生图只给地址、鉴权和请求体。配置、候、环境与附件写入等接口经 `store.scopedRoute` 绑定发起时的根；换根成功通知定时模块重排，页面清掉上一根的配置同步簿记，读回经 `storeBridge` 核对所属根，不能让迟到回话释放新请求的锁或拿旧基准并新数据。

沙箱新增的命令参数规则共用 `shellText` 的执行范围与引号跨度，经 `commandInvocations` / `argumentsAt` 识别命令和参数。写操作判定与紧贴 `-o` 的路径提取同走 `scanWrites`；provider 别名规则只看目标参数。改这类规则时，要组合验证赋值、缩进、单层壳与参数引号，并同时检查普通字符串和值参数，再与固定的修前提交回放真实指令。

内置提示词的写法、拼接次序与轻重之分，见 [`prompts/README.md`](../prompts/README.md)。

## 定期整理

除回归与死代码外，也检查功能是否做复杂了：同一种业务类型是否重复定义、不同入口是否各写一套相同流程、已定的简化是否还拖着旧兼容状态，以及能否抽成已有调用方可复用的小模块。以删掉重复政策、减少状态和分支为收益，不为缩短文件或凑行数增加抽象。

页面调用桥接只用同源根路径，不再保留可切换的接口地址状态。文件、附件、技能与备份的下载共用 `src/03-ui-utils.js` 的 `downloadHref`，文本下载经 `downloadText`；调用方仍决定原件来源与文件名，Blob URL 才按需回收。数据模型中相同的作答状态、思考块、行迹摘要与接口种类在 `00-state.js` 各定义一次；消息与帮手、模型配置与专司仍保留各自的必填／可选字段。模型卡与专司卡共用 `handleEndpointAction` 取列表、测试连接；审查专司同样提示模型未列入清单，生图不以文本模型清单判定。模型非事件流正文复用 `server/web.js` 的 `readLimitedBytes`，探头读过的字节也计入限额；事件流仍逐块透传，不套这条整份正文上限。

## 按需验证

Windows 另跑 Node 22 的轻量单测，核对 `engines` 下限，先作参考；Windows 与 macOS 的端到端失败时都上传截图。版本号两处一致由单测守着。

`test/prompt-size.mjs` 随端到端套件运行，只报四档提示词体量，不做断言；要更新基准时另跑 `node test/prompt-size.mjs --save`。

以下几件不进常规跑批：

- `node test/sandbox-replay.mjs --diff`：拿存储根里真实用过的指令回放沙箱规则，含历史版本、旁注与另存的帮手行迹；改 `server/sandbox.js` 后必跑。
- `npm run pack:smoke`：按宿主打包，再解压冒烟；也可分开跑 `npm run pack` 和 `node pack/smoke.mjs`。Windows 跑解出的 `言.exe`，也验已有只读 `桥接.log` 不挡启动；macOS 跑解出的 `start.command`。两边都用包内 Node 起桥接、核对 `/api/bootstrap` 的版本与首页，不打开浏览器。发版前两个目标都跑。`.github/workflows/pack.yml` 在打包、启动相关的 PR 中按路径触发，也可手动运行；Windows x64 与 macOS arm64 各跑一遍，通过后各自上传 ZIP，不发 Release，不挡合并。
- **Finder 首启另验**：CI 冒烟不覆盖访达。另在 Apple 芯片 Mac 上用访达解开下载的 ZIP，双击 `start.command`，核对首次安全提示、终端与浏览器。
