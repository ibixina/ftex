import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CloudDownload,
  CloudUpload,
  GitBranch,
  GitCommit,
  History,
  KeyRound,
  RefreshCw,
  X,
} from 'lucide-react';
import type { GitHubLink, Project, ProjectFile } from '../types/project';
import {
  computeLocalChanges,
  listRecentCommits,
  listRepoBranches,
  listUserRepos,
  pullAndThreeWayMerge,
  pullGitHubRepo,
  pushAtomicCommit,
  verifyGitHubToken,
  type GitHubCommitSummary,
  type GitHubRepoSummary,
  type GitHubUser,
  type MergeConflict,
} from '../github/githubSync';

const TOKEN_STORAGE_KEY = 'ftex-github-pat-local';
let sessionTokenMemory = '';

interface GitHubModalProps {
  project: Project;
  onClose: () => void;
  onImportPulledRepo: (
    name: string,
    mainFile: string,
    files: Record<string, ProjectFile>,
    github: GitHubLink,
  ) => void;
  onUpdateProjectLink: (
    github: GitHubLink,
    updatedFiles?: Record<string, ProjectFile>,
  ) => void;
}

export const GitHubModal: React.FC<GitHubModalProps> = ({
  project,
  onClose,
  onImportPulledRepo,
  onUpdateProjectLink,
}) => {
  const [token, setToken] = useState<string>(
    () => sessionTokenMemory || localStorage.getItem(TOKEN_STORAGE_KEY) || '',
  );
  const handleTokenChange = (next: string) => {
    sessionTokenMemory = next;
    setToken(next);
  };
  const [rememberToken, setRememberToken] = useState<boolean>(
    () => Boolean(localStorage.getItem(TOKEN_STORAGE_KEY)),
  );
  const [user, setUser] = useState<GitHubUser | null>(null);
  const [repos, setRepos] = useState<GitHubRepoSummary[]>([]);
  const [repoInput, setRepoInput] = useState<string>(
    project.github ? `${project.github.owner}/${project.github.repo}` : '',
  );
  const [branch, setBranch] = useState<string>(project.github?.branch || 'main');
  const [branches, setBranches] = useState<string[]>([]);
  const [tab, setTab] = useState<'sync' | 'pull' | 'history'>(
    project.github ? 'sync' : 'pull',
  );
  const [commitMessage, setCommitMessage] = useState<string>(
    'Update LaTeX manuscript via FTeX',
  );
  const [selectedDiffFile, setSelectedDiffFile] = useState<string | null>(null);
  const [commits, setCommits] = useState<GitHubCommitSummary[]>([]);
  const [conflicts, setConflicts] = useState<MergeConflict[]>([]);
  const [pendingMergeMeta, setPendingMergeMeta] = useState<{
    remoteCommitSha: string;
    remoteTreeSha: string;
    mergedFiles: Record<string, ProjectFile>;
    newBaseFiles: GitHubLink['baseFiles'];
  } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const changes = useMemo(() => computeLocalChanges(project), [project]);

  useEffect(() => {
    if (changes.length > 0 && (!selectedDiffFile || !changes.some((c) => c.path === selectedDiffFile))) {
      setSelectedDiffFile(changes[0].path);
    }
  }, [changes, selectedDiffFile]);

  const handleSaveToken = async () => {
    if (!token.trim()) {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
      setUser(null);
      setRepos([]);
      return;
    }
    setBusy('Verifying GitHub token…');
    setError(null);
    try {
      const u = await verifyGitHubToken(token);
      setUser(u);
      if (rememberToken) localStorage.setItem(TOKEN_STORAGE_KEY, token.trim());
      else localStorage.removeItem(TOKEN_STORAGE_KEY);
      const list = await listUserRepos(token);
      setRepos(list);
      setNotice(`Connected to GitHub as @${u.login}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    if (token && !user) {
      void handleSaveToken();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const parseOwnerRepo = (): { owner: string; repo: string } | null => {
    const clean = repoInput
      .trim()
      .replace(/^https?:\/\/github\.com\//i, '')
      .replace(/\.git$/i, '')
      .replace(/^\/+|\/+$/g, '');
    const parts = clean.split('/');
    if (parts.length < 2) return null;
    return { owner: parts[0], repo: parts[1] };
  };

  const handleLoadBranches = async (fullName?: string) => {
    const raw = fullName ?? repoInput;
    const parts = raw.trim().replace(/^https?:\/\/github\.com\//i, '').split('/');
    if (parts.length < 2) return;
    try {
      const list = await listRepoBranches(parts[0], parts[1], token || undefined);
      setBranches(list);
      if (list.length > 0 && !list.includes(branch)) {
        setBranch(list.includes('main') ? 'main' : list[0]);
      }
    } catch {
      // ignore
    }
  };

  const handlePullRepo = async () => {
    const parsed = parseOwnerRepo();
    if (!parsed) {
      setError('Enter a repository in owner/repo format (e.g. octocat/latex-paper).');
      return;
    }
    setBusy(`Pulling ${parsed.owner}/${parsed.repo}@${branch}…`);
    setError(null);
    setNotice(null);
    try {
      const res = await pullGitHubRepo(parsed.owner, parsed.repo, branch, token || undefined);
      onImportPulledRepo(`${parsed.owner}/${parsed.repo}`, res.mainFile, res.files, res.github);
      setNotice(`Pulled ${res.fileCount} files from ${parsed.owner}/${parsed.repo}@${branch}`);
      setTab('sync');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleSyncPullMerge = async () => {
    if (!project.github) return;
    setBusy('Checking remote branch & performing 3-way merge…');
    setError(null);
    setNotice(null);
    try {
      const res = await pullAndThreeWayMerge(project, token || undefined);
      if (res.upToDate) {
        setNotice('Already up to date with remote HEAD.');
      } else if (res.conflicts.length === 0) {
        onUpdateProjectLink(
          {
            ...project.github,
            baseCommitSha: res.remoteCommitSha,
            baseTreeSha: res.remoteTreeSha,
            baseFiles: res.newBaseFiles,
            lastSyncedAt: Date.now(),
          },
          res.mergedFiles,
        );
        setNotice(`Cleanly merged remote commit ${res.remoteCommitSha.slice(0, 7)}.`);
      } else {
        setConflicts(res.conflicts);
        setPendingMergeMeta({
          remoteCommitSha: res.remoteCommitSha,
          remoteTreeSha: res.remoteTreeSha,
          mergedFiles: res.mergedFiles,
          newBaseFiles: res.newBaseFiles,
        });
        setNotice(`Detected ${res.conflicts.length} merge conflict(s). Resolve below to complete merge.`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const resolveConflict = (path: string, mode: 'ours' | 'theirs' | 'both') => {
    setConflicts((prev) =>
      prev.map((c) => {
        if (c.path !== path) return c;
        const resolved =
          mode === 'ours'
            ? c.ours
            : mode === 'theirs'
              ? c.theirs
              : `${c.ours}\n\n% --- Merged from Remote ---\n${c.theirs}`;
        return { ...c, resolvedContent: resolved };
      }),
    );
  };

  const applyResolvedMerge = () => {
    if (!project.github || !pendingMergeMeta) return;
    const filesCopy = { ...pendingMergeMeta.mergedFiles };
    for (const c of conflicts) {
      const content = c.resolvedContent ?? c.ours;
      filesCopy[c.path] = {
        path: c.path,
        kind: 'text',
        content,
        mimeType: 'text/plain;charset=utf-8',
        updatedAt: Date.now(),
      };
    }
    onUpdateProjectLink(
      {
        ...project.github,
        baseCommitSha: pendingMergeMeta.remoteCommitSha,
        baseTreeSha: pendingMergeMeta.remoteTreeSha,
        baseFiles: pendingMergeMeta.newBaseFiles,
        lastSyncedAt: Date.now(),
      },
      filesCopy,
    );
    setConflicts([]);
    setPendingMergeMeta(null);
    setNotice('All merge conflicts resolved! Review changes and push atomic commit.');
  };

  const handlePushAtomic = async () => {
    if (!project.github) return;
    setBusy('Creating atomic multi-file commit via GitHub Git Data API…');
    setError(null);
    setNotice(null);
    try {
      const res = await pushAtomicCommit(project, token, commitMessage);
      onUpdateProjectLink(res.updatedLink);
      setNotice(
        `Pushed atomic commit ${res.commitSha.slice(0, 7)} (${res.filesCommitted} file${res.filesCommitted === 1 ? '' : 's'}) to ${project.github.owner}/${project.github.repo}@${project.github.branch}`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const loadHistory = async () => {
    if (!project.github) return;
    setBusy('Loading commit history…');
    try {
      const list = await listRecentCommits(
        project.github.owner,
        project.github.repo,
        project.github.branch,
        token || undefined,
      );
      setCommits(list);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const activeDiff = changes.find((c) => c.path === selectedDiffFile) || changes[0];

  return (
    <div className="ftex-modal-backdrop" onClick={onClose}>
      <div
        className="ftex-modal ftex-modal-wide"
        data-testid="github-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ftex-modal-header">
          <div className="ftex-modal-title">
            <GitBranch size={18} />
            <span>Native GitHub Sync</span>
            {project.github && (
              <span className="ftex-pill ftex-pill-accent">
                {project.github.owner}/{project.github.repo}@{project.github.branch}
              </span>
            )}
          </div>
          <button className="ftex-icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        {/* Auth bar */}
        <div className="ftex-gh-auth-bar">
          <KeyRound size={15} />
          <input
            type="password"
            className="ftex-input"
            placeholder="GitHub Personal Access Token (stored locally in your browser only)"
            value={token}
            onChange={(e) => handleTokenChange(e.target.value)}
            data-testid="github-token-input"
          />
          <label className="ftex-check-label">
            <input
              type="checkbox"
              checked={rememberToken}
              onChange={(e) => setRememberToken(e.target.checked)}
            />
            Remember
          </label>
          <button className="ftex-btn ftex-btn-secondary" onClick={handleSaveToken}>
            {user ? `@${user.login}` : 'Connect'}
          </button>
        </div>

        {/* Tabs */}
        <div className="ftex-modal-tabs">
          <button
            className={tab === 'sync' ? 'active' : ''}
            onClick={() => setTab('sync')}
            disabled={!project.github}
          >
            <GitCommit size={14} /> Changes & Push ({changes.length})
          </button>
          <button className={tab === 'pull' ? 'active' : ''} onClick={() => setTab('pull')}>
            <CloudDownload size={14} /> Pull Repository
          </button>
          <button
            className={tab === 'history' ? 'active' : ''}
            onClick={() => {
              setTab('history');
              void loadHistory();
            }}
            disabled={!project.github}
          >
            <History size={14} /> Commit History
          </button>
        </div>

        {busy && <div className="ftex-banner ftex-banner-info">{busy}</div>}
        {error && <div className="ftex-banner ftex-banner-error">{error}</div>}
        {notice && <div className="ftex-banner ftex-banner-success">{notice}</div>}

        <div className="ftex-modal-body">
          {tab === 'pull' && (
            <div className="ftex-gh-pull-pane">
              <div className="ftex-form-row">
                <label>Repository (owner/repo)</label>
                <div className="ftex-inline-group">
                  <input
                    className="ftex-input"
                    placeholder="e.g. username/my-latex-paper"
                    value={repoInput}
                    onChange={(e) => setRepoInput(e.target.value)}
                    onBlur={() => void handleLoadBranches()}
                    data-testid="github-repo-input"
                  />
                  <input
                    className="ftex-input ftex-input-sm"
                    placeholder="Branch"
                    value={branch}
                    list="ftex-gh-branches"
                    onChange={(e) => setBranch(e.target.value)}
                    data-testid="github-branch-input"
                  />
                  <datalist id="ftex-gh-branches">
                    {branches.map((b) => (
                      <option key={b} value={b} />
                    ))}
                  </datalist>
                  <button
                    className="ftex-btn ftex-btn-primary"
                    onClick={handlePullRepo}
                    disabled={Boolean(busy)}
                    data-testid="github-pull-btn"
                  >
                    <CloudDownload size={14} /> Pull into Workspace
                  </button>
                </div>
              </div>

              {repos.length > 0 && (
                <div className="ftex-gh-repo-list">
                  <div className="ftex-section-label">Your GitHub Repositories</div>
                  <div className="ftex-repo-grid">
                    {repos.slice(0, 20).map((r) => (
                      <button
                        key={r.full_name}
                        className="ftex-repo-card"
                        onClick={() => {
                          setRepoInput(r.full_name);
                          setBranch(r.default_branch);
                          void handleLoadBranches(r.full_name);
                        }}
                      >
                        <div className="ftex-repo-name">
                          {r.full_name}
                          {r.private && <span className="ftex-pill">private</span>}
                        </div>
                        <div className="ftex-repo-desc">
                          {r.description || `Branch: ${r.default_branch}`}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'sync' && project.github && (
            <div className="ftex-gh-sync-pane">
              {conflicts.length > 0 && (
                <div className="ftex-conflict-panel">
                  <div className="ftex-conflict-head">
                    <AlertTriangle size={15} />
                    <strong>Resolve {conflicts.length} Merge Conflict(s)</strong>
                    <button
                      className="ftex-btn ftex-btn-primary"
                      onClick={applyResolvedMerge}
                      disabled={conflicts.some((c) => c.resolvedContent === undefined)}
                    >
                      <Check size={14} /> Apply Resolutions
                    </button>
                  </div>
                  {conflicts.map((c) => (
                    <div key={c.path} className="ftex-conflict-item">
                      <div className="ftex-conflict-row">
                        <code>{c.path}</code>
                        <div className="ftex-inline-group">
                          <button
                            className="ftex-btn ftex-btn-secondary"
                            onClick={() => resolveConflict(c.path, 'ours')}
                          >
                            Keep Local
                          </button>
                          <button
                            className="ftex-btn ftex-btn-secondary"
                            onClick={() => resolveConflict(c.path, 'theirs')}
                          >
                            Accept Remote
                          </button>
                          <button
                            className="ftex-btn ftex-btn-secondary"
                            onClick={() => resolveConflict(c.path, 'both')}
                          >
                            Keep Both
                          </button>
                        </div>
                      </div>
                      {c.resolvedContent !== undefined && (
                        <div className="ftex-conflict-resolved">Resolved ✓</div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div className="ftex-gh-actions-row">
                <button
                  className="ftex-btn ftex-btn-secondary"
                  onClick={handleSyncPullMerge}
                  disabled={Boolean(busy)}
                >
                  <RefreshCw size={14} /> Pull & Check Conflicts
                </button>
                <input
                  className="ftex-input"
                  placeholder="Atomic commit message…"
                  value={commitMessage}
                  onChange={(e) => setCommitMessage(e.target.value)}
                  data-testid="github-commit-msg"
                />
                <button
                  className="ftex-btn ftex-btn-primary"
                  onClick={handlePushAtomic}
                  disabled={Boolean(busy) || changes.length === 0 || conflicts.length > 0}
                  data-testid="github-push-btn"
                >
                  <CloudUpload size={14} /> Push Atomic Commit ({changes.length})
                </button>
              </div>

              {changes.length === 0 ? (
                <div className="ftex-empty-state">
                  Working tree is clean — matches commit{' '}
                  <code>{project.github.baseCommitSha.slice(0, 7)}</code>.
                </div>
              ) : (
                <div className="ftex-diff-split">
                  <div className="ftex-diff-files">
                    {changes.map((c) => (
                      <button
                        key={c.path}
                        className={`ftex-diff-file-btn${activeDiff?.path === c.path ? ' active' : ''}`}
                        onClick={() => setSelectedDiffFile(c.path)}
                      >
                        <span className={`ftex-git-badge ftex-git-${c.status}`}>
                          {c.status[0].toUpperCase()}
                        </span>
                        <span className="ftex-truncate">{c.path}</span>
                      </button>
                    ))}
                  </div>
                  <div className="ftex-diff-view">
                    {activeDiff && activeDiff.kind === 'binary' ? (
                      <div className="ftex-empty-state">
                        Binary file ({activeDiff.status})
                      </div>
                    ) : (
                      activeDiff?.diff.map((line, i) => (
                        <div key={i} className={`ftex-diff-line ftex-diff-${line.type}`}>
                          <span className="ftex-diff-ln">{line.oldLine ?? ''}</span>
                          <span className="ftex-diff-ln">{line.newLine ?? ''}</span>
                          <span className="ftex-diff-sign">
                            {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
                          </span>
                          <span className="ftex-diff-code">{line.text}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'history' && (
            <div className="ftex-history-list">
              {commits.map((c) => (
                <a
                  key={c.sha}
                  href={c.htmlUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="ftex-history-row"
                >
                  <code className="ftex-sha">{c.sha.slice(0, 7)}</code>
                  <span className="ftex-history-msg">{c.message.split('\n')[0]}</span>
                  <span className="ftex-history-meta">
                    {c.author} · {new Date(c.date).toLocaleDateString()}
                  </span>
                </a>
              ))}
              {commits.length === 0 && !busy && (
                <div className="ftex-empty-state">No commits loaded yet.</div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
