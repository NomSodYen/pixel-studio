// Stroke stabilizer: exponential moving average, alpha = 1 / (1 + strength).
// strength 0 = off (output equals input). The first push after reset passes through.
export class Stabilizer {
  constructor(strength = 3) {
    this.alpha = 1 / (1 + strength);
    this.reset();
  }

  push(x, y) {
    if (this.x === null) {
      this.x = x;
      this.y = y;
    } else {
      this.x += this.alpha * (x - this.x);
      this.y += this.alpha * (y - this.y);
    }
    return [this.x, this.y];
  }

  reset() {
    this.x = null;
    this.y = null;
  }
}
