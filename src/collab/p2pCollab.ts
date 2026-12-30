import * as Y from 'yjs';
import { yCollab } from 'y-codemirror.next';
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from 'y-protocols/awareness';
import { joinRoom, type Room } from 'trystero/torrent';
import type { Extension } from '@codemirror/state';
import type { ProjectFile } from '../types/project';

export interface PeerPresence {
  clientId: number;
  name: string;
  color: string;
  activeFile?: string;
}

export interface CollabState {
  connected: boolean;
  roomId: string | null;
  password: string | null;
  peerCount: number;
  peers: PeerPresence[];
  shareUrl: string | null;
  error: string | null;
}

const PEER_COLORS = [
  '#38bdf8',
  '#a78bfa',
  '#34d399',
  '#fb923c',
  '#f472b6',
  '#facc15',
  '#2dd4bf',
];

function randomToken(len = 10): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => chars[b % chars.length]).join('');
}

/**
 * Zero-Server End-to-End Encrypted Live Collaboration powered by Yjs CRDT + Trystero WebRTC.
 * - Zero backend server, $0/month cost.
 * - AES-GCM encrypted room signaling via Trystero `password`.
 * - Multi-file CRDT sync (`Y.Map<Y.Text>`) + live remote cursors via CodeMirror `yCollab`.
 */
export class P2PCollabSession {
  readonly doc = new Y.Doc();
  readonly awareness = new Awareness(this.doc);
  readonly filesMap: Y.Map<Y.Text>;
  private room: Room | null = null;
  private listeners = new Set<(state: CollabState) => void>();
  private fileUpdateListeners = new Set<(path: string, content: string) => void>();
  private observedTexts = new Set<string>();
  private state: CollabState = {
    connected: false,
    roomId: null,
    password: null,
    peerCount: 0,
    peers: [],
    shareUrl: null,
    error: null,
  };

  constructor() {
    this.filesMap = this.doc.getMap<Y.Text>('ftex-files');
    const color = PEER_COLORS[Math.floor(Math.random() * PEER_COLORS.length)];
    this.awareness.setLocalStateField('user', {
      name: `Researcher-${randomToken(4)}`,
      color,
      colorLight: `${color}33`,
    });
  }

  getState(): CollabState {
    return this.state;
  }

  subscribe(fn: (s: CollabState) => void): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  onRemoteFileChange(fn: (path: string, content: string) => void): () => void {
    this.fileUpdateListeners.add(fn);
    return () => this.fileUpdateListeners.delete(fn);
  }

  private emit(patch: Partial<CollabState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn(this.state);
  }

  setUserProfile(name: string, activeFile?: string) {
    const prev = (this.awareness.getLocalState()?.user as Record<string, string> | undefined) || {};
    this.awareness.setLocalStateField('user', {
      ...prev,
      name: name.trim() || prev.name || 'Researcher',
      activeFile,
    });
    this.refreshPeers();
  }

  private refreshPeers() {
    const peers: PeerPresence[] = [];
    for (const [clientId, st] of this.awareness.getStates()) {
      const u = st.user as { name?: string; color?: string; activeFile?: string } | undefined;
      peers.push({
        clientId,
        name: u?.name || `Peer-${clientId}`,
        color: u?.color || '#38bdf8',
        activeFile: u?.activeFile,
      });
    }
    this.emit({ peers, peerCount: Math.max(0, peers.length - 1) });
  }

  private attachTextObserver(path: string, yText: Y.Text) {
    if (this.observedTexts.has(path)) return;
    this.observedTexts.add(path);
    yText.observe((_ev, tx) => {
      if (tx.origin === 'remote') {
        const txt = yText.toString();
        for (const fn of this.fileUpdateListeners) fn(path, txt);
      }
    });
  }

  seedFiles(files: Record<string, ProjectFile>) {
    this.doc.transact(() => {
      for (const [path, pf] of Object.entries(files)) {
        if (pf.kind !== 'text') continue;
        let yText = this.filesMap.get(path);
        if (!yText) {
          yText = new Y.Text(pf.content);
          this.filesMap.set(path, yText);
        }
        this.attachTextObserver(path, yText);
      }
    }, 'seed');
  }

  getEditorExtensionForFile(path: string, fallbackContent: string): Extension | null {
    if (!this.state.connected) return null;
    let yText = this.filesMap.get(path);
    if (!yText) {
      this.doc.transact(() => {
        yText = new Y.Text(fallbackContent);
        this.filesMap.set(path, yText);
      }, 'local-init');
    }
    this.attachTextObserver(path, yText!);
    return yCollab(yText!, this.awareness);
  }

  connect(
    files: Record<string, ProjectFile>,
    roomIdInput?: string,
    passwordInput?: string,
    displayName?: string,
  ): CollabState {
    this.disconnect();
    const roomId = roomIdInput?.trim() || `ftex-${randomToken(8)}`;
    const password = passwordInput?.trim() || randomToken(16);

    if (displayName) {
      this.setUserProfile(displayName);
    }
    this.seedFiles(files);

    try {
      const room = joinRoom({ appId: 'ftex-zero-server-latex-v1', password }, roomId);
      this.room = room;

      const [sendDoc, getDoc] = room.makeAction<Uint8Array>('ydoc');
      const [sendAware, getAware] = room.makeAction<Uint8Array>('yaware');

      // Broadcast local CRDT deltas directly P2P
      const onDocUpdate = (update: Uint8Array, origin: unknown) => {
        if (origin !== 'remote' && this.room) {
          void sendDoc(update);
        }
      };
      this.doc.on('update', onDocUpdate);

      getDoc((data: Uint8Array) => {
        Y.applyUpdate(this.doc, new Uint8Array(data), 'remote');
        for (const [p, yText] of this.filesMap.entries()) {
          this.attachTextObserver(p, yText);
        }
      });

      const onAwareUpdate = (
        { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown,
      ) => {
        if (origin !== 'remote' && this.room) {
          const changed = [...added, ...updated, ...removed];
          const bytes = encodeAwarenessUpdate(this.awareness, changed);
          void sendAware(bytes);
        }
        this.refreshPeers();
      };
      this.awareness.on('update', onAwareUpdate);

      getAware((data: Uint8Array) => {
        applyAwarenessUpdate(this.awareness, new Uint8Array(data), 'remote');
        this.refreshPeers();
      });

      // Full state vector exchange when a peer joins
      room.onPeerJoin((peerId) => {
        const fullState = Y.encodeStateAsUpdate(this.doc);
        void sendDoc(fullState, peerId);
        const awareBytes = encodeAwarenessUpdate(
          this.awareness,
          Array.from(this.awareness.getStates().keys()),
        );
        void sendAware(awareBytes, peerId);
        this.refreshPeers();
      });

      room.onPeerLeave(() => {
        this.refreshPeers();
      });

      const base = `${window.location.origin}${window.location.pathname}`;
      const shareUrl = `${base}#collab=${encodeURIComponent(roomId)}&key=${encodeURIComponent(password)}`;

      this.emit({
        connected: true,
        roomId,
        password,
        shareUrl,
        error: null,
      });
      this.refreshPeers();
    } catch (err) {
      this.emit({
        connected: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    return this.state;
  }

  disconnect() {
    if (this.room) {
      try {
        this.room.leave();
      } catch {
        // ignore
      }
      this.room = null;
    }
    this.emit({
      connected: false,
      roomId: null,
      password: null,
      peerCount: 0,
      shareUrl: null,
      error: null,
    });
  }
}

export const collabSession = new P2PCollabSession();
