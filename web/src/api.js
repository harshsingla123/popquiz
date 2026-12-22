async function post(path, body) {
  let response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("Can't reach the server. Check your connection and try again.");
  }
  // A proxy in front of a stopped server answers with something other than JSON.
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error ?? 'Something went wrong. Try again.');
  return data;
}

export const createRoom = ({ name, category }) => post('/api/rooms', { name, category });
export const joinRoom = (code, { name }) => post(`/api/rooms/${encodeURIComponent(code)}/players`, { name });
