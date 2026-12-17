export class RenderCache<T> {
  private entries = new Map<string, T>();
  private bytes = 0;

  constructor(private budget: number, private size: (value: T) => number) {}

  clear() { this.entries.clear(); this.bytes = 0; }

  get(key: string) {
    const value = this.entries.get(key);
    if (value !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, value);
    }
    return value;
  }

  set(key: string, value: T) {
    const previous = this.entries.get(key);
    if (previous !== undefined) {
      this.bytes -= this.size(previous);
      this.entries.delete(key);
    }
    const bytes = this.size(value);
    if (bytes > this.budget) return;
    for (const [oldKey, oldValue] of this.entries) {
      if (this.bytes + bytes <= this.budget) break;
      this.entries.delete(oldKey);
      this.bytes -= this.size(oldValue);
    }
    this.entries.set(key, value);
    this.bytes += bytes;
  }
}
