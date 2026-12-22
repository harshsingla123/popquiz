import { useEffect, useState } from 'react';
import './Countdown.css';

/** Film-leader countdown. It ticks on its own, so the screen around it doesn't rerender. */
export default function Countdown({ deadline, clockOffset }) {
  const timeLeft = () => Math.max(0, deadline - (Date.now() + clockOffset));
  const [seconds, setSeconds] = useState(() => Math.ceil(timeLeft() / 1000));

  useEffect(() => {
    let timer;
    function tick() {
      const left = timeLeft();
      setSeconds(Math.ceil(left / 1000));
      if (left > 0) timer = setTimeout(tick, left % 1000 || 1000);
    }
    tick();
    return () => clearTimeout(timer);
  }, [deadline, clockOffset]);

  return (
    <div className={`countdown ${seconds <= 5 ? 'countdown-urgent' : ''}`}>
      <div role="timer" aria-label={`${seconds} seconds left`}>
        <svg className="countdown-dial" viewBox="0 0 100 100" aria-hidden="true">
          <circle className="countdown-disc" cx="50" cy="50" r="48" />
          {/* A half-radius circle with a stroke as wide as its diameter draws a pie wedge. The key restarts it each second. */}
          {seconds > 0 && (
            <circle key={seconds} className="countdown-wedge" cx="50" cy="50" r="23" pathLength="1" transform="rotate(-90 50 50)" />
          )}
          <path className="countdown-lines" d="M50 2V98M2 50H98" />
          <circle className="countdown-lines" cx="50" cy="50" r="38" />
          <text className="countdown-number" x="50" y="52" textAnchor="middle" dominantBaseline="central">{seconds}</text>
        </svg>
      </div>
      <span className="countdown-announce" aria-live="polite">{seconds === 5 ? '5 seconds left' : ''}</span>
    </div>
  );
}
