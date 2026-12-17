// The drawing as a file: SVG and TikZ text. Kept free of DOM code so it can be tested in Node
// (export.test.ts); widget.ts turns the SVG into a PNG and saves the files.
import type { ElementDefinition } from "cytoscape";
import { idOfNode } from "./elements";
import {
  ARROW_SCALE,
  EDGE_FONT_SIZE,
  EDGE_WIDTH,
  FONT_FAMILY,
  FONT_WEIGHT,
  VERTEX_BORDER_WIDTH,
  VERTEX_FONT_SIZE,
} from "./style";

// Colors are #rrggbb or rgba(r, g, b, a), as the editor's paint() gives them.
export interface DrawnVertex {
  id: number;
  x: number;
  y: number;
  r: number;
  label: string;
  fill: string;
  text: string;
}

export interface Point {
  x: number;
  y: number;
}

export interface DrawnEdge {
  u: number; // from u to v if the drawing is directed
  v: number;
  label: string; // "" for none
  color: string;
  width: number;
  control: Point | null; // the quadratic curve's control point; null for a straight edge or a loop
}

// How the editor draws an edge between two vertices: straight, as a quadratic curve through a
// control point, or not at all.
export type EdgeOnScreen = { kind: "straight" } | { kind: "curve"; control: Point } | { kind: "hidden" };

export interface Drawing {
  vertices: DrawnVertex[];
  edges: DrawnEdge[];
  directed: boolean;
}

// Paper colors whatever the Jupyter theme is.
export const PRINT = { ink: "#000000", paper: "#ffffff" };
const MARGIN = 20;
const PT_PER_PX = 0.75;
const LOOP_REACH = 50; // how far a loop's control points are outside its vertex
const LOOP_ENDS = { start: -115, end: -65 }; // where a loop meets its vertex, in degrees on screen
const HALO = 4; // width of the white stroke behind edge labels
const PNG_SCALE = 2;
const MAX_CANVAS = 16384; // px per side; a larger canvas gives no PNG in browsers

// The PNG's size in px for an SVG of width x height: twice as large, less if a side would pass
// MAX_CANVAS.
export function pngSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(PNG_SCALE, MAX_CANVAS / Math.max(width, height));
  return { width: Math.min(MAX_CANVAS, Math.ceil(width * scale)), height: Math.min(MAX_CANVAS, Math.ceil(height * scale)) };
}

// A label as XML 1.0 and LaTeX take it: tab, line feed and carriage return become a space; the
// other characters outside XML's Char production (C0 controls, U+FFFE, U+FFFF, unpaired
// surrogates) are dropped.
function cleanLabel(text: string): string {
  return text
    .replace(/[\t\n\r]/g, " ")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");
}

// The drawing of the Cytoscape elements toElements() makes, without the theme or the selection.
// `onScreen` tells how the editor draws the edge with that id; it is not asked about loops. An
// edge the editor doesn't draw is left out.
export function drawingOf(elements: ElementDefinition[], directed: boolean, onScreen: (edgeId: string) => EdgeOnScreen): Drawing {
  const vertices: DrawnVertex[] = [];
  const edges: DrawnEdge[] = [];
  for (const { group, data, position } of elements) {
    if (group === "nodes") {
      if (!position) throw new Error(`vertex ${data.id} has no position`);
      vertices.push({
        id: idOfNode(String(data.id)),
        x: position.x,
        y: position.y,
        r: Number(data.size) / 2,
        label: cleanLabel(String(data.label)),
        fill: data.color ?? PRINT.paper,
        text: data.textColor ?? PRINT.ink,
      });
    } else {
      const shown: EdgeOnScreen = data.source === data.target ? { kind: "straight" } : onScreen(String(data.id));
      if (shown.kind === "hidden") continue;
      edges.push({
        u: idOfNode(String(data.source)),
        v: idOfNode(String(data.target)),
        label: cleanLabel(data.label ?? ""),
        color: data.color ?? PRINT.ink,
        width: data.width ?? EDGE_WIDTH,
        control: shown.kind === "curve" ? shown.control : null,
      });
    }
  }
  return { vertices, edges, directed };
}

// ---- numbers and colors ----

function num(n: number): string {
  const rounded = Math.round(n * 100) / 100;
  return String(rounded === 0 ? 0 : rounded);
}

interface Rgba {
  hex: string; // rrggbb, lower case
  alpha: number;
}

function parseColor(color: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (hex) return { hex: hex[1].toLowerCase(), alpha: 1 };
  const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(color);
  if (!rgba) throw new Error(`cannot export the color ${color}: expected #rrggbb or rgba(r, g, b, a)`);
  const channels = rgba.slice(1, 4).map((c) => Number(c).toString(16).padStart(2, "0"));
  return { hex: channels.join(""), alpha: rgba[4] === undefined ? 1 : Number(rgba[4]) };
}

// ---- geometry ----

const add = (a: Point, b: Point, k = 1): Point => ({ x: a.x + b.x * k, y: a.y + b.y * k });
const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const polar = (degrees: number): Point => ({ x: Math.cos((degrees * Math.PI) / 180), y: Math.sin((degrees * Math.PI) / 180) });

// Two vertices on the same spot have no direction between them: draw along x.
function unit(p: Point): Point {
  const length = Math.hypot(p.x, p.y);
  return length === 0 ? { x: 1, y: 0 } : { x: p.x / length, y: p.y / length };
}

// The point at t of a line or Bezier curve with these points, by de Casteljau.
function bezier(points: Point[], t: number): Point {
  let level = points;
  while (level.length > 1) level = level.slice(1).map((p, i) => add(level[i], sub(p, level[i]), t));
  return level[0];
}

const middle = (points: Point[]): Point => bezier(points, 0.5);

// The points where a line or a quadratic or cubic Bezier curve reaches furthest along x or y:
// its ends and the turning points between them, where the derivative of x or y is 0.
function extremes(points: Point[]): Point[] {
  const ts = [0, 1];
  for (const axis of ["x", "y"] as const) {
    // The derivative is a Bezier curve on these differences, of one degree less.
    const d = points.slice(1).map((p, i) => p[axis] - points[i][axis]);
    if (d.length === 2) ts.push(d[0] / (d[0] - d[1]));
    if (d.length === 3) {
      const [a, b, c] = [d[0] - 2 * d[1] + d[2], 2 * (d[1] - d[0]), d[0]];
      if (Math.abs(a) < 1e-9) ts.push(-c / b);
      else if (b * b >= 4 * a * c) ts.push(...[1, -1].map((sign) => (-b + sign * Math.sqrt(b * b - 4 * a * c)) / (2 * a)));
    }
  }
  // A division by 0 gives NaN or an infinity, which the range test drops.
  return ts.filter((t) => t >= 0 && t <= 1).map((t) => bezier(points, t));
}

interface EdgeShape {
  points: Point[]; // start, control points, end: a line, a quadratic or a cubic Bezier curve
  arrow: Point[] | null; // tip, then the two corners of the base
  labelAt: Point;
}

// The arrowhead Cytoscape draws: its "triangle" shape scaled by getArrowWidth().
function arrowSize(width: number): { length: number; half: number } {
  const size = Math.max((width * 13.37) ** 0.9, 29) * ARROW_SCALE;
  return { length: 0.3 * size, half: 0.15 * size };
}

// A loop goes up from the vertex and back; an edge with a control point is the quadratic curve
// through it, from border to border; any other edge is straight.
function edgeShape(edge: DrawnEdge, a: DrawnVertex, b: DrawnVertex, directed: boolean): EdgeShape {
  let points: Point[];
  if (a === b) {
    const reach = a.r + LOOP_REACH;
    points = [
      add(a, polar(LOOP_ENDS.start), a.r),
      add(a, polar(LOOP_ENDS.start - 10), reach),
      add(a, polar(LOOP_ENDS.end + 10), reach),
      add(a, polar(LOOP_ENDS.end), a.r),
    ];
  } else if (edge.control) {
    const control = edge.control;
    points = [add(a, unit(sub(control, a)), a.r), control, add(b, unit(sub(control, b)), b.r)];
  } else {
    const direction = unit(sub(b, a));
    points = [add(a, direction, a.r), add(b, direction, -b.r)];
  }
  const labelAt = middle(points);
  if (!directed) return { points, arrow: null, labelAt };
  const tip = points[points.length - 1];
  const direction = unit(sub(tip, points[points.length - 2]));
  const { length, half } = arrowSize(edge.width);
  const base = add(tip, direction, -length);
  const across = { x: -direction.y, y: direction.x };
  points[points.length - 1] = base;
  return { points, arrow: [tip, add(base, across, half), add(base, across, -half)], labelAt };
}

function shapes(drawing: Drawing): { edge: DrawnEdge; shape: EdgeShape }[] {
  const byId = new Map(drawing.vertices.map((v) => [v.id, v]));
  return drawing.edges.map((edge) => {
    const a = byId.get(edge.u);
    const b = byId.get(edge.v);
    if (!a || !b) throw new Error(`edge ${edge.u}-${edge.v} has an end that isn't drawn`);
    return { edge, shape: edgeShape(edge, a, b, drawing.directed) };
  });
}

// ---- SVG ----

function xml(text: string): string {
  return text.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
}

// fill="#rrggbb", with fill-opacity if the color is translucent.
function svgPaint(property: "fill" | "stroke", color: string): string {
  const { hex, alpha } = parseColor(color);
  return alpha < 1 ? `${property}="#${hex}" ${property}-opacity="${num(alpha)}"` : `${property}="#${hex}"`;
}

class Box {
  left = Infinity;
  top = Infinity;
  right = -Infinity;
  bottom = -Infinity;

  take({ x, y }: Point, rx: number, ry = rx): void {
    this.left = Math.min(this.left, x - rx);
    this.top = Math.min(this.top, y - ry);
    this.right = Math.max(this.right, x + rx);
    this.bottom = Math.max(this.bottom, y + ry);
  }
}

// One SVG with the drawing in screen pixels, no background.
export function toSvg(drawing: Drawing): string {
  const box = new Box();
  const lines: string[] = [];
  const labels: string[] = [];
  for (const { edge, shape } of shapes(drawing)) {
    const [start, ...rest] = shape.points;
    const command = ["L", "Q", "C"][rest.length - 1];
    const d = `M ${num(start.x)} ${num(start.y)} ${command} ${rest.map((p) => `${num(p.x)} ${num(p.y)}`).join(" ")}`;
    lines.push(`<path d="${d}" fill="none" ${svgPaint("stroke", edge.color)} stroke-width="${num(edge.width)}"/>`);
    for (const p of extremes(shape.points)) box.take(p, edge.width / 2);
    if (shape.arrow) {
      lines.push(`<polygon points="${shape.arrow.map((p) => `${num(p.x)},${num(p.y)}`).join(" ")}" ${svgPaint("fill", edge.color)}/>`);
      for (const p of shape.arrow) box.take(p, 0);
    }
    if (edge.label) {
      const { x, y } = shape.labelAt;
      labels.push(
        `<text x="${num(x)}" y="${num(y)}" text-anchor="middle" dominant-baseline="central" font-size="${EDGE_FONT_SIZE}" ` +
          `font-weight="${FONT_WEIGHT}" ${svgPaint("fill", PRINT.ink)} ${svgPaint("stroke", PRINT.paper)} stroke-width="${HALO}" ` +
          `stroke-linejoin="round" paint-order="stroke">${xml(edge.label)}</text>`,
      );
      // Text isn't measured here: a rough size keeps the label inside the picture.
      box.take(shape.labelAt, (edge.label.length * 0.6 * EDGE_FONT_SIZE + HALO) / 2, (1.2 * EDGE_FONT_SIZE + HALO) / 2);
    }
  }
  const vertices: string[] = [];
  for (const v of drawing.vertices) {
    vertices.push(
      `<circle cx="${num(v.x)}" cy="${num(v.y)}" r="${num(v.r)}" ${svgPaint("fill", v.fill)} ${svgPaint("stroke", PRINT.ink)} stroke-width="${VERTEX_BORDER_WIDTH}"/>`,
      `<text x="${num(v.x)}" y="${num(v.y)}" text-anchor="middle" dominant-baseline="central" font-size="${VERTEX_FONT_SIZE}" ` +
        `font-weight="${FONT_WEIGHT}" ${svgPaint("fill", v.text)}>${xml(v.label)}</text>`,
    );
    box.take(v, v.r + VERTEX_BORDER_WIDTH / 2);
  }
  if (box.left > box.right) box.take({ x: MARGIN, y: MARGIN }, 0);
  const [x, y] = [box.left - MARGIN, box.top - MARGIN];
  const [w, h] = [box.right - box.left + 2 * MARGIN, box.bottom - box.top + 2 * MARGIN];
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(w)}" height="${num(h)}" viewBox="${num(x)} ${num(y)} ${num(w)} ${num(h)}" font-family="${FONT_FAMILY}">`,
    ...lines,
    ...labels,
    ...vertices,
    "</svg>",
    "",
  ].join("\n");
}

// ---- TikZ ----

const LATEX_SPECIAL: Record<string, string> = {
  "#": "\\#",
  $: "\\$",
  "%": "\\%",
  "&": "\\&",
  _: "\\_",
  "{": "\\{",
  "}": "\\}",
  "~": "\\textasciitilde{}",
  "^": "\\textasciicircum{}",
  "\\": "\\textbackslash{}",
  "<": "\\textless{}",
  ">": "\\textgreater{}",
  "|": "\\textbar{}",
};

function latex(text: string): string {
  return text.replace(/[#$%&_{}~^\\<>|]/g, (c) => LATEX_SPECIAL[c]);
}

const pt = (px: number) => `${num(px * PT_PER_PX)}pt`;

function font(px: number): string {
  return `font=\\sffamily\\bfseries\\fontsize{${pt(px)}}{${pt(1.2 * px)}}\\selectfont`;
}

// One tikzpicture whose coordinates are the screen pixels: x=0.75pt, y=-0.75pt keeps the size
// (1 px = 0.75 pt) and makes y point down as on screen. Its header says which LaTeX packages it needs.
export function toTikz(drawing: Drawing): string {
  const colors = new Map<string, string>(); // rrggbb -> \definecolor line
  const color = (property: "fill" | "draw" | "text", value: string): string => {
    const { hex, alpha } = parseColor(value);
    const name = `ge${hex}`;
    colors.set(hex, `\\definecolor{${name}}{HTML}{${hex.toUpperCase()}}`);
    if (alpha >= 1) return `${property}=${name}`;
    // Fill opacity would fade the vertex's label too.
    return property === "fill" ? `fill=${name}, fill opacity=${num(alpha)}, text opacity=1` : `${property}=${name}, ${property} opacity=${num(alpha)}`;
  };
  const body: string[] = [];
  for (const v of drawing.vertices) {
    const options = [
      "circle",
      color("draw", PRINT.ink),
      `line width=${pt(VERTEX_BORDER_WIDTH)}`,
      color("fill", v.fill),
      color("text", v.text),
      `minimum size=${pt(2 * v.r)}`,
      "inner sep=0pt",
      font(VERTEX_FONT_SIZE),
    ];
    body.push(`\\node[${options.join(", ")}] (v${v.id}) at (${num(v.x)}, ${num(v.y)}) {${latex(v.label)}};`);
  }
  const arrow = drawing.directed ? "-latex" : "-";
  for (const { edge, shape } of shapes(drawing)) {
    const options = [color("draw", edge.color), `line width=${pt(edge.width)}`];
    const node = (position: string[]) =>
      edge.label
        ? ` node[${[...position, color("fill", PRINT.paper), color("text", PRINT.ink), "inner sep=1pt", font(EDGE_FONT_SIZE)].join(", ")}] {${latex(edge.label)}}`
        : "";
    if (drawing.directed) options.unshift(arrow);
    if (edge.u === edge.v) {
      // The SVG's cubic between the same border points. A node's angle anchors count on the page,
      // where y points up: the screen angle -115 is the anchor 115.
      const [, c1, c2] = shape.points;
      const [from, to] = [`(v${edge.u}.${-LOOP_ENDS.start})`, `(v${edge.u}.${-LOOP_ENDS.end})`];
      const controls = `.. controls (${num(c1.x)}, ${num(c1.y)}) and (${num(c2.x)}, ${num(c2.y)}) ..`;
      body.push(`\\draw[${options.join(", ")}] ${from} ${controls} ${to}${node(["midway"])};`);
      continue;
    }
    const [from, to] = [`(v${edge.u})`, `(v${edge.v})`];
    if (shape.points.length === 2) {
      body.push(`\\draw[${options.join(", ")}] ${from} --${node([])} ${to};`);
      continue;
    }
    // A curved edge: the cubic form of the SVG's quadratic curve from border to arrow tip. Each
    // control point lies on the line from its vertex's centre through the quadratic's control
    // point, so TikZ starts and ends the curve on the same border points as the SVG.
    const [start, control] = shape.points;
    const end = shape.arrow ? shape.arrow[0] : shape.points[2];
    const [c1, c2] = [add(start, sub(control, start), 2 / 3), add(end, sub(control, end), 2 / 3)];
    const controls = `.. controls (${num(c1.x)}, ${num(c1.y)}) and (${num(c2.x)}, ${num(c2.y)}) ..`;
    body.push(`\\draw[${options.join(", ")}] ${from} ${controls} ${to}${node(["midway"])};`);
  }
  return [
    "% A graph drawing for LaTeX. Needs \\usepackage{tikz} and no TikZ libraries.",
    "% Accented Latin letters in labels need \\usepackage[T1]{fontenc} under pdfLaTeX; other scripts need LuaLaTeX or XeLaTeX with a font that has them.",
    "\\begin{tikzpicture}[x=0.75pt, y=-0.75pt]",
    ...colors.values(),
    ...body,
    "\\end{tikzpicture}",
    "",
  ].join("\n");
}
