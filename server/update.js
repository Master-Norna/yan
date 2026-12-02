// 言 · 更新：只认本仓库已正式发布的便携包，不跟踪源码分支。
"use strict";
const { jsonRoute, requestSignal } = require("./http.js");
const { fetchPublicResponse, readLimitedBytes } = require("./web.js");

const RELEASES = "https://github.com/Master-Norna/yan/releases";
const LATEST = "https://api.github.com/repos/Master-Norna/yan/releases/latest";

function versionParts(value) {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(String(value || ""));
  return match ? match.slice(1).map(BigInt) : null;
}
function targetFor(platform, arch) {
  return platform === "win32" && arch === "x64" ? "win-x64" : platform === "darwin" && arch === "arm64" ? "mac-arm64" : "";
}
function selectRelease(current, release, platform, arch) {
  const installed = versionParts(current),
    latest = versionParts(release?.tag_name);
  if (!installed || !latest || release.draft !== false || release.prerelease !== false) throw Error("无法识别正式发布版本");
  const version = latest.join(".");
  const difference = latest.findIndex((part, i) => part !== installed[i]);
  if (difference < 0 || latest[difference] < installed[difference]) return { status: "current", version };
  const target = targetFor(platform, arch);
  if (!target) return { status: "unavailable", version };
  const name = `yan-${version}-${target}.zip`,
    url = `${RELEASES}/download/${release.tag_name}/${name}`;
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const asset = assets.find(asset => asset?.name === name && asset.state === "uploaded" && asset.browser_download_url === url);
  return asset ? { status: "available", version, name, url } : { status: "unavailable", version };
}

function routes(version) {
  return {
    "POST /api/update/check": jsonRoute(async (_body, _req, res) => {
      const { response } = await fetchPublicResponse(LATEST, {
        headers: { Accept: "application/vnd.github+json" },
        signal: requestSignal(res)
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw Error(`检查更新失败（${response.status}）`);
      }
      const { buffer, truncated } = await readLimitedBytes(response, 1024 * 1024);
      if (truncated) throw Error("发布信息过长");
      return selectRelease(version, JSON.parse(buffer.toString("utf8")), process.platform, process.arch);
    })
  };
}
module.exports = { routes, selectRelease };
