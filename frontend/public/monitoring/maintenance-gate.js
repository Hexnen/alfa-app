/*
 * Brama trybu konserwacji dla designera monitoringu (designer.html).
 *
 * Designer to osobna strona — nie ładuje main.tsx, więc owinięty fetch i
 * MaintenanceGate z Reacta go nie obejmują (bughunt 2026-11-A #8). Bez tego w
 * trakcie prac serwisowych autozapis dostawał 503, designer pokazywał tylko
 * czerwoną kropkę statusu, a użytkownik dalej projektował w przekonaniu, że to
 * chwilowy błąd. Tu: ten sam sygnał co w aplikacji (503 + nagłówek
 * X-Alfa-Maintenance: 1 albo status `enabled && !bypass`) → nakładka na cały ekran
 * (blokuje edycję), polling statusu co 15 s, po wyłączeniu trybu — przeładowanie.
 * Opis: docs/MAINTENANCE-I-BACKUP.md. Ładowany w <head> PRZED skryptami designera.
 */
(function () {
  "use strict";
  if (window.__alfaMaintenanceGate) return;
  window.__alfaMaintenanceGate = true;

  var HEADER = "X-Alfa-Maintenance";
  var POLL_MS = 15000;
  var DEFAULT_MSG = "Trwają prace serwisowe. Strona odświeży się sama, gdy aplikacja wróci.";
  var baseFetch = window.fetch.bind(window);
  var shown = false;
  var timer = null;
  var msgEl = null;

  function show(message, unsaved) {
    if (!shown) {
      shown = true;
      var mount = function () {
        var o = document.createElement("div");
        o.id = "alfa-maintenance-overlay";
        o.setAttribute("role", "alertdialog");
        o.setAttribute("aria-modal", "true");
        o.style.cssText =
          "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;" +
          "background:rgba(15,23,42,.88);color:#e5e7eb;font:15px/1.5 system-ui,sans-serif;padding:16px";
        o.innerHTML =
          '<div style="max-width:440px;background:#111827;border:1px solid #334155;border-radius:12px;padding:24px;text-align:center">' +
          '<div style="font-size:20px;font-weight:600;margin-bottom:8px">Prace serwisowe</div>' +
          '<div data-msg style="white-space:pre-wrap"></div>' +
          '<div data-unsaved style="margin-top:10px;color:#fbbf24;font-size:13px;display:none">' +
          "Ostatnia zmiana mogła nie zostać zapisana na serwerze — sprawdź projekt po powrocie aplikacji.</div>" +
          '<div style="margin-top:14px;font-size:12px;color:#9ca3af">Strona odświeży się sama.</div></div>';
        // Nakładka połyka klawiaturę, żeby skróty designera nie edytowały projektu pod spodem.
        o.tabIndex = -1;
        o.addEventListener("keydown", function (e) { e.stopPropagation(); e.preventDefault(); }, true);
        document.body.appendChild(o);
        o.focus();
        msgEl = o;
        update(message, unsaved);
      };
      if (document.body) mount();
      else document.addEventListener("DOMContentLoaded", mount);
      if (!timer) timer = setInterval(poll, POLL_MS);
    } else {
      update(message, unsaved);
    }
  }

  function update(message, unsaved) {
    if (!msgEl) return;
    msgEl.querySelector("[data-msg]").textContent = message || DEFAULT_MSG;
    if (unsaved) msgEl.querySelector("[data-unsaved]").style.display = "block";
  }

  function poll() {
    return baseFetch("/api/maintenance/status", { cache: "no-store", credentials: "same-origin" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var d = j && j.data;
        if (!d) return;
        var blocked = d.enabled && !d.bypass;
        if (blocked) show(d.message, false);
        else if (shown) location.reload();
      })
      .catch(function () { /* sieć — spróbujemy przy następnym cyklu */ });
  }

  window.fetch = function () {
    var args = arguments;
    return baseFetch.apply(window, args).then(function (res) {
      if (res.status === 503 && res.headers.get(HEADER) === "1") {
        var init = args[1] || {};
        var method = String(init.method || (args[0] && args[0].method) || "GET").toUpperCase();
        res
          .clone()
          .json()
          .then(function (b) { show(b && typeof b.message === "string" ? b.message : "", method !== "GET"); })
          .catch(function () { show("", method !== "GET"); });
      }
      return res;
    });
  };

  // Blokada z wyprzedzeniem — bez czekania na pierwszy zapis.
  poll();
})();
