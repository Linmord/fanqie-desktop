import { useNavigate } from 'react-router-dom';
import type { Book } from '@/types';
import { useState } from 'react';
import BookBadges from '@/components/BookBadges';
import { imageSrc } from '@/utils/image';

export default function BookCard({ book, extra }: { book: Book; extra?: string }) {
  const nav = useNavigate();
  const [coverErr, setCoverErr] = useState(false);
  const href = book.drama && book.seriesId
    ? `/drama/${book.seriesId}`
    : `/book/${book.id}`;

  return (
    <div className="book-card" onClick={() => nav(href)}>
      <BookBadges book={book} />
      {coverErr || !book.cover ? (
        <div className="book-cover book-cover-fallback" aria-label={book.title}>
          <span>{book.title.slice(0, 12)}</span>
        </div>
      ) : (
        <img
          className="book-cover"
          src={imageSrc(book.cover)}
          alt={book.title}
          onError={() => setCoverErr(true)}
        />
      )}
      <div className="book-title" title={book.title}>{book.title}</div>
      <div className="book-author">{book.author}</div>
      {extra && <div className="book-extra">{extra}</div>}
    </div>
  );
}
