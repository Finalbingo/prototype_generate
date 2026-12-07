import assert from "node:assert/strict";
import test from "node:test";
import { streamModelLines } from "./server.mjs";

test("Applies the thinking setting to official GLM requests in fast mode", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return new Response(
      'data: {"choices":[{"delta":{"content":"Ready"}}]}\n\ndata: [DONE]\n\n',
      { headers: { "Content-Type": "text/event-stream" } }
    );
  });

  const config = {
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    apiKey: "test",
    model: "glm-5.3-flash",
  };
  const output = [];
  const progress = [];
  await streamModelLines({ ...config, fastMode: true }, [], undefined,
    (line) => output.push(line), (message) => progress.push(message));
  await streamModelLines({ ...config, fastMode: false }, [], undefined, () => {});

  assert.deepEqual(requests[0].thinking, { type: "disabled" });
  assert.equal(requests[1].thinking, undefined);
  assert.deepEqual(output, ["Ready"]);
  assert.equal(progress.length, 1);
});
