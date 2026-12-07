import assert from "node:assert/strict";
import test from "node:test";
import { applyPrototypeLinks } from "./interactions.mjs";
import { compileBatchToPenpotJs } from "./server.mjs";

function fixture() {
  const shapes = [];
  function make(type) {
    const shape = {
      id: String(shapes.length + 1), type, children: [], interactions: [],
      resize() {}, appendChild(child) { this.children.push(child); },
      addInteraction(trigger, action) { this.interactions.push({ trigger, action }); },
    };
    shapes.push(shape);
    return shape;
  }
  const page = { root: { children: [] }, getShapeById: (id) => shapes.find((shape) => shape.id === id) };
  const penpot = {
    currentPage: page,
    createBoard() {
      const board = make("board");
      page.root.children.push(board);
      return board;
    },
    createRectangle: () => make("rectangle"),
  };
  const batch = (ops, boards = {}) => new Function("penpot", compileBatchToPenpotJs(ops, boards))(penpot);
  const first = batch([{ op: "board", name: "Scan", id: "scan" }]);
  const second = batch([{ op: "rect", name: "Stop", id: "stop", parent: "scan" }], first.createdBoards);
  const third = batch([{ op: "board", name: "List", id: "list" }, { op: "rect", name: "Stop", id: "other", parent: "list" }]);
  const references = { ...second.createdLayers, ...third.createdLayers, list: third.createdBoards.list.id };
  return { page, references, stop: page.getShapeById(references.stop) };
}

test("Connects UUIDs from separate drawing batches and deduplicates the link", () => {
  const { page, references, stop } = fixture();
  const spec = { source: { key: "stop" }, destination: { key: "list" } };
  const links = applyPrototypeLinks(page, [spec, spec], references);
  assert.deepEqual(links.map(({ status }) => status), ["created", "exists"]);
  assert.equal(stop.interactions[0].action.destination.id, references.list);
});

test("Reports same-name candidates and narrows by board without replacing a click", () => {
  const { page, references, stop } = fixture();
  const source = { name: "Stop" };
  const scoped = { source: { ...source, board: "Scan" } };
  const result = applyPrototypeLinks(page, [
    { source }, scoped, { ...scoped, destination: { name: "List" } },
  ], references);
  assert.deepEqual(result.map(({ status }) => status), ["ambiguous", "created", "conflict"]);
  assert.deepEqual(result[0].candidates, ["Scan › Stop", "List › Stop"]);
  assert.equal(stop.interactions[0].action.type, "previous-screen");
});

test("Blocks an out-of-scope source and a missing or non-board target", () => {
  const { page, references, stop } = fixture();
  const result = applyPrototypeLinks(page, [
    { source: { key: "other" } },
    { source: { key: "stop" }, destination: { key: "absent" } },
    { source: { key: "stop" }, destination: { key: "other" } },
  ], references, new Set([references.stop]));
  assert.deepEqual(result.map(({ status }) => status), ["missing-source", "missing-target", "missing-target"]);
  assert.equal(stop.interactions.length, 0);
});

test("Prefers the named control over a matching text layer on the same board", () => {
  const { page, references, stop } = fixture();
  page.root.children[0].children.push({ id: "label", name: "Text", type: "text", characters: "Stop" });
  const [result] = applyPrototypeLinks(page, [{ source: { name: "Stop", board: "Scan" } }], references);
  assert.equal(result.status, "created");
  assert.equal(stop.interactions.length, 1);
});

test("A model-proposed UUID still checks duplicate names and the board in the request", () => {
  const { page, references } = fixture();
  const link = { source: { id: references.stop }, destination: { name: "List" } };
  assert.equal(applyPrototypeLinks(page, [link], references)[0].status, "ambiguous");
  assert.equal(applyPrototypeLinks(page, [link], references, null, "Link Scan Stop to List")[0].status, "created");
});

test("Treats a request with a product document as generation regardless of edit terms inside it", async () => {
  const { getPrototypeRequest } = await import("./server.mjs");
  const request = getPrototypeRequest("帮我按照这个做出车机原型 交互也帮我加上吧\n\n【参考文档: radio.pdf】\n点击后设置为 FM，失败时改为重试状态。");
  assert.equal(request.creates, true);
  assert.equal(request.editsExisting, false);
  assert.equal(request.instruction.includes("FM"), false);
  assert.equal(getPrototypeRequest("把扫描画板的停止按钮连到列表").linksExisting, true);
});
