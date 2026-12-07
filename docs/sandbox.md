# 权限与沙箱

[← 文档目录](README.md) · [English](en/sandbox.md)

本机桥接仅监听 `127.0.0.1`，只受理发往本机地址的请求（防 DNS 重绑定），别的网站连模型转发也借不了道；指令逐条可见，权限分问而后行 / 审而后行 / 径行三档，默认逐条请示；默认套着沙箱（问而后行里从严、拦下的转为请示，审而后行与径行用宽档）；导出的备份不含 API Key

## 三档权限

指令有三档权限，言与行都可在输入框旁循环切换，欢迎页小签与「设置 → 工具」决定新对话默认。

- **问而后行**：明确只读的开发与系统检查径直执行（允许 Select / Sort / Format / JSON 等纯展示管道；`git diff` / `show` 与带补丁的 `log` 要写明 `--no-textconv --no-ext-diff` 才算只读，仓库配置里的外部 diff 与 textconv 能跑任意程序），其余从输入框上方浮出「请示」，可运行、跳过或径行。
- **审而后行**：不弹请求，由桥接代审。常规开发、依赖安装、Git（含回退与清理）、联网、进程、整机查看照常，普通文件可改到目录外（开着沙箱时会加审，见下），只把提权、账户 / 服务 / 防火墙 / 安全设置、磁盘与启动配置、藏字的指令、工作目录之外的整目录删除（带 -Recurse 删别处的一整片，删进去就难以恢复）、往 Windows / Program Files 这类系统目录里写等明确会伤及系统或难以恢复的动作当场回绝。「设置 → 专司」里开了审查，规则标疑的那一步（上面会被回绝的指令，指令把东西送出去：HTTP 上传、`git push`、`gh` 的写操作、远程复制、发布包、写网络共享，外发时网址里带着一长串用户没给过的参数或带着内容 POST 出去，连本机与内网地址的，改 MCP 配置的，往 Skill 目录里写，MCP 的写操作——游目的浏览器只审跳到带长参数的网址、往网页里填进一段你没说过的字、上传文件与在网页里跑代码，点击、按键、翻页不审）改交另配的审查模型照你的原话再判：它只看你说过的话、图里的目标与守、将要做的那一步，不看网页与文件的内容，也不看主模型怎么说；准了照做，驳了把理由交回主模型叫它换条路，仍不弹请示，一答里连驳三回或共驳二十回即叫它停手向你说明；审查不可用时，已送审的标疑操作通常不执行（单纯越界例外，见下）；未开启审查时仍照规则。审查看到的是你这一答说的与更早说的两节，更早的只作背景；不过授权跟的是这件事：这一答又要过、或只是在问进展、催着继续同一件事，先前那次的授权仍算数，另起一件不相干的事才从严。有三样审查准了也不放行，是底线：碰存储根里的配置、备份与登录文件，指令调言自己的桥接（它的接口不经请示与沙箱），藏字或动态拼接的指令（审查看不见它实际要跑什么）。
- **径行**：不再加这层审查。

三档由严到宽：径行 ≥ 审而后行 ≥ 问而后行，沙箱也按档位分严宽（见下）；唯一的例外是开了审查的审而后行——系统级的动作经审查准了可以做，径行不审，开着沙箱时这些就一概不做，那是不问不审时最基础的防护。文件工具经本机桥接执行。

联网工具（翻网页、问接口、下载）连本机与内网地址也照这三档：问而后行不碰，审而后行交审查、准了才连，径行直连；问接口与下载对 127.0.0.1 / localhost 一直放行。地址先解析、连之前就判，首跳被拒时一个字节都没发出去。审准的许可只放行首跳，不随重定向继承。若已访问的地址把请求转到本机或内网，那一跳此前已经发出：这一跳不再跟，也不重发（免得同一件事做两遍），只把要跟的地址交回，由模型自己决定跟不跟。

审查开启时，明确的认证请求头、网址中的认证字段、游目有可识别名称的密码与验证码输入也纳入审查，不受长短阈值影响；送审参数中的这些认证值会遮住，实际请求不改。普通搜索参数与短输入仍照原先的规则。

## 沙箱

言与行的指令与文件工具都套着一层沙箱，由桥接执行，默认开启，只在「设置 → 工具」有一个总开关。指令规则是静态筛查，不等于进程隔离。沙箱按指令权限分两档。

**宽的一档**给审而后行与径行，只守系统本身：注册表、服务、计划任务、防火墙、账户、磁盘、提权、执行策略、藏字的指令与别名、往 Windows / Program Files 这类系统目录里写；联网、写到目录之外、读 `.env`、改 `.git` 内部不因宽档而禁止，文件工具按「可及范围」走。往外发的几样（见上）只在审查开着时交审查，审查没开即照宽档放行。

**目录外改动**：开着沙箱的审而后行中，能识别出落到目录外的改动会另送审；目录内照旧，目录外只读（含复制进来时的来源）不因越界送审。指令做静态筛查；文件工具按桥接认定的落点送审（含下载，只送落点与操作，不另送待写的正文），仍须符合「文件工具可及范围」。只因越界而送审的一步，未配置审查模型、或审查不可用时，按原有规则检查，行迹注明未经过模型审查。不因此绕过任何现有规则；明确驳回不执行，同时命中其他送审规则时仍按原来的审查要求走。不弹人工请示。目录外文件不在工作目录的检查点里，不能靠「退回」恢复。

**严的一档**给问而后行，下面三道。严的沙箱会拦下的指令不直接回绝，而是照样浮出请示、写明它会被拦的原因，批了这一条就在沙箱外执行，步骤上记一笔「出沙箱」。

- **目录**：**改动**不出工作目录或卷宗（写、删、搬与重定向都不用 `..` 上溯、`~`、`$env:USERPROFILE` 与目录外的绝对路径），**查看**则可及整台机器——给电脑做检查本就要翻系统目录、注册表、进程与日志，锁住读等于把这件事堵死。文件工具那一路仍是目录内，不认「全盘」；`.env`、密钥与凭据文件读写皆拒，`.git` 内部不写，检索也不翻机密文件。
- **指令**：动系统的（注册表、服务、计划任务、防火墙、账户、磁盘、关机、提权、执行策略）、藏字的（编码指令、`Invoke-Expression`、拼出来的命令名）、直接外联的（`curl` / `iwr` / `wget`，指向本机 127.0.0.1 的放行）一律拒绝，装依赖走包管理器、查资料用检索工具。
- **环境**：指令看不到名字像机密的环境变量（KEY / TOKEN / SECRET / PASSWORD……）——这一道不分两档，沙箱开着就滤。

宽档拒下的指令带一句原因回给模型，照原因改写即可。外联只认真在联网的写法（`[System.Net.…]`、`New-Object Net.…`），`rg HttpClient` 这类只是搜字的不算。

另有一道不随档位、也不随沙箱开关：存储根里的 `配置.json`（内有 API Key）、`配置备份/` 与 `ChatGPT 登录.json`，文件工具、检索与指令一概不碰——模型读得到它们，就可能被网页或文档里的一句话骗去把 Key 拼进网址发走；写得到，就能自己关掉沙箱、改预设。要改设置在设置里改。只认桥接此刻的存储根，别处同名的文件不受牵连。

静态筛查只判它认得出的指令写法，不检查脚本实际执行的操作，也不是全流量外发监控。Windows 没有这层之外的系统级写盘隔离；macOS 的问而后行在沙箱开启、系统有 `sandbox-exec` 时另加写盘约束，限在工作目录、临时目录和指定缓存等位置，不接管读取和联网。已脱离桥接所管进程树的进程不保证能收回。

关掉沙箱不会改变对话的指令权限档位；审而后行仍照常审查，问而后行仍会请示。只有在沙箱开启且该对话为问而后行时，「文件工具可及范围」被覆盖为「目录内」；其余情况下沿用已选的范围。这一项不限制指令。

前台指令等满 `timeout`（默认 120 秒，至多 600 秒）不掐，转入后台接着跑、结束时叫醒模型（见[言与行 · 执事](work.md#文件工具)）；输入框的「止」不取消已挂上的后台；要撤，告诉模型用 `check_command` 结束它。

查看放开到整机之后，工作目录之外的普通文件（浏览器数据、聊天记录之类）也在模型读得到的范围内——只有 `.env`、密钥与凭据这类按名字认得出的另有专条。请勿将工作目录指向不希望被改动的位置。

「设置 → 工具」一栏专管模型能动手的边界：沙箱、新对话的三档指令权限、文件工具可及范围。

### macOS 指令

下面这些与 Windows 的规则放在同一张清单，不按运行平台分开；除下面单列的 sudo 整词规则外，只认指令位上的命令，`echo "launchctl load x"` 这样的普通参数不算。普通引号参数里的括号与换行不会制造指令位。`if`、`elif`、`while`、`until`、`!`（后跟空白）、`then`、`do`、`else`、`exec`、`nohup`、`nice`（可带 `-n N`）、`time`、`timeout 时长`、`command`、`xargs`、`env` 与环境变量赋值（值可用成对引号包住并带空格）可作前缀；`case` 分支引号外的 `)` 后也算指令位。单层 `sh` / `bash` / `zsh` / `dash` / `ksh -c`（含 `-lc`、`-ce`、`-o pipefail`、`--norc`、`--rcfile X`、`-c --` 与 `.exe` 后缀）筛查执行字符串里的内容。`command -v launchctl` 是查名字，放行。

| 命令 | 严、宽、审三档都拦的修改 | 放行的查询与操作 |
| --- | --- | --- |
| `launchctl` | `load`、`unload`、`bootstrap`、`bootout`、`enable`、`disable`、`kickstart`、`submit`、`remove`、`start`、`stop`、`kill`、`attach`、`setenv`、`unsetenv`、`config`、`debug`、`reboot` | `list`、`print`、`print-disabled`、`getenv`、`blame` |
| `defaults` | `write`、`delete`、`import`、`rename`，含 `-currentHost` / `-host` | `read`、`domains`、`find` |
| `crontab` | `-e`、`-r`、安装文件、从 `-` 读入或不带参数从管道读入，含 `-u user`；只放行 `-l` 查询 | `-l`，`-u user` 可在前或在后 |
| `networksetup` | `-set*`，创建、删除、增减、重命名、复制、排序网络服务、切换位置、探测新硬件与连接或断开 PPPoE | `-get*`、`-list*`、`-show*` 等查询 |
| `diskutil` | `erase*`、`partitionDisk`、`reformat`、`zeroDisk`、`secureErase`、`repairVolume`、`repairDisk`；`apfs deleteVolume` / `deleteContainer` / `addVolume` / `resizeContainer` | `list`、`info`、`verifyVolume`、`mount`、`unmount`、`eject` |
| `security` | `-i` 交互模式、`-p` 提示符、`add-*`、`delete-*`、`set-*`、`create-*`、`remove-*`、`import`、锁定或解锁钥匙串、安装 MDS、导入信任设置、显式修改钥匙串列表与默认项、用户信任开关、写或删授权策略、提权执行 | 列表、默认项查询、`show-keychain-info`、不带 `-w` / `-g` 的密码项查找 |
| `socketfilterfw` | `--set*`、`--add`、`--remove`、`--blockapp`、`--unblockapp` 及其前缀缩写（`--setg`、`--a` 等） | `--get*`、`--listapps` 及 `get`、`l`、`h` 开头的缩写 |
| `sysadminctl` | `-addUser`、`-deleteUser`、`-newPassword`、`-resetPasswordFor`、`-secureTokenOn`、`-secureTokenOff`；`-autologin`、`-guestAccount`、`-afpGuestAccess`、`-smbGuestAccess`、`-automaticTime`、`-use12HourClockForLoginWindow` 与 `-screenLock` 的 `status` 以外取值 | 各 `status` 查询与 `-secureTokenStatus`、`-filesystem status` |
| `dscl` | `-create*`、`-delete*`、`-append`、`-merge`、`-change*`、`-passwd`、`-mcxset`、`-mcxedit`、`-mcxdelete*`、`-mcxexport`、`-mcximport`；不带子命令的交互模式同样拦 | 只放行 `-read*`、`-list`、`-diff`、`-search`、`-mcxread`、`-mcxhelp`、`-auth`、`-authonly`（前导横线可省，`cat` 与 `.` 同 `read`、`ls` 同 `list`）；`-raw`、`-plist`、`-url` 只管输出格式，不拦 |

严档拦下后转用户请示；宽档在径行或审查关闭、连不上时回绝，审而后行开着审查时仍可交审查模型批准。`security find-generic-password` / `find-internet-password` 带 `-w` 或 `-g`（含 `-gw`）、`security export`，以及 `security dump-keychain -d`（含 `-dg`）导出明文内容，只在严档转请示，宽档与审档放行。`osascript` 在严档整条转用户请示；宽档与审档只拒 AppleScript 的 `with administrator privileges` 与 JXA 的 `administratorPrivileges: true`。`sudo` 先线性剥去单双引号里的内容（识别转义），余下文字只要有空白或 `; & | ( )` 等分隔符围住的整词 sudo，严宽审都拦；因此 `echo sudo x`、`ssh -t host sudo reboot` 也拦，`sudoers`、`visudo`、`rg 'sudo' src` 不算。单层 `bash -c "sudo id"` 和带引号的程序路径 `"/usr/bin/sudo"` 仍由指令位规则拦下；sudo 本身不归不可审档。

改写指令的几种写法不可审：指令位上的 `eval`、`source <(...)` / `. <(...)`、`sh <(...)`、`bash -c "$(...)"`，以及任意来源经管道交给 `sh` / `bash` / `zsh` / `dash` / `ksh` / `powershell` / `pwsh` 执行（含管道后换行、`env sh` 与带引号的 Shell 路径）；审查准了也不放。普通的 `source ./env.sh`、`sh script.sh` 不属这几种写法；普通参数被引号包住时，里面的 `|` 不算管道。别名定义（`alias name=...`、`Set-Alias` 等，含赋值右侧）严宽都拦，仍可交审查模型；`echo Set-Alias` 不算定义。

目录约束的写动词补有 `chmod`、`chown`、`chflags`、`ln`、`rsync`、`ditto`、`sed -i`（含 `-Ei`、`-ni`）。sed 的脚本参数不当路径；`rsync`、`ditto` 找来源时跨过带值选项，`--exclude .git/` 这样的过滤模式也不当写入路径。复制、同步与链接的第一个来源路径可在目录外，如 `cp -r /Users/a/src ./backup/`、`rsync -a --exclude node_modules /Users/a/source/ ./backup/`、`ditto -V /Users/a/file.zip ./file.zip`、`ln -s /opt/homebrew/bin/node ./node`；只豁免当次来源参数，目标以及日志、临时目录等写入参数仍受目录约束，`rsync --remove-source-files` 会删来源，不豁免。

未列出的子命令不因这张表而拦（`crontab` 仅放行 `-l` 查询，`dscl` 仅放行表内列的查询动词，`socketfilterfw` 只放行 `get`、`listapps`、`help` 开头的长选项）；本次不另列 `csrutil`、`pmset`、`nvram`、`spctl` 全局开关。显式提权仍由共用规则拦下。静态筛查不解析完整 Shell 语法，也不跟踪符号链接或脚本内部的操作；多层嵌套的 `bash -c "bash -c 'sudo rm -rf /'"` 仍可能放行。
