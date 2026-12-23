// A temporary login with one fixed user name and password, kept in login.json.
// Delete login.json and the tool opens without a login again.
import { readFileSync } from 'node:fs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const FILE = new URL('../login.json', import.meta.url);
const SESSION_MS = 12 * 60 * 60 * 1000;
const sessions = new Map(); // token -> expiry time
let failures = []; // times of recent wrong attempts

function credentials() {
  try {
    const { user, password } = JSON.parse(readFileSync(FILE, 'utf8'));
    return user && password ? { user: String(user), password: String(password) } : null;
  } catch {
    return null;
  }
}

export const authEnabled = () => Boolean(credentials());

const digest = (value) => createHash('sha256').update(String(value)).digest();
const same = (a, b) => timingSafeEqual(digest(a), digest(b));

// Returns a session token, 'locked' after too many wrong tries, or null for a wrong login.
export function login(user, password) {
  const saved = credentials();
  const now = Date.now();
  failures = failures.filter((time) => now - time < 5 * 60 * 1000);
  if (failures.length >= 5) return 'locked';
  if (!saved || !(same(user, saved.user) & same(password, saved.password))) {
    failures.push(now);
    return null;
  }
  const token = randomBytes(24).toString('hex');
  sessions.set(token, now + SESSION_MS);
  return token;
}

function tokenOf(req) {
  const cookie = (req.headers.cookie ?? '').split(';').map((part) => part.trim()).find((part) => part.startsWith('session='));
  return cookie?.slice('session='.length);
}

export function isLoggedIn(req) {
  const token = tokenOf(req);
  const expiry = token && sessions.get(token);
  if (!expiry) return false;
  if (expiry < Date.now()) {
    sessions.delete(token);
    return false;
  }
  return true;
}

export function logout(req) {
  sessions.delete(tokenOf(req));
}

export const sessionCookie = (token) => `session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`;
export const clearedCookie = 'session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0';

export const loginPage = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Storage Tool: login</title>
    <style>
      body { font-family: system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; }
      form { display: grid; gap: 12px; width: 280px; }
      input, button { font: inherit; padding: 8px 10px; }
      p { color: #dc2626; min-height: 1.2em; margin: 0; }
    </style>
  </head>
  <body>
    <form id="form">
      <h1>Storage Tool</h1>
      <input name="user" placeholder="User name" autocomplete="username" required autofocus />
      <input name="password" type="password" placeholder="Password" autocomplete="current-password" required />
      <button>Log in</button>
      <p id="message"></p>
    </form>
    <script>
      document.getElementById('form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const data = Object.fromEntries(new FormData(event.target));
        const res = await fetch('/api/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(data),
        });
        if (res.ok) location.href = '/';
        else document.getElementById('message').textContent = (await res.json()).error;
      });
    </script>
  </body>
</html>`;
