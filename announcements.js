/*
 * Announcement bar on the home pages (the bar itself is written into the page by
 * _tools/update-announcements.mjs). Without this script, every announcement shows,
 * one under the other. With it:
 * - an announcement whose data-until date has passed is hidden at once, and the bar
 *   disappears when none is left (the page is static: the next run of the tool
 *   removes it from the HTML);
 * - several announcements rotate, one at a time, with a fade. Rotation stops while
 *   the pointer or keyboard focus is on the bar, and a button added to the NEWS
 *   badge pauses it for good.
 *   Visitors who ask their system to reduce motion get no rotation: all show.
 */
(function () {
  var bar = document.querySelector('.announcements');
  if (!bar) return;

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  var now = new Date();
  var today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());

  var items = Array.prototype.slice.call(bar.querySelectorAll('li'));
  items.forEach(function (li) {
    if (li.getAttribute('data-until') < today) li.parentNode.removeChild(li);
  });
  items = Array.prototype.slice.call(bar.querySelectorAll('li'));
  if (!items.length) {
    bar.parentNode.removeChild(bar);
    return;
  }
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (items.length < 2 || reduceMotion) return;

  var fr = document.documentElement.lang === 'fr';
  var labels = fr
    ? { pause: 'Mettre les annonces en pause', play: 'Reprendre le défilement des annonces' }
    : { pause: 'Pause announcements', play: 'Resume announcements' };
  var interval = Math.max(3, Number(bar.getAttribute('data-interval')) || 6) * 1000;
  var current = 0;
  var paused = false;
  var hovered = false;

  bar.classList.add('is-rotating');
  items.forEach(function (li, i) {
    li.classList.toggle('is-active', i === 0);
    li.setAttribute('aria-hidden', i === 0 ? 'false' : 'true');
  });

  var button = document.createElement('button');
  button.type = 'button';
  button.className = 'announcements-pause';
  button.setAttribute('aria-label', labels.pause);
  button.textContent = '❚❚';
  // The control sits in the NEWS badge, as its second half: [ NEWS | ❚❚ ].
  var badge = bar.querySelector('.announcements-badge');
  if (badge) {
    badge.classList.add('has-control');
    badge.appendChild(button);
  } else {
    bar.appendChild(button);
  }
  button.addEventListener('click', function () {
    paused = !paused;
    button.textContent = paused ? '▶' : '❚❚';
    button.setAttribute('aria-label', paused ? labels.play : labels.pause);
  });

  bar.addEventListener('mouseenter', function () { hovered = true; });
  bar.addEventListener('mouseleave', function () { hovered = false; });
  bar.addEventListener('focusin', function () { hovered = true; });
  bar.addEventListener('focusout', function () { hovered = false; });

  setInterval(function () {
    if (paused || hovered || document.hidden) return;
    items[current].classList.remove('is-active');
    items[current].setAttribute('aria-hidden', 'true');
    current = (current + 1) % items.length;
    items[current].classList.add('is-active');
    items[current].setAttribute('aria-hidden', 'false');
  }, interval);
})();
