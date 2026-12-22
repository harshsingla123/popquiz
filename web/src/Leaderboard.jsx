import { useLayoutEffect, useRef } from 'react';
import './Leaderboard.css';

// Kept outside the component: it unmounts during each question, and rows should still slide from where they last were.
let lastTops = new Map();

export default function Leaderboard({ players, youId, limit = players.length }) {
  const list = useRef(null);

  useLayoutEffect(() => {
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const tops = new Map();
    for (const row of list.current.querySelectorAll('[data-id]')) {
      const top = row.offsetTop - list.current.offsetTop;
      const from = lastTops.get(row.dataset.id) ?? top;
      tops.set(row.dataset.id, top);
      if (from !== top && !still) {
        row.animate([{ transform: `translateY(${from - top}px)` }, { transform: 'none' }], { duration: 450, easing: 'ease-out' });
      }
    }
    lastTops = tops;
  });

  const yourIndex = players.findIndex((p) => p.id === youId);
  const shown = players.slice(0, limit);
  if (yourIndex >= limit) shown.push(players[yourIndex]);

  return (
    <ol className="leaderboard" ref={list}>
      {shown.map((player) => {
        const isYou = player.id === youId;
        const rank = players.findIndex((p) => p.score === player.score) + 1;
        const afterGap = isYou && yourIndex > limit;
        return (
          <li key={player.id} data-id={player.id} className={`leaderboard-row${isYou ? ' is-you' : ''}${afterGap ? ' after-gap' : ''}`}>
            <span className="leaderboard-rank num">{rank}</span>
            <span className="leaderboard-name">{player.name}{isYou && ' (you)'}</span>
            <span className="num">{player.score.toLocaleString('en')}</span>
          </li>
        );
      })}
    </ol>
  );
}
