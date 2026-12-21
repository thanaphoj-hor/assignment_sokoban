"""Lower bounds for one-node pushes on a Pocketbot field."""
from collections import deque
from functools import lru_cache
from math import inf


class PushHeuristic:
    def __init__(self, field, goals):
        self.goals = frozenset(goals)
        self.neighbors = {node: set(field.neighbors(node)) for node in field.nodes}
        self.pushes = {node: [] for node in field.nodes}
        predecessors = {node: [] for node in field.nodes}
        by_xy = {field.xy(n): n for n in field.nodes}
        for node, neighbors in self.neighbors.items():
            x, y = field.xy(node)
            for dest in neighbors:
                nx, ny = field.xy(dest)
                behind = by_xy.get((2*x - nx, 2*y - ny))
                if behind in neighbors:
                    self.pushes[node].append((behind, dest))
                    predecessors[dest].append(node)

        # Reverse BFS gives the fewest pushes for a single cap on an empty
        # field. Even in this relaxation the robot must fit behind the cap.
        distances = {}
        for goal in goals:
            distance = {goal: 0}
            queue = deque([goal])
            while queue:
                node = queue.popleft()
                for prev in predecessors[node]:
                    if prev not in distance:
                        distance[prev] = distance[node] + 1
                        queue.append(prev)
            distances[goal] = distance

        # Each cap needs a distinct goal. Cache subsets within this request
        # so turning and walking never recompute the assignment.
        @lru_cache(maxsize=32768)
        def assign(caps, remaining):
            if not caps:
                return 0
            return min((distances[g][caps[0]] + assign(caps[1:], remaining - {g})
                        for g in remaining if caps[0] in distances[g]), default=inf)

        self._assign = assign

    def estimate(self, caps):
        return self._assign(tuple(sorted(caps)), self.goals)

    def _reachable(self, starts, caps):
        seen = set(starts) - caps
        queue = list(seen)
        while queue:
            node = queue.pop()
            for nxt in self.neighbors[node] - seen - caps:
                seen.add(nxt)
                queue.append(nxt)
        return frozenset(seen)

    def impossible(self, caps, robots, budget=1024):
        """Prove deadlocks cheaply before enumerating robot turns and walks.

        Allow unlimited robots anywhere reachable from the original robots.
        After each push, every previously accessible open square stays usable
        as a starting point. This includes every legal play, so only exhaustion
        of this relaxed search proves failure. On budget exhaustion run A*.
        """
        initial = (caps, self._reachable(robots, caps))
        queue = deque([initial])
        seen = {initial}
        while queue:
            caps, reachable = queue.popleft()
            if caps == self.goals:
                return False
            for node in caps:
                for behind, dest in self.pushes[node]:
                    if behind not in reachable or dest in caps:
                        continue
                    moved = caps - {node} | {dest}
                    if self.estimate(moved) == inf:
                        continue
                    nxt = (moved, self._reachable(reachable | {node}, moved))
                    if nxt not in seen:
                        if len(seen) >= budget:
                            return False
                        seen.add(nxt)
                        queue.append(nxt)
        return True
