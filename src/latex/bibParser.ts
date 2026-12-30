export interface BibAuthor {
  raw: string;
  family: string;
  given: string;
  prefix: string; // "von"
  suffix: string; // "jr"
}

export interface BibEntry {
  key: string;
  type: string; // lowercased, e.g. 'article', 'inproceedings', 'book'
  fields: Record<string, string>;
  authors: BibAuthor[];
  editors: BibAuthor[];
  file: string;
  line: number;
}

const LATEX_ACCENTS: Array<[RegExp, string]> = [
  [/\\`\{?a\}?/g, 'à'], [/\\'\{?a\}?/g, 'á'], [/\\\^\{?a\}?/g, 'â'], [/\\~\{?a\}?/g, 'ã'], [/\\"\{?a\}?/g, 'ä'],
  [/\\`\{?e\}?/g, 'è'], [/\\'\{?e\}?/g, 'é'], [/\\\^\{?e\}?/g, 'ê'], [/\\"\{?e\}?/g, 'ë'],
  [/\\`\{?i\}?/g, 'ì'], [/\\'\{?i\}?/g, 'í'], [/\\\^\{?i\}?/g, 'î'], [/\\"\{?i\}?/g, 'ï'],
  [/\\`\{?o\}?/g, 'ò'], [/\\'\{?o\}?/g, 'ó'], [/\\\^\{?o\}?/g, 'ô'], [/\\~\{?o\}?/g, 'õ'], [/\\"\{?o\}?/g, 'ö'],
  [/\\`\{?u\}?/g, 'ù'], [/\\'\{?u\}?/g, 'ú'], [/\\\^\{?u\}?/g, 'û'], [/\\"\{?u\}?/g, 'ü'],
  [/\\~\{?n\}?/g, 'ñ'], [/\\c\{c\}/g, 'ç'], [/\\ss\b/g, 'ß'], [/\\o\b/g, 'ø'], [/\\aa\b/g, 'å'],
  [/--/g, '–'], [/---/g, '—'], [/~/g, ' '],
];

export function cleanBibValue(raw: string): string {
  let s = raw.replace(/\s+/g, ' ').trim();
  for (const [re, rep] of LATEX_ACCENTS) {
    s = s.replace(re, rep);
  }
  // Strip protective outer/inner braces while preserving text
  s = s.replace(/\{([^{}]*)\}/g, '$1').replace(/\{([^{}]*)\}/g, '$1');
  return s.trim();
}

export function parseAuthorList(raw?: string): BibAuthor[] {
  if (!raw) return [];
  // Split on top-level " and " (case-insensitive)
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0 && raw.slice(i, i + 5).toLowerCase() === ' and ') {
      parts.push(raw.slice(start, i).trim());
      i += 4;
      start = i + 1;
    }
  }
  const tail = raw.slice(start).trim();
  if (tail) parts.push(tail);

  return parts
    .filter(Boolean)
    .map((p) => {
      const cleaned = cleanBibValue(p);
      if (cleaned.includes(',')) {
        const segs = cleaned.split(',').map((x) => x.trim());
        if (segs.length === 2) {
          return { raw: cleaned, family: segs[0], given: segs[1], prefix: '', suffix: '' };
        }
        return {
          raw: cleaned,
          family: segs[0],
          suffix: segs[1],
          given: segs.slice(2).join(', '),
          prefix: '',
        };
      }
      const words = cleaned.split(/\s+/);
      if (words.length === 1) {
        return { raw: cleaned, family: words[0], given: '', prefix: '', suffix: '' };
      }
      const family = words[words.length - 1];
      const given = words.slice(0, -1).join(' ');
      return { raw: cleaned, family, given, prefix: '', suffix: '' };
    });
}

export function parseBibFile(content: string, file: string): BibEntry[] {
  const entries: BibEntry[] = [];
  const strings: Record<string, string> = {
    jan: 'January',
    feb: 'February',
    mar: 'March',
    apr: 'April',
    may: 'May',
    jun: 'June',
    jul: 'July',
    aug: 'August',
    sep: 'September',
    oct: 'October',
    nov: 'November',
    dec: 'December',
  };

  let i = 0;
  const n = content.length;
  let line = 1;

  const advance = (count = 1) => {
    for (let k = 0; k < count && i < n; k++) {
      if (content[i] === '\n') line++;
      i++;
    }
  };

  const skipWs = () => {
    while (i < n && /\s/.test(content[i])) advance();
  };

  const readBalanced = (openChar: string, closeChar: string): string => {
    advance(); // skip openChar
    let depth = 1;
    let out = '';
    while (i < n && depth > 0) {
      const ch = content[i];
      if (ch === '\\' && i + 1 < n) {
        out += ch + content[i + 1];
        advance(2);
        continue;
      }
      if (ch === openChar && openChar !== closeChar) depth++;
      else if (ch === closeChar) {
        depth--;
        if (depth === 0) {
          advance();
          break;
        }
      }
      out += ch;
      advance();
    }
    return out;
  };

  const readValue = (): string => {
    const pieces: string[] = [];
    while (i < n) {
      skipWs();
      const ch = content[i];
      if (ch === '{') {
        pieces.push(readBalanced('{', '}'));
      } else if (ch === '"') {
        advance();
        let depth = 0;
        let out = '';
        while (i < n) {
          const c = content[i];
          if (c === '\\' && i + 1 < n) {
            out += c + content[i + 1];
            advance(2);
            continue;
          }
          if (c === '{') depth++;
          else if (c === '}') depth = Math.max(0, depth - 1);
          else if (c === '"' && depth === 0) {
            advance();
            break;
          }
          out += c;
          advance();
        }
        pieces.push(out);
      } else {
        let token = '';
        while (i < n && !/[\s,})#]/.test(content[i])) {
          token += content[i];
          advance();
        }
        const key = token.toLowerCase();
        pieces.push(strings[key] ?? token);
      }
      skipWs();
      if (content[i] === '#') {
        advance();
        continue;
      }
      break;
    }
    return pieces.join('');
  };

  while (i < n) {
    const at = content.indexOf('@', i);
    if (at === -1) break;
    while (i < at) advance();
    const entryLine = line;
    advance(); // skip '@'
    skipWs();

    let type = '';
    while (i < n && /[a-zA-Z]/.test(content[i])) {
      type += content[i];
      advance();
    }
    type = type.toLowerCase();
    skipWs();
    if (content[i] !== '{' && content[i] !== '(') continue;
    const closeDelim = content[i] === '{' ? '}' : ')';
    advance();
    skipWs();

    if (type === 'comment' || type === 'preamble') {
      let depth = 1;
      while (i < n && depth > 0) {
        if (content[i] === '{') depth++;
        else if (content[i] === closeDelim) depth--;
        advance();
      }
      continue;
    }

    if (type === 'string') {
      let name = '';
      while (i < n && !/[\s=})}]/.test(content[i])) {
        name += content[i];
        advance();
      }
      skipWs();
      if (content[i] === '=') {
        advance();
        const val = readValue();
        strings[name.toLowerCase()] = val;
      }
      while (i < n && content[i] !== closeDelim) advance();
      if (i < n) advance();
      continue;
    }

    let key = '';
    while (i < n && content[i] !== ',' && content[i] !== closeDelim) {
      key += content[i];
      advance();
    }
    key = key.trim();
    if (content[i] === ',') advance();

    const fields: Record<string, string> = {};
    while (i < n) {
      skipWs();
      if (i >= n || content[i] === closeDelim) {
        if (i < n) advance();
        break;
      }
      let fieldName = '';
      while (i < n && !/[\s=},)]/.test(content[i])) {
        fieldName += content[i];
        advance();
      }
      fieldName = fieldName.toLowerCase().trim();
      skipWs();
      if (content[i] !== '=') {
        while (i < n && content[i] !== ',' && content[i] !== closeDelim) advance();
        if (content[i] === ',') advance();
        continue;
      }
      advance(); // '='
      const rawVal = readValue();
      if (fieldName) {
        fields[fieldName] = rawVal.trim();
      }
      skipWs();
      if (content[i] === ',') advance();
    }

    if (key) {
      // Normalize date -> year if year absent
      if (!fields.year && fields.date) {
        const m = fields.date.match(/\d{4}/);
        if (m) fields.year = m[0];
      }
      entries.push({
        key,
        type,
        fields,
        authors: parseAuthorList(fields.author),
        editors: parseAuthorList(fields.editor),
        file,
        line: entryLine,
      });
    }
  }

  return entries;
}

export function formatAuthorsShort(authors: BibAuthor[]): string {
  if (authors.length === 0) return 'Anonymous';
  if (authors.length === 1) return authors[0].family || authors[0].raw;
  if (authors.length === 2) {
    return `${authors[0].family || authors[0].raw} & ${authors[1].family || authors[1].raw}`;
  }
  return `${authors[0].family || authors[0].raw} et al.`;
}

export function formatAuthorsFull(authors: BibAuthor[]): string {
  if (authors.length === 0) return '';
  const names = authors.map((a) =>
    a.given ? `${a.given} ${a.family}`.trim() : a.family || a.raw,
  );
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

export function formatBibReference(entry: BibEntry): string {
  const parts: string[] = [];
  const people = entry.authors.length > 0 ? entry.authors : entry.editors;
  if (people.length > 0) {
    parts.push(formatAuthorsFull(people) + '.');
  }
  if (entry.fields.title) {
    parts.push(`"${cleanBibValue(entry.fields.title)}."`);
  }
  const venue =
    entry.fields.journaltitle ||
    entry.fields.journal ||
    entry.fields.booktitle ||
    entry.fields.publisher ||
    entry.fields.institution;
  if (venue) {
    let v = cleanBibValue(venue);
    if (entry.fields.volume) {
      v += `, vol. ${cleanBibValue(entry.fields.volume)}`;
      if (entry.fields.number) v += `(${cleanBibValue(entry.fields.number)})`;
    }
    if (entry.fields.pages) {
      v += `, pp. ${cleanBibValue(entry.fields.pages)}`;
    }
    parts.push(v + '.');
  }
  if (entry.fields.year) {
    parts.push(`(${cleanBibValue(entry.fields.year)})`);
  }
  return parts.join(' ');
}
