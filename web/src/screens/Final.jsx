import { useEffect, useState } from 'react';
import Leaderboard from '../Leaderboard.jsx';
import './Final.css';

const points = (score) => `${score.toLocaleString('en')} points`;

function Popcorn() {
  return (
    <div className="final-popcorn" aria-hidden="true">
      {Array.from({ length: 16 }, (_, i) => (
        <i key={i} style={{ '--x': `${(i - 7.5) * 5.5}vw`, '--y': `${-6 - ((i * 7) % 5) * 4}vh`, '--turn': `${i * 70 - 500}deg`, animationDelay: `${(i % 4) * 60}ms` }} />
      ))}
    </div>
  );
}

function Result({ players, you }) {
  const top = players[0].score;
  if (top === 0) {
    return (
      <>
        <h1>No points this time</h1>
        <p>Those were tough questions. The next round could go very differently.</p>
      </>
    );
  }
  if (players.length === 1) return <h1>You scored {top.toLocaleString('en')}</h1>;

  const winners = players.filter((p) => p.score === top);
  const tie = winners.length > 1;
  const youWon = winners.some((p) => p.id === you.id);
  const place = players.findIndex((p) => p.score === you.score) + 1;
  const small = winners.length > 2 || winners.some((p) => p.name.length > 8);
  return (
    <>
      <h1 className={small ? 'is-small' : undefined}>
        <span className="final-label">{tie ? 'It’s a tie between' : 'The winner is'}</span>
        {winners.map((p) => <span className="final-winner" key={p.id}> {p.name}</span>)}
      </h1>
      <p className="final-score num">{points(top)}{tie && ' each'}</p>
      <p className="num">
        {youWon
          ? tie ? 'You share first place.' : 'That’s you. Well played!'
          : `You came in at number ${place} of ${players.length} with ${points(you.score)}.`}
      </p>
    </>
  );
}

export default function Final({ state, start, leave }) {
  const { players, you } = state;
  const host = players.find((p) => p.isHost)?.name ?? 'the host';

  // Screen readers only announce text added to a live region that is already on the page.
  const [announced, setAnnounced] = useState(false);
  useEffect(() => setAnnounced(true), []);

  const [starting, setStarting] = useState(false);
  useEffect(() => setStarting(false), [state]);
  useEffect(() => {
    if (!starting) return;
    const timer = setTimeout(() => setStarting(false), 3000);
    return () => clearTimeout(timer);
  }, [starting]);

  return (
    <div className="final">
      {players[0].score > 0 && <Popcorn />}
      <div className="card final-result" role="status">
        {announced && <Result players={players} you={you} />}
      </div>
      {players.length > 1 && (
        <section className="card final-scores">
          <h2>Final scores</h2>
          <Leaderboard players={players} youId={you.id} />
        </section>
      )}
      <div className="final-actions">
        {you.isHost ? (
          <button className="button" type="button" disabled={starting} onClick={() => { setStarting(true); start(); }}>
            {starting ? 'Starting…' : 'Play again'}
          </button>
        ) : (
          <p>Waiting for {host} to start another round</p>
        )}
        <button className="button secondary" type="button" onClick={leave}>Leave room</button>
      </div>
    </div>
  );
}
