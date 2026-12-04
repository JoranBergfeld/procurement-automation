"""Playwright adapter that lets a synthetic human see and operate only the visible portal.

The actor gets the page text and the visible links, buttons and labelled fields, and can act only on those
controls. It cannot see hidden inputs, make raw HTTP requests or type arbitrary URLs. If a control the
journey needs is not visible, the journey stops as incomplete. It never falls back to HTTP.
"""
import os
from contextlib import contextmanager
from urllib.parse import urlsplit

from oracle import InfrastructureFailure, JourneyIncomplete

START_PATH = "/workspace"
TEXT_LIMIT = 4000

_VISIBLE_SURFACE = """() => {
  const visible = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  const label = (e) => {
    if (!e.labels || !e.labels.length) return e.getAttribute('aria-label') || '';
    const copy = e.labels[0].cloneNode(true);
    copy.querySelectorAll('input, select, textarea').forEach((c) => c.remove());
    return copy.textContent.trim();
  };
  return {
    title: document.title,
    text: document.body ? document.body.innerText : '',
    links: [...document.querySelectorAll('a[href]')].filter(visible).map((e) => e.innerText.trim()),
    buttons: [...document.querySelectorAll('button, input[type=submit]')].filter(visible)
      .map((e) => (e.innerText || e.value || '').trim()),
    fields: [...document.querySelectorAll('input:not([type=hidden]), select, textarea')].filter(visible)
      .map((e) => e.tagName === 'SELECT'
        ? { label: label(e), type: 'select', options: [...e.options].map((o) => o.text) }
        : { label: label(e), type: e.type || 'text' }),
  };
}"""


class BrowserUnavailable(Exception):
    """No browser could be launched, so no synthetic human can use the portal."""


class WrongControl(Exception):
    """The named control is visible but cannot be operated that way (for example typing into a checkbox)."""


def configured_channel(environ=None):
    environ = os.environ if environ is None else environ
    return environ.get("MATCH_BROWSER_CHANNEL") or None


@contextmanager
def launch_browser(channel=None):
    """Yield (browser, description) for a headless browser, or raise BrowserUnavailable."""
    try:
        from playwright.sync_api import Error as PlaywrightError, sync_playwright
    except ImportError:
        raise BrowserUnavailable("Playwright is not installed") from None
    with sync_playwright() as playwright:
        try:
            browser = playwright.chromium.launch(headless=True, **({"channel": channel} if channel else {}))
        except PlaywrightError as error:
            raise BrowserUnavailable(f"Browser could not launch ({channel or 'bundled chromium'}): "
                                     f"{str(error).splitlines()[0]}") from None
        try:
            yield browser, {"engine": "chromium", "channel": channel or "bundled", "version": browser.version,
                            "headless": True}
        finally:
            browser.close()


class PortalBrowser:
    """One synthetic human's browser tab on the product portal."""

    def __init__(self, browser, base_url, transcript):
        self.base_url = base_url
        self.transcript = transcript
        self.context = browser.new_context(locale="et-EE")
        self.page = self.context.new_page()
        self.status = None
        self.page.on("response", self._track)

    def _track(self, response):
        if response.request.is_navigation_request() and response.frame == self.page.main_frame:
            self.status = response.status

    def close(self):
        self.context.close()

    def _path(self):
        parts = urlsplit(self.page.url)
        return parts.path + (f"?{parts.query}" if parts.query else "")

    def _record(self, action, **details):
        if urlsplit(self.page.url).netloc != urlsplit(self.base_url).netloc:
            raise InfrastructureFailure(f"Browser left the product portal: {self.page.url}")
        self.transcript.append({"action": action, **details, "page": self._path(), "http_status": self.status})
        if self.status is not None and self.status >= 500:
            raise InfrastructureFailure(f"Portal returned {self.status} at {self._path()}")
        return self.view()

    def open_start(self):
        self.page.goto(self.base_url + START_PATH)
        return self._record("open", target=START_PATH)

    def view(self):
        surface = self.page.evaluate(_VISIBLE_SURFACE)
        return {"page": self._path(), "http_status": self.status, "title": surface["title"],
                "text": surface["text"][:TEXT_LIMIT], "links": surface["links"], "buttons": surface["buttons"],
                "fields": surface["fields"]}

    def _missing(self, kind, name):
        visible = self.view()
        return JourneyIncomplete(
            f"portal-affordance-unavailable: no visible {kind} named {name!r} on {visible['page']}; "
            f"visible links {visible['links']}, buttons {visible['buttons']}")

    def click(self, name):
        for role in ("link", "button"):
            control = self.page.get_by_role(role, name=name, exact=True)
            if control.count() == 1 and control.is_visible():
                control.click()
                self.page.wait_for_load_state("load")
                return self._record("click", control=name)
        raise self._missing("link or button", name)

    def choose(self, field, option):
        control = self.page.get_by_label(field)
        if control.count() != 1 or not control.is_visible():
            raise self._missing("field", field)
        if option not in control.locator("option").all_inner_texts():
            raise self._missing(f"option in {field!r}", option)
        control.select_option(label=option)
        return self._record("choose", field=field, option=option)

    def _field(self, field):
        control = self.page.get_by_label(field)
        if control.count() != 1 or not control.is_visible():
            raise self._missing("field", field)
        return control, control.evaluate("(e) => e.type || e.tagName.toLowerCase()")

    def fill(self, field, value):
        control, kind = self._field(field)
        if kind in ("checkbox", "radio"):
            raise WrongControl(f"{field!r} is a {kind}; it cannot be typed into, use tick instead")
        control.fill(value)
        return self._record("fill", field=field)

    def tick(self, field, checked):
        control, kind = self._field(field)
        if kind not in ("checkbox", "radio"):
            raise WrongControl(f"{field!r} is a {kind} field, not a checkbox; use fill or choose instead")
        control.set_checked(checked)
        return self._record("tick", field=field, checked=checked)
