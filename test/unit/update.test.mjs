import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { selectRelease } = createRequire(import.meta.url)("../../server/update.js");
const name = "yan-1.10.0-win-x64.zip";
const url = "https://github.com/Master-Norna/yan/releases/download/v1.10.0/" + name;
const release = {
  tag_name: "v1.10.0",
  draft: false,
  prerelease: false,
  assets: [{ name, state: "uploaded", browser_download_url: url }]
};

test("更新只比较正式发布版本，按数字而非字符串排序", () => {
  assert.deepEqual(selectRelease("1.9.9", release, "win32", "x64"), { status: "available", version: "1.10.0", name, url });
  assert.equal(selectRelease("1.10.0", release, "win32", "x64").status, "current");
  assert.equal(selectRelease("2.0.0", release, "win32", "x64").status, "current");
  assert.throws(() => selectRelease("1.9.9", { ...release, draft: true }, "win32", "x64"));
  assert.throws(() => selectRelease("1.9.9", { ...release, prerelease: true }, "win32", "x64"));
  assert.throws(() => selectRelease("1.9.9", { ...release, tag_name: "main" }, "win32", "x64"));
});

test("更新只取当前平台正式 ZIP，不取源码、其他平台或任意地址", () => {
  assert.equal(selectRelease("1.9.9", release, "darwin", "arm64").status, "unavailable");
  assert.equal(selectRelease("1.9.9", release, "linux", "x64").status, "unavailable");
  assert.equal(selectRelease("1.9.9", { ...release, assets: [] }, "win32", "x64").status, "unavailable");
  assert.equal(
    selectRelease(
      "1.9.9",
      { ...release, assets: [{ name, state: "uploaded", browser_download_url: "https://example.com/a.zip" }] },
      "win32",
      "x64"
    ).status,
    "unavailable"
  );
  const macName = "yan-1.10.0-mac-arm64.zip",
    macUrl = "https://github.com/Master-Norna/yan/releases/download/v1.10.0/" + macName;
  assert.equal(
    selectRelease("1.9.9", { ...release, assets: [{ name: macName, state: "uploaded", browser_download_url: macUrl }] }, "darwin", "arm64")
      .url,
    macUrl
  );
});
