// 运行器的用例选择：显式给了名字却一个可跑的用例都没选中，多半是拼错（或点到了骨架、假服务、手跑脚本）。
// 这里分三样交回运行器：matched 是文件名匹配到的全部；runnable 只留套件里真会跑的用例；
// manual 是 sandbox-replay 这类要另起真实对话手跑的脚本（bridge-security 另有单独入口，由运行器看 matched）。
const SKELETONS = new Set(["run.mjs", "lib.mjs", "fake-llm.mjs", "fake-mcp.mjs"]);
const MANUAL = new Set(["sandbox-replay.mjs"]);

/** @param {string[]} files @param {string[]} only */
export function selectSpecFiles(files, only) {
  const matched = only.length ? files.filter(file => only.some(name => file.includes(name))) : files;
  const unknown = only.filter(name => !files.some(file => file.includes(name)));
  const runnable = matched.filter(file => !SKELETONS.has(file) && !MANUAL.has(file) && file !== "bridge-security.mjs");
  const manual = matched.filter(file => MANUAL.has(file));
  return { matched, runnable, unknown, manual };
}

// 分片在筛选之后做：序号从 1 起（第零项留给桥接安全用例），按排序后的位置轮流分配。
// 显式给了名字时，名字落在别的分片里就会筛成空——那不是「没有用例可跑」，运行器要据此报错。
/** @param {string[]} runnable @param {number} index @param {number} count */
export function shardSpecFiles(runnable, index, count) {
  return runnable
    .slice()
    .sort()
    .filter((_, i) => (i + 1) % count === index - 1);
}
