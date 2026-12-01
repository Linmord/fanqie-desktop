import { useNavigate } from 'react-router-dom';
import type { Book } from '@/types';

export default function BookCard({ book, extra }: { book: Book; extra?: string }) {
  const nav = useNavigate();

  return (
    <div className="book-card" onClick={() => nav(`/book/${book.id}`)}>
      {book.comic && <span className="comic-badge">漫</span>}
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
