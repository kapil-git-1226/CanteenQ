import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { io, type Socket } from 'socket.io-client';
import { refreshAccessToken } from '../../lib/api';
import { SOCKET_URL } from '../../lib/env';
import { useAuthStore } from '../../store/auth';

export type RealtimeStatus = 'offline' | 'connecting' | 'connected';

type Handler = (payload: unknown) => void;

export interface RealtimeApi {
  status: RealtimeStatus;
  /** Listen to a server event. Returns the unsubscribe function. */
  on: (event: string, handler: Handler) => () => void;
  /**
   * Ask to join a room, and again after every reconnect (a new connection starts with no rooms).
   * The server decides; a refused join is simply not retried here.
   */
  join: (event: 'order:join' | 'outlet:join' | 'public:join', payload: object) => () => void;
  /** Run `fn` after every successful reconnect (not the first connect): refetch what was missed. */
  onReconnect: (fn: () => void) => () => void;
}

const RealtimeContext = createContext<RealtimeApi | null>(null);

/** `null` when no provider is mounted (tests, signed-out pages): callers fall back to polling. */
export const useRealtime = (): RealtimeApi | null => useContext(RealtimeContext);

/**
 * One Socket.io connection for the signed-in user (planning.md section 8). The access token goes in
 * the handshake `auth`, never the URL. When the server says the token expired, the connection is
 * rebuilt with a freshly refreshed token. Rooms are re-joined and data refetched after a reconnect,
 * because a socket is a hint that something changed and never the source of truth.
 */
export function RealtimeProvider({ children }: { children: ReactNode }) {
  const token = useAuthStore((s) => s.accessToken);
  const [status, setStatus] = useState<RealtimeStatus>('offline');
  const socketRef = useRef<Socket | null>(null);
  const handlers = useRef(new Map<string, Set<Handler>>());
  const joins = useRef(new Set<string>()); // JSON of [event, payload]
  const reconnectFns = useRef(new Set<() => void>());
  const hasConnected = useRef(false);
  const wireRef = useRef<((event: string) => void) | null>(null);

  useEffect(() => {
    if (!token) {
      setStatus('offline');
      return;
    }
    setStatus('connecting');
    const socket = io(SOCKET_URL, {
      transports: ['websocket'],
      auth: { token },
      reconnectionDelay: 500,
      reconnectionDelayMax: 5_000,
    });
    socketRef.current = socket;

    const dispatch = (event: string) => (payload: unknown) =>
      handlers.current.get(event)?.forEach((h) => h(payload));
    const wired = new Map<string, (p: unknown) => void>();
    const wire = (event: string) => {
      if (wired.has(event)) return;
      const fn = dispatch(event);
      wired.set(event, fn);
      socket.on(event, fn);
    };
    handlers.current.forEach((_h, event) => wire(event));
    wireRef.current = wire;

    const rejoin = () => {
      for (const key of joins.current) {
        const [event, payload] = JSON.parse(key) as [string, object];
        socket.emit(event, payload);
      }
    };
    socket.on('connect', () => {
      setStatus('connected');
      rejoin();
      if (hasConnected.current) reconnectFns.current.forEach((fn) => fn());
      hasConnected.current = true;
    });
    socket.on('disconnect', () => setStatus('connecting'));
    socket.on('connect_error', () => setStatus('connecting'));
    // Token expiry: get a new one. The store change rebuilds this effect and the connection.
    socket.on('auth:expired', () => void refreshAccessToken().catch(() => undefined));

    return () => {
      socket.close();
      socketRef.current = null;
      wireRef.current = null;
      hasConnected.current = false;
    };
  }, [token]);

  const on = useCallback<RealtimeApi['on']>((event, handler) => {
    let set = handlers.current.get(event);
    if (!set) {
      set = new Set();
      handlers.current.set(event, set);
    }
    set.add(handler);
    wireRef.current?.(event);
    return () => {
      set.delete(handler);
    };
  }, []);

  const join = useCallback<RealtimeApi['join']>((event, payload) => {
    const key = JSON.stringify([event, payload]);
    joins.current.add(key);
    if (socketRef.current?.connected) socketRef.current.emit(event, payload);
    return () => {
      joins.current.delete(key);
    };
  }, []);

  const onReconnect = useCallback<RealtimeApi['onReconnect']>((fn) => {
    reconnectFns.current.add(fn);
    return () => {
      reconnectFns.current.delete(fn);
    };
  }, []);

  const api = useMemo<RealtimeApi>(
    () => ({ status, on, join, onReconnect }),
    [status, on, join, onReconnect],
  );
  return <RealtimeContext.Provider value={api}>{children}</RealtimeContext.Provider>;
}
