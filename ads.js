/* Brandzy's own ad measurement (Meta Pixel and Google Ads) for the marketing pages.
   - Does nothing until the IDs below are filled in. IDs are public, not secrets.
   - Only visitors who arrive from a Brandzy ad (utm_medium=paid, or Google's ad click ID) are asked,
     and nothing from Meta or Google Ads loads unless they tap Allow. "No thanks" and a browser's
     Global Privacy Control signal are respected. The choice can be changed on /privacy#ad-choices.
   - Never runs in /app/ (sign-in, checkout, creators' pages). The app reports sign-up, trial and
     payment through /ads-event, a blank page in a hidden frame, so the app's address, sign-in and
     creators' own pixels stay out of it.
   Ad links must carry: utm_source=meta_ads or google_ads, utm_medium=paid, utm_campaign=<name>. */
(function () {
  var CONFIG = {
    metaPixel: '',                                   // Meta Events Manager, digits only
    googleAds: '',                                   // Google Ads, AW-123456789
    googleLabels: { signup: '', trial: '', purchase: '' } // conversion labels from Google Ads
  };
  var KEY = 'bz_ads', VISIT = 'bz_ad_visit', KEEP_DAYS = 180;
  var META_EVENTS = { signup: 'CompleteRegistration', trial: 'StartTrial', purchase: 'Purchase' };
  // Account, legal, help and tool pages (people type client details into some tools) get no ad tags.
  var NO_TAGS = /^\/(app|admin|oauth|autopost|docs|tools|pay|contact|partners|partners-stats|privacy|terms|data-deletion|delete-account|child-safety|mediakit|rate|switch|wrapped)(\/|\.html|$)/;

  // Tests run on localhost with window.BZ_ADS_TEST; the live site always uses CONFIG.
  if (location.hostname === 'localhost' && window.BZ_ADS_TEST) CONFIG = window.BZ_ADS_TEST;
  var live = location.hostname === 'brandzy.app' || (location.hostname === 'localhost' && !!window.BZ_ADS_TEST);
  var meta = /^\d{5,20}$/.test(CONFIG.metaPixel) ? CONFIG.metaPixel : '';
  var google = /^AW-\d{5,15}$/.test(CONFIG.googleAds) ? CONFIG.googleAds : '';
  var on = live && !!(meta || google);

  function choice() {
    if (navigator.globalPrivacyControl) return 'no';
    try {
      var c = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (c && (c.v === 'yes' || c.v === 'no') && Date.now() - c.at < KEEP_DAYS * 864e5) return c.v;
    } catch (e) {}
    return '';
  }
  function save(v) { try { localStorage.setItem(KEY, JSON.stringify({ v: v, at: Date.now() })); } catch (e) {} }

  function clearCookies() {
    document.cookie.split(';').forEach(function (part) {
      var name = part.split('=')[0].trim();
      if (!/^(_fbp|_fbc|_gcl_.*)$/.test(name)) return;
      ['', '; domain=' + location.hostname, '; domain=.' + location.hostname].forEach(function (d) {
        document.cookie = name + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/' + d;
      });
    });
  }

  var loaded = false;
  function load() {
    if (loaded) return;
    loaded = true;
    if (meta) {
      if (!window.fbq) {
        var n = window.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); };
        if (!window._fbq) window._fbq = n;
        n.push = n; n.loaded = true; n.version = '2.0'; n.queue = [];
        add('https://connect.facebook.net/en_US/fbevents.js');
      }
      window.fbq.disablePushState = true;
      window.fbq('set', 'autoConfig', false, meta); // no automatic button or form reading
      window.fbq('init', meta);
    }
    if (google) {
      window.dataLayer = window.dataLayer || [];
      if (!window.gtag) {
        window.gtag = function () { window.dataLayer.push(arguments); };
        window.gtag('js', new Date());
        add('https://www.googletagmanager.com/gtag/js?id=' + google);
      }
      window.gtag('config', google);
    }
  }
  function add(src) {
    var s = document.createElement('script');
    s.async = true; s.src = src;
    document.head.appendChild(s);
  }

  // ---- /ads-event: one sign-up, trial or payment reported by the app -----------------------
  if (/^\/ads-event(\.html|\/)?$/.test(location.pathname)) {
    var parts = location.hash.replace(/^#/, '').split('/'); // signup | trial | purchase/<amount>/<INR|USD>
    try { history.replaceState(null, '', location.pathname); } catch (e) {}
    var name = parts[0], amount = Number(parts[1]) || 0, currency = parts[2] === 'USD' ? 'USD' : 'INR';
    if (!on || window.parent === window || !META_EVENTS.hasOwnProperty(name) || choice() !== 'yes') return;
    load();
    var data = amount > 0 ? { value: amount, currency: currency } : {};
    if (meta) window.fbq('track', META_EVENTS[name], data);
    var label = google && CONFIG.googleLabels[name];
    if (label) {
      var sale = { send_to: google + '/' + label };
      if (amount > 0) { sale.value = amount; sale.currency = currency; }
      window.gtag('event', 'conversion', sale);
    }
    return;
  }

  // ---- marketing pages ---------------------------------------------------------------------
  var q = new URLSearchParams(location.search), visit = null;
  try { visit = JSON.parse(sessionStorage.getItem(VISIT) || 'null'); } catch (e) {}
  if (q.get('utm_medium') === 'paid' || q.get('gclid') || q.get('gbraid') || q.get('wbraid')) {
    visit = {
      utm_source: (q.get('utm_source') || (q.get('utm_medium') === 'paid' ? 'paid' : 'google_ads')).slice(0, 60),
      utm_medium: 'paid',
      utm_campaign: (q.get('utm_campaign') || '').slice(0, 100)
    };
    try { sessionStorage.setItem(VISIT, JSON.stringify(visit)); } catch (e) {}
  }

  // An ad visitor who picks the Android app keeps the ad's campaign tags (the links say "website").
  function tagAppLinks() {
    document.querySelectorAll('a[href*="/get?"], a[href^="https://play.google.com/store/apps/details?id=com.brandzy.app"]').forEach(function (a) {
      var url = new URL(a.href), play = url.hostname === 'play.google.com';
      if (!play && (url.hostname !== location.hostname || url.pathname !== '/get')) return;
      var p = play ? new URLSearchParams(url.searchParams.get('referrer') || '') : url.searchParams;
      ['utm_source', 'utm_medium', 'utm_campaign'].forEach(function (k) { if (visit[k]) p.set(k, visit[k]); });
      if (play) url.searchParams.set('referrer', p.toString());
      a.href = url.toString();
    });
  }
  if (visit) {
    tagAppLinks();
    // Links drawn later by the homepage script, and hrefs changed after this ran.
    document.addEventListener('click', tagAppLinks, true);
  }

  function pageView() {
    if (NO_TAGS.test(location.pathname) || loaded) return;
    if (/(access_token|refresh_token|error)=/.test(location.hash)) return; // an email sign-in link on its way to the app
    load();
    if (meta) window.fbq('track', 'PageView');
  }

  function ask() {
    var bar = document.createElement('div');
    bar.id = 'bz-adask';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Ad measurement choice');
    bar.innerHTML = '<p>You came from one of our ads. May we use Meta and Google cookies to see if our ads work, and to show you Brandzy ads later? <a href="/privacy#ad-choices">Details</a></p>'
      + '<div><button type="button" data-v="no">No thanks</button><button type="button" data-v="yes">Allow</button></div>';
    var css = document.createElement('style');
    css.textContent = '#bz-adask{position:fixed;left:8px;right:8px;bottom:8px;z-index:10000;max-width:520px;margin:0 auto;padding:14px 16px;background:#fff;color:#0f172a;border:1px solid #e5e7eb;border-radius:16px;box-shadow:0 8px 30px rgba(15,23,42,.2);font:14px/1.45 "Plus Jakarta Sans",system-ui,sans-serif}'
      + '#bz-adask p{margin:0 0 10px}#bz-adask a{color:#c2410c;text-decoration:underline}#bz-adask div{display:flex;gap:8px}'
      + '#bz-adask button{flex:1;min-height:44px;border:1px solid #0f172a;border-radius:999px;background:#fff;color:#0f172a;font:inherit;font-weight:700;cursor:pointer}';
    document.head.appendChild(css);
    document.body.appendChild(bar);
    var appBar = document.getElementById('bz-appbar');
    if (appBar) appBar.style.display = 'none';
    bar.addEventListener('click', function (e) {
      var v = e.target.getAttribute && e.target.getAttribute('data-v');
      if (!v) return;
      save(v);
      bar.remove();
      if (appBar) appBar.style.display = '';
      if (v === 'yes') pageView();
    });
  }

  // The switch on the privacy page.
  var box = document.getElementById('bz-ad-choice');
  if (box) {
    var draw = function () {
      var yes = choice() === 'yes';
      box.innerHTML = '';
      var text = document.createElement('p'), button = document.createElement('button');
      text.textContent = navigator.globalPrivacyControl
        ? 'Your browser sends a Global Privacy Control signal, so ad measurement is off.'
        : 'Ad measurement in this browser is ' + (yes ? 'on.' : 'off.');
      box.appendChild(text);
      if (navigator.globalPrivacyControl) return;
      button.type = 'button';
      button.style.cssText = 'font-family:inherit;font-size:15px;font-weight:600;padding:12px 20px;border-radius:999px;border:1px solid currentColor;background:transparent;color:inherit;cursor:pointer';
      button.textContent = yes ? 'Turn it off' : 'Allow ad measurement';
      button.onclick = function () { save(yes ? 'no' : 'yes'); if (yes) clearCookies(); draw(); };
      box.appendChild(button);
    };
    draw();
  }

  if (!on) return;
  if (choice() === 'yes') pageView();
  else if (!choice() && visit && !NO_TAGS.test(location.pathname)) ask();
})();
