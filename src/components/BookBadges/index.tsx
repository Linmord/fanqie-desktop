import type { Book } from '@/types';

type BadgeBook = Pick<Book, 'audio' | 'comic' | 'comicCandidate' | 'comicLayout' | 'drama'>;

export function bookBadgeList(book: BadgeBook): string[] {
  const badges: string[] = [];
  if (book.drama) badges.push('剧');
  if (book.audio) badges.push('听');
  if (book.comic || book.comicCandidate) {
    badges.push('漫');
    if (book.comicLayout === 'all') badges.push('横', '竖');
    else if (book.comicLayout === 'vertical') badges.push('竖');
  }
  return badges;
}

export default function BookBadges({ book, className }: { book: BadgeBook; className?: string }) {
  const badges = bookBadgeList(book);
  if (!badges.length) return null;
  return (
    <div className={`book-badges${className ? ` ${className}` : ''}`}>
      {badges.map((label) => (
        <span
          key={label}
          className={`book-badge${label === '剧' ? ' drama' : label === '听' ? ' listen' : ' comic'}`}
        >
          {label}
        </span>
      ))}
    </div>
  );
}
