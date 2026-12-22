import { useEffect, useRef, useState } from 'react';

const ERROR_SHOWN_MS = 4000;

/** `error` is null or `{ message, fatal }`. After a fatal one the caller should drop the session. */
export function useRoom(session) {
  const [state, setState] = useState(null);
  const [clockOffset, setClockOffset] = useState(0);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState(null);
  const socketRef = useRef(null);

  useEffect(() => {
    if (!session) return;
    let stopped = false;
    let retryTimer;
    let retryDelay = 500;

    function connect() {
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(`${protocol}//${location.host}/ws`);
      socketRef.current = socket;

      socket.onopen = () => {
        if (stopped) return;
        const { code, playerId, token } = session;
        socket.send(JSON.stringify({ type: 'hello', code, playerId, token }));
      };
      socket.onmessage = (event) => {
        if (stopped) return;
        const message = JSON.parse(event.data);
        if (message.type === 'state') {
          retryDelay = 500; // only now is it a working connection, not merely an open one
          setState(message);
          setClockOffset(message.now - Date.now());
          setConnected(true);
        } else if (message.type === 'error') {
          setError({ message: message.message, fatal: Boolean(message.fatal) });
          if (message.fatal) stop();
        }
      };
      socket.onclose = () => {
        if (stopped) return;
        setConnected(false);
        retryTimer = setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 5000);
      };
    }

    function stop() {
      stopped = true;
      clearTimeout(retryTimer);
      socketRef.current?.close();
      socketRef.current = null;
    }

    connect();
    return () => {
      stop();
      setState(null);
      setConnected(false);
      setError(null);
    };
  }, [session]);

  useEffect(() => {
    if (!error || error.fatal) return;
    const timer = setTimeout(() => setError(null), ERROR_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [error]);

  function send(message) {
    const socket = socketRef.current;
    if (connected && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    else setError({ message: 'Not connected. Try again in a moment.', fatal: false });
  }

  return {
    state,
    error,
    connected,
    clockOffset,
    start: () => send({ type: 'start' }),
    answer: (choice) => send({ type: 'answer', step: state?.step, choice }),
  };
}
