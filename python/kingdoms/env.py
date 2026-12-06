"""Client of kingdoms_server.js: one World map per server process over JSON lines. Observations, masks and
rewards come from the JavaScript server only; no game logic lives in Python. Episode settings are pure
functions of the run seed, the iteration and the episode index, so a run never depends on worker timing."""

import hashlib
import json
import os
import random
import subprocess

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SEED_MODULUS = 4294967295


def derive_seed(*parts):
    """Independent seed from labelled parts (a hash, so seeds of different runs and episodes never collide)."""
    digest = hashlib.sha256(":".join(str(part) for part in parts).encode("utf-8")).digest()
    return int.from_bytes(digest[:8], "big") % SEED_MODULUS


def episode_settings(training, run_seed, iteration, index, run_dir=None):
    """World of one episode: seed, scenario (rotating over the list), holds (curriculum), horizon, the critic's
    view (MAPPO asks for the global state) and who learns. With the league on (M7, from `startIteration`) the
    opponent of each episode is drawn from `league.opponents` (the rules, noop, or one of this run's past
    policies, `policy_<k>.json`), and a share of the holds, drawn anew each episode, learns while the others
    play the opponent: roles rotate over the holds. Everything is a pure function of the run seed, the
    iteration and the episode."""
    scenarios = training["scenarios"]
    holds = training["holds"]
    switch = int(training.get("holdsSwitchIteration", 0))
    count = holds[0] if len(holds) == 1 or iteration < switch else holds[-1]
    settings = {
        "seed": derive_seed("kingdoms-train", run_seed, iteration, index),
        "scenario": scenarios[(iteration * 7 + index) % len(scenarios)],
        "holds": int(count),
        "ticks": int(training["ticks"]),
        "controller": training.get("controller", "council"),
        "learners": training.get("learners", "all"),
        "opponents": training.get("opponents", "rules"),
        "critic": "global" if training.get("algorithm", "ippo") == "mappo" else "local",
    }
    league = training.get("league") or {}
    if league.get("enabled") and iteration >= int(league.get("startIteration", 0)):
        kinds = list(league.get("opponents", ["rules"]))
        kind = kinds[derive_seed("kingdoms-league", run_seed, iteration, index) % len(kinds)]
        if kind == "snapshot":
            if iteration < 1 or run_dir is None:
                kind = "rules"
            else:
                past = 1 + derive_seed("kingdoms-league-snapshot", run_seed, iteration, index) % iteration
                settings["opponents"] = {"policy": os.path.join(run_dir, f"policy_{past}.json")}
                settings["snapshot"] = past
        if kind != "snapshot":
            settings["opponents"] = kind
        share = float(league.get("learnerShare", 0.5))
        learning = max(1, min(int(count) - 1, round(int(count) * share)))
        chooser = random.Random(derive_seed("kingdoms-league-roles", run_seed, iteration, index))
        settings["learners"] = sorted(chooser.sample(range(int(count)), learning))
    return settings


class KingdomsServer:
    """One kingdoms_server.js process."""

    def __init__(self, node="node", config=None):
        args = [node, os.path.join(ROOT, "kingdoms_server.js")]
        if config:
            args += ["--config", config]
        self.process = subprocess.Popen(args, cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                                        bufsize=1)

    def send(self, message):
        self.process.stdin.write(json.dumps(message) + "\n")
        self.process.stdin.flush()

    def receive(self):
        line = self.process.stdout.readline()
        if not line:
            raise RuntimeError("kingdoms_server.js closed its output")
        answer = json.loads(line)
        if not answer.get("ok"):
            raise RuntimeError(f"kingdoms_server.js: {answer.get('error')}")
        return answer

    def request(self, message):
        self.send(message)
        return self.receive()

    def close(self):
        try:
            self.request({"cmd": "close"})
        except (RuntimeError, BrokenPipeError, OSError):
            pass
        self.process.wait(timeout=30)
