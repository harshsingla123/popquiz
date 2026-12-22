import { useEffect, useState } from 'react';
import { CATEGORIES, MAX_PLAYERS } from '../../../shared/constants.js';
import './Lobby.css';

const isLocalhost = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

export default function Lobby({ state, start, leave }) {
  const { code, players, you } = state;
  const [copied, setCopied] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const [starting, setStarting] = useState(false);

  const link = `${location.origin}/?room=${code}`;
  const category = CATEGORIES.find((c) => c.id === state.category)?.label;
  const host = players.find((p) => p.isHost)?.name ?? 'the host';

  useEffect(() => setStarting(false), [state]);
  useEffect(() => {
    if (!starting) return;
    const timer = setTimeout(() => setStarting(false), 3000);
    return () => clearTimeout(timer);
  }, [starting]);

  async function copyLink() {
    setCopied(false); // so a second copy is announced again
    try {
      // Missing on plain http, which is how phones usually open this; that throws and falls through.
      await navigator.clipboard.writeText(link);
      setCopied(true);
      return;
    } catch {}
    try {
      await navigator.share({ url: link });
    } catch (error) {
      if (error.name !== 'AbortError') setShowLink(true);
    }
  }

  return (
    <>
      <section className="lobby-ticket">
        <div className="lobby-code">
          <p aria-hidden="true">Room code</p>
          <h1 aria-label={`Room code: ${[...code].join(', ')}`}>{code}</h1>
        </div>
        <div className="lobby-stub">
          <p>Category: <strong>{category}</strong></p>
          <button type="button" className="button secondary" onClick={copyLink}>Copy invite link</button>
          <p className="lobby-copied" aria-live="polite">{copied && 'Link copied'}</p>
          {showLink && (
            <label className="field">
              Copy this link
              <input readOnly autoFocus value={link} onFocus={(e) => e.target.select()} />
            </label>
          )}
          {isLocalhost && (
            <p className="muted">Friends on other devices need this computer's network address instead of localhost.</p>
          )}
        </div>
      </section>

      {you.isHost ? (
        <button type="button" className="button" disabled={starting} onClick={() => { setStarting(true); start(); }}>
          Start quiz
        </button>
      ) : (
        <p className="lobby-waiting">Waiting for <bdi>{host}</bdi> to start</p>
      )}

      <section className="card">
        <div className="lobby-heading">
          <h2>Players</h2>
          <p className="muted num" aria-live="polite">{players.length} of {MAX_PLAYERS}</p>
        </div>
        <ul className="lobby-players" role="list">
          {players.map((p) => (
            <li key={p.id}>
              <bdi className="lobby-name">{p.name}</bdi>{' '}
              <span className="muted">
                {[p.isHost && 'Host', p.id === you.id && 'You'].filter(Boolean).join(', ')}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <button type="button" className="lobby-leave" onClick={leave}>Leave room</button>
    </>
  );
}
