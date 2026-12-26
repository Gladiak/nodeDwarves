"""Add observation features and lever heads to a trained v2 policy without changing how it plays (E246, E317).

A continued run learns on its start policy's feature list (E240), so features added to
`ai.training.trainer.featureNames` after a policy was trained reach it only through a fresh run. This tool
widens the policy instead: every new input of the actor's and the critic's first layer gets weight 0, so the
policy computes exactly the same outputs (the game's JS inference adds the zero terms bit for bit), and a
continued run then learns how much the new inputs are worth. The new inputs' normalization statistics come
from a donor policy that was trained with them (its running mean and variance over its own training states);
the optimizer state next to the policy (`.state.pt`) gets zero moments for the new weights.

A lever added to `ai.levers.definitions` after a policy was trained is grafted the same way: its row of the actor's last
layer gets weights and bias 0, so its head always answers the midpoint, which is what the council's default gives a
lever the policy does not know; its noise starts at the recipe's `leverLogStdInit`, its optimizer moments at 0.

Usage: python python/expand_policy.py --policy models/policy_best.json --donor <policy trained on the list>
       --out <file.json> [--features a,b,...]   (default: ai.training.trainer.featureNames)
Writes <out> and, when the policy has one, <out minus .json>.state.pt.
"""

import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

import torch  # noqa: E402

from v2 import env  # noqa: E402
from v2 import model as v2m  # noqa: E402


# Input labels of a policy's observation vector in assembly order (src/ai/observation_layout.js):
# the per-resource features for each observed resource, then every other feature once.
def input_labels(observed, feature_names):
    per_resource = [name for name in feature_names if name in env.PER_RESOURCE_FEATURES]
    globals_ = [name for name in feature_names if name not in env.PER_RESOURCE_FEATURES]
    labels = [f"{resource}:{name}" for resource in observed if per_resource for name in per_resource]
    return labels + globals_


# For each new input, the index of the same input in the old vector (None for an added input).
def input_mapping(old_labels, new_labels):
    missing = [label for label in old_labels if label not in new_labels]
    if missing:
        raise SystemExit(f"the new feature list drops inputs of the policy: {missing}")
    position = {label: index for index, label in enumerate(old_labels)}
    return [position.get(label) for label in new_labels]


# First-layer weight rows widened to the new inputs: old weights where the input existed, 0 elsewhere.
def widen_rows(rows, mapping):
    return [[row[index] if index is not None else 0.0 for index in mapping] for row in rows]


# Observation statistics for the new vector: the policy's own where the input existed, the donor's elsewhere.
def widen_stats(stats, mapping, new_labels, donor_stats, donor_labels):
    donor_index = {label: index for index, label in enumerate(donor_labels)}
    mean, var = [], []
    for label, index in zip(new_labels, mapping):
        if index is not None:
            mean.append(stats["mean"][index])
            var.append(stats["var"][index])
        elif label in donor_index:
            mean.append(donor_stats["mean"][donor_index[label]])
            var.append(donor_stats["var"][donor_index[label]])
        else:
            raise SystemExit(f"the donor policy has no statistics for the new input {label}")
    return {**stats, "mean": mean, "var": var}


# Indices, in the optimizer's parameter order, of the actor's and the critic's first-layer weights.
def first_layer_indices(action_size, hidden_sizes, input_size):
    probe = v2m.ActorCritic(input_size, action_size, hidden_sizes, 0.0)
    names = [name for name, _ in probe.named_parameters()]
    return [names.index("policy.model.0.weight"), names.index("value.model.0.weight")]


# Optimizer state with zero first and second moments for the added inputs' weights.
def widen_optimizer(state, indices, mapping):
    optimizer = state["optimizer"]
    for index in indices:
        slot = optimizer["state"].get(index)
        if slot is None:
            continue
        for key in ("exp_avg", "exp_avg_sq"):
            old = slot[key]
            columns = [old[:, i:i + 1] if i is not None else torch.zeros(old.shape[0], 1, dtype=old.dtype) for i in mapping]
            slot[key] = torch.cat(columns, dim=1).contiguous()
    return state


# The actor's last layer with one row per head of `new_ids`: the policy's own, or zeros for an added lever.
def widen_heads(layer, old_ids, new_ids):
    position = {name: index for index, name in enumerate(old_ids)}
    size = len(layer["weights"][0])
    rows = [position.get(name) for name in new_ids]
    return dict(layer, weights=[layer["weights"][i] if i is not None else [0.0] * size for i in rows],
                biases=[layer["biases"][i] if i is not None else 0.0 for i in rows])


# Optimizer state with zero moments for the added heads (the last layer's weights and biases, and the noise).
def widen_head_moments(state, action_size, hidden_sizes, input_size, old_ids, new_ids):
    position = {name: index for index, name in enumerate(old_ids)}
    names = [name for name, _ in v2m.ActorCritic(input_size, action_size, hidden_sizes, 0.0).named_parameters()]
    last = 2 * len(hidden_sizes)
    for name in ("log_std", f"policy.model.{last}.weight", f"policy.model.{last}.bias"):
        slot = state["optimizer"]["state"].get(names.index(name))
        if slot is None:
            continue
        for key in ("exp_avg", "exp_avg_sq"):
            old = slot[key]
            rows = [old[position[a]] if a in position else torch.zeros_like(old[0]) for a in new_ids]
            slot[key] = torch.stack(rows).contiguous()
    return state


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--policy", required=True)
    parser.add_argument("--donor", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--features", default=None)
    args = parser.parse_args()

    config = json.load(open(os.path.join(ROOT, "config.json"), "r", encoding="utf-8"))
    features = args.features.split(",") if args.features else list(config["ai"]["training"]["trainer"]["featureNames"])
    policy = json.load(open(args.policy, "r", encoding="utf-8"))
    donor = json.load(open(args.donor, "r", encoding="utf-8"))
    if donor.get("observedResources") != policy.get("observedResources"):
        raise SystemExit("the donor observes other resources than the policy")
    observed = list(policy["observedResources"])
    old_labels = input_labels(observed, policy["featureNames"])
    new_labels = input_labels(observed, features)
    donor_labels = input_labels(observed, donor["featureNames"])
    if len(old_labels) != len(policy["layers"][0]["weights"][0]):
        raise SystemExit("the policy's first layer does not match its feature list")
    mapping = input_mapping(old_labels, new_labels)
    added = [label for label, index in zip(new_labels, mapping) if index is None]
    old_ids = list(policy["resources"])
    new_ids = env.action_ids(config)
    if [name for name in old_ids if name not in new_ids] or [name for name in new_ids if name in old_ids] != old_ids:
        raise SystemExit("the config drops or reorders heads of the policy")
    heads = [name for name in new_ids if name not in old_ids]
    if not added and not heads:
        raise SystemExit("nothing to add: the policy already has every listed feature and lever")

    out = dict(policy)
    out["featureNames"] = list(features)
    out["layers"] = [dict(policy["layers"][0], weights=widen_rows(policy["layers"][0]["weights"], mapping))] + policy["layers"][1:]
    out["valueLayers"] = [dict(policy["valueLayers"][0], weights=widen_rows(policy["valueLayers"][0]["weights"], mapping))] + policy["valueLayers"][1:]
    if heads:
        out["resources"] = new_ids
        out["layers"] = out["layers"][:-1] + [widen_heads(out["layers"][-1], old_ids, new_ids)]
        noise = dict(zip(old_ids, policy["logStd"]))
        out["logStd"] = [noise.get(name, float(config["ai"]["training"]["recipe"]["leverLogStdInit"])) for name in new_ids]
    normalization = dict(policy["normalization"])
    normalization["observation"] = widen_stats(policy["normalization"]["observation"], mapping, new_labels,
                                               donor["normalization"]["observation"], donor_labels)
    out["normalization"] = normalization
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as handle:
        json.dump(out, handle, indent=2)

    state_in = args.policy[:-len(".json")] + ".state.pt" if args.policy.endswith(".json") else None
    if state_in and os.path.exists(state_in):
        state = torch.load(state_in, map_location="cpu")
        indices = first_layer_indices(len(policy["resources"]), policy["hiddenSizes"], len(old_labels))
        state_out = args.out[:-len(".json")] + ".state.pt"
        state = widen_optimizer(state, indices, mapping)
        if heads:
            state = widen_head_moments(state, len(old_ids), policy["hiddenSizes"], len(old_labels), old_ids, new_ids)
        torch.save(state, state_out)
    print(json.dumps({"out": args.out, "inputs": [len(old_labels), len(new_labels)], "added": added, "heads": heads}))


if __name__ == "__main__":
    main()
