// Dates in UK order (dd/mm/yyyy) everywhere. A browser's own date box follows the device's region, so a UK club on a US-set iPad was asked for mm/dd/yyyy.
// Every plain date box is turned into a dd/mm/yyyy text box that still hands the rest of the app an ISO date (yyyy-mm-dd) through .value, so no other code changes.
// Left alone: the hidden pickers that ukDateField already pairs with its own box, and the month/day "looks" boxes.
(function () {
  const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  const toUk = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };
  const toIso = v => {
    v = String(v || '').trim(); if (!v) return '';
    const m = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/.exec(v); if (!m) return '';
    const d = +m[1], mo = +m[2], y = +m[3], dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` : '';
  };
  function convert(el) {
    if (el.dataset.uk || el.type !== 'date' || /-pick$/.test(el.id) || el.hasAttribute('data-f')) return;
    el.dataset.uk = '1';
    const initial = el.getAttribute('value') || proto.get.call(el);
    el.type = 'text'; el.setAttribute('inputmode', 'numeric'); el.setAttribute('maxlength', '10'); el.setAttribute('placeholder', 'dd/mm/yyyy'); el.setAttribute('autocomplete', 'off');
    Object.defineProperty(el, 'value', {
      configurable: true,
      get() { return toIso(proto.get.call(this)); },
      set(v) { proto.set.call(this, /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? toUk(v) : String(v || '')); },
    });
    el.value = initial;
    el.addEventListener('input', () => {
      let t = proto.get.call(el).replace(/[^\d/.\-]/g, '');
      if (/^\d{2}$/.test(t) || /^\d{2}[/.\-]\d{2}$/.test(t)) { if (el._uk_last !== undefined && t.length > el._uk_last.length) t += '/'; }
      el._uk_last = t; proto.set.call(el, t);
      const raw = t.trim(); el.style.outline = raw && raw.length >= 10 && !toIso(raw) ? '2px solid #f87171' : '';
    });
  }
  const scan = root => (root.querySelectorAll ? root : document).querySelectorAll('input[type="date"]').forEach(convert);
  new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) { if (n.matches && n.matches('input[type="date"]')) convert(n); else if (n.querySelectorAll) scan(n); } }).observe(document.documentElement, { childList: true, subtree: true });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => scan(document)); else scan(document);
  window.ukDates = { toIso, toUk };
})();
