import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("游目新标签 MCP 返回错误时不关旧页", async () => {
  const calls = [],
    f = load([
      "stageRelease",
      `setup: calls => {
        stage.ws = {}; stage.current = 'old'; stage.pinned = {width: 960, height: 600};
        stage.tabs.set('old', {title:'old', url:'https://example.com/'});
        stageServer = () => '游目';
        mcpConfigs = () => ({'游目': {}});
        stageIdle = () => true;
        stageSend = async method => {
          calls.push(method);
          return {targetInfos:[{targetId:'old', type:'page', url:'https://example.com/'}]};
        };
        toast = () => {};
        bridge = async () => ({result:{isError:true}});
      }`
    ]);
  f.setup(calls);
  await f.stageRelease(true);
  assert.deepEqual(calls, ["Target.getTargets"]);
});
