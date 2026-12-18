# Toggle Proxy WebExt 0.0.4

Each proxy has a Timezone setting. Choose an IANA timezone from the browser's
supported list (or UTC), or leave System default to disable the override.

The selected proxy's timezone is applied to JavaScript in web documents when
the proxy is selected, except for documents matched by No proxy for. The
exclusion list is evaluated in the isolated world and is not passed to websites.
Switching off restores the original Date and
Intl.DateTimeFormat methods. The operating system clock, Unix timestamps and
explicitly specified timezones are not changed. DST rules come from the browser.

The extension requires Firefox 128 or later for MAIN-world content scripts.
The scripting and website permissions are used only to apply the local timezone
override. No external service, geolocation lookup or remote code is used.

Limitations:
- No proxy for follows the native Firefox domain, port, local-host and IP prefix
  rules for ordinary valid entries. The extension assumes Firefox's default
  loopback bypass preference. It does not inspect the actual route of individual
  requests, resolve hostname addresses for IP exclusions, or read custom
  about:config proxy preferences.
- Each web document, including a frame, uses its own URL (or inherited origin
  for non-network documents) to determine its timezone. Third-party frames
  may have a different timezone if their proxy routing differs.
- JavaScript workers, restricted browser pages and some early-created documents
  are not covered. Pages can detect or interfere with the overrides.
- Already-created Intl formatters and other cached timezone results may need a
  page reload. Disabling or uninstalling the extension itself may also require
  reloading affected pages.
- ISO date-times without an explicit timezone are interpreted in the selected
  zone. Implementation-specific date strings retain native parsing behavior.

Existing proxy settings are compatible with this version.
