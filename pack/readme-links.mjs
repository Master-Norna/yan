// 便携包里的 README：包内只带 README 与 LICENSE，指向 docs/、assets/ 的相对链接与图片在本地打开时会断。
// 打包时把目标不在包内的相对链接换成 GitHub 上的地址（图片走 raw），包内确实存在的（README 互链、LICENSE）照留。
// 只认裸链接；README 里的链接没有 title，带空格的写法不在这里处理。
const GITHUB = "https://github.com/Master-Norna/yan";
const BLOB = `${GITHUB}/blob/main/`;
const RAW = `https://raw.githubusercontent.com/Master-Norna/yan/main/`;

/**
 * @param {string} text
 * @param {{ has?: (file: string) => boolean }} [options] has 判断某个相对路径是否在包内
 */
export function portableReadme(text, { has = () => false } = {}) {
  const rewrite = (target, raw) => {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target)) return target;
    const at = target.indexOf("#"),
      file = (at >= 0 ? target.slice(0, at) : target).replace(/^\.\//, ""),
      hash = at >= 0 ? target.slice(at) : "";
    if (!file || has(file)) return target;
    return `${raw ? RAW : BLOB}${file}${hash}`;
  };
  return text
    .replace(/(<img\b[^>]*\bsrc=")([^"]+)(")/g, (_, head, src, tail) => `${head}${rewrite(src, true)}${tail}`)
    .replace(/(!?\[[^\]]*\]\()([^)\s]+)(\))/g, (_, head, target, tail) => `${head}${rewrite(target, head.startsWith("!"))}${tail}`);
}
