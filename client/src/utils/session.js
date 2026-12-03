const TOKEN_KEY = 'vku_session_token';
const ACTIVE_SESSION_KEY = 'vku_active_session';

export function getSessionToken() {
  try {
    let token = localStorage.getItem(TOKEN_KEY);
    if (!token) {
      token =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem(TOKEN_KEY, token);
    }
    return token;
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
}

export function saveActiveSession({ roomId, userName }) {
  if (!roomId || !userName) return;
  try {
    localStorage.setItem(
      ACTIVE_SESSION_KEY,
      JSON.stringify({
        roomId: String(roomId).trim().toUpperCase(),
        userName: String(userName).trim(),
        savedAt: Date.now()
      })
    );
  } catch {
    // ignore storage errors
  }
}

export function getActiveSession() {
  try {
    const raw = localStorage.getItem(ACTIVE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.roomId === 'string' &&
      parsed.roomId.trim() &&
      typeof parsed.userName === 'string' &&
      parsed.userName.trim()
    ) {
      return {
        roomId: parsed.roomId.trim().toUpperCase(),
        userName: parsed.userName.trim()
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearActiveSession() {
  try {
    localStorage.removeItem(ACTIVE_SESSION_KEY);
  } catch {
    // ignore storage errors
  }
}
