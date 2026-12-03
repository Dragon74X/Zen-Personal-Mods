#!/usr/bin/env python3
"""Create or update the Claude Console agents defined under agents/.

    pip install anthropic pyyaml
    python3 tools/console-apply.py [--dry-run]

Reads agents/*/agent.md (YAML frontmatter = agent config, body = system prompt)
and agents/*/environment.yaml. A resource whose name already exists in the
organization (and is not archived) is updated; otherwise it is created. Names
are the identity: do not give two resources the same name.

Credentials come from the environment the Anthropic SDK reads. In CI that is
Workload Identity Federation (.github/workflows/console-agents.yml); no API key
is stored anywhere.

This repository is public. The script prints names and versions only, never
resource, workspace or organization IDs, and stores none in the repository.

ponytail: stands in for `ant apply`, whose claude-lock.json records the
organization, workspace and resource IDs and has to be committed. It handles
only agents and environments, and roster paths in multiagent.subagents. Switch
to `ant apply` if the repository goes private or the lockfile can live outside
it; `ant apply` cannot adopt resources this script created.
"""
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent / "agents"


def load_agent(path):
    _, front, body = path.read_text().split("---\n", 2)
    config = yaml.safe_load(front)
    config.setdefault("name", path.parent.name)
    config["system"] = body.strip()
    return config


def main():
    dry = "--dry-run" in sys.argv[1:]
    agents = {p.parent.name: load_agent(p) for p in sorted(ROOT.glob("*/agent.md"))}
    envs = {p.parent.name: yaml.safe_load(p.read_text()) for p in sorted(ROOT.glob("*/environment.yaml"))}
    # Workers first: a lead's roster needs their IDs.
    order = sorted(agents, key=lambda name: "multiagent" in agents[name])

    if dry:
        for key in [f"environment:{envs[n]['name']}" for n in envs] + [f"agent:{agents[n]['name']}" for n in order]:
            print("apply", key)
        return

    import anthropic

    client = anthropic.Anthropic()

    def existing(listing):
        return {r.name: r.id for r in listing if getattr(r, "archived_at", None) is None}

    ids = {f"environment:{k}": v for k, v in existing(client.beta.environments.list()).items()}
    ids.update({f"agent:{k}": v for k, v in existing(client.beta.agents.list()).items()})

    def roster_entry(owner, entry):
        if not isinstance(entry, str) or entry.startswith("agent_"):
            return entry
        target = (ROOT / owner / entry).resolve().parent.name
        return ids[f"agent:{agents[target]['name']}"]

    def save(key, resource):
        print("updated" if key in ids else "created", key, "version", getattr(resource, "version", "-"))
        ids[key] = resource.id

    for name, body in envs.items():
        key = f"environment:{body['name']}"
        if key in ids:
            save(key, client.beta.environments.update(ids[key], **body))
        else:
            save(key, client.beta.environments.create(**body))

    for name in order:
        config = dict(agents[name])
        subagents = config.get("multiagent", {}).get("subagents", {})
        if "predefined_agents" in subagents:
            subagents["predefined_agents"] = [roster_entry(name, e) for e in subagents["predefined_agents"]]
        key = f"agent:{config['name']}"
        if key in ids:
            save(key, client.beta.agents.update(ids[key], **config))
        else:
            save(key, client.beta.agents.create(**config))


if __name__ == "__main__":
    main()
