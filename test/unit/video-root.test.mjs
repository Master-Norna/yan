import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

test("视频换壳在换根后分别完成，同根仍共享任务", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yan-video-root-")),
    file = path.join(root, "clip.mp4"),
    a = path.join(root, "a"),
    b = path.join(root, "b"),
    pending = [];
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(file, "source-data");
  t.mock.method(childProcess, "execFile", (_exe, args, _options, done) => {
    fs.copyFileSync(file, args.at(-1));
    pending.push(() => done(null));
  });
  let cache = a;
  const video = require("../../server/video.js")({ cacheHome: () => cache, ffmpeg: () => "ffmpeg" });
  const get = () => video.playable({ method: "GET" }, file, "clip.mp4");
  const first = get(),
    same = get();
  cache = b;
  const second = get();
  assert.equal(pending.length, 2);
  pending.forEach(done => done());
  const [one, duplicate, two] = await Promise.all([first, same, second]);
  assert.equal(one, duplicate);
  assert.equal(path.dirname(one), a);
  assert.equal(path.dirname(two), b);
  assert.equal(fs.readFileSync(one, "utf8"), "source-data");
  assert.equal(fs.readFileSync(two, "utf8"), "source-data");
});
