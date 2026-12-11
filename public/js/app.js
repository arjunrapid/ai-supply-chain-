// Small progressive enhancements. Every page works without JavaScript.
(function () {
  document.addEventListener('submit', function (e) {
    var form = e.target;
    var msg = form.getAttribute && form.getAttribute('data-confirm');
    if (msg && !window.confirm(msg)) e.preventDefault();
  });
  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('[data-print]');
    if (t) window.print();
  });
  document.addEventListener('focusin', function (e) {
    if (e.target.classList && e.target.classList.contains('share-url')) e.target.select();
  });
})();
