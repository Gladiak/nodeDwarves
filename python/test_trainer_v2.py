"""Contracts for the lean v2 trainer (STRATEGY.md T2), run by scripts/test/test_recipe_contracts.js.

1. Train/serve parity: a policy saved by the v2 trainer produces in the game's JS inference
   (src/ai/policy.js) the same outputs Python computes, on real game states.
2. Policy round trip: save then load restores every parameter and statistic.
3. Episode settings are pure functions of the run seed and episode number.
The bit parity with the old python/train.py (E38) was checked until that trainer was deleted (T4).
"""

import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

import torch  # noqa: E402

from v2 import env  # noqa: E402
from v2 import model as v2m  # noqa: E402

CONFIG = json.load(open(os.path.join(ROOT, "config.json"), "r", encoding="utf-8"))
TRAINER = CONFIG["ai"]["training"]["trainer"]
ACTIONS = env.action_ids(CONFIG)
FEATURES = list(TRAINER["featureNames"])
OBSERVED = env.observed_resources(CONFIG)
OBS = env.observation_size(OBSERVED, FEATURES)
HIDDEN = [int(size) for size in TRAINER["hiddenSizes"]]
passed = []


# A v2 policy with non-trivial observation statistics, saved to `path`.
def make_policy(path):
    torch.manual_seed(21)
    policy = v2m.ActorCritic(OBS, len(ACTIONS), HIDDEN, float(TRAINER["logStdInit"]))
    obs_stats = v2m.create_stats(OBS, True, float(TRAINER["obsNormClip"]), float(TRAINER["obsNormEpsilon"]))
    v2m.update_stats(obs_stats, (torch.rand(64, OBS) * 3).tolist())
    ret_stats = v2m.create_stats(1, True, 5.0, 1e-8, 200000)
    v2m.update_return_normalization(policy, ret_stats, (torch.randn(64) * 30 + 200).tolist())
    v2m.save_policy(path, policy, ACTIONS, FEATURES, 0.0, 2.0, obs_stats, ret_stats, 10, OBSERVED)
    return policy, obs_stats, ret_stats


def test_train_serve_parity(directory):
    path = os.path.join(directory, "policy.json")
    policy, obs_stats, _ = make_policy(path)
    script = r"""
const path = require('path');
const root = process.argv[1];
const { loadConfig } = require(path.join(root, 'src', 'config'));
const { buildRuntime } = require(path.join(root, 'src', 'runtime'));
const { createInitialState } = require(path.join(root, 'src', 'state'));
const { stepState } = require(path.join(root, 'src', 'simulation'));
const { loadPolicy, policyForward } = require(path.join(root, 'src', 'ai', 'policy'));
const policy = loadPolicy(process.argv[2]);
const config = loadConfig();
const out = [];
for (const [seed, ticks] of [[11, 0], [22, 300], [33, 900]]) {
  config.display.terrain = { ...(config.display.terrain || {}), seed };
  const runtime = buildRuntime({ ...config.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
  const state = createInitialState(config, runtime);
  for (let t = 0; t < ticks; t += 1) stepState(state, config, runtime, null);
  out.push(policyForward(state, config, policy));
}
process.stdout.write(JSON.stringify(out));
"""
    result = subprocess.run(["node", "-e", script, ROOT, path], cwd=ROOT, capture_output=True, text=True, check=True)
    samples = json.loads(result.stdout)
    worst = 0.0
    for sample in samples:
        assert len(sample["rawInput"]) == OBS, f"JS input has {len(sample['rawInput'])} values, trainer expects {OBS}"
        x = torch.tensor([v2m.normalize(sample["rawInput"], obs_stats)], dtype=torch.float32)
        with torch.no_grad():
            expected = torch.tanh(policy.policy(x))[0].tolist()
        worst = max(worst, max(abs(a - b) for a, b in zip(expected, sample["output"])))
    assert worst < 1e-5, f"JS and Python outputs differ by {worst}"
    passed.append(f"train_serve_parity(max_diff={worst:.1e})")


def test_round_trip(directory):
    path = os.path.join(directory, "round_trip.json")
    policy, obs_stats, ret_stats = make_policy(path)
    loaded = v2m.ActorCritic(OBS, len(ACTIONS), HIDDEN, 0.0)
    obs_loaded = v2m.create_stats(OBS, True, 5.0, 1e-8)
    ret_loaded = v2m.create_stats(1, True, 5.0, 1e-8, 200000)
    v2m.load_policy(path, loaded, ACTIONS, FEATURES, 10, obs_loaded, ret_loaded, OBSERVED)
    for key, value in policy.state_dict().items():
        assert torch.equal(value, loaded.state_dict()[key]), key
    assert obs_loaded["mean"] == obs_stats["mean"] and ret_loaded["var"] == ret_stats["var"]
    try:
        v2m.load_policy(path, loaded, ACTIONS, FEATURES, 2, obs_loaded, ret_loaded, OBSERVED)
    except SystemExit as exc:
        assert "stepTicks" in str(exc)
    else:
        raise AssertionError("load_policy accepted a different cadence")
    passed.append("policy_round_trip")


def test_episode_specs_are_pure():
    scenarios = env.training_scenarios(CONFIG)
    phase = {"difficulty_start": 0.12, "difficulty_end": 1.0, "difficulty_ramp": 100, "snapshot_prob": 0.5}
    files = [f"s{i}" for i in range(10)]
    first = [env.episode_spec(8000, e, phase, scenarios, files) for e in range(1, 60)]
    again = [env.episode_spec(8000, e, phase, scenarios, files) for e in reversed(range(1, 60))][::-1]
    assert first == again, "episode settings depend on call order"
    assert len({spec["scenario"] for spec in first}) > 3 and any(spec["snapshot"] for spec in first)
    # Scenario focus (A5): with snapshot scenarios a snapshot start matches the episode's scenario; a
    # scenario without snapshots falls back to the whole bank; without them the draw is unchanged.
    names = [scenarios[i % 3]["name"] for i in range(10)]
    focused = [env.episode_spec(8000, e, phase, scenarios, files, names) for e in range(1, 60)]
    for spec in focused:
        if spec["snapshot"] and spec["scenario"] in names:
            assert names[files.index(spec["snapshot"])] == spec["scenario"], "snapshot start ignored the episode scenario"
    assert [s["scenario"] for s in focused] == [s["scenario"] for s in first], "snapshot scenarios changed the scenario draw"
    assert any(spec["snapshot"] and spec["scenario"] not in names for spec in focused), "no fallback case exercised"
    assert [env.episode_spec(8000, e, phase, scenarios, files, None) for e in range(1, 60)] == first
    passed.append("episode_specs_pure")


# Snapshot window (STRATEGY.md step L, L3): absent or share 0 draws bit-identically to a phase without it;
# an active window shifts snapshot starts toward its ticks and leaves scenarios, seeds and the snapshot
# decision itself unchanged; it refuses to run without snapshot ticks; the manifest reader needs every tick.
def test_snapshot_window(directory):
    scenarios = env.training_scenarios(CONFIG)
    phase = {"difficulty_start": 0.12, "difficulty_end": 1.0, "difficulty_ramp": 100, "snapshot_prob": 0.5}
    files = [f"s{i}" for i in range(20)]
    ticks = [2000 * (i + 1) for i in range(20)]
    episodes = range(1, 2001)
    plain = [env.episode_spec(8000, e, phase, scenarios, files) for e in episodes]
    off = dict(phase, snapshot_window={"from_tick": 8000, "to_tick": 14000, "share": 0.0})
    assert [env.episode_spec(8000, e, off, scenarios, files, None, ticks) for e in episodes] == plain, "share 0 changed the draw"
    on = dict(phase, snapshot_window={"from_tick": 8000, "to_tick": 14000, "share": 0.6})
    windowed = [env.episode_spec(8000, e, on, scenarios, files, None, ticks) for e in episodes]
    for key in ("seed", "scenario", "difficulty"):
        assert [s[key] for s in windowed] == [s[key] for s in plain], f"the window changed the {key} draw"
    assert [bool(s["snapshot"]) for s in windowed] == [bool(s["snapshot"]) for s in plain], "the window changed the snapshot decision"
    tick_of = dict(zip(files, ticks))
    share = lambda specs: (sum(1 for s in specs if s["snapshot"] and 8000 <= tick_of[s["snapshot"]] <= 14000)  # noqa: E731
                           / sum(1 for s in specs if s["snapshot"]))
    # Expected in-window share of snapshot starts: 4 of 20 ticks uniformly (0.2), 0.6 + 0.4 * 0.2 = 0.68 windowed.
    assert abs(share(plain) - 0.2) < 0.05 and abs(share(windowed) - 0.68) < 0.05, (share(plain), share(windowed))
    assert [env.episode_spec(8000, e, on, scenarios, files, None, ticks) for e in reversed(episodes)][::-1] == windowed
    try:
        env.episode_spec(8000, next(e for e, s in zip(episodes, plain) if s["snapshot"]), on, scenarios, files)
    except ValueError:
        pass
    else:
        raise AssertionError("an active window ran without snapshot ticks")
    bank = os.path.join(directory, "bank")
    os.makedirs(bank)
    entries = [{"file": f"snap_g000_t{t}.v8.gz", "tick": t} for t in (2000, 4000)]
    with open(os.path.join(bank, "manifest.json"), "w", encoding="utf-8") as handle:
        json.dump({"snapshots": entries}, handle)
    paths = [os.path.join(bank, entry["file"]) for entry in entries]
    assert env.snapshot_ticks(bank, paths) == [2000, 4000]
    try:
        env.snapshot_ticks(bank, paths + [os.path.join(bank, "snap_g001_t2000.v8.gz")])
    except SystemExit as exc:
        assert "no tick" in str(exc)
    else:
        raise AssertionError("snapshot_ticks accepted a file without a manifest tick")
    passed.append("snapshot_window")


# With unchanged weights the PPO ratio is exactly 1, saturated lever samples included (E48: inverting
# the squashed action clamped them and gave a KL of 0.29 with no update).
def test_zero_update_ratio():
    torch.manual_seed(5)
    policy = v2m.ActorCritic(OBS, len(ACTIONS), HIDDEN, 0.0)
    with torch.no_grad():
        policy.policy.linear_layers()[-1].bias.fill_(-6.0)  # every head deep in saturation
        obs = torch.randn(256, OBS)
        _, stored, _, pre_tanh = policy.act(obs, 0.0, 2.0)
        replayed = v2m.log_prob_of(policy.policy(obs), policy.log_std, torch.tensor(pre_tanh.tolist()))
    worst = float((replayed - stored).abs().max())
    assert worst < 1e-4, f"zero-update log-ratio reaches {worst}"
    passed.append(f"zero_update_ratio(max={worst:.1e})")


# Guardrails trip on the failures they exist for and stay quiet on a healthy run.
def test_guardrails():
    from v2.guardrails import GuardrailStop, Guardrails, check_ratio
    settings = {"klAbort": 0.1, "klWindows": 3, "evMin": 0.2, "evAfterEpisodes": 240, "extinctionAbort": 0.5,
                "extinctionWindows": 3, "leverLogStdMin": -3}
    healthy = {"approx_kl": 0.02, "explained_variance": 0.9, "extinction_share": 0.05, "lever_log_std": [0.0, -0.1]}
    guard = Guardrails(settings)
    for episode in range(40, 2000, 40):
        guard.check_window(healthy, episode)

    def trips(rule, records, episode=400):
        guard = Guardrails(settings)
        try:
            for record in records:
                guard.check_window({**healthy, **record}, episode)
        except GuardrailStop as stop:
            assert stop.rule == rule, f"expected {rule}, got {stop.rule}"
            return
        raise AssertionError(f"{rule} did not trip")

    trips("kl_drift", [{"approx_kl": 0.3}] * 3)
    trips("critic", [{"explained_variance": 0.05}])
    trips("extinctions", [{"extinction_share": 0.8}] * 3)
    trips("exploration", [{"lever_log_std": [0.0, -4.0]}])
    Guardrails(settings).check_window({**healthy, "explained_variance": 0.05}, 120)  # too early to judge the critic
    guard = Guardrails(settings)
    for record in [{"approx_kl": 0.3}, {"approx_kl": 0.3}, {}, {"approx_kl": 0.3}]:
        guard.check_window({**healthy, **record}, 400)  # the KL rule needs consecutive windows
    policy = v2m.ActorCritic(OBS, len(ACTIONS), HIDDEN, 0.0)
    with torch.no_grad():
        obs = torch.randn(1, OBS)
        _, log_prob, _, pre_tanh = policy.act(obs, 0.0, 2.0)
        check_ratio(policy, obs, pre_tanh, log_prob, 1e-3, "test")
        try:
            check_ratio(policy, obs, pre_tanh, log_prob + 0.5, 1e-3, "test")
        except GuardrailStop as stop:
            assert stop.rule == "ratio_mismatch"
        else:
            raise AssertionError("ratio_mismatch did not trip")
    passed.append("guardrails")


# Episode seeds (E83): replicates and phases never share a game seed (foundation 1,920 + finetune 50 episodes
# of three replicates), and one replicate's seeds are the same in every variant (paired A/B).
def test_seed_independence():
    phase = {"difficulty_start": 1.0, "difficulty_end": 1.0, "difficulty_ramp": 1, "snapshot_prob": 0.0}
    seeds = []
    for rep in (1, 2, 3):
        for phase_index, episodes in ((0, 1920), (1, 50)):
            run_seed = env.derive_seed(7000, "rep", rep, "phase", phase_index)
            seeds += [env.episode_spec(run_seed, e, phase, [], [])["seed"] for e in range(1, episodes + 1)]
    assert len(set(seeds)) == len(seeds), f"{len(seeds) - len(set(seeds))} game seeds shared between replicates or phases"
    assert env.derive_seed(7000, "rep", 2, "phase", 0) == env.derive_seed(7000, "rep", 2, "phase", 0)
    passed.append("seed_independence")


# Widening a policy with python/expand_policy.py (E246) keeps every output in the game's JS inference bit for
# bit, gives the added inputs zero weights and the donor's statistics, and keeps the optimizer state loadable.
def test_expand_policy(directory):
    lode = [name for name in FEATURES if name.startswith("lode")]
    assert lode, "the config's feature list holds no lode feature to add"
    narrow = [name for name in FEATURES if name not in lode]
    size = env.observation_size(OBSERVED, narrow)
    torch.manual_seed(5)
    policy = v2m.ActorCritic(size, len(ACTIONS), HIDDEN, float(TRAINER["logStdInit"]))
    obs_stats = v2m.create_stats(size, True, float(TRAINER["obsNormClip"]), float(TRAINER["obsNormEpsilon"]))
    v2m.update_stats(obs_stats, (torch.rand(64, size) * 3).tolist())
    ret_stats = v2m.create_stats(1, True, 5.0, 1e-8, 200000)
    v2m.update_return_normalization(policy, ret_stats, (torch.randn(64) * 30 + 200).tolist())
    narrow_path = os.path.join(directory, "narrow.json")
    v2m.save_policy(narrow_path, policy, ACTIONS, narrow, 0.0, 2.0, obs_stats, ret_stats, 10, OBSERVED)
    optimizer = torch.optim.Adam(policy.parameters(), lr=1e-3)
    loss = policy.policy(torch.rand(8, size)).pow(2).mean() + policy.value(torch.rand(8, size)).pow(2).mean()
    loss.backward()
    optimizer.step()
    v2m.save_training_state(os.path.join(directory, "narrow.state.pt"), optimizer, 7)
    donor_path = os.path.join(directory, "donor.json")
    _, donor_stats, _ = make_policy(donor_path)
    wide_path = os.path.join(directory, "wide.json")
    subprocess.run([sys.executable, os.path.join(HERE, "expand_policy.py"), "--policy", narrow_path, "--donor", donor_path,
                    "--out", wide_path], cwd=ROOT, capture_output=True, text=True, check=True)
    wide = json.load(open(wide_path, "r", encoding="utf-8"))
    assert wide["featureNames"] == FEATURES, "the widened policy must list the config's features"
    added = len(FEATURES) - len(narrow)
    for key in ("layers", "valueLayers"):
        assert all(row[-added:] == [0.0] * added for row in wide[key][0]["weights"]), f"{key}: added inputs must weigh 0"
    stats = wide["normalization"]["observation"]
    assert stats["mean"][-added:] == donor_stats["mean"][-added:], "added inputs must take the donor's statistics"
    assert stats["mean"][:-added] == obs_stats["mean"], "existing inputs must keep their statistics"
    script = r"""
const path = require('path');
const root = process.argv[1];
const { loadConfig } = require(path.join(root, 'src', 'config'));
const { buildRuntime } = require(path.join(root, 'src', 'runtime'));
const { createInitialState } = require(path.join(root, 'src', 'state'));
const { stepState } = require(path.join(root, 'src', 'simulation'));
const { loadPolicy, policyForward } = require(path.join(root, 'src', 'ai', 'policy'));
const narrow = loadPolicy(process.argv[2]);
const wide = loadPolicy(process.argv[3]);
const config = loadConfig();
const out = [];
for (const [seed, ticks] of [[11, 0], [22, 300], [33, 900]]) {
  config.display.terrain = { ...(config.display.terrain || {}), seed };
  const runtime = buildRuntime({ ...config.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
  const state = createInitialState(config, runtime);
  for (let t = 0; t < ticks; t += 1) stepState(state, config, runtime, null);
  const a = policyForward(state, config, narrow);
  const b = policyForward(state, config, wide);
  out.push({ same: JSON.stringify(a.output) === JSON.stringify(b.output), inputs: [a.rawInput.length, b.rawInput.length] });
}
process.stdout.write(JSON.stringify(out));
"""
    result = subprocess.run(["node", "-e", script, ROOT, narrow_path, wide_path], cwd=ROOT, capture_output=True, text=True, check=True)
    for sample in json.loads(result.stdout):
        assert sample["inputs"] == [size, OBS], f"JS inputs {sample['inputs']}, expected {[size, OBS]}"
        assert sample["same"], "the widened policy must give the same outputs in the game's JS inference"
    model = v2m.ActorCritic(OBS, len(ACTIONS), HIDDEN, 0.0)
    state = torch.load(os.path.join(directory, "wide.state.pt"), map_location="cpu")
    widened = torch.optim.Adam(model.parameters(), lr=1e-3)
    widened.load_state_dict(state["optimizer"])
    first = [name for name, _ in model.named_parameters()].index("policy.model.0.weight")
    moments = widened.state_dict()["state"][first]["exp_avg"]
    assert torch.count_nonzero(moments[:, -added:]).item() == 0, "added inputs must start with zero moments"
    assert torch.equal(moments[:, :-added], optimizer.state_dict()["state"][first]["exp_avg"]), "existing moments must be kept"
    passed.append(f"expand_policy(+{added} inputs)")


# Grafting a lever head (E317): a policy trained without the last lever answers the midpoint for it and everything
# else bit for bit, and its optimizer state loads with zero moments for the new head.
def test_expand_heads(directory):
    fewer = ACTIONS[:-1]
    torch.manual_seed(9)
    policy = v2m.ActorCritic(OBS, len(fewer), HIDDEN, 0.3)
    obs_stats = v2m.create_stats(OBS, True, float(TRAINER["obsNormClip"]), float(TRAINER["obsNormEpsilon"]))
    v2m.update_stats(obs_stats, (torch.rand(64, OBS) * 3).tolist())
    ret_stats = v2m.create_stats(1, True, 5.0, 1e-8, 200000)
    old_path = os.path.join(directory, "fewer.json")
    v2m.save_policy(old_path, policy, fewer, FEATURES, 0.0, 2.0, obs_stats, ret_stats, 10, OBSERVED)
    optimizer = torch.optim.Adam(policy.parameters(), lr=1e-3)
    (policy.policy(torch.rand(8, OBS)).pow(2).mean() + policy.log_std.sum()).backward()
    optimizer.step()
    v2m.save_training_state(os.path.join(directory, "fewer.state.pt"), optimizer, 7)
    new_path = os.path.join(directory, "more.json")
    subprocess.run([sys.executable, os.path.join(HERE, "expand_policy.py"), "--policy", old_path, "--donor", old_path,
                    "--out", new_path], cwd=ROOT, capture_output=True, text=True, check=True)
    old, new = (json.load(open(path, "r", encoding="utf-8")) for path in (old_path, new_path))
    assert new["resources"] == ACTIONS, "the grafted policy must list the config's heads"
    assert new["logStd"][:-1] == old["logStd"] and new["layers"][:-1] == old["layers"][:-1], "the rest must be kept"
    script = r"""
const { loadPolicy, policyForward } = require('./src/ai/policy');
const { loadConfig } = require('./src/config');
const { buildRuntime } = require('./src/runtime');
const { createInitialState } = require('./src/state');
const config = loadConfig();
const runtime = buildRuntime({ ...config.display, autoSize: false, width: 120, height: 40 }, { columns: 120, rows: 40 });
const state = createInitialState(config, runtime);
const [a, b] = process.argv.slice(1).map((file) => policyForward(state, config, loadPolicy(file)).output);
process.stdout.write(JSON.stringify({ same: JSON.stringify(a) === JSON.stringify(b.slice(0, -1)), added: b[b.length - 1] }));
"""
    result = subprocess.run(["node", "-e", script, old_path, new_path], cwd=ROOT, capture_output=True, text=True, check=True)
    assert json.loads(result.stdout) == {"same": True, "added": 0}, f"grafted head changed the play: {result.stdout}"
    model = v2m.ActorCritic(OBS, len(ACTIONS), HIDDEN, 0.0)
    grown = torch.optim.Adam(model.parameters(), lr=1e-3)
    grown.load_state_dict(torch.load(os.path.join(directory, "more.state.pt"), map_location="cpu")["optimizer"])
    names = [name for name, _ in model.named_parameters()]
    for name in ("log_std", f"policy.model.{2 * len(HIDDEN)}.weight"):
        moments = grown.state_dict()["state"][names.index(name)]["exp_avg"]
        kept = optimizer.state_dict()["state"][names.index(name)]["exp_avg"]
        assert torch.count_nonzero(moments[-1]).item() == 0 and torch.equal(moments[:-1], kept), f"{name}: moments"
    passed.append("expand_policy(+1 head)")


def main():
    test_episode_specs_are_pure()
    test_seed_independence()
    test_guardrails()
    test_zero_update_ratio()
    with tempfile.TemporaryDirectory() as directory:
        test_snapshot_window(directory)
        test_train_serve_parity(directory)
        test_round_trip(directory)
        test_expand_policy(directory)
        test_expand_heads(directory)
    print("[test:trainer-v2] PASS " + " ".join(passed))


if __name__ == "__main__":
    main()
