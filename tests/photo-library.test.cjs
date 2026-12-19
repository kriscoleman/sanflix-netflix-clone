const assert = require("node:assert/strict");
const test = require("node:test");
const { catalog, queuedPhotos, shuffle } = require("../static/photo-library.js");

const photo = (id, relative_path, library_id = "one") => ({ id, relative_path, library_id });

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
