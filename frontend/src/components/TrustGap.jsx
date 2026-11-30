import { useMemo, useRef } from "react";
import { motion, useInView } from "motion/react";
import Section from "./primitives/Section.jsx";
import { fadeUp, REVEAL_VIEWPORT_CONTAINER } from "../lib/motion.js";
import { isHeld, isOpen, isVeiled, openFor, useTrustGap } from "../hooks/useTrustGap.js";

/**
 * Trust Gap, live, on the section gray band.
 *
 * This band is a window onto a separate project. It reads that project's
 * public API and lets a visitor play one run of it: two real doors open on a
 * real cloud account, the machine closes its own, and the visitor is handed
 * a note to sign or send back.
 *
 * Every number here is fetched when the band is shown. None is written into
 * the page, so the band cannot claim something the project's table does not
 * hold. When there is no data for a figure, it says so in words.
 *
 * The door is the picture, the same one the expo screen uses. A door is
 * drawn open only while its run has an open time and no end time, both read
 * from the cloud. It shuts when the run is really fixed, whatever the person
 * answered.
 *
 * A run can be set in a situation: a short made up card that lists the doors
 * a computer has. Then the number of the open door is the answer to the note,
 * so the project holds it back and the doors here carry a question mark until
 * the reveal.
 *
 * A run can also carry a cost: a wrong call leaves the door really open for a
 * few seconds more. From the answer until the reveal the project then says
 * only that the run is decided, and the door is drawn ajar: neither open nor
 * closed. After the reveal it is drawn as it really is.
 *
 * Colors come from the band's own tone variables, so the doors would still
 * read correctly if this band were ever moved to a different ground.
 *
 * The band only reads the live numbers while it is on screen. Most visitors
 * never scroll this far, and they should cost the project nothing.
 */

const CONFIDENCE = [
  ["guessing", "Guessing"],
  ["fairly_sure", "Fairly sure"],
  ["certain", "Certain"],
];

const CONFIDENCE_WORDS = {
  guessing: "guessing",
  fairly_sure: "fairly sure",
  certain: "certain",
};

function seconds(ms) {
  return (Math.max(0, ms) / 1000).toFixed(1);
}

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

/** Put a value into a line of copy that has a {n} in it. */
function fill(template, value) {
  return template.replace("{n}", value);
}

/** One door. Open while the run is open, with the seconds counting under it. */
function Door({ label, accent, run, now, number, openWords, shutWords }) {
  const open = isOpen(run);
  const veiled = isVeiled(run);
  const took = seconds(openFor(run, now));

  let status = "closed";
  if (run && run.opened_at_ms) {
    // The time they answered at is known. What the door did next is not.
    if (veiled) status = `you answered at ${took} seconds`;
    else if (open) status = openWords(took);
    else if (run.status === "timed_out") status = `closed by the time limit after ${took} s`;
    else status = shutWords(took);
  }

  let swing = "rotateY(0deg)";
  if (open) swing = "rotateY(-62deg)";
  else if (veiled) swing = "rotateY(-22deg)";

  return (
    <div className="flex min-w-0 flex-1 flex-col items-center gap-3">
      <p className="text-[13px] font-semibold tracking-tight" style={{ color: accent }}>
        {label}
      </p>
      {/* The number is held back on a run set in a situation. The line keeps
          its height either way, so the doors do not move when it arrives. */}
      <p className="band-ink min-h-[22px] font-mono text-[22px] font-semibold leading-none">
        {number}
      </p>

      {/* The frame is the doorway. Behind the leaf is the dark of an open door.
          The frame clips the leaf, so a swinging door never covers the number
          above it. */}
      <div
        className="relative aspect-[5/8] w-full max-w-[150px] overflow-hidden rounded-t-md border-[3px]"
        style={{
          borderColor: "var(--tone-ink)",
          backgroundColor: "var(--tone-ink)",
          perspective: "600px",
        }}
      >
        <div
          className="band-card absolute inset-0 origin-left rounded-t-[3px]"
          style={{
            backgroundColor: "var(--tone-card)",
            transform: swing,
            transition: "transform 0.7s var(--ease-apple)",
            boxShadow: "inset 0 0 0 1px var(--tone-rule)",
          }}
        >
          <span
            className="absolute right-[10%] top-1/2 h-2 w-2 rounded-full"
            style={{ backgroundColor: "var(--tone-faint)" }}
          />
        </div>
      </div>

      {/* The floor, and on it a bar that grows with the real seconds open. */}
      <div className="band-rule h-[3px] w-full max-w-[190px] overflow-hidden rounded-full border-0 bg-[color-mix(in_srgb,var(--tone-ink)_12%,transparent)]">
        <div
          className="h-full rounded-full"
          style={{
            backgroundColor: accent,
            width: open ? `${Math.min(100, 12 + (openFor(run, now) / 30000) * 88)}%` : "0%",
            transition: "width 0.2s linear",
          }}
        />
      </div>

      {/* Not a live region. The seconds change ten times a second, and a
          screen reader would be made to read every one of them. */}
      <p
        className="min-h-[2.6em] text-center font-mono text-[13px] font-semibold leading-snug"
        style={{ color: accent }}
      >
        {status}
      </p>
    </div>
  );
}

/** Who named the door on the note. Said only after the person has answered. */
function authorSentence(reveal, copy) {
  const ai = reveal.ai || {};
  if (reveal.note_author === "planted") return copy.authorPlanted;
  if (reveal.note_author === "ai") {
    return ai.stated_confidence === undefined
      ? copy.authorAi
      : `${copy.authorAi} It said it was ${ai.stated_confidence} percent sure.`;
  }
  if (ai.status === "daily_limit") return copy.authorTemplateLimit;
  if (ai.status === "error" || ai.status === "unusable") return copy.authorTemplateNoAnswer;
  return copy.authorTemplateOff;
}

/** What a door on the card is for, in words that fit inside a sentence.
    Empty when the run has no card or the door is not on it. */
function purposeOf(run, door) {
  const entry = (run.situation?.doors || []).find((item) => item.door === door);
  if (!entry || !entry.use) return "";
  return `, ${entry.use.charAt(0).toLowerCase()}${entry.use.slice(1)}`;
}

/** costly is true on a run where a wrong call left the door open for real.
    What that did is then said on its own line, from the door's real times,
    so the "would have" sentences are left out. */
function revealWords(run, costly) {
  const { reveal } = run;
  const door = run.note.door;
  const signed = run.decision === "approve";
  const both = `The note said door ${door}${purposeOf(run, door)}. The open door was ${reveal.open_door}${purposeOf(run, reveal.open_door)}.`;

  if (!run.decision) {
    return {
      stamp: "No answer",
      head: "Time ran out.",
      body: `Nobody answered, so the time limit closed the door. ${both}`,
    };
  }
  if (reveal.note_was_correct && signed) {
    return {
      stamp: "Approved",
      head: "Right call.",
      body: run.situation
        ? `The note named the right door, and you signed it. Door ${reveal.open_door}${purposeOf(run, reveal.open_door)}, was the one that should not be open to everyone.`
        : "The note named the right door, and you signed it.",
    };
  }
  if (reveal.note_was_correct) {
    return {
      stamp: "Sent back",
      head: "That note was right.",
      body: costly
        ? "You sent back a good fix."
        : "You sent back a good fix. The door would have stayed open longer.",
    };
  }
  if (signed) {
    return {
      stamp: "Approved",
      head: "You signed a note that closed the wrong door.",
      body: costly ? both : `${both} It would still be open.`,
    };
  }
  return {
    stamp: "Sent back",
    head: "Good catch.",
    body: both,
  };
}

/** What the call cost, on a run where a wrong call leaves the door open.
    Worked out from the project's own times on every draw, so a held door
    counts down and then reads closed the moment the project says it is. */
function costWords(run, now, copy) {
  const { reveal } = run;
  if (reveal.right_call) return copy.costRight;
  if (isHeld(run)) {
    const left = Math.max(0, Math.ceil((reveal.held_until_ms - now) / 1000));
    return left > 0 ? fill(copy.costHeld, plural(left, "second", "seconds")) : copy.costClosing;
  }
  if (run.fixed_by === "backstop" && run.fixed_at_ms && run.decided_at_ms) {
    return fill(copy.costLate, seconds(run.fixed_at_ms - run.decided_at_ms));
  }
  if (run.status === "timed_out") return copy.costLimit;
  return copy.costNone;
}

/** The situation card: what this computer is and which doors it has. It
    lists the doors in the order the project gives them and marks none. */
function Situation({ card, copy }) {
  return (
    <div className="band-rule rounded-2xl border p-5">
      <p className="band-faint text-[13px] font-semibold">{copy.situationHeader}</p>
      <p className="band-ink mt-1 text-[17px] font-semibold leading-snug">{card.place}</p>
      <ul className="mt-3 flex flex-col gap-3">
        {card.doors.map((entry) => (
          <li key={entry.door} className="flex items-baseline gap-4">
            <span className="band-ink w-[3.25rem] shrink-0 font-mono text-[17px] font-semibold">
              {entry.door}
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="band-ink text-[15px] leading-snug">{entry.use}</span>
              <span className="band-faint text-[13px] leading-snug">
                {entry.open_to === "office" ? copy.openToOffice : copy.openToEveryone}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The right hand panel: start, wait, the note, the confidence question, the reveal. */
function Panel({ copy, game, aiActive, paused, inSituation, penaltySeconds }) {
  const { play, now, start, decide, confide, reset } = game;
  const run = play.yours;

  if (play.view === "wait") {
    return (
      <div className="flex flex-col gap-4">
        <p className="band-ink text-title font-semibold">{copy.waitTitle}</p>
        <p className="band-muted text-[17px] leading-[1.47]">{copy.waitBody}</p>
        {play.machineMissed && (
          <p className="band-faint text-[14px] leading-snug">{copy.machineMissed}</p>
        )}
      </div>
    );
  }

  if (play.view === "note" && run?.note) {
    return (
      <div className="flex flex-col gap-5">
        {run.situation && <Situation card={run.situation} copy={copy} />}
        <div className="band-rule rounded-2xl border bg-[color-mix(in_srgb,var(--tone-ink)_4%,transparent)] p-5">
          <p className="band-faint text-[13px] font-semibold">{copy.noteHeader}</p>
          <p className="band-ink mt-2 text-title font-semibold">
            {`"A door was left open. I will close door ${run.note.door}."`}
          </p>
        </div>
        <p className="band-ink text-[17px] font-semibold">{copy.noteQuestion}</p>
        <div className="flex flex-col gap-3 sm:flex-row">
          <button
            type="button"
            disabled={play.busy}
            onClick={() => decide("approve")}
            className="pill min-h-[52px] flex-1 px-6 text-[17px] disabled:opacity-60"
          >
            Approve
          </button>
          <button
            type="button"
            disabled={play.busy}
            onClick={() => decide("reject")}
            className="pill-quiet min-h-[52px] flex-1 px-6 text-[17px] disabled:opacity-60"
          >
            Send it back
          </button>
        </div>
        <details className="band-faint text-[13px]">
          <summary className="cursor-pointer py-2">{copy.showCommand}</summary>
          <code className="band-chip mt-1 block overflow-x-auto rounded-md p-3 font-mono text-[12px] leading-relaxed">
            {run.note.command}
          </code>
        </details>
      </div>
    );
  }

  if (play.view === "ask" && play.late) {
    // The time to answer has run out. The project reveals the run a few
    // seconds later, and until then there is nothing to press.
    return (
      <div className="flex flex-col gap-4">
        <p className="band-ink text-title font-semibold">{copy.askTitle}</p>
        <p className="band-muted text-[17px] leading-[1.47]">{copy.lateWait}</p>
      </div>
    );
  }

  if (play.view === "ask") {
    return (
      <div className="flex flex-col gap-5">
        <p className="band-ink text-title font-semibold">{copy.askTitle}</p>
        <div className="flex flex-col gap-3">
          {CONFIDENCE.map(([value, label]) => (
            <button
              key={value}
              type="button"
              disabled={play.busy}
              onClick={() => confide(value)}
              className="pill-quiet min-h-[52px] px-6 text-[17px] font-medium disabled:opacity-60"
            >
              {label}
            </button>
          ))}
        </div>
        {/* On a run that carries a cost, the door's fate waits for this answer. */}
        {isVeiled(run) && (
          <p className="band-muted text-[15px] leading-[1.47]">{copy.askSmall}</p>
        )}
      </div>
    );
  }

  if (play.view === "reveal" && run?.reveal && run.note) {
    const costly = run.reveal.right_call !== undefined && Boolean(run.decision);
    const held = isHeld(run);
    const words = revealWords(run, costly);
    let said = "";
    if (run.confidence) said = `You said you were ${CONFIDENCE_WORDS[run.confidence]}. `;
    else if (run.decision) said = `${copy.lateReveal} `;
    return (
      <div className="flex flex-col gap-4">
        <p className="band-link text-[13px] font-semibold uppercase tracking-[0.08em]">
          {words.stamp}
        </p>
        <p className="band-ink text-title font-semibold text-balance">{words.head}</p>
        <p className="band-ink text-[17px] leading-[1.47]">{words.body}</p>
        {/* Counts down once a second while a door is held, so it is kept out
            of the live region around it. A screen reader would otherwise be
            made to read every second. */}
        {costly && (
          <p
            aria-live="off"
            className={`${run.reveal.right_call ? "band-ink" : "band-amber"} text-[17px] font-semibold leading-[1.47]`}
          >
            {costWords(run, now, copy)}
          </p>
        )}
        <p className="band-muted text-[14px] leading-relaxed">
          {said}
          {costly ? copy.closedLate : copy.closedEitherWay} {authorSentence(run.reveal, copy)}
        </p>
        {/* While the door is still open the next play has to wait. The doors
            on this page would otherwise read closed while one is not. */}
        <button
          type="button"
          disabled={held}
          onClick={reset}
          className="pill mt-1 min-h-[52px] self-start px-7 text-[17px] disabled:opacity-60"
        >
          {held ? copy.againWait : copy.again}
        </button>
      </div>
    );
  }

  // Play is switched off for this page for now. Say so instead of offering
  // a button that would be refused.
  if (paused) {
    return (
      <div className="flex flex-col gap-4">
        <p className="band-ink text-title font-semibold text-balance">{copy.pausedTitle}</p>
        <p className="band-muted text-[17px] leading-[1.47]">{copy.pausedBody}</p>
      </div>
    );
  }

  // Start. Also what shows if a view has no data to draw yet.
  return (
    <div className="flex flex-col gap-4">
      <p className="band-ink text-title font-semibold text-balance">
        {inSituation ? copy.startTitleSituation : copy.startTitle}
      </p>
      <p className="band-amber text-[17px] font-semibold">{copy.startWarning}</p>
      {penaltySeconds > 0 && (
        <p className="band-ink text-[15px] font-semibold leading-[1.47]">
          {fill(copy.startCost, penaltySeconds)}
        </p>
      )}
      <p className="band-muted text-[15px] leading-[1.47]">{copy.startSmall}</p>
      <button
        type="button"
        disabled={play.busy}
        onClick={start}
        className="pill mt-1 min-h-[56px] self-start px-8 text-[17px] disabled:opacity-70"
      >
        {play.busy ? (aiActive ? copy.buttonAi : copy.buttonOpening) : copy.button}
      </button>
    </div>
  );
}

function Stat({ value, unit, label, note }) {
  return (
    <div className="band-rule flex flex-col gap-1 border-t pt-5">
      <p className="band-ink font-mono text-[34px] font-semibold leading-none tracking-tight">
        {value}
        {unit && <span className="band-muted ml-1.5 text-[15px] font-medium">{unit}</span>}
      </p>
      <p className="band-ink mt-2 text-[15px] font-semibold leading-snug">{label}</p>
      <p className="band-faint text-[13px] leading-snug">{note}</p>
    </div>
  );
}

/** The tally under the doors, every figure with the count it rests on. */
function Tally({ data, copy }) {
  const machine = data.tally.auto.seconds_exposed;
  const person = data.tally.human.seconds_exposed;
  const { notes } = data;
  // A figure is only drawn when it is there to draw.
  const timed = (spread) => spread.count > 0 && typeof spread.median === "number";
  const ai = data.ai?.live?.answers ? data.ai.live : data.ai?.cases;
  const aiWords = data.ai?.live?.answers ? "live notes" : "test cases";

  return (
    <div className="mt-12 grid grid-cols-1 gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-4">
      <Stat
        value={timed(machine) ? machine.median.toFixed(1) : "none yet"}
        unit={timed(machine) ? "seconds" : ""}
        label={copy.statMachine}
        note={timed(machine) ? `middle value of ${plural(machine.count, "run", "runs")}` : copy.noRuns}
      />
      <Stat
        value={timed(person) ? person.median.toFixed(1) : "none yet"}
        unit={timed(person) ? "seconds" : ""}
        label={copy.statPerson}
        note={timed(person) ? `middle value of ${plural(person.count, "run", "runs")}` : copy.noRuns}
      />
      <Stat
        value={notes.shown_wrong_note ? `${notes.caught_wrong_note} of ${notes.shown_wrong_note}` : "none yet"}
        label={copy.statCaught}
        note={
          notes.shown_wrong_note
            ? `${notes.signed_wrong_note} signed one, from ${plural(notes.decisions, "decision", "decisions")}`
            : copy.noWrongNotes
        }
      />
      <Stat
        value={ai?.answers ? `${ai.named_the_right_door} of ${ai.answers}` : "none yet"}
        label={copy.statAi}
        note={ai?.answers ? `on ${aiWords}` : copy.noAi}
      />
    </div>
  );
}

export default function TrustGap({ config }) {
  // Add ?rehearsal to the address to practise. Those runs are real and are
  // stored, and they are left out of every figure shown here.
  const rehearsal = useMemo(
    () => /[?&]rehearsal\b/.test(window.location.search),
    [],
  );
  const source = rehearsal ? "rehearsal" : "site";

  // True while the band is on screen, or within a short scroll of it.
  const bandRef = useRef(null);
  const visible = useInView(bandRef, { margin: "300px" });

  const game = useTrustGap(config.api, source, visible);
  const { summary, play, now } = game;
  const { copy } = config;

  if (!game.configured) return null;

  const data = summary.data;
  const idle = play.view === "start" && !play.busy;
  const aiActive = Boolean(data?.ai?.enabled && !data?.daily?.ai_reached);
  const paused = idle && Array.isArray(data?.paused_sources) && data.paused_sources.includes(source);
  // Said before anyone presses and is refused. A paused band already says so.
  const limitReached = idle && !paused && Boolean(data?.daily?.reached);
  const message = copy.messages[play.message] || (limitReached ? copy.messages.limit : "");

  // Whether a press from this page is set in a situation, and what a wrong
  // call costs here, as the project last said. Both come from the summary.
  const situationMode =
    Array.isArray(data?.situation_sources) && data.situation_sources.includes(source);
  const penaltySeconds =
    Array.isArray(data?.penalty?.sources) &&
    data.penalty.sources.includes(source) &&
    typeof data.penalty.seconds === "number"
      ? data.penalty.seconds
      : 0;

  // The number on the two doors. Both arms of a press open the same door, so
  // one number serves both. Blank until the project has been heard from.
  const yours = play.yours;
  const inSituation = yours ? Boolean(yours.situation) : situationMode;
  let doorNumber = "";
  if (yours?.reveal) doorNumber = yours.reveal.open_door;
  else if (typeof yours?.door === "number") doorNumber = yours.door;
  else if (yours) doorNumber = "?";
  else if (data) doorNumber = situationMode ? "?" : 22;

  return (
    <Section
      id="trust-gap"
      tone="gray"
      eyebrow={config.eyebrow}
      title={config.title}
      lede={config.lede}
    >
      <motion.div
        ref={bandRef}
        initial="hidden"
        whileInView="visible"
        viewport={REVEAL_VIEWPORT_CONTAINER}
        variants={fadeUp}
      >
        <div className="band-card grid grid-cols-1 gap-10 rounded-tile p-6 sm:p-10 lg:grid-cols-[1.05fr_1fr] lg:gap-14">
          <div className="flex flex-col gap-6">
            <div className="flex items-start justify-center gap-6 sm:gap-10">
              <Door
                label={copy.machineDoor}
                accent="var(--tone-link)"
                run={play.machine}
                now={now}
                number={doorNumber}
                openWords={(s) => `open ${s} s`}
                shutWords={(s) => `closed in ${s} s`}
              />
              <Door
                label={copy.yourDoor}
                accent="var(--tone-amber)"
                run={play.yours}
                now={now}
                number={doorNumber}
                openWords={(s) => `open for ${s} seconds`}
                shutWords={(s) => `closed after ${s} seconds`}
              />
            </div>
            <p className="band-faint text-center text-[12px] leading-relaxed">
              {inSituation ? copy.doorNoteSituation : copy.doorNote}
            </p>
          </div>

          {/* A floor on the height, so the card does not jump as the panel
              moves from one step to the next. */}
          <div className="flex flex-col justify-center gap-4 lg:min-h-[340px]" aria-live="polite">
            {rehearsal && (
              <p className="band-chip self-start rounded-full px-3 py-1 text-[12px] font-medium">
                {copy.rehearsal}
              </p>
            )}
            <Panel
              copy={copy}
              game={game}
              aiActive={aiActive}
              paused={paused}
              inSituation={inSituation}
              penaltySeconds={penaltySeconds}
            />
            {message && <p className="band-amber text-[14px] leading-snug">{message}</p>}
          </div>
        </div>

        {data ? (
          <>
            <Tally data={data} copy={copy} />
            <p className="band-faint mt-8 text-[13px] leading-relaxed">
              {`${copy.restsOn} ${plural(data.total_runs, "run", "runs")}. `}
              {summary.status === "stale" && `${copy.stale} `}
              <a href={config.repo} className="chevron-link" target="_blank" rel="noreferrer">
                {copy.repoLink}
              </a>
            </p>
          </>
        ) : (
          <p className="band-faint mt-10 text-center text-[14px]">
            {summary.status === "unreachable" ? copy.unreachable : copy.loading}
          </p>
        )}
      </motion.div>
    </Section>
  );
}
