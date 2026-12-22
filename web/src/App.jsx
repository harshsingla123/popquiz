import { useEffect, useRef, useState } from 'react';
import './App.css';
import Final from './screens/Final.jsx';
import Home from './screens/Home.jsx';
import Lobby from './screens/Lobby.jsx';
import Question from './screens/Question.jsx';
import Reveal from './screens/Reveal.jsx';
import { useRoom } from './useRoom.js';

const SESSION_KEY = 'popquiz-session';

const roomInUrl = () => (new URLSearchParams(location.search).get('room') ?? '').trim().toUpperCase();

function savedSession() {
  try {
    const session = JSON.parse(sessionStorage.getItem(SESSION_KEY));
    if (!session?.code || !session.playerId || !session.token) return null;
    // A link to another room wins over the room this tab was in.
    const invited = roomInUrl();
    return invited && invited !== session.code ? null : session;
  } catch {
    return null;
  }
}

export default function App() {
  const [session, setSession] = useState(savedSession);
  const [notice, setNotice] = useState('');
  const { state, error, connected, clockOffset, start, answer } = useRoom(session);
  const mainRef = useRef(null);
  const view = session ? (state?.phase ?? 'joining') : 'home';
  const shownView = useRef(view);

  function enter({ code, playerId, token }) {
    const next = { code, playerId, token };
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(next));
    history.replaceState(null, '', `/?room=${code}`);
    setNotice('');
    setSession(next);
  }

  function leave() {
    sessionStorage.removeItem(SESSION_KEY);
    history.replaceState(null, '', '/');
    setSession(null);
  }

  useEffect(() => {
    if (!error?.fatal) return;
    setNotice(error.message);
    leave();
  }, [error]);

  useEffect(() => {
    if (shownView.current === view) return;
    shownView.current = view;
    // The focused button went away with the old screen. Leave focus alone if the new screen took it.
    const main = mainRef.current;
    if (!main.contains(document.activeElement)) main.focus({ preventScroll: true });
  }, [view]);

  const message = error?.message ?? notice;

  return (
    <main className="page app-main" ref={mainRef} tabIndex={-1}>
      <div className="app-status" aria-live="polite">
        {state && !connected && <p className="card">Reconnecting...</p>}
        {message && <p className="card error">{message}</p>}
      </div>
      <div className="column">
        {view === 'home' && <Home initialCode={roomInUrl()} onEnter={enter} />}
        {view === 'joining' && (
          <>
            <p>Joining room...</p>
            <button type="button" className="button secondary" onClick={leave}>Leave</button>
          </>
        )}
        {view === 'lobby' && <Lobby state={state} start={start} leave={leave} />}
        {view === 'question' && <Question key={state.step} state={state} answer={answer} clockOffset={clockOffset} />}
        {view === 'reveal' && <Reveal state={state} />}
        {view === 'finished' && <Final state={state} start={start} leave={leave} />}
      </div>
    </main>
  );
}
