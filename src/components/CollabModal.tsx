import React, { useState } from 'react';
import { Check, Copy, Link2, ShieldCheck, Unlink, Users, X } from 'lucide-react';
import type { ProjectFile } from '../types/project';
import { collabSession, type CollabState } from '../collab/p2pCollab';

interface CollabModalProps {
  collabState: CollabState;
  files: Record<string, ProjectFile>;
  onClose: () => void;
}

export const CollabModal: React.FC<CollabModalProps> = ({
  collabState,
  files,
  onClose,
}) => {
  const [displayName, setDisplayName] = useState(
    () => localStorage.getItem('ftex-collab-name') || 'Researcher',
  );
  const [roomInput, setRoomInput] = useState(collabState.roomId || '');
  const [keyInput, setKeyInput] = useState(collabState.password || '');
  const [copied, setCopied] = useState(false);

  const handleStartOrJoin = () => {
    localStorage.setItem('ftex-collab-name', displayName.trim() || 'Researcher');
    collabSession.connect(
      files,
      roomInput.trim() || undefined,
      keyInput.trim() || undefined,
      displayName,
    );
  };

  const handleCopyLink = async () => {
    if (!collabState.shareUrl) return;
    try {
      await navigator.clipboard.writeText(collabState.shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div className="ftex-modal-backdrop" onClick={onClose}>
      <div className="ftex-modal" data-testid="collab-modal" onClick={(e) => e.stopPropagation()}>
        <div className="ftex-modal-header">
          <div className="ftex-modal-title">
            <Users size={18} />
            <span>Zero-Server Live Collaboration (WebRTC P2P)</span>
          </div>
          <button className="ftex-icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="ftex-modal-body">
          <div className="ftex-banner ftex-banner-info">
            <ShieldCheck size={15} />
            <span>
              End-to-end encrypted via WebRTC + Yjs CRDT. Document edits sync directly peer-to-peer
              with zero central database ($0 server cost).
            </span>
          </div>

          {collabState.error && (
            <div className="ftex-banner ftex-banner-error">{collabState.error}</div>
          )}

          {!collabState.connected ? (
            <div className="ftex-collab-form">
              <div className="ftex-form-row">
                <label>Your Display Name</label>
                <input
                  className="ftex-input"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </div>
              <div className="ftex-form-row">
                <label>Room ID (leave blank to create a new private room)</label>
                <input
                  className="ftex-input"
                  placeholder="auto-generated"
                  value={roomInput}
                  onChange={(e) => setRoomInput(e.target.value)}
                />
              </div>
              <div className="ftex-form-row">
                <label>E2E Encryption Key (leave blank to auto-generate)</label>
                <input
                  className="ftex-input"
                  placeholder="auto-generated AES-GCM room secret"
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                />
              </div>
              <button
                className="ftex-btn ftex-btn-primary"
                onClick={handleStartOrJoin}
                data-testid="collab-start-btn"
              >
                <Link2 size={14} /> Start Encrypted P2P Session
              </button>
            </div>
          ) : (
            <div className="ftex-collab-active">
              <div className="ftex-form-row">
                <label>Encrypted Share Link (send to co-authors)</label>
                <div className="ftex-inline-group">
                  <input
                    className="ftex-input"
                    readOnly
                    value={collabState.shareUrl || ''}
                  />
                  <button className="ftex-btn ftex-btn-secondary" onClick={handleCopyLink}>
                    {copied ? <Check size={14} /> : <Copy size={14} />}
                    {copied ? 'Copied' : 'Copy Link'}
                  </button>
                </div>
              </div>

              <div className="ftex-section-label">
                Connected Peers ({collabState.peers.length})
              </div>
              <div className="ftex-peer-list">
                {collabState.peers.map((p) => (
                  <div key={p.clientId} className="ftex-peer-chip">
                    <span className="ftex-peer-dot" style={{ background: p.color }} />
                    <span>{p.name}</span>
                    {p.activeFile && <code className="ftex-peer-file">{p.activeFile}</code>}
                  </div>
                ))}
              </div>

              <button
                className="ftex-btn ftex-btn-danger"
                onClick={() => collabSession.disconnect()}
              >
                <Unlink size={14} /> Leave Session
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
