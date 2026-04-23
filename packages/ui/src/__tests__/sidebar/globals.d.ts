declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;

interface TestMatchers {
  toBe(expected: unknown): void;
  toBeDefined(): void;
  toEqual(expected: unknown): void;
}

declare function expect<T>(actual: T): TestMatchers;
