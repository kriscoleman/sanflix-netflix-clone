const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");
const { catalog, queuedPhotos, shuffle, readRoute, routeURL } = require("../static/photo-library.js");

const photo = (id, relative_path, library_id = "one") => ({ id, relative_path, library_id });

test("Photos URLs round-trip folder paths, tags, search and the current image", () => {
  const route = { folder: JSON.stringify(["managed", "Côte & City", "Day #1"]), tag: "", search: "blue sky", photo: "one" };
  const url = routeURL("http://localhost/?layout=large#photo", route);
  assert.equal(url.hash, "");
  assert.equal(url.searchParams.get("folder"), "Côte & City/Day #1");
  assert.equal(url.searchParams.get("layout"), "large");
  assert.deepEqual(readRoute(url), route);
  assert.equal(routeURL(url, null).search, "?layout=large");
  assert.equal(readRoute("http://localhost/#movies"), null);
});

test("photo catalog lists direct files and immediate folders in each library", () => {
  const { roots } = catalog([
    photo("root", "Portrait.jpg"),
    photo("first", "Trips/Beach.jpg"),
    photo("nested", "Trips/Coast/Trees.jpg"),
    photo("other", "Trips/Train.jpg", "two"),
  ]);
  const library = roots.find(node => node.library === "one");
  const second = roots.find(node => node.library === "two");
  assert.deepEqual(library.photos.map(item => item.id), ["root"]);
  const [trips] = library.folders;
  assert.equal(trips.name, "Trips");
  assert.deepEqual(trips.photos.map(item => item.id), ["first"]);
  assert.equal(trips.folders[0].name, "Coast");
  assert.deepEqual(second.folders[0].items.map(item => item.id), ["other"]);
});

test("queue preserves selection order and deduplicates overlapping galleries", () => {
  const { roots, nodes } = catalog([
    photo("first", "Trips/Beach.jpg"), photo("nested", "Trips/Coast/Trees.jpg"), photo("last", "Zoo/Tiger.jpg"),
  ]);
  const [trips, zoo] = roots[0].folders;
  const queued = queuedPhotos(nodes, new Set([zoo.key, trips.folders[0].key, trips.key]));
  assert.deepEqual(queued.map(item => item.id), ["last", "nested", "first"]);
  assert.deepEqual(shuffle(queued).map(item => item.id).sort(), ["first", "last", "nested"]);
  assert.deepEqual(queued.map(item => item.id), ["last", "nested", "first"]);
});

test("returning through gallery folders restores each grid's scroll and gallery card", () => {
  const read = name => fs.readFileSync(path.resolve(__dirname, "..", name), "utf8");
  const { window } = new JSDOM(read("frontend/prebuilt/index.html"), {
    url: "http://localhost/#photo", runScripts: "outside-only",
  });
  try {
    window.eval(read("static/common.js"));
    window.Sanflix.requestJSON = async () => [];
    window.eval(read("static/photo-library.js"));
    const { document } = window;
    const host = document.getElementById("photos-albums");
    host.closest("#photos-section").classList.remove("hidden");
    const browser = window.SanflixPhotos.create(host, {});
    const photos = [
      photo("first", "Trips/Beach.jpg"), photo("nested", "Trips/Coast/Trees.jpg"),
      photo("other", "Hikes/Trail.jpg", "two"),
    ];
    const button = name => host.querySelector(`button[aria-label="Open gallery ${name}"]`);
    window.scrollY = 0;
    window.scrollTo = ({ top }) => { window.scrollY = top; };
    browser.render(photos, {});

    window.scrollY = 860;
    button("Trips").click();
    assert.equal(window.scrollY, 0);
    window.scrollY = 470;
    button("Coast").click();
    assert.equal(window.scrollY, 0);

    assert.equal(browser.back(), true);
    assert.equal(window.scrollY, 470);
    assert.equal(document.activeElement, button("Coast"));

    assert.equal(browser.back(), true);
    assert.equal(window.scrollY, 860);
    assert.equal(document.activeElement, button("Trips"));
    assert.ok(button("Hikes"), "Back returns to the original list across libraries");

    button("Trips").click();
    assert.equal(window.scrollY, 470);
    host.querySelector(".photo-breadcrumb button").click();
    assert.equal(window.scrollY, 860);
    assert.equal(document.activeElement, button("Trips"));
  } finally {
    window.close();
  }
});
