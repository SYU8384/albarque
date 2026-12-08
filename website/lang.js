// Language: on a first visit to an English page, follow the browser's
// preferred language (Chinese or Japanese). A choice made with the language
// switcher is remembered and wins from then on.
(function () {
  var KEY = "albarque.lang";
  var match = /^\/(zh|ja)(\/|$)/.exec(location.pathname);
  var current = match ? match[1] : "en";

  document.addEventListener("click", function (event) {
    var link = event.target.closest && event.target.closest("a[data-lang]");
    if (link) try { localStorage.setItem(KEY, link.getAttribute("data-lang")); } catch (e) {}
  });

  if (current !== "en") return;
  var wanted = null;
  try { wanted = localStorage.getItem(KEY); } catch (e) {}
  if (!wanted) {
    var prefs = navigator.languages || [navigator.language || ""];
    for (var i = 0; i < prefs.length; i++) {
      var tag = String(prefs[i]).toLowerCase();
      if (tag.indexOf("zh") === 0) { wanted = "zh"; break; }
      if (tag.indexOf("ja") === 0) { wanted = "ja"; break; }
      if (tag.indexOf("en") === 0) break;
    }
  }
  if (wanted === "zh" || wanted === "ja") {
    location.replace("/" + wanted + location.pathname + location.search + location.hash);
  }
})();

// Close the language menu on an outside click or Escape.
document.addEventListener("click", function (event) {
  document.querySelectorAll("details.lang[open]").forEach(function (menu) {
    if (!menu.contains(event.target)) menu.removeAttribute("open");
  });
});
document.addEventListener("keydown", function (event) {
  if (event.key !== "Escape") return;
  document.querySelectorAll("details.lang[open]").forEach(function (menu) {
    menu.removeAttribute("open");
    menu.querySelector("summary").focus();
  });
});
