import assert from "node:assert/strict";
import { test } from "node:test";
import { toElements, type ModelEdge, type ModelNode, type Paint } from "./elements";
import { drawingOf, pngSize, toSvg, toTikz, type Drawing, type DrawnEdge, type DrawnVertex, type EdgeOnScreen } from "./export";

const vertex = (id: number, x: number, y: number, look: Partial<DrawnVertex> = {}): DrawnVertex => ({
  id, x, y, r: 16, label: String(id), fill: "#ffffff", text: "#000000", ...look,
});
const edge = (u: number, v: number, look: Partial<DrawnEdge> = {}): DrawnEdge => ({
  u, v, label: "", color: "#000000", width: 2, control: null, ...look,
});
const drawing = (vertices: DrawnVertex[], edges: DrawnEdge[], directed = false): Drawing => ({ vertices, edges, directed });

type Point = { x: number; y: number };
const numbers = (text: string) => text.trim().split(/[\s,]+/).map(Number);

function circles(svg: string): { cx: number; cy: number; r: number; fill: string; stroke: string; width: number }[] {
  return [...svg.matchAll(/<circle cx="([^"]+)" cy="([^"]+)" r="([^"]+)" fill="([^"]+)" stroke="([^"]+)" stroke-width="([^"]+)"/g)]
    .map((m) => ({ cx: +m[1], cy: +m[2], r: +m[3], fill: m[4], stroke: m[5], width: +m[6] }));
}

// Each path's points in order: start, control points, end.
function paths(svg: string): { points: Point[]; stroke: string }[] {
  return [...svg.matchAll(/<path d="([^"]+)"[^>]*stroke="([^"]+)"/g)].map((m) => {
    const values = numbers(m[1].replace(/[MLQC]/g, " "));
    const points: Point[] = [];
    for (let i = 0; i < values.length; i += 2) points.push({ x: values[i], y: values[i + 1] });
    return { points, stroke: m[2] };
  });
}

function arrows(svg: string): { points: Point[]; fill: string }[] {
  return [...svg.matchAll(/<polygon points="([^"]+)" fill="([^"]+)"/g)].map((m) => {
    const values = numbers(m[1]);
    const points: Point[] = [];
    for (let i = 0; i < values.length; i += 2) points.push({ x: values[i], y: values[i + 1] });
    return { points, fill: m[2] };
  });
}

function texts(svg: string): { x: number; y: number; fill: string; content: string }[] {
  return [...svg.matchAll(/<text x="([^"]+)" y="([^"]+)"[^>]*? fill="([^"]+)"[^>]*>([^<]*)<\/text>/g)]
    .map((m) => ({ x: +m[1], y: +m[2], fill: m[3], content: m[4] }));
}

function viewBox(svg: string): { x: number; y: number; w: number; h: number } {
  const m = svg.match(/viewBox="([^"]+)"/);
  assert.ok(m, "no viewBox");
  const [x, y, w, h] = numbers(m[1]);
  return { x, y, w, h };
}

// Points along a line or Bezier curve, 1000 steps, by de Casteljau.
function curve(points: Point[]): Point[] {
  const at = (t: number): Point => {
    let level = points;
    while (level.length > 1) {
      level = level.slice(1).map((p, i) => ({ x: level[i].x + (p.x - level[i].x) * t, y: level[i].y + (p.y - level[i].y) * t }));
    }
    return level[0];
  };
  return Array.from({ length: 1001 }, (_, i) => at(i / 1000));
}

// The control points of each TikZ `.. controls (a) and (b) ..` edge, in file order.
function tikzControls(tikz: string): Point[][] {
  return [...tikz.matchAll(/\.\. controls \(([-\d.]+), ([-\d.]+)\) and \(([-\d.]+), ([-\d.]+)\) \.\./g)]
    .map((m) => [{ x: +m[1], y: +m[2] }, { x: +m[3], y: +m[4] }]);
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 0.02, `${what}: ${a} is not ${b}`);

// ---- SVG ----

test("SVG: vertices are circles at their positions with their radius", () => {
  const svg = toSvg(drawing([vertex(0, 100, 50), vertex(1, 300, 200, { r: 30 })], []));
  assert.deepEqual(circles(svg).map(({ cx, cy, r }) => [cx, cy, r]), [[100, 50, 16], [300, 200, 30]]);
  assert.deepEqual(texts(svg).map(({ x, y, content }) => [x, y, content]), [[100, 50, "0"], [300, 200, "1"]]);
});

test("SVG: labels are XML-escaped", () => {
  const svg = toSvg(drawing([vertex(0, 0, 0, { label: `<a & "b" 'c'>` })], [edge(0, 0, { label: "x<y" })]));
  assert.ok(svg.includes("&lt;a &amp; &quot;b&quot; &apos;c&apos;&gt;"), svg);
  assert.ok(svg.includes("x&lt;y"), svg);
  assert.ok(!svg.includes("<a &"), svg);
});

test("SVG: an edge runs from border to border", () => {
  const svg = toSvg(drawing([vertex(0, 100, 100), vertex(1, 300, 100, { r: 25 })], [edge(0, 1)]));
  const [line] = paths(svg);
  const start = line.points[0];
  const end = line.points[line.points.length - 1];
  near(distance(start, { x: 100, y: 100 }), 16, "start from the centre of 0");
  near(distance(end, { x: 300, y: 100 }), 25, "end from the centre of 1");
});

test("SVG: an arrowhead's tip touches the target's border and has the edge's color", () => {
  const svg = toSvg(drawing([vertex(0, 100, 100), vertex(1, 250, 180, { r: 20 })], [edge(0, 1, { color: "#ff0000" })], true));
  const [arrow] = arrows(svg);
  assert.ok(arrow, "no arrowhead");
  assert.equal(arrow.fill, "#ff0000");
  const target = { x: 250, y: 180 };
  const gaps = arrow.points.map((p) => distance(p, target));
  near(Math.min(...gaps), 20, "the tip from the target's centre");
  assert.equal(paths(svg)[0].stroke, "#ff0000");
  // The line stops at the arrowhead's base instead of running through its tip.
  const line = paths(svg)[0].points;
  assert.ok(distance(line[line.length - 1], target) > 25);
});

test("SVG: an undirected graph has no arrowheads", () => {
  const svg = toSvg(drawing([vertex(0, 100, 100), vertex(1, 250, 180)], [edge(0, 1)]));
  assert.equal(arrows(svg).length, 0);
});

test("SVG: a colored vertex keeps its fill and its text color, with a black border", () => {
  const svg = toSvg(drawing([vertex(0, 100, 100, { fill: "#1f77b4", text: "#ffffff" })], []));
  const [circle] = circles(svg);
  assert.deepEqual([circle.fill, circle.stroke, circle.width], ["#1f77b4", "#000000", 2]);
  assert.equal(texts(svg)[0].fill, "#ffffff");
});

test("SVG: a translucent color is drawn with its opacity", () => {
  const svg = toSvg(drawing([vertex(0, 100, 100, { fill: "rgba(255, 0, 0, 0.5)" })], []));
  assert.match(svg, /<circle [^>]*fill="#ff0000" fill-opacity="0.5"/);
});

test("SVG: an edge label sits on the middle of the edge with a white halo", () => {
  const svg = toSvg(drawing([vertex(0, 100, 100), vertex(1, 300, 100)], [edge(0, 1, { label: "2.5", width: 4 })]));
  const label = texts(svg).find((t) => t.content === "2.5");
  assert.ok(label, "no edge label");
  assert.deepEqual([label.x, label.y], [200, 100]);
  assert.match(svg, /<text [^>]*stroke="#ffffff"[^>]*paint-order="stroke"[^>]*>2\.5</);
  assert.match(svg, /<path [^>]*stroke-width="4"/);
});

test("SVG: a self-loop is drawn above its vertex", () => {
  const svg = toSvg(drawing([vertex(0, 100, 100)], [edge(0, 0)], true));
  const [loop] = paths(svg);
  assert.ok(loop, "no loop");
  near(distance(loop.points[0], { x: 100, y: 100 }), 16, "the loop starts on the border");
  assert.ok(Math.min(...loop.points.map((p) => p.y)) < 100 - 16 - 20, "the loop doesn't rise above the vertex");
  assert.ok(loop.points.every((p) => p.y < 100), "the loop isn't above the vertex");
  assert.equal(arrows(svg).length, 1);
  near(Math.min(...arrows(svg)[0].points.map((p) => distance(p, { x: 100, y: 100 }))), 16, "the loop's arrow tip");
});

test("SVG: the two edges of an opposite directed pair bend to the sides the editor gives", () => {
  const pair = [edge(0, 1, { control: { x: 200, y: 80 } }), edge(1, 0, { control: { x: 200, y: 120 } })];
  const svg = toSvg(drawing([vertex(0, 100, 100), vertex(1, 300, 100)], pair, true));
  const [there, back] = paths(svg);
  assert.ok(there && back, "an edge of the pair is missing");
  // Each is a curve with a control point off the line y = 100, on opposite sides.
  assert.equal(there.points.length, 3);
  assert.equal(back.points.length, 3);
  assert.ok(Math.sign(there.points[1].y - 100) === -Math.sign(back.points[1].y - 100), "both bend to the same side");
  assert.equal(arrows(svg).length, 2);
  near(Math.min(...arrows(svg)[0].points.map((p) => distance(p, { x: 300, y: 100 }))), 16, "the tip of 0 -> 1");
  near(Math.min(...arrows(svg)[1].points.map((p) => distance(p, { x: 100, y: 100 }))), 16, "the tip of 1 -> 0");
});

test("SVG: an undirected edge between two vertices stays straight", () => {
  const svg = toSvg(drawing([vertex(0, 100, 100), vertex(1, 300, 100)], [edge(0, 1)], false));
  assert.equal(paths(svg)[0].points.length, 2);
});

test("SVG: the viewBox takes in every vertex with a 20 px margin", () => {
  const svg = toSvg(drawing([vertex(0, 100, 50), vertex(1, 300, 200, { r: 30 })], []));
  // From x = 100 - 16 - 1 (half the border) - 20 to 300 + 30 + 1 + 20.
  assert.deepEqual(viewBox(svg), { x: 63, y: 13, w: 288, h: 238 });
  assert.match(svg, /width="288" height="238"/);
});

test("SVG: the viewBox takes in loops and arrowheads with a 20 px margin", () => {
  // The loop on 0 is the highest thing in the picture; the pair bends out to the sides.
  const pair = [edge(0, 1, { control: { x: 214.14, y: 185.86 } }), edge(1, 0, { control: { x: 185.86, y: 214.14 } })];
  const svg = toSvg(drawing([vertex(0, 100, 100), vertex(1, 300, 300)], [edge(0, 0), ...pair], true));
  const box = viewBox(svg);
  const points = [...paths(svg).flatMap((p) => curve(p.points)), ...arrows(svg).flatMap((a) => a.points)];
  for (const p of points) {
    assert.ok(p.x >= box.x + 20 && p.x <= box.x + box.w - 20, `x = ${p.x} is outside ${JSON.stringify(box)}`);
    assert.ok(p.y >= box.y + 20 && p.y <= box.y + box.h - 20, `y = ${p.y} is outside ${JSON.stringify(box)}`);
  }
  const top = Math.min(...curve(paths(svg)[0].points).map((p) => p.y));
  near(box.y, top - 1 - 20, "the loop's top"); // minus half the line width and the margin
});

test("SVG: no background, so the picture is transparent", () => {
  const svg = toSvg(drawing([vertex(0, 100, 100)], []));
  assert.doesNotMatch(svg, /<rect/);
});

test("SVG: an empty graph gives an empty picture", () => {
  const svg = toSvg(drawing([], []));
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /<\/svg>\n?$/);
  assert.equal(circles(svg).length, 0);
  assert.deepEqual(viewBox(svg), { x: 0, y: 0, w: 40, h: 40 });
});

// ---- TikZ ----

test("TikZ: one picture in screen pixels, y pointing down", () => {
  const tikz = toTikz(drawing([vertex(0, 100.456, 50)], []));
  const lines = tikz.trim().split("\n").filter((line) => !line.startsWith("%"));
  assert.match(tikz, /^% .*\\usepackage\{tikz\}/);
  assert.equal(lines[0], "\\begin{tikzpicture}[x=0.75pt, y=-0.75pt]");
  assert.equal(lines[lines.length - 1], "\\end{tikzpicture}");
  assert.match(tikz, /\(v0\) at \(100\.46, 50\)/);
  // 2 * 16 px across, 2 px border, in pt.
  assert.match(tikz, /minimum size=24pt/);
  assert.match(tikz, /line width=1\.5pt/);
});

test("TikZ: vertices are named by id, never by label", () => {
  const tikz = toTikz(drawing([vertex(0, 0, 0, { label: "Kraków" }), vertex(7, 50, 0, { label: "x" })], [edge(0, 7)]));
  assert.match(tikz, /\(v0\) at \(0, 0\) \{Kraków\};/);
  assert.match(tikz, /\(v7\) at \(50, 0\) \{x\};/);
  assert.match(tikz, /\(v0\) -- \(v7\);/);
});

test("TikZ: LaTeX special characters in labels are escaped", () => {
  const tikz = toTikz(drawing([vertex(0, 0, 0, { label: "#$%&_{}~^\\" })], [edge(0, 0, { label: "a_1" })]));
  assert.ok(tikz.includes("{\\#\\$\\%\\&\\_\\{\\}\\textasciitilde{}\\textasciicircum{}\\textbackslash{}};"), tikz);
  assert.ok(tikz.includes("{a\\_1}"), tikz);
});

test("TikZ: #rrggbb colors are defined from HTML", () => {
  const tikz = toTikz(drawing(
    [vertex(0, 0, 0, { fill: "#1f77b4", text: "#ffffff" }), vertex(1, 50, 0)],
    [edge(0, 1, { color: "#d62728", width: 4 })],
  ));
  assert.match(tikz, /\\definecolor\{ge1f77b4\}\{HTML\}\{1F77B4\}/);
  assert.match(tikz, /\\definecolor\{ged62728\}\{HTML\}\{D62728\}/);
  assert.match(tikz, /\(v0\)/);
  assert.match(tikz, /fill=ge1f77b4/);
  assert.match(tikz, /text=geffffff/);
  assert.match(tikz, /\\draw\[draw=ged62728, line width=3pt\] \(v0\) -- \(v1\);/);
  // Each color is defined once, before it is used.
  assert.equal(tikz.match(/\\definecolor\{geffffff\}/g)?.length, 1);
  assert.ok(tikz.indexOf("\\definecolor{ge1f77b4}") < tikz.indexOf("fill=ge1f77b4"));
});

test("TikZ: rgba colors become a color and an opacity", () => {
  const tikz = toTikz(drawing(
    [vertex(0, 0, 0, { fill: "rgba(255, 0, 0, 0.5)" }), vertex(1, 50, 0)],
    [edge(0, 1, { color: "rgba(0, 128, 255, 0.25)" })],
  ));
  assert.match(tikz, /\\definecolor\{geff0000\}\{HTML\}\{FF0000\}/);
  assert.match(tikz, /fill=geff0000, fill opacity=0\.5, text opacity=1/);
  assert.match(tikz, /draw=ge0080ff, draw opacity=0\.25/);
});

test("TikZ: a directed graph gets arrow tips, a loop, and a bent opposite pair", () => {
  const edges = [edge(0, 1, { label: "3", control: { x: 50, y: -20 } }), edge(1, 0, { control: { x: 50, y: 20 } }), edge(0, 0)];
  const tikz = toTikz(drawing([vertex(0, 0, 0), vertex(1, 100, 0)], edges, true));
  const controls = String.raw`\.\. controls \([-\d.]+, [-\d.]+\) and \([-\d.]+, [-\d.]+\) \.\.`;
  assert.match(tikz, new RegExp(String.raw`\\draw\[-latex[^\]]*\] \(v0\) ${controls} \(v1\) node\[midway, [^\]]*\] \{3\};`));
  assert.match(tikz, new RegExp(String.raw`\\draw\[-latex[^\]]*\] \(v1\) ${controls} \(v0\);`));
  assert.match(tikz, new RegExp(String.raw`\\draw\[-latex[^\]]*\] \(v0\.[\d.]+\) ${controls} \(v0\.[\d.]+\);`));
});

test("TikZ: an undirected graph has no arrow tips; its loop is still drawn", () => {
  const tikz = toTikz(drawing([vertex(0, 0, 0), vertex(1, 100, 0)], [edge(0, 1), edge(0, 0)]));
  assert.doesNotMatch(tikz, /latex/);
  assert.match(tikz, /\(v0\) -- \(v1\);/);
  assert.match(tikz, /\(v0\.[\d.]+\) \.\. controls .* \.\. \(v0\.[\d.]+\);/);
});

// The loop's \draw line: the border anchors at its two ends and its two control points.
function tikzLoop(tikz: string, id: number): { line: string; from: number; to: number; controls: Point[] } {
  const n = String.raw`(-?[\d.]+)`;
  const m = tikz.match(new RegExp(String.raw`\\draw\[[^\]]*\] \(v${id}\.${n}\) \.\. controls \(${n}, ${n}\) and \(${n}, ${n}\) \.\. \(v${id}\.${n}\).*;`));
  assert.ok(m, `no loop on v${id} in:\n${tikz}`);
  return { line: m[0], from: +m[1], to: +m[6], controls: [{ x: +m[2], y: +m[3] }, { x: +m[4], y: +m[5] }] };
}

// Regression: TikZ's "loop above" drew a loop about a third as tall as the SVG's, with no visible arrow tip.
for (const [name, directed, r] of [["a directed loop", true, 16], ["an undirected loop", false, 16], ["a loop on a large vertex", true, 40]] as const) {
  test(`TikZ: ${name} is the SVG's cubic curve between the same border points`, () => {
    const graph = drawing([vertex(0, 100, 200, { r })], [edge(0, 0, { label: "s" })], directed);
    const tikz = toTikz(graph);
    const svg = toSvg(graph);
    const [svgLoop] = paths(svg);
    assert.doesNotMatch(tikz, /loop above/);
    const loop = tikzLoop(tikz, 0);
    for (const i of [0, 1]) {
      near(loop.controls[i].x, svgLoop.points[i + 1].x, `control point ${i + 1} x`);
      near(loop.controls[i].y, svgLoop.points[i + 1].y, `control point ${i + 1} y`);
    }
    // A node's angle anchor counts counterclockwise on the page, where y points up.
    const border = (angle: number) => ({ x: 100 + r * Math.cos((angle * Math.PI) / 180), y: 200 - r * Math.sin((angle * Math.PI) / 180) });
    near(distance(border(loop.from), svgLoop.points[0]), 0, "the loop's start");
    const end = directed ? arrows(svg)[0].points[0] : svgLoop.points[3];
    near(distance(border(loop.to), end), 0, "the loop's end");
    assert.equal(/^\\draw\[-latex/.test(loop.line), directed, `the arrow tip in ${loop.line}`);
    assert.match(loop.line, /node\[midway, [^\]]*\] \{s\};$/);
  });
}

test("TikZ: an empty graph gives an empty picture", () => {
  const lines = toTikz(drawing([], [])).trim().split("\n").filter((line) => !line.startsWith("%"));
  assert.deepEqual(lines, ["\\begin{tikzpicture}[x=0.75pt, y=-0.75pt]", "\\end{tikzpicture}"]);
});

// ---- from the elements the editor draws ----

test("a drawing has what the editor draws: the same edges, their bends, the look, print colors by default", () => {
  const nodes: ModelNode[] = [{ id: 0, label: "a", color: "teal" }, { id: 1, label: "b", color: "glass" }, { id: 2, label: "c" }];
  const edges: ModelEdge[] = [
    { u: 0, v: 1, label: "5", color: "teal", width: 6 },
    { u: 0, v: 1 }, // a duplicate
    { u: 0, v: 9 }, // to an unknown vertex
    { u: 2, v: 2, label: "" },
    { u: 1, v: 0 },
    { u: 1, v: 2 }, // not on screen
  ];
  const screen: Record<string, EdgeOnScreen> = {
    "e0>1": { kind: "curve", control: { x: 5, y: -15 } },
    "e1>0": { kind: "straight" },
    "e1>2": { kind: "hidden" },
  };
  const asked: string[] = [];
  const onScreen = (id: string): EdgeOnScreen => {
    asked.push(id);
    return screen[id];
  };
  const paint: Paint = (color) => (color === "teal" ? { fill: "#008080", text: "#ffffff" } : color === "glass" ? { fill: "rgba(0, 0, 0, 0.1)", text: "" } : null);
  const at = (id: number) => ({ x: 10 * id, y: 5 });
  const elements = toElements(nodes, edges, true, at, ({ id }) => 16 + id, paint);
  assert.deepEqual(drawingOf(elements, true, onScreen), {
    directed: true,
    vertices: [
      { id: 0, x: 0, y: 5, r: 16, label: "a", fill: "#008080", text: "#ffffff" },
      { id: 1, x: 10, y: 5, r: 17, label: "b", fill: "rgba(0, 0, 0, 0.1)", text: "#000000" },
      { id: 2, x: 20, y: 5, r: 18, label: "c", fill: "#ffffff", text: "#000000" },
    ],
    edges: [
      { u: 0, v: 1, label: "5", color: "#008080", width: 6, control: { x: 5, y: -15 } },
      { u: 2, v: 2, label: "", color: "#000000", width: 2, control: null },
      { u: 1, v: 0, label: "", color: "#000000", width: 2, control: null },
    ],
  });
  // A loop keeps its own shape: the editor isn't asked about it.
  assert.deepEqual(asked.sort(), ["e0>1", "e1>0", "e1>2"]);
});

// ---- found in review ----

// Regression: at twice its size a wide drawing passed the browser's canvas limit and gave no PNG.
test("PNG: twice the size, but no side of the canvas over 16384 px", () => {
  assert.deepEqual(pngSize(600, 400), { width: 1200, height: 800 });
  const wide = pngSize(27700, 300);
  assert.ok(wide.width <= 16384 && wide.height <= 16384, JSON.stringify(wide));
  assert.ok(wide.width >= 16380, `the canvas shrank more than it had to: ${JSON.stringify(wide)}`);
  assert.equal(wide.height, Math.ceil((300 * wide.width) / 27700));
  const high = pngSize(500, 9000);
  assert.ok(high.height <= 16384 && high.width < 1000, JSON.stringify(high));
});

// Regression: a label with a control character gave an SVG that isn't XML.
test("labels lose the characters XML forbids, in SVG and TikZ alike", () => {
  const nodes: ModelNode[] = [
    { id: 0, label: "x\u0001y" },
    { id: 1, label: "a\uFFFFb\uD800c\uDC00d" },
    { id: 2, label: "t\tu\r\nv" },
    { id: 3, label: "Kraków" },
    { id: 4, label: "Привет" },
    { id: 5, label: "😀 ok" },
  ];
  const edges: ModelEdge[] = [{ u: 0, v: 1, label: "w\u000B\u001F1" }];
  const elements = toElements(nodes, edges, false, (id) => ({ x: 50 * id, y: 0 }), () => 16);
  const drawn = drawingOf(elements, false, () => ({ kind: "straight" }));
  const clean = ["xy", "abcd", "t u  v", "Kraków", "Привет", "😀 ok"];
  assert.deepEqual(drawn.vertices.map((v) => v.label), clean);
  assert.equal(drawn.edges[0].label, "w1");
  const svg = toSvg(drawn);
  const tikz = toTikz(drawn);
  for (const label of [...clean, "w1"]) {
    assert.ok(svg.includes(`>${label}</text>`), `SVG: ${label}`);
    assert.ok(tikz.includes(`{${label}}`), `TikZ: ${label}`);
  }
  const forbidden = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  assert.doesNotMatch(svg, forbidden);
  assert.doesNotMatch(tikz, forbidden);
});

// Regression: in pdfLaTeX's default font encoding < > | print as other glyphs.
test("TikZ: < > | are written as text commands, and the header says what non-ASCII labels need", () => {
  const tikz = toTikz(drawing([vertex(0, 0, 0, { label: "a<b>c|d" })], []));
  assert.ok(tikz.includes("{a\\textless{}b\\textgreater{}c\\textbar{}d};"), tikz);
  assert.ok(
    tikz.split("\n").includes(
      "% Accented Latin letters in labels need \\usepackage[T1]{fontenc} under pdfLaTeX; other scripts need LuaLaTeX or XeLaTeX with a font that has them.",
    ),
    tikz,
  );
});

// Regression: the viewBox took in the control points, leaving extra space above a bent edge.
test("SVG: around an opposite pair the viewBox is the curves' own extent plus 20 px", () => {
  // Small vertices on one line, curves 20 px off it: the curves' turning points bound the box, and
  // their control points, 40 px off the line, lie outside it.
  const small = { r: 2 };
  const pair = [edge(0, 1, { control: { x: 300, y: 60 } }), edge(1, 0, { control: { x: 300, y: 140 } })];
  const svg = toSvg(drawing([vertex(0, 100, 100, small), vertex(1, 500, 100, small)], pair, true));
  const points = [
    ...paths(svg).flatMap(({ points }) => curve(points).flatMap((p) => [{ x: p.x - 1, y: p.y - 1 }, { x: p.x + 1, y: p.y + 1 }])),
    ...arrows(svg).flatMap((a) => a.points),
    { x: 100 - 3, y: 100 - 3 }, { x: 500 + 3, y: 100 + 3 },
  ];
  const [left, top] = [Math.min(...points.map((p) => p.x)), Math.min(...points.map((p) => p.y))];
  const [right, bottom] = [Math.max(...points.map((p) => p.x)), Math.max(...points.map((p) => p.y))];
  const box = viewBox(svg);
  near(box.y, top - 20, "top");
  near(box.y + box.h, bottom + 20, "bottom");
  near(box.x, left - 20, "left");
  near(box.x + box.w, right + 20, "right");
});

// Regression: the export bent an opposite pair by its own rule, which differs from the screen for
// short edges and for vertices of different sizes.
test("an edge is the curve through the control point the editor gives, straight without one, in SVG and TikZ", () => {
  // Two vertices 60 px apart, as the editor draws them: a pair bent 40.5 px, and a straight edge.
  const vertices = [vertex(0, 270, 200), vertex(1, 330, 200, { r: 30 }), vertex(2, 270, 400)];
  const there = { x: 300.07, y: 240.53 };
  const back = { x: 299.93, y: 159.47 };
  const edges = [edge(0, 1, { label: "a", control: there }), edge(1, 0, { control: back }), edge(0, 2, { label: "b" })];
  const shown = drawing(vertices, edges, true);
  const svg = toSvg(shown);
  const [thereLine, backLine, straight] = paths(svg);
  assert.match(svg, /<path d="M [-\d.]+ [-\d.]+ Q 300\.07 240\.53 [-\d.]+ [-\d.]+"/);
  assert.match(svg, /<path d="M [-\d.]+ [-\d.]+ Q 299\.93 159\.47 [-\d.]+ [-\d.]+"/);
  assert.equal(straight.points.length, 2);
  near(straight.points[0].x, 270, "the straight edge runs down");
  // Each curve leaves its vertex towards the control point; its arrow tip arrives from it.
  const toward = (from: DrawnVertex, p: Point) => {
    const d = distance(from, p);
    return { x: from.x + ((p.x - from.x) / d) * from.r, y: from.y + ((p.y - from.y) / d) * from.r };
  };
  const tips = arrows(svg).map((a) => a.points[0]);
  for (const [line, control, from, to, tip] of [
    [thereLine, there, vertices[0], vertices[1], tips[0]],
    [backLine, back, vertices[1], vertices[0], tips[1]],
  ] as const) {
    const start = toward(from, control);
    near(line.points[0].x, start.x, "start x");
    near(line.points[0].y, start.y, "start y");
    const end = toward(to, control);
    near(tip.x, end.x, "tip x");
    near(tip.y, end.y, "tip y");
  }
  // The label sits halfway along the curve from border to tip.
  const label = texts(svg).find((t) => t.content === "a");
  assert.ok(label, svg);
  const s0 = thereLine.points[0];
  const halfway = { x: 0.25 * s0.x + 0.5 * there.x + 0.25 * tips[0].x, y: 0.25 * s0.y + 0.5 * there.y + 0.25 * tips[0].y };
  near(label.x, halfway.x, "label x");
  near(label.y, halfway.y, "label y");
  // TikZ: the cubic equal to the quadratic, two thirds of the way from each end to the control point.
  const tikz = toTikz(shown);
  assert.match(tikz, /\(v0\) -- node\[[^\]]*\] \{b\} \(v2\);/);
  const [thereControls, backControls] = tikzControls(tikz);
  assert.ok(thereControls && backControls, tikz);
  for (const [line, controls, control, tip] of [
    [thereLine, thereControls, there, tips[0]],
    [backLine, backControls, back, tips[1]],
  ] as const) {
    const start = line.points[0];
    near(controls[0].x, start.x + (2 / 3) * (control.x - start.x), "first control x");
    near(controls[0].y, start.y + (2 / 3) * (control.y - start.y), "first control y");
    near(controls[1].x, tip.x + (2 / 3) * (control.x - tip.x), "second control x");
    near(controls[1].y, tip.y + (2 / 3) * (control.y - tip.y), "second control y");
  }
});

test("the file bends no edge by itself: a pair without control points is straight", () => {
  const svg = toSvg(drawing([vertex(0, 100, 100), vertex(1, 300, 100)], [edge(0, 1), edge(1, 0)], true));
  assert.deepEqual(paths(svg).map((p) => p.points.length), [2, 2]);
  assert.doesNotMatch(toTikz(drawing([vertex(0, 100, 100), vertex(1, 300, 100)], [edge(0, 1), edge(1, 0)], true)), /controls/);
});
