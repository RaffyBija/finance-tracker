import { describe, it, expect } from 'vitest';
import { withArticle } from '../../utils/date';

describe('withArticle', () => {
  it('elide davanti a 1, 8 e 11', () => {
    expect(withArticle('il', '2026-12-01')).toBe("l'1 dic");
    expect(withArticle('al', '2026-12-08')).toBe("all'8 dic");
    expect(withArticle('dal', '2026-12-11')).toBe("dall'11 dic");
  });

  it('non elide gli altri giorni (compresi 18 e 21)', () => {
    expect(withArticle('il', '2026-12-18')).toBe('il 18 dic');
    expect(withArticle('al', '2026-12-21')).toBe('al 21 dic');
    expect(withArticle('dal', '2026-12-10')).toBe('dal 10 dic');
  });
});
