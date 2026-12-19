import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { parseWindowsProxy, parseMacProxy } = createRequire(import.meta.url)("../../server/platform.js");
const proxyUrl = addr => `http:${"//"}` + addr;

test("parseWindowsProxy：协议键不区分大小写，关闭或为空返回 null", () => {
  const upper = [
    "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
    "    ProxyEnable    REG_DWORD    0x1",
    "    ProxyServer    REG_SZ    HTTP=127.0.0.1:7891;HTTPS=127.0.0.1:7890",
    "    ProxyOverride    REG_SZ    *.local;192.168.*;<local>;corp.internal"
  ].join("\r\n");
  assert.deepEqual(parseWindowsProxy(upper), {
    HTTPS_PROXY: proxyUrl("127.0.0.1:7890"),
    HTTP_PROXY: proxyUrl("127.0.0.1:7891"),
    NO_PROXY: "localhost,127.0.0.1,::1,.local,corp.internal"
  });
  // 只配了一种协议或整串只有一个地址时，另一个变量回落到它
  const plain = "    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    127.0.0.1:7890\r\n";
  assert.deepEqual(parseWindowsProxy(plain), {
    HTTPS_PROXY: proxyUrl("127.0.0.1:7890"),
    HTTP_PROXY: proxyUrl("127.0.0.1:7890"),
    NO_PROXY: "localhost,127.0.0.1,::1"
  });
  const httpOnly = "    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    http=127.0.0.1:7891;socks=127.0.0.1:7892\r\n";
  assert.deepEqual(parseWindowsProxy(httpOnly), {
    HTTPS_PROXY: proxyUrl("127.0.0.1:7891"),
    HTTP_PROXY: proxyUrl("127.0.0.1:7891"),
    NO_PROXY: "localhost,127.0.0.1,::1"
  });
  const disabled = "    ProxyEnable    REG_DWORD    0x0\r\n    ProxyServer    REG_SZ    127.0.0.1:7890\r\n";
  assert.equal(parseWindowsProxy(disabled), null);
});

test("parseMacProxy：解析 scutil --proxy 的 HTTPS/HTTP 代理与例外列表", () => {
  const both = [
    "<dictionary> {",
    "  ExceptionsList : <array> {",
    "    0 : *.local",
    "    1 : 169.254/16",
    "    2 : corp.internal",
    "  }",
    "  HTTPEnable : 1",
    "  HTTPPort : 7891",
    "  HTTPProxy : 127.0.0.1",
    "  HTTPSEnable : 1",
    "  HTTPSPort : 7890",
    "  HTTPSProxy : 127.0.0.1",
    "}"
  ].join("\n");
  assert.deepEqual(parseMacProxy(both), {
    HTTPS_PROXY: proxyUrl("127.0.0.1:7890"),
    HTTP_PROXY: proxyUrl("127.0.0.1:7891"),
    NO_PROXY: "localhost,127.0.0.1,::1,.local,corp.internal"
  });

  const httpOnly = ["<dictionary> {", "  HTTPEnable : 1", "  HTTPPort : 8080", "  HTTPProxy : ::1", "  HTTPSEnable : 0", "}"].join("\n");
  assert.deepEqual(parseMacProxy(httpOnly), {
    HTTPS_PROXY: proxyUrl("[::1]:8080"),
    HTTP_PROXY: proxyUrl("[::1]:8080"),
    NO_PROXY: "localhost,127.0.0.1,::1"
  });

  const off = "<dictionary> {\n  HTTPEnable : 0\n  HTTPSEnable : 0\n}\n";
  assert.equal(parseMacProxy(off), null);
});
