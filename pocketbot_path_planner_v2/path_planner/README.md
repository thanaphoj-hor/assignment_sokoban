# Python planner logic

This directory contains the v2 planning logic and a dependency-free local JSON API.

## Start the API

```sh
cd pocketbot_path_planner_v2
uv run main.py
```

The same server provides the API and web page at `http://127.0.0.1:8765`.

## Endpoints

- `GET /api/v2/health`
- `GET /api/v2/fields`
- `POST /api/v2/plan`
- `POST /api/v2/transition`

The request and response shape is described in the parent `project-structure.md`.

## Search

A* assigns caps to distinct goals with the lowest total push count. For each goal,
a reverse breadth-first search counts pushes on the empty graph, allowing a push
only if a robot can stand behind the cap. Ignoring other objects and the cost of
approach and turns gives a lower bound for any number of robots. Each action
pushes at most one cap by one node, so A* still minimizes the total action count.

Before A* starts, a bounded search checks whether pushes are possible even with
free robot movement throughout the reachable area. Only an exhaustive failure
proves a deadlock. If this check runs out of budget, A* proceeds normally.
The reported `expanded` count includes only the main search, excluding this check.

## Current implementation limits

- The 3 × 4 and 3 × 5 cell patterns have 4 × 5 and 4 × 6 junctions respectively. Physical clearance still needs verification. Do not use it to drive hardware.
- The phase state does not yet model already placed goal caps as physical obstacles/cap inventory across later refills. The completed-goal lifecycle still needs agreement and implementation.
- A* and BFS use one robot action per transition. Both return `limit` at 120,000 states if the search has yet to find a plan. BFS is intended for small states.
- The service returns a simulated Pocketbot action sequence and push-barrier metadata. It does not compile EEPROM plans, communicate over IR, execute robot motion, or connect a Petoi controller.
- The FSM transition endpoint is an in-memory preview session, not persistent run state.
