// socket.js — socket.io-client factory + backend URL configuration.
//
// The backend URL is configurable via VITE_BACKEND_URL (see .env.example);
// it defaults to http://localhost:3000, matching backend/index.js's default
// PORT. The backend allows all CORS origins, so no dev-server proxy is needed.
import { io } from 'socket.io-client';

export const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3000';

export function createSocket() {
  // Default socket.io options: automatic reconnection (rebind is handled by
  // useGame re-issuing join_room with the stored credentials on 'connect').
  return io(BACKEND_URL);
}