export function applyPrototypeLinks(page, links, references, allowed, requestText = "") {
  if (!page) throw new Error("No active prototype page");

  function resolve(ref, boardOnly = false) {
    if (ref.key && !Object.hasOwn(references, ref.key)) return [];
    const id = ref.key ? references[ref.key] : undefined;
    if (id) {
      const shape = page.getShapeById(id);
      return shape && (!boardOnly || shape.type === "board") ? [{ shape, board: "" }] : [];
    }
    const existing = ref.id ? page.getShapeById(ref.id) : null;
    if (ref.id && !existing?.name) return [];
    const targetName = ref.name || existing.name.trim();
    const matches = [];
    const pending = (page.root?.children || []).map((shape) => ({ shape, board: "" }));
    for (const { shape, board } of pending) {
      const name = shape.name?.trim();
      const label = shape.type === "text" ? shape.characters?.trim() : "";
      if ((!boardOnly || shape.type === "board") && (!ref.board || board === ref.board)
          && (name === targetName || label === targetName)) {
        matches.push({ shape, board });
      }
      for (const child of shape.children || []) {
        pending.push({ shape: child, board: shape.type === "board" ? name : board });
      }
    }
    const namedControls = new Set(matches.filter(({ shape }) =>
      shape.type !== "text" && shape.name?.trim() === targetName).map(({ board }) => board));
    const controls = matches.filter(({ shape, board }) => shape.type !== "text"
      || shape.name?.trim() === targetName || !namedControls.has(board));
    const sourceText = requestText.split(/连到|链接到|跳转到|跳转至|\s+to\s+/i)[0];
    const mentioned = controls.filter(({ board }) => board && sourceText.includes(board));
    return mentioned.length ? mentioned : controls;
  }

  return links.map(({ source, destination }) => {
    const sources = resolve(source).filter(({ shape }) => !allowed || allowed.has(shape.id));
    const label = [source.board, source.name || source.key || source.id].filter(Boolean).join(" › ");
    const targetLabel = destination?.name || destination?.key || destination?.id || "上一屏";
    const description = label + " → " + targetLabel;
    if (sources.length > 1) {
      return { status: "ambiguous", description, candidates: sources.map(({ shape, board }) =>
        [board, shape.name].filter(Boolean).join(" › ")) };
    }
    if (!sources.length) return { status: "missing-source", description };
    const [{ shape, board }] = sources;
    const destinations = destination ? resolve(destination, true) : [];
    if (destination && destinations.length !== 1) {
      return { status: destinations.length ? "ambiguous-target" : "missing-target", description };
    }
    const target = destinations[0]?.shape;
    const action = target ? { type: "navigate-to", destination: target } : { type: "previous-screen" };
    const savedDescription = [board, shape.name].filter(Boolean).join(" › ") + " → " + (target?.name || "上一屏");
    const clicks = (shape.interactions || []).filter(({ trigger }) => trigger === "click");
    const exists = clicks.some((link) => link.action.type === action.type && link.action.destination?.id === target?.id);
    if (exists) return { status: "exists", description: savedDescription };
    if (clicks.length) return { status: "conflict", description: savedDescription };
    shape.addInteraction("click", action);
    return { status: "created", description: savedDescription };
  });
}
