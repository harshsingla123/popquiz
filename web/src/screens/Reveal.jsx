import { useEffect, useState } from 'react';
import Leaderboard from '../Leaderboard.jsx';
import './Reveal.css';

const ICONS = { right: 'M5 13l5 5L20 7', wrong: 'M6 6l12 12M18 6L6 18', none: 'M5 12h14' };

function Icon({ name }) {
  return (
    <svg className="reveal-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={ICONS[name]} fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function Reveal({ state }) {
  const { text, choices, correct, yourChoice, yourPoints } = state.question;
  const result = yourChoice === null ? 'none' : yourChoice === correct ? 'right' : 'wrong';
  const words = { right: `Correct! +${(yourPoints ?? 0).toLocaleString('en')}`, wrong: 'Wrong', none: 'No answer' }[result];

  // Screen readers only announce text added to a live region that is already on the page.
  const [announced, setAnnounced] = useState(false);
  useEffect(() => setAnnounced(true), []);

  return (
    <div className="reveal">
      <div className={`reveal-result is-${result}`} role="status">
        {announced && <><Icon name={result} /><h1 className="num">{words}</h1></>}
      </div>
      <section className="card reveal-question">
        <h2>{text}</h2>
        <p className="reveal-answer is-right">
          <Icon name="right" />
          <span><small>Right answer</small> {choices[correct]}</span>
        </p>
        {result === 'wrong' && (
          <p className="reveal-answer is-wrong">
            <Icon name="wrong" />
            <span><small>Your answer</small> {choices[yourChoice]}</span>
          </p>
        )}
      </section>
      <section className="card reveal-scores" aria-label="Top scores">
        <Leaderboard players={state.players} youId={state.you.id} limit={5} />
      </section>
    </div>
  );
}
