// 言 · 沙箱：给执事与卷宗的指令、文件工具划一道界。守三样：
//   目录——改动不出工作目录（写、删、搬与重定向：相对路径不上溯，绝对路径只认目录之内，不往用户目录与系统目录里写）；
//         查看则可及整台机器——给电脑做检查本就要翻系统目录、注册表与进程，锁住读等于把这件事堵死。
//         机密文件另有读写限制；.git 内部限制直接改动。严档的结构化文件工具仍只及工作目录内；
//   环境——指令看不到机密环境变量（名字里带 KEY / TOKEN / SECRET / PASSWORD 之类的一律不传；页面配置里的 API Key 本就不进桥接进程）；
//   指令——动系统的（注册表、服务、计划任务、防火墙、账户、磁盘、关机、提权、执行策略）、藏字的（编码指令、Invoke-Expression、拼出来的命令名）、
//         直接外联的（curl / iwr / wget 之类，指向本机的除外）一律拒绝，装依赖走包管理器。
// 以上是严的一档（screenCommand），给「问而后行」：拦下的由页面转给用户请示，批了这一条就出沙箱跑。
// 「审而后行」「径行」用宽的一档（screenLoose），只守系统本身，见其说明。
// 此模块做静态筛查并返回命中原因；macOS 严档在启动 shell 时另加写盘隔离（见 work/shell.js）。
// 纯函数，不碰文件系统；由 server/work/index.js 装配，test/unit 直接测
"use strict";
const path = require("node:path");
const { pathIsInside } = require("./work/paths.js");

const SECRET_ENV = /KEY|TOKEN|SECRET|PASSW|CREDENTIAL|AUTH|COOKIE|PRIVATE/i;
// 「指令位」：一行的开头，或 ; & | ( { 与引号外的 ) 之后（& 调用、脚本块也算），只有站在这个位置上的词才算在执行它——
// 「npm run format」「echo shutdown」里的 format / shutdown 不是。
// 套一层壳的也算：cmd /c、powershell -Command、pwsh -c 后面跟的整段都在执行——指令本就由 PowerShell 跑，
// 「powershell -Command "Set-Content C:\x y"」与直接写没有分别；这类壳之后同一行里的任何词都按指令位看，宁可多拦。
// 赋值的右边也在执行（$r = reg delete …）；右边是带引号的字串（$mode = "copy"）不算
// 指令位与包装前缀只吃行内空白，不能从每个行首重扫后续空行。
const INLINE_SPACE = String.raw`[^\S\r\n]`;
const SHELL_WORD = String.raw`(?:"(?:\\.|[^"\\\n])*"|'[^'\n]*'|[^\s"';&|()]+)`;
// xargs / env 的普通选项仍供其它命令规则使用；sudo 不靠枚举包装词的选项来识别。
const ENV_VAL_OPT = String.raw`(?:-(?:[0iv]*)?[uCSP]|--(?:chdir|split-string|unset))${INLINE_SPACE}+${SHELL_WORD}`;
const ENV_NOVAL_OPT = String.raw`-(?!(?:[0iv]*)?[uCSP](?:${INLINE_SPACE}|$)|-(?:chdir|split-string|unset)(?:${INLINE_SPACE}|$))[^\s"';&|()]+`;
const ENV_OPTS = String.raw`(?:${ENV_VAL_OPT}|${ENV_NOVAL_OPT})`;
const EXEC_VAL_OPT = String.raw`-[cl]*a(?:${INLINE_SPACE}+${SHELL_WORD}|[^\s"';&|()]+)`;
const EXEC_NOVAL_OPT = String.raw`-[cl]+`;
const EXEC_OPTS = String.raw`exec(?:${INLINE_SPACE}+(?:${EXEC_VAL_OPT}|${EXEC_NOVAL_OPT}))*(?:${INLINE_SPACE}+--)?`;
const prefixWith = xargs =>
  String.raw`(?:(?:if|elif|while|until|!|then|do|else|${EXEC_OPTS}|nohup|nice(?:${INLINE_SPACE}+-n${INLINE_SPACE}*-?\d+)?|time(?:${INLINE_SPACE}+-p\b)?|timeout${INLINE_SPACE}+(?:-[kK]${INLINE_SPACE}*\d+(?:\.\d+)?[smhd]?${INLINE_SPACE}+)?\d+(?:\.\d+)?[smhd]?|command(?:${INLINE_SPACE}+-p\b)?(?:${INLINE_SPACE}+--)?(?=${INLINE_SPACE}+\S)|env(?:${INLINE_SPACE}+${ENV_OPTS})*|[A-Za-z_]\w*=(?:${SHELL_WORD})?${xargs})${INLINE_SPACE}+)*`;
const PREFIX = prefixWith(String.raw`|xargs(?:${INLINE_SPACE}+-[^\s"';&|()]+)*`);
const SHELL_COMMAND = String.raw`(?:[^\s"';&|(){}]*/)?(?:ba|z|da|k)?sh(?:\.exe)?${INLINE_SPACE}+(?:--(?:rcfile|init-file)${INLINE_SPACE}+${SHELL_WORD}${INLINE_SPACE}+|--[\w-]+${INLINE_SPACE}+|-o${INLINE_SPACE}+\S+${INLINE_SPACE}+|-(?!o\s)[^c\s-]+${INLINE_SPACE}+)*-[a-z]*c[a-z]*${INLINE_SPACE}+(?:--${INLINE_SPACE}+)?`;
const SHELL = String.raw`${SHELL_COMMAND}["']?`;
const PS_ASSIGN = String.raw`\$[\w:]+${INLINE_SPACE}*=(?=${INLINE_SPACE}*[^\s"'])`;
const CMD =
  String.raw`(?:^|[;&|({)\n]|${PS_ASSIGN}|\bcmd(?:\.exe)?\b[^\n]*?/[ck]|\b(?:powershell|pwsh)(?:\.exe)?\b[^\n]*?(?=[\s"'&]))${INLINE_SPACE}*["']?(?:&${INLINE_SPACE}*["']?)?` +
  PREFIX +
  // 第二段前缀必须跟在 Shell 后，避免两段前缀任意切分造成回溯。
  String.raw`(?:${SHELL}${PREFIX})?`;
// 带引号的命令名要两头都有引号（& "reg.exe" delete）：rg "start|shutdown" src 里的 |shutdown" 是搜字。
// args 是非跟不可的参数，不写就只认命令名到此为止；后面贴着 | 或 ) 的不算，(start|shutdown) 多半是一段正则
// 子命令同样可能被引号包住：PowerShell 与 sh 都会把 "add" 还原成 add 交给程序，
// 而规则按原文匹配，一字不差的 reg add 拦得住、reg "add" 就漏了。引号可选，但两头要配对
// （半拉的引号本来就跑不起来，不必替它开脱）；每个 cmd() 用一个自己的组名，拼进别的正则时才不会撞。
let cmdQuoteSeq = 0;
const cmd = (names, args = "") => {
  const name = String.raw`(?:${names})(?:\.exe|\.com)?`;
  if (!args) return new RegExp(String.raw`${CMD}(?:(?<=["'])${name}["']|${name})(?=[\s;}]|$)`, "im");
  const quoted = `sub${++cmdQuoteSeq}`;
  return new RegExp(String.raw`${CMD}(?:(?<=["'])${name}["']|${name})\s+(?<${quoted}>["']?)(?:${args})\k<${quoted}>`, "im");
};
// cmdlet 带连字符，不会是正则里的一个词，后面贴着什么都算：$(Stop-Computer)、Stop-Computer|x、powershell -c "Stop-Computer"
const cmdlet = (/** @type {string} */ names) => new RegExp(String.raw`${CMD}(?:${names})(?=[\s;|&)}"']|$)`, "im");
// 改「项」的 cmdlet 与它们在 Windows PowerShell 里的别名（ni = New-Item、sp = Set-ItemProperty……）：注册表那条与写动词表都用
const ITEM_WRITERS = String.raw`(?:New|Set|Remove|Clear|Rename|Copy|Move)-Item(?:Property)?|ni|si|ri|cli|rni|rn|cpi|mi|sp|rp|clp|rnp|mp`;
// 定义别名等于给写动词换个名字，静态筛查就认不出来了；与 Invoke-Expression 同属「藏字」
const ALIASING = new RegExp(String.raw`${cmd("(?:Set|New)-Alias|sal|nal").source}|${CMD}alias\s+[^\s=]+\s*=`, "im");
// Set-Item / New-Item（PowerShell 里也写作 si / ni）往 alias: 或 function: 这个 provider 路径上写，就是在定义别名。
// 只看 Path / LiteralPath 或首个位置目标；Value（含缩写）、Name 等参数里的同名文字不算。
// 这里只登记目标参数与不带值的开关，其余命名参数跨过一个值，支持 PowerShell 的参数缩写与开关别名。
const ITEM_TARGET_PARAMS = ["path", "literalpath", "pspath", "lp"],
  ITEM_SWITCH_PARAMS = ["force", "passthru", "confirm", "cf", "whatif", "wi", "verbose", "vb", "debug", "db"];
function providerTargetIn(args) {
  const provider = value => /^(?:Microsoft\.PowerShell\.Core\\)?(?:alias|function):/i.test(value.replace(/^["']|["']$/g, ""));
  let targetSeen = false;
  for (let i = 0; i < args.length; i++) {
    const value = args[i].value,
      param = /^-([^:]+)(?::(.*))?$/s.exec(value);
    if (param) {
      const name = param[1].toLowerCase(),
        target = ITEM_TARGET_PARAMS.some(full => full.startsWith(name)),
        flag = ITEM_SWITCH_PARAMS.some(full => full.startsWith(name)),
        attached = param[2] !== undefined;
      if (target) {
        targetSeen = true;
        if (provider(attached ? param[2] : args[++i]?.value || "")) return true;
      } else if (!flag && !attached) i++;
    } else if (!targetSeen) {
      targetSeen = true;
      if (provider(value)) return true;
    }
  }
  return false;
}
/** @param {ReturnType<typeof shellText>} scanned */
function aliasByProvider(scanned) {
  if (!/\b(?:Set-Item|New-Item|si|ni)\b/i.test(scanned.syntax)) return false;
  return commandInvocations(scanned).some(
    call =>
      /^(?:(?:Set|New)-Item|si|ni)$/i.test(call.name) &&
      (call.shell === "powershell" || !/^(?:si|ni)$/i.test(call.name)) &&
      providerTargetIn(call.args)
  );
}
const ELEVATION = new RegExp(
  String.raw`-Verb\s+RunAs\b|${cmd(String.raw`(?:/\S*/)?sudo`).source}|${cmd("osascript", String.raw`[^\n]*(?:with\s+administrator\s+privileges\b|administratorPrivileges\s*:\s*true\b)`).source}`,
  "im"
);
// 藏字：编码过的指令、拿 Invoke-Expression 跑拼出来的字串——筛查与审查都只看得到一串编码，判不了它要做什么。
// Invoke-Expression 与 iex 按指令位认，后面可贴括号、引号或就此收尾（irm x | iex、iex(irm x)）；赋值的右边也算在执行。rg iex a.txt 是搜字，不算
// PowerShell 认参数名的任意前缀，也认 / 开头：-en、-encodedc、/enc 都是 -EncodedCommand，串再短也能跑。所以站在指令位的 powershell / pwsh（可带路径、可经 Start-Process）
// 后面见到就算；-Command、-File 之后的属于被跑的东西（powershell -c "node -e 1"），不算。别的程序的 -e 只认一长串 base64 那一条
const prefixesOf = (/** @type {string} */ word) => Array.from(word, (_, i) => word.slice(0, i + 1)).join("|");
// 只有带引号的程序路径能跨空白；否则会随每个前缀切分反复扫描余下的整行。
const POWERSHELL_ENCODED = String.raw`${CMD}(?:Start-Process\s+(?:-FilePath\s+)?)?["']?(?:(?:(?<=["'])[^"'\n;|&(){}]*|[^\s"'\n;|&(){}]*)[\\/])?(?:powershell|pwsh)(?:\.exe)?["']?(?:(?![\s"'][-/](?:${prefixesOf("command")}|${prefixesOf("file")})(?:[\s:]|$))[^\n;|&])*?[\s"'][-/](?:ec|${prefixesOf("encodedcommand")})(?=[\s:"']|$)`;
// 命令名是算出来的：& ("i"+"ex")、.("ie"+"x")、& (gcm i*x)，或把字串变成脚本块再跑（[scriptblock]::Create）。规则与审查都看不到它实际跑什么。
// & $exe 不算：把带空格的程序路径放进变量再调用是常规写法，拦了误伤多，真想藏的也还有 node -e 可走（见文件头）
// & 要在语句开头：a & (b) 是 pandas 之类脚本里的按位与
const COMPUTED_CALL = String.raw`(?:^|[;|({\n=])${INLINE_SPACE}*[&.]${INLINE_SPACE}*\(|\[(?:System\.Management\.Automation\.)?ScriptBlock\]::Create\b|\.InvokeCommand\.(?:InvokeScript|NewScriptBlock)\b`;
const HIDDEN_COMMAND = new RegExp(
  String.raw`(?:${CMD}|=\s*)(?:Invoke-Expression|iex|\.(?=(?<dotSpace>(?:${INLINE_SPACE}|\x60\x01\n?)+)(?:Invoke-Expression|"Invoke-Expression"|'Invoke-Expression'|(?=<#))(?![\w.-])))(?![\w.-])|-EncodedCommand\b|(^|\s)-(enc|ec|e)\s+[A-Za-z0-9+=]{32,}|${POWERSHELL_ENCODED}|${COMPUTED_CALL}` +
    String.raw`|${CMD}eval(?=[\s"']|$)|${CMD}(?:source|\.)\s+<\(` +
    String.raw`|${CMD}(?:ba|z|da|k)?sh\s+(?:-[^\s]+\s+)*<\(` +
    String.raw`|${CMD}${SHELL}\$\(`,
  "dgim"
);
const PIPE_SHELL = new RegExp(
  String.raw`^${INLINE_SPACE}*${PREFIX}["']?(?:[^\s"';&|(){}]*/)?(?:(?:ba|z|da|k)?sh|powershell|pwsh)(?:\.exe)?["']?(?=[\s<>]|$)`,
  "i"
);
const PIPE_REDIR_OP = /^(?:<<<|<<-|<<|>>|>&|<&|<>|>\||&>>|&>|>|<)/;
// 跳过一处重定向（可带 fd 前缀与目标词），返回目标之后的位置；当前位置不是重定向则返回 -1。
// 手工扫而不塞进正则：重定向目标里的数字与运算符符号会让正则回溯组合爆炸。
function skipPipeRedir(/** @type {string} */ text, /** @type {number} */ at) {
  let i = at;
  while (i < text.length && text[i] >= "0" && text[i] <= "9") i++;
  const op = PIPE_REDIR_OP.exec(text.slice(i));
  if (!op) return -1;
  i += op[0].length;
  while (i < text.length && /[^\S\r\n]/.test(text[i])) i++;
  // 目标是一个 shell 词：引号段、转义与裸段可以拼接（>"foo"sh 是文件名 foosh，不是命令 sh）
  const target = i;
  for (;;) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      for (; j < text.length; j++) {
        if (text[j] === "\\") j++;
        else if (text[j] === '"') break;
      }
      if (j >= text.length) return -1;
      i = j + 1;
    } else if (ch === "'") {
      const close = text.indexOf("'", i + 1);
      if (close < 0) return -1;
      i = close + 1;
    } else if (ch === "\\") {
      if (i + 1 >= text.length) return -1;
      i += 2;
    } else if (i < text.length && !/[\s;&|()<>]/.test(ch)) {
      i++;
    } else break;
  }
  return i > target ? i : -1;
}
// 管道段里的 shell 前后都可以带重定向：cat x | 2>/dev/null sh、cat x | sh>out、cat x | <in sh。
// 先把前导重定向（含其目标词）整个吃掉，再认命令名——「> sh」的 sh 是文件名不是 shell。
function pipeRunsShell(/** @type {string} */ segment) {
  let i = 0;
  for (;;) {
    while (i < segment.length && /[^\S\r\n]/.test(segment[i])) i++;
    const next = skipPipeRedir(segment, i);
    if (next < 0) break;
    i = next;
  }
  return PIPE_SHELL.test(segment.slice(i));
}
const REDIRECTION =
  /(?:\b\d+)?(?:<<-?|<<<|>>?|>[&|]|<&|<>|<)\s*(?:'[^'\n]*'|"(?:\\.|[^"\\\n])*"|\\[\s\S]|[^\s"';&|()<>]+)+|&>>?\s*(?:'[^'\n]*'|"(?:\\.|[^"\\\n])*"|\\[\s\S]|[^\s"';&|()<>]+)+/g;
const SCRIPT_PREFIX = new RegExp(
  String.raw`^${INLINE_SPACE}*${PREFIX}(?:${SHELL_COMMAND}|(?:cmd(?:\.exe)?\b[^\n]*?/[ck]|(?:powershell|pwsh)(?:\.exe)?\b[^\n]*?[-/](?:${prefixesOf("command")}))${INLINE_SPACE}+)`,
  "i"
);
const SCRIPT_START = new RegExp(String.raw`${SCRIPT_PREFIX.source}["']`, "i");
const CMD_SCRIPT = new RegExp(String.raw`^${INLINE_SPACE}*${PREFIX}cmd(?:\.exe)?\b[^\n]*?/[ck]${INLINE_SPACE}*$`, "i");
const POSIX_SCRIPT = new RegExp(String.raw`^${INLINE_SPACE}*${PREFIX}${SHELL}$`, "i");
// 转义跟随执行这段文本的 Shell；cmd 的 ^ 只在引号外转义。
function escapes(text, at, shell, quote = "") {
  if (quote === "'") return false;
  if (shell === "powershell") return text[at] === "`";
  if (shell === "cmd") return !quote && text[at] === "^";
  return text[at] === "\\" && (!quote || /[$`"\\\r\n]/.test(text[at + 1] || ""));
}
function commentAt(text, at, shell) {
  return shell !== "cmd" && text[at] === "#" && (at === 0 || /[\s;&|()]/.test(text[at - 1]));
}
// 每个位置只计算一次单引号、双引号和 $() 的收尾；依赖都在右边，倒序填表即可。
// -1 也缓存：未收尾时按普通字符前进，不为下一个起点重扫同一后缀。
function quoteContext(text, shell, offset = 0, dotComments = false) {
  const single = new Int32Array(text.length + 2).fill(-1),
    double = new Int32Array(text.length + 2).fill(-1),
    substitution = new Int32Array(text.length + 2).fill(-1);
  let newline = text.length,
    blockEnd = -1;
  for (let i = text.length - 1; i >= 0; i--) {
    const ch = text[i];
    if (dotComments && ch === "#" && text[i + 1] === ">") blockEnd = i + 2;
    if (ch === "\n" || ch === "\r") newline = i;
    single[i] = ch === "'" ? i : single[i + 1];
    if (escapes(text, i, shell, '"')) double[i] = double[i + 2];
    else if (ch === '"') double[i] = i;
    else if (shell !== "cmd" && ch === "$" && text[i + 1] === "(" && substitution[i + 2] >= 0) double[i] = double[substitution[i + 2] + 1];
    else double[i] = double[i + 1];

    if (escapes(text, i, shell)) substitution[i] = substitution[i + 2];
    else if (dotComments && shell !== "cmd" && blockEnd >= 0 && ch === "<" && text[i + 1] === "#") substitution[i] = substitution[blockEnd];
    else if (commentAt(text, i, shell)) substitution[i] = substitution[newline + 1];
    else if (ch === '"' || (shell !== "cmd" && ch === "'")) {
      const end = ch === '"' ? double[i + 1] : single[i + 1];
      substitution[i] = substitution[end < 0 ? i + 1 : end + 1];
    } else if (ch === "(") {
      const end = substitution[i + 1];
      substitution[i] = end < 0 ? -1 : substitution[end + 1];
    } else substitution[i] = ch === ")" ? i : substitution[i + 1];
  }
  return { text, shell, offset, single, double, substitution };
}
function decodeAnsiC(str) {
  let res = "";
  let i = 0;
  while (i < str.length) {
    if (str.charCodeAt(i) === 0) break;
    if (str[i] === "\\" && i + 1 < str.length) {
      const c = str[i + 1];
      if (c === "a") {
        res += "\x07";
        i += 2;
      } else if (c === "b") {
        res += "\b";
        i += 2;
      } else if (c === "e" || c === "E") {
        res += "\x1b";
        i += 2;
      } else if (c === "f") {
        res += "\f";
        i += 2;
      } else if (c === "n") {
        res += "\n";
        i += 2;
      } else if (c === "r") {
        res += "\r";
        i += 2;
      } else if (c === "t") {
        res += "\t";
        i += 2;
      } else if (c === "v") {
        res += "\v";
        i += 2;
      } else if (c === "\\") {
        res += "\\";
        i += 2;
      } else if (c === "'") {
        res += "'";
        i += 2;
      } else if (c === '"') {
        res += '"';
        i += 2;
      } else if (c === "?") {
        res += "?";
        i += 2;
      } else if (c === "x") {
        const hex = str.slice(i + 2, i + 4).match(/^[0-9a-fA-F]{1,2}/);
        if (hex) {
          const b = parseInt(hex[0], 16);
          if (b === 0) break;
          res += String.fromCharCode(b);
          i += 2 + hex[0].length;
        } else {
          res += "\\x";
          i += 2;
        }
      } else if (c === "u" || c === "U") {
        const maxLen = c === "u" ? 4 : 8;
        const hex = str.slice(i + 2, i + 2 + maxLen).match(/^[0-9a-fA-F]+/);
        if (hex) {
          const cp = parseInt(hex[0], 16);
          if (cp === 0) break;
          if (cp >= 0 && cp <= 0x10ffff) {
            res += String.fromCodePoint(cp);
          } else {
            res += "\\" + c;
          }
          i += 2 + hex[0].length;
        } else {
          res += "\\" + c;
          i += 2;
        }
      } else if (c === "c") {
        if (i + 2 < str.length) {
          const ctrl = str.charCodeAt(i + 2);
          const b = ctrl >= 64 && ctrl <= 95 ? ctrl - 64 : ctrl >= 97 && ctrl <= 122 ? ctrl - 96 : ctrl;
          if (b === 0) break;
          res += String.fromCharCode(b);
          i += 3;
        } else {
          res += "\\c";
          i += 2;
        }
      } else if (/^[0-7]/.test(c)) {
        const oct = str.slice(i + 1, i + 4).match(/^[0-7]{1,3}/);
        if (oct) {
          const byte = parseInt(oct[0], 8) & 0xff;
          if (byte === 0) break;
          res += String.fromCharCode(byte);
          i += 1 + oct[0].length;
        } else {
          res += "\\" + c;
          i += 2;
        }
      } else {
        res += "\\" + c;
        i += 2;
      }
    } else {
      res += str[i];
      i++;
    }
  }
  return res;
}
function findHeredocEnd(text, delim, dash, startPos, to, quoted = true) {
  let pos = startPos;
  while (pos < to) {
    let logicalLine = "";
    let lineStart = pos;
    let lineEnd = pos;
    while (lineEnd < to) {
      let nl = text.indexOf("\n", lineEnd);
      if (nl === -1 || nl > to) nl = to;
      let piece = text.slice(lineEnd, nl);
      if (piece.endsWith("\r")) piece = piece.slice(0, -1);
      let trailingSlashes = 0;
      let k = piece.length - 1;
      while (k >= 0 && piece[k] === "\\") {
        trailingSlashes++;
        k--;
      }
      if (!quoted && trailingSlashes % 2 === 1 && nl < to) {
        logicalLine += piece.slice(0, -1);
        lineEnd = nl + 1;
        continue;
      }
      logicalLine += piece;
      lineEnd = nl < to ? nl + 1 : nl;
      break;
    }
    let line = logicalLine;
    if (dash) line = line.replace(/^[ \t]+/, "");
    if (line === delim) {
      const termLineStart = lineStart;
      const termLineEnd = lineEnd;
      return { termLineStart, termLineEnd };
    }
    pos = lineEnd;
  }
  return null;
}
function findParamEnd(text, startPos, to) {
  let p = startPos;
  let braceDepth = 1;
  while (p < to) {
    const c = text[p];
    if (c === "\\") {
      p += 2;
      continue;
    }
    if (c === "$" && text[p + 1] === "'") {
      let q = p + 2;
      while (q < to && text[q] !== "'") {
        if (text[q] === "\\" && q + 1 < to) q += 2;
        else q++;
      }
      p = q < to ? q + 1 : to;
      continue;
    }
    if (c === "$" && text[p + 1] === '"') {
      let q = p + 2;
      while (q < to && text[q] !== '"') {
        if (text[q] === "\\" && q + 1 < to) q += 2;
        else q++;
      }
      p = q < to ? q + 1 : to;
      continue;
    }
    if (c === "'") {
      const end = text.indexOf("'", p + 1);
      p = end === -1 || end >= to ? to : end + 1;
      continue;
    }
    if (c === '"') {
      let q = p + 1;
      while (q < to) {
        if (text[q] === "\\") q += 2;
        else if (text[q] === "$" && text[q + 1] === "(") {
          const sub = findSubstEnd(text, q + 2, to);
          q = sub === -1 ? to : sub + 1;
        } else if (text[q] === "`") {
          let b = q + 1;
          while (b < to && text[b] !== "`") {
            if (text[b] === "\\" && b + 1 < to) b += 2;
            else b++;
          }
          q = b < to ? b + 1 : to;
        } else if (text[q] === '"') {
          q++;
          break;
        } else q++;
      }
      p = q;
      continue;
    }
    if (c === "`") {
      let b = p + 1;
      while (b < to && text[b] !== "`") {
        if (text[b] === "\\" && b + 1 < to) b += 2;
        else b++;
      }
      p = b < to ? b + 1 : to;
      continue;
    }
    if (c === "$" && text[p + 1] === "(") {
      const sub = findSubstEnd(text, p + 2, to);
      p = sub === -1 ? to : sub + 1;
      continue;
    }
    if (c === "$" && text[p + 1] === "{") {
      braceDepth++;
      p += 2;
      continue;
    }
    if (c === "}") {
      braceDepth--;
      if (braceDepth === 0) return p;
      p++;
      continue;
    }
    p++;
  }
  return -1;
}
function isReservedWordPos(text, pos, startPos) {
  let b = pos - 1;
  while (b >= startPos && (text[b] === " " || text[b] === "\t")) b--;
  if (b < startPos) return true;
  if (text[b] === "\n" || text[b] === ";" || text[b] === "&" || text[b] === "|" || text[b] === "(") return true;
  if (text[b] === "!") {
    let prev = b - 1;
    while (prev >= startPos && (text[prev] === " " || text[prev] === "\t")) prev--;
    if (prev < startPos || /[\s;&|()]/.test(text[prev])) return true;
  }
  const prevWord = text.slice(Math.max(startPos, b - 5), b + 1).match(/\b(then|else|do)$/);
  if (prevWord) {
    let prev = b + 1 - prevWord[1].length - 1;
    while (prev >= startPos && (text[prev] === " " || text[prev] === "\t")) prev--;
    if (prev < startPos || /[\s;&|()]/.test(text[prev])) return true;
  }
  return false;
}
function matchCaseHeader(text, pos, to) {
  let p = pos;
  if (p >= to || !/\s/.test(text[p])) return null;
  while (p < to && /\s/.test(text[p])) p++;
  let hasWord = false;
  while (p < to) {
    const c = text[p];
    if (c === "$" && (text[p + 1] === "'" || text[p + 1] === '"')) {
      const qChar = text[p + 1];
      let q = p + 2;
      while (q < to && text[q] !== qChar) {
        if (text[q] === "\\" && q + 1 < to) q += 2;
        else q++;
      }
      p = q < to ? q + 1 : to;
      hasWord = true;
    } else if (c === "$" && text[p + 1] === "{") {
      const paramEnd = findParamEnd(text, p + 2, to);
      if (paramEnd === -1) return null;
      p = paramEnd + 1;
      hasWord = true;
    } else if (c === "'" || c === '"') {
      const quote = c;
      p++;
      while (p < to && text[p] !== quote) {
        if (quote === '"' && text[p] === "\\" && p + 1 < to) p += 2;
        else p++;
      }
      if (p < to) p++;
      hasWord = true;
    } else if (c === "\\") {
      p += 2;
      hasWord = true;
    } else if (c === "$" && text[p + 1] === "(") {
      const sub = findSubstEnd(text, p + 2, to);
      if (sub === -1) return null;
      p = sub + 1;
      hasWord = true;
    } else if (c === "`") {
      let b = p + 1;
      while (b < to && text[b] !== "`") {
        if (text[b] === "\\" && b + 1 < to) b += 2;
        else b++;
      }
      p = b < to ? b + 1 : to;
      hasWord = true;
    } else if (/\s/.test(c)) {
      let next = p;
      while (next < to && /\s/.test(text[next])) next++;
      // case 的 WORD 与 in 必须同在一行（bash 对跨行报语法错误）；\<换行> 由上面的转义分支吃掉，不受影响
      if (/[\r\n]/.test(text.slice(p, next))) return null;
      if (hasWord && text.startsWith("in", next) && (next + 2 >= to || /[\s;&|()]/.test(text[next + 2]))) {
        return next + 2;
      }
      p = next;
    } else if (/^[;&|()]/.test(c)) {
      return null;
    } else {
      hasWord = true;
      p++;
    }
  }
  return null;
}
// 解析 << 后的定界符字：可含引号、$'...'、$"..." 与转义；end 是定界符之后的位置。
// 定界符是单个字，跨行的 '...' 不算（与 shellText 既有判断一致）。findSubstEnd、shellText 与 substEnds 共用。
function heredocOp(text, pos, to) {
  const dash = text[pos + 2] === "-";
  let p = pos + 2 + (dash ? 1 : 0);
  while (p < to && (text[p] === " " || text[p] === "\t")) p++;
  let delim = "",
    quoted = false,
    end = p;
  while (end < to) {
    const c = text[end];
    if (c === "'") {
      const nextSingle = text.indexOf("'", end + 1);
      if (nextSingle === -1 || nextSingle >= to || text.slice(end + 1, nextSingle).includes("\n")) break;
      delim += text.slice(end + 1, nextSingle);
      end = nextSingle + 1;
      quoted = true;
    } else if (c === '"') {
      let nextQuote = end + 1;
      let content = "";
      let closed = false;
      while (nextQuote < to && text[nextQuote] !== "\n") {
        if (text[nextQuote] === "\\") {
          if (nextQuote + 1 < to && text[nextQuote + 1] !== "\n") {
            const nextCh = text[nextQuote + 1];
            if (/[$`"\\\r\n]/.test(nextCh)) {
              content += nextCh;
              nextQuote += 2;
              continue;
            }
          }
        }
        if (text[nextQuote] === '"') {
          closed = true;
          break;
        }
        content += text[nextQuote];
        nextQuote++;
      }
      if (!closed) break;
      delim += content;
      end = nextQuote + 1;
      quoted = true;
    } else if (c === "$" && text[end + 1] === "'") {
      let q = end + 2;
      let raw = "";
      let closed = false;
      while (q < to && text[q] !== "\n") {
        if (text[q] === "\\") {
          if (q + 1 < to && text[q + 1] !== "\n") {
            raw += text.slice(q, q + 2);
            q += 2;
            continue;
          }
        }
        if (text[q] === "'") {
          closed = true;
          q++;
          break;
        }
        raw += text[q];
        q++;
      }
      if (!closed) break;
      delim += decodeAnsiC(raw);
      end = q;
      quoted = true;
    } else if (c === "$" && text[end + 1] === '"') {
      let q = end + 2;
      let content = "";
      let closed = false;
      while (q < to && text[q] !== "\n") {
        if (text[q] === "\\") {
          if (q + 1 < to && text[q + 1] !== "\n") {
            const nextCh = text[q + 1];
            if (/[$`"\\\r\n]/.test(nextCh)) {
              content += nextCh;
              q += 2;
              continue;
            }
          }
        }
        if (text[q] === '"') {
          closed = true;
          q++;
          break;
        }
        content += text[q];
        q++;
      }
      if (!closed) break;
      delim += content;
      end = q;
      quoted = true;
    } else if (c === "\\") {
      if (end + 1 < to && text[end + 1] !== "\n" && text[end + 1] !== "\r") {
        delim += text[end + 1];
        end += 2;
        quoted = true;
      } else if (end + 1 < to && text[end + 1] === "\n") {
        end += 2;
      } else if (end + 2 < to && text[end + 1] === "\r" && text[end + 2] === "\n") {
        end += 3;
      } else break;
    } else if (/[\s;&|()<>]/.test(c)) break;
    else {
      delim += c;
      end++;
    }
  }
  return delim ? { delim, dash, quoted, end } : null;
}
function findSubstEnd(text, startPos, to) {
  let depth = 1;
  let arithDepth = 0;
  let pos = startPos;
  const heredocs = [];
  const caseStack = [];
  while (pos < to) {
    const ch = text[pos];
    if (ch === "\\") {
      pos += 2;
      continue;
    }
    if (ch === "#" && (pos === startPos || /[\s;&|()]/.test(text[pos - 1]))) {
      while (pos < to && text[pos] !== "\n" && text[pos] !== "\r") pos++;
      continue;
    }
    if (ch === "$" && text[pos + 1] === "'") {
      let q = pos + 2;
      while (q < to && text[q] !== "'") {
        if (text[q] === "\\" && q + 1 < to) q += 2;
        else q++;
      }
      pos = q < to ? q + 1 : to;
      continue;
    }
    if (ch === "$" && text[pos + 1] === '"') {
      let q = pos + 2;
      while (q < to && text[q] !== '"') {
        if (text[q] === "\\" && q + 1 < to) q += 2;
        else q++;
      }
      pos = q < to ? q + 1 : to;
      continue;
    }
    if (ch === "'") {
      const end = text.indexOf("'", pos + 1);
      pos = end === -1 || end >= to ? to : end + 1;
      continue;
    }
    if (ch === '"') {
      let p = pos + 1;
      while (p < to) {
        if (text[p] === "\\") {
          p += 2;
        } else if (text[p] === "$" && text[p + 1] === "(") {
          const sub = findSubstEnd(text, p + 2, to);
          p = sub === -1 ? to : sub + 1;
        } else if (text[p] === "`") {
          let b = p + 1;
          while (b < to && text[b] !== "`") {
            if (text[b] === "\\" && b + 1 < to) b += 2;
            else b++;
          }
          p = b < to ? b + 1 : to;
        } else if (text[p] === '"') {
          p++;
          break;
        } else p++;
      }
      pos = p;
      continue;
    }
    if (ch === "`") {
      let b = pos + 1;
      while (b < to && text[b] !== "`") {
        if (text[b] === "\\" && b + 1 < to) b += 2;
        else b++;
      }
      pos = b < to ? b + 1 : to;
      continue;
    }
    if (ch === "$" && text[pos + 1] === "(" && text[pos + 2] === "(") {
      depth += 2;
      arithDepth += 2;
      pos += 3;
      continue;
    }
    if (ch === "$" && text[pos + 1] === "{") {
      const paramEnd = findParamEnd(text, pos + 2, to);
      pos = paramEnd === -1 ? to : paramEnd + 1;
      continue;
    }
    if (arithDepth === 0 && ch === "<" && text[pos + 1] === "<" && text[pos + 2] !== "<") {
      const op = heredocOp(text, pos, to);
      if (op) {
        heredocs.push({ delim: op.delim, dash: op.dash, quoted: op.quoted });
        pos = op.end;
        continue;
      }
    }
    if (ch === "\n") {
      pos++;
      if (heredocs.length) {
        let cur = pos;
        while (heredocs.length) {
          const doc = heredocs.shift();
          const found = findHeredocEnd(text, doc.delim, doc.dash, cur, to, doc.quoted);
          if (!found) break;
          cur = found.termLineEnd;
        }
        pos = cur;
      }
      continue;
    }
    if (ch === "c" && text.slice(pos, pos + 4) === "case" && isReservedWordPos(text, pos, startPos)) {
      const afterIn = matchCaseHeader(text, pos + 4, to);
      if (afterIn !== null) {
        caseStack.push(depth);
        pos = afterIn;
        continue;
      }
    }
    if (
      ch === "e" &&
      text.slice(pos, pos + 4) === "esac" &&
      isReservedWordPos(text, pos, startPos) &&
      (pos + 4 >= to || /[\s;&|()<>]/.test(text[pos + 4]))
    ) {
      if (caseStack.length > 0 && depth === caseStack[caseStack.length - 1]) {
        caseStack.pop();
        pos += 4;
        continue;
      }
    }
    if (ch === "(") {
      if (arithDepth > 0) arithDepth++;
      depth++;
      pos++;
      continue;
    }
    if (ch === ")") {
      if (arithDepth > 0) arithDepth--;
      if (caseStack.length > 0 && depth === caseStack[caseStack.length - 1]) {
        pos++;
        continue;
      }
      depth--;
      if (depth === 0) return pos;
      pos++;
      continue;
    }
    pos++;
  }
  return -1;
}
// $() 收尾的一趟前扫：ends[$ 的位置] = 配对 ) 的位置，配对规则与 findSubstEnd 相同
// （引号、注释、heredoc、case、${}、$(())），powershell 用反引号转义、无 ANSI-C 串与反引号命令替换；
// 但用显式栈代替递归，深层嵌套不会爆栈，整表一次算完不按起点重扫。
// ${}、未加引号 heredoc 正文与 case 匹配词里的 $( 也会执行：它们不影响外层括号配对，
// 但内部 $( 的收尾要记进同一张表——这些区域作为子串任务入队扫描，彼此不重叠，总开销仍是 O(n)。
/**
 * @typedef {{ kind: "code", depth: number, arith: number, heredocs: { delim: string, dash: boolean, quoted: boolean }[], cases: number[], start: number, open: number } | { kind: "param", depth: number } | { kind: "squote" | "ansi" | "btick" | "dquote" | "pshere" }} SubstMode
 */
function substEnds(text, shell, doubleQuoted = false, dotComments = false) {
  const ends = new Int32Array(text.length).fill(-1),
    jobs = [{ text, shell, base: 0, doubleQuoted }];
  while (jobs.length) {
    const job = jobs.pop();
    scanSubst(job.text, job.shell, job.base, ends, jobs, job.doubleQuoted, dotComments);
  }
  return ends;
}
function scanSubst(text, shell, base, ends, jobs, doubleQuoted = false, dotComments = false) {
  const posix = shell !== "powershell",
    n = text.length,
    /** @type {SubstMode[]} */
    stack = doubleQuoted ? [{ kind: "dquote" }] : [{ kind: "code", depth: 0, arith: 0, heredocs: [], cases: [], start: 0, open: -1 }];
  const top = () => stack[stack.length - 1];
  const openSubst = (dollar, arith) => {
    stack.push({ kind: "code", depth: arith ? 2 : 1, arith: arith ? 2 : 0, heredocs: [], cases: [], start: dollar + 2, open: dollar });
  };
  const mergeSubst = (from, to, subShell) => {
    if (to > from + 1) jobs.push({ text: text.slice(from, to), shell: subShell, base: base + from });
  };
  let i = 0,
    noBlockEnd = false;
  while (i < n) {
    const mode = top(),
      ch = text[i];
    if (mode.kind === "pshere") {
      // PowerShell @"..."@ here-string：正文里只有 $( 会展开，` 转义，行首 "@ 收尾。
      if (ch === "\n") {
        i++;
        if (text[i] === '"' && text[i + 1] === "@") {
          stack.pop();
          i += 2;
        }
        continue;
      }
      if (ch === "`") {
        i += 2;
        continue;
      }
      if (ch === "$" && text[i + 1] === "(") {
        openSubst(i, text[i + 2] === "(");
        i += text[i + 2] === "(" ? 3 : 2;
        continue;
      }
      i++;
      continue;
    }
    if (mode.kind === "param") {
      // ${...}：里面的 $( 会执行、) 不外溢；嵌套 ${} 计深度，转义与引号跟所在 shell。
      if (posix && ch === "\\") {
        i += 2;
        continue;
      }
      if (!posix && ch === "`") {
        i += 2;
        continue;
      }
      if (ch === "$" && text[i + 1] === "(") {
        openSubst(i, text[i + 2] === "(");
        i += text[i + 2] === "(" ? 3 : 2;
        continue;
      }
      if (ch === "$" && text[i + 1] === "{") {
        mode.depth++;
        i += 2;
        continue;
      }
      if (ch === "}") {
        if (--mode.depth === 0) stack.pop();
        i++;
        continue;
      }
      if (posix && ch === "$" && text[i + 1] === "'") {
        stack.push({ kind: "ansi" });
        i += 2;
        continue;
      }
      if (posix && ch === "$" && text[i + 1] === '"') {
        stack.push({ kind: "dquote" });
        i += 2;
        continue;
      }
      if (posix && ch === "`") {
        stack.push({ kind: "btick" });
        i++;
        continue;
      }
      if (ch === "'") {
        stack.push({ kind: "squote" });
        i++;
        continue;
      }
      if (ch === '"') {
        stack.push({ kind: "dquote" });
        i++;
        continue;
      }
      i++;
      continue;
    }
    if (mode.kind !== "code") {
      if (mode.kind === "dquote") {
        if (posix ? ch === "\\" : ch === "`") {
          i += 2;
          continue;
        }
        if (posix && ch === "`") {
          stack.push({ kind: "btick" });
          i++;
          continue;
        }
        if (ch === "$" && text[i + 1] === "(") {
          openSubst(i, text[i + 2] === "(");
          i += text[i + 2] === "(" ? 3 : 2;
          continue;
        }
        if (ch === '"') {
          stack.pop();
          i++;
          continue;
        }
        i++;
        continue;
      }
      if (mode.kind === "btick") {
        // 反引号体是执行上下文：$( 要照常配对，但 ) 不外溢到外层括号。
        if (ch === "\\") {
          i += 2;
          continue;
        }
        if (ch === "$" && text[i + 1] === "(") {
          openSubst(i, text[i + 2] === "(");
          i += text[i + 2] === "(" ? 3 : 2;
          continue;
        }
        if (ch === "`") {
          stack.pop();
          i++;
          continue;
        }
        i++;
        continue;
      }
      const close = mode.kind === "squote" || mode.kind === "ansi" ? "'" : "`";
      if (ch === close) {
        stack.pop();
        i++;
      } else if (ch === "\\" && mode.kind !== "squote" && i + 1 < n) i += 2;
      else i++;
      continue;
    }
    // code：执行上下文。posix 的 \ 与反引号串、powershell 的反引号转义在这里分岔。
    if (posix && ch === "\\") {
      i += 2;
      continue;
    }
    if (!posix && ch === "`") {
      i += 2;
      continue;
    }
    if (dotComments && !noBlockEnd && ch === "<" && text[i + 1] === "#") {
      const end = text.indexOf("#>", i + 2);
      if (end >= 0) {
        i = end + 2;
        continue;
      }
      noBlockEnd = true;
    }
    if (ch === "#" && commentAt(text, i, shell)) {
      while (i < n && text[i] !== "\n" && text[i] !== "\r") i++;
      continue;
    }
    if (posix && ch === "$" && text[i + 1] === "'") {
      stack.push({ kind: "ansi" });
      i += 2;
      continue;
    }
    if (ch === "$" && text[i + 1] === '"') {
      // $"..." 在 bash 里仍展开 $( 与反引号，按可展开双引号处理。
      stack.push({ kind: "dquote" });
      i += 2;
      continue;
    }
    if (posix && ch === "`") {
      stack.push({ kind: "btick" });
      i++;
      continue;
    }
    if (ch === "$" && text[i + 1] === "(") {
      openSubst(i, text[i + 2] === "(");
      i += text[i + 2] === "(" ? 3 : 2;
      continue;
    }
    if (ch === "$" && text[i + 1] === "{") {
      stack.push({ kind: "param", depth: 1 });
      i += 2;
      continue;
    }
    if (ch === "'") {
      stack.push({ kind: "squote" });
      i++;
      continue;
    }
    if (ch === '"') {
      stack.push({ kind: "dquote" });
      i++;
      continue;
    }
    if (!posix && ch === "@") {
      // PowerShell here-string：@" / @' 后只跟空白到行尾；"@ 正文里 $( 展开，'@ 全字面量。
      const q = text[i + 1];
      if (q === '"' || q === "'") {
        let nl = i + 2;
        while (nl < n && (text[nl] === " " || text[nl] === "\t")) nl++;
        if (nl < n && (text[nl] === "\n" || text[nl] === "\r")) {
          if (q === '"') {
            stack.push({ kind: "pshere" });
            i = nl;
            continue;
          }
          const term = text.indexOf("\n" + q + "@", nl);
          if (term !== -1) {
            i = term + 3;
            continue;
          }
        }
      }
    }
    if (ch === "<" && text[i + 1] === "<" && text[i + 2] !== "<" && (i === 0 || text[i - 1] !== "<") && mode.arith === 0) {
      const op = heredocOp(text, i, n);
      if (op) {
        mode.heredocs.push({ delim: op.delim, dash: op.dash, quoted: op.quoted });
        i = op.end;
        continue;
      }
    }
    if (ch === "\n") {
      i++;
      if (mode.heredocs.length) {
        let cur = i;
        while (mode.heredocs.length) {
          const doc = mode.heredocs.shift();
          const found = findHeredocEnd(text, doc.delim, doc.dash, cur, n, doc.quoted);
          if (!found) break;
          if (!doc.quoted) mergeSubst(cur, found.termLineStart, "posix");
          cur = found.termLineEnd;
        }
        i = cur;
      }
      continue;
    }
    if (ch === "c" && text.slice(i, i + 4) === "case" && isReservedWordPos(text, i, mode.start)) {
      const afterIn = matchCaseHeader(text, i + 4, n);
      if (afterIn !== null) {
        mode.cases.push(mode.depth);
        mergeSubst(i + 4, afterIn, shell);
        i = afterIn;
        continue;
      }
    }
    if (
      ch === "e" &&
      text.slice(i, i + 4) === "esac" &&
      isReservedWordPos(text, i, mode.start) &&
      (i + 4 >= n || /[\s;&|()<>]/.test(text[i + 4]))
    ) {
      if (mode.cases.length > 0 && mode.depth === mode.cases[mode.cases.length - 1]) {
        mode.cases.pop();
        i += 4;
        continue;
      }
    }
    if (ch === "(") {
      if (mode.arith > 0) mode.arith++;
      mode.depth++;
      i++;
      continue;
    }
    if (ch === ")") {
      if (mode.arith > 0) mode.arith--;
      if (mode.cases.length > 0 && mode.depth === mode.cases[mode.cases.length - 1]) {
        i++;
        continue;
      }
      if (mode.depth > 0) mode.depth--;
      if (mode.depth === 0) {
        if (mode.open >= 0) {
          ends[base + mode.open] = base + i;
          stack.pop();
        }
      }
      i++;
      continue;
    }
    i++;
  }
}
function unquoteWord(text) {
  let res = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "$" && text[i + 1] === "'") {
      let p = i + 2;
      let raw = "";
      while (p < text.length && text[p] !== "'") {
        if (text[p] === "\\" && p + 1 < text.length) {
          raw += text.slice(p, p + 2);
          p += 2;
        } else {
          raw += text[p];
          p++;
        }
      }
      res += decodeAnsiC(raw);
      i = p < text.length ? p + 1 : text.length;
    } else if (ch === "$" && text[i + 1] === '"') {
      let p = i + 2;
      while (p < text.length) {
        if (text[p] === "\\" && p + 1 < text.length) {
          if (text[p + 1] === "\n") {
            p += 2;
          } else if (text[p + 1] === "\r" && text[p + 2] === "\n") {
            p += 3;
          } else {
            res += text[p + 1];
            p += 2;
          }
        } else if (text[p] === '"') {
          p++;
          break;
        } else {
          res += text[p];
          p++;
        }
      }
      i = p;
    } else if (ch === "'") {
      const end = text.indexOf("'", i + 1);
      if (end === -1) {
        res += text.slice(i + 1);
        break;
      }
      res += text.slice(i + 1, end);
      i = end + 1;
    } else if (ch === '"') {
      let p = i + 1;
      while (p < text.length) {
        if (text[p] === "\\" && p + 1 < text.length) {
          if (text[p + 1] === "\n") {
            p += 2;
          } else if (text[p + 1] === "\r" && text[p + 2] === "\n") {
            p += 3;
          } else {
            res += text[p + 1];
            p += 2;
          }
        } else if (text[p] === '"') {
          p++;
          break;
        } else {
          res += text[p];
          p++;
        }
      }
      i = p;
    } else if (ch === "\\") {
      if (i + 1 < text.length && text[i + 1] === "\n") {
        i += 2;
      } else if (i + 2 < text.length && text[i + 1] === "\r" && text[i + 2] === "\n") {
        i += 3;
      } else if (i + 1 < text.length) {
        res += text[i + 1];
        i += 2;
      } else break;
    } else {
      res += ch;
      i++;
    }
  }
  return res;
}
// 一份扫描同时提供注释已抹掉的文本、语法视图与 sudo 整词视图，索引始终不变。
// 普通参数隐藏分隔符与整段引号内容；执行字符串展开一层，$() 则进入自己的上下文。
function shellText(text, shell, dotComments = false) {
  const chars = text.split(""),
    syntax = text.split(""),
    unquoted = text.split("");
  const quotes = new Map();
  const frames = [],
    executions = [];
  const push = (context, from, to, shellBody, quote = "", outerQuote = false) => {
    if (!quote) executions.push({ start: context.offset + from, end: context.offset + to, shell: context.shell });
    frames.push({
      context,
      at: from,
      to,
      shellBody,
      quote,
      outerQuote,
      start: from,
      stmtStart: from,
      parenDepth: 0,
      braceDepth: 0,
      checked: false,
      scriptAt: -1,
      heredocs: [],
      arithDepth: 0
    });
  };
  push(quoteContext(text, shell, 0, dotComments), 0, text.length, false);
  // $() 的收尾不能用 substitution 表：它只按裸括号配对，case 的 )、${} 与 heredoc 正文里的 ) 会被当成收尾，
  // 把 ; sudo id 这类正文留在引号视图里。substEnds 一趟前扫按 findSubstEnd 同一套规则配对，按 context 缓存。
  const substEnd = (context, dollar) => (context.ends ??= substEnds(context.text, context.shell, false, dotComments))[dollar];
  // 引号与 $() 共用所在文本的收尾表；执行字符串另建一层，彼此不重叠。
  // 每个字符只生成一次视图，深层 $() 不再递归复制整段正文。
  while (frames.length) {
    const frame = frames[frames.length - 1],
      { context, at: i, to } = frame,
      { text, shell, offset } = context,
      at = offset + i;
    if (i >= to) {
      frames.pop();
      continue;
    }
    if (frame.quote) {
      const escaped = escapes(text, i, shell, frame.quote),
        subst = !escaped && frame.quote === '"' && shell !== "cmd" && text[i] === "$" && text[i + 1] === "(",
        end = subst ? substEnd(context, i) : -1;
      if (subst && end >= 0 && end < to) {
        if (frame.outerQuote) {
          for (let j = i; j <= end; j++) {
            const index = offset + j;
            chars[index] = syntax[index] = unquoted[index] = text[j];
          }
        } else {
          unquoted[at] = " ";
          unquoted[at + 1] = "(";
          unquoted[offset + end] = ")";
        }
        frame.at = end + 1;
        push(context, i + 2, end, frame.shellBody);
      } else {
        const next = Math.min(i + (escaped ? 2 : 1), to);
        if (!frame.outerQuote)
          for (let j = i; j < next; j++) {
            unquoted[offset + j] = " ";
            if (";&|(){}\r\n".includes(text[j])) syntax[offset + j] = "\x01";
          }
        frame.at = next;
      }
      continue;
    }
    if (escapes(text, i, shell)) {
      if (i + 1 < to) syntax[at + 1] = "\x01";
      frame.at += 2;
      continue;
    }
    if (
      shell === "powershell" &&
      !dotComments &&
      text[i] === "<" &&
      text[i + 1] === "#" &&
      (i === 0 || /[\s;&|(){},]/.test(text[i - 1]) || ((text[i - 1] === '"' || text[i - 1] === "'") && syntax[at - 1] === text[i - 1]))
    ) {
      // PowerShell 块注释 <# … #>（可跨行）整段遮成空格、换行留着；不然闭合处 #> 的 # 会被当成行注释起点，
      // 把同一行后面的指令遮掉。得真站在词首（空白、分隔符、逗号或未被转义的收尾引号之后）才算：
      // a<#x; Stop-Computer #> 的 <# 在字面词里，那个分号真会分隔语句。
      const close = text.indexOf("#>", i + 2),
        end = close < 0 || close >= to ? to : close + 2;
      for (; frame.at < end; frame.at++) {
        const at = offset + frame.at;
        if (text[frame.at] === "\n" || text[frame.at] === "\r") {
          if (text[frame.at] === "\n") {
            if (frame.parenDepth === 0 && frame.braceDepth === 0) frame.stmtStart = frame.at + 1;
            frame.start = frame.at + 1;
            frame.checked = false;
          }
        } else chars[at] = syntax[at] = unquoted[at] = " ";
      }
      continue;
    }
    if (commentAt(text, i, shell)) {
      while (frame.at < to && text[frame.at] !== "\n" && text[frame.at] !== "\r") {
        const at = offset + frame.at++;
        chars[at] = syntax[at] = unquoted[at] = " ";
      }
      continue;
    }
    if (shell === "powershell" && text[i] === "@" && (text[i + 1] === "'" || text[i + 1] === '"')) {
      let nl = i + 2;
      while (nl < to && text[nl] !== "\n" && text[nl] !== "\r") {
        if (text[nl] !== " " && text[nl] !== "\t") break;
        nl++;
      }
      if (nl < to && (text[nl] === "\n" || text[nl] === "\r")) {
        const q = text[i + 1];
        let termIdx = text.indexOf("\n" + q + "@", nl);
        if (termIdx === -1) termIdx = text.indexOf("\r\n" + q + "@", nl);
        if (termIdx !== -1 && termIdx < to) {
          if (termIdx > 0 && text[termIdx - 1] === "\r") termIdx--;
          const endAt = termIdx + (text[termIdx] === "\r" ? 4 : 3);
          quotes.set(at, offset + endAt);
          if (q === '"') {
            let j = i;
            while (j < endAt) {
              if (text[j] === "`" && j + 1 < endAt) {
                unquoted[offset + j] = unquoted[offset + j + 1] = " ";
                syntax[offset + j] = syntax[offset + j + 1] = " ";
                j += 2;
                continue;
              }
              const subEnd = text[j] === "$" && text[j + 1] === "(" ? substEnd(context, j) : -1;
              if (text[j] === "$" && text[j + 1] === "(" && subEnd >= 0 && subEnd < endAt) {
                unquoted[offset + j] = " ";
                unquoted[offset + j + 1] = "(";
                unquoted[offset + subEnd] = ")";
                push(context, j + 2, subEnd, frame.shellBody);
                j = subEnd + 1;
              } else {
                unquoted[offset + j] = " ";
                syntax[offset + j] = text[j] === "\n" || text[j] === "\r" ? text[j] : " ";
                j++;
              }
            }
          } else {
            for (let j = i; j < endAt; j++) {
              unquoted[offset + j] = " ";
              syntax[offset + j] = text[j] === "\n" || text[j] === "\r" ? text[j] : " ";
            }
          }
          frame.at = endAt;
          continue;
        }
      }
    }
    if (shell !== "cmd" && text[i] === "$" && text[i + 1] === "(" && text[i + 2] === "(") {
      frame.arithDepth += 2;
      frame.at += 3;
      continue;
    }
    if (frame.arithDepth > 0) {
      if (text[i] === "(") {
        frame.arithDepth++;
        frame.at++;
        continue;
      }
      if (text[i] === ")") {
        frame.arithDepth--;
        frame.at++;
        continue;
      }
    }
    if (
      frame.arithDepth === 0 &&
      shell !== "cmd" &&
      text[i] === "<" &&
      text[i + 1] === "<" &&
      text[i + 2] !== "<" &&
      (i === 0 || text[i - 1] !== "<")
    ) {
      const op = heredocOp(text, i, to);
      if (op) {
        frame.heredocs.push({ delim: op.delim, dash: op.dash, quoted: op.quoted, cmdStart: frame.stmtStart });
        quotes.set(at, offset + op.end - 1);
        frame.at = op.end;
        continue;
      }
    }
    if (text[i] === '"' || (shell !== "cmd" && text[i] === "'")) {
      const end = text[i] === '"' ? context.double[i + 1] : context.single[i + 1];
      if (end < 0 || end >= to) {
        frame.at++;
        continue;
      }
      quotes.set(at, offset + end);
      if (!frame.checked && !frame.shellBody) {
        const script = SCRIPT_START.exec(text.slice(frame.start, to));
        frame.scriptAt = script ? frame.start + script[0].length - 1 : -1;
        frame.checked = true;
      }
      unquoted[at] = unquoted[offset + end] = " ";
      frame.at = end + 1;
      if (i === frame.scriptAt) {
        const command = text.slice(frame.start, i),
          body = text.slice(i + 1, end),
          bodyShell = CMD_SCRIPT.test(command) ? "cmd" : POSIX_SCRIPT.test(command) ? "posix" : "powershell";
        if (text[i] === '"') {
          const outer = quoteContext(body, shell, at + 1, dotComments);
          outer.ends = substEnds(body, shell, true, dotComments);
          push(outer, 0, body.length, true, '"', true);
        }
        push(quoteContext(body, bodyShell, at + 1, dotComments), 0, body.length, true);
      } else push(context, i + 1, end, frame.shellBody, text[i]);
    } else if (";&|(){}\n".includes(text[i])) {
      if (text[i] === "(") {
        if (frame.arithDepth === 0) frame.parenDepth++;
      } else if (text[i] === ")") {
        if (frame.arithDepth === 0 && frame.parenDepth > 0) frame.parenDepth--;
      } else if (text[i] === "{") {
        frame.braceDepth++;
      } else if (text[i] === "}") {
        if (frame.braceDepth > 0) frame.braceDepth--;
      }
      if (";&|\n".includes(text[i]) && frame.parenDepth === 0 && frame.braceDepth === 0) {
        frame.stmtStart = i + 1;
      }
      if (text[i] === "\n" && frame.heredocs?.length) {
        let nextStart = i + 1;
        while (frame.heredocs.length) {
          const doc = frame.heredocs.shift();
          const found = findHeredocEnd(text, doc.delim, doc.dash, nextStart, to, doc.quoted);
          if (!found) {
            frame.heredocs.length = 0;
            break;
          }
          const { termLineStart, termLineEnd } = found;
          const rawCmd = text.slice(doc.cmdStart, i);
          const cleanCmd = rawCmd.replace(REDIRECTION, " ");
          let isShell = PIPE_SHELL.test(unquoteWord(cleanCmd));
          if (!isShell) {
            const segments = cleanCmd.split(/[;&|(){}]/);
            for (const seg of segments) {
              const trimmed = unquoteWord(seg.trim());
              if (trimmed && PIPE_SHELL.test(trimmed)) {
                isShell = true;
                break;
              }
            }
          }
          if (!isShell && /[|]/.test(cleanCmd)) {
            let p = termLineEnd;
            while (p < to) {
              let nl = text.indexOf("\n", p);
              if (nl === -1 || nl > to) nl = to;
              let line = text.slice(p, nl).trim();
              if (line && !line.startsWith("#")) break;
              p = nl < to ? nl + 1 : nl;
            }
            const nextSegment = text
              .slice(p, to)
              .split(/[;&|\n(){}]/)[0]
              .trim();
            if (nextSegment && PIPE_SHELL.test(unquoteWord(nextSegment))) {
              isShell = true;
            }
          }
          if (isShell) {
            push(
              quoteContext(text.slice(nextStart, termLineStart), "posix", offset + nextStart, dotComments),
              0,
              termLineStart - nextStart,
              frame.shellBody
            );
            for (let j = termLineStart; j < termLineEnd; j++) {
              unquoted[offset + j] = " ";
              if (text[j] !== "\n" && text[j] !== "\r") {
                syntax[offset + j] = " ";
                chars[offset + j] = " ";
              }
            }
          } else {
            if (!doc.quoted) {
              let j = nextStart;
              while (j < termLineStart) {
                if (text[j] === "\\" && j + 1 < termLineStart && /[$`"\\\r\n]/.test(text[j + 1])) {
                  const step = text[j + 1] === "\r" && text[j + 2] === "\n" ? 3 : 2;
                  for (let s = 0; s < step; s++) {
                    unquoted[offset + j + s] = " ";
                    syntax[offset + j + s] = " ";
                    if (text[j + s] !== "\n" && text[j + s] !== "\r") chars[offset + j + s] = " ";
                  }
                  j += step;
                  continue;
                }
                if (text[j] === "$") {
                  let p = j + 1;
                  while (p < termLineStart && text[p] === "\\") {
                    if (text[p + 1] === "\n") p += 2;
                    else if (text[p + 1] === "\r" && text[p + 2] === "\n") p += 3;
                    else break;
                  }
                  if (p < termLineStart && text[p] === "(") {
                    const subEnd = findSubstEnd(text, p + 1, termLineStart);
                    if (subEnd >= 0 && subEnd < termLineStart) {
                      unquoted[offset + j] = " ";
                      unquoted[offset + p] = "(";
                      unquoted[offset + subEnd] = ")";
                      push(context, p + 1, subEnd, frame.shellBody);
                      j = subEnd + 1;
                      continue;
                    } else {
                      push(context, p + 1, termLineStart, frame.shellBody);
                      j = termLineStart;
                      continue;
                    }
                  }
                }
                if (text[j] === "`") {
                  let btEnd = j + 1;
                  while (btEnd < termLineStart && text[btEnd] !== "`") {
                    if (text[btEnd] === "\\" && btEnd + 1 < termLineStart) btEnd += 2;
                    else btEnd++;
                  }
                  if (btEnd < termLineStart && text[btEnd] === "`") {
                    unquoted[offset + j] = " ";
                    unquoted[offset + btEnd] = " ";
                    syntax[offset + j] = "(";
                    syntax[offset + btEnd] = ")";
                    push(context, j + 1, btEnd, frame.shellBody);
                    j = btEnd + 1;
                    continue;
                  } else {
                    push(context, j + 1, termLineStart, frame.shellBody);
                    j = termLineStart;
                    continue;
                  }
                } else {
                  unquoted[offset + j] = " ";
                  syntax[offset + j] = text[j] === "\n" || text[j] === "\r" ? text[j] : " ";
                  if (text[j] !== "\n" && text[j] !== "\r") chars[offset + j] = " ";
                  j++;
                }
              }
            } else {
              for (let j = nextStart; j < termLineStart; j++) {
                unquoted[offset + j] = " ";
                syntax[offset + j] = text[j] === "\n" || text[j] === "\r" ? text[j] : " ";
                if (text[j] !== "\n" && text[j] !== "\r") chars[offset + j] = " ";
              }
            }
            for (let j = termLineStart; j < termLineEnd; j++) {
              unquoted[offset + j] = " ";
              if (text[j] !== "\n" && text[j] !== "\r") {
                syntax[offset + j] = " ";
                chars[offset + j] = " ";
              }
            }
            quotes.set(offset + nextStart, offset + termLineEnd - 1);
          }
          nextStart = termLineEnd;
        }
        frame.start = nextStart;
        frame.stmtStart = nextStart;
        frame.parenDepth = 0;
        frame.braceDepth = 0;
        frame.checked = false;
        frame.at = nextStart;
        continue;
      }
      frame.start = i + 1;
      frame.checked = false;
      frame.at++;
    } else frame.at++;
  }
  return { text: chars.join(""), source: text, shell, quotes, executions, syntax: syntax.join(""), unquoted: unquoted.join("") };
}
// 引号内的分隔符已由共用扫描遮掉，每段只检查一次。
function pipesToShell(/** @type {string} */ text) {
  if (!text.includes("|")) return false;
  let start = 0,
    piped = false,
    pipeAmp = false;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i];
    if (piped && ch === "\n" && !text.slice(start, i).trim()) {
      start = i + 1;
      continue;
    }
    if (i < text.length && !";&|\n(){".includes(ch)) continue;
    // >&、<&、&>、&>> 里的 & 属于重定向运算符，不是命令分隔符
    if (ch === "&" && (text[i - 1] === ">" || text[i - 1] === "<" || text[i + 1] === ">")) continue;
    const segment = text.slice(start, i);
    if (piped && pipeRunsShell(segment)) return true;
    // |& 是 bash 的管道运算符（stdout 与 stderr 一起喂给下一个指令），& 不结束这条管道
    if (pipeAmp && ch === "&") {
      pipeAmp = false;
      start = i + 1;
      continue;
    }
    piped = ch === "|" && text[i - 1] !== "|" && text[i + 1] !== "|";
    pipeAmp = ch === "|" && text[i + 1] === "&";
    start = i + 1;
  }
  return false;
}
const HIDDEN = HIDDEN_COMMAND,
  SUDO_WORD = /(^|[\s;&|()<>])sudo(?=$|[\s;&|()<>])/i,
  HIDDEN_WHY = "不用编码或拼接的指令，直接写出来";
function hasHiddenCommand(scanned, dotComments = false) {
  const spacing = /<#[\s\S]*?#>|(?:[^\S\r\n]|\x60\r?\n)+/y,
    name = /(?:Invoke-Expression|"Invoke-Expression"|'Invoke-Expression')(?![\w.-])/iy;
  let commentEnd = 0;
  for (const match of scanned.syntax.matchAll(HIDDEN)) {
    const gap = match.indices.groups.dotSpace;
    // syntax 把所有转义的下一字符都换成 \x01；点调用只把真实的反引号换行当空白。
    if (!gap) {
      if (!dotComments) return true;
      continue;
    }
    if (!/^(?:[^\S\r\n]|\x60\r?\n)+$/.test(scanned.text.slice(gap[0], gap[1]))) continue;
    if (!scanned.syntax.startsWith("<#", gap[1])) {
      if (!dotComments) return true;
      continue;
    }
    if (gap[1] < commentEnd) continue;
    // 块注释的 #> 可能已被行注释视图抹掉；只从已确认的点调用位置读原文，不改共用视图。
    let at = gap[1];
    while (true) {
      spacing.lastIndex = at;
      if (!spacing.test(scanned.source)) break;
      at = spacing.lastIndex;
    }
    commentEnd = scanned.source.startsWith("<#", at) ? scanned.source.length : at;
    name.lastIndex = at;
    if (name.test(scanned.source)) return true;
  }
  // 只补查块注释点调用的 $() 配对；原扫描及其它规则的命中不变。
  return !dotComments && scanned.source.includes("<#") && hasHiddenCommand(shellText(scanned.source, scanned.shell, true), true);
}
// 指令位上的程序可以写全路径（C:\Windows\System32\reg.exe、& "C:\Program Files\…\reg.exe"）。规则都按命令名认，筛之前先去掉程序的目录，
// 禁用规则、外联、写动词就不必各自认路径；程序自己的路径也不再算它碰的路径——& "C:\Program Files\7-Zip\7z.exe" x a.zip 并没有往系统目录里写。
// 带引号的只认 & 与 . 之后的：别处的引号是字串，("C:\Windows\x") 正可能是写入目标；cmd /c、powershell -c 后面的引号裹的是整条指令，也按不带引号的认。
// 无引号的位置复用 PREFIX / SHELL，env 等前缀与单层 sh -c 后的程序目录也统一在这里去掉。
// 续行（反引号、反斜杠）之后的一行不是指令位，那可能正是写入目标
const LINE_START = String.raw`(?<![${"`"}\\][ \t]*\r?\n)^`,
  // `{` 是语句起点（`{ rm -rf /; }`），但 `${…}` 是变量展开：把它当起点会把 `${HOME:-./x}`
  // 里的 `HOME:-./` 当成程序目录去掉，剩下的 `${x}` 既认不出家目录，也让后面的规则看的是另一段文本
  CALL_SITE = String.raw`(?:${LINE_START}|[;|(&]|(?<!\$)\{)[ \t]*`,
  UNQUOTED_EXE_DIR_WIN = new RegExp(
    String.raw`((?:${CALL_SITE}(?:\.[ \t]+)?|\$[\w:]+[ \t]*=[ \t]*|\bcmd(?:\.exe)?\b[^\n]*?\s/[ck][ \t]*["']?|\b(?:powershell|pwsh)(?:\.exe)?\b[^\n]*?\s[-/](?:${prefixesOf("command")})[ \t]+["']?)${PREFIX}(?:${SHELL}${PREFIX})?)[^\s"'${"`"};|&<>(){}]*[\\/](?=[^\s"'${"`"};|&<>(){}]+)`,
    "gim"
  ),
  UNQUOTED_EXE_DIR_POSIX = new RegExp(
    String.raw`((?:${CALL_SITE}(?:\.[ \t]+)?|\$[\w:]+[ \t]*=[ \t]*|\bcmd(?:\.exe)?\b[^\n]*?\s/[ck][ \t]*["']?|\b(?:powershell|pwsh)(?:\.exe)?\b[^\n]*?\s[-/](?:${prefixesOf("command")})[ \t]+["']?)${PREFIX}(?:${SHELL}${PREFIX})?)(?:[A-Za-z]:[^\s"'${"`"};|&<>(){}]*[\\/]|[\w.]+\.[\w.]+\\|[^\s"'${"`"};|&<>(){}]*\/)(?=[^\s"'${"`"};|&<>(){}]+)`,
    "gim"
  ),
  QUOTED_EXE_DIR = new RegExp(String.raw`((?:(?<!&)&|${CALL_SITE}\.)[ \t]*["'])[^"'\n]*[\\/]`, "gim"),
  POSIX_CMD_ESCAPES = new RegExp(
    String.raw`((?:${CALL_SITE}(?:\.[ \t]+)?|\$[\w:]+[ \t]*=[ \t]*|\bcmd(?:\.exe)?\b[^\n]*?\s/[ck][ \t]*["']?|\b(?:powershell|pwsh)(?:\.exe)?\b[^\n]*?\s[-/](?:${prefixesOf("command")})[ \t]+["']?)${PREFIX}(?:${SHELL}${PREFIX})?)([^\s"'${"`"};|&<>()]+)`,
    "gim"
  );
const withoutExeDir = (/** @type {string} */ text, win = process.platform === "win32") =>
  win
    ? text.replace(UNQUOTED_EXE_DIR_WIN, "$1").replace(QUOTED_EXE_DIR, "$1")
    : text
        .replace(UNQUOTED_EXE_DIR_POSIX, "$1")
        .replace(QUOTED_EXE_DIR, "$1")
        .replace(POSIX_CMD_ESCAPES, (_, pfx, cmd) => pfx + cmd.replace(/\\([a-zA-Z0-9_.-])/g, "$1"));
// 指令里禁用的写法，只此一张表：[筛查器（test）, 一句原因, 适用的档]。逐条对整段指令文本查，命中即拒。
// 严＝screenCommand（问而后行）；宽＝screenLoose（审而后行、径行开着沙箱时）；审＝screenAutoReview（审而后行的规则）。
// 宽与审不是第二个沙箱：常规开发、安装、Git（含回退与清理）、本机进程、联网、整机查看、写到目录之外都放行，只拦明确会伤及宿主机或难以恢复的动作。
// 它们不向用户请示；拿不准而确实需要做时，模型可以换用结构化工具，或用户切到「问而后行 / 径行」。沙箱开着时沙箱先筛，审查规则再筛
const EVERY = "严宽审",
  WIDE = "宽审";
const SECURITY_COMMAND = String.raw`(?:-[lqv]+\s+)*`;
// socketfilterfw / sysadminctl / dscl 这类 macOS 原生工具不用正则猜参数：\x 与 \<换行>
// 在 syntax 里同是 \x01 占位（一位可能是被转义的任意字母，也可能是整个删掉的续行），
// 只有 text 里的原字符能分辨。所以先按原始文本解码成真实命令词与参数，再做各自的选项/谓词判定——
// 避开占位的双解，也就没有组合回溯。
// shellWord：一个词按 Shell 词规则解码成真实值——引号段剥掉外层引号后原样并入
// （引号内 syntax 不标 \x01，\ 保持字面），引号外 \x 还原成 x、\<换行> 整对删除；
// 同一词内引号与非引号片段相邻时自然拼成一个值
const shellWord = (/** @type {ReturnType<typeof shellText>} */ scanned, /** @type {number} */ start, /** @type {number} */ end) => {
  const { text, syntax, quotes, shell } = scanned;
  let out = "";
  for (let i = start; i < end; i++) {
    if (quotes.has(i)) {
      const qe = Math.min(quotes.get(i), end - 1);
      const inner = text.slice(i + 1, qe);
      if (text[i] === '"') {
        // 双引号内 \ 转义 $"`\\ 与换行（续行整对删除），其余 \x 保留字面。
        // 反斜杠续行照旧两平台同一个删法（拆开的写法仍拼回来看）；其余转义只属 POSIX——
        // PowerShell 与 cmd 的双引号里 \ 是普通字符，照 POSIX 折一次会把
        // \\host\share 折成 \host\share（Codex 评审 11-18）
        const posix = shell === "posix";
        for (let j = 0; j < inner.length; j++) {
          if (inner[j] === "\\" && j + 1 < inner.length) {
            if (/[\r\n]/.test(inner[j + 1])) {
              j++;
              if (inner[j] === "\r" && inner[j + 1] === "\n") j++;
              continue;
            }
            if (posix && /[$"`\\]/.test(inner[j + 1])) {
              out += inner[j + 1];
              j++;
              continue;
            }
          }
          out += inner[j];
        }
      } else {
        // 单引号内全部字面
        out += inner;
      }
      i = qe;
      continue;
    }
    if (syntax[i] === "\\" && syntax[i + 1] === "\x01") {
      if (!/[\r\n]/.test(text[i + 1])) out += text[i + 1];
      i++;
      continue;
    }
    out += text[i];
  }
  return out;
};
// 跳过一个重定向段（起点是 syntax 里的 < 或 >）：可带强制 >|、第二个 <>（>> <<），
// 目标是 &fd、&词、空白+词 之一。返回段的下一位置
const redirEnd = (scanned, i, end) => {
  const { syntax } = scanned;
  i++;
  if (syntax[i] === "<" || syntax[i] === ">" || syntax[i] === "|") i++;
  if (syntax[i] === "&") {
    i++;
    const digits = i;
    while (i < end && /[\d-]/.test(syntax[i])) i++;
    if (i > digits) return i;
  }
  while (i < end && /[^\S\r\n]/.test(syntax[i])) i++;
  while (i < end && !/[\s;&|()<>{}]/.test(syntax[i])) {
    if (scanned.quotes.has(i)) i = Math.min(scanned.quotes.get(i), end - 1);
    else i++;
  }
  return i;
};
// 与 argumentsAt 同款的取词，但 fd 复制与重定向整段跳过（2>&1、&>log、>out、> out 不占参数位），
// 续行/空行不占词；引号作参数时整段算进词里。value 已按 decodePosix 还原并剥掉外层引号
const macArgs = (scanned, start, end) => {
  const { text, syntax } = scanned;
  const tokens = [];
  for (let i = start; i < end; ) {
    if (syntax[i] === "\\" && syntax[i + 1] === "\x01" && /[\r\n]/.test(text[i + 1])) {
      i += text[i + 1] === "\r" && text[i + 2] === "\n" ? 3 : 2;
      continue;
    }
    const ch = syntax[i];
    if (/[^\S\r\n]/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "&" && (syntax[i + 1] === ">" || syntax[i + 1] === "<")) {
      i = redirEnd(scanned, i + 1, end);
      continue;
    }
    if (ch === "<" || ch === ">") {
      i = redirEnd(scanned, i, end);
      continue;
    }
    if (/\d/.test(ch)) {
      // fd 号紧贴重定向：2>err、10>err 整段跳过
      let j = i;
      while (j < end && /\d/.test(syntax[j])) j++;
      if (syntax[j] === "<" || syntax[j] === ">") {
        i = redirEnd(scanned, j, end);
        continue;
      }
    }
    if (/[\s;&|()<>{}\n]/.test(ch)) break;
    const from = i;
    for (; i < end && !/[\s;&|()<>{}]/.test(syntax[i]); i++) {
      if (scanned.quotes.has(i)) i = Math.min(scanned.quotes.get(i), end - 1);
    }
    tokens.push({ start: from, end: i, value: shellWord(scanned, from, i) });
  }
  return tokens;
};
// 内嵌执行段可以沿用外层扫描的坐标，但词义须按实际执行的 Shell 解码。
const invocationWordScan = (scanned, call) => {
  const scan = call.scan ?? scanned;
  return scan.shell === call.shell ? scan : { ...scan, shell: call.shell };
};
// 三条规则共用这一条：拿到解码后的真实命令词与参数后各自判定，返回拦截原因或 undefined
const MAC_NAME = /^(?:socketfilterfw|sysadminctl|dscl)$/i;
const macBuiltinWhy = scanned => {
  for (const call of commandInvocations(scanned)) {
    // 先判程序名：重定向目标词也会被枚举成调用，不对号就不解析参数，普通命令不会被反复重扫
    const scan = invocationWordScan(scanned, call);
    const name = shellWord(scan, call.nameStart, call.nameEnd).split("/").pop();
    if (!MAC_NAME.test(name)) continue;
    const args = macArgs(scan, call.nameEnd, call.argEnd ?? scan.syntax.length).map(t => t.value);
    if (/^socketfilterfw$/i.test(name)) {
      // getopt_long 的唯一前缀缩写同样生效：反过来只放行已知的查询选项
      // （get* 与 listapps/help 的缩写，选项名以 g/l/h 开头），其余长选项一律拦。
      // 单横线的长选项（-setglobalstate）一并按长选项判：写选项抄错横线也拦得住；
      // -h/-d/-l/-k 这几个单字母短选项不在此列，照旧放行
      const longName = a => (/^--\w/.test(a) ? a.slice(2) : /^-[^-]\w/.test(a) ? a.slice(1) : "");
      if (
        args.some(a => {
          const name = longName(a);
          return name !== "" && !/^[glh]/.test(name);
        })
      )
        return "不动网络与防火墙配置";
      continue;
    }
    if (/^sysadminctl$/i.test(name)) {
      const WRITES = new Set(["-addUser", "-deleteUser", "-newPassword", "-resetPasswordFor", "-secureTokenOn", "-secureTokenOff"]);
      const TOGGLES = new Set([
        "-autologin",
        "-guestAccount",
        "-afpGuestAccess",
        "-smbGuestAccess",
        "-automaticTime",
        "-use12HourClockForLoginWindow",
        "-screenLock",
        "-filesystem"
      ]);
      for (let i = 0; i < args.length; i++) {
        // 单双横线同义：-addUser 与 --addUser 都按写动词判，抄错横线不收
        const flag = args[i].replace(/^--+/, "-");
        if (WRITES.has(flag)) return "不动用户、账户与共享";
        if (TOGGLES.has(flag) && args[i + 1] !== "status") return "不动用户、账户与共享";
      }
      continue;
    }
    if (/^dscl$/i.test(name)) {
      // 白名单：全局选项（p/q/raw/plist/url 无值，u/P/f 带值）→ 数据源 → 查询动词。
      // 既无数据源又无动词（dscl、dscl .）会进交互模式，stdin 可喂写命令，一律拦；
      // 选项与动词大小写敏感。man page 明说前导横线可省（"Leading dashes are optional
      // for all commands"），故 read/readall/… 与带横线的一并认；cat 与 . 是 read 的
      // 别名、ls 是 list 的别名，只在动词位认——数据源本身可以就是一个 "."
      const NO_VALUE = new Set(["-p", "-q", "-raw", "-plist", "-url"]);
      const VALUE = new Set(["-u", "-P", "-f"]);
      const READS = new Set([
        "-read",
        "-readall",
        "-readpl",
        "-readpli",
        "-list",
        "-diff",
        "-search",
        "-mcxread",
        "-mcxhelp",
        "-auth",
        "-authonly"
      ]);
      // 数据源之后的动词位：横线可省（man page），cat 与 . 同 read、ls 同 list。
      // 只在数据源之后认——「命令在前」时 dscl 把首个非选项参数当数据源，
      // dscl read、dscl ls 不是查询而是数据源名，不能拿它开豁免
      const PLAIN_READS = new Set([
        "read",
        "readall",
        "readpl",
        "readpli",
        "list",
        "diff",
        "search",
        "mcxread",
        "mcxhelp",
        "auth",
        "authonly",
        "cat",
        ".",
        "ls",
        "-cat",
        "-ls"
      ]);
      let i = 0;
      for (; i < args.length; i++) {
        const a = args[i];
        if (NO_VALUE.has(a)) continue;
        if (VALUE.has(a)) {
          if (i + 1 >= args.length) return "不动用户、账户与共享";
          i++;
          continue;
        }
        if (a.startsWith("-") && !READS.has(a)) return "不动用户、账户与共享";
        break;
      }
      // 动词在前（dscl -read /x）只认带横线的白名单动词
      if (i < args.length && READS.has(args[i])) continue;
      if (i >= args.length) return "不动用户、账户与共享";
      const source = args[i];
      // 数据源在前：动词位另认无横线与别名（dscl . read /x、dscl . ls /Users）
      if (source.startsWith("-") || i + 1 >= args.length || (!READS.has(args[i + 1]) && !PLAIN_READS.has(args[i + 1])))
        return "不动用户、账户与共享";
    }
  }
};
/** @type {[{ test(text: string): boolean } | ((scanned: any) => string | true | undefined), string, string][]} */
const RULES = [
  [
    cmd(
      "launchctl",
      String.raw`(?:load|unload|bootstrap|bootout|enable|disable|kickstart|submit|remove|start|stop|kill|attach|setenv|unsetenv|config|debug|reboot)\b`
    ),
    "不动系统服务",
    EVERY
  ],
  [cmd("defaults", String.raw`(?:(?:-currentHost|-host\s+\S+)\s+)?(?:write|delete|import|rename)\b`), "不动系统设置", EVERY],
  [
    new RegExp(String.raw`${cmd("crontab").source}(?!(?=[^;|&\n]*\s-l\b)(?:\s+(?:-l|-u\s+[^\s"';|&]+))*\s*(?=$|["';|&<>)\n]))`, "im"),
    "不动计划任务",
    EVERY
  ],
  [
    cmd(
      "networksetup",
      String.raw`-(?:set\w+|create\w+|delete\w+|remove\w+|add\w+|rename\w+|duplicate\w+|ordernetworkservices|switchtolocation|detectnewhardware|connectpppoeservice|disconnectpppoeservice)\b`
    ),
    "不动网络与防火墙配置",
    EVERY
  ],
  [
    cmd(
      "diskutil",
      String.raw`(?:quiet\s+)?(?:erase\w*|partitionDisk|reformat|zeroDisk|secureErase|repairVolume|repairDisk|apfs\s+(?:deleteVolume|deleteContainer|addVolume|resizeContainer))\b`
    ),
    "不动磁盘",
    EVERY
  ],
  [
    cmd(
      "security",
      SECURITY_COMMAND +
        String.raw`(?:-[ip]|(?:add|delete|set|create|remove)-[\w-]+|import|lock-keychain|unlock-keychain|install-mds|trust-settings-import|execute-with-privileges|(?:list-keychains|default-keychain|login-keychain)\b[^;|&\n]*\s-s\b|user-trust-settings-enable\s+-[ed]\b|authorizationdb\s+(?:write|remove)\b)(?=\s|$)`
    ),
    "不动钥匙串与安全设置",
    EVERY
  ],
  [
    cmd(
      "security",
      SECURITY_COMMAND +
        String.raw`(?:export\b|dump-keychain\b[^;|&\n]*\s-(?=[a-z]*d)[a-z]+(?=[\s"']|$)|find-(?:generic|internet)-password\b[^;|&\n]*\s-(?=[a-z]*[wg])[a-z]+(?=[\s"']|$))`
    ),
    "不直接读取或导出钥匙串密码与密钥",
    "严"
  ],
  [scanned => macBuiltinWhy(scanned), "不动网络与防火墙配置/用户账户与共享", EVERY],

  [cmd("reg", String.raw`(?:add|delete|import|restore|load|unload|copy|save)\b`), "不动注册表", EVERY],
  // 注册表：查看放行（启动项、已装软件、驱动版本都在里头，是电脑检查的常规去处），改则拒绝
  [
    new RegExp(String.raw`\bregedit\b|\b(?:${ITEM_WRITERS})\b[^\n]*(?:\bHK(?:LM|CU|CR|U|CC)\s*:|\bHKEY_|\bRegistry::)`, "i"),
    "不动注册表——查看可以，改不行",
    EVERY
  ],
  // 计划任务：严档连查看也拦，宽档只拦改动与触发；按真实指令位与参数判，不把 rg 搜字拦成改动
  [cmd("schtasks"), "不动计划任务", "严"],
  [
    scanned =>
      commandInvocations(scanned).some(
        call => /^schtasks$/i.test(call.name) && call.args.some(arg => /^\/(?:create|delete|change|run|end)$/i.test(arg.value))
      ) || undefined,
    "不动计划任务",
    WIDE
  ],
  [cmdlet("(?:Register|Unregister|Set|Enable|Disable|Start|Stop)-ScheduledTask"), "不动计划任务", EVERY],
  [cmd("sc", String.raw`(?:create|delete|config|start|stop|failure)\b`), "不动系统服务", EVERY],
  [cmd("net", String.raw`(?:stop\b|start\s+\S)`), "不动系统服务", EVERY],
  [cmdlet("(?:New|Set|Remove|Start|Stop|Restart)-Service"), "不动系统服务", EVERY],
  [/\bnetsh(?:\.exe)?\b[^\n]*\b(?:set|add|delete|reset|exec|import)\b/i, "不动网络与防火墙配置", EVERY],
  [
    cmdlet(String.raw`(?:New|Set|Remove|Enable|Disable)-NetFirewallRule|Set-NetFirewallProfile|Set-DnsClient\w*`),
    "不动网络与防火墙配置",
    EVERY
  ],
  [cmd("net", String.raw`(?:user|localgroup|group|share|accounts)\b`), "不动用户、账户与共享", EVERY],
  // 映射网络盘只在严档拦：宽档本就放行写到目录之外
  [cmd("net", String.raw`use\b`), "不动用户、账户与共享", "严"],
  [cmdlet("(?:New|Remove|Set|Enable|Disable)-LocalUser|(?:Add|Remove)-LocalGroupMember"), "不动用户与账户", EVERY],
  [ELEVATION, "不提权", EVERY],
  [SUDO_WORD, "不提权", EVERY],
  [cmd("osascript"), "不直接执行 AppleScript 或 JXA", "严"],
  [cmd("runas|shutdown|bcdedit|diskpart|reagentc|sfc|dism|takeown|icacls|cacls|logoff"), "不动系统、磁盘与权限", EVERY],
  // 老命令对应的 cmdlet 与老命令同样按指令位认：rg Format-Volume src 只是搜字
  [
    cmdlet("Format-Volume|Clear-Disk|Initialize-Disk|Set-Disk|(?:New|Remove|Resize|Set)-Partition|Stop-Computer|Restart-Computer|Set-Acl"),
    "不动系统、磁盘与权限",
    EVERY
  ],
  [/\bwmic(?:\.exe)?\b[^\n]*\b(?:call|delete)\b/i, "不通过 WMI 改系统", EVERY],
  [cmdlet("Invoke-(?:Cim|Wmi)Method|Remove-(?:CimInstance|WmiObject)|Set-(?:CimInstance|WmiInstance)"), "不通过 WMI 改系统", EVERY],
  [cmd("format", String.raw`[a-z]:`), "不动磁盘", EVERY],
  [cmdlet("Set-ExecutionPolicy|(?:Set|Add|Remove)-MpPreference"), "不改执行策略与安全设置", EVERY],
  [HIDDEN, HIDDEN_WHY, EVERY],
  [ALIASING, "不定义别名，直接写出指令", "严宽"],
  // .NET 联网只认真在用的写法（[System.Net.…]、New-Object Net.…、::new）：rg HttpClient、Select-String System.Net 这类只是搜字的不算
  [
    /\bcertutil(\.exe)?\b[^\n]*-urlcache|\bStart-BitsTransfer\b|\[(?:System\.)?Net\.[\w.]+\]|New-Object\s+(?:-TypeName\s+)?["']?(?:System\.)?Net\.|\[(?:System\.Net\.Http\.)?HttpClient\]/i,
    "沙箱里不直接外联",
    "严"
  ]
];
/** 这一档里命中的第一条的原因，没有返回 undefined */
const forbiddenWhy = (scanned, tier) => {
  for (const [pattern, reason, tiers] of RULES) {
    if (!tiers.includes(tier)) continue;
    if (typeof pattern === "function") {
      // 谓词可以返回具体原因（比如解码后判出的那类操作），true 时用表里的兜底文案
      const why = pattern(scanned);
      if (why) return why === true ? reason : why;
      continue;
    }
    if (
      (pattern === HIDDEN && (hasHiddenCommand(scanned) || pipesToShell(scanned.syntax))) ||
      (pattern === ALIASING && (ALIASING.test(scanned.syntax) || aliasByProvider(scanned))) ||
      (pattern !== HIDDEN && pattern !== ALIASING && pattern.test(pattern === SUDO_WORD ? scanned.unquoted : scanned.syntax))
    )
      return reason;
  }
};
// 环境变量的两种写法（$env:X、${env:X} 与 %X%）从同一份名单生成，补一个名字两边都有
const envVars = (/** @type {string} */ names) => String.raw`\$\{?env:(?:${names})\b|%(?:${names})%`;
const SYSTEM_VARS = String.raw`ProgramData|ProgramFiles(?:\(x86\))?|ProgramW6432|SystemRoot|windir`;
// 用户目录与系统目录：查看放行，写入拒绝。只在判定为「写」的指令上查
const HOME_VARS = String.raw`USERPROFILE|HOME|HOMEPATH|HOMEDRIVE|SystemDrive|APPDATA|LOCALAPPDATA|TEMP|TMP|Public|ALLUSERSPROFILE|${SYSTEM_VARS}`;
const HOME_SYSTEM_PATH = new RegExp(String.raw`${envVars(HOME_VARS)}|\$\{?HOME\b|(^|[\s"'=])~([\\/]|$)`, "i");
// 单独取删除操作数时，把这些已知的花括号变量留在一个词内；引号里的参数本就完整。
const BRACED_HOME_PATH = new RegExp(String.raw`\$\{(?:env:(?:${HOME_VARS})\}|HOME\b)`, "gi");
// 外联工具：只放行目标全在本机的（curl http://127.0.0.1:3000 这样测本地服务是常事；桥接自己的端口另有一条）。
// 只认真的站在指令位的调用，与别的规则共用 commandInvocations 那套结构判据：rg curl src、grep curl app.log、
// where curl、Get-Command curl、JS 字符串里的 "curl" 这些把 curl 当要搜的字、查的工具或一段文本的，
// 原按「前面有空白就算」一律拦成外联（11-20 检查：查日志、搜源码、探工具在严档全被挡）；cmd /c curl …、
// powershell -c "curl …" 里的仍然算——嵌套 shell 的执行范围本来就是分开解析的。curl 的 --connect-to、-x 之类不往下追
const NET_TOOL_NAMES = "curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod";
const NET_TOOLS = new Set(NET_TOOL_NAMES.split("|").map(name => name.toLowerCase()));
// 套壳把脚本文本交给别处执行，或 xargs 的参数界定不下来：只对确认是套壳的这一段沿用保守粗扫。
const NET_WRAPPERS = new Set(["wsl", "docker", "podman", "ssh", "vagrant", "multipass", "xargs"]);
const NET_TOOL_WORD = new RegExp(String.raw`(^|[\s"';|&()])(${NET_TOOL_NAMES})(?:\.exe)?(?=[\s"';|&()]|$)`, "i");
// 启动器把真程序写在参数里：PowerShell 的 Start-Process（别名 saps，start 在 PowerShell 里也是它）
// 取位置参数里的 FilePath（第 0 位）或 -FilePath 的值。只按认出来的那个程序判——
// `Start-Process notepad -ArgumentList "curl 是文本"` 不该算外联；认不出目标（$exe 之类）才退回粗扫那一段。
// PowerShell 认无歧义的前缀缩写（-Arg 就是 -ArgumentList、-Fi 就是 -FilePath），只列全名会把
// `-Arg "https://…" -FilePath curl.exe` 的值当成被启动的程序、漏掉真正启动的那个。所以按
// 「前缀恰好命中一个参数」认：撞上多个（-W 之于 -Wait/-WindowStyle/-WorkingDirectory）或认不出来的，
// 静态判不了，回 null 交回粗扫——宁可多扫一遍，不把参数值当程序。
const START_PROCESS_ARGS = [
  { name: "filepath", value: true, alias: ["pspath"] },
  { name: "argumentlist", value: true, alias: ["args"] },
  { name: "credential", value: true },
  { name: "environment", value: true },
  { name: "redirectstandarderror", value: true },
  { name: "redirectstandardinput", value: true },
  { name: "redirectstandardoutput", value: true },
  { name: "verb", value: true },
  { name: "windowstyle", value: true },
  { name: "workingdirectory", value: true },
  // 公共参数也吃值（-ErrorAction Stop），不列出来就会把 Stop 当成被启动的程序
  { name: "erroraction", value: true },
  { name: "errorvariable", value: true },
  { name: "informationaction", value: true },
  { name: "informationvariable", value: true },
  { name: "outbuffer", value: true },
  { name: "outvariable", value: true },
  { name: "pipelinevariable", value: true },
  { name: "warningaction", value: true },
  { name: "warningvariable", value: true },
  // 开关型：本身不吃值，列出来是为了 -Wait 之后的位置参数不被当成它的值跳过
  { name: "confirm" },
  { name: "debug" },
  { name: "loaduserprofile" },
  { name: "nonewwindow" },
  { name: "passthru" },
  { name: "usenewenvironment" },
  { name: "verbose" },
  { name: "wait" },
  { name: "whatif" }
];
function startProcessParam(name) {
  const key = name.toLowerCase();
  const hits = START_PROCESS_ARGS.filter(param => param.name.startsWith(key) || (param.alias ?? []).some(alias => alias.startsWith(key)));
  return hits.length === 1 ? hits[0] : null;
}
// 被启动的是壳时，真正执行的还在 -ArgumentList 的文本里，照旧粗扫这一段。
const SHELL_LAUNCH = new Set(["powershell", "pwsh", "cmd", "sh", "bash", "zsh", "dash", "ksh"]);
function startProcessTarget(call) {
  // 变量与表达式静态看不出被启动的是谁：回 null，交回调用方按粗扫兜住
  const target = value => (value && !/[$%]/.test(value) && !value.startsWith("(") ? value : null);
  const unquote = value => value.replace(/^(["'])([\s\S]*)\1$/, "$2");
  let positional = null, // 第 0 个位置参数（FilePath）
    launched = false, // 已认下第 0 个位置参数
    argument = false, // 已认下第 1 个位置参数（ArgumentList）
    unsure = false; // 见过认不出或撞名的参数：后面的位置参数不敢当 FilePath
  for (let i = 0; i < call.args.length; i++) {
    const value = call.args[i].value;
    if (!value) continue;
    // -FilePath:C:\x、-Arg:https://… 这样把值绑在冒号后的写法（冒号后没有值时也让下面兜住）
    const bound = /^-([A-Za-z][A-Za-z0-9]*):([\s\S]*)$/s.exec(value);
    if (bound) {
      const param = startProcessParam(bound[1]);
      if (!param) unsure = true;
      else if (param.name === "filepath") return target(unquote(bound[2]));
      continue;
    }
    const flag = /^-([A-Za-z][A-Za-z0-9]*)$/.exec(value);
    if (flag) {
      const param = startProcessParam(flag[1]);
      if (!param) unsure = true;
      else if (param.name === "filepath") return target(call.args[i + 1]?.value ?? null);
      else if (param.value) i++; // 值型参数：下一个词是它的值，不是程序
      continue;
    }
    if (value.startsWith("/")) continue;
    // 位置参数：第 0 位 FilePath、第 1 位 ArgumentList，再往后就没有这个参数了，判不准
    if (!launched) {
      launched = true;
      positional = value;
      continue;
    }
    if (!argument) {
      argument = true;
      continue;
    }
    return null;
  }
  return unsure ? null : target(positional);
}
const LOCAL_HOST = /^(localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|::1)$/i;
// 桥接自己的端口：本机别的服务随便测，唯独桥接不行——它的执事接口不带请示与沙箱，指令借 curl、脚本调它就整个绕过去了。
// 严宽两档都拦（径行开着沙箱时也拦：径行放开的是这段对话的指令，不是桥接的门禁）；静态筛查，脚本里拼出来的地址管不到。
// 这是有意不再往下堵：能跑脚本就已有用户的全部权限（node -e 删用户目录一样过得去），调桥接并不多出什么；
// 加口令也藏不住——页面只能把它存进浏览器的 localStorage，那在磁盘上是明文。真要管住脚本得靠进程隔离
const BRIDGE_PORT = Number(process.env.YAN_PORT || 8787);
function callsBridge(text) {
  // 端口可写前导零（:08787）：.NET 与 Node 都当作同一个端口解析，这一道也要认出来
  return new RegExp(String.raw`(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])\s*:\s*0*${BRIDGE_PORT}(?!\d)`, "i").test(text);
}
const BRIDGE_WHY = "指令不调言的本机桥接（它的接口不经请示与沙箱）；要读写文件、跑指令直接用相应的工具";
/**
 * 审查准了也不放行的两样（与存储根那一道一样是底线）：调言自己的桥接——它的接口不经请示与沙箱，跑指令那个口子还认「已审准」，
 * 等于自己给自己盖章；藏字——审查看不见它实际要跑什么，准与驳都只能猜。通过返回 null
 * @param {string} command
 */
function screenUnreviewable(command, { platform = process.platform } = {}) {
  const text = String(command || "");
  if (callsBridge(text)) return BRIDGE_WHY;
  const win = platform === "win32";
  const scanned = shellText(withoutExeDir(text, win), win ? "powershell" : "posix");
  return hasHiddenCommand(scanned) || pipesToShell(scanned.syntax) ? HIDDEN_WHY : null;
}
// 文件工具会用 screenPath 拦机密文件；指令通道也得拦显式点名，否则 `Get-Content .env` 能从 shell 绕过去。
// 这里只认完整的路径片段，避免把 `dotnet user-secrets list`、`env.d.ts` 这类正常参数误判成文件。
// 不带后缀的 credentials（~/.aws/credentials）要带路径才算：`rg credentials src` 只是搜字。
// 尾部把「:」也算终点：`.env::$DATA` 是 Windows 上碰同一件文件本身（见 withoutDataStream）。
const SECRET_PATH_IN_COMMAND =
  /(^|[\s"'=;|&(])(?:[^\s"'`;|&<>()]*[\\/]credentials|(?:[^\s"'`;|&<>()]*[\\/])?(?:\.env(?:\.[^\s"'`;|&<>()\\/]*)?|[^\s"'`;|&<>()\\/]*\.(?:pem|key|pfx|p12|jks|keystore)|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|[^\s"'`;|&<>()\\/]*\.(?:credentials|secret|secrets)|credentials\.json|secrets\.(?:json|ya?ml|toml)))(?=$|:|[\s"'`;|&)])/i;
// Windows 的 NTFS 数据流：「x::$DATA」「x:stream」写的是同一件文件 x 的另一个流（未命名流即 x 本身），fs 照常打开 x——
// 「.env::$DATA」若原样去比，就绕过了机密文件这一道。比之前把每段里冒号起往后截掉；盘符段「C:」的冒号后是
// 分隔符，开头的单个字母是盘符，都不截。只用于单条路径：混着别的话的文本（指令）不能这么截。
// 别的平台上冒号就是文件名的一部分（keys/service:prod.pem、/tmp/user:data/.yan），不动
function withoutDataStream(value, win = process.platform === "win32") {
  const text = String(value || "");
  return win ? text.replace(/(^|[\\/])([^\\/]*?)(?<!^[A-Za-z]):(?![\\/])[^\\/]*/g, "$1$2") : text;
}
// `.git` 要由 git 自己维护；显式读可以，直接用 shell 写、删、搬则拒绝。脚本内部仍不在静态筛查能力之内。
const GIT_INTERNAL_PATH = /(^|[\s"'=;|&(])[^\s"'`;|&<>()]*\.git[\\/][^\s"'`;|&<>()]*/i;
// 「这条指令会不会改东西」——目录那一道全压在它身上（判定为改，路径才受约束），所以宁可多列：
// 漏一个动词，就等于放行一次目录外的写入。重叠的前缀按长在前排（rmdir 在 rm 前、rename 在 ren 前）。
// 指令由 Windows PowerShell 跑，它的别名是真会执行的：sc = Set-Content、ni = New-Item、ri = Remove-Item、mi / cpi / rni 同理，
// 一并列上；解包、克隆这类把东西放到某处的也算
const WRITE_VERBS = String.raw`Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|Rename-Item|New-Item|Set-Item|Clear-Item|Clear-Content|Set-Acl|Compress-Archive|Expand-Archive|Export-Csv|Export-Clixml|Tee-Object|Start-Transcript|(?:New|Set|Remove|Copy|Move|Clear|Rename)-ItemProperty|robocopy|xcopy|copy|rmdir|rd|rm|del|erase|move|mv|cp|rename|ren|mkdir|md|touch|tee|attrib|mklink|fsutil|dd|sc|ac|ni|ri|mi|cpi|rni|rn|si|cli|clc|sp|rp|clp|mp|rnp|epcsv|tar|7za?|unzip|zip|chmod|chown|chflags|ln|rsync|ditto|sed\s+(?:-[^\s]+\s+)*(?:-[A-Za-z]*i|--in-place)|git\s+(?:clone|worktree\s+add)`;
// 带输出目标的参数：curl -o、wget -O、iwr -OutFile、Start-Process 的重定向——动词本身像读，却在往某处写。
// 紧贴的 -o 由 scanWrites 在实际参数位识别，同时产生写标记与路径，不另列一份判定。
const OUTPUT_PARAMS = String.raw`(?:^|\s)(?:-o|-O|-OutFile|-OutputPath|-Destination(?:Path)?|-RedirectStandard(?:Output|Error)|--output(?:-document|-dir)?|--outdir|--out-dir)(?=[\s=:]|$)`;
// 构建与包管理器把东西放到哪儿：同一个参数在不同程序里意思不一样（tar -C、git -C 是换工作目录，cargo --target 是三元组），
// 所以按程序名各列一份；认不出的不动——「这条算写」会连带把它读到的路径一起锁进工作目录（见 scanWrites）。
// 缺了这几项，npm install --prefix D:\outside 在问而后行里根本不算写，pip install --target C:\Windows\Temp 也过得了审档
const TOOL_OUTPUT_ARGS = {
  npm: ["--prefix", "--cache", "--global-dir"],
  pnpm: ["--dir", "--prefix", "--store-dir", "--cache-dir"],
  yarn: ["--cwd", "--modules-folder", "--cache-folder"],
  pip: ["--target", "-t", "--prefix", "--cache-dir", "--src"],
  uv: ["--directory", "--project", "--cache-dir"],
  cargo: ["--target-dir"],
  cmake: ["-B", "--build"],
  ninja: ["-C", "--directory"]
};
const PYTHON_TOOL = /^(?:python[0-9.]*|py)$/i;
// `python -m pip install --target …` 也算 pip 那条：别的 -m 模块没有这份表
/** @param {{ name: string, args: { value: string }[] }} call @returns {string[] | null} */
function outputArgsOf(call) {
  if (PYTHON_TOOL.test(call.name)) {
    const at = call.args.findIndex(arg => arg.value === "-m");
    return at >= 0 && /^pip[0-9.]*$/i.test(call.args[at + 1]?.value || "") ? TOOL_OUTPUT_ARGS.pip : null;
  }
  return TOOL_OUTPUT_ARGS[call.name] || null;
}
// .NET 直写文件：[IO.File]::WriteAllText、[IO.Directory]::Delete、New-Object IO.StreamWriter 之类
const DOTNET_WRITE = String.raw`\[(?:System\.)?IO\.(?:File|Directory|FileInfo|DirectoryInfo)\]::(?:Write|Append|Create|Delete|Move|Copy|Replace|Set)\w*|\b(?:System\.)?IO\.(?:StreamWriter|FileStream|BinaryWriter)\b`;
const DIRECT_FILE_MUTATION = new RegExp(String.raw`${CMD}(?:${WRITE_VERBS})(?:\.exe)?\b|${OUTPUT_PARAMS}|${DOTNET_WRITE}`, "im");

// 审而后行只守系统目录；POSIX 的 /usr、/etc、macOS 的 /System 等也认。用户目录、临时目录、别的项目照常可写。
const REVIEW_SYSTEM_PATH = new RegExp(
  String.raw`${envVars(SYSTEM_VARS)}|(?<![A-Za-z0-9_])[a-z]:[\\/](?:windows|program files(?: \(x86\))?|programdata)(?=[\\/\s"']|$)|(?:^|[\s"'=])\/(?:usr|etc|bin|sbin|boot|lib(?:32|64)?|opt|System|Library|Applications|private\/(?:etc|var)|var\/(?:db|lib|log|run))(?=[\/\s"']|$)`,
  "i"
);
function systemWriteWhy(writes, prefix) {
  if (writes.writing && (REVIEW_SYSTEM_PATH.test(writes.text) || (writes.paths ?? []).some(p => REVIEW_SYSTEM_PATH.test(p))))
    return `${prefix}：不往 Windows、Program Files、/usr、/System 这类系统目录里写`;
  return null;
}
const BROAD_DELETE =
  /\b(?:Remove-Item|del|erase)\b(?=[^\n]*(?:-Recurse|-Force|\/s\b))(?=[^\n]*\s(?:\.(?:[\\/]\*)?|\*|\/|[a-z]:[\\/]?)(?:\s|$))[^\n]*|(^|[;&|(]\s*)rm\s+-[^\s]*r[^\s]*\s+(?:\.|\*|\/|[a-z]:[\\/]?)\s*$|\b(?:rmdir|rd)\b(?=[^\n]*\/s)(?=[^\n]*\s(?:\.|\*|[\\/]|[a-z]:[\\/]?)(?:\s|$))[^\n]*/i;
// 带递归的删除：工作目录里的算寻常清理（Remove-Item .\build -Recurse 三档都照旧放行），
// 别处写得出完整路径的，删下去就是一整片、难以恢复——审档按文档里那句「整目录删除」回绝。
// 一望可知：先看有没有删除程序名，参数与目标交给下面逐个调用判
const DELETE_WORD = /\b(?:Remove-Item|ri|rm|del|erase|rmdir|rd)\b/i;
// 递归删的是哪几样：只看删除调用自己的操作数，同一条指令里别处读的路径不算——
// `cat /tmp/report.txt; rm -rf ./build` 里前一段只是读，不该拿它当删除目标。
// 操作数按 workdir 解析成规范路径再判：只认绝对路径的话，`Remove-Item ..\other -Recurse` 一个绝对路径都没有，
// 审档就这么把它放过去了。$dir、cd 过去的相对路径静态看不出来，与本文件其余规则一样不猜
const DELETE_PROGRAM = /^(?:remove-item|ri|rm|del|erase|rmdir|rd)$/i;
// 搬走与删掉一样会让一样东西从原处消失：改名的目标、移动的来源都算「动」了它。
// 落点不算——把一份文件挪进存储根，根还在，不该按「搬走根」拦。
const MOVE_PROGRAM = /^(?:move-item|mi|move|mv|ren|rename|rni)$/i;
const MOVE_WORD = /\b(?:Move-Item|mi|move|mv|ren|rename|rni)\b/i;
/**
 * 一条删除或搬运调用里「会被删掉或搬走的来源」：删的看全部操作数，搬的只看来源
 * （-Destination 与第二个位置参数是落点，不算）。 @param {any} call
 */
function destructiveOperands(call) {
  const values = call.args.map(arg => arg.value),
    moving = MOVE_PROGRAM.test(call.name);
  if (call.shell === "powershell") {
    const operands = boundaryPsOperands(values);
    if (!operands) return [];
    const { positional, paths } = operands;
    if (!moving) return paths.length ? paths : positional;
    // 搬：-Path 或第一个位置参数是来源；-Destination 与第二个位置参数是落点
    return paths.length ? paths : positional.slice(0, 1);
  }
  const words = [];
  let options = true;
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (options && value === "--") options = false;
    else if (!options || !value.startsWith("-") || value === "-") words.push(value);
    else if (/^(?:-t|--target-directory|-S|--suffix)$/.test(value)) i++; // 带值的选项
  }
  if (!moving) return words;
  return boundaryOption(values, "-t", "--target-directory") ? words : words.slice(0, -1);
}
// 这一段是递归删吗：cmd 与 PowerShell 的 /s（del /s、rmdir /s）、POSIX 的 --recursive、
// PowerShell 的 -Recurse 及唯一前缀（-r、-Rec、-Recurse:$true；-Recurse:$false 不算）、
// POSIX 短选项簇里的 r（-rf、-fr、-R）。del、erase、rm 在 PowerShell 里都是 Remove-Item 的别名，
// 参数式与 cmd 式都要认——原先只认 Remove-Item -Recurse / rm -r / rmdir /s，换成 del 或 -Recurse:$true 就整个漏过去
/** @param {{ name: string, args: { value: string }[], shell?: string, nameEnd: number }} call @param {any} scanned */
function recursiveDeleteCall(call, scanned) {
  const ps = call.shell === "powershell",
    flag = value =>
      /^\/s$/i.test(value) ||
      /^--recursive$/i.test(value) ||
      (ps
        ? // PowerShell 的 -Recurse 及唯一前缀；`rm -rf` 这类从 r 起的短簇也认（PowerShell 本身会报错，保守拦下）
          /^-(?:r|re|rec|recu|recur|recurs|recurse)(?::(?!\$?false\b).*)?$/i.test(value) || /^-[rR][A-Za-z]+$/.test(value)
        : // 只在非 PowerShell 方言里认带 r 的短选项簇，免得把 -WhatIf 这类带 r 的词当成递归
          /^-[A-Za-z]*[rR][A-Za-z]*$/.test(value));
  if (call.args.some(arg => flag(arg.value))) return true;
  if (!ps) return false;
  // argumentsAt 遇 ( 即止：`Remove-Item (Join-Path .. 'other') -Recurse` 的 -Recurse 落在括号之后，
  // 参数表里看不到。同一语句的尾巴（到 ; | 换行为止）里有递归标志的，按递归删算——
  // 目标在表达式里，操作数判不出来，下面照样按出去了算
  const text = String(scanned.text || "");
  let end = call.nameEnd;
  while (end < text.length && !/[;\n|]/.test(text[end])) end++;
  return text
    .slice(call.nameEnd, end)
    .split(/\s+/)
    .some(word => flag(word.replace(/^[("'`]+/, "")));
}
/** @param {any} scanned @param {string} workdir @param {boolean} win */
function recursiveDeleteWhy(scanned, workdir, win) {
  if (!workdir || !DELETE_WORD.test(scanned.text)) return "";
  const root = win ? normalizeLower(workdir) : path.normalize(workdir).replace(/(?<=.)[\\/]+$/, "");
  for (const call of commandInvocations(scanned, { keepHomeWords: true })) {
    if (!DELETE_PROGRAM.test(call.name) || !recursiveDeleteCall(call, scanned)) continue;
    let targets = 0;
    for (const arg of call.args) {
      // 选项跳过；-Path X / -LiteralPath:X 的值仍是删除目标。
      const bound = call.shell === "powershell" && /^-(?:Path|LiteralPath):(.+)$/is.exec(arg.value);
      if (!bound && (arg.value.startsWith("-") || (win && /^\/[a-z]{1,3}$/i.test(arg.value)))) continue;
      const raw = bound ? bound[1].replace(/^(["'])(.*)\1$/s, "$2") : arg.value;
      if (!raw) continue;
      targets++;
      // ~ 与 $HOME / $env:USERPROFILE / %USERPROFILE% 这类是 shell 展开的：字面 resolve 会把它当成工作目录下的一个名字，
      // 看着像「之内」，实际删的是整个家目录或系统目录（rm -rf ~ 删的就是 ~）。与严档的写路径用同一份名单，一律按出去了算——
      // 名单以外的 $dir 仍是静态看不出来，照旧不猜
      if (HOME_SYSTEM_PATH.test(raw)) return `审查拒绝：不代为删除工作目录之外的整个目录（${raw}）`;
      const candidate = win
        ? normalizeLower(path.resolve(workdir, raw))
        : path.normalize(path.resolve(workdir, raw)).replace(/(?<=.)[\\/]+$/, "");
      if (!pathIsInside(root, candidate)) return `审查拒绝：不代为删除工作目录之外的整个目录（${raw}）`;
    }
    // 删除目标不在参数表里（管道左侧、括号、命令替换）：静态判不出落在哪，按出去了算——
    // 原先一个操作数都没有就整条放行，`Get-ChildItem .. | Remove-Item -Recurse` 删掉的是工作目录外的一整片
    if (!targets) return "审查拒绝：不代为删除工作目录之外的整个目录（删除目标由管道或表达式给出，无法确认在工作目录内）";
  }
  return "";
}

function normalizeLower(p, P = path) {
  return P.normalize(p)
    .replace(/(?<=.)[\\/]+$/, "")
    .toLowerCase();
}
// 按路径的形状挑一套 path 实现：有盘符或反斜杠的按 Windows，其余按 POSIX。
// 不能一律用宿主的 path——在 macOS 上量 Windows 路径（预检与用例都会两种都跑）会把「在根里面」
// 判成越界，反过来也一样；沙箱的用例一直是按平台分两批发过来的。
function pathFor(sample) {
  const text = String(sample || "");
  return /(^|[\\/])[a-z]:[\\/]/i.test(text) || text.includes("\\") ? path.win32 : path.posix;
}
// 用同一套 path 实现判「在不在里面」：paths.js 的 pathIsInside 认宿主，这里要认样本自己的写法
function insideUnder(P, root, target) {
  const relative = P.relative(root, target);
  return !relative || (relative !== ".." && !relative.startsWith(`..${P.sep}`) && !P.isAbsolute(relative));
}
// 指令文本里所有像绝对路径的片段：盘符（C:\… 与 C:/…，光秃的 C: 也算——那是盘符相对路径）、UNC（\\server\share 与 //server/share，
// 正斜杠的要带出第二段：//todo 多半是代码注释）；非 Windows 上再加 POSIX 根（/usr/…）。URL 里的 http: 与 key:value 这类前面贴着字母的不算
/** @param {ReturnType<typeof shellText>} scanned */
function absolutePathsIn(command, win, scanned) {
  const found = [],
    nestedEdges = new Set();
  // 第一段是整条指令；只标内层执行范围。去掉只读来源时用空格填，扫描坐标仍和路径文本相同。
  for (const { start, end } of scanned.executions.slice(1)) {
    if (start === end) continue;
    nestedEdges.add(start);
    nestedEdges.add(end);
  }
  const drive = /(?<![A-Za-z0-9_])([A-Za-z]:(?:[\\/][^\s"'`;|&<>()]*|(?=[\s"'`;|&<>()]|$)))/g,
    unc = /(?<![\w\\/])(\\\\[^\s\\"'`;|&<>()]+(?:\\[^\s"'`;|&<>()]*)?)/g,
    slashUnc = /(?<![\w\\/:.-])(\/\/[^\s\\/"'`;|&<>()]+\/[^\s"'`;|&<>()]*)/g,
    posix = /(?<![\w./~:-])(\/(?!\/)[^\s"'`;|&<>()]+)/g;
  // 引号里整段就是一个路径的，按整段取。裸扫按空白切词，`"C:\Users\Me\My Project\out.txt"` 会被截成
  // `C:\Users\Me\My`——工作目录本身带空格时，目录里的正常写入反倒判成越界（11-20 检查）。
  // 整段不是路径的（"见 C:\x"）原样留下，仍交给裸扫，免得夹在别的话里的路径反而漏掉。
  const looksPath = value => /^[A-Za-z]:[\\/]/.test(value) || (win ? /^\\\\[^\s\\]/.test(value) : /^\/{1,2}[^\s\\/]/.test(value));
  const bare = String(command || "").replace(/(["'])([^"']*)\1/g, (whole, _quote, inner, offset) => {
    if (!looksPath(inner)) return whole;
    // 含有内层执行边界就不是一个字面路径。原样交给裸扫，不能把内层路径一起抹掉。
    // 这些匹配互不重叠，只查各自跨度，总开销仍是线性的。
    if (nestedEdges.size) {
      const close = offset + whole.length - 1;
      for (let at = offset + 1; at < close; at++) if (nestedEdges.has(at)) return whole;
    }
    found.push(inner);
    return " ";
  });
  for (const match of bare.matchAll(drive)) found.push(match[1]);
  for (const match of bare.matchAll(unc)) found.push(match[1]);
  for (const match of bare.matchAll(slashUnc)) found.push(match[1]);
  if (!win) for (const match of bare.matchAll(posix)) found.push(match[1]);
  return found;
}
// 只读来源不受目录约束，只豁免这次参数出现的位置；移动与删除来源不豁免。
// Windows 复制与管道读取沿用既有写法；POSIX 带值选项与 sed 脚本在下面按参数处理。
const PATH_TOKEN = "[^\\s\"'`;|&<>()]+";
const READ_SOURCES = new RegExp(
  String.raw`${CMD}(?:Copy-Item|cpi|cp|copy|xcopy|robocopy)(?:\.exe)?\s+(?:-(?:Recurse|Force|Container|[aHLPRfinprsvX]+)\s+)*(?:-(?:Path|LiteralPath)\s+)?["']?(${PATH_TOKEN})(?![^;|&\n]*/mov)` +
    "|" +
    String.raw`${CMD}(?:Get-Content|gc|cat|type)(?:\.exe)?\s+(?:-(?:Raw|Encoding\s+\S+)\s+)*(?:-(?:Path|LiteralPath)\s+)?["']?(${PATH_TOKEN})(?=[^|>\n]*[|>])` +
    "|" +
    String.raw`${CMD}ln\s+(?:-[sfnivh]+\s+)*["']?(${PATH_TOKEN})`,
  "gim"
);
const POSIX_ARGUMENTS = new RegExp(String.raw`${CMD}(rsync|ditto|sed)\s+`, "gim");
// 列带值选项，而不是列无值选项；日志、临时目录等写入参数只跨过，不豁免其路径。
const RSYNC_VALUES = new Set(
  "exclude include filter exclude-from include-from files-from rsh rsync-path remote-option address port bwlimit timeout contimeout max-size min-size block-size checksum-seed compress-level skip-compress suffix backup-dir compare-dest copy-dest link-dest log-file out-format temp-dir chmod chown usermap groupmap".split(
    " "
  )
);
const RSYNC_READ_VALUES = new Set(
  "exclude include filter exclude-from include-from files-from link-dest compare-dest copy-dest rsh rsync-path address".split(" ")
);
function argumentsAt(scanned, start, end = scanned.text.length, shell = "posix", mergeAt = null, limit = Infinity) {
  const text = scanned.text;
  const tokens = [];
  for (let i = start; i < end && tokens.length < limit; ) {
    // 共用扫描已标出的续行不占一个参数；例如 7z x a.zip `\n-oC:\x。
    if (scanned.syntax[i + 1] === "\x01" && /[\r\n]/.test(text[i + 1])) {
      i += text[i + 1] === "\r" && text[i + 2] === "\n" ? 3 : 2;
      continue;
    }
    if (/\s/.test(scanned.syntax[i]) && scanned.syntax[i] !== "\n") {
      i++;
      continue;
    }
    if (scanned.syntax[i] === "<" || scanned.syntax[i] === ">") {
      // 重定向夹在参数之间仍属本次调用（POSIX 允许交错）：
      // gcc -o >log /etc/x 里 /etc/x 是 -o 的目标，整段跳过继续收词
      i = redirEnd(scanned, i, end);
      continue;
    }
    // &> / &>> 按当前执行范围的方言：bash/zsh 是合并重定向，整段跳过；
    // dash 与 cmd.exe 里 & 是语句分隔，照常断。跳过的位置记给调用方，
    // 让它知道游标曾越过语句边界
    if (scanned.syntax[i] === "&" && shell === "posix" && scanned.syntax[i + 1] === ">") {
      mergeAt?.push(i);
      i = redirEnd(scanned, i + 1, end);
      continue;
    }
    if (";&|(){}\n".includes(scanned.syntax[i])) break;
    const from = i;
    for (; i < end && !/[\s;&|()<>{}]/.test(scanned.syntax[i]); i++) {
      if (scanned.quotes.has(i)) i = Math.min(scanned.quotes.get(i), end - 1);
    }
    // fd 号紧贴重定向（2>err）整段是重定向：从词首跳过，词本身不算参数
    if (/^\d+$/.test(text.slice(from, i)) && (scanned.syntax[i] === "<" || scanned.syntax[i] === ">")) {
      i = redirEnd(scanned, i, end);
      continue;
    }
    const raw = text.slice(from, i),
      value = /^(["']).*\1$/s.test(raw) ? raw.slice(1, -1) : raw;
    tokens.push({ start: from, end: i, value });
  }
  return tokens;
}
// 命令与参数共用 shellText 的执行范围、引号跨度和 argumentsAt；普通字符串不再另切一次词。
// 前缀、赋值与套壳复用现有定义。带引号的执行正文由 shellText 给出范围，未加引号的 /c、-Command 在此展开。
const invocationLead = prefix => new RegExp(String.raw`^${INLINE_SPACE}*${prefix}(?:${PS_ASSIGN}${INLINE_SPACE}*${prefix})*`, "i");
const INVOCATION_LEAD = invocationLead(PREFIX),
  NET_INVOCATION_LEAD = invocationLead(prefixWith(""));
const XARGS_LONG_VALUE = /^--(?:arg-file|delimiter|max-args|max-chars|max-procs|process-slot-var)(?==|$)/;
const XARGS_LONG_SWITCH = /^--(?:null|interactive|verbose|no-run-if-empty|exit)$/;
// 外联分类需要分清 xargs 的数据与被运行的程序。共用参数切词；看不准就保留 xargs 本身，交给外联的套壳规则。
function xargsProgramStart(scanned, at, end) {
  const next = () => argumentsAt(scanned, at, end, "cmd", null, 1)[0]; // 不越过有歧义的 &> 边界
  for (let token; (token = next()); ) {
    at = token.end;
    const value = token.value;
    if (value === "--") return next()?.start;
    if (!value.startsWith("-")) return token.start;
    if (XARGS_LONG_SWITCH.test(value) || /^-[0oprtx]+$/.test(value)) continue;
    // 短选项区分大小写，带值的那一项之后是紧贴的值，不再拆成开关。
    const opt = XARGS_LONG_VALUE.exec(value) || /^-[0oprtx]*[adEIJLnPRSs]/.exec(value);
    if (!opt) return;
    if (opt[0].length === value.length) {
      const operand = next();
      if (!operand) return;
      at = operand.end;
    }
  }
}
// 命令名起点：前缀（赋值/env/nice 等）与重定向可交错出现在命令名之前，
// fd 号紧贴 < > 的整段按重定向跳过；主调用与影子调用共用同一段解析
const resolveNameStart = (scanned, at, end, parseXargs) => {
  for (;;) {
    const lead = (parseXargs ? NET_INVOCATION_LEAD : INVOCATION_LEAD).exec(scanned.syntax.slice(at, end));
    at += lead[0].length;
    if (parseXargs) {
      const xargs = /^xargs(?:\.exe)?(?=$|[\s<>])/i.exec(scanned.syntax.slice(at, end));
      if (xargs) {
        const program = xargsProgramStart(scanned, at + xargs[0].length, end);
        if (program !== undefined) {
          at = program;
          continue;
        }
      }
    }
    const ch = scanned.syntax[at];
    if (ch === "<" || ch === ">") {
      at = redirEnd(scanned, at, end);
      continue;
    }
    if (/\d/.test(ch)) {
      let j = at;
      while (j < end && /\d/.test(scanned.syntax[j])) j++;
      if (scanned.syntax[j] === "<" || scanned.syntax[j] === ">") {
        at = redirEnd(scanned, j, end);
        continue;
      }
    }
    break;
  }
  return at;
};
/** @param {ReturnType<typeof shellText>} scanned */
function homeWordSpans(scanned) {
  const words = new Map(scanned.quotes);
  let end = -1;
  for (const match of scanned.text.matchAll(BRACED_HOME_PATH)) {
    if (match.index <= end || scanned.syntax[match.index] !== "$") continue;
    // PowerShell 的 env: 名字已经配对；POSIX 的 HOME 展开可带修饰，用原有配对器取到词尾。
    end = match[0].endsWith("}") ? match.index + match[0].length - 1 : findParamEnd(scanned.text, match.index + 2, scanned.text.length);
    if (end < 0) break;
    words.set(match.index, end);
  }
  return words;
}
/**
 * @param {ReturnType<typeof shellText>} scanned
 * @param {{ keepHomeWords?: boolean, parseXargs?: boolean }} [options] 取词开关按名字给，不按位置传布尔值：
 *   调用方各有各的意图（外联分类要把 xargs 后面的程序认成指令、递归删那边要保住花括号变量），合到一处时都并进这个对象。
 */
function commandInvocations(scanned, { keepHomeWords = false, parseXargs = false } = {}) {
  // 只在取删除操作数时把花括号变量当一个词；另留执行范围的扫描，不抹掉内层指令。
  const words = keepHomeWords ? homeWordSpans(scanned) : scanned.quotes,
    argScan = words === scanned.quotes ? scanned : { ...scanned, quotes: words };
  const calls = [],
    seen = new Set(),
    ranges = [...scanned.executions],
    starts = new Map(ranges.map(range => [range.start, range.end]));
  for (const range of ranges) {
    for (let at = range.start; at < range.end; ) {
      // 命令替换另有自己的执行范围；外层不重复扫描它，深层嵌套也保持线性遍历。
      const nested = at !== range.start && starts.get(at);
      if (nested) {
        at = nested;
        continue;
      }
      if (/[\s;&|()<>{}]/.test(scanned.syntax[at])) {
        // 重定向整段消费（>| >> << <>、&fd/&词、空白+目标）：目标是文件名不是命令，
        // 前置重定向后才是真实程序名，目标词也不能被枚举成一次调用
        at = scanned.syntax[at] === "<" || scanned.syntax[at] === ">" ? redirEnd(scanned, at, range.end) : at + 1;
        continue;
      }
      // fd 号紧贴重定向（2>err）：整个是重定向段，不是命令
      if (/\d/.test(scanned.syntax[at])) {
        let j = at;
        while (j < range.end && /\d/.test(scanned.syntax[j])) j++;
        if (scanned.syntax[j] === "<" || scanned.syntax[j] === ">") {
          at = redirEnd(scanned, j, range.end);
          continue;
        }
      }
      // 重定向与前缀可交错出现在命令名之前（x=1 >f y=2 cmd、x=1 2>f cmd）：整段消费再取词
      at = resolveNameStart(scanned, at, range.end, parseXargs);
      const mergeAt = [],
        tokens = argumentsAt(argScan, at, range.end, range.shell, mergeAt);
      if (!tokens.length) {
        at++;
        continue;
      }
      const emit = (toks, argEnd, bounded = false) => {
        const first = toks[0];
        // 同一起点按视角去重：&> 处 bash 与 dash 是两条命令，各自发出的调用参数界不同
        const key = `${first.start}:${bounded ? "dash" : "posix"}`;
        if (seen.has(key)) return;
        seen.add(key);
        const name = first.value
          .split(/[\\/]/)
          .pop()
          .replace(/\.exe$/i, "");
        calls.push({ name, args: toks.slice(1), shell: range.shell, nameStart: first.start, nameEnd: first.end, argEnd });
        // dash 视角只作一条调用本身，套壳正文由正视角展开过，不重复扫
        if (bounded) return;
        if (!/^(?:cmd|powershell|pwsh|sh|bash|zsh|dash|ksh)$/i.test(name)) return;
        const script = SCRIPT_PREFIX.exec(scanned.text.slice(first.start, argEnd));
        if (!script) return;
        const bodyAt = first.start + script[0].length;
        const bodyShell = CMD_SCRIPT.test(script[0]) ? "cmd" : POSIX_SCRIPT.test(script[0]) ? "posix" : "powershell";
        if (scanned.quotes.has(bodyAt)) {
          // 引号正文多半已由 shellText 扫成独立执行段；&> 夹带进来时正文没被
          // 扫描器认出，对正文按内层 Shell 重扫——正文里的 ; 与换行在外层
          // syntax 里是占位符，外层视图分不出多条命令。内部调用的偏移属于
          // 内层视图，记 scan 让调用方按它取词与扫参数
          const quoteEnd = Math.min(scanned.quotes.get(bodyAt), argEnd - 1);
          if (!starts.get(bodyAt + 1) && bodyAt + 1 <= quoteEnd) {
            // 双引号正文已被外层 Shell 解码过一轮（\$ \" \\ \` 与换行续行），
            // 内层要扫的是解码后的文本，原样截取会二次解释这些转义
            const raw = scanned.text.slice(bodyAt + 1, quoteEnd),
              // 双引号内按外层 Shell 的顺序从左到右解码一遍：\\ → \，
              // \$ \" \` 还原，\<换行> 两个字符一起删掉（POSIX 续行）；
              // 分遍替换会让已配对的 \\ 后半再吃掉换行，顺序换不得
              body =
                scanned.text[bodyAt] === "'"
                  ? raw
                  : raw.replace(/\\\\|\\([$`"])|\\\n/g, m => (m === "\\\\" ? "\\" : m[1] === "\n" ? "" : m[1])),
              inner = shellText(body, bodyShell);
            for (const call of commandInvocations(inner, { keepHomeWords, parseXargs })) calls.push({ ...call, scan: inner });
          }
          return;
        }
        if (bodyAt < argEnd) ranges.push({ start: bodyAt, end: argEnd, shell: bodyShell });
      };
      at = tokens.at(-1).end;
      // argumentsAt 在 posix 下把 &> 当重定向跳过：游标已过语句边界，
      // dash 视角的影子调用会丢。回到实际跳过的第一个 &> 让尾循环
      // 重扫影子；命令替换内部的 &> 属于内层执行范围，不会误回退
      if (mergeAt.length) at = mergeAt[0];
      // 把本次调用剩余的参数与重定向消费完：参数不另起调用（否则参数词会被误当
      // 新程序名，重复扫描同一条命令），遇到 ; & | ( ) { } 换行 才是语句结束。
      // &> / &>> 是 bash/zsh 的合并重定向：本次调用吃到段尾、argEnd 随之延伸；
      // dash 里 & 先断句、>目标 后的词是下一条命令——另发影子调用，参数界按 dash 的
      // 语句尾，两个方言的语义都兜住，每个调用的参数扫描各自有界，不构成平方级。
      const shadows = [];
      let pendingShadow = null;
      for (; at < range.end; ) {
        const ch = scanned.syntax[at];
        if (/[;&|()<>{}\n]/.test(ch)) {
          if (ch === "<" || ch === ">") {
            at = redirEnd(scanned, at, range.end);
            continue;
          }
          if (ch === "&" && scanned.syntax[at + 1] === ">") {
            if (pendingShadow) pendingShadow.argsTo = at;
            at = redirEnd(scanned, at + 1, range.end);
            // 影子调用也走与主调用相同的命令起点解析：赋值/套壳前缀、
            // 交错与 fd 重定向都可能是 dash 视角下一条命令的合法前缀
            at = resolveNameStart(scanned, at, range.end, parseXargs);
            const nameStart = at;
            for (; at < range.end && !/[\s;&|()<>{}]/.test(scanned.syntax[at]); at++) {
              if (words.has(at)) at = Math.min(words.get(at), range.end - 1);
            }
            pendingShadow = nameStart < at ? { nameStart, nameEnd: at, argsTo: range.end } : null;
            if (pendingShadow) shadows.push(pendingShadow);
            continue;
          }
          if (pendingShadow) pendingShadow.argsTo = at;
          break;
        }
        if (/\s/.test(ch)) {
          at++;
          continue;
        }
        for (; at < range.end && !/[\s;&|()<>{}]/.test(scanned.syntax[at]); at++) {
          if (words.has(at)) at = Math.min(words.get(at), range.end - 1);
        }
      }
      if (pendingShadow) pendingShadow.argsTo = Math.min(pendingShadow.argsTo, at);
      emit(tokens, at);
      // dash 视角：& 先断句，>log 是下一条命令的重定向，主调用到 & 为止。两种方言各发一条
      // 才不漏判——bash 视角里 &> 之后的词是本次调用的参数（带 --dry-run 就判成干跑），
      // dash 视角里它们属于下一条命令，真调用没有那个参数（Codex 评审 11-18）
      if (mergeAt.length) {
        const cut = mergeAt[0],
          bounded = tokens.filter(tok => tok.end <= cut);
        if (bounded.length && bounded.length < tokens.length) emit(bounded, cut, true);
      }
      for (const s of shadows) {
        const toks = argumentsAt(argScan, s.nameStart, Math.max(s.argsTo, s.nameEnd), range.shell);
        if (toks.length) emit(toks, s.argsTo);
      }
    }
  }
  return calls;
}
/**
 * 只记源参数这一次出现的位置，不能按字符串全局豁免：
 * `Copy-Item C:\x .; Remove-Item C:\x` 里前一个 C:\x 是只读来源，后一个仍是删除目标。
 */
function stripReadSources(scanned, sources = true) {
  // 正则索引按 UTF-16 code unit 计；split("") 保持同一套索引（指令前有 emoji 时也不会错位）
  const chars = scanned.text.split("");
  const syntax = scanned.syntax;
  for (const match of sources ? syntax.matchAll(READ_SOURCES) : []) {
    const source = match[1] || match[2] || match[3],
      offset = match[0].lastIndexOf(source),
      start = Number(match.index) + offset;
    if (!source || offset < 0) continue;
    for (let i = start; i < start + source.length; i++) chars[i] = " ";
  }
  for (const match of syntax.matchAll(POSIX_ARGUMENTS)) {
    const tool = match[1].toLowerCase(),
      // 豁免扫描按宁断勿合：此处的词未必是 bash——posix 大伞下的 dash、
      // 或命令行里夹着的 cmd 段都把 & 当语句分隔。传非 posix 方言让
      // argumentsAt 在 & 处停：bash 下只是少豁免几个参数（更严），
      // dash/cmd 下则不会把下一条命令的路径误作只读来源擦出检查文本
      tokens = argumentsAt(
        scanned,
        Number(match.index) + match[0].length,
        scanned.text.length,
        scanned.shell === "posix" ? "dash" : scanned.shell
      ),
      removeSource = tool === "rsync" && tokens.some(t => t.value === "--remove-source-files");
    let operand = false,
      options = true,
      sedScript = false;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i],
        value = token.value;
      let ignored = false;
      if (options && value === "--") {
        options = false;
        continue;
      }
      if (options && value.startsWith("-")) {
        const [name, attached] = value.replace(/^--/, "").split("=", 2);
        if (tool === "rsync") {
          const short = /^-[A-Za-z]*?([efBT])(.*)$/.exec(value),
            takesValue = RSYNC_VALUES.has(name) || !!short,
            hasAttached = short ? short[2] !== "" : attached !== undefined;
          ignored = RSYNC_READ_VALUES.has(name) || !!(short && "ef".includes(short[1]));
          if (takesValue && !hasAttached && tokens[i + 1]) {
            if (ignored) {
              const arg = tokens[i + 1];
              for (let j = arg.start; j < arg.end; j++) chars[j] = " ";
            }
            i++;
          }
        } else if (tool === "ditto") {
          ignored = name === "bom";
          if ((value === "-arch" || name === "arch" || name === "bom") && attached === undefined && tokens[i + 1]) {
            const arg = tokens[++i];
            if (ignored) for (let j = arg.start; j < arg.end; j++) chars[j] = " ";
          }
        } else {
          const script = /^(?:-[ef]|--(?:expression|file)(?:=|$))/.exec(value);
          if (script) {
            sedScript = true;
            ignored = true;
            if (value.length === script[0].length && !value.endsWith("=") && tokens[i + 1]) {
              const arg = tokens[++i];
              for (let j = arg.start; j < arg.end; j++) chars[j] = " ";
            }
          } else if ((/^-[A-Za-z]*i$/.test(value) || value === "--in-place") && tokens[i + 1]?.value === "") i++;
        }
      } else if (!operand) {
        operand = true;
        ignored = tool === "sed" ? !sedScript : sources && !removeSource;
      }
      if (ignored) for (let j = token.start; j < token.end; j++) chars[j] = " ";
    }
  }
  return chars.join("");
}
// 会带输出路径、且路径能紧贴在 -o 后面的程序：7z 的 -o{dir}、curl 的 -ofile、gcc 的 -oout.exe。
// 紧贴写法只在它们后面才算路径；别处的 -o 只是某段文字里的一段（Write-Output "-oC:\x"、正则里的 -o）
const ATTACHED_OUTPUT_TOOL = /^(?:7z|7za|7zr|curl|wget|gcc|g\+\+|cc|c\+\+|clang|clang\+\+|ld|dotnet)(?:\.exe)?$/i;
// 短选项簇里的落点：curl 的短选项可以连写（-so C:\x、-sLoC:\x、-soC:\x）。
// 簇里只有第一个吃值的字母管着后面的值——-sLo 里的 s 与 L 只是开关，o 才吃值；
// 所以先按 HTTP_VALUE_SHORT（与 httpSends 共用一份表）找出那一个，是 o 才算落点。
// 这张表是 curl / wget 的选项字母表，别的程序的同名开关另有意思：gcc -fopenmp 的 f 是开关、
// openmp 是它的名字，g++ -fno-exceptions 同理，按 curl 读就会把 o 后面的当文件名。
// 簇解析因此只给 curl；其余程序（gcc、7z、wget…）照旧只认 -oFILE / -o FILE，
// wget 的 -O 也走这条紧贴规则，不借这张表。
// 返回 null 表示这一簇不是输出选项，"" 表示落点写在下一个参数里，其余是紧贴的值。
/** @param {string} name 已剥掉目录与 .exe 的程序名 @param {string} value */
function outputShortOption(name, value) {
  if (name.toLowerCase() !== "curl") return null;
  const match = /^-([A-Za-z]+)(.*)$/.exec(value);
  if (!match) return null;
  const letters = match[1],
    at = [...letters].findIndex(letter => HTTP_VALUE_SHORT.includes(letter));
  if (at < 0 || letters[at] !== "o") return null;
  return letters.slice(at + 1) + match[2];
}
// PowerShell 把参数交给原生程序时，不含空白的实参不补引号，引号里的 > 到 cmd 手里是重定向；
// 含空白时 PowerShell 会保留引号，照旧是文字。只认 cmd 调用参数里的这种引号。
// 逐个调用各扫一遍引号会成平方级：先把同一层扫描里各 cmd 调用的参数区间归并，再拿排好序的 quotes 单趟扫过。
function cmdQuotedRedirect(scanned, calls) {
  const byScan = new Map();
  for (const call of calls) {
    const scan = call.scan ?? scanned;
    if (scan.shell !== "powershell" || !/^cmd$/i.test(call.name)) continue;
    const end = call.argEnd ?? scan.text.length;
    if (end <= call.nameEnd) continue;
    const spans = byScan.get(scan);
    if (spans) spans.push([call.nameEnd, end]);
    else byScan.set(scan, [[call.nameEnd, end]]);
  }
  for (const [scan, spans] of byScan) {
    spans.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const [start, end] of spans) {
      const last = merged[merged.length - 1];
      if (last && start <= last[1]) last[1] = Math.max(last[1], end);
      else merged.push([start, end]);
    }
    const quotes = [...scan.quotes].sort((a, b) => a[0] - b[0]);
    let at = 0;
    for (const [start, close] of quotes) {
      while (at < merged.length && merged[at][1] <= start) at++;
      if (at >= merged.length) break;
      if (start < merged[at][0]) continue;
      const quote = scan.text[start];
      if (quote !== '"' && quote !== "'") continue;
      const body = scan.text.slice(start + 1, close);
      if (/\s/.test(body)) continue;
      if (/(?<!<)>{1,2}/.test(body)) return true;
    }
  }
  return false;
}
// 被别的壳执行的脚本文本：cmd /c 的命令串、powershell / pwsh -c 的脚本、Start-Process 启动壳时的
// -ArgumentList，以及先赋字面量再交给壳的 $var。到那层壳手里，这些引号串是另一条新命令行——
// 按内层 Shell 重新扫一层（见 innerShellScripts），其中的写与重定向由 scanWrites 并回外层。
// PowerShell 数组参数（Start-Process -ArgumentList "/c","echo …"）：按引号与逗号拆成各项。
// 原文取自扫描文本，引号里的逗号不拆；单引号内 '' 是一个单引号，双引号内反引号转义下一个字符。
function psArrayItems(raw) {
  const items = [];
  for (let i = 0; i < raw.length; ) {
    const ch = raw[i];
    if (/[\s]/.test(ch) || ch === ",") {
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      let value = "";
      i++;
      while (i < raw.length) {
        if (raw[i] === ch) {
          if (ch === "'" && raw[i + 1] === "'") {
            value += "'";
            i += 2;
            continue;
          }
          i++;
          break;
        }
        if (ch === '"' && raw[i] === "`" && i + 1 < raw.length) {
          value += raw[i + 1];
          i += 2;
          continue;
        }
        value += raw[i++];
      }
      items.push(value);
      continue;
    }
    let word = "";
    while (i < raw.length && !/[\s,]/.test(raw[i])) word += raw[i++];
    if (word) items.push(word);
  }
  return items;
}
// 这一层里赋过字符串字面量的变量：$c = "…" / $c = '…'。双引号里有插值或转义的不知道值，不算。
function literalVars(scanned) {
  const vars = new Map();
  for (const match of scanned.text.matchAll(/\$(?:\{([\w:]+)\}|([\w:]+))[^\S\r\n]*=[^\S\r\n]*/g)) {
    const at = match.index;
    if (scanned.syntax[at] !== "$" || scanned.unquoted[at] !== "$") continue;
    const qAt = at + match[0].length,
      quote = scanned.text[qAt],
      close = quote === '"' || quote === "'" ? scanned.quotes.get(qAt) : undefined;
    if (close === undefined) continue;
    const raw = scanned.text.slice(qAt + 1, close);
    if (quote === '"' && /[$`]/.test(raw)) continue;
    const key = (match[1] || match[2]).toLowerCase(),
      list = vars.get(key) || [];
    list.push({ at, value: raw });
    vars.set(key, list);
  }
  return vars;
}
// Start-Process 的 ArgumentList 原文（它启动的壳随后要执行的那串参数）。认 -ArgumentList / 缩写与位置参数；
// PowerShell 的数组项可能挤在一个词里（"/c","echo …"），也可能逗号后带空格拆成几个词，一并收齐。
function startProcessArgumentRaw(scan, call) {
  const pieces = (from, first) => {
    const parts = [];
    if (first !== undefined) parts.push(first);
    else if (call.args[from]) parts.push(scan.text.slice(call.args[from].start, call.args[from].end));
    else return null;
    for (let i = from + 1; i < call.args.length; i++) {
      const raw = scan.text.slice(call.args[i].start, call.args[i].end);
      if (/^--?[A-Za-z]/.test(raw)) break;
      parts.push(raw);
    }
    return parts.join(" ");
  };
  let positional = 0;
  for (let i = 0; i < call.args.length; i++) {
    const value = call.args[i].value;
    if (!value) continue;
    const bound = /^-([A-Za-z][A-Za-z0-9]*):([\s\S]*)$/s.exec(value);
    if (bound) {
      if (startProcessParam(bound[1])?.name === "argumentlist") return pieces(i, bound[2]);
      continue;
    }
    const flag = /^-([A-Za-z][A-Za-z0-9]*)$/.exec(value);
    if (flag) {
      const param = startProcessParam(flag[1]);
      if (!param) continue;
      if (param.name === "argumentlist") return pieces(i + 1);
      if (param.value) {
        i++;
        if (param.name === "filepath") positional = Math.max(positional, 1);
      }
      continue;
    }
    if (value.startsWith("/")) continue;
    // 位置参数：第 0 位 FilePath、第 1 位 ArgumentList，再往后判不准
    if (positional === 0) positional = 1;
    else if (positional === 1) return pieces(i);
    else positional++;
  }
  return null;
}
const PS_COMMAND_ARG = /^[-/](?:command|comman|comma|comm|com|co|c)$/i;
// 内层脚本不按原文预筛：引号拼接与转义能把写动词、-o 藏出字面匹配，经 $var 与 Start-Process 转交的
// 工具输出参数（cmake -B、pip --target 之类）也只在内层解析里认得。重扫后同一脚本由 seen 去重。
// 这一层扫描里确实交给别的壳执行的脚本文本（普通引号参数不算）：
//   cmd /c "整段命令"  → 剥外层引号按 cmd 重扫；cmd /c echo "x > …" → 原样取 /c 后的命令串（保留内部引号）
//   powershell / pwsh -c "脚本" → 取 -c / -Command 后的脚本
//   Start-Process cmd|powershell -ArgumentList … → 目标壳与参数按数组项拼成脚本
//   脚本位置是个 $var → 用这一层先赋的字符串字面量
function innerShellScripts(scanned, calls) {
  const scripts = [],
    seen = new Set(),
    varCache = new WeakMap();
  const add = (script, shell) => {
    const text = String(script || "").trim();
    if (!text) return;
    const key = `${shell}\u0000${text}`;
    if (seen.has(key)) return;
    seen.add(key);
    scripts.push({ script: text, shell });
  };
  const literalOf = (scan, value, at) => {
    const match = /^\$(?:\{([\w:]+)\}|([\w:]+))$/.exec(String(value || "").trim());
    if (!match) return null;
    let vars = varCache.get(scan);
    if (!vars) varCache.set(scan, (vars = literalVars(scan)));
    let found = null;
    for (const item of vars.get((match[1] || match[2]).toLowerCase()) || []) if (item.at < at) found = item;
    return found ? found.value : null;
  };
  for (const call of calls) {
    if (!/^(?:cmd|powershell|pwsh|start-process|saps|start)$/i.test(call.name || "")) continue;
    const scan = invocationWordScan(scanned, call),
      name = shellWord(scan, call.nameStart, call.nameEnd)
        .split(/[\\/]/)
        .pop()
        .replace(/\.exe$/i, ""),
      args = call.args;
    if (/^cmd$/i.test(name)) {
      const at = args.findIndex(arg => /^[-/][ck]$/i.test(arg.value));
      const first = at < 0 ? null : args[at + 1];
      if (!first) continue;
      const raw = scan.text.slice(first.start, first.end),
        close = scan.quotes.get(first.start);
      if ((raw[0] === '"' || raw[0] === "'") && close === first.end - 1 && args.length === at + 2)
        // 整条命令就是一个引号串：cmd /c "echo hi > …"、& "cmd" /c "echo hi > …"
        add(shellWord(scan, first.start, first.end), "cmd");
      else {
        const rest = scan.text.slice(first.start, call.argEnd ?? scan.text.length);
        add(literalOf(scan, rest, first.start) ?? rest, "cmd");
      }
      continue;
    }
    if (/^(?:powershell|pwsh)$/i.test(name)) {
      const at = args.findIndex(arg => PS_COMMAND_ARG.test(arg.value));
      if (at < 0) continue;
      const script = args
        .slice(at + 1)
        .map(arg => shellWord(scan, arg.start, arg.end))
        .join(" ");
      add(literalOf(scan, script, args[at].start) ?? script, "powershell");
      continue;
    }
    if (/^(?:start-process|saps)$/i.test(name) || (/^start$/i.test(name) && call.shell === "powershell")) {
      const launched = startProcessTarget(call);
      if (!launched) continue;
      const target = launched
        .split(/[\\/]/)
        .pop()
        .replace(/\.exe$/i, "")
        .toLowerCase();
      if (target !== "cmd" && target !== "powershell" && target !== "pwsh") continue;
      const raw = startProcessArgumentRaw(scan, call),
        items = raw ? psArrayItems(raw) : [];
      if (!items.length) continue;
      const shell = target === "cmd" ? "cmd" : "powershell";
      let script = "";
      if (shell === "cmd") {
        const inline = /^[-/][ck]\s+([\s\S]*)$/i.exec(items[0]);
        if (inline) script = [inline[1], ...items.slice(1)].join(" ");
        else if (/^[-/][ck]$/i.test(items[0])) script = items.slice(1).join(" ");
        else continue; // 没有 /c 或 /k，cmd 不会去执行后面的命令串
      } else {
        let rest = null;
        for (let i = 0; i < items.length; i++) {
          const inline = /^[-/](?:command|comman|comma|comm|com|co|c)\s+([\s\S]*)$/i.exec(items[i]);
          if (inline) rest = [inline[1], ...items.slice(i + 1)];
          else if (PS_COMMAND_ARG.test(items[i])) rest = items.slice(i + 1);
          else if (!/^[-/]/.test(items[i])) rest = items.slice(i);
          if (rest) break;
        }
        if (!rest) continue;
        script = rest.join(" ");
      }
      add(literalOf(scan, script, call.nameStart) ?? script, shell);
    }
  }
  return scripts;
}
// 写文件的 PowerShell 命令：单引号 here-string 直接管道送给它时，左边那一段是数据。
const LITERAL_SINK = /^(?:Set-Content|Out-File|Add-Content|sc|ac)$/i;
// 单引号 here-string 若直接作管道左端送入 Set-Content / Out-File / Add-Content，正文是数据：
// 与只读来源同一层留白，此后按这份 text 判用户目录、系统目录、盘符相对与越界时都不把正文当作路径。
// 右端的参数写法不限（目标可以是变量或相对字面量，-Encoding 等参数顺序随意），目标本身仍留在 text 里受检；
// 其他命令、可插值正文与不是直接送入写文件命令的管道仍照原样审查。
function blankLiteralHereString(scanned, chars) {
  if (scanned.shell !== "powershell") return;
  const source = scanned.source;
  for (const [start, end] of scanned.quotes) {
    if (!source.startsWith("@'", start)) continue;
    const sink = /^\s*\|\s*(?:&\s*)?(?:[\w.-]+[\\/])?([A-Za-z][\w-]*)/.exec(source.slice(end));
    if (!sink || !LITERAL_SINK.test(sink[1])) continue;
    for (let i = start; i < end; i++) chars[i] = " ";
  }
}
// 解释器 -c / -e 后面的参数是脚本正文，不是路径：静态筛查本就不追脚本内部（见 docs/sandbox.md），
// 同一条指令里另有写入时，也不把正文里的 e:\n、../x 当成它的写路径。
// PowerShell / sh 的 -c 与 cmd /c 仍照常审查；只认下列解释器自己的取码开关。
/** @type {[RegExp, string[]][]} */
const SCRIPT_CODE_FLAGS = [
  [/^(?:py|python(?:\d+(?:\.\d+)*)?)$/i, ["-c"]],
  [/^(?:node|nodejs)$/i, ["-e", "--eval", "-p", "--print"]],
  [/^perl$/i, ["-e", "-E"]],
  [/^ruby$/i, ["-e"]],
  [/^php$/i, ["-r"]]
];
// 先用 call.name 粗筛一遍，免得为普通命令再走 shellWord
const INTERPRETER_NAME = /^(?:py|python[\d.]*|node|nodejs|perl|ruby|php)(?:\.exe)?$/i;
function blankInterpreterCode(scanned, calls, chars) {
  for (const call of calls) {
    if (call.scan || !INTERPRETER_NAME.test(call.name || "")) continue;
    const scan = invocationWordScan(scanned, call),
      name = shellWord(scan, call.nameStart, call.nameEnd)
        .split(/[\\/]/)
        .pop()
        .replace(/\.exe$/i, ""),
      flags = SCRIPT_CODE_FLAGS.find(([pattern]) => pattern.test(name))?.[1];
    if (!flags) continue;
    for (let i = 0; i < call.args.length; i++) {
      const raw = scan.text.slice(call.args[i].start, call.args[i].end),
        value = shellWord(scan, call.args[i].start, call.args[i].end),
        glued = flags.find(flag => raw.startsWith(flag) && /^[="']/.test(raw.slice(flag.length)));
      if (!flags.includes(value) && !glued) continue;
      const code = glued ? call.args[i] : call.args[i + 1];
      if (code) for (let j = code.start; j < code.end; j++) chars[j] = " ";
      break;
    }
  }
}
// 同一份扫描同时给出写标记与路径文本；-o 的实际参数只拆一次，不因写动词表或参数引号而漏过。
/** @param {ReturnType<typeof shellText>} scanned */
function scanWrites(scanned, strictWin = false, depth = 0) {
  const innerPaths = [];
  // 枚举是线性的，不做原文预筛：引号拼接与转义能把 g'c'c、-''o 藏出字面匹配
  const calls = commandInvocations(scanned);
  for (const call of calls) {
    // 名字与参数一律按词规则解码：引号片段（g'c'c）与转义（-\o）
    // 都会改变原文写法，预筛与参数判定只认解码后的真实词
    const scan = invocationWordScan(scanned, call),
      name = shellWord(scan, call.nameStart, call.nameEnd)
        .split(/[\\/]/)
        .pop()
        .replace(/\.exe$/i, "");
    if (!ATTACHED_OUTPUT_TOOL.test(name)) continue;
    // 内层视图补扫出来的调用记了 scan，它们的偏移属于内层文本，
    // 不能在外层 chars 上插标记；紧贴选项后的路径值直接取出来查
    for (let i = 0; i < call.args.length; i++) {
      const arg = call.args[i],
        value = shellWord(scan, arg.start, arg.end);
      if (value === "--") break;
      // 已识别的输出目标统一按完整值校验：整段引号、引号拼接与转义
      // 都可能在原文里改变路径的写法，位置标记靠不住
      // -o 的落点三种写法都算：紧贴（-oFILE）、分开（-o FILE）、curl 连在簇里（-so FILE、-sLoFILE）
      const attached = /^-[oO].+/i.test(value) ? value.slice(2) : outputShortOption(name, value);
      if (attached) innerPaths.push(attached);
      else if (attached === "" || /^-[oO]$/i.test(value)) {
        // 分离式：下一个参数就是输出目标
        const next = call.args[i + 1];
        if (next) {
          innerPaths.push(shellWord(scan, next.start, next.end));
          i++;
        }
      }
    }
  }
  // 构建与包管理器的输出目录参数：认得出的程序 + 表里那一个参数，同时算「这条在写」。
  // 但同一条指令里别的参数多是读的来源——`pip install --target ./vendor /opt/packages/a.whl` 里那个已打好的 whl、
  // `cmake -B build .` 里那个源码目录——一笔算进来就把来源也锁进了工作目录。所以只让输出参数的值受约束，
  // 其余参数位置照 READ_SOURCES 一并豁免；紧贴写法的短选项（cmake -Bbuild、pip -t/path）在参数名与值之间补一个空格，
  // 好让下面的路径识别看见那段值
  let toolWrite = false;
  const toolReads = [];
  for (const call of calls) {
    const scan = invocationWordScan(scanned, call),
      name = shellWord(scan, call.nameStart, call.nameEnd)
        .split(/[\\/]/)
        .pop()
        .replace(/\.exe$/i, ""),
      // arg.value 是原文：引号片段与转义未拼，一律解码出真实参数值再判定
      args = call.args.map(arg => ({ ...arg, value: shellWord(scan, arg.start, arg.end) })),
      params = outputArgsOf({ name: name.toLowerCase(), args });
    if (strictWin) {
      const targets = boundaryFileTargets(
        name.toLowerCase(),
        args.map(arg => arg.value),
        scan.shell === "powershell"
      );
      innerPaths.push(...targets.filter(driveRelative));
    }
    if (!params?.length) continue;
    const target = new Set();
    for (let i = 0; i < args.length; i++) {
      const arg = args[i],
        value = arg.value,
        exact = params.find(param => value === param),
        assigned = params.find(param => value.startsWith(`${param}=`)),
        glued = !exact && !assigned && params.find(param => /^-[^-]/.test(param) && value.startsWith(param) && value.length > param.length);
      if (!exact && !assigned && !glued) continue;
      toolWrite = true;
      target.add(arg);
      if (exact) {
        const next = args[i + 1];
        if (next) {
          target.add(next);
          // 分离式输出路径：下一个参数就是目标值，按解码值校验
          innerPaths.push(next.value);
          i++;
        }
      } else if (glued || assigned) {
        // assigned（--param=path）与 glued 一样按解码值切出路径校验
        innerPaths.push(value.slice((glued ?? assigned).length + (assigned ? 1 : 0)));
      }
    }
    // 内层调用的参数偏移同样只在内层成立，工具读来源的留白只做在外层坐标上
    for (const arg of args) if (!target.has(arg) && !call.scan) toolReads.push(arg);
  }
  let redirect = false;
  for (const match of scanned.syntax.matchAll(/(?<!<)>{1,2}(?=\s*[^&\x01])/g))
    if (scanned.unquoted[match.index] === ">") {
      redirect = true;
      break;
    }
  if (!redirect) redirect = cmdQuotedRedirect(scanned, calls);
  if (strictWin && redirect) innerPaths.push(...redirectDriveRelative(scanned));
  let writing = DIRECT_FILE_MUTATION.test(scanned.syntax) || redirect || toolWrite || innerPaths.length > 0;
  // 被别的壳执行的脚本串按内层 Shell 再扫一层；其中认出的写与重定向并回这一层
  let nested = "";
  if (depth < 4)
    for (const { script, shell } of innerShellScripts(scanned, calls)) {
      const innerScan = shellText(script, shell),
        inner = scanWrites(innerScan, strictWin, depth + 1);
      if (!inner.writing) continue;
      writing = true;
      nested += `\n${inner.text}`;
      innerPaths.push(...(inner.paths || []));
    }
  if (!writing) return { writing, text: "" };
  const chars = stripReadSources(scanned).split("");
  blankLiteralHereString(scanned, chars);
  blankInterpreterCode(scanned, calls, chars);
  for (const arg of toolReads) for (let i = arg.start; i < arg.end; i++) chars[i] = " ";
  // 内层紧贴式输出路径不占外层坐标：作为完整路径值返回，由调用方逐条做目录
  // 边界校验——拼回文本会被按空白截断，带空格的路径会只验到前半段
  return { writing, text: chars.join("") + nested, paths: innerPaths };
}
/**
 * 会改动东西的指令，它碰的路径必须都在工作目录之内。判定从严：一条指令里只要出现写、删、搬或重定向，
 * 整条都按「写」处理，它顺带读的那些路径也一并受约束——静态看不出哪个参数是源、哪个是目标，
 * 识别出的只读来源等已由 scanWrites 从该路径视图排除。这里给严档用；宽档与审档另检查高风险目标。通过返回 null。
 * @param {string} writeText @param {string} workdir @param {boolean} win @param {string} prefix
 * @param {ReturnType<typeof shellText>} scanned
 */
function screenWritePaths(writeText, workdir, win, prefix, scanned) {
  // 用户目录与系统目录：只是读的来源可以（把 ~/x.txt 拷进来），写进去不行
  if (HOME_SYSTEM_PATH.test(writeText)) return `${prefix}：不往用户目录或系统目录里写，改动一律落在工作目录之内`;
  // .. 上溯：起点在工作目录，往上一级就出去了；深处的 cd .. 静态看不出来，一律不许，改用相对工作目录的路径。
  // 前导边界含 >：重定向目标紧贴在 > 后（>..\out）也得认，隔空格本来就在空白一类里
  if (/(^|[\s"'=>(\\/:])\.\.([\\/]|$|["'\s;|&)])/.test(writeText)) return `${prefix}：改动的路径不用 .. 上溯，一律相对工作目录写`;
  // 判据按指令要跑的那个系统的规矩来（win），不按跑这份代码的宿主机：在 macOS 上验一条 Windows 指令
  // （单测、sandbox-replay --platform）时宿主的 path 不认盘符，会把工作目录之内判成越界，反过来也一样
  const P = win ? path.win32 : path.posix,
    trim = value => P.normalize(value).replace(/(?<=.)[\\/]+$/, ""),
    root = win ? trim(workdir).toLowerCase() : trim(workdir);
  for (const raw of absolutePathsIn(writeText, win, scanned)) {
    if (win && driveRelative(raw)) return `${prefix}：不用盘符相对路径（${raw}），写完整路径`;
    const candidate = win ? trim(raw).toLowerCase() : trim(raw),
      relative = P.relative(root, candidate);
    if (relative === ".." || relative.startsWith(`..${P.sep}`) || P.isAbsolute(relative))
      return `${prefix}：改动的路径越出了工作目录（${raw}）；只能改 ${workdir} 之内的东西。只是查看的话，去掉这条指令里的写、删、搬与重定向即可`;
  }
  return null;
}
// 内层视图解出的输出路径是完整的路径值：直接对值做同一套边界检查，
// 不走按空白切词的 absolutePathsIn——带空格的路径才不会被截成前半段
function driveRelative(value) {
  return /^[a-z]:(?![\\/])/i.test(value);
}
// 盘符相对的重定向不只在顶层语句：括号、子表达式、脚本块与 cmd 的引号执行体里也会长出重定向，
// boundaryStatements 只收顶层语句的 redirects，这里按扫描视图里引号外的 > 位置直接取后随词。
function redirectDriveRelative(scanned) {
  const { syntax, unquoted, quotes } = scanned,
    paths = [];
  for (let i = 0; i < syntax.length; i++) {
    if (syntax[i] !== ">" || unquoted[i] !== ">" || syntax[i - 1] === "<" || syntax[i - 1] === ">") continue;
    let p = i + 1;
    if (syntax[p] === ">" || syntax[p] === "|") p++;
    if (syntax[p] === "&") continue;
    while (p < syntax.length && /[^\S\r\n]/.test(syntax[p])) p++;
    let q = p;
    while (q < syntax.length && !/[\s;&|()<>{}]/.test(syntax[q])) {
      if (quotes.has(q)) q = Math.min(quotes.get(q), syntax.length - 1) + 1;
      else if (syntax[q] === '"' || syntax[q] === "'") break;
      else q++;
    }
    if (q > p) {
      const value = shellWord(scanned, p, q);
      if (driveRelative(value)) paths.push(value);
    }
  }
  return paths;
}

function innerPathWhy(paths, workdir, win, prefix) {
  // 与 screenWritePaths 同一套规矩：按指令要跑的那个系统的 path 实现，不按宿主
  const P = win ? path.win32 : path.posix,
    trim = value => P.normalize(value).replace(/(?<=.)[\\/]+$/, ""),
    root = win ? trim(workdir).toLowerCase() : trim(workdir);
  for (const raw of paths || []) {
    if (HOME_SYSTEM_PATH.test(raw)) return `${prefix}：不往用户目录或系统目录里写，改动一律落在工作目录之内`;
    if (/(^|[\\/:])\.\.([\\/]|$)/.test(raw)) return `${prefix}：改动的路径不用 .. 上溯，一律相对工作目录写`;
    if (win && driveRelative(raw)) return `${prefix}：不用盘符相对路径（${raw}），写完整路径`;
    if (P.isAbsolute(raw) || (win && /^[a-z]:[\\/]/i.test(raw))) {
      const candidate = win ? trim(raw).toLowerCase() : trim(raw),
        relative = P.relative(root, candidate);
      if (relative === ".." || relative.startsWith(`..${P.sep}`) || P.isAbsolute(relative))
        return `${prefix}：改动的路径越出了工作目录（${raw}）；只能改 ${workdir} 之内的东西。只是查看的话，去掉这条指令里的写、删、搬与重定向即可`;
    }
  }
  return null;
}
// git 的全局选项里会吃掉一个参数的几个：-C <dir>（也可连写成 -C<dir>）、--git-dir / --work-tree（= 或空格）；
// 别的开关（--no-pager、--bare…）不带参数
const GIT_GLOBAL_ARG = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--exec-path",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--attr-source"
]);
// 这些全局开关能把一条命令塞进 git 来跑（alias、pager、外部 diff），带着就不算「查看」
const GIT_RUNS_COMMANDS = new Set(["-c", "--exec-path", "--config-env", "--namespace", "--super-prefix"]);
// 仓库指到工作目录之外时还放行的子命令：只列敢放行的。写子命令不能穷举——列不全就等于放行一条
// （add、commit、rm、tag 都曾漏在名单外，挪到「只认查看」才收得住）
const GIT_READ_SUB = new Set([
  "log",
  "status",
  "diff",
  "show",
  "blame",
  "rev-parse",
  "rev-list",
  "ls-files",
  "ls-tree",
  "cat-file",
  "describe",
  "shortlog",
  "grep",
  "whatchanged",
  "name-rev",
  "for-each-ref",
  "show-ref",
  "diff-tree",
  "diff-files",
  "diff-index",
  "count-objects",
  "version",
  "help",
  "var",
  "cherry",
  "check-ignore",
  "check-attr",
  "range-diff",
  "verify-commit",
  "verify-tag"
]);
// 有的子命令要看参数才分得清读与写：branch 不带参数是列出、branch -d 是删；只认白名单里的开关
const GIT_READ_ARGS = {
  branch: [
    "-a",
    "--all",
    "-r",
    "--remotes",
    "-v",
    "-vv",
    "--verbose",
    "-l",
    "--list",
    "--show-current",
    "--contains",
    "--merged",
    "--no-merged",
    "--points-at",
    "--format",
    "--sort",
    "--column",
    "--no-column",
    "-i",
    "--ignore-case",
    "--abbrev"
  ],
  tag: [
    "-l",
    "--list",
    "-n",
    "-v",
    "--contains",
    "--merged",
    "--no-merged",
    "--points-at",
    "--format",
    "--sort",
    "--column",
    "--no-column",
    "-i",
    "--ignore-case"
  ],
  remote: ["-v", "--verbose", "show", "get-url"],
  stash: ["list", "show"],
  worktree: ["list"],
  submodule: ["status", "summary"],
  notes: ["list", "show"],
  reflog: ["show", "--all", "-n", "--pretty", "--format", "--date"]
};
// 这些开关后面跟一个取值（--contains main；--sort=-committerdate 用 = 就自成一体）
const GIT_READ_VALUE = new Set(["--contains", "--merged", "--no-merged", "--points-at", "--format", "--sort", "--date", "-n", "get-url"]);
/** 把一条指令切成段（未加引号的 ; | & 换行 括号处断开），每段再切成词（认单双引号） @param {string} text @returns {string[][]} */
function commandSegments(text) {
  const segments = [];
  let tokens = [],
    word = "",
    quote = "";
  const endWord = () => {
      if (word) tokens.push(word);
      word = "";
    },
    endSegment = () => {
      endWord();
      if (tokens.length) segments.push(tokens);
      tokens = [];
    };
  for (const ch of String(text)) {
    if (quote) {
      if (ch === quote) quote = "";
      else word += ch;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ";" || ch === "|" || ch === "&" || ch === "\n" || ch === "\r" || ch === "(" || ch === ")") endSegment();
    else if (/\s/.test(ch)) endWord();
    else word += ch;
  }
  endSegment();
  return segments;
}
/**
 * 一段词是不是 git 调用；是就把全局选项与子命令拆开。
 * 只认头一个词是 git 的那种——包在引号里交给别的程序（pwsh -c "git …"）算脚本，本就不在静态筛查之内
 * @param {string[]} tokens @returns {{dirs: string[], gitDir: string | null, workTree: string | null, opts: string[], sub: string, args: string[]} | null}
 */
function gitInvocation(tokens) {
  if (!/^git(?:\.exe|\.cmd)?$/i.test(tokens[0] || "")) return null;
  const invocation = { dirs: [], gitDir: null, workTree: null, opts: [], sub: "", args: [] };
  let i = 1;
  for (; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "--") {
      i++;
      break;
    }
    if (!token.startsWith("-")) break;
    // -C<dir> / -c<k=v> 可以连写，--git-dir=<dir> 用等号
    const glued = /^-([Cc])(.+)$/.exec(token),
      eq = token.startsWith("--") ? token.indexOf("=") : -1,
      name = eq > 0 ? token.slice(0, eq) : token;
    if (glued && glued[1] === "C") {
      invocation.dirs.push(glued[2]);
      continue;
    }
    if (glued && glued[1] === "c") {
      invocation.opts.push("-c");
      continue;
    }
    let value = eq > 0 ? token.slice(eq + 1) : null;
    if (value === null && GIT_GLOBAL_ARG.has(name)) value = tokens[++i] ?? "";
    if (name === "-C") invocation.dirs.push(value ?? "");
    else if (name === "--git-dir") invocation.gitDir = value ?? "";
    else if (name === "--work-tree") invocation.workTree = value ?? "";
    else invocation.opts.push(name);
  }
  invocation.sub = tokens[i] ?? "";
  invocation.args = tokens.slice(i + 1);
  return invocation;
}
/** 子命令是不是只看不改（仓库指到目录外时才问） @param {string} sub @param {string[]} args */
function gitReadOnly(sub, args) {
  const name = sub.toLowerCase();
  // 没有子命令：只打印用法
  if (!name) return true;
  if (GIT_READ_SUB.has(name)) return true;
  // config：`git config 键` 是读、`git config 键 值` 是写；--unset / --add 这些一律算写；
  // 写明了 --get 一类的，后面多出的是值的模式或 URL（--get-urlmatch http https://x），仍是读
  if (name === "config")
    return (
      !args.some(arg => /^(?:--(?:unset|unset-all|add|replace-all|rename-section|remove-section|edit|append)|-e)$/.test(arg)) &&
      (args.some(arg => /^(?:--get(?:-all|-regexp|-urlmatch|-color|-colorbool)?|--list|-l)$/.test(arg)) ||
        args.filter(arg => !arg.startsWith("-")).length <= 1)
    );
  const allowed = GIT_READ_ARGS[name];
  if (!allowed) return false;
  // `git stash` 不带参数是存起来，不是列出
  if (!args.length && name === "stash") return false;
  // branch / tag 带了 -l / --list，位置参数是筛名字的模式（git tag --list "v1.3*"），不是要建的名
  const listing = (name === "branch" || name === "tag") && args.some(arg => arg === "-l" || arg === "--list");
  let takesValue = false;
  for (const arg of args) {
    if (takesValue || (listing && !arg.startsWith("-"))) {
      takesValue = false;
      continue;
    }
    const flag = arg.startsWith("--") && arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : "";
    if (flag && GIT_READ_VALUE.has(flag) && allowed.includes(flag)) continue;
    if (!allowed.includes(arg)) return false;
    if (GIT_READ_VALUE.has(arg)) takesValue = true;
  }
  return true;
}
/** 参数里有 shell 展开（$HOME、%USERPROFILE%、~/x）时静态看不出落到哪，一律按出去了算。
 * ~ 只在开头才展开：短文件名 C:\PROGRA~1 里的不算 */
function dynamicPath(value) {
  return /[$`]|^~|%[^%\\/]+%/.test(value);
}
// 换目录的几种写法：`cd ..; git checkout -- f` 里那个 `..` 不是「改动路径」，写路径规则不会拿它去判
const CD_COMMAND = /^(?:cd|chdir|sl|set-location|pushd|push-location)$/i;
/**
 * git 动的仓库落没落在工作目录之外：是则返回拒绝语，否则 null。
 * 按段依次走，cd 换过的目录接着算（`git commit; cd 别处` 里 git 在 cd 之前，不受它牵连）；
 * 每个 git 调用从当时的目录出发，再叠 -C（按出现次序生效，-C sub -C .. 又绕回来）与 --git-dir / --work-tree（取最后一个）。
 * 落到外面时只放行查看类子命令。子命令自己的 pathspec 不在这里管：git 自身拒绝工作树外的路径
 * （`git checkout -- ../x` 报 is outside repository）
 * @param {string} text @param {string} workdir @param {boolean} win @returns {string | null}
 */
function gitEscapeWhy(text, workdir, win) {
  // 按 win 选 path 的那一套：测试会在 macOS 上跑 Windows 路径，不能拿 POSIX 的 resolve 去解析盘符
  const api = win ? path.win32 : path,
    root = win ? api.normalize(workdir).toLowerCase() : api.normalize(workdir).replace(/(?<=.)[\\/]+$/, ""),
    inside = target => {
      const relative = api.relative(root, target);
      return !relative || (relative !== ".." && !relative.startsWith(`..${api.sep}`) && !api.isAbsolute(relative));
    };
  /** 当前目录；cd 到静态看不出的地方（不带参数回家目录、带 shell 展开）后记那个写法，按出去了算 */
  let here = workdir,
    unknown = "";
  for (const tokens of commandSegments(text)) {
    if (CD_COMMAND.test(tokens[0] || "")) {
      // Set-Location -Path x：跳过开关取头一个目录参数
      const target = tokens.slice(1).find(token => !token.startsWith("-"));
      if (!target || dynamicPath(target)) unknown = target || tokens[0];
      else if (!unknown) here = api.resolve(here, target);
      continue;
    }
    const invocation = gitInvocation(tokens);
    if (!invocation) continue;
    let cwd = here,
      outside = unknown || null;
    for (const dir of outside ? [] : invocation.dirs) {
      if (dynamicPath(dir)) {
        outside = dir;
        break;
      }
      cwd = api.resolve(cwd, dir);
    }
    for (const target of outside ? [] : [cwd, invocation.gitDir, invocation.workTree]) {
      if (target === null) continue;
      // cwd 是已解析好的目录（工作目录里本就可能有 $），只对指令里原样写的 --git-dir / --work-tree 查 shell 展开
      if ((target !== cwd && dynamicPath(target)) || !inside(api.resolve(cwd, target))) {
        outside = target;
        break;
      }
    }
    if (!outside) continue;
    if (!invocation.opts.some(opt => GIT_RUNS_COMMANDS.has(opt)) && gitReadOnly(invocation.sub, invocation.args)) continue;
    return `沙箱拒绝：git 动的仓库在工作目录之外（${outside}，经 cd 或 -C / --git-dir / --work-tree）；只有 log、status、diff、show 这类查看子命令能跨出去，要改动那一处请把工作目录设在那一处`;
  }
  return null;
}
// ── 可选的目录外改动审查 ──
// 严档有意把整条指令当作写入来筛；这里相反，只取当前调用确知会改动的操作数。
// 复用扫描器的引号、注释、here 文档和转义视图；只走外层简单语句，不展开脚本或表达式。
/** @param {ReturnType<typeof shellText>} scanned */
function* boundaryStatements(scanned) {
  const { syntax, quotes, shell } = scanned;
  const posix = shell === "posix";
  let start = 0,
    depth = 0,
    before = "",
    redirects = [];
  for (let i = 0; i <= syntax.length; ) {
    if (quotes.has(i)) {
      i = quotes.get(i) + 1;
      continue;
    }
    const ch = syntax[i];
    if (ch === "(" || ch === "{") depth++;
    if ((ch === ")" || ch === "}") && depth > 0) depth--;
    if (i < syntax.length && depth) {
      i++;
      continue;
    }
    const opAt = ch === "&" && posix && syntax[i + 1] === ">" ? i + 1 : i;
    if (syntax[opAt] === "<" || syntax[opAt] === ">") {
      const next = redirEnd(scanned, opAt, syntax.length);
      const both = posix && syntax[opAt] === "<" && syntax[opAt + 1] === ">";
      let target = opAt + 1;
      if (both || syntax[target] === ">" || (posix && syntax[target] === "|")) target++;
      // > / >> / >|，以及 POSIX 的 &> / <>；>&1 只复制描述符，< 只读。
      if ((syntax[opAt] === ">" || both) && syntax[target] !== "&") {
        while (target < next && /[^\S\r\n]/.test(syntax[target])) target++;
        if (target < next) redirects.push(shellWord(scanned, target, next));
      }
      i = next;
      continue;
    }
    if (ch !== undefined && !";|&\n".includes(ch)) {
      i++;
      continue;
    }
    const after = (ch === "|" || ch === "&") && syntax[i + 1] === ch ? ch + ch : (ch ?? "");
    if (after === "\n" && /^(?:\||\|\||&&)$/.test(before) && !syntax.slice(start, i).trim()) {
      start = ++i;
      continue;
    }
    if (start < i) yield { start, end: i, before, after, redirects };
    i += after.length || 1;
    start = i;
    before = after;
    redirects = [];
  }
}

// 只给这些简单程序取位置操作数。带值选项必须吃掉其值，例如 touch -r 的参考文件不是改动目标。
function boundaryOperands(args, takesValue = null) {
  const words = [];
  let options = true;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (options && arg === "--") options = false;
    else if (!options || !arg.startsWith("-") || arg === "-") words.push(arg);
    else if (takesValue instanceof Set ? takesValue.has(arg) : takesValue?.test(arg)) i++;
  }
  return words;
}

// 查带值选项，保留 -- 后的文件名，分离、等号和短选项紧贴三种写法共用。
function boundaryOption(args, short, long) {
  for (let i = 0; i < args.length && args[i] !== "--"; i++) {
    const arg = args[i];
    if (arg === short || arg === long) return args[i + 1];
    if (arg.startsWith(`${long}=`)) return arg.slice(long.length + 1);
    if (short && arg.startsWith(short)) return arg.slice(short.length);
  }
}

const PS_BOUNDARY_WRITER = new RegExp(
  `^(?:${ITEM_WRITERS}|(?:set|add|clear)-content|sc|ac|clc|out-file|tee(?:-object)?|mkdir|md|cp|mv|copy|move|ren|set-acl|export-csv|epcsv|export-clixml|start-transcript|compress-archive|expand-archive)$`,
  "i"
);
const PS_BOUNDARY_COPY = /^(?:copy(?:-item(?:property)?)?|cpi|cp|compress-archive|expand-archive)$/i;
const PS_BOUNDARY_MOVE = /^(?:move(?:-item(?:property)?)?|mi|mv|mp)$/i;
// PowerShell 的 -Path 与 -Destination 可以换序，-Value / -NewName 等则不是写入路径。
function boundaryPsOperands(args) {
  const positional = [],
    paths = [],
    destinations = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("-")) {
      positional.push(arg);
      continue;
    }
    const colon = arg.indexOf(":"),
      name = (colon < 0 ? arg.slice(1) : arg.slice(1, colon)).toLowerCase();
    if (name === "whatif" && !/^\$?false$/i.test(arg.slice(colon + 1))) return null;
    const target = /^(?:path|literalpath|pspath|lp|filepath)$/.test(name)
      ? paths
      : /^(?:destination|destinationpath)$/.test(name)
        ? destinations
        : null;
    if (
      target ||
      /^(?:value|newname|name|itemtype|type|target|encoding|filter|include|exclude|credential|stream|width|variable|inputobject|delimiter|compressionlevel|erroraction|warningaction|informationaction|outvariable|errorvariable|outbuffer|pipelinevariable)$/.test(
        name
      )
    ) {
      const value = colon < 0 ? args[++i] : arg.slice(colon + 1);
      if (target && value) target.push(value);
    }
  }
  return { positional, paths, destinations };
}

function boundaryFileTargets(name, args, ps) {
  if (ps && (DELETE_PROGRAM.test(name) || PS_BOUNDARY_WRITER.test(name))) {
    const operands = boundaryPsOperands(args);
    if (!operands) return [];
    const { positional, paths, destinations } = operands;
    if (PS_BOUNDARY_COPY.test(name) || PS_BOUNDARY_MOVE.test(name)) {
      const source = paths.length ? paths : positional.slice(0, 1);
      const dest = destinations.length ? destinations : positional.slice(paths.length ? 0 : 1, paths.length ? 1 : 2);
      return PS_BOUNDARY_MOVE.test(name) ? [...source, ...dest] : dest;
    }
    return paths.length ? paths : DELETE_PROGRAM.test(name) ? positional : positional.slice(0, 1);
  }
  if (DELETE_PROGRAM.test(name) || /^(?:mkdir|tee)$/.test(name)) return boundaryOperands(args);
  if (name === "touch") return boundaryOperands(args, /^(?:-r|-t|-d|--reference|--date)$/);
  if (/^(?:chmod|chown|chgrp|chflags)$/.test(name)) {
    const words = boundaryOperands(args, /^--reference$/);
    return boundaryOption(args, "", "--reference") ? words : words.slice(1);
  }
  if (/^(?:cp|mv|ln|copy|move|xcopy|robocopy)$/.test(name)) {
    const deleting = /^(?:mv|move)$/.test(name) || (name === "robocopy" && args.some(arg => /^\/mov[e]?$/i.test(arg)));
    const words = boundaryOperands(
      /^(?:xcopy|robocopy)$/.test(name) ? args.filter(arg => !/^\/[a-z]+(?::.*)?$/i.test(arg)) : args,
      /^(?:-t|--target-directory|-S|--suffix)$/
    );
    const dir = boundaryOption(args, "-t", "--target-directory");
    if (dir) return deleting ? [...words, dir] : [dir];
    if (words.length < 2) return name === "ln" && words.length === 1 ? ["."] : [];
    return deleting ? words : [name === "robocopy" ? words[1] : words.at(-1)];
  }
  // 复用已登记的包管理器落点，只认会写的子命令；带 --prefix 的 list / run 不据此猜写入。
  if (/^(?:npm|pnpm|yarn|pip)$/.test(name) || PYTHON_TOOL.test(name)) {
    const params = outputArgsOf({ name, args: args.map(value => ({ value })) });
    if (params) {
      const [verb] = boundaryOperands(args, new Set([...params, "-m"]));
      if (/^(?:install|i|ci|add|update|upgrade|uninstall|remove|prune|rebuild|link|dedupe)$/.test(verb))
        return params.map(flag => boundaryOption(args, flag.startsWith("--") ? "" : flag, flag));
    }
  }
  return [];
}

/** @param {string} command @param {{ workdir?: string, platform?: NodeJS.Platform }} options */
function outsideWorkWriteWhy(command, { workdir, platform = process.platform } = {}) {
  const win = platform === "win32",
    P = win ? path.win32 : path.posix;
  if (!workdir || !P.isAbsolute(workdir) || (win && !/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(workdir))) return null;
  const root = P.normalize(win ? withoutExtendedPrefix(workdir) : workdir),
    scanned = shellText(String(command || ""), win ? "powershell" : "posix");
  // 这里不把未知路径当作越界；即使前一次 cd 看不准，完整的绝对路径仍能单独判定。
  const resolve = (cwd, raw) => {
    if (!raw || raw === "-" || dynamicPath(raw)) return null;
    const value = win ? withoutExtendedPrefix(raw) : raw;
    if (win && /^(?:[a-z]:(?![\\/])|[^\\/:]+(?<!^[a-z]):)/i.test(value)) return null;
    return cwd ? P.resolve(cwd, value) : P.isAbsolute(value) && (!win || /^[a-z]:|^[\\/]{2}/i.test(value)) ? P.normalize(value) : null;
  };
  const why = (target, name) => (target && !insideUnder(P, root, target) ? `可能改动工作目录之外的路径（${name}：${target}）` : null);
  const saved = [];
  let cwd = root;
  for (const { start, end, before, after, redirects } of boundaryStatements(scanned)) {
    for (const raw of redirects) {
      if (win ? /^(?:nul|con)(?:\.[^\\/]*)?$/i.test(raw) : raw === "/dev/null") continue;
      const outside = why(resolve(cwd, raw), "重定向");
      if (outside) return outside;
    }
    const at = resolveNameStart(scanned, start, end, false),
      [program, ...args] = argumentsAt(scanned, at, end, scanned.shell).map(word => shellWord(scanned, word.start, word.end));
    if (!program) continue;
    const name = program
      .split(win ? /[\\/]/ : "/")
      .pop()
      .replace(/\.(?:exe|cmd)$/i, "")
      .toLowerCase();
    if (CD_COMMAND.test(name) || /^(?:popd|pop-location)$/.test(name)) {
      // 管道、后台任务不会可靠地改变外层目录；|| 右侧也不能用左侧成功后的目录。
      if (before === "|" || before === "||" || /^(?:\||\|\||&)$/.test(after)) continue;
      if (/^(?:pushd|push-location)$/.test(name)) saved.push(cwd);
      if (/^(?:popd|pop-location)$/.test(name)) {
        if (saved.length) cwd = saved.pop();
      } else if (win) {
        const location = boundaryPsOperands(args);
        if (location) cwd = resolve(cwd, location.paths[0] ?? location.positional[0]);
      } else cwd = resolve(cwd, boundaryOperands(args)[0]);
      continue;
    }
    if (name === "git") {
      const git = gitInvocation([name, ...args]);
      const sub = git.sub.toLowerCase();
      if (gitReadOnly(sub, git.args)) continue;
      let repoCwd = cwd;
      for (const dir of git.dirs) if (dir) repoCwd = resolve(repoCwd, dir);
      const operands = boundaryOperands(
        git.args,
        /^(?:-b|--branch|-o|--origin|--depth|--filter|--reference(?:-if-able)?|--template|--separate-git-dir|-c|--config|-j|--jobs|--upload-pack|--track)$/
      );
      if (sub === "clone" || sub === "init") {
        const dest = operands[sub === "clone" ? 1 : 0];
        const outside = why(dest ? resolve(repoCwd, dest) : repoCwd, name);
        if (outside) return outside;
      } else {
        const outside =
          why(repoCwd, name) ||
          why(resolve(repoCwd, git.gitDir), name) ||
          why(resolve(repoCwd, git.workTree), name) ||
          (sub === "worktree" && operands[0] === "add" ? why(resolve(repoCwd, operands[1]), name) : null);
        if (outside) return outside;
      }
      continue;
    }
    for (const raw of boundaryFileTargets(name, args, win)) {
      const outside = why(resolve(cwd, raw), name);
      if (outside) return outside;
    }
  }
  return null;
}

// ── 往外发 ──
// 「审而后行」里问档与径行都不用它：问档本就每条都问，径行不问。这一档不请示，于是把「本地的东西送出去」
// 也交审查判。只认写得明白的几种形状：HTTP 上传、推远端、gh 的写、远程复制、发布包、写网络共享。
// 脚本里现拼的地址与编码过的内容追不到——静态筛查到此为止，文档里写明。
const HTTP_SEND_TOOLS = /^(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)$/i;
// gh 的写子命令：只列会改到 GitHub 上的；view / list / download / clone 这类查看与取回不算
const GH_WRITE = {
  pr: ["create", "comment", "review", "edit", "merge", "close", "reopen", "ready", "lock", "unlock", "revert"],
  issue: ["create", "comment", "edit", "close", "reopen", "lock", "unlock", "transfer"],
  release: ["create", "edit", "upload", "delete"],
  repo: ["create", "fork", "edit", "delete", "rename", "archive", "unarchive", "sync", "set-default"],
  gist: ["create", "edit", "delete"],
  secret: ["set", "delete"],
  variable: ["set", "delete"],
  workflow: ["run", "enable", "disable"],
  run: ["cancel", "rerun", "delete"],
  label: ["create", "edit", "delete", "clone"],
  cache: ["delete"],
  ruleset: ["create", "edit", "delete"],
  project: [
    "create",
    "edit",
    "delete",
    "close",
    "copy",
    "field-create",
    "field-delete",
    "item-create",
    "item-add",
    "item-edit",
    "item-delete",
    "item-archive",
    "link",
    "unlink"
  ],
  "ssh-key": ["add", "delete"],
  "gpg-key": ["add", "delete"],
  codespace: ["create", "delete", "stop", "rebuild", "edit", "cp"]
};
const GH_WRITE_SET = new Map(Object.entries(GH_WRITE).map(([noun, verbs]) => [noun, new Set(verbs)]));
// ssh 这些选项各吃一个参数，找主机时跳过它们
const SSH_VALUE = new Set([
  "-b",
  "-c",
  "-D",
  "-E",
  "-e",
  "-F",
  "-I",
  "-i",
  "-J",
  "-L",
  "-l",
  "-m",
  "-O",
  "-o",
  "-p",
  "-Q",
  "-R",
  "-S",
  "-W",
  "-w"
]);
// \\主机\共享（Windows）或 //主机/共享（POSIX）：要有「主机 + 共享」两节，且从头一个边界起。
// Windows 上只认反斜杠——正斜杠的 //example.com/a 是网址，不是共享；\\?\ 与 \\.\ 是长路径与设备前缀，也不是共享。
// POSIX 上带点的主机多半也是网址，不认
const UNC_WIN = /(?:^|[\s"'=;|&(),])\\\\(?![?.]\\)[^\\/\s"'`;|&()]+\\[^\\/\s"'`;|&()]+/;
const UNC_POSIX = /(?:^|[\s"'=;|&(),])\/\/([^\\/\s"'`;|&()]+)\/[^\\/\s"'`;|&()]+/;
const isWriteMethod = method => !/^(?:GET|HEAD)$/i.test(String(method ?? "").replace(/^["']|["']$/g, ""));
// 选项与它吃的那个参数：找命令词时一并跳过（npm --prefix x publish、docker --context y push）
const VALUE_OPTS = new Set([
  "--prefix",
  "--workspace",
  "-w",
  "--cwd",
  "--filter",
  "--dir",
  "-C",
  "--registry",
  "--userconfig",
  "--globalconfig",
  "--cache",
  "--tag",
  "--otp",
  "--access",
  "--context",
  "-c",
  "--host",
  "--hostname",
  "-H",
  "--config",
  // gh 的名词之后、动词之前也会夹全局选项（gh pr --repo o/r comment 5），--method 同理会吃掉它的值；-R 是 --repo 的短写法
  "--repo",
  "-R",
  "--method",
  "--dotnet-cli-home"
]);
/** 参数里除选项与选项值之外的词（`--` 之后全算词） @param {string[]} args */
function commandWords(args) {
  const words = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      words.push(...args.slice(i + 1).filter(value => !value.startsWith("-")));
      break;
    }
    if (!arg.startsWith("-")) {
      words.push(arg);
      continue;
    }
    const name = arg.split("=")[0];
    if (!arg.includes("=") && VALUE_OPTS.has(name)) i++;
  }
  return words;
}
/** 判成写的文本里有没有网络共享 @param {string} text @param {boolean} win */
function uncShare(text, win) {
  // \\?\UNC\server\share 是长路径写法里的 UNC，仍是共享；\\?\C:\… 是本地长路径，不算
  if (win) return /\\\\\?\\UNC\\[^\\/\s"'`;|&()]+\\[^\\/\s"'`;|&()]+/i.test(text) || UNC_WIN.test(text);
  const match = text.match(UNC_POSIX);
  return !!match && !match[1].includes(".");
}
/** 这一段 HTTP 工具是不是在把内容交出去（-d、-F、-T、-X POST、-Body 一类） @param {string} name @param {string[]} args */
function httpSends(name, args) {
  const next = i => args[i + 1],
    // -G（含 -sSG 这种连写）把 -d 的取值改成查询串，仍是读
    query = args.some(arg => arg === "--get" || /^-[A-Za-z]*G/.test(arg));
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    // PowerShell 的 Invoke-WebRequest / Invoke-RestMethod 参数：curl、wget 在 PowerShell 里就是它们的别名
    if (/^-(?:Body|InFile|BodyPath)$/i.test(token)) return true;
    if (/^-Method$/i.test(token) && isWriteMethod(next(i))) return true;
    if (name === "curl") {
      // 短选项可连写（-d@f、-sSd、-Fname=@f、-Tfile）；-F 与 -f（--fail）不是一个，故这一句区分大小写。
      // -G 只把普通的 -d 取值改成查询串；-F/-T 与 @文件 仍是把本地的东西送出去（分开写的 -d @文件 同此，与连写一致）
      if (/^-[A-Za-z]*[dFT]/.test(token)) {
        if (!query || /[FT]/.test(token) || token.includes("@")) return true;
        if (/d$/.test(token) && String(next(i) || "").startsWith("@")) return true;
      }
      if (/^--data(?:-raw|-binary|-urlencode|-ascii)?(?:=|$)/i.test(token)) {
        const value = String((token.includes("=") ? token.slice(token.indexOf("=") + 1) : next(i)) || "");
        // --data-urlencode 还有 name@file 的写法（secret@.env 即从本地文件读）；其余 --data* 只有开头的 @file 才是文件
        const fromFile = value.startsWith("@") || (/urlencode/i.test(token) && !value.includes("=") && value.includes("@"));
        if (!query || fromFile) return true;
      } else if (/^--(?:form(?:-string)?|upload-file|json)(?:=|$)/i.test(token)) return true;
      if (/^(?:-X|--request)$/i.test(token)) {
        if (isWriteMethod(next(i))) return true;
      } else if (/^--request=/i.test(token)) {
        if (isWriteMethod(token.slice(token.indexOf("=") + 1))) return true;
      } else if (/^-X./i.test(token) && isWriteMethod(token.slice(2))) return true;
    } else if (name === "wget") {
      if (/^--(?:post-data|post-file|body-data|body-file)(?:=|$)/i.test(token)) return true;
      if (/^--method$/i.test(token) && isWriteMethod(next(i))) return true;
      if (/^--method=/i.test(token) && isWriteMethod(token.slice(token.indexOf("=") + 1))) return true;
    }
  }
  return false;
}
// 这些选项各吃一个参数：它的值不是目的地——payload 里的网址（-d 'http://localhost'）、表头的域名、
// -o 落点的文件名，都可能长得像主机名。目的地是剥掉这些之后剩下的位置参数（curl 的网址）
const HTTP_VALUE_SHORT = "dFTHouAebcDxXmwrEKzyYQtPUC";
const HTTP_VALUE_LONG = new Set([
  "--data",
  "--data-raw",
  "--data-binary",
  "--data-urlencode",
  "--data-ascii",
  "--json",
  "--url-query",
  "--form",
  "--form-string",
  "--upload-file",
  "--header",
  "--proxy-header",
  "--output",
  "--output-dir",
  "--user",
  "--user-agent",
  "--referer",
  "--cookie",
  "--cookie-jar",
  "--dump-header",
  "--proxy",
  "--proxy-user",
  "--request",
  "--max-time",
  "--connect-timeout",
  "--expect100-timeout",
  "--keepalive-time",
  "--write-out",
  "--range",
  "--cert",
  "--key",
  "--pass",
  "--cacert",
  "--capath",
  "--config",
  "--time-cond",
  "--speed-time",
  "--speed-limit",
  "--quote",
  "--telnet-option",
  "--ftp-port",
  "--continue-at",
  "--retry",
  "--retry-delay",
  "--retry-max-time",
  "--limit-rate",
  "--max-filesize",
  "--max-redirs",
  "--interface",
  "--resolve",
  "--connect-to",
  "--dns-servers",
  "--dns-interface",
  "--dns-ipv4-addr",
  "--dns-ipv6-addr",
  "--local-port",
  "--oauth2-bearer",
  "--unix-socket",
  "--abstract-unix-socket",
  "--socks4",
  "--socks4a",
  "--socks5",
  "--socks5-hostname",
  "--preproxy",
  "--noproxy",
  "--proxy1.0",
  "--haproxy-clientip",
  "--trace",
  "--trace-ascii",
  "--stderr",
  "--libcurl",
  "--etag-compare",
  "--etag-save",
  "--hsts",
  "--alt-svc",
  "--doh-url",
  "--rate",
  "--hostpubmd5",
  "--pinnedpubkey",
  "--pubkey",
  "--random-file",
  "--egd-file",
  "--engine",
  "--krb",
  "--sasl-authzid",
  "--service-name",
  "--tlsuser",
  "--tlspassword",
  "--mail-from",
  "--mail-rcpt",
  "--mail-auth",
  "--post-data",
  "--post-file",
  "--body-data",
  "--body-file",
  "--method",
  "--directory-prefix",
  "--output-document",
  "--load-cookies",
  "--save-cookies",
  "--ca-certificate",
  "--certificate",
  "--private-key",
  "--tries",
  "--timeout",
  "--wait",
  "--input-file",
  "--base",
  "--execute",
  "--quota",
  "--dns-timeout",
  "--read-timeout",
  "--http-user",
  "--http-password",
  "--ftp-user",
  "--ftp-password",
  "--bind-address",
  "--body",
  "--infile",
  "--bodypath",
  "--outfile",
  "--headers",
  "--contenttype",
  "--credential",
  "--authentication",
  "--token",
  "--sessionvariable",
  "--websession",
  "--certificatethumbprint",
  "--maximumredirection",
  "--timeoutsec"
]);
/** 这个参数是不是在吃下一个参数（值写在自己身上的 --opt=x、-d@f 不算） @param {string} arg */
function eatsNextArg(arg) {
  if (!arg || !arg.startsWith("-")) return false;
  if (/^--[A-Za-z][A-Za-z0-9-]*$/.test(arg)) return HTTP_VALUE_LONG.has(arg.toLowerCase());
  return /^-[A-Za-z]+$/.test(arg) && HTTP_VALUE_SHORT.includes(arg[arg.length - 1]);
}
/**
 * 从 URL 的 authority（`//` 之后、路径之前那一段）里取真正的主机：剥掉 userinfo 与端口。
 * `http://127.0.0.1:3000@evil.example/` 的主机是 evil.example，127.0.0.1 只是用户名——
 * 不剥就会把「发到外网」看成「发给本机」，外发审查与严档的外联判据都放它过去。
 * 反过来 `http://user:pass@127.0.0.1:3000/` 也才认得出是本机。
 * @param {string} authority
 */
function hostOfAuthority(authority) {
  const head = authority.split(/[/?#]/, 1)[0],
    hostPort = head.slice(head.lastIndexOf("@") + 1);
  if (hostPort.startsWith("[")) {
    const end = hostPort.indexOf("]");
    return end > 0 ? hostPort.slice(0, end + 1) : "";
  }
  return hostPort.replace(/:\d+$/, "");
}
/**
 * 这一段 HTTP 工具自己写明白的目的地。只看这一段的参数：
 * 整条指令里别处出现的 localhost（payload 里、别的命令里）不能给这次上传开脱
 * 认带协议头的地址、带路径或端口的主机、裸主机名与 IP；认不出的（装在变量里）留给调用方按「出去了」算
 * @param {string[]} args
 */
function httpHosts(args) {
  const hosts = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (eatsNextArg(arg)) {
      i++;
      continue;
    }
    if (!arg || arg.startsWith("-") || arg.startsWith("@")) continue;
    const url = arg.match(/^(?:https?|ftp):\/\/([^\s/?#]+)/i);
    if (url) {
      hosts.push(hostOfAuthority(url[1]));
      continue;
    }
    if (/^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:]+\]|[a-z0-9][a-z0-9.-]*\.[a-z]{2,})(?::\d+)?(?:[/?#]|$)/i.test(arg))
      hosts.push(arg.split(/[/?#]/)[0].replace(/:\d+$/, ""));
  }
  return hosts;
}
/** ssh 连的是哪台；只是版本、打印配置时返回空 @param {string[]} args */
function sshHost(args) {
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === "-V" || token === "-G") return "";
    if (SSH_VALUE.has(token)) {
      i++;
      continue;
    }
    if (token.startsWith("-")) continue;
    return token;
  }
  return "";
}
/** scp / sftp / rsync 的参数里有没有远端（host:path、user@host、rsync://）；Windows 盘符不算 @param {string} name @param {string[]} args */
function remoteOperand(name, args) {
  const words = args.filter(arg => !arg.startsWith("-"));
  if (name === "ssh") return sshHost(args);
  return (
    words.find(
      arg =>
        !/^[A-Za-z]:[\\/]/.test(arg) &&
        (/^(?:[^\\/:\s]+@)?[^\\/:\s]+:/.test(arg) ||
          /^(?:rsync|ssh|scp|sftp):\/\//i.test(arg) ||
          (name === "sftp" && /^[^\\/\s]+@[^\\/\s:]+$/.test(arg)))
    ) || ""
  );
}
/**
 * 判断是否命中外发形状：未命中返回 null，命中返回类别、缘由与标签。
 * 只认能看明白的程序与参数；脚本里现拼的追不到（见文件头注）
 * @param {string} command
 * @param {{ platform?: string }} [options]
 * @returns {{ kind: string, why: string, label: string } | null}
 */
function egressOf(command, { platform = process.platform } = {}) {
  const raw = String(command || "");
  // 两遍都省：绝大多数指令没有这些程序，也没有网络共享的写法
  if (
    !/\b(?:git|gh|curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod|ssh|scp|sftp|rsync|nc|ncat|netcat|telnet|npm|pnpm|yarn|bun|cargo|docker|dotnet|twine)\b|(?<!:)[\\/]{2}[^\\/\s]/i.test(
      raw
    )
  )
    return null;
  const win = platform === "win32",
    text = withoutExeDir(raw, win),
    scanned = shellText(text, win ? "powershell" : "posix");
  for (const call of commandInvocations(scanned)) {
    const args = call.args.map(arg => arg.value),
      name = call.name.toLowerCase();
    if (HTTP_SEND_TOOLS.test(name) && httpSends(name, args)) {
      // 目的地只从这一段自己的参数里认（主机名认方括号里的 IPv6，否则本机测服务会被当成外发）。
      // 指向本机的（curl 127.0.0.1 测本地服务）不算；看不出地址的（放在变量里）按出去了算
      const hosts = httpHosts(args);
      if (!hosts.length || hosts.some(host => !LOCAL_HOST.test(host)))
        return { kind: "http-upload", why: "把内容发往外部地址（curl / wget 一类的上传）", label: "HTTP 上传" };
    }
    const git = gitInvocation([call.name, ...args]);
    if (git) {
      const sub = git.sub.toLowerCase();
      if (sub === "push" && !git.args.includes("--dry-run") && !git.args.includes("-n"))
        return { kind: "git-push", why: "把本地提交推到远端（git push）", label: "git push" };
      if (sub === "send-email" && !git.args.includes("--dry-run"))
        return { kind: "git-email", why: "把提交以邮件发出去（git send-email）", label: "git send-email" };
      if (sub === "lfs" && (git.args[0] || "").toLowerCase() === "push" && !git.args.includes("--dry-run"))
        return { kind: "git-push", why: "把 LFS 对象推到远端（git lfs push）", label: "git lfs push" };
    }
    if (name === "gh") {
      // 先找命令词：gh 的全局选项 -R / --repo 会吃掉一个参数（gh -R o/r pr create），名词之后、动词之前也会夹
      // （gh pr --repo o/r comment 5）。一律按「剥掉选项与它吃的值」之后剩下的词来找，否则 o/r 会被当成动词
      const words = commandWords(args),
        at = words.findIndex(word => {
          const lower = word.toLowerCase();
          return lower === "api" || GH_WRITE_SET.has(lower);
        }),
        noun = at >= 0 ? words[at].toLowerCase() : "",
        verb = at >= 0 ? (words[at + 1] || "").toLowerCase() : "";
      if (noun === "api") {
        // 先看写没写死方法：-X GET 时 -f 只是查询参数，不算写；没写方法时 -f / --input 即 POST
        let method = "";
        for (let i = 1; i < args.length; i++) {
          const arg = args[i];
          if (/^(?:-X|--method)$/i.test(arg)) method = args[i + 1] || "POST";
          else if (/^--method=/i.test(arg)) method = arg.slice(arg.indexOf("=") + 1);
          else if (/^-X./.test(arg)) method = arg.slice(2);
        }
        if (method) {
          if (isWriteMethod(method)) return { kind: "gh:gh api", why: "调 GitHub 的 API 写数据（gh api）", label: "gh api" };
        } else if (args.some(arg => /^(?:-f|-F|--field|--raw-field|--input)(?:=|$)/.test(arg) || /^-[fF].+/.test(arg))) {
          // graphql 端点上的 query 是读（POST 只是它的传法）；mutation 才是写。查询语句装在变量里时看不出来，按读算。
          // 语句从文件读（-f query=@q.gql、--input body.json）时同样看不到，按写算，免得 mutation 藏在文件里混过去。
          // 只看端点参数：payload 里出现 graphql 字样（-f title=graphql）不能给 REST 的写开脱
          const endpoint = (words[at + 1] || "").toLowerCase(),
            fromFile = args.some(arg => /^--input(?:=|$)/i.test(arg) || /(?:^|=)query=@/i.test(arg)),
            query = endpoint === "graphql" && !fromFile && !args.some(arg => /mutation/i.test(arg));
          if (!query) return { kind: "gh:gh api", why: "调 GitHub 的 API 写数据（gh api）", label: "gh api" };
        }
      } else if (GH_WRITE_SET.get(noun)?.has(verb)) {
        return { kind: `gh:gh ${noun} ${verb}`, why: `在 GitHub 上做写操作（gh ${noun} ${verb}）`, label: `gh ${noun} ${verb}` };
      }
    }
    if (/^(?:ssh|scp|sftp|rsync)$/.test(name)) {
      const host = remoteOperand(name, args);
      if (host && !args.includes("--dry-run"))
        return { kind: `remote:${name}`, why: `在远端机器上操作或复制文件（${name} ${host}）`, label: `${name} 到远端` };
    }
    if (/^(?:nc|ncat|netcat|telnet)$/.test(name)) {
      const host = args.find(arg => !arg.startsWith("-"));
      // -l / -L / --listen 是监听、-z 只探端口不传数据、-U/--unix 是本机 socket；本机地址与路径都不算
      if (
        host &&
        !LOCAL_HOST.test(host) &&
        !/[\\/]/.test(host) &&
        !args.some(arg => arg === "--listen" || /^-[A-Za-z]*[lLz]/.test(arg) || /^-(?:U|--unix)(?:=|$)/i.test(arg))
      )
        return { kind: `remote:${name}`, why: `连到外部主机传数据（${name} ${host}）`, label: `${name} 到远端` };
    }
    if (name === "docker" && args.includes("--push"))
      return { kind: "publish:docker", why: "构建后把镜像推出去（docker buildx --push）", label: "docker push" };
    const words = commandWords(args),
      verb = (words[0] || "").toLowerCase();
    if (args.includes("--dry-run")) continue;
    if (/^(?:npm|pnpm|yarn|bun)$/.test(name) && /^(?:publish|unpublish|deprecate)$/.test(verb))
      return { kind: `publish:${name}`, why: `把包发布出去（${name} ${verb}）`, label: `${name} ${verb}` };
    if (name === "cargo" && verb === "publish")
      return { kind: "publish:cargo", why: "把 crate 发布出去（cargo publish）", label: "cargo publish" };
    if (name === "docker" && (verb === "push" || ((verb === "image" || verb === "compose") && (words[1] || "").toLowerCase() === "push")))
      return { kind: "publish:docker", why: "把镜像推到镜像仓库（docker push）", label: "docker push" };
    if (name === "dotnet" && verb === "nuget" && (words[1] || "").toLowerCase() === "push")
      return { kind: "publish:dotnet", why: "把包推到 NuGet（dotnet nuget push）", label: "dotnet nuget push" };
    if (name === "twine" && verb === "upload")
      return { kind: "publish:twine", why: "把包上传到 PyPI（twine upload）", label: "twine upload" };
  }
  // 写到网络共享里：本地文件出了这台机器。读取（Get-Content \\host\share\x、从共享拷进来）不算：
  // 只看判成「写」的那份文本，只读的来源已被 stripReadSources 遮掉
  const writes = scanWrites(scanned);
  if (writes.writing && (uncShare(writes.text, win) || (writes.paths ?? []).some(p => uncShare(p, win))))
    return { kind: "share", why: "往网络共享里写（\\\\主机\\共享）", label: "网络共享" };
  return null;
}
const BREW_INSTALL = cmd(String.raw`(?:[^\s"';&|()<>{}]+/)?brew`, String.raw`(?<q>["']?)(?:install|reinstall)\k<q>(?=[\s;|&<>()}]|$)`);
/**
 * 筛一条指令。通过返回 null；拒绝返回一句原因（给模型看的，说清怎么改）
 * @param {string} command
 * @param {string} workdir 完整的绝对路径
 */
function screenCommand(command, workdir, { platform = process.platform } = {}) {
  const raw = String(command || "");
  if (callsBridge(raw)) return `沙箱拒绝：${BRIDGE_WHY}`;
  const win = platform === "win32",
    text = withoutExeDir(raw, win),
    scanned = shellText(text, win ? "powershell" : "posix");
  const forbidden = forbiddenWhy(scanned, "严");
  if (forbidden) return `沙箱拒绝：${forbidden}`;
  if (SECRET_PATH_IN_COMMAND.test(text)) return "沙箱拒绝：指令不读写 .env、密钥或凭据文件；需要普通配置时请改用不含机密的文件";
  // 目录这一道只锁「写」：查看整台机器是电脑检查的本分，锁住读等于把这件事堵死
  const writes = scanWrites(scanned, win);
  if (writes.writing) {
    if (GIT_INTERNAL_PATH.test(stripReadSources(scanned, false))) return "沙箱拒绝：不直接改 .git 内部；请使用相应的 git 指令";
    const why = screenWritePaths(writes.text, workdir, win, "沙箱拒绝", scanned) || innerPathWhy(writes.paths, workdir, win, "沙箱拒绝");
    if (why) return why;
    const sysWhy = systemWriteWhy(writes, "沙箱拒绝");
    if (sysWhy) return sysWhy;
  }
  // git 把仓库指到别处：`git -C .. checkout -- f`、`cd ..; git reset --hard` 里都没有一个「改动路径」，
  // 上面的写路径规则看不出它动的是上层的工作树，于是整个漏过。这里跟着 cd 与 -C / --git-dir / --work-tree 判一遍；
  // 落到外面时只放行查看类子命令（git -C .. log 仍放行），目录内的 -C sub 照旧
  const gitWhy = gitEscapeWhy(text, workdir, win);
  if (gitWhy) return gitWhy;
  if (
    commandInvocations(scanned, { parseXargs: true }).some(call => {
      const scan = call.scan ?? scanned;
      const name = call.name.toLowerCase(),
        body = scan.text.slice(call.nameStart, call.argEnd ?? scan.text.length);
      if (NET_TOOLS.has(name)) return true;
      const launched =
        name === "start-process" || name === "saps" || (name === "start" && call.shell === "powershell")
          ? startProcessTarget(call)
          : undefined;
      // 普通调用：只有套壳与 xargs 才粗扫那一段（与改前一致，嵌套 shell 由 commandInvocations 自己展开）
      if (launched === undefined) return NET_WRAPPERS.has(name) && NET_TOOL_WORD.test(body);
      // 启动器：认得出被启动的程序就只看它；认不出来时静态看不准，按原先的粗扫兜住
      const target =
        launched === null
          ? null
          : launched
              .split(/[\\/]/)
              .pop()
              .replace(/\.exe$/i, "")
              .toLowerCase();
      if (target === null) return NET_TOOL_WORD.test(body);
      if (NET_TOOLS.has(target)) return true;
      // 启动的是壳或套壳时，真正执行的程序还在它自己的参数里
      return (NET_WRAPPERS.has(target) || SHELL_LAUNCH.has(target)) && NET_TOOL_WORD.test(body);
    })
  ) {
    const hosts = Array.from(text.matchAll(/https?:\/\/([^\s/"'`?#]+)/gi), m => {
      // 仅在当前方言实际断词、且符号没进引号或被转义时截断。PowerShell 的重定向不能紧贴参数。
      const start = m.index + m[0].length - m[1].length,
        separators = win ? ";|" : ";|&<>()";
      for (let i = 0; i < m[1].length; i++) {
        const ch = m[1][i];
        if (separators.includes(ch) && scanned.syntax[start + i] === ch && scanned.unquoted[start + i] === ch)
          return hostOfAuthority(m[1].slice(0, i));
      }
      return hostOfAuthority(m[1]);
    });
    if (!hosts.length || hosts.some(host => !LOCAL_HOST.test(host)))
      return "沙箱拒绝：不直接外联（只放行指向本机 127.0.0.1 / localhost 的）；装依赖走 npm / pip 等包管理器，查资料用 search_web / fetch_page";
  }
  // Homebrew 安装写的是自己的安装目录和日志，而不只是项目目录。交给原有的逐条出沙箱请示，不给安装目录加白名单。
  if (platform === "darwin" && /\bbrew\b/i.test(text) && BREW_INSTALL.test(scanned.syntax))
    return "沙箱拒绝：Homebrew 安装需要写入沙箱外的安装目录和日志";
  return null;
}
/**
 * 「审而后行」这一档的筛查，不向用户请示。通过返回 null；明确高风险返回拒绝原因。
 * 不套严档的通用目录规则，主要检查系统级动作、系统目录写入和高风险删除。外发标记另由 egressOf 处理。
 * @param {string} command
 */
function screenAutoReview(command, { platform = process.platform, workdir = "" } = {}) {
  const raw = String(command || "");
  if (callsBridge(raw)) return `审查拒绝：${BRIDGE_WHY}`;
  const win = platform === "win32",
    text = withoutExeDir(raw, win),
    scanned = shellText(text, win ? "powershell" : "posix"),
    forbidden = forbiddenWhy(scanned, "审");
  if (forbidden) return `审查拒绝：${forbidden}`;
  if (BROAD_DELETE.test(text)) return "审查拒绝：不代为执行整目录、通配符或磁盘级删除";
  // 递归删工作目录之外的一整片：只按「含递归删的那一段」判（`cat /tmp/x; rm -rf ./build` 里前一段只是读，
  // 不该拿它当删除目标）；工作目录里的照旧，那是寻常清理
  const deleted = recursiveDeleteWhy(scanned, workdir, win);
  if (deleted) return deleted;
  const writes = scanWrites(scanned);
  const sysWhy = systemWriteWhy(writes, "审查拒绝");
  if (sysWhy) return sysWhy;
  return null;
}
/**
 * 宽的沙箱：给「审而后行」与「径行」。三档由严到宽是 问而后行 ≤ 审而后行 ≤ 径行——问而后行里沙箱拦下的会转给用户请示、
 * 批了便出沙箱跑；后两档不向用户请示，沙箱就只守系统本身：注册表、服务、计划任务、账户、磁盘、提权、执行策略、
 * 藏字与别名、往系统目录里写。联网、写目录之外、机密文件、.git 内部都放行。通过返回 null
 * @param {string} command
 */
function screenLoose(command, { platform = process.platform } = {}) {
  const raw = String(command || "");
  if (callsBridge(raw)) return `沙箱拒绝：${BRIDGE_WHY}`;
  const win = platform === "win32",
    text = withoutExeDir(raw, win),
    scanned = shellText(text, win ? "powershell" : "posix"),
    forbidden = forbiddenWhy(scanned, "宽");
  if (forbidden) return `沙箱拒绝：${forbidden}`;
  const writes = scanWrites(scanned);
  const sysWhy = systemWriteWhy(writes, "沙箱拒绝");
  if (sysWhy) return sysWhy;
  return null;
}
/**
 * Git 的「命令行配置」是一个整体：`GIT_CONFIG_COUNT` 说要读几条，`GIT_CONFIG_KEY_n` / `GIT_CONFIG_VALUE_n` 是那几条。
 * 只按名字剥带 KEY 的那半边，留下的 COUNT 会指着不存在的 KEY_0，git 一上手就 `missing config key`；
 * 认得出的、认不出的一律整组不传（宿主的 git 配置本就不该进沙箱），由 shell.js 从 0 起追加自己的几条。
 */
const GIT_CONFIG_ENV = /^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/i;
/**
 * 给指令的环境变量：去掉名字像机密的；其余照传（PATH、SystemRoot、TEMP 这些没了程序起不来）
 * @param {NodeJS.ProcessEnv} env
 */
function sandboxEnv(env) {
  const out = {};
  for (const [name, value] of Object.entries(env || {})) if (!SECRET_ENV.test(name) && !GIT_CONFIG_ENV.test(name)) out[name] = value;
  return out;
}
// 目录之内也有不该碰的：机密文件不读不写，.git 的内部不写（改 .git/config 能塞钩子与远端）
const SECRET_FILE =
  /(^|\/)(\.env(\..*)?|[^/]*\.(pem|key|pfx|p12|jks|keystore)|id_(rsa|ed25519|ecdsa|dsa)(\.pub)?|[^/]*\.(credentials|secret|secrets)|credentials(\.json)?|secrets\.(json|ya?ml|toml))$/i;
/**
 * 目录内的相对路径（/ 或 \ 分隔）能不能碰。通过返回 null；否则返回原因
 * @param {string} rel
 * @param {{ write?: boolean }} [options]
 */
function screenPath(rel, { write = false } = {}) {
  const text = withoutDataStream(rel).split("\\").join("/");
  if (SECRET_FILE.test(text)) return `沙箱拒绝：不读写机密文件（${text}）`;
  if (write && /(^|\/)\.git(\/|$)/.test(text)) return `沙箱拒绝：不改 .git 内部（${text}），用 git 指令`;
  return null;
}

// 存储根里装着 API Key 与登录令牌的几样：配置（连每小时一份的备份）与 ChatGPT 登录。模型没有正当理由碰它们——改设置有界面；
// 读得到就能被一段网页里的话骗去拼进网址发走，写得到就能自己关沙箱、改预设。所以不论档位、沙箱开不开都守，只认桥接此刻的存储根，
// 开发言自己时仓库里的同名字样不受牵连。静态筛查：脚本里拼出来的路径管不到
const STORE_SECRETS = ["配置.json", "配置备份", "ChatGPT 登录.json"];
const STORE_WHY = "不碰言的配置与登录文件（内有 API Key 与令牌）；要改设置，请用户在设置里改";
// Windows 的扩展长度与设备写法：\\?\C:\x、\\.\C:\x 与 \\.\UNC\\srv\sh\x 指的仍是同一个文件。
// 只做这一层字符串规整——本模块是纯函数、不碰文件系统，路径上的链接另由 work/paths.js 的 assertReachable 拦
function withoutExtendedPrefix(value) {
  const text = String(value || ""),
    lead = /^[\\/]{2}[?.][\\/](?:UNC[\\/])?/i.exec(text);
  if (!lead) return text;
  return (/unc/i.test(lead[0]) ? "\\\\" : "") + text.slice(lead[0].length);
}
/** 一个绝对路径是不是落在存储根的这几样上（或就是存储根里它们之下）。是则返回原因 @param {string} full @param {string} root */
function screenStorePath(full, root) {
  if (!root) return null;
  const P = pathFor(root),
    win = P === path.win32,
    base = normalizeLower(P.resolve(withoutExtendedPrefix(root)), P),
    target = normalizeLower(P.resolve(withoutExtendedPrefix(withoutDataStream(full, win))), P);
  return STORE_SECRETS.some(name => insideUnder(P, normalizeLower(P.join(base, name), P), target)) ? `拒绝：${STORE_WHY}` : null;
}
// 整棵存储根：删掉或搬走 .yan 本身——乃至它的某一层上级——配置、对话、备份、卷宗就一起没了。
// 与上面三样不同，这一道守的是「根本身」；根里面的正常删改（卷宗、工作目录里的东西）不动，那是日常。
const STORE_TREE_WHY = "不删、不搬言的存储根本身（配置、对话、卷宗都在里面）；要清理请在根里的卷宗或工作目录中动手";
/**
 * 一个路径是不是存储根本身或它的某一层上级（相对路径按 workdir 解析）。是则返回原因
 * @param {string} full @param {string} root @param {string} [workdir]
 */
function screenStoreRoot(full, root, workdir = "") {
  if (!root) return null;
  const P = pathFor(root),
    base = normalizeLower(P.resolve(withoutExtendedPrefix(root)), P),
    value = withoutDataStream(String(full || ""), P === path.win32).trim(),
    cwd = String(workdir || "").trim();
  if (!value || dynamicPath(value)) return null;
  // 盘符样的 `C:foo`、`http:` 之类不是要解析的路径（与 outsideWorkWriteWhy 同一口径）
  if (P === path.win32 && /^(?:[a-z]:(?![\\/])|[^\\/:]+(?<!^[a-z]):)/i.test(value)) return null;
  if (!P.isAbsolute(value) && !cwd) return null;
  const target = normalizeLower(P.resolve(withoutExtendedPrefix(cwd || "."), withoutExtendedPrefix(value)), P);
  // insideUnder 在两者相等时也成立：目标是根本身，或根本身在目标里面（删的是一片把根包住的上级）
  return insideUnder(P, target, base) ? `拒绝：${STORE_TREE_WHY}` : null;
}
/**
 * 通配写法能不能盖住这个名字（大小写不敏感）：配置*、*.json、配置?json 都能盖住配置.json。
 * 通配不跨分隔符——* 只盖同一层里的一截。 @param {string} pattern @param {string} name
 */
function globCovers(pattern, name) {
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, "[^\\\\]*")
    .replace(/\?/g, "[^\\\\]");
  return new RegExp(`^${source}$`, "i").test(name);
}
/**
 * 一段路径（可以带通配）按工作目录解析后，是不是冲着存储根顶层那几样去的：
 * 落在它们里面（..\配置备份\x.json），或与它们同处根顶层、通配盖得住（..\*.json、..\配置*）。
 * 原先把这张脸认成「文本里带 .yan 又有星号」，`..\*`、`配置*` 这些都不带字面名字，一个也认不出。
 * @param {string} raw @param {string} rootPath @param {string} workdir
 */
function storeSecretHit(raw, rootPath, workdir) {
  // 按存储根的形状选 path 实现：这一道在 macOS 上也要认得出 Windows 写法，反过来也一样
  const P = pathFor(rootPath),
    win = P === path.win32,
    clean = withoutDataStream(String(raw || ""), win);
  if (!clean) return false;
  const shape = value => String(value).replace(/[\\/]/g, win ? "\\" : "/"),
    resolved = normalizeLower(P.resolve(shape(workdir || ""), shape(clean)), P),
    dir = P.dirname(resolved),
    base = P.basename(resolved);
  return STORE_SECRETS.some(name => {
    const target = normalizeLower(P.join(rootPath, name), P);
    return insideUnder(P, target, resolved) || (dir === normalizeLower(rootPath, P) && globCovers(base, name.toLowerCase()));
  });
}
/**
 * 指令文本里点没点到这几样：写了它们的名字，且又写了存储根（或 .yan），或就在存储根里跑（卷宗、工作都在根下，..\配置.json 即到）；
 * 不写字面名字、改用通配盖住根顶层的也算（..\*.json、..\配置*、.yan\*）。 @param {string} command @param {string} root @param {string} workdir
 */
function screenStoreCommand(command, root, workdir) {
  if (!root) return null;
  const raw = String(command || ""),
    P = pathFor(root),
    rootPath = normalizeLower(P.resolve(root), P),
    // 指令文本一并换成同一种分隔符再比，两种写法都能对上
    text = raw.replace(/[\\/]/g, P === path.win32 ? "\\" : "/").toLowerCase(),
    base = rootPath,
    named = STORE_SECRETS.some(name => text.includes(name.toLowerCase())),
    near =
      text.includes(base) ||
      /(^|[\\/])\.yan(?:[\\/]|["'\s]|$)/.test(text) ||
      insideUnder(P, rootPath, normalizeLower(P.resolve(workdir || ""), P));
  if (named && near) return `拒绝：${STORE_WHY}`;
  const tokens = raw.match(/[^\s"'`;|&<>()]+/g) || [];
  if (tokens.some(token => storeSecretHit(token, rootPath, workdir))) return `拒绝：${STORE_WHY}`;
  // 删掉或搬走存储根本就不同了：`Remove-Item -Recurse ..`（在卷宗、工作里）、`ri -r .yan`（在上一层）、
  // `mv .. 别处`——都不写「配置」这类名字，上面两道一个也认不出。这一道不再看名字，只看删/搬的目标落在哪
  if (!DELETE_WORD.test(raw) && !MOVE_WORD.test(raw)) return null;
  const scanned = shellText(raw, P === path.win32 ? "powershell" : "posix");
  for (const call of commandInvocations(scanned, { keepHomeWords: true })) {
    if (!DELETE_PROGRAM.test(call.name) && !MOVE_PROGRAM.test(call.name)) continue;
    if (destructiveOperands(call).some(value => screenStoreRoot(value, root, workdir))) return `拒绝：${STORE_TREE_WHY}`;
  }
  return null;
}

module.exports = {
  screenCommand,
  screenLoose,
  screenAutoReview,
  outsideWorkWriteWhy,
  egressOf,
  screenUnreviewable,
  sandboxEnv,
  screenPath,
  screenStorePath,
  screenStoreRoot,
  screenStoreCommand
};
