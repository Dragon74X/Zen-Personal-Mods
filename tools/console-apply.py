#!/usr/bin/env python3
"""Create or update the Claude Console agents defined under agents/.

    pip install anthropic pyyaml
    ANTHROPIC_API_KEY=... python3 tools/console-apply.py [--dry-run]

Reads agents/*/agent.md (YAML frontmatter = agent config, body = system prompt)
and agents/*/environment.yaml, creates each resource once, updates it on later
runs, and records the IDs in agents/console-ids.json. Commit that file: without
it the next run creates duplicates.

ponytail: stands in for `ant apply`, which reads the same files. It handles only
agents and environments, and roster paths in multiagent.subagents. Switch to
`ant apply` when the CLI is available where this runs; it keeps its own
claude-lock.json and cannot adopt resources this script created.
"""
import json
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent / "agents"
LOCK = ROOT / "console-ids.json"


def load_agent(path):
    _, front, body = path.read_text().split("---\n", 2)
    config = yaml.safe_load(front)
    config.setdefault("name", path.parent.name)
    config["system"] = body.strip()
    return config


def main():
    dry = "--dry-run" in sys.argv[1:]
    ids = json.loads(LOCK.read_text()) if LOCK.exists() else {}
    agents = {p.parent.name: load_agent(p) for p in sorted(ROOT.glob("*/agent.md"))}
    envs = {p.parent.name: yaml.safe_load(p.read_text()) for p in sorted(ROOT.glob("*/environment.yaml"))}
    # Workers first: a lead's roster needs their IDs.
    order = sorted(agents, key=lambda name: "multiagent" in agents[name])

    if dry:
        for key in [f"environment:{n}" for n in envs] + [f"agent:{n}" for n in order]:
            print("update" if key in ids else "create", key)
        return

    import anthropic

    client = anthropic.Anthropic()

    def roster_entry(owner, entry):
        if not isinstance(entry, str) or entry.startswith("agent_"):
            return entry
        target = (ROOT / owner / entry).resolve().parent.name
        return ids[f"agent:{target}"]["id"]

    def save(key, resource):
        ids[key] = {"id": resource.id}
        if getattr(resource, "version", None) is not None:
            ids[key]["version"] = resource.version
        LOCK.write_text(json.dumps(ids, indent=2, sort_keys=True) + "\n")
        print(key, ids[key])

    for name, body in envs.items():
        key = f"environment:{name}"
        if key in ids:
            save(key, client.beta.environments.update(ids[key]["id"], **body))
        else:
            save(key, client.beta.environments.create(**body))

    for name in order:
        config = dict(agents[name])
        subagents = config.get("multiagent", {}).get("subagents", {})
        if "predefined_agents" in subagents:
            subagents["predefined_agents"] = [roster_entry(name, e) for e in subagents["predefined_agents"]]
        key = f"agent:{name}"
        if key in ids:
            save(key, client.beta.agents.update(ids[key]["id"], **config))
        else:
            save(key, client.beta.agents.create(**config))


if __name__ == "__main__":
    main()
