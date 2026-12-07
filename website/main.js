// Guided example: a keyboard-friendly tab list.
const tabs = [...document.querySelectorAll('[role="tab"]')];

function select(tab) {
  for (const other of tabs) {
    const on = other === tab;
    other.setAttribute("aria-selected", String(on));
    other.tabIndex = on ? 0 : -1;
    document.getElementById(other.getAttribute("aria-controls")).hidden = !on;
  }
}

tabs.forEach((tab, index) => {
  tab.addEventListener("click", () => select(tab));
  tab.addEventListener("keydown", (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = tabs[(index + step + tabs.length) % tabs.length];
    select(next);
    next.focus();
  });
});

// Name the visitor's system on the main download button. Phones keep the plain
// label, because there is no phone app.
const agent = navigator.userAgent;
const os = /Android|iPhone|iPad/.test(agent) ? null
  : /Windows/.test(agent) ? "windows"
  : /Mac OS X/.test(agent) ? "mac"
  : /Linux/.test(agent) ? "linux"
  : null;

if (os) {
  const button = document.querySelector("[data-download]");
  button.textContent = `Download for ${{ windows: "Windows", mac: "macOS", linux: "Linux" }[os]}`;
  document.querySelector(`[data-os="${os}"]`).classList.add("is-yours");
}
