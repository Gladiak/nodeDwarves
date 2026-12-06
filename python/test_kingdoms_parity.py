"""JavaScript and Python foreign-policy parity (run by scripts/test_kingdoms_foreign.js): the policy and the
frames (observation, mask, JavaScript logits and choice) written by the JavaScript side, the same logits from
the torch model the trainer uses, the largest difference and the choice mismatches printed as JSON."""

import json
import os
import sys

import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from kingdoms.model import ForeignModel  # noqa: E402


def load_actor(policy):
    sizes = [len(layer["weights"]) for layer in policy["layers"]]
    model = ForeignModel(policy["observation"]["size"], sizes[:-1])
    linears = [module for module in model.actor if isinstance(module, torch.nn.Linear)]
    with torch.no_grad():
        for linear, layer in zip(linears, policy["layers"]):
            linear.weight.copy_(torch.tensor(layer["weights"], dtype=torch.float32))
            linear.bias.copy_(torch.tensor(layer["bias"], dtype=torch.float32))
    return model


def main():
    directory = sys.argv[1]
    with open(os.path.join(directory, "policy.json"), encoding="utf-8") as handle:
        policy = json.load(handle)
    with open(os.path.join(directory, "frames.json"), encoding="utf-8") as handle:
        frames = json.load(handle)
    model = load_actor(policy)
    observations = torch.tensor([frame["observation"] for frame in frames], dtype=torch.float32)
    masks = torch.tensor([frame["mask"] for frame in frames], dtype=torch.bool)
    with torch.no_grad():
        raw = model.actor(observations).double()
        choices = torch.argmax(model.logits(observations, masks), dim=-1).tolist()
    js = torch.tensor([frame["logits"] for frame in frames], dtype=torch.float64)
    max_abs = float((raw - js).abs().max())
    mismatches = sum(1 for frame, choice in zip(frames, choices) if frame["choice"] != choice)
    print(json.dumps({"frames": len(frames), "maxAbs": max_abs, "choiceMismatches": mismatches}))


if __name__ == "__main__":
    main()
