// 在样式解析前把主题、印色与字体写到 <html> 上，避免暗色用户开页先看到一屏米白；正式逻辑仍在 support.js 的 applyAppearance
// 页面样式与脚本（app.css、support.js）都由桥接现拼。拿不到 app.css，这一页就不在桥接手里——双击 file:// 打开的、
// 别的静态服务托管的、在工作区里预览的——它接不上桥接，只挂「等候本机桥接」一页，指明去哪儿打开。
// 判据取「样式没送到」而不是协议：丢样式的情形不止一种，而它们该是同一页。
function showBridgeGate() {
  const html = document.documentElement;
  if (html.dataset.bridge === "waiting") return;
  html.dataset.bridge = "waiting";
  const style = document.createElement("style");
  style.textContent =
    'body>:not(#bridgeGate){display:none!important}body{margin:0}#bridgeGate{position:fixed;inset:0;display:grid;place-content:center;justify-items:center;gap:10px;background:#fbfaf6;color:#292724;font-family:"Noto Serif SC","Songti SC","STSong",serif;letter-spacing:.06em;text-align:center}#bridgeGate .seal{display:inline-grid;place-items:center;width:34px;height:34px;border:1px solid #9b5540;color:#9b5540;font-size:18px;transform:rotate(-3deg)}#bridgeGate h1{margin:8px 0 0;font-weight:500;font-size:22px}#bridgeGate p{margin:0;opacity:.6;font-size:13px}@media(prefers-color-scheme:dark){#bridgeGate{background:#201f1c;color:#e6e1d6}}';
  document.head.append(style);
}
// <link> 的 error 不冒泡，但能捕获；这一段在 <link rel="stylesheet" href="./app.css"> 之前跑，赶得上
addEventListener(
  "error",
  event => {
    if (event.target instanceof HTMLLinkElement && /\/app\.css(?:[?#]|$)/.test(event.target.href)) showBridgeGate();
  },
  true
);
if (location.protocol === "file:") showBridgeGate();
const bridgeGated = () => document.documentElement.dataset.bridge === "waiting";
(() => {
  // 头一回画好之前不露 index.html 里写死的初稿（见 styles/00-base.css 与 src/99-start.js）
  if (!bridgeGated()) document.documentElement.dataset.booting = "";
  try {
    const settings = JSON.parse(localStorage.getItem("yan-chat-v1") || "{}").settings || {},
      html = document.documentElement;
    const theme = settings.theme || "light",
      dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    const inkMotion = settings.inkMotion || "on",
      motionOff = inkMotion === "off" || (inkMotion === "system" && matchMedia("(prefers-reduced-motion: reduce)").matches);
    html.dataset.theme = dark ? "dark" : "light";
    // 时令：四季以四立为界（立春 2-4、立夏 5-5、立秋 8-7、立冬 11-7），纸色随季偏一丝；节气名与角上那一件见 src/12-season.js
    const now = new Date(),
      md = (now.getMonth() + 1) * 100 + now.getDate();
    html.dataset.season = md >= 1107 || md < 204 ? "winter" : md < 505 ? "spring" : md < 807 ? "summer" : "autumn";
    html.dataset.inkMotion = motionOff ? "off" : "on";
    if (settings.accent) html.style.setProperty("--accent", settings.accent);
    // 与 support.js 里的 FONT_STACKS 同一份表：--title 是读的字，--body 是界面的字
    const sans = '"Noto Sans SC","Microsoft YaHei UI",system-ui,sans-serif',
      serif = '"Noto Serif SC","Songti SC","STSong",serif',
      latinSans = 'system-ui,"Noto Sans SC","Microsoft YaHei UI",sans-serif',
      title = {
        sans,
        kai: '"Kaiti SC","KaiTi","STKaiti","楷体","AR PL UKai CN",serif',
        fangsong: '"Fangsong SC","FangSong","STFangsong","仿宋","AR PL UMing CN",serif',
        latin: 'Georgia,"Palatino Linotype",Palatino,"Times New Roman",' + serif
      }[settings.font];
    if (title) html.style.setProperty("--title", title);
    if (settings.font === "serif") html.style.setProperty("--body", serif);
    if (settings.font === "latin") html.style.setProperty("--body", latinSans);
    if (title || settings.font === "serif") html.dataset.font = settings.font;
    // 侧栏上次是收着的就先收着（宽屏才记；见 toggleSidebar），免得开页先展开再缩回去
    if (localStorage.getItem("yan-sidebar") === "collapsed" && innerWidth > 760) html.dataset.sidebar = "collapsed";
  } catch {}
})();
// 界面语言：设置里选的为准，没选过的随浏览器（中文系的用中文）。英文表只在要用时载入，赶在 support.js 之前（见 src/00-i18n.js）
(() => {
  let language = "";
  try {
    language = JSON.parse(localStorage.getItem("yan-chat-v1") || "{}").settings?.language || "";
  } catch {}
  if ((language || (/^zh/i.test(navigator.language || "") ? "zh" : "en")) !== "en" || location.protocol === "file:") return;
  document.documentElement.lang = "en";
  document.write('<script src="./i18n/en.js"></script>');
})();
