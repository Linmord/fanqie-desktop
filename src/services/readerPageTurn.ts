type ReaderPageTurnHandler = (dir: 1 | -1) => boolean;

interface ActiveReaderPageTurn {
  bookId: string;
  turn: ReaderPageTurnHandler;
}

let active: ActiveReaderPageTurn | null = null;

export function registerReaderPageTurn(bookId: string, turn: ReaderPageTurnHandler): () => void {
  const entry = { bookId, turn };
  active = entry;
  return () => {
    if (active === entry) active = null;
  };
}

export function canTurnReaderPage(bookId: string): boolean {
  return !!active && active.bookId === bookId;
}

export function turnReaderPage(bookId: string, dir: 1 | -1): boolean {
  if (!active || active.bookId !== bookId) return false;
  return active.turn(dir);
}
