# Security Policy

## Supported versions
Only the latest release and `main` get security fixes.

## Reporting a vulnerability
Please **don't open a public issue**. Report it privately through
[GitHub Security Advisories](https://github.com/20041540MichaelKelly/fframes-client/security/advisories/new).
You should get an acknowledgement within 7 days.

## Scope
fframes-client runs entirely in the browser, and project files and images never leave the device.
Areas of particular interest:
- Crafted `.fframes.json` files (parsing is done by `normalizeProject` / `fromJsonFile`)
- Text injected into the generated SVG (everything goes through `escapeXml`)
- The service worker cache
