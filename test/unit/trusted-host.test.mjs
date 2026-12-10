// Host 头只认本机桥接这个端口（防 DNS 重绑定）。http 的默认端口 80 按 RFC 在 Host 里省略，
// 浏览器打开 http://127.0.0.1/ 时发的是 `Host: 127.0.0.1`，逐字比 `127.0.0.1:80` 就对不上 → 每个请求 421、页面完全打不开。
import { test } from "node:test";
import assert from "node:assert/strict";
import { hostMatchesPort } from "../../server/http.js";

test("端口 80 时也认省略端口的主机名", () => {
  for (const host of ["127.0.0.1", "localhost"]) {
    assert.equal(hostMatchesPort(host, 80), true, `${host} 的默认端口会省略`);
    assert.equal(hostMatchesPort(`${host}:80`, 80), true, "显式写了 :80 的照旧认");
    assert.equal(hostMatchesPort(host.toUpperCase(), 80), true, "Host 大小写不敏感");
  }
});

test("别的端口不能省端口", () => {
  assert.equal(hostMatchesPort("127.0.0.1:8787", 8787), true);
  assert.equal(hostMatchesPort("localhost:8787", 8787), true);
  assert.equal(hostMatchesPort("127.0.0.1", 8787), false, "省了端口就不知道是不是这个端口");
  assert.equal(hostMatchesPort("localhost", 8787), false);
  assert.equal(hostMatchesPort("127.0.0.1:80", 8787), false);
  assert.equal(hostMatchesPort("127.0.0.1:8787", 80), false, "非 80 端口的 :8787 不算 80 的桥接");
});

test("别的主机名与坏 Host 一律不认", () => {
  const bad = [
    "",
    "example.com",
    "example.com:80",
    "example.com:8787",
    "127.0.0.1.nip.io:80",
    "localhost.example.com:80",
    "127.0.0.2:80",
    "[::1]:80",
    "127.0.0.1:8787:80",
    "127.0.0.1:80 "
  ];
  for (const host of bad) assert.equal(hostMatchesPort(host, 80), false, `「${host}」不该被认作本机桥接`);
  assert.equal(hostMatchesPort(undefined, 80), false, "没有 Host 头不能放行");
});

test("端口缺省或不成数时一概不认", () => {
  assert.equal(hostMatchesPort("127.0.0.1:0", 0), true, "端口 0 是显式写了端口的，验的是拼法不是端口本身");
  assert.equal(hostMatchesPort("127.0.0.1", undefined), false);
  assert.equal(hostMatchesPort("127.0.0.1", NaN), false);
  assert.equal(hostMatchesPort("127.0.0.1:8787", NaN), false);
});
