import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import {
  base64ToUint8Array,
  guessMimeType,
  isBinaryPath,
  normalizePath,
  uint8ArrayToBase64,
  type Project,
  type ProjectFile,
} from '../types/project';

export function exportProjectToZip(project: Project): Blob {
  const entries: Record<string, Uint8Array> = {};
  for (const [rawPath, file] of Object.entries(project.files)) {
    const path = normalizePath(rawPath);
    if (!path) continue;
    entries[path] =
      file.kind === 'binary'
        ? base64ToUint8Array(file.content)
        : strToU8(file.content);
  }
  const zipped = zipSync(entries, { level: 6 });
  const copy = new Uint8Array(zipped.byteLength);
  copy.set(zipped);
  return new Blob([copy], { type: 'application/zip' });
}

export async function importProjectFromZip(
  file: File,
): Promise<Omit<Project, 'id' | 'createdAt' | 'updatedAt'>> {
  const buf = new Uint8Array(await file.arrayBuffer());
  const extracted = unzipSync(buf);
  const rawEntries = Object.entries(extracted).filter(
    ([path]) => !path.endsWith('/') && !path.startsWith('__MACOSX/'),
  );

  // Strip a shared single top-level directory if present
  const splitPaths = rawEntries.map(([p]) => normalizePath(p).split('/'));
  const firstSeg = splitPaths[0]?.[0];
  const allShareRoot =
    Boolean(firstSeg) &&
    splitPaths.length > 1 &&
    splitPaths.every((parts) => parts.length > 1 && parts[0] === firstSeg);

  const files: Record<string, ProjectFile> = {};
  const now = Date.now();
  let mainFile = 'main.tex';

  for (const [rawPath, bytes] of rawEntries) {
    let norm = normalizePath(rawPath);
    if (allShareRoot && norm.startsWith(firstSeg + '/')) {
      norm = norm.slice(firstSeg.length + 1);
    }
    if (!norm) continue;
    const binary = isBinaryPath(norm);
    files[norm] = {
      path: norm,
      kind: binary ? 'binary' : 'text',
      content: binary ? uint8ArrayToBase64(bytes) : strFromU8(bytes),
      mimeType: guessMimeType(norm),
      updatedAt: now,
    };
  }

  // Pick main.tex or first file containing \documentclass
  if (!files['main.tex']) {
    const texFiles = Object.values(files).filter(
      (f) => f.kind === 'text' && f.path.endsWith('.tex'),
    );
    const docClassFile = texFiles.find((f) => /\\documentclass/.test(f.content));
    mainFile = docClassFile?.path ?? texFiles[0]?.path ?? Object.keys(files)[0] ?? 'main.tex';
  }

  return {
    name: file.name.replace(/\.zip$/i, '') || 'Imported Project',
    mainFile,
    engine: 'pdflatex',
    files,
    folders: [],
  };
}
