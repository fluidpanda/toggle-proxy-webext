# Toggle Proxy WebExt 0.0.3

Each proxy has a Timezone setting. Choose an IANA timezone from the browser's
supported list (or UTC), or leave System default to disable the override.

The selected proxy's timezone is applied to JavaScript in web documents when
the proxy is selected. Switching off restores the original Date and
Intl.DateTimeFormat methods. The operating system clock, Unix timestamps and
explicitly specified timezones are not changed. DST rules come from the browser.

The extension requires Firefox 128 or later for MAIN-world content scripts.
The scripting and website permissions are used only to apply the local timezone
override. No external service, geolocation lookup or remote code is used.

Limitations:
- The timezone follows the selected proxy globally, including sites listed in
  No proxy for. It does not inspect the actual route of individual requests.
- JavaScript workers, restricted browser pages and some early-created documents
  are not covered. Pages can detect or interfere with the overrides.
- Already-created Intl formatters and other cached timezone results may need a
  page reload. Disabling or uninstalling the extension itself may also require
  reloading affected pages.
- ISO date-times without an explicit timezone are interpreted in the selected
  zone. Implementation-specific date strings retain native parsing behavior.

Existing proxy settings are compatible with this version.
