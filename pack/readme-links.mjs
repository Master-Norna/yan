// 便携包里的 README：包内只带 README 与 LICENSE，指向 docs/、assets/ 的相对链接与图片在本地打开时会断。
// 打包时把目标不在包内的相对链接换成 GitHub 上的地址（图片走 raw），包内确实存在的（README 互链、LICENSE）照留。
// Markdown 的链接与图片之外，README 里还用 HTML 写徽标与题头：<a href> 是文档页，<img>/<source> 的 src、srcset 是图，
// 都要一起换——只认 Markdown 的写法时，包内那几处 HTML 链接仍然断着。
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
  // srcset 里可以写几个候选，逗号分开，每个后面还可能跟着 1x/2x 或宽度；只换其中的地址，别动那些说明
  const rewriteSrcset = value =>
    value
      .split(",")
      .map(part => {
        const match = /^(\s*)(\S+)([\s\S]*)$/.exec(part);
        return match ? `${match[1]}${rewrite(match[2], true)}${match[3]}` : part;
      })
      .join(",");
  return text
    .replace(/(<a\b[^>]*?\bhref=)(["'])(.*?)\2/gis, (_, head, quote, target) => `${head}${quote}${rewrite(target, false)}${quote}`)
    .replace(
      /(<(?:img|source)\b[^>]*?\bsrc=)(["'])(.*?)\2/gis,
      (_, head, quote, target) => `${head}${quote}${rewrite(target, true)}${quote}`
    )
    .replace(
      /(<(?:img|source)\b[^>]*?\bsrcset=)(["'])(.*?)\2/gis,
      (_, head, quote, value) => `${head}${quote}${rewriteSrcset(value)}${quote}`
    )
    .replace(/(!?\[[^\]]*\]\()([^)\s]+)(\))/g, (_, head, target, tail) => `${head}${rewrite(target, head.startsWith("!"))}${tail}`);
}
