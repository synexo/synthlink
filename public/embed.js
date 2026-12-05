// SynthLink — <synthlink-terminal>, the embed element.
//
// Served raw (no bundle, no {{TOKEN}}), so nothing brand-shaped lives here.
//
//   <script src="https://HOST/embed.js"></script>
//   <synthlink-terminal host="bbs.example.org" port="23"
//                       speed="v32bis" connect="1" width="90%" height="90vh">
//   </synthlink-terminal>
//
// A CLASSIC script, and it must stay one: a module is fetched in CORS mode and
// fails cross-origin without Access-Control-Allow-Origin. So no import, export
// or import.meta here, ever. Attribute values are main.js's query values
// verbatim. An iframe, because the app's globals, key handling, audio and
// storage cannot share a DOM; the attributes are the whole API.

// main.js's parseShareParams is the authority on each value.
const PARAMS = ['host', 'port', 'speed', 'connect'];
const BOX = ['width', 'height'];

// A frame needs `autoplay` for a click inside it to ungate the speaker, and
// `fullscreen` for the toggle.
const ALLOW = 'autoplay; fullscreen';

// The app's URL is the directory this script was loaded from. currentScript is
// only valid at top level; the fallback covers a re-executed copy.
const SELF = (document.currentScript && document.currentScript.src) || (() => {
  const tags = document.querySelectorAll('script[src]');
  for (let i = tags.length - 1; i >= 0; i--) {
    if (/\bembed\.js(\?|#|$)/.test(tags[i].src)) return tags[i].src;
  }
  return '';
})();
const APP = new URL('.', SELF || location.href).href;

// A percentage height collapses in an `auto` parent; vh always resolves, and 90vh
// stays clear of the app's short-viewport rule (max-height: 600px).
const WIDTH = '90%';
const HEIGHT = '90vh';

class SynthLinkTerminal extends HTMLElement {
  static get observedAttributes() { return [...PARAMS, ...BOX]; }

  connectedCallback() {
    if (!this._frame) {
      this.style.display = this.style.display || 'block';
      const f = document.createElement('iframe');
      f.setAttribute('allow', ALLOW);
      f.setAttribute('allowfullscreen', '');
      f.style.border = '0';
      f.style.display = 'block';
      f.style.margin = '0 auto';
      f.title = this.getAttribute('title') || 'Terminal';
      this._frame = f;
      this.appendChild(f);
    }
    this._apply();
  }

  attributeChangedCallback() { if (this._frame) this._apply(); }

  _url() {
    const q = new URLSearchParams();
    for (const name of PARAMS) {
      const v = (this.getAttribute(name) || '').trim();
      // An empty attribute writes nothing: an omitted `connect` waits.
      if (v) q.set(name, v);
    }
    const s = q.toString();
    return s ? `${APP}?${s}` : APP;
  }

  _apply() {
    const f = this._frame;
    // A frame with no box collapses; a bare number is pixels.
    const len = (name, dflt) => {
      const v = (this.getAttribute(name) || '').trim() || dflt;
      return /^\d+$/.test(v) ? `${v}px` : v;
    };
    f.style.width = len('width', WIDTH);
    f.style.height = len('height', HEIGHT);
    const src = this._url();
    // Reassigning the same src reloads the frame and drops the call.
    if (f.getAttribute('src') !== src) f.setAttribute('src', src);
  }
}

// Defined once, so a page with the script twice does not throw.
if (!customElements.get('synthlink-terminal')) {
  customElements.define('synthlink-terminal', SynthLinkTerminal);
}
