const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { JSDOM } = require("jsdom");
const flush = () => new Promise(setImmediate);

test("upscale control queues the selected audio track and switches only when requested", async t => {
  const { window } = new JSDOM('<button><span data-upscale-label></span></button><p></p>', {
    url: "http://localhost", runScripts: "outside-only",
  });
  t.after(() => window.close());
  const requests = [];
  let timer, status = { status: "not_started" }, played, switchedBack = false;
  window.setTimeout = callback => { timer = callback; };
  window.clearTimeout = () => { timer = null; };
  window.Sanflix = { async requestJSON(url, options) {
    requests.push({ url, method: options?.method });
    return options?.method === "POST" ? { status: "queued" } : status;
  } };
  window.eval(fs.readFileSync(path.resolve(__dirname, "../static/upscale.js"), "utf8"));
  const button = window.document.querySelector("button");
  const message = window.document.querySelector("p");
  const control = window.SanflixUpscale.create(button, message);
  control.set({
    id: "episode", audio: 2, variant: { width: 1920, height: 1080 },
    play: playlist => { played = playlist; control.setActive(true); },
    original: () => { switchedBack = true; control.setActive(false); },
  });
  await flush();
  button.click();
  await flush();
  assert.deepEqual(requests[1], { url: "/api/hls/start/episode?upscale=1080&audio=2", method: "POST" });
  assert.equal(button.disabled, true);
  assert.equal(message.textContent, "Upscaling is queued.");
  status = { status: "ready", playlist: "/hls/episode/upscale-1080-v1/audio-2/playlist.m3u8" };
  await timer();
  assert.equal(button.disabled, false);
  assert.equal(played, undefined);
  button.click();
  assert.equal(played, status.playlist);
  assert.equal(button.getAttribute("aria-label"), "Switch to original");
  button.click();
  assert.equal(switchedBack, true);
});
