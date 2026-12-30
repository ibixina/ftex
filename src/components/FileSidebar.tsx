import React, { useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  FileCode2,
  FileImage,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  ListTree,
  Pencil,
  Search,
  Star,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  guessMimeType,
  isBinaryPath,
  normalizePath,
  uint8ArrayToBase64,
  type Project,
  type ProjectFile,
  type SourceLocation,
} from '../types/project';
import type { OutlineNode } from '../latex/projectIndex';

interface FileSidebarProps {
  project: Project;
  activeFile: string;
  outline: OutlineNode[];
  onSelectFile: (path: string) => void;
  onCreateFile: (path: string) => void;
  onCreateFolder: (folderPath: string) => void;
  onRenameFile: (oldPath: string, newPath: string) => void;
  onDeleteFile: (path: string) => void;
  onUploadFiles: (files: ProjectFile[]) => void;
  onSetMainFile: (path: string) => void;
  onExportZip: () => void;
  onImportZip: (file: File) => void;
  onJumpToLocation: (loc: SourceLocation) => void;
}

interface TreeNode {
  name: string;
  path: string;
  isFolder: boolean;
  children: TreeNode[];
}

function buildTree(filePaths: string[], emptyFolders: string[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', isFolder: true, children: [] };

  const ensureFolder = (parts: string[]): TreeNode => {
    let cur = root;
    let accum = '';
    for (const part of parts) {
      accum = accum ? `${accum}/${part}` : part;
      let next = cur.children.find((c) => c.isFolder && c.name === part);
      if (!next) {
        next = { name: part, path: accum, isFolder: true, children: [] };
        cur.children.push(next);
      }
      cur = next;
    }
    return cur;
  };

  for (const folder of emptyFolders) {
    const norm = normalizePath(folder);
    if (norm) ensureFolder(norm.split('/'));
  }

  for (const raw of filePaths) {
    const norm = normalizePath(raw);
    if (!norm) continue;
    const parts = norm.split('/');
    const fileName = parts.pop()!;
    const parent = ensureFolder(parts);
    parent.children.push({
      name: fileName,
      path: norm,
      isFolder: false,
      children: [],
    });
  }

  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const n of nodes) {
      if (n.isFolder) sortNodes(n.children);
    }
  };
  sortNodes(root.children);
  return root.children;
}

export const FileSidebar: React.FC<FileSidebarProps> = ({
  project,
  activeFile,
  outline,
  onSelectFile,
  onCreateFile,
  onCreateFolder,
  onRenameFile,
  onDeleteFile,
  onUploadFiles,
  onSetMainFile,
  onExportZip,
  onImportZip,
  onJumpToLocation,
}) => {
  const [tab, setTab] = useState<'files' | 'outline' | 'search'>('files');
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(['sections', 'preamble', 'chapters', 'figures']),
  );
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [newItemMode, setNewItemMode] = useState<'file' | 'folder' | null>(null);
  const [newItemPath, setNewItemPath] = useState('');
  const [dragOver, setDragOver] = useState(false);

  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);

  const tree = useMemo(
    () => buildTree(Object.keys(project.files), project.folders || []),
    [project.files, project.folders],
  );

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q || q.length < 2) return [];
    const hits: Array<{ file: string; line: number; col: number; preview: string }> = [];
    for (const [path, pf] of Object.entries(project.files)) {
      if (pf.kind !== 'text') continue;
      const lines = pf.content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const idx = lines[i].toLowerCase().indexOf(q);
        if (idx !== -1) {
          hits.push({
            file: path,
            line: i + 1,
            col: idx + 1,
            preview: lines[i].trim().slice(0, 110),
          });
          if (hits.length >= 120) return hits;
        }
      }
    }
    return hits;
  }, [project.files, searchQuery]);

  const toggleFolder = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleConfirmNew = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = normalizePath(newItemPath);
    if (!cleaned) {
      setNewItemMode(null);
      return;
    }
    if (newItemMode === 'file') {
      onCreateFile(cleaned);
      const dir = cleaned.includes('/') ? cleaned.slice(0, cleaned.lastIndexOf('/')) : '';
      if (dir) setExpanded((prev) => new Set(prev).add(dir));
    } else if (newItemMode === 'folder') {
      onCreateFolder(cleaned);
      setExpanded((prev) => new Set(prev).add(cleaned));
    }
    setNewItemMode(null);
    setNewItemPath('');
  };

  const ingestFileList = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const uploaded: ProjectFile[] = [];
    const now = Date.now();
    for (const f of Array.from(list)) {
      const norm = normalizePath(f.name);
      const binary = isBinaryPath(norm);
      if (binary) {
        const bytes = new Uint8Array(await f.arrayBuffer());
        uploaded.push({
          path: norm,
          kind: 'binary',
          content: uint8ArrayToBase64(bytes),
          mimeType: f.type || guessMimeType(norm),
          updatedAt: now,
        });
      } else {
        uploaded.push({
          path: norm,
          kind: 'text',
          content: await f.text(),
          mimeType: 'text/plain;charset=utf-8',
          updatedAt: now,
        });
      }
    }
    if (uploaded.length > 0) onUploadFiles(uploaded);
  };

  const renderFileIcon = (path: string) => {
    if (/\.(png|jpe?g|gif|webp|svg|pdf|eps)$/i.test(path)) return <FileImage size={14} className="ftex-ico-img" />;
    if (/\.(tex|sty|cls)$/i.test(path)) return <FileCode2 size={14} className="ftex-ico-tex" />;
    return <FileText size={14} className="ftex-ico-doc" />;
  };

  const renderNodes = (nodes: TreeNode[], depth = 0): React.ReactNode =>
    nodes.map((node) => {
      if (node.isFolder) {
        const isOpen = expanded.has(node.path);
        return (
          <div key={node.path}>
            <div
              className="ftex-tree-row ftex-tree-folder"
              style={{ paddingLeft: `${8 + depth * 14}px` }}
              onClick={() => toggleFolder(node.path)}
            >
              {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              {isOpen ? <FolderOpen size={14} className="ftex-ico-folder" /> : <Folder size={14} className="ftex-ico-folder" />}
              <span className="ftex-truncate">{node.name}</span>
            </div>
            {isOpen && renderNodes(node.children, depth + 1)}
          </div>
        );
      }

      const isActive = node.path === activeFile;
      const isMain = node.path === project.mainFile;

      if (renamingPath === node.path) {
        return (
          <form
            key={node.path}
            className="ftex-tree-rename-form"
            style={{ paddingLeft: `${22 + depth * 14}px` }}
            onSubmit={(e) => {
              e.preventDefault();
              const next = normalizePath(renameValue);
              if (next && next !== node.path) onRenameFile(node.path, next);
              setRenamingPath(null);
            }}
          >
            <input
              autoFocus
              className="ftex-input ftex-input-xs"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onBlur={() => setRenamingPath(null)}
            />
          </form>
        );
      }

      return (
        <div
          key={node.path}
          className={`ftex-tree-row ftex-tree-file${isActive ? ' active' : ''}`}
          style={{ paddingLeft: `${22 + depth * 14}px` }}
          onClick={() => onSelectFile(node.path)}
          data-file-path={node.path}
        >
          {renderFileIcon(node.path)}
          <span className="ftex-truncate">{node.name}</span>
          {isMain && (
            <span className="ftex-main-badge" title="Main compilation entry file">
              MAIN
            </span>
          )}
          <div className="ftex-tree-actions" onClick={(e) => e.stopPropagation()}>
            {!isMain && node.path.endsWith('.tex') && (
              <button
                className="ftex-mini-btn"
                title="Set as main .tex file"
                onClick={() => onSetMainFile(node.path)}
              >
                <Star size={12} />
              </button>
            )}
            <button
              className="ftex-mini-btn"
              title="Rename file"
              onClick={() => {
                setRenamingPath(node.path);
                setRenameValue(node.path);
              }}
            >
              <Pencil size={12} />
            </button>
            {Object.keys(project.files).length > 1 && (
              <button
                className="ftex-mini-btn ftex-mini-danger"
                title="Delete file"
                onClick={() => onDeleteFile(node.path)}
              >
                <Trash2 size={12} />
              </button>
            )}
          </div>
        </div>
      );
    });

  return (
    <aside
      className={`ftex-sidebar${dragOver ? ' ftex-drag-over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        void ingestFileList(e.dataTransfer.files);
      }}
    >
      <div className="ftex-sidebar-tabs">
        <button
          className={tab === 'files' ? 'active' : ''}
          onClick={() => setTab('files')}
          title="Project Files"
        >
          <Folder size={14} /> Files
        </button>
        <button
          className={tab === 'outline' ? 'active' : ''}
          onClick={() => setTab('outline')}
          title="Document Outline"
        >
          <ListTree size={14} /> Outline
        </button>
        <button
          className={tab === 'search' ? 'active' : ''}
          onClick={() => setTab('search')}
          title="Search Across Project"
        >
          <Search size={14} /> Search
        </button>
      </div>

      {tab === 'files' && (
        <>
          <div className="ftex-sidebar-toolbar">
            <button
              className="ftex-icon-btn"
              title="New File"
              onClick={() => {
                setNewItemMode('file');
                setNewItemPath('sections/new.tex');
              }}
              data-testid="new-file-btn"
            >
              <FilePlus size={14} />
            </button>
            <button
              className="ftex-icon-btn"
              title="New Folder"
              onClick={() => {
                setNewItemMode('folder');
                setNewItemPath('figures');
              }}
            >
              <FolderPlus size={14} />
            </button>
            <button
              className="ftex-icon-btn"
              title="Upload Files / Images"
              onClick={() => uploadInputRef.current?.click()}
            >
              <Upload size={14} />
            </button>
            <button
              className="ftex-icon-btn"
              title="Export Project as ZIP"
              onClick={onExportZip}
            >
              <Download size={14} />
            </button>
            <button
              className="ftex-text-btn"
              title="Import .zip Project"
              onClick={() => zipInputRef.current?.click()}
            >
              ZIP
            </button>
            <input
              ref={uploadInputRef}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                void ingestFileList(e.target.files);
                e.target.value = '';
              }}
            />
            <input
              ref={zipInputRef}
              type="file"
              accept=".zip"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onImportZip(f);
                e.target.value = '';
              }}
            />
          </div>

          {newItemMode && (
            <form className="ftex-new-item-form" onSubmit={handleConfirmNew}>
              <input
                autoFocus
                className="ftex-input ftex-input-xs"
                placeholder={newItemMode === 'file' ? 'path/to/file.tex' : 'folder/name'}
                value={newItemPath}
                onChange={(e) => setNewItemPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setNewItemMode(null);
                }}
                data-testid="new-item-input"
              />
              <button className="ftex-btn ftex-btn-primary ftex-btn-xs" type="submit">
                Add
              </button>
            </form>
          )}

          <div className="ftex-tree-scroll" data-testid="file-tree">
            {renderNodes(tree)}
          </div>
        </>
      )}

      {tab === 'outline' && (
        <div className="ftex-outline-list">
          {outline.length === 0 ? (
            <div className="ftex-empty-sidebar">No sections detected yet.</div>
          ) : (
            outline.map((node, idx) => (
              <button
                key={`${node.file}-${node.line}-${idx}`}
                className="ftex-outline-item"
                style={{ paddingLeft: `${10 + Math.max(0, node.level - 2) * 14}px` }}
                onClick={() =>
                  onJumpToLocation({
                    file: node.file,
                    line: node.line,
                    column: 1,
                  })
                }
              >
                {node.number && <span className="ftex-outline-num">{node.number}</span>}
                <span className="ftex-truncate">{node.title}</span>
              </button>
            ))
          )}
        </div>
      )}

      {tab === 'search' && (
        <div className="ftex-search-pane">
          <div className="ftex-search-box">
            <Search size={13} />
            <input
              className="ftex-input ftex-input-xs"
              placeholder="Search across all project files…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              data-testid="project-search-input"
            />
          </div>
          <div className="ftex-search-results">
            {searchQuery.trim().length < 2 ? (
              <div className="ftex-empty-sidebar">Type 2+ characters to search.</div>
            ) : searchResults.length === 0 ? (
              <div className="ftex-empty-sidebar">No matches found.</div>
            ) : (
              searchResults.map((hit, idx) => (
                <button
                  key={`${hit.file}-${hit.line}-${idx}`}
                  className="ftex-search-hit"
                  onClick={() =>
                    onJumpToLocation({
                      file: hit.file,
                      line: hit.line,
                      column: hit.col,
                    })
                  }
                >
                  <div className="ftex-hit-meta">
                    <span>{hit.file}</span>
                    <span>:{hit.line}</span>
                  </div>
                  <div className="ftex-hit-preview">{hit.preview}</div>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </aside>
  );
};
