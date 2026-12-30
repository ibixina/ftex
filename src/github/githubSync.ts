import {
  guessMimeType,
  isBinaryPath,
  normalizePath,
  type FileKind,
  type GitHubLink,
  type Project,
  type ProjectFile,
} from '../types/project';

const API = 'https://api.github.com';

export interface GitHubUser {
  login: string;
  name: string | null;
  avatar_url: string;
}

export interface GitHubRepoSummary {
  full_name: string;
  owner: { login: string };
  name: string;
  private: boolean;
  default_branch: string;
  description: string | null;
  updated_at: string;
}

export interface GitHubCommitSummary {
  sha: string;
  message: string;
  author: string;
  date: string;
  htmlUrl: string;
}

export interface DiffLine {
  type: 'context' | 'add' | 'del';
  oldLine?: number;
  newLine?: number;
  text: string;
}

export interface FileChange {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  kind: FileKind;
  oldContent: string;
  newContent: string;
  diff: DiffLine[];
}

export interface MergeConflict {
  path: string;
  base: string;
  ours: string;
  theirs: string;
  resolvedContent?: string;
}

export interface PullResult {
  files: Record<string, ProjectFile>;
  github: GitHubLink;
  mainFile: string;
  fileCount: number;
}

export interface MergeCheckResult {
  upToDate: boolean;
  remoteCommitSha: string;
  remoteTreeSha: string;
  mergedFiles: Record<string, ProjectFile>;
  conflicts: MergeConflict[];
  newBaseFiles: GitHubLink['baseFiles'];
}

export interface PushResult {
  commitSha: string;
  treeSha: string;
  htmlUrl: string;
  filesCommitted: number;
  updatedLink: GitHubLink;
}

function makeHeaders(token?: string): HeadersInit {
  const h: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token?.trim()) {
    h.Authorization = `Bearer ${token.trim()}`;
  }
  return h;
}

async function ghFetch<T>(
  path: string,
  token?: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      ...makeHeaders(token),
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  });
  if (!res.ok) {
    let msg = `GitHub API ${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { message?: string };
      if (body.message) msg = `${msg}: ${body.message}`;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

function decodeBase64Utf8(b64: string): string {
  const clean = b64.replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

export async function verifyGitHubToken(token: string): Promise<GitHubUser> {
  return ghFetch<GitHubUser>('/user', token);
}

export async function listUserRepos(token: string): Promise<GitHubRepoSummary[]> {
  return ghFetch<GitHubRepoSummary[]>(
    '/user/repos?sort=updated&per_page=50&affiliation=owner,collaborator,organization_member',
    token,
  );
}

export async function listRepoBranches(
  owner: string,
  repo: string,
  token?: string,
): Promise<string[]> {
  const data = await ghFetch<Array<{ name: string }>>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=50`,
    token,
  );
  return data.map((b) => b.name);
}

export async function listRecentCommits(
  owner: string,
  repo: string,
  branch: string,
  token?: string,
): Promise<GitHubCommitSummary[]> {
  const data = await ghFetch<
    Array<{
      sha: string;
      html_url: string;
      commit: { message: string; author: { name: string; date: string } };
    }>
  >(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?sha=${encodeURIComponent(branch)}&per_page=15`,
    token,
  );
  return data.map((c) => ({
    sha: c.sha,
    message: c.commit.message,
    author: c.commit.author.name,
    date: c.commit.author.date,
    htmlUrl: c.html_url,
  }));
}

async function fetchRepoTreeFiles(
  owner: string,
  repo: string,
  branch: string,
  token?: string,
): Promise<{
  commitSha: string;
  treeSha: string;
  files: Record<string, ProjectFile>;
  baseFiles: GitHubLink['baseFiles'];
}> {
  const ref = await ghFetch<{ object: { sha: string } }>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(branch)}`,
    token,
  );
  const commitSha = ref.object.sha;

  const commit = await ghFetch<{ tree: { sha: string } }>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits/${commitSha}`,
    token,
  );
  const treeSha = commit.tree.sha;

  const treeData = await ghFetch<{
    tree: Array<{ path: string; type: string; sha: string; size?: number }>;
  }>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${treeSha}?recursive=1`,
    token,
  );

  const blobs = treeData.tree.filter((item) => {
    if (item.type !== 'blob') return false;
    const p = normalizePath(item.path);
    if (!p || p.startsWith('.git/') || p.startsWith('node_modules/')) return false;
    if ((item.size ?? 0) > 8 * 1024 * 1024) return false;
    return true;
  });

  const files: Record<string, ProjectFile> = {};
  const baseFiles: GitHubLink['baseFiles'] = {};
  const now = Date.now();

  // Fetch blobs in parallel batches of 8 to respect browser connection limits
  const BATCH = 8;
  for (let i = 0; i < blobs.length; i += BATCH) {
    const slice = blobs.slice(i, i + BATCH);
    await Promise.all(
      slice.map(async (item) => {
        const path = normalizePath(item.path);
        const blob = await ghFetch<{ content: string; encoding: string }>(
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${item.sha}`,
          token,
        );
        const binary = isBinaryPath(path);
        const rawB64 = (blob.content || '').replace(/\s+/g, '');
        const content = binary ? rawB64 : decodeBase64Utf8(rawB64);
        files[path] = {
          path,
          kind: binary ? 'binary' : 'text',
          content,
          mimeType: guessMimeType(path),
          updatedAt: now,
        };
        baseFiles[path] = {
          kind: binary ? 'binary' : 'text',
          content,
          sha: item.sha,
        };
      }),
    );
  }

  return { commitSha, treeSha, files, baseFiles };
}

export async function pullGitHubRepo(
  owner: string,
  repo: string,
  branch: string,
  token?: string,
): Promise<PullResult> {
  const { commitSha, treeSha, files, baseFiles } = await fetchRepoTreeFiles(
    owner,
    repo,
    branch,
    token,
  );

  // Detect main TeX file
  let mainFile = 'main.tex';
  if (!files['main.tex']) {
    const texFiles = Object.values(files).filter(
      (f) => f.kind === 'text' && f.path.endsWith('.tex'),
    );
    const docClass = texFiles.find((f) => /\\documentclass/.test(f.content));
    mainFile = docClass?.path ?? texFiles[0]?.path ?? Object.keys(files)[0] ?? 'main.tex';
  }

  return {
    files,
    mainFile,
    fileCount: Object.keys(files).length,
    github: {
      owner,
      repo,
      branch,
      baseCommitSha: commitSha,
      baseTreeSha: treeSha,
      baseFiles,
      lastSyncedAt: Date.now(),
    },
  };
}

/**
 * Computes a clean line-by-line diff (LCS Myers-style DP for reasonable file sizes,
 * fast prefix/suffix fallback for very large files).
 */
export function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  const a = oldText === '' ? [] : oldText.split('\n');
  const b = newText === '' ? [] : newText.split('\n');

  // Trim shared prefix and suffix first (fast path for large files!)
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  const out: DiffLine[] = [];

  // Include up to 2 context lines before diff
  const ctxStart = Math.max(0, prefix - 2);
  for (let i = ctxStart; i < prefix; i++) {
    out.push({ type: 'context', oldLine: i + 1, newLine: i + 1, text: a[i] });
  }

  if (midA.length * midB.length <= 250_000) {
    const m = midA.length;
    const n = midB.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] =
          midA[i] === midB[j]
            ? dp[i + 1][j + 1] + 1
            : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        out.push({
          type: 'context',
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
          text: midA[i],
        });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push({ type: 'del', oldLine: prefix + i + 1, text: midA[i] });
        i++;
      } else {
        out.push({ type: 'add', newLine: prefix + j + 1, text: midB[j] });
        j++;
      }
    }
    while (i < m) {
      out.push({ type: 'del', oldLine: prefix + i + 1, text: midA[i] });
      i++;
    }
    while (j < n) {
      out.push({ type: 'add', newLine: prefix + j + 1, text: midB[j] });
      j++;
    }
  } else {
    midA.forEach((line, idx) =>
      out.push({ type: 'del', oldLine: prefix + idx + 1, text: line }),
    );
    midB.forEach((line, idx) =>
      out.push({ type: 'add', newLine: prefix + idx + 1, text: line }),
    );
  }

  // Up to 2 context lines after diff
  const ctxEnd = Math.min(suffix, 2);
  for (let k = 0; k < ctxEnd; k++) {
    const oldIdx = a.length - suffix + k;
    const newIdx = b.length - suffix + k;
    out.push({
      type: 'context',
      oldLine: oldIdx + 1,
      newLine: newIdx + 1,
      text: a[oldIdx],
    });
  }

  return out;
}

export function computeLocalChanges(project: Project): FileChange[] {
  const base = project.github?.baseFiles ?? {};
  const changes: FileChange[] = [];
  const allPaths = new Set([
    ...Object.keys(base),
    ...Object.keys(project.files),
  ]);

  for (const path of Array.from(allPaths).sort()) {
    const b = base[path];
    const cur = project.files[path];
    if (!b && cur) {
      changes.push({
        path,
        status: 'added',
        kind: cur.kind,
        oldContent: '',
        newContent: cur.content,
        diff: cur.kind === 'text' ? computeLineDiff('', cur.content) : [],
      });
    } else if (b && !cur) {
      changes.push({
        path,
        status: 'deleted',
        kind: b.kind,
        oldContent: b.content,
        newContent: '',
        diff: b.kind === 'text' ? computeLineDiff(b.content, '') : [],
      });
    } else if (b && cur && b.content !== cur.content) {
      changes.push({
        path,
        status: 'modified',
        kind: cur.kind,
        oldContent: b.content,
        newContent: cur.content,
        diff: cur.kind === 'text' ? computeLineDiff(b.content, cur.content) : [],
      });
    }
  }

  return changes;
}

/**
 * Checks whether the remote GitHub branch advanced since our last pull,
 * auto-merges non-overlapping edits, and returns structured 3-way MergeConflicts
 * whenever local and remote edited the same file differently.
 */
export async function pullAndThreeWayMerge(
  project: Project,
  token?: string,
): Promise<MergeCheckResult> {
  if (!project.github) {
    throw new Error('Project is not linked to a GitHub repository.');
  }
  const { owner, repo, branch, baseCommitSha, baseFiles } = project.github;
  const remote = await fetchRepoTreeFiles(owner, repo, branch, token);

  if (remote.commitSha === baseCommitSha) {
    return {
      upToDate: true,
      remoteCommitSha: remote.commitSha,
      remoteTreeSha: remote.treeSha,
      mergedFiles: { ...project.files },
      conflicts: [],
      newBaseFiles: baseFiles,
    };
  }

  const mergedFiles: Record<string, ProjectFile> = {};
  const conflicts: MergeConflict[] = [];
  const allPaths = new Set([
    ...Object.keys(baseFiles),
    ...Object.keys(project.files),
    ...Object.keys(remote.files),
  ]);

  for (const path of allPaths) {
    const baseEntry = baseFiles[path];
    const localEntry = project.files[path];
    const remoteEntry = remote.files[path];

    const baseText = baseEntry?.content ?? '';
    const localText = localEntry?.content ?? '';
    const remoteText = remoteEntry?.content ?? '';

    const localChanged = localText !== baseText || Boolean(localEntry) !== Boolean(baseEntry);
    const remoteChanged = remoteText !== baseText || Boolean(remoteEntry) !== Boolean(baseEntry);

    if (!remoteChanged) {
      if (localEntry) mergedFiles[path] = localEntry;
    } else if (!localChanged) {
      if (remoteEntry) mergedFiles[path] = remoteEntry;
    } else if (localText === remoteText && Boolean(localEntry) === Boolean(remoteEntry)) {
      if (localEntry) mergedFiles[path] = localEntry;
    } else {
      // Both local and remote modified the same file differently -> conflict!
      conflicts.push({
        path,
        base: baseText,
        ours: localText,
        theirs: remoteText,
      });
      if (localEntry) mergedFiles[path] = localEntry;
      else if (remoteEntry) mergedFiles[path] = remoteEntry;
    }
  }

  return {
    upToDate: false,
    remoteCommitSha: remote.commitSha,
    remoteTreeSha: remote.treeSha,
    mergedFiles,
    conflicts,
    newBaseFiles: remote.baseFiles,
  };
}

/**
 * Performs a true Atomic Multi-File Commit via the GitHub Git Data API:
 *   GET ref -> POST blobs -> POST tree -> POST commit -> PATCH ref.
 * Adds, modifies, and deletes multiple files in a single clean Git commit!
 */
export async function pushAtomicCommit(
  project: Project,
  token: string,
  commitMessage: string,
  selectedPaths?: Set<string>,
): Promise<PushResult> {
  if (!project.github) {
    throw new Error('Project is not linked to a GitHub repository.');
  }
  if (!token.trim()) {
    throw new Error('A GitHub Personal Access Token is required to push commits.');
  }

  const { owner, repo, branch, baseCommitSha, baseTreeSha, baseFiles } = project.github;
  const changes = computeLocalChanges(project).filter(
    (c) => !selectedPaths || selectedPaths.has(c.path),
  );
  if (changes.length === 0) {
    throw new Error('No local changes to commit.');
  }

  const basePath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  // 1. Verify remote branch HEAD hasn't diverged
  const refData = await ghFetch<{ object: { sha: string } }>(
    `${basePath}/git/ref/heads/${encodeURIComponent(branch)}`,
    token,
  );
  const remoteHeadSha = refData.object.sha;
  if (remoteHeadSha !== baseCommitSha) {
    throw new Error(
      `REMOTE_AHEAD: Remote branch "${branch}" has newer commits (${remoteHeadSha.slice(0, 7)}). Pull & merge first before pushing.`,
    );
  }

  // 2. Create Git blobs for all added/modified files in parallel
  const treeEntries: Array<{
    path: string;
    mode: '100644';
    type: 'blob';
    sha: string | null;
  }> = [];

  const updatedBaseFiles: GitHubLink['baseFiles'] = { ...baseFiles };

  await Promise.all(
    changes.map(async (chg) => {
      if (chg.status === 'deleted') {
        treeEntries.push({
          path: chg.path,
          mode: '100644',
          type: 'blob',
          sha: null, // Deletes file from Git tree cleanly!
        });
        delete updatedBaseFiles[chg.path];
      } else {
        const blob = await ghFetch<{ sha: string }>(`${basePath}/git/blobs`, token, {
          method: 'POST',
          body: JSON.stringify({
            content: chg.newContent,
            encoding: chg.kind === 'binary' ? 'base64' : 'utf-8',
          }),
        });
        treeEntries.push({
          path: chg.path,
          mode: '100644',
          type: 'blob',
          sha: blob.sha,
        });
        updatedBaseFiles[chg.path] = {
          kind: chg.kind,
          content: chg.newContent,
          sha: blob.sha,
        };
      }
    }),
  );

  // 3. Create new Git tree based on baseTreeSha
  const newTree = await ghFetch<{ sha: string }>(`${basePath}/git/trees`, token, {
    method: 'POST',
    body: JSON.stringify({
      base_tree: baseTreeSha,
      tree: treeEntries,
    }),
  });

  // 4. Create single atomic Git commit pointing to newTree
  const newCommit = await ghFetch<{ sha: string; html_url: string }>(
    `${basePath}/git/commits`,
    token,
    {
      method: 'POST',
      body: JSON.stringify({
        message: commitMessage.trim() || 'Update LaTeX manuscript via FTeX',
        tree: newTree.sha,
        parents: [remoteHeadSha],
      }),
    },
  );

  // 5. Atomically update branch reference (force: false guarantees safety)
  await ghFetch(`${basePath}/git/refs/heads/${encodeURIComponent(branch)}`, token, {
    method: 'PATCH',
    body: JSON.stringify({
      sha: newCommit.sha,
      force: false,
    }),
  });

  const updatedLink: GitHubLink = {
    owner,
    repo,
    branch,
    baseCommitSha: newCommit.sha,
    baseTreeSha: newTree.sha,
    baseFiles: updatedBaseFiles,
    lastSyncedAt: Date.now(),
  };

  return {
    commitSha: newCommit.sha,
    treeSha: newTree.sha,
    htmlUrl: newCommit.html_url || `https://github.com/${owner}/${repo}/commit/${newCommit.sha}`,
    filesCommitted: changes.length,
    updatedLink,
  };
}
