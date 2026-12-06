"""Seven Kingdoms foreign-council trainer (blueprint 9, M6): PPO with parameters shared by every learning hold
(IPPO, local value; or MAPPO, a centralized critic, `training.algorithm`, M7), with an optional league of past
snapshots, the rules and noop as opponents (`training.league`), run by scripts/kingdoms_train.js on a run
folder holding `recipe.json` (the frozen `kingdoms.foreign.training` settings, the run seed and the config). Each iteration plays its episodes on
kingdoms_server.js processes, updates once, writes a line to `train.jsonl`, the checkpoint
(`checkpoint.pt`: weights, optimizer, iteration) and the policy (`policy_latest.json`, `policy_<n>.json`).
`--resume` continues from the checkpoint with the same result as an uninterrupted run."""

import argparse
import json
import os
import sys
import time

import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from kingdoms.env import KingdomsServer, derive_seed  # noqa: E402
from kingdoms.model import ForeignModel, critic_size, export_policy  # noqa: E402
from kingdoms.ppo import advantages, episode_summary, run_episodes, update  # noqa: E402


def log(handle, payload):
    handle.write(json.dumps(payload) + "\n")
    handle.flush()


def console(iteration, total, summary, stats, seconds):
    print(f"[kingdoms:train] it {iteration + 1}/{total} return {summary['return']:+.4f} gate {summary['gate']:.3f}"
          f" trades {summary['trades']:.1f} pacts {summary['pacts']:.1f} aid {summary['aid']:.1f}"
          f" contests {summary['contests']:.1f} kl {stats['kl']:.4f} clip {stats['clip']:.3f}"
          f" entropy {stats['entropy']:.3f} ev {stats['explained_variance']:.3f} slots {summary['slots']}"
          f" {seconds:.0f}s", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--run", required=True)
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--node", default="node")
    args = parser.parse_args()
    with open(os.path.join(args.run, "recipe.json"), encoding="utf-8") as handle:
        recipe = json.load(handle)
    training = recipe["training"]
    run_seed = int(recipe["seed"])
    torch.set_num_threads(int(training.get("torchThreads", 1)))
    torch.use_deterministic_algorithms(True)
    torch.manual_seed(derive_seed("kingdoms-init", run_seed))
    inputs = int(recipe["observation"]["size"])
    algorithm = training.get("algorithm", "ippo")
    if algorithm not in ("ippo", "mappo"):
        raise ValueError(f"unknown algorithm {algorithm}")
    model = ForeignModel(inputs, training.get("hidden", [64, 32]), critic_size(inputs, algorithm))
    optimizer = torch.optim.Adam(model.parameters(), lr=float(training["learningRate"]))
    start = 0
    checkpoint_path = os.path.join(args.run, "checkpoint.pt")
    if args.resume and os.path.exists(checkpoint_path):
        checkpoint = torch.load(checkpoint_path, weights_only=False)
        model.load_state_dict(checkpoint["model"])
        optimizer.load_state_dict(checkpoint["optimizer"])
        start = int(checkpoint["iteration"]) + 1
    iterations = int(training["iterations"])
    episodes_per_iteration = int(training["episodesPerIteration"])
    servers = [KingdomsServer(args.node, recipe.get("config")) for _ in range(int(recipe["workers"]))]
    log_handle = open(os.path.join(args.run, "train.jsonl"), "a", encoding="utf-8")
    try:
        for iteration in range(start, iterations):
            began = time.time()
            episodes = run_episodes(model, servers, training, run_seed, iteration, episodes_per_iteration,
                                    run_dir=os.path.abspath(args.run))
            transitions = advantages(episodes, float(training["gamma"]), float(training["gaeLambda"]))
            summary = episode_summary(episodes)
            stats = update(model, optimizer, transitions, training, run_seed, iteration)
            seconds = time.time() - began
            weights = sum(float(parameter.detach().double().sum()) for parameter in model.parameters())
            log(log_handle, {"iteration": iteration, "summary": summary, "update": stats, "seconds": seconds,
                             "weightSum": weights,
                             "episodes": [{"settings": episode["settings"], "metrics": episode["metrics"],
                                           "seconds": episode["seconds"]} for episode in episodes]})
            console(iteration, iterations, summary, stats, seconds)
            torch.save({"model": model.state_dict(), "optimizer": optimizer.state_dict(), "iteration": iteration},
                       checkpoint_path + ".tmp")
            os.replace(checkpoint_path + ".tmp", checkpoint_path)
            metadata = {"run": os.path.basename(os.path.abspath(args.run)), "iteration": iteration, "seed": run_seed,
                        "algorithm": algorithm, "league": bool((training.get("league") or {}).get("enabled"))}
            export_policy(model, recipe["observation"], os.path.join(args.run, f"policy_{iteration + 1}.json"), metadata)
            export_policy(model, recipe["observation"], os.path.join(args.run, "policy_latest.json"), metadata)
    finally:
        log_handle.close()
        for server in servers:
            server.close()


if __name__ == "__main__":
    main()
