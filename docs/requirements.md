# Requirements

Source: the professor, after our presentation (October 2026). Written down from memory by the team, so correct anything that is off.

## Main deliverable

A graph representation tool for Jupyter: you give it a graph, and it shows it in a simple, clean editor that you can interact with.

**Reference UI:** CS Academy graph editor, https://csacademy.com/app/graph_editor/

## Required behaviour

1. **Simple, clean graph view** in the style of CS Academy.
2. **Force mode on/off:**
   - **Frozen (force off):** you drag vertices anywhere and they stay exactly where you drop them.
   - **Unfrozen (force on):** a physics simulation runs. If you drag a vertex too close to others, they get pushed away and spring back.
3. **First layout when a graph is shown:**
   - If the graph is **planar**, draw it with **no edge crossings**.
   - If it is **not planar**, draw it with **as few crossings as possible**.

## Layout priority (decided 2026-11-05)

Following the professor's requirement for the first layout:

1. **Fewest crossings first.** Planar graphs always get 0. Non-planar graphs get as few as the search can find.
2. **Looks only after that,** and never at the cost of an extra crossing.

This also holds when a graph has several separate parts: fitting them on the canvas must not add crossings.

**Arrange offers both (decided by Roman Volochai, 2026-11-23).** Some graphs look poor with the fewest crossings, the Petersen graph for one. So Arrange opens a menu:
- **Fewest crossings:** the order above, the same algorithm as the first layout. This is the default.
- **Looks:** symmetric and even drawings, which may have more crossings. Planar graphs still get none, and trees keep their layered drawing.

After Arrange for looks, the drawing stays as it is until a vertex is touched; then force mode tidies it as usual, and the looks may go (decided by Roman Volochai, 2026-11-26: from 2026-11-23 force mode kept the drawing's shape, but a drawing moved after a dropped vertex got squashed against the canvas border). How it works and measurements: [research/08](research/08-layout-for-looks.md). The first layout itself is unchanged: fewest crossings first.

**Open:** should the first layout itself go for looks, at least for strongly symmetric graphs? Decide this with the team and the professor. Until then the order above applies to the first layout. If it changes, update this section with the date and the reason (see `AGENTS.md`).

## Force mode feel (professor, 2026-11-05)

Said at the meeting on 2026-11-05, written down by Roman Volochai. The goal is the same feel as CS Academy's force mode:

1. **Vertices resist being pushed close together.** Bringing a vertex near others takes effort; they move out of the way and keep a clear gap.
2. **Dragging a vertex across an edge is harder.** An edge resists a vertex passing through it, instead of letting it slide over as if the edge were not there.
3. In general, the physics keeps the drawing readable: no vertex resting on top of another vertex or an edge.
4. **Dragging a vertex far pulls the graph along**, as CS Academy does (added by Roman Volochai the same day, after trying both editors).
5. **Force mode keeps making the drawing tidier**, little by little, like Arrange: evenly spread, using the canvas instead of shrinking into its middle, and keeping a tree drawn top-down in levels as the first layout draws it. After a vertex is pulled far away and dropped, the rest of the graph comes closer to it (added by Roman Volochai the same day). Until 2026-11-26 this item also said "keeping the drawing's topology (its crossings)"; see below.

Items 4 and 5 change "Force mode on/off" under Required behaviour: vertices pushed away by a drag no longer spring back to their old spots, they settle wherever the layout puts them. Tidying the first layout keeps its crossings: 0 for planar graphs.

**Force mode doesn't hold on to the drawing's structure (decided by Roman Volochai, 2026-11-26).** It used to keep the topology exactly (no vertex could pass over an edge), which made the motion stiff and left whatever a drop did for good. First (2026-11-25) a vertex was allowed to hop over edges to take crossings away; the next day the user still didn't like how the graph moved: "don't try to keep the picture as it is, let the structure get spoiled". So now vertices pass over edges freely, and crossings can come and go when vertices are dragged. Edges still push vertices off themselves, so a vertex doesn't rest on an edge, and a slow drag pushes an edge ahead (item 2). Once the graph has nearly settled, a vertex in a crossing or on an edge still hops to a place with fewer crossings, if one vertex alone can undo them. Details: [research/07](research/07-force-mode-feel.md), tenth and eleventh rounds.

Force mode was deliberately gentle (see [research/03](research/03-existing-editors.md)) and did neither 1 nor 2 well enough. What CS Academy does, measurements of our forces, the plan and what was done: [research/07-force-mode-feel.md](research/07-force-mode-feel.md).

## Professor's view of the current code

The existing code is a mess with many bugs and mistakes. He named the planarity checker as incorrect (confirmed, see [the assessment](research/01-current-code-assessment.md)). He said dealing with this seems like the first thing to do.

## Confirmed with the team (2026-10-23)

- **A full rewrite is acceptable** to the professor. The old version stays available under a git tag.
- **The whole team agrees to use TypeScript** for the UI, with Python for the core.
- **Scope:** only the three required behaviours above. Directed and weighted graphs are optional extras, to consider only if they turn out to be quick. Focus on the UI first. (Changed 2026-11-26: directed graphs and showing weights are done, see "Labels".)

## Labels (decided 2026-10-23)

Needed in the new version:
- **Show labels:** attribute values of vertices and edges are displayed next to vertices and on edges.
- **Edit labels:** click a vertex or edge and edit its attributes in a side panel.
- **Colors:** a vertex `color` attribute colors the vertex.
- **Show/hide toggle** for labels.

API: only `edit(graph)` is required. Compatibility with the old `edit(graph, color_dict)` is not needed.

**How a graph looks, from its attributes (decided by Roman Volochai, 2026-11-26).** Asked for: edge weights, vertex colors, other names for vertices, vertex size and edge width, edge direction. The attribute names are the ones NetworkX and `nx.draw` use, so graphs prepared for `nx.draw` show the same way without changes:

| Attribute | Of | Shown as |
|---|---|---|
| `label` | vertex | its name in the circle, instead of the node itself |
| `color` | vertex | fill; the text turns black or white, whichever reads better |
| `size` | vertex | diameter in pixels (8 to 200); never smaller than the name needs |
| `weight` | edge | text on the middle of the edge |
| `label` | edge | text on the edge, instead of the weight |
| `color` | edge | line (and arrow) color |
| `width` | edge | line width in pixels (0.5 to 20) |
| `nx.DiGraph` | graph | arrows; an edge drawn in the editor goes from the first vertex clicked to the second |

Colors are CSS colors (`"red"`, `"#1f77b4"`, `"rgb(0, 0, 255)"`) or RGB(A) tuples as in matplotlib. The editor does not draw transparency (an RGBA color shows opaque on screen), while the exported file does (except arrow tips in TikZ). A value that can't be used (an unknown color, a color form the editor cannot draw such as `oklch(...)`, a size that isn't a positive number) is ignored and the default look is used, so a graph made for another tool still opens. Layouts ignore direction and weights. Multigraphs are still not supported.

Status: showing labels, weights and colors is done; editing attributes in a side panel and the show/hide toggle are not yet.

## Export

Asked for by the professor: export of the drawing to TikZ, PNG, PDF and SVG. Written down on 2026-12-16. The name TikZ was heard, not read: **Open**, to be confirmed at the meeting on 2026-12-17.

The `Export ▾` button is the last one in the editor's toolbar. Its menu offers PNG, SVG and TikZ, and the browser downloads the chosen one as `graph.png`, `graph.svg` or `graph.tex`. The file holds the drawing as the editor shows it at that moment: every vertex and edge at its position on screen, whatever the zoom and pan, with labels, colors, sizes, widths and arrows from the graph's attributes. It is drawn in black on white whatever the Jupyter theme is, without the selection highlight or the edge preview line. A self-loop is drawn above its vertex, and the two edges u -> v and v -> u of a directed graph bend to different sides. An edge between two vertices that the editor does not draw (the centre of one vertex lies inside the other) is not in the file; loops are the exception below. The TikZ file is one `tikzpicture` that needs only `\usepackage{tikz}` when the labels are ASCII. Accented Latin letters in labels also need `\usepackage[T1]{fontenc}` under pdfLaTeX; other scripts, such as Cyrillic, need LuaLaTeX or XeLaTeX with a font that has them. The file's header says the same.

**The file shows what the editor shows (decided 2026-12-16).** Reason: the file can then be checked against the screen. So each edge has the bend the editor draws at that moment, read from the editor when the file is made: the two edges u -> v and v -> u bend more when their vertices are close, and the curve moves along the line when the vertices differ in size, as on screen. Exceptions: a translucent color is translucent in the file although the editor draws it opaque, because the alpha is what the graph asks for (decided 2026-12-16); in TikZ the arrow tip of a translucent edge stays opaque, accepted 2026-12-17 because translucent directed edges are rare and the fix is left for later export work. Two more, decided 2026-12-16 because the differences are small and reading these from the editor too is left for later work: the label of an edge with an arrow sits up to half an arrowhead further along the edge than on screen (1.2 px at the default width, 12 px at width 20); a loop keeps the export's own shape, 5 to 13 px from the loop on screen up to vertex size 80. At sizes 96 to 108 the gap is 18 to 23 px (measured and accepted 2026-12-17: vertices that large are rare, and reading the loop's shape from the editor is left for later work). On a vertex of size 110 or more the editor draws no loop at all, while the file still draws it (decided 2026-12-17): the loop is part of the graph, and leaving it out would copy the editor's defect into the file. TikZ has further limits of its own, listed in development.md under "Known limits of export".

Status: PNG, SVG and TikZ are done; PDF is not yet. Export works in the browser only; there is no Python API for it.

## Opening a graph from a file (decided 2026-12-17)

Asked for by the professor: opening a graph from a file. Written down on 2026-12-17.

A graph file is read with NetworkX's own readers (`nx.read_edgelist`, `nx.read_graphml` and the others) and the result is passed to `edit`. The README shows how, with a plain text edge list as the example and a table of the formats.

Reason: NetworkX already reads the common formats, including a text file with one edge per line. An import button and a file format of our own would be extra code to maintain for something NetworkX already does. Checked on 2026-12-17 with NetworkX 3.7: the editor opens what the edge list, adjacency list, GraphML, GML, GEXF, graph6 and sparse6 readers return; the Pajek reader returns a multigraph, which has to be converted with `nx.Graph(G)` or `nx.DiGraph(G)` first.

Considered and left out for now: an Import button in the toolbar that reads a file from the user's computer, and a text box for typing edges as in CS Academy. Both stay possible later.

## Deadline

2027-01-21, the last day of the course. A working solution must be ready by then. Meeting dates are in [schedule](schedule.md).
