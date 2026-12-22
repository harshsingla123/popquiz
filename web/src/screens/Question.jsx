import { useEffect, useRef, useState } from 'react';
import Countdown from '../Countdown.jsx';
import './Question.css';

const LETTERS = ['A', 'B', 'C', 'D'];
const RETRY_AFTER_MS = 2000;

export default function Question({ state, answer, clockOffset }) {
  const { question, players, deadline } = state;
  const [picked, setPicked] = useState(null);
  const [failed, setFailed] = useState(false);
  const [timeUp, setTimeUp] = useState(false);
  const heading = useRef(null);

  const confirmed = question.yourChoice !== null;
  const chosen = confirmed ? question.yourChoice : picked;
  const locked = timeUp || chosen !== null;

  function choose(choice) {
    if (locked) return;
    setPicked(choice);
    setFailed(false);
    answer(choice);
  }

  // Each question is a fresh screen, so screen readers should start at its text.
  useEffect(() => heading.current.focus({ preventScroll: true }), []);

  useEffect(() => {
    const left = deadline - (Date.now() + clockOffset);
    setTimeUp(left <= 0);
    if (left <= 0) return;
    const timer = setTimeout(() => setTimeUp(true), left);
    return () => clearTimeout(timer);
  }, [deadline, clockOffset]);

  useEffect(() => {
    if (picked === null || confirmed) return;
    const timer = setTimeout(() => {
      setPicked(null);
      setFailed(true);
    }, RETRY_AFTER_MS);
    return () => clearTimeout(timer);
  }, [picked, confirmed]);

  useEffect(() => {
    function onKey(event) {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toUpperCase();
      const choice = LETTERS.includes(key) ? LETTERS.indexOf(key) : ['1', '2', '3', '4'].indexOf(key);
      if (choice !== -1) choose(choice);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  let message = '';
  if (timeUp) message = "Time's up";
  else if (chosen !== null) message = 'Answer locked in. Waiting for others';
  else if (failed) message = "Your answer didn't go through. Try again";

  return (
    <section className="question">
      <header className="question-top">
        <div>
          <p className="question-count num">Question {question.number} of {question.total}</p>
          <p className="question-difficulty">{question.difficulty}</p>
        </div>
        <Countdown deadline={deadline} clockOffset={clockOffset} />
      </header>

      <h2 className="question-text" ref={heading} tabIndex={-1}>{question.text}</h2>

      <ol className="question-choices">
        {question.choices.map((text, i) => (
          <li key={i}>
            {/* aria-disabled rather than disabled, so keyboard focus stays put when the answers lock. */}
            <button
              type="button"
              className="question-choice"
              aria-pressed={chosen === i}
              aria-disabled={locked}
              onClick={() => choose(i)}
            >
              <span className="question-letter">{LETTERS[i]}</span>
              <span className="question-label">{text}</span>
            </button>
          </li>
        ))}
      </ol>

      <div className="question-status">
        <p aria-live="polite">{message}</p>
        {locked && <p className="num">{players.filter((p) => p.answered).length} of {players.length} answered</p>}
      </div>
    </section>
  );
}
