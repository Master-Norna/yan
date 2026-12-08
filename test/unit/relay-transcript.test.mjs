// 文本转写（翻旧谈、撮要）里，回报也是 user 消息，说的却不是用户的话：照它各自的身份标，正文不丢。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("翻旧谈把回报标成它自己的身份，正文照读", () => {
  const f = load(["TOOLS", "store"]);
  f.store.conversations = [
    {
      id: "old",
      title: "旧谈",
      createdAt: "2026-12-08T08:00:00.000Z",
      updatedAt: "2026-12-08T10:00:00.000Z",
      messages: [
        { id: "u1", role: "user", content: "派活", timestamp: "2026-12-08T08:00:00.000Z" },
        {
          id: "u2",
          role: "user",
          content: "37 项检查通过",
          timestamp: "2026-12-08T09:00:00.000Z",
          relay: [{ step: "s1", title: "跑", ok: true }]
        },
        {
          id: "u3",
          role: "user",
          content: "到点了",
          timestamp: "2026-12-08T10:00:00.000Z",
          relay: [
            { step: "t1", title: "看 CI", ok: true, kind: "timer" },
            { step: "b1", title: "bg1", ok: true, kind: "bg" }
          ]
        }
      ]
    }
  ];
  const out = f.TOOLS.get("read_conversation").run({ title: "" }, { id: "old" }, { conversation: { id: "now" } });
  assert.match(out.content, /2\. 【帮手回报】37 项检查通过/);
  assert.match(out.content, /3\. 【候到点 · 后台回报】到点了/);
  assert.match(out.content, /1\. 【用户】派活/);
});

test("撮要转写里同一份身份名，普通消息照旧", () => {
  const f = load(["transcriptRoleName"]);
  assert.equal(f.transcriptRoleName({ role: "user", content: "问" }), "用户");
  assert.equal(f.transcriptRoleName({ role: "assistant", content: "答" }), "助手");
  assert.equal(f.transcriptRoleName({ role: "user", content: "报", relay: [{ step: "s", title: "活", ok: true }] }), "帮手回报");
  assert.equal(
    f.transcriptRoleName({ role: "user", content: "报", relay: [{ step: "s", title: "活", ok: true, kind: "bg" }] }),
    "后台回报"
  );
  assert.equal(
    f.transcriptRoleName({
      role: "user",
      content: "报",
      relay: [
        { step: "t", title: "候", ok: true, kind: "timer" },
        { step: "s", title: "活", ok: true }
      ]
    }),
    "候到点 · 帮手回报"
  );
});
