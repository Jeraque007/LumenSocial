// Turns a month folder of prepared posts into one post per day, edition and platform.
//
// Every post is written for a particular day ("Happy New Year", "first Monday back"), so the date
// comes from the caption heading and is checked against the folder name. Nothing is shuffled.
//
// Layouts in use since 29 December 2026:
//   S.A.E     <day>/everyday/captions.txt + 1.jpg.. + clip.mp4
//             <day>/website/site-captions.txt + site-1.jpg.. + site-clip.mp4
//   Humenera  <day>/caption.txt + 1.jpg.. + clip.mp4, one caption for every platform
//   Tessera   <day>/post-text.txt + post-1.jpg.. + clip.mp4, one post a day with all its pictures
// Folders whose name starts with "_" hold sources and old versions, and are never read.
//
// Older layouts, still understood:
//   <day>/captions.md + <day>/<platform>/*.jpg|mp4               (Humenera, Tessera Lumen)
//   <day>/captions.md + <day>/images/1.jpg.. + <day>/clip.mp4    (S.A.E main set)
//   <day>/images/site-captions.md + site-1.jpg.. + site-clip.mp4 (S.A.E website set)
//   captions.md beside the day folders, with one "## Friday 1 January: ..." block per day
//
// A Notepad file (captions.txt, post-text.txt or posts.txt) always wins: it is what
// the owner reads and edits, so that day's .md files are then only used to spot missing platforms.

export type ImportPlatform = 'linkedin' | 'facebook' | 'instagram' | 'youtube';
export type Edition = 'main' | 'site';

export interface FolderPost {
  sourceId: string;
  brand: string;
  date: string; // YYYY-MM-DD
  edition: Edition;
  title: string;
  scheduledAt: string;
  platform: ImportPlatform;
  content: string;
  images: string[]; // file paths, in posting order
  video: string | null;
}

export interface FolderResult {
  brand: string | null;
  posts: FolderPost[];
  warnings: string[];
}

// Hours are UTC; South Africa is UTC+2. Where each brand posts is decided in the connectors:
//   S.A.E Method   its own Facebook, Instagram, YouTube and LinkedIn page
//   Humenera.com   its own Facebook, Instagram, YouTube and LinkedIn page
//   Tessera Lumen  its own Facebook, Instagram and YouTube. No LinkedIn: those sections are skipped
const ALL_PLATFORMS: ImportPlatform[] = ['facebook', 'instagram', 'linkedin', 'youtube'];
const BRANDS = [
  { key: 'humenera', name: 'Humenera.com', tag: /#humenera\b/gi, platforms: ALL_PLATFORMS, hours: { main: 16, site: 16 } },
  { key: 'tessera', name: 'Tessera Lumen', tag: /#tesseralumen\b/gi, platforms: ALL_PLATFORMS.filter(p => p !== 'linkedin'), hours: { main: 13, site: 13 } },
  { key: 'sae', name: 'S.A.E Method', tag: /#saemethod\b/gi, platforms: ALL_PLATFORMS, hours: { main: 8, site: 12 } },
];

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
  'september', 'october', 'november', 'december'];
const DAY_HEADING = /^(?:mon|tues|wednes|thurs|fri|satur|sun)day\s+(\d{1,2})\s+([a-z]+)(?:\s+(\d{4}))?\s*:?\s*(.*)$/i;
const LIMITS: Record<ImportPlatform, number> = { linkedin: 3000, facebook: 63206, instagram: 2200, youtube: 5000 };

// Notes to the person uploading by hand. They must never reach a published caption.
const INSTRUCTION = /^(?:upload\s+`|\*\*(?:post|photo post|video|reel|reel or story|document title):\*\*|the clips? ha(?:s|ve) no sound\b|-{3,}\s*$)/i;

const NOTEPAD_FILE = /^(?:(?:site-)?captions?|post-?text|posts?)\.txt$/i;
const NOTEPAD_NOTE = /^(?:\[(?:files?|upload|note)\b.*|note \(do not post\).*)$/i;
const NOTEPAD_RULE = /^(?:={3,}|-{3,})$/;
const PLATFORM_NAME = '(?:facebook|instagram|linkedin|tiktok|youtube(?: shorts?)?)';
const NOTEPAD_HEADING = new RegExp(`^(?:-{3,}\\s*)?(${PLATFORM_NAME}(?:\\s*(?:,|&|\\+|/|and)\\s*${PLATFORM_NAME})*(?:\\s*\\([^)]*\\))?)\\s*:?(?:\\s*-{3,})?$`, 'i');
const OTHER_HEADING = /^-{3,}\s*([^-\s].*?)\s*-{3,}$/; // "--- PHOTO SOURCES (PIXABAY) ---"
const ONE_CAPTION = /^one caption for every platform\b/im;
const PICTURE_POST = /^(?:post-(\d+)\.jpe?g|clip\.mp4)\s*\|/i;
const SET_FOLDER = /^(?:everyday|website)$/i;

interface DayCaptions { dir: string; date: string; title: string; edition: Edition; sections: Section[] }
interface Section { heading: string; lines: string[] }

const dirOf = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/')));
const baseOf = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const byNumber = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

function splitSections(lines: string[], level: number): Section[] {
  const mark = '#'.repeat(level) + ' ';
  const out: Section[] = [];
  for (const line of lines) {
    if (line.startsWith(mark)) out.push({ heading: line.slice(mark.length).trim(), lines: [] });
    else if (out.length) out[out.length - 1].lines.push(line);
  }
  return out;
}

function toDate(heading: string, fallbackYear?: string): { date: string; title: string } | null {
  const m = heading.match(DAY_HEADING);
  if (!m) return null;
  const month = MONTHS.indexOf(m[2].toLowerCase());
  const year = m[3] || fallbackYear;
  if (month < 0 || !year) return null;
  const date = `${year}-${String(month + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const parsed = new Date(date + 'T00:00:00Z');
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null;
  return { date, title: m[4].trim() };
}

function folderMatchesDate(folder: string, date: string): boolean {
  if (/^\d{4}-\d{2}-\d{2}$/.test(folder)) return folder === date;
  const day = folder.match(/^(\d{1,2})-/);
  return !!day && Number(day[1]) === Number(date.slice(8));
}

function platformsFor(heading: string): ImportPlatform[] {
  const h = heading.toLowerCase();
  return ALL_PLATFORMS.filter(p => h.includes(p));
}

function captionText(lines: string[]): string {
  return lines.filter(l => !INSTRUCTION.test(l.trim())).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function youtubeText(lines: string[]): { title: string; description: string } {
  let title = '';
  const rest: string[] = [];
  for (const line of lines) {
    const t = line.match(/^(?:\*\*)?title:(?:\*\*)?\s*(.+)$/i);
    if (t && !title) title = t[1].trim();
    else rest.push(line.replace(/^\*\*description:\*\*\s*/i, ''));
  }
  return { title, description: captionText(rest) };
}

// Date and upload notes, a ==== line, the caption, a ==== line, then the YouTube title.
function readOneCaption(text: string): Omit<DayCaptions, 'dir'>[] {
  const parts = text.split(/^={3,}[ \t]*$/m);
  const when = toDate(parts[0].trim().split('\n')[0].trim());
  if (!when || parts.length !== 3) return [];
  const caption = parts[1].split('\n');
  const [label, title = ''] = parts[2].split('\n').map(l => l.trim()).filter(Boolean);
  const count = parts[0].match(/images 1 to (\d+)/i)?.[1];
  const sections: Section[] = [{ heading: 'Facebook, Instagram, LinkedIn and TikTok' + (count ? ` (${count} images)` : ''), lines: caption }];
  if (/^youtube/i.test(label || '')) sections.push({ heading: 'YouTube', lines: [...(title ? ['Title: ' + title] : []), ...caption] });
  return [{ ...when, title: when.title || title.replace(/\s*#shorts\s*$/i, ''), edition: 'main', sections }];
}

// "post-1.jpg | NAME" or "clip.mp4 | CLIP" between ==== lines, each followed by its own caption.
// The pictures go out together as one post, because Vercel's Hobby plan only publishes once a day.
// One post carries one caption, so the first picture's is used.
function readPicturePosts(text: string): Omit<DayCaptions, 'dir'>[] {
  const lines = text.split('\n');
  const when = toDate(lines.map(l => l.trim()).find(Boolean) || '');
  if (!when) return [];
  const pictures: string[][] = [];
  const clip: string[] = [];
  let current: string[] | null = null;
  let wantTitle = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (NOTEPAD_RULE.test(line)) continue;
    const start = line.match(PICTURE_POST);
    if (start) {
      current = start[1] ? [] : clip;
      if (start[1]) pictures.push(current);
      wantTitle = false;
    } else if (/^youtube shorts? title:/i.test(line)) {
      const title = line.slice(line.indexOf(':') + 1).trim();
      if (title) clip.push('Title: ' + title);
      wantTitle = !title;
    } else if (wantTitle) {
      if (line) { clip.push('Title: ' + line); wantTitle = false; }
    } else current?.push(raw);
  }
  const sections: Section[] = [];
  if (pictures.length) sections.push({ heading: `Facebook and Instagram (${pictures.length} images)`, lines: pictures[0] });
  if (clip.length) sections.push({ heading: 'YouTube', lines: clip });
  return [{ ...when, edition: 'main', sections }];
}

// Reads a Notepad file into the same shape as captions.md. A posts.txt can hold two versions of the
// day, each starting with "POST 1: ..." / "POST 2: WEBSITE VERSION" and its own date line.
function readNotepad(text: string): Omit<DayCaptions, 'dir'>[] {
  if (ONE_CAPTION.test(text)) return readOneCaption(text);
  if (text.split('\n').some(l => PICTURE_POST.test(l.trim()))) return readPicturePosts(text);
  const days: Omit<DayCaptions, 'dir'>[] = [];
  let edition: Edition = 'main';
  let day: Omit<DayCaptions, 'dir'> | null = null;
  let section: Section | null = null;
  let skipNext = false; // the line after a bare "DOCUMENT TITLE:" is its value
  let wantTitle = false; // the line after a bare "TITLE:" is the YouTube title

  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (NOTEPAD_RULE.test(line) || NOTEPAD_NOTE.test(line)) continue;
    if (/^POST \d+\s*:/.test(line)) {
      edition = /website/i.test(line) ? 'site' : 'main';
      day = section = null;
      continue;
    }
    if (!day) {
      const when = toDate(line);
      if (when) days.push(day = { ...when, edition, sections: [] });
      continue;
    }
    const heading = line.match(NOTEPAD_HEADING);
    if (heading) {
      day.sections.push(section = { heading: heading[1], lines: [] });
      skipNext = wantTitle = false;
      continue;
    }
    const other = line.match(OTHER_HEADING);
    if (other) {
      day.sections.push(section = { heading: other[1], lines: [] }); // belongs to no platform
      skipNext = wantTitle = false;
      continue;
    }
    if (!section) continue;
    if (skipNext || wantTitle) {
      if (!line) continue;
      if (wantTitle) section.lines.push('Title: ' + line);
      skipNext = wantTitle = false;
      continue;
    }
    const documentTitle = line.match(/^document title:\s*(.*)$/i);
    if (documentTitle) { skipNext = !documentTitle[1]; continue; }
    if (/^youtube/i.test(section.heading)) {
      if (/^title:$/i.test(line)) { wantTitle = true; continue; }
      section.lines.push(raw.replace(/^\s*description:\s*/i, ''));
      continue;
    }
    section.lines.push(raw);
  }
  return days;
}

function findMedia(paths: string[], day: DayCaptions, platform: ImportPlatform) {
  const inDir = (dir: string, pattern: RegExp) =>
    paths.filter(p => dirOf(p) === dir && pattern.test(baseOf(p))).sort(byNumber);

  if (platform === 'youtube') {
    const videos = day.edition === 'site'
      ? inDir(day.dir, /^site-clip\.mp4$/i)
      : [
          ...inDir(day.dir + '/youtube-shorts', /\.mp4$/i),
          ...inDir(day.dir + '/youtube', /\.mp4$/i),
          ...inDir(day.dir, /^clip\.mp4$/i),
        ];
    return { images: [] as string[], video: videos[0] || null };
  }
  if (day.edition === 'site') return { images: inDir(day.dir, /^site-\d+\.jpe?g$/i), video: null };

  // LinkedIn sets that were prepared as a PDF use the same slides as pictures instead.
  const folders = platform === 'linkedin' ? ['linkedin', 'facebook', 'instagram'] : [platform];
  for (const folder of folders) {
    const images = inDir(`${day.dir}/${folder}`, /\.jpe?g$/i);
    if (images.length) return { images, video: null };
  }
  const numbered = inDir(day.dir + '/images', /^\d+\.jpe?g$/i);
  return { images: numbered.length ? numbered : inDir(day.dir, /^(?:post-)?\d+\.jpe?g$/i), video: null };
}

export async function readPostFolder(
  allPaths: string[],
  readText: (path: string) => Promise<string>
): Promise<FolderResult> {
  const paths = allPaths.map(p => p.replace(/\\/g, '/'))
    .filter(p => !p.split('/').slice(1, -1).some(folder => folder.startsWith('_')));
  const warnings: string[] = [];
  const days: DayCaptions[] = [];
  const captionFiles = paths.filter(p => /^(?:site-)?captions\.md$/i.test(baseOf(p))).sort(byNumber);
  const notepadFiles = paths.filter(p => NOTEPAD_FILE.test(baseOf(p))).sort(byNumber);
  const notepadDirs = new Set(notepadFiles.map(dirOf));
  const replaced: DayCaptions[] = []; // .md days whose wording comes from Notepad instead
  const dayFolderOf = (d: DayCaptions) => d.edition === 'site' ? dirOf(d.dir) : d.dir;
  const addMarkdownDay = (d: DayCaptions) => { (notepadDirs.has(dayFolderOf(d)) ? replaced : days).push(d); };
  let allText = '';
  const load = async (file: string) => {
    const text = (await readText(file)).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    allText += text + '\n';
    return text;
  };

  for (const dir of notepadDirs) {
    const set = SET_FOLDER.test(baseOf(dir)) ? baseOf(dir).toLowerCase() : null; // S.A.E's two sets per day
    const folder = baseOf(set ? dirOf(dir) : dir);
    const files = notepadFiles.filter(p => dirOf(p) === dir);
    if (files.length > 1) {
      warnings.push(`${folder}: there is more than one Notepad file (${files.map(baseOf).join(', ')}), so it was left out. Keep only one.`);
      continue;
    }
    const name = `${folder}/${set ? set + '/' : ''}${baseOf(files[0])}`;
    const text = await load(files[0]);
    if (/[\uFFFD\0]/.test(text)) {
      warnings.push(`${name}: some characters could not be read, so it was left out. In Notepad use Save As and choose Encoding: UTF-8.`);
      continue;
    }
    const read = readNotepad(text);
    if (!read.some(d => d.sections.length)) {
      warnings.push(`${name}: no date line (like "Monday 4 January 2027: Title") with platform headings below it was found, so it was left out.`);
      continue;
    }
    for (const d of read) {
      if (!folderMatchesDate(folder, d.date)) {
        warnings.push(`${name}: the folder name and the date in the file (${d.date}) disagree, so it was left out.`);
        continue;
      }
      for (const s of d.sections) {
        if (!platformsFor(s.heading).length && !/tiktok|source/i.test(s.heading)) {
          warnings.push(`${name}: the heading "${s.heading}" is not a platform, so the text below it was not used.`);
        }
      }
      if (set) days.push({ ...d, dir, edition: set === 'website' ? 'site' : 'main' });
      else days.push({ ...d, dir: d.edition === 'site' ? dir + '/images' : dir });
    }
  }

  for (const file of captionFiles) {
    const text = await load(file);
    const lines = text.split('\n');
    const h1 = (lines.find(l => l.startsWith('# ')) || '').slice(2).trim();
    const dir = dirOf(file);
    const single = toDate(h1);

    if (single) {
      const edition: Edition = /^site-/i.test(baseOf(file)) ? 'site' : 'main';
      const dayFolder = baseOf(edition === 'site' ? dirOf(dir) : dir);
      if (!folderMatchesDate(dayFolder, single.date)) {
        warnings.push(`${dayFolder}: the folder name and the caption date (${single.date}) disagree, so it was left out.`);
        continue;
      }
      addMarkdownDay({ dir, ...single, edition, sections: splitSections(lines, 2) });
      continue;
    }

    const year = h1.match(/\b(20\d{2})\b/)?.[1];
    for (const block of splitSections(lines, 2)) {
      const when = toDate(block.heading, year);
      if (!when) continue;
      const folders = [...new Set(paths
        .filter(p => p.startsWith(dir + '/'))
        .map(p => p.slice(dir.length + 1).split('/'))
        .filter(parts => parts.length > 1)
        .map(parts => parts[0]))]
        .filter(f => folderMatchesDate(f, when.date) && !paths.includes(`${dir}/${f}/captions.md`));
      if (folders.length !== 1) {
        warnings.push(`${when.date} "${when.title}": ${folders.length ? 'more than one folder matches' : 'captions exist but there is no picture folder'}, so it was left out.`);
        continue;
      }
      addMarkdownDay({ dir: `${dir}/${folders[0]}`, ...when, edition: 'main', sections: splitSections(block.lines, 3) });
    }
  }

  const found = BRANDS
    .map(b => ({ b, count: (allText.match(b.tag) || []).length }))
    .filter(x => x.count > 0);
  if (found.length !== 1) {
    warnings.unshift(!captionFiles.length && !notepadFiles.length
      ? 'No Notepad files or captions.md files were found. Pick the month folder that holds the day folders.'
      : found.length
        ? 'This folder mixes more than one brand. Pick one brand\'s month folder at a time.'
        : 'Could not tell which brand this is: no #Humenera, #TesseraLumen or #SAEMethod hashtag was found.');
    return { brand: null, posts: [], warnings };
  }
  const brand = found[0].b;

  // A mistyped heading would silently join one platform's text to the one above it.
  for (const old of replaced) {
    const now = days.filter(d => dayFolderOf(d) === dayFolderOf(old));
    if (!now.length) continue; // already explained above
    const has = new Set(now.filter(d => d.edition === old.edition).flatMap(d => d.sections.flatMap(x => platformsFor(x.heading))));
    const missing = [...new Set(old.sections.flatMap(x => platformsFor(x.heading)))].filter(p => brand.platforms.includes(p) && !has.has(p));
    if (missing.length) warnings.push(`${old.date}${old.edition === 'site' ? ' (website set)' : ''}: the Notepad file has no heading for ${missing.join(', ')}, so nothing was imported there. Check that the heading was not changed by accident.`);
  }

  if (brand.key === 'humenera' && days.some(d => d.sections.some(x => /tiktok/i.test(x.heading)))) {
    warnings.push('TikTok: HumeneraSocial cannot post there yet, so upload the TikTok posts by hand.');
  }

  const posts: FolderPost[] = [];
  const used = new Set<string>();
  for (const day of days) {
    const label = `${day.date}${day.edition === 'site' ? ' (website set)' : ''}`;
    const sourceId = `folder:${brand.key}:${day.date}:${day.edition}`;
    for (const section of day.sections) {
      for (const platform of platformsFor(section.heading)) {
        if (!brand.platforms.includes(platform)) continue;
        const { images, video } = findMedia(paths, day, platform);
        const where = `${label} ${platform}`;
        if (used.has(sourceId + platform)) { warnings.push(`${where}: written twice, only the first was used.`); continue; }
        if (platform === 'youtube' ? !video : !images.length) { warnings.push(`${where}: no ${platform === 'youtube' ? 'video' : 'pictures'} found, so it was left out.`); continue; }

        const promised = section.heading.match(/\((\d+) images?\)/i);
        if (promised && Number(promised[1]) !== images.length) {
          warnings.push(`${where}: the captions say ${promised[1]} pictures but the folder has ${images.length}.`);
        }

        let content: string;
        if (platform === 'youtube') {
          const yt = youtubeText(section.lines);
          if (!yt.title) { warnings.push(`${where}: no title found, so it was left out.`); continue; }
          if (yt.title.length > 100) warnings.push(`${where}: the title is over 100 characters and will be cut.`);
          content = JSON.stringify({ title: yt.title.slice(0, 100), description: yt.description });
        } else {
          content = captionText(section.lines);
        }
        if (!content) { warnings.push(`${where}: the caption is empty, so it was left out.`); continue; }
        if (content.length > LIMITS[platform]) warnings.push(`${where}: the caption is longer than the platform allows.`);

        used.add(sourceId + platform);
        posts.push({
          sourceId, brand: brand.name, date: day.date, edition: day.edition, title: day.title, platform, content, images, video,
          scheduledAt: `${day.date}T${String(brand.hours[day.edition]).padStart(2, '0')}:00:00.000Z`,
        });
      }
    }
  }
  posts.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  return { brand: brand.name, posts, warnings };
}
