import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Talks to the Trust Gap project's public API and holds one play of it.
 *
 * The project is a separate system with its own repo and its own AWS
 * resources. This hook is the only thing on the site that knows about it,
 * and all it does is call that system's public API. Nothing here can change
 * a firewall rule: the API accepts a handful of fixed words and nothing else.
 *
 * Three behaviours worth explaining.
 *
 * 1. Every number comes from the API at the moment it is shown. Nothing is
 *    cached in the bundle, so the section cannot drift from the system it
 *    describes. If the API cannot be reached the section says so in words.
 *
 * 2. A live seconds figure is worked out from the cloud's own timestamps,
 *    not from when this browser sent a request. Each answer carries the
 *    server's clock, which is used to line this device's clock up with it.
 *
 * 3. What a person is told is decided by the server. Whether their note was
 *    right arrives only after they have said how sure they were, so there is
 *    nothing in this code or in the network tab that gives the answer early.
 */

const SUMMARY_MS = 10000;
const RUN_POLL_MS = 500;
const REQUEST_TIMEOUT_MS = 12000;

const FRESH = {
  view: "start",
  machine: null,
  yours: null,
  machineMissed: false,
  busy: false,
  message: "",
};

function endTime(run) {
  return run ? run.fixed_at_ms || run.closed_at_ms || null : null;
}

export function isOpen(run) {
  return Boolean(run && run.opened_at_ms && !endTime(run));
}

/** Milliseconds a run's door has been open, or was open for in total. */
export function openFor(run, now) {
  if (!run || !run.opened_at_ms) return 0;
  return Math.max(0, (endTime(run) || now) - run.opened_at_ms);
}

export function useTrustGap(api, source) {
  const base = (api || "").replace(/\/+$/, "");

  const [summary, setSummary] = useState({ status: "loading", data: null });
  const [play, setPlay] = useState(FRESH);
  const [now, setNow] = useState(() => Date.now());

  // Cloud clock minus this device's clock. A ref, because it is read inside
  // timers and must not restart them when it changes.
  const clockOffset = useRef(0);
  const ids = useRef({ machine: null, yours: null });

  const call = useCallback(
    async (method, path, body) => {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(`${base}${path}`, {
          method,
          cache: "no-store",
          signal: controller.signal,
          headers: body ? { "content-type": "application/json" } : undefined,
          body: body ? JSON.stringify(body) : undefined,
        });
        const json = await response.json().catch(() => ({}));
        return { status: response.status, body: json };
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
      answer.status === 200
        ? { status: "ready", data: answer.body }
        : { status: previous.data ? "stale" : "unreachable", data: previous.data },
    );
  }, [base, call]);

  // The tally. Refreshed on a slow timer, and only while the tab is showing.
  useEffect(() => {
    if (!base) return undefined;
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
  }, [base, loadSummary]);

  const readRun = useCallback(
    async (id) => {
      const answer = await call("GET", `/runs/${id}`);
      if (answer.status !== 200) return null;
      clockOffset.current = answer.body.server_time_ms - Date.now();
      return answer.body.run;
    },
    [call],
  );

  // While a play is under way, follow both runs.
  const playing = play.view !== "start";
  useEffect(() => {
    if (!playing) return undefined;

    let cancelled = false;
    const tick = async () => {
      const { machine: machineId, yours: yoursId } = ids.current;
      const [machine, yours] = await Promise.all([
        machineId ? readRun(machineId) : null,
        yoursId ? readRun(yoursId) : null,
      ]);
      if (cancelled || ids.current.yours !== yoursId) return;

      setPlay((previous) => {
        const next = { ...previous };
        if (machine) next.machine = machine;
        if (yours) {
          next.yours = yours;
          if (previous.view === "wait" && yours.status === "awaiting_approval") {
            next.view = "note";
          }
          // Nobody answered and the time limit closed the door.
          if (yours.status === "timed_out" && yours.reveal) next.view = "reveal";
          if (yours.status === "error") {
            ids.current = { machine: null, yours: null };
            return {
              ...FRESH,
              message: "Something went wrong with that run. Nothing was left open. Try again.",
            };
          }
        }
        return next;
      });
    };

    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, RUN_POLL_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [playing, readRun]);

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

    const answer = await call("POST", "/pairs", { source });
    const runs = answer.body.runs || {};
    const human = runs.human || {};
    const auto = runs.auto || {};

    if (answer.status !== 201 || !human.run_id) {
      const error = human.error || answer.body.error;
      let message = "That did not start. Try again.";
      if (error === "daily_limit") {
        message =
          "The limit on runs for today has been reached, so the doors stay shut. The numbers below are still live.";
      } else if (answer.status === 409 || error === "busy") {
        message = "The doors are in use right now. Give it a few seconds and try again.";
      } else if (answer.status === 429 || answer.status === 503) {
        message = "Too many people at once. Give it a few seconds and try again.";
      } else if (answer.status === 0) {
        message = "The project could not be reached from here. Check the connection and try again.";
      }
      setPlay({ ...FRESH, message });
      return;
    }

    ids.current = { machine: auto.run_id || null, yours: human.run_id };
    setPlay({ ...FRESH, view: "wait", machineMissed: !auto.run_id });
  }, [base, call, play.busy, source]);

  const decide = useCallback(
    async (decision) => {
      if (play.busy || !ids.current.yours) return;
      setPlay((previous) => ({ ...previous, busy: true, message: "" }));
      const answer = await call("POST", `/runs/${ids.current.yours}/decision`, { decision });
      setPlay((previous) =>
        answer.status === 200
          ? { ...previous, busy: false, view: "ask" }
          : { ...previous, busy: false, message: "That did not go through. Try again." },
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
        setPlay((previous) => ({
          ...previous,
          busy: false,
          yours: answer.body.run,
          view: "reveal",
        }));
        loadSummary();
        return;
      }
      setPlay((previous) => ({
        ...previous,
        busy: false,
        message: "That did not go through. Try again.",
      }));
    },
    [call, loadSummary, play.busy],
  );

  const reset = useCallback(() => {
    ids.current = { machine: null, yours: null };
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
