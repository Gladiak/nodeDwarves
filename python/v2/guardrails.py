"""Live training guardrails (STRATEGY.md step A): stop a phase with a written reason when the run is
broken rather than merely slow to improve. Thresholds come from recipe.guardrails; every rule only
reads statistics the trainer already logs, so a run that never trips a rule trains exactly as before."""

import math

from v2.model import log_prob_of


class GuardrailStop(Exception):
    """Raised when a rule trips; `rule` names it, the message explains it."""

    def __init__(self, rule, message):
        super().__init__(message)
        self.rule = rule


class Guardrails:
    def __init__(self, settings):
        self.kl_abort = float(settings["klAbort"])
        self.kl_windows = int(settings["klWindows"])
        self.ev_min = float(settings["evMin"])
        self.ev_after = int(settings["evAfterEpisodes"])
        self.ext_abort = float(settings["extinctionAbort"])
        self.ext_windows = int(settings["extinctionWindows"])
        self.log_std_min = float(settings["leverLogStdMin"])
        self.kl_streak = 0
        self.ext_streak = 0

    # Non-finite losses or weights: nothing after this point means anything.
    @staticmethod
    def check_update(stats, model):
        for key in ("policy_loss", "value_loss", "entropy", "approx_kl"):
            if not math.isfinite(float(stats[key])):
                raise GuardrailStop("non_finite", f"PPO {key} is {stats[key]}")
        for name, parameter in model.named_parameters():
            if not bool(parameter.detach().isfinite().all()):
                raise GuardrailStop("non_finite", f"parameter {name} holds a non-finite value")

    # One log window: KL drift, critic not learning, colonies dying, lever exploration collapsed.
    def check_window(self, record, completed):
        kl = record.get("approx_kl")
        if kl is not None:
            self.kl_streak = self.kl_streak + 1 if kl > self.kl_abort else 0
            if self.kl_streak >= self.kl_windows:
                raise GuardrailStop("kl_drift", f"approx KL above {self.kl_abort} for {self.kl_streak} log windows "
                                                f"(last {kl:.3f}, episode {completed}): updates move the policy far "
                                                "from the one that played (E48 was a log-probability bug)")
        ev = record.get("explained_variance")
        if ev is not None and completed >= self.ev_after and ev < self.ev_min:
            raise GuardrailStop("critic", f"critic explained variance {ev:.3f} < {self.ev_min} at episode {completed}: "
                                          "advantages are noise, the policy cannot learn")
        ext = float(record.get("extinction_share") or 0.0)
        self.ext_streak = self.ext_streak + 1 if ext > self.ext_abort else 0
        if self.ext_streak >= self.ext_windows:
            raise GuardrailStop("extinctions", f"extinction share above {self.ext_abort} for {self.ext_streak} log "
                                               f"windows (episode {completed})")
        low = [value for value in record.get("lever_log_std") or [] if value < self.log_std_min]
        if low:
            raise GuardrailStop("exploration", f"lever log std {min(low):.2f} < {self.log_std_min} at episode "
                                               f"{completed}: lever exploration collapsed")


# The PPO update must read back exactly the log-probability the rollout stored (E48 broke this
# silently): recompute it from the stored pre-tanh sample with the same weights. RNG-free.
def check_ratio(model, obs_tensor, pre_tanh, log_prob, tolerance, where):
    replayed = float(log_prob_of(model.policy(obs_tensor), model.log_std, pre_tanh).item())
    stored = float(log_prob.item())
    if abs(replayed - stored) > tolerance:
        raise GuardrailStop("ratio_mismatch", f"stored log-prob {stored:.6f} but the update reads {replayed:.6f} ({where})")
