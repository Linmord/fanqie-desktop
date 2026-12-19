let activeScope = 'guest';

export function currentAccountScope(): string {
  return activeScope;
}

export function setCurrentAccountScope(accountId: string): void {
  const next = String(accountId || '').trim();
  activeScope = next || 'guest';
}
