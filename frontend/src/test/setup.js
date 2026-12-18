import '@testing-library/jest-dom/vitest';
import { vi, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Testy označené `@vitest-environment node` běží BEZ DOM, ale setupFiles se
// pouští všem. Bez téhle podmínky padaly na `ReferenceError: Element is not
// defined` dřív, než se spustil první test.
//
// Vše níž je doplňování chybějících kusů prohlížeče, takže v node prostředí
// není co doplňovat.
if (typeof window === 'undefined') {
  // Node prostředí: žádný DOM, nic k doplnění.
} else {

// jsdom nemá scrollIntoView ani matchMedia — App.jsx obojí používá.
Element.prototype.scrollIntoView = vi.fn();

if (!window.matchMedia) {
  window.matchMedia = () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  });
}

// WebSocket se v testech nepřipojuje nikam ven.
class MockWebSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    MockWebSocket.instances.push(this);
  }
  close() {
    this.readyState = 3;
  }
  send() {}
}
window.WebSocket = MockWebSocket;
globalThis.MockWebSocket = MockWebSocket;

}
