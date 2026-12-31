const paths = {
  globe:'<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18z"/>',
  panels:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M9 10h12"/>',
  broadcast:'<path d="M4.9 5.6a9 9 0 0 0 0 12.8m14.2-12.8a9 9 0 0 1 0 12.8M8 8.5a5 5 0 0 0 0 7m8-7a5 5 0 0 1 0 7"/><circle cx="12" cy="12" r="1.8"/>',
  plus:'<path d="M12 5v14M5 12h14"/>', chevron:'<path d="m9 18 6-6-6-6"/>',
  book:'<path d="M4 5.5c3-1.5 5.5-1.2 8 1v13c-2.5-2.2-5-2.5-8-1zM20 5.5c-3-1.5-5.5-1.2-8 1v13c2.5-2.2 5-2.5 8-1z"/>',
  grid:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  record:'<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/>',
  monitor:'<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  expand:'<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',
  layout:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  film:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16m10-16v16M3 9h4m-4 6h4m10-6h4m-4 6h4"/>',
  layers:'<path d="m12 3 9 5-9 5-9-5 9-5zm-9 9 9 5 9-5m-18 4 9 5 9-5"/>',
  sliders:'<path d="M5 4v16m7-16v16m7-16v16"/><path d="M2 9h6m1 6h6m1-7h6" stroke-width="3"/>',
  lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  phone:'<rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M10 18h4"/>',
  arrow:'<path d="M4 12h15m-6-6 6 6-6 6"/>', x:'<path d="m6 6 12 12M18 6 6 18"/>',
  camera:'<rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3z"/>',
  mic:'<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 11a7 7 0 0 0 14 0m-7 7v4m-4 0h8"/>',
  volume:'<path d="M3 9h4l5-4v14l-5-4H3zM16 9a4 4 0 0 1 0 6m2-9a8 8 0 0 1 0 12"/>',
  eye:'<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  trash:'<path d="M4 7h16M9 7V4h6v3m3 0-1 14H7L6 7m4 4v6m4-6v6"/>',
  edit:'<path d="m4 20 4-1 12-12-3-3L5 16zM14 7l3 3"/>',
  play:'<path d="m9 6 10 6-10 6z" fill="currentColor" stroke="none"/>',
  check:'<path d="m4 12 5 5L20 6"/>', copy:'<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  settings:'<circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/>'
};
function icon(name) { return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || ''}</svg>`; }
document.querySelectorAll('[data-icon]').forEach(el => el.innerHTML = icon(el.dataset.icon));
document.getElementById('brand-mark').innerHTML = '<svg viewBox="0 0 36 36" fill="none"><path d="M7 19h4l3-9 5 17 4-12 3 4h3" stroke="white" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
