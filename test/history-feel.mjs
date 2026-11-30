// 侧栏的两处手感：目录组的「＋」新建过之后，翻页不再粘着那个目录；删了组里最新的一段，组仍停在原处，不随余下几段的时刻往下挪
import { connect, check, sleep, PAGE, WORK } from "./lib.mjs";
// 同一天的固定时刻，避免减分钟后跨过午夜、落到不同日期桶。
const at = minutes => {
  const date = new Date();
  date.setHours(12, 30 - minutes, 0, 0);
  return date.toISOString();
};
const conversation = (id, title, updatedAt, workdir = "") => ({
  id,
  title,
  createdAt: updatedAt,
  updatedAt,
  workdir,
  forks: [],
  threads: [],
  messages: [{ id: `${id}-u`, role: "user", content: title, timestamp: updatedAt }]
});
// 目录组里最新的一段（5 分钟前）比散着的那段（10 分钟前）新，组里另一段（20 分钟前）比它旧
for (const c of [
  conversation("w-new", "组里最新", at(5), WORK),
  conversation("w-old", "组里旧的", at(20), WORK),
  conversation("loose", "散着的", at(10))
])
  await fetch(PAGE + "api/chats/save", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ savedAt: Date.now(), conversation: c })
  });
const { send, evalJs, waitFor, shot, close } = await connect();
await send("Page.navigate", { url: PAGE });
await waitFor(`!!document.querySelector('[data-conversation="loose"]')`, 10000);
const order = () =>
  evalJs(
    `[...document.querySelectorAll("#history .history-repo-group, #history > * > .history-item, #history .history-item:not(.history-repo-group .history-item)")].map(n => n.dataset.repo ? "组" : n.dataset.conversation).join(",")`
  );
// 侧栏顶上的标识即当前的态（设计稿/156 丙）；标签页图标是衬纸的一笔言（157 乙）
check(
  "the sidebar's mark is the brush 言 and the tab icon a papered one",
  await evalJs(
    `(m => m.dataset.mode === "chat" && !!m.querySelector("svg.brush path.zhu") && document.querySelector('link[rel="icon"]').href.startsWith("data:image/svg+xml"))(document.querySelector("#brandMark"))`
  )
);
await evalJs(`document.querySelector("#collapseSidebar").click(); true`);
await sleep(500);
check(
  "collapsed, the mark stays on the icon column and the › hides under it",
  await evalJs(
    `(() => { const m = document.querySelector("#brandMark").getBoundingClientRect(), i = document.querySelector("#newChat .rail-icon").getBoundingClientRect(); return Math.abs(m.left + m.width / 2 - (i.left + i.width / 2)) < 1.5 && getComputedStyle(document.querySelector("#collapseSidebar")).opacity === "0"; })()`
  )
);
await shot("history-feel-collapsed.png");
await evalJs(`document.querySelector("#collapseSidebar").click(); true`);
await sleep(500);
await shot("history-feel-sidebar.png");
check("the directory group sits above the older loose chat", (await order()) === "组,loose", await order());

// 目录的「＋」：欢迎页绑着这个目录；再点翻页，不再绑
await evalJs(`document.querySelector('#history [data-history-workdir]').click(); true`);
await sleep(200);
check("the group's ＋ opens a page bound to its directory", (await evalJs(`__yanState().settings.pendingWorkdir`)) === WORK);
await evalJs(`document.querySelector("#newChat").click(); true`);
await sleep(200);
check(
  "a new page after that is no longer bound",
  (await evalJs(`(__yanState().settings.pendingWorkdir || "") + "|" + document.querySelector("#welcomeMode").textContent`)) === "|对谈"
);

// 后台推进组内对话时把正在改名的组向上挪；键盘要仍能提交，而非仅看见草稿还在。
const repo = `document.querySelector("#history [data-repo]")`;
const loose = `document.querySelector('#history [data-conversation="loose"]')`;
const editor = `${repo}?.querySelector(".group-rename")`;
const paintAt = async stamp =>
  evalJs(`(() => {
    __yanState().conversations.find(c => c.id === "w-new").updatedAt = ${JSON.stringify(stamp)};
    const search = document.querySelector("#historySearch");
    search.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
await paintAt(at(15));
await waitFor(`${loose}.nextElementSibling === ${repo}`, 5000);
await evalJs(`document.querySelector("#history [data-repo-menu]").click(); true`);
await waitFor(`!!document.querySelector('.chip-pop [data-menu="rename"]')`, 5000);
await evalJs(`document.querySelector('.chip-pop [data-menu="rename"]').click(); true`);
await waitFor(`!!${editor} && document.activeElement === ${editor}`, 5000);
await send("Input.insertText", { text: "重排之后仍能提交" });
await evalJs(`(${editor}).setSelectionRange(1, 3); true`);
await paintAt(at(1));
await waitFor(`${repo}.nextElementSibling === ${loose}`, 5000);
check(
  "moving the directory group keeps the focused editor, draft and selection",
  await evalJs(
    `(i => i === document.activeElement && i.value === "重排之后仍能提交" && i.selectionStart === 1 && i.selectionEnd === 3)(${editor})`
  )
);
const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
await send("Input.dispatchKeyEvent", { type: "keyDown", ...enter, text: "\r" });
await send("Input.dispatchKeyEvent", { type: "keyUp", ...enter });
check(
  "pressing Enter after the move commits the group name",
  await evalJs(`!${editor} && __yanState().settings.workdirNames?.[${JSON.stringify(WORK)}] === "重排之后仍能提交"`)
);
await paintAt(at(5));

// 删组里最新的一段：组仍在散着的那段之上
await evalJs(`document.querySelector('[data-conversation="w-new"] [data-history-action="menu"]').click(); true`);
await sleep(150);
await evalJs(`document.querySelector('.chip-pop [data-menu="delete"]').click(); true`);
await sleep(150);
await evalJs(`document.querySelector("#confirmOk").click(); true`);
await waitFor(`!document.querySelector('[data-conversation="w-new"]')`, 5000);
check("deleting the group's newest chat leaves the group where it was", (await order()) === "组,loose", await order());
// 组删空了，记下的时刻一并忘掉
await evalJs(`document.querySelector('[data-conversation="w-old"] [data-history-action="menu"]').click(); true`);
await sleep(150);
await evalJs(`document.querySelector('.chip-pop [data-menu="delete"]').click(); true`);
await sleep(150);
await evalJs(`document.querySelector("#confirmOk").click(); true`);
await waitFor(`!document.querySelector('[data-conversation="w-old"]')`, 5000);
check(
  "an emptied group forgets its held time",
  await evalJs(`!Object.keys(__yanState().settings.groupAt || {}).length && !document.querySelector("#history .history-repo-group")`)
);
close();
