import { useNavigate } from 'react-router-dom';
import type { Book } from '@/types';

export default function BookCard({ book, extra }: { book: Book; extra?: string }) {
  const nav = useNavigate();
  const href = book.drama && book.seriesId ? `/drama/${book.seriesId}` : `/book/${book.id}`;
  const badges: string[] = [];
  if (book.drama) badges.push('剧');
  if (book.comic) badges.push('漫');

  return (
    <div className="book-card" onClick={() => nav(href)}>
      {(badges.length > 0 || !book.drama) && (
        <div className="book-badges">
          {badges.map((b) => (
            <span key={b} className={`book-badge${b === '剧' ? ' drama' : ''}`}>{b}</span>
          ))}
          {!book.drama && !book.comic && <span className="book-badge listen">听书请在正文页开启</span>}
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
