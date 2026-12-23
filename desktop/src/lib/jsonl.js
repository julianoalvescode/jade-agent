'use strict';
// Splits a byte stream into JSON lines. Partial lines are kept until the newline arrives.
const MAX_LINE = 4 * 1024 * 1024;

class JsonLines {
  constructor(onEvent, onBad) {
    this.buf = '';
    this.onEvent = onEvent;
    this.onBad = onBad || (() => {});
    this.dropping = false;
  }

  feed(chunk) {
    this.buf += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (this.dropping) { this.dropping = false; continue; }
      if (line) this.line(line);
    }
    if (this.buf.length > MAX_LINE) {
      this.buf = '';
      this.dropping = true; // ignore the rest of the oversized line
      this.onBad('line too long');
    }
  }

  line(text) {
    let obj;
    try { obj = JSON.parse(text); } catch { this.onBad('invalid JSON from engine'); return; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || typeof obj.event !== 'string') { this.onBad('not an event'); return; }
    this.onEvent(obj);
  }
}

module.exports = { JsonLines, MAX_LINE };
