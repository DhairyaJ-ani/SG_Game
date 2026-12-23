// useGame.js — the single hook owning the socket lifecycle and all client
// state. Everything the UI renders comes from here; there is no other state
// management (no router, no store — the server's phase field drives rendering).
//
// Event contract (verified against backend/index.js):
//   client -> server: join_room {roomId,username}, start_game {},
//     nominate_chancellor {chancellorId}, cast_vote {vote:'ja'|'nein'},
//     president_discard {cardIndex}, chancellor_discard {cardIndex},
//     cast_veto_vote {accept}, use_investigate {targetId},
//     use_special_election {targetId}, use_execution {targetId},
//     acknowledge_policy_peek {}
//   server -> client: game_update (per-socket serialized state),
//     game_error {event, ok:false, code, message} (private),
//     game_over {winner, winCondition, roles, players},
//     power_result (private: investigate party / policy-peek cards)
import { useCallback, useEffect, useRef, useState } from 'react';
import { createSocket } from './socket';

const JOIN_TIMEOUT_MS = 8000;
const ACK_TIMEOUT_MS = 10000;
const ERROR_BANNER_MS = 8000;

export function useGame() {
  const socketRef = useRef(null);
  // Credentials kept for automatic rebind after a reconnect: the backend
  // rebinds a socket to the stable player id when join_room is re-issued with
  // the same username (planner ruling A5 / mid-game reconnect support).
  const credentialsRef = useRef(null);
  const errorTimerRef = useRef(null);

  const [state, setState] = useState(null); // latest game_update payload
  const [gameOver, setGameOver] = useState(null); // latest game_over payload
  const [powerResult, setPowerResult] = useState(null); // latest private power_result
  const [lastError, setLastError] = useState(null); // latest game_error / failed ack
  const [connection, setConnection] = useState('connecting'); // connecting|connected|disconnected|error
  const [identity, setIdentity] = useState(null); // { playerId, username } from join ack

  const showError = useCallback((err) => {
    if (!err) return;
    setLastError(err);
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    errorTimerRef.current = setTimeout(() => setLastError(null), ERROR_BANNER_MS);
  }, []);

  const dismissError = useCallback(() => {
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    setLastError(null);
  }, []);

  const dismissPowerResult = useCallback(() => setPowerResult(null), []);

  useEffect(() => {
    const socket = createSocket();
    socketRef.current = socket;

    socket.on('connect', () => {
      setConnection('connected');
      // Reconnect (or refresh-then-rejoin): rebind to the stable player id.
      const creds = credentialsRef.current;
      if (creds) {
        socket.emit('join_room', creds, (res) => {
          if (res && res.ok) {
            setIdentity({ playerId: res.playerId, username: res.username });
          }
        });
      }
    });
    socket.on('disconnect', () => setConnection('disconnected'));
    socket.on('connect_error', () => setConnection('error'));

    socket.on('game_update', (payload) => {
      if (payload && typeof payload === 'object') setState(payload);
    });
    socket.on('game_over', (payload) => {
      if (payload && typeof payload === 'object') setGameOver(payload);
    });
    socket.on('power_result', (payload) => {
      if (payload && typeof payload === 'object') setPowerResult(payload);
    });
    socket.on('game_error', (res) => {
      if (res && res.ok === false) {
        showError({ event: res.event, code: res.code, message: res.message });
      }
    });

    return () => {
      socket.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
    };
  }, [showError]);

  // join_room with an ack; on success stores credentials for reconnect-rebind.
  const join = useCallback((roomId, username) => {
    return new Promise((resolve) => {
      const socket = socketRef.current;
      if (!socket) {
        resolve({ ok: false, code: 'NOT_CONNECTED', message: 'socket not ready yet — try again' });
        return;
      }
      let settled = false;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res || { ok: false, code: 'NO_ACK', message: 'unexpected empty ack from server' });
      };
      const timer = setTimeout(
        () => finish({ ok: false, code: 'NOT_CONNECTED', message: `no response from the backend — is it running?` }),
        JOIN_TIMEOUT_MS,
      );
      socket.emit('join_room', { roomId, username }, (res) => {
        if (res && res.ok) {
          credentialsRef.current = { roomId, username };
          setIdentity({ playerId: res.playerId, username: res.username });
          setGameOver(null);
          setPowerResult(null);
        }
        finish(res);
      });
    });
  }, []);

  // Generic action emit with ack. Rejected actions also arrive privately via
  // game_error (shown as a banner by the listener above); the ack resolve here
  // lets callers await completion. Never throws.
  const emit = useCallback(
    (event, payload = {}) => {
      return new Promise((resolve) => {
        const socket = socketRef.current;
        if (!socket || !socket.connected) {
          const err = { event, code: 'NOT_CONNECTED', message: 'not connected to the backend' };
          showError(err);
          resolve({ ok: false, ...err });
          return;
        }
        let settled = false;
        const finish = (res) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(res || { ok: false, code: 'NO_ACK', message: 'unexpected empty ack from server' });
        };
        const timer = setTimeout(() => finish({ ok: false, code: 'NO_ACK', message: 'server did not acknowledge in time' }), ACK_TIMEOUT_MS);
        socket.emit(event, payload, (res) => finish(res));
      });
    },
    [showError],
  );

  return {
    // data
    state,
    gameOver,
    powerResult,
    lastError,
    connection,
    identity,
    meId: identity ? identity.playerId : null,
    // actions
    join,
    emit,
    showError,
    dismissError,
    dismissPowerResult,
  };
}