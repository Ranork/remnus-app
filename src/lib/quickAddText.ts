// Quick add's text rules (Mobile PWA phase 2), shared by the page and the server action:
// one text box, the first line becomes the row's title and the rest its body.

/** Longest text a capture may carry (a pasted article is fine; a book is not). */
export const QUICK_ADD_MAX_CHARS = 20_000;

const TITLE_MAX_CHARS = 200;

const URL_RE = /https?:\/\/[^\s<>"']+/i;

/** Trailing punctuation a sentence puts after a link ("…: https://x.y/z.") is not part of it. */
function trimUrl(url: string): string {
  return url.replace(/[.,;:!?)\]}'"»”’]+$/u, '');
}

export function splitCapture(text: string): { title: string; body: string } {
  const lines = text.replace(/\r\n?/g, '\n').slice(0, QUICK_ADD_MAX_CHARS).split('\n');
  const first = lines.findIndex((l) => l.trim() !== '');
  if (first === -1) return { title: '', body: '' };
  let title = lines[first].trim();
  const rest = lines.slice(first + 1);
  // A title too long to be one (a pasted paragraph): cut it at a word and keep the whole
  // line in the body, so nothing typed is lost.
  if (title.length > TITLE_MAX_CHARS) {
    const cut = title.slice(0, TITLE_MAX_CHARS);
    const atWord = cut.lastIndexOf(' ');
    rest.unshift(lines[first].trim());
    title = `${(atWord > TITLE_MAX_CHARS / 2 ? cut.slice(0, atWord) : cut).trimEnd()}…`;
  }
  const body = rest.join('\n').replace(/^\s*\n/, '').trimEnd();
  return { title, body };
}

/**
 * What an Android share (`share_target`: title, text, url) puts in the box. Apps share
 * differently: YouTube sends the video's title and a link, Instagram only the link,
 * TikTok a caption with the link inside it. So: the words become the first line (the
 * title), the link goes on its own line below them. Only a link and no words leaves the
 * first line empty for the idea — saved as is, the link becomes the title.
 */
export function composeShared(shared: { title?: string | null; text?: string | null; url?: string | null }): string {
  const sharedTitle = (shared.title ?? '').trim();
  let text = (shared.text ?? '').replace(/\r\n?/g, '\n').trim();
  let url = (shared.url ?? '').trim();
  if (!/^https?:\/\//i.test(url)) url = '';

  if (!url) {
    const found = text.match(URL_RE);
    if (found) url = trimUrl(found[0]);
  }
  if (url) {
    text = text
      .split(url)
      .join(' ')
      // What the link leaves behind: empty brackets, and a full stop now after a space.
      .replace(/\(\s*\)|\[\s*\]/g, ' ')
      .replace(/[ \t]+([.,;:!?])(?=\s|$)/g, '$1')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  const textLines = text ? text.split('\n') : [];
  const titleIsWords = sharedTitle !== '' && !/^https?:\/\//i.test(sharedTitle) && sharedTitle !== url;
  const headline = titleIsWords ? sharedTitle : (textLines.shift()?.trim() ?? '');
  // The same words sent twice (as the title and again as the text) are kept once.
  const bodyLines = textLines.filter((line, i) => !(i === 0 && line.trim() === headline));

  const out = [headline, ...bodyLines];
  if (url) out.push(url);
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}
