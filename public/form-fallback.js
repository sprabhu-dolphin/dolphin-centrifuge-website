/* Shown when a form post cannot reach the Worker (no reply, a Cloudflare error page instead of the Worker's JSON, HTTP 5xx or 429).
   A lead must never be lost silently: the visitor sees the call or email box for HTTP 5xx or 429. The visitor gets Dolphin's phone number, the sales email address and a
   ready-to-send email that already holds what they typed. Plain ES5, no dependencies, static file (costs no Worker request). */
(function () {
  var SKIP_NAMES = /^(bot-field|website|cf-turnstile-response|dolphin_attribution|dip_attribution|email_confirm)$/i;
  var SKIP_TYPES = /^(hidden|submit|button|reset|password|file|image)$/i;
  var MAX_BODY = 1500;

  function cleanLabel(text) { return String(text || '').replace(/\s+/g, ' ').replace(/[*:]+\s*$/, '').trim(); }

  function labelFor(el) {
    var text = '';
    if (el.id) {
      var byFor = el.form && el.form.querySelector('label[for="' + el.id.replace(/"/g, '\\"') + '"]');
      if (byFor) text = byFor.textContent;
    }
    if (!text && el.closest) {
      var wrap = el.closest('label');
      if (wrap) text = wrap.textContent;
    }
    return cleanLabel(text || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.name || '');
  }

  function collect(form) {
    var lines = [];
    var seen = {};
    for (var i = 0; i < form.elements.length; i++) {
      var el = form.elements[i];
      if (!el.name || SKIP_NAMES.test(el.name) || SKIP_TYPES.test(el.type || '')) continue;
      var value = '';
      if (el.type === 'checkbox' || el.type === 'radio') {
        if (!el.checked) continue;
        value = labelFor(el) || el.value;
        var group = cleanLabel((el.closest && el.closest('fieldset') && el.closest('fieldset').querySelector('legend') || {}).textContent) || String(el.name).replace(/[_-]+/g, ' ');
        var key = group + '|' + value;
        if (seen[key]) continue;
        seen[key] = true;
        lines.push(group + ': ' + value);
        continue;
      }
      if (el.tagName === 'SELECT') value = el.selectedIndex > 0 ? (el.options[el.selectedIndex].text || el.value) : '';
      else value = el.value;
      value = String(value || '').replace(/\s+$/g, '').trim();
      if (!value) continue;
      lines.push(labelFor(el) + ': ' + value);
    }
    return lines;
  }

  function mailtoFor(form, opts) {
    var intro = opts.lang === 'es'
      ? 'Hola,\n\nMi solicitud no pudo enviarse por el formulario del sitio, asi que la envio por correo.\n\n'
      : 'Hello,\n\nMy request could not be sent through the website form, so I am sending it by email.\n\n';
    var body = intro + collect(form).join('\n');
    if (body.length > MAX_BODY) body = body.slice(0, MAX_BODY) + '\n[cut: please add anything missing]';
    body += '\n\nFrom: ' + location.href;
    return 'mailto:' + opts.email + '?subject=' + encodeURIComponent(opts.subject || 'Request from the website') + '&body=' + encodeURIComponent(body);
  }

  function show(form, options) {
    if (!form) return null;
    var opts = options || {};
    opts.phone = opts.phone || '(248) 522-2573';
    opts.phoneHref = opts.phoneHref || 'tel:+12485222573';
    opts.email = opts.email || 'sales@dolphincentrifuge.com';
    var old = form.querySelector('.dolphin-form-fallback');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var box = document.createElement('div');
    box.className = 'dolphin-form-fallback';
    box.setAttribute('role', 'alert');
    box.style.cssText = 'margin:16px 0;padding:14px 16px;border:2px solid #b45309;border-radius:8px;background:#fffbeb;color:#1f2937;font-size:15px;line-height:1.5';
    var heading = document.createElement('p');
    heading.style.cssText = 'margin:0 0 6px;font-weight:700';
    var es = opts.lang === 'es';
    heading.textContent = es ? 'No pudimos enviar su solicitud en linea en este momento.' : 'We could not send your request online just now.';
    var text = document.createElement('p');
    text.style.cssText = 'margin:0 0 10px';
    text.appendChild(document.createTextNode(es ? 'Sus datos siguen en el formulario. Llame al ' : 'Your details are still in the form. Please call '));
    var tel = document.createElement('a');
    tel.href = opts.phoneHref; tel.textContent = opts.phone; tel.style.cssText = 'font-weight:700;text-decoration:underline';
    text.appendChild(tel);
    text.appendChild(document.createTextNode(es ? ' o escriba a ' : ' or email '));
    var mail = document.createElement('a');
    mail.href = mailtoFor(form, opts); mail.textContent = opts.email; mail.style.cssText = 'font-weight:700;text-decoration:underline';
    text.appendChild(mail);
    text.appendChild(document.createTextNode('.'));
    var button = document.createElement('a');
    button.href = mail.href;
    button.textContent = (es ? 'Enviar estos datos por correo a ' : 'Email these details to ') + opts.email;
    button.style.cssText = 'display:inline-block;padding:10px 16px;border-radius:6px;background:#1B3A5C;color:#fff;font-weight:700;text-decoration:none';
    box.appendChild(heading); box.appendChild(text); box.appendChild(button);
    form.appendChild(box);
    try { box.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { /* old browser */ }
    return box;
  }

  /** True when the reply is not a normal answer from the Worker: no reply, not JSON, a server error, or the rate limit. */
  function isDown(response, parsed) {
    return !response || !parsed || response.status >= 500 || response.status === 429;
  }

  window.dolphinFormFallback = { show: show, isDown: isDown, mailtoFor: mailtoFor, collect: collect };
})();
