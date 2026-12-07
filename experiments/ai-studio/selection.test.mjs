import assert from "node:assert/strict";
import test from "node:test";
import { compileBatchToPenpotJs, findNamedLayers } from "./server.mjs";

function runBatch(ops, { pageId = "page", removeChild = false, ids = ["root"] } = {}) {
  const child = { id: "child", name: "Shared name" };
  const outside = { id: "outside", name: "Shared name" };
  const root = { id: "root", children: removeChild ? [] : [child] };
  const shapes = new Map([root, child, outside].map((shape) => [shape.id, shape]));
  const penpot = { currentPage: { id: pageId, getShapeById: (id) => shapes.get(id) } };
  const code = compileBatchToPenpotJs(ops, {}, { pageId: "page", ids });
  const result = new Function("penpot", code)(penpot);
  return { root, child, outside, result };
}

test("Updates a selected group's descendant and blocks writes outside the group", () => {
  const { child, outside, result } = runBatch([
    { op: "update", id: "child", name: "Updated" },
    { op: "update", id: "outside", name: "Unexpected change" },
    { op: "board" },
    { op: "delete", id: "child" },
  ]);
  assert.equal(child.name, "Updated");
  assert.equal(outside.name, "Shared name");
  assert.equal(result.count, 1);
  assert.equal(result.blocked, 3);
});

test("Updates both attached roots and rejects another independent layer", () => {
  const { root, outside, child, result } = runBatch([
    { op: "update", id: "root", name: "First" },
    { op: "update", id: "outside", name: "Second" },
    { op: "update", id: "child", name: "Unexpected change" },
  ], { ids: ["root", "outside"], removeChild: true });
  assert.equal(root.name, "First");
  assert.equal(outside.name, "Second");
  assert.equal(child.name, "Shared name");
  assert.equal(result.count, 2);
  assert.equal(result.blocked, 1);
});

test("Rejects the batch when the active page changes", () => {
  assert.throws(() => runBatch([], { pageId: "other" }), /active Penpot page has changed/);
});

test("Blocks a previously selected group's child after it has been moved out", () => {
  const { child, result } = runBatch([{ op: "update", id: "child", name: "Updated" }], {
    removeChild: true,
  });
  assert.equal(child.name, "Shared name");
  assert.equal(result.blocked, 1);
});


test("Finds a named nested layer with its containing board and group", () => {
  const target = { id: "target", name: "Stop Button" };
  const group = { name: "Controls", children: [target] };
  const board = { name: "Radio", children: [...Array.from({ length: 20 }, () => ({ name: "Unrelated" })), group] };
  assert.deepEqual(findNamedLayers([board], "change stop button to a gradient"), [
    { shape: target, parents: ["Radio", "Controls"] },
  ]);
});

test("Writes an editable horizontal two-color gradient to the selected layer", () => {
  const { child, outside, result } = runBatch([
    { op: "update", id: "child", gradient: ["#FF0000", "#0000FF"] },
  ]);
  const gradient = child.fills[0].fillColorGradient;
  assert.equal(gradient.type, "linear");
  assert.equal(gradient.startY, gradient.endY);
  assert.deepEqual(gradient.stops, [
    { color: "#FF0000", offset: 0, opacity: 1 },
    { color: "#0000FF", offset: 1, opacity: 1 },
  ]);
  assert.equal(outside.fills, undefined);
  assert.equal(result.count, 1);
});
