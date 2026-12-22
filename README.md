# Toggle Proxy WebExt 0.1.2

## Profiles and containers

- Create any number of named proxy profiles in Settings. Each profile has its
  own host, port, proxy type, DNS option, timezone and No proxy for list.
  A named Direct connection profile needs no host or port and can override the
  timezone without a proxy. Its exclusions suppress the timezone override.
  The profile list and toolbar menu display the configured timezone.
- The toolbar popup selects the connection for the current tab's context.
  No container applies to normal tabs, and each container has an independent
  profile or Direct connection without a profile. No profile is inherited.
- The monitor icon indicates an assigned profile; the crossed icon indicates
  no assigned profile. A domain excluded by the profile still uses the assigned
  profile's toolbar icon, but its connection and timezone are not overridden.
- Configure profile assignments and domain rules in Settings. Domain entries
  accept a comma-separated list; every hostname is validated before any rule
  is saved, and duplicate entries are merged. Input errors stay next to the
  affected field and clear when its value is edited.
  Create and manage
  the containers themselves using Firefox's built-in container settings.
- Right-click a website's tab and choose Always open in container to assign its
  exact hostname and reopen it in the chosen container. Choose No container to
  remove the exact hostname assignment and, if necessary, reopen the page in an
  ordinary tab. Normal tabs have a profile but no assigned domain list. If the
  hostname matches a wildcard assignment, edit or remove that wildcard in
  Settings first to avoid changing other hosts unintentionally. Domain rules
  also work when the source tab belongs to another container. An automatic move
  preserves the previous non-empty tab and closes an empty source tab. An
  explicit menu assignment moves the current page. Rule `example.com` matches
  only that host; `*.example.com` matches subdomains. Exact rules take priority
  over wildcards, and the most specific wildcard wins.
- Non-GET navigations to a different assigned container are blocked rather than
  replayed, since doing so could duplicate a form submission or change its
  meaning. Private tabs are never moved into non-private containers. If private
  browsing access is granted, private tabs share the No container profile.

## Timezone and exclusions

Select any browser-supported IANA timezone, or System default to disable the
JavaScript timezone override. The same No proxy for matcher controls both the
proxy routing and timezone for each document, including embedded frames.
The exclusion list is not passed to page scripts. The operating system's clock,
Unix timestamps and explicitly specified timezones are not changed. The browser
supplies daylight saving rules.

No proxy for supports hostnames, subdomains, optional ports, IP prefixes and
`<local>`. Loopback destinations always bypass the proxy. IP exclusions are not
resolved against the addresses of hostnames. HTTPS websites only retains the
previous version's HTTPS-only routing through a standard HTTP proxy.

## Compatibility and limitations

Firefox 128 or later is required. Existing configured proxy slots, selected
profile, exclusions and reload preference migrate to the new format; legacy
storage keys are retained. Existing development-build settings are preserved,
except that obsolete domain assignments to No container are removed. The extension
requires permission to run in private windows to clear any previously controlled
global proxy setting and to manage
private connections. There is no remote service, code or data collection.

Timezone overrides operate on web-page JavaScript, not workers or restricted
browser pages. Some early-created documents, cached values or existing Intl
formatters may require a reload. Pages can detect or interfere with the hooks.
The extension blocks unexpected proxy routes when observable by webRequest,
but Firefox's network fallback behavior and connections outside extension
control mean this is not a network-level kill switch. Other proxy or container
routing extensions may conflict.

Reported background warnings include the failing operation, the original error
stack (if supplied by Firefox) and the extension reporting stack in the add-on
console. Browser proxy error events without an associated request or tab are
logged without setting a global user-facing warning. Detected routing failures
and request blocks remain visible in the interface. No persistent log is created.
