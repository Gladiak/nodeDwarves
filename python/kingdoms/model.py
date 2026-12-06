"""Actor and critic of the foreign council: 64 inputs -> 64 -> 32 -> 8 logits (tanh), a separate value network
of the same hidden shape, a masked categorical, and the JSON export the game's JavaScript inference reads.
IPPO's critic reads the hold's own observation; MAPPO's (M7) reads it with the world's global state (every
hold's 16 local values) and the hold's index, during training only: the export holds the actor alone."""

import json

import torch
from torch import nn

FORMAT = "nodedwarves-foreign-policy"
SLOTS = 8
GLOBAL_VALUES = 16 * 7
MAX_HOLDS = 7


def critic_size(inputs, algorithm):
    """Width of the critic's input: the observation (IPPO), plus global state and hold index (MAPPO)."""
    return inputs + GLOBAL_VALUES + MAX_HOLDS if algorithm == "mappo" else inputs


def mlp(inputs, hidden, outputs):
    layers = []
    width = inputs
    for size in hidden:
        layers += [nn.Linear(width, size), nn.Tanh()]
        width = size
    layers.append(nn.Linear(width, outputs))
    return nn.Sequential(*layers)


class ForeignModel(nn.Module):
    def __init__(self, inputs, hidden=(64, 32), critic_inputs=None):
        super().__init__()
        self.inputs = inputs
        self.hidden = list(hidden)
        self.actor = mlp(inputs, hidden, SLOTS)
        self.critic = mlp(critic_inputs or inputs, hidden, 1)
        # Small last actor layer: the first policy is close to uniform over the valid slots.
        with torch.no_grad():
            self.actor[-1].weight.mul_(0.01)
            self.actor[-1].bias.zero_()

    def logits(self, observations, masks):
        raw = self.actor(observations)
        return raw.masked_fill(~masks, -1e9)

    def value(self, critic_inputs):
        return self.critic(critic_inputs).squeeze(-1)


def export_policy(model, observation, path, metadata=None):
    """Write the actor as a JSON foreign policy (float32 weights written exactly). The game computes the
    policy's SHA-256 itself on load (src/modes/kingdoms/foreign_policy.js), so no hash crosses languages."""
    layers = []
    linears = [module for module in model.actor if isinstance(module, nn.Linear)]
    for index, linear in enumerate(linears):
        layers.append({
            "weights": [[float(value) for value in row] for row in linear.weight.detach().cpu().tolist()],
            "bias": [float(value) for value in linear.bias.detach().cpu().tolist()],
            "activation": "linear" if index == len(linears) - 1 else "tanh",
        })
    payload = {"format": FORMAT, "version": 1, "observation": observation, "slots": SLOTS, "layers": layers,
               "metadata": metadata or {}}
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(payload, handle)
