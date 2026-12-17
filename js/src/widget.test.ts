import assert from "node:assert/strict";
import { test } from "node:test";
import { GraphEditor } from "./widget";
import { Glide } from "./glide";
import { createSimulation, NODE_RADIUS, type Vertex } from "./forces";
import { nodeId } from "./elements";
import { MOVE_MS } from "./interaction";

test("a frozen-mode drop during a glide survives subsequent animation frames", () => {
  let id = 0;
  const pending = new Map<number, FrameRequestCallback>();
  const glide = new Glide(
    (callback) => { pending.set(++id, callback); return id; },
    (frame) => { pending.delete(frame); },
    () => 0,
  );
  const tick = (time: number) => {
    const callbacks = [...pending.values()];
    pending.clear();
    callbacks.forEach((callback) => callback(time));
  };
  const vertex: Vertex = { id: 0, label: "0", r: NODE_RADIUS, x: 300, y: 100 };
  const handlers = new Map<string, (event?: any) => void>();
  const sent: unknown[] = [];
  // Exercise the actual graph event handlers without constructing a browser canvas.
  const editor = Object.create(GraphEditor.prototype);
  Object.assign(editor, {
    cy: { on: (name: string, selector: any, handler?: any) => handlers.set(name, handler ?? selector) },
    vertices: new Map([[0, vertex]]), links: [], glide, force: false,
    simulation: createSimulation(),
    model: { get: () => 500, set: () => {}, save_changes: () => {}, send: (message: unknown) => sent.push(message) },
    updatePreview: () => {}, updatePositions: () => {},
  });
  editor.bindGraphEvents();
  glide.start((t) => { vertex.x = 300 - 100 * t; }, () => editor.finishGlide(false));
  tick(MOVE_MS * 0.2);
  assert.equal(vertex.x, 280);
  handlers.get("grab")!();
  const node = { id: () => nodeId(0), position: () => ({ x: 150, y: 130 }) };
  handlers.get("drag")!({ target: node });
  handlers.get("free")!({ target: node });
  tick(MOVE_MS * 0.5);
  tick(MOVE_MS);
  glide.finish(); // no latent destination may reappear on a later history operation
  assert.equal(vertex.x, 150);
  assert.equal(vertex.y, 130);
  assert.equal(pending.size, 0);
  assert.equal(sent.length, 1);
  editor.simulation.stop();
});

test("in force mode the dragged vertex is held under the pointer, then dropped where it is", () => {
  const v = (id: number, x: number, y: number): Vertex => ({ id, label: String(id), r: NODE_RADIUS, x, y });
  const [a, d] = [v(0, 100, 100), v(2, 300, 330)];
  const handlers = new Map<string, (event?: any) => void>();
  const editor = Object.create(GraphEditor.prototype);
  Object.assign(editor, {
    cy: { on: (name: string, selector: any, handler?: any) => handlers.set(name, handler ?? selector) },
    vertices: new Map([[0, a], [2, d]]), links: [], glide: new Glide(() => 0, () => {}, () => 0), force: true,
    simulation: createSimulation(),
    model: { get: () => 500, set: () => {}, save_changes: () => {}, send: () => {} },
    updatePreview: () => {}, updatePositions: () => {},
  });
  editor.simulation.nodes([a, d]);
  editor.bindGraphEvents();
  let drawn = { x: 300, y: 330 };
  const node = { id: () => nodeId(2), position: (to?: { x: number; y: number }) => (to ? (drawn = { ...to }) : drawn) };
  handlers.get("grab")!({ target: node });
  drawn = { x: 360, y: 250 };
  handlers.get("drag")!({ target: node });
  assert.deepEqual([d.x, d.y, d.fx, d.fy], [360, 250, 360, 250]);
  drawn = { x: 900, y: 250 }; // past the canvas: the vertex stays on it
  handlers.get("drag")!({ target: node });
  assert.deepEqual([d.x, d.fx], [500 - NODE_RADIUS, 500 - NODE_RADIUS]);
  handlers.get("free")!({ target: node });
  // Dropped: stays pinned where it was dropped while the graph comes after it.
  assert.equal(d.dragged, false);
  assert.equal(d.dropped, true);
  assert.deepEqual([d.fx, d.fy], [500 - NODE_RADIUS, 250]);
  editor.simulation.stop();
});

test("the editor opens with the drawing already tidied, and physics cooled down", () => {
  // Regression: the first layout was shown and force mode then moved every vertex, which looked
  // like a jump; and the simulation was left at alpha 1, so the first grab moved the whole graph.
  const v = (id: number, x: number, y: number): Vertex => ({ id, label: String(id), r: NODE_RADIUS, x, y });
  const vertices = [v(0, 100, 250), v(1, 160, 250), v(2, 310, 250), v(3, 610, 250)];
  const links = [0, 1, 2].map((i) => ({ source: vertices[i], target: vertices[i + 1] }));
  const editor = Object.create(GraphEditor.prototype);
  Object.assign(editor, {
    vertices: new Map(vertices.map((x) => [x.id, x])), links, simulation: createSimulation(),
    forceButton: { setAttribute: () => {} },
    model: { get: (key: string) => (key === "width" ? 800 : 500), set: () => {}, save_changes: () => {} },
    updatePositions: () => {},
  });
  editor.setForce(true, true);
  const lengths = links.map(({ source, target }) => Math.hypot(source.x! - target.x!, source.y! - target.y!));
  assert.ok(Math.max(...lengths) / Math.min(...lengths) < 1.3, `edges ${lengths.map((l) => l.toFixed(0))} not tidied yet`);
  assert.equal(editor.simulation.alpha(), 0);
  editor.simulation.stop();
});

test("zoomed out, a vertex can be dragged past the canvas", () => {
  // The user (2026-11-05): zoomed out, vertices still stopped at the canvas rectangle.
  const d: Vertex = { id: 2, label: "2", r: NODE_RADIUS, x: 300, y: 330 };
  const handlers = new Map<string, (event?: any) => void>();
  const editor = Object.create(GraphEditor.prototype);
  Object.assign(editor, {
    cy: {
      on: (name: string, selector: any, handler?: any) => handlers.set(name, handler ?? selector),
      extent: () => ({ x1: -400, y1: -250, x2: 1200, y2: 750 }), // zoomed out to half
    },
    container: { clientWidth: 800 },
    vertices: new Map([[2, d]]), links: [], glide: new Glide(() => 0, () => {}, () => 0), force: false,
    simulation: createSimulation(),
    model: { get: () => 500, set: () => {}, save_changes: () => {}, send: () => {} },
    updatePreview: () => {}, updatePositions: () => {},
  });
  editor.bindGraphEvents();
  let drawn = { x: 300, y: 330 };
  const node = { id: () => nodeId(2), position: (to?: { x: number; y: number }) => (to ? (drawn = { ...to }) : drawn) };
  handlers.get("grab")!({ target: node });
  drawn = { x: -200, y: 330 };
  handlers.get("drag")!({ target: node });
  handlers.get("free")!({ target: node });
  assert.equal(d.x, -200);
  editor.simulation.stop();
});

test("scrolling or zooming the view doesn't move vertices", () => {
  // The user (2026-11-05): the border followed the view, so scrolling down or zooming in pushed
  // vertices that were past the canvas along with it.
  const d: Vertex = { id: 2, label: "2", r: NODE_RADIUS, x: 300, y: 330 };
  const handlers = new Map<string, (event?: any) => void>();
  let seen = { x1: -400, y1: -250, x2: 1200, y2: 750 }; // zoomed out to half
  const editor = Object.create(GraphEditor.prototype);
  Object.assign(editor, {
    cy: { on: (name: string, selector: any, handler?: any) => handlers.set(name, handler ?? selector), extent: () => seen },
    container: { clientWidth: 800 },
    vertices: new Map([[2, d]]), links: [], glide: new Glide(() => 0, () => {}, () => 0), force: true,
    simulation: createSimulation(),
    model: { get: () => 500, set: () => {}, save_changes: () => {}, send: () => {} },
    updatePreview: () => {}, updatePositions: () => {},
  });
  editor.simulation.nodes([d]);
  editor.bindGraphEvents();
  let drawn = { x: 300, y: 330 };
  const node = { id: () => nodeId(2), position: (to?: { x: number; y: number }) => (to ? (drawn = { ...to }) : drawn) };
  handlers.get("grab")!({ target: node });
  drawn = { x: -200, y: 700 };
  handlers.get("drag")!({ target: node });
  handlers.get("free")!({ target: node });
  editor.simulation.stop();
  seen = { x1: 0, y1: 0, x2: 800, y2: 500 }; // zoomed back in: the vertex is out of view now
  handlers.get("viewport")?.();
  for (let t = 0; t < 30; t++) {
    editor.simulation.tick();
    editor.onTick();
  }
  assert.ok(Math.hypot(d.x! + 200, d.y! - 700) < 1, `the vertex moved to ${d.x!.toFixed(0)}, ${d.y!.toFixed(0)}`);
});

test("dragging a vertex around doesn't let the rest of the graph walk past the border", () => {
  // Regression: during a drag the room physics keeps vertices in was worked out from every vertex,
  // with a margin, on every pointer move, so a vertex physics pushed against the border took the
  // border along (the user, 2026-11-05: the tree went past the canvas).
  const [a, d]: Vertex[] = [
    { id: 0, label: "0", r: NODE_RADIUS, x: 400, y: 20 }, // where the first layout puts the top vertex
    { id: 2, label: "2", r: NODE_RADIUS, x: 300, y: 330 },
  ];
  const handlers = new Map<string, (event?: any) => void>();
  const editor = Object.create(GraphEditor.prototype);
  Object.assign(editor, {
    cy: { on: (name: string, selector: any, handler?: any) => handlers.set(name, handler ?? selector), extent: () => ({ x1: 0, y1: 0, x2: 800, y2: 500 }) },
    container: { clientWidth: 800 },
    vertices: new Map([[0, a], [2, d]]), links: [], glide: new Glide(() => 0, () => {}, () => 0), force: true,
    simulation: createSimulation(),
    model: { get: (key: string) => (key === "width" ? 800 : 500), set: () => {}, save_changes: () => {}, send: () => {} },
    updatePreview: () => {}, updatePositions: () => {},
  });
  editor.simulation.nodes([a, d]);
  editor.updateRoom();
  editor.bindGraphEvents();
  let drawn = { x: 300, y: 330 };
  const node = { id: () => nodeId(2), position: (to?: { x: number; y: number }) => (to ? (drawn = { ...to }) : drawn) };
  handlers.get("grab")!({ target: node });
  for (let step = 0; step < 50; step++) {
    drawn = { x: 300 + (step % 2) * 5, y: 330 };
    handlers.get("drag")!({ target: node });
    a.vy = -40; // something keeps pushing it up, like a child dragged above its parent
    editor.simulation.tick();
    editor.onTick();
  }
  handlers.get("free")!({ target: node });
  editor.simulation.stop();
  assert.ok(a.y! >= NODE_RADIUS, `the vertex went up to y = ${a.y!.toFixed(0)}`);
});

test("Arrange moves the view so the redrawn graph is in the middle of it", () => {
  const pending = new Map<number, FrameRequestCallback>();
  let id = 0;
  const glide = new Glide((callback) => { pending.set(++id, callback); return id; }, (frame) => { pending.delete(frame); }, () => 0);
  const tick = (time: number) => {
    const callbacks = [...pending.values()];
    pending.clear();
    callbacks.forEach((callback) => callback(time));
  };
  const v = (vid: number, x: number, y: number): Vertex => ({ id: vid, label: String(vid), r: NODE_RADIUS, x, y });
  const vertices = [v(0, 100, 100), v(1, 200, 100)];
  let pan = { x: -300, y: 40 }; // scrolled somewhere else, zoomed out to half
  const editor = Object.create(GraphEditor.prototype);
  Object.assign(editor, {
    cy: {
      pan: (to?: { x: number; y: number }) => (to ? void (pan = { ...to }) : { ...pan }),
      zoom: () => 0.5, width: () => 800, height: () => 500,
      getElementById: () => ({ grabbed: () => false }),
    },
    vertices: new Map(vertices.map((x) => [x.id, x])), links: [], glide, force: false,
    simulation: createSimulation(),
    arrangeButton: { setAttribute: () => {} }, arrangeMenu: { hidden: true },
    model: { get: (key: string) => (key === "width" ? 800 : 500), set: () => {}, save_changes: () => {}, send: () => {} },
    updatePreview: () => {}, updatePositions: () => {},
  });
  // Python's new layout, normalized: (0, 0) and (1, 1) are 20 px in from the canvas corners.
  editor.onCustomMessage({ type: "set_positions", positions: { 0: [0, 0], 1: [1, 1] }, settle: true });
  tick(0);
  tick(MOVE_MS * 2);
  // The new drawing's middle, (400, 250), is drawn in the middle of the 800 x 500 view.
  assert.deepEqual([400 * 0.5 + pan.x, 250 * 0.5 + pan.y], [400, 250]);
  editor.simulation.stop();
});

test("the Arrange menu sends the chosen mode to Python", () => {
  const sent: any[] = [];
  const editor = Object.create(GraphEditor.prototype);
  Object.assign(editor, {
    vertices: new Map(), glide: new Glide(() => 0, () => {}, () => 0),
    arrangeButton: { setAttribute: () => {} }, arrangeMenu: { hidden: false },
    model: { send: (message: unknown) => sent.push(message) },
  });
  editor.arrange("looks");
  assert.equal(sent[0].type, "arrange");
  assert.equal(sent[0].mode, "looks");
  assert.equal(editor.arrangeMenu.hidden, true);
});

test("after Arrange for looks, the drawing stays exactly as Python drew it until a vertex is touched", () => {
  // Not tidied before or after the glide: that would undo the looks at once. Once a vertex is
  // touched, physics tidies as usual (the user, 2026-11-26: don't try to keep the picture).
  const pending = new Map<number, FrameRequestCallback>();
  let id = 0;
  const glide = new Glide((callback) => { pending.set(++id, callback); return id; }, (frame) => { pending.delete(frame); }, () => 0);
  const frame = (time: number) => {
    const callbacks = [...pending.values()];
    pending.clear();
    callbacks.forEach((callback) => callback(time));
  };
  // A hexagon (cycle of six), first drawn squashed.
  const vertices = Array.from({ length: 6 }, (_, i): Vertex => ({ id: i, label: String(i), r: NODE_RADIUS, x: 100 + 40 * i, y: 200 }));
  const links = vertices.map((v, i) => ({ source: v, target: vertices[(i + 1) % 6] }));
  const editor = Object.create(GraphEditor.prototype);
  Object.assign(editor, {
    cy: { pan: () => ({ x: 0, y: 0 }), zoom: () => 1, width: () => 800, height: () => 500, getElementById: () => ({ grabbed: () => false }) },
    vertices: new Map(vertices.map((v) => [v.id, v])), links, glide, force: true,
    simulation: createSimulation(),
    arrangeButton: { setAttribute: () => {} }, arrangeMenu: { hidden: true },
    model: { get: (key: string) => (key === "width" ? 800 : 500), set: () => {}, save_changes: () => {}, send: () => {} },
    updatePreview: () => {}, updatePositions: () => {},
  });
  // Python's looks layout: a regular hexagon, normalized.
  const positions: Record<string, [number, number]> = {};
  for (let i = 0; i < 6; i++) positions[i] = [0.5 + 0.4 * Math.cos((Math.PI * i) / 3), 0.5 + 0.4 * Math.sin((Math.PI * i) / 3)];
  editor.onCustomMessage({ type: "set_positions", positions, settle: true, mode: "looks" });
  frame(0);
  frame(MOVE_MS * 2);
  const laidOut = vertices.map((v) => [v.x!, v.y!]);
  for (let i = 0; i < 6; i++) {
    const [x, y] = positions[i];
    assert.ok(Math.hypot(laidOut[i][0] - (20 + x * 760), laidOut[i][1] - (20 + y * 460)) < 1e-6, `vertex ${i} isn't where Python put it`);
  }
  // At rest: the physics has cooled down, so nothing moves on its own.
  assert.equal(editor.simulation.alpha(), 0);
  editor.simulation.stop();
});

// ---- Export ----

type Position = { x: number; y: number };

// A Cytoscape edge as the export reads it: where it starts and ends on screen, and its control
// points if it is curved. Cytoscape gives NaN ends to an edge it can't draw.
function screenEdge(control: Position | null, drawn = true) {
  const end = drawn ? { x: 0, y: 0 } : { x: NaN, y: NaN };
  return { sourceEndpoint: () => end, targetEndpoint: () => end, controlPoints: () => (control ? [control] : undefined) };
}

// An editor that can export: vertices on screen at `vertices`, the positions trait elsewhere, and
// the edges with ids in `screen` drawn as given there (others straight).
function exportingEditor(
  vertices: Vertex[],
  edges: { u: number; v: number }[],
  saved: { blob: Blob; name: string }[],
  screen: Record<string, ReturnType<typeof screenEdge>> = {},
) {
  const editor = Object.create(GraphEditor.prototype);
  Object.assign(editor, {
    cy: { getElementById: (id: string) => screen[id] ?? screenEdge(null) },
    vertices: new Map(vertices.map((v) => [v.id, v])),
    modelNodes: new Map(vertices.map((v) => [v.id, { id: v.id, label: v.label }])),
    directed: true, selection: null,
    exportButton: { setAttribute: () => {} }, exportMenu: { hidden: false },
    model: {
      get: (key: string) => {
        if (key === "edges") return edges;
        if (key === "positions") return Object.fromEntries(vertices.map((v) => [String(v.id), [0.5, 0.5]]));
        return 500;
      },
    },
    save: (blob: Blob, name: string) => saved.push({ blob, name }),
  });
  return editor;
}

test("each Export choice saves a file with its name and MIME type", async () => {
  const saved: { blob: Blob; name: string }[] = [];
  const v = (id: number, x: number, y: number): Vertex => ({ id, label: String(id), r: NODE_RADIUS, x, y });
  const editor = exportingEditor([v(0, 100, 100), v(1, 200, 150)], [{ u: 0, v: 1 }], saved);
  const rasterized: string[] = [];
  // No canvas in Node: the PNG is checked to come from the same SVG, rasterized in the browser.
  editor.rasterize = async (svg: string) => {
    rasterized.push(svg);
    return new Blob(["png"], { type: "image/png" });
  };
  await editor.exportAs("svg");
  await editor.exportAs("tikz");
  await editor.exportAs("png");
  assert.deepEqual(saved.map(({ blob, name }) => [name, blob.type]), [
    ["graph.svg", "image/svg+xml"],
    ["graph.tex", "application/x-tex"],
    ["graph.png", "image/png"],
  ]);
  const svg = await saved[0].blob.text();
  assert.match(svg, /^<svg /);
  assert.match(await saved[1].blob.text(), /\\begin\{tikzpicture\}/);
  assert.deepEqual(rasterized, [svg]);
  assert.equal(editor.exportMenu.hidden, true);
});

test("the exported SVG has the vertices where they are on screen, not where the positions trait says", async () => {
  const saved: { blob: Blob; name: string }[] = [];
  const v = (id: number, x: number, y: number): Vertex => ({ id, label: String(id), r: NODE_RADIUS, x, y });
  // The positions trait puts both in the middle of the canvas (250, 250); physics moved them since.
  const editor = exportingEditor([v(0, 123, 45), v(1, 321, 210)], [], saved);
  await editor.exportAs("svg");
  const svg = await saved[0].blob.text();
  const centres = [...svg.matchAll(/<circle cx="([^"]+)" cy="([^"]+)"/g)].map((m) => [+m[1], +m[2]]);
  assert.deepEqual(centres, [[123, 45], [321, 210]]);
});

// Regression: the export bent an opposite pair 20 px whatever the screen showed.
test("export bends an edge through the control point Cytoscape draws it with, and leaves out an edge it doesn't draw", async () => {
  const saved: { blob: Blob; name: string }[] = [];
  const v = (id: number, x: number, y: number): Vertex => ({ id, label: String(id), r: NODE_RADIUS, x, y });
  const editor = exportingEditor(
    [v(0, 270, 200), v(1, 330, 200), v(2, 600, 600), v(3, 605, 600)],
    [{ u: 0, v: 1 }, { u: 1, v: 0 }, { u: 0, v: 2 }, { u: 2, v: 3 }, { u: 3, v: 2 }],
    saved,
    {
      "e0>1": screenEdge({ x: 300.07, y: 209.47 }),
      "e1>0": screenEdge({ x: 299.93, y: 190.53 }),
      "e2>3": screenEdge({ x: 602.5, y: 560 }, false),
      "e3>2": screenEdge({ x: 602.5, y: 640 }, false),
    },
  );
  await editor.exportAs("svg");
  await editor.exportAs("tikz");
  const [svg, tikz] = await Promise.all(saved.map(({ blob }) => blob.text()));
  const paths = [...svg.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(paths.length, 3, svg);
  assert.match(paths[0], / Q 300\.07 209\.47 /);
  assert.match(paths[1], / Q 299\.93 190\.53 /);
  assert.match(paths[2], /^M [-\d.]+ [-\d.]+ L [-\d.]+ [-\d.]+$/);
  assert.match(tikz, /\(v0\) -- \(v2\);/);
  assert.doesNotMatch(tikz, /\(v2\) .*\(v3\)|\(v3\) .*\(v2\)/);
  assert.equal((tikz.match(/ controls /g) ?? []).length, 2);
});

test("a selected vertex is exported without the selection look", async () => {
  const saved: { blob: Blob; name: string }[] = [];
  const editor = exportingEditor([{ id: 0, label: "0", r: NODE_RADIUS, x: 100, y: 100 }], [], saved);
  editor.selection = { kind: "vertex", id: 0 };
  await editor.exportAs("svg");
  const svg = await saved[0].blob.text();
  assert.match(svg, /<circle [^>]*fill="#ffffff" stroke="#000000" stroke-width="2"/);
});

test("opening the Export menu closes the Arrange menu, and the other way round", () => {
  const menu = () => ({ hidden: true, querySelector: () => null });
  const editor = Object.create(GraphEditor.prototype);
  Object.assign(editor, {
    arrangeButton: { setAttribute: () => {} }, arrangeMenu: menu(),
    exportButton: { setAttribute: () => {} }, exportMenu: menu(),
  });
  editor.showArrangeMenu(true);
  editor.showExportMenu(true);
  assert.deepEqual([editor.arrangeMenu.hidden, editor.exportMenu.hidden], [true, false]);
  editor.showArrangeMenu(true);
  assert.deepEqual([editor.arrangeMenu.hidden, editor.exportMenu.hidden], [false, true]);
});

// A browser canvas's color parsing, for the colors in `serialized`: an unknown color leaves
// fillStyle unchanged, as in the browser.
function fakeCanvasDocument(serialized: Record<string, string>) {
  const context = {
    value: "#000000",
    get fillStyle() { return this.value; },
    set fillStyle(color: string) {
      const known = serialized[color] ?? (/^#[0-9a-f]{6}$/.test(color) ? color : undefined);
      if (known !== undefined) this.value = known;
    },
  };
  return { createElement: () => ({ getContext: () => context }) };
}

// Regression: a color the canvas serializes as oklch(...) stopped the export.
test("export draws a color form the editor can't draw in the default look, and keeps rgba as it is", async () => {
  const global = globalThis as { document?: unknown };
  const before = global.document;
  global.document = fakeCanvasDocument({
    "rgba(0, 0, 128, 0.5)": "rgba(0, 0, 128, 0.5)",
    "oklch(0.6 0.2 30)": "oklch(0.6 0.2 30)",
    "rgba(0, 0, 255, 0.25)": "rgba(0, 0, 255, 0.25)",
  });
  try {
    const saved: { blob: Blob; name: string }[] = [];
    const v = (id: number, x: number, y: number): Vertex => ({ id, label: String(id), r: NODE_RADIUS, x, y });
    const editor = exportingEditor([v(0, 100, 100), v(1, 300, 100)], [], saved);
    editor.modelNodes = new Map([
      [0, { id: 0, label: "0", color: "rgba(0, 0, 128, 0.5)" }],
      [1, { id: 1, label: "1", color: "oklch(0.6 0.2 30)" }],
    ]);
    editor.model.get = (key: string) => (key === "edges" ? [{ u: 0, v: 1, color: "rgba(0, 0, 255, 0.25)" }] : 500);
    await editor.exportAs("svg");
    await editor.exportAs("tikz");
    const [svg, tikz] = await Promise.all(saved.map(({ blob }) => blob.text()));
    // oklch(...): the default look, in both files.
    assert.match(svg, /<circle cx="300" cy="100" r="[^"]+" fill="#ffffff" stroke/);
    assert.match(tikz, /fill=geffffff, text=ge000000, [^\]]*\] \(v1\)/);
    // rgba(...): translucent in the file, with the default text color.
    assert.match(svg, /<circle cx="100" cy="100" r="[^"]+" fill="#000080" fill-opacity="0.5"/);
    assert.match(svg, /<text x="100" y="100" [^>]*fill="#000000">0</);
    assert.match(svg, /<path [^>]*stroke="#0000ff" stroke-opacity="0.25"/);
    assert.match(tikz, /fill=ge000080, fill opacity=0\.5, text opacity=1/);
  } finally {
    global.document = before;
  }
});
