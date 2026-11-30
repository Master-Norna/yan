// 言 · 对话引擎 · 检查点：一答头一回动手改文件（写、改、跑指令、下载、作画）之前，请桥接把它的目录此刻的样子记下
// （见 server/checkpoints.js），这一答上记 checkpoint；回复动作里多一枚「退回」，把目录退回到这一答开工前。
// 只管目录里的文件：指令写到目录之外的、MCP 改的远端退不了——这不是后悔药，是本地文件的一道底。
// 只记行（绑了目录）的：言落在卷宗里，卷宗是几段对话与人共用的，退回一答就把别处后来放进去的一并删了，且聊天里本没多少改动可退
// 退过之后接着问，下一问的开头注明退过（见 rewindNotes）：不然模型以为它先前写下的还在
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
/** @type {Map<string, Promise<void>>} */
const checkpointing = new Map();
/** @type {Set<string>} 正在退回的对话：退完之前不开新的一答，不然刚写下的又被退掉（见 prepareTurn、wakeWithReports） */
const rewinding = new Set();
const REWIND_SHOWN = 12;
// 两处目录相交：同一处，或一处就在另一处里头（Windows 路径不分大小写，反斜杠与正斜杠同看）。
// 退回按整片目录恢复（见 server/checkpoints.js），同目录、上层、下层的另一段对话在写，都会被它盖掉
/** @param {string} a @param {string} b */
function dirsOverlap(a, b) {
  const norm = dir =>
    String(dir || "")
      .replace(/\\/g, "/")
      .replace(/\/+$/, "")
      .toLowerCase();
  const x = norm(a),
    y = norm(b);
  return !!x && !!y && (x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`));
}
// 这个目录上还有别处在写：另一段对话正作答、帮手在做，或正退回。退回按整片目录恢复，一处忙就整片别动
/** @param {string} root @param {string} exceptId */
function rootBusyElsewhere(root, exceptId) {
  return store.conversations.some(c => c.id !== exceptId && dirsOverlap(workRoot(c), root) && workdirLocked(c));
}
// 这个目录正被别的对话退回：此刻开工写下的，退回时会连同一起盖掉
/** @param {string} root @param {string} exceptId */
function rootRewinding(root, exceptId) {
  return store.conversations.some(c => c.id !== exceptId && dirsOverlap(workRoot(c), root) && rewinding.has(c.id));
}
// 这段此刻开工写下的会被退回盖掉：它自己在退，或别的对话正退回相交的目录。开一答的两处（prepareTurn、wakeWithReports）都看这一句
/** @param {Conversation} c */
function rewindingOver(c) {
  return rewinding.has(c.id) || (isWork(c) && rootRewinding(workRoot(c), c.id));
}
/** 动手前必须成功建立文件检查点：失败就拒绝执行本地写入，避免误以为可以退回；只读指令不必来这一趟（见 00-registry.js），目录不在时交回可照做的说明 @param {ToolContext} ctx */
function checkpointBefore({ conversation, assistant }) {
  const root = isWork(conversation) && workRoot(conversation);
  if (!root || assistant.checkpoint) return Promise.resolve();
  const scope = bootstrap.store;
  if (!checkpointing.has(assistant.id))
    checkpointing.set(
      assistant.id,
      storeBridge(
        "/api/checkpoint/take",
        { root, conversation: conversation.id, answer: assistant.id },
        AbortSignal.timeout(600000),
        "storeRoot"
      )
        .then(done => {
          // 拍摄时这段对话已被删：册没有落下，别在消息上记一笔（日后退回会说「检查点已不在」）
          if (done.discarded) throw Error("对话已删除，不能继续执行后续文件操作");
          assistant.checkpoint = { root, at: now(), files: done.files };
          markDirty(conversation.id);
        })
        .catch(error => {
          const why = String(error.message || error);
          // 目录不在（改了名、搬走了、外接盘没挂上）：桥接拍不了任何东西，也没有可退的。
          // 写操作仍然拒绝，但把可照做的那句话交出去——重新发送这一问会重建目录
          if (/目录不在/.test(why)) throw Error("工作目录已不存在：重新发送这一问即可重建，或另起对话");
          throw Error(`文件检查点未能建立：${why}`);
        })
        .finally(() => {
          if (scope === bootstrap.store) checkpointing.delete(assistant.id);
        })
    );
  return checkpointing.get(assistant.id) || Promise.resolve();
}
// 「退回」：先问桥接要动哪几件，摆给人看，点了才动。此后的改动（别的几答的、人手改的）一并退掉，都列在里头
/** @param {Conversation} c @param {Message} message */
async function rewindAnswer(c, message) {
  const point = message.checkpoint,
    scope = bootstrap.store;
  if (!point) return;
  if (workdirLocked(c) || rootBusyElsewhere(point.root, c.id)) return toast(t("作答中，稍后再退"));
  const key = { root: point.root, conversation: c.id, answer: message.id };
  /** @type {{ path: string, kind: "changed"|"removed"|"added" }[]} */
  let changes, version;
  try {
    ({ changes, version } = await storeBridge("/api/checkpoint/diff", key, AbortSignal.timeout(300000), "storeRoot"));
  } catch (error) {
    return toast(t`检查点读不出：${bridgeErrorText(String(error.message || error)).slice(0, 80)}`);
  }
  if (!changes.length) return toast(t("目录与这一答开工前一样，无须退回"));
  const word = { changed: t("改回"), removed: t("补回"), added: t("删去") },
    lines = changes.slice(0, REWIND_SHOWN).map(change => `${word[change.kind]}　${change.path}`),
    more = changes.length > REWIND_SHOWN ? `\n${t`…另有 ${changes.length - REWIND_SHOWN} 件`}` : "";
  const ok = await askConfirm({
    title: t("退回到这一答开工前？"),
    body: t`${point.root} 里 ${changes.length} 件回到那一刻的样子，此后的改动（连同手改的）一并退掉：\n${lines.join("\n")}${more}`,
    ok: t("退回")
  });
  if (!ok || scope !== bootstrap.store) return;
  if (workdirLocked(c) || rootBusyElsewhere(point.root, c.id)) return toast(t("作答中，稍后再退"));
  if (leaseClaims.has(c.id)) return toast(t("作答中，稍后再退"));
  rewinding.add(c.id);
  try {
    if (!(await claimConversation(c.id, point.root, true))) return toast(t("作答中，稍后再退"));
    if (scope !== bootstrap.store) return;
    if (rootBusyElsewhere(point.root, c.id)) return toast(t("作答中，稍后再退"));
    const done = await storeBridge("/api/checkpoint/restore", { ...key, version }, AbortSignal.timeout(600000), "storeRoot");
    message.rewound = [
      ...(message.rewound || []),
      { at: now(), restored: done.restored, removed: done.removed, failed: done.failed.length }
    ];
    markDirty(c.id);
    saveStore();
    if (currentId === c.id && view === "chat") renderConversation(false);
    void refreshArchive();
    toast(
      done.failed.length
        ? t`退回了 ${done.restored + done.removed} 件，${done.failed.length} 件没能动：${done.failed[0]}`
        : t`已退回：改回、补回 ${done.restored} 件，删去 ${done.removed} 件`
    );
  } catch (error) {
    toast(t`未能退回：${bridgeErrorText(String(error.message || error)).slice(0, 80)}`);
  } finally {
    if (scope === bootstrap.store) {
      rewinding.delete(c.id);
      const lease = leaseScopes.get(c.id);
      if (lease?.rewind) leaseScopes.set(c.id, { root: lease.root, rewind: false });
      void syncLeases();
    }
  }
}
// 退过的几回，按时刻排：退回之后的头一问冠上一句（与上一答的行迹同一个放法，见 historyForApi）。时刻定了句子就定了，前文不会因此改写
/** @param {Message[]} source @returns {{ at: string, text: string }[]} */
function rewindNotes(source) {
  return source
    .flatMap((m, index) => {
      if (m.role !== "assistant" || !m.rewound?.length) return [];
      const asked = String(source.slice(0, index).findLast(item => item.role === "user")?.content || "")
        .replace(/\s+/g, " ")
        .slice(0, 40);
      return m.rewound.map(r => ({
        at: r.at,
        text: r.failed
          ? t`［用户尝试把目录退回到回答「${asked}」那一答开工前（改回、补回 ${r.restored} 件，删去 ${r.removed} 件，${r.failed} 件失败）：仅部分恢复，请重新核对当前文件］`
          : t`［用户已把目录里的文件退回到回答「${asked}」那一答开工前（改回、补回 ${r.restored} 件，删去 ${r.removed} 件）：那一答及其后写下的改动都已不在］`
      }));
    })
    .sort((a, b) => (a.at < b.at ? -1 : 1));
}
