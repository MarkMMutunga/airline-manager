(function (root) {
  function escapeHtml(value) {
    const replacements = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return String(value ?? '').replace(/[&<>"']/g, character => replacements[character]);
  }

  const operations = { escapeHtml };
  if (typeof module !== 'undefined' && module.exports) module.exports = operations;
  root.SkylineOperations = operations;
})(typeof window === 'undefined' ? globalThis : window);
