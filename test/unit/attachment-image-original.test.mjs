import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("图片原件留存，模型只收适配后的字节", async () => {
  const f = load([
    "ingestFile",
    "messageForApi",
    `setup: (adapt, put, get) => {
      sendableImage = adapt; putAttachment = put; attachmentBody = get;
      readFile = async file => "data:image/jpeg;base64," + Buffer.from(await file.arrayBuffer()).toString("base64");
    }`
  ]);
  const original = new File(["original"], "图片.bmp", { type: "image/bmp" }),
    adapted = new File(["adapted"], "图片.jpg", { type: "image/jpeg" });
  let stored;
  f.setup(
    async () => adapted,
    async (record, body) => {
      stored = { record, body };
    },
    async () => stored.body
  );
  const metadata = await f.ingestFile(original);
  assert.equal(metadata.name, original.name);
  assert.equal(metadata.size, original.size);
  assert.equal(metadata.modelImage, true);
  assert.equal(stored.body, original);
  assert.equal(await stored.body.text(), "original");
  const entry = await f.messageForApi({ role: "user", content: "看图", attachments: [metadata] }, true, 4000, true);
  const image = entry.content.find(part => part.type === "image_url");
  assert.equal(image.image_url.url, "data:image/jpeg;base64,YWRhcHRlZA==");
});
