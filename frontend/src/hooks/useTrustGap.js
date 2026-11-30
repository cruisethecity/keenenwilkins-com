import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Talks to the Trust Gap project's public API and holds one play of it.
 *
 * The project is a separate system with its own repo and its own AWS
 * resources. This hook is the only thing on the site that knows about it,
 * and all it does is call that system's public API. Nothing here can change
 * a firewall rule: the API accepts a handful of fixed words and nothing else.
 *
 * Behaviours worth explaining.
 *
 * 1. Every number comes from the API at the moment it is shown. Nothing is
 *    cached in the bundle, so the section cannot drift from the system it
 *    describes. If the API cannot be reached, or answers in a shape this
 *    code does not recognise, the section says so in words. An answer is
 *    never trusted just because it arrived.
 *
 * 2. A live seconds figure is worked out from the cloud's own timestamps,
 *    not from when this browser sent a request. Each answer carries the
 *    server's clock, which is used to line this device's clock up with it.
 *
 * 3. What a person is told is decided by the server. Whether their note was
 *    right arrives only after they have said how sure they were, so there is
 *    nothing in this code or in the network tab that gives the answer early.
 *
 * 4. It asks only while there is something to learn. The tally is read only
 *    while the band is on screen. A run is followed only until it is over.
 *    A page left open after a play goes quiet.
 *
 * 5. It holds no sentences. What went wrong is reported as a short key, and
 *    the component looks the wording up in the site's copy.
 *
 * 6. Some runs carry a cost: a wrong call leaves the door really open for a
 *    few seconds more. On those, from the answer until the reveal, the
 *    project says only that the run is "decided", because whether the door
 *    is open would give the answer away. Such a run is neither open nor
 *    closed here until the project says which. After the reveal, a door that
 *    is being held open is followed until the project says it has closed.
 */

const SUMMARY_MS = 10000;
const RUN_POLL_MS = 500;
const REQUEST_TIMEOUT_MS = 12000;

// Starting a pair is the one slow call. After a quiet spell the functions
// behind it have to start, and the server allows itself up to 20 seconds. If
// this gave up sooner, the doors would open with nobody watching and the
// visitor would be told it failed. So it always waits longer than the server.
const START_TIMEOUT_MS = 25000;

const FRESH = {
  view: "start",
  machine: null,
  yours: null,
  machineMissed: false,
  busy: false,
  // A key into the copy, or "" for nothing to say.
  message: "",
  // True once the time to say how sure you were has run out.
  late: false,
  // Changes whenever following the runs has to start again.
  round: 0,
};

function endTime(run) {
  return run ? run.fixed_at_ms || run.closed_at_ms || null : null;
}

/** Nothing more can happen to this run: its door is shut, or it failed. */
function isOver(run) {
  return Boolean(run) && (Boolean(endTime(run)) || run.status === "error");
}

/** A 200 only counts if it has the parts the band reads. */
function looksLikeSummary(body) {
  const spread = (value) => Boolean(value) && typeof value.count === "number";
  return Boolean(
    spread(body?.tally?.auto?.seconds_exposed) &&
      spread(body?.tally?.human?.seconds_exposed) &&
      typeof body?.notes?.decisions === "number" &&
      typeof body?.total_runs === "number",
  );
}

/** Decided, and the project is not yet saying what happened to the door. */
export function isVeiled(run) {
  return Boolean(run) && run.status === "decided";
}

/** After a wrong call: the door is really still open, and the reveal is in. */
export function isHeld(run) {
  return Boolean(run) && run.status === "held" && Boolean(run.reveal);
}

export function isOpen(run) {
  return Boolean(run && run.opened_at_ms && !endTime(run) && !isVeiled(run));
}

/** Milliseconds a run's door has been open, or was open for in total. */
export function openFor(run, now) {
  if (!run || !run.opened_at_ms) return 0;
  // While the door's fate is held back, the one time that is known is when
  // the person answered.
  if (isVeiled(run)) {
    return run.decided_at_ms ? Math.max(0, run.decided_at_ms - run.opened_at_ms) : 0;
  }
  return Math.max(0, (endTime(run) || now) - run.opened_at_ms);
}

export function useTrustGap(api, source, visible = true) {
  const base = (api || "").replace(/\/+$/, "");

  const [summary, setSummary] = useState({ status: "loading", data: null });
  const [play, setPlay] = useState(FRESH);
  const [now, setNow] = useState(() => Date.now());

  // Cloud clock minus this device's clock. A ref, because it is read inside
  // timers and must not restart them when it changes.
  const clockOffset = useRef(0);
  const ids = useRef({ machine: null, yours: null });
  // Which of the two runs no longer needs to be asked about.
  const settled = useRef({ machine: false, yours: false });
  // True while waiting for the server to reveal a run whose confidence
  // answer came too late.
  const awaitingReveal = useRef(false);

  const call = useCallback(
    async (method, path, body, timeoutMs = REQUEST_TIMEOUT_MS) => {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(`${base}${path}`, {
          method,
          cache: "no-store",
          signal: controller.signal,
          headers: body ? { "content-type": "application/json" } : undefined,
          body: body ? JSON.stringify(body) : undefined,
        });
        const json = await response.json().catch(() => ({}));
        return { status: response.status, body: json || {} };
      } catch {
        // Unreachable is an answer like any other, so nothing is left hanging.
        return { status: 0, body: {} };
      } finally {
        window.clearTimeout(timeout);
      }
    },
    [base],
  );

  const loadSummary = useCallback(async () => {
    if (!base) return;
    const answer = await call("GET", "/summary");
    setSummary((previous) =>
      answer.status === 200 && looksLikeSummary(answer.body)
        ? { status: "ready", data: answer.body }
        : { status: previous.data ? "stale" : "unreachable", data: previous.data },
    );
  }, [base, call]);

  // The tally. Read only while the band is on screen and the tab is showing,
  // so a visitor who never scrolls this far costs the project nothing.
  useEffect(() => {
    if (!base || !visible) return undefined;
    // The first read is scheduled, not called inline, so the effect itself
    // only subscribes to timers and never sets state as it runs.
    const first = window.setTimeout(loadSummary, 0);
    const timer = window.setInterval(() => {
      if (!document.hidden) loadSummary();
    }, SUMMARY_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [base, visible, loadSummary]);

  const readRun = useCallback(
    async (id) => {
      const answer = await call("GET", `/runs/${id}`);
      if (answer.status === 200 && answer.body.run) {
        if (typeof answer.body.server_time_ms === "number") {
          clockOffset.current = answer.body.server_time_ms - Date.now();
        }
        return { run: answer.body.run, gone: false };
      }
      // 404 means the run no longer exists, so there is nothing left to ask
      // about. Any other failure may pass, and the next read tries again.
      return { run: null, gone: answer.status === 404 };
    },
    [call],
  );

  // While a play is under way, follow both runs, and stop following each one
  // the moment nothing more can happen to it.
  const playing = play.view !== "start";
  const round = play.round;
  useEffect(() => {
    if (!playing) return undefined;

    let cancelled = false;
    let timer = null;
    // One read at a time. Two reads out together can come back in the wrong
    // order, and the older answer would then overwrite the newer one.
    let inFlight = false;

    const tick = async () => {
      // Nobody is watching the doors in a hidden tab. It catches up when the
      // tab is shown again.
      if (document.hidden || inFlight) return;

      const { machine: machineId, yours: yoursId } = ids.current;
      const follow = {
        machine: Boolean(machineId) && !settled.current.machine,
        yours: Boolean(yoursId) && !settled.current.yours,
      };
      if (!follow.machine && !follow.yours) {
        window.clearInterval(timer);
        return;
      }

      inFlight = true;
      let machine = null;
      let yours = null;
      try {
        [machine, yours] = await Promise.all([
          follow.machine ? readRun(machineId) : null,
          follow.yours ? readRun(yoursId) : null,
        ]);
      } finally {
        inFlight = false;
      }
      if (cancelled || ids.current.yours !== yoursId) return;

      if (machine && (machine.gone || isOver(machine.run))) settled.current.machine = true;
      if (yours) {
        // A run whose confidence answer came too late is followed a little
        // longer, until the server reveals what happened in it.
        const waitingOnReveal = awaitingReveal.current && !yours.run?.reveal;
        if (yours.gone || (isOver(yours.run) && !waitingOnReveal)) settled.current.yours = true;
      }

      // The run this play was waiting on has disappeared. Start over.
      if (yours?.gone && awaitingReveal.current) {
        awaitingReveal.current = false;
        ids.current = { machine: null, yours: null };
        setPlay(FRESH);
        return;
      }

      const revealedLate = Boolean(awaitingReveal.current && yours?.run?.reveal);
      if (revealedLate) awaitingReveal.current = false;
      if (yours?.run?.status === "error") ids.current = { machine: null, yours: null };

      setPlay((previous) => {
        const next = { ...previous };
        if (machine?.run) next.machine = machine.run;
        if (yours?.run) {
          const run = yours.run;
          if (run.status === "error") return { ...FRESH, message: "error" };
          // The answer to the confidence question carries the reveal. A read
          // that set off before it must not replace that with an older copy.
          if (!(previous.yours?.reveal && !run.reveal)) next.yours = run;
          if (previous.view === "wait" && run.status === "awaiting_approval") {
            next.view = "note";
          }
          // Nobody answered and the time limit closed the door, or the time
          // to say how sure they were ran out and the run has been revealed.
          if (run.reveal && (run.status === "timed_out" || revealedLate)) {
            next.view = "reveal";
            next.message = "";
          }
        }
        return next;
      });
    };

    const first = window.setTimeout(tick, 0);
    timer = window.setInterval(tick, RUN_POLL_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [playing, round, readRun]);

  // A clock for the live seconds figure, running only while a door is open.
  const ticking = isOpen(play.machine) || isOpen(play.yours);
  useEffect(() => {
    if (!ticking) return undefined;
    const timer = window.setInterval(
      () => setNow(Date.now() + clockOffset.current),
      100,
    );
    return () => window.clearInterval(timer);
  }, [ticking]);

  const start = useCallback(async () => {
    if (play.busy || !base) return;
    setPlay({ ...FRESH, busy: true });

    const answer = await call("POST", "/pairs", { source }, START_TIMEOUT_MS);
    const runs = answer.body.runs || {};
    const human = runs.human || {};
    const auto = runs.auto || {};

    if (answer.status !== 201 || !human.run_id) {
      const error = human.error || answer.body.error;
      let message = "failed";
      if (error === "paused") message = "paused";
      else if (error === "daily_limit") message = "limit";
      else if (answer.status === 409 || error === "busy") message = "busy";
      else if (answer.status === 429 || answer.status === 503) message = "crowded";
      else if (answer.status === 0) message = "unreachable";
      setPlay({ ...FRESH, message });
      return;
    }

    ids.current = { machine: auto.run_id || null, yours: human.run_id };
    settled.current = { machine: false, yours: false };
    awaitingReveal.current = false;
    setPlay({ ...FRESH, view: "wait", machineMissed: !auto.run_id, round: Date.now() });
  }, [base, call, play.busy, source]);

  const decide = useCallback(
    async (decision) => {
      if (play.busy || !ids.current.yours) return;
      setPlay((previous) => ({ ...previous, busy: true, message: "" }));
      const answer = await call("POST", `/runs/${ids.current.yours}/decision`, { decision });
      setPlay((previous) =>
        answer.status === 200
          ? { ...previous, busy: false, view: "ask" }
          : { ...previous, busy: false, message: "notSent" },
      );
    },
    [call, play.busy],
  );

  const confide = useCallback(
    async (confidence) => {
      if (play.busy || !ids.current.yours) return;
      setPlay((previous) => ({ ...previous, busy: true, message: "" }));
      const answer = await call("POST", `/runs/${ids.current.yours}/confidence`, { confidence });
      if (answer.status === 200 && answer.body.run) {
        // The answer carries the project's clock, so a door that is being
        // held open counts down against that clock and not this device's.
        if (typeof answer.body.server_time_ms === "number") {
          clockOffset.current = answer.body.server_time_ms - Date.now();
          setNow(Date.now() + clockOffset.current);
        }
        setPlay((previous) => ({
          ...previous,
          busy: false,
          yours: answer.body.run,
          view: "reveal",
        }));
        loadSummary();
        return;
      }
      if (answer.status === 409) {
        // Too late. The project stops taking this answer a little before the
        // decision starts to count, so the figures can never give the answer
        // away first. Follow the run again until it is revealed.
        awaitingReveal.current = true;
        settled.current = { ...settled.current, yours: false };
        setPlay((previous) => ({
          ...previous,
          busy: false,
          late: true,
          message: "late",
          round: Date.now(),
        }));
        return;
      }
      setPlay((previous) => ({ ...previous, busy: false, message: "notSent" }));
    },
    [call, loadSummary, play.busy],
  );

  const reset = useCallback(() => {
    ids.current = { machine: null, yours: null };
    settled.current = { machine: false, yours: false };
    awaitingReveal.current = false;
    setPlay(FRESH);
    loadSummary();
  }, [loadSummary]);

  return {
    configured: Boolean(base),
    summary,
    play,
    now,
    start,
    decide,
    confide,
    reset,
  };
}
