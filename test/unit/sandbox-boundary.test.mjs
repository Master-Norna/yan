// 目录外改动仅作可选审查信号，不改变任一沙箱档位。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { outsideWorkWriteWhy, screenCommand, screenAutoReview, screenLoose } = require("../../server/sandbox.js");
const mac = command => outsideWorkWriteWhy(command, { platform: "darwin", workdir: "/Users/a/work tree" });
const win = command => outsideWorkWriteWhy(command, { platform: "win32", workdir: String.raw`E:\Projects\Work Tree` });

function outside(check, command, target) {
  const reason = check(command);
  assert.equal(typeof reason, "string", command);
  assert.ok(reason.includes(target), `${command}\n实际原因：${reason}`);
}

test("只看确会改动的参数：引用、读来源与另起一段的只读指令不算", () => {
  for (const command of [
    'cat "/tmp/report ; Q1.txt"',
    'cp "/tmp/report ; Q1.txt" "/Users/a/work tree/result.txt"',
    'cp /tmp/one "/tmp/two words" .',
    "cp /tmp/a\\ b ./local",
    'cp --target-directory="/Users/a/work tree" "/tmp/external file"',
    'cat "/tmp/input file"; touch ./result',
    'cat "/tmp/input file" | tee ./result',
    'cat < "/tmp/input file" > ./result',
    "printf '%s' 'somewhere; cd /tmp; touch escaped > /tmp/payload' > ./result",
    'touch -r "/tmp/reference file" ./result',
    "cat <<'EOF'\ncd /tmp; touch outside\nEOF\ntouch inside",
    "printf ok # > /tmp/note\ntouch inside",
    "cat < /tmp/input 2>&1 >/dev/null",
    'sh -c "cd /tmp; touch outside"',
    "(cd /tmp); touch after",
    "cd /tmp | cat; touch after",
    "cd /tmp || touch after",
    "cd /tmp & touch after",
    'cd "$OTHER"; touch uncertain',
    "cd sub; touch ../result"
  ])
    assert.equal(mac(command), null, command);

  for (const command of [
    String.raw`Get-Content 'E:\Outside Path\report ; Q1.txt'`,
    String.raw`Copy-Item -Destination 'e:\projects\work tree\result.txt' -LiteralPath 'E:\Outside Path\report ; Q1.txt'`,
    String.raw`Copy-Item -LiteralPath:'E:\Outside Path\report Q1.txt' .\local`,
    String.raw`Get-Content 'E:\Outside Path\report Q1.txt'; Set-Content .\local 'E:\Outside Path\not a target'`,
    String.raw`Get-Content ..\in | Out-File -FilePath .\local`,
    String.raw`Write-Output 'something; cd ..; New-Item x > ..\payload' > .\local`,
    String.raw`Remove-Item ..\untouched -WhatIf`,
    String.raw`Tee-Object -Variable 'not-a-path'`,
    String.raw`Push-Location ..; Pop-Location; New-Item .\local`,
    String.raw`cd sub; New-Item ..\local`
  ])
    assert.equal(win(command), null, command);
});

test("目录外的改、删、搬、重定向与工作目录变动", () => {
  for (const [command, target] of [
    ['touch "/tmp/outside file"', "/tmp/outside file"],
    ['rm -f -- "../outside file"', "/Users/a/outside file"],
    ['mkdir -p "/Users/a/work tree sibling/output"', "/Users/a/work tree sibling/output"],
    ['mv "/tmp/old file" ./new', "/tmp/old file"],
    ['mv ./old "/tmp/new file"', "/tmp/new file"],
    ['cp ./source "/tmp/copied file"', "/tmp/copied file"],
    ['echo ok 2>>"/tmp/err ; detail"', "/tmp/err ; detail"],
    ['> "/tmp/outside file"', "/tmp/outside file"],
    ['printf ok &> "/tmp/combined file"', "/tmp/combined file"],
    ['cat <> "/tmp/input output"', "/tmp/input output"],
    ["cat /tmp/read; touch ../sibling", "/Users/a/sibling"],
    ['cd "/tmp/other tree" && touch relative', "/tmp/other tree/relative"],
    ["cd ..; echo ok > ./out", "/Users/a/out"],
    ['cd "$OTHER"; touch /tmp/known', "/tmp/known"]
  ])
    outside(mac, command, target);

  for (const [command, target] of [
    [String.raw`Set-Content -Value hello -LiteralPath:'E:\Outside Path\file ; detail'`, String.raw`E:\Outside Path\file ; detail`],
    [String.raw`Remove-Item -LiteralPath '..\outside file'`, String.raw`E:\Projects\outside file`],
    [String.raw`Move-Item -Destination .\inside -Path 'D:\Outside Path\old file'`, String.raw`D:\Outside Path\old file`],
    [String.raw`Copy-Item .\inside -Destination 'D:\Outside Path\new file'`, String.raw`D:\Outside Path\new file`],
    [String.raw`Write-Output ok 2>>'E:\Outside Path\err ; detail'`, String.raw`E:\Outside Path\err ; detail`],
    [String.raw`Write-Output ok > '\\server\share\file name'`, String.raw`\\server\share\file name`],
    [String.raw`Set-Location -LiteralPath 'D:\Outside Path'; New-Item -Path relative`, String.raw`D:\Outside Path\relative`],
    [String.raw`cd ..; echo ok > .\out`, String.raw`E:\Projects\out`],
    [String.raw`Remove-Item ..\actually-deleted -WhatIf:$false`, String.raw`E:\Projects\actually-deleted`]
  ])
    outside(win, command, target);
});

test("Git 分开判断查看与改动，并按顺序叠加换目录参数", () => {
  for (const command of [
    'git -C "/tmp/other tree" status --short',
    'git -C "/tmp/other tree" log -1; git add ./inside',
    "git -C sub -C .. commit -m ok",
    'git clone "/tmp/read-only source" ./inside',
    'cd /tmp; git clone "/tmp/read-only source" "/Users/a/work tree/clone"'
  ])
    assert.equal(mac(command), null, command);
  assert.equal(win(String.raw`git -C 'D:\Other Tree' log -1; git add .\inside`), null);

  for (const [command, target] of [
    ['git -C "/tmp/other tree" commit -m ok', "/tmp/other tree"],
    ['git --git-dir="/tmp/other .git" config core.filemode false', "/tmp/other .git"],
    ["git --work-tree ../other checkout -- file", "/Users/a/other"],
    ["cd ..; git branch topic", "/Users/a"],
    ['git clone ./source "/tmp/cloned tree"', "/tmp/cloned tree"],
    ['git worktree add "../new tree" -b topic', "/Users/a/new tree"]
  ])
    outside(mac, command, target);
  outside(win, String.raw`Set-Location -Path 'D:\Other Tree'; git add .\file`, String.raw`D:\Other Tree`);
  outside(win, String.raw`git.exe -C'D:\Other Tree' branch -d topic`, String.raw`D:\Other Tree`);
});

test("包管理器复用已登记的落点，只认明确会写的子命令", () => {
  assert.equal(mac('npm --prefix "/tmp/other tree" list'), null);
  assert.equal(mac('npm --prefix "/tmp/other tree" run test'), null);
  assert.equal(mac('python -m pip install --target ./vendor "/tmp/external source.whl"'), null);
  outside(mac, 'npm --prefix "/tmp/other tree" install ./package', "/tmp/other tree");
  outside(mac, 'python -m pip install --target="/tmp/other tree" ./source', "/tmp/other tree");
  outside(win, String.raw`npm.cmd ci --cache '..\npm cache'`, String.raw`E:\Projects\npm cache`);
});

test("没有可用的工作根就不作判断；信号不接入旧档位", () => {
  assert.equal(outsideWorkWriteWhy("touch /tmp/outside"), null);
  assert.equal(outsideWorkWriteWhy("touch /tmp/outside", { workdir: "relative", platform: "darwin" }), null);
  const command = "touch /tmp/outside",
    options = { workdir: "/Users/a/work tree", platform: "darwin" };
  outside(mac, command, "/tmp/outside");
  assert.match(screenCommand(command, options.workdir, options), /^沙箱拒绝/);
  assert.equal(screenAutoReview(command, options), null);
  assert.equal(screenLoose(command, options), null);
});

test("引号里的大于号是文字，真正的重定向仍是写入", () => {
  const root = "E:/Projects/Work Tree";
  const opts = { platform: "win32" };
  assert.equal(screenCommand("Write-Output 'ready -> done'; Get-Content 'E:/Projects/input.txt'", root, opts), null);
  assert.equal(screenCommand('Write-Output "2 > 1"; Get-Content "E:/Projects/input.txt"', root, opts), null);
  assert.match(screenCommand('Write-Output "2 > 1" > "E:/Projects/report.txt"', root, opts), /越出了工作目录/);
});

test("重定向目标紧贴在 > 后时，.. 上溯照样拦；正常相对写不误伤", () => {
  const root = "E:/Projects/Work Tree";
  const opts = { platform: "win32" };
  for (const command of [
    "echo hi >..\\out\\t19.txt",
    "echo hi >../out/t20.txt",
    "cmd /c echo hi>..\\out\\t21.txt",
    'cmd /c "echo hi>..\\out\\t22.txt"',
    "echo hi > ..\\out\\t24.txt"
  ])
    assert.match(screenCommand(command, root, opts), /上溯/, command);
  for (const command of ["echo hi >> out\\x.txt", "echo hi > out\\x.txt", "echo hi > ./sub/t27.txt", 'echo hi >"out\\x.txt"'])
    assert.equal(screenCommand(command, root, opts), null, command);
});

test("cmd 收到的实参不含空白时不带引号，引号里的大于号仍是重定向", () => {
  const root = "E:/Projects/Work Tree";
  const opts = { platform: "win32" };
  const win = 'cmd /c echo "x>C:\\Windows\\temp\\evil.txt"';
  assert.match(screenCommand(win, root, opts), /越出了工作目录/);
  assert.match(screenCommand("cmd /c echo 'x>C:\\Windows\\temp\\evil.txt'", root, opts), /越出了工作目录/);
  assert.match(screenAutoReview(win, { ...opts, workdir: root }), /系统目录/);
  assert.match(screenLoose(win, opts), /系统目录/);
  // 含空白时 PowerShell 会保留引号，cmd 看到的是文字
  assert.equal(screenCommand('cmd /c echo "x > C:\\Windows\\temp\\evil.txt"', root, opts), null);
});

test("壳执行的引号串按内层脚本再扫：目录外写入仍算写，字面文字不误报", () => {
  const root = "E:/Projects/Work Tree";
  const opts = { platform: "win32" };
  for (const command of [
    '$c = "echo hi > ..\\out\\t3.txt"; cmd /c $c',
    '$c = "echo hi > E:\\OutsideDir\\evil.txt"; cmd /c $c',
    'Start-Process cmd -ArgumentList "/c","echo hi > ..\\out\\t4.txt" -Wait',
    'Start-Process cmd -ArgumentList "/c","echo hi > E:\\OutsideDir\\evil.txt" -Wait',
    'Start-Process powershell -ArgumentList "-c","echo hi > ..\\out\\t13.txt" -Wait',
    'cmd /c powershell -c "echo hi > ..\\out\\t5.txt"',
    'cmd /c pwsh -c "echo hi > ..\\out\\t6.txt"',
    '& "cmd" /c "echo hi > ..\\out\\t7.txt"',
    '& "powershell" -c "echo hi > ..\\out\\t15.txt"',
    'cmd /c "echo hi>..\\out\\t1.txt"',
    'cmd /c "echo hi > ..\\out\\t2.txt"',
    // 内层不按原文预筛：经 $var 与 Start-Process 转交的工具输出参数也认
    '$c = "cmake -B ..\\out ."; cmd /c $c',
    'Start-Process cmd -ArgumentList "/c","cmake -B ..\\out ." -Wait',
    '$c = "pip install --target ..\\out pkg"; cmd /c $c',
    '$c = "npm install --prefix ..\\out pkg"; cmd /c $c',
    '$c = "gcc -o ..\\out\\a.exe x.c"; cmd /c $c'
  ])
    assert.match(screenCommand(command, root, opts) || "", /上溯|越出了工作目录/, command);
  for (const command of [
    'Start-Process cmd -ArgumentList "/c","echo hi > C:\\Windows\\temp\\t4.txt" -Wait',
    'cmd /c powershell -c "echo hi > C:\\Windows\\temp\\x.txt"',
    '& "cmd" /c "echo hi > C:\\Windows\\temp\\t7.txt"',
    '$c = "echo hi > C:\\Windows\\temp\\t3.txt"; cmd /c $c'
  ]) {
    assert.match(screenCommand(command, root, opts) || "", /越出了工作目录/, command);
    assert.match(screenAutoReview(command, { ...opts, workdir: root }) || "", /系统目录/, command);
    assert.match(screenLoose(command, opts) || "", /系统目录/, command);
  }
  // #627 的正面：这些引号里的大于号只是文字，不是重定向
  for (const command of [
    'Write-Output "a > C:\\Windows\\temp\\evil.txt"',
    'cmd /c echo "x > C:\\Windows\\temp\\evil.txt"',
    'cmd /c echo "x > ..\\out\\t16.txt"',
    '$c = "echo hi > ..\\out\\t3.txt"; Write-Output $c'
  ])
    assert.equal(screenCommand(command, root, opts), null, command);
});

test("严档只按实际落点识别带盘符的相对写路径", () => {
  const root = "E:/Projects/Work Tree";
  const opts = { platform: "win32" };
  assert.match(screenCommand("Set-Content -LiteralPath 'D:report.txt' -Value ok", root, opts), /盘符相对路径/);
  assert.equal(screenCommand("Set-Content -LiteralPath ./report.txt -Value 'a:note'", root, opts), null);
  assert.equal(screenCommand("Get-Content 'D:report.txt'", root, opts), null);
});

test("嵌套语句与 cmd 引号体里的盘符相对重定向也拦；只读与普通写法放行", () => {
  const root = "E:/Projects/Work Tree";
  const opts = { platform: "win32" };
  for (const command of [
    "(echo hi > D:x.txt)",
    "$(echo hi > D:x.txt)",
    "{ echo hi > D:x.txt }",
    '"$(echo hi > D:x.txt)"',
    'cmd /c "echo hi>D:x.txt"',
    'cmd /c "echo hi > D:x.txt"',
    "if (1) { echo hi > D:out.txt }",
    "echo hi >>D:x.txt",
    "echo hi 2>D:x.txt"
  ])
    assert.match(screenCommand(command, root, opts), /盘符相对路径/, command);
  for (const command of [
    "echo hi > ./ok.txt",
    'cmd /c "echo hi>ok.txt"',
    'cmd /c echo "x > D:x.txt"',
    "echo hi > ./ok.txt; Get-Content D:out.txt"
  ])
    assert.equal(screenCommand(command, root, opts), null, command);
});

test("只把直接交给 Set-Content 的单引号 here-string 正文当作数据", () => {
  const root = "E:/Projects/Work Tree";
  const opts = { platform: "win32" };
  const here = "@'\nfor value in d:\n    path = '../example'\n'@";
  assert.equal(screenCommand(here + " | Set-Content -Path ./report.txt", root, opts), null);
  assert.match(screenCommand(here + " | Set-Content -Path ../report.txt", root, opts), /上溯/);
});

test("here-string 正文里像用户目录、系统目录的路径不提前拦（留白在各道检查之前做）", () => {
  const root = "E:/Projects/Work Tree";
  const opts = { platform: "win32" };
  const command = "@'\nsee ~/.config/app and C:/Windows/System32/x\n'@ | Set-Content -Path ./note.txt";
  assert.equal(screenCommand(command, root, opts), null);
  assert.equal(screenLoose(command, opts), null);
  assert.equal(screenAutoReview(command, { ...opts, workdir: root }), null);
});

test("单引号 here-string 直接管道送入 Set-Content / Out-File 的常见写法：正文留白，目标仍受检", () => {
  const root = "E:/Projects/Work Tree";
  const opts = { platform: "win32" };
  const body = "@'\nimport x from \"../test/unit/harness.mjs\"\n'@";
  for (const command of [
    "$p = '.\\probe.mjs'; " + body + " | Set-Content -Path $p",
    body + " | Set-Content report.mjs",
    body + " | Set-Content ./report.mjs -Encoding UTF8",
    body + " | Out-File ./report.mjs",
    "@'\nsee C:/Windows/System32/x\n'@ | Set-Content -Path $p",
    "@'\nsee C:/Windows/System32/x\n'@ | Out-File -FilePath ./note.txt -Encoding utf8",
    body + " | Add-Content -Path ./report.mjs",
    body + " | Set-Content -Encoding UTF8 -Path .\\report.mjs"
  ])
    assert.equal(screenCommand(command, root, opts), null, command);
  for (const [command, why] of [
    [body + " | Set-Content ../report.mjs", /上溯/],
    [body + " | Set-Content C:\\Windows\\temp\\x.txt", /越出了工作目录/],
    [body + " | Out-File ..\\report.mjs", /上溯/]
  ])
    assert.match(screenCommand(command, root, opts) || "", why, command);
});

test("解释器 -c / -e 后面的脚本正文当数据，不当路径", () => {
  const root = "E:/Projects/Work Tree";
  const opts = { platform: "win32" };
  for (const command of [
    'python -c "try:\\n  pass\\nexcept Exception as e:\\n  pass" | Set-Content .\\dump.py',
    'python -c "try:\\n  pass\\nexcept Exception as e:\\n  pass" | Set-Content $p',
    "python -c \"print('../x')\" | Set-Content ./o.txt",
    "node -e \"console.log('..')\" > out.txt"
  ])
    assert.equal(screenCommand(command, root, opts), null, command);
  // 普通命令的引号参数不是解释器正文，仍照旧受检
  assert.match(screenCommand('Set-Content .\\a "see C:\\Windows\\temp\\x"', root, opts) || "", /越出了工作目录/);
});

test("许多 cmd 调用与引号：判引号里的重定向不按调用数乘引号数扫", () => {
  const root = "E:/Projects/Work Tree";
  const opts = { platform: "win32" };
  const command = 'cmd /c echo "a" "b" "c" "d" "e" "f"\n'.repeat(6000);
  for (const [tier, check] of [
    ["严", c => screenCommand(c, root, opts)],
    ["审", c => screenAutoReview(c, { ...opts, workdir: root })],
    ["宽", c => screenLoose(c, opts)]
  ]) {
    const start = performance.now();
    assert.equal(check(command), null, tier);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 1000, `${tier}: ${command.length} 字符耗时 ${elapsed.toFixed(1)}ms`);
  }
});
