import { CircularStorage, IndexedStorage } from '../../src/index';

describe('CircularStorage', () => {
  afterEach(() => vi.useRealTimers());

  it('keeps the newest maxSize entries in insertion order and reports evictions', () => {
    const evicted: number[] = [];
    const storage = new CircularStorage<number>({
      maxSize: 3,
      onEvict: (entry) => evicted.push(entry.data as number),
    });
    const ids = [1, 2, 3, 4, 5].map((n) => storage.push(n));
    expect(storage.getAll()).toEqual([3, 4, 5]);
    expect(evicted).toEqual([1, 2]);
    expect(storage.getSize()).toBe(3);
    expect(storage.isFull()).toBe(true);
    expect(storage.get(ids[0]!)).toBeUndefined();
    expect(storage.get(ids[4]!)).toBe(5);
    expect(storage.find((n) => n > 3)).toBe(4);
    expect(storage.find((n) => n > 9)).toBeUndefined();
    expect(storage.filter((n) => n % 2 === 1)).toEqual([3, 5]);
    storage.clear();
    expect(storage.getAll()).toEqual([]);
    expect(storage.isFull()).toBe(false);
    storage.push(6);
    expect(storage.getAll()).toEqual([6]);
  });

  it('hides and removes entries older than ttl', () => {
    vi.useFakeTimers();
    const storage = new CircularStorage<string>({ maxSize: 5, ttl: 1000 });
    expect(storage.removeExpired()).toBe(0);
    const old = storage.push('old');
    vi.advanceTimersByTime(600);
    storage.push('new');
    vi.advanceTimersByTime(600);
    expect(storage.get(old)).toBeUndefined();
    expect(storage.getAll()).toEqual(['new']);
    expect(storage.removeExpired()).toBe(1);
    expect(storage.getSize()).toBe(1);
    storage.push('newer');
    expect(storage.getAll()).toEqual(['new', 'newer']);
  });

  it('maxSize 0 stores nothing; fractions are floored; invalid sizes are rejected', () => {
    const onEvict = vi.fn();
    const none = new CircularStorage<number>({ maxSize: 0, onEvict });
    expect(typeof none.push(1)).toBe('string');
    none.push(2);
    expect(none.getAll()).toEqual([]);
    expect(none.getSize()).toBe(0);
    expect(onEvict).not.toHaveBeenCalled();
    expect(Object.keys((none as unknown as { buffer: object }).buffer)).toEqual([]);

    const two = new CircularStorage<number>({ maxSize: 2.9 });
    [1, 2, 3].forEach((n) => two.push(n));
    expect(two.getAll()).toEqual([2, 3]);

    for (const maxSize of [-1, Number.NaN, Infinity, '5' as unknown as number])
      expect(() => new CircularStorage({ maxSize })).toThrow(RangeError);
  });

  it('without ttl nothing expires', () => {
    const storage = new CircularStorage<number>({ maxSize: 2 });
    storage.push(1);
    expect(storage.removeExpired()).toBe(0);
    expect(storage.getAll()).toEqual([1]);
  });
});

describe('IndexedStorage', () => {
  afterEach(() => vi.useRealTimers());

  it('evicts the least recently used key and updates on overwrite', () => {
    const evicted: string[] = [];
    const storage = new IndexedStorage<number>({
      maxSize: 2,
      onEvict: (entry) => evicted.push(entry.id),
    });
    storage.set('a', 1);
    storage.set('b', 2);
    expect(storage.get('a')).toBe(1); // 'b' is now least recently used
    storage.set('c', 3);
    expect(evicted).toEqual(['b']);
    expect(storage.has('b')).toBe(false);
    storage.set('a', 10); // overwrite: no eviction
    expect(evicted).toEqual(['b']);
    expect(storage.getAllKeys().sort()).toEqual(['a', 'c']);
    expect(storage.getAllValues().sort((x, y) => x - y)).toEqual([3, 10]);
    expect(storage.delete('a')).toBe(true);
    expect(storage.delete('a')).toBe(false);
    expect(evicted).toEqual(['b', 'a']);
    storage.clear();
    expect(evicted).toEqual(['b', 'a', 'c']);
    expect(storage.getSize()).toBe(0);
    expect(storage.get('missing')).toBeUndefined();
  });

  it('expires entries after ttl', () => {
    vi.useFakeTimers();
    const storage = new IndexedStorage<string>({ maxSize: 5, ttl: 1000 });
    storage.set('old', 'x');
    vi.advanceTimersByTime(600);
    storage.set('fresh', 'y');
    storage.set('gone', 'z');
    vi.advanceTimersByTime(600);
    expect(storage.has('old')).toBe(false); // expired entries are dropped on access
    expect(storage.getAllValues().sort()).toEqual(['y', 'z']);
    vi.advanceTimersByTime(600);
    expect(storage.get('fresh')).toBeUndefined();
    expect(storage.removeExpired()).toBe(1);
    expect(storage.getSize()).toBe(0);
  });
});
