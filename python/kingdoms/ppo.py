"""Rollouts and PPO updates of the shared foreign council. Every iteration plays its episodes with one weight
version (on-policy), each episode sampling from its own generator seeded by (run seed, iteration, episode), the
episodes spread over server processes in lockstep but gathered in episode order; the update shuffles with a
generator seeded by (run seed, iteration). Two runs of the same recipe give the same weights."""

import math
import time

import torch

from .env import derive_seed, episode_settings
from .model import MAX_HOLDS


def critic_input(agent, round_message):
    """The critic's input for one agent: its observation, plus (MAPPO) the round's global state and a one-hot of
    the hold's founding index."""
    state = round_message.get("globalState")
    if state is None:
        return agent["observation"]
    index = [0.0] * MAX_HOLDS
    index[agent["index"]] = 1.0
    return agent["observation"] + state + index


def policy_step(model, round_message, generator, greedy=False):
    """Slots, log-probabilities and values for the learning agents of one round (one batch per episode)."""
    learners = [agent for agent in round_message["agents"] if agent["learner"]]
    if not learners:
        return {}, []
    observations = torch.tensor([agent["observation"] for agent in learners], dtype=torch.float32)
    critics = [critic_input(agent, round_message) for agent in learners]
    masks = torch.tensor([agent["mask"] for agent in learners], dtype=torch.bool)
    with torch.no_grad():
        logits = model.logits(observations, masks)
        values = model.value(torch.tensor(critics, dtype=torch.float32))
        probs = torch.softmax(logits, dim=-1)
        if greedy:
            slots = torch.argmax(logits, dim=-1)
        else:
            slots = torch.multinomial(probs, 1, generator=generator).squeeze(-1)
        log_probs = torch.log_softmax(logits, dim=-1).gather(1, slots.unsqueeze(1)).squeeze(1)
    actions = {}
    records = []
    for row, agent in enumerate(learners):
        slot = int(slots[row])
        if not agent["mask"][slot]:
            raise RuntimeError(f"sampled an invalid slot {slot} for {agent['id']}")
        actions[agent["id"]] = slot
        records.append({"id": agent["id"], "observation": agent["observation"], "critic": critics[row],
                        "mask": agent["mask"], "slot": slot,
                        "log_prob": float(log_probs[row]), "value": float(values[row]),
                        "candidate": agent["candidateIds"][slot]})
    return actions, records


def run_episodes(model, servers, training, run_seed, iteration, count, greedy=False, run_dir=None):
    """Play `count` episodes of one iteration over the servers; returns them in episode order."""
    episodes = [None] * count
    pending = list(range(count))
    active = {}
    for index, server in enumerate(servers):
        if pending:
            active[index] = start_episode(server, training, run_seed, iteration, pending.pop(0), run_dir)
    while active:
        # Send every running episode's step, then read the answers: the servers work in parallel.
        for index, state in active.items():
            state["actions"], state["records"] = policy_step(model, state["round"], state["generator"], greedy)
            servers[index].send({"cmd": "step", "actions": state["actions"]})
        finished = []
        for index, state in active.items():
            answer = servers[index].receive()
            record_step(model, state, answer)
            if answer["truncated"] or answer["terminatedWorld"]:
                episodes[state["episode"]] = close_episode(model, state, answer)
                finished.append(index)
            else:
                state["round"] = answer
        for index in finished:
            del active[index]
            if pending:
                active[index] = start_episode(servers[index], training, run_seed, iteration, pending.pop(0), run_dir)
    return episodes


def start_episode(server, training, run_seed, iteration, episode, run_dir=None):
    settings = episode_settings(training, run_seed, iteration, episode, run_dir)
    answer = server.request({"cmd": "reset", **settings})
    generator = torch.Generator().manual_seed(derive_seed("kingdoms-sample", run_seed, iteration, episode))
    return {"episode": episode, "settings": settings, "round": answer, "generator": generator, "agents": {},
            "started": time.time()}


def record_step(model, state, answer):
    """Append each learner's transition with its reward and terminal flag."""
    for record in state["records"]:
        trajectory = state["agents"].setdefault(record["id"], [])
        record["reward"] = float(answer["rewardByAgent"].get(record["id"], 0.0))
        record["terminal"] = bool(answer["terminatedByAgent"].get(record["id"], False))
        record["components"] = answer["componentsByAgent"].get(record["id"])
        trajectory.append(record)


def close_episode(model, state, answer):
    """Bootstrap values at truncation from the last frame's observations (0 for holds that died)."""
    bootstrap = {}
    alive = {agent["id"]: agent for agent in answer.get("agents", [])}
    for agent_id, trajectory in state["agents"].items():
        if trajectory and trajectory[-1]["terminal"]:
            bootstrap[agent_id] = 0.0
        elif answer["truncated"] and agent_id in alive:
            with torch.no_grad():
                critic = torch.tensor([critic_input(alive[agent_id], answer)], dtype=torch.float32)
                bootstrap[agent_id] = float(model.value(critic)[0])
        else:
            bootstrap[agent_id] = 0.0
    return {"settings": state["settings"], "agents": state["agents"], "bootstrap": bootstrap,
            "metrics": answer["metrics"], "seconds": time.time() - state["started"]}


def advantages(episodes, gamma, lam):
    """GAE per agent trajectory; returns flat transitions in episode, agent and time order."""
    flat = []
    for episode in episodes:
        for agent_id in sorted(episode["agents"]):
            trajectory = episode["agents"][agent_id]
            next_value = episode["bootstrap"][agent_id]
            gae = 0.0
            for record in reversed(trajectory):
                nonterminal = 0.0 if record["terminal"] else 1.0
                delta = record["reward"] + gamma * next_value * nonterminal - record["value"]
                gae = delta + gamma * lam * nonterminal * gae
                record["advantage"] = gae
                record["return"] = gae + record["value"]
                next_value = record["value"]
            flat.extend(trajectory)
    return flat


def update(model, optimizer, transitions, training, run_seed, iteration):
    """PPO epochs over shuffled minibatches; returns the update's statistics."""
    observations = torch.tensor([t["observation"] for t in transitions], dtype=torch.float32)
    critics = torch.tensor([t["critic"] for t in transitions], dtype=torch.float32)
    masks = torch.tensor([t["mask"] for t in transitions], dtype=torch.bool)
    slots = torch.tensor([t["slot"] for t in transitions], dtype=torch.long)
    old_log_probs = torch.tensor([t["log_prob"] for t in transitions], dtype=torch.float32)
    returns = torch.tensor([t["return"] for t in transitions], dtype=torch.float32)
    advantage = torch.tensor([t["advantage"] for t in transitions], dtype=torch.float32)
    old_values = torch.tensor([t["value"] for t in transitions], dtype=torch.float32)
    generator = torch.Generator().manual_seed(derive_seed("kingdoms-update", run_seed, iteration))
    size = len(transitions)
    batch = max(1, int(training["minibatch"]))
    stats = {"kl": [], "clip": [], "entropy": [], "policy_loss": [], "value_loss": []}
    for _ in range(int(training["epochs"])):
        order = torch.randperm(size, generator=generator)
        for start in range(0, size, batch):
            index = order[start:start + batch]
            logits = model.logits(observations[index], masks[index])
            log_probs_all = torch.log_softmax(logits, dim=-1)
            log_probs = log_probs_all.gather(1, slots[index].unsqueeze(1)).squeeze(1)
            probs = log_probs_all.exp()
            # Entropy over the valid slots only.
            entropy = -(probs * log_probs_all.masked_fill(~masks[index], 0.0)).sum(-1).mean()
            adv = advantage[index]
            if adv.numel() > 1:
                adv = (adv - adv.mean()) / (adv.std() + 1e-8)
            ratio = torch.exp(log_probs - old_log_probs[index])
            clip = float(training["clip"])
            policy_loss = -torch.min(ratio * adv, torch.clamp(ratio, 1 - clip, 1 + clip) * adv).mean()
            value = model.value(critics[index])
            value_loss = 0.5 * (value - returns[index]).pow(2).mean()
            loss = policy_loss + float(training["valueCoef"]) * value_loss - float(training["entropy"]) * entropy
            optimizer.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), float(training["maxGradNorm"]))
            optimizer.step()
            with torch.no_grad():
                stats["kl"].append(float((old_log_probs[index] - log_probs).mean()))
                stats["clip"].append(float(((ratio - 1).abs() > clip).float().mean()))
                stats["entropy"].append(float(entropy))
                stats["policy_loss"].append(float(policy_loss))
                stats["value_loss"].append(float(value_loss))
    with torch.no_grad():
        variance = float(returns.var()) if size > 1 else 0.0
        explained = 1 - float((returns - old_values).var()) / variance if variance > 0 else 0.0
    mean = lambda values: sum(values) / len(values) if values else 0.0
    return {key: mean(values) for key, values in stats.items()} | {"explained_variance": explained,
                                                                     "transitions": size}


def episode_summary(episodes):
    """Mean return per agent, gate, trades, pacts, aid, contests and population over an iteration's episodes."""
    returns = [sum(record["reward"] for record in trajectory)
               for episode in episodes for trajectory in episode["agents"].values()]
    metric = lambda key: sum(episode["metrics"][key] or 0 for episode in episodes) / len(episodes)
    components = {}
    for episode in episodes:
        for trajectory in episode["agents"].values():
            for record in trajectory:
                for key, value in (record.get("components") or {}).items():
                    components[key] = components.get(key, 0.0) + value
    agents = sum(len(episode["agents"]) for episode in episodes) or 1
    return {
        "return": sum(returns) / len(returns) if returns else 0.0,
        "gate": metric("gate"), "trades": metric("trades"), "pacts": metric("pacts"), "aid": metric("aid"),
        "contests": metric("contests"), "invalid": metric("invalid"),
        "population": sum(sum(episode["metrics"]["population"]) for episode in episodes) / len(episodes),
        "components": {key: value / agents for key, value in sorted(components.items())},
        "slots": slot_counts(episodes),
    }


def slot_counts(episodes):
    counts = [0] * 8
    for episode in episodes:
        for trajectory in episode["agents"].values():
            for record in trajectory:
                counts[record["slot"]] += 1
    return counts


def finite(value):
    return value if isinstance(value, (int, float)) and math.isfinite(value) else None
