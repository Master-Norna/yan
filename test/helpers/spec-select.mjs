// 运行器的用例选择：显式给了名字却一个文件都没匹配，多半是拼错（或把单测、手跑脚本的名字当成了用例名）。
// 这一步只认文件名，不认排除表：bridge-security、sandbox-replay 这类另有跑法的也算「选中」，
// 是否真跑由运行器按排除表与单独分支处理。
/** @param {string[]} files @param {string[]} only */
export function selectSpecFiles(files, only) {
  const matched = only.length ? files.filter(file => only.some(name => file.includes(name))) : files;
  const unknown = only.filter(name => !files.some(file => file.includes(name)));
  return { matched, unknown };
}
