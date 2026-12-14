/**
 * What to type into a book site's search box for one audiobook (12-13, the owner: Goodreads and
 * The StoryGraph found nothing because "the book and author thing like unabridged etc need to
 * go"). Audiobookshelf names often carry edition and series text ("(Unabridged)",
 * "[Dramatized Adaptation]", "Book 2", ": A Novel") that book sites don't index, and an audiobook's
 * ISBN is usually not the one they list. So search the plain title and the first author.
 */
export function bookSearchQuery(b: { name?: string; title: string; author?: string }): string {
  const title = cleanTitle(b.name ?? b.title.split(" · ")[0] ?? b.title);
  const author = firstAuthor(b.author);
  return [title, author].filter(Boolean).join(" ");
}

export function cleanTitle(raw: string): string {
  let t = raw
    // Anything in brackets: (Unabridged), [Dramatized Adaptation], (Book 3), {Retail}.
    .replace(/\s*[([{][^)\]}]*[)\]}]/g, " ")
    // Series position at the end: ", Book 2", " - Book Two", " #3", " Vol. 4", ": Part 1".
    .replace(
      /\s*[,:\-–—]?\s*(?:\b(?:book|bk\.?|volume|vol\.?|part)|#)\s*(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b.*$/i,
      "",
    )
    // Edition words at the end, even without brackets.
    .replace(/\s*[,:\-–—]?\s*\b(?:unabridged|abridged|dramati[sz]ed(?: adaptation)?)\b\s*$/i, "")
    // Generic subtitles that book sites leave off: ": A Novel", ": A Thriller", ": A Memoir".
    .replace(/\s*:\s*an?\s+(?:novel|thriller|memoir|mystery|romance|novella)\b.*$/i, "");
  t = t
    .replace(/\s{2,}/g, " ")
    .replace(/[\s,:\-–—]+$/, "")
    .trim();
  return t || raw.trim();
}

function firstAuthor(raw?: string): string {
  if (!raw) return "";
  return raw.split(/\s*(?:,|;|&|\band\b)\s*/i)[0]?.trim() ?? "";
}
