## Interactive Graph Editor for Jupyter

`edit(graph)` shows a NetworkX graph in an interactive editor inside a Jupyter notebook.

> **Rewrite in progress.** This branch contains a new version built with [anywidget](https://anywidget.dev) (Python + TypeScript). The previous version is on `main` and under the git tag `legacy-v0.0.6`.

### Try it

You need only [Python 3.10+](https://www.python.org/downloads/) (and git to clone). No Node.js.

```
git clone -b develop https://github.com/Student-Team-Projects/Graph-Editor-Jupyter.git
cd Graph-Editor-Jupyter
python run.py
```

Use `python3` if `python` isn't found. The first run needs internet and takes a few minutes: it creates `.venv` and installs everything into it. Then JupyterLab opens the demo notebook `main.ipynb` in your browser; choose **Run > Run All Cells**.

To use it in your own notebook, install it into your environment:

```
pip install git+https://github.com/Student-Team-Projects/Graph-Editor-Jupyter.git@develop
```

### Example

```python
import networkx as nx
from graph_editor_jupyter import edit

edit(nx.dodecahedral_graph())
```

Planar graphs are drawn without edge crossings; other graphs with as few crossings as the search can find (it reaches the known minimum for K5, K3,3, the Petersen graph and other classic examples).

- **Click empty space**: add a vertex. **Click two vertices**: add an edge.
- **Drag** a vertex to move it. **Select and press Delete** to remove. **Esc** cancels a selection.
- **Force: on / off**: let physics push vertices apart (and off edges), or freeze the layout.
- **Arrange**: draw the current graph again with as few crossings as possible.
- **Undo / Redo** (Ctrl+Z, Ctrl+Y): take back any edit, move or Arrange.
- **− / + / Fit** (or Ctrl+wheel): zoom. Drag empty space to pan.
- **Export**: save the drawing as PNG, SVG or TikZ.

Every edit changes the NetworkX graph you passed in, so later cells see it. `nx.Graph` and `nx.DiGraph` both work (a directed graph is drawn with arrows); multigraphs aren't supported yet.

### Open a graph from a file

NetworkX reads graph files, and `edit` shows whatever it reads. The simplest file is plain text with one edge per line:

```
# graph.txt
a b
b c 5
c a
```

```python
G = nx.read_weighted_edgelist("graph.txt")
edit(G)
```

The third column is optional and has to be a number: it becomes the edge's `weight`, which the editor shows on the edge. Empty lines and lines starting with `#` are skipped. For a directed graph add `create_using=nx.DiGraph`; for vertices named by numbers add `nodetype=int`. For text in the third column use `nx.read_edgelist("graph.txt", data=(("label", str),))`. Plain `nx.read_edgelist("graph.txt")` reads a file that has two columns only.

| File | Read it with | What it keeps |
|---|---|---|
| Edge list (`a b` per line) | `nx.read_weighted_edgelist`, `nx.read_edgelist` | Edges and their weights. A vertex without edges can't be written in it. |
| Adjacency list (`a b c`: the neighbours of `a`) | `nx.read_adjlist` | Edges, and vertices without edges. No weights. |
| GraphML, GML, GEXF | `nx.read_graphml`, `nx.read_gml`, `nx.read_gexf` | Everything: `label`, `color`, `size`, `weight`, and whether the graph is directed. |
| graph6, sparse6 | `nx.read_graph6`, `nx.read_sparse6` | The edges of an undirected graph. |
| Pajek | `nx.read_pajek` | Everything, as a multigraph: pass `nx.Graph(G)` or `nx.DiGraph(G)` to `edit`. |

Python reads the file, on the computer where Jupyter runs. A relative path such as `"graph.txt"` starts from the folder Python works in. In JupyterLab that is the folder of the notebook, and `import os; os.getcwd()` prints it. An absolute path works too: `"/home/me/graph.txt"` or `"C:/Users/me/graph.txt"`. On Windows write forward slashes or a raw string, `r"C:\Users\me\graph.txt"`, because a backslash in a normal string starts an escape sequence.

Every format and option is described in [Reading and writing graphs](https://networkx.org/documentation/stable/reference/readwrite/index.html) in the NetworkX documentation. To save a graph after editing it, use the matching `nx.write_...` function.

### Development

See [docs/development.md](docs/development.md). Project requirements and decisions are in [docs/](docs/README.md).
