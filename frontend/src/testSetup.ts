import '@testing-library/jest-dom/vitest'

// jsdom has no layout engine. Provide the one media query the UI reads so
// component tests exercise the desktop branch deterministically.
if (!window.matchMedia) {
  window.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }) as MediaQueryList
}
