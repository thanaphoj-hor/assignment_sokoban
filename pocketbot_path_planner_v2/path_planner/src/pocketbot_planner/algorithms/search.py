"""A* and BFS search over joint Pocketbot states."""
from collections import deque
import heapq
import itertools
import json
from math import inf
from .heuristic import PushHeuristic
from ..domain.transitions import transition

ACTIONS = ("forward", "left", "right")


def _key(state):
    return json.dumps([sorted((r["id"], r["node"], r["heading"]) for r in state["robots"]),
                       sorted((c["track_id"], c["node"]) for c in state["active_caps"])], separators=(",", ":"))


def _done(state, goals):
    return {c["node"] for c in state["active_caps"]} == set(goals)


def _expand(field, state):
    for i, robot in enumerate(state["robots"]):
        for action in ACTIONS:
            nxt, pushed = transition(field, state, i, action)
            if nxt is not None:
                yield nxt, {"robot_id": robot["id"], "action": action, "pushed_cap": pushed}


def bfs(field, state, goals, max_expanded=120000):
    queue = deque([(state, [])])
    visited = {_key(state)}
    expanded = 0
    while queue:
        current, path = queue.popleft()
        if _done(current, goals):
            return {"status": "planned", "actions": path, "expanded": expanded, "optimal": True}
        expanded += 1
        if expanded >= max_expanded:
            return {"status": "limit", "actions": [], "expanded": expanded, "optimal": False}
        for nxt, action in _expand(field, current):
            k = _key(nxt)
            if k not in visited:
                visited.add(k)
                queue.append((nxt, path + [action]))
    return {"status": "no_plan", "actions": [], "expanded": expanded, "optimal": True}


def astar(field, state, goals, max_expanded=120000):
    heuristic = PushHeuristic(field, goals)
    caps = frozenset(c["node"] for c in state["active_caps"])
    initial = heuristic.estimate(caps)
    robots = {r["node"] for r in state["robots"]}
    if initial == inf or heuristic.impossible(caps, robots):
        return {"status": "no_plan", "actions": [], "expanded": 0, "optimal": True}

    # One action can push at most one cap by one node. Matching on an
    # otherwise empty field can never overestimate the remaining actions.
    # For equal f = g + h, prefer the state with less work left.
    counter = itertools.count()
    heap = [(initial, initial, next(counter), 0, state, [])]
    best = {_key(state): 0}
    expanded = 0
    while heap:
        _, remaining, _, cost, current, path = heapq.heappop(heap)
        if best.get(_key(current)) != cost:
            continue
        if _done(current, goals):
            return {"status": "planned", "actions": path, "expanded": expanded, "optimal": True}
        expanded += 1
        if expanded >= max_expanded:
            return {"status": "limit", "actions": [], "expanded": expanded, "optimal": False}
        for nxt, action in _expand(field, current):
            k = _key(nxt)
            new_cost = cost + 1
            if new_cost >= best.get(k, inf):
                continue
            h = remaining
            if action["pushed_cap"]:
                h = heuristic.estimate(c["node"] for c in nxt["active_caps"])
                if h == inf:
                    continue
            best[k] = new_cost
            heapq.heappush(heap, (new_cost + h, h, next(counter), new_cost, nxt, path + [action]))
    return {"status": "no_plan", "actions": [], "expanded": expanded, "optimal": True}
