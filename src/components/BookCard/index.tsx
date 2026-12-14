import { useNavigate } from 'react-router-dom';
import type { Book } from '@/types';

export default function BookCard({ book, extra }: { book: Book; extra?: string }) {
  const nav = useNavigate();
  const href = book.drama && book.seriesId
    ? `/drama/${book.seriesId}`
    : `/book/${book.id}`;
  const badges: string[] = [];
  if (book.drama) badges.push('剧');
  if (book.audio) badges.push('听');
  if (book.comic) {
    if (book.comicLayout === 'vertical') badges.push('竖');
    else if (book.comicLayout === 'all') badges.push('横', '竖');
    else badges.push('漫');
  }

  const badgeClass = (label: string) =>
    label === '剧' ? ' drama' : label === '听' ? ' listen' : ' comic';

  return (
    <div className="book-card" onClick={() => nav(href)}>
      {badges.length > 0 && (
        <div className="book-badges">
          {badges.map((b) => (
            <span key={b} className={`book-badge${badgeClass(b)}`}>{b}</span>
          ))}
        </div>
      )}
      <img
        className="book-cover"
        src={book.cover || undefined}
        alt={book.title}
        onError={(e) => {
          (e.target as HTMLImageElement).style.display = 'none';
        }}
      />
      <div className="book-title" title={book.title}>{book.title}</div>
      <div className="book-author">{book.author}</div>
      {extra && <div className="book-extra">{extra}</div>}
    </div>
  );
}
