// html.js — one shared place to get React + the `html` template tag.
//
// `htm` lets us write JSX-like markup without a compile step:
//     html`<div class="card" onClick=${open}>${title}</div>`
// Differences from JSX worth remembering:
//   - values go in ${...} instead of {...}
//   - components:  <${MyComponent} prop=${value} />   and close with </${MyComponent}> or <//>
//   - use className (as in JSX); React warns about plain `class`
import React from 'react';
import htm from 'htm';

export const html = htm.bind(React.createElement);
export const { useState, useEffect, useRef, useMemo, useCallback, useLayoutEffect, useSyncExternalStore } = React;
export { React };
