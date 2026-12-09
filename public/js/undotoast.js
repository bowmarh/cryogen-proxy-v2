'use strict';
// A short "Undo" bar for things that happen at once (the Gmail way): undoToast('Cancelled.', async () => undoIt()). Gone after 8 seconds.
(function () {
  let timer = null;
  window.undoToast = function (msg, undo) {
    let bar = document.getElementById('undo-toast'); if (bar) bar.remove(); clearTimeout(timer);
    bar = document.createElement('div'); bar.id = 'undo-toast'; bar.setAttribute('role', 'status');
    bar.setAttribute('style', 'position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:9999;background:#1f2937;color:#e5e7eb;border:1px solid rgba(255,255,255,0.18);border-radius:10px;padding:10px 14px;font-size:13px;display:flex;gap:14px;align-items:center;box-shadow:0 6px 24px rgba(0,0,0,0.5)');
    const t = document.createElement('span'); t.textContent = msg;
    const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Undo'; b.setAttribute('style', 'background:none;border:none;color:#22d3ee;font-weight:800;font-size:13px;cursor:pointer');
    b.onclick = async () => { clearTimeout(timer); bar.remove(); try { await undo(); } catch (e) { /* the page shows its own error */ } };
    bar.append(t, b); document.body.appendChild(bar); timer = setTimeout(() => bar.remove(), 8000);
  };
})();
