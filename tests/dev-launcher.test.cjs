const assert = require("node:assert/strict");
const http = require("node:http");
const test = require("node:test");
const { serverUrl, waitForBackend } = require("../scripts/dev.cjs");

test("launcher URLs use the backend's address family", () => {
  assert.equal(serverUrl("127.0.0.1", 5100), "http://127.0.0.1:5100");
  assert.equal(serverUrl("0.0.0.0", 5101), "http://127.0.0.1:5101");
  assert.equal(serverUrl("::1", 5102), "http://[::1]:5102");
  assert.equal(serverUrl("::", 5103), "http://[::1]:5103");
});

test("launcher readiness requires a Sanflix API response", async (t) => {
  let reply;
  const paths = [];
  const listener = http.createServer((request, response) => {
    paths.push(request.url);
    response.writeHead(reply.status, reply.headers);
    response.end();
  });
  t.after(() => new Promise((resolve) => listener.close(resolve)));
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const url = serverUrl("127.0.0.1", listener.address().port);
  const json = { Server: "sanflix", "Content-Type": "application/json" };

  for (const [status, headers, ready] of [
    [404, { "Content-Type": "text/html" }, false],
    [200, { Server: "sanflix", "Content-Type": "text/html" }, false],
    [200, { "Content-Type": "application/json" }, false],
    [200, json, true],
    [401, json, true],
  ]) {
    reply = { status, headers };
    assert.equal(await waitForBackend(url, 0), ready);
  }
  assert.deepEqual(paths, Array(5).fill("/api/network"));
});
