const API_BASE = 'https://lichess.org';
let requestQueue = Promise.resolve();

// Lichess asks API clients to make one request at a time. Keep app requests serialized.
export function fetchLichessJson(path) {
  const request = requestQueue.then(async () => {
    const response = await fetch(`${API_BASE}${path}`, { headers:{ Accept:'application/json' } });
    if (!response.ok) {
      if (response.status === 429) throw new Error('Lichess is rate limiting requests. Please wait a minute and try again.');
      throw new Error(`Lichess API request failed (${response.status}). Please try again later.`);
    }
    return response.json();
  });
  requestQueue = request.catch(() => {});
  return request;
}

export function fetchLichessPgn(path) {
  const request = requestQueue.then(async () => {
    const response = await fetch(`${API_BASE}${path}`, {
      headers:{ Accept:'application/x-chess-pgn' },
    });
    if (!response.ok) {
      if (response.status === 404) throw new Error('That Lichess account was not found or has no public games.');
      if (response.status === 429) throw new Error('Lichess is rate limiting requests. Please wait a minute and try again.');
      throw new Error(`Lichess game export failed (${response.status}). Please try again later.`);
    }
    return response.text();
  });
  requestQueue = request.catch(() => {});
  return request;
}
