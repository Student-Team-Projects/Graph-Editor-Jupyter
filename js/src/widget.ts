import type { AnyModel, RenderProps } from "@anywidget/types";
import cytoscape, { type Core, type EventObject, type NodeSingular } from "cytoscape";
import { edgeId, idOfNode, nodeId, toElements, type ModelEdge, type ModelNode } from "./elements";
import {
  BORDER_GAP,
  captureRestState,
  createSimulation,
  DROP_ALPHA,
  endDrag,
  moveDrag,
  NODE_RADIUS,
  radiusForLabel,
  refreshForces,
  releaseDropped,
  keepInside,
  setBounds,
  START_ALPHA,
  startDrag,
  tidied,
  type Bounds,
  type GraphSimulation,
  type Link,
  type Vertex,
} from "./forces";
import {
  canvasScale,
  centredPan,
  clickVertex,
  easeInOut,
  hint,
  isRepeatClick,
  keyAction,
  wheelZoomFactor,
  type Click,
  type Selection,
} from "./interaction";
import { drawingOf, pngSize, toSvg, toTikz, type Drawing, type EdgeOnScreen } from "./export";
import { forgetPageOffset } from "./pageOffset";
import { Glide } from "./glide";
import { FONT_FAMILY, FONT_WEIGHT, drawableColor, graphStyle, readableText, VERTEX_FONT_SIZE, type Colors } from "./style";
import "./widget.css";

// Synced with GraphWidget traits in widget.py.
interface Model {
  nodes: ModelNode[];
  edges: ModelEdge[];
  directed: boolean;
  positions: Record<string, [number, number]>;
  width: number;
  height: number;
  can_undo: boolean;
  can_redo: boolean;
}

const PADDING = 20; // must match PADDING in widget.py
const LABEL_FONT = `${FONT_WEIGHT} ${VERTEX_FONT_SIZE}px ${FONT_FAMILY}`;
const ZOOM_STEP = 1.25;
const SVG_NS = "http://www.w3.org/2000/svg";

// Colors come from JupyterLab's theme variables, with plain fallbacks for other hosts.
function themeColor(el: HTMLElement, name: string, fallback: string): string {
  return getComputedStyle(el).getPropertyValue(name).trim() || fallback;
}

let measureContext: CanvasRenderingContext2D | null = null;
function labelWidth(label: string): number {
  measureContext ??= document.createElement("canvas").getContext("2d");
  if (!measureContext) return label.length * 8;
  measureContext.font = LABEL_FONT;
  return measureContext.measureText(label).width;
}

// A vertex's radius: what its label needs, or half the size the graph asks for if bigger.
function radiusOf({ label, size }: ModelNode): number {
  return Math.max(radiusForLabel(labelWidth(label)), (size ?? 0) / 2);
}

// A color from the graph as #rrggbb or rgba(...) (see drawableColor), with black or white text
// that reads on it for #rrggbb; null if the browser doesn't know it as a color or serializes it in
// a form Cytoscape can't draw, so the default look is used. Cached: the same few colors come
// back on every model change.
const paints = new Map<string, { fill: string; text: string } | null>();
function paint(color: string): { fill: string; text: string } | null {
  if (paints.has(color)) return paints.get(color)!;
  let result: { fill: string; text: string } | null = null;
  const context = document.createElement("canvas").getContext("2d");
  if (context) {
    // An unknown color leaves fillStyle as it was; try from two different colors to tell.
    const parsed = ["#000001", "#000002"].map((start) => {
      context.fillStyle = start;
      context.fillStyle = color;
      return String(context.fillStyle);
    });
    const fill = parsed[0] === parsed[1] ? drawableColor(parsed[0]) : null;
    // Opaque colors come back as #rrggbb; with transparency as rgba(...), which Cytoscape draws opaque.
    if (fill) result = { fill, text: fill.startsWith("#") ? readableText(fill) : "" };
  }
  paints.set(color, result);
  return result;
}

type ArrangeMode = "crossings" | "looks";
const ARRANGE_LABEL = "Arrange ▾";
const ARRANGE_CHOICES: [ArrangeMode, string, string][] = [
  ["crossings", "Fewest crossings", "As few edge crossings as possible; none if the graph is planar"],
  ["looks", "Looks", "Symmetric and even, like a circle or rings, even if more edges cross"],
];

type ExportFormat = "png" | "svg" | "tikz";
const EXPORT_CHOICES: [ExportFormat, string, string][] = [
  ["png", "PNG", "A picture for slides, documents and web pages"],
  ["svg", "SVG", "A vector picture that stays sharp at any size, for Inkscape, browsers and documents"],
  ["tikz", "TikZ", "LaTeX code for a tikzpicture, to paste into a document that loads the tikz package"],
];
const EXPORT_FILES: Record<ExportFormat, { name: string; type: string }> = {
  png: { name: "graph.png", type: "image/png" },
  svg: { name: "graph.svg", type: "image/svg+xml" },
  tikz: { name: "graph.tex", type: "application/x-tex" },
};

function button(text: string, title: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.className = "ge-button";
  b.textContent = text;
  b.title = title;
  return b;
}

function themeColors(el: HTMLElement): Colors {
  return {
    ink: themeColor(el, "--jp-ui-font-color0", "#1a1a1a"),
    paper: themeColor(el, "--jp-layout-color0", "#ffffff"),
    accent: themeColor(el, "--jp-brand-color1", "#1976d2"),
    accentSoft: themeColor(el, "--jp-brand-color3", "#bbdefb"),
  };
}

export class GraphEditor {
  private vertices = new Map<number, Vertex>();
  private links: Link[] = []; // edges between two different vertices
  private modelNodes = new Map<number, ModelNode>(); // as Python sent them, with their look
  private directed = false;
  private selection: Selection = null;
  private force = false;
  private readonly simulation: GraphSimulation;
  private readonly cy: Core;
  private readonly container = document.createElement("div");
  private readonly forceButton = button("Force: off", "Turn physics on or off");
  private readonly undoButton = button("Undo", "Undo (Ctrl+Z)");
  private readonly redoButton = button("Redo", "Redo (Ctrl+Y)");
  private readonly arrangeButton = button(ARRANGE_LABEL, "Redraw the graph: fewest crossings, or for looks");
  // The choice Arrange offers (the user, 2026-11-23): its own little menu under the button.
  private readonly arrangeMenu = document.createElement("div");
  private readonly exportButton = button("Export ▾", "Save the drawing as a PNG or SVG picture, or as TikZ code for LaTeX");
  private readonly exportMenu = document.createElement("div");
  private readonly glide = new Glide();
  private readonly help = document.createElement("span");
  // Dashed line from the selected vertex to the pointer: the edge the next click would add.
  private readonly preview = document.createElementNS(SVG_NS, "svg");
  private readonly previewLine = document.createElementNS(SVG_NS, "line");
  private pointer: { x: number; y: number } | null = null; // rendered coordinates
  private hovered: number | null = null; // vertex under the pointer
  private dragging = false;
  private moveRecorded = false;
  private lastAdd: Click | null = null; // the click that last added a vertex
  private structureKey = "";
  private scale = 1; // see scaleToCanvas
  private room: Bounds | undefined; // see updateRoom

  constructor(private readonly model: AnyModel<Model>, el: HTMLElement, signal: AbortSignal) {
    el.classList.add("graph-editor");

    const toolbar = document.createElement("div");
    toolbar.className = "ge-toolbar";
    const zoomOut = button("−", "Zoom out");
    const zoomIn = button("+", "Zoom in");
    const fit = button("Fit", "Show the whole graph");
    this.help.className = "ge-help";
    const arrangeAnchor = document.createElement("span");
    arrangeAnchor.className = "ge-menu-anchor";
    this.arrangeMenu.className = "ge-menu";
    this.arrangeMenu.setAttribute("role", "menu");
    this.arrangeMenu.hidden = true;
    this.arrangeButton.setAttribute("aria-haspopup", "menu");
    this.arrangeButton.setAttribute("aria-expanded", "false");
    for (const [mode, label, title] of ARRANGE_CHOICES) {
      const item = button(label, title);
      item.classList.add("ge-menu-item");
      item.setAttribute("role", "menuitem");
      item.dataset.mode = mode;
      this.arrangeMenu.append(item);
    }
    arrangeAnchor.append(this.arrangeButton, this.arrangeMenu);
    const exportAnchor = document.createElement("span");
    exportAnchor.className = "ge-menu-anchor";
    this.exportMenu.className = "ge-menu";
    this.exportMenu.setAttribute("role", "menu");
    this.exportMenu.hidden = true;
    this.exportButton.setAttribute("aria-haspopup", "menu");
    this.exportButton.setAttribute("aria-expanded", "false");
    for (const [format, label, title] of EXPORT_CHOICES) {
      const item = button(label, title);
      item.classList.add("ge-menu-item");
      item.setAttribute("role", "menuitem");
      item.dataset.format = format;
      this.exportMenu.append(item);
    }
    exportAnchor.append(this.exportButton, this.exportMenu);
    toolbar.append(this.forceButton, arrangeAnchor, this.undoButton, this.redoButton, zoomOut, zoomIn, fit, exportAnchor);

    this.container.className = "ge-canvas";
    this.container.tabIndex = 0;
    // The hint goes below the canvas: its length changes on selection and must not move the canvas.
    el.append(toolbar, this.container, this.help);
    this.sizeContainer();

    this.cy = cytoscape({
      container: this.container,
      layout: { name: "preset" },
      autounselectify: true, // selection is ours, so clicks behave the same everywhere
      boxSelectionEnabled: false,
      userZoomingEnabled: false, // the plain wheel keeps scrolling the notebook; see onWheel
      minZoom: 0.2,
      maxZoom: 5,
      style: graphStyle(themeColors(el)),
    });
    // The widget is created before Jupyter attaches it to the page: until then the canvas has
    // no size and theme colours can't be read. Refresh both once it is visible.
    const observer = new ResizeObserver(() => {
      this.cy.resize();
      this.cy.style(graphStyle(themeColors(el)));
      this.scaleToCanvas();
    });
    observer.observe(this.container);
    signal.addEventListener("abort", () => observer.disconnect());
    signal.addEventListener("abort", () => this.cy.destroy());
    this.preview.classList.add("ge-preview");
    this.preview.append(this.previewLine);
    this.container.append(this.preview);

    this.simulation = createSimulation()
      .on("tick", () => this.onTick())
      .on("end", () => {
        releaseDropped([...this.vertices.values()]);
        this.sendPositions();
      });
    signal.addEventListener("abort", () => this.simulation.stop());
    signal.addEventListener("abort", () => this.glide.cancel());

    this.forceButton.addEventListener("click", () => this.setForce(!this.force), { signal });
    this.arrangeButton.addEventListener("click", () => this.showArrangeMenu(this.arrangeMenu.hidden), { signal });
    this.arrangeMenu.addEventListener("click", (e) => {
      const mode = (e.target as HTMLElement).closest<HTMLElement>("[data-mode]")?.dataset.mode;
      if (mode === "crossings" || mode === "looks") this.arrange(mode);
    }, { signal });
    // The menu closes on a click anywhere else, and on Escape.
    document.addEventListener("pointerdown", (e) => {
      if (!arrangeAnchor.contains(e.target as Node)) this.showArrangeMenu(false);
    }, { signal });
    arrangeAnchor.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || this.arrangeMenu.hidden) return;
      e.stopPropagation();
      this.showArrangeMenu(false);
      this.arrangeButton.focus();
    }, { signal });
    this.exportButton.addEventListener("click", () => this.showExportMenu(this.exportMenu.hidden), { signal });
    this.exportMenu.addEventListener("click", (e) => {
      const format = (e.target as HTMLElement).closest<HTMLElement>("[data-format]")?.dataset.format;
      // A failed export stays a rejected promise: the browser reports it with its stack.
      if (format === "png" || format === "svg" || format === "tikz") void this.exportAs(format);
    }, { signal });
    document.addEventListener("pointerdown", (e) => {
      if (!exportAnchor.contains(e.target as Node)) this.showExportMenu(false);
    }, { signal });
    exportAnchor.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || this.exportMenu.hidden) return;
      e.stopPropagation();
      this.showExportMenu(false);
      this.exportButton.focus();
    }, { signal });
    this.undoButton.addEventListener("click", () => this.edit({ type: "undo" }), { signal });
    this.redoButton.addEventListener("click", () => this.edit({ type: "redo" }), { signal });
    // After a toolbar click, keyboard shortcuts (Ctrl+Z, Delete) go to the graph again.
    toolbar.addEventListener("click", (e) => {
      if (e.target instanceof HTMLButtonElement) this.container.focus();
    }, { signal });
    zoomIn.addEventListener("click", () => this.zoomBy(ZOOM_STEP), { signal });
    zoomOut.addEventListener("click", () => this.zoomBy(1 / ZOOM_STEP), { signal });
    fit.addEventListener("click", () => this.cy.fit(undefined, PADDING), { signal });
    this.container.addEventListener("keydown", (e) => this.onKeyDown(e), { signal });
    // Not passive: Ctrl+wheel must not zoom the whole browser page.
    this.container.addEventListener("wheel", (e) => this.onWheel(e), { signal, passive: false });
    this.container.addEventListener("mouseleave", () => this.movePointer(null, null), { signal });
    // Keep Cytoscape's idea of where the canvas is on the page fresh (see pageOffset.ts).
    // Scroll events don't bubble, so listen in the capture phase to hear every scroller.
    const forget = () => forgetPageOffset(this.cy);
    document.addEventListener("scroll", forget, { signal, capture: true, passive: true });
    this.container.addEventListener("pointerenter", forget, { signal });
    this.container.addEventListener("pointerdown", forget, { signal, capture: true });
    this.bindGraphEvents();

    const onModelChange = () => this.loadFromModel();
    for (const trait of ["nodes", "edges", "directed", "positions", "width", "height"]) {
      model.on(`change:${trait}`, onModelChange);
      signal.addEventListener("abort", () => model.off(`change:${trait}`, onModelChange));
    }
    const onHistoryChange = () => this.updateHistoryButtons();
    for (const trait of ["can_undo", "can_redo"]) {
      model.on(`change:${trait}`, onHistoryChange);
      signal.addEventListener("abort", () => model.off(`change:${trait}`, onHistoryChange));
    }
    const onMessage = (msg: unknown) => this.onCustomMessage(msg);
    model.on("msg:custom", onMessage);
    signal.addEventListener("abort", () => model.off("msg:custom", onMessage));
    this.updateHistoryButtons();
    this.loadFromModel();
    // Force starts on (team decision 2026-10-23), with the drawing already tidied: showing the
    // first layout and then moving every vertex looked like a jump.
    this.setForce(true, true);
  }

  // ---- coordinates ----

  private get w(): number {
    return this.model.get("width");
  }

  private get h(): number {
    return this.model.get("height");
  }

  private sizeContainer(): void {
    this.container.style.width = `${this.w}px`;
    // Not a fixed height: a narrower canvas must stay the same shape as the drawing area.
    this.container.style.aspectRatio = `${this.w} / ${this.h}`;
  }

  // Keeps the whole drawing area visible when the canvas is narrow. Acts only when the scale
  // really changes: Jupyter also reports size 0 and back when a cell scrolls out of view, and
  // that must not undo the user's zoom.
  private scaleToCanvas(): void {
    const width = this.container.clientWidth;
    if (width === 0) return;
    const scale = canvasScale(width, this.w);
    if (scale === this.scale) return;
    this.scale = scale;
    this.cy.viewport({ zoom: scale, pan: { x: 0, y: 0 } });
  }

  private toScreen([x, y]: [number, number]): [number, number] {
    return [PADDING + x * (this.w - 2 * PADDING), PADDING + y * (this.h - 2 * PADDING)];
  }

  private toModel(x: number, y: number): [number, number] {
    return [(x - PADDING) / (this.w - 2 * PADDING), (y - PADDING) / (this.h - 2 * PADDING)];
  }

  // Where a dragged vertex may go: the canvas, and when the view is zoomed out or panned past it,
  // all of the visible area too. Before, vertices stayed in the canvas rectangle even when zoomed
  // out, so the graph couldn't be moved into the space around it (the user, 2026-11-05).
  private dragBounds(): Bounds {
    const canvas = { left: 0, top: 0, right: this.w, bottom: this.h };
    if (!this.cy?.extent || !this.container?.clientWidth) return canvas;
    const seen = this.cy.extent();
    if (![seen.x1, seen.y1, seen.x2, seen.y2].every(Number.isFinite)) return canvas;
    return {
      left: Math.min(canvas.left, seen.x1),
      top: Math.min(canvas.top, seen.y1),
      right: Math.max(canvas.right, seen.x2),
      bottom: Math.max(canvas.bottom, seen.y2),
    };
  }

  // Where physics keeps vertices: the canvas, grown to take in every vertex where it is now (with
  // room for the push off the border). It is worked out again only when vertices are put somewhere
  // (dragged, loaded, arranged), never when the view moves: following the view, the border pushed
  // the graph along when the user scrolled or zoomed (the user, 2026-11-05).
  // `dragged`: only grow the room to take in this vertex. Worked out from every vertex during a
  // drag, the room grew by the border margin each time the pointer moved, wherever physics had
  // pushed a vertex against it, and the graph could walk off past the canvas (the user, 2026-11-05).
  private updateRoom(dragged?: Vertex): void {
    const canvas = { left: 0, top: 0, right: this.w, bottom: this.h };
    const room = dragged ? { ...(this.room ?? canvas) } : canvas;
    for (const v of dragged ? [dragged] : this.vertices.values()) {
      const [x, y] = [v.x ?? 0, v.y ?? 0];
      // Only vertices sticking out of the canvas grow the room: one near its edge (the first
      // layout puts vertices 20 px from it) let the graph go 12 px past the canvas.
      if (x - v.r >= 0 && y - v.r >= 0 && x + v.r <= this.w && y + v.r <= this.h) continue;
      const margin = v.r + BORDER_GAP;
      room.left = Math.min(room.left, (v.x ?? 0) - margin);
      room.top = Math.min(room.top, (v.y ?? 0) - margin);
      room.right = Math.max(room.right, (v.x ?? 0) + margin);
      room.bottom = Math.max(room.bottom, (v.y ?? 0) + margin);
    }
    this.room = room;
    setBounds(this.simulation, room);
  }

  private clamp(v: Vertex): void {
    keepInside(v, this.room ?? { left: 0, top: 0, right: this.w, bottom: this.h });
  }

  // What force mode takes from the drawing as it is now: a common edge length to tidy towards.
  private captureRestState(): void {
    this.updateRoom();
    captureRestState(this.simulation, [...this.vertices.values()], this.links, { width: this.w, height: this.h }, this.room);
  }

  // Zooms around a point in rendered coordinates, the canvas centre by default.
  private zoomBy(factor: number, at = { x: this.w / 2, y: this.h / 2 }): void {
    const level = Math.min(Math.max(this.cy.zoom() * factor, this.cy.minZoom()), this.cy.maxZoom());
    this.cy.zoom({ level, renderedPosition: at });
    this.updatePreview();
  }

  // ---- state from Python ----

  // Rebuilds vertices and edges from the model. Vertices already shown keep their
  // current position; Python's positions are used only for new ones.
  private loadFromModel(): void {
    const positions = this.model.get("positions");
    const next = new Map<number, Vertex>();
    this.modelNodes = new Map(this.model.get("nodes").map((n) => [n.id, n]));
    for (const node of this.modelNodes.values()) {
      const { id, label } = node;
      const old = this.vertices.get(id);
      const r = radiusOf(node);
      if (old) {
        old.label = label;
        old.r = r;
        next.set(id, old);
      } else {
        const [x, y] = this.toScreen(positions[String(id)] ?? [0.5, 0.5]);
        next.set(id, { id, label, r, x, y });
      }
    }
    this.vertices = next;
    this.updateRoom(); // positions from Python may be past the canvas: don't push them back

    this.directed = this.model.get("directed") ?? false;
    const edges = this.model.get("edges").filter(({ u, v }) => next.has(u) && next.has(v));
    // Physics needs one spring per pair: u -> v and v -> u of a directed graph are one line to it.
    const pairs = new Set<string>();
    this.links = [];
    for (const { u, v } of edges) {
      if (u === v || pairs.has(edgeId(u, v))) continue;
      pairs.add(edgeId(u, v));
      this.links.push({ source: next.get(u)!, target: next.get(v)! });
    }

    if (this.selection?.kind === "vertex" && !next.has(this.selection.id)) this.selection = null;
    const s = this.selection;
    if (s?.kind === "edge" && !edges.some(({ u, v }) => this.edgeKey(u, v) === this.edgeKey(s.u, s.v))) this.selection = null;

    this.syncElements(edges);
    refreshForces(this.simulation, [...this.vertices.values()], this.links);
    // Only real structure changes restart physics; position updates we sent ourselves must not.
    const key = JSON.stringify([this.model.get("nodes"), this.model.get("edges"), this.directed]);
    if (this.force && key !== this.structureKey) this.simulation.alpha(START_ALPHA).restart();
    this.structureKey = key;
  }

  // Adds, updates and removes Cytoscape elements so they match the model, without
  // recreating elements that still exist (a vertex being dragged must survive).
  private syncElements(edges: ModelEdge[]): void {
    const wanted = toElements(
      [...this.vertices.values()].map(({ id, label }) => this.modelNodes.get(id) ?? { id, label }),
      edges,
      this.directed,
      (id) => ({ x: this.vertices.get(id)!.x ?? 0, y: this.vertices.get(id)!.y ?? 0 }),
      radiusOf,
      paint,
    );
    const wantedIds = new Set(wanted.map((e) => e.data.id));
    this.sizeContainer();
    this.cy.batch(() => {
      this.cy.elements().filter((e) => !wantedIds.has(e.id())).remove();
      for (const def of wanted) {
        const existing = this.cy.getElementById(def.data.id!);
        if (existing.nonempty()) existing.data(def.data);
        else this.cy.add(def);
      }
    });
    this.cy.resize();
    this.updatePositions();
  }

  private currentPositions(): Record<string, [number, number]> {
    const positions: Record<string, [number, number]> = {};
    for (const v of this.vertices.values()) positions[String(v.id)] = this.toModel(v.x ?? 0, v.y ?? 0);
    return positions;
  }

  private sendPositions(): void {
    this.model.set("positions", this.currentPositions());
    this.model.save_changes();
  }

  // Edits go to Python with the positions on screen, so undo restores exactly those.
  private edit(msg: Record<string, unknown>): void {
    if (msg.type === "undo" || msg.type === "redo") this.glide.finish();
    this.model.send({ ...msg, positions: this.currentPositions() });
  }

  // Layout can take a few seconds for non-planar graphs; the reply is a set_positions message.
  private showArrangeMenu(open: boolean): void {
    if (open) this.showExportMenu(false);
    this.arrangeMenu.hidden = !open;
    this.arrangeButton.setAttribute("aria-expanded", String(open));
    if (open) this.arrangeMenu.querySelector<HTMLButtonElement>("button")?.focus();
  }

  private arrange(mode: ArrangeMode): void {
    this.showArrangeMenu(false);
    this.arrangeButton.disabled = true;
    this.arrangeButton.textContent = "Arranging…";
    this.edit({ type: "arrange", mode });
  }

  private showExportMenu(open: boolean): void {
    if (open) this.showArrangeMenu(false);
    this.exportMenu.hidden = !open;
    this.exportButton.setAttribute("aria-expanded", String(open));
    if (open) this.exportMenu.querySelector<HTMLButtonElement>("button")?.focus();
  }

  // ---- export ----

  private async exportAs(format: ExportFormat): Promise<void> {
    this.showExportMenu(false);
    const drawing = this.drawing();
    const { name, type } = EXPORT_FILES[format];
    const blob = format === "tikz"
      ? new Blob([toTikz(drawing)], { type })
      : format === "svg"
        ? new Blob([toSvg(drawing)], { type })
        : await this.rasterize(toSvg(drawing));
    this.save(blob, name);
  }

  // What the editor draws now: vertices where they are on screen (the positions trait lags behind
  // while physics runs), edges bent as Cytoscape bends them, the look from the graph's
  // attributes, no selection.
  private drawing(): Drawing {
    const vertices = [...this.vertices.values()];
    const elements = toElements(
      vertices.map(({ id, label }) => this.modelNodes.get(id) ?? { id, label }),
      this.model.get("edges"),
      this.directed,
      (id) => ({ x: this.vertices.get(id)!.x ?? 0, y: this.vertices.get(id)!.y ?? 0 }),
      ({ id }) => this.vertices.get(id)!.r,
      paint,
    );
    return drawingOf(elements, this.directed, (id) => this.edgeOnScreen(id));
  }

  // Cytoscape gives an edge it can't draw (the centre of one vertex lies inside the other) ends that aren't numbers,
  // and a straight edge no control points.
  private edgeOnScreen(id: string): EdgeOnScreen {
    const edge = this.cy.getElementById(id);
    const [start, end] = [edge.sourceEndpoint(), edge.targetEndpoint()];
    if (![start.x, start.y, end.x, end.y].every(Number.isFinite)) return { kind: "hidden" };
    const controls = edge.controlPoints();
    if (!controls) return { kind: "straight" };
    if (controls.length !== 1) throw new Error(`edge ${id} has ${controls.length} control points; the export draws one`);
    return { kind: "curve", control: { x: controls[0].x, y: controls[0].y } };
  }

  // The SVG drawn on white at the size pngSize gives: SVG is the one definition of the picture.
  private async rasterize(svg: string): Promise<Blob> {
    const image = new Image();
    const loaded = new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Export: the browser could not load the SVG to make a PNG"));
    });
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    try {
      await loaded;
      const canvas = document.createElement("canvas");
      const { width, height } = pngSize(image.naturalWidth, image.naturalHeight);
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Export: no 2D canvas to draw the PNG on");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, EXPORT_FILES.png.type));
      if (!blob) throw new Error("Export: the canvas gave no PNG");
      return blob;
    } catch (error) {
      console.error(error);
      throw error;
    }
  }

  private save(blob: Blob, name: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    // The download has started from the URL by now; revoking it at once cancels it in some browsers.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  // After Arrange, undo or redo, vertices glide to the spots Python sent. After Arrange
  // (`settle`), force mode then tidies up as when the editor opens.
  private onCustomMessage(msg: unknown): void {
    const m = msg as { type?: string; positions?: Record<string, [number, number]>; settle?: boolean; mode?: string };
    if (m.type !== "set_positions" || !m.positions) return;
    this.arrangeButton.disabled = false;
    this.arrangeButton.textContent = ARRANGE_LABEL;
    const moves: { v: Vertex; x0: number; y0: number; x1: number; y1: number }[] = [];
    for (const v of this.vertices.values()) {
      const p = m.positions[String(v.id)];
      if (!p) continue;
      const [x1, y1] = this.toScreen(p);
      moves.push({ v, x0: v.x ?? 0, y0: v.y ?? 0, x1, y1 });
    }
    this.simulation.stop();
    // After Arrange in force mode, glide straight to where force mode will leave the new drawing:
    // tidied (fewest crossings), instead of to the layout itself with force mode moving everything
    // again afterwards. Looks: exactly as laid out, and physics stays at rest until a vertex is
    // touched; then it tidies as usual and the drawing loses its looks (the user, 2026-11-26).
    const ready = this.force && (m.settle ?? false);
    if (ready) {
      for (const move of moves) [move.v.x, move.v.y] = [move.x1, move.y1];
      this.captureRestState();
      const ends = m.mode === "looks"
        ? new Map<Vertex, [number, number]>()
        : tidied(this.simulation, [...this.vertices.values()], this.links);
      for (const move of moves) {
        [move.v.x, move.v.y] = [move.x0, move.y0];
        [move.x1, move.y1] = ends.get(move.v) ?? [move.x1, move.y1];
      }
    }
    // After Arrange the view also glides, keeping its zoom, so the redrawn graph ends up in the
    // middle of what the user sees (the user, 2026-11-05).
    const pan0 = this.cy.pan();
    const pan1 = m.settle && moves.length > 0
      ? centredPan(moves.map(({ x1, y1 }) => [x1, y1]), this.cy.zoom(), this.cy.width(), this.cy.height())
      : pan0;
    const reduceMotion = globalThis.window?.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    this.glide.start((t) => {
      const k = easeInOut(t);
      for (const { v, x0, y0, x1, y1 } of moves) {
        if (this.cy.getElementById(nodeId(v.id)).grabbed()) continue;
        v.x = x0 + (x1 - x0) * k;
        v.y = y0 + (y1 - y0) * k;
      }
      if (pan1 !== pan0) this.cy.pan({ x: pan0.x + (pan1.x - pan0.x) * k, y: pan0.y + (pan1.y - pan0.y) * k });
      this.updatePositions();
    }, () => this.finishGlide(ready), reduceMotion);
  }

  // `ready`: the vertices glided to the drawing force mode will leave as it is (after Arrange; its
  // rest state was captured before the glide), so physics has nothing left to do.
  private finishGlide(ready: boolean): void {
    for (const v of this.vertices.values()) {
      v.vx = 0;
      v.vy = 0;
    }
    this.updateRoom(); // Undo may bring vertices back from past the canvas
    if (!ready) this.captureRestState();
    else this.coolDown();
    this.updatePositions();
    if (ready) this.sendPositions();
  }

  // After the drawing was tidied at once, the simulation is as if it had run and cooled down. It
  // never ran, so it was still at d3's starting alpha of 1, and the first grab moved the whole
  // graph up to 88 px while the vertex was held still.
  private coolDown(): void {
    this.simulation.alpha(0);
  }

  private updateHistoryButtons(): void {
    this.undoButton.disabled = !this.model.get("can_undo");
    this.redoButton.disabled = !this.model.get("can_redo");
  }

  // ---- drawing ----

  private updatePositions(): void {
    const s = this.selection;
    this.cy.batch(() => {
      for (const v of this.vertices.values()) {
        const node = this.cy.getElementById(nodeId(v.id));
        if (!node.grabbed()) node.position({ x: v.x ?? 0, y: v.y ?? 0 });
        node.toggleClass("ge-selected", s?.kind === "vertex" && s.id === v.id);
      }
      this.cy.edges().forEach((edge) => {
        const selected = s?.kind === "edge" && edge.id() === this.edgeKey(s.u, s.v);
        edge.toggleClass("ge-selected", selected);
      });
    });
    const text = hint(s);
    if (this.help.textContent !== text) this.help.textContent = text;
    this.updatePreview();
  }

  private updatePreview(): void {
    const selectedId = this.selection?.kind === "vertex" ? this.selection.id : null;
    const from = selectedId === null ? null : this.cy.getElementById(nodeId(selectedId));
    if (!from || from.empty() || !this.pointer || this.dragging) {
      this.preview.style.display = "none";
      return;
    }
    // Snaps to the vertex under the pointer, and runs border to border, not centre to centre.
    const to = this.hovered !== null && this.hovered !== selectedId ? this.cy.getElementById(nodeId(this.hovered)) : null;
    const a = from.renderedPosition();
    const b = to?.nonempty() ? to.renderedPosition() : this.pointer;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const startGap = from.renderedWidth() / 2;
    const endGap = to?.nonempty() ? to.renderedWidth() / 2 : 0;
    if (length <= startGap + endGap) {
      this.preview.style.display = "none";
      return;
    }
    const ux = (b.x - a.x) / length;
    const uy = (b.y - a.y) / length;
    this.previewLine.setAttribute("x1", String(a.x + ux * startGap));
    this.previewLine.setAttribute("y1", String(a.y + uy * startGap));
    this.previewLine.setAttribute("x2", String(b.x - ux * endGap));
    this.previewLine.setAttribute("y2", String(b.y - uy * endGap));
    this.preview.style.display = "";
  }

  private movePointer(at: { x: number; y: number } | null, hovered: number | null): void {
    this.pointer = at;
    this.hovered = hovered;
    this.updatePreview();
  }

  private onTick(): void {
    for (const v of this.vertices.values()) this.clamp(v);
    this.updatePositions();
  }

  // ---- modes ----

  // `atOnce`: tidy the drawing right away instead of letting it drift there (when the editor opens).
  private setForce(on: boolean, atOnce = false): void {
    this.force = on;
    this.forceButton.textContent = on ? "Force: on" : "Force: off";
    this.forceButton.setAttribute("aria-pressed", String(on));
    if (on && atOnce) {
      this.captureRestState();
      for (const [v, [x, y]] of tidied(this.simulation, [...this.vertices.values()], this.links)) [v.x, v.y] = [x, y];
      this.coolDown();
      this.updatePositions();
      this.sendPositions();
    } else if (on) {
      this.captureRestState();
      this.simulation.alpha(START_ALPHA).restart();
    } else {
      // Freezing keeps every vertex exactly where it is now.
      this.simulation.stop();
      releaseDropped([...this.vertices.values()]);
      for (const v of this.vertices.values()) {
        v.vx = 0;
        v.vy = 0;
      }
      this.sendPositions();
    }
  }

  // ---- selection ----

  private select(selection: Selection): void {
    this.selection = selection;
    this.updatePositions();
  }

  private edgeEnds(e: EventObject): [number, number] {
    const edge = e.target;
    return [idOfNode(edge.source().id()), idOfNode(edge.target().id())];
  }

  // The id of the edge u-v, or u -> v in a directed graph.
  private edgeKey(u: number, v: number): string {
    return edgeId(u, v, this.directed);
  }

  private hasEdge(u: number, v: number): boolean {
    return this.cy.getElementById(this.edgeKey(u, v)).nonempty();
  }

  // ---- input ----

  private bindGraphEvents(): void {
    const cy = this.cy;
    cy.on("tap", "node", (e) => {
      this.container.focus();
      if (this.isRepeatOfAdd(e)) return;
      this.onClickVertex(idOfNode(e.target.id()));
    });
    cy.on("tap", "edge", (e) => {
      this.container.focus();
      const [u, v] = this.edgeEnds(e);
      const s = this.selection;
      const selected = s?.kind === "edge" && this.edgeKey(s.u, s.v) === this.edgeKey(u, v);
      this.select(selected ? null : { kind: "edge", u, v });
    });
    // Plain `tap`, not `onetap`: that one waits 250 ms to rule out a double click, which made
    // new vertices appear late. Double-click removes nothing (research/06).
    cy.on("tap", (e) => {
      if (e.target !== cy) return;
      this.container.focus();
      if (this.isRepeatOfAdd(e)) return;
      if (this.selection) {
        this.select(null);
      } else {
        const [x, y] = this.toModel(e.position.x, e.position.y);
        this.lastAdd = { ...e.renderedPosition, time: e.timeStamp };
        this.edit({ type: "add_node", x, y });
      }
    });
    cy.on("mousemove", (e) => {
      const target = e.target;
      const hovered = target !== cy && target.isNode() ? idOfNode(target.id()) : null;
      this.movePointer(e.renderedPosition, hovered);
    });
    cy.on("viewport", () => this.updatePreview());

    cy.on("grab", "node", (e?: EventObject) => {
      // A manual drag takes over from Arrange/Undo; never resume its old trajectory.
      if (this.glide.cancel()) this.finishGlide(false);
      this.dragging = true;
      const vertex = e ? this.vertices.get(idOfNode(e.target.id())) : undefined;
      if (this.force && vertex) startDrag(vertex, [...this.vertices.values()]);
      this.moveRecorded = false;
      this.updatePreview();
      if (this.force) this.simulation.alphaTarget(0.3).restart();
    });
    cy.on("drag", "node", (e) => {
      const node: NodeSingular = e.target;
      const vertex = this.vertices.get(idOfNode(node.id()));
      if (!vertex) return;
      if (!this.moveRecorded) {
        // A grab without movement is a click; only a real drag becomes an undo step.
        this.moveRecorded = true;
        this.edit({ type: "move" });
      }
      const p = node.position();
      vertex.x = p.x;
      vertex.y = p.y;
      keepInside(vertex, this.dragBounds());
      if (vertex.x !== p.x || vertex.y !== p.y) node.position({ x: vertex.x!, y: vertex.y! });
      this.updateRoom(vertex); // the graph may follow it out there
      // Force mode: held under the pointer; vertices and edges around react through the physics.
      if (this.force) moveDrag(vertex, vertex.x!, vertex.y!);
    });
    cy.on("free", "node", (e) => {
      this.dragging = false;
      const vertex = this.vertices.get(idOfNode(e.target.id()));
      if (!vertex) return;
      if (this.force) {
        // The vertex stays where it was dropped while the graph comes after it and settles.
        endDrag(vertex);
        this.simulation.alphaTarget(0).alpha(DROP_ALPHA).restart();
      } else {
        this.sendPositions();
      }
    });
  }

  private isRepeatOfAdd(e: EventObject): boolean {
    const repeat = isRepeatClick(this.lastAdd, { ...e.renderedPosition, time: e.timeStamp });
    if (repeat) this.lastAdd = null;
    return repeat;
  }

  private onClickVertex(id: number): void {
    const result = clickVertex(this.selection, id, (u, v) => this.hasEdge(u, v));
    if (result.addEdge) this.edit({ type: "add_edge", u: result.addEdge[0], v: result.addEdge[1] });
    this.select(result.selection);
  }

  private onKeyDown(e: KeyboardEvent): void {
    const s = this.selection;
    const action = keyAction(e, s);
    if (action === null) return;
    if (action === "undo" || action === "redo") {
      this.edit({ type: action });
    } else if (action === "remove" && s) {
      if (s.kind === "vertex") this.edit({ type: "remove_node", id: s.id });
      else this.edit({ type: "remove_edge", u: s.u, v: s.v });
      this.select(null);
    } else {
      this.select(null);
    }
    // Handled here: keep the key away from JupyterLab's own shortcuts (its own undo too).
    e.preventDefault();
    e.stopPropagation();
  }

  // A plain wheel scrolls the notebook; Ctrl+wheel (or a touchpad pinch) zooms at the pointer.
  private onWheel(e: WheelEvent): void {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const rect = this.container.getBoundingClientRect();
    const at = { x: e.clientX - rect.left - this.container.clientLeft, y: e.clientY - rect.top - this.container.clientTop };
    this.zoomBy(wheelZoomFactor(e.deltaY, e.deltaMode), at);
  }
}

function render({ model, el, signal }: RenderProps<Model>): void {
  new GraphEditor(model, el, signal);
}

export default { render };
