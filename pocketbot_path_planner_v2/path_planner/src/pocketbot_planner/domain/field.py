"""Supported A3 field graph definitions derived from the printed patterns."""
from dataclasses import dataclass


@dataclass(frozen=True)
class Field:
    field_id: str
    rows: int
    columns: int
    nodes: tuple[str, ...]
    edges: tuple[tuple[str, str], ...]
    goals: tuple[str, ...]

    def neighbors(self, node: str) -> tuple[str, ...]:
        out = []
        for a, b in self.edges:
            if a == node:
                out.append(b)
            elif b == node:
                out.append(a)
        return tuple(out)

    def xy(self, node: str) -> tuple[int, int]:
        value = int(node[1:])
        # Node IDs move left-to-right within each horizontal row.
        return value % self.columns, value // self.columns


def _make(field_id: str, cell_rows: int) -> Field:
    # The printed pattern size counts cells: 3 across and 4 or 5 vertically.
    # The graph has one more node line in each dimension: 4 across and 5 or 6
    # vertically. Node IDs follow the printed view: left-to-right, then top-to-bottom.
    rows = cell_rows + 1
    columns = 4
    nodes = tuple(f"n{i:02d}" for i in range(rows * columns))
    edges = []
    for y in range(rows):
        for x in range(columns):
            here = f"n{y * columns + x:02d}"
            if x + 1 < columns:
                edges.append((here, f"n{y * columns + x + 1:02d}"))
            if y + 1 < rows:
                edges.append((here, f"n{(y + 1) * columns + x:02d}"))
    # Goals are the four nodes on the bottom edge of the portrait map.
    goals = tuple(f"n{(rows - 1) * columns + x:02d}" for x in range(columns))
    return Field(field_id, rows, columns, nodes, tuple(edges), goals)


FIELDS = {"A3_3X4": _make("A3_3X4", 4), "A3_3X5": _make("A3_3X5", 5)}


def get_field(field_id: str) -> Field:
    try:
        return FIELDS[field_id]
    except KeyError:
        raise ValueError(f"Unsupported field_id: {field_id}") from None
