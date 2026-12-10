type TypedCtor<T> = { new (n: number): T };
type AnyTyped = Float64Array | Uint32Array | Int32Array | Uint16Array | Uint8Array;

/** Minimal growable typed array (amortised doubling). */
export class Grow<T extends AnyTyped> {
  arr: T;
  len = 0;
  private ctor: TypedCtor<T>;

  constructor(ctor: TypedCtor<T>, initial = 1024) {
    this.ctor = ctor;
    this.arr = new ctor(initial);
  }

  push(v: number): number {
    if (this.len === this.arr.length) {
      const next = new this.ctor(this.arr.length * 2);
      (next as AnyTyped).set(this.arr as AnyTyped);
      this.arr = next;
    }
    this.arr[this.len] = v;
    return this.len++;
  }

  /** Returns an exact-length copy (so the backing buffer can be transferred). */
  done(): T {
    return (this.arr as AnyTyped).slice(0, this.len) as T;
  }
}
