import { useRef, useState } from 'react';
import { CATEGORIES, CODE_ALPHABET, CODE_LENGTH, MAX_NAME_LENGTH, QUESTIONS_PER_GAME } from '../../../shared/constants.js';
import { createRoom, joinRoom } from '../api.js';
import './Home.css';

// x, y, rotation of each piece: back row, front row, then two that popped out.
const POPCORN = [
  [75, 72, 20], [135, 58, 100], [195, 46, 200], [255, 36, 60], [315, 38, 300], [375, 48, 150], [435, 60, 250], [488, 74, 40],
  [40, 98, 130], [100, 94, 0], [160, 86, 260], [222, 80, 170], [285, 76, 20], [346, 80, 220], [406, 88, 80], [464, 96, 310], [522, 100, 190],
  [112, 16, 40], [462, 18, 170],
];

function Popcorn() {
  return (
    <svg className="home-popcorn" viewBox="0 0 560 112" aria-hidden="true">
      <defs>
        <g id="home-piece">
          <path className="home-puff" d="M-12-16C-8-31 14-31 16-16C31-18 37 3 23 11C24 27 3 32-5 22C-19 31-34 17-26 4C-36-7-26-21-12-16Z" />
          <path className="home-hull" d="M-9 2Q-2 10 8 3M5-12Q9-7 6-2" />
        </g>
      </defs>
      {POPCORN.map(([x, y, turn]) => (
        <use key={`${x}-${y}`} href="#home-piece" transform={`translate(${x} ${y}) rotate(${turn})`} />
      ))}
    </svg>
  );
}

export default function Home({ initialCode, onEnter }) {
  const [name, setName] = useState('');
  const [code, setCode] = useState((initialCode ?? '').toUpperCase());
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null); // { form: 'join' | 'create', message }
  const nameInput = useRef(null);
  const invited = Boolean(initialCode);

  async function submit(event, form, send) {
    event.preventDefault();
    // The nickname can belong to only one of the two forms, so check it for both.
    if (sending || !nameInput.current.reportValidity()) return;
    setSending(true);
    setError(null);
    try {
      onEnter(await send());
    } catch (err) {
      setError({ form, message: err.message });
      setSending(false);
    }
  }

  const errorFor = (form) => error?.form === form && <p className="error" role="alert">{error.message}</p>;

  const join = (
    <form
      key="join"
      id="home-join"
      className="home-form"
      onSubmit={(event) => submit(event, 'join', () => joinRoom(code, { name: name.trim() }))}
    >
      <h2>Join a room</h2>
      <label className="field">
        Room code
        <input
          className="home-code"
          value={code}
          onChange={(event) => setCode(event.target.value.toUpperCase())}
          required
          maxLength={CODE_LENGTH}
          pattern={`[${CODE_ALPHABET}]{${CODE_LENGTH}}`}
          title={`${CODE_LENGTH} letters or numbers. Codes never use 0, O, 1, I or L.`}
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
        />
      </label>
      {errorFor('join')}
      <button className={invited ? 'button' : 'button secondary'} disabled={sending}>Join room</button>
    </form>
  );

  const create = (
    <form
      key="create"
      id="home-create"
      className="home-form"
      onSubmit={(event) => {
        const category = new FormData(event.currentTarget).get('category');
        submit(event, 'create', () => createRoom({ name: name.trim(), category }));
      }}
    >
      <h2>Make a room</h2>
      <fieldset className="home-categories">
        <legend>What is it about?</legend>
        {CATEGORIES.map(({ id, label }, i) => (
          <label key={id} className="home-category">
            <input type="radio" name="category" value={id} defaultChecked={i === 0} />
            {label}
          </label>
        ))}
      </fieldset>
      {errorFor('create')}
      <button className={invited ? 'button secondary' : 'button'} disabled={sending}>Make room</button>
    </form>
  );

  return (
    <>
      <header className="home-header">
        <Popcorn />
        <div className="home-box"><h1>PopQuiz</h1></div>
        <p>A live quiz on movies, series and anime. Everyone gets the same {QUESTIONS_PER_GAME} questions.</p>
      </header>

      <div className="card home-card">
        <label className="field">
          Your nickname
          <input
            ref={nameInput}
            form={code ? 'home-join' : 'home-create'} // Enter here does whichever the player has started
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={MAX_NAME_LENGTH}
            pattern=".*\S.*"
            title="Type at least one letter or number."
            autoComplete="nickname"
            spellCheck={false}
            enterKeyHint="go"
          />
        </label>
        {invited ? [join, create] : [create, join]}
      </div>

      <footer className="home-credit">
        Questions from <a href="https://opentdb.com">Open Trivia DB</a>,{' '}
        <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>
      </footer>
    </>
  );
}
